// 「録画データの取り出し」: 拡張への送り方は useCamIdis.test.ts。ここは画面の流れ
// (日を読む → 時間 × カメラの表 → 枠で範囲を入れる → 取り出し → 途中経過・結果・中止)。
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import CamIdisFetch from '~/components/CamIdisFetch.vue'

type Cb = (response?: unknown) => void
type Msg = { type: string, action: string, [k: string]: unknown }
let replies: Record<string, (m: Msg) => unknown>
let sent: Msg[]

const JOB = { id: 'fetch-1', cam: 2, from: '2026-12-10T12:00:00', to: '2026-12-10T13:00:00' }

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  sent = []
  replies = {
    status: () => ({ ok: true, job: null }),
    list: () => ({ ok: true, cameras: ['CH1 構内１', 'CH2', 'CH3 従業員出入口'], days: [{ date: '2026-12-10', cams: [0, 2] }] }),
    list_day: m => ({ ok: true, cameras: ['CH1 構内１', 'CH2', 'CH3 従業員出入口'], date: m.date, hours: Array.from({ length: 24 }, (_, h) => (h === 12 ? [0, 2] : h === 23 ? [2] : [])) }),
  }
  vi.stubGlobal('chrome', {
    runtime: {
      sendMessage: vi.fn((_id: string, msg: Msg, cb: Cb) => {
        sent.push(msg)
        cb(replies[msg.action]?.(msg))
      }),
      lastError: undefined,
    },
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

async function mountAndList() {
  const w = await mountSuspended(CamIdisFetch)
  await flushPromises()
  await w.find('[data-testid="cam-idis-list"]').trigger('click')
  await flushPromises()
  return w
}

describe('CamIdisFetch', () => {
  it('録画のある日と、その日の時間 × カメラの表を出す', async () => {
    const w = await mountAndList()
    expect(w.find('[data-testid="cam-idis-day"]').text()).toContain('2026-12-10 (CH1 CH3)')
    const table = w.find('[data-testid="cam-idis-hours"]')
    expect(table.text()).toContain('CH1 構内１')
    expect(table.text()).toContain('CH3 従業員出入口')
    expect(table.text()).not.toContain('CH2')
    expect(table.findAll('tbody tr')).toHaveLength(2)
    expect(w.find('[data-testid="cam-idis-cell-12-0"]').exists()).toBe(true)
    expect(w.find('[data-testid="cam-idis-cell-23-0"]').exists()).toBe(false)
  })

  it('日を選び直すとその日を読む。録画の無い日・日が無いときの文言', async () => {
    const w = await mountAndList()
    replies.list_day = m => ({ ok: true, date: m.date, hours: [] })
    await w.find('[data-testid="cam-idis-day"]').setValue('2026-12-10')
    await flushPromises()
    expect(sent.at(-1)).toMatchObject({ action: 'list_day', date: '2026-12-10' })
    expect(w.find('[data-testid="cam-idis-no-hours"]').exists()).toBe(true)

    replies.list = () => ({ ok: true, days: [] })
    await w.find('[data-testid="cam-idis-list"]').trigger('click')
    await flushPromises()
    expect(w.find('[data-testid="cam-idis-no-days"]').exists()).toBe(true)
  })

  it('枠を押すとカメラと 1 時間が入り、取り出しを送る', async () => {
    const w = await mountAndList()
    expect(w.find('[data-testid="cam-idis-start"]').attributes('disabled')).toBeDefined()
    await w.find('[data-testid="cam-idis-cell-12-2"]').trigger('click')
    expect((w.find('[data-testid="cam-idis-cam"]').element as HTMLSelectElement).value).toBe('2')
    // 入力欄は秒が 0 なら省いて見せる (送るのは秒つきのまま。下の fetch)
    expect((w.find('[data-testid="cam-idis-from"]').element as HTMLInputElement).value).toMatch(/^2026-12-10T12:00/)
    expect((w.find('[data-testid="cam-idis-to"]').element as HTMLInputElement).value).toMatch(/^2026-12-10T13:00/)

    replies.fetch = () => ({ ok: true, id: JOB.id })
    replies.status = () => ({ ok: true, job: { ...JOB, state: 'running', time: '2026-12-10 12:00:05', frames: 25, bytes: 2_500_000 } })
    await w.find('[data-testid="cam-idis-start"]').trigger('click')
    await flushPromises()
    expect(sent.find(m => m.action === 'fetch')).toMatchObject({ cam: 2, from: JOB.from, to: JOB.to })
    const job = w.find('[data-testid="cam-idis-job"]')
    expect(job.text()).toBe('取り出し中: CH3 従業員出入口 2026-12-10 12:00:00 〜 2026-12-10 13:00:00 … 2026-12-10 12:00:05 まで 25 フレーム 2.5 MB')
    expect(w.find('[data-testid="cam-idis-start"]').attributes('disabled')).toBeDefined()

    replies.cancel = () => ({ ok: true })
    replies.status = () => ({ ok: true, job: { ...JOB, state: 'error', message: '取り消しました' } })
    await w.find('[data-testid="cam-idis-cancel"]').trigger('click')
    await flushPromises()
    expect(w.find('[data-testid="cam-idis-job"]').text()).toBe('失敗: CH3 従業員出入口 2026-12-10 12:00:00 〜 2026-12-10 13:00:00: 取り消しました')
    expect(w.find('[data-testid="cam-idis-job"]').classes()).toContain('text-red-600')
    expect(w.find('[data-testid="cam-idis-cancel"]').exists()).toBe(false)
  })

  it('終わった取り出しは保存先 (この PC) を出す', async () => {
    replies.status = () => ({
      ok: true,
      job: { ...JOB, cam: 7, state: 'done', path: 'C:\\Users\\a\\Videos\\IDIS\\CH8.mp4', first: '2026-12-10 12:00:00', last: '2026-12-10 12:59:59', frames: 18000, gaps: 2, bytes: 1_234_567_890 },
    })
    const w = await mountSuspended(CamIdisFetch)
    await flushPromises()
    const job = w.find('[data-testid="cam-idis-job"]')
    expect(job.text()).toBe('保存しました (この PC): C:\\Users\\a\\Videos\\IDIS\\CH8.mp4 — 2026-12-10 12:00:00 〜 2026-12-10 12:59:59、18000 フレーム、途切れ 2 か所、1234.6 MB')
    expect(job.classes()).toContain('text-green-700')
  })

  it('途切れの無い完了・まだ時刻の無い途中・知らないカメラ番号', async () => {
    replies.status = () => ({ ok: true, job: { ...JOB, cam: 9, state: 'done', path: 'p', first: 'a', last: 'b', frames: 1, gaps: 0 } })
    const w = await mountSuspended(CamIdisFetch)
    await flushPromises()
    expect(w.find('[data-testid="cam-idis-job"]').text()).toBe('保存しました (この PC): p — a 〜 b、1 フレーム、0.0 MB')
    replies.status = () => ({ ok: true, job: { ...JOB, cam: 9, state: 'running' } })
    await (w.vm as unknown as { $nextTick: () => Promise<void> }).$nextTick()
    const w2 = await mountSuspended(CamIdisFetch)
    await flushPromises()
    expect(w2.find('[data-testid="cam-idis-job"]').text()).toBe('取り出し中: CH10 2026-12-10 12:00:00 〜 2026-12-10 13:00:00 … 0 フレーム 0.0 MB')
    expect(w2.find('[data-testid="cam-idis-job"]').classes()).toContain('text-gray-700')
  })

  it('拡張が古いと「今すぐ更新」を出し、押すと更新を確かめさせる', async () => {
    replies.list = () => ({ ok: false, error: 'unknown' })
    const w = await mountAndList()
    expect(w.find('[data-testid="cam-idis-error"]').text()).toContain('古い')
    replies.update_check = () => ({ ok: true, message: '確認しました' })
    await w.find('[data-testid="cam-idis-update"]').trigger('click')
    await flushPromises()
    expect(sent.at(-1)).toEqual({ type: 'cam_control', action: 'update_check' })
    expect(w.find('[data-testid="cam-idis-update-note"]').text()).toContain('確認しました')
  })

  it('拡張が無いと文言を出す', async () => {
    replies.list = () => undefined
    const w = await mountAndList()
    expect(w.find('[data-testid="cam-idis-error"]').text()).toContain('拡張 alc-cam が見つからない')
    expect(w.find('[data-testid="cam-idis-update"]').exists()).toBe(false)
  })
})
