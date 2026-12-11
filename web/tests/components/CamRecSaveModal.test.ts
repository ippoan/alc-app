// 録画を MP4 で保存する範囲を選ぶ窓: シークバー 2 本・±10 秒 / ±1 分・再生位置で印・ここを見る・長さの上限
import { describe, it, expect, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { shallowRef, nextTick } from 'vue'
import { withSetup } from '../helpers/with-setup'
import CamRecSaveModal from '~/components/CamRecSaveModal.vue'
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

async function mount(start: number, hours: unknown = Array.from({ length: 24 }, (_, h) => h < 12)) {
  const ch = new FakeChannel()
  const [rec] = withSetup(() => useCamRec(shallowRef<any>(ch)))
  rec.loadDay('2026-12-11')
  ch.emit({ type: 'rec', event: 'day', date: '2026-12-11', hours })
  const w = await mountSuspended(CamRecSaveModal, { props: { rec, start } })
  const sent = () => ch.send.mock.calls.map(c => JSON.parse(c[0] as string))
  const text = (id: string) => w.find(`[data-testid="cam-rec-save-${id}"]`).text()
  const click = (id: string) => w.find(`[data-testid="cam-rec-save-${id}"]`).trigger('click')
  return { w, ch, sent, text, click }
}

/** テストの DOM は range の値を 100 で切るので、値は直接与える */
async function slide(w: Awaited<ReturnType<typeof mount>>['w'], which: 'from' | 'to', value: number) {
  const el = w.find(`[data-testid="cam-rec-save-${which}"]`)
  Object.defineProperty(el.element, 'value', { value: String(value), writable: true, configurable: true })
  await el.trigger('input')
}

describe('CamRecSaveModal', () => {
  it('開始から 5 分で開き、シークバーと ±10 秒 / ±1 分で動かして保存する', async () => {
    const { w, sent, text, click } = await mount(8 * 3600)
    expect(w.find('[data-testid="cam-rec-save-from"]').attributes('style')).toContain('linear-gradient')
    expect([text('from-time'), text('to-time'), text('length')]).toEqual(['08:00:00', '08:05:00', '長さ 5 分 0 秒'])

    await slide(w, 'from', 8 * 3600 + 30)
    await slide(w, 'to', 9 * 3600 + 30 * 60)
    expect([text('from-time'), text('to-time'), text('length')]).toEqual(['08:00:30', '09:30:00', '長さ 1 時間 29 分 30 秒'])
    await click('from-step-10')
    await click('from-step60')
    await click('to-step10')
    await click('to-step-60')
    expect([text('from-time'), text('to-time')]).toEqual(['08:01:20', '09:29:10'])

    await click('ok')
    expect(sent().at(-1)).toEqual({ type: 'rec', action: 'download', from: '2026-12-11T08:01:20', to: '2026-12-11T09:29:10' })
    expect(w.emitted('close')).toHaveLength(1)
  })

  it('再生位置で印を付け、ここを見るで再生する (再生していなければ印は押せない)', async () => {
    const { w, ch, sent, text, click } = await mount(10 * 3600)
    expect(w.find('[data-testid="cam-rec-save-from-mark"]').attributes('disabled')).toBeDefined()
    expect(w.find('[data-testid="cam-rec-save-pos"]').exists()).toBe(false)
    ch.emit({ type: 'rec', event: 'state', state: 'playing', from: '2026-12-11 10:02:03' })
    await nextTick()
    expect(text('pos')).toBe('再生位置 10:02:03')
    await click('from-mark')
    ch.emit({ type: 'rec', event: 'pos', time: '2026-12-11 10:07:45' })
    await nextTick()
    await click('to-mark')
    expect([text('from-time'), text('to-time'), text('length')]).toEqual(['10:02:03', '10:07:45', '長さ 5 分 42 秒'])

    await click('to-preview')
    expect(sent().at(-1)).toEqual({ type: 'rec', action: 'play', from: '2026-12-11T10:07:45' })
    await click('from-preview')
    expect(sent().at(-1)).toEqual({ type: 'rec', action: 'play', from: '2026-12-11T10:02:03' })
    // 窓は開いたまま (映像は後ろのタイルに出る)
    expect(w.emitted('close')).toBeUndefined()
  })

  it('終了が開始より前・2 時間を超えると保存できない。日の端は越えない', async () => {
    const { w, sent, text, click } = await mount(23 * 3600 + 58 * 60, 'x')
    // 時間の答えが崩れていても帯は灰色で出る
    expect(w.find('[data-testid="cam-rec-save-from"]').attributes('style')).toContain('#e5e7eb')
    expect(text('to-time')).toBe('23:59:59')
    await click('to-step60')
    expect(text('to-time')).toBe('23:59:59')

    await slide(w, 'to', 23 * 3600)
    expect(text('length')).toBe('終了は開始より後にしてください')
    expect(w.find('[data-testid="cam-rec-save-ok"]').attributes('disabled')).toBeDefined()
    await click('ok')
    expect(sent().some(m => m.action === 'download')).toBe(false)

    await slide(w, 'from', 0)
    await click('from-step-60')
    expect(text('from-time')).toBe('00:00:00')
    expect(text('length')).toBe('1 回に保存できるのは 2 時間までです')
    await slide(w, 'from', 21 * 3600)
    expect(text('length')).toBe('長さ 2 時間 0 分 0 秒')
  })

  it('やめる・✕・外側を押すと閉じる (中身を押しても閉じない)', async () => {
    const { w, click } = await mount(0)
    await click('cancel')
    await click('close')
    await w.find('h3').trigger('click')
    expect(w.emitted('close')).toHaveLength(2)
    await w.find('[data-testid="cam-rec-save"]').trigger('click')
    expect(w.emitted('close')).toHaveLength(3)
  })
})
