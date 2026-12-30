import type {
  BleGatewayMessage,
  TemperatureReading,
  BloodPressureReading,
  AlcoholReading,
  Fc1200State,
} from '~/types'
import { readAlcohol } from '~/utils/alcohol'
import { bpTakenAt } from '~/utils/bp-clock'
// 明示 import (別名) で呼ぶ — Nuxt の自動 import に任せた
// `[useCoreS3Serial, useAtomS3Serial].map(f => f())` は heterogeneous な配列の
// destructuring になり、返り値の型が両者の union + `possibly undefined` に潰れて
// nuxi typecheck が通らなかった (Refs #353)。呼び先を分けて別々に呼べば型は
// そのまま保たれる
import { useCoreS3Serial as useCoreS3Transport } from '~/composables/useCoreS3Serial'
import { useAtomS3Serial as useAtomS3Transport } from '~/composables/useAtomS3Serial'
import { useVeinSerial as useVeinTransport } from '~/composables/useVeinSerial'

// Android BLE Bridge WebSocket
const BLE_WS_URL = 'ws://127.0.0.1:9877'
const BLE_WS_RECONNECT_DELAY = 3000
const BLE_WS_MAX_RECONNECT = 10

// serial 探索がこの回数連続で失敗したら WS ブリッジも試す (#123)
const SERIAL_WS_FALLBACK_AFTER = 2

// firmware の `EVT FC1200 <name> <args...>` → PC 直結と同じ Fc1200State (Refs ippoan/alc-app-s3#135)。
// BLOW_TIMEOUT は段階なし (firmware も計測待ちに戻すため案内文に戻す)
const FC1200_EVT_STATE: Record<string, Fc1200State | null> = {
  CONNECTED: 'connected',
  WARMING: 'warming_up',
  BLOW_WAITING: 'blow_waiting',
  BLOW_TIMEOUT: null,
  MEASURING: 'measuring',
}

/**
 * Vein Station から受ける JSON か (Refs ippoan/alc-app#436)。アルコール・体温計・血圧計。
 * Vein 版のファームは BLE を常に起動していて、血圧計は `OMRON BP ON` (NVS) のときだけ拾って
 * `blood_pressure` / `bp_bond` / 血圧計の `connected` / `disconnected` を出す。
 * `ready` / `heartbeat` は serial の heartbeat 監視 (30 秒無音で release) を動かすので見ない。
 * `found` / `ble_status` は processMessage に case が無い
 */
function isVeinMessage(msg: unknown): msg is BleGatewayMessage {
  // `{` で始まる行だけが来るので msg は必ず object
  const m = msg as { type?: unknown, device?: unknown }
  if (m.type === 'alcohol' || m.type === 'temperature' || m.type === 'blood_pressure' || m.type === 'bp_bond') return true
  return (m.type === 'connected' || m.type === 'disconnected')
    && (m.device === 'thermometer' || m.device === 'blood_pressure')
}

// シングルトン: 全コンポーネントで共有
const isConnected = ref(false)
const error = ref<string | null>(null)
const thermometerConnected = ref(false)
const bloodPressureConnected = ref(false)
/**
 * BLE 血圧計とのボンド状態 (Refs ippoan/alc-app-s3#249)。血圧計は普段スリープしているため、
 * 接続状態 (`bloodPressureConnected`) だけでは「ボンド済みだが今スリープ中」を「無い」と
 * 誤判定する。CoreS3 ファームが `{"type":"bp_bond","bonded":bool}` を送るようになった
 * 端末だけ埋まる (変化したときだけ 1 行、旧ファームは送らない)。
 */
const bpBonded = ref(false)
const latestTemperature = ref<TemperatureReading | null>(null)
const latestBloodPressure = ref<BloodPressureReading | null>(null)
/**
 * 最後につながった血圧計の種類。血圧の JSON にはどの機器の値かが無いので、その前に必ず出る
 * `EVT OMRON_*` (オムロン) / `EVT BP_CONN` (それ以外 = ニプロ) で見分ける。時計のずれを
 * 種類ごとに覚えるために使う (`utils/bp-clock.ts`)。オムロン同士の 2 機種は見分けない
 */
let bpMeter: 'unknown' | 'omron' | 'other' = 'unknown'
const latestAlcohol = ref<AlcoholReading | null>(null)
/** CoreS3 につないだ FC-1200 の進み (PC 直結と同じ語彙)。firmware の EVT FC1200 から */
const alcoholStage = ref<Fc1200State | null>(null)
const gatewayVersion = ref<string | null>(null)
const transport = ref<'serial' | 'websocket' | null>(null)

/** useCoreS3Serial の受け口を繋いだか (useBleGateway は複数の component から呼ばれる) */
let wired = false

/**
 * `EVT FC1200` の購読を繋いだか。**`wired` とは別に持つ** (Refs ippoan/rust-alc-api#644)。
 *
 * # なぜ `wire()` から出したか
 *
 * `wire()` を呼ぶのは `connect()` / `autoConnect()` だけで、`autoConnect()` の
 * 呼び出し元は `AlcMeasurement` だけ。そして `AlcMeasurement` は
 * `v-if="step === 'measuring'"` の中にしか描画されない。
 * ⇒ **待機画面では `alcoholStage` が一度も立たなかった。**
 *
 * しかも `wire()` は `onEvent` が返す解除の口を捨てているので、**一度でも測定すると
 * 以後は待機画面でも更新され続ける** — 「初回は届かない / 2 回目以降は届くが
 * 誰も使っていない」という一貫しない状態だった。
 *
 * # なぜ `wire()` ごと前倒しにしないか
 *
 * `wire()` には heartbeat 監視と `onClose` → `cleanup()` が入っている。前倒しすると
 * **30 秒無音で `coreS3.release()` が走り、NFC と共用の USB ポートを手放す**経路が
 * 新設される。**`onEvent` はポートを開きも掴みも手放しもしない** (`useCoreS3Serial`
 * の `eventHandlers` へ足すだけ) ので、この 1 本だけを外に出せば罠を踏まない。
 */
let fc1200Wired = false

// WebSocket state
let ws: WebSocket | null = null
let wsReconnectTimer: ReturnType<typeof setTimeout> | null = null
let wsReconnectAttempts = 0
let wsIntentionalClose = false

// Reconnection state (serial)
let reconnectTimer: ReturnType<typeof setTimeout> | null = null
let reconnectAttempt = 0
const MAX_RECONNECT_ATTEMPTS = 10
const RECONNECT_BASE_DELAY = 2000

// Heartbeat state
let lastHeartbeatTime = 0
let heartbeatCheckTimer: ReturnType<typeof setInterval> | null = null
const HEARTBEAT_TIMEOUT = 30000

export function useBleGateway() {
  // serial 側のポートは自前で探さない。探索・open・機種判定 (`DEVICE <kind>` の
  // kind 一致) は useSerialArbiter に集約され、その利用側 (useCoreS3Serial /
  // useAtomS3Serial) から JSON を受け取る (Refs #182)。どちらが実際にポートを
  // 預かるかは arbiter が kind で決めるので、ここは**両方の登録・配線を共通の
  // transports 配列で扱い**、実際に名乗り出た方だけが鳴る形にする (Refs #353)。
  // kind が一意に決まるので登録順に依存しない
  const coreS3 = useCoreS3Transport()
  const atomS3 = useAtomS3Transport()
  const transports = [coreS3, atomS3]

  // firmware が USB に流す FC-1200 の状態遷移 (`EVT FC1200 <name> <args...>`)。
  // CoreS3 の画面と連動しないので、PC 直結と同じ語彙でここから進みを出す
  // (Refs ippoan/alc-app-s3#135)。**接続の有無と無関係に繋ぐ** — 理由は
  // `fc1200Wired` の doc を参照 (Refs ippoan/rust-alc-api#644)
  //
  // Vein Station の RS232 につないだ FC-1200 も同じ `EVT FC1200` と alcohol JSON を出し、
  // BLE の体温計 (NT-100B) も CoreS3 と同じ `temperature` / `connected` / `disconnected` で出す
  // (Refs ippoan/alc-app#436)。ただし **`transports` には入れない** — WS 接続時の
  // `t.disconnect()` や `cleanup()` の `t.release()` が Vein のポートを返してしまい、
  // 指静脈と端末 JWT (useDeviceToken) が止まる。sendCommand の BLE JSON も書いてしまう。
  // ポートに触らない購読 (`onEvent` / `onJson`) だけをここで足し、見る JSON は {@link isVeinMessage} に絞る
  const vein = useVeinTransport()
  if (!fc1200Wired) {
    fc1200Wired = true
    // CoreS3 と Vein Station (アルコールチェッカーをつなぐ機体の組)
    useUsbHub().alcohol.onEvent((name, args) => {
      if (name !== 'FC1200') return
      alcoholStage.value = FC1200_EVT_STATE[args[0] ?? ''] ?? null
    })
    vein.onJson((msg) => {
      if (isVeinMessage(msg)) processMessage(msg)
    })
    // 血圧計をつなぐのは 3 機種とも (`nfc` は全機体の組)
    useUsbHub().nfc.onEvent((name) => {
      if (name.startsWith('OMRON_')) bpMeter = 'omron'
      else if (name === 'BP_CONN') bpMeter = 'other'
    })
  }

  // --- WebSocket transport (Android BLE Bridge) ---

  function connectWebSocket(): void {
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
      return
    }

    error.value = null
    wsIntentionalClose = false

    try {
      ws = new WebSocket(BLE_WS_URL)
    }
    catch {
      error.value = 'BLE ブリッジへの WebSocket 接続に失敗しました'
      scheduleWsReconnect()
      return
    }

    ws.onopen = () => {
      console.log('[BLE-GW] WebSocket connected')
      isConnected.value = true
      transport.value = 'websocket'
      error.value = null
      wsReconnectAttempts = 0
      // WS に決まったので serial の探索は降りる (後から CoreS3 / Atom S3 を
      // 挿されて transport が横取りされないように)
      for (const t of transports) void t.disconnect()
    }

    ws.onmessage = (event: MessageEvent) => {
      try {
        const msg = JSON.parse(event.data) as BleGatewayMessage
        console.log('[BLE-GW WS RX]', msg)
        processMessage(msg)
      }
      catch {
        console.warn('[BLE-GW] Invalid WebSocket JSON:', event.data)
      }
    }

    ws.onclose = () => {
      isConnected.value = false
      transport.value = null
      ws = null
      if (!wsIntentionalClose) {
        scheduleWsReconnect()
      }
    }

    ws.onerror = () => {
      error.value = 'BLE ブリッジとの接続でエラーが発生しました'
    }
  }

  function scheduleWsReconnect(): void {
    if (wsReconnectAttempts >= BLE_WS_MAX_RECONNECT) {
      error.value = 'BLE ブリッジに接続できません'
      return
    }
    if (wsReconnectTimer) clearTimeout(wsReconnectTimer)
    wsReconnectTimer = setTimeout(() => {
      wsReconnectAttempts++
      connectWebSocket()
    }, BLE_WS_RECONNECT_DELAY)
  }

  function disconnectWebSocket(): void {
    wsIntentionalClose = true
    if (wsReconnectTimer) { clearTimeout(wsReconnectTimer); wsReconnectTimer = null }
    const wasWebSocket = transport.value === 'websocket'
    if (ws) {
      ws.close()
      ws = null
    }
    if (wasWebSocket) {
      isConnected.value = false
      transport.value = null
      thermometerConnected.value = false
      bloodPressureConnected.value = false
    }
  }

  function sendWsCommand(cmd: Record<string, string>): void {
    if (ws?.readyState !== WebSocket.OPEN) return
    // 前の失敗を消してから頼む (同じ失敗がもう一度届いても、画面が気づけるように)
    error.value = null
    ws.send(JSON.stringify(cmd))
    console.log('[BLE-GW WS TX]', cmd)
  }

  // --- WebSerial transport (CoreS3 / ATOM Lite USB) ---

  /** CoreS3 / Atom S3 どちらの受け口も 1 度だけ繋ぐ (arbiter が渡した方だけが実際に鳴る) */
  function wire(): void {
    if (wired) return
    wired = true

    for (const t of transports) {
      t.onOpen(() => {
        isConnected.value = true
        transport.value = 'serial'
      })
      t.onJson((msg) => {
        console.log('[BLE-GW RX]', msg)
        processMessage(msg as BleGatewayMessage)
      })
      // 抜線・クラッシュでポートを失った → serial の state を畳む
      // (掴み直しは arbiter が 10 秒ごとの再スキャンで行う)
      t.onClose(() => { void cleanup() })
    }
  }

  /**
   * `transports` の先頭から順に claim を待つ。**Promise.all で全員を待つと、
   * 負けた方の CLAIM_TIMEOUT ぶん無駄に待たされる**ので、register だけ先に
   * 全員済ませ、結果は前から順に見て最初に true を返した時点で終わる
   * (arbiter は `DEVICE <kind>` の kind で一意に振り分けるので、register の順序が
   * 結果を左右することはない)。
   */
  async function connectTransports(delay: number): Promise<boolean> {
    const results = transports.map(t => t.connect(delay))
    for (const result of results) {
      if (await result) return true
    }
    return false
  }

  /** ブラウザのポートピッカーで手動接続 */
  async function connect(): Promise<void> {
    error.value = null

    if (!coreS3.isSupported) {
      // WebSerial 非対応 → WebSocket フォールバック
      connectWebSocket()
      return
    }

    wire()
    // 許可 (ユーザー操作) のあとは arbiter に任せる。ここで open すると
    // 調停役と二重に掴んで InvalidStateError になる (#182)。ピッカーは 1 回だけ
    // (useSerialArbiter が両方の利用側で共有するシングルトンなので、どちらの
    // requestPort() を呼んでも同じダイアログになる)
    const granted = await useSerialArbiter().requestPort()
    if (!granted) return
    await connectTransports(0)
  }

  /** 許可済みポートに自動接続 (arbiter の claim を待つ) */
  async function autoConnect(): Promise<boolean> {
    if (isConnected.value) return true

    // WebSerial 非対応 → WebSocket で接続
    if (!coreS3.isSupported) {
      connectWebSocket()
      // WebSocket の接続完了を少し待つ
      await new Promise(r => setTimeout(r, 500))
      return isConnected.value
    }

    wire()
    return await connectTransports(0)
  }

  // --- 共通: メッセージ処理 (Serial / WebSocket 共用) ---

  function processMessage(msg: BleGatewayMessage): void {
    switch (msg.type) {
      case 'ready':
        gatewayVersion.value = msg.version
        reconnectAttempt = 0
        if (transport.value === 'serial') startHeartbeatCheck()
        break

      case 'heartbeat':
        lastHeartbeatTime = Date.now()
        thermometerConnected.value = msg.thermo
        bloodPressureConnected.value = msg.bp
        break

      case 'connected':
        if (msg.device === 'thermometer') thermometerConnected.value = true
        if (msg.device === 'blood_pressure') bloodPressureConnected.value = true
        break

      case 'disconnected':
        if (msg.device === 'thermometer') thermometerConnected.value = false
        if (msg.device === 'blood_pressure') bloodPressureConnected.value = false
        break

      case 'temperature':
        latestTemperature.value = {
          value: msg.value,
          unit: 'celsius',
          measuredAt: new Date(),
        }
        break

      case 'blood_pressure': {
        const receivedAt = new Date()
        latestBloodPressure.value = {
          systolic: msg.systolic,
          diastolic: msg.diastolic,
          pulse: msg.pulse && msg.pulse > 0 ? msg.pulse : undefined,
          unit: 'mmHg',
          measuredAt: receivedAt,
          takenAt: bpTakenAt(msg.measured_at, receivedAt, bpMeter) ?? undefined,
        }
        break
      }

      case 'alcohol': {
        // useBleGateway は `JSON.parse(...) as BleGatewayMessage` で受けているだけで
        // 実行時の形チェックは無いので、HubMeasurementsViewer と同じ readAlcohol で
        // 値・判定を確かめてから latestAlcohol に入れる (Refs ippoan/alc-app-s3#135)
        const reading = readAlcohol(msg)
        if (reading?.result) {
          latestAlcohol.value = {
            value: reading.value ?? 0,
            unit: 'mg/L',
            result: reading.result as 'normal' | 'over' | 'error',
            useCount: reading.useCount ?? 0,
            measuredAt: new Date(),
          }
          alcoholStage.value = 'result_received'
        }
        break
      }

      case 'bp_bond':
        bpBonded.value = msg.bonded
        break

      case 'reset':
        // スキャン再開のみ — 接続状態は disconnected/heartbeat で管理
        break

      case 'error':
        error.value = msg.message
        break
    }
  }

  /** コマンドを送信 (transport に応じて Serial / WebSocket を使い分け) */
  async function sendCommand(cmd: Record<string, string>): Promise<void> {
    if (transport.value === 'websocket') {
      sendWsCommand(cmd)
      return
    }
    // 実際に預かっている方だけ書ける (held が null なら即 false で返る、Refs #353)
    let ok = false
    for (const t of transports) {
      if (await t.write(JSON.stringify(cmd))) { ok = true; break }
    }
    if (ok) console.log('[BLE-GW TX]', cmd)
    else console.warn('[BLE-GW] sendCommand failed:', cmd)
  }

  /** BLE 接続をリセットして再スキャン開始 */
  async function resetGateway(): Promise<void> {
    if (transport.value === 'websocket') {
      sendWsCommand({ command: 'reset' })
    }
    else {
      await sendCommand({ cmd: 'reset' })
    }
  }

  /** 測定値をクリア（BLE ステップ突入時に呼ぶ） */
  function clearReadings(): void {
    latestTemperature.value = null
    latestBloodPressure.value = null
    latestAlcohol.value = null
    error.value = null
  }

  /** アルコール測定値だけをクリア（AlcMeasurement の mount 時に呼ぶ。
   * 体温・血圧など他の測定値は触らない — 同時に別ステップが進んでいることがある）。
   * alcoholStage は測定完了 (result_received) のときだけ落とす — 次の運転者が
   * 来た時点で FC-1200 が既に吹き込み待ちのことがあるので、無条件には消さない。 */
  function clearAlcoholReading(): void {
    latestAlcohol.value = null
    if (alcoholStage.value === 'result_received') {
      alcoholStage.value = null
    }
  }

  const hasMedicalData = computed(() =>
    latestTemperature.value !== null || latestBloodPressure.value !== null,
  )

  /**
   * この端末に血圧計が在るか (Refs ippoan/alc-app#322)。ボンド済みならスリープ中でも true。
   * **後方互換**: `bp_bond` を送らない旧ファームでは `bpBonded` が立たないので、従来どおり
   * 接続状態にフォールバックする (退行させない)。
   */
  const hasBpHardware = computed(() => bpBonded.value || bloodPressureConnected.value)

  function scheduleReconnect(): void {
    if (reconnectAttempt >= MAX_RECONNECT_ATTEMPTS) {
      error.value = 'BLE ゲートウェイへの再接続に失敗しました'
      reconnectAttempt = 0
      return
    }
    const delay = Math.min(RECONNECT_BASE_DELAY * Math.pow(2, reconnectAttempt), 30000)
    reconnectAttempt++
    console.log(`[BLE-GW] Reconnect attempt ${reconnectAttempt} in ${delay}ms`)
    reconnectTimer = setTimeout(async () => {
      const success = await autoConnect()
      if (success) {
        reconnectAttempt = 0
      } else {
        scheduleReconnect()
      }
    }, delay)
  }

  function startHeartbeatCheck(): void {
    stopHeartbeatCheck()
    lastHeartbeatTime = Date.now()
    heartbeatCheckTimer = setInterval(() => {
      if (Date.now() - lastHeartbeatTime > HEARTBEAT_TIMEOUT) {
        console.warn('[BLE-GW] Heartbeat timeout, reconnecting...')
        cleanup().then(() => scheduleReconnect())
      }
    }, 10000)
  }

  function stopHeartbeatCheck(): void {
    if (heartbeatCheckTimer) {
      clearInterval(heartbeatCheckTimer)
      heartbeatCheckTimer = null
    }
  }

  /** WS ブリッジへの単発フォールバック試行 — 接続できなければ後始末して false */
  async function tryWsFallback(): Promise<boolean> {
    connectWebSocket()
    await new Promise(r => setTimeout(r, 500))
    if (isConnected.value) return true
    disconnectWebSocket()
    return false
  }

  /** 初回自動接続（複数回リトライ）。serial 探索の失敗が続いたら WS ブリッジへフォールバック (#123) */
  async function startAutoConnect(maxAttempts = 5, intervalMs = 3000): Promise<boolean> {
    for (let i = 0; i < maxAttempts; i++) {
      const success = await autoConnect()
      if (success) return true
      // WebSerial があるのにポートが見つからない (GW の WebView で Serial 無効化フラグが
      // 効いていない等) → alc-gw / Android の WS ブリッジを試す
      if (coreS3.isSupported && i + 1 >= SERIAL_WS_FALLBACK_AFTER) {
        if (await tryWsFallback()) return true
      }
      if (i < maxAttempts - 1) {
        await new Promise(r => setTimeout(r, intervalMs))
      }
    }
    return false
  }

  async function disconnect(): Promise<void> {
    disconnectWebSocket()
    // 明示的な切断なので探索ごと降りる (両方)
    for (const t of transports) await t.disconnect()
    await cleanup()
  }

  async function cleanup(): Promise<void> {
    stopHeartbeatCheck()
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null }

    // 預かっているポートは arbiter に返す (登録は残るので掴み直しに行く。
    // 実際に預かっている方だけが release() で意味を持つ)
    for (const t of transports) await t.release()

    if (transport.value === 'serial') {
      isConnected.value = false
      transport.value = null
      thermometerConnected.value = false
      bloodPressureConnected.value = false
    }
  }

  return {
    isConnected: readonly(isConnected),
    error: readonly(error),
    thermometerConnected: readonly(thermometerConnected),
    bloodPressureConnected: readonly(bloodPressureConnected),
    bpBonded: readonly(bpBonded),
    latestTemperature: readonly(latestTemperature),
    latestBloodPressure: readonly(latestBloodPressure),
    latestAlcohol: readonly(latestAlcohol),
    alcoholStage: readonly(alcoholStage),
    gatewayVersion: readonly(gatewayVersion),
    transport: readonly(transport),
    hasMedicalData,
    hasBpHardware,
    connect,
    autoConnect,
    startAutoConnect,
    disconnect,
    clearReadings,
    clearAlcoholReading,
    sendCommand,
    resetGateway,
  }
}
