import { DreamModeScheduleState, InboxResponse, OrganizeModelSummary } from '@kioku/contracts'
import { describe, expect, it } from 'vitest'

import { emptyModelBindings, resolveCatalogSlot, type StoredModelCatalog } from '../../models/store'
import {
  computeNextDreamRunAt,
  DREAM_CRON_MINUTE,
  enrichDreamSchedules,
  isModeScheduleDue,
  summarizeOrganizeModel,
} from '../dreamSchedule'

describe('定时整理下次计划时间与模型摘要', () => {
  describe('computeNextDreamRunAt', () => {
    it('已关闭定时一律返回 null', () => {
      expect(
        computeNextDreamRunAt(
          { enabled: false, intervalHours: 24, lastRunAt: null },
          new Date('2026-11-30T10:15:00.000Z'),
        ),
      ).toBeNull()
      expect(
        computeNextDreamRunAt(
          {
            enabled: false,
            intervalHours: 24,
            lastRunAt: '2026-11-29T10:41:00.000Z',
          },
          new Date('2026-11-30T10:15:00.000Z'),
        ),
      ).toBeNull()
    })

    it('从未运行时命中当前时间之后的最近一个 :41 巡检点', () => {
      expect(DREAM_CRON_MINUTE).toBe(41)
      // 10:15 -> 当小时 10:41
      expect(
        computeNextDreamRunAt(
          { enabled: true, intervalHours: 24, lastRunAt: null },
          new Date('2026-11-30T10:15:00.000Z'),
        ),
      ).toBe('2026-11-30T10:41:00.000Z')
      // 10:42 -> 下一小时 11:41
      expect(
        computeNextDreamRunAt(
          { enabled: true, intervalHours: 24, lastRunAt: null },
          new Date('2026-11-30T10:42:00.000Z'),
        ),
      ).toBe('2026-11-30T11:41:00.000Z')
      // 23:50 -> 次日 00:41
      expect(
        computeNextDreamRunAt(
          { enabled: true, intervalHours: 24, lastRunAt: null },
          new Date('2026-11-30T23:50:00.000Z'),
        ),
      ).toBe('2026-12-01T00:41:00.000Z')
    })

    it('未到期且跨整点时按 dueAt 向上对齐到最近 :41 巡检点', () => {
      // 上次 10:10，间隔 24h -> 到期 次日 10:10 -> 命中 次日 10:41
      expect(
        computeNextDreamRunAt(
          {
            enabled: true,
            intervalHours: 24,
            lastRunAt: '2026-11-30T10:10:00.000Z',
          },
          new Date('2026-11-30T12:00:00.000Z'),
        ),
      ).toBe('2026-12-01T10:41:00.000Z')

      // 上次 10:50，间隔 24h -> 到期 次日 10:50（已过 10:41）-> 跨整点命中 次日 11:41
      const next = computeNextDreamRunAt(
        {
          enabled: true,
          intervalHours: 24,
          lastRunAt: '2026-11-30T10:50:00.000Z',
        },
        new Date('2026-11-30T12:00:00.000Z'),
      )
      expect(next).toBe('2026-12-01T11:41:00.000Z')
      // 核对与 isModeScheduleDue 口径一致：前一个 :41 尚未到期，命中点恰好到期
      expect(
        isModeScheduleDue(
          { enabled: true, intervalHours: 24, lastRunAt: '2026-11-30T10:50:00.000Z' },
          new Date('2026-12-01T10:41:00.000Z'),
        ),
      ).toBe(false)
      expect(
        isModeScheduleDue(
          { enabled: true, intervalHours: 24, lastRunAt: '2026-11-30T10:50:00.000Z' },
          new Date(next!),
        ),
      ).toBe(true)
    })

    it('已到期时立刻命中当前时间之后的下一个 :41 巡检点', () => {
      // 上次 3 天前，间隔 24h（已逾期），当前 14:20 -> 命中 14:41
      expect(
        computeNextDreamRunAt(
          {
            enabled: true,
            intervalHours: 24,
            lastRunAt: '2026-11-27T08:00:00.000Z',
          },
          new Date('2026-11-30T14:20:00.000Z'),
        ),
      ).toBe('2026-11-30T14:41:00.000Z')

      // 当前 14:45 -> 命中 15:41
      expect(
        computeNextDreamRunAt(
          {
            enabled: true,
            intervalHours: 24,
            lastRunAt: '2026-11-27T08:00:00.000Z',
          },
          new Date('2026-11-30T14:45:00.000Z'),
        ),
      ).toBe('2026-11-30T15:41:00.000Z')
    })

    it('刚好 :41:00.000Z 边界与超过 1ms 边界精确区分', () => {
      // dueAt 刚好落在一小时的 :41:00.000Z -> 当场命中该 :41
      const exactDue = computeNextDreamRunAt(
        {
          enabled: true,
          intervalHours: 1,
          lastRunAt: '2026-11-30T09:41:00.000Z',
        },
        new Date('2026-11-30T10:00:00.000Z'),
      )
      expect(exactDue).toBe('2026-11-30T10:41:00.000Z')
      expect(
        isModeScheduleDue(
          { enabled: true, intervalHours: 1, lastRunAt: '2026-11-30T09:41:00.000Z' },
          new Date(exactDue!),
        ),
      ).toBe(true)

      // dueAt 超过 :41 哪怕 1ms -> 滚到下一小时 :41
      expect(
        computeNextDreamRunAt(
          {
            enabled: true,
            intervalHours: 1,
            lastRunAt: '2026-11-30T09:41:00.001Z',
          },
          new Date('2026-11-30T10:00:00.000Z'),
        ),
      ).toBe('2026-11-30T11:41:00.000Z')

      // now 刚好在 :41:00.000Z 且从未运行 -> 命中该 :41；超过 1ms 则滚到下一小时 :41
      expect(
        computeNextDreamRunAt(
          { enabled: true, intervalHours: 24, lastRunAt: null },
          new Date('2026-11-30T10:41:00.000Z'),
        ),
      ).toBe('2026-11-30T10:41:00.000Z')
      expect(
        computeNextDreamRunAt(
          { enabled: true, intervalHours: 24, lastRunAt: null },
          new Date('2026-11-30T10:41:00.001Z'),
        ),
      ).toBe('2026-11-30T11:41:00.000Z')
    })

    it('enrichDreamSchedules 为三种模式分别填充 nextRunAt 并通过契约校验', () => {
      const now = new Date('2026-11-30T08:15:00.000Z')
      const enriched = enrichDreamSchedules(
        {
          standard: { enabled: true, intervalHours: 24, lastRunAt: '2026-11-30T06:00:00.000Z' },
          crossMemory: { enabled: true, intervalHours: 168, lastRunAt: null },
          tidy: { enabled: false, intervalHours: 72, lastRunAt: '2026-11-28T01:00:00.000Z' },
        },
        now,
      )

      expect(DreamModeScheduleState.parse(enriched.standard)).toEqual({
        enabled: true,
        intervalHours: 24,
        lastRunAt: '2026-11-30T06:00:00.000Z',
        nextRunAt: '2026-12-01T06:41:00.000Z',
      })
      expect(DreamModeScheduleState.parse(enriched.crossMemory)).toEqual({
        enabled: true,
        intervalHours: 168,
        lastRunAt: null,
        nextRunAt: '2026-11-30T08:41:00.000Z',
      })
      expect(DreamModeScheduleState.parse(enriched.tidy)).toEqual({
        enabled: false,
        intervalHours: 72,
        lastRunAt: '2026-11-28T01:00:00.000Z',
        nextRunAt: null,
      })
    })
  })

  describe('summarizeOrganizeModel', () => {
    it('未配置或引用失效时返回未配置摘要', () => {
      const emptyCatalog: StoredModelCatalog = {
        providers: [],
        bindings: emptyModelBindings(),
      }
      expect(
        OrganizeModelSummary.parse(
          summarizeOrganizeModel(resolveCatalogSlot(emptyCatalog, 'organize')),
        ),
      ).toEqual({
        configured: false,
        providerName: null,
        providerEnabled: false,
        model: null,
        label: null,
        reasoningEffort: 'default',
      })

      // 指向不存在的模型时同样回落为未配置
      const danglingCatalog: StoredModelCatalog = {
        providers: [],
        bindings: {
          ...emptyModelBindings(),
          organize: {
            modelRef: { providerId: 'p_gone', modelId: 'm_gone' },
            reasoningEffort: 'high',
          },
        },
      }
      expect(summarizeOrganizeModel(resolveCatalogSlot(danglingCatalog, 'organize'))).toEqual({
        configured: false,
        providerName: null,
        providerEnabled: false,
        model: null,
        label: null,
        reasoningEffort: 'default',
      })
    })

    it('所属渠道停用时保留模型信息并标记 providerEnabled 为 false', () => {
      const catalog: StoredModelCatalog = {
        providers: [
          {
            id: 'p_backup',
            name: '备用网关',
            baseUrl: 'https://api.example.com/v1',
            enabled: false,
            apiKey: null,
            models: [{ id: 'm_chat', kind: 'chat_llm', model: 'gpt-4o-mini', label: '轻快整理' }],
          },
        ],
        bindings: {
          ...emptyModelBindings(),
          organize: {
            modelRef: { providerId: 'p_backup', modelId: 'm_chat' },
            reasoningEffort: 'low',
          },
        },
      }

      expect(
        OrganizeModelSummary.parse(summarizeOrganizeModel(resolveCatalogSlot(catalog, 'organize'))),
      ).toEqual({
        configured: true,
        providerName: '备用网关',
        providerEnabled: false,
        model: 'gpt-4o-mini',
        label: '轻快整理',
        reasoningEffort: 'low',
      })
    })

    it('正常配置时映射渠道名、模型 ID、展示别名与思考等级，并兼容无别名情况', () => {
      const withLabel: StoredModelCatalog = {
        providers: [
          {
            id: 'p_main',
            name: '主力网关',
            baseUrl: 'https://api.example.com/v1',
            enabled: true,
            apiKey: null,
            models: [
              { id: 'm_pro', kind: 'chat_llm', model: 'gpt-5-mini', label: '深度整理主力' },
              { id: 'm_plain', kind: 'chat_llm', model: 'qwen3:32b', label: '   ' },
            ],
          },
        ],
        bindings: {
          ...emptyModelBindings(),
          organize: {
            modelRef: { providerId: 'p_main', modelId: 'm_pro' },
            reasoningEffort: 'medium',
          },
        },
      }

      const summaryWithLabel = summarizeOrganizeModel(resolveCatalogSlot(withLabel, 'organize'))
      expect(OrganizeModelSummary.parse(summaryWithLabel)).toEqual({
        configured: true,
        providerName: '主力网关',
        providerEnabled: true,
        model: 'gpt-5-mini',
        label: '深度整理主力',
        reasoningEffort: 'medium',
      })

      const withoutLabel: StoredModelCatalog = {
        ...withLabel,
        bindings: {
          ...withLabel.bindings,
          organize: {
            modelRef: { providerId: 'p_main', modelId: 'm_plain' },
            reasoningEffort: 'default',
          },
        },
      }
      expect(summarizeOrganizeModel(resolveCatalogSlot(withoutLabel, 'organize'))).toEqual({
        configured: true,
        providerName: '主力网关',
        providerEnabled: true,
        model: 'qwen3:32b',
        label: null,
        reasoningEffort: 'default',
      })

      // 完整 InboxResponse 契约解析校验
      expect(
        InboxResponse.parse({
          items: [],
          pendingCount: 0,
          tidyPendingCount: 3,
          dreamState: {
            enabled: true,
            intervalHours: 24,
            schedules: enrichDreamSchedules(
              {
                standard: { enabled: true, intervalHours: 24, lastRunAt: null },
                crossMemory: { enabled: false, intervalHours: 168, lastRunAt: null },
                tidy: { enabled: false, intervalHours: 72, lastRunAt: null },
              },
              new Date('2026-11-30T08:00:00.000Z'),
            ),
            running: false,
            progress: null,
            lastRunAt: null,
            lastOutcome: null,
            lastError: null,
            recentRuns: [],
          },
          organizeModel: summaryWithLabel,
        }).organizeModel.model,
      ).toBe('gpt-5-mini')
    })
  })
})
