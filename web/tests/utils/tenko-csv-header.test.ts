import { describe, it, expect } from 'vitest'
import { TENKO_CSV_HEADER_JA, toJapaneseCsvHeader } from '~/utils/tenko-csv-header'

/** 本番の点呼記録 CSV (GET /api/tenko/records/csv) の見出し行そのまま (54 列) */
const PROD_HEADER = 'record_id,employee_name,tenko_type,tenko_method,status,responsible_manager_name,started_at,completed_at,location,alcohol_result,alcohol_value,alcohol_has_face_photo,temperature,systolic,diastolic,pulse,instruction,instruction_confirmed_at,report_vehicle_road_status,report_driver_alternation,report_no_report,self_declaration_illness,self_declaration_fatigue,self_declaration_sleep,safety_judgment_status,safety_judgment_failed_items,manager_judgment,manager_judgment_reason,manager_judgment_by_name,daily_inspection_status,interrupted_at,resumed_at,resume_reason,recorded_at,record_hash,carins_cert_no,carins_vehicle_id,carins_expires_on,carins_matched_by,vehicle_number,vehicle_number_source,resumed_by_name,cancel_reason,alternative_measure,temperature_diff,systolic_diff,diastolic_diff,first_manager_judgment,first_manager_judgment_reason,first_manager_judgment_by_name,first_manager_judged_at,manager_judged_at,bp_measured_at,bp_source'


describe('toJapaneseCsvHeader (Refs #676)', () => {
  it('★ 本番の見出し 54 個がすべて日本語に置き換わる', () => {
    expect(PROD_HEADER.split(',')).toHaveLength(54)
    expect(Object.keys(TENKO_CSV_HEADER_JA)).toEqual(PROD_HEADER.split(','))
    const ja = toJapaneseCsvHeader(`${PROD_HEADER}\n`)
    expect(ja).toBe(`${PROD_HEADER.split(',').map(n => TENKO_CSV_HEADER_JA[n]).join(',')}\n`)
    // 英語の列名は 1 つも残らない
    for (const name of PROD_HEADER.split(',')) expect(ja.split(',')).not.toContain(name)
  })

  it('★ 告示の記録事項の項目を括弧で付ける (業務前 要件20・23 / 業務後 要件11・14)。項目の無い列は括弧なし', () => {
    expect(toJapaneseCsvHeader('instruction,employee_name,report_no_report,record_id,status,recorded_at'))
      .toBe('指示事項 (業務前 要件20・23 のカ),乗務員 (業務前 要件20・23 のロ / 業務後 要件11・14 のロ),運行後報告 特記事項なし (業務後 要件11・14 のリ・ヌ),記録ID,状態,記録日時')
    const labeled = Object.values(TENKO_CSV_HEADER_JA).filter(v => / \(業務[前後] 要件/.test(v))
    expect(labeled).toHaveLength(35)
    // 見出しに「,」「"」が入ると CSV の列がずれる
    for (const v of Object.values(TENKO_CSV_HEADER_JA)) expect(v).not.toMatch(/[,"\r\n]/)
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
