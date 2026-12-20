import { describe, it, expect, vi } from 'vitest'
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
  PhoneCallHistory: { name: 'PhoneCallHistory', template: '<div data-testid="phone-history" />' },
  TodayPunchHistory: { name: 'TodayPunchHistory', props: ['days', 'scope', 'collapsible'], template: '<div data-testid="history" />' },
}

describe('TenkoDeskView', () => {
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
