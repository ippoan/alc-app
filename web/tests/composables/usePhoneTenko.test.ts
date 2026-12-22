// 通常点呼の「携帯で点呼」のリストと進む条件 (取り決めの 9 節。Refs ippoan/alc-app#1237)。値はすべて合成値
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { withSetup } from '../helpers/with-setup'
import { PHONE_WAIT_MS, usePhoneTenko } from '~/composables/usePhoneTenko'
import { readReloadContext } from '~/composables/useKioskScreen'
import type { PhoneAnswer } from '~/utils/phone-tenko'
import { clearVeinLines, snapshotVeinLines } from '~/utils/vein-line-log'

const beacon = vi.hoisted(() => ({ heard: (_: any[]) => {}, jump: () => {} }))
mockNuxtImport('usePhoneTenkoBeacon', () => (_active: () => boolean, heard: (a: any[]) => void, jump: () => void) => {
  Object.assign(beacon, { heard, jump })
  return { on: ref(true), message: ref(null) }
})
const m = vi.hoisted(() => ({ verify: vi.fn() }))
vi.mock('~/utils/phone-tenko', async o => ({ ...(await o() as object), verifyPhoneAnswers: m.verify }))

const DESK = -55
/** サーバーに登録の在る人 (mac の頭の字 = 持ち主の携帯) */
let registered: Record<string, string>
const ready = ref(true)
const onPick = vi.fn()
let unmount: (() => void) | null
function mount() {
  const [res, app] = withSetup(() => usePhoneTenko(DESK, () => ready.value, onPick))
  unmount = () => app.unmount()
  return res
}
type Tenko = ReturnType<typeof mount>
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const hear = (mac: string, rssi: number, extra: Partial<PhoneAnswer> = {}) =>
  beacon.heard([{ value: 'v', prev_value: null, status: 0x80 | 77, nonce: 'n', mac, count: 1, rssi, last_ms: Date.now(), ...extra }])
const names = (t: Tenko) => t.people.value.map(p => `${p.name}${p.onDesk ? '' : ' (薄い)'}`)
const choose = async (t: Tenko, name: string) => {
  t.choose(t.people.value.find(p => p.name === name)! as never)
  await wait(0)
}
const picked = () => onPick.mock.calls.map(c => c[0].employee_id)
const personOf = (who: string) => ({ employee_id: `id-${who}`, name: registered[who]!, nfc_id: null })

beforeEach(() => {
  vi.useFakeTimers({ now: 1_800_000_000_000 })
  ready.value = true
  registered = { a: 'Aさん', b: 'Bさん', A: 'Aさん' }
  onPick.mockReset()
  m.verify.mockReset().mockImplementation(async (answers: PhoneAnswer[]) => new Map(answers
    .filter(x => registered[x.mac[0]!]).map(x => [x.mac, { ...personOf(x.mac[0]!), employee_id: `id-${x.mac[0]!.toLowerCase()}` }])))
  clearVeinLines()
})
afterEach(() => {
  unmount?.()
  unmount = null
  vi.useRealTimers()
})

describe('リスト', () => {
  it('★ 押すまでは検算しない。押すと、ためた答えのうち通った人だけを出す', async () => {
    const t = mount()
    hear('a1', -50)
    hear('b1', -80)
    hear('z1', -30)
    await wait(3000)
    expect(m.verify).not.toHaveBeenCalled()
    expect(t.phase.value).toBe('closed')
    t.open()
    await wait(0)
    expect(m.verify).toHaveBeenCalledTimes(1)
    expect(names(t)).toEqual(['Aさん', 'Bさん (薄い)'])
    // 確かめ済みの答えは、開いているだけでは聞き直さない
    await wait(3000)
    expect(m.verify).toHaveBeenCalledTimes(1)
  })

  it('★ 40 秒答えが無い人は消える。後から答えた人は後ろに足し、並べ替えない', async () => {
    const t = mount()
    t.open()
    await wait(0)
    expect(m.verify).not.toHaveBeenCalled()
    hear('b1', -80)
    await wait(1000)
    hear('a1', -40)
    await wait(1000)
    expect(names(t)).toEqual(['Bさん (薄い)', 'Aさん'])
    await wait(39_000)
    expect(names(t)).toEqual(['Aさん'])
    await wait(2000)
    expect(names(t)).toEqual([])
  })

  it('★ 開いている間ずっとためても、40 秒より古い答えは捨てる (押したときに、いま近くにいる人の分だけを確かめる)', async () => {
    const t = mount()
    hear('a1', -50)
    await wait(1000)
    hear('b1', -50)
    // ちょうど 40 秒前の答えは残り、それより古い答えは消える
    await wait(40_000)
    hear('b2', -50)
    t.open()
    await wait(0)
    expect(m.verify.mock.calls.map(c => c[0].map((x: PhoneAnswer) => x.mac))).toEqual([['b1', 'b2']])
    expect(names(t)).toEqual(['Bさん'])
  })

  it('★ 同じ人の 2 台は 1 行にまとめ、強いほうを見る。前の強さは残さない', async () => {
    const t = mount()
    hear('a1', -80)
    hear('A1', -50)
    t.open()
    await wait(0)
    expect(names(t)).toEqual(['Aさん'])
    // 机から離れて答え直した: 11 秒前の強さでは「机の上」にしない
    await wait(11_000)
    hear('a2', -80)
    await wait(1000)
    expect(names(t)).toEqual(['Aさん (薄い)'])
  })

  it('★ 開き直したら、確かめ直してから出す (間に登録が消された人は出ない)', async () => {
    const t = mount()
    hear('a1', -50)
    t.open()
    await wait(0)
    t.close()
    delete registered.a
    t.open()
    await wait(0)
    expect(names(t)).toEqual([])
  })
})

describe('進む条件', () => {
  it('★ 選ぶ前 10 秒以内の答えが強ければ、選んだ後に検算し直してすぐ進む', async () => {
    const t = mount()
    hear('a1', -50)
    t.open()
    await wait(0)
    await wait(8000)
    const before = m.verify.mock.calls.length
    await choose(t, 'Aさん')
    expect(m.verify).toHaveBeenCalledTimes(before + 1)
    expect(onPick.mock.calls).toEqual([[personOf('a')]])
    expect(t.phase.value).toBe('closed')
    await wait(60_000)
    expect(onPick).toHaveBeenCalledTimes(1)
  })

  it('★ 選ぶ 10 秒より前の答えでは進まない。選んだ後の強い答えで進む', async () => {
    const t = mount()
    hear('a1', -50)
    t.open()
    await wait(11_000)
    await choose(t, 'Aさん')
    await wait(5000)
    expect(t.phase.value).toBe('waiting')
    expect(t.secondsLeft.value).toBe(30)
    expect(picked()).toEqual([])
    hear('a2', -50)
    await wait(1000)
    expect(picked()).toEqual(['id-a'])
  })

  it('★ 弱い電波では進まない。待っている間に机に置かれたら進む。1 瞬だけ強くても進まない', async () => {
    const t = mount()
    hear('a1', -80)
    t.open()
    await wait(0)
    await choose(t, 'Aさん')
    await wait(2000)
    expect(picked()).toEqual([])
    for (const rssi of [-80, -80, -50]) hear('a2', rssi)
    await wait(1000)
    expect(picked()).toEqual([])
    await wait(3000)
    hear('a2', DESK)
    await wait(1000)
    expect(picked()).toEqual(['id-a'])
  })

  it('★ リストに出した後に登録が消された人では進めない', async () => {
    const t = mount()
    hear('a1', -50)
    t.open()
    await wait(0)
    delete registered.a
    await choose(t, 'Aさん')
    hear('a2', -50)
    await wait(PHONE_WAIT_MS)
    expect(picked()).toEqual([])
    expect(t.phase.value).toBe('failed')
    expect(names(t)).toEqual([])
  })

  it('★ 選ぶ前に始まっていた検算の返事では進まず、選んだ後にもう一度確かめる', async () => {
    const replies: ((v: unknown) => void)[] = []
    const t = mount()
    hear('a1', -50)
    t.open()
    await wait(0)
    m.verify.mockImplementation(() => new Promise((r) => { replies.push(r) }))
    hear('a2', -50)
    await wait(1000)
    await choose(t, 'Aさん')
    expect(replies).toHaveLength(1)
    const ok = new Map([['a1', personOf('a')], ['a2', personOf('a')]])
    replies[0]!(ok)
    await wait(0)
    expect(picked()).toEqual([])
    expect(replies).toHaveLength(2)
    // 確かめ直したら、もう登録が無い
    replies[1]!(new Map())
    await wait(0)
    expect(picked()).toEqual([])
  })

  it('★ ほかの人の携帯が机の上に在っても、選んだ人では進まない', async () => {
    const t = mount()
    hear('a1', -80)
    hear('b1', -40)
    t.open()
    await wait(0)
    await choose(t, 'Aさん')
    for (let i = 0; i < 20; i++) {
      hear(`b${i}`, -40)
      await wait(1000)
    }
    expect(picked()).toEqual([])
  })

  it('★ 机の上に 2 人以上のときだけ、名前を 1 回確かめる', async () => {
    const t = mount()
    hear('a1', -50)
    hear('b1', -50)
    t.open()
    await wait(0)
    await choose(t, 'Bさん')
    expect(t.phase.value).toBe('confirm')
    expect(t.chosen.value?.name).toBe('Bさん')
    expect(picked()).toEqual([])
    t.back()
    expect(t.phase.value).toBe('list')
    await choose(t, 'Aさん')
    t.wait()
    await wait(0)
    expect(picked()).toEqual(['id-a'])
  })

  it('★ 35 秒でだめなら「もう一度」。やり直すと数え直す', async () => {
    const t = mount()
    hear('a1', -80)
    t.open()
    await wait(0)
    await choose(t, 'Aさん')
    await wait(PHONE_WAIT_MS - 1000)
    expect(t.phase.value).toBe('waiting')
    await wait(1000)
    expect(t.phase.value).toBe('failed')
    hear('a2', -50)
    await wait(1000)
    expect(picked()).toEqual([])
    t.wait()
    await wait(0)
    expect(picked()).toEqual(['id-a'])
  })

  it('★ 通信できない間は進まず、そう伝える。戻ったら進む', async () => {
    const t = mount()
    m.verify.mockRejectedValueOnce(new Error('x'))
    hear('a1', -50)
    t.open()
    await wait(0)
    expect(t.offline.value).toBe(true)
    await wait(1000)
    expect(t.offline.value).toBe(false)
    m.verify.mockRejectedValueOnce(new Error('x'))
    await choose(t, 'Aさん')
    expect(picked()).toEqual([])
    await wait(1000)
    expect(picked()).toEqual(['id-a'])
  })
})

describe('やめる・別の方法で決まる', () => {
  it.each([
    ['やめる', (t: Tenko) => t.close()],
    ['免許証などで先に決まる', () => { ready.value = false }],
    ['画面を離れる', () => { unmount!(); unmount = null }],
  ])('★ %s と、その後に届いた返事は捨てる', async (_n, stop) => {
    const t = mount()
    hear('a1', -50)
    t.open()
    await wait(0)
    let reply = (_: unknown) => {}
    m.verify.mockImplementation(() => new Promise((r) => { reply = r }))
    await choose(t, 'Aさん')
    stop(t)
    reply(new Map([['a1', personOf('a')]]))
    await wait(60_000)
    expect(picked()).toEqual([])
    expect(t.phase.value).toBe('closed')
    expect(names(t)).toEqual([])
  })

  it('★ 閉じて開き直した後に届いた前の返事は、名前にも進む判定にも使わない', async () => {
    const replies: ((v: unknown) => void)[] = []
    m.verify.mockImplementation(() => new Promise((r) => { replies.push(r) }))
    const t = mount()
    hear('a1', -50)
    t.open()
    t.close()
    t.open()
    // 前の返事を待たずに、確かめ直している
    expect(replies).toHaveLength(2)
    replies[0]!(new Map([['a1', personOf('a')]]))
    await wait(0)
    expect(names(t)).toEqual([])
    // 新しいほうでは、もう登録が無い
    replies[1]!(new Map())
    await wait(1000)
    expect(names(t)).toEqual([])
    expect(replies).toHaveLength(2)
  })

  it('★ PC の時計が変わったら、ためた答えを捨てて閉じる (古い答えが新しく見えないように)', async () => {
    const t = mount()
    hear('a1', -50)
    t.open()
    await wait(0)
    beacon.jump()
    expect(t.phase.value).toBe('closed')
    t.open()
    await wait(1000)
    expect(names(t)).toEqual([])
  })

  it('★ 本人確認を待っていないときは開かない。二度押しても 1 つ', async () => {
    const t = mount()
    ready.value = false
    t.open()
    expect(t.phase.value).toBe('closed')
    ready.value = true
    t.open()
    t.open()
    expect(t.phase.value).toBe('list')
  })

  it('★ 開いている間だけ自動の読み直しを止める。3 分触らなければ閉じる', async () => {
    const t = mount()
    expect(readReloadContext().blocked).toBe(0)
    t.open()
    await nextTick()
    expect(readReloadContext().blocked).toBe(1)
    await wait(3 * 60_000)
    expect(t.phase.value).toBe('closed')
    expect(readReloadContext().blocked).toBe(0)
  })
})

describe('診断ログ', () => {
  it('★ ボタン 1 回につき 1 行。人・携帯が分かるものは書かない', async () => {
    const t = mount()
    t.open()
    await wait(2000)
    hear('a1', -80, { status: 40 })
    await wait(1000)
    await choose(t, 'Aさん')
    await wait(PHONE_WAIT_MS)
    t.close()
    t.open()
    hear('a2', -50, { status: 77 })
    await wait(1000)
    await choose(t, 'Aさん')
    t.open()
    t.close()
    const lines = snapshotVeinLines().split('\n').filter(l => l.includes('PHONE-TENKO')).map(l => l.replace(/^.*PC /, ''))
    expect(lines).toEqual([
      'PHONE-TENKO result=timeout list_s=3.0 wait_s=35.0',
      'PHONE-TENKO result=ok list_s=0.0 wait_s=0.0 rssi=-50 screen=off battery=77',
      'PHONE-TENKO result=closed list_s=- wait_s=-',
    ])
  })
})
