<script setup lang="ts">
// CoreS3 統合ハブ (alc-app-s3) の測定値ビューア (Refs ippoan/rust-alc-api#592)。
// AdminDashboard の「ハブ測定値」タブの中身。
//
// 経路: CoreS3 →(WSS + device JWT)→ cf-alc-recorder →(service binding)→
//       auth-worker /alc-internal-proxy → rust-alc-api `POST /api/hub/measurements`
// で溜まった行を、同じ API の read 側 `GET /api/hub/measurements` から読む。
// admin browser JWT があれば api.ts の request() が same-origin proxy
// (/api/proxy → auth-worker /alc-proxy) 経由にするので、ここは素直に呼ぶだけでよい。
//
// ページは 1 回の点呼単位で区切る (`per_session`。1 行 = 1 点呼に揃える)。点呼は最後の受信が
// 新しい順で、その点呼の測定が全部届く。全体の件数 (測定・点呼) は API の total・total_sessions。
//
// ★ 点呼タブ (`scope='tenko'`) だけは軸が違う (Refs #793): hub_measurements に書くのは CoreS3 ハブの
// 拠点 (釧路) だけで、北九州・本社の点呼はそこに無い。だから 1 行 = 1 点呼を `GET /api/tenko/sessions`
// から引き、ハブの測定はそのページの時間帯でまとめて引いて、結ばれた点呼の明細として付ける。
// 点呼の記録ができる前にやめた測定 (打刻履歴の「中断」) は tenko_sessions に無いので、打刻の一覧から拾って
// 時刻の位置に差し込む ({@link loadAbortedRows})。
import { downloadTenkoRecordsCsv, getEmployees, getMeasurement, getMeasurements, getTenkoOffices, listHubMeasurements, listTenkoSessions, listTimePunches, type RequestTokenScope } from '~/utils/api'
import { toCsv, saveCsv } from '~/utils/csv'
import { abortedMeasurementLabel, readAlcohol, alcoholResultLabel, alcoholResultClass, type AlcoholPayload } from '~/utils/alcohol'
import { HUB_MEASUREMENT_KINDS, type ApiEmployee, type ApiMeasurement, type HubMeasurement, type HubMeasurementsResponse, type TenkoOffice, type TenkoSession, type TenkoType, type TimePunchWithDevice } from '~/types'
import { isKeyDeviceId } from '~/utils/device-name'
import { tenkoMethodLabel, tenkoTypeLabel } from '~/utils/tenko-type'
import { formatVehicleNumber } from '~/utils/vehicle-number'
import { isTenkoAborted } from '~/utils/tenko-status'
import { tenkoPhase, tenkoPhaseLabel } from '~/utils/tenko-phase'
import { jstTodayDate } from '~/utils/jst'
import { uniqueTenkoLocation } from '~/utils/tenko-location'
import { IDENTITY_METHOD, identityMethodLabel, IT_TENKO_METHOD, NORMAL_TENKO_METHOD } from '~/utils/it-tenko'

const PAGE_SIZE = 50

/** 打刻 (NFC タイムカード端末、Refs ippoan/alc-app-s3#134) の kind。
 * 点呼の測定と混ざると 1 行 1 タップの行が延々挟まって読めなくなるので、
 * タブごとにどちらを見るかを決める。 */
const KIND_TIMECARD = 'timecard'

const props = withDefaults(defineProps<{
  /**
   * 表示する範囲。
   * - `tenko`   … 点呼の一覧 (`tenko_sessions` 軸。ハブの測定は明細として付ける。Refs #793)
   * - `timecard`… 打刻だけ
   * - `all`     … 両方 (既定。従来の「ハブ測定値」タブ)
   *
   * `timecard` は API の kind 絞り込みに載せる。
   */
  scope?: 'all' | 'tenko' | 'timecard'
  /**
   * 運行管理者の画面 (点呼タブ)。行に点呼の中断・再開・取消を出し、API は運行管理者席の鍵でも通る口
   * (`'tenko-monitor'`) で送る。システム管理者の画面は false (見るだけ)
   */
  manager?: boolean
}>(), { scope: 'all', manager: false })

/** 行の操作で点呼が変わった (運行管理者の画面の集計を引き直す) */
const emit = defineEmits<{ changed: [] }>()

/** API の送り方。運行管理者の画面は席の鍵でも通す */
const apiScope = computed<RequestTokenScope>(() => (props.manager ? 'tenko-monitor' : 'default'))
/** 行に点呼の操作を出すか (運行管理者の点呼タブだけ) */
const showActions = computed(() => props.manager && props.scope === 'tenko')

/**
 * 点呼タブの「中断・中止・取消の違い」の注意書き (Refs #983)。サーバーの状態は interrupted / cancelled の 2 つだけだが、
 * 画面の言葉は 3 つに分かれていて分かりにくいため、一覧の上に閉じた details で出す。
 */
const TENKO_STATUS_LEGEND: ReadonlyArray<{ term: string, text: string }> = [
  { term: '中断', text: '体調の申告・体温・血圧で「安全な運転ができないおそれ」と判定された、または運行管理者が「中断」を押したとき。運行管理者が内容を確かめて「再開」すると、乗務員が本人確認して続きから進めます。「点呼の異常」メールの宛先を設定していれば、メールが届きます。' },
  { term: '中断 (キャンセル)・中断 (画面を離れた)', text: '乗務員がアルコールを測り終える前にやめたとき。点呼の記録は作られていないので、再開はできません。もう一度はじめから点呼してください。CSV には出ません。' },
  { term: '中止', text: 'アルコールを検知した、または日常点検で異常があったとき。点呼はそこで終わり、再開できません。一覧では「中止」と表示され、理由欄に「アルコール検知」などが出ます。' },
  { term: '取消', text: '運行管理者が「キャンセル」を押した、乗務員が「最初からやり直す」を押した、運行管理者が通話に出ず乗務員がやめたとき。点呼はそこで終わり、再開できません。' },
]

/** 種別プルダウンの選択肢 (`scope='all'` だけに出す。点呼の一覧に kind は無い) */
const kindOptions = HUB_MEASUREMENT_KINDS

/** 端末の名前 (機体の鍵のラベル)。ID は表の title に出し、絞り込みの選択肢の中身は鍵の ID */
const { keyNames, nameOf } = useDeviceNames()
/** 端末の選択肢から失効した鍵を外すか (既定で外す。外さなければ過去の記録の端末も選べる) */
const hideRevoked = ref(true)
/** 絞り込みの選択肢 = 機体の鍵。名前が引けない鍵は選択肢にしない。失効した鍵は {@link hideRevoked} が切れているときだけ */
const deviceOptions = computed(() =>
  keyNames.value
    .filter(k => k.label && isKeyDeviceId(k.device_id) && !(hideRevoked.value && k.revoked))
    .map(k => ({ id: k.device_id, name: nameOf(k.device_id) })),
)

const deviceId = ref('')
// 失効した鍵を外したとき、選んでいた端末が選択肢から消えたら「すべて」に戻す
watch(deviceOptions, (opts) => {
  if (deviceId.value && !opts.some(o => o.id === deviceId.value)) deviceId.value = ''
})
/** 点呼の種別・区分の絞り込み (点呼タブだけ) */
const tenkoType = ref<'' | TenkoType>('')
const tenkoMethod = ref('')
/** 種別の選択肢 (通常の点呼は一覧の対象にしない) */
const TENKO_TYPE_OPTIONS: readonly TenkoType[] = ['pre_operation', 'post_operation']
/** 区分の選択肢 (`tenko_method` の値そのもの。「対面点呼」は IT点呼の判定方法の読み替えで DB の値ではないので入れない) */
const TENKO_METHOD_OPTIONS: readonly string[] = ['自動点呼', '遠隔点呼', IT_TENKO_METHOD, NORMAL_TENKO_METHOD]
/**
 * 状態の絞り込み (点呼タブだけ。サーバーの `status` で絞る)。
 * 中止と取消はサーバーではどちらも `cancelled` で理由でしか見分けられず、画面側で絞り直すとページ送りが崩れるので 1 つにまとめる
 */
const TENKO_STATUS_OPTIONS: readonly { value: string, label: string }[] = [
  { value: 'completed', label: '完了' },
  { value: 'interrupted', label: '中断中' },
  { value: 'cancelled', label: '中止・取消' },
]
const tenkoStatus = ref('')
/** 点呼の営業所 (所属する機体の鍵の行だけにする) */
const officeId = ref('')
/** 営業所の選択肢。取れなければ空 (絞り込みが出ないだけ) */
const offices = ref<TenkoOffice[]>([])
const kind = ref('')
const from = ref('')
const to = ref('')
const offset = ref(0)

const items = ref<HubMeasurement[]>([])
/** 点呼タブの行 (1 行 = 1 点呼。明細はハブの測定) */
const tenkoRows = ref<SessionRow[]>([])
/** 点呼タブの全体の点呼の数 (API の total) */
const tenkoTotal = ref(0)
const hasMore = ref(false)
/** 同じ絞り込みの全体の件数と点呼の数。API が古くて返さない間は null (ページの範囲だけ出す) */
const total = ref<{ items: number, sessions: number } | null>(null)
const isLoading = ref(false)
const error = ref<string | null>(null)
/** payload を展開している行のキー。JSONB は 1 行が長いので既定は畳んでおく。 */
const expanded = ref<Set<string>>(new Set())
/** nfc_id → 乗務員。免許証の測定を「誰の点呼か」に読み替えるためだけに使う。
 * 引けなくても一覧は出す (名前が出ないだけ)。 */
const employeeByNfc = ref<Map<string, ApiEmployee>>(new Map())
/** id → 乗務員 (点呼タブの行は点呼の employee_id で引く) */
const employeeById = ref<Map<string, ApiEmployee>>(new Map())

/** 1 回の点呼 (同じ session_id) を 1 行に畳んだもの。 */
interface SessionRow {
  key: string
  /** 束ねた測定 (受信が新しい順)。 */
  items: HubMeasurement[]
  /** 行に出す受信日時 / デバイス (束ねた中で一番新しい測定のもの)。
   * ★ template で `items[0]!` と書くと Vue のテンプレート式は TS ではないので
   * 壊れる。畳む側で決めておく。 */
  createdAt: string
  /** hub の接続の ID (生値。JSON を見る人向けに残す) */
  deviceId: string
  /** 機体の鍵に畳んだ ID (`machine_id`)。API が古くて無い間は deviceId。名前を引く・ツールチップに出す側 */
  machineId: string
  /** 点呼の乗務員 (点呼タブの行だけ)。ハブの行は null で、免許証の nfc_id から引く */
  employeeId: string | null
  /** 免許証の測定。点呼を免許証から始めていなければ null。 */
  license: { nfcId: string, issue: string | null, expiry: string | null } | null
  /**
   * 点呼を免許証から始めたか (点呼タブの行だけ。{@link startsFromLicense})。
   * Vein Station・警告デバイスの拠点は免許証を PC 側で読むのでハブの測定に免許証が無い —
   * そのときは乗務員の nfc_id (交付日 + 有効期限) から免許証の欄を出す ({@link licenseOf})
   */
  licenseIdentity: boolean
  /** アルコール測定 (吹込不良は result のみで value は信用しない)。 */
  alcohol: AlcoholPayload | null
  /** 体温 (℃)。測っていなければ null。 */
  temperature: number | null
  /** 体温の段をスキップした点呼か (点呼タブの行だけ。体温が無ければ欄に「スキップ」と出す) */
  medicalSkipped: boolean
  /** 打刻 (kind=timecard)。かざしたカードの生値と種別。打刻でなければ null。 */
  card: { cardId: string, cardKind: string | null } | null
  /** 点呼の区分 (IT点呼 等)。束ねた測定のどれかが点呼に結ばれていれば入る。無ければ null。 */
  tenkoMethod: string | null
  /** 点呼の種別 (`pre_operation` / `post_operation` / `normal`)。点呼タブの行だけ。ハブの行は null */
  tenkoType: string | null
  /** 業務後の点呼の報告の音声 (運行状況・交替する運転者への通告) があるか。業務後以外の点呼とハブの行は null */
  reportAudio: { vehicleRoad: boolean, driverAlternation: boolean } | null
  /** 点呼の実施場所。無ければ null。 */
  tenkoLocation: string | null
  /** 結ばれた測定の状態 (`started` / `completed` …)。測定に結ばれていなければ null。 */
  measurementStatus: string | null
  /** 結ばれた点呼の id と状態 (行の操作に使う)。点呼に結ばれていなければ null。 */
  tenkoSessionId: string | null
  tenkoSessionStatus: string | null
  /** 点呼に結ばれた測定の id (点呼タブの行だけ。点呼の `measurement_id`)。無ければ null で、近い時刻の測定を探す */
  measurementId?: string | null
  /** 点呼を中断・取消したときの理由 (点呼タブの行だけ。点呼の `cancel_reason`。中断も取消もここに入る) */
  tenkoCancelReason?: string | null
  /** 点呼の運行管理者を決める材料 (点呼タブの行だけ。{@link executorOf})。ハブの行は全部 null */
  executor: { judgedBy: string | null, resumedBy: string | null, responsible: string | null }
  /** 一覧に出す点呼者 (点呼タブの行だけ。乗務員一覧が届いてから {@link executorOf} で当て直す)。取れなければ null */
  executorName: string | null
  /** 点呼そのもの (点呼タブの行だけ)。測定詳細・行の展開に点呼の全項目を出す ({@link TenkoSessionFacts}) */
  session?: TenkoSession
  /** 点呼の記録ができる前にやめた測定の行の表示名 (`中断 (キャンセル)` など)。点呼・ハブの行には無い */
  abortedLabel?: string
}

/**
 * 点呼まで進まなかった回 (測定は始まったが完了していない) の理由。未完了でなければ null。
 *
 * 点呼の記録は測定の完了の保存で作られるので、測定が `completed` でなく点呼も無い回は、
 * 画面が途中で止まった・離れた・読み込み直された回 (2026-11-13 の実例は体温の後で止まり、
 * 4 分後の読み込み直しで消えた)。ハブにアルコールが届いているかで、どこまで進んだかを分ける。
 */
/** 行の点呼の段階 (点呼が結ばれていない行は status だけで決める) */
function rowPhase(row: SessionRow) {
  return tenkoPhase({ ...row.session, status: row.tenkoSessionStatus ?? '' })
}

/**
 * 中断中・中止・取消の点呼の表示名。それ以外 (進行中・完了等) は null。中止は取消のうち理由がアルコール検知・日常点検異常のもの。
 * 中断は段階の名前 (中断中・再開済み・再開して続けた・中断で終了。`tenkoPhase`。Refs #676)。点呼が結ばれていない行は status だけで決める
 */
function stoppedLabel(row: SessionRow): string | null {
  if (row.tenkoSessionStatus === 'interrupted') return tenkoPhaseLabel(rowPhase(row))
  if (row.tenkoSessionStatus === 'cancelled') return isTenkoAborted(row.tenkoSessionStatus, row.tenkoCancelReason) ? '中止' : '取消'
  return null
}

/** 札の色: 運行管理者の対応が要る中断 (中断中) と中止・取消は橙、済んだ中断 (再開済み・続けた・中断で終了) は灰色 */
function stoppedTone(row: SessionRow): string {
  return row.tenkoSessionStatus === 'interrupted' && rowPhase(row) !== 'interrupted'
    ? 'bg-gray-100 text-gray-600'
    : 'bg-orange-100 text-orange-800'
}

function incompleteReason(row: SessionRow): string | null {
  if (row.tenkoMethod || !row.measurementStatus || row.measurementStatus === 'completed') return null
  return row.alcohol
    ? 'アルコールは測ったが、画面で点呼が保存されていない'
    : 'アルコールを測る前に止まった'
}

/** 打刻の payload から card_id / card_kind を取り出す (形が違えば null)。 */
function readCard(payload: unknown): SessionRow['card'] {
  if (typeof payload !== 'object' || payload === null) return null
  const p = payload as { card_id?: unknown, card_kind?: unknown }
  if (typeof p.card_id !== 'string' || p.card_id === '') return null
  return {
    cardId: p.card_id,
    cardKind: typeof p.card_kind === 'string' ? p.card_kind : null,
  }
}

/** card_kind の表示名。未知の値はそのまま出す (隠すと診断できない)。 */
function cardKindLabel(k: string | null): string {
  if (k === 'felica_idm') return '交通系IC等'
  if (k === 'license') return '免許証'
  if (k === 'nfca_uid') return 'NFC-A'
  if (k === 'manual') return '手入力'
  if (k === 'phone') return '携帯'
  return k ?? 'カード'
}

/** 免許証の payload から nfc_id / 交付 / 有効期限 を取り出す (形が違えば null)。 */
function readLicense(payload: unknown): SessionRow['license'] {
  if (typeof payload !== 'object' || payload === null) return null
  const p = payload as { nfc_id?: unknown, issue?: unknown, expiry?: unknown }
  if (typeof p.nfc_id !== 'string' || p.nfc_id === '') return null
  return {
    nfcId: p.nfc_id,
    issue: typeof p.issue === 'string' ? p.issue : null,
    expiry: typeof p.expiry === 'string' ? p.expiry : null,
  }
}

/** 体温の payload から ℃ を取り出す (形が違えば null)。 */
function readTemperature(payload: unknown): number | null {
  if (typeof payload !== 'object' || payload === null) return null
  const p = payload as { value?: unknown }
  return typeof p.value === 'number' ? p.value : null
}

/** `YYYYMMDD` を `YYYY-MM-DD` にする (読めない形はそのまま返す)。 */
function formatLicenseDate(raw: string | null): string {
  if (!raw) return '—'
  const m = raw.match(/^(\d{4})(\d{2})(\d{2})$/)
  return m ? `${m[1]}-${m[2]}-${m[3]}` : raw
}

/**
 * 同じ点呼を 1 行に畳む。
 *
 * **`session_id` が無い測定は 1 件で 1 行**にする (点呼外の単発計測と、
 * session_id を送っていなかった頃の行)。まとめてしまうと別々の測定が
 * 同じ点呼に見える。並び順は API の `created_at DESC` をそのまま保つ。
 */
function foldSessions(list: HubMeasurement[]): SessionRow[] {
  const rows: SessionRow[] = []
  const byKey = new Map<string, SessionRow>()
  for (const item of list) {
    const key = item.session_id ? `s:${item.session_id}` : `i:${item.id}`
    let row = byKey.get(key)
    if (!row) {
      row = {
        key,
        items: [],
        createdAt: item.created_at,
        deviceId: item.device_id,
        machineId: item.machine_id || item.device_id,
        employeeId: null,
        license: null,
        licenseIdentity: false,
        alcohol: null,
        temperature: null,
        medicalSkipped: false,
        card: null,
        tenkoMethod: null,
        tenkoType: null,
        reportAudio: null,
        tenkoLocation: null,
        measurementStatus: null,
        tenkoSessionId: null,
        tenkoSessionStatus: null,
        executor: { judgedBy: null, resumedBy: null, responsible: null },
        executorName: null,
      }
      byKey.set(key, row)
      rows.push(row)
    }
    addItem(row, item)
  }
  return rows
}

/** 測定 1 件を行に足す。同じ点呼で複数回測っていれば、一番新しいもの (= 先に来る行) を採る。
 * 既に値がある欄は上書きしない (点呼タブは点呼の値を先に入れておく) */
function addItem(row: SessionRow, item: HubMeasurement) {
  row.items.push(item)
  if (item.kind === 'license' && !row.license) row.license = readLicense(item.payload)
  if (item.kind === 'alcohol' && !row.alcohol) row.alcohol = readAlcohol(item.payload)
  if (item.kind === 'temperature' && row.temperature === null) row.temperature = readTemperature(item.payload)
  if (item.kind === KIND_TIMECARD && !row.card) row.card = readCard(item.payload)
  // 点呼に結ばれているのは測定 (アルコール・体温など) の行だけ。どれか 1 行に在れば採る
  if (item.tenko_method && !row.tenkoMethod) row.tenkoMethod = tenkoMethodLabel(item.tenko_method, item.manager_judgment_method)
  if (item.tenko_location && !row.tenkoLocation) row.tenkoLocation = uniqueTenkoLocation(item.tenko_location)
  if (item.measurement_status && !row.measurementStatus) row.measurementStatus = item.measurement_status
  if (item.tenko_session_id && !row.tenkoSessionId) {
    row.tenkoSessionId = item.tenko_session_id
    row.tenkoSessionStatus = item.tenko_session_status ?? null
  }
}

/**
 * 点呼 1 件を 1 行にする。値は点呼から埋め、免許証・種別・JSON は結ばれたハブの測定 (明細) から出す。
 * ハブを使わない拠点 (北九州・本社) の点呼は明細が空のまま出る。
 * 営業所の名前は点呼の `location` をそのまま出す (端末から営業所を 1 つに決めない。1 台が複数の営業所に所属する)
 */
/**
 * 点呼を免許証から始めたか。
 * - 通常点呼・IT点呼 (運行者端末の測定): 本人確認の方法が免許証のとき
 * - 点呼キオスクの点呼 (自動点呼・遠隔点呼など): いつも免許証を読んで始める。本人確認 (指静脈) は
 *   点呼の行ではなく本人確認の記録に残るので、点呼の行の `identity_method` は空
 */
function startsFromLicense(s: TenkoSession): boolean {
  if (s.identity_method === IDENTITY_METHOD.LICENSE) return true
  return !s.identity_method && s.tenko_method !== NORMAL_TENKO_METHOD && s.tenko_method !== IT_TENKO_METHOD
}

function tenkoSessionRow(s: TenkoSession, hub: HubMeasurement[]): SessionRow {
  const deviceId = s.device_id ?? ''
  const row: SessionRow = {
    key: `t:${s.id}`,
    items: [],
    createdAt: s.started_at ?? s.created_at,
    deviceId,
    machineId: deviceId,
    employeeId: s.employee_id,
    license: null,
    licenseIdentity: startsFromLicense(s),
    alcohol: s.alcohol_result ? { value: s.alcohol_value, result: s.alcohol_result, useCount: null } : null,
    temperature: s.temperature ?? null,
    medicalSkipped: s.medical_skipped === true,
    card: null,
    tenkoMethod: tenkoMethodLabel(s.tenko_method, s.manager_judgment_method),
    tenkoType: s.tenko_type ?? null,
    reportAudio: s.tenko_type === 'post_operation'
      ? { vehicleRoad: !!s.report_vehicle_road_audio_url, driverAlternation: !!s.report_driver_alternation_audio_url }
      : null,
    tenkoLocation: uniqueTenkoLocation(s.location),
    measurementStatus: null,
    tenkoSessionId: s.id,
    tenkoSessionStatus: s.status,
    measurementId: s.measurement_id ?? null,
    tenkoCancelReason: s.cancel_reason ?? null,
    executor: {
      judgedBy: s.manager_judgment_by ?? null,
      resumedBy: s.resumed_by_name ?? null,
      responsible: s.responsible_manager_name ?? null,
    },
    executorName: null,
    session: s,
  }
  for (const item of hub) addItem(row, item)
  return row
}

/** 点呼の記録ができる前にやめた測定を 1 行にする。点呼が無いので区分・点呼者などは空 */
function abortedRow(p: TimePunchWithDevice, label: string): SessionRow {
  const deviceId = p.device_name ?? ''
  return {
    key: `m:${p.measurement_id}`,
    items: [],
    createdAt: p.punched_at,
    deviceId,
    machineId: deviceId,
    employeeId: p.employee_id,
    license: null,
    licenseIdentity: p.card_kind === 'license',
    alcohol: null,
    temperature: null,
    medicalSkipped: false,
    card: null,
    tenkoMethod: null,
    tenkoType: null,
    reportAudio: null,
    tenkoLocation: null,
    measurementStatus: null,
    tenkoSessionId: null,
    tenkoSessionStatus: null,
    measurementId: p.measurement_id,
    executor: { judgedBy: null, resumedBy: null, responsible: null },
    executorName: null,
    abortedLabel: label,
  }
}

// 点呼タブの免許証は乗務員の一覧が届いてから埋まる (licenseOf) ので、表示の度に当て直す
const sessions = computed<SessionRow[]>(() => (props.scope === 'tenko'
  ? tenkoRows.value.map(r => ({ ...r, license: licenseOf(r), executorName: executorOf(r) }))
  : foldSessions(items.value)))

/** `datetime-local` の値 (ローカル時刻、TZ 無し) を API に渡す ISO 文字列にする。 */
function toIso(local: string): string | undefined {
  if (!local) return undefined
  const d = new Date(local)
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString()
}

/** 今の絞り込みでハブの測定を 1 ページ引く (`scope` が all / timecard)。scope=timecard は kind を API 側で固定する */
function fetchPage(at: number, limit: number): Promise<HubMeasurementsResponse> {
  return listHubMeasurements({
    device_id: deviceId.value || undefined,
    office_id: officeId.value || undefined,
    kind: kind.value || (props.scope === 'timecard' ? KIND_TIMECARD : undefined),
    per_session: true,
    from: toIso(from.value),
    to: toIso(to.value),
    limit,
    offset: at,
  }, apiScope.value)
}

/** 明細を引く時間帯の余白。ハブの測定は点呼の記録より前に届く (点呼は測定の完了の保存で作られる) ので、
 * 点呼の時刻ちょうどで切ると明細が落ちる */
const DETAIL_MARGIN_MS = 60 * 60 * 1000
/** 明細を 1 回に引く数 (API の上限) と、引くページ数の上限 */
const DETAIL_PAGE_SIZE = 200
const DETAIL_MAX_PAGES = 10

/**
 * そのページの点呼の時間帯のハブの測定をまとめて引き、点呼の id ごとに分ける。
 * 点呼に結ばれているのは測定 (アルコール・体温) の行だけなので、免許証などは同じ `session_id`
 * (ハブの 1 回の点呼) の結ばれた行から点呼を引き当てる。**取れなくても一覧は出す** (明細が空になるだけ)
 */
async function loadTenkoDetails(list: TenkoSession[]): Promise<Map<string, HubMeasurement[]>> {
  const bySession = new Map<string, HubMeasurement[]>()
  if (list.length === 0) return bySession
  const times = list.map(s => new Date(s.created_at).getTime())
  const fromIso = new Date(Math.min(...times) - DETAIL_MARGIN_MS).toISOString()
  const toIsoStr = new Date(Math.max(...times) + DETAIL_MARGIN_MS).toISOString()
  const all: HubMeasurement[] = []
  try {
    for (let page = 0; page < DETAIL_MAX_PAGES; page++) {
      const res = await listHubMeasurements({
        from: fromIso,
        to: toIsoStr,
        exclude_kind: KIND_TIMECARD,
        limit: DETAIL_PAGE_SIZE,
        offset: page * DETAIL_PAGE_SIZE,
      }, apiScope.value)
      all.push(...res.items)
      if (!res.has_more) break
    }
  }
  catch {
    // 明細だけ (取れたところまで) にする
  }
  const tenkoOfHub = new Map<string, string>()
  for (const i of all) {
    if (i.session_id && i.tenko_session_id) tenkoOfHub.set(i.session_id, i.tenko_session_id)
  }
  for (const i of all) {
    const id = i.tenko_session_id || (i.session_id ? tenkoOfHub.get(i.session_id) : undefined)
    if (!id) continue
    const arr = bySession.get(id)
    if (arr) arr.push(i)
    else bySession.set(id, [i])
  }
  return bySession
}

/** 打刻を 1 回に引く数 (API の上限) と、引くページ数の上限 */
const PUNCH_PAGE_SIZE = 200
const PUNCH_MAX_PAGES = 10

/**
 * その時間帯の、点呼の記録ができる前にやめた測定の行 (新しい順)。端末・営業所の絞り込みは画面側で当てる。
 * 種別・区分・状態で絞っているときは出さない (どれも点呼の値で、この行には無い)。
 * **取れなくても点呼の一覧は出す**
 */
async function loadAbortedRows(dateFrom: string | undefined, dateTo: string | undefined): Promise<SessionRow[]> {
  if (tenkoType.value || tenkoMethod.value || tenkoStatus.value) return []
  const officeDevices = officeId.value
    ? offices.value.find(o => o.id === officeId.value)?.device_ids ?? []
    : null
  // 同じ測定に結ばれた打刻が 2 つあっても 1 行にする
  const rows = new Map<string, SessionRow>()
  try {
    for (let page = 1; page <= PUNCH_MAX_PAGES; page++) {
      const res = await listTimePunches({ date_from: dateFrom, date_to: dateTo, page, per_page: PUNCH_PAGE_SIZE }, apiScope.value)
      for (const p of res.punches) {
        const label = p.measurement_id ? abortedMeasurementLabel(p) : null
        if (!label) continue
        if (deviceId.value && p.device_name !== deviceId.value) continue
        if (officeDevices && !officeDevices.includes(p.device_name ?? '')) continue
        const row = abortedRow(p, label)
        if (!rows.has(row.key)) rows.set(row.key, row)
      }
      if (page * PUNCH_PAGE_SIZE >= res.total) break
    }
  }
  catch {
    // 取れたところまで
  }
  return [...rows.values()]
}

/** 点呼の行 (新しい順) の間に、中断した測定の行 (新しい順) を時刻の位置で差し込む。点呼どうしの並びは変えない */
function mergeAborted(tenko: SessionRow[], aborted: SessionRow[]): SessionRow[] {
  const time = (r: SessionRow) => new Date(r.createdAt).getTime()
  const rest = [...aborted]
  const out: SessionRow[] = []
  for (const row of tenko) {
    while (rest.length > 0 && time(rest[0]!) > time(row)) out.push(rest.shift()!)
    out.push(row)
  }
  return [...out, ...rest]
}

/** 各ページ (1 始まり) の一番古い点呼の時刻。次のページの中断した測定をここまでにして、ページの境目で抜け・重なりを作らない */
const pageFloors = new Map<number, string>()

/** 点呼タブの 1 ページ (`page` は 1 始まり)。行と全体の点呼の数・次のページの有無 */
async function fetchTenkoPage(page: number, perPage: number): Promise<{ rows: SessionRow[], total: number, hasMore: boolean }> {
  const res = await listTenkoSessions({
    device_id: deviceId.value || undefined,
    office_id: officeId.value || undefined,
    tenko_type: tenkoType.value || undefined,
    tenko_method: tenkoMethod.value || undefined,
    status: tenkoStatus.value || undefined,
    date_from: toIso(from.value),
    date_to: toIso(to.value),
    page,
    per_page: perPage,
  }, apiScope.value)
  const more = res.page * res.per_page < res.total
  const floor = more ? res.sessions.at(-1)?.created_at : undefined
  if (floor) pageFloors.set(page, floor)
  const [details, aborted] = await Promise.all([
    loadTenkoDetails(res.sessions),
    loadAbortedRows(floor ?? toIso(from.value), page > 1 ? pageFloors.get(page - 1) : toIso(to.value)),
  ])
  return {
    rows: mergeAborted(res.sessions.map(s => tenkoSessionRow(s, details.get(s.id) ?? [])), aborted),
    total: res.total,
    hasMore: more,
  }
}

async function load() {
  isLoading.value = true
  error.value = null
  try {
    if (props.scope === 'tenko') {
      const res = await fetchTenkoPage(offset.value / PAGE_SIZE + 1, PAGE_SIZE)
      tenkoRows.value = res.rows
      tenkoTotal.value = res.total
      hasMore.value = res.hasMore
    }
    else {
      const res = await fetchPage(offset.value, PAGE_SIZE)
      items.value = res.items
      hasMore.value = res.has_more
      total.value = res.total != null && res.total_sessions != null
        ? { items: res.total, sessions: res.total_sessions }
        : null
    }
    expanded.value = new Set()
  }
  catch (e) {
    error.value = e instanceof Error ? e.message : '測定値の取得に失敗しました'
    items.value = []
    tenkoRows.value = []
    hasMore.value = false
    total.value = null
  }
  finally {
    isLoading.value = false
  }
}

/** 絞り込みを変えたら 1 ページ目から引き直す (offset を残すと空ページが出る)。 */
async function search() {
  offset.value = 0
  await load()
}

async function nextPage() {
  offset.value += PAGE_SIZE
  await load()
}

async function prevPage() {
  offset.value = Math.max(0, offset.value - PAGE_SIZE)
  await load()
}

/** 受信日時を今日 (JST) の 00:00〜23:59 にして引き直す。他の絞り込みは残す。 */
async function searchToday() {
  const d = jstTodayDate()
  from.value = `${d}T00:00`
  to.value = `${d}T23:59`
  await search()
}

async function reset() {
  deviceId.value = ''
  officeId.value = ''
  tenkoType.value = ''
  tenkoMethod.value = ''
  tenkoStatus.value = ''
  kind.value = ''
  from.value = ''
  to.value = ''
  await search()
}

function toggle(id: string) {
  const next = new Set(expanded.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  expanded.value = next
}

function formatDateTime(iso: string | null): string {
  if (!iso) return '—'
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString('ja-JP')
}

function formatPayload(payload: unknown): string {
  return JSON.stringify(payload, null, 2)
}

/** kind の色分け。alcohol だけ目立たせる (点呼で見る値のため)。 */
function kindClass(k: string): string {
  if (k === 'alcohol') return 'bg-amber-100 text-amber-800'
  if (k === 'fc1200_raw') return 'bg-gray-100 text-gray-600'
  if (k === 'license') return 'bg-green-100 text-green-800'
  return 'bg-blue-100 text-blue-800'
}

/** 行の乗務員。点呼タブの行は点呼の employee_id、ハブの行は免許証の nfc_id で引く。引けなければ null */
function employeeOf(row: SessionRow): ApiEmployee | null {
  if (row.employeeId) return employeeById.value.get(row.employeeId) ?? null
  return row.license ? (employeeByNfc.value.get(row.license.nfcId) ?? null) : null
}

/**
 * 行に出す免許証。ハブの測定に免許証があればそれ。無くても点呼の本人確認が免許証なら、
 * その乗務員の nfc_id (= 読んだ免許証の交付日 8 桁 + 有効期限 8 桁) から出す。
 * nfc_id がその形でなければ (IC カード等) 出さない
 */
function licenseOf(row: SessionRow): SessionRow['license'] {
  if (row.license || !row.licenseIdentity) return row.license
  const nfcId = employeeOf(row)?.nfc_id
  if (!nfcId || !/^\d{16}$/.test(nfcId)) return null
  return { nfcId, issue: nfcId.slice(0, 8), expiry: nfcId.slice(8) }
}

/**
 * 点呼者 (点呼した運行管理者)。上から順に最初に取れたもの:
 * 判定した運行管理者 (manager_judgment_by を乗務員一覧で名前に) → 再開した運行管理者 → 予定の運行管理者。
 * どれも無ければ null (一覧は「—」)
 */
function executorOf(row: SessionRow): string | null {
  const e = row.executor
  const judged = e.judgedBy ? employeeById.value.get(e.judgedBy)?.name : undefined
  return judged || e.resumedBy || e.responsible || null
}

/** 判定した運行管理者の氏名 (乗務員一覧で引く)。引けなければ null */
function judgedByNameOf(s: TenkoSession): string | null {
  return s.manager_judgment_by ? (employeeById.value.get(s.manager_judgment_by)?.name ?? null) : null
}

/** CSV の体温の欄。測っていれば値、体温の段をスキップした点呼は「スキップ」、どちらでもなければ空 */
function temperatureText(row: SessionRow): string {
  if (row.temperature !== null) return row.temperature.toFixed(1)
  return row.medicalSkipped ? 'スキップ' : ''
}

/** 端末の表示名。端末の無い点呼 (古い記録) は「—」 */
function deviceLabel(row: SessionRow): string {
  return row.machineId ? nameOf(row.machineId) : '—'
}

// --- 測定詳細を開く (点呼タブ → PC 側の測定、Refs #238, ippoan/alc-app-s3#135) ---
// 点呼タブの行は点呼の `measurement_id` で 1 件を引く (運行管理者席の鍵で読める口。
// 一覧の口 `GET /api/measurements` は席の鍵に開いていないので、席では探す方は通らない)。
// 結ばれていない行と hub_measurements の行は、PC 側の measurements への直接のキーが無いので
// 「同じ乗務員・近い時刻」で探して当てる (厳密な 1 対 1 の紐づけではない)。

/** 行ごとの取得状態。押した行だけ更新する。 */
const measurementLookup = ref<Map<string, { loading: boolean, error: string | null }>>(new Map())
const selectedMeasurement = ref<ApiMeasurement | null>(null)
const selectedEmployeeName = ref('')
/** 測定詳細に出す点呼 (点呼タブの行だけ)。点呼に結ばれない測定は null で、点呼の節を出さない */
const selectedSession = ref<TenkoSession | null>(null)

const MEASUREMENT_LOOKUP_WINDOW_MS = 15 * 60 * 1000

function setLookupState(key: string, state: { loading: boolean, error: string | null }) {
  const next = new Map(measurementLookup.value)
  next.set(key, state)
  measurementLookup.value = next
}

async function openMeasurementForRow(row: SessionRow) {
  const employee = employeeOf(row)
  if (!employee) return

  setLookupState(row.key, { loading: true, error: null })
  try {
    if (row.measurementId) {
      const m = await getMeasurement(row.measurementId, apiScope.value)
      setLookupState(row.key, { loading: false, error: null })
      selectedEmployeeName.value = employee.name
      selectedSession.value = row.session ?? null
      selectedMeasurement.value = m
      return
    }
    const center = new Date(row.createdAt).getTime()
    const res = await getMeasurements({
      employee_id: employee.id,
      date_from: new Date(center - MEASUREMENT_LOOKUP_WINDOW_MS).toISOString(),
      date_to: new Date(center + MEASUREMENT_LOOKUP_WINDOW_MS).toISOString(),
    }, apiScope.value)
    if (res.measurements.length === 0) {
      setLookupState(row.key, { loading: false, error: 'この点呼に対応する測定が見つかりません' })
      return
    }
    const nearest = res.measurements.reduce((best, m) => {
      const diff = Math.abs(new Date(m.measured_at).getTime() - center)
      const bestDiff = Math.abs(new Date(best.measured_at).getTime() - center)
      return diff < bestDiff ? m : best
    })
    setLookupState(row.key, { loading: false, error: null })
    selectedEmployeeName.value = employee.name
    selectedSession.value = row.session ?? null
    selectedMeasurement.value = nearest
  }
  catch {
    setLookupState(row.key, { loading: false, error: '測定を取得できませんでした' })
  }
}

// ★ 畳むのは**このページに載っている測定だけ**。点呼がページ境界をまたぐと
// 前後のページに分かれて出る (API は測定単位で offset を切るため)。件数表示に
// 測定と点呼の両方を出して、行数と件数が合わないのを迷わせない。
const pageLabel = computed(() => {
  if (props.scope === 'tenko') {
    // 中断した測定の行は点呼の数に入れない
    const aborted = sessions.value.filter(r => r.abortedLabel).length
    const tenko = sessions.value.length - aborted
    const range = tenko > 0 ? `${offset.value + 1}〜${offset.value + tenko} 点呼目 / 全 ${tenkoTotal.value} 点呼` : `全 ${tenkoTotal.value} 点呼`
    return aborted > 0 ? `${range} (ほかに中断した測定 ${aborted} 件)` : range
  }
  // offset は点呼の数 (per_session)。API が古くて件数を返さない間は測定単位のままなので従来の出し方
  if (!total.value) return `${offset.value + 1}〜${offset.value + items.value.length} 件目 (${sessions.value.length} 点呼)`
  return `${offset.value + 1}〜${offset.value + sessions.value.length} 点呼目 / 全 ${total.value.sessions} 点呼 (測定 ${total.value.items} 件)`
})

// --- CSV 出力 (今の絞り込みの全ページ。画面と同じく 1 回の点呼を 1 行に畳む) ---
// 点呼タブは画面で列を組み立てず、点呼の記録の CSV (`GET /api/tenko/records/csv`。点呼の全項目) をそのまま落とす

/** 1 回に引く点呼の数 (API の上限) と、引くページ数の上限 (止まらない取得を防ぐ) */
const CSV_PAGE_SIZE = 200
const CSV_MAX_PAGES = 50
const isDownloading = ref(false)

/** CSV の 1 行 (見出しと同じ並び) */
function csvRow(row: SessionRow): (string | number | null)[] {
  const emp = employeeOf(row)
  const alcohol = row.alcohol
  const license = licenseOf(row)
  return [
    formatDateTime(row.createdAt),
    deviceLabel(row),
    emp?.name ?? (row.license && !row.employeeId ? '未登録' : ''),
    emp?.code ?? '',
    incompleteReason(row) ? `未完了 (${incompleteReason(row)})` : row.tenkoMethod,
    row.tenkoLocation,
    license ? formatLicenseDate(license.expiry) : '',
    alcohol?.value != null && alcohol.result !== 'error' ? alcohol.value.toFixed(3) : '',
    alcohol?.result ? alcoholResultLabel(alcohol.result, alcohol.value ?? 0) : '',
    temperatureText(row),
  ]
}

/** 点呼の CSV を日本語で出すか (見出し・値・BOM はサーバーが付ける。点呼タブだけ。既定 OFF。Refs #676) を残す localStorage のキー */
const CSV_JA_HEADER_KEY = 'alc.hubCsvJaHeader'
/** 点呼の CSV を日本語で出すか。前回の選択を戻す (localStorage が使えなければ既定の OFF) */
const csvJaHeader = ref(readCsvJaHeader())

function readCsvJaHeader(): boolean {
  try {
    return localStorage.getItem(CSV_JA_HEADER_KEY) === '1'
  }
  catch {
    return false
  }
}

watch(csvJaHeader, (v) => {
  try {
    localStorage.setItem(CSV_JA_HEADER_KEY, v ? '1' : '0')
  }
  catch {
    // 保存できなくても今の画面では効く
  }
})

const CSV_HEADER = ['受信日時', '端末', '乗務員', '社員番号', '区分', '実施場所', '免許 有効期限', 'アルコール (mg/L)', '判定', '体温 (℃)']

async function downloadCsv() {
  isDownloading.value = true
  error.value = null
  try {
    if (props.scope === 'tenko') {
      // 一覧と同じ条件で絞る (区分・端末・営業所も。期間は点呼の開始日時で比べる)
      await downloadTenkoRecordsCsv({
        device_id: deviceId.value || undefined,
        office_id: officeId.value || undefined,
        tenko_type: tenkoType.value || undefined,
        tenko_method: tenkoMethod.value || undefined,
        status: tenkoStatus.value || undefined,
        date_from: toIso(from.value),
        date_to: toIso(to.value),
        ...(csvJaHeader.value ? { format: 'ja' as const } : {}),
      }, apiScope.value)
      return
    }
    const all: HubMeasurement[] = []
    for (let page = 0; page < CSV_MAX_PAGES; page++) {
      const res = await fetchPage(page * CSV_PAGE_SIZE, CSV_PAGE_SIZE)
      all.push(...res.items)
      if (!res.has_more) break
    }
    const stamp = new Date().toISOString().slice(0, 10)
    saveCsv(toCsv([CSV_HEADER, ...foldSessions(all).map(csvRow)]), `点呼_${stamp}.csv`)
  }
  catch (e) {
    error.value = e instanceof Error ? e.message : 'CSV の出力に失敗しました'
  }
  finally {
    isDownloading.value = false
  }
}

/** 営業所の選択肢 (点呼の範囲だけ)。取れなくても一覧は出す */
async function loadOffices() {
  if (props.scope === 'timecard') return
  try {
    offices.value = (await getTenkoOffices(props.manager ? 'tenko-monitor' : 'admin')).offices
  }
  catch {
    offices.value = []
  }
}

/** 行の操作 (中断・再開・取消) が終わったら同じページを引き直す */
async function onActionDone() {
  await load()
  emit('changed')
}

/** 行の操作が失敗したら一覧の上に出す */
function onActionError(message: string) {
  error.value = message
}

/** 乗務員は一覧を 1 回だけ引いて nfc_id で索く。**失敗しても一覧は出す** —
 * 名前が出ないことと測定が読めないことは別なので、ここでエラーにしない。 */
async function loadEmployees() {
  try {
    const list = await getEmployees(apiScope.value)
    const map = new Map<string, ApiEmployee>()
    for (const e of list) {
      if (e.nfc_id) map.set(e.nfc_id, e)
    }
    employeeByNfc.value = map
    employeeById.value = new Map(list.map(e => [e.id, e]))
  }
  catch {
    employeeByNfc.value = new Map()
    employeeById.value = new Map()
  }
}

onMounted(() => {
  void loadEmployees()
  void loadOffices()
  void load()
})

/** 親 (運行管理者の画面) が、確認待ちの中断の操作の後に一覧を引き直す口 */
defineExpose({ refresh: load })
</script>

<template>
  <div class="space-y-4">
    <!-- 絞り込み -->
    <div class="bg-white rounded-xl p-4 shadow-sm">
      <div class="flex flex-wrap items-end gap-3">
        <div class="flex flex-col gap-1 flex-1 min-w-[9rem]">
          <div class="flex justify-between items-center gap-2">
            <span class="text-sm text-gray-500">端末</span>
            <label class="flex items-center gap-1 text-xs text-gray-500 whitespace-nowrap">
              <input v-model="hideRevoked" type="checkbox" data-testid="hub-device-hide-revoked">
              失効した端末を除く
            </label>
          </div>
          <select
            v-model="deviceId"
            data-testid="hub-device-filter"
            aria-label="端末"
            class="px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
          >
            <option value="">すべて</option>
            <option v-for="o in deviceOptions" :key="o.id" :value="o.id">{{ o.name }}</option>
          </select>
        </div>
        <label v-if="scope !== 'timecard'" class="flex flex-col gap-1 flex-1 min-w-[9rem]">
          <span class="text-sm text-gray-500">営業所</span>
          <select
            v-model="officeId"
            data-testid="hub-office-filter"
            class="px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
          >
            <option value="">すべて</option>
            <option v-for="o in offices" :key="o.id" :value="o.id">{{ o.company_name ? `${o.company_name} ${o.name}` : o.name }}</option>
          </select>
        </label>
        <label v-if="scope === 'tenko'" class="flex flex-col gap-1 flex-1 min-w-[9rem]">
          <span class="text-sm text-gray-500">種別</span>
          <select
            v-model="tenkoType"
            data-testid="hub-tenko-type-filter"
            class="px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
          >
            <option value="">すべて</option>
            <option v-for="t in TENKO_TYPE_OPTIONS" :key="t" :value="t">{{ tenkoTypeLabel(t) }}</option>
          </select>
        </label>
        <label v-if="scope === 'tenko'" class="flex flex-col gap-1 flex-1 min-w-[9rem]">
          <span class="text-sm text-gray-500">区分</span>
          <select
            v-model="tenkoMethod"
            data-testid="hub-tenko-method-filter"
            class="px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
          >
            <option value="">すべて</option>
            <option v-for="m in TENKO_METHOD_OPTIONS" :key="m" :value="m">{{ m }}</option>
          </select>
        </label>
        <label v-if="scope === 'tenko'" class="flex flex-col gap-1 flex-1 min-w-[9rem]">
          <span class="text-sm text-gray-500">状態</span>
          <select
            v-model="tenkoStatus"
            data-testid="hub-tenko-status-filter"
            class="px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
          >
            <option value="">すべて</option>
            <option v-for="o in TENKO_STATUS_OPTIONS" :key="o.value" :value="o.value">{{ o.label }}</option>
          </select>
        </label>
        <label v-if="scope === 'all'" class="flex flex-col gap-1 flex-1 min-w-[9rem]">
          <span class="text-sm text-gray-500">種別</span>
          <select
            v-model="kind"
            data-testid="hub-kind-filter"
            class="px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
          >
            <option value="">すべて</option>
            <option v-for="k in kindOptions" :key="k" :value="k">{{ k }}</option>
          </select>
        </label>
        <label class="flex flex-col gap-1 flex-1 min-w-[13rem]">
          <span class="text-sm text-gray-500">受信日時 (から)</span>
          <input
            v-model="from"
            type="datetime-local"
            class="px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
          >
        </label>
        <label class="flex flex-col gap-1 flex-1 min-w-[13rem]">
          <span class="text-sm text-gray-500">受信日時 (まで)</span>
          <input
            v-model="to"
            type="datetime-local"
            class="px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
          >
        </label>
        <!-- 携帯の幅 (sm 未満) では折り返す。折り返さないとボタンの文字が縦に並ぶ -->
        <div class="flex gap-2 max-sm:flex-wrap max-sm:whitespace-nowrap">
          <button
            class="px-4 py-2 border border-transparent bg-blue-600 text-white rounded-lg text-sm hover:bg-blue-700 transition-colors disabled:opacity-50"
            :disabled="isLoading"
            @click="search"
          >
            検索
          </button>
          <button
            data-testid="hub-today"
            class="px-4 py-2 border border-transparent bg-gray-200 text-gray-700 rounded-lg text-sm hover:bg-gray-300 transition-colors disabled:opacity-50"
            :disabled="isLoading"
            @click="searchToday"
          >
            本日
          </button>
          <button
            class="px-4 py-2 border border-transparent bg-gray-200 text-gray-700 rounded-lg text-sm hover:bg-gray-300 transition-colors disabled:opacity-50"
            :disabled="isLoading"
            @click="reset"
          >
            条件クリア
          </button>
          <button
            data-testid="hub-csv"
            class="px-4 py-2 border border-transparent bg-gray-600 text-white rounded-lg text-sm hover:bg-gray-700 transition-colors disabled:opacity-50"
            :disabled="isLoading || isDownloading"
            @click="downloadCsv"
          >
            {{ isDownloading ? 'ダウンロード中...' : 'CSV出力' }}
          </button>
          <label v-if="scope === 'tenko'" class="flex items-center gap-1 text-xs text-gray-500 whitespace-nowrap">
            <input v-model="csvJaHeader" type="checkbox" data-testid="hub-csv-ja-header">
            日本語で出す
          </label>
        </div>
      </div>
    </div>

    <!-- 一覧 -->
    <div class="bg-white rounded-xl p-4 shadow-sm">
      <details
        v-if="scope === 'tenko'"
        class="mb-3 rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-xs text-gray-600"
        data-testid="tenko-status-legend"
      >
        <summary class="cursor-pointer font-medium text-gray-700">中断・中止・取消の違い</summary>
        <dl class="mt-2 space-y-1">
          <div v-for="item in TENKO_STATUS_LEGEND" :key="item.term" class="flex gap-2 max-sm:flex-col max-sm:gap-0" data-testid="tenko-status-legend-item">
            <dt class="font-semibold whitespace-nowrap text-gray-700">{{ item.term }}</dt>
            <dd>{{ item.text }}</dd>
          </div>
        </dl>
      </details>
      <div v-if="error" class="text-sm text-red-600 mb-3">{{ error }}</div>

      <div v-if="isLoading" class="text-sm text-gray-500 py-8 text-center">読み込み中...</div>

      <div v-else-if="sessions.length === 0" class="text-sm text-gray-500 py-8 text-center">
        該当する測定値がありません
      </div>

      <div v-else class="overflow-x-auto">
        <!-- 携帯の幅 (sm 未満) では、区分までが横に動かさず見えるように、日時と社員番号を折り返して余白を詰める -->
        <table class="w-full text-sm">
          <thead class="bg-gray-50">
            <tr>
              <th class="px-2 max-sm:px-1 py-2 text-left text-gray-500">受信日時</th>
              <th class="px-2 max-sm:px-1 py-2 text-left text-gray-500">端末</th>
              <th class="px-2 max-sm:px-1 py-2 text-left text-gray-500">乗務員</th>
              <th v-if="scope !== 'timecard'" class="px-2 max-sm:px-1 py-2 text-left text-gray-500">区分</th>
              <th v-if="scope === 'tenko'" class="px-2 py-2 text-left text-gray-500">点呼者</th>
              <th v-if="scope !== 'timecard'" class="px-2 py-2 text-left text-gray-500">実施場所</th>
              <th v-if="scope === 'tenko'" class="px-2 py-2 text-left text-gray-500">車番</th>
              <th v-if="scope === 'tenko'" class="px-2 py-2 text-left text-gray-500">報告音声</th>
              <th class="px-2 py-2 text-left text-gray-500">免許 有効期限</th>
              <th class="px-2 py-2 text-left text-gray-500">アルコール</th>
              <th class="px-2 py-2 text-left text-gray-500">体温</th>
              <th v-if="scope !== 'tenko'" class="px-2 py-2 text-left text-gray-500">カード</th>
              <th class="px-2 py-2 text-left text-gray-500">種別</th>
              <th class="px-2 py-2 text-left text-gray-500">内容</th>
              <th v-if="showActions" class="px-2 py-2 text-left text-gray-500">操作</th>
            </tr>
          </thead>
          <tbody>
            <!-- 1 行 = 1 点呼 (同じ session_id)。session_id が無い測定は 1 件で 1 行。 -->
            <template v-for="row in sessions" :key="row.key">
              <tr class="border-t border-gray-100">
                <td class="px-2 max-sm:px-1 py-2 text-gray-700 sm:whitespace-nowrap">{{ formatDateTime(row.createdAt) }}</td>
                <td class="px-2 max-sm:px-1 py-2 text-gray-700" :title="row.machineId" data-testid="hub-device">{{ deviceLabel(row) }}</td>
                <td class="px-2 max-sm:px-1 py-2 sm:whitespace-nowrap max-sm:min-w-[5rem]" data-testid="hub-employee">
                  <span v-if="employeeOf(row)" class="text-gray-700">
                    {{ employeeOf(row)?.name }}
                    <span class="text-gray-400 text-xs max-sm:block">({{ employeeOf(row)?.code || '社員番号なし' }})</span>
                  </span>
                  <span v-else-if="row.license && !row.employeeId" class="px-2 py-0.5 rounded text-xs font-medium bg-red-100 text-red-800">未登録</span>
                  <span v-else class="text-gray-400">—</span>
                </td>
                <td v-if="scope !== 'timecard'" class="px-2 max-sm:px-1 py-2 text-gray-700" data-testid="hub-tenko-method">
                  <template v-if="incompleteReason(row)">
                    <span class="px-2 py-0.5 rounded text-xs font-medium bg-red-100 text-red-800 whitespace-nowrap">未完了</span>
                    <div class="mt-1 text-xs text-red-700" data-testid="hub-tenko-incomplete-reason">{{ incompleteReason(row) }}</div>
                  </template>
                  <span v-else-if="row.abortedLabel" class="px-2 py-0.5 rounded text-xs font-medium sm:whitespace-nowrap max-sm:inline-block bg-gray-100 text-gray-600" data-testid="hub-measurement-aborted">{{ row.abortedLabel }}</span>
                  <template v-else>
                    <span class="whitespace-nowrap">{{ row.tenkoMethod ?? '—' }}</span>
                    <span v-if="row.tenkoType === 'pre_operation' || row.tenkoType === 'post_operation'" class="sm:ml-1 text-xs text-gray-500 whitespace-nowrap" data-testid="hub-tenko-type">{{ tenkoTypeLabel(row.tenkoType) }}</span>
                  </template>
                  <template v-if="stoppedLabel(row)">
                    <span class="sm:ml-1 px-2 py-0.5 rounded text-xs font-medium sm:whitespace-nowrap max-sm:inline-block" :class="stoppedTone(row)" data-testid="hub-tenko-stopped">{{ stoppedLabel(row) }}</span>
                    <div v-if="row.tenkoCancelReason" class="mt-1 text-xs text-orange-700" data-testid="hub-tenko-stop-reason">理由: {{ row.tenkoCancelReason }}</div>
                  </template>
                </td>
                <td v-if="scope === 'tenko'" class="px-2 py-2 whitespace-nowrap text-gray-700" data-testid="hub-tenko-executor">
                  {{ row.executorName ?? '—' }}
                </td>
                <td v-if="scope !== 'timecard'" class="px-2 py-2 whitespace-nowrap text-gray-700" data-testid="hub-tenko-location">
                  {{ row.tenkoLocation ?? '—' }}
                </td>
                <td v-if="scope === 'tenko'" class="px-2 py-2 whitespace-nowrap text-gray-700" data-testid="hub-tenko-vehicle">
                  {{ formatVehicleNumber(row.session?.vehicle_number) || '—' }}
                </td>
                <td v-if="scope === 'tenko'" class="px-2 py-2 text-gray-700" data-testid="hub-tenko-report-audio">
                  <div v-if="row.reportAudio?.vehicleRoad || row.reportAudio?.driverAlternation" class="flex flex-col gap-1">
                    <!-- 2 つの音声は文字を付けずに色とツールチップで見分ける (運行の状況 = 青・交替の通告 = 橙) -->
                    <div v-if="row.reportAudio?.vehicleRoad" class="inline-flex w-fit items-center whitespace-nowrap rounded border border-blue-300 bg-blue-50 px-1 py-0.5" title="運行の状況 (車両・道路)" data-testid="hub-report-audio-vehicle_road">
                      <TenkoReportAudio :session-id="row.tenkoSessionId!" kind="vehicle_road" :has-audio="true" :scope="apiScope" :tenko-date="jstTodayDate(new Date(row.createdAt))" compact />
                    </div>
                    <div v-if="row.reportAudio?.driverAlternation" class="inline-flex w-fit items-center whitespace-nowrap rounded border border-amber-300 bg-amber-50 px-1 py-0.5" title="交替する運転者への通告" data-testid="hub-report-audio-driver_alternation">
                      <TenkoReportAudio :session-id="row.tenkoSessionId!" kind="driver_alternation" :has-audio="true" :scope="apiScope" :tenko-date="jstTodayDate(new Date(row.createdAt))" compact />
                    </div>
                  </div>
                  <span v-else class="text-gray-400">—</span>
                </td>
                <td class="px-2 py-2 whitespace-nowrap text-gray-700">
                  <template v-if="row.license">
                    {{ formatLicenseDate(row.license.expiry) }}
                    <span class="text-gray-400 text-xs">交付 {{ formatLicenseDate(row.license.issue) }}</span>
                  </template>
                  <!-- 免許証の代わりに本人の携帯で始めた点呼 (Refs ippoan/alc-app#1237) -->
                  <span v-else-if="row.session?.identity_method === IDENTITY_METHOD.PHONE" data-testid="hub-identity-phone">{{ identityMethodLabel(IDENTITY_METHOD.PHONE) }}で点呼</span>
                  <!-- 免許証を読まず、社員番号 (ID) を打って始めた点呼 -->
                  <span v-else-if="row.session?.identity_method === IDENTITY_METHOD.MANUAL" class="px-2 py-0.5 rounded text-xs font-medium bg-amber-100 text-amber-800" data-testid="hub-identity-manual">ID {{ identityMethodLabel(IDENTITY_METHOD.MANUAL) }}</span>
                  <span v-else class="text-gray-400">—</span>
                </td>
                <td class="px-2 py-2 whitespace-nowrap">
                  <template v-if="row.alcohol">
                    <!-- 吹込不良 (result="error") の value は 0.000 固定なので測定値として出さない -->
                    <span v-if="row.alcohol.value != null && row.alcohol.result !== 'error'" class="text-gray-700">
                      {{ row.alcohol.value.toFixed(3) }} mg/L
                    </span>
                    <span
                      v-if="row.alcohol.result"
                      class="ml-1 px-2 py-0.5 rounded text-xs font-medium"
                      :class="alcoholResultClass(row.alcohol.result, row.alcohol.value ?? 0)"
                    >{{ alcoholResultLabel(row.alcohol.result, row.alcohol.value ?? 0) }}</span>
                  </template>
                  <span v-else class="text-gray-400">—</span>
                </td>
                <td class="px-2 py-2 whitespace-nowrap text-gray-700">
                  <template v-if="row.temperature !== null">{{ row.temperature.toFixed(1) }} &#8451;</template>
                  <span v-else-if="row.medicalSkipped" data-testid="temperature-skipped" class="text-amber-700">スキップ</span>
                  <span v-else class="text-gray-400">—</span>
                </td>
                <!-- 打刻 (kind=timecard) の中身。これが無いと「—」だらけの
                     読み取れない行になる (Refs ippoan/alc-app-s3#134) -->
                <td v-if="scope !== 'tenko'" class="px-2 py-2 whitespace-nowrap">
                  <template v-if="row.card">
                    <span class="font-mono text-gray-700">{{ row.card.cardId }}</span>
                    <span class="ml-1 text-gray-400 text-xs">{{ cardKindLabel(row.card.cardKind) }}</span>
                  </template>
                  <span v-else class="text-gray-400">—</span>
                </td>
                <td class="px-2 py-2">
                  <span
                    v-for="item in row.items"
                    :key="item.id"
                    class="px-2 py-0.5 mr-1 rounded text-xs font-medium"
                    :class="kindClass(item.kind)"
                  >{{ item.kind }}</span>
                </td>
                <td class="px-2 py-2 max-sm:whitespace-nowrap">
                  <div class="flex flex-col items-start gap-1">
                    <button v-if="!row.abortedLabel" class="text-blue-600 hover:underline text-xs" @click="toggle(row.key)">
                      {{ expanded.has(row.key) ? '閉じる' : row.session ? `詳細・JSON を表示 (${row.items.length})` : `JSON を表示 (${row.items.length})` }}
                    </button>
                    <button
                      v-if="employeeOf(row)"
                      class="text-blue-600 hover:underline text-xs disabled:opacity-50 disabled:cursor-not-allowed"
                      :disabled="measurementLookup.get(row.key)?.loading"
                      @click="openMeasurementForRow(row)"
                    >
                      {{ measurementLookup.get(row.key)?.loading ? '検索中…' : '測定詳細' }}
                    </button>
                    <span
                      v-if="measurementLookup.get(row.key)?.error"
                      class="text-xs text-red-600"
                    >{{ measurementLookup.get(row.key)?.error }}</span>
                  </div>
                </td>
                <td v-if="showActions" class="px-2 py-2 max-sm:whitespace-nowrap" data-testid="hub-tenko-actions">
                  <TenkoSessionActions
                    v-if="row.tenkoSessionId && row.tenkoSessionStatus"
                    :session-id="row.tenkoSessionId"
                    :status="row.tenkoSessionStatus"
                    :session="row.session"
                    @done="onActionDone"
                    @error="onActionError"
                  />
                  <span v-else class="text-gray-400 text-xs">-</span>
                </td>
              </tr>
              <tr v-if="expanded.has(row.key)" class="bg-gray-50">
                <td :colspan="(scope === 'tenko' ? 13 : scope === 'timecard' ? 9 : 11) + (showActions ? 1 : 0)" class="px-2 py-2">
                  <!-- 点呼の全項目と本人確認の写真 (点呼タブの行だけ。測定詳細と同じ部品) -->
                  <div v-if="row.session" class="mb-3 space-y-3" data-testid="hub-tenko-facts">
                    <TenkoSessionFacts :session="row.session" :scope="apiScope" :judged-by-name="judgedByNameOf(row.session)" with-report />
                    <TenkoIdentityClips :session-id="row.session.id" :scope="apiScope" />
                  </div>
                  <div v-for="item in row.items" :key="item.id" class="mb-2 last:mb-0">
                    <div class="text-xs text-gray-500">
                      {{ item.kind }} / seq {{ item.seq }} / 端末計時 {{ formatDateTime(item.recorded_at) }}
                    </div>
                    <pre class="text-xs text-gray-700 overflow-x-auto">{{ formatPayload(item.payload) }}</pre>
                  </div>
                </td>
              </tr>
            </template>
          </tbody>
        </table>
      </div>

      <!-- ページャ: 点呼単位 (offset・PAGE_SIZE は点呼の数)。次のページの有無は has_more -->
      <div v-if="sessions.length > 0" class="flex items-center justify-between mt-4">
        <span class="text-sm text-gray-500">{{ pageLabel }}</span>
        <div class="flex gap-2">
          <button
            class="px-3 py-2 bg-gray-200 text-gray-700 rounded-lg text-sm hover:bg-gray-300 disabled:opacity-50"
            :disabled="offset === 0 || isLoading"
            @click="prevPage"
          >
            前へ
          </button>
          <button
            class="px-3 py-2 bg-gray-200 text-gray-700 rounded-lg text-sm hover:bg-gray-300 disabled:opacity-50"
            :disabled="!hasMore || isLoading"
            @click="nextPage"
          >
            次へ
          </button>
        </div>
      </div>
    </div>

    <!-- 測定詳細 (近い時刻の測定を探して当てる。厳密な 1 対 1 の紐づけではない) -->
    <MeasurementDetail
      v-if="selectedMeasurement"
      :measurement="selectedMeasurement"
      :employee-name="selectedEmployeeName"
      :scope="apiScope"
      @close="selectedMeasurement = null"
      @updated="selectedMeasurement = $event"
    >
      <!-- 点呼の全項目と本人確認の写真 (点呼タブの行だけ) -->
      <div v-if="selectedSession" class="space-y-3 border-t border-gray-100 pt-4" data-testid="measurement-detail-tenko">
        <p class="text-xs text-gray-400 font-medium">点呼</p>
        <TenkoSessionFacts :key="`facts-${selectedSession.id}`" :session="selectedSession" :scope="apiScope" :judged-by-name="judgedByNameOf(selectedSession)" with-report />
        <TenkoIdentityClips :key="`clips-${selectedSession.id}`" :session-id="selectedSession.id" :scope="apiScope" />
      </div>
    </MeasurementDetail>
  </div>
</template>
