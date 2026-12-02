import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref, nextTick } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import KioskCamView from '~/components/KioskCamView.vue'
import { CAM_HOST_TOKEN_MISSING_MESSAGE } from '~/utils/alc-cam-extension'

// 拡張の状態と拠点 PC の鍵だけを差し替える (本体はそれぞれのテストで見る)
const ext = vi.hoisted(() => ({ status: null as unknown as { value: unknown } }))
vi.mock('~/composables/useCamExtension', () => ({ useCamExtension: () => ({ status: ext.status }) }))
const token = vi.hoisted(() => ({ get: vi.fn<() => string | null>() }))
vi.mock('~/composables/useCamHostToken', () => ({ getCamHostToken: token.get }))

const TileStub = {
  name: 'CamLiveTile',
  props: { roomId: String, label: String, autoConnect: Boolean, getToken: Function },
  template: '<div class="tile-stub">{{ roomId }} {{ label }}</div>',
}

async function mountView() {
  return mountSuspended(KioskCamView, { global: { stubs: { CamLiveTile: TileStub } } })
}

describe('KioskCamView', () => {
  beforeEach(() => {
    ext.status = ref(null)
    token.get.mockReset()
  })

  it('担当カメラが無ければ案内だけを出す', async () => {
    const w = await mountView()
    expect(w.find('[data-testid="kiosk-cam-none"]').exists()).toBe(true)
    expect(w.find('.tile-stub').exists()).toBe(false)
  })

  it('担当カメラを自動で繋ぐタイルで出し、入室には拠点 PC の鍵を使う (無ければ案内の文言で失敗)', async () => {
    const w = await mountView()
    ext.status.value = { assigned: { id: 'cam-1', name: '北九州' } }
    await nextTick()
    const tile = w.findComponent(TileStub)
    expect(tile.text()).toBe('cam-1 北九州')
    expect(tile.props('autoConnect')).toBe(true)
    const getToken = tile.props('getToken') as () => Promise<string>

    token.get.mockReturnValue('cam.host.jwt')
    await expect(getToken()).resolves.toBe('cam.host.jwt')
    token.get.mockReturnValue(null)
    await expect(getToken()).rejects.toThrow(CAM_HOST_TOKEN_MISSING_MESSAGE)
  })

  it('拡張の返事が抜けても (状態が null・担当なし) タイルを外さず、担当が替わったときだけ差し替える', async () => {
    ext.status = ref({ assigned: { id: 'cam-1', name: '北九州' } })
    const w = await mountView()
    const first = w.findComponent(TileStub)
    expect(first.text()).toBe('cam-1 北九州')

    ext.status.value = null
    await nextTick()
    ext.status.value = { assigned: null }
    await nextTick()
    // 同じ担当が戻ってきても作り直さない
    ext.status.value = { assigned: { id: 'cam-1', name: '北九州' } }
    await nextTick()
    expect(w.findComponent(TileStub).vm).toBe(first.vm)

    // 名前だけ変わったら載せ替え、別のカメラになったら差し替える
    ext.status.value = { assigned: { id: 'cam-1', name: '北九州 本社' } }
    await nextTick()
    expect(w.findComponent(TileStub).text()).toBe('cam-1 北九州 本社')
    ext.status.value = { assigned: { id: 'cam-2', name: '大阪' } }
    await nextTick()
    expect(w.findComponent(TileStub).text()).toBe('cam-2 大阪')
  })
})
