import type { UsbHubKind } from '~/composables/useUsbHub'
import { lookupEmployeeByCard, punchTimecard, verifyPhoneTenkoAnswers, type PhoneTenkoPerson } from '~/utils/api'
import { deviceSendsPunch } from '~/utils/device-line'
import { usesAdminToken } from '~/utils/token-selection'
import { failureStatus, isPhoneCardResponse } from '~/utils/employee-lookup-messages'
import { evtArg } from '~/composables/useCoreS3Serial'
import { punchCardKindOf, type PunchCardKind } from '~/utils/card-kind'
import {
  forgetPhoneCard, isPhoneCard, judgeCompanions, parsePhoneNfcAnswer, rememberPhoneCard, PHONE_CARD_ONLY_MESSAGE, PHONE_NFC_AGAIN_MESSAGE, PHONE_NFC_COMPANION_MS,
  PHONE_NFC_FAILED_MESSAGE, PHONE_NFC_HOLD_MS, PHONE_NFC_MISMATCH_MESSAGE, PHONE_NFC_VERIFY_MS, type PhoneNfcAnswer,
} from '~/utils/phone-nfc'

/**
 * USB でつないだ機体 (CoreS3・Vein Station・血圧測定台の ATOM S3) が読んだ IC カードを、
 * **USB シリアルから直接**受けて、免許証と同じく**そのまま測定へ進める**
 * (Refs ippoan/rust-alc-api#644, ippoan/alc-app#436)。
 *
 * firmware は読み取りの瞬間に
 * `EVT TIMECARD card_id=<生値> card_kind=<felica_idm|nfca_uid|license>` を USB へ流す。
 * 受け口は `useUsbHub().nfc` (どの機体から来た行かが分かる)。
 * **`card_kind=license` は捨てる** — 免許証は `EVT NFC_LICENSE` の流れ (`NormalMeasurement` の
 * `onNfcRead`) が既に処理する (Vein Station は免許証でも TIMECARD を出すので、拾うと二重になる)。
 *
 * # 打刻を書くのは「機体が自分で送らないとき」だけ
 *
 * 機体が自分で打刻を送る構成 (CoreS3・LAN 版の打刻端末) では、ここで書くと同じタップが 2 行に
 * なる。送らない構成 (Vein Station 版など) では、**ここで書かないと打刻が消える**。
 * 判定は `deviceSendsPunch` (`~/utils/device-line`) の 1 か所。
 *
 * 画面が書く構成で持ち主が引けたら、測定を始める口 (`startIc`) に card_id を渡し、
 * `NormalMeasurement` が測定の id を載せて打刻する (打刻と点呼が 1 対 1 で結ばれる)。
 * 測定を始められなかった (測定中・IT点呼・別のタブ) ときと、持ち主が引けないカードは、
 * ここが打刻だけを書く (オフラインなら見送る。今の免許証と同じくキューは無い)。
 *
 * # 別の端末の打刻には反応しない
 *
 * 測定へ進めるのは**この端末に USB でつないだ機体が読んだカードだけ**。他の端末 (他の営業所の
 * キオスクや打刻端末) の打刻は打刻の一覧に出るだけで、この端末の測定の案内には繋がない
 * (以前は打刻の一覧の最新行から「アルコールチェックへ」のボタンを出しており、テナント内の
 * 全端末 = 他の営業所の端末でも反応していた)。
 *
 * # 持ち主は、まずサーバーに照会して引く (Refs ippoan/alc-app#387)
 *
 * オンラインなら `lookupEmployeeByCard` (読み取りだけ。打刻は書かない) で「このカードは
 * 誰のものか」を照会する。手元の写し (`useTimecardCardIndex` のカード台帳 + 社員の一覧) は
 * リロードの直後に揃っていないので、それだけに頼ると直後のタッチが引けなかった。
 *
 * - **見つかった (200)** → 応答の社員で測定を始める
 * - **見つからない (404・400)** → 測定は始めない。**手元の写しへは倒さない** (サーバーの答えを採る)
 * - **それ以外の失敗・上限 ({@link LOOKUP_TIMEOUT_MS}) 切れ・端末の鍵が無い・オフライン**
 *   → 手元の写しで引く。写しの鮮度の上限は `useTimecardCardIndex` が持つ
 *
 * 新しい読み取りが来たら、前の照会の結果は捨てる (unmount の後に届いた結果も)。
 *
 * # card_id の行き先
 *
 * **照会と打刻の body にだけ載せる**。ログ・診断・警告には出さない (社員の ID・氏名も)。
 * 引けなかったときは、黙って倒れると気づけない (Refs ippoan/alc-app#387) ので理由だけを 1 行 warn に残す。
 *
 * # 携帯をかざして点呼 (`EVT PHONE`、Refs ippoan/alc-app#1250)
 *
 * 設定がオンの端末だけ、機体が受けた携帯の答えを検算し、通ればその人で測定へ進む。**カードと同じ世代に載せる** —
 * 次の読み取り・別の入口 (`supersede`) が始まれば、古い返事では始めない。
 *
 * 携帯の中の Suica も前後して読める (`EVT TIMECARD`)。携帯の答えと一緒に読めたカードは**預かり** ({@link PhoneRun})、
 * すぐには使わない:
 * - 検算が 2 秒以内に通った → 携帯の人で始める。預かったカードは台帳で見て、別の人の登録済みなら取り消す。
 *   同じ人の登録済みなら打刻に使う。未登録のカードは打刻に残さず、別々の 2 回で一緒に読めたら携帯の中のカードとして
 *   サーバーに覚えさせる (携帯の登録の直後の確認 `usePhoneRegisterCheck` は 1 回で覚えさせる)
 * - 落ちた・間に合わない → 預かったカードを今までどおり処理する (測定を始めるのは読んでから 3 秒以内だけ)
 * - 検算中に別の入口・次の携帯が始まった → 預かったカードは打刻だけ書く ({@link CardTask.superseded})
 *
 * 携帯の中のカードだけが読めた回は、照会の 404 の本文で分かる ({@link isPhoneCardResponse})。設定がオフの端末でも
 * 打刻を残さず、案内だけを出す。携帯の登録を消すと、サーバーの答えが普通の 404 に戻る (手元の控えもそのとき忘れる)。
 *
 * **1 回の読み取りの打刻は 1 件だけ。** どの道を通っても、書く前に {@link CardTask.punched} を見る。
 *
 * 打刻は、一緒に読めたカードを見きわめてから書く (取り消した回の打刻を残さない)。それまで画面のリロードを止める。
 */

/**
 * サーバーへの照会を待つ上限。**端末の鍵の取得待ちを含む。**
 *
 * カードをかざした人は画面が測定へ進むのを待っている。リロードの直後は端末の鍵の取得に
 * 数秒掛かるので 6 秒まで待ち、決着しなければ手元の写しへ倒す (`request()` 自体の上限
 * 30 秒は長すぎて使えない)。
 */
const LOOKUP_TIMEOUT_MS = 6_000

/** USB で受けた 1 回の読み取り。 */
interface CardRead {
  cardId: string
  /** 機体の `card_kind=` (知らない値・欠落は undefined)。画面が書く打刻に載せる */
  cardKind: PunchCardKind | undefined
  /** 機体が自分で打刻を送る構成か (`deviceSendsPunch`)。false なら画面が書く */
  deviceSends: boolean
}

/** 届いたカード 1 枚と、その持ち主の照会 */
interface CardTask {
  read: CardRead
  at: number
  lookup: Promise<LookupOutcome>
  /** `lookup` の結果 (まだなら undefined) */
  result?: LookupOutcome
  /** この時刻を過ぎたら測定は始めず、打刻だけ書く (検算を待つ間に預かったカード。ふつうは無期限) */
  startUntil: number
  /** 別の入口が先に始まった。測定は始めず、打刻だけ書く */
  superseded: boolean
  /** もう処理した (検算が落ちても、もう一度は処理しない) */
  done: boolean
  /** 打刻をもう書いた (機体が自分で送る構成なら初めから true)。1 回の読み取りで 2 件書かない */
  punched: boolean
}

/** かざした携帯 1 回分。検算を始めてから、一緒に読めたカードを見きわめるまで */
interface PhoneRun {
  answer: PhoneNfcAnswer
  cards: CardTask[]
  /** 新しいカードを預かるか */
  open: boolean
  /** 検算が通ったか。通った後は、別の入口が始まっても捨てない (打刻が残っている) */
  verified: boolean
  /** 預かったカードの様子が変わった */
  check: () => void
  /** もう待たずに見きわめる (unmount) */
  finish: () => void
}

/** 携帯で始めた測定の、後始末の口。別の測定に替わった後に呼んでも、替わった測定には触らない */
export interface PhoneStart {
  /** 打刻する。`card` = 同じ人の登録済みカード。無ければ「携帯で点呼」と同じ (その人の免許証を名目に、手入力として) */
  punch: (card: { cardId: string, cardKind: PunchCardKind | undefined } | null) => Promise<void>
  /** 測定を取り消して最初の画面へ戻し、理由を出す */
  abort: (message: string) => void
}

/** 携帯をかざして点呼の、画面の側の口 (`NormalMeasurement`) */
export interface PhoneNfcScreen {
  /** この端末で使うか (設定) */
  enabled: () => boolean
  /** 通常点呼の最初の段で、本人確認を待っているか */
  ready: () => boolean
  /** カードか携帯の読み取りが始まった (設定に関係なく呼ぶ)。Bluetooth の「携帯で点呼」の途中ならやめる */
  onRead: () => void
  /** この人で始める。始められない・本人が「始めますか」に応じなければ null */
  start: (person: PhoneTenkoPerson) => Promise<PhoneStart | null>
  /** 最初の画面に案内を出す (「始めますか」を出していれば閉じる) */
  notice: (message: string) => void
}

/** 持ち主が引けたカードで測定を始める口。`punchCardId` を渡したら測定に載せて打刻する。始められたかを返す */
export type StartIcMeasurement = (employeeId: string, name: string, punchCardId: string | null, punchCardKind?: PunchCardKind) => Promise<boolean>

/** サーバーへの照会の結果。`reason` は警告に出す語 (番号・社員の ID・氏名を含めない)。 */
type LookupOutcome
  = | { kind: 'found', employeeId: string, name: string }
    /** `phoneCard` = 登録済みの携帯の中のカード */
    | { kind: 'not-found', phoneCard: boolean }
    | { kind: 'unavailable', reason: string }

/**
 * 手元の写しで引けなかったことを残す。**カードの番号・社員の ID・氏名は出さない**
 * (理由の語だけ)。
 */
function warnUnresolved(reason: string): void {
  console.warn(`[HubTimecardPunch] 手元の台帳で引けないカード (${reason})`)
}

export function useHubTimecardPunch(
  resolveName: (employeeId: string) => string | null,
  startIc: StartIcMeasurement,
  phone: PhoneNfcScreen,
  /** 真のあいだは読み取りを無視する (打刻も測定もしない)。IC カードを登録する画面を出しているとき */
  paused: () => boolean = () => false,
) {
  // USB でつないだ NFC を読める機体ならどれでも受ける (Refs ippoan/alc-app#436)
  const nfc = useUsbHub().nfc
  const vein = useVeinSerial()
  const cards = useTimecardCardIndex()
  const { accessToken } = useAuth()

  /** 読み取りの世代。新しい読み取り・unmount で進め、古い照会の結果を捨てる */
  let generation = 0
  /**
   * サーバーへの照会 (端末の鍵の取得待ちを含む) の決着を待っているか。待つあいだに画面が
   * 新しい版へ自動でリロードされると、この機体で読んだ回を失う。
   * だから**待つあいだはリロードを止める申告を出す** (`useKioskScreen` の doc)。
   * どの決着でも下ろす: 見つかった / 見つからない / 失敗・上限で写しへ倒した / unmount。
   * 新しい読み取りで世代が替わったときは、その読み取りが持ち直す (オフラインなら下ろす)
   */
  const lookingUp = ref(false)
  /** 打刻をまだ書いていない携帯の回。測定が始まった後も、書くまではリロードを止める */
  const phoneRuns = reactive(new Set<PhoneRun>())
  /** いまカードを預かる携帯の回 */
  let phoneRun: PhoneRun | null = null
  /** いちばん新しいカード。携帯の答えより先に Suica が届いた回に、一緒に読めたものとして拾う */
  let lastCard: CardTask | null = null
  useKioskScreen().declareReloadBlocked(computed(() => lookingUp.value || phoneRuns.size > 0))
  let unsubscribe: (() => void) | null = null

  /**
   * 打刻だけを書く (測定と結ばない)。機体が自分で送る構成・もう書いた読み取りでは書かない。オフラインなら見送る (今の免許証と同じくキューは無い)。
   * 失敗は投げない — 理由だけを warn に残す (番号は出さない)
   */
  async function punchOnly(task: CardTask): Promise<void> {
    if (task.punched || !navigator.onLine) return
    task.punched = true
    try {
      await punchTimecard(task.read.cardId, null, task.read.cardKind)
    }
    catch (e) {
      const status = failureStatus(e)
      console.warn(`[HubTimecardPunch] 打刻に失敗 (${status === null ? '通信の失敗' : `http ${status}`})`)
    }
  }

  /** 持ち主が引けた: 測定を始める。画面が書く構成では打刻も (始められなければ打刻だけ) */
  async function startFor(task: CardTask, employeeId: string, name: string): Promise<void> {
    const { read } = task
    const started = await startIc(employeeId, name, task.punched ? null : read.cardId, read.cardKind)
    if (started) task.punched = true
    else await punchOnly(task)
  }

  /**
   * 台帳に無いカードが、覚えてある携帯の中の Suica なら、打刻せずに「もう一度」と案内する。
   * ★ 必ず台帳を見た後に呼ぶ (後から登録されたカードを取りこぼさない)
   */
  async function skipPhoneCard(task: CardTask, gen: number): Promise<boolean> {
    if (!(await isPhoneCard(task.read.cardId, Date.now()))) return false
    if (gen === generation) phone.notice(PHONE_NFC_AGAIN_MESSAGE)
    return true
  }

  /** 手元の写し (カード台帳 + 社員の一覧) で引く。オフライン・照会の失敗のときの倒れ先 */
  async function resolveFromLocal(task: CardTask, gen: number): Promise<void> {
    const employeeId = cards.resolve(task.read.cardId)
    if (!employeeId) {
      const fresh = cards.isFresh()
      // 古い写しに無いだけなら、登録済みかもしれない。携帯の中のカードと決めつけない
      if (fresh && phone.enabled() && await skipPhoneCard(task, gen)) return
      warnUnresolved(fresh ? '台帳に無い' : '台帳が古い')
      return punchOnly(task)
    }
    const name = resolveName(employeeId)
    if (!name) {
      warnUnresolved('名前が無い')
      return punchOnly(task)
    }
    return startOwner(task, employeeId, name)
  }

  /**
   * サーバーに持ち主を照会する。**端末の鍵が無いときは照会しない** — `request()` は鍵が
   * 取れないと無認証の直 fetch に落ちるので、同じ規則 (`usesAdminToken` → キオスクの鍵) を
   * 先になぞって、送れるトークンが在るときだけ呼ぶ (鍵は cache されるので取得は 1 回)。
   * `useDeviceToken()` は `initApi` に渡す getter (`pages/index.vue`) と同じく使うときに呼ぶ。
   *
   * **`api.ts` の `request()` の `'default'` scope の選び方と揃えている。そちらを変えたらここも。**
   *
   * `stillWanted` は鍵が取れた時点で聞く — false (上限を過ぎた / 新しい読み取りが来た /
   * unmount された) なら、遅れて取れた鍵では照会しない。そのときの戻りは誰にも使われない
   */
  async function lookupOnServer(cardId: string, stillWanted: () => boolean): Promise<LookupOutcome> {
    try {
      if (!usesAdminToken(accessToken.value, 'kiosk')) {
        if (!(await useDeviceToken().getDeviceJwt())) return { kind: 'unavailable', reason: '端末の鍵が無い' }
        if (!stillWanted()) return { kind: 'unavailable', reason: '上限切れ' }
      }
      const employee = await lookupEmployeeByCard(cardId, 'default')
      return { kind: 'found', employeeId: employee.id, name: employee.name }
    }
    catch (e) {
      const status = failureStatus(e)
      if (status === 404 || status === 400) return { kind: 'not-found', phoneCard: isPhoneCardResponse(e) }
      return { kind: 'unavailable', reason: status === null ? '通信の失敗' : `http ${status}` }
    }
  }

  /** 持ち主が引けた: 測定を始める。別の入口が先に始まった・預かってから時間が経ったカードでは始めず、打刻だけ書く */
  function startOwner(task: CardTask, employeeId: string, name: string): Promise<void> {
    if (task.superseded || Date.now() > task.startUntil) return punchOnly(task)
    return startFor(task, employeeId, name)
  }

  /** 上限を付けて照会する。`stillWanted` は {@link lookupOnServer} のもの */
  async function lookupWithin(cardId: string, stillWanted: () => boolean): Promise<LookupOutcome> {
    let timer: ReturnType<typeof setTimeout> | undefined
    let timedOut = false
    const timeout = new Promise<LookupOutcome>((resolve) => {
      timer = setTimeout(() => {
        timedOut = true
        resolve({ kind: 'unavailable', reason: '上限切れ' })
      }, LOOKUP_TIMEOUT_MS)
    })
    // 上限で決着した後に遅れて届いた応答は、ここで誰にも読まれずに捨てられる
    const outcome = await Promise.race([
      lookupOnServer(cardId, () => !timedOut && stillWanted()),
      timeout,
    ])
    clearTimeout(timer)
    return outcome
  }

  /** カードの照会を始める。`stillWanted` = まだ結果を使うか */
  function lookupTask(read: CardRead, stillWanted: (task: CardTask) => boolean): CardTask {
    const task: CardTask = { read, at: Date.now(), startUntil: Infinity, superseded: false, done: false, punched: read.deviceSends, lookup: Promise.resolve({ kind: 'unavailable', reason: 'オフライン' }) }
    if (navigator.onLine) task.lookup = lookupWithin(read.cardId, () => stillWanted(task))
    void task.lookup.then((outcome) => { task.result = outcome })
    return task
  }

  /** 照会の決着を待って、測定を始める / 打刻だけ書く */
  async function resolveFromServer(task: CardTask, gen: number): Promise<void> {
    const outcome = await task.lookup
    // 新しい読み取りが来た / unmount された (`lookingUp` はそちらが持つ)。別の入口が始まった回は打刻だけ書く
    if (gen !== generation && !task.superseded) return
    if (gen === generation) lookingUp.value = false
    // 検算が落ちて処理し直した後に、初めの照会の続きがここへ来ることがある
    if (task.done) return
    task.done = true

    if (outcome.kind === 'not-found') {
      if (outcome.phoneCard) {
        if (gen === generation) phone.notice(phone.enabled() ? PHONE_NFC_AGAIN_MESSAGE : PHONE_CARD_ONLY_MESSAGE)
        return
      }
      void forgetPhoneCard(task.read.cardId, Date.now())
      console.warn('[HubTimecardPunch] サーバーの照会で持ち主が見つからないカード (測定は始めない)')
      return punchOnly(task)
    }
    if (outcome.kind === 'unavailable') {
      console.warn(`[HubTimecardPunch] サーバーに照会できない (${outcome.reason}。手元の写しで引く)`)
      return resolveFromLocal(task, gen)
    }
    return startOwner(task, outcome.employeeId, outcome.name)
  }

  /** 携帯の答えを検算する。通らない・通信できない・{@link PHONE_NFC_VERIFY_MS} を過ぎたら null (遅れた返事は捨てる) */
  async function verifyPhone(answer: PhoneNfcAnswer): Promise<PhoneTenkoPerson | null> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const person = await Promise.race([
      verifyPhoneTenkoAnswers([answer]).then(([found]) => found ?? null).catch(() => null),
      new Promise<null>((resolve) => { timer = setTimeout(resolve, PHONE_NFC_VERIFY_MS, null) }),
    ])
    clearTimeout(timer)
    return person
  }

  /** 検算の通った携帯と一緒に読めたカードを見きわめる。別の人のカードと分かれば、待たずに決まる */
  function judgeRun(run: PhoneRun, employeeId: string): Promise<'mismatch' | number> {
    return new Promise((resolve) => {
      const settle = (abandoned: boolean) => {
        const results = run.cards.map(c => c.result ?? (abandoned ? { kind: 'unavailable' as const } : undefined))
        const verdict = judgeCompanions(employeeId, results, !run.open)
        if (verdict === 'wait') return
        clearTimeout(timer)
        run.open = false
        resolve(verdict)
      }
      const close = (abandoned: boolean) => {
        run.open = false
        settle(abandoned)
      }
      const timer = setTimeout(close, PHONE_NFC_COMPANION_MS, false)
      run.check = () => settle(false)
      run.finish = () => close(true)
      run.check()
    })
  }

  /** 検算の通った人で始め、一緒に読めたカードを見きわめてから打刻する (別の人のカードなら取り消す) */
  async function startPhone(run: PhoneRun, person: PhoneTenkoPerson): Promise<void> {
    run.verified = true
    phoneRuns.add(run)
    const judging = judgeRun(run, person.employee_id)
    // もう別の人のカードと分かっているなら、始めない
    const known = judgeCompanions(person.employee_id, run.cards.map(c => c.result), false) === 'mismatch'
    const starting = known ? Promise.resolve(null) : phone.start(person)
    const verdict = await judging
    // 締め切った時点の結果で決める (打刻を待つ間に遅れて届いた照会で変えない)
    const judged = run.cards.map(card => ({ card, kind: card.result?.kind, known: card.result?.kind === 'not-found' && card.result.phoneCard }))
    if (verdict === 'mismatch') {
      phone.notice(PHONE_NFC_MISMATCH_MESSAGE)
      ;(await starting)?.abort(PHONE_NFC_MISMATCH_MESSAGE)
    }
    else {
      const own = run.cards[verdict]
      const started = await starting
      if (!started) {
        if (own) await punchOnly(own)
      }
      else if (!own?.punched) {
        if (own) own.punched = true
        await started.punch(own?.read ?? null)
      }
      /** 携帯の人の打刻が済んだか (始めた測定の打刻か、本人のカード) */
      let personPunched = started !== null || own !== undefined
      for (const { card, kind, known } of judged) {
        if (kind === undefined || kind === 'unavailable') {
          // 照会できなかった・結果を待たずに締め切った: 手元の写しで本人のカードと分かれば、打刻は 1 件でよい
          const mine = cards.resolve(card.read.cardId) === person.employee_id
          if ((mine && personPunched) || await isPhoneCard(card.read.cardId, Date.now())) continue
          if (mine) personPunched = true
          await punchOnly(card)
        }
        // 携帯の中の Suica など。誰の打刻かは携帯で分かっているので、未登録のカードとしては残さない。
        // それだけが読めた回にも見分けられるよう控え、別々の 2 回でサーバーにも覚えさせる (失敗したら、また次の回に)
        else if (kind === 'not-found' && await rememberPhoneCard(card.read.cardId, Date.now()) && !known) {
          await verifyPhoneTenkoAnswers([run.answer], card.read.cardId).catch(() => console.warn('[HubTimecardPunch] 携帯の中のカードを覚えさせられない'))
        }
      }
    }
    phoneRuns.delete(run)
    if (phoneRun === run) phoneRun = null
  }

  /** 使わなくなったカードは、測定を始めずに打刻だけ書く (覚えてある携帯の中のカードなら書かない) */
  function punchDropped(dropped: readonly CardTask[]): void {
    for (const task of dropped) {
      if (task.done) continue
      task.superseded = true
      void resolveFromServer(task, -1)
    }
  }

  /** 検算中の携帯の回を捨てる。検算が通った回は、打刻まで済ませるので捨てない */
  function dropPhoneRun(): void {
    if (phoneRun && !phoneRun.verified) punchDropped(phoneRun.cards)
    phoneRun = null
  }

  /** 機体が携帯の答えを受けた */
  async function onPhone(args: string[]): Promise<void> {
    if (!phone.enabled() || !phone.ready() || !navigator.onLine) return
    const answer = parsePhoneNfcAnswer(args)
    if (!answer) return
    const gen = ++generation
    dropPhoneRun()
    phone.onRead()
    lookingUp.value = true
    const run: PhoneRun = { answer, cards: [], open: true, verified: false, check: () => {}, finish: () => {} }
    phoneRun = run
    // Suica が先に届いていた回
    if (lastCard && !lastCard.superseded && Date.now() - lastCard.at < PHONE_NFC_HOLD_MS) holdCard(run, lastCard)
    else if (lastCard) punchDropped([lastCard])
    lastCard = null
    const person = await verifyPhone(answer)
    if (gen !== generation) return
    if (person) {
      lookingUp.value = false
      return startPhone(run, person)
    }
    phoneRun = null
    const waiting = run.cards.filter(c => !c.done)
    const card = waiting.pop()
    // 測定を始めるのは、いちばん新しい 1 枚だけ
    punchDropped(waiting)
    if (card) {
      card.startUntil = card.at + PHONE_NFC_HOLD_MS
      // ここからは普通のカードと同じ (別の入口が始まったら、打刻だけ書く)
      lastCard = card
      return resolveFromServer(card, gen)
    }
    lookingUp.value = false
    phone.notice(PHONE_NFC_FAILED_MESSAGE)
  }

  /** 携帯と一緒に読めたカードとして預かる */
  function holdCard(run: PhoneRun, task: CardTask): void {
    run.cards.push(task)
    void task.lookup.then(() => run.check())
  }

  /**
   * 別の入口 (免許証・手入力・Bluetooth の「携帯で点呼」) が始まった。検算中の携帯は捨て、照会中・預かり中のカードは
   * 打刻だけ書く。設定がオフの端末では何もしない (今までどおり)
   */
  function supersede(): void {
    if (!phone.enabled() || phoneRun?.verified) return
    generation += 1
    if (lastCard) punchDropped([lastCard])
    dropPhoneRun()
    lookingUp.value = false
  }

  function onEvent(name: string, args: string[], source: UsbHubKind): void {
    if (paused()) return
    if (name === 'PHONE') return void onPhone(args)
    if (name !== 'TIMECARD') return
    // 免許証は `EVT NFC_LICENSE` の流れが処理する (二重にしない)
    if (evtArg(args, 'card_kind') === 'license') return
    const cardId = evtArg(args, 'card_id')
    if (!cardId) return
    const read: CardRead = {
      cardId,
      cardKind: punchCardKindOf(evtArg(args, 'card_kind')),
      deviceSends: deviceSendsPunch(source, vein.deviceInfo.value?.flavor),
    }
    const run = phoneRun
    if (run?.open) {
      // 置いている間は同じカードが何度も届きうる
      if (!run.cards.some(c => c.read.cardId === cardId)) holdCard(run, lookupTask(read, () => true))
      return
    }
    const gen = ++generation
    phone.onRead()
    const task = lookupTask(read, t => gen === generation || t.superseded || phoneRun?.cards.includes(t) === true)
    lastCard = task
    // オフラインなら照会しない (`navigator.onLine` は疎通の保証ではないが、false なら確実に届かない)
    if (!navigator.onLine) {
      // 前の読み取りの照会を待っていたなら、その結果はもう使わない
      lookingUp.value = false
      task.done = true
      void resolveFromLocal(task, gen)
      return
    }
    lookingUp.value = true
    void resolveFromServer(task, gen)
  }

  onMounted(() => {
    void cards.restore()
    // 経過時間での定期同期。**取り消されたカードを手元から消す唯一の経路**
    // (`useTimecardCardIndex` の doc 参照)
    cards.startPeriodicRefresh()
    unsubscribe = nfc.onEvent(onEvent)
  })
  onUnmounted(() => {
    generation += 1
    lookingUp.value = false
    // 始めた回の打刻は、待たずに書く
    for (const run of phoneRuns) run.finish()
    dropPhoneRun()
    cards.stopPeriodicRefresh()
    unsubscribe?.()
    unsubscribe = null
  })

  return { supersede }
}
