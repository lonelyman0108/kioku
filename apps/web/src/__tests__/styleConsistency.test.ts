import { readdirSync, readFileSync } from 'node:fs'

import dropdownMenuDefaultTheme from '#build/ui/dropdown-menu'
import inputMenuDefaultTheme from '#build/ui/input-menu'
import popoverDefaultTheme from '#build/ui/popover'
import selectDefaultTheme from '#build/ui/select'
import selectMenuDefaultTheme from '#build/ui/select-menu'
import { tv } from '@nuxt/ui/utils/tv'
import { describe, expect, it } from 'vitest'

import backgroundTasksIndicator from '../components/BackgroundTasksIndicator.vue?raw'
import bootProjectCombobox from '../components/BootProjectCombobox.vue?raw'
import createMemoryModal from '../components/CreateMemoryModal.vue?raw'
import credentialWorkbench from '../components/CredentialWorkbench.vue?raw'
import dreamSuggestionCard from '../components/DreamSuggestionCard.vue?raw'
import entryLinksPanel from '../components/EntryLinksPanel.vue?raw'
import hintComponent from '../components/Hint.vue?raw'
import inlineCredentialCaptureModal from '../components/InlineCredentialCaptureModal.vue?raw'
import keysSettingsRaw from '../components/KeysSettings.vue?raw'
import memoryEditor from '../components/MemoryEditor.vue?raw'
import memoryHistoryDrawer from '../components/MemoryHistoryDrawer.vue?raw'
import memoryList from '../components/MemoryList.vue?raw'
import organizeIndexRail from '../components/OrganizeIndexRail.vue?raw'
import quickCaptureModal from '../components/QuickCaptureModal.vue?raw'
import sceneScopePicker from '../components/SceneScopePicker.vue?raw'
import segmentedChoice from '../components/SegmentedChoice.vue?raw'
import diffViewer from '../components/ui/DiffViewer.vue?raw'
import listFilterBarRaw from '../components/ui/ListFilterBar.vue?raw'
import saveBar from '../components/ui/SaveBar.vue?raw'
import sectionHeading from '../components/ui/SectionHeading.vue?raw'
import consoleLayoutRaw from '../layouts/ConsoleLayout.vue?raw'
import credentialsPage from '../pages/CredentialsPage.vue?raw'
import inboxPage from '../pages/InboxPage.vue?raw'
import { theme } from '../theme'
import themeSource from '../theme.ts?raw'
import { resolveRawI18n } from './i18nTestUtils'

const keysSettings = resolveRawI18n(keysSettingsRaw)
const listFilterBar = resolveRawI18n(listFilterBarRaw)
const consoleLayout = resolveRawI18n(consoleLayoutRaw)

const cssDir = new URL('../assets/css/', import.meta.url)
const mainCss = readFileSync(new URL('main.css', cssDir), 'utf8')
const sharedCssEntries: [string, string][] = readdirSync(cssDir)
  .filter((name) => name.endsWith('.css') && name !== 'main.css')
  .sort()
  .map((name) => [name, readFileSync(new URL(name, cssDir), 'utf8')])

const vueFiles = import.meta.glob<string>('../**/*.vue', {
  query: '?raw',
  import: 'default',
  eager: true,
})

describe('全站界面样式一致性约束', () => {
  it('顶部操作栏四枚控件等高齐平，任务入口保留圆环设计且与 sm 按钮对齐', () => {
    expect(backgroundTasksIndicator).toContain('icons.tasksIdle')
    expect(backgroundTasksIndicator).toContain('width: 26px;')
    expect(backgroundTasksIndicator).toContain('height: 26px;')
    expect(backgroundTasksIndicator).toContain('@media (max-width: 639.98px)')
    expect(backgroundTasksIndicator).toContain('@media (pointer: coarse)')
    expect(backgroundTasksIndicator).toContain('width: 36px;')
    expect(backgroundTasksIndicator).toContain('height: 36px;')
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
    expect(dreamSuggestionCard).toContain('k-kbd-hint')
    expect(dreamSuggestionCard).not.toContain('action-kbd is-outline')
    expect(dreamSuggestionCard).toContain('@media (pointer: coarse)')

    expect(saveBar).toContain('<UKbd')
    expect(createMemoryModal).toContain('<UKbd value="meta" variant="solid" />')
    expect(createMemoryModal).toContain('k-kbd-hint')
    expect(quickCaptureModal).toContain('<UKbd value="meta" variant="solid" />')
    expect(quickCaptureModal).toContain('k-kbd-hint')
    const primitivesCss = sharedCssEntries.find(([name]) => name === 'primitives.css')?.[1] ?? ''
    expect(primitivesCss).toMatch(
      /@media \(max-width: 767\.98px\), \(pointer: coarse\)[\s\S]*?\.k-kbd-hint[\s\S]*?display:\s*none/,
    )
  })

  it('SectionHeading 支持 compact 变体与窄屏折行，EntryLinksPanel 紧凑态不再依赖失效 :deep 选择器', () => {
    expect(sectionHeading).toContain('compact?: boolean')
    expect(sectionHeading).toContain('flex-wrap')
    expect(sectionHeading).toContain('gap-y-2')
    expect(entryLinksPanel).toContain(':compact="compact"')
    expect(entryLinksPanel).not.toContain(':deep(.section-head)')
    expect(entryLinksPanel).not.toContain(':deep(.section-title)')
  })

  it('全局交互原语满足触控热区、Toast 避让、复选框反白与 SaveBar 限高防错位约束', () => {
    // 控件触控热区、数字输入框 fixed 默认值与底部 Toast 避让
    expect(theme.inputNumber.defaultVariants).toEqual({ fixed: true })
    expect(theme.inputNumber.variants.size.sm).toContain('pointer-coarse:min-h-9')
    expect(theme.input.variants.size.sm.base).toContain('pointer-coarse:min-h-9')
    expect(theme.dropdownMenu.variants.size.sm.item).toContain('pointer-coarse:min-h-9')
    expect(theme.commandPalette.variants.size.md.item).toContain('pointer-coarse:min-h-9')
    const squareVariants = (
      theme.button.compoundVariants as readonly Record<string, unknown>[]
    ).filter((item) => item.square === true)
    expect(squareVariants).toHaveLength(5)
    for (const item of squareVariants) {
      expect(String(item.class)).toContain('pointer-coarse:min-w-9')
    }
    expect(theme.switch.slots.container).toContain('pointer-coarse:min-h-9')
    expect(theme.checkbox.slots.base).toContain('rounded-none')
    expect(theme.checkbox.slots.base).toContain('overflow-visible')
    expect(theme.checkbox.slots.base).toContain('pointer-coarse:after:-inset-2.5')
    expect(theme.checkbox.slots.label).toContain('pointer-coarse:min-h-9')
    expect(JSON.stringify(theme.toaster.compoundVariants)).toContain('bottom-16 max-sm:bottom-20')

    // 选中行内复选框反白显色
    expect(mainCss).toContain("[role='checkbox']")
    expect(mainCss).toContain('--ui-primary: var(--ui-on-selected)')
    expect(mainCss).toContain('--ui-rule: var(--ui-on-selected)')
    expect(mainCss).toContain('--ui-text-inverted: var(--ui-selected)')

    // Hint 与 SegmentedChoice 粗指针热区统一 36px，常规/紧凑高度分别对齐 Nuxt UI md/sm
    expect(hintComponent).toContain('pointer-coarse:size-9')
    expect(segmentedChoice).toContain('height: 30px;')
    expect(segmentedChoice).toContain('height: 26px;')
    expect(segmentedChoice).not.toContain('min-height: 34px')

    // SceneScopePicker 窄容器内单列堆叠，防止手机弹窗横向挤压
    expect(sceneScopePicker).toContain('container-type: inline-size')
    expect(sceneScopePicker).toContain('@container (max-width: 420px)')

    // SaveBar 限高、可选空闲禁用、窄屏报错独占整行与短屏不覆写横向内边距
    expect(saveBar).toContain('max-height: min(32dvh, 240px)')
    expect(saveBar).toContain('disableDiscardWhenIdle')
    expect(saveBar).toContain('.save-actions')
    expect(saveBar).toContain('flex: 1 0 100%')
    expect(saveBar).toContain(':where(.save-top:not(.has-extra)) .save-main')
    expect(saveBar).toContain('padding-block: 7px')
  })

  it('公共组件样式层与全部 Vue 文件严守纸墨零阴影、零硬编码与字号约束', () => {
    expect(sharedCssEntries.length).toBeGreaterThanOrEqual(4)

    const isWrappedInLayerComponents = (stripped: string): boolean => {
      const text = stripped.trim()
      const head = /^@layer\s+components\s*\{/.exec(text)
      if (!head || !text.endsWith('}')) return false
      let depth = 0
      for (let i = head[0].length - 1; i < text.length; i++) {
        if (text[i] === '{') depth++
        else if (text[i] === '}') {
          depth--
          if (depth === 0) return i === text.length - 1
        }
      }
      return false
    }

    const violations: string[] = []
    for (const [name, raw] of sharedCssEntries) {
      const css = raw.replace(/\/\*[\s\S]*?\*\//g, '')
      if (!isWrappedInLayerComponents(css)) {
        violations.push(`${name}: 未完整包裹在单个 @layer components { ... } 块内`)
      }
      if (/#[0-9a-f]{3,8}\b/i.test(css)) {
        violations.push(`${name}: 出现十六进制硬编码色值`)
      }
      if (/(?<![-\w])(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\s*\(/i.test(css)) {
        violations.push(`${name}: 出现硬编码函数色值`)
      }
      if (
        /PingFang|Microsoft YaHei|Noto Sans|SF Mono|Menlo|Consolas|-apple-system|BlinkMacSystemFont/i.test(
          css,
        )
      ) {
        violations.push(`${name}: 出现硬编码字体名`)
      }
      for (const m of css.matchAll(/(?<![-\w])font-family\s*:\s*([^;{}]+)/gi)) {
        const val = m[1]!.trim()
        if (!/^(?:var\(--font-[\w-]+\)|inherit)$/.test(val)) {
          violations.push(`${name}: font-family 未使用字体变量 (${val})`)
        }
      }
      if (/(?<![-\w])box-shadow\s*:/i.test(css)) {
        violations.push(`${name}: 出现禁止的 box-shadow`)
      }
      for (const m of css.matchAll(/(?<![-\w])border-[\w-]*radius\s*:\s*([^;{}]+)/gi)) {
        const val = m[1]!.trim()
        if (!/^0(?:px|rem|em|%)?$/.test(val)) {
          violations.push(`${name}: 出现非零 border-radius (${val})`)
        }
      }
      if (/(?<![-\w])font-size\s*:\s*(?:[0-9]|1[01])(?:\.\d+)?px/i.test(css)) {
        violations.push(`${name}: 出现小于 12px 的字号`)
      }
      if (/!\s*important\b/i.test(css)) {
        violations.push(`${name}: 出现禁止的 !important`)
      }
    }
    expect(violations).toEqual([])

    const shadowedVueFiles: string[] = []
    for (const [path, source] of Object.entries(vueFiles)) {
      const stripped = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/<!--[\s\S]*?-->/g, '')
      if (/(?<![-\w])box-shadow\s*:/i.test(stripped)) {
        shadowedVueFiles.push(path)
      }
    }
    expect(shadowedVueFiles).toEqual([])
  })

  it('全站 Vue 文件统一使用 UCheckbox，不再残留原生 checkbox 或 2px 弹层粗边', () => {
    const nativeCheckboxes: string[] = []
    const thickModalRings: string[] = []
    for (const [path, source] of Object.entries(vueFiles)) {
      if (/type\s*=\s*["']checkbox["']/.test(source)) {
        nativeCheckboxes.push(path)
      }
      if (/ring-2\s+ring-rule/.test(source)) {
        thickModalRings.push(path)
      }
    }
    expect(nativeCheckboxes).toEqual([])
    expect(thickModalRings).toEqual([])
  })

  it('全站 Vue 文件除任务进度环微标外不出现小于 12px 的字号，数字计数与统计不误用等宽字体', () => {
    const undersized: string[] = []
    for (const [path, source] of Object.entries(vueFiles)) {
      const sanitized = path.endsWith('BackgroundTasksIndicator.vue')
        ? source.replace(/\.ring-count\s*\{[^}]*\}/g, '').replace(/\.corner-badge\s*\{[^}]*\}/g, '')
        : source
      if (/font-size:\s*(?:[0-9]|1[01])(?:\.\d+)?px/.test(sanitized)) {
        undersized.push(path)
      }
    }
    expect(undersized).toEqual([])

    const numericSources: [string, string, RegExp][] = [
      ['ConsoleLayout.vue', consoleLayout, /\.nav-count\s*\{[^}]*--font-mono/],
      [
        'BackgroundTasksIndicator.vue',
        backgroundTasksIndicator,
        /\.ring-count\s*\{[^}]*--font-mono/,
      ],
      [
        'BackgroundTasksIndicator.vue',
        backgroundTasksIndicator,
        /\.corner-badge\s*\{[^}]*--font-mono/,
      ],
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

  it('全局下拉与弹层合并主题严防锁宽截断、触发器挤压及原生下拉回潮', () => {
    const sizes = ['xs', 'sm', 'md', 'lg', 'xl'] as const

    const selectTv = tv({ extend: tv(selectDefaultTheme), ...theme.select } as Parameters<
      typeof tv
    >[0])
    const selectMenuTv = tv({
      extend: tv(selectMenuDefaultTheme),
      ...theme.selectMenu,
    } as Parameters<typeof tv>[0])
    const inputMenuTv = tv({
      extend: tv(inputMenuDefaultTheme),
      ...theme.inputMenu,
    } as Parameters<typeof tv>[0])
    const dropdownMenuTv = tv({
      extend: tv(dropdownMenuDefaultTheme),
      ...theme.dropdownMenu,
    } as Parameters<typeof tv>[0])
    const popoverTv = tv({
      extend: tv(popoverDefaultTheme),
      ...theme.popover,
    } as Parameters<typeof tv>[0])

    type SlotMap = Record<string, () => string>
    const resolveSlots = (fn: unknown, props?: Record<string, unknown>): SlotMap =>
      (fn as (p?: Record<string, unknown>) => SlotMap)(props)

    for (const size of sizes) {
      for (const [name, ui] of [
        ['select', resolveSlots(selectTv, { size })],
        ['selectMenu', resolveSlots(selectMenuTv, { size })],
        ['inputMenu', resolveSlots(inputMenuTv, { size })],
      ] as const) {
        const content = ui.content!()
        expect(content, `${name}(${size}) 不应锁死触发器宽度`).not.toMatch(
          /(?:^|\s)w-\(--reka-[\w-]+-trigger-width\)/,
        )
        expect(content, `${name}(${size}) 不应把 max-w 绑死在 available-width`).not.toMatch(
          /max-w-\[[^\]]*--reka-select-content-available-width/,
        )
        expect(content, `${name}(${size}) 应允许内容自适应展开`).toMatch(/(?:^|\s)w-auto(?:\s|$)/)
        expect(content, `${name}(${size}) 应以触发器宽为下限`).toMatch(
          /(?:^|\s)min-w-\(--reka-[\w-]+-trigger-width\)/,
        )
        expect(content, `${name}(${size}) 应受视口上限保护`).toContain(
          'max-w-[min(24rem,calc(100vw-1rem))]',
        )
        expect(content, `${name}(${size}) 应使用纸墨描边`).toContain('ring-rule')

        for (const [slotName, cls] of [
          ['itemLabel', ui.itemLabel!()],
          ['itemDescription', ui.itemDescription!()],
        ] as const) {
          expect(cls, `${name}.${slotName}(${size}) 不应截断`).not.toMatch(
            /(?:^|\s)truncate(?:\s|$)/,
          )
          expect(cls, `${name}.${slotName}(${size}) 应允许折行`).toContain('whitespace-normal')
          expect(cls, `${name}.${slotName}(${size}) 应允许长词断行`).toContain('wrap-break-word')
          expect(cls, `${name}.${slotName}(${size}) 应具备 min-w-0`).toContain('min-w-0')
        }

        const trailing = ui.itemTrailing!()
        expect(trailing, `${name}.itemTrailing(${size}) 应禁止挤压`).toContain('shrink-0')
        expect(trailing, `${name}.itemTrailing(${size}) 应垂直居中`).toContain('self-center')
      }

      const selectBase = resolveSlots(selectTv, { size }).base!()
      expect(selectBase).toContain('max-w-full')
      expect(selectBase).toContain('min-w-0')

      const selectMenuBase = resolveSlots(selectMenuTv, { size }).base!()
      expect(selectMenuBase).toContain('max-w-full')
      expect(selectMenuBase).toContain('min-w-0')

      const inputMenuRoot = resolveSlots(inputMenuTv, { size }).root!()
      expect(inputMenuRoot).toContain('max-w-full')
      expect(inputMenuRoot).toContain('min-w-0')

      const dm = resolveSlots(dropdownMenuTv, { size })
      expect(dm.content!()).toContain('w-auto')
      expect(dm.content!()).toContain('max-w-[min(24rem,calc(100vw-1rem))]')
      expect(dm.content!()).toContain('ring-rule')
      for (const [slotName, cls] of [
        ['label', dm.label!()],
        ['itemLabel', dm.itemLabel!()],
        ['itemDescription', dm.itemDescription!()],
      ] as const) {
        expect(cls, `dropdownMenu.${slotName}(${size}) 不应截断`).not.toMatch(
          /(?:^|\s)truncate(?:\s|$)/,
        )
        expect(cls, `dropdownMenu.${slotName}(${size}) 应允许折行`).toContain('whitespace-normal')
      }
      expect(dm.itemTrailing!()).toContain('shrink-0')
      expect(dm.itemTrailing!()).toContain('self-center')
    }

    const popContent = resolveSlots(popoverTv).content!()
    expect(popContent).toContain('ring-rule')
    expect(popContent).toContain('max-w-[calc(100vw-1rem)]')

    // 全仓源码静态拦截：禁止原生 select 与固定死宽下拉内容
    const nativeSelects: string[] = []
    const fixedWidthPopups: string[] = []
    const popupOpenTagRe =
      /<U(?:DropdownMenu|Select|SelectMenu|InputMenu)\b(?:"[^"]*"|'[^']*'|[^>"'])*>/gs
    const fixedContentUiRe = /:ui="\{[^"]*content:\s*'(?:[^']*\s)?w-(?:\d+|\[)/
    for (const [path, source] of Object.entries(vueFiles)) {
      const stripped = source.replace(/<!--[\s\S]*?-->/g, '')
      if (/<select\b/i.test(stripped)) {
        nativeSelects.push(path)
      }
      for (const m of stripped.matchAll(popupOpenTagRe)) {
        if (fixedContentUiRe.test(m[0])) {
          fixedWidthPopups.push(path)
          break
        }
      }
    }
    expect(nativeSelects).toEqual([])
    expect(fixedWidthPopups).toEqual([])

    // BootProjectCombobox 必须经 UPopover Teleport 托管弹层，禁止本地绝对定位菜单
    expect(bootProjectCombobox).toContain('<UPopover')
    expect(bootProjectCombobox).not.toMatch(/\.combo-menu\s*\{[^}]*position:\s*absolute/)

    // KeysSettings 禁止横排多下拉，统一收敛为单筛选弹层与共享筛选标签
    expect(keysSettings).not.toContain('<USelect')
    expect(keysSettings).toContain('<UPopover')
    expect(keysSettings).toContain('k-filter-pill')
    expect(keysSettings).toContain('aria-label="清除搜索"')

    // 共享 ListFilterBar 与 .k-filter-pill 保持统一高度、无障碍标签与触屏热区
    expect(listFilterBar).toContain('min-height: 40px;')
    expect(listFilterBar).toContain('min-height: 30px;')
    expect(listFilterBar).toContain('min-height: 44px;')
    expect(listFilterBar).toContain('aria-label="清除搜索"')
    expect(listFilterBar).toContain('icons.filterX')
    const primitivesCss = sharedCssEntries.find(([name]) => name === 'primitives.css')?.[1] ?? ''
    expect(primitivesCss).toContain('.k-filter-pill')
    expect(primitivesCss).toContain('.k-micro-tab')
    expect(organizeIndexRail).not.toContain("content: 'w-56'")
    expect(hintComponent).toContain('max-w-[min(20rem,calc(100vw-1.5rem))]')
  })
})
