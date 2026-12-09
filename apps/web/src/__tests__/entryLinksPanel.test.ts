import type { EntryLinkNeighbor } from '@kioku/contracts'
import { describe, expect, it } from 'vitest'
import { createSSRApp, h } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { renderToString } from 'vue/server-renderer'

import EntryLinksPanel from '../components/EntryLinksPanel.vue'

async function renderPanel(
  outboundLinks: EntryLinkNeighbor[],
  backlinks: EntryLinkNeighbor[] = [],
  currentTitle?: string | null,
): Promise<string> {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/:pathMatch(.*)*', name: 'memories', component: { render: () => null } }],
  })
  await router.push('/memories')
  await router.isReady()
  const app = createSSRApp({
    render: () =>
      h(EntryLinksPanel, {
        outboundLinks,
        backlinks,
        ...(currentTitle !== undefined ? { currentTitle } : {}),
      }),
  })
  app.use(router)
  return renderToString(app)
}

describe('EntryLinksPanel 链接语境消重', () => {
  it('出链比对目标标题、反链比对当前记忆标题消重，并保留有意义的语境与摘录', async () => {
    const htmlSameNoSnippet = await renderPanel([
      {
        shortId: 'm-234abc',
        title: 'Deploy Guide',
        kind: 'entry',
        direction: 'outgoing',
        relation: '  deploy   guide ',
        contextSnippet: null,
      },
    ])
    expect(htmlSameNoSnippet).toContain('Deploy Guide')
    expect(htmlSameNoSnippet).not.toContain('link-relation')
    expect(htmlSameNoSnippet).not.toContain('link-context')

    const htmlSameWithSnippet = await renderPanel([
      {
        shortId: 'm-234def',
        title: '统一数据层指南',
        kind: 'entry',
        direction: 'outgoing',
        relation: '统一数据层指南',
        contextSnippet: '部署前先核对数据层迁移步骤',
      },
    ])
    expect(htmlSameWithSnippet).toContain('统一数据层指南')
    expect(htmlSameWithSnippet).not.toContain('link-relation')
    expect(htmlSameWithSnippet).toContain('部署前先核对数据层迁移步骤')

    const htmlDistinct = await renderPanel(
      [
        {
          shortId: 'm-234ghi',
          title: '统一数据层指南',
          kind: 'entry',
          direction: 'outgoing',
          relation: '迁移前必读',
          contextSnippet: null,
        },
      ],
      [
        {
          shortId: 'm-234jkl',
          title: '仓库与工程规范',
          kind: 'entry',
          direction: 'incoming',
          relation: '  本机开发避坑指南  ',
          contextSnippet: null,
        },
        {
          shortId: 'm-234mno',
          title: '发布流程总览',
          kind: 'entry',
          direction: 'incoming',
          relation: '上线前复核',
          contextSnippet: null,
        },
      ],
      '本机开发避坑指南',
    )
    expect(htmlDistinct).toMatch(/<span class="link-relation"[^>]*>迁移前必读<\/span>/)
    expect(htmlDistinct).toContain('仓库与工程规范')
    expect(htmlDistinct).not.toContain('本机开发避坑指南')
    expect(htmlDistinct).toMatch(/<span class="link-relation"[^>]*>上线前复核<\/span>/)

    const htmlPlaceholder = await renderPanel([
      {
        shortId: 'm-234pqr',
        title: '镜像发布与部署',
        kind: 'entry',
        direction: 'outgoing',
        relation: 'related',
        contextSnippet: null,
      },
    ])
    expect(htmlPlaceholder).toContain('镜像发布与部署')
    expect(htmlPlaceholder).not.toContain('link-relation')
    expect(htmlPlaceholder).not.toContain('related')
  })
})
