import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'

// スピーカーの無い機体 (ESP32-C6) のカードの音を、画面が代わりに鳴らす
type EventHandler = (name: string, args: string[]) => void
const handlers: EventHandler[] = []
const deviceInfo = ref<{ ver: string | null, flavor: string | null } | null>(null)
mockNuxtImport('useVeinSerial', () => () => ({ deviceInfo, onEvent: (cb: EventHandler) => { handlers.push(cb) } }))

const sound = vi.hoisted(() => ({ ok: vi.fn(), ng: vi.fn() }))
vi.mock('~/utils/chime', () => ({ playCardOk: sound.ok, playCardNg: sound.ng }))

function emit(name: string, args: string[] = []) {
  for (const h of handlers) h(name, args)
}

describe('useSilentDeviceCardSound', () => {
  beforeEach(async () => {
    handlers.length = 0
    sound.ok.mockClear()
    sound.ng.mockClear()
    deviceInfo.value = { ver: '0.1.0', flavor: 'timecard-c6' }
    vi.resetModules()
    const { useSilentDeviceCardSound } = await import('~/composables/useSilentDeviceCardSound')
    useSilentDeviceCardSound().start()
    useSilentDeviceCardSound().start()
  })

  it('★ C6 でカードを読んだら、2 度 start しても 1 回だけ鳴らす', () => {
    emit('TIMECARD', ['card_id=0123456789ABCDEF', 'card_kind=felica_idm'])
    expect(sound.ok).toHaveBeenCalledTimes(1)
    expect(sound.ng).not.toHaveBeenCalled()
  })

  it('★ 免許証は NFC_LICENSE と TIMECARD の 2 行が出ても 1 回だけ鳴らす', () => {
    emit('NFC_LICENSE', ['issue=20200101', 'expiry=20250101'])
    emit('TIMECARD', ['card_id=2020010120250101', 'card_kind=license'])
    expect(sound.ok).toHaveBeenCalledTimes(1)
  })

  it('2 枚重なりは断った音を鳴らす', () => {
    emit('NFC_MULTI_CARD')
    expect(sound.ng).toHaveBeenCalledTimes(1)
    expect(sound.ok).not.toHaveBeenCalled()
  })

  it.each([
    ['スピーカーのある機体', { ver: '0.1.9', flavor: 'timecard-vein-gps' }],
    ['FLAVOR を名乗らない機体', { ver: '0.1.0', flavor: null }],
    ['名乗りがまだ', null],
  ])('★ %s では鳴らさない', (_label, info) => {
    deviceInfo.value = info
    emit('TIMECARD')
    emit('NFC_MULTI_CARD')
    expect(sound.ok).not.toHaveBeenCalled()
    expect(sound.ng).not.toHaveBeenCalled()
  })
})
