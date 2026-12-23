// ハンバーガーメニューの共通部品 (運行者の画面の縦・横と、運行管理者・点呼受付の席の画面)
import { describe, it, expect } from 'vitest'
import { nextTick } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import AppHamburgerMenu from '~/components/AppHamburgerMenu.vue'
import { BIOMETRIC_REGISTER_ITEMS, DEVICE_SETTINGS_ITEM, flatMenuItems, PENDING_ITEMS, VEIN_PROFILE_ITEM } from '~/utils/menu-items'

const ITEMS = [DEVICE_SETTINGS_ITEM, ...BIOMETRIC_REGISTER_ITEMS, VEIN_PROFILE_ITEM, ...PENDING_ITEMS]
/** 組のあるメニュー */
const GROUPED = [DEVICE_SETTINGS_ITEM, { label: '登録', children: BIOMETRIC_REGISTER_ITEMS }, { label: '承認待ち', children: PENDING_ITEMS }]

async function mountMenu(props: Record<string, unknown> = {}, slots: Record<string, string> = {}) {
  return mountSuspended(AppHamburgerMenu, { props: { items: ITEMS, ...props }, slots, attachTo: document.body })
}

describe('AppHamburgerMenu', () => {
  const labels = (w: Awaited<ReturnType<typeof mountMenu>>) => w.find('.absolute.right-0').findAll('button').map(b => b.text())
  const group = (w: Awaited<ReturnType<typeof mountMenu>>, label: string) => w.findAll('[data-menu-group]').find(b => b.text() === label)!

  it('★ 組は名前だけを出し、1 回押すとその場で開く。もう 1 回押すと閉じ、開くのは 1 つだけ', async () => {
    const w = await mountMenu({ items: GROUPED, open: true, testidPrefix: 'm' })
    expect(labels(w)).toEqual(['デバイス設定', '登録', '承認待ち'])
    await group(w, '登録').trigger('click')
    expect(labels(w)).toEqual(['デバイス設定', '登録', '顔の登録', '指静脈の登録', '承認待ち'])
    expect(group(w, '登録').attributes('aria-expanded')).toBe('true')
    await group(w, '承認待ち').trigger('click')
    expect(labels(w)).toEqual(['デバイス設定', '登録', '承認待ち', '未承認の指静脈', '未承認の顔'])
    // 組を押しただけでは何も選ばず、メニューも閉じない
    expect(w.emitted('select')).toBeUndefined()
    await group(w, '承認待ち').trigger('click')
    expect(labels(w)).toEqual(['デバイス設定', '登録', '承認待ち'])
    await group(w, '登録').trigger('click')
    await w.find('[data-testid="m-vein-register"]').trigger('click')
    expect(w.emitted('select')).toEqual([['vein_register']])
    w.unmount()
  })

  it('★ メニューを開くたびに、組は全部閉じている (いまの画面が組の中にあっても)', async () => {
    const w = await mountMenu({ items: GROUPED, activeKey: 'face_pending', testidPrefix: 'm' })
    await w.find('[data-testid="m-button"]').trigger('click')
    expect(labels(w)).toEqual(['デバイス設定', '登録', '承認待ち'])
    await group(w, '承認待ち').trigger('click')
    expect(labels(w)).toContain('未承認の顔')
    await w.find('[data-testid="m-button"]').trigger('click')
    expect(w.find('.absolute.right-0').exists()).toBe(false)
    await w.find('[data-testid="m-button"]').trigger('click')
    expect(labels(w)).toEqual(['デバイス設定', '登録', '承認待ち'])
    w.unmount()
  })

  it('★ 共通の項目表', () => {
    expect(flatMenuItems(GROUPED).map(i => i.label)).toEqual(['デバイス設定', '顔の登録', '指静脈の登録', '未承認の指静脈', '未承認の顔'])
    expect(DEVICE_SETTINGS_ITEM).toEqual({ key: 'device', label: 'デバイス設定' })
  })

  it('★ 押すと開き、項目を選ぶと select を出して閉じる', async () => {
    const w = await mountMenu({ testidPrefix: 'm' })
    expect(w.find('.absolute.right-0').exists()).toBe(false)
    await w.find('[data-testid="m-button"]').trigger('click')
    const labels = w.find('.absolute.right-0').findAll('button').map(b => b.text())
    expect(labels).toEqual(['デバイス設定', '顔の登録', '指静脈の登録', '指静脈の診断', '未承認の指静脈', '未承認の顔'])
    await w.find('[data-testid="m-vein-pending"]').trigger('click')
    expect(w.emitted('select')).toEqual([['vein_pending']])
    expect(w.emitted('update:open')!.at(-1)).toEqual([false])
    w.unmount()
  })

  it('選んでいる項目を強調し、highlighted でアイコンを点灯する', async () => {
    const w = await mountMenu({ open: true, activeKey: 'device', highlighted: true, testidPrefix: 'm' })
    expect(w.find('[data-testid="m-device"]').classes()).toContain('bg-blue-50')
    expect(w.find('[data-testid="m-vein-register"]').classes()).not.toContain('bg-blue-50')
    expect(w.find('[data-testid="m-button"]').classes()).toContain('bg-blue-600')
    w.unmount()
  })

  it('compact は小さめのアイコン、panelClass は一覧の箱に付く。testidPrefix が無ければ data-testid を付けない', async () => {
    const w = await mountMenu({ open: true, compact: true, panelClass: 'w-52' })
    expect(w.find('svg').classes()).toContain('w-5')
    expect(w.find('.absolute.right-0').classes()).toContain('w-52')
    expect(w.find('[data-testid]').exists()).toBe(false)
    w.unmount()
  })

  it('before / after の slot を項目の前後に描く', async () => {
    const w = await mountMenu({ open: true }, { before: '<p class="b">前</p>', after: '<p class="a">後</p>' })
    const html = w.find('.absolute.right-0').html()
    expect(html.indexOf('前')).toBeLessThan(html.indexOf('デバイス設定'))
    expect(html.indexOf('後')).toBeGreaterThan(html.indexOf('未承認の指静脈'))
    w.unmount()
  })

  it('外側をクリックすると閉じ、内側のクリックでは閉じない。閉じているときは何もしない', async () => {
    const w = await mountMenu({ open: true, 'onUpdate:open': (v: boolean) => w.setProps({ open: v }) })
    w.find('.absolute.right-0').element.dispatchEvent(new Event('click', { bubbles: true }))
    await nextTick()
    expect(w.emitted('update:open')).toBeUndefined()
    document.body.dispatchEvent(new Event('click', { bubbles: true }))
    await nextTick()
    expect(w.emitted('update:open')).toEqual([[false]])
    document.body.dispatchEvent(new Event('click', { bubbles: true }))
    await nextTick()
    expect(w.emitted('update:open')).toHaveLength(1)
    w.unmount()
  })
})
