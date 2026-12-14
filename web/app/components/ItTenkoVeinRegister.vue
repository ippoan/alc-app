<script setup lang="ts">
/**
 * IT点呼 の受け画面で、この席の運行管理者を指静脈で登録する入口。
 * 遠隔点呼の受け画面 (`TenkoRemoteAdminView`) の通話前の確認でも使う (文言だけ渡して変える)。
 *
 * `TenkoItAdminView` は**どの席にも**置く (運行管理者タブの `RoleAuthGate` と同じ)。指静脈の機体が
 * つながっていない席では何も描かない (`vein.ready`)。置くと機体のポートを掴むので、席の Vein Base の
 * NFC の行も IT点呼 の画面に届く。
 *
 * 照合の手順は `RoleAuthGate` と共通の `useVeinEmployeeIdentify` (運行管理者席の鍵)。
 * 特定した人の権限の確認と登録は親の `onEmployee` が行い、失敗の理由はここに出す。
 * 親が同時に 2 つ (上部の枠とモーダル) 出すことがあるので、指の合図で自動照合するのは
 * `idle` が true の 1 つだけ。
 */
import type { ApiEmployee } from '~/types'

const props = defineProps<{
  /** 特定できた人を登録する。登録できなかった理由を返す (`null` なら登録できた) */
  onEmployee: (employee: ApiEmployee) => Promise<string | null>
  /** 指が置かれた合図で照合を始めてよいか */
  idle: boolean
  /** ボタンを出さず「指を置いてください」だけを出す (指が置かれた合図で照合する。遠隔点呼の通話前の確認) */
  auto?: boolean
  /** 一致する人がいなかったときの文言 (既定は社員番号での登録を勧める) */
  missMessage?: string
  /** 上に出す案内 (機体がつながっているときだけ出る。着信の確認の「指静脈の人は…」) */
  hint?: string
}>()

// 指静脈が FP の層でだけ当たったときの「この端末で撮り直す」の提案
const refresh = useVeinRefreshSuggest({ scope: 'manager-device', label: 'it-tenko' })
const vein = useVeinEmployeeIdentify({
  label: 'it-tenko',
  scope: 'manager-device',
  missMessage: props.missMessage ?? '指静脈が一致する人が見つかりません。もう一度置くか、社員番号で登録してください',
  pendingMessage: name => `${name ?? 'この人'}さんの指静脈は未承認です。血圧測定の画面の「未承認の指静脈」から承認してください`,
  onEmployee: async (emp, via) => {
    const failure = await props.onEmployee(emp)
    // 登録できたときだけ、FP の層でだけ当たっていれば撮り直しを勧める (登録は止めない)
    if (failure === null) refresh.offer(emp.id, via)
    return failure
  },
  isIdle: () => props.idle && !vein.busy.value && !refresh.adding.value,
  onStart: () => refresh.clear(),
})
</script>

<template>
  <div v-if="vein.ready.value" class="mt-3" data-testid="it-vein-register">
    <p v-if="hint" data-testid="it-vein-register-hint" class="text-sm font-semibold text-emerald-800">{{ hint }}</p>
    <p v-if="auto" data-testid="it-vein-register-prompt" class="py-3 text-center text-lg font-semibold text-emerald-700">
      {{ vein.busy.value ? (vein.again.value ? 'もう一度置いてください…' : '照合しています…') : '指を置いてください' }}
    </p>
    <button
      v-else
      data-testid="it-vein-register-button"
      :disabled="vein.busy.value"
      class="w-full px-4 py-2 text-sm bg-emerald-600 text-white rounded-lg font-medium disabled:opacity-50 hover:bg-emerald-700 transition-colors"
      @click="vein.identify()"
    >
      {{ vein.busy.value ? (vein.again.value ? 'もう一度置いてください…' : '指を置いてください…') : '指静脈で登録' }}
    </button>
    <p v-if="vein.error.value" data-testid="it-vein-register-error" class="mt-2 text-sm text-red-600">{{ vein.error.value }}</p>
    <VeinRefreshSuggest v-if="refresh.target.value !== null" :suggest="refresh" class="mt-2" />
    <!-- 記録の一部を管理者がこの端末で外した人: 通したうえで登録し直しを勧める (Refs ippoan/alc-app#745) -->
    <p v-if="vein.reRegister.value" data-testid="it-vein-re-register" class="mt-2 text-sm text-amber-700">{{ vein.reRegister.value }}</p>
  </div>
</template>
