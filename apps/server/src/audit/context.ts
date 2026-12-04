import type { AuditActorType } from '@kioku/contracts'
import type { Context } from 'hono'

import { clientAddress } from '../http/clientIp'
import type { AppEnv, KeyPrincipal } from '../http/env'
import { requestIdOf } from '../http/logger'

export interface AuditActorContext {
  actorType: AuditActorType
  actorId?: string | null
  actorKeyPrefix?: string | null
  actorName?: string | null
  actorRuntime?: string | null
  clientIp?: string | null
  reqId?: string | null
}

export function consoleAuditActor(c: Context<AppEnv>, trustedProxies: number): AuditActorContext {
  return {
    actorType: 'console',
    actorId: c.get('console').sessionId,
    clientIp: clientAddress(c, trustedProxies),
    reqId: requestIdOf(c),
  }
}

export function keyAuditActor(
  key: KeyPrincipal,
  clientIp: string | null,
  reqId: string | null,
): AuditActorContext {
  return {
    actorType: 'key',
    actorId: key.keyId,
    actorKeyPrefix: key.prefix,
    actorName: key.name,
    actorRuntime: key.runtimeFamily,
    clientIp,
    reqId,
  }
}
