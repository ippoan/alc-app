<script setup lang="ts">
/**
 * 「本番 / 開発用の記録」の切替と帯 (Refs ippoan/alc-app#983)。
 * システム管理者の画面と運行管理者の画面で使う。状態は `useAdminDevAxis` の 1 つを共有する
 * (片方の画面で選んだものはもう片方でも同じ)。出す条件 (`available`) を満たすときだけ描く。
 *
 * - `banner`: 開発用を選んでいるときに出す帯の種類 (開いているタブの実際の送り先と食い違わせない)
 *   - `'dev'` (既定): 「開発用の記録を表示しています (見るだけ…)」
 *   - `'prod-only'`: タブが席の鍵で送る (切替に関係なく本番の記録を読み書きする) →「このタブは本番の記録です」
 *   - `'shared'`: タブが本番と開発用で共通の表 (健康基準) を編集する (その口は X-Dev-Axis を付けない)
 *   - `'schedules'`: 予定管理。開発用の予定を読み書きできる (サーバーは予定の口だけ開発の軸の書き込みを通す)
 * - 切り替えたら `change` を出す。親はタブの中身を作り直す
 */
export type DevAxisBanner = 'dev' | 'prod-only' | 'shared' | 'schedules'

const props = withDefaults(defineProps<{ banner?: DevAxisBanner }>(), { banner: 'dev' })
const emit = defineEmits<{ change: [on: boolean] }>()

const { available, devAxis, setDevAxis } = useAdminDevAxis()

function choose(on: boolean) {
  setDevAxis(on)
  emit('change', devAxis.value)
}
</script>

<template>
  <template v-if="available">
    <!-- 本番 / 開発用の記録の切替 (開発者の Google ログインのときだけ。本番の端末でも出す) -->
    <div class="mx-4 mt-3 flex flex-wrap items-center gap-2 text-sm" data-testid="admin-dev-axis-toggle">
      <span class="text-gray-600">表示する記録:</span>
      <div class="inline-flex gap-1 bg-gray-200 rounded-lg p-1">
        <button
          class="px-3 py-1 rounded-md font-medium"
          :class="!devAxis ? 'bg-white text-gray-800 shadow-sm' : 'text-gray-600'"
          data-testid="admin-dev-axis-prod"
          @click="choose(false)"
        >
          本番
        </button>
        <button
          class="px-3 py-1 rounded-md font-medium"
          :class="devAxis ? 'bg-amber-500 text-white shadow-sm' : 'text-gray-600'"
          data-testid="admin-dev-axis-dev"
          @click="choose(true)"
        >
          開発用の記録
        </button>
      </div>
    </div>
    <template v-if="devAxis">
      <div
        v-if="props.banner === 'prod-only'"
        class="mx-4 mt-3 rounded-lg bg-gray-100 border-2 border-gray-400 px-4 py-2 text-sm font-bold text-gray-800"
        data-testid="admin-dev-axis-prod-only"
      >
        このタブは本番の記録です (切替の対象外)
      </div>
      <div
        v-else-if="props.banner === 'shared'"
        class="mx-4 mt-3 rounded-lg bg-sky-100 border-2 border-sky-400 px-4 py-2 text-sm font-bold text-sky-900"
        data-testid="admin-dev-axis-shared"
      >
        健康基準は本番と開発用で共通です (変更は両方に効きます)
      </div>
      <div
        v-else-if="props.banner === 'schedules'"
        class="mx-4 mt-3 rounded-lg bg-amber-100 border-2 border-amber-400 px-4 py-2 text-sm font-bold text-amber-900"
        data-testid="admin-dev-axis-schedules"
      >
        開発用の予定を表示しています (予定は作成・変更できます。作った予定は開発用の端末の点呼で使われます)
      </div>
      <div
        v-else
        class="mx-4 mt-3 rounded-lg bg-amber-100 border-2 border-amber-400 px-4 py-2 text-sm font-bold text-amber-900"
        data-testid="admin-dev-axis-banner"
      >
        開発用の記録を表示しています (見るだけです。変更はできません)
      </div>
    </template>
  </template>
</template>
