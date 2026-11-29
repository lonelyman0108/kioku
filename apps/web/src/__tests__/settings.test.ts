import { describe, expect, it } from 'vitest'

import accountDataSettings from '../components/AccountDataSettings.vue?raw'
import backgroundTasksIndicator from '../components/BackgroundTasksIndicator.vue?raw'
import dataTransferPanel from '../components/DataTransferPanel.vue?raw'
import issueKeyModal from '../components/IssueKeyModal.vue?raw'
import keysSettings from '../components/KeysSettings.vue?raw'
import modelSettings from '../components/ModelSettings.vue?raw'
import modelUsageLogDetailPanel from '../components/ModelUsageLogDetailPanel.vue?raw'
import modelUsageSettings from '../components/ModelUsageSettings.vue?raw'
import organizeIndexRail from '../components/OrganizeIndexRail.vue?raw'
import segmentedChoice from '../components/SegmentedChoice.vue?raw'
import consoleLayout from '../layouts/ConsoleLayout.vue?raw'
import credentialsPage from '../pages/CredentialsPage.vue?raw'
import inboxPage from '../pages/InboxPage.vue?raw'
import settingsPage from '../pages/SettingsPage.vue?raw'

function extractTagBlock(source: string, marker: string, closingTag: string): string {
  const start = source.indexOf(marker)
  expect(start, `未找到 ${marker}`).toBeGreaterThan(-1)
  const end = source.indexOf(closingTag, start)
  expect(end, `未找到 ${closingTag}`).toBeGreaterThan(start)
  return source.slice(start, end + closingTag.length)
}

describe('设置页六子视图架构、安全交互与外壳收口', () => {
  it('SettingsPage 具备三组六项左目录轨、极简版本号底栏、窄屏横滑切换条与未保存守卫', () => {
    expect(settingsPage).toContain('grid-template-columns: 216px minmax(0, 1fr)')
    expect(settingsPage).toContain('终端与密钥')
    expect(settingsPage).toContain('嵌入与索引')
    expect(settingsPage).toContain('对话与整理')
    expect(settingsPage).toContain('定时计划')
    expect(settingsPage).toContain('调用与用量')
    expect(settingsPage).toContain('账号与登录设备')
    expect(settingsPage).toContain('备份与迁移')
    expect(settingsPage).toContain('rail-foot-min')
    expect(settingsPage).toContain('settings-mobile-nav')
    expect(settingsPage).toContain('useUnsavedChangesGuard')
    expect(settingsPage).toContain('resolveSettingsSection')
    expect(settingsPage).toContain('ModelUsageSettings')
  })

  it('ModelUsageSettings 具备三子标签、传统页码分页、默认收起行内展开与四处深链联动', () => {
    expect(modelUsageSettings).toContain('用量总览')
    expect(modelUsageSettings).toContain('调用日志')
    expect(modelUsageSettings).toContain('单价与保留设置')
    expect(modelUsageSettings).toContain('expandedRowIds = ref<Set<string>>(new Set())')
    expect(modelUsageSettings).toContain('buildPaginationItems')
    expect(modelUsageSettings).toContain('snapshotBefore')
    expect(modelUsageSettings).toContain('<ConsequenceModal')
    expect(modelUsageSettings).toContain('api.modelUsageLogDetail')
    expect(modelUsageSettings).toContain('api.purgeModelUsage')

    expect(backgroundTasksIndicator).toContain('modelUsageRoute')
    expect(organizeIndexRail).toContain('modelUsageRoute')
    expect(inboxPage).toContain('modelUsageRoute')
    expect(modelSettings).toContain('modelUsageRoute')
  })

  it('KeysSettings 与 460px 编辑抽屉满足双栏纸墨布局、多维筛选与安全红线', () => {
    expect(keysSettings).toContain('read-layout has-rail')
    expect(keysSettings).toContain('key-filter-bar')
    expect(keysSettings).toContain('pruneStaleKeyFilter')
    expect(keysSettings).toContain('清空筛选')
    expect(keysSettings).toContain('v-if="revokedKeys.length"')
    expect(keysSettings).toContain('.key-ledger-main {\n    flex: none;\n    width: 100%;')
    // 轮换先经过 ConsequenceModal 二次确认，再展示不可误关的一次性明文弹窗
    expect(keysSettings).toContain('confirmRotate')
    expect(keysSettings).toContain('确认轮换')
    const rotatedModal = extractTagBlock(
      keysSettings,
      ':open="rotatedSecret !== null"',
      '</UModal>',
    )
    expect(rotatedModal).toContain(':dismissible="false"')
    expect(rotatedModal).toContain(':close="false"')

    // 460px 右滑抽屉、仅保留一行凭据匹配统计与链接、签发后锁定一次性明文弹窗
    expect(issueKeyModal).toContain('<USlideover')
    expect(issueKeyModal).toContain('max-w-[460px]')
    expect(issueKeyModal).toContain('countMatchingCredentials')
    expect(issueKeyModal).toContain('credentialsQuery.isError.value')
    expect(issueKeyModal).toContain('前往凭据')
    const issuedModal = extractTagBlock(issueKeyModal, ':open="issued !== null"', '</UModal>')
    expect(issuedModal).toContain(':dismissible="false"')
    expect(issuedModal).toContain(':close="false"')
  })

  it('ModelSettings 拆为嵌入、对话与定时三视图，采用 880px 纯纸面、吸底 SaveBar 与清理旧测试状态', () => {
    expect(modelSettings).toContain('--canvas-max: 880px')
    expect(modelSettings).toContain('嵌入与索引')
    expect(modelSettings).toContain('对话与整理')
    expect(modelSettings).toContain('定时计划')
    expect(modelSettings).toContain('清除密钥')
    expect(modelSettings).toContain('summary-block')
    expect(modelSettings).toContain('<SaveBar')
    expect(modelSettings).toContain('formatHoursHuman')
    expect(modelSettings).toContain('formatNextRunHint')
    expect(modelSettings).toContain('api.runDream')
    expect(modelSettings).toContain('delete testResults.embedding')
    expect(modelSettings).toContain('delete testResults.chat_llm')
  })

  it('账号与登录设备与备份与迁移拆分独立，且满足安全确认、ARIA 语义与无套娃纸墨样式', () => {
    expect(accountDataSettings).not.toContain('DataTransferPanel')
    expect(accountDataSettings).toContain('username-static')
    expect(accountDataSettings).toContain('下线其他设备')
    expect(accountDataSettings).toContain('r.reason.status === 404')
    expect(accountDataSettings).toContain('<ConsequenceModal')
    expect(accountDataSettings).toContain('useLogout')

    expect(dataTransferPanel).not.toContain('transfer-box')
    expect(dataTransferPanel).toContain('备份与迁移')
    expect(dataTransferPanel).toContain('role="radiogroup"')
    expect(dataTransferPanel).toContain('role="radio"')
    expect(dataTransferPanel).toContain(':aria-checked="exportMode === card.value"')
    expect(dataTransferPanel).toContain('exportPassphraseIssue')
    expect(dataTransferPanel).toContain('api.previewImport')
    expect(dataTransferPanel).toContain('api.applyImport')
  })

  it('全局外壳与跳转入口对齐：移动端账号入口、搜索占位提示、凭据新建查询参数与子页直达链接', () => {
    expect(consoleLayout).toContain('placeholder="搜索记忆、凭据或跳转页面"')
    expect(consoleLayout).toContain("settingsRoute('account')")
    const accountEntries = consoleLayout.match(/账号与数据/g) ?? []
    expect(accountEntries.length).toBeGreaterThanOrEqual(2)

    expect(credentialsPage).toContain('route.query.new')
    expect(credentialsPage).toContain("newFlag !== '1'")
    expect(backgroundTasksIndicator).toContain("settingsRoute('embed')")
    expect(organizeIndexRail).toContain("settingsRoute('schedule')")
  })

  it('设置页与调用用量满足多设备容器查询、卡片降级、粗指针热区与宽屏对齐约束', () => {
    // ModelUsageSettings：统一 1320px 居中轴、容器查询、动态 SVG、紧凑日志卡、移动端单价卡与吸底 SaveBar
    expect(modelUsageSettings).toContain('--canvas-max: 1320px')
    expect(modelUsageSettings).toContain('container-type: inline-size')
    expect(modelUsageSettings).toContain('@container usage-scroll (max-width: 1020px)')
    expect(modelUsageSettings).toContain('@container usage-scroll (max-width: 900px)')
    expect(modelUsageSettings).toContain('ResizeObserver')
    expect(modelUsageSettings).toContain('computeAxisLabelFlags')
    expect(modelUsageSettings).toContain('toggleSelectedBucket')
    expect(modelUsageSettings).toContain('log-card-list')
    expect(modelUsageSettings).toContain('pricing-mobile-list')
    expect(modelUsageSettings).toContain('breakdown-mobile-list')
    expect(modelUsageSettings).toContain("label: '手动关闭'")
    expect(modelUsageSettings).toContain('<SaveBar')
    expect(modelUsageSettings).toContain('@media (pointer: coarse)')
    expect(modelUsageSettings).toContain('.ledger-table.is-compact.is-tight tr.detail-row > td')

    // ModelUsageLogDetailPanel：桌面表格 sticky 100cqi 与容器查询单列、左对齐 KV、纵向重试时间线
    expect(modelUsageLogDetailPanel).toContain('position: sticky')
    expect(modelUsageLogDetailPanel).toContain('width: 100cqi')
    expect(modelUsageLogDetailPanel).toContain('@container exp-panel')
    expect(modelUsageLogDetailPanel).toContain('retry-timeline-list')
    expect(modelUsageLogDetailPanel).toContain('justify-content: flex-start')

    // SegmentedChoice：支持防溢出折行与粗指针热区
    expect(segmentedChoice).toContain('flex-wrap: wrap')
    expect(segmentedChoice).toContain('max-width: 100%')
    expect(segmentedChoice).toContain('@media (pointer: coarse)')

    // SettingsPage：挂载自动滚至当前项、1024-1199 窄轨、768 紧凑项、错误计数徽标与 1841px 外翼边线
    expect(settingsPage).toContain('onMounted')
    expect(settingsPage).toContain("inline: 'center'")
    expect(settingsPage).toContain('grid-template-columns: 184px minmax(0, 1fr)')
    expect(settingsPage).toContain('mobile-nav-count')
    expect(settingsPage).toContain('border-inline: 1px solid var(--ui-border-accented)')

    // AccountDataSettings / ModelSettings / KeysSettings 响应式修复
    expect(accountDataSettings).toContain('overflow-wrap: anywhere')
    expect(accountDataSettings).toContain('word-break: break-all')
    expect(modelSettings).toContain('.savebar-dock.is-idle')
    expect(modelSettings).toContain('@media (max-height: 760px)')
    expect(keysSettings).toContain('grid-template-columns: repeat(2, minmax(0, 1fr))')
    expect(keysSettings).toContain('quick-connect-strip')
  })
})
