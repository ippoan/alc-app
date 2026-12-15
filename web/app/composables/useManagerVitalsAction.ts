import type { VitalsOutOfRangeAction } from '~/types'
import { getTenkoSettings } from '~/utils/api'
import { vitalsActionOf } from '~/utils/vitals-action'

/**
 * 運行管理者の画面で読む「体温・血圧が平時の範囲外のときの動き」(企業設定の 3 択。Refs yhonda-ohishi-alc/alc-app#676)。
 * 点呼の行ごとの操作欄 (`TenkoSessionActions`) から呼ぶので、画面の中で 1 回だけ席の鍵で読み (`getTenkoSettings`)、
 * 状態は全部の行で 1 つ。読めなければ ① `interrupt` (今までの動き: 中断・再開を出す) のまま。
 * 画面で隠すだけで、サーバーは中断・再開を今までどおり受け付ける
 */
export function useManagerVitalsAction() {
  const action = useState<VitalsOutOfRangeAction>('manager-vitals-action', () => 'interrupt')
  const requested = useState('manager-vitals-action-requested', () => false)

  async function load() {
    requested.value = true
    try {
      action.value = vitalsActionOf(await getTenkoSettings())
    } catch {
      action.value = 'interrupt'
    }
  }

  if (!requested.value) void load()

  return {
    action,
    /** 運行管理者の「中断」を出すか (① だけ) */
    showInterrupt: computed(() => action.value === 'interrupt'),
    /** 運行管理者の「再開」を出すか (③ 中止のときは出さない) */
    showResume: computed(() => action.value !== 'cancel'),
    load,
  }
}
