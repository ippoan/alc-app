import { createVeinRecordTrim, getVeinTrimCandidates, listVeinRecordTrims, revertVeinRecordTrim } from '~/utils/api'
import { autoSelectBooks, bookLabel, needsReenroll } from '~/utils/vein-trim-view'
import { sameVeinDevice } from '~/utils/vein-device-label'

/**
 * 「抜く」を全部の端末に効かせる (Refs ippoan/alc-app#745)。端末ごとに配っている記録が違う (端末ごとの記録・混ぜた記録) ので、
 * 本の番号は他の端末へ写さず、端末ごとに候補 (`GET /api/vein/record-trims/candidates`、partner_id なし) を取って、その端末の記録の
 * 判定で抜く本を選び直す。
 * - 手で選んだ本 (`manual`) は選んだ端末にはその番号、他の端末にはその端末の記録の判定 (合わない本の悪い順に最大 2 本)
 * - 合わない本が 3 本以上 (登録し直し)・0 本・記録が無い・既に抜いている端末は飛ばす
 */

export interface TrimDevice {
  id: string
  label: string
}

export interface DevicePlan {
  deviceId: string
  label: string
  pick?: 'own'
  /** 抜く本 (その端末の記録の `index`)。飛ばすときは空 */
  books: number[]
  /** 飛ばす理由 (飛ばさないなら null) */
  skip: string | null
  error?: string
  done?: boolean
}

function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

/** 1 人の、全端末ぶんの抜く計画を作る (端末ごとに候補を取る) */
export async function planTrimAll(
  employeeId: string,
  devices: TrimDevice[],
  opts: { manual?: { deviceId: string, books: number[] }, pickOf?: (deviceId: string) => 'own' | undefined } = {},
): Promise<DevicePlan[]> {
  const list: TrimDevice[] = []
  for (const d of devices) if (!list.some(x => sameVeinDevice(x.id, d.id))) list.push(d)
  const manual = opts.manual
  if (manual && manual.books.length > 0 && !list.some(x => sameVeinDevice(x.id, manual.deviceId))) list.unshift({ id: manual.deviceId, label: manual.deviceId })
  const plans: DevicePlan[] = []
  for (const d of list) {
    const pick = opts.pickOf?.(d.id)
    const plan: DevicePlan = { deviceId: d.id, label: d.label, ...(pick ? { pick } : {}), books: [], skip: null }
    plans.push(plan)
    try {
      const c = await getVeinTrimCandidates(employeeId, d.id, undefined, pick)
      if (!c) {
        plan.skip = '記録がありません'
      }
      else if (c.active_trim) {
        plan.skip = '抜き済み'
      }
      else if (manual && manual.books.length > 0 && sameVeinDevice(manual.deviceId, d.id)) {
        plan.books = [...manual.books].sort((a, b) => a - b)
      }
      else if (needsReenroll(c.templates)) {
        plan.skip = '登録し直し'
      }
      else {
        plan.books = autoSelectBooks(c.templates).sort((a, b) => a - b)
        if (plan.books.length === 0) plan.skip = '合わない本なし'
      }
    }
    catch (e) {
      plan.skip = `候補を読み込めませんでした: ${messageOf(e)}`
    }
  }
  return plans
}

/** 実際に抜く計画の数 (端末の数) */
export function actionCount(plans: DevicePlan[]): number {
  return plans.filter(p => !p.skip && p.books.length > 0).length
}

/** 1 つの計画の文面 (確認に出す) */
export function planText(p: DevicePlan): string {
  return p.skip ? `${p.label}: 飛ばす (${p.skip})` : `${p.label}: ${p.books.map(bookLabel).join(', ')}`
}

/** 計画どおりに端末ごとに順に抜く。失敗は端末ごとに `error` へ入れて続ける。成功した端末の数を返す */
export async function executeTrimPlans(employeeId: string, plans: DevicePlan[]): Promise<number> {
  let ok = 0
  for (const p of plans) {
    if (p.skip || p.books.length === 0) continue
    try {
      await createVeinRecordTrim(employeeId, p.deviceId, p.books, p.pick)
      p.done = true
      ok++
    }
    catch (e) {
      p.error = `抜けませんでした: ${messageOf(e)}`
    }
  }
  return ok
}

/** その人の全端末の抜いた印を 1 回で戻す。戻した数を返す (失敗は最初の 1 件を投げる前に全部試す) */
export async function revertAllTrims(employeeId: string): Promise<number> {
  const mine = (await listVeinRecordTrims()).filter(t => t.employee_id === employeeId)
  let first: unknown = null
  let n = 0
  for (const t of mine) {
    try {
      await revertVeinRecordTrim(t.id)
      n++
    }
    catch (e) {
      first ??= e
    }
  }
  if (first) throw first
  return n
}
