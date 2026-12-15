import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { VueWrapper } from '@vue/test-utils'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import AuthLogView from '~/components/AuthLogView.vue'
import { jstToday } from '~/utils/vein-auth-log'

/** 認証の履歴の一覧 (ページと管理画面のタブで共用)。社員・端末はすべて合成値 */

const api = vi.hoisted(() => ({ getVeinAuthLog: vi.fn(), listCamClipsCameras: vi.fn(), listCamClipsCamerasForTenko: vi.fn(), fetchAuthLogPhoto: vi.fn() }))
vi.mock('~/utils/api', async importOriginal => ({
  ...(await importOriginal<typeof import('~/utils/api')>()),
  ...api,
}))

const LOG = {
  day: '2026-12-11',
  device_id: null,
  more: false,
  entries: [
    { at: '2026-12-10T22:02:00Z', device_id: 'alarm:01', device_name: '事務所', employee_id: 'e-2', employee_name: '試験 二郎', module_result: 'IDENTIFIED' },
    { at: '2026-12-10T22:01:00Z', device_id: 'alarm:02', device_name: '車庫', employee_id: 'e-1', employee_name: '試験 一郎', module_result: 'IDENTIFIED' },
  ],
}

async function mountView(props: { deviceId?: string, initialDay?: string, scope?: 'admin' | 'manager-device' } = {}, stubs: Record<string, boolean> = {}): Promise<VueWrapper> {
  const wrapper = await mountSuspended(AuthLogView, { props, global: { stubs } })
  await flushPromises()
  return wrapper as VueWrapper
}

beforeEach(() => {
  api.getVeinAuthLog.mockReset().mockResolvedValue(LOG)
  api.listCamClipsCameras.mockReset().mockResolvedValue({ can_edit_destination: false, cameras: [] })
  // 写真は行が見えたときに取る: 試験では見えたかを測らない (すぐ取る) 形にする
  vi.stubGlobal('IntersectionObserver', undefined)
  api.listCamClipsCamerasForTenko.mockReset().mockResolvedValue({ cameras: [] })
  api.fetchAuthLogPhoto.mockReset().mockImplementation(async (method: string, id: string) => `blob:${method}/${id}`)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('AuthLogView', () => {
  it('★ 指定が無ければ全端末・今日で読み、表の行を古い順に出す', async () => {
    const wrapper = await mountView()
    expect(api.getVeinAuthLog).toHaveBeenCalledTimes(1)
    expect(api.getVeinAuthLog).toHaveBeenCalledWith({ day: jstToday(), deviceId: undefined }, 'admin')
    expect(api.listCamClipsCameras).toHaveBeenCalledTimes(1)
    expect(api.listCamClipsCamerasForTenko).not.toHaveBeenCalled()
    expect(wrapper.find('[data-testid="val-filtered"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="val-count"]').text()).toBe('2 件')
    const names = wrapper.findAll('[data-testid="val-row"]').map(r => r.findAll('td')[5]!.text())
    expect(names).toEqual(['試験 一郎', '試験 二郎'])
  })

  it('deviceId を渡すとその端末で絞って読む', async () => {
    const wrapper = await mountView({ deviceId: 'alarm:01' })
    expect(api.getVeinAuthLog).toHaveBeenCalledWith({ day: jstToday(), deviceId: 'alarm:01' }, 'admin')
    expect(wrapper.find('[data-testid="val-filtered"]').exists()).toBe(true)
  })

  it('initialDay を渡すとその日で読み、日付を変えると読み直す', async () => {
    const wrapper = await mountView({ initialDay: '2026-12-01' })
    expect(api.getVeinAuthLog).toHaveBeenCalledWith({ day: '2026-12-01', deviceId: undefined }, 'admin')
    await wrapper.find('[data-testid="val-day"]').setValue('2026-12-02')
    await flushPromises()
    expect(api.getVeinAuthLog).toHaveBeenLastCalledWith({ day: '2026-12-02', deviceId: undefined }, 'admin')
  })

  it('列「カメラ」: 端末を映すカメラの名前をボタンで並べ、押すとその時刻 (10 秒前) の窓を 1 つ開く。閉じると消える。無ければ「-」', async () => {
    api.listCamClipsCameras.mockResolvedValueOnce({
      can_edit_destination: false,
      cameras: [
        { id: 'cam-a', name: 'カメラA', device_ids: ['alarm:01'] },
        { id: 'cam-b', name: 'カメラB', device_ids: ['alarm:01', 'alarm:03'] },
      ],
    })
    const wrapper = await mountView({}, { VeinCamRecModal: true })
    expect(api.listCamClipsCameras).toHaveBeenCalledTimes(1)
    const cells = wrapper.findAll('[data-testid="val-cameras"]')
    // 古い順: 1 行目は alarm:02 (対応なし)、2 行目は alarm:01
    expect(cells[0]!.text()).toBe('-')
    const buttons = cells[1]!.findAll('[data-testid="val-camera-button"]')
    expect(buttons.map(b => b.text())).toEqual(['カメラA', 'カメラB'])
    expect(buttons.every(b => b.element.tagName === 'BUTTON' && b.attributes('type') === 'button')).toBe(true)
    expect(wrapper.find('a').exists()).toBe(false)
    const modal = () => wrapper.findComponent({ name: 'VeinCamRecModal' })
    expect(modal().exists()).toBe(false)

    await buttons[0]!.trigger('click')
    expect(modal().props()).toEqual({ camera: { id: 'cam-a', name: 'カメラA', device_ids: ['alarm:01'] }, recAt: '2026-12-11T07:01:50' })
    // 別のカメラを押すと窓は入れ替わる (1 度に 1 つ)
    await buttons[1]!.trigger('click')
    expect(wrapper.findAllComponents({ name: 'VeinCamRecModal' })).toHaveLength(1)
    expect(modal().props('camera')).toMatchObject({ id: 'cam-b' })

    modal().vm.$emit('close')
    await wrapper.vm.$nextTick()
    expect(modal().exists()).toBe(false)
  })

  it('記録の時刻が読めなければ、窓は recAt なし (ライブだけ) で開く', async () => {
    api.getVeinAuthLog.mockResolvedValueOnce({ ...LOG, entries: [{ ...LOG.entries[0]!, at: 'bad' }] })
    api.listCamClipsCameras.mockResolvedValueOnce({
      can_edit_destination: false,
      cameras: [{ id: 'cam-a', name: 'カメラA', device_ids: ['alarm:01'] }],
    })
    const wrapper = await mountView({}, { VeinCamRecModal: true })
    await wrapper.find('[data-testid="val-camera-button"]').trigger('click')
    expect(wrapper.findComponent({ name: 'VeinCamRecModal' }).props('recAt')).toBeUndefined()
  })

  it('カメラの一覧が読めなくても表は出し、カメラの欄は「-」', async () => {
    api.listCamClipsCameras.mockRejectedValueOnce(new Error('403'))
    const wrapper = await mountView()
    expect(wrapper.find('[data-testid="val-count"]').text()).toBe('2 件')
    expect(wrapper.findAll('[data-testid="val-cameras"]').map(c => c.text())).toEqual(['-', '-'])
    expect(wrapper.find('[data-testid="val-camera-button"]').exists()).toBe(false)
  })

  describe('顔の行 (Refs ippoan/alc-app#975)', () => {
    const FACE_LOG = {
      ...LOG,
      entries: [
        { id: 'f-1', at: '2026-12-10T22:01:00Z', device_id: 'alarm:01', device_name: '事務所', employee_id: 'e-1', employee_name: '試験 一郎', module_result: 'nomatch', kind: 'auth', method: 'face', screen: 'remote', reason: 'low_similarity', best_similarity: 0.423, photo_url: 'https://example.test/face/f-1.jpg' },
        { id: 'f-2', at: '2026-12-10T22:02:00Z', device_id: 'alarm:01', device_name: '事務所', employee_id: 'e-1', employee_name: '試験 一郎', module_result: 'match', kind: 'auth', method: 'face', screen: 'kiosk', best_similarity: 0.71, photo_url: null },
        { at: '2026-12-10T22:03:00Z', device_id: 'alarm:01', device_name: '事務所', employee_id: 'e-2', employee_name: '試験 二郎', module_result: 'nomatch', kind: 'auth', method: 'face', screen: 'bp', reason: 'liveness_timeout' },
        { id: 'v-4', at: '2026-12-10T22:04:00Z', device_id: 'alarm:01', device_name: '事務所', employee_id: 'e-2', employee_name: '試験 二郎', module_result: 'IDENTIFIED', kind: 'auth', screen: 'remote', photo_url: 'r2://alc-media/t/v-4.jpg' },
      ],
    }

    function cells(wrapper: VueWrapper): string[][] {
      return wrapper.findAll('[data-testid="val-row"]').map(r => r.findAll('td').map(td => td.text()))
    }

    it('★ 方法の欄に指静脈/顔、顔の不一致の行に理由と一致度を出す (method の無い行は指静脈)', async () => {
      api.getVeinAuthLog.mockResolvedValueOnce(FACE_LOG)
      const wrapper = await mountView()
      const rows = cells(wrapper)
      expect(rows.map(r => r[3])).toEqual(['顔', '顔', '顔', '指静脈'])
      expect(rows.map(r => r[2])).toEqual(['遠隔点呼', '点呼キオスク', '血圧測定', '遠隔試験'])
      expect(rows.map(r => r[6])).toEqual(['不一致', '本人', '不一致', '本人'])
      expect(rows.map(r => r[8])).toEqual(['顔が合わない / 一致度 42%', '一致度 71%', '目の確認が時間切れ', ''])
      // 写真は photo_url のある行 (顔・指静脈) だけ、鍵付きの口で取って出す (method の無い行は指静脈)
      const photos = wrapper.findAll('[data-testid="val-photo"]')
      expect(photos.map(p => p.find('img').attributes('src'))).toEqual(['blob:face/f-1', 'blob:vein/v-4'])
      expect(photos.map(p => p.find('img').attributes('alt'))).toEqual(['照合のときの写真', '照合のときの写真'])
      expect(api.fetchAuthLogPhoto.mock.calls).toEqual([['face', 'f-1', 'admin'], ['vein', 'v-4', 'admin']])
    })

    it('写真を押すと大きく出し、押すと閉じる', async () => {
      api.getVeinAuthLog.mockResolvedValueOnce(FACE_LOG)
      const wrapper = await mountView()
      expect(wrapper.find('[data-testid="val-photo-big"]').exists()).toBe(false)
      await wrapper.find('[data-testid="val-photo"]').trigger('click')
      const big = wrapper.find('[data-testid="val-photo-big"]')
      expect(big.find('img').attributes('src')).toBe('blob:face/f-1')
      await big.trigger('click')
      expect(wrapper.find('[data-testid="val-photo-big"]').exists()).toBe(false)
    })

    it('日付を変えたら大きく出した写真を閉じる', async () => {
      api.getVeinAuthLog.mockResolvedValue(FACE_LOG)
      const wrapper = await mountView()
      await wrapper.find('[data-testid="val-photo"]').trigger('click')
      expect(wrapper.find('[data-testid="val-photo-big"]').exists()).toBe(true)
      await wrapper.find('[data-testid="val-day"]').setValue('2026-12-02')
      await flushPromises()
      expect(wrapper.find('[data-testid="val-photo-big"]').exists()).toBe(false)
    })

    it('知らない理由はそのまま出す', async () => {
      api.getVeinAuthLog.mockResolvedValueOnce({ ...LOG, entries: [{ ...FACE_LOG.entries[0], reason: 'mystery', best_similarity: null, photo_url: null }] })
      const wrapper = await mountView()
      expect(cells(wrapper)[0]![8]).toBe('mystery')
    })
  })

  it('★ 運行管理者の画面 (scope=manager-device): 履歴・カメラ・写真を席の鍵の口で読む', async () => {
    api.getVeinAuthLog.mockResolvedValueOnce({ ...LOG, entries: [{ ...LOG.entries[0]!, id: 'v-1', photo_url: 'r2://alc-media/t/v-1.jpg' }] })
    api.listCamClipsCamerasForTenko.mockResolvedValueOnce({ cameras: [{ id: 'cam-a', name: 'カメラA', device_ids: ['alarm:01'] }] })
    const wrapper = await mountView({ scope: 'manager-device' }, { VeinCamRecModal: true })
    expect(api.getVeinAuthLog).toHaveBeenCalledWith({ day: jstToday(), deviceId: undefined }, 'manager-device')
    expect(api.listCamClipsCamerasForTenko).toHaveBeenCalledTimes(1)
    expect(api.listCamClipsCameras).not.toHaveBeenCalled()
    expect(wrapper.find('[data-testid="val-camera-button"]').text()).toBe('カメラA')
    expect(api.fetchAuthLogPhoto).toHaveBeenCalledWith('vein', 'v-1', 'manager-device')
  })

  it('写真が取れなければ (null) 出さない。id の無い古いサーバーの行は取りに行かない', async () => {
    api.fetchAuthLogPhoto.mockResolvedValue(null)
    api.getVeinAuthLog.mockResolvedValueOnce({ ...LOG, entries: [{ ...LOG.entries[0]!, id: 'v-1', photo_url: 'r2://x' }, { ...LOG.entries[1]!, photo_url: 'r2://y' }] })
    const wrapper = await mountView()
    expect(api.fetchAuthLogPhoto).toHaveBeenCalledTimes(1)
    expect(wrapper.find('[data-testid="val-photo"]').exists()).toBe(false)
  })
})
