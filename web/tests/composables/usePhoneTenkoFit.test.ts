// 「携帯で点呼」の基準合わせ (Refs ippoan/alc-app#1237)
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { withSetup } from '../helpers/with-setup'
import { passTime as wait, phoneAnswer, phoneOwner } from '../helpers/phone-tenko'
import { usePhoneTenkoFit } from '~/composables/usePhoneTenkoFit'
import { usePhoneTenkoRadio } from '~/composables/usePhoneTenkoRadio'
import type { PhoneAnswer } from '~/utils/phone-tenko'

const beacon = vi.hoisted(() => ({ message: null as any, active: () => false, heard: (_: any[]) => {}, jump: () => {} }))
mockNuxtImport('usePhoneTenkoBeacon', () => (active: () => boolean, heard: (a: any[]) => void, jump: () => void) => {
  Object.assign(beacon, { active, heard, jump, message: ref<string | null>(null) })
  return { on: ref(false), message: beacon.message, restart: vi.fn() }
})
const m = vi.hoisted(() => ({ verify: vi.fn() }))
vi.mock('~/utils/phone-tenko', async o => ({ ...(await o() as object), verifyPhoneAnswers: m.verify }))

const onFit = vi.fn()
const apps: { unmount: () => void }[] = []
function mount() {
  const [res, app] = withSetup(() => usePhoneTenkoFit(onFit))
  apps.push(app)
  return res
}
let n = 0
/** `who` の携帯が 2 秒答え、10 秒空く。mac の頭の字が持ち主 (z = 登録なし、大文字 = 同じ人の 2 台目) */
async function burst(...phones: [who: string, rssi: number][]) {
  const id = ++n
  for (let s = 0; s < 2; s++) {
    beacon.heard(phones.map(([who, rssi]) => phoneAnswer(`${who}${id}`, rssi + s)))
    await wait(1000)
  }
  await wait(9000)
}

beforeEach(() => {
  vi.useFakeTimers()
  localStorage.clear()
  onFit.mockReset()
  m.verify.mockReset().mockImplementation(async (answers: PhoneAnswer[]) => new Map(answers
    .filter(a => a.mac[0] !== 'z').map(a => [a.mac, phoneOwner(a.mac)])))
})
afterEach(async () => {
  beacon.message.value = null
  for (const app of apps.splice(0)) app.unmount()
  await nextTick()
  vi.useRealTimers()
})

describe('usePhoneTenkoFit', () => {
  it('★ 答え 4 回ぶんで、一番低い中央値 − 3 dB に決める。測っている間だけビーコンを出す', async () => {
    const f = mount()
    await nextTick()
    expect(beacon.active()).toBe(false)
    f.start()
    expect(beacon.active()).toBe(true)
    await burst(['a', -50])
    expect(f.rounds.value).toBe(1)
    await burst(['a', -46])
    await burst(['a', -52])
    expect(onFit).not.toHaveBeenCalled()
    await burst(['a', -48])
    // 1 秒目 -52・2 秒目 -51 の中央値 -51.5 − 3 → 切り下げ
    expect(onFit.mock.calls).toEqual([[-55]])
    expect(f.usedName.value).toBe('aさん')
    expect(f.running.value).toBe(false)
    expect(beacon.active()).toBe(false)
  })

  it('★ 近くのほかの人・登録の無い携帯は混ぜず、一番強い 1 台だけを使う', async () => {
    const f = mount()
    f.start()
    for (let i = 0; i < 4; i++) await burst(['b', -80], ['z', -20], ['A', -70], ['a', -50])
    expect(onFit.mock.calls).toEqual([[-53]])
    expect(f.usedName.value).toBe('aさん')
    // 登録の無い携帯は 1 回の答えにつき 1 度しか確かめない
    expect(m.verify.mock.calls.every(c => new Set(c[0].map((a: PhoneAnswer) => a.mac)).size === c[0].length)).toBe(true)
  })

  it('★ 時間が来たら 3 回で決める。通りがかりの強い人は使わない', async () => {
    const f = mount()
    f.start()
    await burst(['c', -20])
    for (let i = 0; i < 3; i++) await burst(['a', -50])
    await wait(3 * 60_000)
    expect(onFit.mock.calls).toEqual([[-53]])
    expect(f.usedName.value).toBe('aさん')
  })

  it.each([
    ['足りない', null, true, '(2 回。3 回以上要ります)'],
    ['電波が出ない', 'Bluetooth がオフです', true, 'Bluetooth がオフです'],
    ['持ち主を確かめられない', null, false, '持ち主を確かめられませんでした'],
  ])('★ 決められなければ理由を出し、基準は変えない (%s)', async (_n, message, verified, shown) => {
    if (!verified) m.verify.mockRejectedValue(new Error('x'))
    const f = mount()
    beacon.message.value = message
    f.start()
    await burst(['a', -50])
    await burst(['a', -50])
    await wait(3 * 60_000)
    expect(onFit).not.toHaveBeenCalled()
    expect(f.error.value).toContain(shown)
    expect(f.running.value).toBe(false)
    f.start()
    expect(f.error.value).toBeNull()
    expect(f.rounds.value).toBe(0)
  })

  it('★ PC の時計が変わったら、合わせずにやめて理由を出す', async () => {
    const f = mount()
    beacon.jump()
    expect(f.error.value).toBeNull()
    f.start()
    await burst(['a', -50])
    beacon.jump()
    await wait(4 * 60_000)
    expect(f.running.value).toBe(false)
    expect(f.error.value).toContain('時計が変わった')
    expect(onFit).not.toHaveBeenCalled()
  })

  it('★ 会社・ログインが変わったときも、合わせずにやめる', async () => {
    const f = mount()
    f.start()
    const [radio, app] = withSetup(() => usePhoneTenkoRadio())
    apps.push(app)
    radio.resetAccount()
    expect(f.running.value).toBe(false)
    expect(f.error.value).toContain('途中でやめました')
  })

  it('★ 始める前から続いていた答えは使わない (置く途中の強さが混ざるため)', async () => {
    const [, app] = withSetup(() => usePhoneTenkoRadio().hold(() => true))
    apps.push(app)
    const f = mount()
    beacon.heard([phoneAnswer('a0', -90)])
    await wait(1000)
    f.start()
    beacon.heard([phoneAnswer('a0', -50)])
    await wait(9000)
    for (let i = 0; i < 4; i++) await burst(['a', -50])
    expect(onFit.mock.calls).toEqual([[-53]])
  })

  it('★ 途中でやめたら、その後の答えでは合わせない', async () => {
    const f = mount()
    f.start()
    await burst(['a', -50])
    f.stop()
    for (let i = 0; i < 4; i++) await burst(['a', -50])
    expect(f.error.value).toBeNull()
    expect(onFit).not.toHaveBeenCalled()
  })
})
