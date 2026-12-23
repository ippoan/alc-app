import { afterEach, describe, expect, it, vi } from 'vitest'
import { canIssuePhoneCredential, issuePhoneCredential, phoneCredentialOffer } from '~/utils/phone-credential'

const line = vi.hoisted(() => ({ record: vi.fn() }))
vi.mock('~/utils/vein-line-log', async o => ({ ...(await o() as object), recordVeinLine: line.record }))

const create = vi.fn()
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  create.mockReset()
})
function stubCreate() {
  vi.stubGlobal('navigator', { credentials: { create } })
}

describe('phone-credential', () => {
  it('Chrome が openid4vci-v1 を受けるときだけ使える', () => {
    vi.stubGlobal('DigitalCredential', undefined)
    expect(canIssuePhoneCredential()).toBe(false)
    vi.stubGlobal('DigitalCredential', {})
    expect(canIssuePhoneCredential()).toBe(false)
    const allows = vi.fn((p: string) => p === 'openid4vci-v1')
    vi.stubGlobal('DigitalCredential', { userAgentAllowsProtocol: allows })
    expect(canIssuePhoneCredential()).toBe(true)
  })

  it('★ コードは pre-authorized code として、社員アプリが見る発行元で渡す', async () => {
    stubCreate()
    create.mockResolvedValue({ data: {} })
    const signal = new AbortController().signal
    expect(await issuePhoneCredential('CODE', signal)).toBe(true)
    expect(create).toHaveBeenCalledWith({ signal, digital: { requests: [{ protocol: 'openid4vci-v1', data: phoneCredentialOffer('CODE') }] } })
    expect(phoneCredentialOffer('CODE')).toEqual({
      credential_issuer: 'https://alc.ippoan.org',
      credential_configuration_ids: ['org.ippoan.employee-phone'],
      grants: { 'urn:ietf:params:oauth:grant-type:pre-authorized_code': { 'pre-authorized_code': 'CODE' } },
    })
  })

  it('★ やめた・失敗は false。コードをログに出さない', async () => {
    stubCreate()
    create.mockRejectedValueOnce(Object.assign(new Error('CODE'), { name: 'NotAllowedError' })).mockResolvedValueOnce(null)
    expect(await issuePhoneCredential('CODE', new AbortController().signal)).toBe(false)
    expect(await issuePhoneCredential('CODE', new AbortController().signal)).toBe(false)
    expect(line.record.mock.calls.flat().filter(l => l.startsWith('PC PHONE'))).toEqual(['PC PHONE ISSUE FAILED NotAllowedError'])
  })
})
