<script setup lang="ts">
/** 「スマホでログイン」のタブの「電波の強さ」(仕組みは `useBtSignal`)。画面を閉じたら消える */
import type { BtSignalRow } from '~/composables/useBtSignal'

const props = defineProps<{ address: string, deskMin: number | null }>()
const { running, error, rows, place, start, stop } = useBtSignal(() => props.address)

const latest = computed(() => rows.value[0] ?? null)

const time = (at: number) => new Date(at).toLocaleTimeString('ja-JP', { timeZone: 'Asia/Tokyo' })
const KIND_LABELS: Record<Exclude<BtSignalRow['kind'], 'error'>, string> = {
  received: '受けられた',
  silent: '応答したが電波を受けられない (アプリが古いか、携帯の許可が無い)',
  unreachable: '呼び出しに応答なし',
}
const result = (row: Pick<BtSignalRow, 'kind' | 'message'>) => row.kind === 'error' ? `確かめられませんでした: ${row.message}` : KIND_LABELS[row.kind]
const reached = (r: boolean | null) => r === null ? '-' : r ? 'あり' : 'なし'
const screen = (on: boolean | null) => on === null ? '—' : on ? 'オン' : 'オフ'
</script>

<template>
  <section data-testid="bt-signal" class="bg-white rounded-lg shadow p-4 space-y-3">
    <div class="flex items-center gap-2">
      <h3 class="font-semibold">
        電波の強さ
      </h3>
      <button
        data-testid="bt-signal-toggle"
        class="px-3 py-1 text-sm rounded text-white"
        :class="running ? 'bg-gray-600' : 'bg-blue-600'"
        @click="running ? stop() : start()"
      >
        {{ running ? '止める' : '測りはじめる' }}
      </button>
    </div>
    <p class="text-sm text-gray-600">
      {{ deskMin === null ? '目安です。ログインには使っていません' : `${deskMin} dBm 以上のときを「机の上」と見て、ログインに使っています` }}
    </p>
    <p v-if="error" data-testid="bt-signal-error" class="text-sm text-red-600">
      {{ error }}
    </p>

    <div v-if="latest" data-testid="bt-signal-latest">
      <p v-if="latest.strength" class="text-4xl font-bold">
        {{ latest.strength.median }} <span class="text-lg font-normal">dBm</span>
      </p>
      <p :class="latest.strength ? 'text-sm text-green-700' : 'text-lg font-bold text-red-600'">
        {{ result(latest) }}
      </p>
    </div>
    <p v-else-if="running" data-testid="bt-signal-waiting" class="text-gray-500">
      測っています (15 秒ほどかかります)
    </p>

    <label class="block text-sm">場所のメモ (次の行から付きます)
      <input v-model="place" data-testid="bt-signal-place" maxlength="40" placeholder="机・廊下・隣の部屋 など" class="block border rounded px-2 py-1 w-full max-w-xs">
    </label>

    <div v-if="rows.length" class="overflow-x-auto">
      <table class="w-full text-sm">
        <thead>
          <tr class="text-left text-gray-500">
            <th class="pr-3">時刻</th>
            <th class="pr-3">場所</th>
            <th class="pr-3">中央値</th>
            <th class="pr-3">最小〜最大</th>
            <th class="pr-3">受けた数</th>
            <th class="pr-3">呼び出しの応答</th>
            <th class="pr-3">携帯の画面</th>
            <th>結果</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in rows" :key="row.id" data-testid="bt-signal-row" class="border-t">
            <td class="pr-3 whitespace-nowrap">{{ time(row.at) }}</td>
            <td class="pr-3">{{ row.place }}</td>
            <td class="pr-3">{{ row.strength?.median ?? '-' }}</td>
            <td class="pr-3 whitespace-nowrap">{{ row.strength ? `${row.strength.min}〜${row.strength.max}` : '-' }}</td>
            <td class="pr-3">{{ row.strength?.count ?? 0 }}</td>
            <td class="pr-3">{{ reached(row.reachable) }}</td>
            <td class="pr-3">{{ screen(row.screenOn) }}</td>
            <td>{{ result(row) }}</td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>
