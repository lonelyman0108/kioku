import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import endpointsSource from '../api/endpoints.ts?raw'
import accountDataSettingsRaw from '../components/AccountDataSettings.vue?raw'
import bootPreviewDrawerRaw from '../components/BootPreviewDrawer.vue?raw'
import consequenceModalRaw from '../components/ConsequenceModal.vue?raw'
import createMemoryModalRaw from '../components/CreateMemoryModal.vue?raw'
import dataTransferPanelRaw from '../components/DataTransferPanel.vue?raw'
import dreamSuggestionCardRaw from '../components/DreamSuggestionCard.vue?raw'
import entryLinksPanelRaw from '../components/EntryLinksPanel.vue?raw'
import hygieneSweepDrawerRaw from '../components/HygieneSweepDrawer.vue?raw'
import keysSettingsRaw from '../components/KeysSettings.vue?raw'
import memoryContentRaw from '../components/MemoryContent.vue?raw'
import memoryEditorRaw from '../components/MemoryEditor.vue?raw'
import useReadRailResizeRaw from '../composables/useReadRailResize.ts?raw'
import memoryHistoryDrawerRaw from '../components/MemoryHistoryDrawer.vue?raw'
import memoryIndexRailRaw from '../components/MemoryIndexRail.vue?raw'
import memoryListRaw from '../components/MemoryList.vue?raw'
import modelRoutingSettingsRaw from '../components/ModelRoutingSettings.vue?raw'
import modelSettingsRaw from '../components/ModelSettings.vue?raw'
import organizeIndexRailRaw from '../components/OrganizeIndexRail.vue?raw'
import organizeStatusPopoverRaw from '../components/OrganizeStatusPopover.vue?raw'
import quickCaptureModalRaw from '../components/QuickCaptureModal.vue?raw'
import sceneScopePickerRaw from '../components/SceneScopePicker.vue?raw'
import secretAlertBoxRaw from '../components/SecretAlertBox.vue?raw'
import singleTidyDrawerRaw from '../components/SingleTidyDrawer.vue?raw'
import workbenchShellRaw from '../components/WorkbenchShell.vue?raw'
import diffViewerRaw from '../components/ui/DiffViewer.vue?raw'
import emptyStateRaw from '../components/ui/EmptyState.vue?raw'
import noteLineRaw from '../components/ui/NoteLine.vue?raw'
import saveBarRaw from '../components/ui/SaveBar.vue?raw'
import shortIdLineRaw from '../components/ui/ShortIdLine.vue?raw'
import wikiTextRaw from '../components/ui/WikiText.vue?raw'
import consoleSearch from '../composables/useConsoleSearch.ts?raw'
import { icons } from '../icons'
import consoleLayoutRaw from '../layouts/ConsoleLayout.vue?raw'
import credentialsPageRaw from '../pages/CredentialsPage.vue?raw'
import inboxPageRaw from '../pages/InboxPage.vue?raw'
import memoriesPageRaw from '../pages/MemoriesPage.vue?raw'
import settingsPageRaw from '../pages/SettingsPage.vue?raw'
import themeSource from '../theme.ts?raw'
import { resolveRawI18n } from './i18nTestUtils'

const accountDataSettings = resolveRawI18n(accountDataSettingsRaw)
const bootPreviewDrawer = resolveRawI18n(bootPreviewDrawerRaw)
const consequenceModal = resolveRawI18n(consequenceModalRaw)
const createMemoryModal = resolveRawI18n(createMemoryModalRaw)
const dataTransferPanel = resolveRawI18n(dataTransferPanelRaw)
const dreamSuggestionCard = resolveRawI18n(dreamSuggestionCardRaw)
const entryLinksPanel = resolveRawI18n(entryLinksPanelRaw)
const hygieneSweepDrawer = resolveRawI18n(hygieneSweepDrawerRaw)
const keysSettings = resolveRawI18n(keysSettingsRaw)
const memoryContent = resolveRawI18n(memoryContentRaw)
const memoryEditor = resolveRawI18n(memoryEditorRaw)
const memoryHistoryDrawer = resolveRawI18n(memoryHistoryDrawerRaw)
const memoryIndexRail = resolveRawI18n(memoryIndexRailRaw)
const memoryList = resolveRawI18n(memoryListRaw)
const modelRoutingSettings = resolveRawI18n(modelRoutingSettingsRaw)
const modelSettings = resolveRawI18n(modelSettingsRaw)
const organizeIndexRail = resolveRawI18n(organizeIndexRailRaw)
const organizeStatusPopover = resolveRawI18n(organizeStatusPopoverRaw)
const quickCaptureModal = resolveRawI18n(quickCaptureModalRaw)
const sceneScopePicker = resolveRawI18n(sceneScopePickerRaw)
const secretAlertBox = resolveRawI18n(secretAlertBoxRaw)
const singleTidyDrawer = resolveRawI18n(singleTidyDrawerRaw)
const workbenchShell = resolveRawI18n(workbenchShellRaw)
const diffViewer = resolveRawI18n(diffViewerRaw)
const emptyState = resolveRawI18n(emptyStateRaw)
const noteLine = resolveRawI18n(noteLineRaw)
const saveBar = resolveRawI18n(saveBarRaw)
const shortIdLine = resolveRawI18n(shortIdLineRaw)
const wikiText = resolveRawI18n(wikiTextRaw)
const consoleLayout = resolveRawI18n(consoleLayoutRaw)
const credentialsPage = resolveRawI18n(credentialsPageRaw)
const inboxPage = resolveRawI18n(inboxPageRaw)
const memoriesPage = resolveRawI18n(memoriesPageRaw)
const settingsPage = resolveRawI18n(settingsPageRaw)

const layoutCss = readFileSync(new URL('../assets/css/layout.css', import.meta.url), 'utf8')
const primitivesCss = readFileSync(new URL('../assets/css/primitives.css', import.meta.url), 'utf8')

const vueSources = import.meta.glob<string>('../**/*.{vue,ts}', {
  query: '?raw',
  import: 'default',
  eager: true,
})

describe('记忆布局、随手记与图标清单', () => {
  it('顶部导航仅包含记忆、整理、凭据与设置四项，无记忆圈切换器', () => {
    expect(consoleLayout).toContain("label: '记忆'")
    expect(consoleLayout).toContain("label: '整理'")
    expect(consoleLayout).toContain("label: '凭据'")
    expect(consoleLayout).toContain("label: '设置'")
    expect(consoleLayout).not.toContain('switchCircle')
    expect(consoleLayout).not.toContain('StrataPatterns')
  })

  it('表单输入控件在 theme.ts 默认启用 fixed 且聚焦带 2px 内框', () => {
    expect(themeSource).toContain('defaultVariants: { fixed: true }')
    expect(themeSource).toContain('focus-visible:ring-2')
  })

  it('记忆页采用默认三栏工作台、可拖动分隔栏与全屏切换，并支持编辑态键盘保护与筛选互斥', () => {
    expect(memoriesPage).toContain('<WorkbenchShell')
    expect(memoriesPage).toContain('kioku:memories-list-width')
    expect(memoriesPage).toContain(':fullscreen="isFullscreen"')
    expect(memoriesPage).toContain('<MemoryIndexRail')
    expect(workbenchShell).toContain('k-workbench-3col')
    expect(workbenchShell).toContain('role="separator"')
    expect(workbenchShell).toContain('k-splitter')
    expect(workbenchShell).toContain('is-fullscreen')
    expect(layoutCss).toContain('216px var(--list-width, 336px) minmax(0, 1fr)')
    expect(memoriesPage).toContain('exitEditing')
    expect(memoriesPage).toContain('<QuickCaptureModal')
    expect(memoriesPage).toContain('projectScope')
    expect(consoleLayout).toContain('随手记')
    expect(consoleLayout).toContain('captureRoute')
  })

  it('左目录轨与中栏记忆列表分工清晰，保留多维筛选下拉、贴左缘边条、真实包含树与常驻预算微条', () => {
    expect(memoryIndexRail).toContain('全局全文')
    expect(memoryIndexRail).toContain('场景全文')
    expect(memoryIndexRail).toContain('目录常驻')
    expect(memoryIndexRail).toContain('k-tree-branch')
    expect(memoryIndexRail).toContain('k-tree-l2-group')
    expect(memoryIndexRail).toContain('is-edge-solid')
    expect(memoryIndexRail).toContain('is-edge-index')
    expect(memoryIndexRail).toContain('is-edge-episode')
    expect(memoryIndexRail).not.toContain('rail-swatch')
    expect(memoryIndexRail).not.toContain('常用场景直达')
    expect(memoryIndexRail).toContain('GLOBAL_FULL_CHAR_CAP')
    expect(memoryIndexRail).toContain('预览终端加载')
    expect(memoryIndexRail).toContain('ProjectPickerPopover')
    expect(memoryList).toContain('UPopover')
    expect(memoryList).toContain('id="memories-search"')
    expect(memoryList).toContain('无项目')
    expect(memoryList).toContain('已关联项目')
    expect(memoryList).toContain('facets?.topics')
    expect(memoryList).toContain('facets?.projects')
    expect(memoryList).toContain('facets?.envs')
    expect(memoryList).toContain('facets?.realms')
    expect(memoryList).toContain('is-pinned::before')
    expect(memoryList).toContain('is-episode::before')
    expect(memoryList).toContain('随手记')
  })

  it('新建与随手记弹窗不用表单隐式提交，随手记支持明文安全默认反转、无模型追加、乐观锁撤销与 409 恢复', () => {
    expect(createMemoryModal).not.toContain('<form')
    expect(createMemoryModal).toContain('findSecretMatches')
    expect(createMemoryModal).toContain('<SecretAlertBox')
    expect(createMemoryModal).toContain('<InlineCredentialCaptureModal')
    expect(quickCaptureModal).not.toContain('<form')
    expect(quickCaptureModal).toContain('findSecretMatches')
    expect(quickCaptureModal).toContain('<SecretAlertBox')
    expect(quickCaptureModal).toContain('<InlineCredentialCaptureModal')
    expect(secretAlertBox).toContain('maskSecretSnippet')
    expect(secretAlertBox).toContain('is-danger')
    expect(quickCaptureModal).toContain('<ConsequenceModal')
    expect(quickCaptureModal).toContain('仍以明文发送')
    expect(quickCaptureModal).toContain('转存为凭据')
    expect(quickCaptureModal).toContain('api.capturePlan')
    expect(quickCaptureModal).toContain('applyMarkdownAppend')
    expect(quickCaptureModal).toContain('checkCaptureIntegrity')
    expect(quickCaptureModal).toContain('<DiffViewer')
    expect(quickCaptureModal).toContain('AbortController')
    expect(quickCaptureModal).toContain('api.restoreEntry')
    expect(quickCaptureModal).toContain('expectedVersion: mergedVersion')
    expect(quickCaptureModal).toContain('hasDiffChanges')
    expect(quickCaptureModal).toContain('重新匹配')
    expect(quickCaptureModal).toContain('useKbd')
    expect(quickCaptureModal).toContain('改为文末追加')
    expect(quickCaptureModal).toContain('新建记忆')
    expect(consoleSearch).toContain('captureRoute')
    expect(consoleSearch).toContain("route.name === 'memories'")
  })

  it('编辑器支持三态分栏同步滚动、状态线轨图例、编辑态暴露、双链与会话摘要一键提炼', () => {
    expect(memoryEditor).toContain('container-type: inline-size')
    expect(memoryEditor).toContain('@container (min-width: 640px)')
    expect(memoryEditor).toContain('useMarkdownSyncScroll')
    expect(memoryEditor).toContain('EDIT_VIEW_OPTIONS')
    expect(memoryEditor).toContain('<DiffViewer')
    expect(memoryEditor).toContain('k-mobile-back')
    expect(layoutCss).toMatch(/\.k-mobile-back\s*\{[^}]*min-height:\s*44px/)
    expect(memoryEditor).toContain('rail-swatch solid')
    expect(memoryEditor).toContain('rail-swatch dashed')
    expect(memoryEditor).toContain('isEditing')
    expect(memoryEditor).toContain('exitEditing')
    expect(memoryEditor).toContain('openAndLocate')
    expect(memoryEditor).toContain('analyzeSecretsInContent')
    expect(memoryEditor).toContain('<SecretAlertBox')
    expect(memoryEditor).toContain('<InlineCredentialCaptureModal')
    expect(memoryEditor).toContain('<TypedCredentialCaptureModal')
    expect(memoryEditor).toContain('选中转为凭据')
    expect(memoryEditor).toContain('新建凭据并插入')
    expect(memoryEditor).toContain('openMissingCredentialCapture')
    expect(memoryEditor).toContain('promoteToEntry: true')
    expect(memoryEditor).toContain('insertWikiLink')
    expect(memoryEditor).toContain('insertCredentialPlaceholder')
    expect(memoryContent).toContain('missingCredential')
    expect(memoryEditor).toContain('<MemoryHistoryDrawer')
    expect(memoryEditor).toContain('<EntryLinksPanel')
    expect(memoryEditor).toContain('@container (min-width: 960px)')
    expect(memoryEditor).toContain('stripDuplicateLeadingHeading')
    expect(memoryEditor).toContain('extractMarkdownOutline')
    expect(memoryEditor).toContain('analyzeTitleHint')
    expect(memoryEditor).toContain('拆出至变更说明')
    expect(memoryEditor).toContain('<SaveBar')
    expect(memoryContent).toContain(':deep(details)')
    expect(memoryContent).toContain('width-full')
    expect(memoryEditor).not.toContain('宽幅阅读')
    expect(memoryEditor).toContain('--canvas-max')
    expect(memoryEditor).toContain('edit-meta-grid')
    expect(memoryEditor).toContain('rail-splitter')
    expect(memoryEditor).toContain('useReadRailResize')
    expect(memoryEditor).toContain('ariaRailWidth')
    expect(useReadRailResizeRaw).toContain('readRailWidth')
    expect(useReadRailResizeRaw).toContain('--rail-max-height')
    expect(memoryEditor).toContain('rail-history-disclosure')
    expect(memoryEditor).toContain('railHistoryListId')
    expect(entryLinksPanel).toContain('contextSnippet')
    expect(entryLinksPanel).toContain('strip-markdown')
    expect(wikiText).toContain('stripInlineMarkdownSegments')
  })

  it('宽屏采用居中画布对齐，整理页与记忆页保持同构三栏工作台，设置采用双栏侧边导航结构，弹窗与抽屉幅面匹配内容密度', () => {
    expect(consoleLayout).toContain('console-header-inner')
    expect(memoriesPage).toContain('<WorkbenchShell')
    expect(layoutCss).toMatch(/\.k-workbench-3col\s*\{[^}]*margin-inline:\s*auto/)
    expect(credentialsPage).toContain('<WorkbenchShell')
    expect(credentialsPage).toContain('kioku:credentials-list-width')
    expect(inboxPage).toContain('<WorkbenchShell')
    expect(inboxPage).toContain('kioku:organize-queue-width')
    expect(inboxPage).toContain('<OrganizeIndexRail')
    expect(workbenchShell).toContain('k-splitter')
    expect(settingsPage).toContain('settings-workspace')
    expect(settingsPage).toContain('settings-vnav')
    expect(settingsPage).toContain('k-frame-1840')
    expect(layoutCss).toMatch(/\.k-frame-1840\s*\{[^}]*margin-inline:\s*auto/)
    expect(quickCaptureModal).toContain('max-w-5xl')
    expect(hygieneSweepDrawer).toContain('max-w-[960px]')
    expect(createMemoryModal).toContain('k-disclosure')
    expect(createMemoryModal).toContain('attrs-toggle')
  })

  it('列表保留最近变更副行与分层常驻水位，支持自定义客户端与终端启动加载预览，历史工作台与 DiffViewer 完整', () => {
    expect(memoryList).toContain('最近变更：')
    expect(memoryList).toContain('GLOBAL_FULL_CHAR_CAP')
    expect(memoryList).toContain('facets?.runtimes')
    expect(memoryIndexRail).toContain('health-budget-btn')
    expect(memoryIndexRail).toContain('预览终端加载')
    expect(memoriesPage).toContain('<BootPreviewDrawer')
    expect(sceneScopePicker).toContain('筛选或添加客户端')
    expect(memoryEditor).toContain('pinPopoverOpen')
    expect(memoryEditor).toContain('scopePopoverOpen')
    expect(memoryEditor).toContain('is-single-col')
    expect(memoryEditor).toContain('editBootWarnings')
    expect(bootPreviewDrawer).toContain('api.previewBoot')
    expect(bootPreviewDrawer).not.toContain('ring-1 ring-rule')
    expect(bootPreviewDrawer).toContain('@container (max-width: 760px)')
    expect(themeSource).toContain("fullscreen: { false: { content: 'ring-rule' } }")
    expect(themeSource).toContain("content: 'ring-rule'")

    expect(memoryHistoryDrawer).toContain('max-w-[1640px]')
    expect(memoryHistoryDrawer).not.toContain('ring-1 ring-rule')
    expect(memoryHistoryDrawer).toContain('viewport.value.width < 768')
    expect(memoryHistoryDrawer).toContain('@media (max-width: 767.98px)')
    expect(singleTidyDrawer).not.toContain('ring-1 ring-rule')
    expect(hygieneSweepDrawer).not.toContain('ring-1 ring-rule')
    expect(memoryHistoryDrawer).toContain('resolveHistoryInspector')
    expect(memoryHistoryDrawer).toContain('formatHistoryActorLabel')
    expect(memoryHistoryDrawer).toContain('item.snapshot != null')
    expect(memoryHistoryDrawer).toContain('previousItemId')
    expect(memoryHistoryDrawer).toContain('对比基准')
    expect(memoryHistoryDrawer).toContain('<MemoryHistoryTimeline')
    expect(memoryHistoryDrawer).not.toContain('选入对比')
    expect(memoryHistoryDrawer).not.toMatch(/font-size:\s*1[01](?:\.\d+)?px/)
    expect(memoryHistoryDrawer).toContain('属性变更')
    expect(memoryHistoryDrawer).toContain('<DiffViewer')

    expect(diffViewer).toContain('computeStructuredDiff')
    expect(diffViewer).toContain('buildDiffDisplayChunks')
    expect(diffViewer).toContain('buildSplitDiffPairs')
    expect(diffViewer).toContain('expandGap')
    expect(diffViewer).toContain('jumpHunk')
    expect(diffViewer).toContain('gapRangeText')
    expect(diffViewer).toContain('ResizeObserver')
    expect(diffViewer).not.toMatch(/font-size:\s*1[01](?:\.\d+)?px/)
    expect(dreamSuggestionCard).toContain('<DiffViewer')
    expect(hygieneSweepDrawer).toContain('<DiffViewer')
  })

  it('整理页采用同构三栏审校工作台、双组风险分区队列、可批量应用、结构检查抽屉与 8 秒撤销，且消除逐卡免责套话', () => {
    expect(organizeIndexRail).toContain('结构检查')
    expect(organizeIndexRail).toContain('dreamModeLabels.tidy')
    expect(organizeIndexRail).toContain('dreamModeLabels.standard')
    expect(organizeIndexRail).toContain('dreamModeLabels.cross_memory')
    expect(organizeIndexRail).toContain('全部建议')
    expect(organizeIndexRail).toContain('逐条核对')
    expect(organizeIndexRail).toContain('可批量应用')
    expect(inboxPage).toContain('批量应用（')
    expect(inboxPage).toContain('逐条核对')
    expect(inboxPage).toContain('可批量应用')
    expect(inboxPage).toContain('layout="inspector"')
    expect(inboxPage).toContain('dreamKindIcons')
    expect(inboxPage).toContain('duration: 8000')
    expect(inboxPage).toContain('api.restoreEntry')
    expect(inboxPage).toContain('<HygieneSweepDrawer')

    expect(dreamSuggestionCard).toContain('checkCaptureIntegrity')
    expect(dreamSuggestionCard).toContain('title-compare')
    expect(dreamSuggestionCard).toContain('guard-strip')
    expect(dreamSuggestionCard).toContain('workbench-decision-bar')
    expect(dreamSuggestionCard).not.toContain('支持 8 秒内撤销')
    expect(dreamSuggestionCard).not.toContain('decisionFooterHint')
    expect(dreamSuggestionCard).toContain('规范标题')
    expect(dreamSuggestionCard).toContain('整理依据')
    expect(dreamSuggestionCard).not.toContain('原有完整内容保留在版本历史中')
    expect(dreamSuggestionCard).toContain('archivedNotes')
    expect(dreamSuggestionCard).toContain('suggestionSecretWarnings')
    expect(dreamSuggestionCard).toContain('analyzeSecretsInContent')
    expect(dreamSuggestionCard).toContain('<SecretWarningList')
    expect(dreamSuggestionCard).toContain('<TypedCredentialCaptureModal')

    expect(singleTidyDrawer).not.toContain('原有完整内容会保留在版本历史中')
    expect(singleTidyDrawer).toContain('tidyResult.secretWarnings')
    expect(singleTidyDrawer).toContain('<SecretWarningList')
    expect(singleTidyDrawer).toContain('<TypedCredentialCaptureModal')
    expect(hygieneSweepDrawer).not.toContain('原有完整内容均保存在版本历史中')
    expect(hygieneSweepDrawer).toContain('api.previewHygieneSweep')
    expect(hygieneSweepDrawer).toContain('api.applyHygieneSweep')
    expect(hygieneSweepDrawer).toContain('疑似残缺记忆')
    expect(hygieneSweepDrawer).toContain('疑似过时记忆')
    expect(hygieneSweepDrawer).toContain('悬空断链')
    expect(hygieneSweepDrawer).toContain('brokenLinks')
  })

  it('具备跨记忆查重与关联、反链提示、单条主动整理抽屉、三模式独立定时与思考等级参数预览', () => {
    expect(inboxPage).toContain('查重与关联')
    expect(inboxPage).toContain("mode: 'cross_memory'")
    expect(inboxPage).toContain('redirectedBacklinkCount')
    expect(inboxPage).toContain('link_entries')
    expect(inboxPage).toContain('adjust_boot_mode')
    expect(organizeStatusPopover).toContain('popover-schedules')

    expect(dreamSuggestionCard).toContain('affectedBacklinkCount')
    expect(dreamSuggestionCard).toContain('proposedLinks')
    expect(dreamSuggestionCard).toContain('proposedBootMode')
    expect(dreamSuggestionCard).toContain('重定向至保留目标')
    expect(dreamSuggestionCard).toContain('scope-review')
    expect(dreamSuggestionCard).toContain('将写入场景')
    expect(dreamSuggestionCard).toContain('来源设备')
    expect(dreamSuggestionCard).toContain('全局通用')
    expect(dreamSuggestionCard).toContain('effectiveDisclosure')
    expect(dreamSuggestionCard).toContain('entry.deviceKey')
    expect(dreamSuggestionCard).not.toMatch(/font-size:\s*1[01](?:\.\d+)?px/)
    expect(sceneScopePicker).toContain('自定义主机标识')
    expect(sceneScopePicker).toContain('仅标主机标识')

    expect(memoryEditor).toContain('<SingleTidyDrawer')
    expect(memoryEditor).toContain('<QuickCaptureModal')
    expect(memoryEditor).toContain(':target-entry')
    expect(memoryEditor).toContain('按说明修订')
    expect(memoryEditor).toContain('规范此条')
    expect(memoryEditor).toContain('查重与关联')
    expect(memoryEditor).toContain('pendingSuggestionCount')

    expect(quickCaptureModal).toContain('targetEntry')
    expect(quickCaptureModal).toContain("mode: 'refine'")
    expect(quickCaptureModal).toContain('按说明修订')
    expect(quickCaptureModal).toContain('adoptMeta')
    expect(quickCaptureModal).toContain('proposedEnvs')
    expect(quickCaptureModal).toContain('<SceneScopePicker')
    expect(quickCaptureModal).toContain('duration: 8000')

    expect(dreamSuggestionCard).not.toContain('<form')
    expect(dreamSuggestionCard).toContain('useSession')
    expect(dreamSuggestionCard).toContain('api.reviseInboxSuggestion')
    expect(dreamSuggestionCard).toContain('REVISABLE_DREAM_KINDS')
    expect(dreamSuggestionCard).toContain('按说明修订')
    expect(dreamSuggestionCard).toContain('revise-bar')
    expect(dreamSuggestionCard).toContain('revise-preview-panel')

    expect(endpointsSource).toContain('reviseInboxSuggestion')
    expect(endpointsSource).toContain('ReviseSuggestionResponse')

    expect(singleTidyDrawer).toContain('api.previewSingleTidy')
    expect(singleTidyDrawer).toContain('api.applySingleTidy')
    expect(singleTidyDrawer).toContain('api.crossCheckEntry')
    expect(singleTidyDrawer).toContain('stageToInbox')
    expect(singleTidyDrawer).toContain('<DiffViewer')
    expect(singleTidyDrawer).toContain('<DreamSuggestionCard')

    expect(memoryList).toContain('批量整理')
    expect(memoryList).toContain('规范所选')
    expect(memoryList).toContain('查重与关联')
    expect(memoriesPage).toContain('onBatchOrganize')

    expect(modelRoutingSettings).toContain('reasoningEffortWireValues')
    expect(modelRoutingSettings).toContain('FAST_MODE_ITEMS')
    expect(modelSettings).toContain('crossMemory')
    expect(modelSettings).toContain('schedule-list')

    expect(noteLine).toContain('icons.warning')
    expect(emptyState).toContain('empty-icon')
    expect(shortIdLine).toContain('复制')
    expect(consequenceModal).toContain('actionIcon')
    expect(entryLinksPanel).toContain('icons.backlink')
    expect(consoleSearch).toContain('createEntryRoute')
    expect(consoleSearch).toContain('effectiveBootMode')
    expect(accountDataSettings).toContain('parseUserAgent')
    expect(dataTransferPanel).toContain('icons.fileDown')
    expect(dataTransferPanel).toContain('icons.fileUp')
  })

  it('常驻预算支持分组筛选与超限指引，双链统一呈现图标与标题芯片，全站界面淡化记忆短 ID', () => {
    expect(memoriesPage).toContain('PINNED_GROUPS')
    expect(memoriesPage).toContain('pinnedGroup')
    expect(memoriesPage).toContain('linkedTitles')
    expect(memoriesPage).toContain('resetAllFilters')

    expect(memoryList).toContain('global_full')
    expect(memoryList).toContain('scoped_full')
    expect(memoryList).toContain('全局全文')
    expect(memoryList).toContain('场景全文')
    expect(memoryList).toContain('<WikiText')
    expect(memoryList).toContain('.entry-row[data-short-id]')
    expect(memoryList).toContain('--wiki-chip-bg')
    expect(memoryList).not.toContain('class="row-id"')

    expect(wikiText).toContain('icons.linkChain')
    expect(wikiText).toContain('wiki-chip')
    expect(wikiText).toContain('markMissing')
    expect(wikiText).not.toContain(':global(.entry-row.selected)')
    expect(memoryContent).toContain('kioku-wikilink-icon')

    expect(memoryEditor).toContain('<WikiText')
    expect(memoryEditor).toContain('status-copy-id')
    expect(memoryEditor).toContain('status-id-code')
    expect(memoryEditor).toContain('head-change-line')
    expect(memoryEditor).not.toContain('<ShortIdLine')
    expect(memoryEditor).toContain(':entry-title="entry.title"')

    expect(memoryHistoryDrawer).toContain('entryTitle')
    expect(memoryHistoryDrawer).toContain('<WikiText')
    expect(memoryHistoryDrawer).toContain('snapshotWikiLinks')
    expect(memoryHistoryDrawer).not.toContain('`版本历史 · ${shortId}`')

    expect(dreamSuggestionCard).toContain('<WikiText')
    expect(dreamSuggestionCard).not.toContain('<label class="link-check-label">')
    expect(entryLinksPanel).toContain('<WikiText')
    expect(entryLinksPanel).not.toContain('{{ item.shortId }}')
    expect(bootPreviewDrawer).not.toContain('class="item-id')
  })

  it('手机窄屏提供响应式凭据工作台与密钥列表、整页详情滚动、紧凑单行号对比与上下条切换', () => {
    expect(credentialsPage).toContain('compactRail')
    expect(credentialsPage).toContain('isPhone')
    expect(credentialsPage).toContain('<CredentialIndexRail')
    expect(credentialsPage).toContain('<CredentialWorkbench')
    expect(keysSettings).toContain('key-ledger-list')
    expect(keysSettings).toContain('key-filter-bar')
    expect(keysSettings).toContain('shrink-0 whitespace-nowrap')
    expect(memoryEditor).toContain('mobileMoreMenuItems')
    expect(memoryEditor).toContain('visibleEditViewOptions')
    expect(memoryEditor).toContain("preferredEditView.value === 'split' && !canSplitEdit.value")
    expect(memoryEditor).toContain('.source-input :deep(textarea) {\n    font-size: 16px;\n  }')
    expect(memoryEditor).toContain('mobile-change-note-field')
    expect(saveBar).toContain('k-kbd-hint')
    expect(primitivesCss).toContain('@media (max-width: 767.98px), (pointer: coarse)')
    expect(diffViewer).toContain('isCompactUnified')
    expect(diffViewer).toContain('col-w-ln-compact')
    expect(dreamSuggestionCard).toContain('mobile-back-nav')
    expect(inboxPage).toContain('stepSuggestion')
    expect(inboxPage).toContain('q-checkbox-hit')
  })

  it('三段响应式断层、双栏对比阈值下调、整理页全屏审校与 1840px 宽屏画布对齐完整', () => {
    expect(consoleLayout).toContain('(min-width: 768px)')
    expect(consoleLayout).toContain('desktop-nav')
    expect(consoleLayout).toContain('mobile-nav-trigger')
    expect(consoleLayout).not.toContain('max-[1120px]:hidden')

    expect(memoriesPage).toContain('isPhone')
    expect(workbenchShell).toContain('compactRail')
    expect(workbenchShell).toContain('isPhone')
    expect(workbenchShell).toContain('max-width: 1279.98px')
    expect(workbenchShell).toContain('max-width: 767.98px')
    expect(layoutCss).toContain('max-width: 1279.98px')
    expect(layoutCss).toContain('max-width: 767.98px')
    expect(memoryList).toContain('<ListFilterBar')

    expect(inboxPage).toContain('compactRail')
    expect(inboxPage).toContain('isPhone')
    expect(inboxPage).toContain(':fullscreen="isFullscreen"')
    expect(inboxPage).toContain('toggleFullscreen')
    expect(inboxPage).toContain('max-width: 1279.98px')
    expect(inboxPage).toContain('max-width: 767.98px')

    expect(dreamSuggestionCard).toContain('toggleFullscreen')
    expect(dreamSuggestionCard).toContain('退出全屏')
    expect(dreamSuggestionCard).toContain('decision-bar-inner')
    expect(dreamSuggestionCard).toContain('@container (max-width: 640px)')
    expect(dreamSuggestionCard).toContain('k-kbd-hint')
    expect(dreamSuggestionCard).toContain('<SecretAlertBox')
    expect(dreamSuggestionCard).not.toContain('max-width: 960px')
    expect(dreamSuggestionCard).not.toContain('max-width: 639.98px')
    expect(dreamSuggestionCard).not.toContain('max-height: 780px')
    expect(dreamSuggestionCard.indexOf('@media (max-width: 1279.98px)')).toBeLessThan(
      dreamSuggestionCard.indexOf('@media (max-width: 767.98px)'),
    )

    expect(diffViewer).toContain('containerWidth.value >= 740')
    expect(diffViewer).toContain('max-width: 739.98px')
    expect(diffViewer).toContain('canSplit')
    expect(memoryHistoryDrawer).toContain('diffViewerRef?.canSplit')
    expect(memoryHistoryDrawer).toContain('mobile-back shrink-0 whitespace-nowrap')
    expect(memoryHistoryDrawer).toContain('flex: 1 1 14rem')
    expect(memoryHistoryDrawer).toContain('clamp(10.5rem, 20cqi, 16rem)')

    expect(themeSource).toContain('pe-11 sm:pe-11')
    expect(themeSource).toContain('pointer-coarse:min-h-9')
    expect(consoleLayout).toContain('@media (min-width: 1841px)')
    expect(consoleLayout).toContain('max-width: 7.5rem')

    expect(memoryEditor).toContain('is-edit-bar')
    expect(memoryEditor).toContain('@container (min-width: 620px)')
    expect(memoryEditor).toContain('--canvas-max: 840px')
    expect(memoryEditor).toContain('mobile-meta-fold')
    expect(saveBar).toContain('@media (max-height: 760px)')
    expect(memoryContent).toContain('white-space: nowrap')
    expect(memoryContent).toContain('min-width: 6.5em')
    expect(memoryIndexRail).toContain('has-more-below')
    expect(memoryIndexRail).toContain('@media (pointer: coarse)')

    expect(inboxPage).not.toContain('1023.98px')
    expect(inboxPage).toContain('<ListFilterBar')
    expect(dreamSuggestionCard).toContain('is-split-diff')
    expect(dreamSuggestionCard).toContain('max-width: 1240px')
    expect(dreamSuggestionCard).toContain('meta-preview-fold')
    expect(dreamSuggestionCard).toContain('mobileMoreMenuItems')
    expect(dreamSuggestionCard).toContain('scope-device-label')

    expect(layoutCss).toContain('max-width: 1840px')
    expect(credentialsPage).toContain('<WorkbenchShell')
    expect(settingsPage).toContain('k-frame-1840')
  })

  it('记忆工作台、单条整理、随手记与外壳满足冲突恢复、防丢稿、IME 保护与触控热区闭环', () => {
    // MemoryEditor：409 版本冲突恢复、手机端双态短 ID 复制、短屏概要保护、640px 分栏阈值、触屏选区缓存与粗指针热区
    expect(memoryEditor).toContain('latestServerDetail')
    expect(memoryEditor).toContain('放弃草稿并加载最新')
    expect(memoryEditor).toContain('以最新版本覆盖保存')
    expect(memoryEditor).toContain('overwriteWithLatestVersion')
    expect(memoryEditor).toContain('editorScrollWidth.value >= 640')
    expect(memoryEditor).toContain('@media (min-width: 768px) and (max-height: 760px)')
    expect(memoryEditor).toContain('selectionchange')
    expect(memoryEditor).toContain('.pin-scope-toggle')
    expect(memoryEditor).toContain('.cred-field-chip')
    expect(memoryEditor).toContain('.cred-picker-main')
    expect(memoryEditor).toContain('.rail-disclosure-toggle')
    expect(memoryEditor).toMatch(/@media \(pointer: coarse\)[\s\S]*?\.link-picker-item/)
    expect(memoryEditor).toMatch(/@media \(pointer: coarse\)[\s\S]*?\.evolution-summary/)
    expect(memoryEditor).toMatch(/@media \(pointer: coarse\)[\s\S]*?\.rail-more-link/)
    expect(memoryEditor).toMatch(
      /\.head-title-row h1\s*\{[^}]*color:\s*var\(--ui-text-highlighted\)/,
    )
    expect(memoryEditor).not.toContain('.editor-pane.is-editing .editor-head {\n    display: none;')

    // SingleTidyDrawer：拆分加载与提交错误、脏态关闭确认、清空字段预览与护栏同步
    expect(singleTidyDrawer).toContain('loadError')
    expect(singleTidyDrawer).toContain('submitError')
    expect(singleTidyDrawer).toContain('refreshBaseVersion')
    expect(singleTidyDrawer).toContain('刷新版本')
    expect(singleTidyDrawer).toContain('重新提交')
    expect(singleTidyDrawer).toContain('!loading && !loadError')
    expect(singleTidyDrawer).toContain('@dirty-change')
    expect(singleTidyDrawer).toContain('cardBusyId.value !== null')
    expect(singleTidyDrawer).toContain('<ConsequenceModal')
    expect(singleTidyDrawer).toContain('将清空现行概要')
    expect(singleTidyDrawer).toContain('将清空召回时机')

    // MemoriesPage / SceneScopePicker / CreateMemoryModal / MemoryList / MemoryHistoryDrawer / IndexRail / EntryLinksPanel
    expect(memoriesPage).toContain('isImeComposing')
    expect(memoriesPage).toContain('isTextInputTarget')
    expect(memoriesPage.indexOf('if (isTextInputTarget(event.target)) return')).toBeLessThan(
      memoriesPage.indexOf('editorRef.value?.exitEditing()'),
    )
    expect(memoriesPage).toContain('isArrowNav && (isFullscreen.value')

    expect(sceneScopePicker).toContain('isImeComposing')
    expect(sceneScopePicker).toContain('k-slug-add')
    expect(sceneScopePicker).toContain('添加')

    expect(createMemoryModal).toContain('<ConsequenceModal')
    expect(createMemoryModal).toContain('hasUnsavedDraft')
    expect(createMemoryModal).toContain('create-footer')

    expect(memoryList).toContain('k-filter-pill-text')
    expect(memoryList).toContain('batchEligibleCount')
    expect(memoryList).toContain('is-batch-disabled')
    expect(memoryList).toContain('is-selected')
    expect(memoryList).toContain('<ListFilterBar')
    expect(memoryList).toContain('摘要 · 不可选')

    expect(memoryHistoryDrawer).toContain('tone="primary"')
    expect(memoryHistoryDrawer).toContain('还原此版本')
    expect(memoryHistoryDrawer).toContain('重置基准')
    expect(memoryHistoryDrawer).toContain(':content="{ align: \'end\', sideOffset: 6 }"')
    expect(memoryHistoryDrawer).not.toContain('charDeltaText')

    expect(memoryIndexRail).toContain('k-tree-item')
    expect(layoutCss).toMatch(/\.k-tree-item:hover \.k-count\s*\{[^}]*var\(--ui-text-muted\)/)
    expect(memoryIndexRail).toMatch(/@media \(pointer: coarse\)[\s\S]*?\.health-budget-btn/)
    expect(entryLinksPanel).toContain('@media (pointer: coarse)')

    // QuickCaptureModal & ConsoleLayout：原地随手记、新建场景选择与三态启动加载、脏态关闭确认与移动抽屉细节
    expect(quickCaptureModal).toContain('discardConfirmOpen')
    expect(quickCaptureModal).toContain('createScope')
    expect(quickCaptureModal).toContain('<SegmentedChoice')
    expect(quickCaptureModal).toContain('resetMetaFromCandidate')
    expect(quickCaptureModal).not.toContain('<USwitch')
    expect(quickCaptureModal).toContain('k-chip cand-btn')
    expect(primitivesCss).toMatch(
      /@media \(pointer: coarse\)[\s\S]*?\.k-chip[\s\S]*?min-height:\s*36px/,
    )

    expect(consoleLayout).toContain('<QuickCaptureModal')
    expect(consoleLayout).toContain('captureRoute')
    expect(consoleLayout).toContain('isImeComposing')
    expect(consoleLayout).toContain('isTextInputTarget')
    expect(consoleLayout).toContain(".drawer-link[aria-current='page']")
    expect(consoleLayout).not.toMatch(/:name="icons\.settings"[\s\S]*?账号与登录设备/)
  })

  it('界面中引用的全部 icons.* 均已在 icons.ts 注册，且没有直接写死未打包的 i-lucide-*', () => {
    const registered = new Set(Object.keys(icons))
    const missing: string[] = []
    const rawIconLiterals: string[] = []
    for (const [path, source] of Object.entries(vueSources)) {
      if (path.includes('__tests__') || path.endsWith('/icons.ts')) continue
      for (const m of source.matchAll(/\bicons\.([a-zA-Z0-9_]+)/g)) {
        if (!registered.has(m[1]!)) missing.push(`${path}: icons.${m[1]}`)
      }
      if (source.includes('i-lucide-')) rawIconLiterals.push(path)
    }
    expect(missing).toEqual([])
    expect(rawIconLiterals).toEqual([])
  })
})
