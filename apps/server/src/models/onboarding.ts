import { ModelOnboardingState } from '@kioku/contracts'
import { eq, sql } from 'drizzle-orm'

import type { Db, Tx } from '../db/client'
import { settings } from '../db/schema'
import { mutateSettingJson, mutateSettingJsonInTx } from './settingsJson'

export const MODEL_ONBOARDING_KEY = 'model_onboarding'

export function parseModelOnboardingState(raw: unknown): ModelOnboardingState | null {
  const parsed = ModelOnboardingState.safeParse(raw)
  return parsed.success ? parsed.data : null
}

export async function loadModelOnboardingState(db: Db | Tx): Promise<ModelOnboardingState | null> {
  const [row] = await db
    .select({ value: settings.value })
    .from(settings)
    .where(eq(settings.key, MODEL_ONBOARDING_KEY))
    .limit(1)
  return parseModelOnboardingState(row?.value)
}

// 仅在尚未记录引导状态时写入 pending，避免覆盖既有状态
export async function writeModelOnboardingPendingInTx(tx: Tx): Promise<boolean> {
  const value: ModelOnboardingState = { status: 'pending' }
  const inserted = await tx
    .insert(settings)
    .values({ key: MODEL_ONBOARDING_KEY, value, updatedAt: sql`now()` })
    .onConflictDoNothing({ target: settings.key })
    .returning({ key: settings.key })
  return inserted.length > 0
}

// 保存有效模型渠道时单向收敛：仅当当前为 pending 时置为 completed
export async function completeModelOnboardingInTx(tx: Tx): Promise<boolean> {
  return mutateSettingJsonInTx(tx, MODEL_ONBOARDING_KEY, {
    parse: parseModelOnboardingState,
    mutate: (current) => {
      if (current?.status !== 'pending') {
        return { next: current, changed: false }
      }
      const next: ModelOnboardingState = { status: 'completed' }
      return { next, changed: true }
    },
  })
}

// 幂等跳过引导：仅当当前为 pending 时置为 skipped，绝不覆写 completed 或为老库写新行
export async function skipModelOnboarding(db: Db | Tx): Promise<boolean> {
  return mutateSettingJson(db, MODEL_ONBOARDING_KEY, {
    parse: parseModelOnboardingState,
    mutate: (current) => {
      if (current?.status !== 'pending') {
        return { next: current, changed: false }
      }
      const next: ModelOnboardingState = { status: 'skipped' }
      return { next, changed: true }
    },
  })
}
