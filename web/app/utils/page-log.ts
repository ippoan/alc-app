/**
 * 画面の名前を端末ログへ 1 行ずつ残す (Refs ippoan/alc-app#813)。
 *
 * 指静脈が通らなかった乗務員がどの画面で止まったかを R2 の端末ログから追ったとき、画面の名前が無く
 * 免許証・静脈・体温計・測定器の出来事の順から推すしかなかった。Vein Station の行と同じバッファ
 * (`recordVeinLine`、`useVeinLogUpload` が recorder の `POST /device-log` へ上げる) に次の 2 種を入れる。
 *
 * - `PC PAGE <ルート名>` — ルートが変わるたび (`plugins/page-log.client.ts`)。クエリ・パスの ID は出さない
 * - `PC STEP <画面>.<段>` — 1 ページの中で段 (step の state) が変わるたび。個人名・社員番号・測定値は出さない
 *
 * 同じ名前が続けて来たら出さない。Vein Station がつながっていなくても `recordVeinLine` はメモリに溜めるだけで
 * 害は無い (上げるのは `useVeinLogUpload` で、定期送信は Vein Station がつながっている間だけ)。
 */
import { getCurrentScope, onScopeDispose, watch, type Ref } from 'vue'
import { recordVeinLine } from '~/utils/vein-line-log'

let lastPage: string | null = null
let lastStep: string | null = null

/** ID らしい (UUID・数字だけ・数字を含む 8 文字以上) パスの区切りか */
function looksLikeId(segment: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(segment)
    || /^\d+$/.test(segment)
    || (segment.length >= 8 && /\d/.test(segment))
}

/** パスの ID らしい区切りを `:id` に置き換える。クエリ・ハッシュは落とす */
export function maskPathIds(path: string): string {
  const bare = path.replace(/[?#].*$/, '')
  return bare.split('/').map(s => (looksLikeId(s) ? ':id' : s)).join('/') || '/'
}

/** ルートのログ上の名前。ルート名 (`index` / `admin-vein-exclusions` 等。パターンなので ID は入らない) を優先し、無ければ ID を伏せたパス */
export function routeLogName(route: { name?: unknown, path: string }): string {
  return typeof route.name === 'string' && route.name ? route.name : maskPathIds(route.path)
}

/** 画面 (ルート) の名前を 1 行出す。直前と同じなら出さない。段の重複抑止はやり直す (別の画面に入り直した扱い) */
export function notePage(name: string): void {
  if (name === lastPage) return
  lastPage = name
  lastStep = null
  recordVeinLine(`PC PAGE ${name}`)
}

/** 段の名前を 1 行出す (`PC STEP <画面>.<段>`)。直前と同じなら出さない */
export function noteStep(screen: string, step: string): void {
  const name = `${screen}.${step}`
  if (name === lastStep) return
  lastStep = name
  recordVeinLine(`PC STEP ${name}`)
}

/**
 * 段の state を見て、変わるたびに {@link noteStep} する。最初の値も出す。
 * 画面が消えたら (scope の終わり) 重複抑止を捨てる — 同じ画面を開き直したら最初の段をもう一度出す
 */
export function useStepLog(screen: string, step: Ref<string>): void {
  watch(step, s => noteStep(screen, s), { immediate: true })
  if (getCurrentScope()) onScopeDispose(() => { lastStep = null })
}

/** 重複抑止を捨てる (テスト用) */
export function resetPageLog(): void {
  lastPage = null
  lastStep = null
}
