/**
 * 点呼の「画面確認」(開発用の端末のハンバーガーから開く) で使う見本の値。
 *
 * 画面確認は**実際の点呼を作らない** — サーバーにも機器にも触れず、段の画面だけを順に見せる。
 * ここの値は画面に出すためだけのもので、どこにも送らない。
 */
import type { CarryingItem, TenkoSchedule, TenkoSession, TenkoSessionStatus, TenkoType } from '~/types'

export const PREVIEW_EMPLOYEE_ID = 'preview-employee'
export const PREVIEW_EMPLOYEE_NAME = '見本 太郎'
const PREVIEW_AT = '2026-01-01T08:00:00+09:00'

/** 見本の点呼予定 (指示事項・責任者の欄を画面に出すため) */
export function previewSchedule(tenkoType: TenkoType): TenkoSchedule {
  return {
    id: 'preview-schedule',
    tenant_id: 'preview',
    employee_id: PREVIEW_EMPLOYEE_ID,
    tenko_type: tenkoType,
    responsible_manager_name: '見本 運行管理者',
    scheduled_at: PREVIEW_AT,
    instruction: '安全運転でお願いします (見本の指示事項)',
    vehicle_number: null,
    consumed: false,
    consumed_by_session_id: null,
    overdue_notified_at: null,
    created_at: PREVIEW_AT,
    updated_at: PREVIEW_AT,
  }
}

/** 見本の携行品 */
export function previewCarryingItems(): CarryingItem[] {
  return ['運転免許証', '点検ハンマー'].map((item_name, i) => ({
    id: `preview-item-${i}`,
    tenant_id: 'preview',
    item_name,
    is_required: true,
    sort_order: i,
    created_at: PREVIEW_AT,
    vehicle_conditions: [],
  }))
}

/** 見本の点呼セッション (完了・中断の画面が読む欄を埋める) */
export function previewSession(tenkoType: TenkoType, status: TenkoSessionStatus, remote: boolean): TenkoSession {
  return {
    id: 'preview-session',
    tenant_id: 'preview',
    employee_id: PREVIEW_EMPLOYEE_ID,
    schedule_id: remote ? null : 'preview-schedule',
    tenko_type: tenkoType,
    status,
    identity_verified_at: PREVIEW_AT,
    identity_face_photo_url: null,
    measurement_id: null,
    alcohol_result: 'pass',
    alcohol_value: 0,
    alcohol_tested_at: PREVIEW_AT,
    alcohol_face_photo_url: null,
    temperature: tenkoType === 'pre_operation' ? 36.5 : null,
    systolic: tenkoType === 'pre_operation' ? 120 : null,
    diastolic: tenkoType === 'pre_operation' ? 80 : null,
    pulse: tenkoType === 'pre_operation' ? 70 : null,
    medical_measured_at: tenkoType === 'pre_operation' ? PREVIEW_AT : null,
    medical_manual_input: null,
    instruction_confirmed_at: PREVIEW_AT,
    report_vehicle_road_status: null,
    report_driver_alternation: null,
    report_no_report: null,
    report_submitted_at: null,
    location: null,
    responsible_manager_name: '見本 運行管理者',
    cancel_reason: status === 'cancelled' ? 'アルコールを検知しました (見本)' : null,
    interrupted_at: null,
    resumed_at: null,
    resume_reason: null,
    resumed_by_user_id: null,
    self_declaration: null,
    safety_judgment: null,
    daily_inspection: null,
    carrying_items_checked: null,
    started_at: PREVIEW_AT,
    completed_at: status === 'completed' ? PREVIEW_AT : null,
    created_at: PREVIEW_AT,
    updated_at: PREVIEW_AT,
    manager_judgment: null,
    manager_judgment_reason: null,
    manager_judgment_by: null,
    carins_cert_no: null,
    carins_vehicle_id: null,
    carins_expires_on: null,
    carins_matched_by: null,
    tenko_method: remote ? '遠隔点呼' : '自動点呼',
  }
}
