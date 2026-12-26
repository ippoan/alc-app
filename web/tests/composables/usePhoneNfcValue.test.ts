// 携帯をかざして点呼の値を、読み取り機へ渡す (Refs ippoan/alc-app#1250)
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { withSetup } from '../helpers/with-setup'
import { usePhoneNfcValue } from '~/composables/usePhoneNfcValue'
import { usePhoneNfcSetting } from '~/composables/usePhoneNfcSetting'

const api = vi.hoisted(() => ({ getPhoneTenkoValues: vi.fn() }))
vi.mock('~/utils/api', async o => ({ ...(await o() as object), ...api }))
const send = vi.fn<(value: string, seconds: number) => boolean>()
const deviceInfo = ref<{ caps?: string[] } | null>(null)
const alarmSend = vi.fn<(value: string, seconds: number) => boolean>(() => true)
const alarmInfo = ref<{ caps?: string[] } | null>(null)
mockNuxtImport('useAlarmDevice', () => () => ({ deviceInfo: alarmInfo, sendHceValue: alarmSend }))
mockNuxtImport('useVeinSerial', () => () => ({ deviceInfo, sendHceValue: send }))

const T0 = 1_800_000_000_000
const MIN = 60_000
const wanted = ref(true)
let unmount: () => void
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms)
beforeEach(async () => {
  vi.useFakeTimers({ now: T0 })
  localStorage.clear()
  wanted.value = true
  deviceInfo.value = { caps: ['HCE'] }
  send.mockReset().mockReturnValue(true)
  api.getPhoneTenkoValues.mockReset().mockImplementation(async () => {
    const first = Math.floor(Date.now() / MIN) * MIN
    return { now_ms: Date.now(), values: Array.from({ length: 5 }, (_, i) => ({ value: `v${(first - T0) / MIN + i}`, from_ms: first + i * MIN, until_ms: first + (i + 1) * MIN })) }
  })
  const [, app] = withSetup(() => usePhoneNfcValue(() => wanted.value))
  unmount = () => app.unmount()
  await wait(0)
})
afterEach(() => {
  unmount()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it('★ 今の分の値を 1 回送り、替わったら送り直す', async () => {
  await wait(30_000)
  expect(send.mock.calls).toEqual([['v0', 65]])
  await wait(30_000)
  expect(send.mock.calls).toEqual([['v0', 65], ['v1', 65]])
})

it('★ 設定をオフにしたら送るのも取るのもやめる。オンに戻したら取り直す', async () => {
  wanted.value = false
  await nextTick()
  await wait(10 * MIN)
  expect(send).toHaveBeenCalledTimes(1)
  expect(api.getPhoneTenkoValues).toHaveBeenCalledTimes(1)
  wanted.value = true
  await nextTick()
  await wait(0)
  expect(send).toHaveBeenLastCalledWith('v10', 65)
})

it('★ CAPS に HCE が無い・つながっていない機体には送らず、値も取らない。つなぎ直したら送り直す', async () => {
  send.mockClear()
  api.getPhoneTenkoValues.mockClear()
  for (const info of [{ caps: ['CANCEL'] }, {}, null]) {
    deviceInfo.value = info
    await nextTick()
    await wait(5 * MIN)
  }
  expect(send).not.toHaveBeenCalled()
  expect(api.getPhoneTenkoValues).not.toHaveBeenCalled()
  deviceInfo.value = { caps: ['HCE'] }
  await nextTick()
  await wait(0)
  expect(send).toHaveBeenCalledTimes(1)
})

it('★ オフラインの間は送らない。戻ったら今の値を送る', async () => {
  const line = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  await wait(2 * MIN)
  expect(send).toHaveBeenCalledTimes(1)
  line.mockReturnValue(true)
  await wait(1000)
  expect(send).toHaveBeenLastCalledWith('v2', 64)
})

it('送れなかった (ファームの書き込み中) ら、次の巡りで送る', async () => {
  send.mockReturnValue(false)
  await wait(MIN)
  send.mockClear().mockReturnValue(true)
  await wait(5000)
  expect(send.mock.calls).toEqual([['v1', 64]])
})

it('PC の時計が直されたら、取り直して送り直す', async () => {
  vi.setSystemTime(Date.now() + 10 * MIN)
  await wait(1000)
  await wait(1000)
  expect(api.getPhoneTenkoValues).toHaveBeenCalledTimes(2)
  expect(send).toHaveBeenLastCalledWith('v10', expect.any(Number))
})

it('値が取れなければ、間を空けて試す', async () => {
  unmount()
  send.mockClear()
  api.getPhoneTenkoValues.mockClear().mockRejectedValueOnce(new Error('x'))
  const [, app] = withSetup(() => usePhoneNfcValue(() => true))
  unmount = () => app.unmount()
  await wait(500)
  expect(send).not.toHaveBeenCalled()
  await wait(1000)
  expect(api.getPhoneTenkoValues).toHaveBeenCalledTimes(2)
  expect(send).toHaveBeenCalledTimes(1)
})

it('★ 運行管理者席では席の鍵で値を取り、警告デバイスへ渡す。警告デバイスが無ければ Vein Base へ渡す', async () => {
  unmount()
  send.mockClear()
  api.getPhoneTenkoValues.mockClear()
  alarmInfo.value = { caps: ['HCE'] }
  const [, app] = withSetup(() => usePhoneNfcValue(() => true, 'seat'))
  unmount = () => app.unmount()
  await wait(0)
  expect(api.getPhoneTenkoValues).toHaveBeenCalledWith('seat')
  expect(alarmSend.mock.calls).toEqual([['v0', 65]])
  expect(send).not.toHaveBeenCalled()
  alarmInfo.value = null
  await nextTick()
  await wait(0)
  expect(send.mock.calls).toEqual([['v0', 65]])
})

it('設定は画面をまたいで 1 つ。保存した値を読み直す', () => {
  const a = usePhoneNfcSetting()
  expect(a.enabled.value).toBe(true)
  a.setEnabled(false)
  expect(usePhoneNfcSetting().enabled.value).toBe(false)
  a.setEnabled(true)
  expect(a.enabled.value).toBe(true)
})

it('★ 使うのは、設定がオンで、携帯に聞ける読み取り機がつながっているときだけ', () => {
  const { active, setEnabled } = usePhoneNfcSetting()
  expect(active.value).toBe(true)
  deviceInfo.value = { caps: ['CANCEL'] }
  expect(active.value).toBe(false)
  deviceInfo.value = null
  expect(active.value).toBe(false)
  deviceInfo.value = { caps: ['HCE'] }
  setEnabled(false)
  expect(active.value).toBe(false)
})
