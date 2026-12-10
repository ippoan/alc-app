<script setup lang="ts">
import type { MeasurementResult } from '~/types'
import { useStepLog } from '~/utils/page-log'
import { ensureInspectionEmployee, startMeasurement, updateMeasurement, uploadFacePhoto } from '~/utils/api'

// アルコール検知器の点検 (通常点呼のハンバーガーの「点検」)。点検用の乗務員 (社員番号 99999「点検用」。
// テナントに居なければサーバーが作る) の名義でアルコールだけを測り、実際に検知させる。
// 検知した測定を保存すると、サーバー (alc-measurements-worker) が既存のアルコール検知メールを
// 通知のグループ「アルコール検知」へ送る — この画面はメールを送らない。
// 点呼の記録は作らない (完了の PUT に `record_as_tenko` を付けない)。本人確認・体温の段も無い。
// 吹き込みの写真・録画は通常点呼と同じ部品 (`useBlowVideoRecording`) で撮って保存し、写真は測定の
// `face_photo_url` に載せる — 検知メールはサーバーがこの写真を添付して送る。

type Step = 'ready' | 'measuring' | 'result'

const step = ref<Step>('ready')
// 段が変わるたびに `PC STEP inspection.<段>` を端末ログへ (Refs ippoan/alc-app#813)
useStepLog('inspection', step)
const employeeId = ref('')
const employeeName = ref('')
const measurementId = ref<string | null>(null)
const starting = ref(false)
const startError = ref<string | null>(null)
const result = ref<MeasurementResult | null>(null)
const saving = ref(false)
const saveError = ref<string | null>(null)
/** 写真を保存できたか (null = まだ / 撮れなかった) */
const photoSaved = ref<boolean | null>(null)

const {
  videoRef,
  isCameraActive,
  isRecording,
  startCamera,
  stopCamera,
  onAlcStateChange,
  snapshot,
  takeMeasuringPhoto,
  finishRecording,
  uploadRecording,
  reset: resetRecording,
} = useBlowVideoRecording()

// 測定の段でだけカメラを起こす (カメラが無い端末でも測定は続く)
watch(step, (s, prev) => {
  if (s === 'measuring') void startCamera()
  else if (prev === 'measuring') stopCamera()
})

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

/** 吹き込みの写真を上げて URL を返す。撮れない・上げられないときは undefined (測定の保存は止めない) */
async function savePhoto(photo: Blob | null): Promise<string | undefined> {
  if (!photo) return undefined
  try {
    const url = await uploadFacePhoto(photo)
    photoSaved.value = true
    return url
  }
  catch (e) {
    console.warn('[Inspection] photo upload failed:', e)
    photoSaved.value = false
    return undefined
  }
}

async function onResult(r: MeasurementResult) {
  const id = measurementId.value!
  // 測定中 (measuring) に入った瞬間の写真を使う。無ければ録画を止める前にここで撮る
  const photo = takeMeasuringPhoto() ?? await snapshot().catch(() => null)
  result.value = r
  step.value = 'result'
  await finishRecording(employeeId.value, id)
  saving.value = true
  saveError.value = null
  try {
    const facePhotoUrl = await savePhoto(photo)
    await updateMeasurement(id, {
      status: 'completed',
      alcohol_value: r.alcoholValue,
      result_type: r.resultType,
      device_use_count: r.deviceUseCount,
      measured_at: r.measuredAt.toISOString(),
      face_photo_url: facePhotoUrl,
    })
    uploadRecording(id)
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
  resetRecording()
  photoSaved.value = null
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
        検知すると、通知の「アルコール検知」の宛先に写真付きのメールが届きます。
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
      <!-- v-show: カメラの start の時点で video が在る必要がある (通常点呼と同じ) -->
      <div v-show="isCameraActive" class="relative flex justify-center">
        <video ref="videoRef" autoplay playsinline muted class="w-full aspect-video rounded-lg object-cover border border-gray-200" />
        <div v-if="isRecording" class="absolute top-1 left-1 bg-red-600 text-white text-xs px-1.5 py-0.5 rounded">録画中</div>
      </div>
      <AlcMeasurement :employee-id="employeeId" @result="onResult" @state-change="onAlcStateChange" />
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
      <p v-if="!saving && photoSaved === true" data-testid="inspection-photo-saved" class="text-center text-xs text-gray-500">写真を保存しました</p>
      <p v-if="!saving && photoSaved === false" data-testid="inspection-photo-failed" class="text-center text-xs text-amber-600">写真を保存できませんでした</p>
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
