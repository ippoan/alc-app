/**
 * 点呼簿の「動態を取り直す」(Refs ippoan/alc-app#1214): 1 台の、その日の動態を取り直させ、終わるまで待つ。
 *
 * 動態は 10 分おきにしか取らないので、始業・終業の点が抜けることがある。押した後、15 秒ごとに進み具合を読み、
 * 頼んだ会社が全部「その日・その車番で、押した後に頼まれて、その後に終わった」になったら終わり。10 分で打ち切る。
 * 待ち方は「運行を取り込む」(`operations-import.ts`) と同じ関数。
 */
import type { VehicleLogBackfillCompStatus } from '~/types'
import { getVehicleLogBackfillStatus, startVehicleLogBackfill } from '~/utils/api'
import { finishedAfter, pollRelayJob } from '~/utils/operations-import'

export const VEHICLE_LOG_BACKFILL_POLL_MS = 15_000
export const VEHICLE_LOG_BACKFILL_TIMEOUT_MS = 10 * 60_000

/**
 * 頼んだ会社 (`queued`) が全部、日 `readDate`・車番 `vehicleNo` で、押した時刻 `pressedAt` の後に頼まれ、その後に終わったか (pure)。
 * 終わっていればその会社の状態を、まだなら null を返す
 */
export function finishedBackfill(
  results: VehicleLogBackfillCompStatus[],
  queued: string[],
  readDate: string,
  vehicleNo: string,
  pressedAt: number,
): VehicleLogBackfillCompStatus[] | null {
  const mine = queued.map(id => results.find(r => r.comp_id === id))
  return mine.every(r => finishedAfter(r, readDate, pressedAt) && r!.vehicle_no === vehicleNo) ? mine as VehicleLogBackfillCompStatus[] : null
}

export interface VehicleLogBackfillNote {
  text: string
  tone: 'ok' | 'warn' | 'error'
  /** 取り直せた車の CD (動態を読み直す車)。取り直せなければ null */
  vehicleCd: string | null
}

const AMBIGUOUS = 'vehicle_ambiguous'

/**
 * 終わった会社の状態から、出す 1 行を決める (pure)。車が見つからない会社 (`vehicle_not_found`) は見ず、
 * 全部の会社で見つからなければ「見つかりません」。
 */
export function backfillNote(list: VehicleLogBackfillCompStatus[], vehicleNo: string): VehicleLogBackfillNote {
  const rest = list.filter(r => r.error !== 'vehicle_not_found')
  if (!rest.length) return { text: 'この車番の車が見つかりません', tone: 'warn', vehicleCd: null }
  const text = rest.map((r) => {
    if (!r.error) return `${r.vehicle_name || r.vehicle_cd || vehicleNo} の動態を ${r.points ?? 0} 点 取り直しました`
    if (r.error.startsWith(AMBIGUOUS)) {
      const candidates = r.error.slice(AMBIGUOUS.length).replace(/^:\s*/, '').trim()
      return `この車番の車が 2 台以上あるので取り直せませんでした${candidates ? ` (${candidates})` : ''}`
    }
    return `動態を取り直せませんでした: ${r.error}`
  }).join('。')
  const ok = rest.filter(r => !r.error)
  return {
    text,
    tone: ok.length === rest.length ? 'ok' : ok.length ? 'warn' : 'error',
    vehicleCd: ok.find(r => r.vehicle_cd)?.vehicle_cd ?? null,
  }
}

/** 取り直しを頼めなかった・進み具合を読めなかったときに出す 1 行 */
export function backfillErrorMessage(e: unknown): string {
  switch ((e as { status?: number })?.status) {
    case 400: return '取り直せない日付か車番です'
    case 401:
    case 403: return '動態を取り直せるのは運行管理者か管理者だけです。ログインし直してください'
    case 404: return 'この会社はデジタコの動態を取り直す設定がありません'
    default: return `動態を取り直せませんでした: ${(e as Error)?.message ?? e}`
  }
}

export class VehicleLogBackfillTimeout extends Error {
  constructor() {
    super('10 分たっても取り直しが終わりませんでした。しばらくしてから「照合」で読み直してください')
  }
}

/**
 * 車番 `vehicleNo` の車の、日 `readDate` の動態を取り直させ、終わるまで待って会社ごとの状態を返す。
 * `stopped()` が true になったら (画面を離れた) 待つのをやめて null。頼めない・読めないときは投げる (理由は {@link backfillErrorMessage})
 */
export async function backfillVehicleLog(readDate: string, vehicleNo: string, stopped: () => boolean): Promise<VehicleLogBackfillCompStatus[] | null> {
  const pressedAt = Date.now()
  const { queued } = await startVehicleLogBackfill(readDate, vehicleNo)
  if (!queued.length) return []
  return pollRelayJob(
    async () => finishedBackfill((await getVehicleLogBackfillStatus()).results, queued, readDate, vehicleNo, pressedAt),
    stopped,
    { pollMs: VEHICLE_LOG_BACKFILL_POLL_MS, timeoutMs: VEHICLE_LOG_BACKFILL_TIMEOUT_MS, timeout: () => new VehicleLogBackfillTimeout() },
  )
}
