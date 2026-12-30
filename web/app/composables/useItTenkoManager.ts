import type { ApiEmployee, SeatManagerMethod } from '~/types'
import { MANAGER_DEVICE_AUTH_FAILED_MESSAGE, getEmployeeByCode, getEmployeeById, lookupEmployeeByCard, recordSeatManagerChange } from '~/utils/api'
import { PHONE_NFC_FAILED_MESSAGE } from '~/utils/phone-nfc'
import { failureText } from '~/utils/face-event-outbox'
import { employeeNotFoundByCode } from '~/utils/employee-lookup-messages'
import { rememberVerifiedManager } from '~/utils/last-gate-manager'

/**
 * IT点呼 の受け画面 (`TenkoItAdminView.vue`) 専用の「この席の運行管理者」(Refs ippoan/alc-app#387)。
 *
 * 運行管理者タブの入口・遠隔点呼モニターが共有する `useManagerAuth` とは**別の状態** —
 * あちらの ID は引き継がないし、ここからあちらへも書き込まない。ただし運行管理者の入口の「○○さんとして顔認証で入る」の控え
 * (`utils/last-gate-manager`) は、登録した人に変える (Refs ippoan/alc-app#1114)。**社員番号だけの登録では変えない** —
 * 番号を知っていれば誰でも、入口に別の人を出せてしまう。取り直し (`load`) と「変更」(`clear`) でも触らない。顔認証は社員番号のあとに確かめるときだけ (`ItTenkoManagerCodeEntry`)。
 *
 * 席 (ブラウザ) に覚えさせるのは**社員の id だけ** (名前・社員番号・カードの id は保存しない)。
 * 登録は「変更」(`clear`) を押すまで残り、名前と権限は `load` のたびにサーバから取り直す。
 *
 * 照会は `'manager-device'` の口 (運行管理者席の鍵) で送る — 受け画面はログインなしで開くので、
 * 管理者のトークンを当てにしない。
 *
 * 登録のたびに交代の記録 (`POST /api/tenko/seat-manager-changes`。管理画面の「運行管理者の交代の記録」と MCP で読む)
 * へ送る。送れなくても登録は止めない (記録は登録の副産物。席の画面にエラーを出さない)。
 * 保存済みの id の取り直し (`load`) は登録ではないので送らない。
 */
export const IT_TENKO_MANAGER_STORAGE_KEY = 'alc_it_tenko_manager_id'

export interface ItTenkoManager {
  id: string
  /** 取り直せなかったときは null (id は残す) */
  name: string | null
}

/** 登録の結果。失敗のときは画面にそのまま出せる文言を返す */
export type ItTenkoManagerRegisterResult = { ok: true } | { ok: false, message: string }

/** カードで引けなかったとき (未登録・退職)。**カードの id は文に入れない** */
export const IT_TENKO_CARD_NOT_REGISTERED_MESSAGE = 'このカードは登録されていません。社員番号で登録してください'
/** カードの照会がそのほかの理由で失敗したとき */
export const IT_TENKO_CARD_LOOKUP_FAILED_MESSAGE = 'カードを確認できませんでした。もう一度タッチしてください'

function readStored(): string | null {
  try {
    return localStorage.getItem(IT_TENKO_MANAGER_STORAGE_KEY) || null
  }
  catch {
    // private mode 等で localStorage が使えない環境では未登録扱い
    return null
  }
}

function writeStored(id: string) {
  try {
    localStorage.setItem(IT_TENKO_MANAGER_STORAGE_KEY, id)
  }
  catch {
    // 保存できなくても、画面を開いているあいだは登録を保つ
  }
}

/** 席に覚えさせた運行管理者の id を消す (端末登録リセットからも呼ぶ) */
export function clearStoredItTenkoManager() {
  try {
    localStorage.removeItem(IT_TENKO_MANAGER_STORAGE_KEY)
  }
  catch {
    // 消せない環境では保存もできていない
  }
}

/** IT点呼 の判定ができる (運行管理者・管理者) */
export function canJudge(emp: ApiEmployee): boolean {
  return emp.role.includes('manager') || emp.role.includes('admin')
}

/** 社員番号で引いた運行管理者。失敗のときは画面にそのまま出せる文言を返す */
export type ItTenkoManagerLookupResult = { ok: true, employee: ApiEmployee } | { ok: false, message: string }

/**
 * 社員番号で運行管理者を引く (席には覚えさせない)。権限が無ければ失敗で返す。
 * 社員番号だけの登録 (`registerByCode`) と、キーパッドの番号のあとに顔認証で確かめる登録 (`ItTenkoManagerCodeEntry`) が使う
 */
export async function findItTenkoManagerByCode(code: string): Promise<ItTenkoManagerLookupResult> {
  let emp: ApiEmployee
  try {
    emp = await getEmployeeByCode(code, 'manager-device')
  }
  catch (e) {
    // 席の鍵が取れなかったときは「見つかりません」にせず、その理由をそのまま返す
    if (e instanceof Error && e.message === MANAGER_DEVICE_AUTH_FAILED_MESSAGE) {
      return { ok: false, message: e.message }
    }
    return { ok: false, message: employeeNotFoundByCode(code) }
  }
  if (!canJudge(emp)) return { ok: false, message: noPermissionMessage(emp) }
  return { ok: true, employee: emp }
}

function noPermissionMessage(emp: ApiEmployee): string {
  return `${emp.name}さんには運行管理者の権限がありません`
}

export function useItTenkoManager() {
  // 利用者は受け画面 1 つなので、画面をまたいで共有しない
  const manager = ref<ItTenkoManager | null>(null)
  /** 保存された id の名前と権限を取り直している途中 */
  const loading = ref(false)
  // load() を待つあいだに登録・変更が来たら、待っていた古い load() の結果は捨てる
  let generation = 0

  /** 状態と保存を消す (未登録に戻す) */
  function clear() {
    generation += 1
    loading.value = false
    manager.value = null
    clearStoredItTenkoManager()
  }

  /** 保存された id が在れば、名前と権限を取り直す */
  async function load() {
    const id = readStored()
    if (!id) return
    const gen = ++generation
    // id は保存されたものをすぐ使えるようにする (名前は取れてから)
    manager.value = { id, name: null }
    loading.value = true
    try {
      const emp = await getEmployeeById(id, 'manager-device')
      if (gen !== generation) return
      if (!canJudge(emp)) {
        // 運行管理者の権限を失った
        clear()
        return
      }
      manager.value = { id: emp.id, name: emp.name }
    }
    catch (e) {
      if (gen !== generation) return
      // 社員が居なくなった (404) ときだけ消す。通信・席の鍵の失敗では id を残す
      if ((e as { status?: number } | null)?.status === 404) {
        clear()
        return
      }
    }
    loading.value = false
  }

  /** 引けた社員に運行管理者の権限があれば登録して席に覚えさせる (社員番号・カード・指静脈の共通の成功処理) */
  function accept(emp: ApiEmployee, method: SeatManagerMethod): ItTenkoManagerRegisterResult {
    if (!canJudge(emp)) {
      return { ok: false, message: noPermissionMessage(emp) }
    }
    generation += 1
    loading.value = false
    manager.value = { id: emp.id, name: emp.name }
    writeStored(emp.id)
    if (method !== 'code') rememberVerifiedManager(emp)
    // 交代の記録 (待たない・失敗は診断ログに残すだけ。口が時刻を受けず「今」で書くので、後から送り直さない)
    recordSeatManagerChange(emp.id, method).catch((e) => {
      console.warn(`[seat-confirm] 交代の記録を送れませんでした emp=${emp.id.slice(0, 8)} method=${method} ${failureText(e)}`)
    })
    return { ok: true }
  }

  /** 社員番号で運行管理者を登録し、席に覚えさせる */
  async function registerByCode(code: string): Promise<ItTenkoManagerRegisterResult> {
    const found = await findItTenkoManagerByCode(code)
    if (!found.ok) return found
    return accept(found.employee, 'code')
  }

  /**
   * 警告デバイスにタッチしたカード (社員証の IC カード / 運転免許証) で運行管理者を登録し、
   * 席に覚えさせる。`lookupId` は `useAlarmDevice().cardRead` の id (打刻はしない)。
   *
   * `stillWanted` は照会の応答が返った時点で聞く — false なら登録しない (待つあいだに点呼を
   * 開いた・新しいタッチが来た、を呼び手が判定する)。そのときの戻りは呼び手が捨てる
   */
  async function registerByCardId(
    lookupId: string,
    stillWanted: () => boolean = () => true,
  ): Promise<ItTenkoManagerRegisterResult> {
    let emp: ApiEmployee
    try {
      emp = await lookupEmployeeByCard(lookupId, 'manager-device')
    }
    catch (e) {
      // 席の鍵が取れなかったときは、その理由をそのまま返す
      if (e instanceof Error && e.message === MANAGER_DEVICE_AUTH_FAILED_MESSAGE) {
        return { ok: false, message: e.message }
      }
      const notFound = (e as { status?: number } | null)?.status === 404
      return {
        ok: false,
        message: notFound ? IT_TENKO_CARD_NOT_REGISTERED_MESSAGE : IT_TENKO_CARD_LOOKUP_FAILED_MESSAGE,
      }
    }
    if (!stillWanted()) return { ok: false, message: IT_TENKO_CARD_LOOKUP_FAILED_MESSAGE }
    return accept(emp, 'card')
  }

  /**
   * 席でかざした携帯 (社員アプリ) の人で運行管理者を登録し、席に覚えさせる (Refs ippoan/alc-app#1250)。
   * `employeeId` はサーバーの検算が通った人 (`useSeatCardRead`)。交代の記録の方法はカードと同じにする。
   * `stillWanted` は {@link registerByCardId} と同じ
   */
  async function registerByPhone(
    employeeId: string,
    stillWanted: () => boolean = () => true,
  ): Promise<ItTenkoManagerRegisterResult> {
    const emp = await getEmployeeById(employeeId, 'manager-device').catch(() => null)
    if (!emp || !stillWanted()) return { ok: false, message: PHONE_NFC_FAILED_MESSAGE }
    return accept(emp, 'card')
  }

  /**
   * すでに特定できた社員 (指静脈で当たった人・社員番号のあと顔認証で確かめた人) を運行管理者として登録し、
   * 席に覚えさせる。照会は済んでいるので権限の確認と保存 (`accept`) だけ — 社員番号・カードと同じ成功処理
   */
  function registerByEmployee(emp: ApiEmployee, method: 'vein' | 'face' = 'vein'): ItTenkoManagerRegisterResult {
    return accept(emp, method)
  }

  return {
    /** この席の運行管理者。未登録は null */
    manager: readonly(manager),
    loading: readonly(loading),
    load,
    registerByCode,
    registerByCardId,
    registerByPhone,
    registerByEmployee,
    clear,
  }
}
