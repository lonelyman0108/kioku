import { describe, expect, it } from 'vitest'

import backgroundTasksIndicator from '../components/BackgroundTasksIndicator.vue?raw'
import createMemoryModal from '../components/CreateMemoryModal.vue?raw'
import credentialWorkbench from '../components/CredentialWorkbench.vue?raw'
import dreamSuggestionCard from '../components/DreamSuggestionCard.vue?raw'
import entryLinksPanel from '../components/EntryLinksPanel.vue?raw'
import inlineCredentialCaptureModal from '../components/InlineCredentialCaptureModal.vue?raw'
import keysSettings from '../components/KeysSettings.vue?raw'
import memoryEditor from '../components/MemoryEditor.vue?raw'
import memoryHistoryDrawer from '../components/MemoryHistoryDrawer.vue?raw'
import memoryList from '../components/MemoryList.vue?raw'
import organizeIndexRail from '../components/OrganizeIndexRail.vue?raw'
import quickCaptureModal from '../components/QuickCaptureModal.vue?raw'
import diffViewer from '../components/ui/DiffViewer.vue?raw'
import saveBar from '../components/ui/SaveBar.vue?raw'
import sectionHeading from '../components/ui/SectionHeading.vue?raw'
import consoleLayout from '../layouts/ConsoleLayout.vue?raw'
import credentialsPage from '../pages/CredentialsPage.vue?raw'
import inboxPage from '../pages/InboxPage.vue?raw'
import themeSource from '../theme.ts?raw'

const vueFiles = import.meta.glob<string>('../**/*.vue', {
  query: '?raw',
  import: 'default',
  eager: true,
})

describe('全站界面样式一致性约束', () => {
  it('顶部操作栏四枚控件统一采用 size="sm"、带文字入口与无框 UKbd 快捷键', () => {
    expect(backgroundTasksIndicator).toContain('<UButton')
    expect(backgroundTasksIndicator).toContain('size="sm"')
    expect(backgroundTasksIndicator).toContain('<span>任务</span>')
    expect(backgroundTasksIndicator).not.toMatch(/class="task-trigger["\s]/)
    expect(backgroundTasksIndicator).not.toContain('class="corner-badge"')
    expect(backgroundTasksIndicator).not.toContain('ink-outline-btn')
    expect(backgroundTasksIndicator).not.toContain('quiet-action')

    expect(consoleLayout).toContain('label="随手记"')
    expect(consoleLayout).toContain('<UKbd value="meta" variant="subtle" />')
    expect(consoleLayout).toContain('<UKbd value="j" variant="subtle" />')
    expect(consoleLayout).toMatch(/ref="accountButton"[\s\S]*?size="sm"/)
    expect(consoleLayout).toContain('drawer-account-action')
    expect(consoleLayout).toContain('@media (max-width: 479.98px)')
  })

  it('整理页左栏与审校工作台统一使用 UButton，消除原生按钮混用', () => {
    expect(organizeIndexRail).not.toContain('rail-action-btn')
    expect(organizeIndexRail).not.toContain('status-dismiss-btn')
    expect(organizeIndexRail).not.toContain('failures-toggle')
    expect(organizeIndexRail).toContain('justify-start gap-1.5 px-2 py-1')

    expect(dreamSuggestionCard).not.toContain('open-entry-link')
    expect(inboxPage).not.toContain('group-mini-btn')
    expect(inboxPage).not.toContain('batch-clear-btn')
    expect(keysSettings).not.toContain('filter-clear-x')
    expect(credentialWorkbench).not.toContain('realm-toggle')
    expect(inlineCredentialCaptureModal).not.toContain('realm-chip')
    expect(credentialsPage).not.toContain('subbar-reset')
    expect(memoryList).not.toContain('meta-link')
  })

  it('全站快捷键提示统一采用无边框 UKbd 并在窄屏或触屏下隐藏', () => {
    expect(themeSource).toContain("variant: 'solid' as const")
    expect(themeSource).toContain('text-inverted/80')

    expect(dreamSuggestionCard).toContain('<UKbd')
    expect(dreamSuggestionCard).not.toContain('action-kbd is-outline')
    expect(dreamSuggestionCard).toContain('@media (pointer: coarse)')

    expect(saveBar).toContain('<UKbd')
    expect(createMemoryModal).toContain('<UKbd value="meta" variant="solid" />')
    expect(quickCaptureModal).toContain('<UKbd value="meta" variant="solid" />')
    expect(quickCaptureModal).toContain('@media (max-width: 767.98px), (pointer: coarse)')
  })

  it('SectionHeading 支持 compact 变体，EntryLinksPanel 紧凑态不再依赖失效 :deep 选择器', () => {
    expect(sectionHeading).toContain('compact?: boolean')
    expect(entryLinksPanel).toContain(':compact="compact"')
    expect(entryLinksPanel).not.toContain(':deep(.section-head)')
    expect(entryLinksPanel).not.toContain(':deep(.section-title)')
  })

  it('全站 Vue 文件不出现小于 12px 的字号，数字计数与统计不误用等宽字体', () => {
    const undersized: string[] = []
    for (const [path, source] of Object.entries(vueFiles)) {
      if (/font-size:\s*(?:[0-9]|1[01])(?:\.\d+)?px/.test(source)) {
        undersized.push(path)
      }
    }
    expect(undersized).toEqual([])

    const numericSources: [string, string, RegExp][] = [
      ['ConsoleLayout.vue', consoleLayout, /\.nav-count\s*\{[^}]*--font-mono/],
      ['BackgroundTasksIndicator.vue', backgroundTasksIndicator, /\.tl-stat\s*\{[^}]*--font-mono/],
      ['BackgroundTasksIndicator.vue', backgroundTasksIndicator, /\.tl-seq\s*\{[^}]*--font-mono/],
      [
        'BackgroundTasksIndicator.vue',
        backgroundTasksIndicator,
        /\.vec-ratio\s*\{[^}]*--font-mono/,
      ],
      ['MemoryList.vue', memoryList, /\.filter-count\s*\{[^}]*--font-mono/],
      ['QuickCaptureModal.vue', quickCaptureModal, /\.cand-score\s*\{[^}]*--font-mono/],
      ['MemoryHistoryDrawer.vue', memoryHistoryDrawer, /\.tl-diff-stat\s*\{[^}]*--font-mono/],
      ['MemoryHistoryDrawer.vue', memoryHistoryDrawer, /\.toolbar-stat\s*\{[^}]*--font-mono/],
      ['DiffViewer.vue', diffViewer, /\.diff-stats\s*\{[^}]*--font-mono/],
      ['MemoryEditor.vue', memoryEditor, /\.rail-width-badge\s*\{[^}]*--font-mono/],
    ]
    for (const [name, source, pattern] of numericSources) {
      expect(source, `${name} 数字类不应使用 --font-mono`).not.toMatch(pattern)
    }
  })
})
