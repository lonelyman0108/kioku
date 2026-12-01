import { CREDENTIAL_KINDS, CREDENTIAL_TEMPLATES, type DreamSuggestionView } from '@kioku/contracts'
import { describe, expect, it } from 'vitest'

import { partitionCrossSuggestions } from '../components/SingleTidyDrawer.vue'
import {
  CREDENTIAL_SHAPE_ORDER,
  credentialFieldDisplayLabel,
  credentialFieldLabel,
  credentialKindLabels,
  credentialShapeIcons,
  credentialShapeLabels,
  dreamOutcomeLabels,
  entryTabLabels,
  eventTypeLabels,
  formatActorLabel,
  getCredentialShape,
  resolveActorDisplay,
} from '../labels'

function makeSuggestion(id: string, shortIds: string[]): DreamSuggestionView {
  return {
    id,
    kind: 'update',
    entryIds: shortIds.map((_, idx) => `00000000-0000-4000-8000-00000000000${idx + 1}`),
    entryVersions: shortIds.map(() => 1),
    keepId: null,
    entries: shortIds.map((shortId, idx) => ({
      id: `00000000-0000-4000-8000-00000000000${idx + 1}`,
      shortId,
      kind: 'entry',
      title: `记忆 ${shortId}`,
      summary: null,
      content: '正文内容',
      disclosure: null,
      isPinned: false,
      envs: [],
      realms: [],
      projects: [],
      runtimes: [],
      topics: [],
      version: 1,
      updatedAt: '2026-11-28T00:00:00.000Z',
    })),
    proposedTitle: null,
    proposedContent: '更新后的正文内容',
    proposedDisclosure: null,
    proposedTopics: null,
    proposedEnvs: null,
    proposedRealms: null,
    proposedProjects: null,
    proposedRuntimes: null,
    reason: '发现需要同步修订的内容',
    status: 'pending',
    createdAt: '2026-11-28T00:00:00.000Z',
    decidedAt: null,
  }
}

describe('导航视图与事件标签规范', () => {
  it('记忆顶层全部标签对称使用「全部记忆」，历史回滚事件使用「还原」', () => {
    expect(entryTabLabels.all).toBe('全部记忆')
    expect(eventTypeLabels.restore).toBe('还原')
    expect(eventTypeLabels.undelete).toBe('恢复')
  })

  it('整理结果标签以 labels.ts 为单一真源，凭据模板与界面标签双源对齐', () => {
    expect(dreamOutcomeLabels.partial).toBe('部分失败')
    expect(dreamOutcomeLabels.skipped).toBe('无变更')
    for (const kind of CREDENTIAL_KINDS) {
      expect(CREDENTIAL_TEMPLATES[kind].label).toBe(credentialKindLabels[kind])
      for (const field of CREDENTIAL_TEMPLATES[kind].fields) {
        expect(credentialFieldLabel(kind, field.name)).toBe(field.label)
      }
    }
    expect(CREDENTIAL_TEMPLATES.secret.label).toBe('通用单值')
    expect(CREDENTIAL_TEMPLATES.api.label).toBe('API 凭据')
    expect(CREDENTIAL_TEMPLATES.ssh.label).toBe('SSH 密钥')
    expect(credentialFieldLabel('secret', 'value')).toBe('凭据值')
    expect(credentialFieldLabel('api', 'api_secret')).toBe('签名密钥')

    expect(CREDENTIAL_SHAPE_ORDER).toEqual(['single', 'multi'])
    expect(credentialShapeLabels.single).toBe('单值凭据')
    expect(credentialShapeLabels.multi).toBe('多字段凭据')
    expect(credentialShapeIcons.single).toBeTruthy()
    expect(credentialShapeIcons.multi).toBeTruthy()
    expect(getCredentialShape({ fieldMeta: [{ name: 'value', secret: true }] })).toBe('single')
    expect(
      getCredentialShape({
        fieldMeta: [
          { name: 'username', secret: false },
          { name: 'password', secret: true },
        ],
      }),
    ).toBe('multi')
    expect(credentialFieldDisplayLabel('token')).toBe('访问令牌')
    expect(credentialFieldDisplayLabel('url', 'Login URL')).toBe('登录地址')
    expect(credentialFieldDisplayLabel('custom_key', '自定义标签')).toBe('自定义标签')
    expect(credentialFieldDisplayLabel('custom_key')).toBe('custom_key')
  })
})

describe('操作来源兜底解析', () => {
  it('将 tidy:single 解析为本人 · 规范整理并归入 self 分组', () => {
    expect(resolveActorDisplay('tidy:single')).toEqual({
      kind: 'console',
      label: '本人 · 规范整理',
      group: 'self',
    })
    expect(resolveActorDisplay('  TIDY:SINGLE  ')).toEqual({
      kind: 'console',
      label: '本人 · 规范整理',
      group: 'self',
    })
    expect(formatActorLabel('tidy:single')).toBe('本人 · 规范整理')
  })
})

describe('单条查重与关联建议分组', () => {
  it('按是否包含当前锚点记忆拆分直接建议与关联记忆修订建议', () => {
    const directSingle = makeSuggestion('10000000-0000-4000-8000-000000000001', ['m-aaaa11'])
    const directMerge = makeSuggestion('10000000-0000-4000-8000-000000000002', [
      'm-aaaa11',
      'm-bbbb22',
    ])
    const relatedOld = makeSuggestion('10000000-0000-4000-8000-000000000003', ['m-cccc33'])
    const relatedAnother = makeSuggestion('10000000-0000-4000-8000-000000000004', ['m-dddd44'])

    const grouped = partitionCrossSuggestions(
      [directSingle, relatedOld, directMerge, relatedAnother],
      'm-aaaa11',
    )

    expect(grouped.direct.map((s) => s.id)).toEqual([directSingle.id, directMerge.id])
    expect(grouped.related.map((s) => s.id)).toEqual([relatedOld.id, relatedAnother.id])
  })

  it('仅有关联记忆修订建议时直接建议为空数组', () => {
    const relatedOnly = makeSuggestion('10000000-0000-4000-8000-000000000005', ['m-eeee55'])
    const grouped = partitionCrossSuggestions([relatedOnly], 'm-aaaa11')
    expect(grouped.direct).toEqual([])
    expect(grouped.related).toEqual([relatedOnly])
  })
})
