/**
 * 点呼記録 CSV (`GET /api/tenko/records/csv`) の見出しを日本語にする (Refs #676)。
 *
 * これは**表示用の見出し**だけを置き換える。値 (`pre_operation` 等) は変えない。
 * サーバーに列が増えたらこの表に足す (表に無い列は英語のまま出る)。
 */
export const TENKO_CSV_HEADER_JA: Readonly<Record<string, string>> = Object.freeze({
  record_id: '記録ID',
  employee_name: '乗務員',
  tenko_type: '点呼種別',
  tenko_method: '区分',
  status: '状態',
  responsible_manager_name: '責任者 (運行管理者)',
  started_at: '開始日時',
  completed_at: '完了日時',
  location: '実施場所',
  alcohol_result: 'アルコール判定',
  alcohol_value: 'アルコール値 (mg/L)',
  alcohol_has_face_photo: '測定時の顔写真',
  temperature: '体温',
  systolic: '最高血圧',
  diastolic: '最低血圧',
  pulse: '脈拍',
  instruction: '指示事項',
  instruction_confirmed_at: '指示事項の確認日時',
  report_vehicle_road_status: '運行の状況 (車両・道路)',
  report_driver_alternation: '交替する運転者への通告',
  report_no_report: '報告なし',
  self_declaration_illness: '自己申告 疾病',
  self_declaration_fatigue: '自己申告 疲労',
  self_declaration_sleep: '自己申告 睡眠不足',
  safety_judgment_status: '安全判定',
  safety_judgment_failed_items: '安全判定の不合格項目',
  manager_judgment: '運行管理者の判定',
  manager_judgment_reason: '判定の理由',
  manager_judgment_by_name: '判定した運行管理者',
  daily_inspection_status: '日常点検',
  interrupted_at: '中断日時',
  resumed_at: '再開日時',
  resume_reason: '再開の理由',
  recorded_at: '記録日時',
  record_hash: '記録のハッシュ',
  carins_cert_no: '車検証番号',
  carins_vehicle_id: '車検証の車両ID',
  carins_expires_on: '車検証の有効期限',
  carins_matched_by: '車検証の照合方法',
  vehicle_number: '車番',
  vehicle_number_source: '車番の取得元',
  resumed_by_name: '再開を判断した運行管理者',
  cancel_reason: '中止・取消の理由',
  alternative_measure: '代わりの措置',
  temperature_diff: '体温の平時との差',
  systolic_diff: '最高血圧の平時との差',
  diastolic_diff: '最低血圧の平時との差',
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
