import { LORE_BACKUP_FORMAT } from '@kioku/contracts'
import { describe, expect, it } from 'vitest'

import {
  applyBulkTransferSelection,
  filterTransferPreviewItems,
  isSafeBulkImportable,
  type TransferPreviewItem,
} from '../components/DataTransferPanel.vue'
import dataTransferPanel from '../components/DataTransferPanel.vue?raw'
import settingsPage from '../pages/SettingsPage.vue?raw'
import { tokenInClear, TransferFileError, trimLoreBackup } from '../transfer'

describe('transfer helpers', () => {
  it('trims Lore backup to 5 tables and strips deprecated memory contents', () => {
    const trimmed = trimLoreBackup({
      format: LORE_BACKUP_FORMAT,
      created_at: '2026-11-24T12:00:00Z',
      tables: {
        nodes: [{ uuid: 'n1', created_at: '2026-11-24T12:00:00Z' }],
        memories: [
          { id: 1, node_uuid: 'n1', deprecated: true, content: 'old-secret' },
          { id: 2, node_uuid: 'n1', deprecated: false, content: 'current-body' },
        ],
        edges: [],
        paths: [],
        glossary_keywords: [],
        app_settings: [{ key: 'openai_key', value: 'sk-secret' }],
      },
    })

    expect(Object.keys(trimmed.tables).sort()).toEqual([
      'edges',
      'glossary_keywords',
      'memories',
      'nodes',
      'paths',
    ])
    expect(trimmed.tables.memories[0]).not.toHaveProperty('content')
    expect(trimmed.tables.memories[1]).toHaveProperty('content', 'current-body')
  })

  it('rejects non-Lore backup JSON', () => {
    expect(() => trimLoreBackup({ format: 'other' })).toThrow(TransferFileError)
  })

  it('flags public http Lore URLs as cleartext while allowing localhost/LAN/https', () => {
    expect(tokenInClear('http://example.com:18901')).toBe(true)
    expect(tokenInClear('https://example.com')).toBe(false)
    expect(tokenInClear('http://127.0.0.1:18901')).toBe(false)
    expect(tokenInClear('http://10.0.0.5:18901')).toBe(false)
    expect(tokenInClear('http://lore-web:18901')).toBe(false)
  })
})

describe('DataTransferPanel 预览筛选、安全全选、拖放与脏态保护', () => {
  const sampleItems: TransferPreviewItem[] = [
    {
      key: 'k-clean-1',
      sourceRef: 'm-aaa111',
      shortId: 'm-aaa111',
      title: '部署约定',
      kind: 'entry',
      bootMode: 'none',
      isPinned: false,
      envs: [],
      realms: [],
      projects: [],
      runtimes: [],
      topics: [],
      disclosure: null,
      contentPreview: '正文',
      conflict: 'none',
      skippedReason: null,
      secretHintLabels: [],
    },
    {
      key: 'k-same-title',
      sourceRef: 'm-bbb222',
      shortId: 'm-bbb222',
      title: '已有同名笔记',
      kind: 'entry',
      bootMode: 'none',
      isPinned: false,
      envs: [],
      realms: [],
      projects: [],
      runtimes: [],
      topics: [],
      disclosure: null,
      contentPreview: '正文',
      conflict: 'same_title_exists',
      skippedReason: null,
      secretHintLabels: [],
    },
    {
      key: 'k-short-id',
      sourceRef: 'm-ccc333',
      shortId: 'm-ccc333',
      title: '短 ID 冲突项',
      kind: 'entry',
      bootMode: 'none',
      isPinned: false,
      envs: [],
      realms: [],
      projects: [],
      runtimes: [],
      topics: [],
      disclosure: null,
      contentPreview: '正文',
      conflict: 'short_id_exists',
      skippedReason: null,
      secretHintLabels: [],
    },
    {
      key: 'k-skipped',
      sourceRef: 'm-ddd444',
      shortId: 'm-ddd444',
      title: '空正文',
      kind: 'entry',
      bootMode: 'none',
      isPinned: false,
      envs: [],
      realms: [],
      projects: [],
      runtimes: [],
      topics: [],
      disclosure: null,
      contentPreview: '',
      conflict: 'none',
      skippedReason: '正文为空',
      secretHintLabels: [],
    },
  ]

  it('全选可导入排除 same_title_exists 与不可导入项，且严格限定在当前筛选范围内', () => {
    expect(isSafeBulkImportable(sampleItems[0]!)).toBe(true)
    expect(isSafeBulkImportable(sampleItems[1]!)).toBe(false)
    expect(isSafeBulkImportable(sampleItems[2]!)).toBe(true)
    expect(isSafeBulkImportable(sampleItems[3]!)).toBe(false)

    // 在「全部」视图全选：绝不误勾 same_title_exists 与 skippedReason
    const allExcluded = new Set(sampleItems.map((i) => i.key))
    const selectedAll = applyBulkTransferSelection(sampleItems, allExcluded, true)
    expect(selectedAll.has('k-clean-1')).toBe(false)
    expect(selectedAll.has('k-short-id')).toBe(false)
    expect(selectedAll.has('k-same-title')).toBe(true)
    expect(selectedAll.has('k-skipped')).toBe(true)

    // 切到「冲突或跳过」筛选后取消全选，不应影响未展示的正常项 k-clean-1
    const issuesVisible = filterTransferPreviewItems(sampleItems, 'issues', 'skip', selectedAll)
    expect(issuesVisible.map((i) => i.key)).toEqual(['k-same-title', 'k-short-id', 'k-skipped'])
    const afterClearIssues = applyBulkTransferSelection(issuesVisible, selectedAll, false)
    expect(afterClearIssues.has('k-clean-1')).toBe(false)
    expect(afterClearIssues.has('k-short-id')).toBe(true)

    // 在「可导入」筛选下取消勾选正常项后仍保留在列表中便于重新勾选
    const afterUncheckClean = applyBulkTransferSelection([sampleItems[0]!], afterClearIssues, false)
    const importableVisible = filterTransferPreviewItems(
      sampleItems,
      'importable',
      'skip',
      afterUncheckClean,
    )
    expect(importableVisible.map((i) => i.key)).toEqual(['k-clean-1'])
  })

  it('暴露两步导入脏态并接入设置页离页守卫，支持真实拖拽上传与口令显隐切换', () => {
    expect(dataTransferPanel).toContain("defineModel<boolean>('dirty'")
    expect(settingsPage).toContain('v-model:dirty="transferDirty"')
    expect(settingsPage).toContain('transferDirty.value')

    expect(dataTransferPanel).toContain('@dragenter.prevent')
    expect(dataTransferPanel).toContain('@dragover.prevent')
    expect(dataTransferPanel).toContain('@dragleave')
    expect(dataTransferPanel).toContain('@drop.prevent')
    expect(dataTransferPanel).toContain('is-dragging')

    expect(dataTransferPanel).toContain('showExportPassphrase')
    expect(dataTransferPanel).toContain('showExportPassphraseConfirm')
    expect(dataTransferPanel).toContain('showImportPassphrase')
    expect(dataTransferPanel).toContain('showLoreToken')
  })
})
