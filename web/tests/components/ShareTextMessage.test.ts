import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import ShareTextMessage from '~/components/ShareTextMessage.vue'

// 画面共有で管理者から届いた文字 1 件。長いコマンドを写し間違えずに渡すための「コピー」
const TEXT = '  dir C:\\logs\n  type a.txt > b.txt \n'
const writeText = vi.fn()
const result = (w: Awaited<ReturnType<typeof mountSuspended>>) => w.find('[data-testid="share-text-copy-result"]')

beforeEach(() => {
  writeText.mockReset().mockResolvedValue(undefined)
  vi.stubGlobal('navigator', { clipboard: { writeText } })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('ShareTextMessage', () => {
  it('★ 改行と前後の空白をそのまま出し、そのままコピーする。「コピーしました」は数秒で消える', async () => {
    const w = await mountSuspended(ShareTextMessage, { props: { text: TEXT } })
    vi.useFakeTimers()
    const body = w.find('[data-testid="share-text-body"]')
    expect(body.element.textContent).toBe(TEXT)
    expect(body.classes()).toContain('whitespace-pre-wrap')
    expect(result(w).exists()).toBe(false)
    await w.find('[data-testid="share-text-copy"]').trigger('click')
    await flushPromises()
    expect(writeText).toHaveBeenCalledWith(TEXT)
    expect(result(w).text()).toBe('コピーしました')
    await vi.advanceTimersByTimeAsync(3000)
    expect(result(w).exists()).toBe(false)
    w.unmount()
  })

  it('★ 断られたら、文字を選んだ状態にして Ctrl+C を案内する', async () => {
    writeText.mockRejectedValue(new Error('NotAllowedError'))
    const select = vi.fn()
    vi.spyOn(window, 'getSelection').mockReturnValue({ selectAllChildren: select } as unknown as Selection)
    const w = await mountSuspended(ShareTextMessage, { props: { text: TEXT } })
    await w.find('[data-testid="share-text-copy"]').trigger('click')
    await flushPromises()
    expect(select).toHaveBeenCalledWith(w.find('[data-testid="share-text-body"]').element)
    expect(result(w).text()).toBe('Ctrl+C でコピーしてください')
    w.unmount()
  })
})
