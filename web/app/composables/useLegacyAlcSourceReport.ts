/**
 * 旧アルコール検知機の PC (フォルダを保存した運行管理者席) が、自分が在ることをサーバーへ知らせる (Refs ippoan/alc-app#1114)。
 * 見る側はこれで「旧検知機」タブを出すか決める (条件は `ManagerDashboard.vue` のタブの定義の所)。
 *
 * - 知らせるのは「在る / やめた」だけ。フォルダの場所・氏名は送らない。どの端末かはサーバーが席の鍵から決める
 * - 席の購読がつながったとき (= 席の鍵が取れたとき) と、フォルダを保存したとき。つながり直すたびには送らず 1 日 1 回まで
 *   (開いたままの画面でも、サーバーの期限の 90 日で消えないように)
 * - 両方空にして保存したら自分の分を消す。そのとき送れなくても、次につながったときに消せるよう、知らせた覚えをこの PC に残す
 * - 失敗したら `RETRY_MS` 後に試し直す。送っている間に設定が変わったら、終わってから今の設定で送り直す (順番が入れ替わらない)
 */
import type { Ref } from 'vue'
import { reportLegacyAlcSource } from '~/utils/api'
import { hasLegacyAlcDir, useLegacyAlcDirs } from '~/utils/legacy-alc-source'

/** 「在る」と知らせたままになっている印 (localStorage) */
export const LEGACY_ALC_TOLD_KEY = 'alc-legacy-alc-told'
export const REPORT_INTERVAL_MS = 24 * 60 * 60_000
export const RETRY_MS = 60_000

/** 「やめた」をまだ知らせていないか (購読を張る理由になる) */
export function hasPendingLegacyAlcRemoval(): boolean {
  return localStorage.getItem(LEGACY_ALC_TOLD_KEY) !== null && !hasLegacyAlcDir(useLegacyAlcDirs().value)
}

export function useLegacyAlcSourceReport(isConnected: Readonly<Ref<boolean>>): void {
  const dirs = useLegacyAlcDirs()
  /** 「在る」と最後に知らせた時刻 (保存し直したら 0 に戻す) */
  let toldAt = 0
  let sending = false
  let changed = false
  let retryTimer: ReturnType<typeof setTimeout> | undefined

  async function tell(): Promise<void> {
    if (!isConnected.value) return
    if (sending) {
      changed = true
      return
    }
    const present = hasLegacyAlcDir(dirs.value)
    if (present ? Date.now() - toldAt < REPORT_INTERVAL_MS : !hasPendingLegacyAlcRemoval()) return
    clearTimeout(retryTimer)
    sending = true
    changed = false
    try {
      await reportLegacyAlcSource(present)
      toldAt = present ? Date.now() : 0
      if (present) localStorage.setItem(LEGACY_ALC_TOLD_KEY, '1')
      else localStorage.removeItem(LEGACY_ALC_TOLD_KEY)
    }
    catch {
      console.warn('[useLegacyAlcSourceReport] 旧検知機の PC であることを知らせられませんでした')
      retryTimer = setTimeout(() => void tell(), RETRY_MS)
    }
    sending = false
    if (changed) {
      toldAt = 0
      void tell()
    }
  }

  watch(isConnected, () => void tell(), { immediate: true })
  watch(dirs, () => {
    toldAt = 0
    void tell()
  })
  onUnmounted(() => clearTimeout(retryTimer))
}
