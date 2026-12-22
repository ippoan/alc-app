/**
 * 「携帯で点呼」の QR をアプリで読んだときの、この携帯の登録 (Refs ippoan/alc-app#1237)。
 * コードをサーバーに渡して鍵を受け取り、アプリの橋へ渡す。
 *
 * ★ コードは 1 回しか使えないので、登録できない携帯 (橋の無い古いアプリ・対応していない機種) ではサーバーに送らない。
 * ★ 鍵は橋へ渡すだけで、画面にもログにも残さない
 */
import { claimEmployeePhone } from '~/utils/api'
import { phoneTenkoBridge, readPhoneTenkoState, type PhoneTenkoResult } from '~/utils/phone-tenko'

/** `attention` = 登録は済んだが、まだ使えない (許可を断った・Bluetooth がオフ) */
export type PhoneRegisterResult = { state: 'working' | 'done' | 'attention' | 'failed', message: string }

/** 鍵を受け取れなかった理由 (サーバーの本文は空なので status で分ける) */
const CLAIM_FAILURE: Record<number, string> = {
  400: 'QR の中身が違います。管理者に QR を出し直してもらってください',
  404: 'この QR は使えません (期限が切れたか、もう使われています)。管理者に QR を出し直してもらってください',
  503: 'まだ準備中で登録できません。時間をおいて、もう一度 QR を読んでください',
}

export function usePhoneTenkoRegister() {
  const result = ref<PhoneRegisterResult | null>(null)
  let claiming = false

  async function register(code: string) {
    // 読み取りが続けて届いても、同じコードを 2 回送らない
    if (claiming) return
    const failed = (message: string) => { result.value = { state: 'failed', message } }
    const bridge = phoneTenkoBridge()
    if (!bridge) return failed('アプリを新しくしてから、もう一度 QR を読んでください')
    if (!code) return failed('QR の中身が違います。管理者に QR を出し直してもらってください')
    const before = readPhoneTenkoState(bridge)
    // 登録の無い携帯に理由が在る = この携帯では使えない
    if (!before.registered && before.message) return failed(before.message)

    claiming = true
    result.value = { state: 'working', message: '登録しています。「付近のデバイス」の許可を求められたら、許可を押してください' }
    try {
      const { tenant_id, phone_id, key } = await claimEmployeePhone(code, bridge.getDeviceModel?.() ?? '')
      // 結果は `phone-tenko-result` で届く
      bridge.setPhoneTenkoKey(tenant_id, phone_id, key)
    }
    catch (e) {
      const { status } = e as { status?: number }
      failed((status !== undefined && CLAIM_FAILURE[status])
        || '通信できませんでした。もう一度 QR を読んでください。それでもできないときは、管理者に QR を出し直してもらってください')
    }
    finally {
      claiming = false
    }
  }

  /** アプリからの返事 (`phone-tenko-result`)。登録を消したときの返事は、消す画面 (PhoneTenkoPhone) が受ける */
  function onResult(e: Event) {
    const { action, ok, message } = (e as CustomEvent<PhoneTenkoResult>).detail
    if (action !== 'register') return
    const bridge = phoneTenkoBridge()
    const registered = ok || (bridge !== null && readPhoneTenkoState(bridge).registered)
    result.value = {
      state: ok ? 'done' : registered ? 'attention' : 'failed',
      message: message || (registered ? 'この携帯を登録しました' : '登録できませんでした。管理者に QR を出し直してもらってください'),
    }
  }

  return { result: readonly(result), register, onResult, close: () => { result.value = null } }
}
