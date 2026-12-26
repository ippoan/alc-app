/**
 * かざした携帯 (社員アプリ) の答え (`EVT PHONE`) と、一緒に読めたカードを受けて、どちらか 1 つの合図にする
 * (Refs ippoan/alc-app#1250)。運行管理者席 (`useSeatCardRead`) と血圧測定台が使う。
 *
 * - `onPhone` には、答えをサーバーで検算して通った人の社員の id を渡す。通らない・確かめられないときは null
 * - 携帯は中の交通系 IC も一緒に読める (答えの直後に届く)。答えから {@link PHONE_NFC_COMPANION_MS} の間のカードは
 *   預かり、検算が通れば捨て、通らなければカードとして渡す
 * - 受ける間だけ、携帯に聞くときの値を機体へ渡す (`usePhoneNfcValue`)
 * - 呼んだ component の setup の中で使う。unmount の後は何も渡さない
 *
 * ★ 答え・カードの番号・社員の id はログに出さない
 */
import { verifyPhoneTenkoAnswers, type PhoneTenkoKey } from '~/utils/api'
import { parsePhoneNfcAnswer, PHONE_NFC_COMPANION_MS } from '~/utils/phone-nfc'

export interface PhoneTouchOptions {
  /** 値の取得と検算をどの端末の鍵で送るか */
  key: PhoneTenkoKey
  /** 携帯を受ける間だけ true */
  active: () => boolean
  onPhone: (employeeId: string | null) => void
  onCard: (lookupId: string) => void
}

export function usePhoneTouch({ key, active, onPhone, onCard }: PhoneTouchOptions) {
  const { enabled } = usePhoneNfcSetting()
  const wanted = () => enabled.value && active()
  let unmounted = false
  /** いちばん新しい携帯の答え。`card` = 一緒に読めた (かもしれない) カード */
  let phone: { at: number, card: string | null, failed: boolean } | null = null

  /** 読めたカード (社員の照会に送る id。カードの行でなければ null) */
  function card(lookupId: string | null): void {
    if (!lookupId || unmounted) return
    if (phone && !phone.failed && Date.now() - phone.at < PHONE_NFC_COMPANION_MS) phone.card = lookupId
    else onCard(lookupId)
  }

  /** `EVT PHONE` の引数 */
  async function answer(args: string[]): Promise<void> {
    const parsed = parsePhoneNfcAnswer(args)
    if (!parsed || unmounted || !wanted()) return
    const mine = { at: Date.now(), card: null as string | null, failed: false }
    phone = mine
    const [person] = await verifyPhoneTenkoAnswers([parsed], undefined, key).catch(() => [])
    // 待つ間に、新しくかざした・受けなくなった・画面を閉じた
    if (phone !== mine || unmounted || !wanted()) return
    if (person) return onPhone(person.employee_id)
    mine.failed = true
    if (mine.card) onCard(mine.card)
    else onPhone(null)
  }

  usePhoneNfcValue(wanted, key)
  onUnmounted(() => { unmounted = true })

  return { card, answer }
}
