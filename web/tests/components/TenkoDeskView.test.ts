import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import TenkoDeskView from '~/components/TenkoDeskView.vue'

// 点呼受付: IT点呼 の画面の着信の一覧に遠隔点呼の部屋も渡し、遠隔の行は埋め込んだ遠隔点呼の画面へ回す。
// 片方の busy を相手の blocked に渡す (中身は各画面のテスト)
const rooms = ref<string[]>(['it-session-1', 'session-2', 'screen-x'])
mockNuxtImport('useActiveRooms', () => () => ({ activeRooms: rooms }))

const requestCall = vi.fn()
/** requestCall が呼ばれた時点の遠隔点呼の画面の blocked (席の busy が下りてから渡しているか) */
const blockedAtCall: unknown[] = []
const stubs = {
  TenkoRemoteAdminView: {
    name: 'TenkoRemoteAdminView',
    props: ['blocked', 'embedded'],
    emits: ['busy'],
    setup(props: { blocked?: boolean }, { expose }: { expose: (o: object) => void }) {
      expose({ requestCall: (...args: unknown[]) => { blockedAtCall.push(props.blocked); requestCall(...args) } })
    },
    template: '<div data-testid="remote" />',
  },
  TenkoItAdminView: { name: 'TenkoItAdminView', props: ['blocked', 'remoteRooms'], emits: ['busy', 'remoteCall'], template: '<div data-testid="it" />' },
  PhoneCallReception: { name: 'PhoneCallReception', props: ['blocked'], emits: ['busy'], template: '<div data-testid="phone" />' },
  RemoteInstructionCard: { name: 'RemoteInstructionCard', template: '<div data-testid="instruction-card" />' },
  PhoneCallHistory: { name: 'PhoneCallHistory', props: ['scrollClass'], template: '<div data-testid="phone-history" />' },
  TodayPunchHistory: { name: 'TodayPunchHistory', props: ['days', 'scope', 'collapsible', 'scrollClass'], template: '<div data-testid="history" />' },
}

const SIZE_KEY = 'tenko-desk-text-size'
/** 今の見た目 (並びのクラスと、選ばれているボタン) */
function look(w: Awaited<ReturnType<typeof mountSuspended>>) {
  return {
    grid: w.find('[data-testid="desk-histories"]').classes(),
    phone: w.find('[data-testid="phone-history"]').classes(),
    punch: w.find('[data-testid="history"]').classes(),
    phoneScroll: w.findComponent({ name: 'PhoneCallHistory' }).props('scrollClass').split(' '),
    punchScroll: w.findComponent({ name: 'TodayPunchHistory' }).props('scrollClass').split(' '),
    pressed: w.findAll('button[aria-pressed="true"]').map(b => b.text()),
  }
}
const STANDARD_GRID = ['mt-4', 'mx-auto', 'max-w-4xl', 'xl:max-w-7xl', 'grid', 'grid-cols-1', 'xl:grid-cols-5', 'gap-4', '[&>[data-collapsed=true]]:self-start']
const STANDARD_CARD = ['xl:flex', 'xl:flex-col', 'xl:overflow-y-auto', 'xl:max-h-[calc(100vh-4rem)]']

describe('TenkoDeskView', () => {
  beforeEach(() => localStorage.clear())

  it.each([
    ['何も選んでいない', null],
    ['知らない値が入っている', 'huge'],
  ])('★ 文字の大きさ: %s PC では標準 (2 つの枠の高さの上限は同じ。縦に積む幅の表の高さは今までと同じ)', async (_, saved) => {
    if (saved) localStorage.setItem(SIZE_KEY, saved)
    const w = await mountSuspended(TenkoDeskView, { global: { stubs } })
    const l = look(w)
    expect(l.pressed).toEqual(['標準'])
    expect([...l.grid].sort()).toEqual([...STANDARD_GRID].sort())
    expect(l.phone).toEqual(['min-w-0', ...STANDARD_CARD, 'xl:col-span-3'])
    expect(l.punch).toEqual(['min-w-0', ...STANDARD_CARD, 'xl:col-span-2'])
    expect(l.phoneScroll).toEqual(['max-h-96', 'xl:max-h-none', 'xl:min-h-32'])
    expect(l.punchScroll).toEqual(['max-h-[calc(100vh-10rem)]', 'xl:max-h-none', 'xl:min-h-32'])
    w.unmount()
  })

  it('★ 文字の大きさ: 選ぶと倍率が付き、この PC に覚え、開き直しても効く。標準に戻せる', async () => {
    for (const [key, label, zoom] of [['large', '大', '1.2'], ['xlarge', '特大', '1.4']] as const) {
      const w = await mountSuspended(TenkoDeskView, { global: { stubs } })
      await w.find(`[data-testid="desk-text-size-${key}"]`).trigger('click')
      const chosen = look(w)
      expect(chosen.pressed).toEqual([label])
      expect(chosen.grid).toContain(`[zoom:${zoom}]`)
      // 画面の高さから決まる高さは倍率で割る。並ぶ幅では 2 つの枠の上限が同じで、表の上限は外す
      expect(chosen.punchScroll).toContain(`max-h-[calc((100vh-10rem)/${zoom})]`)
      for (const card of [chosen.phone, chosen.punch]) expect(card).toContain(`2xl:max-h-[calc((100vh-4rem)/${zoom})]`)
      for (const scroll of [chosen.phoneScroll, chosen.punchScroll]) expect(scroll).toContain('2xl:max-h-none')
      // 横に並べる境目は 1536px だけ (1280px のクラスは残さない)
      expect(chosen.grid).toContain('2xl:grid-cols-5')
      expect([...chosen.grid, ...chosen.phone, ...chosen.punch, ...chosen.phoneScroll, ...chosen.punchScroll].filter(c => c.startsWith('xl:'))).toEqual([])
      expect(localStorage.getItem(SIZE_KEY)).toBe(key)
      w.unmount()

      const reopened = await mountSuspended(TenkoDeskView, { global: { stubs } })
      expect(look(reopened)).toEqual(chosen)
      await reopened.find('[data-testid="desk-text-size-standard"]').trigger('click')
      expect(look(reopened).pressed).toEqual(['標準'])
      expect([...look(reopened).grid].sort()).toEqual([...STANDARD_GRID].sort())
      expect(localStorage.getItem(SIZE_KEY)).toBe('standard')
      reopened.unmount()
    }
  })

  it('遠隔点呼の指示事項の登録の枠を出す (Refs ippoan/alc-app#1317)', async () => {
    const w = await mountSuspended(TenkoDeskView, { global: { stubs } })
    expect(w.find('[data-testid="instruction-card"]').exists()).toBe(true)
    w.unmount()
  })

  it('★ 昨日・今日の点呼履歴を運行者の通常点呼と同じ部品で、席の鍵・最小化できる形で出す', async () => {
    const w = await mountSuspended(TenkoDeskView, { global: { stubs } })
    const history = w.findComponent({ name: 'TodayPunchHistory' })
    expect(history.props('days')).toBe(2)
    expect(history.props('scope')).toBe('manager-device')
    expect(history.props('collapsible')).not.toBe(false)
    w.unmount()
  })

  it('★ IT点呼 の画面に遠隔の部屋を渡し、遠隔の行の「通話する」は埋め込んだ遠隔点呼へ回す', async () => {
    const w = await mountSuspended(TenkoDeskView, { global: { stubs } })
    const remote = w.findComponent({ name: 'TenkoRemoteAdminView' })
    const it_ = w.findComponent({ name: 'TenkoItAdminView' })
    expect(remote.props('embedded')).not.toBe(false)
    // 画面共有と IT の部屋は渡さない (IT は IT点呼 の画面が自分で引く)
    expect(it_.props('remoteRooms')).toEqual(['session-2'])
    it_.vm.$emit('remoteCall', 'session-2')
    await w.vm.$nextTick()
    expect(requestCall).toHaveBeenCalledWith('session-2', undefined)
    w.unmount()
  })

  it('★ 席の確認を閉じた直後の遠隔の「通話する」は、席の busy が下りてから渡す (生体で確かめた人も渡す)', async () => {
    requestCall.mockClear()
    blockedAtCall.length = 0
    const w = await mountSuspended(TenkoDeskView, { global: { stubs } })
    const remote = w.findComponent({ name: 'TenkoRemoteAdminView' })
    const it_ = w.findComponent({ name: 'TenkoItAdminView' })
    it_.vm.$emit('busy', true)
    await w.vm.$nextTick()
    expect(remote.props('blocked')).toBe(true)
    // 席の確認を閉じた (busy が下りる) のと同じ tick で遠隔へ渡す
    const emp = { id: 'emp-1', name: '運行 太郎', role: ['manager'] }
    it_.vm.$emit('busy', false)
    it_.vm.$emit('remoteCall', 'session-2', emp)
    expect(requestCall).not.toHaveBeenCalled()
    await w.vm.$nextTick()
    expect(requestCall).toHaveBeenCalledWith('session-2', emp)
    expect(blockedAtCall).toEqual([false])
    w.unmount()
  })

  it('★ 携帯への電話も同じ決まり: 電話中は点呼の 2 つを、点呼中は電話を blocked にする', async () => {
    const w = await mountSuspended(TenkoDeskView, { global: { stubs } })
    const phone = w.findComponent({ name: 'PhoneCallReception' })
    const remote = w.findComponent({ name: 'TenkoRemoteAdminView' })
    const it_ = w.findComponent({ name: 'TenkoItAdminView' })
    phone.vm.$emit('busy', true)
    await w.vm.$nextTick()
    expect([remote.props('blocked'), it_.props('blocked')]).toEqual([true, true])
    phone.vm.$emit('busy', false)
    for (const tenko of [remote, it_]) {
      tenko.vm.$emit('busy', true)
      await w.vm.$nextTick()
      expect(phone.props('blocked')).toBe(true)
      tenko.vm.$emit('busy', false)
      await w.vm.$nextTick()
      expect(phone.props('blocked')).toBe(false)
    }
    w.unmount()
  })

  it('★ 片方が busy の間は相手を blocked にする', async () => {
    const w = await mountSuspended(TenkoDeskView, { global: { stubs } })
    const remote = w.findComponent({ name: 'TenkoRemoteAdminView' })
    const it_ = w.findComponent({ name: 'TenkoItAdminView' })
    expect(remote.props('blocked')).toBe(false)
    expect(it_.props('blocked')).toBe(false)
    remote.vm.$emit('busy', true)
    await w.vm.$nextTick()
    expect(it_.props('blocked')).toBe(true)
    remote.vm.$emit('busy', false)
    it_.vm.$emit('busy', true)
    await w.vm.$nextTick()
    expect(it_.props('blocked')).toBe(false)
    expect(remote.props('blocked')).toBe(true)
    w.unmount()
  })
})
