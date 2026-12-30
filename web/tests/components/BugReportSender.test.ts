import { describe, it, expect, vi, beforeEach } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { ref } from 'vue'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import BugReportSender from '~/components/BugReportSender.vue'

// 全画面の右下の「報告 メール」「報告 LINE WORKS」(同じ部品を channel 違いで置く)。押した瞬間の画面を撮り、文字と画像を送る

const user = ref<{ name: string } | null>(null)
mockNuxtImport('useAuth', () => () => ({ user }))
const shot = vi.hoisted(() => ({ capture: vi.fn(async (): Promise<Blob> => new Blob(['p'], { type: 'image/png' })) }))
vi.mock('~/utils/device-screenshot', () => ({ captureViewport: shot.capture }))
const api = vi.hoisted(() => ({
  send: vi.fn(async (): Promise<{ ok: true } | { ok: false, reason: string }> => ({ ok: true })),
  token: vi.fn(async (_channel: string): Promise<string | null> => 'tok'),
}))
vi.mock('~/utils/bug-report', async (orig) => ({
  ...(await orig<typeof import('~/utils/bug-report')>()),
  sendBugReport: api.send,
  bugReportToken: api.token,
}))

const $ = (sel: string) => document.body.querySelector(`[data-testid="${sel}"]`) as HTMLElement | null
const $$ = (sel: string) => document.body.querySelectorAll(`[data-testid="${sel}"]`)

async function openDialog(channel: 'mail' | 'lineworks' = 'mail') {
  const w = await mountSuspended(BugReportSender, { props: { channel }, attachTo: document.body })
  await w.find(`[data-testid="bug-report-start-${channel}"]`).trigger('click')
  await flushPromises()
  return w
}

function setText(v: string) {
  const ta = $('bug-report-text') as HTMLTextAreaElement
  ta.value = v
  ta.dispatchEvent(new Event('input'))
}

function paste(files: File[]) {
  const ev = new Event('paste', { bubbles: true, cancelable: true }) as ClipboardEvent
  Object.defineProperty(ev, 'clipboardData', { value: { files } })
  $('bug-report-dialog')!.dispatchEvent(ev)
  return ev
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useRealTimers()
  user.value = null
  document.body.innerHTML = ''
  globalThis.URL.createObjectURL = vi.fn(() => `blob:${Math.random()}`)
  globalThis.URL.revokeObjectURL = vi.fn()
})

describe('BugReportSender', () => {
  it('ボタンの文言は channel ごと (「報告 メール」「報告 LINE WORKS」)', async () => {
    const mail = await mountSuspended(BugReportSender, { props: { channel: 'mail' } })
    expect(mail.find('[data-testid="bug-report-start-mail"]').text()).toBe('報告 メール')
    // 携帯の幅では絵だけにし、名前は aria-label に残す
    expect(mail.find('[data-testid="bug-report-start-mail"]').attributes('aria-label')).toBe('報告 メール')
    expect(mail.find('[data-testid="bug-report-start-mail"] span').classes()).toEqual(['hidden', 'sm:inline'])
    mail.unmount()
    const lw = await mountSuspended(BugReportSender, { props: { channel: 'lineworks' } })
    expect(lw.find('[data-testid="bug-report-start-lineworks"]').text()).toBe('報告 LINE WORKS')
    expect(lw.find('[data-testid="bug-report-start-lineworks"]').attributes('aria-label')).toBe('報告 LINE WORKS')
    lw.unmount()
  })

  it('窓の見出しは channel ごと', async () => {
    let w = await openDialog('mail')
    expect($('bug-report-title')!.textContent).toBe('システム管理者にメールで報告')
    w.unmount()
    document.body.innerHTML = ''
    w = await openDialog('lineworks')
    expect($('bug-report-title')!.textContent).toBe('LINE WORKS で報告 (alc報告 <名前> のグループに届きます)')
  })

  it('押すと画面を撮って窓を開き、撮った 1 枚が並ぶ', async () => {
    await openDialog()
    expect(shot.capture).toHaveBeenCalledOnce()
    expect($('bug-report-dialog')).not.toBeNull()
    expect($$('bug-report-image')).toHaveLength(1)
  })

  it('ログインしていれば名前を入れておく', async () => {
    user.value = { name: '本多' }
    await openDialog()
    expect(($('bug-report-reporter') as HTMLInputElement).value).toBe('本多')
  })

  it('撮れなければ案内を出し、画像なしで開く', async () => {
    shot.capture.mockRejectedValueOnce(new Error('x'))
    await openDialog()
    expect($('bug-report-error')!.textContent).toContain('画面を撮れませんでした')
    expect($$('bug-report-image')).toHaveLength(0)
  })

  it('内容が空なら送らない', async () => {
    await openDialog()
    $('bug-report-send')!.click()
    await flushPromises()
    expect(api.send).not.toHaveBeenCalled()
    expect($('bug-report-error')!.textContent).toBe('内容を入力してください')
  })

  it('送れたら窓を閉じて「報告しました」を数秒出す (鍵・画面・画像を渡す)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const w = await openDialog()
    setText('止まった')
    const name = $('bug-report-reporter') as HTMLInputElement
    name.value = '佐藤'
    name.dispatchEvent(new Event('input'))
    await flushPromises()
    $('bug-report-send')!.click()
    await flushPromises()
    expect(api.send).toHaveBeenCalledOnce()
    const [, token, input] = api.send.mock.calls[0] as unknown as [string, string, { text: string, images: Blob[], path: string }]
    expect(token).toBe('tok')
    expect(api.token).toHaveBeenCalledWith('mail')
    expect((input as unknown as { channel: string }).channel).toBe('mail')
    expect(input.text).toBe('止まった')
    expect((input as unknown as { reporter: string }).reporter).toBe('佐藤')
    expect(input.images).toHaveLength(1)
    expect(input.path).toBe(`${location.pathname}${location.search}`)
    expect($('bug-report-dialog')).toBeNull()
    expect(w.find('[data-testid="bug-report-done"]').text()).toBe('システム管理者にメールで報告しました')
    vi.advanceTimersByTime(4000)
    await flushPromises()
    expect(w.find('[data-testid="bug-report-done"]').exists()).toBe(false)
  })

  it('LINE WORKS のボタンは channel=lineworks で送り、送れたら「LINE WORKS で報告しました」', async () => {
    const w = await openDialog('lineworks')
    setText('止まった')
    await flushPromises()
    $('bug-report-send')!.click()
    await flushPromises()
    expect(api.token).toHaveBeenCalledWith('lineworks')
    const [, , input] = api.send.mock.calls[0] as unknown as [string, string, { channel: string }]
    expect(input.channel).toBe('lineworks')
    expect(w.find('[data-testid="bug-report-done"]').text()).toBe('LINE WORKS で報告しました')
  })

  it('断られたら理由を出して窓は残す', async () => {
    api.send.mockResolvedValueOnce({ ok: false, reason: '混雑' })
    await openDialog()
    setText('x')
    await flushPromises()
    $('bug-report-send')!.click()
    await flushPromises()
    expect($('bug-report-error')!.textContent).toBe('送れませんでした (混雑)')
    expect($('bug-report-dialog')).not.toBeNull()
  })

  it('LINE WORKS: 貼り付けた画像を足し、画像でなければ何もしない。5 枚を超えると断る', async () => {
    await openDialog('lineworks')
    const png = () => new File(['a'], 'a.png', { type: 'image/png' })
    expect(paste([new File(['a'], 'a.txt', { type: 'text/plain' })]).defaultPrevented).toBe(false)
    expect(paste([png(), png()]).defaultPrevented).toBe(true)
    await flushPromises()
    expect($$('bug-report-image')).toHaveLength(3)
    paste([png(), png(), png()])
    await flushPromises()
    expect($$('bug-report-image')).toHaveLength(5)
    expect($('bug-report-add-image')).toBeNull()
    expect($('bug-report-error')!.textContent).toBe('画像は 5 枚までです')
  })

  it('ファイルで足せる・× で外せる・やめると閉じて片付ける', async () => {
    await openDialog()
    const input = $('bug-report-file') as HTMLInputElement
    const click = vi.spyOn(input, 'click')
    $('bug-report-add-image')!.click()
    expect(click).toHaveBeenCalled()
    Object.defineProperty(input, 'files', { value: [new File(['a'], 'a.png', { type: 'image/png' })], configurable: true })
    input.dispatchEvent(new Event('change'))
    await flushPromises()
    expect($$('bug-report-image')).toHaveLength(2)
    Object.defineProperty(input, 'files', { value: null, configurable: true })
    input.dispatchEvent(new Event('change'))
    await flushPromises()
    expect($$('bug-report-image')).toHaveLength(2)
    ;($$('bug-report-image-remove')[0] as HTMLElement).click()
    await flushPromises()
    expect($$('bug-report-image')).toHaveLength(1)
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(1)
    $('bug-report-cancel')!.click()
    await flushPromises()
    expect($('bug-report-dialog')).toBeNull()
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2)
  })

  describe('画像のほかのファイル', () => {
    const file = (name: string, size = 2048, type = '') => new File([new Uint8Array(size)], name, { type })
    const names = () => Array.from($$('bug-report-attachment')).map(e => e.textContent!.replace(/\s+/g, ' ').trim())
    const drag = (type: string, types: string[], files: File[] = []) => {
      const ev = new Event(type, { bubbles: true, cancelable: true })
      Object.defineProperty(ev, 'dataTransfer', { value: { types, files } })
      $('bug-report-dialog')!.dispatchEvent(ev)
      return ev
    }

    it('★ 貼り付け: ファイルは名前と大きさを並べ、画像は画像の並びへ。文字だけの貼り付けは止めない', async () => {
      await openDialog()
      expect(paste([]).defaultPrevented).toBe(false)
      const none = new Event('paste', { bubbles: true, cancelable: true })
      $('bug-report-dialog')!.dispatchEvent(none)
      expect(none.defaultPrevented).toBe(false)
      expect(paste([file('a.log'), file('b.png', 10, 'image/png')]).defaultPrevented).toBe(true)
      await flushPromises()
      expect(names()).toEqual(['a.log2.0 KB ×'])
      expect($$('bug-report-image')).toHaveLength(2)
    })

    it('★ 選択・ドロップで足し、× で外し、残りを送る', async () => {
      await openDialog()
      const input = $('bug-report-attachment-input') as HTMLInputElement
      const click = vi.spyOn(input, 'click')
      $('bug-report-add-attachment')!.click()
      expect(click).toHaveBeenCalled()
      Object.defineProperty(input, 'files', { value: [file('a.log')], configurable: true })
      input.dispatchEvent(new Event('change'))
      expect(drag('dragover', ['Files']).defaultPrevented).toBe(true)
      expect(drag('drop', ['Files'], [file('b.csv')]).defaultPrevented).toBe(true)
      // 選んだ文字のドラッグは入力欄に任せる
      expect(drag('drop', ['text/plain']).defaultPrevented).toBe(false)
      await flushPromises()
      expect(names()).toEqual(['a.log2.0 KB ×', 'b.csv2.0 KB ×'])
      ;($$('bug-report-attachment-remove')[0] as HTMLElement).click()
      setText('x')
      await flushPromises()
      $('bug-report-send')!.click()
      await flushPromises()
      const [, , sent] = api.send.mock.calls[0] as unknown as [string, string, { files: File[], images: Blob[] }]
      expect(sent.files.map(f => f.name)).toEqual(['b.csv'])
      expect(sent.images).toHaveLength(1)
    })

    it('★ 付けられない種類・空・大きすぎ (画像と合わせて 12 MB)・6 個目は、足さずに理由を出す', async () => {
      await openDialog()
      const refused = async (f: File) => {
        const before = [names().length, $$('bug-report-image').length]
        paste([f])
        await flushPromises()
        expect([names().length, $$('bug-report-image').length]).toEqual(before)
        return $('bug-report-error')!.textContent
      }
      expect(await refused(file('a.exe'))).toBe('この種類のファイルは付けられません')
      expect(await refused(file('a.bmp', 10, 'image/bmp'))).toBe('この種類のファイルは付けられません')
      expect(await refused(file('a.log', 0))).toBe('空のファイルは付けられません')
      // 自動で撮った写し (1 バイト) と合わせて 12 MB を超える
      expect(await refused(file('a.log', 12 * 1024 * 1024))).toBe('添付が大きすぎます')
      paste([1, 2, 3, 4, 5].map(i => file(`${i}.log`)))
      await flushPromises()
      expect($('bug-report-error')).toBeNull()
      expect($('bug-report-add-attachment')).toBeNull()
      expect(await refused(file('6.log'))).toBe('ファイルは 5 個までです')
    })

    it('★ LINE WORKS には出さない (ドロップも受けない)', async () => {
      await openDialog('lineworks')
      expect($('bug-report-attachments')).toBeNull()
      expect(drag('drop', ['Files'], [file('a.log')]).defaultPrevented).toBe(false)
    })
  })
})
