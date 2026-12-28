<script setup lang="ts">
/**
 * 本人確認の前 (待機画面 / 種別の選択画面) に届いたアルコール測定を知らせる
 * モーダル (Refs ippoan/rust-alc-api#644)。
 *
 * **測定を保存・紐付けはしない。** CoreS3 ハブ側が既に保存している
 * (`hub_measurements` に `session_id: null` で入る) ので、タブレットは
 * 「測りましたよ」と知らせるだけ。この記録は点呼ではないので、
 * 点呼の集計・一覧には一切混ざらない。
 *
 * # 出す条件
 *
 * 届いたその瞬間の段が **`nfc` / `choice` / `vehicle` / `medical`** のとき
 * (ユーザー要望:「アルコールチェックのボタン押した段階で表示し始めて」)。
 *
 * **`measuring` と `result` では出さない。**`measuring` に届いた値は
 * **点呼の測定そのもの**で `AlcMeasurement` が扱う — そこで出すと
 * 「1 回の測定が 2 か所に出る」うえ、**点呼の測定を「点呼には含まれません」と
 * 表示してしまう**。`result` も、FC-1200 が同じ結果を重ねて送った場合に
 * 同じ誤りが起きうるので外してある。
 *
 * **この段の判定が唯一の見分け方。** CoreS3 が送る JSON は点呼でもそうでなくても
 * 同一で、ハブ側の `hub_measurements` は**どちらも `session_id: null`** —
 * 点呼への紐付けはタブレットが自分の `measurements` レコードで行う。
 * `AlcMeasurement` は `v-if="step === 'measuring'"` の中にしか描画されないので、
 * 「点呼として消費された」⟺「`measuring` に届いた」が厳密に成立する。
 *
 * # 進み (`stage`) でも出す (Refs ippoan/rust-alc-api#644)
 *
 * **結果が出てから初めて出すのでは遅い。** ユーザーの要望は「チェッカーが動き出した
 * 時点から状態を見せる」こと。firmware の `EVT FC1200` 由来の進みを受けて、
 * ウォームアップの時点から開く。
 *
 * | `stage` | 扱い |
 * |---|---|
 * | `connected` / `warming_up` / `blow_waiting` / `measuring` | **開く + 60 秒を引き直す** |
 * | `idle` / `waiting_connection` | **閉じる** (用が済んだ / 居なくなった) |
 * | **`null` (`BLOW_TIMEOUT`)** | **閉じない。引き直しもしない** |
 * | `result_received` | 何もしない — 値は `reading` 側の watch が出す (そこから 60 秒) |
 *
 * **`null` で閉じないのが要点。** `BLOW_TIMEOUT` は firmware が計測待ちへ戻すだけで、
 * 「用が済んだ」でも「居なくなった」でもない。ここで閉じると**吹くのが遅れただけで
 * モーダルが消える**。かといって引き直すと、新しく知らせることが無いのに居座り続ける
 * ので、**走っている 60 秒はそのまま満了させる**。
 *
 * # 進みを出している間は前回の測定値を出さない
 *
 * `reading` は前の測定が残ったままなので、**ウォームアップで開いたときに
 * そのまま出すと「前の人の値」を見せてしまう**。`showValue` で切り分け、
 * 値は `reading` の watch で開いたときだけ出す。
 *
 * # 消える条件 (4 つとも close() を通る)
 *
 * - 「閉じる」/ 背景のタップ
 * - 60 秒 (AUTO_CLOSE_MS)
 * - **`measuring` に入った** (段の話。`stage` の `measuring` とは別物)
 * - **`stage` が `idle` / `waiting_connection` になった**
 *
 * **段が動いただけでは消さない。** 以前は無条件に消していたが、それだと
 * **ボタンを押した瞬間 (`choice` → `vehicle`/`medical`) に消えて**
 * 「押した段階から出し続ける」という要望が成立しない。
 *
 * # mount し直しでは開かない (Refs ippoan/alc-app#736)
 *
 * `useStrayAlcohol` の台帳 (`reading`) は **clear されない** — 前の測定が残ったまま。
 * ほかのタブから通常点呼に戻ると、このモーダルは `NormalMeasurement` ごと mount し直される。
 * mount した瞬間に今の `reading` を評価すると、**新しい測定が無いのに前の測定で開く**。
 * そこで mount 時点の `seq` を基準 (`baselineSeq`) に控え、**それより新しい `seq` が
 * 届いたときだけ**開く (`AlcMeasurement` の `strayBaselineSeq` と同じ考え方)。
 * 進み (`stage`) の側は mount 時にも評価する — チェッカーが動いている途中に開き直したら
 * 進みを出すのは正しく、値は出さない (`showValue = false`) ので前の測定は見えない。
 *
 * # 体温の段 (`medical`) では「まだ点呼は終わっていません」と出す
 *
 * 免許証をかざした本人が体温を測る前に吹くと、測定値「0.000 正常」を見て終わったと思い、離れてしまう
 * (2026-12-28 北九州で 2 回。点呼の記録が残らなかった)。この段では吹きかけの案内も測定値の札も出さず、
 * 先に体温を測ることと、後で吹き直すことを大きく出して音で知らせる (結果は点呼に使わない = ユーザー決定)。
 * 音は吹きかけ待ちになったときと、吹き終えたとき。吹き終えた後の案内は、チェッカーが切れても消さない。
 *
 * `NormalMeasurement` の状態機械 (段の代入) には一切触らない。
 */
import type { StrayAlcoholReading, NormalMeasurementStep, Fc1200State } from '~/types'
import { alcoholResultLabel, alcoholResultClass } from '~/utils/alcohol'
import { playWarning } from '~/utils/chime'

/**
 * 出しておく時間。これを過ぎたら黙って消える (ユーザー決定)。
 * **知らせるだけ**なので長くてよい。
 */
const AUTO_CLOSE_MS = 60_000

/**
 * 届いたときに出してよい段。**`measuring` / `result` を入れないこと** —
 * 上の doc のとおり、点呼の測定を「点呼には含まれません」と表示してしまう。
 */
const SHOW_STEPS: readonly NormalMeasurementStep[] = ['nfc', 'choice', 'vehicle', 'medical']

/** この進みが届いたら開く (+ 60 秒を引き直す)。`result_received` は入れない — 上の doc 参照 */
const OPENING_STAGES: readonly Fc1200State[] = ['connected', 'warming_up', 'blow_waiting', 'measuring']

/** この進みが届いたら閉じる。チェッカーの用が済んだ / 居なくなった */
const CLOSING_STAGES: readonly Fc1200State[] = ['idle', 'waiting_connection']

const props = defineProps<{
  /** 直近に届いた本人確認前のアルコール測定 (null = まだ 1 件も無い) */
  reading: StrayAlcoholReading | null
  /** NormalMeasurement の今の段 */
  step: NormalMeasurementStep
  /** FC-1200 の進み (firmware の `EVT FC1200` 由来)。`null` = 分かっていない */
  stage: Fc1200State | null
}>()

const shown = ref(false)
/** 体温を測る前か (上の doc「体温の段」) */
const beforeTemperature = computed(() => props.step === 'medical')
/** いま測定値を出してよいか。進みで開いたときは前回の値を出さない (上の doc) */
const showValue = ref(false)
let closeTimer: ReturnType<typeof setTimeout> | null = null

function clearCloseTimer() {
  if (closeTimer === null) return
  clearTimeout(closeTimer)
  closeTimer = null
}

function close() {
  clearCloseTimer()
  shown.value = false
}

/** 出して 60 秒を張り直す。**張る場所はここ 1 か所** */
function open() {
  clearCloseTimer()
  shown.value = true
  closeTimer = setTimeout(close, AUTO_CLOSE_MS)
}

/**
 * mount 時点の `seq`。台帳は clear されないので、これ以下の `seq` は「前の測定」として
 * 開かない (上の doc「mount し直しでは開かない」)。
 */
const baselineSeq = props.reading?.seq ?? 0

// 新しい測定が届くたびに一度評価する。前の測定が表示中でも close() で必ず畳む
// (張る場所 1 か所・消す場所 1 か所・閉じる道 1 本)。
// **`immediate` は付けない** — mount 時に評価すると前の測定で開いてしまう (#736)。
watch(() => props.reading?.seq, (seq) => {
  close()
  if (seq === undefined || seq <= baselineSeq) return
  if (!SHOW_STEPS.includes(props.step)) return
  showValue.value = true
  open()
  if (beforeTemperature.value) playWarning()
})

// 進みが変わるたびに評価する。**同じ進みが 2 回続けて届いても 1 回しか効かない**
// (watch は値が変わったときだけ走る) — firmware は CONNECTED/WARMING を繰り返し流す
watch(() => props.stage, (stage) => {
  if (stage == null) return                     // BLOW_TIMEOUT (null)。閉じない・引き直さない
  if (CLOSING_STAGES.includes(stage)) {
    if (!(beforeTemperature.value && showValue.value)) close()
    return
  }
  if (!OPENING_STAGES.includes(stage)) return   // result_received は reading 側に任せる
  if (!SHOW_STEPS.includes(props.step)) return
  showValue.value = false
  open()
  if (beforeTemperature.value && stage === 'blow_waiting') playWarning()
}, { immediate: true })

// **点呼の測定が始まったら引っ込める。** それ以外の段の動きでは消さない —
// 消すと「ボタンを押した段階から出し続ける」が成立しない (上の doc)
watch(() => props.step, (step) => {
  if (step === 'measuring') close()
})

onUnmounted(clearCloseTimer)

const measuredAtLabel = computed(() => {
  const d = props.reading?.measuredAt
  if (!d) return ''
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
})

// 吹込不良 (error) は「測れなかった」だけでアルコールが出たわけではないので、
// このモーダルの中だけ normal と同じ扱いにする (色の定義は alcoholResultClass に
// 集約したまま、引数側で寄せる)。基準超過 (over) だけを赤で目立たせる (ユーザー判断)。
// alcoholResultClass は error を黄にするが、このモーダルは error を normal に
// 読み替えて渡すので緑のまま (ユーザー判断)。
const badgeClass = computed(() => alcoholResultClass(props.reading?.result === 'over' ? 'over' : 'normal', props.reading?.value ?? 0))
</script>

<template>
  <div
    v-if="shown"
    data-testid="stray-alcohol-modal"
    class="fixed inset-0 z-50 flex items-center justify-center bg-black/70"
    @click.self="close"
  >
    <div v-if="beforeTemperature" role="alert" data-testid="stray-alcohol-before-temperature" class="bg-white rounded-2xl border-4 border-red-500 shadow-xl p-8 text-center max-w-lg">
      <h3 class="text-3xl font-bold text-red-700 mb-4">
        {{ showValue ? 'まだ点呼は終わっていません' : 'まだ吹かないでください' }}
      </h3>
      <p class="text-2xl font-bold text-gray-800 mb-4">先に体温を測ってください</p>
      <p class="text-lg text-gray-700 mb-6">
        {{ showValue ? '体温を測ったあと、もう一度アルコールを吹いてください。いま吹いた結果は点呼に使われません。' : '体温を測ると、アルコールの画面に進みます。' }}
      </p>
      <button
        data-testid="stray-alcohol-modal-close"
        class="px-6 py-3 bg-gray-200 text-gray-700 rounded-lg text-lg hover:bg-gray-300"
        @click="close"
      >
        閉じる
      </button>
    </div>
    <div v-else class="bg-white rounded-2xl shadow-xl p-8 text-center max-w-sm">
      <h3 class="text-lg font-semibold text-gray-800 mb-1">
        アルコールチェッカーが測定しました
      </h3>
      <p class="text-sm text-gray-500 mb-4">本人確認なしの測定です</p>

      <!-- 進み (ウォームアップ中 / 息を吹きかけてください / 測定中…)。
           点呼の測定画面と**同じ部品**を使う (2 実装目を作らない) -->
      <div v-if="!showValue" class="flex flex-col items-center gap-4 mb-4">
        <AlcoholStageIndicator :state="stage" />
      </div>

      <template v-if="showValue && reading">
        <div class="mb-2">
          <span
            v-if="reading.result !== 'error'"
            data-testid="stray-alcohol-modal-value"
            class="text-2xl font-bold text-gray-800"
          >{{ reading.value.toFixed(3) }} mg/L</span>
          <span
            data-testid="stray-alcohol-modal-result"
            class="ml-2 px-2 py-0.5 rounded text-xs font-medium"
            :class="badgeClass"
          >{{ alcoholResultLabel(reading.result, reading.value) }}</span>
        </div>
        <p class="text-xs text-gray-500 mb-4">
          {{ measuredAtLabel }} に記録しました — この記録は点呼には含まれません
        </p>
      </template>
      <p v-else class="text-xs text-gray-500 mb-4">この記録は点呼には含まれません</p>
      <button
        data-testid="stray-alcohol-modal-close"
        class="px-4 py-2 bg-gray-200 text-gray-700 rounded-lg text-sm hover:bg-gray-300"
        @click="close"
      >
        閉じる
      </button>
    </div>
  </div>
</template>
