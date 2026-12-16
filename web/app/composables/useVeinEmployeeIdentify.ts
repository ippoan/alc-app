/**
 * 指静脈で人を特定する入口 (Refs ippoan/vein-match#20, ippoan/alc-app#436)。
 * 点呼キオスク (`TenkoKiosk`)・血圧測定台 (`BloodPressureMeasurement`)・運行管理者の入口
 * (`RoleAuthGate`) が同じものを使う — **照合の手順と案内の音声を画面ごとに書き写さない**。
 *
 * ここが持つのは:
 * - Vein Station / Vein Base の接続と、照合に使う写しの同期 (起動時・つながったとき)
 * - 読み取り (`VEIN IDENTIFY` か、古い構成の `VEIN CAPTURE`) と、乗務員の特定
 * - 本人が先に決まっている画面 (`expectedEmployeeId`) では、その 1 人をモジュールに用意して照合する
 *   (Refs ippoan/alc-app-s3#352: モジュールの 91 人の上限を超えても照合できる)。照合は 1:N で、当たった ID が
 *   その人の枠のときだけ通す (`matchVeinModuleEmployee`)。1 回目は素の `VEIN IDENTIFY` (撮影 1 回)、自動のやり直しは
 *   置いた 1 回の指を撮ってから行う (`VEIN IDENTIFY KEEP ALL`)。通ったら、記録の一番古い 1 本を入れ替える
 *   (`rotateVeinModuleRecord`、画面を先へ進めた後に裏で。素の照合で通った回は覚えから選ぶ)。認証ログもここから送る (覚えから)。
 *   続けて当たった枠の覚えを確かめ (この 2 つはシリアルが空いてから。utils/vein-tend-queue)、持ち主以外の指が入っていれば書き直す。他人の枠に当たった回は、その枠を読まずに書き直す
 *   (`relearnOnHit`、Refs ippoan/alc-app#813。入れ替えの設定に関係なく全部の端末で)
 * - 指が置かれた合図 (`EVT VEIN FINGER`) で、待機中なら照合を始めること
 * - 待機中の 1:N の照合をファームに任せること (`VEIN AUTO ON <秒>`、Refs ippoan/alc-app#813)。画面までの往復
 *   (合図 → `VEIN IDENTIFY`) を省く。待機中だけ有効にし、期限の半分ごとと、ほかの命令で切れた後に送り直す。
 *   AUTO の結果は 1:N の照合の 1 回目として扱う (外れたら 2 回目は画面から命令する)。古いファーム (AUTO に ERR) は
 *   このページの間、今の「合図 → 照合」のまま
 * - 読み取り中・撮り直し・失敗の理由の状態と、失敗の案内の音声 (`VEIN SAY FAILED`)
 *
 * 特定できた後に何をするか (顔認証へ進む・測定へ進む・権限を見る) は画面が `onEmployee` で決める。
 */
import type { ApiEmployee } from '~/types'
import type { RequestTokenScope } from '~/utils/api'
import type { VeinIdentifyOutcome } from '~/utils/vein-identify'
import type { VeinAuthLogItem, VeinMatch, VeinMatchPort } from '~/utils/vein-module'
import { identifyVeinModuleAnyone, identifyVeinModuleEmployee, isVeinRecordTrimmed, matchVeinModuleEmployee, prepareVeinModuleRecord, setVeinMatchScreen, usesVeinModule, VeinModuleExcludedError, warmVeinEmployee } from '~/utils/vein-module'
import { enqueueVeinTend } from '~/utils/vein-tend-queue'
import { readVeinRotateEnabled } from '~/utils/vein-rotate-setting'
import { recordVeinLine } from '~/utils/vein-line-log'
import { identifyVeinEmployee, syncVeinTemplates, VEIN_TEMPLATE_SYNC_INTERVAL_MS } from '~/utils/vein-identify'
import { VEIN_AUTO_NO_RESULT, VEIN_RC_REPLACE, VEIN_REPLACE_FINGER_NOTICE } from '~/composables/useVeinSerial'

/**
 * 本人が決まった人が、この端末で管理者に一時除外されていたときの理由 (Refs ippoan/alc-app#745)。前の登録が別の人の指と
 * 合ってしまったため。登録し直すと除外は外れる (血圧測定台はこの文言のとき登録への入口を出す)
 */
export const VEIN_EXCLUDED_MESSAGE = '指静脈を登録し直してください (この端末の登録は管理者が外しました)'

/**
 * 本人確認が通った人の記録が、この端末で管理者に一部を外されていたときの案内 (Refs ippoan/alc-app#745)。前の登録に
 * 別の人の指が紛れていたため。照合は外した残りで通すので止めない (`reRegister` に出す)。登録し直すと案内は消える
 */
export const VEIN_TRIMMED_MESSAGE = '指静脈を登録し直してください (この端末の登録の一部を管理者が外しました)'

/** 待機中の照合をファームに任せる期限 (秒)。半分ごとに送り直す */
export const VEIN_AUTO_SECONDS = 120
/** AUTO を有効にするか・送り直すかを見直す間隔 */
export const VEIN_AUTO_TICK_MS = 1000
/** ほかの要求・応答・指の合図の後、AUTO を送り直すまで空ける時間 (命令の合間ごとに送らない) */
export const VEIN_AUTO_QUIET_MS = 1500

/** 照合の 1 回目の読み方 (AUTO の結果を待つ・受けた結果を使う)。無ければ画面から `VEIN IDENTIFY` を送る */
type FirstRead = (onAgain?: () => void) => Promise<number | null>

export interface VeinEmployeeIdentifyOptions {
  /** 一致する人がいなかったときに出す理由 */
  missMessage: string
  /** 一致したのが承認待ちの記録だったときに出す理由 (`name` は引けなければ null) */
  pendingMessage: (name: string | null) => string
  /**
   * 特定できた人を渡す。先へ進めなかったときは画面に出す理由を返す (`null` なら進めた。
   * 理由を自分で別の場所に出したときも `null`)。`via` はモジュールの照合がどの層で当たったか
   * (`FP` = 指紋互換の層だけ → 撮り直しの提案に使う。古いファーム・モジュールを使わない構成は null)
   */
  onEmployee: (employee: ApiEmployee, via: 'FV' | 'FP' | null) => Promise<string | null> | string | null
  /**
   * 一致したのが承認待ちの記録だったときに、`pendingMessage` の代わりに呼ぶ (省略時は `pendingMessage`)。
   * 返した文を理由として出す (`null` なら理由なし)。指静脈の登録の直後に試す画面だけが使う — 試しの結果を出すだけで、
   * 承認待ちの人を本人確認に通すことはしない (Refs ippoan/alc-app#738)
   */
  onPending?: (employeeId: string, name: string | null, via: 'FV' | 'FP' | null) => Promise<string | null> | string | null
  /** 指が置かれた合図で照合を始めてよいか (待機中か) */
  isIdle: () => boolean
  /** 照合を始める直前に呼ぶ (画面の前の結果を片付ける) */
  onStart?: () => void
  /**
   * 照合データの同期と、当たった人の照会をどの鍵で行うか (既定はキオスクの鍵)。運行管理者の入口は
   * 運行管理者席の鍵 (`manager-device`) — Vein Base を運行管理者席の鍵にした PC にはキオスクの鍵が無い
   */
  scope?: RequestTokenScope
  /**
   * 本人が先に (免許証・社員番号で) 決まっていれば、その乗務員の ID。返せば 1:N ではなく、その人の記録を
   * モジュールに用意して 1:1 で照合する。決まっていなければ null (1:N)
   */
  expectedEmployeeId?: () => string | null
  /** 1:1 で照合しようとした人に、承認済みの指静脈の記録が無かったときに出す理由 (既定は `missMessage`) */
  noRecordMessage?: string
  /**
   * 機器・モジュールの失敗 (読み取れない・記録を用意できない) のときに呼ぶ。**利用者の操作の誤り
   * (指を置かなかった・置き直しの不一致・別人・未承認) では呼ばない** — 故障の自動記録はこれを使う
   */
  onDeviceError?: (message: string) => void
  /** どの画面の照合か。診断ログ (`[vein] 照合開始 screen=…`) と照合の記録 (`screen`) に使う (例: manager / it-tenko / kiosk / bp) */
  label?: string
}

/**
 * 照合 1 回の区間ごとの時間を診断ログに残す (`PC VEIN T <経路> <区間>=<ms> …`)。遅い回にどこで待っているかを後から見るため。
 * 区間は `prep` (本人の記録を用意) / `read` (モジュールの照合) / `lookup` (乗務員を引く) / `next` (画面が先へ進む処理)
 */
function noteVeinTimes(path: 'anyone' | 'expected', spans: ReadonlyArray<readonly [string, number, number]>): void {
  recordVeinLine(`PC VEIN T ${path} ${spans.map(([name, from, to]) => `${name}=${Math.round(to - from)}`).join(' ')}`)
}

export function useVeinEmployeeIdentify(opts: VeinEmployeeIdentifyOptions) {
  const vein = useVeinSerial()
  /** 読み取りと特定の途中 */
  const busy = ref(false)
  /** 照合の途中でモジュールが撮り直しを求めた (`EVT VEIN AGAIN`)。ボタンの文言を「もう一度」に変える */
  const again = ref(false)
  /** 直前の照合が先へ進めなかった理由 */
  const error = ref<string | null>(null)
  /**
   * 直前の照合で通った人に、指静脈の登録し直しを勧める案内 ({@link VEIN_TRIMMED_MESSAGE})。照合は通しているので
   * 先へ進んだ画面で添えて出す。`onEmployee` を呼ぶ前に立てる (先へ進めなかったら下ろす)。案内が無ければ null
   */
  const reRegister = ref<string | null>(null)
  /** Vein Station / Vein Base が繋がっていて照合できる */
  const ready = computed(() => vein.isSupported && vein.isConnected.value)

  /**
   * 照合の世代。{@link cancel} で進め、走っている照合の結果を捨てる (照合は同時に 1 つしか走らない — `busy` で弾く)。
   * {@link activeGeneration} は走っている照合が始まったときの世代
   */
  let generation = 0
  let activeGeneration = 0
  /** 照合の読み取り中 (結果を画面へ渡す前)。止めるのはこの間だけ */
  let reading = false
  /** 走っている照合が {@link cancel} で止められた */
  function canceled(): boolean {
    return activeGeneration !== generation
  }
  /** 止められていたら、次の命令 (照合・置き直しの案内) を送らずに抜ける */
  function throwIfCanceled(): void {
    if (canceled()) throw new Error('CANCELED')
  }

  /** 照合に使う写しを取る。モジュールで照合する構成は機体のモジュールも揃える */
  function sync(syncOpts: { ifOlderThanMs?: number } = {}) {
    return syncVeinTemplates({ ...syncOpts, module: usesVeinModule() ? vein : undefined, scope: opts.scope })
  }

  onMounted(() => {
    void vein.connect()
    void sync()
  })
  // つながったら、モジュールを揃える (起動時はまだつながっていない)
  watch(vein.isConnected, (c) => {
    if (c) void sync({ ifOlderThanMs: VEIN_TEMPLATE_SYNC_INTERVAL_MS })
  })

  /**
   * 不一致の自動のやり直しの前に、画面と機器の両方で「もう一度置いてください」を出す。
   * 機器は指の置き直しを黙って待つので、鳴らさないと画面が止まったように見える (2026-11-02 実機、23 秒待って NO_FINGER)
   */
  async function sayAgain(): Promise<void> {
    // 止めた照合は置き直しを求めない (古いファームは止まらずに結果を返すので、自動のやり直しへ進ませない)
    throwIfCanceled()
    again.value = true
    await vein.say('AGAIN').catch(() => {})
  }

  /**
   * 指を置かなかった (`NO_FINGER`)・置き直しの不一致 (`RETAKE`)・静脈が写らない (`RC=11`)・同じ指でない (`RC=09`) は利用者側のこと。
   * それ以外を機器の失敗として知らせる
   */
  function deviceError(message: string): void {
    if (/NO_FINGER|RETAKE/.test(message) || VEIN_RC_REPLACE.test(message)) return
    opts.onDeviceError?.(message)
  }

  /**
   * 読み取れなかった理由の画面の文言。`RC=11` / `RC=09` (ファームは撮り直さずに返す) は指を抜いて置き直させる
   * (置き直しの `EVT VEIN FINGER` で次の照合が始まる。Refs ippoan/alc-app-s3#390)
   */
  function readFailure(message: string): string {
    return VEIN_RC_REPLACE.test(message) ? VEIN_REPLACE_FINGER_NOTICE : `指静脈を読み取れませんでした (${message})`
  }

  /** 用意しかけの記録 (同じ人なら、免許証を読んだときに始めた書き込みを照合が待つ) */
  let prepared: { employeeId: string; promise: Promise<number | null> } | null = null

  /**
   * `employeeId` の記録をモジュールに用意する (無い・古ければサーバーから取って書く。約 2 秒)。
   * 免許証を読んだ時点で呼んでおけば、「指を置いて」の案内と書き込みが重なる。照合の ID を返す (記録が無ければ null)
   */
  function prepare(employeeId: string): Promise<number | null> {
    if (prepared?.employeeId !== employeeId) {
      const promise = prepareVeinModuleRecord(vein, employeeId, opts.scope)
      prepared = { employeeId, promise }
      // 失敗した用意は使い回さない (次の照合で取り直す)
      promise.catch(() => { prepared = null })
    }
    return prepared.promise
  }

  /**
   * 免許証・社員番号で本人が決まった時点で、その人の記録を書き始め、照合の後に引く社員も先に引いておく
   * (モジュールを使う構成だけ。失敗は照合の時に出す)
   */
  function prewrite(employeeId: string): void {
    if (!usesVeinModule()) return
    prepare(employeeId).catch(() => {})
    warmVeinEmployee(employeeId, opts.scope)
  }

  /**
   * 1:1 の照合の後の、当たった枠の手入れを預ける (画面は待たない。失敗しても照合の結果は変えない)。
   * 照合の直後はシリアルを使う用事 (音・次の人) が続くので、空いてから `VeinFleetHost` が回す (utils/vein-tend-queue)。
   * 素の照合で当たった回の認証ログ (`match.authLog`) も預ける (覚えから送る)
   */
  function tendAfterMatch(employeeId: string, match: VeinMatch | null, rotate: boolean, others: ReadonlySet<number>): void {
    const authLogs = match?.authLog ? [match.authLog] : []
    enqueueVeinTend({ employeeId, match, rotate, others, authLogs, scope: opts.scope })
  }

  /**
   * 1:N の照合で承認済みの枠に当たった回の認証ログを、「認証ログだけ」の仕事として預ける。
   * 同じ仕事で、その枠の覚えのうち持ち主の指でない件を消す (`pruneStudy`)
   */
  function tendAuthLog(employeeId: string, match: VeinMatch & { authLog: VeinAuthLogItem }): void {
    enqueueVeinTend({ employeeId, match, rotate: false, others: new Set(), authLogs: [match.authLog], authLogOnly: true, pruneStudy: true, scope: opts.scope })
  }

  /** 1:N の照合でモジュールが枠 `slotId` (持ち主 `employeeId`) の覚えに書いた回 (不一致の回も)。持ち主の指でない件を消させる */
  function tendStudy(employeeId: string, slotId: number): void {
    enqueueVeinTend({ employeeId, match: { id: slotId, record: null }, rotate: false, others: new Set(), authLogOnly: true, pruneStudy: true, scope: opts.scope })
  }

  /** 本人が決まっている人を 1:1 で照合し、当たれば `onEmployee` へ渡す。先へ進めなかった理由を返す */
  async function verifyExpected(employeeId: string, prompt: boolean): Promise<string | null> {
    const t0 = performance.now()
    let moduleId: number | null
    try {
      moduleId = await prepare(employeeId)
    }
    catch (e) {
      // 管理者がこの端末で外した人: 機器の失敗ではない
      if (e instanceof VeinModuleExcludedError) return VEIN_EXCLUDED_MESSAGE
      deviceError((e as Error).message)
      return `指静脈の記録をこの端末に用意できませんでした (${(e as Error).message})`
    }
    finally {
      // 用意は 1 回の照合で使い切る (次の回までに枠を譲っているかもしれない)
      prepared = null
    }
    // 用意の間に止められた: 照合を送らない
    if (canceled()) return null
    if (moduleId === null) return opts.noRecordMessage ?? opts.missMessage
    const t1 = performance.now()
    let match: VeinMatch | null
    // 他人の枠に当たった回の枠 (その枠の覚えにこの指が入ったので、後で書き直す)
    const others = new Set<number>()
    try {
      if (prompt) await vein.say('PLACE')
      throwIfCanceled()
      // 他人・不一致は 1 回だけ自動でやり直す (matchVeinModuleEmployee)
      const onAgain = () => { again.value = true }
      match = await matchVeinModuleEmployee(vein, employeeId, onAgain, sayAgain, opts.scope, id => others.add(id))
    }
    catch (e) {
      tendAfterMatch(employeeId, null, false, others)
      if (canceled()) return null
      deviceError((e as Error).message)
      return readFailure((e as Error).message)
    }
    const t2 = performance.now()
    // 止めた照合の結果は捨てる (古いファームは止まらずに結果を返す)。他人の枠に当たっていた回の手入れは残す
    if (match === null || canceled()) {
      tendAfterMatch(employeeId, null, false, others)
      if (canceled()) return null
      noteVeinTimes('expected', [['prep', t0, t1], ['read', t1, t2]])
      return opts.missMessage
    }
    const outcome = await identifyVeinModuleEmployee(match.id, opts.scope)
    const t3 = performance.now()
    const failure = await deliver(outcome, true)
    noteVeinTimes('expected', [['prep', t0, t1], ['read', t1, t2], ['lookup', t2, t3], ['next', t3, performance.now()]])
    // 通った: 同じ置き方で撮った 1 本で一番古い 1 本を入れ替える (先へ進めた後に裏で。失敗しても照合の結果は変えない)。
    // 端末設定で止めていれば入れ替えない (vein-rotate-setting)。当たった枠の覚えの確かめは設定に関係なく行う
    const hit = outcome.kind === 'hit'
    const rotate = hit && readVeinRotateEnabled()
    if (hit && !rotate) recordVeinLine(`PC VEIN ROTATE OFF ${match.id}`)
    tendAfterMatch(employeeId, match, rotate, others)
    return failure
  }

  /** 特定の結果を `onEmployee` へ渡すか、理由にする */
  async function deliver(outcome: VeinIdentifyOutcome, viaModule: boolean): Promise<string | null> {
    // 止めた照合の結果は捨てる (古いファームは止まらずに結果を返す)。理由も出さない
    if (canceled()) return null
    // ここから先は画面へ渡す (この後に画面が外れても止めない — 照合はもう終わっている)
    reading = false
    const via = viaModule ? vein.lastMatch.value?.via ?? null : null
    switch (outcome.kind) {
      case 'hit': {
        // 管理者がこの端末で記録の一部を外した人: 通すが、登録し直しを添える
        reRegister.value = isVeinRecordTrimmed(outcome.employee.id) ? VEIN_TRIMMED_MESSAGE : null
        const failure = await opts.onEmployee(outcome.employee, via)
        if (failure !== null) reRegister.value = null
        return failure
      }
      case 'miss': return opts.missMessage
      case 'pending': return opts.onPending ? await opts.onPending(outcome.employeeId, outcome.name, via) : opts.pendingMessage(outcome.name)
      case 'error': return outcome.message
    }
  }

  /** 1 回目だけ `first` で読み、2 回目 (自動のやり直し) からは画面から `VEIN IDENTIFY` を送る照合の口 */
  function firstThen(first: FirstRead): VeinMatchPort {
    let used = false
    return {
      identify: (onAgain) => {
        if (used) return vein.identify(onAgain)
        used = true
        return first(onAgain)
      },
      lastMatch: vein.lastMatch,
      deviceInfo: vein.deviceInfo,
    }
  }

  /** 読み取って人を特定し、`onEmployee` へ渡す。先へ進めなかった理由を返す */
  async function readAndIdentify(prompt: boolean, first?: FirstRead): Promise<string | null> {
    const viaModule = usesVeinModule()
    const expected = viaModule ? opts.expectedEmployeeId?.() ?? null : null
    if (expected) return await verifyExpected(expected, prompt)
    const t0 = performance.now()
    let read: string | number | null
    try {
      // 指の合図から始めたときは、もう置かれているので「指を置いて」は鳴らさない
      if (prompt) await vein.say('PLACE')
      throwIfCanceled()
      // モジュール自身が照合して ID を返す (Refs ippoan/alc-app#436)
      // モジュールの不一致は 1 回だけ自動でやり直す。認証ログを送るテナントは当たった回を手入れに預ける (identifyVeinModuleAnyone)
      const onAgain = () => { again.value = true }
      read = viaModule
        ? await identifyVeinModuleAnyone(first ? firstThen(first) : vein, onAgain, sayAgain, opts.scope, tendAuthLog, tendStudy)
        : await vein.capture()
    }
    catch (e) {
      if (canceled()) return null
      deviceError((e as Error).message)
      return readFailure((e as Error).message)
    }
    // 止めた照合の読み取りでは人を引かない (古いファームは止まらずに結果を返す)
    if (canceled()) return null
    const t1 = performance.now()
    const outcome = viaModule
      ? await identifyVeinModuleEmployee(read as number | null, opts.scope)
      : await identifyVeinEmployee(read as string)
    const t2 = performance.now()
    const failure = await deliver(outcome, viaModule)
    noteVeinTimes('anyone', [['read', t0, t1], ['lookup', t1, t2], ['next', t2, performance.now()]])
    return failure
  }

  /**
   * 照合を 1 回走らせる。繋がっていない・読み取り中なら何もしない。`first` は 1:N の照合の 1 回目の読み方
   * (AUTO の結果。本人が決まっている照合・モジュールを使わない構成では使わない)
   */
  async function identify({ prompt = true, first }: { prompt?: boolean; first?: FirstRead } = {}): Promise<void> {
    if (!ready.value || busy.value) return
    setVeinMatchScreen(opts.label ?? null)
    console.info(`[vein] 照合開始 screen=${opts.label ?? '-'} prompt=${prompt}`)
    opts.onStart?.()
    activeGeneration = generation
    reading = true
    busy.value = true
    again.value = false
    error.value = null
    reRegister.value = null
    const failure = await readAndIdentify(prompt, first)
    if (failure) {
      error.value = failure
      // 案内の失敗は握り潰す (画面の理由が主)
      await vein.say('FAILED').catch(() => {})
    }
    reading = false
    busy.value = false
  }

  /**
   * 走っている照合をやめる (顔認証で先に通った・人を取り消した)。照合の結果は捨て、理由も失敗の案内も出さない。
   * 機体が `VEIN CANCEL` を知っていれば止めさせ、照合の応答 (`CANCELED`) で `busy` が下りる。古いファームには送らない —
   * 機体は照合を続け、その応答 (結果か上限) で `busy` が下りるまで次の照合は始まらない ({@link identify} の入口)。
   * 照合が走っていない・結果を画面へ渡した後なら何もしない
   */
  function cancel(): void {
    if (!reading) return
    reading = false
    generation++
    recordVeinLine(`PC VEIN CANCEL sent=${vein.cancelIdentify() ? 1 : 0}`)
  }

  /** 待機中に、遠隔の試験の照合中でなく、照合を始めてよいか */
  function idleForMatch(): boolean {
    return opts.isIdle() && !vein.auto.held()
  }

  // 指が置かれた合図 (EVT VEIN FINGER) で照合を始める。待機中のときだけ。ボタンは古いファーム向けに残す。
  // AUTO が有効なら、ファームが照合しているので命令を送らずに結果を待つ
  const stopFingerWatch = vein.onFingerPlaced(() => {
    if (!idleForMatch()) return
    void identify(vein.auto.remainingMs() > 0 ? { prompt: false, first: readAutoOrPlain } : { prompt: false })
  })

  /**
   * AUTO の結果を待つ。短い上限の間に来なければ (ファームの AUTO が切れていた)、今の経路 (画面から `VEIN IDENTIFY`) で読む
   */
  async function readAutoOrPlain(onAgain?: () => void): Promise<number | null> {
    try {
      return await vein.auto.waitResult(onAgain)
    }
    catch (e) {
      if ((e as Error).message !== VEIN_AUTO_NO_RESULT) throw e
      recordVeinLine('PC VEIN AUTO NO_RESULT')
      return await vein.identify(onAgain)
    }
  }
  // 合図が届かずに AUTO の結果だけが来た回 (行の取りこぼし): その結果で照合を始める
  const stopAutoResult = vein.auto.onResult((r) => {
    if (!idleForMatch()) return
    void identify({ prompt: false, first: async () => {
      if (r.kind === 'error') throw new Error(r.reason)
      return r.id
    } })
  })

  /** この画面が AUTO を有効にした (離れるとき・待機を抜けたときに切る) */
  let armedByMe = false
  /** AUTO の ON を送っている途中 */
  let autoSending = false

  /** AUTO を今すぐ切る (同期。以後に届く走りかけの結果は useVeinSerial が捨てる) */
  function stopAuto(): void {
    armedByMe = false
    vein.auto.stop()
  }

  // 本人が決まった瞬間 (免許証・社員番号) に AUTO を切る。次の見直し (1 秒) まで待つと、その間に走りかけの AUTO の結果が
  // 1:1 の照合と混ざる。見張るのは mount の後 (画面は expectedEmployeeId が読む値をこの composable の後で作ることがある)
  onMounted(() => {
    watch(() => opts.expectedEmployeeId?.() ?? null, (id) => {
      if (id) stopAuto()
    }, { flush: 'sync' })
  })

  /** 待機中の 1:N を照合できる画面か (本人が決まっている照合・モジュールを使わない構成・読み取り中は任せない) */
  function wantsAuto(): boolean {
    return ready.value && usesVeinModule() && vein.auto.supported() && !busy.value && idleForMatch()
      && !opts.expectedEmployeeId?.()
  }

  /** AUTO を有効にする・送り直す・切る (VEIN_AUTO_TICK_MS ごと) */
  async function tickAuto(): Promise<void> {
    if (autoSending) return
    if (!wantsAuto()) {
      // 照合の途中はその照合の命令がファームの AUTO を切るので、送らない
      if (!armedByMe || busy.value) return
      stopAuto()
      return
    }
    if (vein.auto.remainingMs() > VEIN_AUTO_SECONDS * 500) return
    if (vein.hasPendingRequest() || vein.msSinceActivity() < VEIN_AUTO_QUIET_MS) return
    autoSending = true
    // 送れなかった (ほかの要求の応答待ち・時間切れ) ときは次の見直しで送り直す
    await vein.auto.on(VEIN_AUTO_SECONDS).then((on) => { armedByMe = on }, () => {})
    autoSending = false
  }
  const autoTimer = setInterval(() => { void tickAuto() }, VEIN_AUTO_TICK_MS)
  // 切断でファームの AUTO は切れる (つながり直したら次の見直しで送る)
  watch(vein.isConnected, (c) => {
    if (!c) armedByMe = false
  })

  onUnmounted(() => {
    stopFingerWatch()
    stopAutoResult()
    clearInterval(autoTimer)
    if (armedByMe) stopAuto()
    // 画面が外れた (顔認証で通って確認が閉じた等): 走っている照合の結果で先へ進まない
    cancel()
  })

  return {
    ready,
    // 書ける形で返す: 血圧測定台は、カードで決めた人を指静脈で確かめる間 (1:1) も同じ状態を使う
    busy,
    again,
    error,
    reRegister,
    identify,
    cancel,
    prewrite,
    sync,
  }
}
