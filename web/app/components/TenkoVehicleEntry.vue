<script setup lang="ts">
import type { UpdateTenkoSessionVehicle, VehicleCandidate } from '~/types'
import { evtArg } from '~/composables/useCoreS3Serial'
import { getVehicleCandidates } from '~/utils/api'
import { previewVehicleCandidates } from '~/utils/tenko-preview'

/**
 * 車両番号の段 (自己点検表 業務前 二十 ハ)。点呼の開始 (再開) の直後に出る。
 *
 * **車検証の読み取りを優先する**: NFC を読める機体 (CoreS3・Vein Station) がつながっていれば電子車検証をかざしてもらい、
 * 管理番号 (`NFC_CARINS` の `mgno`) をそのままサーバーへ渡す。サーバーが車検証データに照合し、
 * 一致すればその登録番号が車両番号になる (取得元 `carins`)。
 * テンキーと入力欄は最初から並べて出し、車検証をかざしても、テンキーで一連指定番号 (ナンバーのひらがなの後の数字) を
 * 打って候補から選んでもよい (`sessionId` を渡したときだけ。候補は端末の営業所の車両が先、点呼の営業所に紐づいていない車両は色を変えて出す)。
 * 候補に無いときは、予定の車両番号を初期値にした入力欄で登録する。
 *
 * 電子車検証の読み取りは通常点呼 (`NormalMeasurement`) と同じイベント (`NFC_CARINS`) で、
 * 番号の取り出しも同じ `evtArg`。Vein Station のファームも CoreS3 と同じ hub-drivers の NFC で車検証を読んで
 * 同じ行を出すので、機体は `useUsbHub().nfc` の組から取る (キオスクは Vein Station のことが多い)。
 */
const props = defineProps<{
  /** 入力欄の値 (予定・セッションの車両番号が初期値)。親が持つ — 登録中の読み込み表示で消えないように */
  modelValue: string
  /** サーバーが車検証に一致する登録を見つけられなかった。テンキーで選ぶよう案内する */
  manualRequired?: boolean
  /** 点呼セッション。渡したときだけテンキーと候補を出す */
  sessionId?: string
  /** 画面確認: 候補をサーバーに聞かず見本から出す (テンキーで打って絞り込みを試せる) */
  preview?: boolean
  /** 横に広い置き場 (2 列の並び): テンキーと候補を左右に並べ、縦に伸ばさない */
  sideBySide?: boolean
}>()

const emit = defineEmits<{
  'update:modelValue': [value: string]
  submit: [data: UpdateTenkoSessionVehicle]
}>()

const nfc = useUsbHub().nfc
const carinsAvailable = nfc.isConnected
const readerLabel = nfc.label
/** rc= (読み取り失敗) か、管理番号の無い古いファーム */
const readError = ref(false)

const offCarinsEvent = nfc.onEvent((name, args) => {
  if (name !== 'NFC_CARINS') return
  const mgno = evtArg(args, 'mgno')
  if (evtArg(args, 'rc') || !mgno) {
    readError.value = true
    return
  }
  readError.value = false
  emit('submit', { carins_cert_no: mgno, ...typedExtra() })
})
onUnmounted(offCarinsEvent)

const trimmed = computed(() => props.modelValue.trim())

/**
 * 表示した時点の入力欄の値 (予定・セッションの車両番号)。乗務員が打ったかどうかをこれと比べて決める —
 * 初期値のまま登録したのに予定の番号を「乗務員が入力した車両番号」として残さないため
 */
const initialInput = props.modelValue.trim()

/** 乗務員が入力欄を変えていれば、打った値 (trim) を `vehicle_number_typed` として本文に足す */
function typedExtra(): Pick<UpdateTenkoSessionVehicle, 'vehicle_number_typed'> {
  const t = trimmed.value
  return t && t !== initialInput ? { vehicle_number_typed: t } : {}
}

/**
 * 「この番号で登録して次へ」と Enter。
 * 候補が 1 件なら選ばなくてもその候補で登録し、打った番号も記録に残す (ユーザー決定 2026-12-16)。
 * ただし候補が今の入力に対応しているときだけ — 引き直し中 (例「37」で 1 件 → 「3728」と打った直後) に押したら
 * 古い 1 件で登録せず、打った値で登録する
 */
function submitManual() {
  if (!trimmed.value) return
  const only = candidates.value.length === 1
    && !candidatesError.value
    && !candidatesLoading.value
    && candidatesFor.value === digits.value
    ? candidates.value[0]
    : undefined
  emit('submit', { ...(only ? candidateBody(only) : { vehicle_number: trimmed.value }), ...typedExtra() })
}

// 入力欄 (テンキーでも手でも打てる 1 つの欄) の最後の数字のかたまりで候補を引く — 「7601」でも
// 「品川 100 あ 7601」でも 7601。打つたびに引き直し、古い応答は捨てる。1 桁では候補が多すぎるので
// MIN_DIGITS 桁から引く
const MIN_DIGITS = 2
const digits = computed(() => props.modelValue.match(/(\d+)\D*$/)?.[1] ?? '')
const candidates = ref<VehicleCandidate[]>([])
const candidatesError = ref(false)
/** 今の `candidates` をどの数字で引いたか (押した時点の `digits` と比べ、古い候補で自動登録しない) */
const candidatesFor = ref('')
/** 候補を引き直している途中 */
const candidatesLoading = ref(false)
let latestRequest = 0
watch(digits, async (q) => {
  const mine = ++latestRequest
  candidatesError.value = false
  candidatesLoading.value = false
  if (q.length < MIN_DIGITS || !props.sessionId) {
    candidates.value = []
    candidatesFor.value = q
    return
  }
  if (props.preview) {
    candidates.value = previewVehicleCandidates(q)
    candidatesFor.value = q
    return
  }
  candidatesLoading.value = true
  try {
    const found = await getVehicleCandidates(props.sessionId, q)
    if (mine === latestRequest) candidates.value = found
  }
  catch {
    if (mine === latestRequest) {
      candidates.value = []
      candidatesError.value = true
    }
  }
  if (mine === latestRequest) {
    candidatesFor.value = q
    candidatesLoading.value = false
  }
})

/** 候補で登録するときの本文。車検証から出た候補は管理番号で登録し、取得元を車検証にする */
function candidateBody(c: VehicleCandidate): UpdateTenkoSessionVehicle {
  return c.carins_cert_no ? { carins_cert_no: c.carins_cert_no } : { vehicle_number: c.vehicle_number }
}

/** 候補を選ぶ (打っていれば打った番号も送る) */
function pick(c: VehicleCandidate) {
  emit('submit', { ...candidateBody(c), ...typedExtra() })
}

/** 2 列の並びで、テンキーと候補を左右に置くか (テンキーを出すときだけ) */
const wide = computed(() => props.sideBySide === true && !!props.sessionId)

function officeLabel(c: VehicleCandidate): string {
  if (!c.office_name) return '営業所が未設定'
  return c.company_name ? `${c.company_name} ${c.office_name}` : c.office_name
}
</script>

<template>
  <!--
    入力欄は 1 つ: テンキーでも手でも打て、最後の数字で候補を絞る。候補に無ければその値で登録する。
    wide (2 列の並び): 左に入力欄とテンキー、右に候補と「登録して次へ」(縦に伸ばさない)
  -->
  <div :class="wide ? 'grid grid-cols-2 gap-x-3 gap-y-2 items-start' : 'flex flex-col gap-4'" data-testid="vehicle-entry">
    <div v-if="carinsAvailable" class="flex flex-col gap-2 col-span-2">
      <p class="text-sm text-gray-600">
        電子車検証を {{ readerLabel }} にかざすか、下で車両番号を選んでください
      </p>
      <p v-if="readError" data-testid="carins-read-error" class="text-sm text-red-600">
        車検証を読み取れませんでした。もう一度かざすか、車両番号を入力してください
      </p>
      <p v-else-if="manualRequired" data-testid="carins-not-matched" class="text-sm text-red-600">
        車検証に一致する車両が見つかりませんでした。車両番号を入力してください
      </p>
    </div>

    <div :class="['flex flex-col gap-2', wide ? 'col-start-1 row-start-2' : '']">
      <label class="text-sm text-gray-600" for="vehicle-number-input">
        {{ sessionId ? 'ナンバーの右側の数字 (例: 7601) を打って候補から選ぶか、車両番号を入力' : '車両番号' }}
      </label>
      <input
        id="vehicle-number-input"
        data-testid="vehicle-number-input"
        :value="modelValue"
        type="text"
        placeholder="車両番号"
        class="w-full px-4 py-3 border border-gray-300 rounded-xl text-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
        @input="emit('update:modelValue', ($event.target as HTMLInputElement).value)"
        @keyup.enter="submitManual"
      >
      <EmployeeCodeKeypad
        v-if="sessionId"
        data-testid="vehicle-keypad"
        :model-value="modelValue"
        :show-submit="false"
        hide-display
        @update:model-value="(v: string) => emit('update:modelValue', v)"
      />
    </div>

    <!--
      候補の枠は高さを決めておき、その下の登録のボタンを動かさない (候補が多ければ枠の中だけ流れる)。
      wide では左 (入力欄とテンキー) と同じ高さに揃える
    -->
    <div :class="wide ? 'col-start-2 row-start-2 self-stretch relative' : ''">
      <div :class="['flex flex-col gap-2', wide ? 'absolute inset-0' : '']">
      <div
        v-if="sessionId"
        data-testid="vehicle-candidates"
        :class="['flex flex-col gap-2 overflow-y-auto rounded-xl border border-dashed border-gray-200 p-2', wide ? 'flex-1 min-h-0' : 'h-56']"
      >
        <p v-if="candidatesError" data-testid="vehicle-candidates-error" class="text-sm text-red-600">
          候補を読み込めませんでした。車両番号を入力して登録してください
        </p>
        <p v-else-if="digits && digits.length < MIN_DIGITS" data-testid="vehicle-candidates-more" class="text-sm text-gray-500">
          {{ MIN_DIGITS }} 桁以上打つと候補が出ます
        </p>
        <p v-else-if="digits && !candidates.length" data-testid="vehicle-candidates-empty" class="text-sm text-gray-500">
          候補がありません。車両番号を入力して登録してください
        </p>
        <button
          v-for="c in candidates"
          :key="`${c.vehicle_number}\n${c.carins_cert_no ?? ''}`"
          data-testid="vehicle-candidate"
          :data-linked="c.linked"
          :class="[
            'shrink-0 w-full px-4 rounded-xl border text-left flex items-center justify-between gap-2',
            wide ? 'py-2' : 'py-3',
            c.linked ? 'bg-white border-gray-300 hover:bg-gray-50' : 'bg-amber-50 border-amber-300 hover:bg-amber-100',
          ]"
          @click="pick(c)"
        >
          <span class="text-lg font-medium text-gray-800">{{ c.vehicle_number }}</span>
          <span :class="['text-xs', c.linked ? 'text-gray-500' : 'text-amber-800 font-medium']">{{ officeLabel(c) }}</span>
        </button>
      </div>
      <button
        data-testid="submit-vehicle-number"
        :disabled="!trimmed"
        class="w-full px-6 py-3 bg-blue-600 text-white rounded-xl font-medium disabled:opacity-50 hover:bg-blue-700 transition-colors"
        @click="submitManual"
      >
        {{ sessionId ? 'この番号で登録して次へ' : '登録して次へ' }}
      </button>
      </div>
    </div>
  </div>
</template>
