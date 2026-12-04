import { describe, expect, it } from 'vitest'

import { parseModelOnboardingState } from '../onboarding'
import { isModelOnboardingPendingForCatalog, type StoredModelProvider } from '../store'

const sampleProvider: StoredModelProvider = {
  id: 'p_main',
  name: 'Main Provider',
  baseUrl: 'https://api.example.com/v1',
  enabled: true,
  apiKey: null,
  models: [{ id: 'm_chat', kind: 'chat_llm', model: 'gpt-4o-mini' }],
}

describe('模型配置引导状态解析与派生', () => {
  it('parseModelOnboardingState 仅接受合法状态枚举', () => {
    expect(parseModelOnboardingState({ status: 'pending' })).toEqual({ status: 'pending' })
    expect(parseModelOnboardingState({ status: 'completed' })).toEqual({ status: 'completed' })
    expect(parseModelOnboardingState({ status: 'skipped' })).toEqual({ status: 'skipped' })

    expect(parseModelOnboardingState(null)).toBeNull()
    expect(parseModelOnboardingState(undefined)).toBeNull()
    expect(parseModelOnboardingState('pending')).toBeNull()
    expect(parseModelOnboardingState({})).toBeNull()
    expect(parseModelOnboardingState({ status: 'unknown' })).toBeNull()
    expect(parseModelOnboardingState(['pending'])).toBeNull()
  })

  it('isModelOnboardingPendingForCatalog 仅在 pending 且无渠道时为 true', () => {
    expect(isModelOnboardingPendingForCatalog({ status: 'pending' }, { providers: [] })).toBe(true)
    expect(
      isModelOnboardingPendingForCatalog({ status: 'pending' }, { providers: [sampleProvider] }),
    ).toBe(false)
    expect(isModelOnboardingPendingForCatalog({ status: 'completed' }, { providers: [] })).toBe(
      false,
    )
    expect(isModelOnboardingPendingForCatalog({ status: 'skipped' }, { providers: [] })).toBe(false)
    expect(isModelOnboardingPendingForCatalog(null, { providers: [] })).toBe(false)
  })
})
