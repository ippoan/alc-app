/**
 * 運行管理者席でかざしたカード (社員証の IC カード / 運転免許証) と携帯 (社員アプリ) を、**読み取り口を問わず
 * 1 つの合図**で受ける (Refs ippoan/alc-app-s3#352, ippoan/alc-app#1250)。
 *
 * 席の読み取り口は 2 つある:
 * - 警告デバイス (`useAlarmDevice()`。`EVT NFC_LOGIN` / `EVT NFC_LICENSE` / `EVT PHONE`)
 * - USB でつないだ機体 (席の Vein Base / CoreS3。`useUsbHub().nfc` の `EVT TIMECARD` / `EVT NFC_LICENSE` / `EVT PHONE`)
 *
 * 画面ごとにどちらを受けるかを書くと、同じ席でもタブによって反応が違ってしまった (IT点呼 は警告デバイスだけ、
 * 運行管理者のタブは免許証の行だけ)。席のカードを受ける画面はここを通す。
 *
 * - `onCard` には社員の照会 (`lookupEmployeeByCard`) に送る id を渡す。照会と、結果を使ってよいかの判断は呼び手
 * - `onPhone` には、答えをサーバーで検算して通った人の社員の id を渡す。通らない・確かめられないときは null
 * - 携帯は中の交通系 IC も一緒に読める (答えの直後に届く)。答えから {@link PHONE_NFC_COMPANION_MS} の間のカードは
 *   預かり、検算が通れば捨て、通らなければカードとして渡す
 * - 呼んだ component の setup の中で使う。unmount で受け口を外し、それ以降の合図は渡さない
 * - 呼んだ後に届いたタッチだけを渡す (mount より前のタッチは拾わない)
 *
 * ★ 答え・カードの番号・社員の id はログに出さない
 */
import { cardEventLookupId } from '~/composables/useAlarmDevice'
import { verifyPhoneTenkoAnswers } from '~/utils/api'
import { parsePhoneNfcAnswer, PHONE_NFC_COMPANION_MS } from '~/utils/phone-nfc'

export interface SeatPhoneOptions {
  /** 携帯を受ける間だけ true (機体へ値を渡すのもこの間だけ) */
  active: () => boolean
  onPhone: (employeeId: string | null) => void
}

export function useSeatCardRead(onCard: (lookupId: string) => void, { active, onPhone }: SeatPhoneOptions): void {
  const alarm = useAlarmDevice()
  const { enabled } = usePhoneNfcSetting()
  const wanted = () => enabled.value && active()
  let unmounted = false
  /** いちばん新しい携帯の答え。`card` = 一緒に読めた (かもしれない) カード */
  let phone: { at: number, card: string | null, failed: boolean } | null = null

  const deliver = (lookupId: string | null) => {
    if (!lookupId || unmounted) return
    if (phone && !phone.failed && Date.now() - phone.at < PHONE_NFC_COMPANION_MS) phone.card = lookupId
    else onCard(lookupId)
  }

  async function onPhoneAnswer(args: string[]): Promise<void> {
    const answer = parsePhoneNfcAnswer(args)
    if (!answer || unmounted || !wanted()) return
    const mine = { at: Date.now(), card: null as string | null, failed: false }
    phone = mine
    const [person] = await verifyPhoneTenkoAnswers([answer], undefined, 'seat').catch(() => [])
    // 待つ間に、新しくかざした・受けなくなった・画面を閉じた
    if (phone !== mine || unmounted || !wanted()) return
    if (person) return onPhone(person.employee_id)
    mine.failed = true
    if (mine.card) onCard(mine.card)
    else onPhone(null)
  }

  watch(alarm.cardRead, read => deliver(read?.lookupId ?? null))
  watch(alarm.phoneRead, read => read && void onPhoneAnswer([...read.args]))
  const offHub = useUsbHub().nfc.onEvent((name, args) => {
    if (name === 'PHONE') void onPhoneAnswer(args)
    else deliver(cardEventLookupId(name, args))
  })
  usePhoneNfcValue(wanted, 'seat')
  onUnmounted(() => {
    unmounted = true
    offHub()
  })
}
