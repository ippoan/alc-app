<script setup lang="ts">
/**
 * 指静脈で本人確認している画面に添える「顔認証でやる」(Refs ippoan/alc-app#975)。
 *
 * 人が先に決まっている (免許証・カード・社員番号、この席に控えた運行管理者) 画面だけに置く — 顔認証は 1:1 で、
 * 誰か分からない状態からは確かめられない。押すと:
 * 1. 画面が人を決めたときに引いた社員の行で顔の登録を見る (`checkFaceApproval`)。未登録・審査中・却下なら
 *    理由を出して止める (スキップで通さない。指静脈はそのまま使える)。ここでは社員を引き直さない — 血圧測定台の鍵は
 *    社員 1 人を引く口を持たない
 * 2. 端末の顔がサーバーの登録時刻より古いか無ければ、顔データを最新にして (`useFaceSync` の force)、`FaceAuth` (mode="verify") を出す
 * 3. 一致したら `verified` を出す (本人確認の方法は `face`)。「指静脈に戻る」で閉じる
 *
 * 一致した後に何をするか (点呼を始める・測定へ進む・通話を始める) は画面が決める。
 */
import type { FaceAuthResult } from '~/types'
import { checkFaceApproval } from '~/utils/face-approval'
import type { FaceLogContext } from '~/utils/face-event'
import { isFaceDescriptorCurrent } from '~/utils/face-db'
import { FACE_MODEL_VERSION } from '~/composables/useFaceDetection'

/** 確かめる人 (人を決めたときに引いた社員の行。顔の登録の状態を見る) */
interface FaceIdentityEmployee {
  id: string
  name: string
  face_approval_status?: string
  face_embedding_at?: string | null
}

const props = withDefaults(defineProps<{
  /** 確かめる人 */
  employee: FaceIdentityEmployee
  /** ボタンの文言 */
  label?: string
  /** ボタンを押せない (指静脈の照合中など) */
  disabled?: boolean
  /** 顔認証の結果を送る先の画面 (`FaceAuth` の `logContext`。kiosk / bp / remote / it-tenko) */
  logContext?: FaceLogContext
  /** 出したらすぐ顔認証を始める (ボタンを押させない。画面が「顔認証で」を押させた後に出すとき) */
  auto?: boolean
  /** 顔認証をやめて戻るボタンの文言 */
  backLabel?: string
  /** 顔で確かめられないときに理由の後へ添える、次の操作 (指静脈の無い画面で替える) */
  failureHint?: string
}>(), {
  label: '顔認証でやる',
  disabled: false,
  logContext: undefined,
  auto: false,
  backLabel: '指静脈に戻る',
  failureHint: '指静脈で本人確認してください',
})

const emit = defineEmits<{
  /** 顔が一致した (`method: 'face'`)。確かめた人も渡す */
  verified: [result: FaceAuthResult, employee: FaceIdentityEmployee]
  /** 顔認証の画面を出している間 true (画面は指静脈の自動の照合を止める) */
  active: [active: boolean]
  /** 戻るボタンで顔認証をやめた */
  back: []
}>()

const { sync: faceSync } = useFaceSync()

/** 顔認証の画面を出している */
const active = ref(false)
/** 顔データの同期の途中 */
const preparing = ref(false)
/** 先へ進めなかった理由 */
const error = ref<string | null>(null)

async function start() {
  error.value = null
  const approval = checkFaceApproval(props.employee)
  if (approval.kind !== 'require_face') {
    // 顔で確かめられない人では親に知らせない (キオスクのカメラ・指静脈を止めて戻すだけになる)
    error.value = `${approval.message}。${props.failureHint}`
    return
  }
  // 顔データの同期 (「確認中…」) の間から、親に指静脈の照合を止めさせる (Refs ippoan/alc-app#1015)。
  // FaceAuth を出す (`active`) のは同期の後 — 古い顔データで照合すると一致度 0 で必ず落ちる
  emit('active', true)
  preparing.value = true
  try {
    // 古い顔データで落とさないよう、ここは間引かずに取り直す。運行管理者席では席の鍵で取る (Refs ippoan/alc-app#1015)
    // 端末の顔がこの人の登録時刻より古くなければ、全員ぶんを取り直さずに始める (点呼受付は先に取ってある)
    if (!await isFaceDescriptorCurrent(props.employee.id, props.employee.face_embedding_at, FACE_MODEL_VERSION)) {
      await faceSync({ force: true, scope: props.logContext?.scope })
    }
    active.value = true
  }
  catch {
    // 同期が throw した: 顔認証を出さずに終わる (下で指静脈の照合を戻させる)
    error.value = `顔データを取り直せませんでした。${props.failureHint}`
  }
  finally {
    preparing.value = false
    if (!active.value) emit('active', false)
  }
}

function onResult(result: FaceAuthResult) {
  // 一致しなかったときは FaceAuth が「もう一度」を出す
  if (!result.verified) return
  emit('verified', { ...result, method: 'face' }, props.employee)
}

function back() {
  active.value = false
  error.value = null
  emit('active', false)
  emit('back')
}

onMounted(() => {
  if (props.auto) void start()
})
</script>

<template>
  <div data-testid="face-identity-option">
    <template v-if="active">
      <FaceAuth :employee-id="employee.id" mode="verify" :log-context="logContext" allow-masked @result="onResult" @cancel="back" />
      <button
        data-testid="face-identity-back"
        class="w-full mt-4 px-4 py-3 bg-white border border-emerald-600 text-emerald-700 rounded-xl font-medium hover:bg-emerald-50 transition-colors"
        @click="back"
      >
        {{ backLabel }}
      </button>
    </template>
    <template v-else>
      <button
        data-testid="face-identity-start"
        :disabled="disabled || preparing"
        class="w-full px-4 py-3 bg-white border border-blue-600 text-blue-700 rounded-xl font-medium disabled:opacity-50 hover:bg-blue-50 transition-colors"
        @click="start"
      >
        {{ preparing ? '確認中…' : label }}
      </button>
      <p v-if="error" data-testid="face-identity-error" class="mt-2 text-sm text-red-600">{{ error }}</p>
    </template>
  </div>
</template>
