import type { CredentialMeta } from '@kioku/contracts'
import { describe, expect, it } from 'vitest'
import { createSSRApp, h } from 'vue'
import { renderToString } from 'vue/server-renderer'

import CredentialWorkbench from '../components/CredentialWorkbench.vue'
import MemoryCompactToc from '../components/MemoryCompactToc.vue'
import MemoryNotFoundState from '../components/MemoryNotFoundState.vue'
import {
  clampRailWidth,
  computeMaxRailWidth,
  estimateElasticRailWidth,
  parseStoredRailWidth,
  RAIL_CONTAINER_MIN,
  RAIL_ELASTIC_FALLBACK,
  RAIL_ELASTIC_MAX,
  RAIL_ELASTIC_MIN,
  RAIL_WIDTH_MAX,
  RAIL_WIDTH_MIN,
} from '../readRail'

describe('readRail 辅助轨尺寸换算', () => {
  it('parseStoredRailWidth 仅接受有效区间内的有限数字并四舍五入', () => {
    expect(parseStoredRailWidth(null)).toBeNull()
    expect(parseStoredRailWidth('')).toBeNull()
    expect(parseStoredRailWidth('abc')).toBeNull()
    expect(parseStoredRailWidth('NaN')).toBeNull()
    expect(parseStoredRailWidth(String(RAIL_WIDTH_MIN - 1))).toBeNull()
    expect(parseStoredRailWidth(String(RAIL_WIDTH_MAX + 1))).toBeNull()
    expect(parseStoredRailWidth('240')).toBe(240)
    expect(parseStoredRailWidth('333.6')).toBe(334)
    expect(parseStoredRailWidth('480')).toBe(480)
  })

  it('computeMaxRailWidth 直接基于 content-box 宽度计算上限，不重复扣除容器内边距', () => {
    expect(computeMaxRailWidth(0)).toBe(RAIL_WIDTH_MAX)
    expect(computeMaxRailWidth(-10)).toBe(RAIL_WIDTH_MAX)
    // 恰好达到 960px 宽屏门槛时：960 - 460(主栏下限) - 28(间距) = 472px
    expect(computeMaxRailWidth(RAIL_CONTAINER_MIN)).toBe(472)
    // 达到或超过 1320px 画布上限时封顶于 480px
    expect(computeMaxRailWidth(1320)).toBe(RAIL_WIDTH_MAX)
    expect(computeMaxRailWidth(1920)).toBe(RAIL_WIDTH_MAX)
    // 极窄容器仍保底至最小轨宽 240px
    expect(computeMaxRailWidth(600)).toBe(RAIL_WIDTH_MIN)
  })

  it('clampRailWidth 将宽度约束在最小轨宽与动态上限之间', () => {
    expect(clampRailWidth(180, 400)).toBe(RAIL_WIDTH_MIN)
    expect(clampRailWidth(450, 400)).toBe(400)
    expect(clampRailWidth(320.4, 480)).toBe(320)
  })

  it('estimateElasticRailWidth 在未手动固定宽度时匹配 clamp(296px, 28cqi, 360px)', () => {
    expect(estimateElasticRailWidth(0)).toBe(RAIL_ELASTIC_FALLBACK)
    expect(estimateElasticRailWidth(960)).toBe(RAIL_ELASTIC_MIN)
    expect(estimateElasticRailWidth(1100)).toBe(308)
    expect(estimateElasticRailWidth(1320)).toBe(RAIL_ELASTIC_MAX)
    expect(estimateElasticRailWidth(1800)).toBe(RAIL_ELASTIC_MAX)
    // 窄于门槛时依然不突破动态上限
    expect(estimateElasticRailWidth(760)).toBe(272)
  })
})

describe('阅读辅助组件渲染', () => {
  it('MemoryCompactToc 在常规三栏下渲染紧凑折叠小节目录，在宽屏轨模式下渲染平铺列表', async () => {
    const sections = [
      { heading: '架构概览', displayHeading: '架构概览', charCount: 420 },
      { heading: '权限边界', displayHeading: '权限边界', charCount: 310 },
    ]
    const compactHtml = await renderToString(
      createSSRApp({
        render: () => h(MemoryCompactToc, { sections, variant: 'compact' }),
      }),
    )
    expect(compactHtml).toContain('<details')
    expect(compactHtml).toContain('k-disclosure')
    expect(compactHtml).toContain('小节目录')
    expect(compactHtml).toContain('架构概览')
    expect(compactHtml).toContain('权限边界')

    const railHtml = await renderToString(
      createSSRApp({
        render: () => h(MemoryCompactToc, { sections, variant: 'rail' }),
      }),
    )
    expect(railHtml).not.toContain('<details')
    expect(railHtml).toContain('k-rail-heading')
    expect(railHtml).toContain('架构概览')
  })

  it('MemoryNotFoundState 为悬空断链提供返回上一条与结构检查入口', async () => {
    const html = await renderToString(
      createSSRApp({
        render: () => h(MemoryNotFoundState, { shortId: 'm-999999' }),
      }),
    )
    expect(html).toContain('未找到该记忆')
    expect(html).toContain('m-999999')
    expect(html).toContain('返回上一条')
    expect(html).toContain('打开结构检查')
  })

  it('CredentialWorkbench 阅读态仅挂载单一辅助轨实例', async () => {
    const credential: CredentialMeta = {
      id: '00000000-0000-4000-8000-000000000010',
      slug: 'openai-prod',
      kind: 'api',
      label: 'OpenAI 生产密钥',
      description: '用于生产整理',
      primaryField: 'api_key',
      fieldMeta: [{ name: 'api_key', label: 'API Key', secret: true }],
      allowedRealms: ['work'],
      createdAt: '2026-11-30T10:00:00Z',
      updatedAt: '2026-11-30T10:00:00Z',
    }
    const html = await renderToString(
      createSSRApp({
        render: () =>
          h(CredentialWorkbench, {
            mode: 'read',
            credential,
            hasMasterKey: true,
            knownRealms: ['work'],
            apiKeys: [],
            references: [],
          }),
      }),
    )
    expect(html).toContain('cred-read-rail')
    expect(html).not.toContain('read-below-only')
    expect(html.match(/cred-rail-stack/g)?.length ?? 0).toBe(1)
  })
})
