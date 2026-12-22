// 「携帯で点呼」の QR をアプリで読んだときの登録 (Refs ippoan/alc-app#1237)。値はすべて合成値
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { usePhoneTenkoRegister } from '~/composables/usePhoneTenkoRegister'

const api = vi.hoisted(() => ({ claimEmployeePhone: vi.fn() }))
vi.mock('~/utils/api', async o => ({ ...(await o() as object), ...api }))

const state = { registered: false, message: null as string | null }
const setPhoneTenkoKey = vi.fn()
const reply = (action: string, ok: boolean, message: string | null) => new CustomEvent('phone-tenko-result', { detail: { action, ok, message } })

beforeEach(() => {
  Object.assign(state, { registered: false, message: null })
  setPhoneTenkoKey.mockReset()
  api.claimEmployeePhone.mockReset().mockResolvedValue({ tenant_id: 'T', phone_id: 'P', key: 'SECRET-KEY' })
  ;(window as any).Android = { setPhoneTenkoKey, unregisterPhoneTenko: vi.fn(), getPhoneTenkoState: () => JSON.stringify(state), getDeviceModel: () => 'Model X' }
})
afterEach(() => { delete (window as any).Android })

describe('usePhoneTenkoRegister', () => {
  it('★ コードを渡して鍵を受け取り、橋へ渡す。鍵は画面にもログにも出さない', async () => {
    const logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map(k => vi.spyOn(console, k))
    const r = usePhoneTenkoRegister()
    const running = r.register('CODE')
    expect(r.result.value?.state).toBe('working')
    void r.register('CODE')
    await running
    expect(api.claimEmployeePhone.mock.calls).toEqual([['CODE', 'Model X']])
    expect(setPhoneTenkoKey.mock.calls).toEqual([['T', 'P', 'SECRET-KEY']])
    r.onResult(reply('register', true, 'この携帯を登録しました'))
    expect(r.result.value).toEqual({ state: 'done', message: 'この携帯を登録しました' })
    expect(JSON.stringify([r.result.value, ...logs.flatMap(l => l.mock.calls)])).not.toContain('SECRET-KEY')
    logs.forEach(l => l.mockRestore())
    r.close()
    expect(r.result.value).toBeNull()
  })

  it.each([
    ['アプリでない', () => { delete (window as any).Android }, 'アプリを新しくして'],
    ['古いアプリ', () => { (window as any).Android = { pairBluetooth: vi.fn() } }, 'アプリを新しくして'],
    ['対応しない機種', () => { state.message = 'Android 12 以上が必要です' }, 'Android 12 以上が必要です'],
  ])('★ 登録できない携帯ではコードを使わない (%s)', async (_n, setup, shown) => {
    setup()
    const r = usePhoneTenkoRegister()
    await r.register('CODE')
    expect(api.claimEmployeePhone).not.toHaveBeenCalled()
    expect(r.result.value).toMatchObject({ state: 'failed', message: expect.stringContaining(shown) })
  })

  it('★ 中身の無い QR は送らない。登録済みの携帯は、いま使えなくても登録し直せる', async () => {
    const r = usePhoneTenkoRegister()
    await r.register('')
    expect(r.result.value?.message).toContain('QR の中身が違います')
    expect(api.claimEmployeePhone).not.toHaveBeenCalled()
    Object.assign(state, { registered: true, message: 'Bluetooth をオンにしてください' })
    ;(window as any).Android.getDeviceModel = undefined
    await r.register('CODE')
    expect(api.claimEmployeePhone).toHaveBeenCalledWith('CODE', '')
  })

  it.each([[404, 'この QR は使えません'], [400, 'QR の中身が違います'], [503, '準備中'], [500, '通信できませんでした'], [undefined, '通信できませんでした']])('★ 受け取れなければ理由を出し、もう一度読める (%s)', async (status, shown) => {
    api.claimEmployeePhone.mockRejectedValueOnce(Object.assign(new Error('x'), { status }))
    const r = usePhoneTenkoRegister()
    await r.register('CODE')
    expect(r.result.value).toMatchObject({ state: 'failed', message: expect.stringContaining(shown) })
    expect(setPhoneTenkoKey).not.toHaveBeenCalled()
    await r.register('CODE')
    expect(setPhoneTenkoKey).toHaveBeenCalledTimes(1)
  })

  it('★ ok でなくても登録は済んでいることがある。そのときは QR の出し直しを勧めない', () => {
    const r = usePhoneTenkoRegister()
    r.onResult(reply('unregister', true, '消しました'))
    expect(r.result.value).toBeNull()
    state.registered = true
    r.onResult(reply('register', false, '登録は済みましたが、まだ使えません'))
    expect(r.result.value).toEqual({ state: 'attention', message: '登録は済みましたが、まだ使えません' })
    r.onResult(reply('register', false, null))
    expect(r.result.value).toEqual({ state: 'attention', message: 'この携帯を登録しました' })
    state.registered = false
    r.onResult(reply('register', false, null))
    expect(r.result.value).toMatchObject({ state: 'failed', message: expect.stringContaining('QR を出し直して') })
    delete (window as any).Android
    r.onResult(reply('register', false, 'だめ'))
    expect(r.result.value).toEqual({ state: 'failed', message: 'だめ' })
  })
})
