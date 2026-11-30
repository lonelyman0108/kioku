import { randomBytes } from 'node:crypto'

import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { encryptSecret } from '../envelope'
import { keyIdOf, type Keyring } from '../keyring'
import { checkMasterKey, prepareMasterKey } from '../rotation'
import { CredentialService } from '../../credential/service'
import type { Database } from '../../db/client'
import { credentials, settings } from '../../db/schema'
import {
  CHAT_LLM_SETTING_KEY,
  EMBEDDING_SETTING_KEY,
  fromSealedBuffer,
  loadModelCatalog,
  loadResolvedChatSlots,
  loadResolvedModelForSlot,
  loadSavedProviderApiKey,
  MODEL_PROVIDERS_SETTING_KEY,
  modelSettingAad,
  saveModelCatalog,
} from '../../models/store'
import {
  openTestDatabase,
  resetDatabase,
  saveTestModelEndpoint,
  testDatabaseUrl,
} from '../../testing/db'

describe.skipIf(!testDatabaseUrl)('主密钥启动校验与同步重封轮换', () => {
  let database: Database

  beforeAll(async () => {
    database = await openTestDatabase()
  })

  beforeEach(async () => {
    await resetDatabase(database)
  })

  afterAll(async () => {
    await database.close()
  })

  it('配置旧主密钥后在启动时同步重封托管凭据与模型 API Key，移除旧密钥后仍可正常解密', async () => {
    const oldBytes = randomBytes(32)
    const newBytes = randomBytes(32)
    const oldRing: Keyring = { current: oldBytes, previous: null }
    const rotateRing: Keyring = { current: newBytes, previous: oldBytes }
    const newOnlyRing: Keyring = { current: newBytes, previous: null }
    const wrongRing: Keyring = { current: randomBytes(32), previous: null }

    const oldCreds = new CredentialService(database.db, oldRing)
    const created = await oldCreds.create({
      slug: 'openai-key',
      label: 'OpenAI Key',
      value: 'sk-secret-value-123',
      fields: { org: 'org-test' },
      allowedRealms: ['work'],
    })

    await saveTestModelEndpoint(database.db, oldRing, 'embedding', {
      baseUrl: 'https://api.example.com/v1',
      model: 'text-embedding-3-small',
      apiKey: 'sk-embed-old',
      enabled: true,
    })
    await saveTestModelEndpoint(database.db, oldRing, 'chat_llm', {
      baseUrl: 'https://api.example.com/v1',
      model: 'gpt-4o-mini',
      apiKey: 'sk-chat-old',
      enabled: true,
    })

    // 缺少主密钥或主密钥错误时，启动校验必须拒绝
    await expect(checkMasterKey(database.db, null)).rejects.toThrow(/KIOKU_MASTER_KEY/)
    await expect(prepareMasterKey(database.db, wrongRing)).rejects.toThrow(/无法解开/)

    // 携带新旧双密钥启动：同步重封全部凭据与模型配置
    const rotated = await prepareMasterKey(database.db, rotateRing)
    expect(rotated).toEqual({ rewrappedCredentials: 1, rewrappedSettings: 2 })

    // keyId 已切至新主密钥
    const [credRow] = await database.db.select().from(credentials)
    expect(credRow?.keyId).toBe(keyIdOf(newBytes))

    // 撤下旧主密钥后仍可校验通过并完整解密
    await expect(prepareMasterKey(database.db, newOnlyRing)).resolves.toEqual({
      rewrappedCredentials: 0,
      rewrappedSettings: 0,
    })

    const newCreds = new CredentialService(database.db, newOnlyRing)
    const revealed = await newCreds.reveal(created.id)
    expect(revealed.value).toBe('sk-secret-value-123')
    expect(revealed.fields).toEqual({ value: 'sk-secret-value-123', org: 'org-test' })

    const resolvedEmbed = await loadResolvedModelForSlot(database.db, newOnlyRing, 'embedding')
    const resolvedChat = await loadResolvedModelForSlot(database.db, newOnlyRing, 'organize')
    expect(resolvedEmbed?.apiKey).toBe('sk-embed-old')
    expect(resolvedChat?.apiKey).toBe('sk-chat-old')
  })

  it('遗留密文迁移到模型库后保留历史 AAD，经主密钥重封并移除旧密钥仍可正常解密', async () => {
    const oldBytes = randomBytes(32)
    const newBytes = randomBytes(32)
    const oldRing: Keyring = { current: oldBytes, previous: null }
    const rotateRing: Keyring = { current: newBytes, previous: oldBytes }
    const newOnlyRing: Keyring = { current: newBytes, previous: null }

    // 模拟升级前库中遗留的 embedding 与 chat_llm 密文（旧格式无 aad 字段，且 chat_llm 无 keyId）
    const legacyEmbedSealed = fromSealedBuffer(
      encryptSecret(oldBytes, 'sk-legacy-embed', modelSettingAad(EMBEDDING_SETTING_KEY)),
      keyIdOf(oldBytes),
    )
    const legacyChatBuf = encryptSecret(
      oldBytes,
      'sk-legacy-chat',
      modelSettingAad(CHAT_LLM_SETTING_KEY),
    )
    const legacyChatSealed = {
      ciphertext: legacyChatBuf.ciphertext.toString('base64'),
      wrappedKey: legacyChatBuf.wrappedKey.toString('base64'),
      keyId: null,
    }

    await database.db.insert(settings).values([
      {
        key: EMBEDDING_SETTING_KEY,
        value: {
          baseUrl: 'https://embed.example.com/v1',
          model: 'embed-legacy',
          enabled: true,
          apiKey: legacyEmbedSealed,
        },
      },
      {
        key: CHAT_LLM_SETTING_KEY,
        value: {
          baseUrl: 'https://chat.example.com/v1',
          model: 'chat-legacy',
          enabled: true,
          apiKey: legacyChatSealed,
          reasoningEffort: 'low',
        },
      },
    ])

    // 只读核对（kioku-ctl status 路径）必须通过且不写入 model_providers
    await expect(checkMasterKey(database.db, oldRing)).resolves.toBeUndefined()
    const rawBefore = await database.db.select({ key: settings.key }).from(settings)
    expect(rawBefore.map((r) => r.key).sort()).toEqual([
      CHAT_LLM_SETTING_KEY,
      EMBEDDING_SETTING_KEY,
    ])

    // 用户编辑模型库：保留两个旧渠道密钥（apiKey: undefined）并新增一个独立渠道
    const synthesized = await loadModelCatalog(database.db)
    await saveModelCatalog(database.db, oldRing, {
      providers: [
        ...synthesized.providers.map((p) => ({
          id: p.id,
          name: `${p.name}（已迁移）`,
          baseUrl: p.baseUrl,
          enabled: p.enabled,
          models: p.models,
        })),
        {
          id: 'p_fast',
          name: '快速渠道',
          baseUrl: 'https://fast.example.com/v1',
          apiKey: 'sk-fast-old',
          enabled: true,
          models: [{ id: 'm_fast', kind: 'chat_llm', model: 'fast-mini' }],
        },
      ],
      bindings: {
        ...synthesized.bindings,
        fast: {
          mode: 'custom',
          modelRef: { providerId: 'p_fast', modelId: 'm_fast' },
          reasoningEffort: 'off',
        },
      },
    })

    // 遗留键已清理，历史 AAD 随迁移密文完整保留
    const rawAfterMigrate = await database.db.select({ key: settings.key }).from(settings)
    expect(rawAfterMigrate.map((r) => r.key)).not.toContain(EMBEDDING_SETTING_KEY)
    expect(rawAfterMigrate.map((r) => r.key)).not.toContain(CHAT_LLM_SETTING_KEY)

    // 先用同主密钥补齐缺失 keyId 的分支：绝不能丢失历史 aad
    await expect(prepareMasterKey(database.db, oldRing)).resolves.toEqual({
      rewrappedCredentials: 0,
      rewrappedSettings: 0,
    })
    const [providersAfterBackfill] = await database.db
      .select({ value: settings.value })
      .from(settings)
      .where(eq(settings.key, MODEL_PROVIDERS_SETTING_KEY))
    const listAfterBackfill = providersAfterBackfill?.value as Array<{
      id: string
      apiKey?: { aad?: string; keyId?: string } | null
    }>
    expect(listAfterBackfill.find((p) => p.id === 'p_chat')?.apiKey?.aad).toBe('settings:chat_llm')
    expect(listAfterBackfill.find((p) => p.id === 'p_chat')?.apiKey?.keyId).toBe(keyIdOf(oldBytes))

    // 轮换主密钥：同步重封全部 3 条渠道密钥并原样保留历史 AAD
    const rotated = await prepareMasterKey(database.db, rotateRing)
    expect(rotated).toEqual({ rewrappedCredentials: 0, rewrappedSettings: 3 })

    // 撤下旧主密钥后再次校验通过，且三条密钥均可完整解密
    await expect(prepareMasterKey(database.db, newOnlyRing)).resolves.toEqual({
      rewrappedCredentials: 0,
      rewrappedSettings: 0,
    })

    const embedConn = await loadResolvedModelForSlot(database.db, newOnlyRing, 'embedding')
    expect(embedConn?.apiKey).toBe('sk-legacy-embed')

    const chatSlots = await loadResolvedChatSlots(database.db, newOnlyRing)
    expect(chatSlots.organize?.apiKey).toBe('sk-legacy-chat')
    expect(chatSlots.fast?.apiKey).toBe('sk-fast-old')

    const reused = await loadSavedProviderApiKey(
      database.db,
      newOnlyRing,
      'p_chat',
      'https://chat.example.com/v2',
    )
    expect(reused).toBe('sk-legacy-chat')
  })

  it('未迁移的老库遗留 embedding / chat_llm 行可直接经主密钥启动重封并在移除旧密钥后正常解密', async () => {
    const oldBytes = randomBytes(32)
    const newBytes = randomBytes(32)
    const rotateRing: Keyring = { current: newBytes, previous: oldBytes }
    const newOnlyRing: Keyring = { current: newBytes, previous: null }

    const legacyEmbedSealed = fromSealedBuffer(
      encryptSecret(oldBytes, 'sk-direct-embed', modelSettingAad(EMBEDDING_SETTING_KEY)),
      keyIdOf(oldBytes),
    )
    const legacyChatSealed = fromSealedBuffer(
      encryptSecret(oldBytes, 'sk-direct-chat', modelSettingAad(CHAT_LLM_SETTING_KEY)),
      keyIdOf(oldBytes),
    )
    await database.db.insert(settings).values([
      {
        key: EMBEDDING_SETTING_KEY,
        value: {
          baseUrl: 'https://embed.example.com/v1',
          model: 'embed-old',
          enabled: true,
          apiKey: legacyEmbedSealed,
        },
      },
      {
        key: CHAT_LLM_SETTING_KEY,
        value: {
          baseUrl: 'https://chat.example.com/v1',
          model: 'chat-old',
          enabled: true,
          apiKey: legacyChatSealed,
        },
      },
    ])

    await expect(prepareMasterKey(database.db, rotateRing)).resolves.toEqual({
      rewrappedCredentials: 0,
      rewrappedSettings: 2,
    })
    await expect(prepareMasterKey(database.db, newOnlyRing)).resolves.toEqual({
      rewrappedCredentials: 0,
      rewrappedSettings: 0,
    })

    const embedConn = await loadResolvedModelForSlot(database.db, newOnlyRing, 'embedding')
    const chatSlots = await loadResolvedChatSlots(database.db, newOnlyRing)
    expect(embedConn?.apiKey).toBe('sk-direct-embed')
    expect(chatSlots.organize?.apiKey).toBe('sk-direct-chat')
  })
})
