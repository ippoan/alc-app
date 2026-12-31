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
import type { EnvWifiOffer, EnvWifiResult } from '~/types/env-sensor'
import { ENV_SENSOR_DEVICE_KIND } from '~/composables/useSerialArbiter'
import { exchangeEnvSensorWifi } from '~/utils/api'
import { requestWhenFree } from '~/utils/serial-request-when-free'

const STORAGE_KEY = 'alc-env-sensor'
export const ENV_POLL_MS = 30_000
const REPLY_TIMEOUT_MS = 5_000

const enabled = ref(false)
/** つながっている端末の MAC。未接続・まだ聞けていないときは null */
const mac = ref<string | null>(null)
const error = ref<string | null>(null)
/** 端末の結果をサーバーに伝えた回数 (画面が一覧を読み直すきっかけ) */
const reported = ref(0)

let initialized = false
let connected = false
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
function ask(line: string, prefix: string): Promise<string> {
  return requestWhenFree(() => useSerialArbiter().request(ENV_SENSOR_DEVICE_KIND, line, prefix, REPLY_TIMEOUT_MS), { intervalMs: 500, maxRetries: 12 })
}

/** 次の Wi-Fi を端末に渡す。試した結果は後から `EVT ENV_WIFI` で届く */
async function sendWifi(offer: EnvWifiOffer): Promise<void> {
  await ask(`ENV WIFI ${JSON.stringify(offer)}`, 'OK ENV')
}

async function poll(): Promise<void> {
  if (polling || !connected) return
  polling = true
  try {
    mac.value ??= /\bMAC=([0-9a-f]{12})\b/.exec(await ask('STATUS', 'STATUS '))?.[1] ?? null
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
    onOpen() {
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
    const arbiter = useSerialArbiter()
    if (!await arbiter.requestPort()) return
    enabled.value = true
    localStorage.setItem(STORAGE_KEY, 'on')
    start()
    arbiter.start(0)
  }

  /** この PC ではつながない */
  async function disconnect(): Promise<void> {
    enabled.value = false
    localStorage.setItem(STORAGE_KEY, 'off')
    await useSerialArbiter().unregister(ENV_SENSOR_DEVICE_KIND)
  }

  return { enabled: readonly(enabled), mac: readonly(mac), error: readonly(error), reported: readonly(reported), connect, disconnect, sendWifi }
}
