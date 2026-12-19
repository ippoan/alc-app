import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import ItServerConfig from '~/components/ItServerConfig.vue'
import ItServerPage from '~/pages/it-server.vue'
import { FakeDir, bytes, text } from '../helpers/fake-fs'

// 覚えておく所 (IndexedDB) だけ差し替える。フォルダの読み書きは本物の部品を通す
const store = vi.hoisted(() => ({ dir: undefined as unknown }))
vi.mock('~/utils/it-server-config', async original => ({
  ...await original<typeof import('~/utils/it-server-config')>(),
  loadConfigDir: async () => store.dir,
  saveConfigDir: async (d: unknown) => { store.dir = d },
}))

const ini = (mic: string) => `[DEVICE]\r\nMIC_DEVICE=${mic}\r\n`
const w = window as unknown as { showDirectoryPicker?: unknown }
let dir: FakeDir

async function mount() {
  const c = await mountSuspended(ItServerConfig)
  await flushPromises()
  const click = async (id: string, i = 0) => {
    await c.findAll(`[data-testid="${id}"]`)[i]!.trigger('click')
    await flushPromises()
  }
  const at = (id: string) => c.find(`[data-testid="${id}"]`)
  return { c, click, at }
}
async function takeBackup(m: Awaited<ReturnType<typeof mount>>, label: string) {
  await m.c.find('input').setValue(label)
  await m.c.find('form').trigger('submit')
  await vi.waitFor(() => expect(m.at('message').text()).toContain(label))
}

beforeEach(() => {
  store.dir = undefined
  dir = new FakeDir('Server', { 'server.ini': ini('Realtek') })
  w.showDirectoryPicker = vi.fn(async () => dir)
})
afterEach(() => { delete w.showDirectoryPicker })

describe('ItServerConfig', () => {
  it('対応していないブラウザでは案内だけ出す', async () => {
    delete w.showDirectoryPicker
    const { c, at } = await mount()
    expect(c.text()).toContain('PC の Chrome か Edge')
    expect(at('pick').exists()).toBe(false)
  })

  it('フォルダを選ぶと今のマイクを出し、次から覚えている', async () => {
    const m = await mount()
    expect(m.at('dir').text()).toBe('未選択')
    await m.click('pick')
    expect(m.at('dir').text()).toBe('Server')
    expect(m.at('mic').text()).toBe('Realtek')
    expect((await mount()).at('mic').text()).toBe('Realtek')
  })

  it('選ぶのをやめたら何も変わらない', async () => {
    w.showDirectoryPicker = vi.fn(async () => { throw new DOMException('x', 'AbortError') })
    const m = await mount()
    await m.click('pick')
    expect(m.at('dir').text()).toBe('未選択')
    expect(m.at('error').exists()).toBe(false)
  })

  it('server.ini の無いフォルダは覚えない', async () => {
    dir = new FakeDir('Desktop')
    const m = await mount()
    await m.click('pick')
    expect(m.at('error').text()).toContain('server.ini がありません')
    expect(store.dir).toBeUndefined()
  })

  it('開き直して許可が切れていたら、押して許可する。断られたら案内を出す', async () => {
    store.dir = dir
    dir.permission = 'prompt'
    dir.afterRequest = 'denied'
    const m = await mount()
    expect(m.at('mic').exists()).toBe(false)
    await m.click('allow')
    expect(m.at('error').text()).toContain('許可されませんでした')
    dir.afterRequest = 'granted'
    await m.click('allow')
    expect(m.at('mic').text()).toBe('Realtek')
  })

  it('覚えたフォルダから server.ini が消えていたら知らせる', async () => {
    store.dir = dir
    dir.files.clear()
    expect((await mount()).at('error').text()).toContain('選び直してください')
  })

  it('控えを取り、確かめてから入れ替える', async () => {
    store.dir = dir
    const m = await mount()
    expect(m.c.text()).toContain('控えはまだありません')
    await takeBackup(m, '元')
    dir.files.set('server.ini', bytes(ini('Voice Bridge')))

    await m.click('swap-mic')
    expect(m.at('confirm').text()).toContain('IT点呼を閉じてください')
    await m.click('no')
    expect(m.at('confirm').exists()).toBe(false)
    expect(text(dir.files.get('server.ini')!)).toBe(ini('Voice Bridge'))

    await m.click('swap-mic')
    await m.click('yes')
    await vi.waitFor(() => expect(m.at('message').text()).toContain('入れ替え前'))
    expect(m.at('mic').text()).toBe('Realtek')
    expect(m.c.findAll('[data-testid="item"]')).toHaveLength(2)
  })

  it('全部入れ替える', async () => {
    store.dir = dir
    dir.files.set('master.dat', bytes('A'))
    const m = await mount()
    await takeBackup(m, '元')
    dir.files.set('master.dat', bytes('B'))
    await m.click('restore')
    expect(m.at('confirm').text()).toContain('名簿')
    await m.click('yes')
    await vi.waitFor(() => expect(text(dir.files.get('master.dat')!)).toBe('A'))
  })
})

it('IT点呼の PC の画面に出る', async () => {
  const page = await mountSuspended(ItServerPage)
  expect(page.text()).toContain('IT点呼の設定ファイル')
  expect(page.find('[data-testid="installer"]').attributes('href')).toBe('https://ippoan.github.io/voice-bridge-fw/')
})
