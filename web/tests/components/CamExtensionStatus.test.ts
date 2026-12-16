// 点呼画面の「カメラ配信」: 拡張の cam_status を数秒ごとに 1 行で出し、押すと詳細と cam_control の操作。
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import CamExtensionStatus from '~/components/CamExtensionStatus.vue'
import { defineComponent, h, nextTick } from 'vue'
import { POLL_MS, jstMinuteLabel, rankLabel, summaryLabel, useCamExtension, parseStatusReply, tokenLabel, updateLabel, viewersLabel, type CamExtensionStatus } from '~/composables/useCamExtension'
import { ALC_CAM_EXTENSION_ID } from '~/utils/alc-cam-extension'

const NOW = Date.parse('2026-10-24T00:00:00Z')

function makeStatus(patch: Partial<CamExtensionStatus> = {}): CamExtensionStatus {
  return {
    version: '0.4.2',
    hostVersion: '0.4.2',
    enabled: true,
    tokenLive: true,
    tokenExp: NOW + 600_000,
    tokenSub: 'alarm:fp1',
    assigned: { id: 'site-1', name: '本社' },
    config: ['本社', 'ok'],
    host: ['起動 (v0.4.2)', 'ok'],
    signal: ['接続済み', 'ok'],
    camera: ['受信中 (H264)', 'ok'],
    viewers: [{ ok: true, message: '接続 (P2P)' }],
    update: ['最新', 'ok'],
    updateState: 'latest',
    updateAt: NOW,
    lastError: null,
    ...patch,
  }
}

type Cb = (response?: unknown) => void
let reply: (msg: { type: string, action?: string }) => unknown
let sendMessage: ReturnType<typeof vi.fn>

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
  vi.setSystemTime(NOW)
  reply = () => ({ ok: true, status: makeStatus() })
  sendMessage = vi.fn((_id: string, msg: { type: string }, cb: Cb) => cb(reply(msg)))
  vi.stubGlobal('chrome', { runtime: { sendMessage, lastError: undefined } })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const text = (w: Awaited<ReturnType<typeof mountSuspended>>, id: string) => w.find(`[data-testid="${id}"]`)

describe('CamExtensionStatus', () => {
  it('chrome.runtime が無いブラウザでは何も出さず、拡張に送らない', async () => {
    vi.stubGlobal('chrome', undefined)
    const w = await mountSuspended(CamExtensionStatus)
    expect(text(w, 'cam-ext-status').exists()).toBe(false)
    w.unmount()
    expect(sendMessage).not.toHaveBeenCalled()
  })

  it('1 行を出し、押すと詳細 (版・鍵の sub・担当カメラ・host 更新の時刻は JST)。POLL_MS ごとに取り直す', async () => {
    const w = await mountSuspended(CamExtensionStatus)
    await flushPromises()
    expect(sendMessage).toHaveBeenCalledWith(ALC_CAM_EXTENSION_ID, { type: 'cam_status' }, expect.any(Function))
    expect(text(w, 'cam-ext-summary').text()).toBe('カメラ配信:配信中・本社・見る人 1')
    expect(text(w, 'cam-ext-detail').exists()).toBe(false)
    // 1 行の要約はロールタブ行の中で次の行へ折り返して全幅。詳細も全幅
    expect(text(w, 'cam-ext-status').classes()).toContain('basis-full')
    expect(text(w, 'cam-ext-status').classes()).not.toContain('shrink-0')
    await text(w, 'cam-ext-summary').trigger('click')
    expect(text(w, 'cam-ext-detail').classes()).toEqual(expect.arrayContaining(['left-0', 'right-0']))
    expect(text(w, 'cam-ext-detail').classes()).not.toContain('w-80')
    expect(text(w, 'cam-ext-summary').attributes('aria-expanded')).toBe('true')
    const body = w.text()
    expect(body).toContain('拡張 v0.4.2・host v0.4.2')
    expect(body).toContain('alarm:fp1')
    expect(body).toContain('本社 (site-1)')
    expect(body).toContain('1 人: 接続 (P2P) 1 人')
    // latest は拡張の文言に確認の時刻が入っているので、時刻を足さない (二重に出さない)
    expect(body).toContain('最新')
    expect(body).not.toContain('(10/24 09:00)')
    expect(text(w, 'cam-ext-toggle').text()).toBe('停止')
    expect(text(w, 'cam-ext-error').exists()).toBe(false)

    reply = () => ({ ok: true, status: makeStatus({ hostVersion: '', assigned: null, config: ['担当カメラ待ち', 'warn'], lastError: { message: 'host: 終了', at: NOW } }) })
    vi.advanceTimersByTime(POLL_MS)
    await flushPromises()
    expect(w.text()).toContain('担当カメラ待ち')
    expect(w.text()).not.toContain('host v')
    expect(text(w, 'cam-ext-error').text()).toBe('host: 終了')

    const calls = sendMessage.mock.calls.length
    w.unmount()
    vi.advanceTimersByTime(POLL_MS * 2)
    expect(sendMessage.mock.calls.length).toBe(calls)
  })

  it('★ カメラが 1 台も無い PC は 1 行を出さず、小さなアイコンだけ (押すと詳細)', async () => {
    reply = () => ({ ok: true, status: makeStatus({ assigned: null, config: ['この端末の担当カメラがありません', ''], signal: ['配るカメラなし', ''] }) })
    const w = await mountSuspended(CamExtensionStatus)
    await flushPromises()
    expect(text(w, 'cam-ext-summary').exists()).toBe(false)
    const icon = text(w, 'cam-ext-icon')
    expect(icon.attributes('title')).toBe('カメラ配信: この端末の担当カメラがありません')
    expect(icon.attributes('aria-expanded')).toBe('false')
    // 更新ボタンの横に並ぶ: 行の中で縮まず、次の行へ折り返さない。詳細は右端に揃えた幅固定 (画面外に出さない)
    const root = text(w, 'cam-ext-status').classes()
    expect(root).toContain('shrink-0')
    expect(root).not.toContain('basis-full')
    await icon.trigger('click')
    const detail = text(w, 'cam-ext-detail').classes()
    expect(detail).toEqual(expect.arrayContaining(['right-0', 'w-80', 'max-w-[calc(100vw-2rem)]']))
    expect(detail).not.toContain('left-0')
    expect(text(w, 'cam-ext-icon').attributes('aria-expanded')).toBe('true')
    w.unmount()
  })

  it('担当カメラが無くても警告 (取得の失敗・パスワード待ち) なら 1 行のまま。点は警告・普通・正常で色を分ける', async () => {
    reply = () => ({ ok: true, status: makeStatus({ assigned: null, config: ['担当カメラ待ち', 'warn'] }) })
    const w = await mountSuspended(CamExtensionStatus)
    await flushPromises()
    expect(text(w, 'cam-ext-icon').exists()).toBe(false)
    expect(text(w, 'cam-ext-summary').find('.bg-amber-500').exists()).toBe(true)
    // 待機中は ok、停止中は warn。普通の色 ('') は灰色の点 (1 行で出るのは担当があるときだけ)
    reply = () => ({ ok: true, status: makeStatus({ viewers: [], camera: ['-', ''], host: ['-', ''] }) })
    vi.advanceTimersByTime(POLL_MS)
    await flushPromises()
    expect(text(w, 'cam-ext-summary').find('.bg-green-500').exists()).toBe(true)
    w.unmount()
  })

  describe('拡張が入っていないパソコンの Chrome', () => {
    const desktop = { mobile: false, brands: [{ brand: 'Google Chrome' }] }
    beforeEach(() => {
      Object.defineProperty(navigator, 'userAgentData', { value: desktop, configurable: true })
    })
    afterEach(() => {
      Object.defineProperty(navigator, 'userAgentData', { value: undefined, configurable: true })
    })

    it('★ 送る口が無ければ小さなアイコンだけ出し、押すと入れ方 (MSI のリンク)。× で閉じる', async () => {
      vi.stubGlobal('chrome', undefined)
      const w = await mountSuspended(CamExtensionStatus)
      await flushPromises()
      expect(text(w, 'cam-ext-status').exists()).toBe(false)
      expect(text(w, 'cam-ext-install').exists()).toBe(false)
      // 更新ボタンの横に並ぶアイコン: 折り返さない。入れ方は右端に揃えた幅固定
      expect(text(w, 'cam-ext-missing').classes()).toContain('shrink-0')
      expect(text(w, 'cam-ext-missing').classes()).not.toContain('basis-full')
      await text(w, 'cam-ext-missing-icon').trigger('click')
      const install = text(w, 'cam-ext-install')
      expect(install.classes()).toEqual(expect.arrayContaining(['right-0', 'w-80', 'max-w-[calc(100vw-2rem)]']))
      expect(install.text()).toContain('拡張 alc-cam が入っていません')
      expect(install.text()).toContain('chrome://extensions')
      expect(text(w, 'cam-ext-msi').attributes('href')).toBe('https://github.com/ippoan/alc-cam/releases/latest/download/alc-cam.msi')
      // 32 ビットの Windows (Windows 7 の PC 等) は別の MSI
      expect(text(w, 'cam-ext-msi-x86').attributes('href')).toBe('https://github.com/ippoan/alc-cam/releases/latest/download/alc-cam-x86.msi')
      await text(w, 'cam-ext-install-close').trigger('click')
      expect(text(w, 'cam-ext-install').exists()).toBe(false)
      w.unmount()
      expect(sendMessage).not.toHaveBeenCalled()
    })

    it('拡張が答えない・古い ({ ok: false }) ときも入れ方のアイコン', async () => {
      reply = () => ({ ok: false })
      const w = await mountSuspended(CamExtensionStatus)
      await flushPromises()
      expect(text(w, 'cam-ext-missing').exists()).toBe(true)
      w.unmount()
    })

    it('拡張が入っていればアイコンは出さない', async () => {
      const w = await mountSuspended(CamExtensionStatus)
      await flushPromises()
      expect(text(w, 'cam-ext-missing').exists()).toBe(false)
      expect(text(w, 'cam-ext-status').exists()).toBe(true)
      w.unmount()
    })
  })

  it('拡張が無い・古い拡張 ({ ok: false }) では何も出さない', async () => {
    reply = () => ({ ok: false })
    const w = await mountSuspended(CamExtensionStatus)
    await flushPromises()
    expect(text(w, 'cam-ext-status').exists()).toBe(false)
  })

  it('外側のクリック・Esc・× でも閉じる (中のクリックでは閉じない)', async () => {
    const w = await mountSuspended(CamExtensionStatus, { attachTo: document.body })
    await flushPromises()
    const open = async () => {
      await text(w, 'cam-ext-summary').trigger('click')
      expect(text(w, 'cam-ext-detail').exists()).toBe(true)
    }

    await open()
    text(w, 'cam-ext-detail').element.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await nextTick()
    expect(text(w, 'cam-ext-detail').exists()).toBe(true)
    document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await nextTick()
    expect(text(w, 'cam-ext-detail').exists()).toBe(false)

    // 閉じている間の外側のクリック・Esc 以外のキーは何もしない
    document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await open()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
    await nextTick()
    expect(text(w, 'cam-ext-detail').exists()).toBe(true)
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await nextTick()
    expect(text(w, 'cam-ext-detail').exists()).toBe(false)

    await open()
    await text(w, 'cam-ext-close').trigger('click')
    expect(text(w, 'cam-ext-detail').exists()).toBe(false)
    w.unmount()
  })

  it('もう一度押すと閉じる', async () => {
    const w = await mountSuspended(CamExtensionStatus)
    await flushPromises()
    await text(w, 'cam-ext-summary').trigger('click')
    await text(w, 'cam-ext-summary').trigger('click')
    expect(text(w, 'cam-ext-detail').exists()).toBe(false)
    expect(text(w, 'cam-ext-summary').attributes('aria-expanded')).toBe('false')
  })

  it('停止 (確かめてから)/開始・更新確認・取り直しのボタンで cam_control を送り、結果と新しい状態を出す', async () => {
    const w = await mountSuspended(CamExtensionStatus)
    await flushPromises()
    await text(w, 'cam-ext-summary').trigger('click')

    // 停止は確かめる。「やめる」なら送らない
    const before = sendMessage.mock.calls.length
    await text(w, 'cam-ext-toggle').trigger('click')
    expect(text(w, 'cam-ext-confirm').exists()).toBe(true)
    await text(w, 'cam-ext-confirm-cancel').trigger('click')
    expect(text(w, 'cam-ext-confirm').exists()).toBe(false)
    expect(sendMessage.mock.calls.length).toBe(before)

    reply = msg => (msg.type === 'cam_control'
      ? { ok: true, message: '停止しました', status: makeStatus({ enabled: false }) }
      : { ok: true, status: makeStatus({ enabled: false }) })
    await text(w, 'cam-ext-toggle').trigger('click')
    await text(w, 'cam-ext-confirm-stop').trigger('click')
    await flushPromises()
    expect(text(w, 'cam-ext-confirm').exists()).toBe(false)
    expect(text(w, 'cam-ext-summary').text()).toContain('停止中')
    expect(sendMessage).toHaveBeenLastCalledWith(ALC_CAM_EXTENSION_ID, { type: 'cam_control', action: 'stop' }, expect.any(Function))
    expect(text(w, 'cam-ext-result').text()).toBe('停止しました')
    expect(text(w, 'cam-ext-toggle').text()).toBe('開始')

    reply = () => ({ ok: true, status: makeStatus({ enabled: false }) }) // message 無し
    await text(w, 'cam-ext-toggle').trigger('click')
    await flushPromises()
    expect(sendMessage).toHaveBeenLastCalledWith(ALC_CAM_EXTENSION_ID, { type: 'cam_control', action: 'start' }, expect.any(Function))
    expect(text(w, 'cam-ext-result').text()).toBe('')

    await text(w, 'cam-ext-update').trigger('click')
    await flushPromises()
    expect(sendMessage).toHaveBeenLastCalledWith(ALC_CAM_EXTENSION_ID, { type: 'cam_control', action: 'update_check' }, expect.any(Function))

    reply = () => ({ ok: false, message: '鍵がありません', status: makeStatus() })
    await text(w, 'cam-ext-refetch').trigger('click')
    await flushPromises()
    expect(sendMessage).toHaveBeenLastCalledWith(ALC_CAM_EXTENSION_ID, { type: 'cam_control', action: 'refetch' }, expect.any(Function))
    expect(text(w, 'cam-ext-result').classes()).toContain('text-red-600')
    expect(text(w, 'cam-ext-result').text()).toBe('鍵がありません')

    // 応答が無くなった (拡張が外された)
    sendMessage.mockImplementation((_id: string, _msg: unknown, cb: Cb) => cb())
    await text(w, 'cam-ext-refetch').trigger('click')
    await flushPromises()
    expect(text(w, 'cam-ext-status').exists()).toBe(false)
  })

  it('操作中は次の操作を送らない', async () => {
    const w = await mountSuspended(CamExtensionStatus)
    await flushPromises()
    await text(w, 'cam-ext-summary').trigger('click')
    let pending: Cb = () => {}
    sendMessage.mockImplementation((_id: string, _msg: unknown, cb: Cb) => { pending = cb })
    void text(w, 'cam-ext-update').trigger('click')
    await flushPromises()
    expect(text(w, 'cam-ext-refetch').attributes('disabled')).toBeDefined()
    pending({ ok: true, status: makeStatus() })
    await flushPromises()
    expect(text(w, 'cam-ext-refetch').attributes('disabled')).toBeUndefined()
  })
})

describe('useCamExtension', () => {
  const mountComposable = async () => {
    let api!: ReturnType<typeof useCamExtension>
    await mountSuspended(defineComponent({
      setup() {
        api = useCamExtension()
        return () => h('div')
      },
    }))
    return api
  }

  it('操作中・未対応のブラウザでは control を送らない', async () => {
    const api = await mountComposable()
    await flushPromises()
    sendMessage.mockImplementation(() => {})
    void api.control('update_check')
    const before = sendMessage.mock.calls.length
    await api.control('refetch')
    expect(sendMessage.mock.calls.length).toBe(before)
    expect(api.busy.value).toBe('update_check')

    vi.stubGlobal('chrome', undefined)
    const off = await mountComposable()
    await off.control('stop')
    await off.refresh()
    expect(off.supported).toBe(false)
    expect(off.found.value).toBeNull()
  })

  it('parseStatusReply は形が違えば null', () => {
    expect(parseStatusReply(null)).toBeNull()
    expect(parseStatusReply({ ok: true })).toBeNull()
    expect(parseStatusReply({ ok: true, status: null })).toBeNull()
    expect(parseStatusReply({ ok: true, status: { version: 1, enabled: true } })).toBeNull()
    expect(parseStatusReply({ ok: true, status: { version: '0.4.2' } })).toBeNull()
  })

  it('鍵: なし / あり / 期限切れ (sub 無しも)', () => {
    expect(tokenLabel(makeStatus({ tokenExp: 0 }))[1]).toBe('warn')
    expect(tokenLabel(makeStatus())).toEqual([`あり (${jstMinuteLabel(NOW + 600_000)} まで、alarm:fp1)`, 'ok'])
    expect(tokenLabel(makeStatus({ tokenLive: false, tokenSub: '' }))).toEqual([`期限切れ (${jstMinuteLabel(NOW + 600_000)})`, ''])
  })

  it('見る人: なし / 混在', () => {
    expect(viewersLabel(makeStatus({ viewers: [] }))).toEqual(['なし', ''])
    expect(viewersLabel(makeStatus({ viewers: [{ ok: false, message: '接続待ち' }, { ok: false, message: '接続待ち' }] }))).toEqual(['2 人: 接続待ち', ''])
  })

  it('1 行: 停止中 / 担当カメラ待ち / 繋がらない / host・カメラの異常', () => {
    expect(summaryLabel(makeStatus({ enabled: false }))).toEqual(['停止中', 'warn'])
    expect(summaryLabel(makeStatus({ assigned: null, config: ['担当カメラ待ち', 'warn'] }))).toEqual(['担当カメラ待ち', 'warn'])
    // カメラが 1 台も無い PC (拡張 0.5.4〜 は普通の色で返す) は警告にしない
    expect(summaryLabel(makeStatus({ assigned: null, config: ['この端末の担当カメラがありません', ''] }))).toEqual(['この端末の担当カメラがありません', ''])
    expect(summaryLabel(makeStatus({ signal: ['切断', 'warn'] }))).toEqual(['本社・切断', 'warn'])
    expect(summaryLabel(makeStatus({ host: ['停止: crash', 'warn'] }))[1]).toBe('warn')
    expect(summaryLabel(makeStatus({ camera: ['401', 'warn'], viewers: [] }))).toEqual(['配信中・本社・見る人 0', 'warn'])
  })

  it('配信の順位: 1 位 (主)・2 位・待機中。順位を知らない拡張では出さない', () => {
    expect(rankLabel(makeStatus())).toBeNull()
    expect(rankLabel(makeStatus({ rank: 0 }))).toBeNull()
    expect(rankLabel(makeStatus({ rank: 1, standby: false }))).toEqual(['1 位 (主)・配信担当', 'ok'])
    expect(rankLabel(makeStatus({ rank: 2, standby: true }))).toEqual(['2 位・待機中 (上位の端末が配信中)', ''])
    // 1 行: 待機は正常 (ok)、配信中は順位を添える
    expect(summaryLabel(makeStatus({ rank: 2, standby: true, signal: ['待機中 (上位の端末が配信中) — 42s 後に入り直す', 'ok'] }))).toEqual(['待機中 (2 位)・本社', 'ok'])
    expect(summaryLabel(makeStatus({ rank: 1, standby: false }))).toEqual(['配信中 (1 位)・本社・見る人 1', 'ok'])
  })

  it('詳細に配信の順位の行 (0.4.3〜の拡張だけ)', async () => {
    reply = () => ({ ok: true, status: makeStatus({ version: '0.4.3', rank: 2, standby: true, signal: ['待機中 (上位の端末が配信中)', 'ok'] }) })
    const w = await mountSuspended(CamExtensionStatus)
    await flushPromises()
    expect(text(w, 'cam-ext-summary').text()).toBe('カメラ配信:待機中 (2 位)・本社')
    await text(w, 'cam-ext-summary').trigger('click')
    expect(w.text()).toContain('配信の順位')
    expect(w.text()).toContain('2 位・待機中 (上位の端末が配信中)')
    w.unmount()

    reply = () => ({ ok: true, status: makeStatus() })
    const old = await mountSuspended(CamExtensionStatus)
    await flushPromises()
    await text(old, 'cam-ext-summary').trigger('click')
    expect(old.text()).not.toContain('配信の順位')
    old.unmount()
  })

  it('host 更新: 未確認は時刻を付けない', () => {
    expect(updateLabel(makeStatus({ updateAt: 0, update: ['-', ''] }))).toEqual(['-', ''])
    expect(updateLabel(makeStatus({ updateState: 'error', update: ['更新に失敗', 'warn'] }))).toEqual([`更新に失敗 (${jstMinuteLabel(NOW)})`, 'warn'])
  })
})
