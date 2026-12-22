// 「携帯で点呼」の入れ物 (画面全体で 1 つ。取り決めの 15 節。Refs ippoan/alc-app#1237)。値はすべて合成値
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { withSetup } from '../helpers/with-setup'
import { usePhoneTenkoRadio } from '~/composables/usePhoneTenkoRadio'
import { usePhoneTenkoSettings } from '~/composables/usePhoneTenkoSettings'
import { savePhoneTenkoSettings, type PhoneAnswer } from '~/utils/phone-tenko'
import { clearVeinLines, snapshotVeinLines } from '~/utils/vein-line-log'

const beacon = vi.hoisted(() => ({ active: () => false, heard: (_: any[]) => {}, jump: () => {}, on: null as any, restart: vi.fn(), created: 0 }))
mockNuxtImport('usePhoneTenkoBeacon', () => (active: () => boolean, heard: (a: any[]) => void, jump: () => void) => {
  Object.assign(beacon, { active, heard, jump, on: ref(false) })
  beacon.created++
  return { on: beacon.on, message: ref(null), restart: beacon.restart }
})
const m = vi.hoisted(() => ({ verify: vi.fn() }))
vi.mock('~/utils/phone-tenko', async o => ({ ...(await o() as object), verifyPhoneAnswers: m.verify }))

const ON = -50
const FAR = -80
const wanted = ref(true)
const apps: { unmount: () => void }[] = []
function mount(listener?: Parameters<typeof usePhoneTenkoRadio>[0]) {
  const [res, app] = withSetup(() => {
    const radio = usePhoneTenkoRadio(listener)
    radio.hold(() => wanted.value)
    return radio
  })
  apps.push(app)
  return res
}
type Radio = ReturnType<typeof mount>
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms)
async function hear(mac: string, rssi: number) {
  beacon.heard([{ value: 'v', prev_value: null, status: 77, nonce: 'n', mac, count: 1, rssi, last_ms: Date.now() } satisfies PhoneAnswer])
  await wait(0)
}
/** mac の 1 字目 = 携帯 (大文字は同じ人の 2 台目)、z = 登録なし */
const personOf = (mac: string) => ({ employee_id: mac[0]!.toLowerCase(), name: `${mac[0]!.toLowerCase()}さん`, nfc_id: null, handle: `h-${mac[0]}` })
const desk = (r: Radio) => r.nearby.value.filter(p => p.onDesk).map(p => p.person.name)
const near = (r: Radio) => r.nearby.value.map(p => p.person.name)
const asked = () => m.verify.mock.calls.map(c => c[0].map((x: PhoneAnswer) => x.mac))
const lines = () => snapshotVeinLines().split('\n').filter(l => l.includes('PHONE-TENKO')).map(l => l.replace(/^.*PHONE-TENKO /, ''))

beforeEach(() => {
  vi.useFakeTimers({ now: 1_800_000_000_000 })
  localStorage.clear()
  savePhoneTenkoSettings({ enabled: true, deskMin: -55 })
  usePhoneTenkoSettings()
  wanted.value = true
  beacon.restart.mockReset()
  m.verify.mockReset().mockImplementation(async (answers: PhoneAnswer[]) => new Map(answers.filter(x => x.mac[0] !== 'z').map(x => [x.mac, personOf(x.mac)])))
  clearVeinLines()
})
afterEach(async () => {
  if (beacon.on) beacon.on.value = false
  for (const app of apps.splice(0)) app.unmount()
  await nextTick()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('入れ物は画面全体で 1 つ', () => {
  it('★ 使う画面が居る間だけ電波を出す。画面が入れ替わっても、ためた答えと名前は残る', async () => {
    const page = mount()
    const first = mount()
    expect(beacon.active()).toBe(true)
    await hear('a1', ON)
    expect(desk(first)).toEqual(['aさん'])
    // 通常点呼の部品だけが外れて、また置かれる
    apps.pop()!.unmount()
    await wait(5000)
    expect(beacon.active()).toBe(true)
    const again = mount()
    expect(desk(again)).toEqual(['aさん'])
    expect(page.nearby.value).toBe(again.nearby.value)
    expect(beacon.created).toBe(1)
    expect(m.verify).toHaveBeenCalledTimes(1)
  })

  it('★ 誰も使わなくなったら止め、答えと名前を捨てる', async () => {
    const r = mount()
    await hear('a1', ON)
    wanted.value = false
    await nextTick()
    expect(beacon.active()).toBe(false)
    expect(near(r)).toEqual([])
    expect(lines()).toContain('reset=stop dropped=1')
    const calls = m.verify.mock.calls.length
    await wait(10_000)
    expect(m.verify).toHaveBeenCalledTimes(calls)
  })

  it('★ 会社・ログインが変わったら捨てて取り直す。時計の飛びでも捨て、画面に知らせる', async () => {
    const onReset = vi.fn()
    const r = mount({ onReset })
    await hear('a1', ON)
    r.resetAccount()
    expect(near(r)).toEqual([])
    expect(beacon.restart).toHaveBeenCalledTimes(1)
    await hear('a2', ON)
    beacon.jump()
    expect(near(r)).toEqual([])
    expect(onReset.mock.calls).toEqual([['account'], ['clock']])
    // 何もためていなければ書かない
    beacon.jump()
    expect(lines()).toEqual(['reset=account dropped=1', 'reset=clock dropped=1'])
  })

  it('★ 知らせを頼んだ画面が外れたら、もう知らせない', async () => {
    const onHeard = vi.fn()
    mount()
    mount({ onHeard })
    await hear('a1', ON)
    expect(onHeard).toHaveBeenCalledTimes(1)
    apps.pop()!.unmount()
    await hear('a1', ON)
    expect(onHeard).toHaveBeenCalledTimes(1)
  })
})

describe('検算', () => {
  it('★ 強さに関係なく、答え 1 回につき 1 回だけ、まとめて確かめる', async () => {
    const r = mount()
    const at = { value: 'v', prev_value: null, status: 77, nonce: 'n', count: 1, last_ms: Date.now() }
    beacon.heard([{ ...at, mac: 'a1', rssi: ON }, { ...at, mac: 'b1', rssi: FAR }, { ...at, mac: 'z1', rssi: ON }])
    await wait(5000)
    await hear('a1', ON)
    expect(asked()).toEqual([['a1', 'b1', 'z1']])
    expect(near(r)).toEqual(['aさん', 'bさん'])
    expect(desk(r)).toEqual(['aさん'])
  })

  it('★ 確かめている間に来た答えは、続けて確かめる', async () => {
    mount()
    let reply = (_: unknown) => {}
    m.verify.mockImplementationOnce(() => new Promise((r) => { reply = r }))
    await hear('a1', ON)
    await hear('b1', ON)
    expect(asked()).toEqual([['a1']])
    reply(new Map())
    await wait(0)
    expect(asked()).toEqual([['a1'], ['b1']])
  })

  it('★ 通信に失敗したら 5 秒空けて試す。オフラインの間は答えをためたまま待つ', async () => {
    const r = mount()
    m.verify.mockRejectedValueOnce(new Error('x'))
    await hear('a1', ON)
    expect(r.offline.value).toBe(true)
    await wait(4000)
    expect(m.verify).toHaveBeenCalledTimes(1)
    await wait(1000)
    expect(r.offline.value).toBe(false)
    expect(desk(r)).toEqual(['aさん'])
    const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    await hear('b1', ON)
    await wait(10_000)
    expect(m.verify).toHaveBeenCalledTimes(2)
    expect(beacon.active()).toBe(true)
    onLine.mockReturnValue(true)
    await wait(1000)
    expect(desk(r)).toEqual(['aさん', 'bさん'])
  })

  it('★ 登録が消された人は、ためた答えからも消す', async () => {
    const r = mount()
    await hear('a1', ON)
    await hear('b1', ON)
    r.forget('a')
    await wait(3000)
    expect(near(r)).toEqual(['bさん'])
    expect(m.verify).toHaveBeenCalledTimes(2)
  })
})

describe('机の上の人', () => {
  it('★ 離れているうちに確かめておき、置いて強くなった時点で、通信なしで机の上になる', async () => {
    const r = mount()
    await hear('a1', FAR)
    await wait(4000)
    expect(desk(r)).toEqual([])
    m.verify.mockRejectedValue(new Error('通信しない'))
    await hear('a1', -55)
    expect(desk(r)).toEqual(['aさん'])
    expect(m.verify).toHaveBeenCalledTimes(1)
  })

  it('★ 答えの間隔が 30 秒でも消えず、40 秒答えが無ければ消える', async () => {
    const r = mount()
    for (let i = 0; i < 3; i++) {
      await hear(`a${i}`, ON)
      for (let s = 0; s < 30; s++) {
        await wait(1000)
        expect(desk(r)).toEqual(['aさん'])
      }
    }
    await wait(10_000)
    expect(desk(r)).toEqual(['aさん'])
    await wait(1000)
    expect(near(r)).toEqual([])
  })

  it('★ 消えるのは、基準 − 3 dB を下回ったときか、基準未満が 2 秒続いたとき', async () => {
    const r = mount()
    await hear('a1', ON)
    await wait(10_000)
    await hear('a2', -59)
    expect(desk(r)).toEqual([])
    // 弱いだけの答えでは、余裕の中でも出さない
    await wait(10_000)
    await hear('a3', -57)
    expect(desk(r)).toEqual([])
    await wait(10_000)
    await hear('a4', ON)
    await wait(10_000)
    await hear('a5', -57)
    expect(desk(r)).toEqual(['aさん'])
    await wait(1000)
    expect(desk(r)).toEqual(['aさん'])
    // 2 秒たつ前に戻れば、数え直す
    await hear('a5', -45)
    expect(desk(r)).toEqual(['aさん'])
    await wait(10_000)
    await hear('a6', -57)
    await wait(2000)
    expect(desk(r)).toEqual([])
    expect(near(r)).toEqual(['aさん'])
  })

  it('★ 2 台持ちの人は、もう 1 台が離れた所で答え続けても、机の上の 1 台で 1 分点滅しない', async () => {
    const r = mount()
    for (let s = 0; s < 60; s++) {
      // 机の 1 台は 20 秒おき、離れた 1 台は 5 秒おき (電池の残りも同じ)
      if (s % 20 === 0) await hear(`a${s}`, ON)
      if (s % 5 === 2) await hear(`A${s}`, FAR)
      await wait(1000)
      expect(desk(r)).toEqual(['aさん'])
      expect(near(r)).toEqual(['aさん'])
    }
    expect(r.nearby.value[0]!.person.handle).toBe('h-a')
    // 机の 1 台が弱くなったら、強いほうの携帯で見る
    await hear('a99', -90)
    expect(desk(r)).toEqual([])
    expect(r.nearby.value[0]!.person.handle).toBe('h-A')
  })

  it('★ 先に見つかった順のまま並べ替えない', async () => {
    const r = mount()
    await hear('a1', ON)
    await hear('b1', FAR)
    await wait(20_000)
    await hear('b2', ON)
    await wait(1000)
    await hear('a2', FAR)
    await wait(20_000)
    await hear('c1', ON)
    expect(near(r)).toEqual(['aさん', 'bさん', 'cさん'])
  })

  it('★ 設定の画面で基準を変えたら、すぐ効く。合わせていなければ誰も机の上でない', async () => {
    const r = mount()
    const { save } = usePhoneTenkoSettings()
    await hear('a1', ON)
    save({ deskMin: null })
    await wait(3000)
    expect(desk(r)).toEqual([])
    save({ deskMin: -52 })
    await wait(1000)
    expect(desk(r)).toEqual(['aさん'])
  })
})

it('★ 電波を出し始めてから最初の答えまでを 1 行。1 度も受けずに止まったら -', async () => {
  mount()
  beacon.on.value = true
  await wait(9500)
  await hear('a1', FAR)
  await hear('a1', FAR)
  beacon.on.value = false
  beacon.on.value = true
  beacon.on.value = false
  expect(lines()).toEqual(['first_answer_s=9.5', 'first_answer_s=-'])
})
