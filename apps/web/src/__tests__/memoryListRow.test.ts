import type { EntryListItem } from '@kioku/contracts'
import { describe, expect, it } from 'vitest'
import { createSSRApp, h } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { renderToString } from 'vue/server-renderer'

import MemoryListRow from '../components/MemoryListRow.vue'

function makeItem(overrides: Partial<EntryListItem> = {}): EntryListItem {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    shortId: 'm-abc123',
    kind: 'entry',
    title: '测试记忆标题',
    summary: '简短摘要',
    disclosure: null,
    isPinned: false,
    bootMode: 'none',
    topics: ['ops'],
    envs: [],
    realms: [],
    projects: ['kioku'],
    runtimes: [],
    version: 1,
    charCount: 120,
    validTo: null,
    deletedAt: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  }
}

async function renderRow(props: InstanceType<typeof MemoryListRow>['$props']): Promise<string> {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/:pathMatch(.*)*', name: 'memories', component: { render: () => null } }],
  })
  await router.push('/memories')
  await router.isReady()
  const app = createSSRApp({
    render: () => h(MemoryListRow, props),
  })
  app.use(router)
  return renderToString(app)
}

describe('MemoryListRow 批量模式高亮主次', () => {
  it('普通阅读模式高亮当前选中行，批量模式停用阅读反白并仅以 is-batch-selected 标识勾选项', async () => {
    const item = makeItem()

    const readHtml = await renderRow({
      item,
      tab: 'all',
      selectedId: item.shortId,
      batchMode: false,
      batchEligible: true,
      batchSelected: false,
      batchAtMax: false,
    })
    expect(readHtml).toContain('is-selected')
    expect(readHtml).not.toContain('is-batch-selected')

    // 批量模式下：当前阅读行未勾选时不再反白
    const batchUncheckedHtml = await renderRow({
      item,
      tab: 'all',
      selectedId: item.shortId,
      batchMode: true,
      batchEligible: true,
      batchSelected: false,
      batchAtMax: false,
    })
    expect(batchUncheckedHtml).not.toContain('is-selected')
    expect(batchUncheckedHtml).not.toContain('is-batch-selected')

    // 批量模式下：已勾选行带 is-batch-selected 且不带 is-selected
    const batchCheckedHtml = await renderRow({
      item,
      tab: 'all',
      selectedId: item.shortId,
      batchMode: true,
      batchEligible: true,
      batchSelected: true,
      batchAtMax: false,
    })
    expect(batchCheckedHtml).not.toContain('is-selected')
    expect(batchCheckedHtml).toContain('is-batch-selected')
  })

  it('相对时间响应传入时钟 now 更新', async () => {
    const item = makeItem({ updatedAt: '2026-12-02T10:00:00.000Z' })
    const justNowHtml = await renderRow({
      item,
      tab: 'all',
      selectedId: null,
      now: new Date('2026-12-02T10:00:20.000Z'),
      batchMode: false,
      batchEligible: true,
      batchSelected: false,
      batchAtMax: false,
    })
    expect(justNowHtml).toContain('刚刚')

    const minsAgoHtml = await renderRow({
      item,
      tab: 'all',
      selectedId: null,
      now: new Date('2026-12-02T10:05:00.000Z'),
      batchMode: false,
      batchEligible: true,
      batchSelected: false,
      batchAtMax: false,
    })
    expect(minsAgoHtml).toContain('5 分钟前')
  })
})
