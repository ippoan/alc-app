import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { VueWrapper } from '@vue/test-utils'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import VeinAuthLogView from '~/components/VeinAuthLogView.vue'
import { jstToday } from '~/utils/vein-auth-log'

/** 指静脈の履歴の一覧 (ページと管理画面のタブで共用)。社員・端末はすべて合成値 */

const api = vi.hoisted(() => ({ getVeinAuthLog: vi.fn(), listCamClipsCameras: vi.fn() }))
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

async function mountView(props: { deviceId?: string, initialDay?: string } = {}): Promise<VueWrapper> {
  const wrapper = await mountSuspended(VeinAuthLogView, { props })
  await flushPromises()
  return wrapper as VueWrapper
}

beforeEach(() => {
  api.getVeinAuthLog.mockReset().mockResolvedValue(LOG)
  api.listCamClipsCameras.mockReset().mockResolvedValue({ can_edit_destination: false, cameras: [] })
})

describe('VeinAuthLogView', () => {
  it('★ 指定が無ければ全端末・今日で読み、表の行を古い順に出す', async () => {
    const wrapper = await mountView()
    expect(api.getVeinAuthLog).toHaveBeenCalledTimes(1)
    expect(api.getVeinAuthLog).toHaveBeenCalledWith({ day: jstToday(), deviceId: undefined })
    expect(wrapper.find('[data-testid="val-filtered"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="val-count"]').text()).toBe('2 件')
    const names = wrapper.findAll('[data-testid="val-row"]').map(r => r.findAll('td')[4]!.text())
    expect(names).toEqual(['試験 一郎', '試験 二郎'])
  })

  it('deviceId を渡すとその端末で絞って読む', async () => {
    const wrapper = await mountView({ deviceId: 'alarm:01' })
    expect(api.getVeinAuthLog).toHaveBeenCalledWith({ day: jstToday(), deviceId: 'alarm:01' })
    expect(wrapper.find('[data-testid="val-filtered"]').exists()).toBe(true)
  })

  it('initialDay を渡すとその日で読み、日付を変えると読み直す', async () => {
    const wrapper = await mountView({ initialDay: '2026-12-01' })
    expect(api.getVeinAuthLog).toHaveBeenCalledWith({ day: '2026-12-01', deviceId: undefined })
    await wrapper.find('[data-testid="val-day"]').setValue('2026-12-02')
    await flushPromises()
    expect(api.getVeinAuthLog).toHaveBeenLastCalledWith({ day: '2026-12-02', deviceId: undefined })
  })

  it('列「カメラ」: 端末を映すカメラの名前を並べ、カメラ一覧のその時刻 (10 秒前) へのリンクにする。無ければ「-」', async () => {
    api.listCamClipsCameras.mockResolvedValueOnce({
      can_edit_destination: false,
      cameras: [
        { id: 'cam-a', name: 'カメラA', device_ids: ['alarm:01'] },
        { id: 'cam-b', name: 'カメラB', device_ids: ['alarm:01', 'alarm:03'] },
      ],
    })
    const wrapper = await mountView()
    expect(api.listCamClipsCameras).toHaveBeenCalledTimes(1)
    const cells = wrapper.findAll('[data-testid="val-cameras"]')
    // 古い順: 1 行目は alarm:02 (対応なし)、2 行目は alarm:01
    expect(cells[0]!.text()).toBe('-')
    const links = cells[1]!.findAll('[data-testid="val-camera-link"]')
    expect(links.map(l => l.text())).toEqual(['カメラA', 'カメラB'])
    expect(links.map(l => l.attributes('href'))).toEqual([
      '/?role=admin&tab=cam_live&cam=cam-a&at=2026-12-11T07%3A01%3A50',
      '/?role=admin&tab=cam_live&cam=cam-b&at=2026-12-11T07%3A01%3A50',
    ])
  })

  it('カメラの一覧が読めなくても表は出し、カメラの欄は「-」', async () => {
    api.listCamClipsCameras.mockRejectedValueOnce(new Error('403'))
    const wrapper = await mountView()
    expect(wrapper.find('[data-testid="val-count"]').text()).toBe('2 件')
    expect(wrapper.findAll('[data-testid="val-cameras"]').map(c => c.text())).toEqual(['-', '-'])
    expect(wrapper.find('[data-testid="val-camera-link"]').exists()).toBe(false)
  })
})
