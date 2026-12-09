import type { ProposedLinkItem } from '@kioku/contracts'
import { describe, expect, it } from 'vitest'
import { createSSRApp, h } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { renderToString } from 'vue/server-renderer'

import DreamSuggestionLinksList from '../components/DreamSuggestionLinksList.vue'

async function renderLinksList(
  links: ProposedLinkItem[],
  selectedShortIds: string[],
  knownTitles?: Record<string, string>,
  showWritePreview = true,
): Promise<string> {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/:pathMatch(.*)*', name: 'memories', component: { render: () => null } }],
  })
  await router.push('/organize')
  await router.isReady()
  const app = createSSRApp({
    render: () =>
      h(DreamSuggestionLinksList, {
        links,
        selectedShortIds,
        ...(knownTitles ? { knownTitles } : {}),
        showWritePreview,
      }),
  })
  app.use(router)
  return renderToString(app)
}

describe('DreamSuggestionLinksList 关系语境清洗与写入预览对齐', () => {
  it('隐藏通用英文占位关系词、重复标题与自身短 ID，写入预览与后端实际写入一致', async () => {
    const html = await renderLinksList(
      [
        {
          targetShortId: 'm-w679hm',
          targetTitle: '预览与转换链路',
          relation: 'related',
          reason: '仅用于审阅卡片展示的理由',
        },
        {
          targetShortId: 'm-n987qz',
          relation: '服务职责边界',
          reason: '通过 knownTitles 回退消重',
        },
        {
          targetShortId: 'm-p234xy',
          targetTitle: '网络排查清单',
          relation: 'm-p234xy',
          reason: '自身短 ID 不作语境标签',
        },
        {
          targetShortId: 'm-k543ab',
          targetTitle: '架构排错手册',
          relation: '排错对照',
          reason: '排障时对照查看',
        },
      ],
      ['m-w679hm', 'm-n987qz', 'm-p234xy', 'm-k543ab'],
      { 'm-n987qz': '服务职责边界' },
      true,
    )

    // 通用英文占位词、重复标题与自身短 ID 均不展示为标签，也不写入预览
    expect(html).not.toContain('>related<')
    expect(html).not.toContain('[[m-w679hm|related]]')
    expect(html).not.toContain('[[m-n987qz|服务职责边界]]')
    expect(html).not.toContain('[[m-p234xy|m-p234xy]]')
    // knownTitles 回退解析出目标标题
    expect(html).toContain('服务职责边界')
    // 审批理由只留在卡片说明区，不混入正文写入预览
    expect(html).toContain('仅用于审阅卡片展示的理由')
    expect(html).toContain(
      '+ - [[m-w679hm]]\n+ - [[m-n987qz]]\n+ - [[m-p234xy]]\n+ - [[m-k543ab|排错对照]]',
    )
    // 有意义的语境标签仍正常展示
    expect(html).toContain('排错对照')
  })
})
