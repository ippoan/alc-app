/**
 * 運行管理者席へのテスト着信 (システム管理者のタブ「テスト着信」) の部屋と、送る見本の映像。
 * 部屋の形は cf-alc-signaling の `seatOfTestRoom` と対: `seat-test-<席の端末 ID>_<乱数>`。
 * signaling はこの部屋を、宛先の席を `?seat=` で名乗った一覧 (`useActiveRooms`) にだけ出す
 */
import type { TenkoSession } from '~/types'

export const SEAT_TEST_ROOM_PREFIX = 'seat-test-'

/**
 * 運行者の端末からの「テスト発信」(`KioskTestCall`) の部屋。宛先を持たず、本物の点呼と同じく同じ会社の席すべてに出る。
 * cf-alc-signaling は FCM で知らせる部屋から外す (`DEVICE_TEST_ROOM_PREFIX`。同じ値 — 変えるときは両方)
 */
export const DEVICE_TEST_ROOM_PREFIX = 'device-test_'

/**
 * テスト着信の種類。IT点呼 のテスト着信は乱数の頭に `it` を付ける (`seat-test-<席>_it<乱数>`)。
 * signaling は種類を見ない (宛先の席にだけ出す)。受け画面の一覧 (`splitRooms`) がこの印で IT点呼 に並べる
 */
export type TestCallKind = 'remote' | 'it'
const IT_TEST_MARK = 'it'

/** テスト着信の部屋か (受け画面はこの部屋では点呼の記録を引かず、見本の点呼データを出す) */
export function isSeatTestRoom(roomId: string): boolean {
  return roomId.startsWith(SEAT_TEST_ROOM_PREFIX) || roomId.startsWith(DEVICE_TEST_ROOM_PREFIX)
}

/** テスト着信の宛先 (`/api/cam-host-keys` の seats。運行管理者席の鍵・失効を除く)。device_id は `alarm:<指紋>` */
export interface TestCallSeat {
  device_id: string
  label: string | null
  /** 開発用の鍵 */
  dev: boolean
  /** 鍵の席ではなく、点呼受付のログインを保っている PC (device_id は `desk-…`、label はログインしたアカウント) */
  desk?: boolean
}

/** 宛先の席へのテスト着信の部屋 id (乱数は `_` を含まない。IT点呼 は頭に `it`) */
export function seatTestRoomId(seatId: string, kind: TestCallKind = 'remote'): string {
  return `${SEAT_TEST_ROOM_PREFIX}${seatId}_${testMark(kind)}`
}

/** 端末からのテスト発信の部屋 id */
export function deviceTestRoomId(kind: TestCallKind): string {
  return `${DEVICE_TEST_ROOM_PREFIX}${testMark(kind)}`
}

/** 乱数 (`_` を含まない。IT点呼 は頭に `it`) */
function testMark(kind: TestCallKind): string {
  return `${kind === 'it' ? IT_TEST_MARK : ''}${crypto.randomUUID().replaceAll('-', '')}`
}

/** IT点呼 のテスト着信の部屋か (乱数は 16 進なので `it` で始まるのは印を付けたものだけ) */
export function isSeatTestItRoom(roomId: string): boolean {
  return isSeatTestRoom(roomId) && roomId.slice(roomId.lastIndexOf('_') + 1).startsWith(IT_TEST_MARK)
}

/**
 * テスト着信・遠隔点呼の試験で出す見本の点呼 (乗務員と繋がないので本物の点呼は無い)。
 * 画面には「見本」と出し、判定は保存しない (遠隔点呼と IT点呼 の受け画面で共用)
 */
export function sampleTenkoSession(id: string, location: string | null): TenkoSession {
  const now = new Date().toISOString()
  const ok = 'ok'
  return {
    id, tenant_id: '', employee_id: 'sample', schedule_id: null,
    tenko_type: 'pre_operation', status: 'judgment_pending',
    identity_verified_at: now, identity_face_photo_url: null, measurement_id: null,
    alcohol_result: 'pass', alcohol_value: 0, alcohol_tested_at: now, alcohol_face_photo_url: null,
    temperature: 36.5, systolic: 124, diastolic: 78, pulse: 72, medical_measured_at: now, medical_manual_input: false,
    instruction: '安全運転でお願いします (見本の指示事項)', instruction_confirmed_at: now, report_vehicle_road_status: null, report_driver_alternation: null,
    report_no_report: null, report_submitted_at: null, location,
    responsible_manager_name: null, cancel_reason: null, interrupted_at: null, resumed_at: null,
    resume_reason: null, resumed_by_user_id: null,
    self_declaration: { illness: false, fatigue: false, sleep_deprivation: false, declared_at: now },
    safety_judgment: { status: 'pass', failed_items: [], judged_at: now, medical_diffs: null },
    daily_inspection: { brakes: ok, tires: ok, lights: ok, steering: ok, wipers: ok, mirrors: ok, horn: ok, seatbelts: ok, inspected_at: now },
    carrying_items_checked: null, started_at: now, completed_at: null, created_at: now, updated_at: now,
    manager_judgment: null, manager_judgment_reason: null, manager_judgment_by: null,
    carins_cert_no: null, carins_vehicle_id: null, carins_expires_on: null, carins_matched_by: null,
  }
}

const WIDTH = 640
const HEIGHT = 360

/** 見本の映像 (「テスト着信」と時刻) と無音の音声。`stop` で描画と track を止める */
export function createTestCallStream(): { stream: MediaStream, stop: () => void } {
  const canvas = document.createElement('canvas')
  canvas.width = WIDTH
  canvas.height = HEIGHT
  const ctx = canvas.getContext('2d')!
  const draw = () => {
    ctx.fillStyle = '#1e3a8a'
    ctx.fillRect(0, 0, WIDTH, HEIGHT)
    ctx.fillStyle = '#ffffff'
    ctx.textAlign = 'center'
    ctx.font = 'bold 48px sans-serif'
    ctx.fillText('テスト着信', WIDTH / 2, 160)
    ctx.font = '32px sans-serif'
    ctx.fillText(new Date().toLocaleTimeString('ja-JP'), WIDTH / 2, 230)
  }
  draw()
  const timer = setInterval(draw, 500)
  const video = canvas.captureStream(15)
  // 受け側は音声の track も受ける前提なので、無音の track を載せる
  const audio = new AudioContext()
  const silent = audio.createMediaStreamDestination()
  const stream = new MediaStream([...video.getVideoTracks(), ...silent.stream.getAudioTracks()])
  return {
    stream,
    stop: () => {
      clearInterval(timer)
      stream.getTracks().forEach(t => t.stop())
      void audio.close()
    },
  }
}
