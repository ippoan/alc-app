/**
 * 社員アプリ (携帯をかざして点呼) への登録を、Chrome の Digital Credentials API で渡す (Refs ippoan/alc-app#1250)。
 *
 * PC の Chrome が QR を出し、携帯で読むと社員アプリが保存先に出る。**携帯が PC の近くにあることを Chrome が
 * Bluetooth で確かめる**ので、QR を撮って送っても離れた場所の携帯は登録できない。1 回限りのコードは画面に出さない。
 *
 * 形は OpenID4VCI の credential offer。コードは pre-authorized code として渡し、社員アプリが
 * `/api/employee-phones/claim` で鍵に替える (token・credential の口は持たない。受けるのは自社のアプリだけ)
 */
import { recordVeinLine } from '~/utils/vein-line-log'

const PROTOCOL = 'openid4vci-v1'
/**
 * 会社のサーバーの住所。社員アプリはここの `/.well-known/employee-phone.json` (`public/`) から残りの行き先を読む
 * (ippoan/AlcoholChecker の `phone/docs/protocol-v1.md`)
 */
const ISSUER = 'https://alc.ippoan.org'
const CONFIGURATION_ID = 'org.ippoan.employee-phone'
const PRE_AUTHORIZED = 'urn:ietf:params:oauth:grant-type:pre-authorized_code'

/** この Chrome で渡せるか (Chrome 155 以上) */
export function canIssuePhoneCredential(): boolean {
  const api = (globalThis as { DigitalCredential?: { userAgentAllowsProtocol?: (p: string) => boolean } }).DigitalCredential
  return api?.userAgentAllowsProtocol?.(PROTOCOL) === true
}

export function phoneCredentialOffer(code: string) {
  return {
    credential_issuer: ISSUER,
    credential_configuration_ids: [CONFIGURATION_ID],
    grants: { [PRE_AUTHORIZED]: { 'pre-authorized_code': code } },
  }
}

/**
 * 携帯へ渡す。携帯が登録を終えたと返せば true。押した操作の直後に呼ぶ (Chrome の決まり)。
 * **false は「登録されていない」ではない**: 携帯が登録を終えた後で、返事だけが届かないことがある
 */
export async function issuePhoneCredential(code: string, signal: AbortSignal): Promise<boolean> {
  try {
    const options = { signal, digital: { requests: [{ protocol: PROTOCOL, data: phoneCredentialOffer(code) }] } }
    const issued = await navigator.credentials.create(options as CredentialCreationOptions) as { data?: { has_origin?: unknown } } | null
    if (!issued) return false
    // このページの住所が携帯に届いたか (届くなら、アプリで発行元と突き合わせられる)。前のアプリは返さない
    recordVeinLine(`PC PHONE ISSUED origin=${issued.data?.has_origin ?? '-'}`)
    return true
  }
  catch (e) {
    // 中身 (コード) が混じりうるので、名前だけを端末のログに残す
    recordVeinLine(`PC PHONE ISSUE FAILED ${(e as Error).name}`)
    return false
  }
}
