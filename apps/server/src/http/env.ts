import type {
  DatabaseCheck,
  DatabaseSource,
  DatabaseState,
  Locale,
  RuntimeFamily,
  StartupProblem,
} from '@kioku/contracts'

import type { AuditService } from '../audit/service'
import type { SetupGate } from '../auth/setupCode'
import type { MasterKey } from '../crypto/keyring'
import type { Db } from '../db/client'
import type { Jobs } from '../jobs/queue'
import type { ModelCallRecorder } from '../models/telemetry'
import type { UpdateChecker } from '../system/updateCheck'
import type { RequestLogContext, ServerLogger } from './logger'

export interface SetupHost {
  gate: SetupGate
  migrationsFolder: string
  masterKey: boolean
  database(): {
    state: DatabaseState
    source: DatabaseSource | null
    url: string | null
    check: DatabaseCheck | null
    startupProblem?: StartupProblem | null
  }
  exclusive<T>(fn: () => Promise<T>, locale?: Locale): Promise<T>
  activate(url: string, locale?: Locale): Promise<'switched'>
  recheck?: () => Promise<void>
}

export interface Deps {
  db: Db
  cookieSecure: boolean
  masterKey: MasterKey | null
  trustedProxies?: number
  recallMinScore?: number | undefined
  webDir?: string
  jobs: Jobs | null
  modelCallRecorder?: ModelCallRecorder | null
  logger?: ServerLogger
  audit?: AuditService
  setup?: SetupHost
  updateChecker?: UpdateChecker
}

export interface ConsolePrincipal {
  kind: 'console'
  accountId: string
  sessionId: string
}

export interface KeyPrincipal {
  kind: 'key'
  keyId: string
  name: string
  prefix: string
  runtimeFamily: RuntimeFamily
  envs: readonly string[]
  allowedRealms: readonly string[] | null
  focusRealms?: readonly string[] | null
  canWrite: boolean
  canResolveCredentials: boolean
  canRevealCredentials: boolean
}

export interface AppEnv {
  Variables: {
    console: ConsolePrincipal
    key: KeyPrincipal
    locale: Locale
    logCtx?: RequestLogContext
  }
}
