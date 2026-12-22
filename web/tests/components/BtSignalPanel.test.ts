import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import BtSignalPanel from '~/components/BtSignalPanel.vue'

const s = { running: ref(false), error: ref<string | null>(null), rows: ref<unknown[]>([]), place: ref(''), start: vi.fn(), stop: vi.fn(), address: () => '' }
mockNuxtImport('useBtSignal', () => (address: () => string) => {
  s.address = address
  return s
})
const id = (name: string) => `[data-testid="bt-signal${name}"]`
const row = (n: number, over: object) => ({ id: n, at: Date.UTC(2030, 0, 1, 0, 0, n), place: '', kind: 'received', reachable: true, strength: null, screenOn: null, message: null, absent: false, ...over })

beforeEach(() => {
  vi.clearAllMocks()
  s.running.value = false
  s.error.value = null
  s.rows.value = []
  s.place.value = ''
})

describe('BtSignalPanel', () => {
  it('★ ログインに使わない目安だと書き、測りはじめる・止めるを切り替える', async () => {
    const w = await mountSuspended(BtSignalPanel, { props: { address: 'AA:BB:CC:00:11:22', deskMin: null } })
    expect(s.address()).toBe('AA:BB:CC:00:11:22')
    expect(w.text()).toContain('目安です。ログインには使っていません')
    expect(w.find(id('-toggle')).text()).toBe('測りはじめる')
    await w.find(id('-toggle')).trigger('click')
    expect(s.start).toHaveBeenCalledTimes(1)
    s.running.value = true
    s.error.value = '読めません'
    await w.vm.$nextTick()
    expect(w.find(id('-waiting')).exists()).toBe(true)
    expect(w.find(id('-error')).text()).toBe('読めません')
    expect(w.find(id('-toggle')).text()).toBe('止める')
    await w.find(id('-toggle')).trigger('click')
    expect(s.stop).toHaveBeenCalledTimes(1)
    await w.find(id('-place')).setValue('机')
    expect(s.place.value).toBe('机')
    w.unmount()
  })

  it('★ いまの強さを大きく出し、結果の分け方を履歴の 1 行ずつに出す', async () => {
    s.rows.value = [
      row(6, { place: '机', screenOn: true, strength: { median: -61.5, min: -71, max: -50, count: 4 } }),
      row(5, { screenOn: false, strength: { median: -60, min: -60, max: -60, count: 1 } }),
      row(4, { strength: { median: -60, min: -60, max: -60, count: 1 } }),
      row(3, { kind: 'silent' }),
      row(2, { kind: 'unreachable', reachable: false }),
      row(1, { kind: 'error', reachable: null, message: 'Bluetooth がオフです' }),
    ]
    const w = await mountSuspended(BtSignalPanel, { props: { address: 'x', deskMin: -55 } })
    // 基準を合わせた後は、ログインに使っていると書く
    expect(w.text()).not.toContain('目安です')
    expect(w.text()).toContain('-55 dBm 以上のときを「机の上」と見て、ログインに使っています')
    expect(w.find(id('-latest')).text()).toContain('-61.5 dBm')
    const cells = w.findAll(id('-row')).map(r => r.findAll('td').map(c => c.text()))
    expect(cells).toEqual([
      ['9:00:06', '机', '-61.5', '-71〜-50', '4', 'あり', 'オン', '受けられた'],
      ['9:00:05', '', '-60', '-60〜-60', '1', 'あり', 'オフ', '受けられた'],
      ['9:00:04', '', '-60', '-60〜-60', '1', 'あり', '—', '受けられた'],
      ['9:00:03', '', '-', '-', '0', 'あり', '—', '応答したが電波を受けられない (アプリが古いか、携帯の許可が無い)'],
      ['9:00:02', '', '-', '-', '0', 'なし', '—', '呼び出しに応答なし'],
      ['9:00:01', '', '-', '-', '0', '-', '—', '確かめられませんでした: Bluetooth がオフです'],
    ])
    s.rows.value = s.rows.value.slice(4)
    await w.vm.$nextTick()
    expect(w.find(id('-latest')).text()).toBe('呼び出しに応答なし')
    w.unmount()
  })
})
