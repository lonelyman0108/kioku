import { afterEach, describe, expect, it, vi } from 'vitest'
import { computed, createSSRApp, h } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { renderToString } from 'vue/server-renderer'

import {
  buildKeyTraits,
  filterProjectOptions,
  formatFocusSummary,
  PREVIEW_BUCKET_LABELS,
} from '../components/bootPreviewModel'
import LocaleSwitch, {
  buildLocaleMenuItems,
  LOCALE_PREFERENCE_OPTIONS,
} from '../components/LocaleSwitch.vue'
import SecretAlertBox from '../components/SecretAlertBox.vue'
import { formatProbeMessage } from '../components/SettingsPaneShell.vue'
import ListFilterBar from '../components/ui/ListFilterBar.vue'
import ShortIdLine from '../components/ui/ShortIdLine.vue'
import {
  confirmDiscardDraft,
  DISCARD_LOGOUT_OPTIONS,
  resolveUnsavedConfirm,
  unsavedConfirmState,
} from '../composables/unsavedChanges'
import { COLOR_PREFERENCES } from '../composables/useColorPreference'
import { SETTINGS_SUBPAGES } from '../composables/useConsoleSearch'
import {
  localizeSecretMatchLabel,
  suggestCapturePreset,
  validateCredentialEditRows,
} from '../credentials'
import { diffEntrySnapshots, formatHunkJumpAnnouncement } from '../diff'
import { HISTORY_INSPECT_TABS, lifecycleEmptyDiffNote } from '../historyTimeline'
import { setLocalePreference, syncLocaleFromStorage } from '../i18n'
import {
  buildActiveKeyFilterPills,
  buildKeyFilterOptions,
  createDefaultKeyFilter,
} from '../keyFilters'
import {
  bootModeLabels,
  credentialFieldLabel,
  dreamKindLabels,
  dreamModeLabels,
  dreamOutcomeLabels,
  entryTabLabels,
  eventTypeLabels,
  resolveActorDisplay,
} from '../labels'
import { collectModelUsageConfigChanges, validatePricingDraft } from '../modelUsage'
import { formatBatchApplyToast } from '../organize'
import { installGuards, resolveRouteTitle, routes, setupLost } from '../routes'
import { RUNTIME_NAMES, RUNTIME_OPTIONS, runtimeHint } from '../runtimes'
import { checkRows, lockedHint, SSL_MODE_ITEMS, summaryFacts, VERDICT_NAMES } from '../setup'
import { formatDreamTaskScope, isCascadeAbortedRun, isPlainCancelReason } from '../taskCenter'
import { formatRelative, formatScheduledTime, formatScheduleInterval, formatTime } from '../time'
import { analyzeTitleHint, appendExtractedChangeNote } from '../titleHint'
import { trimLoreBackup } from '../transfer'
import { parseUserAgent } from '../userAgent'

afterEach(() => {
  resolveUnsavedConfirm(false)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  setupLost()
  syncLocaleFromStorage()
})

describe('响应式标签字典与选项数组三语联动', () => {
  it('labels、runtimes、theme、unsaved、search、setup、history、bootPreview 随语言切换实时响应', () => {
    const tabAll = computed(() => entryTabLabels.all)
    const dreamPartial = computed(() => dreamOutcomeLabels.partial)
    const themeSystem = computed(() => COLOR_PREFERENCES[0]!.label)
    const logoutTitle = computed(() => DISCARD_LOGOUT_OPTIONS.title)
    const settingsKeys = computed(() => SETTINGS_SUBPAGES[0]!.label)
    const historyDiff = computed(() => HISTORY_INSPECT_TABS[0]!.label)
    const previewExact = computed(() => PREVIEW_BUCKET_LABELS.exact)
    const runtimeMcp = computed(() => RUNTIME_NAMES.mcp)
    const sslDisable = computed(() => SSL_MODE_ITEMS[0]!.label)
    const verdictPassed = computed(() => VERDICT_NAMES.passed)

    expect(tabAll.value).toBe('全部记忆')
    expect(dreamPartial.value).toBe('部分失败')
    expect(themeSystem.value).toBe('跟随系统')
    expect(logoutTitle.value).toBe('放弃未保存修改并退出登录？')
    expect(settingsKeys.value).toBe('设置 · 终端与密钥')
    expect(historyDiff.value).toBe('变更')
    expect(previewExact.value).toBe('当前场景命中')
    expect(runtimeMcp.value).toBe('MCP 客户端')
    expect(sslDisable.value).toBe('disable（不加密）')
    expect(verdictPassed.value).toBe('通过')

    setLocalePreference('en')
    expect(tabAll.value).toBe('All memories')
    expect(dreamPartial.value).toBe('Partial failure')
    expect(dreamModeLabels.cross_memory).toBe('Dedupe & link')
    expect(dreamKindLabels.distill_episode).toBe('Distill summary')
    expect(bootModeLabels.none).toBe('On-demand')
    expect(eventTypeLabels.restore).toBe('Restored')
    expect(eventTypeLabels.undelete).toBe('Recovered')
    expect(credentialFieldLabel('login', 'url')).toBe('Login URL')
    expect(credentialFieldLabel('database', 'url')).toBe('Connection URL')
    expect(resolveActorDisplay('console').label).toBe('Owner · Console')
    expect(themeSystem.value).toBe('System')
    expect(logoutTitle.value).toBe('Discard unsaved changes and sign out?')
    expect(settingsKeys.value).toBe('Settings · Clients & Keys')
    expect(historyDiff.value).toBe('Changes')
    expect(previewExact.value).toBe('Exact scene match')
    expect(runtimeMcp.value).toBe('MCP Client')
    expect(runtimeHint('claudecode')).toBe('CLI hooks · MCP')
    expect(RUNTIME_OPTIONS.find((o) => o.value === 'generic')?.label).toBe('Generic Client')
    expect(sslDisable.value).toBe('disable (unencrypted)')
    expect(verdictPassed.value).toBe('Passed')

    setLocalePreference('zh-TW')
    expect(tabAll.value).toBe('全部記憶')
    expect(dreamPartial.value).toBe('部分失敗')
    expect(dreamModeLabels.cross_memory).toBe('查重與關聯')
    expect(bootModeLabels.full).toBe('全文常駐')
    expect(credentialFieldLabel('login', 'url')).toBe('登入位址')
    expect(resolveActorDisplay('console').label).toBe('本人 · 主控台')
    expect(themeSystem.value).toBe('跟隨系統')
    expect(logoutTitle.value).toBe('放棄未儲存修改並登出？')
    expect(settingsKeys.value).toBe('設定 · 終端與金鑰')
    expect(historyDiff.value).toBe('變更')
    expect(previewExact.value).toBe('目前場景命中')
    expect(runtimeMcp.value).toBe('MCP 用戶端')
    expect(sslDisable.value).toBe('disable（不加密）')
    expect(verdictPassed.value).toBe('通過')
  })

  it('confirmDiscardDraft 在非简中环境下使用当前语言默认文案', async () => {
    setLocalePreference('en')
    const p = confirmDiscardDraft()
    expect(unsavedConfirmState.title).toBe('Discard unsaved changes?')
    expect(unsavedConfirmState.confirmLabel).toBe('Discard and leave')
    expect(unsavedConfirmState.cancelLabel).toBe('Keep editing')
    resolveUnsavedConfirm(false)
    await expect(p).resolves.toBe(false)
  })
})

describe('时间与共享工具函数三语输出', () => {
  it('time.ts 在英文与繁中下正确输出定时周期、计划时间与相对时间', () => {
    const now = new Date('2026-11-30T15:30:00')
    setLocalePreference('en')
    expect(formatScheduleInterval(1)).toBe('Every hour')
    expect(formatScheduleInterval(24)).toBe('Every 24 hours')
    expect(formatScheduleInterval(48)).toBe('Every 2 days')
    expect(formatScheduledTime('2026-11-30T15:00:00', now)).toBe('Due soon')
    expect(formatScheduledTime('2026-11-30T16:41:00', now)).toBe('Today 16:41')
    expect(formatScheduledTime('2026-12-01T09:41:00', now)).toBe('Tomorrow 09:41')
    expect(formatRelative(new Date(now.getTime() - 20_000).toISOString(), now)).toBe('Just now')
    expect(formatRelative(new Date(now.getTime() - 5 * 60_000).toISOString(), now)).toBe('5m ago')
    expect(formatRelative(new Date(now.getTime() - 3 * 3_600_000).toISOString(), now)).toBe(
      '3h ago',
    )
    expect(formatRelative(new Date(now.getTime() - 2 * 86_400_000).toISOString(), now)).toBe(
      '2d ago',
    )
    expect(formatTime('2026-11-30T15:30:00Z')).toBe(
      new Date('2026-11-30T15:30:00Z').toLocaleString('en-US'),
    )

    setLocalePreference('zh-TW')
    expect(formatScheduleInterval(24)).toBe('每 24 小時')
    expect(formatScheduledTime('2026-11-30T15:00:00', now)).toBe('即將執行')
    expect(formatRelative(new Date(now.getTime() - 5 * 60_000).toISOString(), now)).toBe('5 分鐘前')
  })

  it('diff、history、organize、setup、transfer、titleHint、credentials、keyFilters、taskCenter、modelUsage、bootPreview、userAgent 支持三语', () => {
    setLocalePreference('en')

    expect(formatHunkJumpAnnouncement(2, 0, 3, 1)).toBe('Change 1 of 3 (wrapped to 1)')
    expect(
      diffEntrySnapshots(
        {
          version: 1,
          kind: 'entry',
          title: '',
          summary: null,
          content: '',
          disclosure: null,
          isPinned: false,
          bootMode: 'none',
          topics: [],
          envs: [],
          realms: [],
          projects: [],
          runtimes: [],
          validTo: null,
        },
        {
          version: 2,
          kind: 'entry',
          title: 'Rules',
          summary: null,
          content: '',
          disclosure: null,
          isPinned: true,
          bootMode: 'full',
          topics: ['a', 'b'],
          envs: [],
          realms: [],
          projects: [],
          runtimes: [],
          validTo: null,
        },
      )[0],
    ).toMatchObject({ label: 'Title', before: 'Not set', after: 'Rules' })

    expect(lifecycleEmptyDiffNote('delete', false)).toContain('trash')
    expect(
      formatBatchApplyToast({
        results: [],
        appliedCount: 2,
        rebasedCount: 0,
        alreadySatisfiedCount: 0,
        failedCount: 0,
      }).title,
    ).toBe('Applied 2 safe suggestions')

    expect(
      checkRows({
        failure: 'auth_failed',
        role: null,
        extensions: [],
        existing: null,
        accounts: null,
        unrelatedTables: 0,
        problems: [{ code: 'connection' }],
        ready: false,
      })[0],
    ).toMatchObject({
      label: 'Connection',
      value: 'Authentication failed',
      detail: 'Check the username and password.',
    })
    expect(
      summaryFacts(
        {
          host: 'db',
          port: 5432,
          database: 'kioku',
          username: 'kioku',
          passwordSet: true,
          ssl: 'disable',
        },
        'env',
      )[0]?.[0],
    ).toMatchObject({ label: 'Source', value: 'DATABASE_URL environment variable' })
    expect(lockedHint('env')).toContain('DATABASE_URL')

    expect(() => trimLoreBackup({})).toThrow('Not a Lore export file')
    expect(analyzeTitleHint('Architecture (2026-10-01 update)', '', 'create').message).toContain(
      'stable topic name',
    )
    expect(appendExtractedChangeNote('Port change', '2026-10-01')).toBe('Port change; 2026-10-01')

    expect(validateCredentialEditRows([], { plainLoading: true })).toContain(
      'Loading non-sensitive',
    )
    expect(localizeSecretMatchLabel('私钥块')).toBe('Private key block')
    expect(
      suggestCapturePreset({
        label: 'GitHub 令牌',
        kind: 'api',
        start: 0,
        end: 10,
        match: 'ghp_12345678901234567890',
        suggestedField: 'token',
      }).label,
    ).toBe('GitHub token')

    expect(parseUserAgent('')).toEqual({ label: 'Unknown browser', deviceKind: 'unknown' })
    expect(
      buildActiveKeyFilterPills({ ...createDefaultKeyFilter(), permission: 'readonly' })[0]?.label,
    ).toBe('Permission: Read-only')
    expect(buildKeyFilterOptions([]).realms[0]?.label).toBe('Any realm')

    expect(formatDreamTaskScope('cross_memory', { scope: 'full_corpus' })).toBe('Full library')
    expect(isPlainCancelReason('Cancelled')).toBe(true)
    expect(isPlainCancelReason('已手動取消')).toBe(true)
    expect(
      isCascadeAbortedRun({
        outcome: 'cancelled',
        abortedReason: 'Aborted due to upstream failure: 401',
      }),
    ).toBe(true)

    expect(
      validatePricingDraft([
        {
          model: '',
          modelKind: 'chat_llm',
          currency: 'USD',
          inputPerMillion: 0,
          cachedInputPerMillion: '',
          outputPerMillion: 0,
        },
      ]).error,
    ).toContain('empty model name')
    expect(
      collectModelUsageConfigChanges(
        { retentionDays: 30, capturePreview: false, previewHours: 24, pricing: [] },
        {
          retentionDays: 7,
          capturePreview: false,
          previewHours: 24,
          previewExpiresAt: null,
          pricing: [],
        },
      )[0],
    ).toEqual({ label: 'Call log retention', before: '7 days', after: '30 days' })

    expect(buildKeyTraits(null)).toEqual(['All realms', 'No client limit'])
    expect(formatFocusSummary({ projects: ['kioku'], runtimes: [], envs: [], realms: [] })).toBe(
      'Effective focus: Project kioku',
    )
    expect(filterProjectOptions(['kioku'], '', '')[0]?.label).toBe('No project')
    expect(formatProbeMessage({ ok: true, latencyMs: 42, dimensions: 1024 })).toBe(
      'Connected (42 ms, 1024 dims)',
    )
  })
})

describe('路由标题与语言切换组件三语渲染', () => {
  it('resolveRouteTitle 与 installGuards 随路由和语言切换动态更新 document.title', async () => {
    const doc = { title: '', documentElement: { lang: 'zh-CN' } }
    vi.stubGlobal('document', doc)

    expect(resolveRouteTitle({ name: 'memories', params: {}, query: {} })).toBe('记忆 · Kioku')
    expect(resolveRouteTitle({ name: 'settings', params: { tab: 'models' }, query: {} })).toBe(
      '模型库 · Kioku',
    )

    const router = createRouter({ history: createMemoryHistory(), routes })
    installGuards(router)
    await router.push('/unavailable')
    await router.isReady()
    expect(doc.title).toBe('无法连接到服务 · Kioku')

    setLocalePreference('en')
    await Promise.resolve()
    expect(doc.title).toBe('Service Unavailable · Kioku')

    setLocalePreference('zh-TW')
    await Promise.resolve()
    expect(doc.title).toBe('無法連線到服務 · Kioku')
  })

  it('LocaleSwitch 与核心 UI 原语按当前语言渲染', async () => {
    const onSelect = vi.fn()
    setLocalePreference('en')
    const menuItems = buildLocaleMenuItems('en', onSelect)
    expect(LOCALE_PREFERENCE_OPTIONS.map((o) => o.label)).toEqual([
      'System',
      '简体中文',
      '繁體中文',
      'English',
    ])
    expect(menuItems.find((item) => item.label === 'English')?.checked).toBe(true)
    menuItems.find((item) => item.label === '繁體中文')?.onSelect?.(new Event('select'))
    expect(onSelect).toHaveBeenCalledWith('zh-TW')

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/', component: { render: () => null } }],
    })
    await router.push('/')
    await router.isReady()

    const render = async (comp: unknown, props: Record<string, unknown> = {}) => {
      const app = createSSRApp({ render: () => h(comp as never, props as never) })
      app.use(router)
      return renderToString(app)
    }

    const switchHtml = await render(LocaleSwitch)
    expect(switchHtml).toContain('English')
    expect(switchHtml).toContain('Switch display language')

    const filterHtml = await render(ListFilterBar, { modelValue: 'abc', showClear: true })
    expect(filterHtml).toContain('placeholder="Filter…"')
    expect(filterHtml).toContain('aria-label="Clear search"')
    expect(filterHtml).toContain('Clear filters')

    const shortIdHtml = await render(ShortIdLine, { value: 'm-ab2345' })
    expect(shortIdHtml).toContain('Short ID')
    expect(shortIdHtml).toContain('Copy')

    const alertHtml = await render(SecretAlertBox, {
      matches: [
        {
          label: '私钥块',
          kind: 'ssh',
          start: 0,
          end: 20,
          match: '-----BEGIN PRIVATE KEY-----',
          suggestedField: 'private_key',
        },
      ],
    })
    expect(alertHtml).toContain('Private key block')
    expect(alertHtml).toContain('Save as credential &amp; replace')
  })
})
