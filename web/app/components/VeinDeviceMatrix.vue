<script setup lang="ts">
import type { VeinFleetDevice } from '~/utils/api'
import { appVersionText, buildMatrix, isReportStale, matrixSummaryText, type MatrixPerson } from '~/utils/vein-device-matrix'
import { formatJst } from '~/utils/vein-trim-view'

/**
 * 人 × 端末の一覧表 (指静脈の管理画面の上部。Refs ippoan/alc-app#745)。行 = 承認済みの人 (左に今の世代)、列 = 端末。
 * マスは配っている世代の番号 (g3。この端末だけ承認待ちの世代は g4*、枚を外した記録は g3R、一時除外は 外) と、
 * 端末の書き直しの状態 (✓ 済み / ⚠ 未 / ? 報告なし。サーバーの値のまま)。⚠ がある人を上に並べる
 */
const props = defineProps<{
  devices: VeinFleetDevice[]
  people: MatrixPerson[]
  deviceLabel: (id: string) => string
  /** 見出しの「報告が古い」の判定に使う現在時刻 (テスト用。既定は今) */
  now?: number
}>()

const matrix = computed(() => buildMatrix(props.people, props.devices))
const nowMs = computed(() => props.now ?? Date.now())

function markClass(state: string | null, oldVersion: boolean, onSpot: number | null): string {
  if (onSpot !== null) return 'text-blue-700'
  if (state === 'synced') return 'text-green-700'
  if (state === 'stale') return 'text-amber-600'
  return oldVersion ? 'text-gray-300' : 'text-gray-500'
}
</script>

<template>
  <div v-if="people.length && devices.length" class="space-y-1 overflow-x-auto" data-testid="vdm-root">
    <p class="font-semibold" data-testid="vdm-summary">{{ matrixSummaryText(matrix.summary) }}</p>
    <p class="text-xs text-gray-500">
      g3 = 配っている世代 / g4* = この端末だけ承認待ちの世代 (承認すると、この世代を配る端末が切り替わる) / R = 外した枚がある世代 (removed。この世代を配る端末すべてに効く) / 外 = 一時除外。N = この端末でその場で撮った記録 (native。書き換えずに守る。ほかの世代が最新になっても残る。登録し直すと最新にそろう。枚を外した世代 (R) は登録した端末も書き直すので、登録した端末は NR)。✓ 書き直し済み / ⚠ 古い版のまま / ? 報告なし (端末の報告のとおり。マスに重ねると詳しく出ます)
    </p>
    <table class="text-left text-xs">
      <thead class="text-gray-500">
        <tr>
          <th class="py-1 pr-3 font-medium">名前</th>
          <th class="py-1 pr-3 font-medium">今の世代</th>
          <th v-for="(d, i) in devices" :key="d.device_id" class="px-2 py-1 text-center font-medium" data-testid="vdm-head">
            <span class="block text-gray-800" data-testid="vdm-head-name">{{ deviceLabel(d.device_id) }}</span>
            <span class="block font-normal" data-testid="vdm-head-version">{{ appVersionText(d) }}</span>
            <span class="block font-normal" :class="isReportStale(d, nowMs) ? 'font-bold text-amber-700' : ''" data-testid="vdm-head-reported">
              {{ formatJst(new Date(d.reported_at_ms).toISOString()) }}
              <template v-if="isReportStale(d, nowMs)"><span data-testid="vdm-head-old">(24 時間以上前)</span></template>
            </span>
            <span v-if="matrix.summary.pendingByDevice[i]" class="block font-normal text-amber-700" data-testid="vdm-head-pending">承認待ち {{ matrix.summary.pendingByDevice[i] }} 人</span>
          </th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="r in matrix.rows" :key="r.person.employeeId" data-testid="vdm-row" class="border-t border-gray-100">
          <td class="py-1 pr-3" data-testid="vdm-name">{{ r.person.name }}</td>
          <td class="py-1 pr-3" data-testid="vdm-serving">{{ r.person.serving ? `g${r.person.serving}` : '−' }}</td>
          <td v-for="(c, i) in r.cells" :key="devices[i]!.device_id" class="px-2 py-1 text-center" data-testid="vdm-cell" :title="c.title">
            <template v-if="c.empty">
              <span class="text-gray-300">−</span>
            </template>
            <template v-else>
              <span data-testid="vdm-abbr">{{ c.abbr }}</span>
              <span class="ml-0.5 font-bold" :class="markClass(c.state, c.oldVersion, c.onSpot)" data-testid="vdm-mark">{{ c.mark }}</span>
            </template>
          </td>
        </tr>
      </tbody>
    </table>
  </div>
</template>
