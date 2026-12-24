// 通常点呼の「携帯で点呼」の流れ (取り決めの 15 節の状態の表。Refs ippoan/alc-app#1237)。入れ物は本物を使う。値はすべて合成値
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { withSetup } from '../helpers/with-setup'
import { passTime as wait, phoneAnswer, phoneOwner } from '../helpers/phone-tenko'
import { PHONE_GONE_MESSAGE, PHONE_OFFLINE_MESSAGE, PHONE_WAIT_MS, usePhoneTenko } from '~/composables/usePhoneTenko'
import { readReloadContext } from '~/composables/useKioskScreen'
import { usePhoneTenkoRadio } from '~/composables/usePhoneTenkoRadio'
import { usePhoneTenkoSettings } from '~/composables/usePhoneTenkoSettings'
import { savePhoneTenkoSettings, type PhoneAnswer } from '~/utils/phone-tenko'
import { clearVeinLines, snapshotVeinLines } from '~/utils/vein-line-log'

const beacon = vi.hoisted(() => ({ heard: (_: any[]) => {}, jump: () => {} }))
mockNuxtImport('usePhoneTenkoBeacon', () => (_active: () => boolean, heard: (a: any[]) => void, jump: () => void) => {
  Object.assign(beacon, { heard, jump })
  return { on: ref(false), message: ref(null), restart: vi.fn() }
})
const m = vi.hoisted(() => ({ verify: vi.fn() }))
vi.mock('~/utils/phone-tenko', async o => ({ ...(await o() as object), verifyPhoneAnswers: m.verify }))

const DESK = -55
const ON = -50
const FAR = -80
let registered: string
/** 検算の応答の状態。届いた 1 バイト (`phoneAnswer`) とは別の値にしておく。undefined = 古いサーバー */
let opened: number | undefined
const ready = ref(true)
const onPick = vi.fn()
const apps: { unmount: () => void }[] = []
function mount() {
  const [res, app] = withSetup(() => usePhoneTenko(DESK, () => ready.value, onPick))
  apps.push(app)
  return res
}
type Tenko = ReturnType<typeof mount>
async function hear(mac: string, rssi: number, extra: Partial<PhoneAnswer> = {}) {
  beacon.heard([phoneAnswer(mac, rssi, extra)])
  await wait(0)
}
/** 1 秒おきに続けて答える */
async function hearFor(mac: string, levels: number[]) {
  for (const rssi of levels) {
    await hear(mac, rssi)
    await wait(1000)
  }
}
const names = (t: Tenko) => t.people.value.map(p => p.name)
const press = async (t: Tenko, mac = 'a') => {
  t.choose(phoneOwner(mac))
  await wait(0)
}
const picked = () => onPick.mock.calls.map(c => c[0].employee_id)
function holdReplies() {
  const replies: ((v: unknown) => void)[] = []
  m.verify.mockImplementation(() => new Promise((r) => { replies.push(r) }))
  return replies
}
const lines = () => snapshotVeinLines().split('\n').filter(l => l.includes('PHONE-TENKO')).map(l => l.replace(/^.*PHONE-TENKO /, ''))

beforeEach(() => {
  vi.useFakeTimers({ now: 1_800_000_000_000 })
  localStorage.clear()
  savePhoneTenkoSettings({ enabled: true, deskMin: DESK })
  usePhoneTenkoSettings()
  const [, app] = withSetup(() => usePhoneTenkoRadio().hold(() => true))
  apps.push(app)
  ready.value = true
  registered = 'abcA'
  opened = 0x80 | 90
  onPick.mockReset()
  m.verify.mockReset().mockImplementation(async (answers: PhoneAnswer[]) => new Map(answers
    .filter(x => registered.includes(x.mac[0]!)).map(x => [x.mac, { ...phoneOwner(x.mac), status: opened }])))
  clearVeinLines()
})
afterEach(async () => {
  for (const app of apps.splice(0).reverse()) app.unmount()
  await nextTick()
  vi.useRealTimers()
})

describe('待機: 置いて出た名前', () => {
  it('★ 机の上の人の名前だけを出す。離れた人の名前は、画面の値にもログにも出さない', async () => {
    const t = mount()
    await hear('a1', ON)
    await hear('b1', FAR)
    expect(names(t)).toEqual(['aさん'])
    expect(JSON.stringify([t.people.value, t.chosen.value, t.notice.value, snapshotVeinLines()])).not.toMatch(/bさん|id-b|h-b/)
  })

  it('★ 押したら検算し直して、待たずに進む', async () => {
    const t = mount()
    await hear('a1', ON)
    await wait(30_000)
    await press(t)
    expect(m.verify.mock.calls.map(c => c[0].map((x: PhoneAnswer) => x.mac))).toEqual([['a1'], ['a1']])
    expect(onPick.mock.calls).toEqual([[{ ...phoneOwner('a'), status: opened }]])
    expect(t.phase.value).toBe('idle')
  })

  it('★ 余裕で名前が出ているだけの人 (最後の答えが基準の少し下) を押すと、進まずに待ちに入る。置き直せば進む', async () => {
    const t = mount()
    await hear('a1', ON)
    await wait(10_000)
    await hear('a2', -57)
    expect(names(t)).toEqual(['aさん'])
    const calls = m.verify.mock.calls.length
    await press(t)
    expect(t.phase.value).toBe('waiting')
    expect(m.verify).toHaveBeenCalledTimes(calls)
    // 余裕の中の強さが続いても進まない
    await wait(1000)
    await hearFor('a2', [-57, -57, -57, -57])
    expect(picked()).toEqual([])
    await hearFor('a3', [ON, ON, ON])
    expect(picked()).toEqual(['id-a'])
  })

  it('★ 検算の返事を待つ間に弱くなったら進まず、待ちに入る', async () => {
    const t = mount()
    await hear('a1', ON)
    await wait(5000)
    const replies = holdReplies()
    await press(t)
    await hear('a1', -57)
    expect(names(t)).toEqual(['aさん'])
    replies[0]!(new Map([['a1', phoneOwner('a')]]))
    await wait(0)
    expect(picked()).toEqual([])
    expect(t.phase.value).toBe('waiting')
    expect(lines().at(-1)).toMatch(/^result=weak from=desk .*rssi=-50/)
    t.back()
    expect(t.phase.value).toBe('idle')
  })

  it('★ 画面を開いた時点で、前からためてあった名前が出ている', async () => {
    await hear('a1', ON)
    await wait(10_000)
    expect(names(mount())).toEqual(['aさん'])
    expect(lines()).toEqual(['first_name_s=0.0'])
  })

  it('★ 名前が出た後に登録が消された人では進めない。名前を消し、置き直すように伝える', async () => {
    const t = mount()
    await hear('a1', ON)
    registered = 'b'
    await press(t)
    expect(picked()).toEqual([])
    expect(names(t)).toEqual([])
    expect(t.notice.value).toBe(PHONE_GONE_MESSAGE)
  })

  it('★ 検算の返事が別の人なら進めない', async () => {
    const t = mount()
    await hear('a1', ON)
    m.verify.mockResolvedValue(new Map([['a1', phoneOwner('b')]]))
    await press(t)
    expect(picked()).toEqual([])
  })

  it('★ 通信できなければ進まず、名前は残す。もう一度押せば進む', async () => {
    const t = mount()
    await hear('a1', ON)
    m.verify.mockRejectedValueOnce(new Error('x'))
    await press(t)
    expect(t.notice.value).toContain(PHONE_OFFLINE_MESSAGE)
    await press(t)
    expect(t.notice.value).toBeNull()
    expect(picked()).toEqual(['id-a'])
  })
})

describe('一覧: 「探す」', () => {
  it('★ 押したときだけ、近くの人を強さに関係なく全員出す。通信はしない。開いている間も増える', async () => {
    const t = mount()
    await hear('a1', ON)
    await hear('b1', FAR)
    const calls = m.verify.mock.calls.length
    t.openList()
    expect(names(t)).toEqual(['aさん', 'bさん'])
    expect(m.verify).toHaveBeenCalledTimes(calls)
    await hear('c1', FAR)
    expect(names(t)).toEqual(['aさん', 'bさん', 'cさん'])
    t.cancel()
    expect(names(t)).toEqual(['aさん'])
  })

  it('★ 机の上の人を選んだら、待たずに進む', async () => {
    const t = mount()
    await hear('a1', ON)
    t.openList()
    t.openList()
    await press(t)
    expect(picked()).toEqual(['id-a'])
  })

  it('★ 1 分触らなければ閉じる', async () => {
    const t = mount()
    t.openList()
    await wait(59_000)
    expect(t.phase.value).toBe('list')
    await wait(1000)
    expect(t.phase.value).toBe('idle')
  })
})

describe('待ち: 机に置くのを待つ', () => {
  async function waiting(mac = 'a') {
    const t = mount()
    await hear(`${mac}1`, FAR)
    await wait(5000)
    t.openList()
    await press(t, mac)
    expect(t.phase.value).toBe('waiting')
    return t
  }

  it('★ 3 秒の間の標本 3 つの中央値が基準以上になったら、自動で進む', async () => {
    const t = await waiting()
    await hearFor('a2', [ON, ON])
    expect(picked()).toEqual([])
    await hearFor('a2', [ON])
    expect(picked()).toEqual(['id-a'])
    expect(t.phase.value).toBe('idle')
  })

  it('★ そばを通っただけ (1〜2 標本・強弱が混ざる・間の空いた標本) では進まない', async () => {
    const t = await waiting()
    await hearFor('a2', [FAR, ON, FAR, ON, FAR])
    await hear('a2', ON)
    await wait(4000)
    await hear('a2', ON)
    await wait(4000)
    await hear('a3', ON)
    expect(picked()).toEqual([])
    expect(t.phase.value).toBe('waiting')
  })

  it('★ 標本は携帯ごとに数える (2 台の 2 つずつを合わせて 3 つにしない)。ほかの人の強い電波でも進まない', async () => {
    const t = await waiting()
    for (let i = 0; i < 6; i++) {
      if (i < 2) {
        await hear('a2', ON)
        await hear('A2', ON)
      }
      await hear('b2', -30)
      await wait(1000)
    }
    expect(picked()).toEqual([])
    expect(t.phase.value).toBe('waiting')
  })

  it('★ 選ぶ前の強い標本は数えない', async () => {
    const t = mount()
    await hearFor('a1', [ON, ON, ON])
    await hear('a2', FAR)
    t.openList()
    await press(t)
    expect(t.phase.value).toBe('waiting')
    await wait(1000)
    await hear('a2', ON)
    expect(picked()).toEqual([])
  })

  it('★ 標本の中央値が基準以上でも、いちばん新しい答えが安定して強くなければ、まだ進まない', async () => {
    const t = await waiting()
    await hearFor('a2', [ON, ON])
    await hearFor('a3', [FAR, ON])
    expect(t.phase.value).toBe('waiting')
    expect(picked()).toEqual([])
  })

  it('★ 35 秒でだめなら、確かめられなかったと伝えて戻る。残り秒を出す', async () => {
    const t = await waiting()
    expect(t.secondsLeft.value).toBe(35)
    await wait(10_000)
    expect(t.secondsLeft.value).toBe(25)
    await wait(PHONE_WAIT_MS - 10_000)
    expect(t.phase.value).toBe('idle')
    expect(t.notice.value).toBe(PHONE_GONE_MESSAGE)
    await hearFor('a2', [ON, ON, ON])
    expect(picked()).toEqual([])
  })

  it('★ 進む直前にも検算し直す (待つ間に登録が消された人では進めない)', async () => {
    const t = await waiting()
    await hearFor('a2', [ON, ON])
    registered = 'b'
    await hear('a2', ON)
    expect(picked()).toEqual([])
    expect(t.notice.value).toBe(PHONE_GONE_MESSAGE)
  })

  it('★ 選び直すと一覧に戻る', async () => {
    const t = await waiting()
    t.back()
    expect(t.phase.value).toBe('list')
    await hearFor('a2', [ON, ON, ON])
    expect(picked()).toEqual([])
  })
})

describe('確認: まぎらわしい人が居るとき', () => {
  it('★ 机の上に 2 人以上なら名前を 1 回確かめる。選び直すと最初の画面に戻る', async () => {
    const t = mount()
    await hear('a1', ON)
    await hear('b1', ON)
    await press(t, 'b')
    expect(t.phase.value).toBe('confirm')
    expect(t.chosen.value?.name).toBe('bさん')
    t.back()
    expect(t.phase.value).toBe('idle')
    await press(t, 'a')
    void t.start()
    await wait(0)
    expect(picked()).toEqual(['id-a'])
  })

  it('★ 机の上が 1 人なら、離れた人が居ても確かめない', async () => {
    const t = mount()
    await hear('a1', ON)
    await wait(10_000)
    await hear('b1', FAR)
    await press(t)
    expect(picked()).toEqual(['id-a'])
  })

  it('★ 確かめている間に携帯が弱くなったら、待ちに入る。30 秒触らなければ戻る', async () => {
    const t = mount()
    await hear('b1', ON)
    await hear('a1', ON)
    await press(t, 'b')
    await hear('b2', FAR)
    await wait(1000)
    expect(t.phase.value).toBe('waiting')
    t.cancel()
    await hear('b3', ON)
    await press(t, 'b')
    await hear('b4', -57)
    void t.start()
    await wait(0)
    expect(t.phase.value).toBe('waiting')
    t.cancel()
    await hear('b5', ON)
    await hear('a5', ON)
    await press(t, 'b')
    await wait(29_000)
    expect(t.phase.value).toBe('confirm')
    await wait(1000)
    expect(t.phase.value).toBe('idle')
    expect(t.notice.value).toBeNull()
    expect(picked()).toEqual([])
  })
})

describe('やめる', () => {
  const stops: [string, (t: Tenko) => void][] = [
    ['手入力・カードの照会が始まった', t => t.cancel()],
    ['別の方法で決まった', () => { ready.value = false }],
    ['PC の時計が変わった', () => beacon.jump()],
    ['画面を離れた', () => { apps.pop()!.unmount() }],
  ]
  it.each(stops)('★ 確かめている間に「%s」なら、遅れて届いた返事では進まない', async (_n, stop) => {
    const t = mount()
    await hear('a1', ON)
    const replies = holdReplies()
    await press(t)
    expect(t.phase.value).toBe('checking')
    // 確かめている間の二度押しは受けない
    await press(t)
    expect(replies).toHaveLength(1)
    stop(t)
    replies[0]!(new Map([['a1', phoneOwner('a')]]))
    await wait(1000)
    expect(picked()).toEqual([])
    expect(t.phase.value).toBe('idle')
  })

  it.each(stops)('★ 待っている間に「%s」なら、その後に机に置かれても進まない', async (_n, stop) => {
    const t = mount()
    await hear('a1', FAR)
    t.openList()
    await press(t)
    stop(t)
    await hearFor('a2', [ON, ON, ON, ON])
    expect(picked()).toEqual([])
    expect(t.phase.value).toBe('idle')
  })
})

it('★ 自動の読み直しを止めるのは、触っている間だけ (置きっぱなしの名前では止めない)', async () => {
  const t = mount()
  await hear('a1', ON)
  expect(names(t)).toEqual(['aさん'])
  expect(readReloadContext().blocked).toBe(0)
  t.openList()
  expect(readReloadContext().blocked).toBe(1)
  t.cancel()
  expect(readReloadContext().blocked).toBe(0)
})

describe('診断ログ', () => {
  it('★ 押すごと・待つごと・画面を開くごとに 1 行。人・携帯が分かるものは書かない', async () => {
    const t = mount()
    await wait(5000)
    await hear('a1', FAR)
    await wait(4000)
    await hear('a1', ON)
    await wait(6000)
    m.verify.mockRejectedValueOnce(new Error('x'))
    await press(t)
    opened = 40
    await hear('a2', -51)
    await wait(2000)
    await press(t)
    opened = 0x80 | 90
    await hear('b1', FAR)
    await wait(1000)
    t.openList()
    await press(t, 'b')
    await wait(PHONE_WAIT_MS)
    t.openList()
    await press(t, 'b')
    await hearFor('b2', [-48, -48, -48])
    void t.start()
    await wait(0)
    t.openList()
    await hear('b3', FAR)
    await wait(1000)
    await press(t, 'b')
    await hear('b3', -75)
    t.cancel()
    apps.pop()!.unmount()
    await wait(41_000)
    mount()
    apps.pop()!.unmount()
    expect(lines()).toEqual([
      'first_name_s=9.0',
      'result=offline from=desk name_s=4.0 age_s=6.0 rssi=-50 screen=on battery=90',
      'result=ok from=desk name_s=4.0 age_s=2.0 rssi=-51 screen=off battery=40',
      'wait=timeout wait_s=35.0 max_rssi=-',
      'wait=ok wait_s=2.0 max_rssi=-48',
      'result=ok from=find name_s=- age_s=0.0 rssi=-48 screen=on battery=90',
      'wait=closed wait_s=0.0 max_rssi=-75',
      'first_name_s=-',
    ])
  })

  it('★ 状態は検算の応答の値だけを書く。応答に無い・検算し直して通らなかったら「-」(届いた 1 バイトは書かない)', async () => {
    const t = mount()
    const state = () => lines().at(-1)!.replace(/ from=.* screen=/, ' screen=')
    await hear('a1', ON)
    await press(t)
    expect(state()).toBe('result=ok screen=on battery=90')
    opened = undefined
    await hear('a2', ON)
    await press(t)
    expect(state()).toBe('result=ok screen=- battery=-')
    opened = 0x80 | 90
    await hear('a3', ON)
    registered = ''
    await press(t)
    expect(state()).toBe('result=gone screen=- battery=-')
  })
})
