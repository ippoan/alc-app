/**
 * 指静脈の登録手順 (Refs ippoan/vein-match#20)。顔登録画面 (`pages/register.vue`) と
 * 血圧測定タブの指静脈登録 (`components/VeinRegistration.vue`) が同じ手順を使う。
 *
 * 端末は Vein Station (kind `timecard` の vein build)。CoreS3/警告デバイス/測定台と
 * 同じ調停 (useSerialArbiter) を通るので、ここでは接続だけ持てば足りる — ポートの探索・
 * `DEVICE timecard` の判定は arbiter 側。unmount で release/disconnect しないのは
 * NfcStatus.vue と同じ理由 (Refs ippoan/rust-alc-api#644): 画面遷移のたびに開き直すと
 * ESP32-S3 を再起動させうる。
 *
 * 手順は「案内 PLACE → 1 回目 → 案内 AGAIN → 2 回目 → 保存 → 案内 ENROLLED」。
 * 失敗したら案内 FAILED を鳴らし、理由を `error` に出す。
 *
 * **`usesVeinModule` が真の端末 (今はすべて) は、照合をモジュールに任せる経路で登録する** (M-b、
 * Refs ippoan/alc-app#436): 案内 PLACE → モジュールの ID (その人の ID、無ければ 10〜100 の空き) に
 * `VEIN ENROLL` (置き直しの案内は `notice` に出す) → 記録をサーバーへ預ける → 手元の対応表に
 * 「承認待ち」で入れる → 案内 ENROLLED。
 *
 * **登録のたびに、読み取りの前に同意を取る** (点呼の告示が求める事前の同意。`utils/biometric-consent`)。画面は
 * `consented` が偽の間は同意の画面 (`BiometricConsent`) を出し、同意したら `agreeConsent` を呼ぶ。`enroll` は
 * 同意していなければ何もしない。同意した版は登録の要求に載せ、サーバーが登録ごとに記録する。`reset` で同意も外す。
 */

import { getEmployeeById, postVeinEnrollCollision, putVeinModuleRecord, putVeinTemplate, apiErrorCode, apiErrorMessage, type RequestTokenScope, type VeinEnrollCollisionSent, type VeinModuleRegistered } from '~/utils/api'
import { deleteVeinModuleEntry, loadVeinModuleEntries, putVeinModuleEntry, type VeinModuleEntry } from '~/utils/vein-db'
import { allocateOrEvictVeinModuleId, forgetVeinRecordTrimmed, noteVeinEnrollApproval, noteVeinEnrollNear, noteVeinModuleRecord, usesVeinModule, VEIN_IDENTIFY_KEEP_UNSUPPORTED } from '~/utils/vein-module'
import { VEIN_RECORD_BROKEN } from '~/composables/useVeinSerial'
import { veinEnrollLevel } from '~/utils/vein-security-level'
import { appendDiag } from '~/utils/serialDiagLog'
import { recordVeinLine } from '~/utils/vein-line-log'
import { failureStatus } from '~/utils/employee-lookup-messages'
import { BIOMETRIC_CONSENT_VERSION } from '~/utils/biometric-consent'

/** モジュールの ID が空いていない / サーバーの上限 (409) */
export const VEIN_ENROLL_FULL_MESSAGE = 'これ以上登録できません'
/** 置き直しの照合が外れた (`ERR VEIN RETAKE`)。自動では繰り返さない */
export const VEIN_ENROLL_RETAKE_MESSAGE = 'もう一度、最初から登録してください'
/** 重複 (`RC=0A`) で止まった後、相手を確かめるために同じ指を読み直す案内 */
export const VEIN_ENROLL_COLLISION_RETRY_NOTICE = '同じ指をもう一度置いてください'

/**
 * 重複の相手が分かったときの文言 (Refs ippoan/alc-app#745)。`name` は相手の氏名 (引けなければ null)、
 * `noRecipients` は知らせる管理者が居なかった (`reason: no_recipients`)
 */
export function veinEnrollCollisionMessage(name: string | null, noRecipients: boolean): string {
  const who = name ? `${name} さん` : '別の人'
  const told = noRecipients ? '管理者に連絡してください' : '管理者に知らせました'
  return `${who}の登録と一致したため登録できませんでした。${told}。管理者が対応したら、もう一度登録してください`
}

/**
 * モジュールが返した理由のコード (`RC=<hex2>`) のうち、意味が分かっているもの → 画面の文言。
 * 11 / 09 は照合の撮り直しの理由 (`EVT VEIN AGAIN <理由>`) と同じコード
 */
const VEIN_RC_MESSAGES: Record<string, string> = {
  '11': '静脈が写りませんでした。指を奥までまっすぐ置き、動かさずに、もう一度登録してください',
  '09': '途中で違う指が置かれました。同じ指で、もう一度最初から登録してください',
  // 登録しようとした指が、既に別の ID に登録されている (ファームの重複検査。Refs ippoan/alc-app#558)
  '0A': 'この指は、この端末にすでに別の登録があります。別の人として登録されていないか、指を確かめてください',
}

/** ERR VEIN の理由 (useVeinSerial が message に載せる) / 422 の message (apiErrorMessage) を拾う */
export function veinErrorMessage(e: unknown): string {
  const api = apiErrorMessage(e)
  if (api) return api
  const raw = e instanceof Error ? e.message : '指静脈登録エラー'
  const rc = /^RC=([0-9A-Fa-f]{2})$/.exec(raw)?.[1]?.toUpperCase()
  // 調べるときのためにコードは残す
  return rc && VEIN_RC_MESSAGES[rc] ? `${VEIN_RC_MESSAGES[rc]} (RC=${rc})` : raw
}

/** `scope`: 送る鍵 (運行管理者席の画面は `'manager-device'`。省略は今までどおり) */
export function useVeinEnroll(opts: { scope?: RequestTokenScope } = {}) {
  const scope = opts.scope ?? 'default'
  const veinSerial = useVeinSerial()
  const securityLevel = useVeinSecurityLevel()
  const registering = ref(false)
  const error = ref<string | null>(null)
  const registered = ref(false)
  /**
   * 登録の扱い (モジュールに登録したとき。Refs ippoan/alc-app-s3#352)。`pending` = 乗務員の記録として承認待ち /
   * `auto_approved` = 承認済みの記録と合い、この端末の記録として自動で承認 / `device_pending` = この端末の分だけ承認待ち
   * (ほかの端末では今までの承認済みの記録のまま使える)。chara の登録・まだ登録していないときは null
   */
  const outcome = ref<'pending' | 'auto_approved' | 'device_pending' | null>(null)
  /** 登録の途中の案内 (置き直し)。終わったら null */
  const notice = ref<string | null>(null)
  /** 今の人が同意の画面で同意したか (`reset` で外す) */
  const consented = ref(false)
  /** 重複 (`RC=0A`) で止まった登録の Error。文言に相手の氏名が入るので、機体ログには文言を書かない */
  const collisions = new WeakSet<Error>()

  onMounted(() => veinSerial.connect())

  /** ボタンを押せない理由。`null` なら押せる */
  const disabledReason = computed<string | null>(() => {
    if (!veinSerial.isSupported) return 'この端末は WebSerial に対応していません'
    if (!veinSerial.isConnected.value) return 'Vein Station (指静脈読み取り端末) が接続されていません'
    return null
  })

  /**
   * 登録の間だけモジュールを厳しくする設定か (「登録のときだけ 2」。Refs ippoan/alc-app#745)。真のとき画面は
   * ふだんの厳しさ (1) で登録する口も出す (2 で登録できない人のため)
   */
  const strictEnroll = computed(() => usesVeinModule() && veinEnrollLevel(securityLevel.setting.value) !== null)

  /** `opts.loose`: 登録の間も厳しくせず、ふだんの厳しさのまま登録する */
  async function enroll(employeeId: string, opts: { loose?: boolean } = {}): Promise<void> {
    if (!consented.value || disabledReason.value || registering.value) return
    registering.value = true
    error.value = null
    outcome.value = null
    try {
      // 登録の間だけモジュールを厳しくする (設定が「登録のときだけ 2」のとき。Refs ippoan/alc-app#745)
      if (usesVeinModule()) await (opts.loose ? enrollToModule(employeeId) : securityLevel.duringEnroll(() => enrollToModule(employeeId)))
      else await enrollChara(employeeId)
      await veinSerial.say('ENROLLED')
      registered.value = true
    } catch (e) {
      error.value = veinErrorMessage(e)
      // 画面の文言は次の操作で消えるので、調べられるよう残す (氏名・社員 id・記録の中身は出さない)。
      // 診断ログ (`alc_serial_diag`) は現場の PC の localStorage で、後から読める
      const status = failureStatus(e) ?? '-'
      const code = apiErrorCode(e) ?? '-'
      const msg = `[vein] 登録に失敗: ${e instanceof Error ? e.message : String(e)}`
      console.warn(`${msg} (status=${status} code=${code})`)
      appendDiag(msg)
      // 機体ログ (R2 の device-log) にも理由を残す (Refs ippoan/alc-app#813)。重複 (0A) の文言は相手の氏名を含むので
      // 文言の代わりに `RC=0A` とだけ書く
      const detail = collisions.has(e as Error) ? 'RC=0A' : (e instanceof Error ? e.message : String(e)).replace(/\s*[\r\n]+\s*/g, ' ').slice(0, 160)
      recordVeinLine(`PC VEIN ENROLL FAILED STATUS=${status} CODE=${code} ${detail}`)
      try { await veinSerial.say('FAILED') } catch { /* 案内の失敗は握り潰す (登録失敗の表示が主) */ }
    } finally {
      notice.value = null
      registering.value = false
    }
  }

  /** 今の経路: 特徴量を 2 回読んでサーバーへ */
  async function enrollChara(employeeId: string): Promise<void> {
    await veinSerial.say('PLACE')
    const first = await veinSerial.capture()
    await veinSerial.say('AGAIN')
    const second = await veinSerial.capture()
    await putVeinTemplate(employeeId, [first, second], BIOMETRIC_CONSENT_VERSION, scope)
  }

  /** モジュールの経路: モジュールに登録し、記録をサーバーへ預け、対応表に承認待ちで入れる */
  async function enrollToModule(employeeId: string): Promise<void> {
    // 枠が埋まっていたら一番長く使っていない人の枠を譲らせる (その人は次に来たときに書き直す)
    const entries = await loadVeinModuleEntries()
    const slot = allocateOrEvictVeinModuleId(entries, employeeId)
    if (slot === null) throw new Error(VEIN_ENROLL_FULL_MESSAGE)
    const id = slot.id
    // 登録し直しはモジュールの記録が置き換わる。承認前の記録を承認済みとして引かないよう先に外す
    await deleteVeinModuleEntry(employeeId)
    if (slot.evicted) await deleteVeinModuleEntry(slot.evicted.employeeId)
    await veinSerial.say('PLACE')
    let record: Uint8Array
    try {
      // 合計はファームが名乗る (撮影の本数が変わっても画面を直さずに済む)。名乗らない古いファームは回目だけ
      record = await veinSerial.enroll(id, (n, total) => {
        notice.value = total === undefined ? `もう一度置いてください (${n} 回目)` : `もう一度置いてください (${n}/${total})`
      })
    }
    catch (e) {
      const reason = (e as Error).message
      if (reason === 'RETAKE') throw new Error(VEIN_ENROLL_RETAKE_MESSAGE)
      if (reason === VEIN_RECORD_BROKEN) {
        // 行が壊れて受け取れなかった記録はモジュールに残さない
        await veinSerial.syncClear(id).catch(() => {})
        throw new Error(VEIN_ENROLL_RETAKE_MESSAGE)
      }
      // モジュールの重複検査: 前に登録された別の人の記録と合った。相手を確かめて管理者へ知らせる
      if (/^RC=0A$/i.test(reason)) {
        const collision = await reportCollision(employeeId, entries, e as Error)
        collisions.add(collision)
        throw collision
      }
      throw e
    }
    let saved: VeinModuleRegistered
    try {
      saved = await putVeinModuleRecord(employeeId, record, BIOMETRIC_CONSENT_VERSION, scope)
    }
    catch (e) {
      // サーバーが預からなかった記録はモジュールに残さない (消せなくても照合は対応表で外れる)
      await veinSerial.syncClear(id).catch(() => {})
      if (apiErrorCode(e) === 'too_many_module_records') throw new Error(VEIN_ENROLL_FULL_MESSAGE)
      throw e
    }
    // 自動承認ならすぐ本人確認に使える。モジュールの中で登録した記録 (静脈と指紋互換の両方) なので native
    // (同期が書き直すと指紋互換の部分が消えるため、残す印。Refs ippoan/alc-app-s3#352)
    const approved = saved.approved === true
    await putVeinModuleEntry({ employeeId, moduleId: id, updatedAt: saved.updated_at, approved, native: true })
    noteVeinModuleRecord(id, 'native')
    // 登録し直したので、管理者が本を抜いた記録はサーバーでも外れる。登録し直しの案内も止める (Refs ippoan/alc-app#745)
    forgetVeinRecordTrimmed(employeeId)
    void noteVeinEnrollNear(id, saved.near)
    noteVeinEnrollApproval(id, saved)
    outcome.value = !saved.device_record ? 'pending' : approved ? 'auto_approved' : 'device_pending'
  }

  /**
   * 重複 (`RC=0A`) で止まった登録の相手 (B) を確かめ、管理者へ知らせる (Refs ippoan/alc-app#745)。同じ指をもう一度
   * 読み (`VEIN IDENTIFY KEEP` を 1 回。自動のやり直しや認証ログは付けない)、当たった ID を登録前の対応表で引く。
   * KEEP で撮った 1 本 (A の指) も添えて送り、管理者が B の記録のどの本が A と合うかを見られるようにする
   * (KEEP を知らない古いファームは素の `VEIN IDENTIFY` に戻し、1 本無しで知らせる)。
   * 画面に出す Error を返す。相手が分からない (外れ・対応表に無い・本人) ときは知らせず、元の 0A の Error のまま
   */
  async function reportCollision(employeeId: string, entries: readonly VeinModuleEntry[], original: Error): Promise<Error> {
    notice.value = VEIN_ENROLL_COLLISION_RETRY_NOTICE
    await veinSerial.say('AGAIN').catch(() => {})
    const { hit, capture } = await identifyCollision()
    const other = hit === null ? undefined : entries.find(e => e.moduleId === hit)
    if (!other || other.employeeId === employeeId) {
      appendDiag(`PC VEIN COLLISION ${hit ?? 'NOMATCH'} UNKNOWN`)
      return original
    }
    const [name, sent] = await Promise.all([
      getEmployeeById(other.employeeId, scope).then(emp => emp.name || null, () => null),
      postVeinEnrollCollision(employeeId, other.employeeId, hit, scope, capture).catch((err: unknown): VeinEnrollCollisionSent | null => {
        console.warn('[vein] 重複を管理者へ知らせられませんでした:', err)
        return null
      }),
    ])
    appendDiag(`PC VEIN COLLISION ${hit} ${sent === null ? 'ERR' : sent.sent ? 'SENT' : sent.reason ?? 'NOT_SENT'}`)
    return new Error(veinEnrollCollisionMessage(name, sent?.reason === 'no_recipients'))
  }

  /** 重複の相手を照合で確かめる。撮れた 1 本 (無ければ null) も返す。照合の失敗は外れ (null) として扱う */
  async function identifyCollision(): Promise<{ hit: number | null; capture: Uint8Array | null }> {
    try {
      const got = await veinSerial.identifyKeep()
      return { hit: got.id, capture: got.record }
    }
    catch (e) {
      if ((e as Error).message !== VEIN_IDENTIFY_KEEP_UNSUPPORTED) return { hit: null, capture: null }
      return { hit: await veinSerial.identify().catch(() => null), capture: null }
    }
  }

  /** 同意の画面で同意した */
  function agreeConsent(): void {
    consented.value = true
  }

  function reset(): void {
    error.value = null
    registered.value = false
    outcome.value = null
    consented.value = false
  }

  return {
    isConnected: veinSerial.isConnected,
    registering: readonly(registering),
    error: readonly(error),
    registered: readonly(registered),
    outcome: readonly(outcome),
    notice: readonly(notice),
    consented: readonly(consented),
    disabledReason,
    strictEnroll,
    enroll,
    agreeConsent,
    reset,
  }
}
