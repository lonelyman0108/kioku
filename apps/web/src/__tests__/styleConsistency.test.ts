import { readdirSync, readFileSync } from 'node:fs'

import dropdownMenuDefaultTheme from '#build/ui/dropdown-menu'
import inputMenuDefaultTheme from '#build/ui/input-menu'
import popoverDefaultTheme from '#build/ui/popover'
import selectDefaultTheme from '#build/ui/select'
import selectMenuDefaultTheme from '#build/ui/select-menu'
import switchDefaultTheme from '#build/ui/switch'
import { tv } from '@nuxt/ui/utils/tv'
import { describe, expect, it } from 'vitest'

import { theme } from '../theme'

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

describe('全站全局视觉令牌与主题基线约束', () => {
  it('公共组件样式层与全部 Vue 文件严守纸墨零阴影、零硬编码与字号底线', () => {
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
    const nativeCheckboxes: string[] = []
    const nativeSelects: string[] = []
    const undersized: string[] = []

    const vueEntries = Object.entries(vueFiles)
    expect(vueEntries.length).toBeGreaterThan(20)
    for (const [path, source] of vueEntries) {
      const stripped = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/<!--[\s\S]*?-->/g, '')
      if (/(?<![-\w])box-shadow\s*:/i.test(stripped)) shadowedVueFiles.push(path)
      if (/type\s*=\s*["']checkbox["']/.test(stripped)) nativeCheckboxes.push(path)
      if (/<select\b/i.test(stripped)) nativeSelects.push(path)

      const sanitized = path.endsWith('BackgroundTasksIndicator.vue')
        ? stripped
            .replace(/\.ring-count\s*\{[^}]*\}/g, '')
            .replace(/\.corner-badge\s*\{[^}]*\}/g, '')
        : stripped
      if (/font-size:\s*(?:[0-9]|1[01])(?:\.\d+)?px/.test(sanitized)) {
        undersized.push(path)
      }
    }
    expect(shadowedVueFiles).toEqual([])
    expect(nativeCheckboxes).toEqual([])
    expect(nativeSelects).toEqual([])
    expect(undersized).toEqual([])
  })

  it('全局 theme.ts 满足触控热区、零圆角复选框与下拉弹层防截断约束', () => {
    expect(theme.inputNumber.defaultVariants).toEqual({ fixed: true })
    expect(theme.inputNumber.variants.size.sm).toContain('pointer-coarse:min-h-9')
    expect(theme.input.variants.size.sm.base).toContain('pointer-coarse:min-h-9')
    expect(theme.checkbox.slots.base).toContain('rounded-none')
    expect(JSON.stringify(theme.toaster.compoundVariants)).toContain('bottom-16 max-sm:bottom-20')
    expect(mainCss).toContain("[role='checkbox']")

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
        expect(content, `${name}(${size}) 应允许内容自适应展开`).toMatch(/(?:^|\s)w-auto(?:\s|$)/)
        expect(content, `${name}(${size}) 应使用纸墨描边`).toContain('ring-rule')

        for (const [slotName, cls] of [
          ['itemLabel', ui.itemLabel!()],
          ['itemDescription', ui.itemDescription!()],
        ] as const) {
          expect(cls, `${name}.${slotName}(${size}) 不应截断`).not.toMatch(
            /(?:^|\s)truncate(?:\s|$)/,
          )
          expect(cls, `${name}.${slotName}(${size}) 应允许折行`).toContain('whitespace-normal')
        }
      }

      const dm = resolveSlots(dropdownMenuTv, { size })
      expect(dm.content!()).toContain('w-auto')
      expect(dm.content!()).toContain('ring-rule')
    }

    const popContent = resolveSlots(popoverTv).content!()
    expect(popContent).toContain('ring-rule')

    const switchTv = tv({
      extend: tv(switchDefaultTheme),
      ...theme.switch,
    } as Parameters<typeof tv>[0])
    const sw = resolveSlots(switchTv)
    expect(sw.base!()).toContain('rounded-none')
    expect(sw.base!()).not.toContain('rounded-full')
    expect(sw.thumb!()).toContain('rounded-none')
    expect(sw.thumb!()).not.toContain('rounded-full')
  })
})
