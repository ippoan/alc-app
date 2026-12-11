// 拠点のカメラ (IDIS の録画機のチャンネル) の録画をタイルの映像のまま再生する。メッセージの形は alc-cam の docs/host-protocol.md
import { describe, it, expect, vi, afterEach } from 'vitest'
import { shallowRef } from 'vue'
import { withSetup } from '../helpers/with-setup'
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

  emit(type: string, data?: unknown) {
    const raw = typeof data === 'string' || data instanceof ArrayBuffer || data instanceof Blob ? data : JSON.stringify(data)
    for (const fn of [...(this.listeners[type] ?? [])]) fn({ data: raw })
  }
}

function setup(initial: FakeChannel | null = new FakeChannel()) {
  const channel = shallowRef<any>(initial)
  const [rec, app] = withSetup(() => useCamRec(channel))
  return { channel, rec, app, ch: initial! }
}

const sent = (ch: FakeChannel) => ch.send.mock.calls.map(c => JSON.parse(c[0] as string))

describe('useCamRec', () => {
  it('caps が来るまで null。CH 番号が読めなければ 0', () => {
    const { rec, ch } = setup()
    expect(rec.caps.value).toBeNull()
    ch.emit('message', { type: 'rec', event: 'caps', channel: 3 })
    expect(rec.caps.value).toEqual({ channel: 3, source: 'nvr', unavailable: '' })
    ch.emit('message', { type: 'rec', event: 'caps' })
    expect(rec.caps.value).toEqual({ channel: 0, source: 'nvr', unavailable: '' })
    ch.emit('message', { type: 'rec', event: 'caps', source: 'sd' })
    expect(rec.caps.value).toEqual({ channel: 0, source: 'sd', unavailable: '' })
    ch.emit('message', { type: 'rec', event: 'caps', source: 'sd', unavailable: 'HTTP 404' })
    expect(rec.caps.value?.unavailable).toBe('HTTP 404')
  })

  it('rec 以外・読めない・知らない event は無視する', () => {
    const { rec, ch } = setup()
    ch.emit('message', 'not json')
    ch.emit('message', 'null')
    ch.emit('message', { type: 'update', event: 'caps', channel: 1 })
    ch.emit('message', { type: 'rec', event: 'unknown' })
    expect([rec.caps.value, rec.days.value, rec.message.value]).toEqual([null, null, ''])
  })

  it('日の一覧と時間を頼み、答えで埋める', () => {
    const { rec, ch } = setup()
    rec.loadDays()
    expect(rec.loading.value).toBe('days')
    ch.emit('message', { type: 'rec', event: 'days', days: ['2026-12-10', 3, '2026-12-09'] })
    expect([rec.loading.value, rec.days.value]).toEqual(['', ['2026-12-10', '2026-12-09']])
    ch.emit('message', { type: 'rec', event: 'days', days: 'x' })
    expect(rec.days.value).toEqual([])

    rec.loadDay('2026-12-10')
    expect([rec.loading.value, rec.day.value, rec.hours.value]).toEqual(['day', '2026-12-10', null])
    const hours = Array.from({ length: 24 }, (_, h) => h === 12)
    ch.emit('message', { type: 'rec', event: 'day', date: '2026-12-10', hours })
    expect(rec.hours.value).toEqual(hours)
    expect(rec.loading.value).toBe('')
    // 形の崩れた答え: date が無ければ今の日のまま・hours が配列でなければ空
    ch.emit('message', { type: 'rec', event: 'day', hours: 'x' })
    expect([rec.day.value, rec.hours.value]).toEqual(['2026-12-10', []])
    expect(sent(ch)).toEqual([{ type: 'rec', action: 'days' }, { type: 'rec', action: 'day', date: '2026-12-10' }])
  })

  it('再生を頼んでから最初の位置が来るまで読み込み中 (buffering)', () => {
    const { rec, ch } = setup()
    expect(rec.buffering.value).toBe(false)
    rec.play('2026-12-10T12:00:00')
    expect(rec.buffering.value).toBe(true)
    ch.emit('message', { type: 'rec', event: 'state', state: 'playing', from: '2026-12-10 12:00:00' })
    expect(rec.buffering.value).toBe(true)
    ch.emit('message', { type: 'rec', event: 'pos', time: '2026-12-10 12:00:01' })
    expect(rec.buffering.value).toBe(false)
    // 終わり・閉じたチャネルでも解く
    ch.emit('message', { type: 'rec', event: 'state', state: 'playing' })
    expect(rec.buffering.value).toBe(true)
    ch.emit('message', { type: 'rec', event: 'state', state: 'live', message: '失敗' })
    expect(rec.buffering.value).toBe(false)
    ch.readyState = 'closing'
    rec.play('2026-12-10T12:00:00')
    expect(rec.buffering.value).toBe(false)
  })

  it('再生・位置・ライブに戻る・終わりの理由', () => {
    const { rec, ch } = setup()
    rec.play('2026-12-10T12:00:00')
    expect(sent(ch).at(-1)).toEqual({ type: 'rec', action: 'play', from: '2026-12-10T12:00:00' })
    // 再生の前の位置は捨てる
    ch.emit('message', { type: 'rec', event: 'pos', time: '2026-12-10 11:00:00' })
    expect(rec.pos.value).toBe('')
    ch.emit('message', { type: 'rec', event: 'state', state: 'playing', from: '2026-12-10 12:00:00' })
    expect([rec.playing.value, rec.pos.value]).toEqual([true, '2026-12-10 12:00:00'])
    // SD の読み込み中の知らせ (文言が無ければ空)。映像の位置が来たら消す
    ch.emit('message', { type: 'rec', event: 'note' })
    expect(rec.message.value).toBe('')
    ch.emit('message', { type: 'rec', event: 'note', message: 'カメラの SD から録画を読み込んでいます…' })
    expect(rec.message.value).toBe('カメラの SD から録画を読み込んでいます…')
    ch.emit('message', { type: 'rec', event: 'pos', time: '2026-12-10 12:00:01' })
    ch.emit('message', { type: 'rec', event: 'pos' })
    expect(rec.pos.value).toBe('2026-12-10 12:00:01')
    expect(rec.message.value).toBe('')
    ch.emit('message', { type: 'rec', event: 'state', state: 'playing' })
    expect(rec.pos.value).toBe('')

    rec.live()
    expect(sent(ch).at(-1)).toEqual({ type: 'rec', action: 'live' })
    ch.emit('message', { type: 'rec', event: 'state', state: 'live', message: '録画の終わりまで再生しました' })
    expect([rec.playing.value, rec.pos.value, rec.message.value]).toEqual([false, '', '録画の終わりまで再生しました'])
  })

  it('失敗の文言 (無ければ決まった文言)。読み込み中も解く', () => {
    const { rec, ch } = setup()
    rec.loadDays()
    ch.emit('message', { type: 'rec', event: 'error', message: 'NVR に繋がりません' })
    expect([rec.loading.value, rec.message.value]).toEqual(['', 'NVR に繋がりません'])
    ch.emit('message', { type: 'rec', event: 'error' })
    expect(rec.message.value).toBe('失敗しました')
    // 次に頼むと文言を消す
    rec.loadDays()
    expect(rec.message.value).toBe('')
  })

  it('チャネルが開いていなければ送らない (読み込み中にもしない)', () => {
    const { rec, ch } = setup()
    ch.readyState = 'closing'
    rec.loadDays()
    rec.loadDay('2026-12-10')
    rec.play('2026-12-10T12:00')
    rec.live()
    expect(ch.send).not.toHaveBeenCalled()
    expect([rec.loading.value, rec.day.value]).toEqual(['', ''])
    const { rec: r2 } = setup(null)
    r2.loadDays()
    expect(r2.loading.value).toBe('')
  })

  it('チャネルが閉じた・付け替わったら全部消す。外したら聞かない', () => {
    const { rec, ch, channel, app } = setup()
    ch.emit('message', { type: 'rec', event: 'caps', channel: 2 })
    ch.emit('message', { type: 'rec', event: 'state', state: 'playing', from: 'x' })
    ch.emit('close')
    expect([rec.caps.value, rec.playing.value]).toEqual([null, false])

    ch.emit('message', { type: 'rec', event: 'caps', channel: 2 })
    const next = new FakeChannel()
    channel.value = next
    expect(rec.caps.value).toBeNull()
    ch.emit('message', { type: 'rec', event: 'caps', channel: 5 })
    expect(rec.caps.value).toBeNull()
    next.emit('message', { type: 'rec', event: 'caps', channel: 4 })
    expect(rec.caps.value).toEqual({ channel: 4, source: 'nvr', unavailable: '' })

    app.unmount()
    next.emit('message', { type: 'rec', event: 'caps', channel: 7 })
    expect(rec.caps.value).toEqual({ channel: 4, source: 'nvr', unavailable: '' })
  })

  describe('MP4 の取り出し', () => {
    afterEach(() => {
      vi.restoreAllMocks()
      vi.useRealTimers()
    })

    function stubSave() {
      vi.useFakeTimers()
      const createObjectURL = vi.fn(() => 'blob:x')
      const revokeObjectURL = vi.fn()
      Object.assign(URL, { createObjectURL, revokeObjectURL })
      const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
      return { createObjectURL, revokeObjectURL, click }
    }

    it('頼む → 読んでいる途中 → 中身 (ArrayBuffer と Blob) を受け取り → 保存する', async () => {
      const { rec, ch } = setup()
      const save = stubSave()
      rec.download('2026-12-10T12:00:00', '2026-12-10T12:05:00')
      expect(sent(ch).at(-1)).toEqual({ type: 'rec', action: 'download', from: '2026-12-10T12:00:00', to: '2026-12-10T12:05:00' })
      expect(rec.dl.value).toEqual({ state: 'fetching', time: '2026-12-10 12:00:00', frames: 0 })
      // 送っていない間のバイナリは捨てる
      ch.emit('message', new Uint8Array([9]).buffer)
      ch.emit('message', { type: 'rec', event: 'dl', state: 'fetching', from: '2026-12-10 12:00:00' })
      expect(rec.dl.value).toEqual({ state: 'fetching', time: '2026-12-10 12:00:00', frames: 0 })
      ch.emit('message', { type: 'rec', event: 'dl', state: 'fetching', time: '2026-12-10 12:01:00', frames: 300 })
      expect(rec.dl.value).toEqual({ state: 'fetching', time: '2026-12-10 12:01:00', frames: 300 })

      ch.emit('message', { type: 'rec', event: 'dl', state: 'sending', name: 'CH1_a.mp4', size: 5, frames: 1500 })
      ch.emit('message', new Uint8Array([1, 2, 3]).buffer)
      ch.emit('message', new Blob([new Uint8Array([4, 5])]))
      await vi.waitFor(() => expect(rec.dl.value?.received).toBe(5))
      expect(rec.dl.value).toMatchObject({ state: 'sending', name: 'CH1_a.mp4', size: 5 })

      ch.emit('message', { type: 'rec', event: 'dl', state: 'done' })
      expect(rec.dl.value?.state).toBe('done')
      expect(save.createObjectURL).toHaveBeenCalledTimes(1)
      const blob = save.createObjectURL.mock.calls[0]![0] as unknown as Blob
      expect([blob.size, blob.type]).toEqual([5, 'video/mp4'])
      expect(save.click).toHaveBeenCalledTimes(1)
      vi.advanceTimersByTime(60_000)
      expect(save.revokeObjectURL).toHaveBeenCalledWith('blob:x')
      // 終わった後の done はもう保存しない
      ch.emit('message', { type: 'rec', event: 'dl', state: 'done' })
      expect(save.createObjectURL).toHaveBeenCalledTimes(1)
    })

    it('名前が無ければ recording.mp4。失敗・取り消し (文言が無ければ決まった文言)', () => {
      const { rec, ch } = setup()
      stubSave()
      const names: string[] = []
      vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { names.push(this.download) })
      ch.emit('message', { type: 'rec', event: 'dl', state: 'sending' })
      ch.emit('message', { type: 'rec', event: 'dl', state: 'done' })
      expect(names).toEqual(['recording.mp4'])

      rec.cancelDownload()
      expect(sent(ch).at(-1)).toEqual({ type: 'rec', action: 'download_cancel' })
      ch.emit('message', { type: 'rec', event: 'dl', state: 'error', message: '取り消しました' })
      expect(rec.dl.value).toEqual({ state: 'error', message: '取り消しました' })
      ch.emit('message', { type: 'rec', event: 'dl', state: 'error' })
      expect(rec.dl.value?.message).toBe('失敗しました')
      ch.emit('message', { type: 'rec', event: 'dl', state: 'zzz' })
      expect(rec.dl.value?.state).toBe('error')
    })

    it('チャネルが開いていなければ頼まない。閉じたら消す', () => {
      const { rec, ch } = setup()
      ch.readyState = 'closing'
      rec.download('2026-12-10T12:00', '2026-12-10T12:05')
      expect([ch.send.mock.calls.length, rec.dl.value]).toEqual([0, null])
      ch.readyState = 'open'
      rec.download('2026-12-10T12:00', '2026-12-10T12:05')
      ch.emit('close')
      expect(rec.dl.value).toBeNull()
    })
  })
})
