// 拠点カメラの録画の「拠点・カメラを足す手順」: 表示だけの部品。5 つの手順と配布物のリンクが出ること。
import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import CamSetupGuide from '~/components/CamSetupGuide.vue'

describe('CamSetupGuide', () => {
  it('折りたたみで 5 つの手順を出す', async () => {
    const w = await mountSuspended(CamSetupGuide)
    const root = w.find('[data-testid="cam-setup-guide"]')
    expect(root.element.tagName).toBe('DETAILS')
    expect(root.attributes('open')).toBeUndefined()
    for (const id of ['tunnel', 'vpc', 'binding', 'extension', 'live']) {
      expect(w.find(`[data-testid="cam-setup-guide-${id}"]`).exists()).toBe(true)
    }
  })

  it('binding 名は CAM_… で、VPC Service の名前ではないと書く', async () => {
    const w = await mountSuspended(CamSetupGuide)
    const text = w.find('[data-testid="cam-setup-guide-binding"]').text()
    expect(text).toContain('CAM_…')
    expect(text).toContain('VPC Service の名前')
  })

  it('cloudflared と alc-cam.msi の最新版へのリンクを新しいタブで開く', async () => {
    const w = await mountSuspended(CamSetupGuide)
    const hrefs = w.findAll('a').map(a => a.attributes('href'))
    expect(hrefs).toEqual([
      'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.msi',
      'https://github.com/ippoan/alc-cam/releases/latest/download/alc-cam.msi',
    ])
    for (const a of w.findAll('a')) {
      expect(a.attributes('target')).toBe('_blank')
      expect(a.attributes('rel')).toBe('noopener')
    }
  })
})
