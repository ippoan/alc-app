// 指静脈の履歴のカメラのボタンで開く窓: カメラ 1 台のタイルを、録画をその時刻から再生する設定で出す。カメラ名は架空
import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import VeinCamRecModal from '~/components/VeinCamRecModal.vue'

const CAMERA = { id: 'cam-x', name: '試験カメラ' }

async function mountModal(recAt?: string) {
  return mountSuspended(VeinCamRecModal, {
    props: { camera: CAMERA, recAt },
    global: { stubs: { CamLiveTile: true } },
    attachTo: document.body,
  })
}

describe('VeinCamRecModal', () => {
  it('CamLiveTile に roomId・label・autoConnect・recAt・recAutoPlay を渡し、見出しはカメラ名と時刻', async () => {
    const w = await mountModal('2026-12-11T07:00:55')
    const tile = w.findComponent({ name: 'CamLiveTile' })
    expect(tile.props()).toMatchObject({ roomId: 'cam-x', label: '試験カメラ', autoConnect: true, recAt: '2026-12-11T07:00:55', recAutoPlay: true })
    expect(tile.props('getToken')).toBeUndefined()
    expect(w.find('[data-testid="vein-cam-modal-title"]').text()).toBe('試験カメラ 2026-12-11 07:00:55')
    w.unmount()
  })

  it('recAt が無ければ見出しはカメラ名だけ', async () => {
    const w = await mountModal()
    expect(w.find('[data-testid="vein-cam-modal-title"]').text()).toBe('試験カメラ')
    expect(w.findComponent({ name: 'CamLiveTile' }).props('recAt')).toBeUndefined()
    w.unmount()
  })

  it('閉じるボタン・背景クリック・Esc で close を出す (中身のクリック・他のキーでは出さない)。外れたら Esc を聞かない', async () => {
    const w = await mountModal()
    await w.find('[data-testid="vein-cam-modal-close"]').trigger('click')
    expect(w.emitted('close')).toHaveLength(1)
    await w.find('[data-testid="vein-cam-modal-title"]').trigger('click')
    expect(w.emitted('close')).toHaveLength(1)
    await w.find('[data-testid="vein-cam-modal"]').trigger('click')
    expect(w.emitted('close')).toHaveLength(2)
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
    expect(w.emitted('close')).toHaveLength(2)
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(w.emitted('close')).toHaveLength(3)
    const closes = w.emitted('close')!
    w.unmount()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(closes).toHaveLength(3)
  })

  it('タイルが録画の口が無いと知らせたら「ライブだけ」の 1 行を出し、口が来たら消す', async () => {
    const w = await mountModal()
    const line = () => w.find('[data-testid="vein-cam-modal-no-rec"]')
    expect(line().exists()).toBe(false)
    w.findComponent({ name: 'CamLiveTile' }).vm.$emit('update:noRec', true)
    await w.vm.$nextTick()
    expect(line().text()).toBe('このカメラは録画を見られません (ライブだけ)')
    w.findComponent({ name: 'CamLiveTile' }).vm.$emit('update:noRec', false)
    await w.vm.$nextTick()
    expect(line().exists()).toBe(false)
    w.unmount()
  })
})
