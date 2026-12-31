/**
 * USB でつないだ環境センサー端末 (`DEVICE env`、alc-app-s3 `crates/atoms3-env`) へ、管理画面で入れた
 * Wi-Fi を渡す。測定は端末が Wi-Fi で自分で送るので、ここでは扱わない。
 *
 * 渡し方は 2 つ: 管理画面を開いているこの PC につないでいれば、入れたその場で {@link useEnvSensorSerial}
 * の `sendWifi` が渡す。離れた PC につないでいれば、下の定期の問い合わせで渡る。同じ番号を 2 回渡しても、
 * 端末は 1 回しか試さない。
 *
 * ポートの探索は arbiter に任せる (CoreS3・指静脈・警告デバイスと取り合わない)。**「端末をつなぐ」を
 * 押した PC だけ**が登録する — 全部の PC で登録すると、環境センサーの無い PC の arbiter が
 * いつまでも探し続けるため。
 *
 * つながっている間、{@link ENV_POLL_MS} ごとに `POST /api/env-sensor/usb` へ聞き、Wi-Fi があれば
 * `ENV WIFI` で渡す。端末は送信できるまで試してから `EVT ENV_WIFI rev=<番号> ok=<0|1>` を出すので、
 * 結果を同じ口で返す。★ Wi-Fi の中身はログにも画面にも出さない
 */
import type { EnvWifiNetwork, EnvWifiOffer, EnvWifiResult } from '~/types/env-sensor'
import { ARBITRATED_VID, ENV_SENSOR_DEVICE_KIND, isClaimedPort } from '~/composables/useSerialArbiter'
import { holdReloadWhile } from '~/composables/useKioskScreen'
import { exchangeEnvSensorWifi, registerEnvSensor } from '~/utils/api'
import { flashEnvSensor, loadEnvFirmware } from '~/utils/env-sensor-flash'
import { requestWhenFree } from '~/utils/serial-request-when-free'

const STORAGE_KEY = 'alc-env-sensor'
export const ENV_POLL_MS = 30_000
const REPLY_TIMEOUT_MS = 5_000
/** 一覧は、端末が接続を試している間 (最長 8 秒) 待たされてから探し始める */
const SCAN_TIMEOUT_MS = 20_000

const enabled = ref(false)
/** つながっている端末の MAC。未接続・まだ聞けていないときは null */
const mac = ref<string | null>(null)
/** 端末に鍵が入っているか (登録済みか)。未接続なら false */
const hasToken = ref(false)
const error = ref<string | null>(null)
/** ファームの書き込みの進み (0〜100)。書いていなければ null */
const flashing = ref<number | null>(null)
/** 端末の結果をサーバーに伝えた回数 (画面が一覧を読み直すきっかけ) */
const reported = ref(0)

let initialized = false
let connected = false
/** 預かっているポート */
let heldPort: SerialPort | null = null
let timer: ReturnType<typeof setInterval> | undefined
let polling = false
/** まだサーバーに伝えていない結果 */
let result: EnvWifiResult | null = null

/** `EVT ENV_WIFI rev=<番号> ok=<0|1>`。ほかの行は null */
export function parseEnvWifiResult(line: string): EnvWifiResult | null {
  const m = /EVT ENV_WIFI rev=(\d+) ok=([01])$/.exec(line)
  return m && { rev: Number(m[1]), ok: m[2] === '1' }
}

/** 1 行送って応答を待つ。ほかの応答待ちと重なったら空くまで待つ */
function ask(line: string, prefix: string, timeoutMs = REPLY_TIMEOUT_MS): Promise<string> {
  return requestWhenFree(() => useSerialArbiter().request(ENV_SENSOR_DEVICE_KIND, line, prefix, timeoutMs), { intervalMs: 500, maxRetries: 12 })
}

/** 次の Wi-Fi を端末に渡す。試した結果は後から `EVT ENV_WIFI` で届く */
async function sendWifi(offer: EnvWifiOffer): Promise<void> {
  await ask(`ENV WIFI ${JSON.stringify(offer)}`, 'OK ENV')
}

/** 端末から見える Wi-Fi の一覧 (強い順) */
async function scanWifi(): Promise<EnvWifiNetwork[]> {
  try {
    const line = await ask('WIFI SCAN', 'WIFI SCAN ', SCAN_TIMEOUT_MS)
    return JSON.parse(line.slice('WIFI SCAN '.length)) as EnvWifiNetwork[]
  }
  catch (e) {
    // 命令を知らない版は `ERR WIFI: TEST が必要です` と答える
    if ((e as Error).message.includes('ERR WIFI:')) throw new Error('端末のファームが古いので一覧を出せません。「ファームを書き込む」で新しくできます')
    throw new Error(`Wi-Fi の一覧を取れませんでした: ${(e as Error).message}`)
  }
}

async function poll(): Promise<void> {
  if (polling || !connected) return
  polling = true
  try {
    if (!mac.value) {
      const status = await ask('STATUS', 'STATUS ')
      hasToken.value = /\bTOKEN=1\b/.test(status)
      mac.value = /\bMAC=([0-9a-f]{12})\b/.exec(status)?.[1] ?? null
    }
    if (mac.value) {
      const sent = result
      const offer = await exchangeEnvSensorWifi(mac.value, sent)
      if (sent) reported.value++
      if (result === sent) result = null
      if (offer) await sendWifi(offer)
    }
    error.value = null
  }
  catch (e) {
    error.value = (e as Error).message
  }
  finally {
    polling = false
  }
}

function start(): void {
  useSerialArbiter().register(ENV_SENSOR_DEVICE_KIND, {
    onOpen(port) {
      heldPort = port
      connected = true
      timer = setInterval(() => void poll(), ENV_POLL_MS)
      void poll()
    },
    onLine(line) {
      const got = parseEnvWifiResult(line)
      if (!got) return
      result = got
      void poll()
    },
    onClose() {
      connected = false
      heldPort = null
      hasToken.value = false
      clearInterval(timer)
      mac.value = null
      result = null
    },
  })
}

export function useEnvSensorSerial() {
  if (!initialized) {
    initialized = true
    enabled.value = localStorage.getItem(STORAGE_KEY) === 'on'
    if (enabled.value) start()
  }

  /** ポートを選んでもらい、この PC でつなぐ。選ばずに閉じたら何も変えない */
  async function connect(): Promise<void> {
    if (await useSerialArbiter().requestPort()) enable()
  }

  function enable(): void {
    enabled.value = true
    localStorage.setItem(STORAGE_KEY, 'on')
    start()
    useSerialArbiter().start(0)
  }

  /** つないだ端末に新しい鍵を入れて登録する */
  async function register(name: string): Promise<void> {
    if (!mac.value) throw new Error('端末がつながっていません')
    const token = Array.from(crypto.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2, '0')).join('')
    await registerEnvSensor(mac.value, name, token)
    await ask(`ENV TOKEN ${token}`, 'OK ENV')
    hasToken.value = true
  }

  /**
   * ポートを選んでもらい、ファームを書いて、そのままつなぐ。`confirm` は書く直前の確かめ
   * (MAC と、いま動いているファームの名乗り)
   */
  async function flash(confirm: (mac: string, running: string | null) => boolean): Promise<void> {
    if (flashing.value !== null) return
    let port: SerialPort
    try {
      port = await navigator.serial.requestPort({ filters: [{ usbVendorId: ARBITRATED_VID }] })
    }
    catch {
      return // 選ばずに閉じた
    }
    error.value = null
    if (isClaimedPort(port) && port !== heldPort) {
      error.value = 'その端末はほかの機能 (指静脈・警告デバイスなど) が使っています。環境センサーの端末を選んでください'
      return
    }
    flashing.value = 0
    try {
      // 新しい版への自動の読み込み直しで、書き込みの途中を切らない
      await holdReloadWhile(async () => {
        const firmware = await loadEnvFirmware()
        await useSerialArbiter().unregister(ENV_SENSOR_DEVICE_KIND)
        await flashEnvSensor(port, firmware, confirm, (p) => { flashing.value = p })
      })
    }
    catch (e) {
      error.value = `書き込めませんでした: ${(e as Error).message}`
    }
    finally {
      flashing.value = null
    }
    if (!error.value) enable()
  }

  /** この PC ではつながない */
  async function disconnect(): Promise<void> {
    enabled.value = false
    localStorage.setItem(STORAGE_KEY, 'off')
    await useSerialArbiter().unregister(ENV_SENSOR_DEVICE_KIND)
  }

  return { enabled: readonly(enabled), mac: readonly(mac), error: readonly(error), reported: readonly(reported), hasToken: readonly(hasToken), flashing: readonly(flashing), connect, disconnect, scanWifi, sendWifi, register, flash }
}
