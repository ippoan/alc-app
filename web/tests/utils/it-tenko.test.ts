import { deviceTestRoomId, isSeatTestItRoom, isSeatTestRoom } from '~/utils/test-call-stream'
import { describe, it, expect } from 'vitest'
import {
  IDENTITY_METHOD, IT_TENKO_ALLOW_IC_CARD, IT_TENKO_METHOD, IT_TENKO_ROOM_PREFIX, MANAGER_JUDGMENT_METHOD,
  SCREEN_SHARE_ROOM_PREFIX,
  defaultJudgmentMethod, identityMethodLabel, isItTenkoRoom, isScreenShareRoom, itTenkoRoomId, itTenkoRoomOf,
  itTenkoSessionId, screenShareRoomId, splitRooms, isSysAdminScreenShareRoom,
} from '~/utils/it-tenko'

// IT点呼 の通話の部屋の id = `it-<点呼の記録の id>` (Refs ippoan/alc-app#387)。
// 端末側と運行管理者側が同じ関数を使う — 形をここで固定する

describe('utils/it-tenko', () => {
  it('接頭辞は it-', () => {
    expect(IT_TENKO_ROOM_PREFIX).toBe('it-')
  })

  it('itTenkoRoomId: 点呼の記録の id に接頭辞を付ける', () => {
    expect(itTenkoRoomId('session-1')).toBe('it-session-1')
  })

  it('作った部屋の id から、同じ点呼の記録の id が取り出せる', () => {
    expect(itTenkoSessionId(itTenkoRoomId('session-1'))).toBe('session-1')
    expect(isItTenkoRoom(itTenkoRoomId('session-1'))).toBe(true)
  })

  it.each([
    ['遠隔点呼の部屋 (点呼の記録の id そのまま)', 'session-1'],
    ['画面共有の部屋', 'screen-abc'],
    ['接頭辞だけ', 'it-'],
    ['空文字', ''],
    ['接頭辞が途中にある', 'x-it-session-1'],
    ['大文字', 'IT-session-1'],
  ])('%s は IT点呼 の部屋ではない', (_label, roomId) => {
    expect(isItTenkoRoom(roomId)).toBe(false)
    expect(itTenkoSessionId(roomId)).toBeNull()
  })

  it('点呼の記録の id が it- で始まっていても、剥がすのは先頭の 1 つだけ', () => {
    expect(itTenkoSessionId('it-it-1')).toBe('it-1')
  })

  // --- 運行管理者側 (受け画面・判定・遠隔点呼モニターの絞り込み) ---

  it('確認の方法の値は backend の method と同じ綴り', () => {
    expect(MANAGER_JUDGMENT_METHOD).toEqual({ IT: 'it', IN_PERSON: 'in_person' })
  })

  it('一覧を絞る tenko_method の値', () => {
    expect(IT_TENKO_METHOD).toBe('IT点呼')
  })

  it('defaultJudgmentMethod: 通話して開いたものは IT、通話なしで開いたものは対面', () => {
    expect(defaultJudgmentMethod(true)).toBe('it')
    expect(defaultJudgmentMethod(false)).toBe('in_person')
  })

  describe('画面共有の部屋', () => {
    it('接頭辞は screen- (signaling の DO が直に書いている値と同じ)', () => {
      expect(SCREEN_SHARE_ROOM_PREFIX).toBe('screen-')
    })

    it('screenShareRoomId: システム管理者向けは screen-sys- (signaling は screen- で画面共有と見分けるので、その下に置く)', () => {
      expect(screenShareRoomId('abc', 'sysadmin')).toBe('screen-sys-abc')
      expect(screenShareRoomId('abc', 'manager')).toBe('screen-abc')
      expect(isScreenShareRoom(screenShareRoomId('abc', 'sysadmin'))).toBe(true)
    })

    it('isSysAdminScreenShareRoom: screen-sys- で始まる id だけ', () => {
      expect(isSysAdminScreenShareRoom('screen-sys-abc')).toBe(true)
      expect(isSysAdminScreenShareRoom('screen-abc')).toBe(false)
      expect(isSysAdminScreenShareRoom('it-screen-sys-abc')).toBe(false)
    })

    it('screenShareRoomId: 接頭辞を付ける', () => {
      expect(screenShareRoomId('abc')).toBe('screen-abc')
    })

    it('isScreenShareRoom: 接頭辞で始まる id だけ', () => {
      expect(isScreenShareRoom('screen-abc')).toBe(true)
      expect(isScreenShareRoom('session-1')).toBe(false)
      expect(isScreenShareRoom('it-screen-abc')).toBe(false)
      expect(isScreenShareRoom('x-screen-abc')).toBe(false)
    })
  })

  describe('splitRooms', () => {
    it('★ IT点呼 のテスト着信 (seat-test-<席>_it…) は IT点呼 に、遠隔のテスト着信は遠隔に並べる', () => {
      expect(splitRooms(['seat-test-alarm-a_itabc', 'seat-test-alarm-a_abc'])).toEqual({
        it: ['seat-test-alarm-a_itabc'], screen: [], sysScreen: [], phone: [], remote: ['seat-test-alarm-a_abc'],
      })
    })

    it('IT点呼・画面共有・それ以外の 3 つに分ける (順序は保つ)', () => {
      expect(splitRooms(['it-session-2', 'session-1', 'screen-abc', 'it-session-1', 'session-3', 'screen-def'])).toEqual({
        it: ['it-session-2', 'it-session-1'],
        screen: ['screen-abc', 'screen-def'],
        sysScreen: [],
        phone: [],
        remote: ['session-1', 'session-3'],
      })
    })

    // ★ システム管理者に見せる画面共有 (`screen-sys-`) は運行管理者席の画面共有 (`screen`) に混ぜない。
    // 混ざると席の画面共有モニターに出て、警告デバイスの着信にも数えられる
    it('★ screen-sys- はシステム管理者向けに分け、screen にも remote にも入れない', () => {
      expect(splitRooms(['screen-sys-a', 'screen-b', 'session-1', 'screen-sys-c'])).toEqual({
        it: [],
        screen: ['screen-b'],
        sysScreen: ['screen-sys-a', 'screen-sys-c'],
        phone: [],
        remote: ['session-1'],
      })
    })

    // ★ 遠隔点呼モニターは `remote` だけを見る。IT点呼 の部屋も画面共有の部屋も無ければ、
    // 一覧は入力と同じであること (テスト着信の `test-call-…` は remote に残る)
    it('★ it- も screen- も無ければ、remote は入力と同じ並び・同じ要素', () => {
      const rooms = ['session-2', 'test-call-1', 'session-1', 'x-it-session-1', 'IT-session-1', 'x-screen-1']
      const { it: itRooms, screen, remote } = splitRooms(rooms)
      expect(remote).toEqual(rooms)
      expect(itRooms).toEqual([])
      expect(screen).toEqual([])
    })

    it('★ 画面共有の部屋は remote に入らない (遠隔点呼モニターの一覧に出さない)', () => {
      expect(splitRooms(['screen-abc', 'session-1']).remote).toEqual(['session-1'])
    })

    it('空の一覧', () => {
      expect(splitRooms([])).toEqual({ it: [], screen: [], sysScreen: [], phone: [], remote: [] })
    })

    it('接頭辞だけの部屋 (it-) は IT点呼 の部屋ではないので remote 側', () => {
      // 端末からのテスト発信は、本物と同じ種類の一覧に並ぶ
      const it_ = deviceTestRoomId('it')
      const remote_ = deviceTestRoomId('remote')
      expect(splitRooms([it_, remote_])).toEqual({ it: [it_], screen: [], sysScreen: [], phone: [], remote: [remote_] })
      expect([isSeatTestRoom(it_), isSeatTestRoom(remote_), isSeatTestItRoom(remote_)]).toEqual([true, true, false])
      expect(splitRooms(['phone-a', 'session-1'])).toEqual({ it: [], screen: [], sysScreen: [], phone: ['phone-a'], remote: ['session-1'] })
      expect(splitRooms(['it-'])).toEqual({ it: [], screen: [], sysScreen: [], phone: [], remote: ['it-'] })
    })
  })

  describe('本人確認の方法 (identity_method)', () => {
    // ★ backend はこの 6 つに完全一致しない値を 400 で断る (測定の保存ごと失敗する)。綴りを固定する
    it('★ 値は backend と同じ 6 つの綴り', () => {
      expect(IDENTITY_METHOD).toEqual({
        LICENSE: 'license',
        IC_CARD: 'ic_card',
        REMOTE_PUNCH: 'remote_punch',
        NFC_CARD: 'nfc_card',
        MANUAL: 'manual',
        PHONE: 'phone',
      })
    })

    it.each([
      ['license', '運転免許証'],
      ['ic_card', '社員証'],
      ['remote_punch', '社員証 (別の端末で打刻)'],
      ['nfc_card', 'カード'],
      ['manual', '手入力'],
      ['phone', '携帯'],
    ])('表示の文: %s → %s', (value, label) => {
      expect(identityMethodLabel(value)).toBe(label)
    })

    it('値が無い・知らない値は null (行を出さない)', () => {
      expect(identityMethodLabel(null)).toBeNull()
      expect(identityMethodLabel(undefined)).toBeNull()
      expect(identityMethodLabel('')).toBeNull()
      expect(identityMethodLabel('face')).toBeNull()
      // Object のプロトタイプに在る名前を値として拾わない
      expect(identityMethodLabel('toString')).toBeNull()
    })

    // 一時的な許容 (オーナーの決定 2026-10-02)。外すときはここも false に直す
    it('社員証の回にも IT点呼 を許す定数は、いまは true', () => {
      expect(IT_TENKO_ALLOW_IC_CARD).toBe(true)
    })
  })

  describe('itTenkoRoomOf', () => {
    it('その記録の部屋が一覧に在れば部屋の id', () => {
      expect(itTenkoRoomOf('session-1', ['session-9', 'it-session-1'])).toBe('it-session-1')
    })

    it('無ければ null (遠隔点呼の部屋は同じ記録の id でも別物)', () => {
      expect(itTenkoRoomOf('session-1', ['session-1', 'it-session-2'])).toBeNull()
      expect(itTenkoRoomOf('session-1', [])).toBeNull()
    })
  })
})
