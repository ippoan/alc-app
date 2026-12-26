/**
 * CoreS3 から体温が届いてから自動で次のステップへ進むまでの待ち時間 (ms)。
 * 値を確認できる程度に見せてから進む (Refs ippoan/alc-app#238)。
 */
export const MEDICAL_AUTO_NEXT_DELAY_MS = 1500

/**
 * 体温の段で、体温が届かないまま「届いていません」の案内を出すまでの時間 (ms)。
 * 体温計がエラー (冷えている等) のときは BLE に何も来ないことがあり、機体からは「何も無い」としか
 * 分からないので、時間で案内する
 */
export const TEMPERATURE_MISSING_NOTICE_MS = 20_000
