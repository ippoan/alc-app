// 通常点呼の「携帯で点呼」: 名前を出す条件と、押して進む条件 (取り決めの 14 節。Refs ippoan/alc-app#1237)。値はすべて合成値
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { withSetup } from '../helpers/with-setup'
import { PHONE_GONE_MESSAGE, PHONE_OFFLINE_MESSAGE, usePhoneTenko } from '~/composables/usePhoneTenko'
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
const ON = -50
const FAR = -80
/** サーバーに登録の在る人 (mac の頭の字 = 携帯。大文字は同じ人の 2 台目) */
let registered: string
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
/** 携帯の答えを 1 秒分受ける */
async function hear(mac: string, rssi: number, extra: Partial<PhoneAnswer> = {}) {
  beacon.heard([{ value: 'v', prev_value: null, status: 0x80 | 77, nonce: 'n', mac, count: 1, rssi, last_ms: Date.now(), ...extra }])
  await wait(0)
}
const personOf = (mac: string) => ({ employee_id: `id-${mac[0]!.toLowerCase()}`, name: `${mac[0]!.toLowerCase()}さん`, nfc_id: null })
const names = (t: Tenko) => t.people.value.map(p => p.name)
const press = async (t: Tenko, mac = 'a') => {
  t.choose(personOf(mac))
  await wait(0)
}
const picked = () => onPick.mock.calls.map(c => c[0].employee_id)
const asked = () => m.verify.mock.calls.map(c => c[0].map((x: PhoneAnswer) => x.mac))
/** 返事を手で返す */
function holdReplies() {
  const replies: ((v: unknown) => void)[] = []
  m.verify.mockImplementation(() => new Promise((r) => { replies.push(r) }))
  return replies
}

beforeEach(() => {
  vi.useFakeTimers({ now: 1_800_000_000_000 })
  ready.value = true
  registered = 'abA'
  onPick.mockReset()
  m.verify.mockReset().mockImplementation(async (answers: PhoneAnswer[]) => new Map(answers
    .filter(x => registered.includes(x.mac[0]!)).map(x => [x.mac, personOf(x.mac)])))
  clearVeinLines()
})
afterEach(() => {
  unmount?.()
  unmount = null
  vi.useRealTimers()
})

describe('名前を出す', () => {
  it('★ 机の上の、登録の在る人だけが自動で出る。離れた人 (弱い電波) の名前は、画面の値にもログにも出さない', async () => {
    const t = mount()
    await hear('a1', ON)
    await hear('b1', FAR)
    await hear('z1', ON)
    await wait(5000)
    expect(asked()).toEqual([['a1'], ['b1'], ['z1']])
    expect(names(t)).toEqual(['aさん'])
    await press(t, 'b')
    expect(picked()).toEqual([])
    expect(JSON.stringify([t.people.value, t.chosen.value, t.notice.value, snapshotVeinLines()])).not.toMatch(/bさん|id-b/)
  })

  it('★ 同時に受けた答えは、まとめて 1 回で確かめる', async () => {
    mount()
    const at = { value: 'v', prev_value: null, status: 77, nonce: 'n', count: 1, last_ms: Date.now() }
    beacon.heard([{ ...at, mac: 'a1', rssi: ON }, { ...at, mac: 'b1', rssi: FAR }])
    await wait(3000)
    expect(asked()).toEqual([['a1', 'b1']])
  })

  it('★ 検算は答え 1 回につき 1 回だけ。置きっぱなしでも 1 秒ごとには送らない', async () => {
    const t = mount()
    for (let burst = 0; burst < 4; burst++) {
      for (let s = 0; s < 8; s++) {
        await hear(`a${burst}`, ON)
        await wait(1000)
      }
      await wait(3000)
    }
    expect(asked()).toEqual([['a0'], ['a1'], ['a2'], ['a3']])
    expect(names(t)).toEqual(['aさん'])
  })

  it('★ 答えの間隔が 30 秒でも、名前はちらつかない', async () => {
    const t = mount()
    await hear('a0', ON)
    for (let i = 1; i <= 4; i++) {
      for (let s = 0; s < 30; s++) {
        await wait(1000)
        expect(names(t)).toEqual(['aさん'])
      }
      // 次の答えの持ち主を確かめている間も消えない
      const replies = holdReplies()
      await hear(`a${i}`, ON)
      expect(names(t)).toEqual(['aさん'])
      replies[0]!(new Map([[`a${i}`, personOf('a')]]))
      await wait(0)
      expect(names(t)).toEqual(['aさん'])
    }
  })

  it('★ 40 秒答えが無ければ消える', async () => {
    const t = mount()
    await hear('a1', ON)
    await wait(40_000)
    expect(names(t)).toEqual(['aさん'])
    await wait(1000)
    expect(names(t)).toEqual([])
    expect(asked()).toEqual([['a1']])
  })

  it('★ いちばん新しい答えが基準より弱くなったら、すぐ消える。強く戻れば出る', async () => {
    const t = mount()
    await hear('a1', ON)
    await wait(10_000)
    await hear('a2', ON)
    await wait(4000)
    await hear('a2', FAR)
    expect(names(t)).toEqual([])
    await wait(4000)
    await hear('a2', DESK)
    expect(names(t)).toEqual(['aさん'])
  })

  it('★ 離れているうちに確かめておき、同じ答えの途中で机に置いて強くなった時点で、通信なしで名前が出る', async () => {
    const t = mount()
    await hear('a1', FAR)
    await wait(4000)
    expect(asked()).toEqual([['a1']])
    expect(names(t)).toEqual([])
    m.verify.mockRejectedValue(new Error('通信しない'))
    await hear('a1', ON)
    expect(names(t)).toEqual(['aさん'])
    expect(m.verify).toHaveBeenCalledTimes(1)
  })

  it('★ 机から取った後の弱い答えで、すぐ消える (前の強い答えが残っていても)', async () => {
    const t = mount()
    await hear('a1', ON)
    await wait(10_000)
    expect(names(t)).toEqual(['aさん'])
    await hear('a2', FAR)
    expect(names(t)).toEqual([])
    await press(t)
    expect(picked()).toEqual([])
    await wait(10_000)
    await hear('a3', ON)
    expect(names(t)).toEqual(['aさん'])
  })

  it.each([
    ['電池の残りが違う', 9000, { status: 40 }],
    ['同時に答えている', 0, {}],
  ])('★ 2 台持ちの人は、もう 1 台が離れた所で答えても、机の上の 1 台で決まる (%s)', async (_n, gap, extra) => {
    const t = mount()
    await hear('a1', ON)
    await hear('A1', FAR, extra)
    await wait(1000)
    await hear('a1', ON)
    await wait(gap)
    await hear('A1', FAR, extra)
    if (gap) await hear('A2', FAR, extra)
    expect(names(t)).toEqual(['aさん'])
    await press(t)
    expect(asked().at(-1)).toEqual(['a1'])
    expect(picked()).toEqual(['id-a'])
  })

  it('★ 2 台とも机の上なら、後から答えたほうで見る (先に答え始めた携帯が後まで答えていても)', async () => {
    const t = mount()
    await hear('a1', ON)
    await wait(1000)
    await hear('A1', ON)
    await wait(4000)
    await hear('a1', ON)
    await press(t)
    expect(asked()).toEqual([['a1'], ['A1'], ['a1']])
    expect(picked()).toEqual(['id-a'])
  })

  it('★ 名前の順は変えない (古い答えが捨てられても、押す直前に入れ替わらない)', async () => {
    const t = mount()
    await hear('a1', ON)
    await wait(1000)
    await hear('b1', ON)
    await wait(20_000)
    await hear('a2', ON)
    await wait(20_000)
    await hear('b2', ON)
    expect(names(t)).toEqual(['aさん', 'bさん'])
  })

  it('★ 通信できない間はそう伝え、間を空けてもう一度確かめる', async () => {
    const t = mount()
    m.verify.mockRejectedValueOnce(new Error('x'))
    await hear('a1', ON)
    expect(t.offline.value).toBe(true)
    await wait(4000)
    expect(m.verify).toHaveBeenCalledTimes(1)
    await wait(1000)
    expect(names(t)).toEqual(['aさん'])
    expect(t.offline.value).toBe(false)
  })

  it('★ 本人確認を待っていない段では検算しない。戻ったらすぐ出す', async () => {
    ready.value = false
    const t = mount()
    await hear('a1', ON)
    await wait(3000)
    expect(m.verify).not.toHaveBeenCalled()
    ready.value = true
    await wait(0)
    expect(names(t)).toEqual(['aさん'])
  })

  it('★ PC の時計が変わったら、ためた答えを捨てて名前を消す', async () => {
    const t = mount()
    await hear('a1', ON)
    beacon.jump()
    expect(names(t)).toEqual([])
  })
})

describe('押して進む', () => {
  it('★ 押したら検算し直して、待たずに進む (30 秒前の答えでも)', async () => {
    const t = mount()
    await hear('a1', ON)
    await wait(30_000)
    await press(t)
    expect(asked()).toEqual([['a1'], ['a1']])
    expect(onPick.mock.calls).toEqual([[personOf('a')]])
    expect(t.phase.value).toBe('names')
  })

  it('★ 名前が出た後に登録が消された人では進めない。名前を消し、置き直すように伝える', async () => {
    const t = mount()
    await hear('a1', ON)
    await wait(5000)
    await hear('a2', ON)
    registered = 'b'
    await press(t)
    expect(picked()).toEqual([])
    expect(names(t)).toEqual([])
    expect(t.notice.value).toBe(PHONE_GONE_MESSAGE)
    await wait(5000)
    expect(names(t)).toEqual([])
  })

  it('★ 登録が消された人の名前だけを消し、ほかの人の名前は残す', async () => {
    const t = mount()
    await hear('a1', ON)
    await hear('b1', ON)
    registered = 'b'
    await press(t, 'a')
    void t.start()
    await wait(0)
    expect(names(t)).toEqual(['bさん'])
    expect(t.notice.value).toBe(PHONE_GONE_MESSAGE)
    expect(picked()).toEqual([])
  })

  it('★ 押す瞬間に 40 秒を過ぎた人・弱くなった人では進めない', async () => {
    const t = mount()
    await hear('a1', ON)
    vi.setSystemTime(Date.now() + 41_000)
    await press(t)
    expect(t.notice.value).toBe(PHONE_GONE_MESSAGE)
    await hear('a2', ON)
    await wait(4000)
    await hear('a2', FAR)
    await press(t)
    expect(picked()).toEqual([])
    expect(asked()).toEqual([['a1'], ['a2']])
  })

  it('★ 検算の返事が別の人なら進めない', async () => {
    const t = mount()
    await hear('a1', ON)
    m.verify.mockResolvedValue(new Map([['a1', personOf('b')]]))
    await press(t)
    expect(picked()).toEqual([])
  })

  it('★ 通信できなければ進まず、名前は残す。もう一度押せば進む', async () => {
    const t = mount()
    await hear('a1', ON)
    m.verify.mockRejectedValueOnce(new Error('x'))
    await press(t)
    expect(t.notice.value).toContain(PHONE_OFFLINE_MESSAGE)
    expect(names(t)).toEqual(['aさん'])
    await press(t)
    expect(t.notice.value).toBeNull()
    expect(picked()).toEqual(['id-a'])
  })

  it('★ 2 人以上なら名前を 1 回確かめる。1 人だけなら確かめない', async () => {
    const t = mount()
    await hear('a1', ON)
    await hear('b1', ON)
    await press(t, 'b')
    expect(t.phase.value).toBe('confirm')
    expect(t.chosen.value?.name).toBe('bさん')
    t.cancel()
    expect(t.phase.value).toBe('names')
    await press(t, 'a')
    void t.start()
    await wait(0)
    expect(picked()).toEqual(['id-a'])
  })

  it('★ 確かめている間に携帯が無くなったら進めない。30 秒触らなければ戻る', async () => {
    const t = mount()
    await hear('b1', ON)
    await wait(30_000)
    await hear('a1', ON)
    await press(t, 'b')
    await wait(11_000)
    expect(t.phase.value).toBe('names')
    expect(t.notice.value).toBe(PHONE_GONE_MESSAGE)
    await hear('b2', ON)
    await press(t, 'b')
    vi.setSystemTime(Date.now() + 41_000)
    void t.start()
    await wait(0)
    expect(t.notice.value).toBe(PHONE_GONE_MESSAGE)
    await hear('a3', ON)
    await hear('b3', ON)
    await press(t, 'b')
    await wait(29_000)
    expect(t.phase.value).toBe('confirm')
    await wait(1000)
    expect(t.phase.value).toBe('names')
    expect(t.notice.value).toBeNull()
    expect(picked()).toEqual([])
  })

  it.each([
    ['やめる (手入力・カードの照会が始まった)', (t: Tenko) => t.cancel()],
    ['別の方法で決まる', () => { ready.value = false }],
    ['PC の時計が変わる', () => beacon.jump()],
    ['画面を離れる', () => { unmount!(); unmount = null }],
  ])('★ 押した後に %s と、遅れて届いた返事では進まない', async (_n, stop) => {
    const t = mount()
    await hear('a1', ON)
    const replies = holdReplies()
    await press(t)
    expect(t.phase.value).toBe('checking')
    // 確かめている間の二度押しは受けない
    await press(t)
    expect(replies).toHaveLength(1)
    stop(t)
    replies[0]!(new Map([['a1', personOf('a')]]))
    await wait(1000)
    expect(picked()).toEqual([])
    expect(t.phase.value).toBe('names')
  })
})

it('★ 自動の読み直しを止めるのは、押した後だけ (置きっぱなしの名前では止めない)', async () => {
  const t = mount()
  await hear('a1', ON)
  await nextTick()
  expect(names(t)).toEqual(['aさん'])
  expect(readReloadContext().blocked).toBe(0)
  const replies = holdReplies()
  await press(t)
  expect(readReloadContext().blocked).toBe(1)
  replies[0]!(new Map([['a1', personOf('a')]]))
  await wait(0)
  expect(readReloadContext().blocked).toBe(0)
})

describe('診断ログ', () => {
  const lines = () => snapshotVeinLines().split('\n').filter(l => l.includes('PHONE-TENKO')).map(l => l.replace(/^.*PHONE-TENKO /, ''))
  it('★ 最初の答えまでの秒を画面を開くごとに 1 行、押したとき 1 行。人・携帯が分かるものは書かない', async () => {
    const t = mount()
    await wait(9500)
    await hear('a1', FAR)
    await wait(4000)
    await hear('a1', ON, { status: 0x80 | 77 })
    await wait(6000)
    m.verify.mockRejectedValueOnce(new Error('x'))
    await press(t)
    await hear('a2', -51, { status: 40 })
    await wait(2000)
    await press(t)
    registered = ''
    await press(t)
    await press(t)
    unmount!()
    unmount = null
    mount()
    unmount!()
    unmount = null
    expect(lines()).toEqual([
      'first_answer_s=9.5',
      'result=offline name_s=4.0 age_s=6.0 rssi=-50 screen=on battery=77',
      'result=ok name_s=4.0 age_s=2.0 rssi=-51 screen=off battery=40',
      'result=gone name_s=4.0 age_s=2.0 rssi=-51 screen=off battery=40',
      'first_answer_s=-',
    ])
  })
})
