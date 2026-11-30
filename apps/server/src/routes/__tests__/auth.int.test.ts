import { MeResponse } from '@kioku/contracts'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { resetLoginLimitsForTest } from '../../auth/rateLimit'
import type { Database } from '../../db/client'
import {
  consoleHeaders,
  createOwnerSession,
  createTestApp,
  openTestDatabase,
  resetDatabase,
  testDatabaseUrl,
  testMasterKey,
} from '../../testing/db'
import { BUILD } from '../../version'

describe.skipIf(!testDatabaseUrl)('认证接口透出构建元数据', () => {
  let database: Database

  beforeAll(async () => {
    database = await openTestDatabase()
  })

  beforeEach(async () => {
    await resetDatabase(database)
    resetLoginLimitsForTest()
  })

  afterAll(async () => {
    await database.close()
  })

  it('GET/PATCH /v1/auth/me 与 POST /v1/auth/login 返回 version、commit 与 builtAt', async () => {
    const app = createTestApp(database, { masterKey: testMasterKey() })
    const { cookie } = await createOwnerSession(database, {
      username: 'owner',
      displayName: 'Owner',
      password: 'correct horse battery',
    })

    const meRes = await app.request('/v1/auth/me', {
      headers: { cookie },
    })
    expect(meRes.status).toBe(200)
    const me = MeResponse.parse(await meRes.json())
    expect(me.version).toBe(BUILD.version)
    expect(me.commit).toBe(BUILD.commit)
    expect(me.builtAt).toBe(BUILD.builtAt)

    const patchRes = await app.request('/v1/auth/me', {
      method: 'PATCH',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({ displayName: 'Updated Owner' }),
    })
    expect(patchRes.status).toBe(200)
    const patched = MeResponse.parse(await patchRes.json())
    expect(patched.displayName).toBe('Updated Owner')
    expect(patched.version).toBe(BUILD.version)
    expect(patched.commit).toBe(BUILD.commit)
    expect(patched.builtAt).toBe(BUILD.builtAt)

    const loginRes = await app.request('/v1/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'owner', password: 'correct horse battery' }),
    })
    expect(loginRes.status).toBe(200)
    const loggedIn = MeResponse.parse(await loginRes.json())
    expect(loggedIn.version).toBe(BUILD.version)
    expect(loggedIn.commit).toBe(BUILD.commit)
    expect(loggedIn.builtAt).toBe(BUILD.builtAt)
  })
})
