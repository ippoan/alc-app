import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { h } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import TenkoVideoCall from '~/components/TenkoVideoCall.vue'

// 通話画面の音量 (自分のマイク・相手の音。Refs ippoan/alc-app#870)

type Levels = { mic: number | null, remote: number | null } | null

async function mountCall(audioLevels?: Levels) {
  return await mountSuspended(TenkoVideoCall, {
    props: { localStream: null, remoteStream: null, isPeerConnected: true, isConnected: true, ...(audioLevels === undefined ? {} : { audioLevels }) },
    global: { stubs: { RemoteCamera: true } },
  })
}

const row = (w: Awaited<ReturnType<typeof mountCall>>, key: 'mic' | 'remote') => w.find(`[data-testid="audio-level-${key}"]`)
const warning = (w: Awaited<ReturnType<typeof mountCall>>) => w.find('[data-testid="audio-remote-silent"]')

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('TenkoVideoCall — 音量', () => {
  it('音量を渡されなければ (未指定・null) 何も出さない', async () => {
    const w = await mountCall()
    expect(w.find('[data-testid="audio-levels"]').exists()).toBe(false)
    await w.setProps({ audioLevels: null })
    expect(w.find('[data-testid="audio-levels"]').exists()).toBe(false)
    w.unmount()
  })

  it('★ 自分のマイクと相手の音を棒と dB で出す (-60dB〜0dB を 0〜100%)。開発用の語は出さない', async () => {
    const w = await mountCall({ mic: -30, remote: -6 })
    expect(row(w, 'mic').text()).toContain('自分のマイク')
    expect(row(w, 'mic').text()).toContain('-30 dB')
    expect(row(w, 'mic').find('[data-testid="audio-level-bar"]').attributes('style')).toContain('width: 50%')
    expect(row(w, 'remote').text()).toContain('相手の音')
    expect(row(w, 'remote').text()).toContain('-6 dB')
    expect(row(w, 'remote').find('[data-testid="audio-level-bar"]').attributes('style')).toContain('width: 90%')

    // 範囲の外は 0% と 100% に丸める
    await w.setProps({ audioLevels: { mic: -100, remote: 3 } })
    expect(row(w, 'mic').find('[data-testid="audio-level-bar"]').attributes('style')).toContain('width: 0%')
    expect(row(w, 'remote').find('[data-testid="audio-level-bar"]').attributes('style')).toContain('width: 100%')

    expect(w.text()).not.toMatch(/dBFS|RMS/)
    w.unmount()
  })

  it('★ その音が無いときは「なし」で棒を出さない', async () => {
    const w = await mountCall({ mic: null, remote: null })
    expect(row(w, 'mic').text()).toContain('なし')
    expect(row(w, 'mic').find('[data-testid="audio-level-bar"]').exists()).toBe(false)
    expect(row(w, 'remote').text()).toContain('なし')
    expect(row(w, 'remote').find('[data-testid="audio-level-bar"]').exists()).toBe(false)
    w.unmount()
  })

  it('★ 相手の音が通話開始から 10 秒ずっと -50dB 未満なら「相手の音が届いていません」。一度でも超えたら消える', async () => {
    const w = await mountCall({ mic: -20, remote: -70 })
    await vi.advanceTimersByTimeAsync(9_999)
    expect(warning(w).exists()).toBe(false)
    await w.setProps({ audioLevels: { mic: -20, remote: null } })
    await vi.advanceTimersByTimeAsync(1)
    expect(warning(w).text()).toBe('相手の音が届いていません')
    // 相手の行の横に出す
    expect(row(w, 'remote').find('[data-testid="audio-remote-silent"]').exists()).toBe(true)

    await w.setProps({ audioLevels: { mic: -20, remote: -50 } })
    expect(warning(w).exists()).toBe(false)
    // また静かになっても出し直さない
    await w.setProps({ audioLevels: { mic: -20, remote: -90 } })
    await vi.advanceTimersByTimeAsync(20_000)
    expect(warning(w).exists()).toBe(false)
    w.unmount()
  })

  it('10 秒より前に届けば警告は出ない。通話が終わって (null) 次の通話が始まれば数え直す', async () => {
    const w = await mountCall(null)
    await vi.advanceTimersByTimeAsync(20_000)
    await w.setProps({ audioLevels: { mic: -20, remote: -70 } })
    await vi.advanceTimersByTimeAsync(5_000)
    await w.setProps({ audioLevels: { mic: -20, remote: -40 } })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(warning(w).exists()).toBe(false)

    // 次の通話: 届かないまま 10 秒で警告
    await w.setProps({ audioLevels: null })
    await w.setProps({ audioLevels: { mic: -20, remote: -70 } })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(warning(w).exists()).toBe(true)

    // 警告が出たあと通話が終われば消え、次の通話はまた 10 秒待つ
    await w.setProps({ audioLevels: null })
    await w.setProps({ audioLevels: { mic: -20, remote: -70 } })
    expect(warning(w).exists()).toBe(false)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(warning(w).exists()).toBe(true)
    w.unmount()
  })
})

describe('TenkoVideoCall — 自分の映像の小窓と below-pip', () => {
  it('差し込みが無ければ今までどおり: 小窓は右下・ボタンは下中央', async () => {
    const w = await mountCall()
    expect(w.find('[data-testid="video-call-pip"]').classes()).toEqual(expect.arrayContaining(['absolute', 'bottom-3', 'right-3', 'w-32']))
    expect(w.find('[data-testid="video-call-controls"]').classes()).toEqual(expect.arrayContaining(['absolute', 'left-1/2', 'flex', 'items-center']))
    expect(w.find('[data-testid="video-call-pip-stack"]').classes()).toContain('contents')
  })

  it('★ below-pip を差し込むと画面の下に横一列で右に寄せる: 左から ボタン (横)・差し込み・自分の映像', async () => {
    const w = await mountSuspended(TenkoVideoCall, {
      props: { localStream: null, remoteStream: null, isPeerConnected: true, isConnected: true },
      slots: { 'below-pip': () => h('div', { 'data-testid': 'info' }, '点呼の情報') },
      global: { stubs: { RemoteCamera: true } },
    })
    const row = w.find('[data-testid="video-call-pip-stack"]')
    expect(row.classes()).toEqual(expect.arrayContaining(['absolute', 'bottom-3', 'left-3', 'right-3', 'flex', 'items-end', 'justify-end']))
    expect([...row.element.children].map(c => c.getAttribute('data-testid'))).toEqual(['video-call-controls', 'info', 'video-call-pip'])
    expect(row.find('[data-testid="video-call-pip"]').classes()).not.toContain('absolute')
    const controls = row.find('[data-testid="video-call-controls"]').classes()
    expect(controls).toEqual(expect.arrayContaining(['flex', 'items-center']))
    expect(controls).not.toContain('flex-col')
    expect(controls).not.toContain('absolute')
  })
})
