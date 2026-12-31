/**
 * 環境センサー端末 (Atom VoiceS3R) へ、ブラウザから USB で最初のファームを書く。
 *
 * イメージは alc-app-s3 の CI が Pages に置いたもの (`manifest-env.json`)。NVS (Wi-Fi・鍵) を避けて
 * 2 つに分けてあるので、書き直しても設定は消えない。2 回目以降の更新は端末が Wi-Fi で自分で取る。
 *
 * ★ 別の端末を消さないための確かめ: チップが ESP32-S3 で flash が 8MB (CoreS3 は 16MB、C6 は別のチップ) で
 * なければ断り、いま入っているファームの名乗りと MAC を `confirm` に渡して、よいと言われてから書く。
 * 使用中のポートを断るのは呼び出し側 (`useEnvSensorSerial`)
 */

/** 配布元 (ippoan/alc-app-s3 の Pages) */
const FIRMWARE_BASE = 'https://ippoan.github.io/alc-app-s3/'
const FLASH_SIZE = '8MB'
/** 書く前に、いま動いているファームの名乗りを待つ時間 */
const IDENTIFY_MS = 2500
/** ほかの探索 (arbiter のプローブは最長 8 秒) が開いている間、空くのを待つ */
const OPEN_RETRY_MS = 1000
const OPEN_TRIES = 10

export interface EnvFirmware {
  version: string
  parts: { data: Uint8Array, address: number }[]
}

async function get(path: string): Promise<Response> {
  const res = await fetch(new URL(path, FIRMWARE_BASE), { cache: 'no-store' })
  if (!res.ok) throw new Error(`ファームを取得できません (${res.status})`)
  return res
}

async function loadManifest() {
  return await (await get('manifest-env.json')).json() as { version: string, builds: { parts: { path: string, offset: number }[] }[] }
}

/** 配布中の版 */
export async function latestEnvVersion(): Promise<string> {
  return (await loadManifest()).version
}

/** 配布中のイメージを取る。読めない・ESP のイメージでないときは投げる */
export async function loadEnvFirmware(): Promise<EnvFirmware> {
  const manifest = await loadManifest()
  const parts = await Promise.all(manifest.builds[0]!.parts.map(async p => ({
    data: new Uint8Array(await (await get(p.path)).arrayBuffer()),
    address: p.offset,
  })))
  // 先頭 (bootloader) が ESP のイメージの印で始まること
  if (parts.find(p => p.address === 0)?.data[0] !== 0xE9) throw new Error('ファームの形が違います')
  return { version: manifest.version, parts }
}

/** いま動いているファームの名乗り (`DEVICE <kind> … FLAVOR=<語>`) の語。答えなければ null (新品・書き込みモード) */
async function identify(port: SerialPort): Promise<string | null> {
  for (let i = 1; ; i++) {
    try {
      await port.open({ baudRate: 115200 })
      break
    }
    catch (e) {
      if (i === OPEN_TRIES) throw e
      await new Promise(resolve => setTimeout(resolve, OPEN_RETRY_MS))
    }
  }
  const reader = port.readable!.getReader()
  const writer = port.writable!.getWriter()
  const timer = setTimeout(() => void reader.cancel(), IDENTIFY_MS)
  try {
    await writer.write(new TextEncoder().encode('\nDEVICE\n'))
    const decoder = new TextDecoder()
    let text = ''
    for (;;) {
      const { value, done } = await reader.read()
      if (done) return null
      text += decoder.decode(value, { stream: true })
      const m = /DEVICE (\S+) [^\n]*\n/.exec(text)
      if (m) return /FLAVOR=(\S+)/.exec(m[0])?.[1] ?? m[1]!
    }
  }
  finally {
    clearTimeout(timer)
    await reader.cancel()
    reader.releaseLock()
    writer.releaseLock()
    await port.close()
  }
}

/**
 * 書き込んで再起動させる。書いたら MAC、`confirm` で断られたら null。
 * `onProgress` は全体の 0〜100
 */
export async function flashEnvSensor(
  port: SerialPort,
  firmware: EnvFirmware,
  confirm: (mac: string, running: string | null) => boolean,
  onProgress: (percent: number) => void,
): Promise<string | null> {
  const { ESPLoader, Transport } = await import('esptool-js')
  const running = await identify(port)
  const transport = new Transport(port)
  try {
    const loader = new ESPLoader({
      transport,
      // native USB なので速度は効かない。同じ値にして、途中でポートを開き直させない
      baudrate: 115200,
      romBaudrate: 115200,
      terminal: { clean() {}, write() {}, writeLine() {} },
    })
    await loader.main()
    try {
      const size = await loader.detectFlashSize()
      if (loader.chip.CHIP_NAME !== 'ESP32-S3' || size !== FLASH_SIZE) {
        throw new Error(`環境センサー用の端末 (Atom VoiceS3R) ではありません (${loader.chip.CHIP_NAME}、${size})`)
      }
      const mac = (await loader.chip.readMac(loader)).replaceAll(':', '').toLowerCase()
      if (!confirm(mac, running)) return null
      const sizes = firmware.parts.map(p => p.data.length)
      const total = sizes.reduce((a, b) => a + b, 0)
      await loader.writeFlash({
        fileArray: firmware.parts,
        flashMode: 'keep',
        flashFreq: 'keep',
        flashSize: 'keep',
        eraseAll: false,
        compress: true,
        reportProgress: (index, written) => {
          const before = sizes.slice(0, index).reduce((a, b) => a + b, 0)
          onProgress(Math.min(100, Math.floor((before + written) / total * 100)))
        },
      })
      return mac
    }
    finally {
      // 断っても失敗しても、書き込みモードのまま置き去りにしない
      await loader.after('hard_reset')
    }
  }
  finally {
    await transport.disconnect()
  }
}

/** 書く直前の確かめ。いま何として動いている端末かを見せる */
export function confirmEnvFlash(target: string, running: string | null): boolean {
  const now = running === null
    ? 'いまのファームは分かりません (新品か、書き込みモードです)。'
    : running === 'env' ? '環境センサーのファームを書き直します。' : `いまは「${running}」として動いています。書くと、その機能は使えなくなります。`
  return confirm(`端末 ${target} に環境センサーのファームを書き込みます。\n${now}\nよろしいですか？`)
}
