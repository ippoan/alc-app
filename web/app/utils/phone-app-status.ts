import type { ApiEmployeePhone } from '~/utils/api'

/** 社員アプリの状態のうち、オフのもの (本人に直してもらうこと)。無い機種・要らない Android の分 (null) は数えない */
export function phoneOffItems(status: NonNullable<ApiEmployeePhone['status']>): string[] {
  return [
    status.can_control ? null : 'ユーザー補助がオフ (サポートで操作できません)',
    status.nfc === false ? 'NFC がオフ' : null,
    status.nearby === false ? '「付近のデバイス」の許可なし' : null,
    status.notifications ? null : '通知がオフ',
  ].filter(item => item !== null)
}
