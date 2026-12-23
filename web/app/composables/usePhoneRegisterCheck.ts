/**
 * 携帯の登録の直後に、その場で読み取り機にかざして確かめる (Refs ippoan/alc-app#1250)。
 *
 * - 社員アプリの答えをサーバーで検算し、登録した本人の携帯として読めるかを見る。**打刻は残さない**
 * - 一緒に読めた、台帳に無いカード (携帯の中の Suica) を、サーバーに**この 1 回で**覚えさせる。次からどの端末でも、
 *   それだけが読めた回に未登録のカードとして打刻しない。覚えるのは携帯の登録の行なので、登録を消せば普通のカードに戻る
 *
 * ★ カードの番号・値・署名は、画面にもログにも出さない
 */
import { lookupEmployeeByCard, verifyPhoneTenkoAnswers } from '~/utils/api'
import { evtArg } from '~/composables/useCoreS3Serial'
import { failureStatus } from '~/utils/employee-lookup-messages'
import {
  parsePhoneNfcAnswer, PHONE_NFC_COMPANION_MS, PHONE_NFC_FAILED_MESSAGE, PHONE_NFC_HOLD_MS, PHONE_NFC_MISMATCH_MESSAGE,
  type PhoneNfcAnswer,
} from '~/utils/phone-nfc'

/** 一緒に読めたカード: 無かった / 覚えて無視する / 本人の登録済みカード */
export type PhoneCheckResult = 'none' | 'ignored' | 'own'

const OFFLINE_MESSAGE = '確かめられませんでした。通信を確かめて、携帯をもう一度かざしてください'
const MANY_CARDS_MESSAGE = 'カードが 2 枚以上読めました。携帯だけをかざしてください'

export function usePhoneRegisterCheck(active: () => boolean, employeeId: () => string, onDone: (result: PhoneCheckResult) => void) {
  const checking = ref(false)
  const message = ref<string | null>(null)
  /** 読めたカード → 最後に読めた時刻 */
  const cards = new Map<string, number>()

  /** 確かめて結果を返す。やり直してもらうときは、その文言を投げずに返す */
  async function check(answer: PhoneNfcAnswer): Promise<{ result: PhoneCheckResult } | { retry: string }> {
    const at = Date.now()
    const [person] = await verifyPhoneTenkoAnswers([answer])
    if (!person) return { retry: PHONE_NFC_FAILED_MESSAGE }
    if (person.employee_id !== employeeId()) return { retry: '登録した人の携帯ではありません。登録した携帯をかざしてください' }
    // Suica は携帯の答えと前後して届く
    await new Promise(resolve => setTimeout(resolve, PHONE_NFC_COMPANION_MS))
    const unknown: string[] = []
    let own = false
    for (const [cardId, readAt] of [...cards]) {
      if (readAt < at - PHONE_NFC_HOLD_MS) continue
      try {
        if ((await lookupEmployeeByCard(cardId, 'default')).id !== person.employee_id) return { retry: PHONE_NFC_MISMATCH_MESSAGE }
        own = true
      }
      catch (e) {
        if (failureStatus(e) !== 404) throw e
        unknown.push(cardId)
      }
    }
    if (unknown.length > 1) return { retry: MANY_CARDS_MESSAGE }
    // 覚え済みでも、いま登録した携帯に結び直す (前の登録を消しても外れないように)
    if (unknown[0]) await verifyPhoneTenkoAnswers([answer], unknown[0])
    return { result: unknown[0] ? 'ignored' : own ? 'own' : 'none' }
  }

  async function onPhone(args: string[]) {
    const answer = parsePhoneNfcAnswer(args)
    if (!answer || checking.value) return
    checking.value = true
    message.value = null
    const outcome = await check(answer).catch(() => ({ retry: OFFLINE_MESSAGE }))
    checking.value = false
    cards.clear()
    // 待つ間に、確かめるのをやめた・画面を閉じた
    if (!active()) return
    if ('retry' in outcome) message.value = outcome.retry
    else onDone(outcome.result)
  }

  const off = useUsbHub().nfc.onEvent((name, args) => {
    if (!active()) return
    if (name === 'PHONE') return void onPhone(args)
    if (name !== 'TIMECARD' || evtArg(args, 'card_kind') === 'license') return
    const cardId = evtArg(args, 'card_id')
    if (cardId) cards.set(cardId, Date.now())
  })
  onScopeDispose(off)
  usePhoneNfcValue(active)

  return { checking, message }
}
