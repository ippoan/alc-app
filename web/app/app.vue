<script setup lang="ts">
import { StagingFooter, VersionBadge } from '@ippoan/auth-client'
import { RELOAD_REASON_KEY } from '~/utils/reload-reason'
import { ARBITRATED_VID, closeArbitratedPortsForUnload } from '~/composables/useSerialArbiter'
import { onPortConnected } from '~/composables/useSerialDeviceManager'
import { installVeinDevPort } from '~/composables/useVeinDevPort'
import { dropDevMarksWithoutOwnDevice, reloadDevMarksFromStorage } from '~/utils/token-selection'

const { init, isLoading, user } = useAuth()
// 「報告 LINE WORKS」は LINE WORKS でログインした人だけ (報告者のグループ「alc報告 ○○」に届けるため)。「報告 メール」は誰にでも出す
const isLineworksLogin = computed(() => user.value?.idp === 'lineworks')
const { isAndroidApp } = useFingerprint()
// CoreS3 が USB で繋がっていれば管理者ログイン無しで端末登録する (#213)。
// タブ・ロールに関わらず常時アクティブにするため app.vue で 1 回だけ呼ぶ (listener は
// module 内で 1 度しか登録されない — 詳細は useHubClaim.ts)。
useHubClaim()
const { hasKioskCredential } = useDeviceToken()
const config = useRuntimeConfig()
const apiBase = config.public.apiBase as string
const stagingTenantId = config.public.stagingTenantId as string
const stagingApiKey = config.public.stagingApiKey as string
const appVersion = config.public.appVersion as string
// 開発端末のファームの合図の購読 (DevFirmwareAutoUpdate が書く)。版の表示の中に足す
const fwWatch = useDevFirmwareWatchBadge()

onMounted(async () => {
  // --- リロード検知ログ (Refs #197) ---
  // reason は plugins/reload-grace.client.ts が chunk 読み込み失敗の自動復旧 reload の直前に書く。
  // 無ければ利用者の F5 か Chrome のメモリセーバー (タブ破棄 → 復帰は document.wasDiscarded)
  const now = Date.now()
  const navEntry = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined
  const navType = navEntry?.type ?? 'unknown'
  const lastLoad = Number(sessionStorage.getItem('_lastLoad') || '0')
  const gap = lastLoad ? ((now - lastLoad) / 1000).toFixed(1) : null
  sessionStorage.setItem('_lastLoad', String(now))
  const reason = sessionStorage.getItem(RELOAD_REASON_KEY) ?? 'unknown (user/memory-saver?)'
  sessionStorage.removeItem(RELOAD_REASON_KEY)
  const discarded = (document as Document & { wasDiscarded?: boolean }).wasDiscarded === true
  const ts = new Date().toLocaleTimeString('ja-JP')
  const detail = `navType=${navType}, discarded=${discarded}, reason=${reason}`
  if (gap && Number(gap) < 10) {
    console.warn(`[RELOAD-DETECT] ${ts} SUSPICIOUS RELOAD — last load was ${gap}s ago, ${detail}`)
  } else {
    console.log(`[RELOAD-DETECT] ${ts} page loaded (gap=${gap ?? 'first'}s, ${detail})`)
  }
  const stamp = () => new Date().toLocaleTimeString('ja-JP')
  document.addEventListener('visibilitychange', () => {
    console.log(`[RELOAD-DETECT] visibility=${document.visibilityState} at ${stamp()}`)
  })
  // Page Lifecycle: freeze/resume はメモリセーバーの前段、pagehide/beforeunload は reload・閉じる
  document.addEventListener('freeze', () => console.log(`[RELOAD-DETECT] freeze at ${stamp()}`))
  document.addEventListener('resume', () => console.log(`[RELOAD-DETECT] resume at ${stamp()}`))
  // 利用者の F5 / タブ閉じでも、握っている警告デバイス / CoreS3 へ grace を送っておく (best-effort。
  // 書き込みが reload に間に合わないこともあるが、間に合えば 45 秒は鳴らない。Refs ippoan/alc-app-s3#192)
  const alarm = useAlarmDevice()
  /**
   * unload の後始末。**grace を送ってから**ポートを閉じる — 順序が逆だと
   * 閉じたポートへ書こうとして grace が届かない。
   *
   * ポートを閉じるのは ESP32-S3 の chip reset を避けるため。ブラウザ任せの close は
   * 「DTR=0 かつ RTS=1」の瞬間を作り、**読み込み直すたびに CoreS3 を再起動させる**
   * (Refs ippoan/rust-alc-api#644、`closeArbitratedPortsForUnload` の doc)。
   *
   * `pagehide` と `beforeunload` は**両方**発火するが、`closeArbitratedPortsForUnload`
   * 自身が 1 回しか走らない。
   */
  const onUnload = (options?: { persisted?: boolean }): void => {
    alarm.notifyIntentionalReload()
    closeArbitratedPortsForUnload(options)
  }
  window.addEventListener('pagehide', (e) => {
    console.log(`[RELOAD-DETECT] pagehide persisted=${e.persisted} at ${stamp()}`)
    // **`persisted` を渡すのが要点。** bfcache へ入るだけの pagehide で閉じると、
    // pageshow で戻ったとき NFC が無言で死ぬ (closeArbitratedPortsForUnload の doc)
    onUnload({ persisted: e.persisted })
  })
  window.addEventListener('beforeunload', () => {
    console.log(`[RELOAD-DETECT] beforeunload at ${stamp()}`)
    onUnload()
  })

  // 開発用の印は、うちの機体が挿さっている間だけ使う (Refs ippoan/alc-app#436)。機体を抜いて
  // 読み込み直した端末は印を下ろして本番として動き、機体が挿されたら保存した印から戻す
  // (挿し直し直後に管理者のトークンで本番の記録になる窓を開けない)。挿した機体がつながったら、
  // 挿していない種類の印を下ろす (つながった機体の印はその鍵で決まる)
  onPortConnected((port) => {
    if (port.getInfo().usbVendorId === ARBITRATED_VID) reloadDevMarksFromStorage()
  })
  const coreS3 = useCoreS3Serial()
  const vein = useVeinSerial()
  // 開発用の端末だけの診断の口 (window.alcVein。印が外れれば消える。useVeinDevPort の doc)
  installVeinDevPort(vein.request)
  // 機体の診断の行 (体温計の接続・受信など) を 1 分ごとに signaling の /device-log へ送る (Cloudflare のログに 7 日残る)
  useDiagUpload()
  const atom = useAtomS3Serial()
  // 種類ごとの「その機体がつながっているか」(kiosk = CoreS3 か Vein Station、
  // manager-device = VoiceS3R か Vein Base。どちらの鍵を席の鍵にするかは /device/setup の用途で決まる)
  const ownDeviceConnected = {
    'kiosk': [coreS3.isConnected, vein.isConnected],
    'bp-station': [atom.isConnected],
    'manager-device': [alarm.isConnected, vein.isConnected],
  }
  const checkDevMarks = (): void => {
    void dropDevMarksWithoutOwnDevice(hasKioskCredential.value, kind => ownDeviceConnected[kind].some(c => c.value))
  }
  watch(Object.values(ownDeviceConnected).flat(), (now, before) => {
    if (now.some((c, i) => c && !before[i])) checkDevMarks()
  })
  checkDevMarks()

  // 画面共有のアプリ (別ドメイン) に、この PC の端末の鍵を出す (`useShareKeyResponder`)
  if (!isShareApp) installShareKeyResponder()

  await init()
})

// --- PWA manifest の出し分け (Refs #179) ---
// 運行管理者だけ `id` / `start_url` の違う manifest を指し、Chrome に「点呼キオスク」とは
// 別のアプリとしてインストールさせる。トップ画面ではなくここで出すのは、認証の初期化中は
// 下のテンプレートがスピナーだけを描き NuxtPage が動かないため — SSR の HTML に link が
// 乗らないと Chrome が初回ロード時点で manifest を読めない。
// `start_url` の `?role=manager` はトップ画面の activeRole が読むので、インストールした
// アプリから起動したときもロールが保たれる。
const route = useRoute()
// 画面共有のアプリのドメイン (`alc-share.…`) では、トップがそのまま画面共有の画面になる (`ScreenShareApp`)
const hostname = useRequestURL().hostname
const isShareApp = isShareAppHost(hostname)
const manifestRole = computed(() => manifestRoleFromRoute(hostname, route.query))
// 画面の中で役割を切り替えたら、その役割の manifest を指す (`useManifestRoleOverride` 参照)
const manifestRoleOverride = useManifestRoleOverride()
const { manifestHref, themeColor } = useRoleManifest(computed(() => manifestRoleOverride.value ?? manifestRole.value))

// --- 二重起動の検知 (Refs #204) ---
// 同じ role の PWA / タブが既に開いていれば案内を出して本体を描かない。
// OS からの PWA 起動は manifest の launch_handler (focus-existing) が既存ウィンドウへ寄せる。
const { duplicate, closeWindow } = useSingleInstance(manifestRole)

// 全画面の右下の「画面共有 システム管理者」(`ScreenShareSender to="sysadmin"`)。画面を共有できるブラウザ
// (パソコンの Chrome・Edge) だけに出す。スマホ・タブレット・キオスクのアプリには getDisplayMedia が無い
const canDisplayShare = ref(false)
onMounted(() => {
  canDisplayShare.value = typeof navigator.mediaDevices?.getDisplayMedia === 'function'
})

// 右下の並びの高さ。運行者の「画面共有」(`ScreenShareSender`) が、この並びのすぐ上に乗るのに使う
// (ボタンの数・共有中の枠で高さが変わるので、決め打ちにすると重なる)
const corner = ref<HTMLElement | null>(null)
watch(corner, (el, _, onCleanup) => {
  if (!el) return
  const observer = new ResizeObserver(() => {
    document.documentElement.style.setProperty('--corner-height', `${el.offsetHeight}px`)
  })
  observer.observe(el)
  onCleanup(() => observer.disconnect())
})

useHead({
  htmlAttrs: {
    class: computed(() => isAndroidApp.value ? 'android-app' : ''),
  },
  link: [{ rel: 'manifest', href: manifestHref }],
  meta: [{ name: 'theme-color', content: themeColor }],
})
</script>

<template>
  <div class="min-h-screen flex flex-col bg-gray-50">
    <NuxtRouteAnnouncer />
    <!-- 運行管理者の席の機体が止まったときの赤い警告。どの画面・どのタブでも出す (Refs ippoan/alc-app#1324) -->
    <ManagerAlarmBar warning-only />
    <div v-if="duplicate" class="flex-1 flex items-center justify-center p-6">
      <div class="w-full max-w-md bg-white rounded-xl shadow p-8 text-center">
        <p class="text-xl font-bold text-gray-900">このアプリは既に開いています。</p>
        <p class="mt-2 text-gray-600">開いている方を使ってください。</p>
        <button
          type="button"
          class="mt-6 px-6 py-3 bg-blue-600 text-white rounded-xl font-medium hover:bg-blue-700 transition-colors"
          @click="closeWindow"
        >
          このウィンドウを閉じる
        </button>
      </div>
    </div>
    <!-- 画面共有のアプリのドメイン: ログインを待たずに画面共有の画面だけを出す -->
    <ScreenShareApp v-else-if="isShareApp" />
    <div v-else-if="isLoading" class="flex-1 flex items-center justify-center">
      <div class="animate-spin h-8 w-8 border-4 border-blue-500 border-t-transparent rounded-full" />
    </div>
    <NuxtPage v-else />
    <!-- 全画面の右下 (版の表示の上) に縦に並べる (画面共有のアプリのドメインには出さない):
         「報告 メール」(全端末)・「報告 LINE WORKS」(LINE WORKS でログインした人だけ)・「画面共有 システム管理者」(画面を共有できるブラウザだけ) -->
    <ClientOnly>
      <div v-if="!isShareApp && !duplicate" ref="corner" class="corner-buttons fixed z-50 bottom-6 right-2 flex flex-col items-end gap-1" data-testid="sysadmin-corner">
        <!-- 指静脈の機体がつながっている PC: USB でつないだ会社の携帯の画面を映して操作する -->
        <PhoneShare class="corner-item" />
        <BugReportSender class="corner-item" channel="mail" />
        <BugReportSender v-if="isLineworksLogin" class="corner-item" channel="lineworks" />
        <ScreenShareSender v-if="canDisplayShare" class="corner-item" to="sysadmin" />
        <CornerToggle />
      </div>
    </ClientOnly>
    <!-- 開発用の端末だけ: 指静脈の置いた指と登録の平面 (Refs ippoan/alc-app-s3#352) -->
    <ClientOnly><VeinShiftView /></ClientOnly>
    <StagingFooter :api-base="apiBase" :tenant-id="stagingTenantId" :staging-api-key="stagingApiKey" />
    <VersionBadge :api-base="apiBase" health-url="/api/health" :frontend-version="appVersion">
      <span v-if="fwWatch" data-testid="dev-firmware-watch-badge">
        / <span :class="fwWatch.on ? 'text-green-400' : 'text-gray-400'">{{ fwWatch.on ? '●' : '○' }}</span>
        合図 {{ fwWatch.text }}<template v-if="fwWatch.lastSignalAt"> ({{ fwWatch.lastSignalAt }})</template>
      </span>
      <!-- このページがつかんでいる機体の名前 (全端末。Refs ippoan/alc-app-s3#352) -->
      <ClientOnly><BadgeDeviceName /></ClientOnly>
      <!-- 診断のログを今すぐ送る (1 分ごとの送りを待たない。送った時刻と端末を出す) -->
      <ClientOnly><BadgeDiagUpload /></ClientOnly>
      <!-- 開発用の端末だけ: いまの画面を画像にして送る (開発の側が R2 から読んで指示する) -->
      <ClientOnly><BadgeScreenshot /></ClientOnly>
    </VersionBadge>
  </div>
</template>

<style>
@media (min-width: 600px) {
  .android-app {
    font-size: 24px;
  }
}
/* 顔認証の確認項目の札 (`FaceAuth`) が出ている間は、同じ場所に重なる右下のボタン (報告・画面共有) を隠す。
   `display: none` にすると並びの高さ (`--corner-height`) が 0 になるので、見えなくするだけ。画面を共有中の枠 (`corner-keep`) は残す */
body:has(.face-auth-checks) .corner-buttons {
  visibility: hidden;
}
body:has(.face-auth-checks) .corner-keep {
  visibility: visible;
}
/* 右下のボタンを畳んでいる間 (`CornerToggle`)。画面を共有中の枠があるものは残す */
.corner-min .corner-item:not(:has(.corner-keep)) {
  display: none;
}
</style>
