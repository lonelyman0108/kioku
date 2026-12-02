import { describe, expect, it } from 'vitest'

import { collectCreateBootWarnings, validateEntryCreateDraft } from '../entryDraft'
import { t } from '../i18n'

describe('新建记忆草稿校验与常驻提示', () => {
  const baseDraft = {
    title: '项目部署约定',
    summary: '记录常用容器更新顺序',
    content: '正文内容',
    disclosure: '',
    topics: ['docker'],
    validTo: '',
  }

  it('validateEntryCreateDraft 正常放行合法草稿并在超限或空白正文时给出提示', () => {
    expect(validateEntryCreateDraft(baseDraft)).toBeNull()
    expect(validateEntryCreateDraft({ ...baseDraft, content: '   ' })).toBeNull()
    expect(
      validateEntryCreateDraft({ ...baseDraft, content: '   ' }, { requireContent: true }),
    ).toBe(t('memories.capture.contentRequired'))
    expect(validateEntryCreateDraft({ ...baseDraft, topics: ['bad topic!'] })).toBeTruthy()
    expect(validateEntryCreateDraft({ ...baseDraft, validTo: '2020-01-01T00:00' })).toBeTruthy()
  })

  it('collectCreateBootWarnings 在全文常驻超长或缺少概要时输出告警并支持跳过缺概要提示', () => {
    const longContent = 'a'.repeat(3000)
    const scope = { envs: [], realms: [], projects: [], runtimes: [] }

    const fullWarnings = collectCreateBootWarnings({
      title: '长文档',
      summary: '',
      content: longContent,
      bootMode: 'full',
      scope,
    })
    expect(fullWarnings.map((w) => w.code)).toContain('pinned_oversized')
    expect(fullWarnings.map((w) => w.code)).toContain('pinned_missing_summary')

    const captureOnlyWarnings = collectCreateBootWarnings(
      {
        title: '长文档',
        summary: '',
        content: longContent,
        bootMode: 'full',
        scope,
      },
      { includeMissingSummary: false },
    )
    expect(captureOnlyWarnings.map((w) => w.code)).toEqual(['pinned_oversized'])

    expect(
      collectCreateBootWarnings({
        title: '普通记忆',
        summary: '',
        content: '短内容',
        bootMode: 'none',
        scope,
      }),
    ).toEqual([])
  })
})
