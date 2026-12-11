import { describe, expect, it } from 'vitest'

import { CreateApiKeyRequest, UpdateApiKeyRequest } from '../auth'
import { DeviceGrantApproveRequest } from '../device'
import { localizeContractMessage } from '../i18n'

describe('访问密钥与设备授权凭据权限组合校验', () => {
  it('API 契约默认 canResolveCredentials 与 canRevealCredentials 均为 false', () => {
    const keyReq = CreateApiKeyRequest.parse({ name: 'Default Key' })
    expect(keyReq.canResolveCredentials).toBe(false)
    expect(keyReq.canRevealCredentials).toBe(false)

    const approveReq = DeviceGrantApproveRequest.parse({
      userCode: 'BCDF-GHJK',
      items: [{ runtimeFamily: 'claudecode', keyName: 'Claude' }],
    })
    expect(approveReq.canResolveCredentials).toBe(false)
    expect(approveReq.canRevealCredentials).toBe(false)
  })

  it('拒绝 canRevealCredentials=true 且 canResolveCredentials=false 的非法组合并支持三语报错', () => {
    const createRes = CreateApiKeyRequest.safeParse({
      name: 'Invalid Reveal',
      canResolveCredentials: false,
      canRevealCredentials: true,
    })
    expect(createRes.success).toBe(false)
    if (!createRes.success) {
      const msg = createRes.error.issues[0]!.message
      expect(msg).toBe('开启直读明文前须先允许解析托管凭据')
      expect(localizeContractMessage(msg, 'zh-TW')).toBe('開啟直讀明文前須先允許解析託管憑證')
      expect(localizeContractMessage(msg, 'en')).toBe(
        'Allow resolving managed credentials before enabling direct plaintext reveal',
      )
    }

    const updateRes = UpdateApiKeyRequest.safeParse({
      canResolveCredentials: false,
      canRevealCredentials: true,
    })
    expect(updateRes.success).toBe(false)

    const approveRes = DeviceGrantApproveRequest.safeParse({
      userCode: 'BCDF-GHJK',
      canResolveCredentials: false,
      canRevealCredentials: true,
      items: [{ runtimeFamily: 'claudecode', keyName: 'Claude' }],
    })
    expect(approveRes.success).toBe(false)

    // 合法组合通过
    expect(
      CreateApiKeyRequest.parse({
        name: 'Trusted Primary',
        canResolveCredentials: true,
        canRevealCredentials: true,
      }).canRevealCredentials,
    ).toBe(true)
  })
})
