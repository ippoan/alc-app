import { describe, it, expect } from 'vitest'
import { TENKO_CSV_HEADER_JA, toJapaneseCsvHeader } from '~/utils/tenko-csv-header'

/** 本番の点呼記録 CSV (GET /api/tenko/records/csv) の見出し行そのまま (54 列) */
const PROD_HEADER = 'record_id,employee_name,tenko_type,tenko_method,status,responsible_manager_name,started_at,completed_at,location,alcohol_result,alcohol_value,alcohol_has_face_photo,temperature,systolic,diastolic,pulse,instruction,instruction_confirmed_at,report_vehicle_road_status,report_driver_alternation,report_no_report,self_declaration_illness,self_declaration_fatigue,self_declaration_sleep,safety_judgment_status,safety_judgment_failed_items,manager_judgment,manager_judgment_reason,manager_judgment_by_name,daily_inspection_status,interrupted_at,resumed_at,resume_reason,recorded_at,record_hash,carins_cert_no,carins_vehicle_id,carins_expires_on,carins_matched_by,vehicle_number,vehicle_number_source,resumed_by_name,cancel_reason,alternative_measure,temperature_diff,systolic_diff,diastolic_diff,first_manager_judgment,first_manager_judgment_reason,first_manager_judgment_by_name,first_manager_judged_at,manager_judged_at,bp_measured_at,bp_source'

const JA_HEADER = [
  '記録ID', '乗務員', '点呼種別', '区分', '状態', '責任者 (運行管理者)', '開始日時', '完了日時', '実施場所', 'アルコール判定',
  'アルコール値 (mg/L)', '測定時の顔写真', '体温', '最高血圧', '最低血圧', '脈拍', '指示事項', '指示事項の確認日時',
  '運行の状況 (車両・道路)', '交替する運転者への通告', '報告なし', '自己申告 疾病', '自己申告 疲労', '自己申告 睡眠不足',
  '安全判定', '安全判定の不合格項目', '運行管理者の判定', '判定の理由', '判定した運行管理者', '日常点検', '中断日時', '再開日時',
  '再開の理由', '記録日時', '記録のハッシュ', '車検証番号', '車検証の車両ID', '車検証の有効期限', '車検証の照合方法', '車番',
  '車番の取得元', '再開を判断した運行管理者', '中止・取消の理由', '代わりの措置', '体温の平時との差', '最高血圧の平時との差',
  '最低血圧の平時との差', '最初の判定', '最初の判定の理由', '最初に判定した運行管理者', '最初の判定日時', '判定日時',
  '血圧の測定日時', '血圧の測り方',
].join(',')

describe('toJapaneseCsvHeader (Refs #676)', () => {
  it('★ 本番の見出し 54 個がすべて日本語に置き換わる', () => {
    expect(PROD_HEADER.split(',')).toHaveLength(54)
    expect(Object.keys(TENKO_CSV_HEADER_JA)).toEqual(PROD_HEADER.split(','))
    expect(toJapaneseCsvHeader(`${PROD_HEADER}\n`)).toBe(`${JA_HEADER}\n`)
  })

  it('表に無い列は英語のまま残す (Object の組み込み名も訳さない)', () => {
    expect(toJapaneseCsvHeader('record_id,new_column,constructor,toString')).toBe('記録ID,new_column,constructor,toString')
  })

  it('★ 先頭の BOM と \\r\\n を残し、2 行目以降は 1 文字も変えない (値に列名と同じ文字列があっても)', () => {
    const rows = 'record_id,status\r\nrecord_id,status\r\n"a,b",tenko_type\r\n'
    const csv = `\uFEFFrecord_id,tenko_type\r\n${rows}`
    expect(toJapaneseCsvHeader(csv)).toBe(`\uFEFF記録ID,点呼種別\r\n${rows}`)
  })

  it('\\n 区切り・BOM なし・改行なし (見出しだけ)・空文字', () => {
    expect(toJapaneseCsvHeader('status\npre_operation\n')).toBe('状態\npre_operation\n')
    expect(toJapaneseCsvHeader('status')).toBe('状態')
    expect(toJapaneseCsvHeader('\nstatus')).toBe('\nstatus')
    expect(toJapaneseCsvHeader('')).toBe('')
  })
})
