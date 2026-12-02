import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { computed, ref } from 'vue'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import TenkoDeskInstall from '~/components/TenkoDeskInstall.vue'

const state = {
  canInstall: ref(false),
  standalone: ref(false),
  nameConfirmed: ref(true),
  confirmName: vi.fn(),
  install: vi.fn(async () => true),
}

mockNuxtImport('useInstallPrompt', () => () => ({
  canInstall: computed(() => state.canInstall.value),
  standalone: state.standalone,
  nameConfirmed: state.nameConfirmed,
  confirmName: state.confirmName,
  install: state.install,
}))

const savedClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')

function installClipboard(writeText: () => Promise<void>) {
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: vi.fn(writeText) } })
}

describe('TenkoDeskInstall', () => {
  beforeEach(() => {
    state.canInstall.value = false
    state.standalone.value = false
    state.nameConfirmed.value = true
    state.confirmName.mockClear()
    state.install.mockClear()
  })

  afterEach(() => {
    if (savedClipboard) Object.defineProperty(navigator, 'clipboard', savedClipboard)
    else delete (navigator as { clipboard?: unknown }).clipboard
  })

  it('ブラウザのタブで入れられないとき (既に入っている等) は何も出さない', async () => {
    const w = await mountSuspended(TenkoDeskInstall)
    expect(w.find('[data-testid="tenko-desk-install"]').exists()).toBe(false)
    expect(w.find('[data-testid="tenko-desk-reinstall"]').exists()).toBe(false)
  })

  it('★ ブラウザのタブで入れられるときは「点呼受付をアプリとして入れる」が出て、押すと install', async () => {
    state.canInstall.value = true
    const w = await mountSuspended(TenkoDeskInstall)
    const b = w.find('[data-testid="tenko-desk-install"]')
    expect(b.text()).toBe('点呼受付をアプリとして入れる')
    await b.trigger('click')
    expect(state.install).toHaveBeenCalledTimes(1)
  })

  it('アプリの窓で名前を確かめ済みなら何も出さない (入れるボタンも出さない)', async () => {
    state.standalone.value = true
    state.canInstall.value = true
    const w = await mountSuspended(TenkoDeskInstall)
    expect(w.find('[data-testid="tenko-desk-reinstall"]').exists()).toBe(false)
    expect(w.find('[data-testid="tenko-desk-install"]').exists()).toBe(false)
  })

  it('★ アプリの窓で名前が未確認なら入れ直しの手順と開くアドレスを出し、閉じると confirmName', async () => {
    state.standalone.value = true
    state.nameConfirmed.value = false
    const w = await mountSuspended(TenkoDeskInstall)
    const box = w.find('[data-testid="tenko-desk-reinstall"]')
    expect(box.text()).toContain('IT点呼 をアンインストール')
    expect(box.text()).toContain(`${window.location.origin}/?role=tenko_desk`)
    await w.find('[data-testid="tenko-desk-reinstall-dismiss"]').trigger('click')
    expect(state.confirmName).toHaveBeenCalledTimes(1)
  })

  it('★ アドレスをコピーできたら「コピーしました」', async () => {
    state.standalone.value = true
    state.nameConfirmed.value = false
    installClipboard(async () => {})
    const w = await mountSuspended(TenkoDeskInstall)
    await w.find('[data-testid="tenko-desk-reinstall-copy"]').trigger('click')
    await flushPromises()
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(`${window.location.origin}/?role=tenko_desk`)
    expect(w.text()).toContain('コピーしました')
  })

  it('コピーできなければ手で入力するよう出す', async () => {
    state.standalone.value = true
    state.nameConfirmed.value = false
    installClipboard(async () => { throw new Error('denied') })
    const w = await mountSuspended(TenkoDeskInstall)
    await w.find('[data-testid="tenko-desk-reinstall-copy"]').trigger('click')
    await flushPromises()
    expect(w.text()).toContain('コピーできませんでした')
  })
})
