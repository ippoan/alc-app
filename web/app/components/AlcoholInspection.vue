<script setup lang="ts">
import type { MeasurementResult } from '~/types'
import { ensureInspectionEmployee, startMeasurement, updateMeasurement } from '~/utils/api'

// アルコール検知器の点検 (通常点呼のハンバーガーの「点検」)。点検用の乗務員 (社員番号 99999「点検用」。
// テナントに居なければサーバーが作る) の名義でアルコールだけを測り、実際に検知させる。
// 検知した測定を保存すると、サーバー (alc-measurements-worker) が既存のアルコール検知メールを
// 通知のグループ「アルコール検知」へ送る — この画面はメールを送らない。
// 点呼の記録は作らない (完了の PUT に `record_as_tenko` を付けない)。本人確認・体温・顔写真の段も無い。

type Step = 'ready' | 'measuring' | 'result'

const step = ref<Step>('ready')
const employeeId = ref('')
const employeeName = ref('')
const measurementId = ref<string | null>(null)
const starting = ref(false)
const startError = ref<string | null>(null)
const result = ref<MeasurementResult | null>(null)
const saving = ref(false)
const saveError = ref<string | null>(null)

/** 検知したか (機器の判定ではなくアルコール値。検知メールの条件と同じ「0 より上」) */
const detected = computed(() => (result.value?.alcoholValue ?? 0) > 0)

// CoreS3 / Vein Station の画面を PC の段に連動させる (通常点呼と同じ口。ready は待機と同じ扱い)
const { syncStep, sendResult, sendMeasurementId } = useCoreS3Stage()
watch(step, s => syncStep(s === 'ready' ? 'nfc' : s), { immediate: true })

async function start() {
  starting.value = true
  startError.value = null
  try {
    const emp = await ensureInspectionEmployee()
    const m = await startMeasurement(emp.id)
    employeeId.value = emp.id
    employeeName.value = emp.name
    measurementId.value = m.id
    sendMeasurementId(m.id)
    step.value = 'measuring'
  }
  catch (e) {
    console.warn('[Inspection] start failed:', e)
    startError.value = '点検を始められませんでした。通信を確かめてもう一度押してください'
  }
  finally {
    starting.value = false
  }
}

async function onResult(r: MeasurementResult) {
  result.value = r
  step.value = 'result'
  saving.value = true
  saveError.value = null
  try {
    await updateMeasurement(measurementId.value!, {
      status: 'completed',
      alcohol_value: r.alcoholValue,
      result_type: r.resultType,
      device_use_count: r.deviceUseCount,
      measured_at: r.measuredAt.toISOString(),
    })
  }
  catch (e) {
    console.warn('[Inspection] save failed:', e)
    saveError.value = '記録を保存できませんでした。メールは送られていません'
  }
  finally {
    saving.value = false
  }
  sendResult(r)
}

function reset() {
  step.value = 'ready'
  employeeId.value = ''
  employeeName.value = ''
  measurementId.value = null
  result.value = null
  saveError.value = null
  startError.value = null
}
</script>

<template>
  <div class="w-full max-w-md mx-auto px-4 py-4 flex flex-col gap-4" data-testid="alcohol-inspection">
    <h1 class="text-2xl font-bold text-gray-800 text-center">検知器の点検</h1>

    <div v-if="step === 'ready'" class="bg-white rounded-2xl p-6 shadow-sm flex flex-col gap-4">
      <p class="text-sm text-gray-600">
        アルコールを含む洗口液などを口に含んでから吹き込み、検知器がアルコールを検知することを確かめます。
        検知すると、通知の「アルコール検知」の宛先にメールが届きます。
      </p>
      <p v-if="startError" data-testid="inspection-start-error" class="text-sm text-red-600">{{ startError }}</p>
      <button
        data-testid="inspection-start"
        :disabled="starting"
        class="w-full px-6 py-3 bg-blue-600 text-white rounded-xl font-medium disabled:opacity-50 hover:bg-blue-700 transition-colors"
        @click="start"
      >
        {{ starting ? '準備中...' : '点検を始める' }}
      </button>
    </div>

    <div v-if="step === 'measuring'" class="bg-white rounded-2xl p-6 shadow-sm flex flex-col gap-4">
      <h2 class="text-lg font-semibold text-gray-700">アルコール測定 ({{ employeeName }})</h2>
      <AlcMeasurement :employee-id="employeeId" @result="onResult" />
      <button
        data-testid="inspection-cancel"
        class="w-full px-4 py-2 bg-gray-200 text-gray-700 rounded-lg text-sm hover:bg-gray-300"
        @click="reset"
      >
        キャンセル
      </button>
    </div>

    <div v-if="step === 'result' && result" class="bg-white rounded-2xl p-6 shadow-sm flex flex-col gap-4">
      <p class="text-center text-3xl font-bold" :class="detected ? 'text-green-700' : 'text-red-600'">
        {{ result.alcoholValue.toFixed(2) }} mg/L
      </p>
      <p v-if="saving" class="text-center text-sm text-gray-500">保存中...</p>
      <p v-else-if="saveError" data-testid="inspection-save-error" class="text-center text-sm text-red-600">{{ saveError }}</p>
      <p v-else-if="detected" data-testid="inspection-detected" class="text-center text-sm text-green-700">
        検知しました。検知器は正常です。「アルコール検知」の宛先にメールが届きます
      </p>
      <p v-else data-testid="inspection-not-detected" class="text-center text-sm text-red-600">
        検知しませんでした。アルコールを含む洗口液などを口に含んで、もう一度点検してください
      </p>
      <button
        data-testid="inspection-again"
        :disabled="saving"
        class="w-full px-6 py-3 bg-blue-600 text-white rounded-xl font-medium disabled:opacity-50 hover:bg-blue-700 transition-colors"
        @click="reset"
      >
        もう一度点検する
      </button>
    </div>
  </div>
</template>
