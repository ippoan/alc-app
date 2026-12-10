<script setup lang="ts">
/**
 * 運行管理者席の、開発用の遠隔操作の受け答え (Refs ippoan/alc-app-s3#352)。キオスクの VeinFleetHost と同じ形。
 *
 * 運行管理者・IT点呼・点呼受付の役割のときに置く (認証ゲートの外。ログイン前でも受ける)。席の鍵が無い端末
 * (キオスクで IT点呼を開いた等) では鍵が取れず購読を張らないだけで、画面には何も出ない。Vein Base が最初に
 * つながった時点で、席の鍵 (`manager-device`) で購読を 1 回だけ張る。recorder は席の購読に
 * 遠隔操作の命令と、**指静脈端末を 1 台指定したシリアル OTA の合図**と、**対応表の合図**
 * (`vein_list_request`) だけを配る (打刻・一斉配信のシリアル OTA・対応表の更新の合図は来ない)。
 *
 * **対応表の合図には席の鍵で答える** (Refs ippoan/alc-app#862)。管理者の「指静脈の機体」一覧に席の
 * Vein Base も出し、枠の覚えを画面から確かめる・消せるようにする (`utils/vein-fleet-report`。キオスクと同じ中身)。遠隔操作を実行するのは端末設定で「開発用の遠隔操作を受ける」を
 * オンにした PC だけ (`utils/kiosk-remote`)。描くものは無い。
 *
 * **管理者の一覧「端末のファーム」からの 1 台指定の更新もここで受ける** (Refs ippoan/alc-app-s3#352)。
 * 合図の `device_id` が自分 (席の鍵の token の id。版の報告 `useVeinFirmwareReport` と同じ決め方) と
 * 一致したときだけ預かり、席の画面が機体を使っていない (照合・登録の途中でない) ときに走らせる。
 */
import { reportKioskCommandResult } from '~/utils/api'
import { reportVeinFleetTable } from '~/utils/vein-fleet-report'
import { kioskDeviceIdFromJwt, respondToKioskCommand, VEIN_FIRMWARE_TARGET } from '~/utils/kiosk-remote'

const veinSerial = useVeinSerial()
const managerToken = useManagerDeviceToken()
/** 遠隔操作の `firmware_update` で使う (画面の更新と同じ手順・同じ「更新中」の印) */
const serialOta = useSerialOta()
/** 管理者の「画面を更新」(`page_update`) の入口 (`~/plugins/app-update.client` の gate。命令は Nuxt の外で届くので setup で取る) */
const { $appUpdate } = useNuxtApp()
const { isDeviceBusy } = useKioskScreen()

/** 1 台指定の更新の合図。自分宛てなら預け、機体が空いていれば走らせる */
async function onSerialOta(target: string, deviceId?: string): Promise<void> {
  // 席に届くのは device_id 付きの指静脈端末の合図だけ (recorder)。念のため両方を見直す
  if (target !== VEIN_FIRMWARE_TARGET || deviceId === undefined) return
  const own = kioskDeviceIdFromJwt(await managerToken.getManagerJwt().catch(() => null))
  if (own !== deviceId) return
  serialOta.enqueue(target, { isBusy: () => isDeviceBusy.value })
  if (!isDeviceBusy.value) void serialOta.runQueued()
}
watch(isDeviceBusy, (busy) => {
  if (!busy) void serialOta.runQueued()
})

const seatWatch = useTimecardWatch({
  getToken: () => managerToken.getManagerJwt(),
  onSerialOta: (target, deviceId) => { void onSerialOta(target, deviceId) },
  onVeinListRequest: () => { void reportVeinFleetTable(veinSerial, 'manager-device') },
  onKioskCommand: (data) => {
    void respondToKioskCommand(data, {
      jwt: () => managerToken.getManagerJwt(),
      port: veinSerial,
      scope: 'manager-device',
      firmwareUpdate: () => serialOta.run(VEIN_FIRMWARE_TARGET),
      logUpload: reason => useVeinLogUpload().upload(reason),
      pageUpdate: $appUpdate.applyNow,
      checkUpdate: $appUpdate.checkForUpdate,
      report: (id, payload) => reportKioskCommandResult(id, payload, 'manager-device'),
    })
  },
})

let subscribed = false
watch(veinSerial.isConnected, (connected) => {
  if (!connected || subscribed) return
  subscribed = true
  void seatWatch.connect()
}, { immediate: true })

onUnmounted(() => seatWatch.stop())
</script>

<template>
  <!-- 描くものは無い -->
</template>
