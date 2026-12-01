// 管理者の画面「拠点カメラの録画」の自動切り出しの一覧 (Refs ippoan/alc-cam#2)。
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import CamClipEvents from '~/components/CamClipEvents.vue'
import type { CamClipsCamera, CamClipsEvent } from '~/utils/cam-clips'
import { clipSrc } from '~/utils/cam-clips'
import { jstTodayDate } from '~/utils/jst'
import { resetDeviceNames } from '~/composables/useDeviceNames'
import { FETCH_TIMEOUT_MESSAGE_WRITE } from '~/utils/fetch-timeout'

const api = vi.hoisted(() => ({
  listCamClipsCameras: vi.fn(),
  listCamClipsCamerasForTenko: vi.fn(),
  listCamClipsEvents: vi.fn(),
  fetchCamClip: vi.fn(),
  runCamClipsAuto: vi.fn(),
  listDeviceLabels: vi.fn(),
  listCamHostKeys: vi.fn(),
}))
vi.mock('~/utils/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/utils/api')>()),
  ...api,
}))

const cam = (id: string, name: string): CamClipsCamera => ({
  id, name, vpc_binding: null, rec_username: null, has_password: false,
  recording: false, lan_ip: null, rtsp_port: 554, rtsp_path: null, device_ids: [], rec_scanned_until: null,
})
const ev = (over: Partial<CamClipsEvent>): CamClipsEvent => ({
  source_table: 'hub_measurements', source_id: 's', kind: 'alcohol',
  occurred_at: '2026-10-23T09:05:00.000+09:00', device_id: 'dev-1', is_dev: false, clip: null, ...over,
})
const EVENTS: CamClipsEvent[] = [
  ev({ source_id: 's1' }),
  ev({ source_id: 's2', kind: 'blood_pressure', is_dev: true, clip: { clip_id: 'k1', key: 'clips/t/c/a.mp4', status: 'failed', error: 'カメラに届きません' } }),
  ev({ source_id: 's3', kind: 'vein_enroll', source_table: 'vein_enroll_events', clip: { clip_id: 'k2', key: 'clips/t/c/b.mp4', status: 'ready', error: null } }),
  ev({ source_id: 's4', kind: 'timecard', clip: { clip_id: 'k3', key: 'clips/t/c/c.mp4', status: 'ready', error: null } }),
]
const t = (id: string) => `[data-testid="cam-clips-events-${id}"]`

async function mountIt(cameras = [cam('c1', '正門')], props: { seat?: boolean } = {}) {
  api.listCamClipsCameras.mockResolvedValue({ can_edit_destination: false, cameras })
  api.listCamClipsCamerasForTenko.mockResolvedValue({ cameras: cameras.map(({ id, name, device_ids }) => ({ id, name, device_ids })) })
  const w = await mountSuspended(CamClipEvents, { props })
  await flushPromises()
  return w
}

beforeEach(() => {
  vi.clearAllMocks()
  resetDeviceNames()
  api.listCamClipsEvents.mockResolvedValue(EVENTS)
  api.listDeviceLabels.mockResolvedValue({ devices: [{ device_id: 'dev-1', label: '旧ハブ' }] })
  api.listCamHostKeys.mockResolvedValue({ keys: [], names: [{ device_id: 'alarm:dev1', label: '事務所の機体', revoked: false }] })
})

describe('CamClipEvents', () => {
  describe('seat (運行管理者の画面。管理者ログインの無い席は席の鍵)', () => {
    const created: string[] = []
    const revoked: string[] = []
    beforeEach(() => {
      created.length = 0
      revoked.length = 0
      let n = 0
      api.fetchCamClip.mockImplementation(async () => {
        const url = `blob:clip-${++n}`
        created.push(url)
        return url
      })
      vi.spyOn(URL, 'revokeObjectURL').mockImplementation((u: string) => { revoked.push(u) })
    })

    it('「今すぐ切り出す」を出さず、カメラとイベントは運行管理者席の口で取る', async () => {
      const w = await mountIt([cam('c1', '正門')], { seat: true })
      expect(w.find(t('run')).exists()).toBe(false)
      expect(api.listCamClipsCameras).not.toHaveBeenCalled()
      expect(api.listCamClipsCamerasForTenko).toHaveBeenCalled()
      expect(api.listCamClipsEvents).toHaveBeenCalledWith('c1', jstTodayDate(), 'manager-device')
      expect(w.findAll(t('row'))).toHaveLength(EVENTS.length)
    })

    it('再生は 1 本を取り切ってから blob の URL で出し、閉じると URL を捨てる', async () => {
      let resolve!: (u: string) => void
      api.fetchCamClip.mockImplementationOnce(() => new Promise<string>((r) => { resolve = r }))
      const w = await mountIt([cam('c1', '正門')], { seat: true })
      await w.findAll(t('play'))[0]!.trigger('click')
      expect(api.fetchCamClip).toHaveBeenCalledWith('clips/t/c/b.mp4')
      expect(w.find(t('play-loading')).text()).toBe('録画を読み込んでいます…')
      expect(w.find(t('video')).exists()).toBe(false)
      resolve('blob:first')
      await flushPromises()
      expect(w.find(t('play-loading')).exists()).toBe(false)
      expect(w.find(t('video')).attributes('src')).toBe('blob:first')
      await w.find(t('modal-close')).trigger('click')
      expect(revoked).toEqual(['blob:first'])
      expect(w.find(t('modal')).exists()).toBe(false)
    })

    it('取り終える前に閉じた・別の行を押したら、遅れて届いた URL は使わずに捨てる', async () => {
      const pending: Array<(u: string) => void> = []
      api.fetchCamClip.mockImplementation(() => new Promise<string>((r) => { pending.push(r) }))
      const w = await mountIt([cam('c1', '正門')], { seat: true })
      const plays = w.findAll(t('play'))
      await plays[0]!.trigger('click')
      await plays[1]!.trigger('click')
      pending[1]!('blob:second')
      await flushPromises()
      pending[0]!('blob:stale')
      await flushPromises()
      expect(w.find(t('video')).attributes('src')).toBe('blob:second')
      expect(revoked).toEqual(['blob:stale'])
      w.unmount()
      expect(revoked).toEqual(['blob:stale', 'blob:second'])
    })

    it('閉じた後に取れなかった (null) ときは何もしない', async () => {
      let resolve!: (u: string | null) => void
      api.fetchCamClip.mockImplementationOnce(() => new Promise<string | null>((r) => { resolve = r }))
      const w = await mountIt([cam('c1', '正門')], { seat: true })
      await w.findAll(t('play'))[0]!.trigger('click')
      await w.find(t('modal-close')).trigger('click')
      resolve(null)
      await flushPromises()
      expect(w.find(t('modal')).exists()).toBe(false)
      expect(revoked).toEqual([])
    })

    it('取れなければモーダルに理由を出す', async () => {
      api.fetchCamClip.mockResolvedValueOnce(null)
      const w = await mountIt([cam('c1', '正門')], { seat: true })
      await w.findAll(t('play'))[0]!.trigger('click')
      await flushPromises()
      expect(w.find(t('play-error')).text()).toBe('録画を取得できませんでした')
      expect(w.find(t('video')).exists()).toBe(false)
    })
  })

  it('カメラが 1 台なら最初から選び、今日の日付で取得する', async () => {
    const w = await mountIt()
    expect((w.find(t('camera')).element as HTMLSelectElement).value).toBe('c1')
    expect((w.find(t('date')).element as HTMLInputElement).value).toBe(jstTodayDate())
    expect(api.listCamClipsEvents).toHaveBeenCalledWith('c1', jstTodayDate(), 'admin')
  })
  it('カメラが複数なら選ぶまで取得しない', async () => {
    const w = await mountIt([cam('c1', '正門'), cam('c2', '裏門')])
    expect(api.listCamClipsEvents).not.toHaveBeenCalled()
    await w.find(t('camera')).setValue('c2')
    await flushPromises()
    expect(api.listCamClipsEvents).toHaveBeenCalledWith('c2', jstTodayDate(), 'admin')
  })
  it('時刻・種類・端末・切り出しの 3 状態を出す', async () => {
    const w = await mountIt()
    const rows = w.findAll(t('row'))
    expect(rows).toHaveLength(4)
    expect(rows[0]!.find(t('time')).text()).toBe('2026-10-23 09:05:00')
    expect(rows[0]!.find(t('kind')).text()).toBe('アルコール')
    // 2 行目の生の ID はやめてツールチップ (title) に。結び付きの無い hub は登録簿の名前 + 印
    expect(rows[0]!.find(t('device')).attributes('title')).toBe('dev-1')
    expect(rows[0]!.find(t('device-name')).text()).toBe('旧ハブ (鍵の ID 未登録)')
    expect(rows[0]!.find(t('device')).text()).not.toContain('dev-1')
    expect(rows[0]!.find(t('dev')).exists()).toBe(false)
    expect(rows[0]!.find(t('none')).text()).toBe('未切り出し')
    expect(rows[1]!.find(t('dev')).text()).toBe('開発端末')
    expect(rows[1]!.find(t('failed')).text()).toContain('失敗')
    expect(rows[1]!.find(t('failed')).text()).toContain('カメラに届きません')
    expect(rows[2]!.find(t('kind')).text()).toBe('指静脈登録')
    expect(rows[2]!.find(t('play')).text()).toBe('再生')
  })
  it('失敗に error が無ければ「失敗」だけ', async () => {
    api.listCamClipsEvents.mockResolvedValue([
      ev({ clip: { clip_id: 'k', key: 'k.mp4', status: 'failed', error: null } }),
    ])
    const w = await mountIt()
    expect(w.find(t('failed')).text()).toBe('失敗')
  })
  it('再生はモーダルに押した行の 1 本だけ出し、別の行を押すと差し替わる', async () => {
    const w = await mountIt()
    expect(w.find(t('modal')).exists()).toBe(false)
    expect(w.find(t('video')).exists()).toBe(false)
    const plays = w.findAll(t('play'))
    await plays[0]!.trigger('click')
    expect(w.find(t('modal')).exists()).toBe(true)
    expect(w.find(t('modal')).text()).toContain('2026-10-23 09:05:00 指静脈登録')
    expect(w.findAll(t('video'))).toHaveLength(1)
    expect(w.find(t('video')).attributes('src')).toBe(clipSrc('clips/t/c/b.mp4'))
    expect(w.find(t('video')).attributes('autoplay')).toBeDefined()
    await plays[1]!.trigger('click')
    expect(w.findAll(t('modal'))).toHaveLength(1)
    expect(w.findAll(t('video'))).toHaveLength(1)
    expect(w.find(t('video')).attributes('src')).toBe(clipSrc('clips/t/c/c.mp4'))
  })
  describe('モーダルの閉じ方', () => {
    async function open() {
      const w = await mountIt()
      await w.findAll(t('play'))[0]!.trigger('click')
      expect(w.find(t('video')).exists()).toBe(true)
      return w
    }
    it('閉じるボタンで video ごと消える', async () => {
      const w = await open()
      await w.find(t('modal-close')).trigger('click')
      expect(w.find(t('modal')).exists()).toBe(false)
      expect(w.find(t('video')).exists()).toBe(false)
    })
    it('背景クリックで消え、中身のクリックでは消えない', async () => {
      const w = await open()
      await w.find(t('video')).trigger('click')
      expect(w.find(t('modal')).exists()).toBe(true)
      await w.find(t('modal')).trigger('click')
      expect(w.find(t('modal')).exists()).toBe(false)
      expect(w.find(t('video')).exists()).toBe(false)
    })
    it('Esc で消え、他のキーでは消えない', async () => {
      const w = await open()
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
      await flushPromises()
      expect(w.find(t('modal')).exists()).toBe(true)
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
      await flushPromises()
      expect(w.find(t('modal')).exists()).toBe(false)
      expect(w.find(t('video')).exists()).toBe(false)
    })
    it('unmount 後の Esc は何もしない (リスナーを外している)', async () => {
      const w = await open()
      w.unmount()
      expect(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))).not.toThrow()
    })
  })
  it('日付を変えると取り直し、再生中の動画は閉じる', async () => {
    const w = await mountIt()
    await w.findAll(t('play'))[0]!.trigger('click')
    await w.find(t('date')).setValue('2026-10-22')
    await flushPromises()
    expect(api.listCamClipsEvents).toHaveBeenLastCalledWith('c1', '2026-10-22', 'admin')
    expect(w.find(t('video')).exists()).toBe(false)
  })
  it('日付を空にしたら取得しない', async () => {
    const w = await mountIt()
    api.listCamClipsEvents.mockClear()
    await w.find(t('date')).setValue('')
    await flushPromises()
    expect(api.listCamClipsEvents).not.toHaveBeenCalled()
  })
  it('0 件なら「この日のイベントはありません」', async () => {
    api.listCamClipsEvents.mockResolvedValue([])
    const w = await mountIt()
    expect(w.find(t('empty')).text()).toBe('この日のイベントはありません')
    expect(w.find(t('row')).exists()).toBe(false)
  })
  it('イベントの取得に失敗したら error の文言を出す', async () => {
    api.listCamClipsEvents.mockRejectedValue(new Error('API エラー (404): {"error":"カメラがありません"}'))
    const w = await mountIt()
    expect(w.find(t('error')).text()).toBe('カメラがありません')
    expect(w.find(t('empty')).exists()).toBe(false)
  })
  it('カメラの一覧の取得に失敗したら error の文言を出す', async () => {
    api.listCamClipsCameras.mockRejectedValue(new Error('API エラー (403): {"error":"admin だけです"}'))
    const w = await mountSuspended(CamClipEvents)
    await flushPromises()
    expect(w.find(t('error')).text()).toBe('admin だけです')
    expect(api.listCamClipsEvents).not.toHaveBeenCalled()
  })

  describe('今すぐ切り出す', () => {
    const run = (over = {}) => ({
      camera_id: 'c1', ok: true, events: 4, groups: 2, ready: 2, failed: 0, deferred: 1,
      fetched: 2, listing_failed: false, error: null, ...over,
    })
    it('カメラ未選択なら押せない', async () => {
      const w = await mountIt([cam('c1', '正門'), cam('c2', '裏門')])
      expect(w.find(t('run')).attributes('disabled')).toBeDefined()
      await w.find(t('camera')).setValue('c2')
      expect(w.find(t('run')).attributes('disabled')).toBeUndefined()
    })
    it('選択中のカメラで実行し、結果を 1 行出して一覧を取り直す', async () => {
      api.runCamClipsAuto.mockResolvedValue({ cameras: [run()] })
      const w = await mountIt()
      api.listCamClipsEvents.mockClear()
      await w.find(t('run')).trigger('click')
      await flushPromises()
      expect(api.runCamClipsAuto).toHaveBeenCalledWith('c1')
      expect(w.find(t('run-result')).text()).toBe('切り出し 2 本 / 失敗 0 / 次回へ 1')
      expect(api.listCamClipsEvents).toHaveBeenCalledWith('c1', jstTodayDate(), 'admin')
    })
    it('実行中は押せない', async () => {
      let done!: (v: unknown) => void
      api.runCamClipsAuto.mockReturnValue(new Promise((r) => { done = r }))
      const w = await mountIt()
      await w.find(t('run')).trigger('click')
      expect(w.find(t('run')).attributes('disabled')).toBeDefined()
      done({ cameras: [run()] })
      await flushPromises()
      expect(w.find(t('run')).attributes('disabled')).toBeUndefined()
    })
    it('実行に失敗したら error の文言を出す', async () => {
      api.runCamClipsAuto.mockRejectedValue(new Error('API エラー (404): {"error":"カメラがありません"}'))
      const w = await mountIt()
      await w.find(t('run')).trigger('click')
      await flushPromises()
      expect(w.find(t('error')).text()).toBe('カメラがありません')
      expect(w.find(t('run-result')).exists()).toBe(false)
    })
    it('時間切れなら裏で続いている可能性を伝える', async () => {
      api.runCamClipsAuto.mockRejectedValue(new Error(FETCH_TIMEOUT_MESSAGE_WRITE))
      const w = await mountIt()
      await w.find(t('run')).trigger('click')
      await flushPromises()
      expect(w.find(t('error')).text()).toBe('時間がかかっています。裏で続いている可能性があるので、少し後に一覧を更新してください')
    })
  })

  // 止まっていた間の日を後から取り返す (Refs ippoan/alc-cam#35)
  describe('日付を選んで切り出す', () => {
    const run = (over = {}) => ({
      camera_id: 'c1', ok: true, events: 4, groups: 2, ready: 2, failed: 0, deferred: 0,
      fetched: 2, listing_failed: false, error: null, ...over,
    })
    const yesterday = () => jstTodayDate(new Date(Date.now() - 24 * 60 * 60 * 1000))
    it('今日なら「今すぐ切り出す」のまま、date を渡さない (直近 24 時間)', async () => {
      api.runCamClipsAuto.mockResolvedValue({ cameras: [run({ deferred: 1 })] })
      const w = await mountIt()
      expect(w.find(t('run')).text()).toBe('今すぐ切り出す')
      await w.find(t('run')).trigger('click')
      await flushPromises()
      expect(api.runCamClipsAuto.mock.calls[0]).toEqual(['c1'])
      expect(w.find(t('run-result')).text()).toBe('切り出し 2 本 / 失敗 0 / 次回へ 1')
    })
    it('昨日を選ぶと「この日を切り出す」になり、その日を渡して一覧を取り直す', async () => {
      api.runCamClipsAuto.mockResolvedValue({ cameras: [run()] })
      const w = await mountIt()
      const day = yesterday()
      await w.find(t('date')).setValue(day)
      await flushPromises()
      expect(w.find(t('run')).text()).toBe('この日を切り出す')
      api.listCamClipsEvents.mockClear()
      await w.find(t('run')).trigger('click')
      await flushPromises()
      expect(api.runCamClipsAuto).toHaveBeenCalledWith('c1', day)
      expect(w.find(t('run-result')).text()).toBe('切り出し 2 本 / 失敗 0 / 次回へ 0')
      expect(api.listCamClipsEvents).toHaveBeenCalledWith('c1', day, 'admin')
    })
    it('日付を渡して「次回へ」が残ったら、押し直しを促す', async () => {
      api.runCamClipsAuto.mockResolvedValue({ cameras: [run({ deferred: 3 })] })
      const w = await mountIt()
      await w.find(t('date')).setValue(yesterday())
      await w.find(t('run')).trigger('click')
      await flushPromises()
      expect(w.find(t('run-result')).text()).toBe('切り出し 2 本 / 失敗 0 / 次回へ 3。もう一度押すと続きを切ります')
    })
    it('日付を渡して実行できなかったときは押し直しを添えない', async () => {
      api.runCamClipsAuto.mockResolvedValue({ cameras: [run({ ok: false, deferred: 3, error: 'カメラに届きません' })] })
      const w = await mountIt()
      await w.find(t('date')).setValue(yesterday())
      await w.find(t('run')).trigger('click')
      await flushPromises()
      expect(w.find(t('run-result')).text()).toBe('実行できませんでした: カメラに届きません')
    })
  })
})

// 切り出し中に一覧を引き直し、切れた行から順に結果を出す (Refs ippoan/alc-cam#35)
describe('CamClipEvents 切り出し中の引き直し', () => {
  const run = { camera_id: 'c1', ok: true, events: 1, groups: 1, ready: 1, failed: 0, deferred: 0, fetched: 1, listing_failed: false, error: null }
  const NONE = [ev({ source_id: 'a' }), ev({ source_id: 'b' })]
  const HALF = [ev({ source_id: 'a', clip: { clip_id: 'k', key: 'clips/a.mp4', status: 'ready', error: null } }), ev({ source_id: 'b' })]
  const ALL = [
    ev({ source_id: 'a', clip: { clip_id: 'k', key: 'clips/a.mp4', status: 'ready', error: null } }),
    ev({ source_id: 'b', clip: { clip_id: 'k2', key: 'clips/b.mp4', status: 'failed', error: null } }),
  ]
  let done!: (v: unknown) => void
  let fail!: (e: unknown) => void

  beforeEach(() => {
    // flushPromises は setImmediate を使うので、偽にするのは setTimeout だけ
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    api.listCamClipsEvents.mockResolvedValue(NONE)
    api.runCamClipsAuto.mockReturnValue(new Promise((r, j) => { done = r; fail = j }))
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  async function start() {
    const w = await mountIt()
    await w.find(t('run')).trigger('click')
    api.listCamClipsEvents.mockClear()
    return w
  }

  it('切り出し中は案内を出し、5 秒ごとに引き直して切れた行から変わる', async () => {
    const w = await start()
    expect(w.find(t('progress')).text()).toBe('切り出した行から順に変わります')
    api.listCamClipsEvents.mockResolvedValue(HALF)
    await vi.advanceTimersByTimeAsync(4999)
    expect(api.listCamClipsEvents).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(api.listCamClipsEvents).toHaveBeenCalledWith('c1', jstTodayDate(), 'admin')
    expect(w.findAll(t('none'))).toHaveLength(1)
    expect(w.findAll(t('play'))).toHaveLength(1)
    api.listCamClipsEvents.mockResolvedValue(ALL)
    await vi.advanceTimersByTimeAsync(5000)
    expect(api.listCamClipsEvents).toHaveBeenCalledTimes(2)
    expect(w.find(t('none')).exists()).toBe(false)
    expect(w.find(t('failed')).exists()).toBe(true)
  })

  it('本体が終わると引き直しを止め、最後に一覧を取り直して結果を出す', async () => {
    const w = await start()
    await vi.advanceTimersByTimeAsync(5000)
    expect(api.listCamClipsEvents).toHaveBeenCalledTimes(1)
    done({ cameras: [run] })
    await flushPromises()
    expect(api.listCamClipsEvents).toHaveBeenCalledTimes(2)
    expect(w.find(t('progress')).exists()).toBe(false)
    expect(w.find(t('run-result')).text()).toBe('切り出し 1 本 / 失敗 0 / 次回へ 0')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(api.listCamClipsEvents).toHaveBeenCalledTimes(2)
  })

  it('本体が失敗しても引き直しを止める', async () => {
    const w = await start()
    fail(new Error('API エラー (500): {"error":"だめ"}'))
    await flushPromises()
    expect(w.find(t('error')).text()).toBe('だめ')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(api.listCamClipsEvents).not.toHaveBeenCalled()
  })

  it('前の引き直しが終わる前に次を出さず、終わってから 5 秒後に次を出す', async () => {
    let answer!: (v: CamClipsEvent[]) => void
    const w = await start()
    api.listCamClipsEvents.mockImplementationOnce(() => new Promise((r) => { answer = r }))
    await vi.advanceTimersByTimeAsync(20_000)
    expect(api.listCamClipsEvents).toHaveBeenCalledTimes(1)
    answer(HALF)
    await flushPromises()
    expect(w.findAll(t('play'))).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(5000)
    expect(api.listCamClipsEvents).toHaveBeenCalledTimes(2)
  })

  it('本体が終わった後に届いた途中の引き直しは捨て、次も出さない', async () => {
    let answer!: (v: CamClipsEvent[]) => void
    const w = await start()
    api.listCamClipsEvents.mockImplementationOnce(() => new Promise((r) => { answer = r }))
    await vi.advanceTimersByTimeAsync(5000)
    api.listCamClipsEvents.mockResolvedValue(ALL)
    done({ cameras: [run] })
    await flushPromises()
    answer(NONE)
    await flushPromises()
    expect(w.find(t('none')).exists()).toBe(false)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(api.listCamClipsEvents).toHaveBeenCalledTimes(2)
  })

  it('途中の引き直しが失敗してもエラーを出さず、次の回で反映する', async () => {
    const w = await start()
    api.listCamClipsEvents.mockRejectedValueOnce(new Error('API エラー (500): {"error":"一時的"}'))
    await vi.advanceTimersByTimeAsync(5000)
    expect(w.find(t('error')).exists()).toBe(false)
    expect(w.findAll(t('none'))).toHaveLength(2)
    api.listCamClipsEvents.mockResolvedValue(HALF)
    await vi.advanceTimersByTimeAsync(5000)
    expect(w.findAll(t('none'))).toHaveLength(1)
  })

  it('途中の引き直しで再生中の動画を閉じない', async () => {
    api.listCamClipsEvents.mockResolvedValue(HALF)
    const w = await mountIt()
    await w.find(t('run')).trigger('click')
    await w.find(t('play')).trigger('click')
    expect(w.find(t('video')).exists()).toBe(true)
    await vi.advanceTimersByTimeAsync(5000)
    expect(api.listCamClipsEvents).toHaveBeenCalledTimes(2)
    expect(w.find(t('video')).attributes('src')).toBe(clipSrc('clips/a.mp4'))
  })

  it('押した後に日付を変えても押した日付を引き、その結果は今の表示に反映しない', async () => {
    const w = await start()
    const other = jstTodayDate(new Date(Date.now() - 24 * 60 * 60 * 1000))
    await w.find(t('date')).setValue(other)
    await flushPromises()
    api.listCamClipsEvents.mockClear()
    api.listCamClipsEvents.mockResolvedValue(ALL)
    await vi.advanceTimersByTimeAsync(5000)
    expect(api.listCamClipsEvents).toHaveBeenCalledTimes(1)
    expect(api.listCamClipsEvents).toHaveBeenCalledWith('c1', jstTodayDate(), 'admin')
    expect(w.findAll(t('none'))).toHaveLength(2)
  })

  it('unmount で引き直しを止める', async () => {
    const w = await start()
    w.unmount()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(api.listCamClipsEvents).not.toHaveBeenCalled()
  })
})

describe('CamClipEvents 端末の表示名', () => {
  it('機体の鍵 (畳まれた ID) は鍵のラベル。ID は title に', async () => {
    api.listCamClipsEvents.mockResolvedValue([ev({ source_id: 'a', device_id: 'alarm:dev1' })])
    const w = await mountIt()
    expect(api.listDeviceLabels).toHaveBeenCalledTimes(1)
    expect(w.find(t('device-name')).text()).toBe('事務所の機体')
    expect(w.find(t('device')).attributes('title')).toBe('alarm:dev1')
  })
  it('どの表にも無い端末は「名前未登録の端末」', async () => {
    api.listCamClipsEvents.mockResolvedValue([ev({ source_id: 'a', device_id: 'dev-9' }), ev({ source_id: 'b', device_id: 'alarm:zzz' })])
    const w = await mountIt()
    expect(w.findAll(t('device-name')).map(n => n.text())).toEqual(['名前未登録の端末', '名前未登録の端末'])
  })
  it('名前の取得に失敗しても一覧は出る (名前は「名前未登録の端末」)', async () => {
    api.listDeviceLabels.mockRejectedValue(new Error('403'))
    api.listCamHostKeys.mockRejectedValue(new Error('403'))
    const w = await mountIt()
    expect(w.findAll(t('row'))).toHaveLength(4)
    expect(w.find(t('device-name')).text()).toBe('名前未登録の端末')
    expect(w.find(t('error')).exists()).toBe(false)
  })
  it('鍵の名前を全部出す: 別用途の鍵 (alarm-)・失効済み (失効)・browser', async () => {
    api.listCamHostKeys.mockResolvedValue({ keys: [], names: [
      { device_id: 'alarm:0666000000000000', label: 'VoiceS3R', revoked: false },
      { device_id: 'alarm:dead', label: '旧機', revoked: true },
    ] })
    api.listCamClipsEvents.mockResolvedValue([
      ev({ source_id: 'a', device_id: 'alarm-0666000000000000' }),
      ev({ source_id: 'b', device_id: 'alarm-dead' }),
      ev({ source_id: 'c', device_id: 'browser' }),
    ])
    const w = await mountIt()
    expect(w.findAll(t('device-name')).map(n => n.text())).toEqual(['VoiceS3R', '旧機 (失効)', 'ブラウザ (ログイン利用者の打刻)'])
  })
  it('names が無い古い応答でも壊れない (鍵は名前未登録・hub は登録簿の名前)', async () => {
    api.listCamHostKeys.mockResolvedValue({ keys: [] })
    api.listCamClipsEvents.mockResolvedValue([ev({ source_id: 'a', device_id: 'alarm:dev1' }), ev({ source_id: 'b', device_id: 'dev-1' })])
    const w = await mountIt()
    expect(w.findAll(t('device-name')).map(n => n.text())).toEqual(['名前未登録の端末', '旧ハブ (鍵の ID 未登録)'])
  })
})

describe('CamClipEvents 測定台のイベント (source_table)', () => {
  it('measurements / measurements_bp を出どころのラベルで出し、同じ source_id の 2 イベントを両方出す', async () => {
    api.listCamClipsEvents.mockResolvedValue([
      ev({ source_table: 'measurements', source_id: 'm1', kind: 'alcohol', device_id: 'alarm:dev1' }),
      ev({ source_table: 'measurements_bp', source_id: 'm1', kind: 'blood_pressure', device_id: 'alarm:dev1' }),
    ])
    const w = await mountIt()
    expect(w.findAll(t('kind')).map(n => n.text())).toEqual(['アルコール', '血圧'])
  })
})
