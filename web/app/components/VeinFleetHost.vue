<script setup lang="ts">
/**
 * 全端末の指静脈の一覧の、キオスク側の受け答え (Refs ippoan/alc-app#436)。
 *
 * 運行者の画面にタブに関係なく常に在る (FirmwareOtaHost と同じ置き場)。管理者が一覧の画面で
 * 「最新を取る」を押すと、recorder が購読 WS に `vein_list_request` の合図を送る。受けたら
 * このブラウザの対応表 (IndexedDB の `module_ids`) とモジュールの登録人数を報告する。
 * 生体データ (記録の中身) は送らない。描くものは無い。
 *
 * 購読は Vein Station が最初に繋がった時点で 1 回だけ張り、以後は張りっぱなし
 * (一度も繋いでいないブラウザは対応表を持たないので張らない)。
 *
 * **Vein Station を掴みに行くのもここ** — 掴むのが血圧・点呼の画面だけだと、管理者の画面に
 * 切り替えたブラウザでは Station が繋がらず、その鍵で端末の token も取れない
 * (CoreS3 の無い PC では Vein Station が端末の鍵。`useDeviceToken` の vein の署名)。
 *
 * **ファームの版の報告もここ** (Refs ippoan/alc-app-s3#352)。繋がったときと 5 分ごとに管理者の一覧
 * 「端末のファーム」へ版を報告する (`useVeinFirmwareReport`。更新中の遷移は `useSerialOta` が送る)。
 *
 * **Vein Station の更新の合図 (`serial_ota` の `timecard-station`) の受けもここ** (Refs ippoan/alc-app#813)。
 * 以前は自動点呼・遠隔点呼の画面 (`TenkoKiosk.vue`) だけが受けていたので、既定の通常点呼のタブに
 * いる Vein Station には合図が届いても捨てられていた。1 台指定の合図 (管理者の「端末のファーム」) は
 * 自分の端末の id と一致したときだけ、`device_id` の無い一斉配信 (/device/setup の「最新にする」・
 * CI の配信) は全台で預かる。どのタブかは問わず、画面が機体を使っている間 (`useKioskScreen` の
 * 「機体を使用中」の申告) は預けるだけにし、空いたら走らせる。デモ・画面確認のタブでは受けない。
 *
 * **照合の後の枠の手入れを回すのもここ** (Refs ippoan/alc-app#813)。照合した画面が預けた手入れ (utils/vein-tend-queue) を、
 * 静脈のシリアルが空いて 10 秒たったら 1 件ずつ走らせる。画面共有中や、機体の使用を申告しない画面でも
 * 照合とぶつからないよう、画面の申告ではなくシリアルそのものの空きを見る。デモ・画面確認のタブでは回さない。
 *
 * **開発用の遠隔操作もここで受ける** (Refs ippoan/alc-app-s3#352)。端末設定でオンにしたキオスクだけが、
 * 自分宛て (か全キオスク宛て) の `kiosk_command` を実行して返事を送る (`utils/kiosk-remote`)。
 */
import { reportKioskCommandResult, reportVeinFleet } from '~/utils/api'
import { loadVeinModuleEntries } from '~/utils/vein-db'
import { startVeinTendRunner } from '~/utils/vein-tend-queue'
import { kioskAppVersion, kioskDeviceIdFromJwt, respondToKioskCommand, VEIN_FIRMWARE_TARGET } from '~/utils/kiosk-remote'

const props = defineProps<{
  /** いまのタブがデモか。デモの間は合図を受けても報告しない */
  demo?: boolean
  /** いまのタブが画面確認 (自動点呼・遠隔点呼の見本) か。その間は更新の合図を受けない */
  preview?: boolean
}>()

const veinSerial = useVeinSerial()
/** 遠隔操作の `firmware_update` で使う (画面の更新と同じ手順・同じ「更新中」の印) */
const serialOta = useSerialOta()
/** 管理者の「画面を更新」(`page_update`) の入口 (`~/plugins/app-update.client` の gate。命令は Nuxt の外で届くので setup で取る) */
const { $appUpdate } = useNuxtApp()

async function report(): Promise<void> {
  try {
    const entries = await loadVeinModuleEntries()
    // 登録人数は読めた回だけ載せる (外れていても対応表は送る)
    const info = veinSerial.isConnected.value ? await veinSerial.syncInfo().catch(() => null) : null
    await reportVeinFleet({
      entries: entries.map(e => ({
        module_id: e.moduleId,
        employee_id: e.employeeId,
        approved: e.approved,
        version: e.updatedAt,
        ...(e.registeredDeviceId ? { registered_device_id: e.registeredDeviceId } : {}),
      })),
      ...(info ? { module_users: info.users, module_max: info.max } : {}),
      // 管理画面が古い画面へ命令を送らないように、画面の版も載せる (Refs ippoan/alc-app#813)
      app_version: kioskAppVersion(),
    })
  }
  catch (e) {
    console.warn('[vein-fleet] 対応表を報告できませんでした:', e)
  }
}

function onKioskCommand(data: unknown): void {
  if (props.demo) return
  void respondToKioskCommand(data, {
    jwt: () => useDeviceToken().getDeviceJwt(),
    port: veinSerial,
    scope: 'default',
    firmwareUpdate: () => serialOta.run(VEIN_FIRMWARE_TARGET),
    logUpload: reason => useVeinLogUpload().upload(reason),
    pageUpdate: $appUpdate.applyNow,
    report: (id, payload) => reportKioskCommandResult(id, payload),
  })
}

const { isDeviceBusy } = useKioskScreen()

/** Vein Station の更新の合図。自分宛て (か一斉配信) なら預け、機体が空いていれば走らせる */
async function onSerialOta(target: string, deviceId?: string): Promise<void> {
  // CoreS3 の合図は FirmwareOtaHost の側 (Refs ippoan/alc-app#403)。デモ・画面確認は実機を使わない
  if (target !== VEIN_FIRMWARE_TARGET || props.demo || props.preview) return
  // 1 台指定の合図は全キオスクへ届くので、自分の端末の id (端末の token の sub) と一致するときだけ預かる
  if (deviceId !== undefined) {
    const own = kioskDeviceIdFromJwt(await useDeviceToken().getDeviceJwt().catch(() => null))
    if (own !== deviceId) return
  }
  serialOta.enqueue(target, { isBusy: () => isDeviceBusy.value })
  if (!isDeviceBusy.value) void serialOta.runQueued()
}
watch(isDeviceBusy, (busy) => {
  if (!busy) void serialOta.runQueued()
})

const fleetWatch = useTimecardWatch({
  getToken: () => useDeviceToken().getDeviceJwt(),
  onVeinListRequest: () => {
    if (!props.demo) void report()
  },
  onKioskCommand,
  onSerialOta: (target, deviceId) => { void onSerialOta(target, deviceId) },
})

const veinFirmwareReport = useVeinFirmwareReport()

/** 照合の後の手入れの回し手を止める関数。デモ・画面確認の間は回さない (null) */
let stopTend: (() => void) | null = null
watch(() => !props.demo && !props.preview, (live) => {
  stopTend?.()
  stopTend = live
    ? startVeinTendRunner({ port: veinSerial, hasPendingRequest: veinSerial.hasPendingRequest, msSinceActivity: veinSerial.msSinceActivity })
    : null
}, { immediate: true })

onMounted(() => {
  void veinSerial.connect()
  // デモのタブでも機体は本物なので報告する (版の報告は合図への応答ではない)
  veinFirmwareReport.start()
})
onBeforeUnmount(() => {
  veinFirmwareReport.stop()
  stopTend?.()
})

let subscribed = false
watch(veinSerial.isConnected, (connected) => {
  if (!connected || subscribed) return
  subscribed = true
  void fleetWatch.connect()
}, { immediate: true })
</script>

<template>
  <!-- 描くものは無い -->
</template>
