/**
 * 運行管理者席へのテスト着信 (システム管理者のタブ「テスト着信」) の部屋と、送る見本の映像。
 * 部屋の形は cf-alc-signaling の `seatOfTestRoom` と対: `seat-test-<席の端末 ID>_<乱数>`。
 * signaling はこの部屋を、宛先の席を `?seat=` で名乗った一覧 (`useActiveRooms`) にだけ出す
 */
export const SEAT_TEST_ROOM_PREFIX = 'seat-test-'

/** テスト着信の部屋か (受け画面はこの部屋では点呼の記録を引かず、見本の点呼データを出す) */
export function isSeatTestRoom(roomId: string): boolean {
  return roomId.startsWith(SEAT_TEST_ROOM_PREFIX)
}

/** テスト着信の宛先 (`/api/cam-host-keys` の seats。運行管理者席の鍵・失効を除く)。device_id は `alarm:<指紋>` */
export interface TestCallSeat {
  device_id: string
  label: string | null
  /** 開発用の鍵 */
  dev: boolean
}

/** 宛先の席へのテスト着信の部屋 id (乱数は `_` を含まない) */
export function seatTestRoomId(seatId: string): string {
  return `${SEAT_TEST_ROOM_PREFIX}${seatId}_${crypto.randomUUID().replaceAll('-', '')}`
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
