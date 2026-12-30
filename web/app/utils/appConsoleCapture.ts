/**
 * 画面 (PWA) のコンソールの診断の行を、送り待ち (utils/serialDiagLog の `app ` 行) へ写す
 * (Refs ippoan/alc-app#558)。useDiagUpload が 1 分ごとに signaling の `/device-log` へ送り、
 * Cloudflare のログに 7 日残る。
 *
 * 運行管理者席の「読み込み直した後のログインが不安定」のように、端末の前でコンソールを開いて
 * 貼ってもらわないと分からない失敗を、後から追うため。写すのは**下のタグで始まる行だけ**
 * (鍵の取得・指静脈・警告デバイス・ポートの調停・読み込み直し)。どれも token・nonce・署名・
 * 測定値を出さない作り。念のため UUID (乗務員の id など) は `<uuid>` に伏せる。
 * コンソールへの出力そのものは変えない (元の関数を必ず呼ぶ)。
 */
import { appendAppLog } from '~/utils/serialDiagLog'

/** 写す行のタグ (最初の引数がこれで始まる行だけ) */
export const APP_LOG_TAGS = [
  '[RELOAD-DETECT]',
  '[useManagerDeviceToken]',
  '[useDeviceToken]',
  '[useManagerAuth]',
  '[vein]',
  '[ALARM-DEV]',
  '[SERIAL]',
  // 点呼の段の移り変わりと保存の成否。点呼が未完了で止まった回の原因を後から追う (Refs #676)
  '[Measurement]',
  // 拠点カメラ・遠隔点呼を見る側の WebRTC (offer/answer・ICE・接続の状態)。席の PC で映らない原因を後から追う
  '[useWebRtc:admin]',
  // 通話の自分と相手の音量。相手の声が届いていたかを後から追う (Refs #870)
  '[call-rec]',
  // 運行管理者席で、端末にだけある顔を席の鍵で上げた結果。上がらなかった原因を後から追う (Refs #975)
  '[FaceSync:seat]',
  // 顔認証の「目を閉じて → 開けて」の段の変化・1 秒ごとの集計・照合の結果。目を閉じても進まない原因を後から追う (Refs #1015)
  '[FaceAuth:eye]',
  // 顔認証のモデルの読み込みの所要時間と失敗。「モデル読み込み中」で止まった原因を後から追う
  '[FaceModel]',
  // 画面への遠隔命令の受信・見送り・実行の始まりと終わり・返事の成否。返事が来ない原因を後から追う (記録の中身は出さない)
  '[kiosk-remote]',
  // 点呼受付の席の確認 (登録・そのまま通話・顔認証中の印・使用中と断った理由) と、遠隔点呼の通話前の確認。
  // 待ち受けなのに「点呼か通話の途中」と断った原因を後から追う (社員は id の先頭 8 文字だけ)
  '[seat-confirm]',
  '[remote-confirm]',
  // 顔認証・顔の登録の記録を送れなかった・後から送り直した。履歴に無い回の原因を後から追う (Refs #1324)
  '[face-event]',
  // 旧アルコール検知機の記録を拡張に読ませた結果。拡張が黙った理由を後から追う (フォルダの場所・氏名・コードは出さない。Refs #1114)
  '[legacy-alc]',
  '[useLegacyAlcSourceReport]',
] as const

const LEVELS = ['log', 'info', 'warn', 'error'] as const
type Level = typeof LEVELS[number]
type ConsoleLike = Record<Level, (...args: unknown[]) => void>

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
/** オブジェクトを文字にするときの上限 */
const MAX_OBJECT_LENGTH = 200

/** 引数 1 つを文字に (Error は名前と文言だけ。stack は出さない) */
function describe(arg: unknown): string {
  if (typeof arg === 'string') return arg
  if (arg instanceof Error) return `${arg.name}: ${arg.message}`
  try {
    return String(JSON.stringify(arg)).slice(0, MAX_OBJECT_LENGTH)
  }
  catch {
    return String(arg)
  }
}

/** 写す行なら 1 行の文字に、写さない行なら null */
export function appLogLine(level: Level, args: unknown[]): string | null {
  const first = args[0]
  if (typeof first !== 'string' || !APP_LOG_TAGS.some(tag => first.startsWith(tag))) return null
  return `${level} ${args.map(describe).join(' ')}`.replace(UUID, '<uuid>')
}

const installed = new WeakSet<object>()

/** コンソールの 4 つの関数を包む。同じコンソールへの 2 回目は何もしない */
export function installAppConsoleCapture(target: ConsoleLike = console as unknown as ConsoleLike): void {
  if (installed.has(target)) return
  installed.add(target)
  for (const level of LEVELS) {
    const original = target[level]
    target[level] = (...args: unknown[]) => {
      original.apply(target, args)
      const line = appLogLine(level, args)
      if (line) appendAppLog(line)
    }
  }
}
