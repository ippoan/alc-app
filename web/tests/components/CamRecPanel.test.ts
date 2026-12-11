// カメラのタイルの「録画を見る」: 開く → 日の一覧 → 一番新しい日の時間 → 時を押す・時刻で再生 → ライブに戻る
import { describe, it, expect, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { shallowRef, nextTick } from 'vue'
import { withSetup } from '../helpers/with-setup'
import CamRecPanel from '~/components/CamRecPanel.vue'
import { useCamRec } from '~/composables/useCamRec'

class FakeChannel {
  readyState = 'open'
  send = vi.fn()
  listeners: Record<string, Array<(ev: any) => void>> = {}
  addEventListener(type: string, fn: (ev: any) => void) {
    (this.listeners[type] ??= []).push(fn)
  }

  removeEventListener(type: string, fn: (ev: any) => void) {
    this.listeners[type] = (this.listeners[type] ?? []).filter(f => f !== fn)
  }

  emit(data: unknown) {
    for (const fn of [...(this.listeners.message ?? [])]) fn({ data: JSON.stringify(data) })
  }
}

async function mount() {
  const ch = new FakeChannel()
  const [rec] = withSetup(() => useCamRec(shallowRef<any>(ch)))
  ch.emit({ type: 'rec', event: 'caps', channel: 3 })
  const w = await mountSuspended(CamRecPanel, { props: { rec } })
  const sent = () => ch.send.mock.calls.map(c => JSON.parse(c[0] as string))
  return { w, ch, sent }
}

describe('CamRecPanel', () => {
  it('開くと日を読み、一番新しい日の時間を出す。時を押すとその時の頭から再生', async () => {
    const { w, ch, sent } = await mount()
    expect(w.find('[data-testid="cam-rec-toggle"]').text()).toBe('録画を見る (CH3)')
    await w.find('[data-testid="cam-rec-toggle"]').trigger('click')
    expect(sent()).toEqual([{ type: 'rec', action: 'days' }])
    expect(w.text()).toContain('録画のある日を読んでいます')

    ch.emit({ type: 'rec', event: 'days', days: ['2026-12-10', '2026-12-09'] })
    await nextTick()
    await nextTick()
    expect(sent().at(-1)).toEqual({ type: 'rec', action: 'day', date: '2026-12-10' })
    expect(w.text()).toContain('時間ごとの録画を読んでいます')
    ch.emit({ type: 'rec', event: 'day', date: '2026-12-10', hours: Array.from({ length: 24 }, (_, h) => h === 12) })
    await nextTick()
    expect(w.find('[data-testid="cam-rec-hour-12"]').attributes('disabled')).toBeUndefined()
    expect(w.find('[data-testid="cam-rec-hour-11"]').attributes('disabled')).toBeDefined()

    await w.find('[data-testid="cam-rec-hour-12"]').trigger('click')
    expect(sent().at(-1)).toEqual({ type: 'rec', action: 'play', from: '2026-12-10T12:00:00' })
    ch.emit({ type: 'rec', event: 'state', state: 'playing', from: '2026-12-10 12:00:00' })
    await nextTick()
    expect(w.find('[data-testid="cam-rec-pos"]').text()).toBe('録画を再生中 2026-12-10 12:00:00')

    await w.find('[data-testid="cam-rec-live"]').trigger('click')
    expect(sent().at(-1)).toEqual({ type: 'rec', action: 'live' })
    ch.emit({ type: 'rec', event: 'state', state: 'live' })
    await nextTick()
    expect(w.find('[data-testid="cam-rec-live"]').exists()).toBe(false)

    // 閉じて開き直しても日は読み直さない
    await w.find('[data-testid="cam-rec-toggle"]').trigger('click')
    expect(w.find('[data-testid="cam-rec-body"]').exists()).toBe(false)
    const n = sent().length
    await w.find('[data-testid="cam-rec-toggle"]').trigger('click')
    expect(sent().length).toBe(n)
  })

  it('日を選び直す・時刻を入れて再生・録画が無い・終わりの理由', async () => {
    const { w, ch, sent } = await mount()
    await w.find('[data-testid="cam-rec-toggle"]').trigger('click')
    ch.emit({ type: 'rec', event: 'days', days: ['2026-12-10', '2026-12-09'] })
    await nextTick()
    ch.emit({ type: 'rec', event: 'day', date: '2026-12-10', hours: [] })
    await nextTick()
    await w.find('[data-testid="cam-rec-day"]').setValue('2026-12-09')
    expect(sent().at(-1)).toEqual({ type: 'rec', action: 'day', date: '2026-12-09' })
    ch.emit({ type: 'rec', event: 'day', date: '2026-12-09', hours: [] })
    await nextTick()

    expect(w.find('[data-testid="cam-rec-play"]').attributes('disabled')).toBeDefined()
    await w.find('[data-testid="cam-rec-play"]').trigger('click')
    expect(sent().some(m => m.action === 'play')).toBe(false)
    await w.find('[data-testid="cam-rec-time"]').setValue('08:30:15')
    await w.find('[data-testid="cam-rec-play"]').trigger('click')
    expect(sent().at(-1)).toEqual({ type: 'rec', action: 'play', from: '2026-12-09T08:30:15' })

    ch.emit({ type: 'rec', event: 'state', state: 'live', message: '録画の終わりまで再生しました' })
    await nextTick()
    expect(w.find('[data-testid="cam-rec-message"]').text()).toBe('録画の終わりまで再生しました')

    ch.emit({ type: 'rec', event: 'days', days: [] })
    await nextTick()
    expect(w.find('[data-testid="cam-rec-no-days"]').exists()).toBe(true)
  })
})
