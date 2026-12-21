import { describe, it, expect, vi, afterEach } from 'vitest'
import { lineworksLoginUrl, loadLineworksAddress, saveLineworksAddress } from '~/utils/lineworks-login'

describe('lineworksLoginUrl', () => {
  it('auth-worker の LINE WORKS ログインへ、戻り先を同じ origin の役割の画面にして送る', () => {
    const url = lineworksLoginUrl('https://auth.example.test/', 'https://alc.example.test', 'user@example.test', 'manager')
    expect(url).toBe(
      'https://auth.example.test/oauth/lineworks/redirect?address=user%40example.test'
      + '&redirect_uri=https%3A%2F%2Falc.example.test%2F%3Frole%3Dmanager',
    )
  })

  it('★ tab を渡すと戻り先に &tab= を足す (ログイン前のタブへ戻す。Refs yhonda-ohishi-alc/alc-app#676)', () => {
    const url = lineworksLoginUrl('https://auth.example.test', 'https://alc.example.test', 'example.test', 'manager', 'baselines')
    expect(decodeURIComponent(url)).toContain('redirect_uri=https://alc.example.test/?role=manager&tab=baselines')
  })

  it.each([
    ['記号が混ざる', 'baselines&role=admin'],
    ['空', ''],
    ['null', null],
    ['未指定', undefined],
  ])('tab が%s値なら足さない', (_name, tab) => {
    const url = lineworksLoginUrl('https://auth.example.test', 'https://alc.example.test', 'example.test', 'manager', tab)
    expect(url).toBe(
      'https://auth.example.test/oauth/lineworks/redirect?address=example.test'
      + '&redirect_uri=https%3A%2F%2Falc.example.test%2F%3Frole%3Dmanager',
    )
  })

  it('★ keep を渡したときだけ、覚えさせるログインの種類を付ける', () => {
    const url = (keep?: 'tenko_desk' | 'bt_phone') => new URL(lineworksLoginUrl('', 'https://alc.example.test', 'example.test', 'manager', null, keep))
    expect(url().searchParams.has('keep')).toBe(false)
    expect(url('tenko_desk').searchParams.get('keep')).toBe('tenko_desk')
    expect(url('bt_phone').searchParams.get('keep')).toBe('bt_phone')
  })

  it('auth-worker の URL が未設定なら本番の auth-worker を使う', () => {
    expect(lineworksLoginUrl('', 'https://alc.example.test', 'example.test', 'general'))
      .toMatch(/^https:\/\/auth\.ippoan\.org\/oauth\/lineworks\/redirect\?address=example\.test&redirect_uri=/)
  })
})

describe('LINE WORKS のドメイン/メールの保存', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    localStorage.clear()
  })

  it('保存した値を次に読める。保存が無ければ空', () => {
    expect(loadLineworksAddress()).toBe('')
    saveLineworksAddress('user@example.test')
    expect(loadLineworksAddress()).toBe('user@example.test')
  })

  it('localStorage が使えない環境では読みは空・保存は何もしない (投げない)', () => {
    const broken = { getItem: () => { throw new Error('denied') }, setItem: () => { throw new Error('quota') } }
    vi.stubGlobal('localStorage', broken)
    expect(loadLineworksAddress()).toBe('')
    expect(() => saveLineworksAddress('example.test')).not.toThrow()
  })
})
