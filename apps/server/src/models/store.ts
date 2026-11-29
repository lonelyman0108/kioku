import {
  DEFAULT_CROSS_MEMORY_INTERVAL_HOURS,
  DEFAULT_DREAM_INTERVAL_HOURS,
  DEFAULT_TIDY_INTERVAL_HOURS,
  DREAM_INTERVAL_HOURS_MAX,
  DreamRunParams,
  normalizeDreamRunParams,
  REASONING_EFFORTS,
  type DreamFailedItem,
  type DreamOutcome,
  type DreamProgress,
  type DreamRunSummary,
  type DreamState,
  type ModelBindingsConfig,
  type ModelEndpointConfig,
  type ModelEndpointInput,
  type ModelKind,
  type ModelProviderConfig,
  type ModelProviderInput,
  type ModelRef,
  type ModelSlot,
  type ProviderModelItem,
  type QueuedDreamTask,
  type ReasoningEffort,
  type TaskReasoningEffort,
  type UpdateDreamSettingsInput,
  type UpdateModelBindingsInput,
} from '@kioku/contracts'
import { asc, eq, inArray, sql } from 'drizzle-orm'

import { decryptSecret, encryptSecret, type Sealed } from '../crypto/envelope'
import { decryptionKey, encryptionKey, type MasterKey } from '../crypto/keyring'
import { databaseNow, withTx, type Db, type Tx } from '../db/client'
import { settings } from '../db/schema'
import { MemoryError } from '../memory/errors'
import { clearReasoningFallbackCache, type ModelCallTelemetryEvent } from './client'
import { getModelCallRecorder, type ModelCallRecorder } from './telemetry'

export const MODEL_PROVIDERS_SETTING_KEY = 'model_providers'
export const MODEL_BINDINGS_SETTING_KEY = 'model_bindings'
export const EMBEDDING_SETTING_KEY = 'embedding'
export const CHAT_LLM_SETTING_KEY = 'chat_llm'
export const DREAM_STATE_SETTING_KEY = 'dream_state'
export const TIDY_CHECKED_SETTING_KEY = 'tidy_checked_versions'
export const DREAM_FAILED_COOLDOWN_SETTING_KEY = 'dream_failed_cooldown'

export const DREAM_FAILED_COOLDOWN_MS = 6 * 3_600_000
const DREAM_FAILED_COOLDOWN_MAX_ENTRIES = 500

const RECENT_RUNS_LIMIT = 20

const MODEL_CATALOG_LOCK_KEY = 'kioku:model_catalog'
const ALL_MODEL_SETTING_KEYS = [
  CHAT_LLM_SETTING_KEY,
  EMBEDDING_SETTING_KEY,
  MODEL_BINDINGS_SETTING_KEY,
  MODEL_PROVIDERS_SETTING_KEY,
] as const

export interface SealedJson {
  ciphertext: string
  wrappedKey: string
  keyId?: string | null
  aad?: string | undefined
}

const REASONING_EFFORT_SET: ReadonlySet<string> = new Set(REASONING_EFFORTS)

export interface StoredModelEndpoint {
  baseUrl: string
  model: string
  enabled: boolean
  apiKey?: SealedJson | null
  reasoningEffort?: ReasoningEffort | undefined
  taskReasoningEffort?: TaskReasoningEffort | undefined
}

export interface StoredModelProvider {
  id: string
  name: string
  baseUrl: string
  enabled: boolean
  apiKey?: SealedJson | null
  models: ProviderModelItem[]
}

export interface StoredModelCatalog {
  providers: StoredModelProvider[]
  bindings: ModelBindingsConfig
}

export interface ResolvedModelEndpoint {
  baseUrl: string
  model: string
  enabled: boolean
  apiKey: string | null
  reasoningEffort?: ReasoningEffort | undefined
  taskReasoningEffort?: TaskReasoningEffort | undefined
  onCallRecord?: ((event: ModelCallTelemetryEvent) => void) | undefined
}

export interface ChatModelConnections {
  fast: ResolvedModelEndpoint | null
  organize: ResolvedModelEndpoint | null
}

export interface ResolvedCatalogSlot {
  provider: StoredModelProvider
  model: ProviderModelItem
  enabled: boolean
  reasoningEffort?: ReasoningEffort | undefined
}

export interface ResolvedSlotSummary {
  providerId: string
  modelId: string
  baseUrl: string
  model: string
  enabled: boolean
  hasApiKey: boolean
  reasoningEffort?: ReasoningEffort | undefined
}

export interface SaveModelCatalogPatch {
  providers?: readonly ModelProviderInput[] | undefined
  bindings?: UpdateModelBindingsInput | undefined
}

export interface SaveModelCatalogResult {
  previous: StoredModelCatalog
  next: StoredModelCatalog
  previousEmbedding: ResolvedSlotSummary | null
  nextEmbedding: ResolvedSlotSummary | null
  previousChatEnabled: boolean
  nextChatEnabled: boolean
  hadPreviousChatConfig: boolean
}

export interface StoredModeSchedule {
  enabled: boolean
  intervalHours: number
  lastRunAt: string | null
}

export interface StoredDreamState {
  enabled: boolean
  intervalHours: number
  configuredByUser?: boolean | undefined
  schedules: {
    standard: StoredModeSchedule
    crossMemory: StoredModeSchedule
    tidy: StoredModeSchedule
  }
  lastRunAt: string | null
  lastOutcome: DreamOutcome | null
  lastError: string | null
  recentRuns: DreamRunSummary[]
}

const DEFAULT_DREAM_STATE: StoredDreamState = {
  enabled: false,
  intervalHours: DEFAULT_DREAM_INTERVAL_HOURS,
  schedules: {
    standard: {
      enabled: false,
      intervalHours: DEFAULT_DREAM_INTERVAL_HOURS,
      lastRunAt: null,
    },
    crossMemory: {
      enabled: false,
      intervalHours: DEFAULT_CROSS_MEMORY_INTERVAL_HOURS,
      lastRunAt: null,
    },
    tidy: {
      enabled: false,
      intervalHours: DEFAULT_TIDY_INTERVAL_HOURS,
      lastRunAt: null,
    },
  },
  lastRunAt: null,
  lastOutcome: null,
  lastError: null,
  recentRuns: [],
}

export function modelSettingAad(key: string): string {
  return `settings:${key}`
}

export function providerSettingAad(providerId: string): string {
  return `settings:provider:${providerId}`
}

function parseSealedJson(value: unknown): SealedJson | null {
  if (!value || typeof value !== 'object') return null
  const rec = value as Record<string, unknown>
  if (typeof rec.ciphertext !== 'string' || typeof rec.wrappedKey !== 'string') return null
  const keyId = typeof rec.keyId === 'string' ? rec.keyId : rec.keyId === null ? null : undefined
  const aad = typeof rec.aad === 'string' && rec.aad.length > 0 ? rec.aad : undefined
  return {
    ciphertext: rec.ciphertext,
    wrappedKey: rec.wrappedKey,
    ...(keyId !== undefined ? { keyId } : {}),
    ...(aad !== undefined ? { aad } : {}),
  }
}

export function toSealedBuffer(sealed: SealedJson): Sealed {
  return {
    ciphertext: Buffer.from(sealed.ciphertext, 'base64'),
    wrappedKey: Buffer.from(sealed.wrappedKey, 'base64'),
  }
}

export function fromSealedBuffer(sealed: Sealed, keyId: string, aad?: string): SealedJson {
  return {
    ciphertext: sealed.ciphertext.toString('base64'),
    wrappedKey: sealed.wrappedKey.toString('base64'),
    keyId,
    ...(aad !== undefined && aad.length > 0 ? { aad } : {}),
  }
}

export function sealApiKey(
  masterKey: MasterKey | null,
  plaintext: string,
  aad: string,
): SealedJson {
  if (!masterKey) {
    throw new MemoryError(400, '尚未配置 KIOKU_MASTER_KEY，无法加密保存模型 API Key')
  }
  const { key, id } = encryptionKey(masterKey)
  return fromSealedBuffer(encryptSecret(key, plaintext, aad), id, aad)
}

export function openApiKey(
  masterKey: MasterKey | null,
  sealed: SealedJson,
  fallbackAad: string,
): string {
  if (!masterKey) {
    throw new MemoryError(500, '缺少 KIOKU_MASTER_KEY，无法解密模型 API Key')
  }
  let key: Buffer
  try {
    key = decryptionKey(masterKey, sealed.keyId ?? null)
  } catch {
    throw new MemoryError(500, '无法识别加密该 API Key 的主密钥')
  }
  return decryptSecret(key, toSealedBuffer(sealed), sealed.aad ?? fallbackAad)
}

export function isSameOrigin(urlA: string, urlB: string): boolean {
  try {
    const a = new URL(urlA)
    const b = new URL(urlB)
    return a.origin !== 'null' && a.origin === b.origin
  } catch {
    return false
  }
}

function normalizeBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, '')
}

function parseReasoningEffort(raw: unknown): ReasoningEffort | undefined {
  return typeof raw === 'string' && REASONING_EFFORT_SET.has(raw)
    ? (raw as ReasoningEffort)
    : undefined
}

function parseTaskReasoningEffort(raw: unknown): TaskReasoningEffort | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const rec = raw as Record<string, unknown>
  const fast = parseReasoningEffort(rec.fast)
  const organize = parseReasoningEffort(rec.organize)
  if (fast === undefined && organize === undefined) return undefined
  return {
    ...(fast !== undefined ? { fast } : {}),
    ...(organize !== undefined ? { organize } : {}),
  }
}

function parseStoredEndpoint(raw: unknown): StoredModelEndpoint | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (typeof r.baseUrl !== 'string' || typeof r.model !== 'string') return null
  const reasoningEffort = parseReasoningEffort(r.reasoningEffort)
  const taskReasoningEffort = parseTaskReasoningEffort(r.taskReasoningEffort)
  return {
    baseUrl: r.baseUrl,
    model: r.model,
    enabled: typeof r.enabled === 'boolean' ? r.enabled : true,
    apiKey: parseSealedJson(r.apiKey),
    ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
    ...(taskReasoningEffort !== undefined ? { taskReasoningEffort } : {}),
  }
}

export function emptyModelBindings(): ModelBindingsConfig {
  return {
    embedding: { modelRef: null },
    fast: { mode: 'inherit', modelRef: null, reasoningEffort: 'default' },
    organize: { modelRef: null, reasoningEffort: 'default' },
  }
}

function parseModelRef(raw: unknown): ModelRef | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  const providerId = typeof r.providerId === 'string' ? r.providerId.trim() : ''
  const modelId = typeof r.modelId === 'string' ? r.modelId.trim() : ''
  if (!providerId || !modelId) return null
  return { providerId, modelId }
}

function parseProviderModelItem(raw: unknown): ProviderModelItem | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  const id = typeof r.id === 'string' ? r.id.trim() : ''
  const model = typeof r.model === 'string' ? r.model.trim() : ''
  const kind = r.kind === 'embedding' || r.kind === 'chat_llm' ? r.kind : null
  if (!id || !model || !kind) return null
  const label = typeof r.label === 'string' ? r.label.trim() : ''
  return {
    id,
    kind,
    model,
    ...(label ? { label } : {}),
  }
}

function parseStoredProvider(raw: unknown): StoredModelProvider | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  const id = typeof r.id === 'string' ? r.id.trim() : ''
  const name = typeof r.name === 'string' ? r.name.trim() : ''
  const baseUrl = typeof r.baseUrl === 'string' ? normalizeBaseUrl(r.baseUrl) : ''
  if (!id || !name || !baseUrl) return null
  const models = Array.isArray(r.models)
    ? r.models
        .map(parseProviderModelItem)
        .filter((item): item is ProviderModelItem => item !== null)
    : []
  return {
    id,
    name,
    baseUrl,
    enabled: typeof r.enabled === 'boolean' ? r.enabled : true,
    apiKey: parseSealedJson(r.apiKey),
    models,
  }
}

function parseStoredProviders(raw: unknown): StoredModelProvider[] {
  if (!Array.isArray(raw)) return []
  return raw.map(parseStoredProvider).filter((item): item is StoredModelProvider => item !== null)
}

function parseModelBindings(raw: unknown): ModelBindingsConfig {
  const defaults = emptyModelBindings()
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return defaults
  const r = raw as Record<string, unknown>
  const rawEmbed =
    r.embedding && typeof r.embedding === 'object' && !Array.isArray(r.embedding)
      ? (r.embedding as Record<string, unknown>)
      : null
  const rawFast =
    r.fast && typeof r.fast === 'object' && !Array.isArray(r.fast)
      ? (r.fast as Record<string, unknown>)
      : null
  const rawOrganize =
    r.organize && typeof r.organize === 'object' && !Array.isArray(r.organize)
      ? (r.organize as Record<string, unknown>)
      : null

  const fastMode = rawFast?.mode === 'custom' ? 'custom' : 'inherit'
  return {
    embedding: {
      modelRef: parseModelRef(rawEmbed?.modelRef),
    },
    fast: {
      mode: fastMode,
      modelRef: fastMode === 'custom' ? parseModelRef(rawFast?.modelRef) : null,
      reasoningEffort: parseReasoningEffort(rawFast?.reasoningEffort) ?? 'default',
    },
    organize: {
      modelRef: parseModelRef(rawOrganize?.modelRef),
      reasoningEffort: parseReasoningEffort(rawOrganize?.reasoningEffort) ?? 'default',
    },
  }
}

function preserveLegacyAad(
  sealed: SealedJson | null | undefined,
  legacyKey: typeof EMBEDDING_SETTING_KEY | typeof CHAT_LLM_SETTING_KEY,
): SealedJson | null {
  if (!sealed) return null
  return {
    ...sealed,
    aad: sealed.aad ?? modelSettingAad(legacyKey),
  }
}

// 纯内存兼容合成：从遗留 embedding / chat_llm 行推导等价模型库与三槽位绑定，不写库
export function synthesizeCatalogFromLegacy(
  embedding: StoredModelEndpoint | null,
  chatLlm: StoredModelEndpoint | null,
): StoredModelCatalog {
  const bindings = emptyModelBindings()
  if (!embedding && !chatLlm) {
    return { providers: [], bindings }
  }

  const canMergeDefault =
    embedding !== null &&
    chatLlm !== null &&
    normalizeBaseUrl(embedding.baseUrl) === normalizeBaseUrl(chatLlm.baseUrl) &&
    !embedding.apiKey &&
    !chatLlm.apiKey &&
    embedding.enabled === chatLlm.enabled

  if (canMergeDefault) {
    const provider: StoredModelProvider = {
      id: 'p_default',
      name: '默认渠道',
      baseUrl: normalizeBaseUrl(embedding.baseUrl),
      enabled: embedding.enabled,
      apiKey: null,
      models: [
        { id: 'm_embedding', kind: 'embedding', model: embedding.model },
        { id: 'm_chat', kind: 'chat_llm', model: chatLlm.model },
      ],
    }
    bindings.embedding = { modelRef: { providerId: 'p_default', modelId: 'm_embedding' } }
    bindings.organize = {
      modelRef: { providerId: 'p_default', modelId: 'm_chat' },
      reasoningEffort:
        chatLlm.taskReasoningEffort?.organize ?? chatLlm.reasoningEffort ?? 'default',
    }
    bindings.fast = {
      mode: 'inherit',
      modelRef: null,
      reasoningEffort: chatLlm.taskReasoningEffort?.fast ?? chatLlm.reasoningEffort ?? 'default',
    }
    return { providers: [provider], bindings }
  }

  const providers: StoredModelProvider[] = []
  if (embedding) {
    providers.push({
      id: 'p_embedding',
      name: '嵌入渠道',
      baseUrl: normalizeBaseUrl(embedding.baseUrl),
      enabled: embedding.enabled,
      apiKey: preserveLegacyAad(embedding.apiKey, EMBEDDING_SETTING_KEY),
      models: [{ id: 'm_embedding', kind: 'embedding', model: embedding.model }],
    })
    bindings.embedding = { modelRef: { providerId: 'p_embedding', modelId: 'm_embedding' } }
  }
  if (chatLlm) {
    providers.push({
      id: 'p_chat',
      name: '对话渠道',
      baseUrl: normalizeBaseUrl(chatLlm.baseUrl),
      enabled: chatLlm.enabled,
      apiKey: preserveLegacyAad(chatLlm.apiKey, CHAT_LLM_SETTING_KEY),
      models: [{ id: 'm_chat', kind: 'chat_llm', model: chatLlm.model }],
    })
    bindings.organize = {
      modelRef: { providerId: 'p_chat', modelId: 'm_chat' },
      reasoningEffort:
        chatLlm.taskReasoningEffort?.organize ?? chatLlm.reasoningEffort ?? 'default',
    }
    bindings.fast = {
      mode: 'inherit',
      modelRef: null,
      reasoningEffort: chatLlm.taskReasoningEffort?.fast ?? chatLlm.reasoningEffort ?? 'default',
    }
  }
  return { providers, bindings }
}

function catalogFromRows(rows: readonly { key: string; value: unknown }[]): StoredModelCatalog {
  const byKey = new Map(rows.map((r) => [r.key, r.value]))
  if (byKey.has(MODEL_PROVIDERS_SETTING_KEY)) {
    return {
      providers: parseStoredProviders(byKey.get(MODEL_PROVIDERS_SETTING_KEY)),
      bindings: parseModelBindings(byKey.get(MODEL_BINDINGS_SETTING_KEY)),
    }
  }
  const legacyEmbedding = parseStoredEndpoint(byKey.get(EMBEDDING_SETTING_KEY))
  const legacyChat = parseStoredEndpoint(byKey.get(CHAT_LLM_SETTING_KEY))
  if (legacyEmbedding || legacyChat) {
    return synthesizeCatalogFromLegacy(legacyEmbedding, legacyChat)
  }
  return {
    providers: [],
    bindings: parseModelBindings(byKey.get(MODEL_BINDINGS_SETTING_KEY)),
  }
}

export async function loadModelCatalog(db: Db | Tx): Promise<StoredModelCatalog> {
  const rows = await db
    .select({ key: settings.key, value: settings.value })
    .from(settings)
    .where(inArray(settings.key, [...ALL_MODEL_SETTING_KEYS]))
  return catalogFromRows(rows)
}

export function resolveCatalogSlot(
  catalog: StoredModelCatalog,
  slot: ModelSlot,
): ResolvedCatalogSlot | null {
  let ref: ModelRef | null
  let reasoningEffort: ReasoningEffort | undefined
  if (slot === 'embedding') {
    ref = catalog.bindings.embedding.modelRef
  } else if (slot === 'organize') {
    ref = catalog.bindings.organize.modelRef
    reasoningEffort = catalog.bindings.organize.reasoningEffort
  } else {
    ref =
      catalog.bindings.fast.mode === 'custom'
        ? catalog.bindings.fast.modelRef
        : catalog.bindings.organize.modelRef
    reasoningEffort = catalog.bindings.fast.reasoningEffort
  }

  if (!ref) return null
  const provider = catalog.providers.find((p) => p.id === ref.providerId)
  if (!provider) return null
  const model = provider.models.find((m) => m.id === ref.modelId)
  if (!model) return null
  const expectedKind: ModelKind = slot === 'embedding' ? 'embedding' : 'chat_llm'
  if (model.kind !== expectedKind) return null

  return {
    provider,
    model,
    enabled: provider.enabled,
    ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
  }
}

export function summarizeModelSlot(
  catalog: StoredModelCatalog,
  slot: ModelSlot,
): ResolvedSlotSummary | null {
  const resolved = resolveCatalogSlot(catalog, slot)
  if (!resolved) return null
  return {
    providerId: resolved.provider.id,
    modelId: resolved.model.id,
    baseUrl: resolved.provider.baseUrl,
    model: resolved.model.model,
    enabled: resolved.enabled,
    hasApiKey: Boolean(resolved.provider.apiKey),
    ...(resolved.reasoningEffort !== undefined
      ? { reasoningEffort: resolved.reasoningEffort }
      : {}),
  }
}

export function isCatalogChatEnabled(catalog: StoredModelCatalog): boolean {
  return Boolean(resolveCatalogSlot(catalog, 'organize')?.enabled)
}

export function hasCatalogChatConfig(catalog: StoredModelCatalog): boolean {
  return resolveCatalogSlot(catalog, 'organize') !== null
}

export function didEmbeddingEffectiveConfigChange(
  previous: Pick<ResolvedSlotSummary, 'baseUrl' | 'model' | 'enabled'> | null,
  next: Pick<ResolvedSlotSummary, 'baseUrl' | 'model' | 'enabled'> | null,
): boolean {
  const prevActive = previous?.enabled ? previous : null
  const nextActive = next?.enabled ? next : null
  if (!prevActive && !nextActive) return false
  if (!prevActive || !nextActive) return true
  return prevActive.baseUrl !== nextActive.baseUrl || prevActive.model !== nextActive.model
}

export function toPublicModelProviders(
  providers: readonly StoredModelProvider[],
): ModelProviderConfig[] {
  return providers.map((p) => ({
    id: p.id,
    name: p.name,
    baseUrl: p.baseUrl,
    hasApiKey: Boolean(p.apiKey),
    enabled: p.enabled,
    models: p.models.map((m) => ({
      id: m.id,
      kind: m.kind,
      model: m.model,
      ...(m.label ? { label: m.label } : {}),
    })),
  }))
}

function buildCompatTaskReasoningEffort(
  bindings: ModelBindingsConfig,
): TaskReasoningEffort | undefined {
  const fast = bindings.fast.reasoningEffort
  const organize = bindings.organize.reasoningEffort
  if (fast === organize) return undefined
  return { fast, organize }
}

export function deriveCompatEndpoints(catalog: StoredModelCatalog): {
  embedding: ModelEndpointConfig | null
  chatLlm: ModelEndpointConfig | null
} {
  const emb = resolveCatalogSlot(catalog, 'embedding')
  const org = resolveCatalogSlot(catalog, 'organize')
  const taskEffort = buildCompatTaskReasoningEffort(catalog.bindings)
  return {
    embedding: emb
      ? {
          baseUrl: emb.provider.baseUrl,
          model: emb.model.model,
          hasApiKey: Boolean(emb.provider.apiKey),
          enabled: emb.enabled,
        }
      : null,
    chatLlm: org
      ? {
          baseUrl: org.provider.baseUrl,
          model: org.model.model,
          hasApiKey: Boolean(org.provider.apiKey),
          enabled: org.enabled,
          reasoningEffort: catalog.bindings.organize.reasoningEffort,
          ...(taskEffort !== undefined ? { taskReasoningEffort: taskEffort } : {}),
        }
      : null,
  }
}

export function validateCatalogReferences(
  providers: readonly StoredModelProvider[],
  bindings: ModelBindingsConfig,
): void {
  const providerById = new Map<string, StoredModelProvider>()
  for (const p of providers) {
    if (providerById.has(p.id)) {
      throw new MemoryError(400, '渠道标识不能重复')
    }
    const modelIds = new Set<string>()
    for (const m of p.models) {
      if (modelIds.has(m.id)) {
        throw new MemoryError(400, `渠道「${p.name}」下存在重复的模型标识`)
      }
      modelIds.add(m.id)
    }
    providerById.set(p.id, p)
  }

  const slotChecks: { ref: ModelRef | null; expectedKind: ModelKind; label: string }[] = [
    { ref: bindings.embedding.modelRef, expectedKind: 'embedding', label: '嵌入与向量索引' },
    { ref: bindings.organize.modelRef, expectedKind: 'chat_llm', label: '深度整理' },
  ]
  if (bindings.fast.mode === 'custom') {
    slotChecks.push({ ref: bindings.fast.modelRef, expectedKind: 'chat_llm', label: '快速任务' })
  }

  const missingSlots: string[] = []
  for (const check of slotChecks) {
    if (!check.ref) continue
    const provider = providerById.get(check.ref.providerId)
    if (!provider) {
      missingSlots.push(check.label)
      continue
    }
    const model = provider.models.find((m) => m.id === check.ref!.modelId)
    if (!model) {
      missingSlots.push(check.label)
      continue
    }
    if (model.kind !== check.expectedKind) {
      const kindLabel = check.expectedKind === 'embedding' ? '嵌入' : '对话'
      throw new MemoryError(400, `功能槽位「${check.label}」仅支持选择${kindLabel}模型`)
    }
  }

  if (missingSlots.length > 0) {
    throw new MemoryError(
      400,
      `功能槽位「${missingSlots.join('」「')}」引用的渠道或模型不存在或已被删除，请先解除功能引用后再保存`,
    )
  }
}

function cleanProviderModels(models: readonly ProviderModelItem[]): ProviderModelItem[] {
  return models.map((m) => {
    const label = m.label?.trim()
    return {
      id: m.id,
      kind: m.kind,
      model: m.model,
      ...(label ? { label } : {}),
    }
  })
}

async function lockAndLoadCatalog(tx: Tx): Promise<StoredModelCatalog> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${MODEL_CATALOG_LOCK_KEY}))`)
  const rows = await tx
    .select({ key: settings.key, value: settings.value })
    .from(settings)
    .where(inArray(settings.key, [...ALL_MODEL_SETTING_KEYS]))
    .orderBy(asc(settings.key))
    .for('update')
  return catalogFromRows(rows)
}

async function persistCatalogAndCleanupLegacy(
  tx: Tx,
  providers: readonly StoredModelProvider[],
  bindings: ModelBindingsConfig,
): Promise<void> {
  await tx
    .insert(settings)
    .values({ key: MODEL_PROVIDERS_SETTING_KEY, value: providers, updatedAt: sql`now()` })
    .onConflictDoUpdate({
      target: settings.key,
      set: { value: providers, updatedAt: sql`now()` },
    })
  await tx
    .insert(settings)
    .values({ key: MODEL_BINDINGS_SETTING_KEY, value: bindings, updatedAt: sql`now()` })
    .onConflictDoUpdate({
      target: settings.key,
      set: { value: bindings, updatedAt: sql`now()` },
    })
  await tx
    .delete(settings)
    .where(inArray(settings.key, [EMBEDDING_SETTING_KEY, CHAT_LLM_SETTING_KEY]))
}

export async function saveModelCatalog(
  db: Db | Tx,
  masterKey: MasterKey | null,
  patch: SaveModelCatalogPatch,
): Promise<SaveModelCatalogResult> {
  const result = await db.transaction(async (tx) => {
    const previous = await lockAndLoadCatalog(tx)
    const prevById = new Map(previous.providers.map((p) => [p.id, p]))

    const nextProviders: StoredModelProvider[] =
      patch.providers !== undefined
        ? patch.providers.map((input) => {
            const prev = prevById.get(input.id)
            let nextApiKey: SealedJson | null = prev?.apiKey ?? null
            if (input.apiKey !== undefined) {
              if (input.apiKey === null || input.apiKey.trim() === '') {
                nextApiKey = null
              } else {
                nextApiKey = sealApiKey(
                  masterKey,
                  input.apiKey.trim(),
                  providerSettingAad(input.id),
                )
              }
            }
            return {
              id: input.id,
              name: input.name,
              baseUrl: normalizeBaseUrl(input.baseUrl),
              enabled: input.enabled,
              apiKey: nextApiKey,
              models: cleanProviderModels(input.models),
            }
          })
        : previous.providers

    const nextBindings: ModelBindingsConfig = {
      embedding:
        patch.bindings?.embedding !== undefined
          ? { modelRef: patch.bindings.embedding.modelRef }
          : previous.bindings.embedding,
      fast:
        patch.bindings?.fast !== undefined
          ? {
              mode: patch.bindings.fast.mode,
              modelRef: patch.bindings.fast.mode === 'custom' ? patch.bindings.fast.modelRef : null,
              reasoningEffort: patch.bindings.fast.reasoningEffort,
            }
          : previous.bindings.fast,
      organize:
        patch.bindings?.organize !== undefined
          ? {
              modelRef: patch.bindings.organize.modelRef,
              reasoningEffort: patch.bindings.organize.reasoningEffort,
            }
          : previous.bindings.organize,
    }

    validateCatalogReferences(nextProviders, nextBindings)
    await persistCatalogAndCleanupLegacy(tx, nextProviders, nextBindings)

    const next: StoredModelCatalog = { providers: nextProviders, bindings: nextBindings }
    return {
      previous,
      next,
      previousEmbedding: summarizeModelSlot(previous, 'embedding'),
      nextEmbedding: summarizeModelSlot(next, 'embedding'),
      previousChatEnabled: isCatalogChatEnabled(previous),
      nextChatEnabled: isCatalogChatEnabled(next),
      hadPreviousChatConfig: hasCatalogChatConfig(previous),
    }
  })

  clearReasoningFallbackCache()
  return result
}

export async function isModelSlotEnabled(db: Db | Tx, slot: ModelSlot): Promise<boolean> {
  const catalog = await loadModelCatalog(db)
  return Boolean(resolveCatalogSlot(catalog, slot)?.enabled)
}

export async function loadResolvedModelForSlot(
  db: Db | Tx,
  masterKey: MasterKey | null,
  slot: ModelSlot,
  recorder?: ModelCallRecorder | null,
): Promise<ResolvedModelEndpoint | null> {
  const catalog = await loadModelCatalog(db)
  const resolved = resolveCatalogSlot(catalog, slot)
  if (!resolved || !resolved.enabled) return null
  const apiKey = resolved.provider.apiKey
    ? openApiKey(masterKey, resolved.provider.apiKey, providerSettingAad(resolved.provider.id))
    : null
  const activeRecorder = recorder !== undefined ? recorder : getModelCallRecorder(db)
  return {
    baseUrl: resolved.provider.baseUrl,
    model: resolved.model.model,
    enabled: true,
    apiKey,
    ...(resolved.reasoningEffort !== undefined
      ? { reasoningEffort: resolved.reasoningEffort }
      : {}),
    ...(activeRecorder ? { onCallRecord: activeRecorder.handler } : {}),
  }
}

export async function loadResolvedChatSlots(
  db: Db | Tx,
  masterKey: MasterKey | null,
  recorder?: ModelCallRecorder | null,
): Promise<ChatModelConnections> {
  const catalog = await loadModelCatalog(db)
  const activeRecorder = recorder !== undefined ? recorder : getModelCallRecorder(db)
  const decryptedByProvider = new Map<string, string | null>()
  const openForProvider = (provider: StoredModelProvider): string | null => {
    if (decryptedByProvider.has(provider.id)) return decryptedByProvider.get(provider.id) ?? null
    const key = provider.apiKey
      ? openApiKey(masterKey, provider.apiKey, providerSettingAad(provider.id))
      : null
    decryptedByProvider.set(provider.id, key)
    return key
  }

  const resolveEndpoint = (slot: 'fast' | 'organize'): ResolvedModelEndpoint | null => {
    const resolved = resolveCatalogSlot(catalog, slot)
    if (!resolved || !resolved.enabled) return null
    return {
      baseUrl: resolved.provider.baseUrl,
      model: resolved.model.model,
      enabled: true,
      apiKey: openForProvider(resolved.provider),
      ...(resolved.reasoningEffort !== undefined
        ? { reasoningEffort: resolved.reasoningEffort }
        : {}),
      ...(activeRecorder ? { onCallRecord: activeRecorder.handler } : {}),
    }
  }

  return {
    fast: resolveEndpoint('fast'),
    organize: resolveEndpoint('organize'),
  }
}

export async function loadSavedProviderApiKey(
  db: Db | Tx,
  masterKey: MasterKey | null,
  providerId: string,
  requestBaseUrl: string,
): Promise<string | null> {
  const catalog = await loadModelCatalog(db)
  const provider = catalog.providers.find((p) => p.id === providerId)
  if (!provider) return null
  if (!isSameOrigin(requestBaseUrl, provider.baseUrl)) {
    throw new MemoryError(400, '接口地址与已保存渠道不同源，无法复用已保存密钥')
  }
  if (!provider.apiKey) return null
  return openApiKey(masterKey, provider.apiKey, providerSettingAad(provider.id))
}

export function toPublicModelEndpoint(
  stored: StoredModelEndpoint | null,
): ModelEndpointConfig | null {
  if (!stored) return null
  return {
    baseUrl: stored.baseUrl,
    model: stored.model,
    hasApiKey: Boolean(stored.apiKey),
    enabled: stored.enabled,
    ...(stored.reasoningEffort !== undefined ? { reasoningEffort: stored.reasoningEffort } : {}),
    ...(stored.taskReasoningEffort !== undefined
      ? { taskReasoningEffort: stored.taskReasoningEffort }
      : {}),
  }
}

function storedEndpointFromCatalog(
  catalog: StoredModelCatalog,
  key: typeof EMBEDDING_SETTING_KEY | typeof CHAT_LLM_SETTING_KEY,
): StoredModelEndpoint | null {
  const slot: ModelSlot = key === EMBEDDING_SETTING_KEY ? 'embedding' : 'organize'
  const resolved = resolveCatalogSlot(catalog, slot)
  if (!resolved) return null
  const apiKey = resolved.provider.apiKey
    ? {
        ...resolved.provider.apiKey,
        aad: resolved.provider.apiKey.aad ?? providerSettingAad(resolved.provider.id),
      }
    : null
  if (key === EMBEDDING_SETTING_KEY) {
    return {
      baseUrl: resolved.provider.baseUrl,
      model: resolved.model.model,
      enabled: resolved.enabled,
      apiKey,
    }
  }
  const taskReasoningEffort = buildCompatTaskReasoningEffort(catalog.bindings)
  return {
    baseUrl: resolved.provider.baseUrl,
    model: resolved.model.model,
    enabled: resolved.enabled,
    apiKey,
    reasoningEffort: catalog.bindings.organize.reasoningEffort,
    ...(taskReasoningEffort !== undefined ? { taskReasoningEffort } : {}),
  }
}

export async function loadStoredModel(
  db: Db | Tx,
  key: typeof EMBEDDING_SETTING_KEY | typeof CHAT_LLM_SETTING_KEY,
): Promise<StoredModelEndpoint | null> {
  const catalog = await loadModelCatalog(db)
  return storedEndpointFromCatalog(catalog, key)
}

export async function loadResolvedModel(
  db: Db | Tx,
  masterKey: MasterKey | null,
  key: typeof EMBEDDING_SETTING_KEY | typeof CHAT_LLM_SETTING_KEY,
  recorder?: ModelCallRecorder | null,
): Promise<ResolvedModelEndpoint | null> {
  if (key === EMBEDDING_SETTING_KEY) {
    return loadResolvedModelForSlot(db, masterKey, 'embedding', recorder)
  }
  const catalog = await loadModelCatalog(db)
  const resolved = resolveCatalogSlot(catalog, 'organize')
  if (!resolved || !resolved.enabled) return null
  const apiKey = resolved.provider.apiKey
    ? openApiKey(masterKey, resolved.provider.apiKey, providerSettingAad(resolved.provider.id))
    : null
  const activeRecorder = recorder !== undefined ? recorder : getModelCallRecorder(db)
  const taskReasoningEffort = buildCompatTaskReasoningEffort(catalog.bindings)
  return {
    baseUrl: resolved.provider.baseUrl,
    model: resolved.model.model,
    enabled: true,
    apiKey,
    reasoningEffort: catalog.bindings.organize.reasoningEffort,
    ...(taskReasoningEffort !== undefined ? { taskReasoningEffort } : {}),
    ...(activeRecorder ? { onCallRecord: activeRecorder.handler } : {}),
  }
}

export async function loadSavedModelApiKey(
  db: Db | Tx,
  masterKey: MasterKey | null,
  key: typeof EMBEDDING_SETTING_KEY | typeof CHAT_LLM_SETTING_KEY,
  requestBaseUrl: string,
): Promise<string | null> {
  const catalog = await loadModelCatalog(db)
  const slot: ModelSlot = key === EMBEDDING_SETTING_KEY ? 'embedding' : 'organize'
  const resolved = resolveCatalogSlot(catalog, slot)
  if (!resolved) return null
  if (!isSameOrigin(requestBaseUrl, resolved.provider.baseUrl)) {
    throw new MemoryError(400, '接口地址与已保存渠道不同源，无法复用已保存密钥')
  }
  if (!resolved.provider.apiKey) return null
  return openApiKey(masterKey, resolved.provider.apiKey, providerSettingAad(resolved.provider.id))
}

function isProviderReferencedByOtherSlots(
  bindings: ModelBindingsConfig,
  providerId: string,
  excludeKey: typeof EMBEDDING_SETTING_KEY | typeof CHAT_LLM_SETTING_KEY,
): boolean {
  if (
    excludeKey !== EMBEDDING_SETTING_KEY &&
    bindings.embedding.modelRef?.providerId === providerId
  ) {
    return true
  }
  if (
    excludeKey !== CHAT_LLM_SETTING_KEY &&
    bindings.organize.modelRef?.providerId === providerId
  ) {
    return true
  }
  if (bindings.fast.mode === 'custom' && bindings.fast.modelRef?.providerId === providerId) {
    return true
  }
  return false
}

function isProviderReferencedByAnySlot(bindings: ModelBindingsConfig, providerId: string): boolean {
  return (
    bindings.embedding.modelRef?.providerId === providerId ||
    bindings.organize.modelRef?.providerId === providerId ||
    (bindings.fast.mode === 'custom' && bindings.fast.modelRef?.providerId === providerId)
  )
}

function pickDedicatedProviderId(
  providers: readonly StoredModelProvider[],
  bindings: ModelBindingsConfig,
  preferredId: string,
): string {
  const existing = providers.find((p) => p.id === preferredId)
  if (!existing || !isProviderReferencedByAnySlot(bindings, preferredId)) {
    return preferredId
  }
  let suffix = 1
  while (providers.some((p) => p.id === `${preferredId}_${suffix}`)) {
    suffix++
  }
  return `${preferredId}_${suffix}`
}

export async function saveModelEndpoint(
  db: Db | Tx,
  masterKey: MasterKey | null,
  key: typeof EMBEDDING_SETTING_KEY | typeof CHAT_LLM_SETTING_KEY,
  input: ModelEndpointInput | null,
): Promise<{ previous: StoredModelEndpoint | null; next: StoredModelEndpoint | null }> {
  const out = await db.transaction(async (tx) => {
    const previousCatalog = await lockAndLoadCatalog(tx)
    const previous = storedEndpointFromCatalog(previousCatalog, key)
    const nextProviders: StoredModelProvider[] = previousCatalog.providers.map((p) => ({
      ...p,
      models: [...p.models],
    }))
    const nextBindings: ModelBindingsConfig = {
      embedding: { modelRef: previousCatalog.bindings.embedding.modelRef },
      fast: { ...previousCatalog.bindings.fast },
      organize: { ...previousCatalog.bindings.organize },
    }

    if (input === null) {
      if (key === EMBEDDING_SETTING_KEY) {
        nextBindings.embedding = { modelRef: null }
      } else {
        nextBindings.organize = { ...nextBindings.organize, modelRef: null }
      }
      await persistCatalogAndCleanupLegacy(tx, nextProviders, nextBindings)
      return { previous, next: null }
    }

    const kind: ModelKind = key === EMBEDDING_SETTING_KEY ? 'embedding' : 'chat_llm'
    const currentRef =
      key === EMBEDDING_SETTING_KEY
        ? nextBindings.embedding.modelRef
        : nextBindings.organize.modelRef
    const currentProviderIdx = currentRef
      ? nextProviders.findIndex((p) => p.id === currentRef.providerId)
      : -1
    const currentProvider = currentProviderIdx >= 0 ? nextProviders[currentProviderIdx]! : null
    const canEditInPlace =
      currentProvider !== null &&
      currentRef !== null &&
      !isProviderReferencedByOtherSlots(nextBindings, currentProvider.id, key) &&
      currentProvider.models.length === 1 &&
      currentProvider.models[0]?.id === currentRef.modelId

    let targetRef: ModelRef
    if (canEditInPlace) {
      let nextApiKey: SealedJson | null = currentProvider.apiKey ?? null
      if (input.apiKey !== undefined) {
        if (input.apiKey === null || input.apiKey.trim() === '') {
          nextApiKey = null
        } else {
          nextApiKey = sealApiKey(
            masterKey,
            input.apiKey.trim(),
            providerSettingAad(currentProvider.id),
          )
        }
      }
      const existingModel = currentProvider.models[0]!
      nextProviders[currentProviderIdx] = {
        ...currentProvider,
        baseUrl: normalizeBaseUrl(input.baseUrl),
        enabled: input.enabled,
        apiKey: nextApiKey,
        models: [
          {
            id: existingModel.id,
            kind,
            model: input.model,
            ...(existingModel.label ? { label: existingModel.label } : {}),
          },
        ],
      }
      targetRef = currentRef
    } else {
      const preferredId = key === EMBEDDING_SETTING_KEY ? 'p_embedding' : 'p_chat'
      const providerId = pickDedicatedProviderId(nextProviders, nextBindings, preferredId)
      const modelId = key === EMBEDDING_SETTING_KEY ? 'm_embedding' : 'm_chat'
      let nextApiKey: SealedJson | null = previous?.apiKey ?? null
      if (input.apiKey !== undefined) {
        if (input.apiKey === null || input.apiKey.trim() === '') {
          nextApiKey = null
        } else {
          nextApiKey = sealApiKey(masterKey, input.apiKey.trim(), providerSettingAad(providerId))
        }
      }
      const nextProvider: StoredModelProvider = {
        id: providerId,
        name: key === EMBEDDING_SETTING_KEY ? '嵌入渠道' : '对话渠道',
        baseUrl: normalizeBaseUrl(input.baseUrl),
        enabled: input.enabled,
        apiKey: nextApiKey,
        models: [{ id: modelId, kind, model: input.model }],
      }
      const replaceIdx = nextProviders.findIndex((p) => p.id === providerId)
      if (replaceIdx >= 0) {
        nextProviders[replaceIdx] = nextProvider
      } else {
        nextProviders.push(nextProvider)
      }
      targetRef = { providerId, modelId }
    }

    if (key === EMBEDDING_SETTING_KEY) {
      nextBindings.embedding = { modelRef: targetRef }
    } else {
      const nextReasoningEffort =
        input.reasoningEffort !== undefined ? input.reasoningEffort : previous?.reasoningEffort
      let nextTaskReasoningEffort: TaskReasoningEffort | undefined
      if (input.taskReasoningEffort === null) {
        nextTaskReasoningEffort = undefined
      } else if (input.taskReasoningEffort !== undefined) {
        nextTaskReasoningEffort = parseTaskReasoningEffort(input.taskReasoningEffort)
      } else {
        nextTaskReasoningEffort = previous?.taskReasoningEffort
      }
      const organizeEffort = nextTaskReasoningEffort?.organize ?? nextReasoningEffort ?? 'default'
      const fastEffort = nextTaskReasoningEffort?.fast ?? nextReasoningEffort ?? 'default'
      nextBindings.organize = {
        modelRef: targetRef,
        reasoningEffort: organizeEffort,
      }
      nextBindings.fast = {
        ...nextBindings.fast,
        reasoningEffort: fastEffort,
      }
    }

    validateCatalogReferences(nextProviders, nextBindings)
    await persistCatalogAndCleanupLegacy(tx, nextProviders, nextBindings)

    const nextCatalog: StoredModelCatalog = { providers: nextProviders, bindings: nextBindings }
    return { previous, next: storedEndpointFromCatalog(nextCatalog, key) }
  })

  if (key === CHAT_LLM_SETTING_KEY) clearReasoningFallbackCache()
  return out
}

export async function loadModelFlags(
  db: Db | Tx,
): Promise<{ hasEmbeddingModel: boolean; hasChatModel: boolean }> {
  const catalog = await loadModelCatalog(db)
  return {
    hasEmbeddingModel: Boolean(resolveCatalogSlot(catalog, 'embedding')?.enabled),
    hasChatModel: isCatalogChatEnabled(catalog),
  }
}

// ---- Dream 配置与近期运行状态（统一保存在 settings.dream_state）----

function parseFailedItems(raw: unknown): DreamFailedItem[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const out: DreamFailedItem[] = []
  for (const item of raw) {
    if (out.length >= 50) break
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    if (
      typeof rec.shortId === 'string' &&
      typeof rec.title === 'string' &&
      typeof rec.kind === 'string' &&
      typeof rec.reason === 'string'
    ) {
      out.push({
        shortId: rec.shortId,
        title: rec.title,
        kind: rec.kind,
        reason: rec.reason,
      })
    }
  }
  return out
}

function parseDreamRunParams(raw: unknown): DreamRunParams | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const parsed = DreamRunParams.safeParse(raw)
  if (!parsed.success) return undefined
  return normalizeDreamRunParams(parsed.data)
}

function parseDreamRunSummary(raw: unknown): DreamRunSummary | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (
    typeof r.id !== 'string' ||
    (r.trigger !== 'scheduled' && r.trigger !== 'manual') ||
    (r.outcome !== 'ok' &&
      r.outcome !== 'partial' &&
      r.outcome !== 'skipped' &&
      r.outcome !== 'cancelled' &&
      r.outcome !== 'failed') ||
    typeof r.considered !== 'number' ||
    typeof r.suggested !== 'number' ||
    typeof r.createdAt !== 'string'
  ) {
    return null
  }
  const failedItems = parseFailedItems(r.failedItems)
  const mode =
    r.mode === 'standard' || r.mode === 'tidy' || r.mode === 'cross_memory' ? r.mode : undefined
  const retriedCount =
    typeof r.retriedCount === 'number' && Number.isInteger(r.retriedCount) && r.retriedCount >= 0
      ? r.retriedCount
      : undefined
  const abortedReason =
    typeof r.abortedReason === 'string'
      ? r.abortedReason
      : r.abortedReason === null
        ? null
        : undefined
  const params = parseDreamRunParams(r.params)
  const retriedByRunId =
    typeof r.retriedByRunId === 'string' && r.retriedByRunId.trim()
      ? r.retriedByRunId.trim()
      : undefined
  return {
    id: r.id,
    trigger: r.trigger,
    ...(mode !== undefined ? { mode } : {}),
    outcome: r.outcome,
    considered: r.considered,
    suggested: r.suggested,
    error: typeof r.error === 'string' ? r.error : null,
    ...(failedItems !== undefined ? { failedItems } : {}),
    ...(retriedCount !== undefined ? { retriedCount } : {}),
    ...(abortedReason !== undefined ? { abortedReason } : {}),
    ...(params !== undefined ? { params } : {}),
    ...(retriedByRunId !== undefined ? { retriedByRunId } : {}),
    createdAt: r.createdAt,
  }
}

function parseIntervalHours(raw: unknown, fallback: number): number {
  return typeof raw === 'number' && Number.isInteger(raw) && raw >= 1
    ? Math.min(DREAM_INTERVAL_HOURS_MAX, raw)
    : fallback
}

function parseModeSchedule(raw: unknown, fallback: StoredModeSchedule): StoredModeSchedule {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ...fallback }
  const rec = raw as Record<string, unknown>
  return {
    enabled: typeof rec.enabled === 'boolean' ? rec.enabled : fallback.enabled,
    intervalHours: parseIntervalHours(rec.intervalHours, fallback.intervalHours),
    lastRunAt: typeof rec.lastRunAt === 'string' ? rec.lastRunAt : fallback.lastRunAt,
  }
}

function parseStoredDreamState(raw: unknown): StoredDreamState {
  if (!raw || typeof raw !== 'object') {
    return {
      ...DEFAULT_DREAM_STATE,
      schedules: {
        standard: { ...DEFAULT_DREAM_STATE.schedules.standard },
        crossMemory: { ...DEFAULT_DREAM_STATE.schedules.crossMemory },
        tidy: { ...DEFAULT_DREAM_STATE.schedules.tidy },
      },
      recentRuns: [],
    }
  }
  const r = raw as Record<string, unknown>
  const enabled = typeof r.enabled === 'boolean' ? r.enabled : false
  const interval = parseIntervalHours(r.intervalHours, DEFAULT_DREAM_INTERVAL_HOURS)
  const lastRunAt = typeof r.lastRunAt === 'string' ? r.lastRunAt : null
  const recentRuns = Array.isArray(r.recentRuns)
    ? r.recentRuns
        .map(parseDreamRunSummary)
        .filter((x): x is DreamRunSummary => x !== null)
        .slice(0, RECENT_RUNS_LIMIT)
    : []
  const rawSchedules =
    r.schedules && typeof r.schedules === 'object' && !Array.isArray(r.schedules)
      ? (r.schedules as Record<string, unknown>)
      : null
  const standardSchedule = parseModeSchedule(rawSchedules?.standard, {
    enabled,
    intervalHours: interval,
    lastRunAt,
  })
  // 顶层 enabled/intervalHours 与 standard 定时保持严格一致，确保旧客户端读法兼容
  standardSchedule.enabled = enabled
  standardSchedule.intervalHours = interval
  const crossMemorySchedule = parseModeSchedule(rawSchedules?.crossMemory, {
    ...DEFAULT_DREAM_STATE.schedules.crossMemory,
  })
  const tidySchedule = parseModeSchedule(rawSchedules?.tidy, {
    ...DEFAULT_DREAM_STATE.schedules.tidy,
  })
  const configuredByUser = typeof r.configuredByUser === 'boolean' ? r.configuredByUser : undefined
  return {
    enabled,
    intervalHours: interval,
    ...(configuredByUser !== undefined ? { configuredByUser } : {}),
    schedules: {
      standard: standardSchedule,
      crossMemory: crossMemorySchedule,
      tidy: tidySchedule,
    },
    lastRunAt,
    lastOutcome:
      r.lastOutcome === 'ok' ||
      r.lastOutcome === 'partial' ||
      r.lastOutcome === 'skipped' ||
      r.lastOutcome === 'cancelled' ||
      r.lastOutcome === 'failed'
        ? r.lastOutcome
        : null,
    lastError: typeof r.lastError === 'string' ? r.lastError : null,
    recentRuns,
  }
}

// 判断首次启用对话模型时是否应联动开启默认增量整理（兼容老库无 configuredByUser 标记的既有配置）
export async function shouldAutoEnableDream(
  db: Db | Tx,
  hadPreviousChatLlm: boolean,
): Promise<boolean> {
  const [row] = await db
    .select()
    .from(settings)
    .where(eq(settings.key, DREAM_STATE_SETTING_KEY))
    .limit(1)
  if (!row) return true
  const stored = parseStoredDreamState(row.value)
  if (stored.configuredByUser === true) return false
  const hasNonDefaultSchedule =
    stored.enabled ||
    stored.intervalHours !== DEFAULT_DREAM_INTERVAL_HOURS ||
    stored.schedules.crossMemory.enabled ||
    stored.schedules.crossMemory.intervalHours !== DEFAULT_CROSS_MEMORY_INTERVAL_HOURS ||
    stored.schedules.tidy.enabled ||
    stored.schedules.tidy.intervalHours !== DEFAULT_TIDY_INTERVAL_HOURS
  if (hasNonDefaultSchedule || stored.lastRunAt !== null || stored.recentRuns.length > 0) {
    return false
  }
  // 老库若同时已有历史 chat_llm 与历史 dream_state 行，视为旧版已保存过定时整理设置，不覆写用户意愿
  return !hadPreviousChatLlm
}

export interface DreamRuntimeMeta {
  activeJobId?: string | null | undefined
  activeTask?: QueuedDreamTask | null | undefined
  queued?: QueuedDreamTask[] | undefined
  queueLimit?: number | undefined
}

export async function loadDreamState(
  db: Db | Tx,
  running = false,
  progress: DreamProgress | null = null,
  runtime?: DreamRuntimeMeta,
): Promise<DreamState> {
  const [row] = await db
    .select()
    .from(settings)
    .where(eq(settings.key, DREAM_STATE_SETTING_KEY))
    .limit(1)
  const stored = parseStoredDreamState(row?.value)
  return {
    enabled: stored.enabled,
    intervalHours: stored.intervalHours,
    schedules: stored.schedules,
    lastRunAt: stored.lastRunAt,
    lastOutcome: stored.lastOutcome,
    lastError: stored.lastError,
    recentRuns: stored.recentRuns,
    running,
    progress: running ? progress : null,
    ...(runtime?.activeJobId !== undefined ? { activeJobId: runtime.activeJobId } : {}),
    ...(runtime?.activeTask !== undefined ? { activeTask: runtime.activeTask } : {}),
    ...(runtime?.queued !== undefined ? { queued: runtime.queued } : {}),
    ...(runtime?.queueLimit !== undefined ? { queueLimit: runtime.queueLimit } : {}),
  }
}

export async function updateDreamConfig(
  db: Db | Tx,
  patch: UpdateDreamSettingsInput,
  options: { markConfiguredByUser?: boolean | undefined } = {},
): Promise<StoredDreamState> {
  const current = parseStoredDreamState(
    (await db.select().from(settings).where(eq(settings.key, DREAM_STATE_SETTING_KEY)).limit(1))[0]
      ?.value,
  )
  const nextEnabled = patch.enabled !== undefined ? patch.enabled : current.enabled
  const nextInterval =
    patch.intervalHours !== undefined ? patch.intervalHours : current.intervalHours
  const nextConfiguredByUser =
    options.markConfiguredByUser === false ? current.configuredByUser : true
  const next: StoredDreamState = {
    ...current,
    enabled: nextEnabled,
    intervalHours: nextInterval,
    ...(nextConfiguredByUser !== undefined ? { configuredByUser: nextConfiguredByUser } : {}),
    schedules: {
      standard: {
        ...current.schedules.standard,
        enabled: nextEnabled,
        intervalHours: nextInterval,
      },
      crossMemory: {
        ...current.schedules.crossMemory,
        ...(patch.crossMemory?.enabled !== undefined ? { enabled: patch.crossMemory.enabled } : {}),
        ...(patch.crossMemory?.intervalHours !== undefined
          ? { intervalHours: patch.crossMemory.intervalHours }
          : {}),
      },
      tidy: {
        ...current.schedules.tidy,
        ...(patch.tidy?.enabled !== undefined ? { enabled: patch.tidy.enabled } : {}),
        ...(patch.tidy?.intervalHours !== undefined
          ? { intervalHours: patch.tidy.intervalHours }
          : {}),
      },
    },
  }
  await db
    .insert(settings)
    .values({ key: DREAM_STATE_SETTING_KEY, value: next, updatedAt: sql`now()` })
    .onConflictDoUpdate({
      target: settings.key,
      set: { value: next, updatedAt: sql`now()` },
    })
  return next
}

async function updateDreamStateRow(
  db: Db | Tx,
  mutate: (current: StoredDreamState) => StoredDreamState | null,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    let [row] = await tx
      .select({ value: settings.value })
      .from(settings)
      .where(eq(settings.key, DREAM_STATE_SETTING_KEY))
      .for('update')
    if (!row) {
      await tx
        .insert(settings)
        .values({ key: DREAM_STATE_SETTING_KEY, value: DEFAULT_DREAM_STATE, updatedAt: sql`now()` })
        .onConflictDoNothing()
      ;[row] = await tx
        .select({ value: settings.value })
        .from(settings)
        .where(eq(settings.key, DREAM_STATE_SETTING_KEY))
        .for('update')
    }
    const current = parseStoredDreamState(row?.value)
    const next = mutate(current)
    if (!next) return false
    await tx
      .update(settings)
      .set({ value: next, updatedAt: sql`now()` })
      .where(eq(settings.key, DREAM_STATE_SETTING_KEY))
    return true
  })
}

export async function recordDreamRuns(
  db: Db | Tx,
  summaries: readonly DreamRunSummary[],
  options: { preserveLastOutcome?: boolean | undefined } = {},
): Promise<void> {
  if (!summaries.length) return
  await updateDreamStateRow(db, (current) => {
    const nextSchedules = {
      standard: { ...current.schedules.standard },
      crossMemory: { ...current.schedules.crossMemory },
      tidy: { ...current.schedules.tidy },
    }
    let lastRunAt = current.lastRunAt
    let lastOutcome = current.lastOutcome
    let lastError = current.lastError
    const prepended: DreamRunSummary[] = []

    for (const summary of summaries) {
      if (summary.outcome !== 'cancelled') {
        const runMode = summary.mode ?? 'standard'
        if (runMode === 'cross_memory') {
          nextSchedules.crossMemory.lastRunAt = summary.createdAt
        } else if (runMode === 'tidy') {
          nextSchedules.tidy.lastRunAt = summary.createdAt
        } else {
          nextSchedules.standard.lastRunAt = summary.createdAt
        }
      }
      if (!options.preserveLastOutcome) {
        lastRunAt = summary.createdAt
        lastOutcome = summary.outcome
        lastError = summary.error
      } else if (lastRunAt === null) {
        lastRunAt = summary.createdAt
      }
      prepended.unshift(summary)
    }

    return {
      ...current,
      schedules: nextSchedules,
      lastRunAt,
      lastOutcome,
      lastError,
      recentRuns: [...prepended, ...current.recentRuns].slice(0, RECENT_RUNS_LIMIT),
    }
  })
}

export async function recordDreamRun(
  db: Db | Tx,
  summary: DreamRunSummary,
  options: { preserveLastOutcome?: boolean | undefined } = {},
): Promise<void> {
  await recordDreamRuns(db, [summary], options)
}

export async function markDreamRunRetried(
  db: Db | Tx,
  runId: string,
  retriedByRunId: string,
): Promise<boolean> {
  return updateDreamStateRow(db, (current) => {
    let matched = false
    const nextRuns = current.recentRuns.map((run) => {
      if (run.id !== runId) return run
      matched = true
      return { ...run, retriedByRunId }
    })
    if (!matched) return null
    return {
      ...current,
      recentRuns: nextRuns,
    }
  })
}

// 当等待中的重试任务被手动移出或清空时，回滚原记录的 retriedByRunId，使其重新进入待恢复异常视图
export async function clearDreamRunRetriedBy(
  db: Db | Tx,
  retriedByRunIds: readonly string[],
): Promise<number> {
  const targets = new Set(retriedByRunIds.filter((id) => id.trim().length > 0))
  if (!targets.size) return 0
  let cleared = 0
  await updateDreamStateRow(db, (current) => {
    let changed = false
    const nextRuns = current.recentRuns.map((run) => {
      if (!run.retriedByRunId || !targets.has(run.retriedByRunId)) return run
      changed = true
      cleared++
      const next = { ...run }
      delete next.retriedByRunId
      return next
    })
    if (!changed) return null
    return {
      ...current,
      recentRuns: nextRuns,
    }
  })
  return cleared
}

export interface TidyCheckedVersionTransition {
  id: string
  fromVersion: number
  toVersion: number
}

function parseTidyCheckedVersions(raw: unknown): Record<string, number> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: Record<string, number> = {}
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === 'number' && Number.isInteger(v) && v >= 1) out[k] = v
  }
  return out
}

export function applyTidyCheckedVersionTransitions(
  current: Readonly<Record<string, number>>,
  transitions: readonly TidyCheckedVersionTransition[],
): { next: Record<string, number>; changed: boolean } {
  const next: Record<string, number> = { ...current }
  let changed = false
  for (const item of transitions) {
    if (
      !Number.isInteger(item.fromVersion) ||
      item.fromVersion < 1 ||
      !Number.isInteger(item.toVersion) ||
      item.toVersion <= item.fromVersion
    ) {
      continue
    }
    if (next[item.id] === item.fromVersion) {
      next[item.id] = item.toVersion
      changed = true
    }
  }
  return { next, changed }
}

export function applyTidyCheckedVersionMerge(
  current: Readonly<Record<string, number>>,
  updates: ReadonlyMap<string, number>,
  pruneIds?: ReadonlySet<string>,
): { next: Record<string, number>; changed: boolean } {
  const next: Record<string, number> = { ...current }
  let changed = false

  if (pruneIds) {
    for (const id of pruneIds) {
      const incoming = updates.get(id)
      if (incoming !== undefined && Number.isInteger(incoming) && incoming >= 1) continue
      if (Object.prototype.hasOwnProperty.call(next, id)) {
        delete next[id]
        changed = true
      }
    }
  }

  for (const [id, ver] of updates) {
    if (!Number.isInteger(ver) || ver < 1) continue
    const merged = Math.max(next[id] ?? 0, ver)
    if (next[id] !== merged) {
      next[id] = merged
      changed = true
    }
  }

  return { next, changed }
}

export async function loadTidyCheckedVersions(db: Db | Tx): Promise<Record<string, number>> {
  const [row] = await db
    .select()
    .from(settings)
    .where(eq(settings.key, TIDY_CHECKED_SETTING_KEY))
    .limit(1)
  return parseTidyCheckedVersions(row?.value)
}

export async function saveTidyCheckedVersions(
  db: Db | Tx,
  versions: Record<string, number>,
): Promise<void> {
  await db
    .insert(settings)
    .values({ key: TIDY_CHECKED_SETTING_KEY, value: versions, updatedAt: sql`now()` })
    .onConflictDoUpdate({
      target: settings.key,
      set: { value: versions, updatedAt: sql`now()` },
    })
}

// 在行锁保护下将批量规范新登记水位按单调最大值合并落库，并仅清理显式指定且不在本次更新集内的失效键
export async function mergeTidyCheckedVersions(
  db: Db | Tx,
  updates: ReadonlyMap<string, number>,
  pruneIds?: ReadonlySet<string>,
): Promise<void> {
  const validUpdates = new Map<string, number>()
  for (const [id, ver] of updates) {
    if (Number.isInteger(ver) && ver >= 1) {
      validUpdates.set(id, Math.max(validUpdates.get(id) ?? 0, ver))
    }
  }
  const hasPrunes = Boolean(pruneIds && pruneIds.size > 0)
  if (validUpdates.size === 0 && !hasPrunes) return

  await db.transaction(async (tx) => {
    let [row] = await tx
      .select({ value: settings.value })
      .from(settings)
      .where(eq(settings.key, TIDY_CHECKED_SETTING_KEY))
      .for('update')
    if (!row) {
      if (validUpdates.size === 0) return
      await tx
        .insert(settings)
        .values({ key: TIDY_CHECKED_SETTING_KEY, value: {}, updatedAt: sql`now()` })
        .onConflictDoNothing()
      ;[row] = await tx
        .select({ value: settings.value })
        .from(settings)
        .where(eq(settings.key, TIDY_CHECKED_SETTING_KEY))
        .for('update')
    }
    const current = parseTidyCheckedVersions(row?.value)
    const { next, changed } = applyTidyCheckedVersionMerge(current, validUpdates, pruneIds)
    if (!changed) return
    await tx
      .update(settings)
      .set({ value: next, updatedAt: sql`now()` })
      .where(eq(settings.key, TIDY_CHECKED_SETTING_KEY))
  })
}

// 幂等登记单条词条已完成规范检查的版本水位（单调递增，行锁避免并发覆盖）
export async function markTidyCheckedVersion(
  db: Db | Tx,
  entryId: string,
  version: number,
): Promise<void> {
  if (!Number.isInteger(version) || version < 1) return
  await db.transaction(async (tx) => {
    let [row] = await tx
      .select({ value: settings.value })
      .from(settings)
      .where(eq(settings.key, TIDY_CHECKED_SETTING_KEY))
      .for('update')
    if (!row) {
      await tx
        .insert(settings)
        .values({ key: TIDY_CHECKED_SETTING_KEY, value: {}, updatedAt: sql`now()` })
        .onConflictDoNothing()
      ;[row] = await tx
        .select({ value: settings.value })
        .from(settings)
        .where(eq(settings.key, TIDY_CHECKED_SETTING_KEY))
        .for('update')
    }
    const versions = parseTidyCheckedVersions(row?.value)
    const nextVersion = Math.max(versions[entryId] ?? 0, version)
    if (versions[entryId] === nextVersion) return
    versions[entryId] = nextVersion
    await tx
      .update(settings)
      .set({ value: versions, updatedAt: sql`now()` })
      .where(eq(settings.key, TIDY_CHECKED_SETTING_KEY))
  })
}

// 对纯派生维护或仅改元信息的版本递进顺延已登记的规范水位；无项命中时不写表
export async function carryForwardTidyCheckedVersions(
  db: Db | Tx,
  transitions: readonly TidyCheckedVersionTransition[],
): Promise<void> {
  const valid = transitions.filter(
    (item) =>
      Number.isInteger(item.fromVersion) &&
      item.fromVersion >= 1 &&
      Number.isInteger(item.toVersion) &&
      item.toVersion > item.fromVersion,
  )
  if (!valid.length) return

  await db.transaction(async (tx) => {
    const [row] = await tx
      .select({ value: settings.value })
      .from(settings)
      .where(eq(settings.key, TIDY_CHECKED_SETTING_KEY))
      .for('update')
    if (!row) return
    const current = parseTidyCheckedVersions(row.value)
    const { next, changed } = applyTidyCheckedVersionTransitions(current, valid)
    if (!changed) return
    await tx
      .update(settings)
      .set({ value: next, updatedAt: sql`now()` })
      .where(eq(settings.key, TIDY_CHECKED_SETTING_KEY))
  })
}

// ---- 增量整理失败词条冷却表（存于 settings.dream_failed_cooldown，避免坏词条常驻队首）----

export interface DreamFailedCooldownEntry {
  version: number
  retryAfter: string
}

function parseRawDreamFailedCooldown(raw: unknown): Record<string, DreamFailedCooldownEntry> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: Record<string, DreamFailedCooldownEntry> = {}
  for (const [id, val] of Object.entries(raw as Record<string, unknown>)) {
    if (!id || !val || typeof val !== 'object' || Array.isArray(val)) continue
    const rec = val as Record<string, unknown>
    if (typeof rec.version !== 'number' || !Number.isInteger(rec.version) || rec.version < 1) {
      continue
    }
    const retryAfterMs =
      typeof rec.retryAfter === 'string'
        ? Date.parse(rec.retryAfter)
        : typeof rec.retryAfter === 'number'
          ? rec.retryAfter
          : Number.NaN
    if (!Number.isFinite(retryAfterMs)) continue
    out[id] = {
      version: rec.version,
      retryAfter: new Date(retryAfterMs).toISOString(),
    }
  }
  return out
}

export function parseDreamFailedCooldown(
  raw: unknown,
  nowMs = Date.now(),
): Record<string, DreamFailedCooldownEntry> {
  const parsed = parseRawDreamFailedCooldown(raw)
  const out: Record<string, DreamFailedCooldownEntry> = {}
  for (const [id, item] of Object.entries(parsed)) {
    if (Date.parse(item.retryAfter) > nowMs) {
      out[id] = item
    }
  }
  return out
}

export function applyDreamFailedCooldownUpdate(
  current: Readonly<Record<string, DreamFailedCooldownEntry>>,
  patch: {
    failed?: readonly { id: string; version: number }[] | undefined
    clearedIds?: readonly string[] | undefined
    nowMs?: number | undefined
    cooldownMs?: number | undefined
    maxEntries?: number | undefined
  },
): { next: Record<string, DreamFailedCooldownEntry>; changed: boolean } {
  const nowMs = patch.nowMs ?? Date.now()
  const cooldownMs = Math.max(0, patch.cooldownMs ?? DREAM_FAILED_COOLDOWN_MS)
  const maxEntries = Math.max(1, patch.maxEntries ?? DREAM_FAILED_COOLDOWN_MAX_ENTRIES)

  const next: Record<string, DreamFailedCooldownEntry> = {}
  let changed = false

  for (const [id, item] of Object.entries(current)) {
    const retryAfterMs = Date.parse(item.retryAfter)
    if (!Number.isFinite(retryAfterMs) || retryAfterMs <= nowMs) {
      changed = true
      continue
    }
    next[id] = { version: item.version, retryAfter: new Date(retryAfterMs).toISOString() }
  }

  if (patch.clearedIds?.length) {
    for (const id of patch.clearedIds) {
      if (Object.prototype.hasOwnProperty.call(next, id)) {
        delete next[id]
        changed = true
      }
    }
  }

  if (patch.failed?.length && cooldownMs > 0) {
    const retryAfter = new Date(nowMs + cooldownMs).toISOString()
    for (const item of patch.failed) {
      if (!item.id || !Number.isInteger(item.version) || item.version < 1) continue
      const prev = next[item.id]
      if (!prev || prev.version !== item.version || prev.retryAfter !== retryAfter) {
        next[item.id] = { version: item.version, retryAfter }
        changed = true
      }
    }
  }

  const entriesList = Object.entries(next)
  if (entriesList.length > maxEntries) {
    entriesList.sort((a, b) => Date.parse(a[1].retryAfter) - Date.parse(b[1].retryAfter))
    const trimCount = entriesList.length - maxEntries
    for (let i = 0; i < trimCount; i++) {
      delete next[entriesList[i]![0]]
    }
    changed = true
  }

  return { next, changed }
}

async function resolveStoreNowMs(db: Db | Tx, explicitNowMs?: number): Promise<number> {
  if (explicitNowMs !== undefined) return explicitNowMs
  if (typeof (db as { execute?: unknown }).execute === 'function') {
    return (await databaseNow(db)).getTime()
  }
  return Date.now()
}

export async function loadDreamFailedCooldown(
  db: Db | Tx,
  nowMs?: number,
): Promise<Record<string, DreamFailedCooldownEntry>> {
  const [effectiveNowMs, [row]] = await Promise.all([
    resolveStoreNowMs(db, nowMs),
    db
      .select({ value: settings.value })
      .from(settings)
      .where(eq(settings.key, DREAM_FAILED_COOLDOWN_SETTING_KEY))
      .limit(1),
  ])
  return parseDreamFailedCooldown(row?.value, effectiveNowMs)
}

export async function updateDreamFailedCooldown(
  db: Db | Tx,
  patch: {
    failed?: readonly { id: string; version: number }[] | undefined
    clearedIds?: readonly string[] | undefined
    nowMs?: number | undefined
    cooldownMs?: number | undefined
  },
): Promise<void> {
  const hasFailed = Boolean(patch.failed?.length)
  const hasCleared = Boolean(patch.clearedIds?.length)
  if (!hasFailed && !hasCleared) return

  const runUpdate = async (tx: Tx, effectiveNowMs: number) => {
    let [row] = await tx
      .select({ value: settings.value })
      .from(settings)
      .where(eq(settings.key, DREAM_FAILED_COOLDOWN_SETTING_KEY))
      .for('update')
    if (!row) {
      if (!hasFailed) return
      await tx
        .insert(settings)
        .values({ key: DREAM_FAILED_COOLDOWN_SETTING_KEY, value: {}, updatedAt: sql`now()` })
        .onConflictDoNothing()
      ;[row] = await tx
        .select({ value: settings.value })
        .from(settings)
        .where(eq(settings.key, DREAM_FAILED_COOLDOWN_SETTING_KEY))
        .for('update')
    }
    const rawCount =
      row?.value && typeof row.value === 'object' && !Array.isArray(row.value)
        ? Object.keys(row.value as Record<string, unknown>).length
        : 0
    const current = parseRawDreamFailedCooldown(row?.value)
    const { next, changed } = applyDreamFailedCooldownUpdate(current, {
      ...patch,
      nowMs: effectiveNowMs,
    })
    if (!changed && Object.keys(current).length === rawCount) return
    await tx
      .update(settings)
      .set({ value: next, updatedAt: sql`now()` })
      .where(eq(settings.key, DREAM_FAILED_COOLDOWN_SETTING_KEY))
  }

  if (patch.nowMs === undefined && typeof (db as { execute?: unknown }).execute === 'function') {
    await withTx(db, async (tx, txNow) => runUpdate(tx, txNow.getTime()))
    return
  }

  const effectiveNowMs = patch.nowMs ?? Date.now()
  await db.transaction(async (tx) => runUpdate(tx, effectiveNowMs))
}

// ---- 供主密钥启动校验与同步重封读取加密设置项 ----

export type SealedSettingTarget =
  | { kind: 'provider'; providerId: string }
  | { kind: 'legacy'; key: typeof EMBEDDING_SETTING_KEY | typeof CHAT_LLM_SETTING_KEY }

export interface SealedSettingEntry {
  target: SealedSettingTarget
  label: string
  aad: string
  sealed: Sealed
  keyId: string | null
}

const SEALED_MODEL_KEYS = [
  { key: EMBEDDING_SETTING_KEY, label: '嵌入模型 API Key' },
  { key: CHAT_LLM_SETTING_KEY, label: '对话模型 API Key' },
] as const

export async function listSealedModelSettings(db: Db): Promise<SealedSettingEntry[]> {
  const rows = await db
    .select({ key: settings.key, value: settings.value })
    .from(settings)
    .where(
      inArray(settings.key, [
        MODEL_PROVIDERS_SETTING_KEY,
        EMBEDDING_SETTING_KEY,
        CHAT_LLM_SETTING_KEY,
      ]),
    )
  const byKey = new Map(rows.map((r) => [r.key, r.value]))
  const out: SealedSettingEntry[] = []

  const providersRaw = byKey.get(MODEL_PROVIDERS_SETTING_KEY)
  if (providersRaw !== undefined) {
    for (const provider of parseStoredProviders(providersRaw)) {
      if (!provider.apiKey) continue
      out.push({
        target: { kind: 'provider', providerId: provider.id },
        label: '模型渠道 API Key',
        aad: provider.apiKey.aad ?? providerSettingAad(provider.id),
        sealed: toSealedBuffer(provider.apiKey),
        keyId: provider.apiKey.keyId ?? null,
      })
    }
  }

  for (const item of SEALED_MODEL_KEYS) {
    const stored = parseStoredEndpoint(byKey.get(item.key))
    if (!stored?.apiKey) continue
    out.push({
      target: { kind: 'legacy', key: item.key },
      label: item.label,
      aad: stored.apiKey.aad ?? modelSettingAad(item.key),
      sealed: toSealedBuffer(stored.apiKey),
      keyId: stored.apiKey.keyId ?? null,
    })
  }

  return out
}

export async function updateSealedModelSetting(
  db: Db,
  target: SealedSettingTarget,
  nextSealed: SealedJson,
): Promise<void> {
  if (target.kind === 'legacy') {
    await db.transaction(async (tx) => {
      const [row] = await tx
        .select({ value: settings.value })
        .from(settings)
        .where(eq(settings.key, target.key))
        .for('update')
      const stored = parseStoredEndpoint(row?.value)
      if (!stored) return
      await tx
        .update(settings)
        .set({ value: { ...stored, apiKey: nextSealed }, updatedAt: sql`now()` })
        .where(eq(settings.key, target.key))
    })
    return
  }

  await db.transaction(async (tx) => {
    const [row] = await tx
      .select({ value: settings.value })
      .from(settings)
      .where(eq(settings.key, MODEL_PROVIDERS_SETTING_KEY))
      .for('update')
    const providers = parseStoredProviders(row?.value)
    const idx = providers.findIndex((p) => p.id === target.providerId)
    if (idx === -1) return
    providers[idx] = { ...providers[idx]!, apiKey: nextSealed }
    await tx
      .update(settings)
      .set({ value: providers, updatedAt: sql`now()` })
      .where(eq(settings.key, MODEL_PROVIDERS_SETTING_KEY))
  })
}
