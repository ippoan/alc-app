<script setup lang="ts">
/**
 * 運行管理者の画面の「スマホの近さ (試作)」タブ (Refs ippoan/alc-app#1228)。
 * 仕組み・拡張とのメッセージ・割り切りは `~/utils/ble-presence` の先頭のコメント。
 * ★ 鍵は password 型の入力欄だけで扱い、画面・console に出さない
 */
import {
  BLE_JUDGEMENT_LABELS, BLE_PRESENCE_DEFAULTS, BLE_PRESENCE_INSTALL_URL, BLE_STATS,
  blePing, blePresenceUnsupportedMessage, calibrate, fetchBleStatus, judge, loadStore, makeNonce, removePair, savePair, summarize, validatePair,
  type BleFailure, type BleJudgement, type BlePairSettings, type BleStatus, type BleSummary,
} from '~/utils/ble-presence'

const unsupported = blePresenceUnsupportedMessage()

const status = ref<BleStatus | BleFailure | null>(null)
async function loadStatus() {
  status.value = null
  status.value = await fetchBleStatus()
}

const store = ref(loadStore())
const pairIds = computed(() => Object.keys(store.value.pairs))
const selectedId = ref<string | null>(pairIds.value[0] ?? null)

const message = ref('')
const busy = ref(false)
const result = ref<{ summary: BleSummary, judgement: BleJudgement } | { error: string } | null>(null)

/** 選んだ組の編集中の設定 */
const form = ref<BlePairSettings | null>(null)
watch(selectedId, (id) => {
  form.value = id ? { ...store.value.pairs[id]! } : null
  result.value = null
  message.value = ''
}, { immediate: true })

// --- 組の追加 ---
const newPair = ref({ label: '', deviceIdHex: '', keyHex: '' })
async function addPair() {
  const id = newPair.value.deviceIdHex.trim().toLowerCase()
  const settings: BlePairSettings = { ...BLE_PRESENCE_DEFAULTS, label: newPair.value.label.trim(), keyHex: newPair.value.keyHex.trim() }
  const error = validatePair(id, settings)
  if (error) {
    message.value = error
    return
  }
  store.value = savePair(id, settings)
  newPair.value = { label: '', deviceIdHex: '', keyHex: '' }
  selectedId.value = id
  // 選び直し (watch) が文言を消した後に出す
  await nextTick()
  message.value = '追加しました'
}

function deletePair(id: string) {
  if (!confirm(`「${store.value.pairs[id]!.label || id}」を消しますか`)) return
  store.value = removePair(id)
  if (selectedId.value === id) selectedId.value = pairIds.value[0] ?? null
}

function saveForm(): boolean {
  const error = validatePair(selectedId.value!, form.value!)
  if (error) {
    message.value = error
    return false
  }
  store.value = savePair(selectedId.value!, form.value!)
  message.value = '保存しました'
  return true
}

// --- 呼びかけ ---
/** 呼びかけて集計する。失敗は result に文言を入れて null */
async function ping(): Promise<BleSummary | null> {
  const id = selectedId.value!
  const settings = form.value!
  busy.value = true
  result.value = null
  message.value = ''
  try {
    const nonce = makeNonce()
    const reply = await blePing(nonce, settings.seconds)
    if (!reply.ok) {
      result.value = { error: reply.message }
      return null
    }
    const summary = await summarize(reply.responses, nonce, { deviceIdHex: id, keyHex: settings.keyHex })
    result.value = { summary, judgement: judge(summary, settings) }
    return summary
  }
  finally {
    busy.value = false
  }
}

async function calibrateHere() {
  const summary = await ping()
  if (!summary) return
  const next = calibrate(summary, form.value!)
  if (next === null) {
    message.value = 'スマホから応答が無かったので校正できませんでした'
    return
  }
  if (!confirm(`閾値を ${form.value!.thresholdDbm} dBm から ${next} dBm に変えて保存しますか`)) return
  form.value!.thresholdDbm = next
  saveForm()
}

const fmt = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1))

onMounted(() => {
  if (!unsupported) void loadStatus()
})
</script>

<template>
  <div class="w-full max-w-3xl mx-auto space-y-4">
    <h2 class="text-lg font-bold">
      スマホの近さ (試作)
    </h2>

    <p v-if="unsupported" data-testid="ble-unsupported" class="text-red-600">
      {{ unsupported }}
    </p>

    <template v-else>
      <!-- 拡張の状態 -->
      <section class="bg-white rounded-lg shadow p-4 space-y-2">
        <div class="flex items-center gap-2">
          <h3 class="font-semibold">
            拡張の状態
          </h3>
          <button data-testid="ble-status-reload" class="px-2 py-1 text-sm rounded bg-gray-100 hover:bg-gray-200" @click="loadStatus">
            読み直す
          </button>
        </div>
        <p v-if="!status" data-testid="ble-status-loading" class="text-gray-500">
          確かめています
        </p>
        <div v-else-if="!status.ok" data-testid="ble-status-error" class="text-red-600 space-y-1">
          <p v-if="status.absent">
            拡張が入っていません。
            <a :href="BLE_PRESENCE_INSTALL_URL" target="_blank" rel="noopener" class="underline text-blue-700">入れ方</a>
          </p>
          <p v-else>
            {{ status.message }}
          </p>
        </div>
        <dl v-else data-testid="ble-status" class="grid grid-cols-[auto_1fr] gap-x-4 text-sm">
          <dt>拡張の版</dt>
          <dd>{{ status.extensionVersion || '-' }}</dd>
          <dt>PC 側の部品</dt>
          <dd :class="status.hostVersion ? '' : 'text-red-600'">
            {{ status.hostVersion ?? '入っていません' }}
          </dd>
          <template v-if="status.hostError">
            <dt>エラー</dt>
            <dd class="text-red-600">
              {{ status.hostError }}
            </dd>
          </template>
        </dl>
      </section>

      <!-- スマホの組 -->
      <section class="bg-white rounded-lg shadow p-4 space-y-3">
        <h3 class="font-semibold">
          スマホ
        </h3>
        <p v-if="!pairIds.length" data-testid="ble-no-pairs" class="text-gray-500">
          まだありません。下で追加してください
        </p>
        <ul v-else class="space-y-1">
          <li v-for="id in pairIds" :key="id" data-testid="ble-pair" class="flex items-center gap-2">
            <label class="flex items-center gap-2 flex-1">
              <input v-model="selectedId" type="radio" :value="id">
              <span>{{ store.pairs[id]!.label || '(名前なし)' }}</span>
              <span class="text-xs text-gray-500 font-mono">{{ id }}</span>
            </label>
            <button data-testid="ble-pair-delete" class="px-2 py-1 text-sm rounded text-red-700 hover:bg-red-50" @click="deletePair(id)">
              消す
            </button>
          </li>
        </ul>
        <form data-testid="ble-add" class="flex flex-wrap gap-2 items-end" @submit.prevent="addPair">
          <label class="text-sm">表示名<input v-model="newPair.label" data-testid="ble-add-label" class="block border rounded px-2 py-1"></label>
          <label class="text-sm">端末 ID (16 桁)<input v-model="newPair.deviceIdHex" data-testid="ble-add-device" class="block border rounded px-2 py-1 font-mono" autocomplete="off"></label>
          <label class="text-sm">鍵 (32 桁)<input v-model="newPair.keyHex" data-testid="ble-add-key" type="password" class="block border rounded px-2 py-1 font-mono" autocomplete="off"></label>
          <button type="submit" class="px-3 py-1 rounded bg-blue-600 text-white">
            追加
          </button>
        </form>
      </section>

      <p v-if="message" data-testid="ble-message" class="text-sm">
        {{ message }}
      </p>

      <!-- 選んだ組の設定と呼びかけ -->
      <section v-if="form" data-testid="ble-settings" class="bg-white rounded-lg shadow p-4 space-y-3">
        <h3 class="font-semibold">
          設定
        </h3>
        <div class="grid grid-cols-2 gap-2 text-sm">
          <label>表示名<input v-model="form.label" data-testid="ble-label" class="block border rounded px-2 py-1 w-full"></label>
          <label>鍵 (変えるときだけ)<input v-model="form.keyHex" data-testid="ble-key" type="password" class="block border rounded px-2 py-1 w-full font-mono" autocomplete="off"></label>
          <label>閾値 (dBm。これ以上なら近い)<input v-model.number="form.thresholdDbm" data-testid="ble-threshold" type="number" class="block border rounded px-2 py-1 w-full"></label>
          <label>呼びかける秒数 (1〜60)<input v-model.number="form.seconds" data-testid="ble-seconds" type="number" min="1" max="60" class="block border rounded px-2 py-1 w-full"></label>
          <label>判定に使う値
            <select v-model="form.stat" data-testid="ble-stat" class="block border rounded px-2 py-1 w-full">
              <option v-for="s in BLE_STATS" :key="s.value" :value="s.value">{{ s.label }}</option>
            </select>
          </label>
          <label>要る応答の数<input v-model.number="form.minCount" data-testid="ble-min-count" type="number" min="1" class="block border rounded px-2 py-1 w-full"></label>
          <label>校正の余裕 (dB)<input v-model.number="form.marginDb" data-testid="ble-margin" type="number" min="0" class="block border rounded px-2 py-1 w-full"></label>
        </div>
        <div class="flex gap-2">
          <button data-testid="ble-save" class="px-3 py-1 rounded bg-blue-600 text-white" @click="saveForm">
            保存
          </button>
          <button data-testid="ble-ping" class="px-3 py-1 rounded bg-green-600 text-white disabled:opacity-50" :disabled="busy" @click="ping">
            呼びかける
          </button>
          <button data-testid="ble-calibrate" class="px-3 py-1 rounded bg-gray-600 text-white disabled:opacity-50" :disabled="busy" @click="calibrateHere">
            この位置で校正
          </button>
        </div>

        <p v-if="busy" data-testid="ble-busy" class="text-blue-700 font-semibold">
          スマホの画面をつけてください ({{ form.seconds }} 秒ほど呼びかけます)
        </p>

        <p v-if="result && 'error' in result" data-testid="ble-ping-error" class="text-red-600">
          {{ result.error }}
        </p>
        <div v-else-if="result" class="space-y-2">
          <p data-testid="ble-judgement" class="text-xl font-bold" :class="result.judgement === 'near' ? 'text-green-700' : 'text-red-600'">
            {{ BLE_JUDGEMENT_LABELS[result.judgement] }}
          </p>
          <p data-testid="ble-summary" class="text-sm">
            本人の応答 {{ result.summary.count }} 件<template v-if="result.summary.stats">
              ・最初の応答 {{ fmt(result.summary.firstSeconds!) }} 秒・RSSI 中央値 {{ fmt(result.summary.stats.median) }} / 平均 {{ fmt(result.summary.stats.mean) }} / 最小 {{ result.summary.stats.min }} / 最大 {{ result.summary.stats.max }} dBm
            </template>
          </p>
          <table v-if="result.summary.rows.length" class="text-sm">
            <thead>
              <tr><th class="px-2 text-left">時刻 (ms)</th><th class="px-2 text-left">RSSI</th><th class="px-2 text-left">本人か</th></tr>
            </thead>
            <tbody>
              <tr v-for="(r, i) in result.summary.rows" :key="i" data-testid="ble-row">
                <td class="px-2">{{ r.t_ms }}</td>
                <td class="px-2">{{ r.rssi }}</td>
                <td class="px-2">{{ r.own ? '本人' : 'ほか' }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
    </template>
  </div>
</template>
