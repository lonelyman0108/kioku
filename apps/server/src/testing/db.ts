import { randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'

import {
  CreateEntryRequest,
  type ModelKind,
  type ModelProviderInput,
  type ReasoningEffort,
} from '@kioku/contracts'
import { sql } from 'drizzle-orm'

import { createApp } from '../app'
import { generateApiKey } from '../auth/keys'
import { hashPassword } from '../auth/password'
import { createSession, SESSION_COOKIE } from '../auth/session'
import { resetLoginLimitsForTest } from '../auth/rateLimit'
import { resetRevealRateLimitForTest } from '../credential/revealRateLimit'
import { resetSecretScrubberForTest } from '../credential/secretScrubber'
import type { Keyring, MasterKey } from '../crypto/keyring'
import { connect, type Database, type Db, type Tx } from '../db/client'
import { runMigrations } from '../db/migrate'
import { accounts, apiKeys } from '../db/schema'
import { clearAllPendingRecalledShortIdsForTest } from '../extraction/recallAttribution'
import { resetRecentTurnHashCacheForTest } from '../extraction/rollingEpisode'
import type { Deps, KeyPrincipal } from '../http/env'
import { createLogger } from '../http/logger'
import { loadModelCatalog, saveModelCatalog } from '../models/store'
import { testWorkers, workerDatabaseUrl } from './workers'

// 集成测试共用：需要真实 PostgreSQL。本地设置 KIOKU_TEST_DATABASE_URL；CI 未设置直接失败
const baseUrl = process.env.KIOKU_TEST_DATABASE_URL
if (!baseUrl && process.env.CI) throw new Error('CI 环境缺少 KIOKU_TEST_DATABASE_URL')
export const testDatabaseUrl =
  baseUrl && workerDatabaseUrl(baseUrl, testWorkers(), process.env.VITEST_POOL_ID)

const migrationsFolder = fileURLToPath(new URL('../../migrations', import.meta.url))

export function testMasterKey(): Keyring {
  return { current: randomBytes(32), previous: null }
}

export async function openTestDatabase(): Promise<Database> {
  const database = connect(testDatabaseUrl!, { max: 2 })
  await runMigrations(database, migrationsFolder)
  await resetDatabase(database)
  return database
}

export async function resetDatabase(database: Database): Promise<void> {
  resetLoginLimitsForTest()
  resetRevealRateLimitForTest()
  resetSecretScrubberForTest()
  resetRecentTurnHashCacheForTest()
  clearAllPendingRecalledShortIdsForTest()
  await database.db.execute(
    sql`truncate accounts, api_keys, audit_logs, device_grants, entries, credentials, turn_buffer, dream_suggestions, model_call_logs, model_usage_daily, settings cascade`,
  )
}

export async function createOwnerSession(
  database: Database,
  options: { username?: string; displayName?: string; password?: string } = {},
): Promise<{ accountId: string; cookie: string }> {
  const passwordHash = await hashPassword(options.password ?? 'correct horse battery')
  const [account] = await database.db
    .insert(accounts)
    .values({
      username: options.username ?? 'owner',
      displayName: options.displayName ?? 'Owner',
      passwordHash,
    })
    .returning()
  const { token } = await createSession(database.db, account!.id)
  return { accountId: account!.id, cookie: `${SESSION_COOKIE}=${token}` }
}

export function makeTestKeyPrincipal(overrides: Partial<KeyPrincipal> = {}): KeyPrincipal {
  return {
    kind: 'key',
    keyId: overrides.keyId ?? '00000000-0000-4000-8000-000000000001',
    name: overrides.name ?? 'Test Terminal',
    prefix: overrides.prefix ?? 'kioku_test01',
    runtimeFamily: overrides.runtimeFamily ?? 'claudecode',
    envs: overrides.envs ?? [],
    allowedRealms: overrides.allowedRealms !== undefined ? overrides.allowedRealms : null,
    focusRealms: overrides.focusRealms !== undefined ? overrides.focusRealms : null,
    canWrite: overrides.canWrite ?? true,
    canResolveCredentials: overrides.canResolveCredentials ?? false,
    canRevealCredentials: overrides.canRevealCredentials ?? false,
  }
}

export async function issueTestApiKey(
  database: Database,
  options: {
    name?: string
    runtimeFamily?: typeof apiKeys.$inferInsert.runtimeFamily
    envs?: string[]
    allowedRealms?: string[] | null
    focusRealms?: string[] | null
    canWrite?: boolean
    canResolveCredentials?: boolean
    canRevealCredentials?: boolean
  } = {},
): Promise<{ id: string; key: string; prefix: string }> {
  const generated = generateApiKey()
  const [row] = await database.db
    .insert(apiKeys)
    .values({
      name: options.name ?? 'Test Terminal',
      runtimeFamily: options.runtimeFamily ?? 'claudecode',
      prefix: generated.prefix,
      secretHash: generated.secretHash,
      envs: options.envs ?? [],
      allowedRealms: options.allowedRealms ?? null,
      focusRealms: options.focusRealms ?? null,
      canWrite: options.canWrite ?? true,
      canResolveCredentials: options.canResolveCredentials ?? false,
      canRevealCredentials: options.canRevealCredentials ?? false,
    })
    .returning()
  return { id: row!.id, key: generated.plaintext, prefix: generated.prefix }
}

export function createTestApp(database: Database, overrides: Partial<Omit<Deps, 'db'>> = {}) {
  return createApp({
    db: database.db,
    cookieSecure: false,
    masterKey: overrides.masterKey !== undefined ? overrides.masterKey : testMasterKey(),
    jobs: overrides.jobs !== undefined ? overrides.jobs : null,
    ...(overrides.modelCallRecorder !== undefined
      ? { modelCallRecorder: overrides.modelCallRecorder }
      : {}),
    ...(overrides.trustedProxies !== undefined ? { trustedProxies: overrides.trustedProxies } : {}),
    ...(overrides.recallMinScore !== undefined ? { recallMinScore: overrides.recallMinScore } : {}),
    logger: overrides.logger ?? createLogger({ level: 'silent' }),
    ...(overrides.audit !== undefined ? { audit: overrides.audit } : {}),
    ...(overrides.webDir !== undefined ? { webDir: overrides.webDir } : {}),
    ...(overrides.setup !== undefined ? { setup: overrides.setup } : {}),
    ...(overrides.updateChecker !== undefined ? { updateChecker: overrides.updateChecker } : {}),
  })
}

export function entryInput(
  input: Parameters<typeof CreateEntryRequest.parse>[0],
): CreateEntryRequest {
  return CreateEntryRequest.parse(input)
}

export function consoleHeaders(cookie: string, withJson = false): Record<string, string> {
  return {
    cookie,
    'sec-fetch-site': 'same-origin',
    ...(withJson ? { 'content-type': 'application/json' } : {}),
  }
}

export interface TestModelEndpointInput {
  baseUrl: string
  model: string
  apiKey?: string | null | undefined
  enabled?: boolean | undefined
  reasoningEffort?: ReasoningEffort | undefined
  fastReasoningEffort?: ReasoningEffort | undefined
  organizeReasoningEffort?: ReasoningEffort | undefined
}

export async function saveTestModelEndpoint(
  db: Db | Tx,
  masterKey: MasterKey | null,
  kind: ModelKind,
  input: TestModelEndpointInput,
): Promise<void> {
  const existing = await loadModelCatalog(db)
  const providerId = kind === 'embedding' ? 'p_embedding' : 'p_chat'
  const modelId = kind === 'embedding' ? 'm_embedding' : 'm_chat'
  const otherProviders: ModelProviderInput[] = existing.providers
    .filter((p) => p.id !== providerId)
    .map((p) => ({
      id: p.id,
      name: p.name,
      baseUrl: p.baseUrl,
      enabled: p.enabled,
      models: p.models,
    }))
  const nextProvider: ModelProviderInput = {
    id: providerId,
    name: kind === 'embedding' ? '嵌入渠道' : '对话渠道',
    baseUrl: input.baseUrl,
    ...(input.apiKey !== undefined ? { apiKey: input.apiKey } : {}),
    enabled: input.enabled ?? true,
    models: [{ id: modelId, kind, model: input.model }],
  }
  const ref = { providerId, modelId }
  const bindings =
    kind === 'embedding'
      ? { embedding: { modelRef: ref } }
      : {
          organize: {
            modelRef: ref,
            reasoningEffort: input.organizeReasoningEffort ?? input.reasoningEffort ?? 'default',
          },
          fast: {
            mode: 'inherit' as const,
            modelRef: null,
            reasoningEffort: input.fastReasoningEffort ?? input.reasoningEffort ?? 'default',
          },
        }
  await saveModelCatalog(db, masterKey, {
    providers: [...otherProviders, nextProvider],
    bindings,
  })
}

export { databaseNow } from '../db/client'
