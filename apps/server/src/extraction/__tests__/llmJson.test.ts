import { SceneSlug } from '@kioku/contracts'
import { describe, expect, it } from 'vitest'

import {
  extractLlmJsonObject,
  sanitizeLlmPlainText,
  sanitizeValidatedSlugArray,
  scanFirstJsonObject,
} from '../llmJson'

describe('llmJson 提取与模型输出净化工具', () => {
  it('scanFirstJsonObject 跳过非 JSON 花括号并忽略字符串内部花括号', () => {
    const raw = '注意 {{cred:prod-db}} 后输出：{"ok":true,"note":"brace } inside"}'
    expect(scanFirstJsonObject(raw)).toEqual({ ok: true, note: 'brace } inside' })
    expect(scanFirstJsonObject('[1,2,3]')).toBeNull()
  })

  it('extractLlmJsonObject 剥离 think 标签并优先解析围栏内 JSON', () => {
    const raw = [
      '<think>考虑一下 {"draft":true}</think>',
      '先说明一下 {not json}',
      '```json',
      '{"action":"update","count":2}',
      '```',
    ].join('\n')
    expect(extractLlmJsonObject(raw)).toEqual({ action: 'update', count: 2 })
  })

  it('sanitizeLlmPlainText 剔除凭据占位符与控制字符并支持 stripAngles', () => {
    expect(sanitizeLlmPlainText('标题 {{cred:db}} \u0000 <b>ok</b>', 80)).toBe('标题 <b>ok</b>')
    expect(sanitizeLlmPlainText('标题 {{cred:db}} <b>ok</b>', 80, { stripAngles: true })).toBe(
      '标题 bok/b',
    )
    expect(sanitizeLlmPlainText('{{CRE<>D:prod-db}}', 80, { stripAngles: true })).toBeNull()
    expect(sanitizeLlmPlainText(123, 80)).toBeNull()
  })

  it('sanitizeValidatedSlugArray 精确区分三种空数组语义', () => {
    expect(sanitizeValidatedSlugArray([], SceneSlug, { max: 8, emptyMode: 'null' })).toBeNull()
    expect(
      sanitizeValidatedSlugArray([], SceneSlug, { max: 8, emptyMode: 'allow_empty_only' }),
    ).toEqual([])
    expect(
      sanitizeValidatedSlugArray(['INVALID TAG!'], SceneSlug, {
        max: 8,
        emptyMode: 'allow_empty_only',
      }),
    ).toBeNull()
    expect(
      sanitizeValidatedSlugArray(['INVALID TAG!'], SceneSlug, {
        max: 8,
        emptyMode: 'allow_all_invalid',
      }),
    ).toEqual([])
    expect(
      sanitizeValidatedSlugArray(['Mac', 'mac', 'linux'], SceneSlug, {
        max: 8,
        emptyMode: 'null',
      }),
    ).toEqual(['linux', 'mac'])
  })
})
