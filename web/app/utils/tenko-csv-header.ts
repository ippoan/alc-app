/**
 * 点呼記録 CSV (`GET /api/tenko/records/csv`) の見出しを日本語にする (Refs #676)。
 *
 * これは**表示用の見出し**だけを置き換える。値 (`pre_operation` 等) は変えない。
 * 括弧は自動点呼の告示の記録事項の項目 (業務前 要件20・23 / 業務後 要件11・14)。
 * サーバーに列が増えたらこの表に足す (表に無い列は英語のまま出る)。
 */
export const TENKO_CSV_HEADER_JA: Readonly<Record<string, string>> = Object.freeze({
  record_id: '記録ID',
  employee_name: '乗務員 (業務前 要件20・23 のロ / 業務後 要件11・14 のロ)',
  tenko_type: '点呼種別',
  tenko_method: '区分 (業務前 要件20・23 のホ / 業務後 要件11・14 のホ)',
  status: '状態',
  responsible_manager_name: '責任者 (運行管理者) (業務前 要件20・23 のイ / 業務後 要件11・14 のイ)',
  started_at: '開始日時 (業務前 要件20・23 のニ / 業務後 要件11・14 のニ)',
  completed_at: '完了日時 (業務前 要件20・23 のニ / 業務後 要件11・14 のニ)',
  location: '実施場所 (業務前 要件20・23 のリ / 業務後 要件11・14 のル)',
  alcohol_result: 'アルコール判定 (業務前 要件20・23 のヘ / 業務後 要件11・14 のヘ)',
  alcohol_value: 'アルコール値 (mg/L) (業務前 要件20・23 のヘ / 業務後 要件11・14 のヘ)',
  alcohol_has_face_photo: '測定時の顔写真 (業務前 要件20・23 のト / 業務後 要件11・14 のト)',
  temperature: '体温 (業務前 要件20・23 のヌ)',
  systolic: '最高血圧 (業務前 要件20・23 のヌ)',
  diastolic: '最低血圧 (業務前 要件20・23 のヌ)',
  pulse: '脈拍',
  instruction: '指示事項 (業務前 要件20・23 のカ)',
  instruction_confirmed_at: '指示事項の確認日時 (業務前 要件20・23 のカ)',
  report_vehicle_road_status: '運行の状況 (車両・道路) (業務後 要件11・14 のリ)',
  report_driver_alternation: '交替する運転者への通告 (業務後 要件11・14 のヌ)',
  report_no_report: '運行後報告 特記事項なし (業務後 要件11・14 のリ・ヌ)',
  self_declaration_illness: '自己申告 疾病 (業務前 要件20・23 のル)',
  self_declaration_fatigue: '自己申告 疲労 (業務前 要件20・23 のル)',
  self_declaration_sleep: '自己申告 睡眠不足 (業務前 要件20・23 のル)',
  safety_judgment_status: '安全判定 (業務前 要件20・23 のヨ)',
  safety_judgment_failed_items: '安全判定の不合格項目 (業務前 要件20・23 のヨ)',
  manager_judgment: '運行管理者の判定',
  manager_judgment_reason: '判定の理由 (業務前 要件20・23 のタ)',
  manager_judgment_by_name: '判定した運行管理者',
  daily_inspection_status: '日常点検 (業務前 要件20・23 のヲ)',
  interrupted_at: '中断日時 (業務前 要件20・23 のヨ)',
  resumed_at: '再開日時 (業務前 要件20・23 のヨ)',
  resume_reason: '再開の理由 (業務前 要件20・23 のヨ)',
  recorded_at: '記録日時',
  record_hash: '記録のハッシュ',
  carins_cert_no: '車検証番号',
  carins_vehicle_id: '車検証の車両ID',
  carins_expires_on: '車検証の有効期限',
  carins_matched_by: '車検証の照合方法',
  vehicle_number: '車番 (業務前 要件20・23 のハ / 業務後 要件11・14 のハ)',
  vehicle_number_source: '車番の取得元 (業務前 要件20・23 のハ / 業務後 要件11・14 のハ)',
  resumed_by_name: '再開を判断した運行管理者 (業務前 要件20・23 のヨ)',
  cancel_reason: '中止・取消の理由 (業務前 要件20・23 のタ)',
  alternative_measure: '代わりの措置 (業務前 要件20・23 のタ)',
  temperature_diff: '体温の平時との差 (業務前 要件20・23 のヌ)',
  systolic_diff: '最高血圧の平時との差 (業務前 要件20・23 のヌ)',
  diastolic_diff: '最低血圧の平時との差 (業務前 要件20・23 のヌ)',
  first_manager_judgment: '最初の判定',
  first_manager_judgment_reason: '最初の判定の理由',
  first_manager_judgment_by_name: '最初に判定した運行管理者',
  first_manager_judged_at: '最初の判定日時',
  manager_judged_at: '判定日時',
  bp_measured_at: '血圧の測定日時',
  bp_source: '血圧の測り方',
})

const BOM = '﻿'

/**
 * CSV の 1 行目 (見出し) だけを日本語にして返す。表に無い名前はそのまま残す。
 * 先頭の BOM と改行コード (`\r\n` / `\n`) は元のまま、2 行目以降は 1 文字も変えない。
 */
export function toJapaneseCsvHeader(csv: string): string {
  const bom = csv.startsWith(BOM) ? BOM : ''
  const body = csv.slice(bom.length)
  const nl = body.indexOf('\n')
  const end = nl < 0 ? body.length : (body[nl - 1] === '\r' ? nl - 1 : nl)
  const header = body.slice(0, end)
    .split(',')
    .map(name => (Object.hasOwn(TENKO_CSV_HEADER_JA, name) ? TENKO_CSV_HEADER_JA[name]! : name))
    .join(',')
  return bom + header + body.slice(end)
}
