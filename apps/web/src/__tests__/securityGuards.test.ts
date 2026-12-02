import { describe, expect, it } from 'vitest'
import { parse } from 'vue/compiler-sfc'

import consequenceModal from '../components/ConsequenceModal.vue?raw'
import credentialWorkbench from '../components/CredentialWorkbench.vue?raw'
import issueKeyModal from '../components/IssueKeyModal.vue?raw'
import keysSettings from '../components/KeysSettings.vue?raw'
import { icons } from '../icons'
import authorizePage from '../pages/AuthorizePage.vue?raw'

const appSources = import.meta.glob<string>(['../**/*.vue', '../**/*.ts'], {
  query: '?raw',
  import: 'default',
  eager: true,
})

function extractTagBlock(source: string, marker: string, endTag: string): string {
  const start = source.indexOf(marker)
  expect(start, `未找到片段标记：${marker}`).toBeGreaterThan(-1)
  const end = source.indexOf(endTag, start)
  expect(end, `未找到结束标记：${endTag}`).toBeGreaterThan(start)
  return source.slice(start, end + endTag.length)
}

describe('前端不可妥协安全与图标打包红线', () => {
  it('签发与轮换访问密钥的一次性明文弹窗禁止误关', () => {
    const issuedModal = extractTagBlock(issueKeyModal, ':open="issued !== null"', '</UModal>')
    expect(issuedModal).toContain(':dismissible="false"')
    expect(issuedModal).toContain(':close="false"')

    const rotatedModal = extractTagBlock(
      keysSettings,
      ':open="rotatedSecret !== null"',
      '</UModal>',
    )
    expect(rotatedModal).toContain(':dismissible="false"')
    expect(rotatedModal).toContain(':close="false"')
  })

  it('浏览器授权审批按钮不在表单内，防止误回车签发密钥', () => {
    const reviewStart = authorizePage.indexOf("<template v-else-if=\"step === 'review'")
    const approvedStart = authorizePage.indexOf("<template v-else-if=\"step === 'approved'")
    expect(reviewStart).toBeGreaterThan(0)
    expect(approvedStart).toBeGreaterThan(reviewStart)
    const reviewSection = authorizePage.slice(reviewStart, approvedStart)
    expect(reviewSection).not.toMatch(/<form\b/i)
    expect(reviewSection).toContain('@click="approve"')
    expect(reviewSection).toContain('@click="deny"')
  })

  it('不可逆确认弹窗不使用表单，凭据明文绝不进入查询缓存或被无关模块解密', () => {
    const modalTemplate = parse(consequenceModal).descriptor.template?.content ?? ''
    expect(modalTemplate.length).toBeGreaterThan(0)
    expect(modalTemplate).not.toMatch(/<form\b/i)

    expect(credentialWorkbench).not.toMatch(
      /\b(?:useQuery|fetchQuery|ensureQueryData|setQueryData)\b/,
    )
    expect(credentialWorkbench).toContain('onBeforeUnmount')

    const entries = Object.entries(appSources).filter(
      ([path]) => !path.includes('__tests__') && !path.endsWith('.d.ts'),
    )
    expect(entries.length).toBeGreaterThan(30)

    const unexpectedRevealCalls: string[] = []
    for (const [path, source] of entries) {
      if (path.endsWith('/api/endpoints.ts') || path.endsWith('/CredentialWorkbench.vue')) continue
      if (/\brevealCredential\b/.test(source)) unexpectedRevealCalls.push(path)
    }
    expect(unexpectedRevealCalls).toEqual([])
  })

  it('界面引用的全部 icons.* 均已在 icons.ts 注册，且不直接写死未打包的 i-lucide-*', () => {
    const registered = new Set(Object.keys(icons))
    const missing: string[] = []
    const rawIconLiterals: string[] = []
    const entries = Object.entries(appSources).filter(
      ([path]) => !path.includes('__tests__') && !path.endsWith('/icons.ts'),
    )
    expect(entries.length).toBeGreaterThan(30)

    for (const [path, source] of entries) {
      for (const m of source.matchAll(/\bicons\.([a-zA-Z0-9_]+)/g)) {
        if (!registered.has(m[1]!)) missing.push(`${path}: icons.${m[1]}`)
      }
      if (source.includes('i-lucide-')) rawIconLiterals.push(path)
    }
    expect(missing).toEqual([])
    expect(rawIconLiterals).toEqual([])
  })
})
