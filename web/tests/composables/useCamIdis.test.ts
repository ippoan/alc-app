import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { defineComponent, h } from 'vue'
import {
  IDIS_NO_EXTENSION, IDIS_OLD_EXTENSION, IDIS_POLL_MS,
  askIdis, defaultCameraLabels, hourRange, useCamIdis,
} from '~/composables/useCamIdis'

type Cb = (response?: unknown) => void
type Msg = { type: string, action: string, [k: string]: unknown }
/** action → 返事 (undefined = 拡張が答えない) */
let replies: Record<string, (m: Msg) => unknown>
let sent: Msg[]

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  sent = []
  replies = { status: () => ({ ok: true, job: null }) }
  const sendMessage = vi.fn((_id: string, msg: Msg, cb: Cb) => {
    sent.push(msg)
    cb(replies[msg.action]?.(msg))
  })
  vi.stubGlobal('chrome', { runtime: { sendMessage, lastError: undefined } })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

async function mount() {
  let api!: ReturnType<typeof useCamIdis>
  const w = await mountSuspended(defineComponent({
    setup() {
      api = useCamIdis()
      return () => h('div')
    },
  }))
  await flushPromises()
  return { api, w }
}

const JOB = { id: 'fetch-1', cam: 0, from: '2026-12-10T12:00:00', to: '2026-12-10T13:00:00' }

describe('askIdis', () => {
  it('cam_idis を付けて送り、成功はそのまま返す', async () => {
    replies.list = () => ({ ok: true, days: [] })
    const r = await askIdis({ action: 'list' }, 1000)
    expect(sent[0]).toEqual({ type: 'cam_idis', action: 'list' })
    expect(r).toEqual({ ok: true, days: [], error: '' })
  })

  it('拡張が無い・答えない・古い・失敗の文言', async () => {
    expect((await askIdis({ action: 'list' }, 1000)).error).toBe(IDIS_NO_EXTENSION)
    replies.list = () => 'x'
    expect((await askIdis({ action: 'list' }, 1000)).error).toBe(IDIS_NO_EXTENSION)
    replies.list = () => ({ ok: false, error: 'unknown' })
    expect((await askIdis({ action: 'list' }, 1000)).error).toBe(IDIS_OLD_EXTENSION)
    replies.list = () => ({ ok: false, error: 'NVR に繋がりません' })
    expect((await askIdis({ action: 'list' }, 1000)).error).toBe('NVR に繋がりません')
    replies.list = () => ({ ok: false, error: '' })
    expect((await askIdis({ action: 'list' }, 1000)).error).toBe('失敗しました')
    replies.list = () => ({ ok: false })
    expect((await askIdis({ action: 'list' }, 1000)).error).toBe('失敗しました')
  })
})

describe('hourRange', () => {
  it('h 時の 1 時間。23 時は 23:59:59 まで', () => {
    expect(hourRange('2026-12-10', 9)).toEqual({ from: '2026-12-10T09:00:00', to: '2026-12-10T10:00:00' })
    expect(hourRange('2026-12-10', 23)).toEqual({ from: '2026-12-10T23:00:00', to: '2026-12-10T23:59:59' })
  })
})

describe('useCamIdis', () => {
  it('開いたら今の取り出しを拾う (無ければ null)', async () => {
    const { api } = await mount()
    expect(sent.map(m => m.action)).toEqual(['status'])
    expect(api.job.value).toBeNull()
    expect(api.cameras.value).toEqual(defaultCameraLabels())
  })

  it('録画のある日を新しい順にし、いちばん新しい日の時間を読む', async () => {
    const { api } = await mount()
    replies.list = () => ({ ok: true, cameras: ['CH1 構内１', 'CH2'], days: [{ date: '2026-12-09', cams: [0] }, { date: '2026-12-10', cams: [0, 2] }] })
    replies.list_day = m => ({ ok: true, cameras: ['CH1 構内１', 'CH2'], date: m.date, hours: [[], [0]] })
    await api.loadDays()
    expect(api.days.value?.map(d => d.date)).toEqual(['2026-12-10', '2026-12-09'])
    expect(sent.at(-1)).toEqual({ type: 'cam_idis', action: 'list_day', date: '2026-12-10' })
    expect(api.day.value).toBe('2026-12-10')
    expect(api.hours.value).toEqual([[], [0]])
    expect(api.cameras.value).toEqual(['CH1 構内１', 'CH2'])
    expect(api.loading.value).toBe('')
  })

  it('録画が 1 日も無い・形の崩れた返事', async () => {
    const { api } = await mount()
    replies.list = () => ({ ok: true, cameras: 'x', days: 'x' })
    await api.loadDays()
    expect(api.days.value).toEqual([])
    expect(api.cameras.value).toEqual(defaultCameraLabels())
    expect(sent.some(m => m.action === 'list_day')).toBe(false)
    replies.list = () => ({ ok: true, cameras: [], days: [] })
    await api.loadDays()
    expect(api.cameras.value).toEqual(defaultCameraLabels())
    replies.list_day = () => ({ ok: true, hours: 'x' })
    await api.loadDay('2026-12-10')
    expect(api.hours.value).toEqual([])
  })

  it('一覧の失敗は文言を出す', async () => {
    const { api } = await mount()
    replies.list = () => ({ ok: false, error: 'IDIS の設定がありません' })
    await api.loadDays()
    expect(api.error.value).toBe('IDIS の設定がありません')
    expect(api.days.value).toBeNull()
    replies.list_day = () => ({ ok: false, error: 'NVR に繋がりません' })
    await api.loadDay('2026-12-10')
    expect(api.error.value).toBe('NVR に繋がりません')
    expect(api.hours.value).toBeNull()
  })

  it('取り出しを始め、終わるまで 1 秒ごとに状態を聞く', async () => {
    const { api } = await mount()
    replies.fetch = () => ({ ok: true, id: JOB.id })
    let state: Record<string, unknown> = { ...JOB, state: 'running', frames: 5 }
    replies.status = () => ({ ok: true, job: state })
    expect(await api.start(0, JOB.from, JOB.to)).toBe(true)
    expect(sent.find(m => m.action === 'fetch')).toEqual({ type: 'cam_idis', action: 'fetch', cam: 0, from: JOB.from, to: JOB.to })
    expect(api.job.value?.frames).toBe(5)

    // 返事が抜けても聞き続ける
    replies.status = () => undefined
    await vi.advanceTimersByTimeAsync(IDIS_POLL_MS)
    expect(api.job.value?.state).toBe('running')

    state = { ...JOB, state: 'done', path: 'C:\\Videos\\IDIS\\a.mp4' }
    replies.status = () => ({ ok: true, job: state })
    await vi.advanceTimersByTimeAsync(IDIS_POLL_MS)
    expect(api.job.value?.state).toBe('done')
    const n = sent.length
    await vi.advanceTimersByTimeAsync(IDIS_POLL_MS * 3)
    expect(sent.length).toBe(n)

    // 形の崩れた job は null
    replies.status = () => ({ ok: true, job: { id: 1 } })
    await api.refreshStatus()
    expect(api.job.value).toBeNull()
  })

  it('始められなければ文言を出す', async () => {
    const { api } = await mount()
    replies.fetch = () => ({ ok: false, error: '取り出し中です' })
    expect(await api.start(0, JOB.from, JOB.to)).toBe(false)
    expect(api.error.value).toBe('取り出し中です')
  })

  it('中止を送って状態を聞き直す', async () => {
    const { api } = await mount()
    replies.cancel = () => ({ ok: true })
    replies.status = () => ({ ok: true, job: { ...JOB, state: 'error', message: '取り消しました' } })
    await api.cancel()
    expect(sent.map(m => m.action)).toEqual(['status', 'cancel', 'status'])
    expect(api.job.value?.message).toBe('取り消しました')
  })

  it('拡張が古いときだけ「今すぐ更新」。cam_control の update_check を送る', async () => {
    const { api } = await mount()
    replies.list = () => ({ ok: false, error: 'unknown' })
    await api.loadDays()
    expect(api.outdated.value).toBe(true)

    replies.update_check = () => ({ ok: true, message: '0.5.10 を入れました' })
    await api.requestUpdate()
    expect(sent.at(-1)).toEqual({ type: 'cam_control', action: 'update_check' })
    expect(api.updateNote.value).toBe('0.5.10 を入れました。数分後にもう一度「録画のある日を読む」を押してください')

    replies.update_check = () => ({ ok: true })
    await api.requestUpdate()
    expect(api.updateNote.value).toBe('更新を確認しました。数分後にもう一度「録画のある日を読む」を押してください')

    replies.update_check = () => undefined
    await api.requestUpdate()
    expect(api.updateNote.value).toContain('確認できませんでした')

    replies.list = () => ({ ok: false, error: 'NVR に繋がりません' })
    await api.loadDays()
    expect(api.outdated.value).toBe(false)
  })

  it('閉じたら聞くのをやめる', async () => {
    replies.status = () => ({ ok: true, job: { ...JOB, state: 'running' } })
    const { w } = await mount()
    w.unmount()
    const n = sent.length
    await vi.advanceTimersByTimeAsync(IDIS_POLL_MS * 3)
    expect(sent.length).toBe(n)
  })

  it('閉じた後に返った状態は捨てる', async () => {
    let answer!: Cb
    const sendMessage = vi.fn((_id: string, msg: Msg, cb: Cb) => {
      sent.push(msg)
      answer = cb
    })
    vi.stubGlobal('chrome', { runtime: { sendMessage, lastError: undefined } })
    const { api, w } = await mount()
    w.unmount()
    answer({ ok: true, job: { ...JOB, state: 'running' } })
    await flushPromises()
    expect(api.job.value).toBeNull()
    await vi.advanceTimersByTimeAsync(IDIS_POLL_MS * 3)
    expect(sent.length).toBe(1)
  })
})
