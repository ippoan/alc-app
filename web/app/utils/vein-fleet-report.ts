/**
 * 全端末の指静脈の一覧へ、このブラウザの対応表を報告する (Refs ippoan/alc-app#436, #862)。
 *
 * recorder の `vein_list_request` の合図を受けた側が呼ぶ。キオスク (`VeinFleetHost`) はキオスクの鍵、
 * 運行管理者席 (`ManagerSeatRemoteHost`) は席の鍵 (`scope: 'manager-device'`) で送る。
 * 送るのは IndexedDB の対応表 (`module_ids`) とモジュールの登録人数だけ — 生体データ (記録の中身) は送らない。
 * 失敗は握りつぶして warn だけ出す (合図への応答で、画面には何も出さない)。
 */
import type { Ref } from 'vue'
import { reportVeinFleet } from '~/utils/api'
import { loadVeinModuleEntries } from '~/utils/vein-db'
import { kioskAppVersion } from '~/utils/kiosk-remote'

/** 報告に要る機体の口 (`useVeinSerial()` の一部) */
export interface VeinFleetReportPort {
  isConnected: Readonly<Ref<boolean>>
  syncInfo: () => Promise<{ users: number, max: number }>
}

export async function reportVeinFleetTable(
  port: VeinFleetReportPort,
  scope: 'default' | 'manager-device' = 'default',
): Promise<void> {
  try {
    const entries = await loadVeinModuleEntries()
    // 登録人数は読めた回だけ載せる (外れていても対応表は送る)
    const info = port.isConnected.value ? await port.syncInfo().catch(() => null) : null
    await reportVeinFleet({
      entries: entries.map(e => ({
        module_id: e.moduleId,
        employee_id: e.employeeId,
        approved: e.approved,
        version: e.updatedAt,
        ...(e.registeredDeviceId ? { registered_device_id: e.registeredDeviceId } : {}),
        ...(e.generation !== undefined ? { generation: e.generation } : {}),
        ...(e.native ? { native: true as const } : {}),
      })),
      ...(info ? { module_users: info.users, module_max: info.max } : {}),
      // 管理画面が古い画面へ命令を送らないように、画面の版も載せる (Refs ippoan/alc-app#813)
      app_version: kioskAppVersion(),
    }, scope)
  }
  catch (e) {
    console.warn('[vein-fleet] 対応表を報告できませんでした:', e)
  }
}
