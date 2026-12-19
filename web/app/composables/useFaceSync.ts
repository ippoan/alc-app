import type { FaceDataEntry } from '~/types'
import {
  getAllDescriptorsWithTimestamp,
  bulkSaveFaceDescriptors,
} from '~/utils/face-db'
import { getEmployeeById, getFaceData, updateEmployeeFace, type RequestTokenScope } from '~/utils/api'
import { FACE_MODEL_VERSION } from '~/composables/useFaceDetection'

// モジュールスコープ: 複数コンポーネントから同時に sync() が走らないようにする。
// 走っている同期の終わりを `force` の呼び出しが待てるよう、Promise で持つ (Refs ippoan/alc-app#1015)
let globalSyncing: Promise<void> | null = null

/**
 * 再同期の下限間隔。**これ以内の `sync()` は何も取りに行かない。**
 *
 * `GET /api/employees/face-data` は**承認済み全社員ぶんの embedding を毎回返す**
 * (128 次元 × 人数)。以前はカードをかざすたびにこれを `await` していたため、
 * 読み取りから「操作を選んでください」まで**実測 1.5〜6.2 秒**かかっていた
 * (Refs ippoan/rust-alc-api#644)。
 *
 * **サーバに「差分があるか」を安く尋ねる口が無い**ので時間で刻む。5 分にしたのは:
 *
 * - **同じ端末で登録した人は影響を受けない** — `useFaceAuth.register()` が
 *   サーバより先に IndexedDB へ書く (`saveFaceDescriptor`)
 * - **別端末で登録した人だけ**が最大 5 分、この端末で顔認証に落ちうる
 *   (`useFaceAuth.verify()` は手元に無ければ `verified: false`)。
 *   短くすれば安全だが、そのぶん全件ダウンロードが戻る
 *
 * **必ず最新が要る場所は `force: true` を使うこと** (下の `sync` の doc 参照)。
 */
const MIN_SYNC_INTERVAL_MS = 5 * 60 * 1000

/**
 * 直前に同期できた時刻の保存先。**リロードを跨いで覚えるのが目的** —
 * module 変数だけだと、キオスクを開き直すたびに全社員ぶんを取り直す。
 *
 * 読み書きは try/catch で囲む (private window / site data を落とした環境では
 * throw する)。**読めなければ「まだ同期していない」に倒す** = 取りに行く側 =
 * 安全側。書けなくても同期そのものは成立しているので握り潰す。
 */
const LAST_SYNC_KEY = 'alc.faceSync.lastSyncAt'

function readLastSyncAt(): number {
  try {
    const raw = localStorage.getItem(LAST_SYNC_KEY)
    const at = raw === null ? Number.NaN : Number(raw)
    // **未来の時刻も壊れた値として扱う。** 素通しすると `Date.now() - at` が負になり、
    // 「下限間隔より小さい」を永久に満たして**二度と同期しなくなる** — しかも
    // 画面には何も出ないので気づけない。PC の時計が進んでいた / ずれて直った、で起こる
    // (この案件は端末側の時計ずれを実際に踏んでいる)。0 以下も同様に壊れた値
    if (!Number.isFinite(at) || at <= 0 || at > Date.now()) return 0
    return at
  }
  catch {
    return 0
  }
}

function writeLastSyncAt(at: number): void {
  try {
    localStorage.setItem(LAST_SYNC_KEY, String(at))
  }
  catch { /* 保存できなくても同期は済んでいる (次回また取りに行くだけ) */ }
}

/** 席の画面で、サーバーにあるかを確かめる端末の顔の期間 (登録・取り込みから) */
export const SEAT_FACE_UPLOAD_WINDOW_MS = 30 * 24 * 60 * 60 * 1000
/** 席の画面で、1 回の同期で確かめる端末の顔の上限 (新しい順) */
export const SEAT_FACE_UPLOAD_MAX = 20

/** 席の同期のログの印 (端末の診断ログへ上がる。`APP_LOG_TAGS`) */
export const SEAT_FACE_SYNC_TAG = '[FaceSync:seat]'
/** 席の同期を、確かめきれなかったときにやり直す間隔 (席の鍵が取れるまで) */
export const SEAT_FACE_SYNC_RETRY_MS = 60 * 1000

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * 運行管理者席 (管理者ログイン無し) の同期: 端末にだけある顔をサーバーへ上げる。
 *
 * 席の鍵は全員の顔 (`GET /api/employees/face-data`) を読めない (auth-worker の判断。tenant 全員の生体情報) ので、
 * 端末の顔を 1 人ずつ `GET /api/employees/{id}` で確かめ、サーバーに顔が無い (`face_embedding_at` が空) 人だけ
 * 席の鍵で `PUT /api/employees/{id}/face` する。写真は端末に残っていないので送らない (特徴量だけ)。
 * 確かめるのは現行のモデルの顔で、{@link SEAT_FACE_UPLOAD_WINDOW_MS} 以内のものを新しい順に {@link SEAT_FACE_UPLOAD_MAX} 人まで。
 * 1 人の失敗は残りを止めない。全員を確かめられたら true (Refs ippoan/alc-app#975)
 */
async function uploadLocalOnlyFacesFromSeat(): Promise<boolean> {
  const now = Date.now()
  const candidates = (await getAllDescriptorsWithTimestamp())
    .filter(r => UUID_RE.test(r.employeeId) && r.modelVersion === FACE_MODEL_VERSION && now - r.updatedAt <= SEAT_FACE_UPLOAD_WINDOW_MS)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, SEAT_FACE_UPLOAD_MAX)
  let uploaded = 0
  let failed = 0
  for (const rec of candidates) {
    try {
      const emp = await getEmployeeById(rec.employeeId, 'manager-device')
      if (emp.face_embedding_at) continue
      await updateEmployeeFace(rec.employeeId, undefined, Array.from(rec.descriptor), FACE_MODEL_VERSION, 'manager-device')
      uploaded++
    }
    catch (e) {
      failed++
      console.warn(`${SEAT_FACE_SYNC_TAG} ${rec.employeeId.slice(0, 8)} を席の鍵で確かめられませんでした: ${e instanceof Error ? e.message : String(e)}`)
    }
  }
  console.info(`${SEAT_FACE_SYNC_TAG} 端末の顔 ${candidates.length} 人を確かめた: 上げた ${uploaded} 人・確かめられなかった ${failed} 人`)
  return failed === 0
}

/**
 * `seat` が真を返す間は、運行管理者席の同期 ({@link uploadLocalOnlyFacesFromSeat}) にする。
 * 顔のページ (`pages/index.vue`) が「席の画面で管理者ログインが無い」ときに真を返す。
 * `auto: false` はマウント時の自動の同期をしない (呼ぶ側が `sync` の時を決める)
 */
export function useFaceSync(config?: { seat?: () => boolean; auto?: boolean }) {
  const isSyncing = ref(false)
  const lastSyncAt = ref<number | null>(null)
  const syncError = ref<string | null>(null)
  /** 席の同期が全員を確かめ終えた (やり直しを止める) */
  let seatDone = false
  let seatTimer: ReturnType<typeof setInterval> | null = null

  /**
   * 顔データをサーバと同期する。
   *
   * **`force` を付けない呼び出しは `MIN_SYNC_INTERVAL_MS` で間引かれる。**
   * 間引かれたときは `isSyncing` も立てずに即戻る (画面に「同期中」を出さない)。
   *
   * `force: true` は**ここで最新でないと困る場所だけ**に付ける。いま付けているのは
   * 管理者の入口 (`RoleAuthGate`) — あちらの顔認証は必須でスキップの逃げ道が無く、
   * 古いデータで落とすと**管理者が入れなくなる**。
   *
   * 別の同期が走っているとき、`force` でなければ待たずに戻る。`force` はその終わりを待ってから
   * 自分の同期を走らせる — 席の画面では、席の同期 (アップロードだけ) と重なると顔を取り直さないまま
   * 顔認証へ進んでしまうため (Refs ippoan/alc-app#1015)。
   *
   * `downloadOnly` は取るだけ (端末にだけある顔をサーバーへ上げない)。先に読んでおくための定期の同期用
   *
   * `scope` は顔データ (`GET /api/employees/face-data`) を取る鍵。運行管理者席は `manager-device`
   */
  async function sync(options?: { force?: boolean; scope?: RequestTokenScope; downloadOnly?: boolean }) {
    while (globalSyncing) {
      if (!options?.force) return
      await globalSyncing
    }
    if (!options?.force && Date.now() - readLastSyncAt() < MIN_SYNC_INTERVAL_MS) return
    const running = run(options?.scope, options?.downloadOnly)
    globalSyncing = running
    try {
      await running
    }
    finally {
      globalSyncing = null
    }
  }

  async function run(scope: RequestTokenScope | undefined, downloadOnly = false) {
    isSyncing.value = true
    syncError.value = null

    try {
      if (config?.seat?.()) {
        // 確かめきれなかった (席の鍵がまだ取れない等) ときは刻まない。onMounted のやり直しが続ける
        if (await uploadLocalOnlyFacesFromSeat()) {
          seatDone = true
          lastSyncAt.value = Date.now()
        }
        return
      }
      // 1. サーバーの顔データ取得
      const serverData = await getFaceData(scope)
      console.log(`[FaceSync] server: ${serverData.length} 件 (approved)`, serverData.map(e => ({ id: e.id.slice(0, 8), status: e.face_approval_status, ts: e.face_embedding_at })))

      // 2. ローカルの顔データ取得
      const localRecords = await getAllDescriptorsWithTimestamp()
      console.log(`[FaceSync] local: ${localRecords.length} 件`, localRecords.map(r => ({ id: r.employeeId.slice(0, 8), approval: r.approvalStatus, model: r.modelVersion, ts: new Date(r.updatedAt).toISOString() })))

      const serverMap = new Map<string, FaceDataEntry>()
      for (const entry of serverData) {
        serverMap.set(entry.id, entry)
      }

      const localMap = new Map<string, { descriptor: number[]; updatedAt: number }>()
      for (const rec of localRecords) {
        localMap.set(rec.employeeId, {
          descriptor: Array.from(rec.descriptor),
          updatedAt: rec.updatedAt,
        })
      }

      // 3. Remote → Local: サーバーが新しければダウンロード
      const toDownload: { employeeId: string; descriptor: number[]; updatedAt: number; modelVersion?: string }[] = []
      for (const [empId, serverEntry] of serverMap) {
        const serverTs = new Date(serverEntry.face_embedding_at).getTime()
        const local = localMap.get(empId)

        if (!local || serverTs > local.updatedAt) {
          console.log(`[FaceSync] download: ${empId.slice(0, 8)} (${!local ? 'new' : 'server newer'}, serverTs=${new Date(serverTs).toISOString()}, localTs=${local ? new Date(local.updatedAt).toISOString() : 'none'})`)
          toDownload.push({
            employeeId: empId,
            descriptor: serverEntry.face_embedding,
            updatedAt: serverTs,
            modelVersion: serverEntry.face_model_version ?? undefined,
          })
        } else {
          console.log(`[FaceSync] skip download: ${empId.slice(0, 8)} (local newer or equal, serverTs=${new Date(serverTs).toISOString()}, localTs=${new Date(local.updatedAt).toISOString()})`)
        }
      }

      if (toDownload.length > 0) {
        await bulkSaveFaceDescriptors(toDownload)
        console.log(`[FaceSync] ${toDownload.length} 件ダウンロード`)
      }

      // 4. Local → Remote: サーバーに承認済みデータがない場合のみアップロード
      const downloadedIds = new Set(toDownload.map(d => d.employeeId))
      for (const [empId, localEntry] of downloadOnly ? [] : localMap) {
        if (!UUID_RE.test(empId)) {
          console.warn(`[FaceSync] ${empId} は UUID でないためスキップ`)
          continue
        }
        if (downloadedIds.has(empId)) continue
        if (serverMap.has(empId)) continue

        try {
          await updateEmployeeFace(empId, undefined, localEntry.descriptor, FACE_MODEL_VERSION)
          console.log(`[FaceSync] ${empId} アップロード (新規)`)
        } catch (e) {
          console.error(`[FaceSync] ${empId} のアップロード失敗:`, e)
        }
      }

      // **成功したときだけ**刻む — 失敗を刻むと、次の呼び出しまで間引かれて
      // 「取りに行けていないのに取りに行かない」状態が続く
      // 取るだけの同期は刻まない (端末の顔を上げる同期まで間引いてしまう)
      lastSyncAt.value = Date.now()
      if (!downloadOnly) writeLastSyncAt(lastSyncAt.value)
    } catch (e) {
      syncError.value = e instanceof Error ? e.message : '顔データ同期エラー'
      console.error('[FaceSync] sync error:', e)
    } finally {
      isSyncing.value = false
    }
  }

  function stopSeatRetry(): void {
    if (seatTimer) clearInterval(seatTimer)
    seatTimer = null
  }

  // マウント時に自動同期
  onMounted(() => {
    if (config?.auto === false) return
    // 席の画面: 管理者ログインもキオスクの鍵 (テナント) も無いのがふつうなので、下の「認証未準備」で止めない。
    // 席の鍵は画面を開いた直後はまだ取れていないことが多いので、全員を確かめられるまで間を置いてやり直す。
    // 間引き (5 分) は全員の顔の同期のためのもので、席の同期は 1 回の読み込みで 20 人までなので force で通す
    if (config?.seat?.()) {
      void sync({ force: true })
      seatTimer = setInterval(() => {
        if (seatDone) {
          stopSeatRetry()
          return
        }
        void sync({ force: true })
      }, SEAT_FACE_SYNC_RETRY_MS)
      return
    }
    const { deviceTenantId, accessToken } = useAuth()
    if (!deviceTenantId.value && !accessToken.value) {
      console.warn('[FaceSync] 認証未準備のため初回同期スキップ')
      return
    }
    sync()
  })

  onUnmounted(stopSeatRetry)

  return {
    isSyncing: readonly(isSyncing),
    lastSyncAt: readonly(lastSyncAt),
    syncError: readonly(syncError),
    sync,
  }
}
