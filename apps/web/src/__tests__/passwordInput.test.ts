import UForm from '@nuxt/ui/components/Form.vue'
import UFormField from '@nuxt/ui/components/FormField.vue'
import { describe, expect, it } from 'vitest'
import { createSSRApp, h } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { renderToString } from 'vue/server-renderer'

import CredentialEditFields, {
  type CredentialFormFieldRow,
} from '../components/CredentialEditFields.vue'
import PasswordInput from '../components/ui/PasswordInput.vue'
import LoginPage from '../pages/LoginPage.vue'
import { theme } from '../theme'

function makeRow(overrides: Partial<CredentialFormFieldRow> = {}): CredentialFormFieldRow {
  return {
    uid: 'row-1',
    name: 'value',
    value: 'secret-token',
    existingKey: null,
    existingUnloaded: false,
    originalValue: null,
    isMultiline: false,
    showPlain: false,
    ...overrides,
  }
}

describe('PasswordInput 框内显隐原语与凭据编辑字段', () => {
  it('PasswordInput 默认渲染隐藏态与纯图标框内切换，支持显式明文态、等宽、尺寸与禁用态', async () => {
    const hiddenHtml = await renderToString(
      createSSRApp({
        render: () =>
          h(PasswordInput, {
            modelValue: 'my-secret',
            size: 'lg',
            mono: true,
            showLabel: '显示密码',
            hideLabel: '隐藏密码',
            placeholder: '输入密码',
          }),
      }),
    )
    expect(hiddenHtml).toContain('k-password-field')
    expect(hiddenHtml).toContain('type="password"')
    expect(hiddenHtml).toContain('font-mono')
    expect(hiddenHtml).toContain('k-password-toggle')
    expect(hiddenHtml).toContain('is-size-lg')
    expect(hiddenHtml).toContain('aria-pressed="false"')
    expect(hiddenHtml).toContain('aria-label="显示密码"')
    expect(hiddenHtml).toContain('title="显示密码"')
    expect(hiddenHtml).not.toMatch(/<button[^>]*k-password-toggle[^>]*>[^<]*显示/)

    const shownHtml = await renderToString(
      createSSRApp({
        render: () =>
          h(PasswordInput, {
            modelValue: 'my-secret',
            visible: true,
            size: 'sm',
            showLabel: '显示密码',
            hideLabel: '隐藏密码',
          }),
      }),
    )
    expect(shownHtml).toContain('type="text"')
    expect(shownHtml).toContain('k-password-toggle')
    expect(shownHtml).toContain('is-size-sm')
    expect(shownHtml).toContain('aria-pressed="true"')
    expect(shownHtml).toContain('aria-label="隐藏密码"')
    expect(shownHtml).toContain('title="隐藏密码"')

    const disabledToggleHtml = await renderToString(
      createSSRApp({
        render: () =>
          h(PasswordInput, {
            modelValue: '',
            toggleDisabled: true,
            toggleTitle: '先输入新值',
            showLabel: '显示密钥',
          }),
      }),
    )
    expect(disabledToggleHtml).toContain('k-password-toggle')
    expect(disabledToggleHtml).toContain('disabled')
    expect(disabledToggleHtml).toContain('title="先输入新值"')
  })

  it('PasswordInput 在 UFormField 错误态下不产生内层双红框，且正确继承表单尺寸与禁用态', async () => {
    const errorHtml = await renderToString(
      createSSRApp({
        render: () =>
          h(
            UFormField,
            { label: '确认密码', error: '两次输入的密码不一致', size: 'sm' },
            { default: () => h(PasswordInput, { modelValue: 'abc' }) },
          ),
      }),
    )
    const inputClass = /<input[^>]*class="([^"]+)"/.exec(errorHtml)?.[1] ?? ''
    const inputTokens = inputClass.split(/\s+/)
    expect(errorHtml).toContain('aria-invalid="true"')
    expect(inputTokens).toContain('ring-0')
    expect(inputTokens).not.toContain('ring')
    expect(errorHtml).toContain('is-size-sm')

    const disabledFormHtml = await renderToString(
      createSSRApp({
        render: () =>
          h(
            UForm,
            { state: {}, disabled: true },
            {
              default: () =>
                h(
                  UFormField,
                  { label: '密码' },
                  { default: () => h(PasswordInput, { modelValue: 'abc' }) },
                ),
            },
          ),
      }),
    )
    const toggleTag = /<button[^>]*k-password-toggle[^>]*>/.exec(disabledFormHtml)?.[0] ?? ''
    expect(toggleTag).toContain('disabled')
    expect(theme.input.variants.size.lg.base).toContain('pointer-coarse:min-h-9')
  })

  it('LoginPage 使用框内显隐控件且不再包裹外置 k-input-row', async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/login', component: { render: () => null } }],
    })
    await router.push('/login')
    await router.isReady()

    const app = createSSRApp({ render: () => h(LoginPage) })
    app.use(router)
    const html = await renderToString(app)
    expect(html).toContain('k-password-field')
    expect(html).toContain('k-password-toggle')
    expect(html).not.toContain('k-input-row')
  })

  it('CredentialEditFields 展示逐项机密/明文切换，未加载密文支持按需读取或禁用切换，已加载明文直显输入框', async () => {
    const singleRow = makeRow({
      existingKey: 'value',
      existingUnloaded: true,
      value: '',
      secret: true,
    })
    const htmlDisabled = await renderToString(
      createSSRApp({
        render: () =>
          h(CredentialEditFields, {
            rows: [singleRow],
            isPrimaryRow: () => false,
            isRowEligiblePrimary: () => true,
            canLoadField: false,
          }),
      }),
    )
    expect(htmlDisabled).toContain('k-password-field')
    expect(htmlDisabled).toContain('k-password-toggle')
    expect(htmlDisabled).toContain('disabled')
    expect(htmlDisabled).toContain('edit-field-ops-col')
    expect(htmlDisabled).toContain('机密')

    const htmlLoadable = await renderToString(
      createSSRApp({
        render: () =>
          h(CredentialEditFields, {
            rows: [singleRow],
            isPrimaryRow: () => false,
            isRowEligiblePrimary: () => true,
            canLoadField: true,
          }),
      }),
    )
    expect(htmlLoadable).toContain('读取并显示已有值')

    const plainRow = makeRow({
      uid: 'plain-1',
      name: 'port',
      value: '5432',
      secret: false,
      existingUnloaded: false,
    })
    const htmlPlain = await renderToString(
      createSSRApp({
        render: () =>
          h(CredentialEditFields, {
            rows: [plainRow],
            isPrimaryRow: () => false,
            isRowEligiblePrimary: () => true,
          }),
      }),
    )
    expect(htmlPlain).toContain('明文')
    expect(htmlPlain).not.toContain('k-password-field')
    expect(htmlPlain).toContain('5432')
  })

  it('CredentialEditFields 多字段模式支持单行框内切换与多行遮蔽/展开框内隐藏', async () => {
    const single = makeRow({ uid: 'r1', name: 'password', value: 'p1' })
    const maskedMulti = makeRow({
      uid: 'r2',
      name: 'cert',
      value: 'line1\nline2\nline3',
      isMultiline: true,
      showPlain: false,
    })
    const openMulti = makeRow({
      uid: 'r3',
      name: 'private_key',
      value: 'BEGIN\nBODY\nEND',
      isMultiline: true,
      showPlain: true,
    })
    const emptyMulti = makeRow({
      uid: 'r4',
      name: 'empty_pem',
      value: '',
      existingKey: 'empty_pem',
      existingUnloaded: true,
      isMultiline: true,
      showPlain: true,
    })

    const html = await renderToString(
      createSSRApp({
        render: () =>
          h(CredentialEditFields, {
            rows: [single, maskedMulti, openMulti, emptyMulti],
            isPrimaryRow: (r) => r.uid === 'r1',
            isRowEligiblePrimary: () => true,
          }),
      }),
    )
    expect(html).not.toContain('is-single-field')
    expect(html).toContain('edit-field-ops-col')
    expect(html).toContain('设为默认')
    expect(html).toContain('移除')
    expect(html).toContain('edit-multiline-mask')
    expect(html).toContain('k-secret-textarea-frame')
    expect(html.match(/k-secret-textarea-frame/g)?.length).toBe(2)
    expect(html).toContain('输入内容后可切换隐藏')

    // 操作列只包含设为默认与移除，不包含独立显示/隐藏按钮
    const opsMatches = [...html.matchAll(/<div class="edit-field-ops-col"[^>]*>([\s\S]*?)<\/div>/g)]
    expect(opsMatches).toHaveLength(4)
    for (const match of opsMatches) {
      expect(match[1]).not.toContain('显示')
      expect(match[1]).not.toContain('隐藏')
    }
  })
})
