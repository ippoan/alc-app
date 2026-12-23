// 携帯をかざして点呼の判定・設定・携帯の中のカードの記憶 (Refs ippoan/alc-app#1250)
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  isPhoneCard, judgeCompanions, loadPhoneNfcEnabled, needsPhoneNfcConfirm, notePhoneNfcMeasured, parsePhoneNfcAnswer, phoneNfcValueSeconds, rememberPhoneCard, savePhoneNfcEnabled,
  PHONE_CARDS_STORAGE_KEY, PHONE_NFC_STORAGE_KEY,
} from '~/utils/phone-nfc'
import { hasHceCap } from '~/utils/device-line'

const DAY = 24 * 60 * 60 * 1000
const T0 = 1_800_000_000_000
beforeEach(() => localStorage.clear())
afterEach(() => { vi.restoreAllMocks() })

describe('設定', () => {
  it('★ 既定はオフ。オンを保存すると戻る', () => {
    expect(loadPhoneNfcEnabled()).toBe(false)
    savePhoneNfcEnabled(true)
    expect(loadPhoneNfcEnabled()).toBe(true)
    savePhoneNfcEnabled(false)
    expect(loadPhoneNfcEnabled()).toBe(false)
    localStorage.setItem(PHONE_NFC_STORAGE_KEY, 'true')
    expect(loadPhoneNfcEnabled()).toBe(false)
  })
  it('読み書きできない環境でも投げない', () => {
    vi.stubGlobal('localStorage', { getItem: () => { throw new Error('x') }, setItem: () => { throw new Error('x') } })
    savePhoneNfcEnabled(true)
    expect(loadPhoneNfcEnabled()).toBe(false)
    vi.unstubAllGlobals()
  })
})

it('★ 置きっぱなし: 同じ人は、測定が終わってから 60 秒は確かめる', () => {
  expect(needsPhoneNfcConfirm('a', T0)).toBe(false)
  notePhoneNfcMeasured('a', T0)
  expect(needsPhoneNfcConfirm('a', T0 + 59_999)).toBe(true)
  expect(needsPhoneNfcConfirm('a', T0 + 60_000)).toBe(false)
  expect(needsPhoneNfcConfirm('b', T0)).toBe(false)
})

it('EVT PHONE の 50 桁を割る。形が違えば null', () => {
  const hex = '0011223344556677' + '5a' + '01020304' + '1A664F74FA377B48D065D762'
  expect(parsePhoneNfcAnswer([hex])).toEqual({ value: '0011223344556677', status: 0x5A, nonce: '01020304', mac: '1a664f74fa377b48d065d762' })
  for (const bad of [[], [hex.slice(1)], [`${hex}0`], [hex.replace('5a', 'zz')], [hex, 'x']]) expect(parsePhoneNfcAnswer(bad)).toBeNull()
})

it('残り秒は 1〜300。次の値を送るまでとぎれないよう 5 秒延ばす', () => {
  expect(phoneNfcValueSeconds(T0 + 60_000, T0)).toBe(65)
  expect(phoneNfcValueSeconds(T0 - 60_000, T0)).toBe(1)
  expect(phoneNfcValueSeconds(T0 + 600_000, T0)).toBe(300)
})

it('CAPS に HCE が在る機体だけ対応とみなす', () => {
  expect(hasHceCap({ caps: ['CANCEL', 'HCE'] })).toBe(true)
  for (const info of [{ caps: ['CANCEL'] }, {}, null, undefined]) expect(hasHceCap(info)).toBe(false)
})

it('★ 一緒に読めたカードの見きわめ', () => {
  const own = { kind: 'found', employeeId: 'a' } as const
  const other = { kind: 'found', employeeId: 'b' } as const
  const none = { kind: 'not-found' } as const
  // 別の人のカードは、待たずに分かる
  expect(judgeCompanions('a', [undefined, other], false)).toBe('mismatch')
  expect(judgeCompanions('a', [own], false)).toBe('wait')
  expect(judgeCompanions('a', [own, undefined], true)).toBe('wait')
  expect(judgeCompanions('a', [none, own], true)).toBe(1)
  expect(judgeCompanions('a', [none, { kind: 'unavailable' }], true)).toBe(-1)
})

describe('携帯の中のカードを覚える', () => {
  const saved = () => JSON.parse(localStorage.getItem(PHONE_CARDS_STORAGE_KEY)!) as { salt: string, seen: Record<string, [number, number]> }
  /** 別々の 2 回、一緒に読めた */
  const learn = async (id: string, now: number) => {
    await rememberPhoneCard(id, now)
    await rememberPhoneCard(id, now)
  }

  it('★ 1 回だけでは覚えない。別々の 2 回目で覚える。1 回目の控えも番号は残さず、90 日で消える', async () => {
    expect(await rememberPhoneCard('0a1b2c3d4e5f6071', T0)).toBe(false)
    expect(await isPhoneCard('0a1b2c3d4e5f6071', T0)).toBe(false)
    expect(localStorage.getItem(PHONE_CARDS_STORAGE_KEY)!.toLowerCase()).not.toContain('0a1b2c3d4e5f6071')
    // 控えが消えた後は、また 1 回目から
    expect(await rememberPhoneCard('0a1b2c3d4e5f6071', T0 + 90 * DAY)).toBe(false)
    expect(await rememberPhoneCard('0a1b2c3d4e5f6071', T0 + 91 * DAY)).toBe(true)
    expect(await isPhoneCard('0a1b2c3d4e5f6071', T0 + 91 * DAY)).toBe(true)
    expect(await rememberPhoneCard('0a1b2c3d4e5f6071', T0 + 92 * DAY)).toBe(true)
  })

  it('★ 番号は残さず、塩つきのハッシュで残す。大文字小文字は区別しない。見ただけでは何も書かない', async () => {
    expect(await isPhoneCard('0a1b2c3d4e5f6071', T0)).toBe(false)
    expect(localStorage.getItem(PHONE_CARDS_STORAGE_KEY)).toBeNull()
    await learn('0a1b2c3d4e5f6071', T0)
    expect(localStorage.getItem(PHONE_CARDS_STORAGE_KEY)!.toLowerCase()).not.toContain('0a1b2c3d4e5f6071')
    expect(saved().salt).toMatch(/^[0-9a-f]{32}$/)
    expect(await isPhoneCard('0A1B2C3D4E5F6071', T0)).toBe(true)
    expect(await isPhoneCard('ffff', T0)).toBe(false)
  })

  it('★ 90 日使わなければ忘れる。使えば延びる', async () => {
    await learn('A', T0)
    expect(await isPhoneCard('A', T0 + 89 * DAY)).toBe(true)
    expect(await isPhoneCard('A', T0 + 178 * DAY)).toBe(true)
    expect(await isPhoneCard('A', T0 + 268 * DAY)).toBe(false)
  })

  it('★ 最大 500 件。古いものから捨てる', async () => {
    await learn('OLD', T0)
    const { salt, seen } = saved()
    for (let i = 0; i < 499; i++) seen[`h${i}`] = [T0 + 1 + i, 1]
    localStorage.setItem(PHONE_CARDS_STORAGE_KEY, JSON.stringify({ salt, seen }))
    expect(Object.keys(saved().seen)).toHaveLength(500)
    await learn('NEW', T0 + 1000)
    expect(Object.keys(saved().seen)).toHaveLength(500)
    expect(await isPhoneCard('OLD', T0 + 1000)).toBe(false)
    expect(await isPhoneCard('NEW', T0 + 1000)).toBe(true)
  })

  it('同時に 2 枚覚えても、どちらも残る。初めの 1 枚と競ったときは後の塩で始め直す', async () => {
    await learn('A', T0)
    await Promise.all([learn('B', T0), learn('C', T0)])
    for (const id of ['A', 'B', 'C']) expect(await isPhoneCard(id, T0)).toBe(true)
    localStorage.clear()
    await Promise.all([rememberPhoneCard('D', T0), rememberPhoneCard('E', T0)])
    expect(Object.keys(saved().seen)).toHaveLength(1)
  })

  it.each(['{', '1', '{"salt":""}', '{"salt":"a"}', '{"salt":"a","seen":null}', '{"salt":"a","seen":{"x":"y"}}'])('壊れた保存 %s でも投げずに覚え直す', async (raw) => {
    localStorage.setItem(PHONE_CARDS_STORAGE_KEY, raw)
    expect(await isPhoneCard('A', T0)).toBe(false)
    await learn('A', T0)
    expect(await isPhoneCard('A', T0)).toBe(true)
  })

  it('保存できない環境でも投げない', async () => {
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => { throw new Error('x') } })
    await rememberPhoneCard('A', T0)
    expect(await isPhoneCard('A', T0)).toBe(false)
    vi.unstubAllGlobals()
  })
})
