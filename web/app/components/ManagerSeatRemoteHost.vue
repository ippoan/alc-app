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
 *
 * **旧アルコール検知機のフォルダを設定した PC では、機体の種類と開いている役割に関係なく購読を張る** (Refs ippoan/alc-app#1114)。
 * 見る側の合図 `legacy_alc_read` に、この PC で読んだ記録を返すため。つながったら、旧検知機の PC が在ることも知らせる
 * (`useLegacyAlcSourceReport`)。上の指静脈の合図・遠隔操作は今までどおり、
 * 運行管理者・点呼受付の役割 (`seat`) で Vein Base がつながったことのある間だけ扱う
 *
 * **席が止まった・直ったことも、この購読で知らせる** (`useSeatAlarmReport`、Refs ippoan/alc-app#1340)。選んだ携帯の警報が鳴る・止まる
 */
import { reportKioskCommandResult } from '~/utils/api'
import { hasPendingLegacyAlcRemoval, useLegacyAlcSourceReport } from '~/composables/useLegacyAlcSourceReport'
import { reportVeinFleetTable } from '~/utils/vein-fleet-report'
import { LEGACY_ALC_READ_OP } from '~/utils/legacy-alc'
import { hasLegacyAlcDir, useLegacyAlcDirs } from '~/utils/legacy-alc-source'
import { kioskDeviceIdFromJwt, respondToKioskCommand, VEIN_FIRMWARE_TARGET } from '~/utils/kiosk-remote'
import { runWindowsLog } from '~/utils/windows-log'

const props = defineProps<{
  /** 運行管理者・点呼受付の役割を開いているか。偽の間は旧検知機の合図だけを受ける */
  seat: boolean
}>()

const veinSerial = useVeinSerial()
const legacyAlcDirs = useLegacyAlcDirs()
/** 席の役割の間に Vein Base がつながったことがあるか */
const veinSeen = ref(false)
watch([veinSerial.isConnected, () => props.seat], ([connected, seat]) => {
  veinSeen.value = seat && (connected || veinSeen.value)
}, { immediate: true })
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
  onSerialOta: (target, deviceId) => { if (veinSeen.value) void onSerialOta(target, deviceId) },
  onVeinListRequest: () => { if (veinSeen.value) void reportVeinFleetTable(veinSerial, 'manager-device') },
  onKioskCommand: (data) => {
    if (!veinSeen.value && (data as { op?: unknown }).op !== LEGACY_ALC_READ_OP) return
    void respondToKioskCommand(data, {
      jwt: () => managerToken.getManagerJwt(),
      port: veinSerial,
      scope: 'manager-device',
      firmwareUpdate: () => serialOta.run(VEIN_FIRMWARE_TARGET),
      logUpload: reason => useVeinLogUpload().upload(reason),
      pageUpdate: $appUpdate.applyNow,
      checkUpdate: $appUpdate.checkForUpdate,
      reload: $appUpdate.reloadNow,
      windowsLog: runWindowsLog,
      legacyAlcDirs: () => legacyAlcDirs.value,
      report: (id, payload) => reportKioskCommandResult(id, payload, 'manager-device'),
    })
  },
})

useLegacyAlcSourceReport(seatWatch.isConnected)
useSeatAlarmReport(seatWatch)

let subscribed = false
watch(() => veinSeen.value || hasLegacyAlcDir(legacyAlcDirs.value) || hasPendingLegacyAlcRemoval(), (wanted) => {
  if (!wanted || subscribed) return
  subscribed = true
  void seatWatch.connect()
}, { immediate: true })

onUnmounted(() => seatWatch.stop())
</script>

<template>
  <!-- 描くものは無い -->
</template>
