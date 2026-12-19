/**
 * 旧アルコール検知機の PC の側: フォルダの設定と、頼まれたときに読んで返す中身を作る (Refs ippoan/alc-app#1114)。
 *
 * 見る側の画面の合図 (`legacy_alc_read`) は運行管理者席の購読 (`ManagerSeatRemoteHost`) に届き、`kiosk-remote.ts` が
 * ここを呼ぶ。読むのは**この PC に保存したフォルダだけ** (見る側からは指定できない)。拡張 alc-cam → 同じ PC の host が
 * ファイルを読む。読んだ記録はどこにも保存しない。
 */
import { readonly, ref, type Ref } from 'vue'
import { requestExtension } from '~/utils/alc-cam-extension'
import { buildLegacyAlcTable, describeSkippedFiles, fitLegacyAlcRows, type LegacyAlcReply } from '~/utils/legacy-alc'

export const LEGACY_ALC_DIR_KEY = 'alc-legacy-alc-dir'
/** 拡張の返事を待つ上限 (host の時間切れの 10 秒より長く、見る側の待ち 40 秒より短く) */
export const LEGACY_ALC_READ_TIMEOUT_MS = 15_000
/** 返す行の JSON の長さの上限。recorder が受ける返事は 64KB までなので、ほかの項目の分を空ける */
export const LEGACY_ALC_ROWS_MAX_LENGTH = 60_000

export const LEGACY_ALC_NO_REPLY = '拡張から応答がありません。少し待ってからやり直してください'
export const LEGACY_ALC_OLD_EXTENSION = '拡張の更新を待ってください'

type ReadResult = { ok: true, files: { data: string }[], skipped: string[] } | { ok: false, reason: string }

/** この PC の旧検知機の親フォルダ (未設定は空)。保存するとすぐ変わる */
const dir = ref<string | null>(null)

export function useLegacyAlcDir(): Readonly<Ref<string | null>> {
  dir.value ??= localStorage.getItem(LEGACY_ALC_DIR_KEY) ?? ''
  return readonly(dir)
}

/** 拡張に頼んでフォルダを 1 回読む。拡張が無い・古い・読めないは理由の文言にする */
async function readFolder(path: string): Promise<ReadResult> {
  const reply = await requestExtension({ type: 'legacy_alc_read', dir: path }, LEGACY_ALC_READ_TIMEOUT_MS) as Partial<{
    ok: boolean
    files: { data: string }[]
    skipped: { reason: string }[]
    error: string
  }> | null
  if (!reply) return { ok: false, reason: LEGACY_ALC_NO_REPLY }
  if (reply.ok) return { ok: true, files: reply.files ?? [], skipped: (reply.skipped ?? []).map(s => s.reason) }
  return { ok: false, reason: reply.error === 'unknown' ? LEGACY_ALC_OLD_EXTENSION : reply.error || 'フォルダを読めませんでした' }
}

/** フォルダを読み、表に出す行だけの返事を作る */
export async function answerLegacyAlcRead(path: string): Promise<LegacyAlcReply> {
  const read = await readFolder(path)
  if (!read.ok) return { done: true, ok: false, reason: read.reason }
  const table = buildLegacyAlcTable(read.files)
  return {
    done: true,
    ok: true,
    result: {
      ...fitLegacyAlcRows(table.rows, LEGACY_ALC_ROWS_MAX_LENGTH),
      unreadable: table.unreadable,
      skipped: read.skipped,
      read_at: new Date().toISOString(),
    },
  }
}

/** 親フォルダを保存して 1 回読み、結果の文言を返す。空なら設定を消す */
export async function saveLegacyAlcDir(input: string): Promise<{ ok: boolean, message: string }> {
  const path = input.trim()
  dir.value = path
  if (!path) {
    localStorage.removeItem(LEGACY_ALC_DIR_KEY)
    return { ok: true, message: '保存しました。ほかの PC からは見られなくなりました' }
  }
  localStorage.setItem(LEGACY_ALC_DIR_KEY, path)
  const read = await readFolder(path)
  if (!read.ok) return { ok: false, message: `保存しました。${read.reason}` }
  const skipped = describeSkippedFiles(read.skipped)
  const readable = read.files.length ? `${read.files.length} 本読めました` : ''
  const result = [readable, skipped].filter(Boolean).join('。')
    || '直近 7 日の記録のファイルが見つかりませんでした。フォルダを確かめてください'
  return { ok: !!readable && !skipped, message: `保存しました。${result}` }
}
