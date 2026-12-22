import { vi } from 'vitest'
import type { PhoneAnswer } from '~/utils/phone-tenko'

/** 携帯の答え (1 秒ぶん)。mac の 1 字目 = 携帯 */
export const phoneAnswer = (mac: string, rssi: number, extra: Partial<PhoneAnswer> = {}): PhoneAnswer =>
  ({ value: 'v', prev_value: null, status: 0x80 | 77, nonce: 'n', mac, count: 1, rssi, last_ms: Date.now(), ...extra })

/** mac の 1 字目が持ち主。大文字は同じ人の 2 台目 */
export const phoneOwner = (mac: string) =>
  ({ employee_id: `id-${mac[0]!.toLowerCase()}`, name: `${mac[0]!.toLowerCase()}さん`, nfc_id: null, handle: `h-${mac[0]}` })

/** 偽の時計を進める (待っている返事も流す) */
export const passTime = (ms: number) => vi.advanceTimersByTimeAsync(ms)
