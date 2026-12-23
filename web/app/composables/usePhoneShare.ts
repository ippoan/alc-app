import type { Adb } from '@yume-chan/adb'
import type { AdbScrcpyClient, AdbScrcpyOptionsLatest } from '@yume-chan/adb-scrcpy'
import type { WebCodecsVideoDecoder } from '@yume-chan/scrcpy-decoder-webcodecs'
import {
  DISABLE_USB_DEBUGGING, DUMP_SCREEN, OPEN_WIFI_QR_SCANNER, PHONE_STATUS_COMMANDS, READ_SIM_NUMBER, SCRCPY_SERVER_URL, WAKE_SCREEN,
  amStartError, findSyncButton, lastSyncedAt, phoneDeviceKey, parseLauncherComponent, parsePhoneStatus, parseSimNumber, phoneShareErrorText, resolveLauncherCommand, toPhonePoint, type PhoneStatus, type PhoneStep,
} from '~/utils/phone-share'
import {
  addCompanyPhoneEvent, listCompanyPhoneEvents, reportCompanyPhone, type ApiCompanyPhone, type ApiCompanyPhoneEvent,
} from '~/utils/api'
import { appendDiag } from '~/utils/serialDiagLog'

/** 状態を読み直す間隔 */
const STATUS_WATCH_MS = 20_000

/**
 * 会社の携帯を USB でつなぎ、画面を映して操作する (WebUSB の adb + scrcpy)。
 *
 * - パソコンに adb は要らない。ただし同じパソコンで adb や scrcpy が動いていると、携帯を取り合ってつながらない
 * - 携帯の側で USB デバッグをオンにし、最初の 1 回は「許可」を押す必要がある
 * - 映像は録らない。診断ログに残すのは段階と機種名だけ (電話番号・Wi-Fi の名前・パスワード・打った文字は残さない)
 */
export function usePhoneShare() {
  const phase = ref<'idle' | 'connecting' | 'authorizing' | 'starting' | 'live'>('idle')
  const error = ref('')
  const model = ref('')
  const status = ref<PhoneStatus | null>(null)
  /** 映像の上を最後に押した位置と結果 (試験用) */
  const lastTap = ref('')
  /** 携帯の側の scrcpy が最後に出した警告 (試験用) */
  const phoneLog = ref('')

  /** 台帳のこの携帯と、対処の記録 */
  const record = ref<ApiCompanyPhone | null>(null)
  const events = ref<ApiCompanyPhoneEvent[]>([])
  const recordError = ref('')
  let identity: { device_key: string, os_version: string, build: string } | null = null
  /** 携帯から読んだ電話番号。読めない機種は null で、手入力に頼る */
  let simNumber: string | null = null
  /** 最後に台帳へ書いた状態。変わっていなければ書かない */
  let reported = ''
  let watchTimer: ReturnType<typeof setInterval> | null = null

  let adb: Adb | null = null
  let client: AdbScrcpyClient<AdbScrcpyOptionsLatest<true>> | null = null
  let decoder: WebCodecsVideoDecoder | null = null
  let size = { width: 0, height: 0 }
  /** つなぎ直し・終了で古い後始末を無効にする印 */
  let session = 0

  async function stop(): Promise<void> {
    session++
    const [c, a, d] = [client, adb, decoder]
    client = null
    adb = null
    decoder = null
    if (watchTimer) clearInterval(watchTimer)
    watchTimer = null
    phase.value = 'idle'
    status.value = null
    model.value = ''
    record.value = null
    events.value = []
    recordError.value = ''
    identity = null
    simNumber = null
    reported = ''
    await c?.close().catch(() => {})
    d?.dispose()
    await a?.close().catch(() => {})
  }

  /** 押した操作の中から呼ぶ (Chrome が機器を選ぶ窓を出すのに要る) */
  async function start(canvas: HTMLCanvasElement): Promise<void> {
    if (phase.value !== 'idle') return
    error.value = ''
    phase.value = 'connecting'
    const mine = ++session
    try {
      const { AdbDaemonWebUsbDeviceManager } = await import('@yume-chan/adb-daemon-webusb')
      const manager = AdbDaemonWebUsbDeviceManager.BROWSER
      if (!manager) throw new Error('このブラウザは USB の携帯に対応していません。Chrome か Edge で開いてください')
      const device = await manager.requestDevice()
      if (!device) {
        phase.value = 'idle'
        return
      }
      const [{ Adb: AdbClass, AdbDaemonTransport }, { default: CredentialStore }] = await Promise.all([
        import('@yume-chan/adb'), import('@yume-chan/adb-credential-web'),
      ])
      const connection = await device.connect()
      phase.value = 'authorizing'
      appendDiag('[phone-share] USB を開いた。携帯の許可を待つ')
      adb = new AdbClass(await AdbDaemonTransport.authenticate({
        serial: device.serial, connection, credentialStore: new CredentialStore('alc-app'),
      }))
      if (mine !== session) return await closeStale()
      void adb.disconnected.then(() => {
        if (mine !== session) return
        appendDiag('[phone-share] 携帯が外れた')
        error.value = '携帯との接続が切れました'
        void stop()
      })
      phase.value = 'starting'
      const prop = async (key: string) => (await adb!.getProp(key)).trim()
      model.value = await prop('ro.product.model')
      identity = {
        device_key: await phoneDeviceKey(device.serial),
        os_version: await prop('ro.build.version.release'),
        build: await prop('ro.build.display.id'),
      }
      simNumber = parseSimNumber(await run(READ_SIM_NUMBER).catch(() => ''))
      appendDiag(`[phone-share] つながった ${model.value} (電話番号: ${simNumber ? '読めた' : '読めない'})`)
      await startMirror(canvas, mine)
      if (mine !== session) return
      phase.value = 'live'
      await refreshStatus()
      // 更新・設定は携帯の画面で押すので、終わったことは状態を読み直して知る (変わったときだけ台帳へ書く)
      watchTimer = setInterval(() => { void refreshStatus().catch(() => {}) }, STATUS_WATCH_MS)
    }
    catch (e) {
      if (mine !== session) return
      error.value = phoneShareErrorText(e)
      appendDiag(`[phone-share] 失敗 ${phase.value}: ${e instanceof Error ? `${e.name} ${e.message}` : String(e)}`)
      await stop()
    }
  }

  /** つながるのを待つ間に「やめる」を押された */
  async function closeStale(): Promise<void> {
    const a = adb
    adb = null
    await a?.close().catch(() => {})
  }

  async function startMirror(canvas: HTMLCanvasElement, mine: number): Promise<void> {
    const [{ AdbScrcpyClient: Client, AdbScrcpyOptionsLatest: Options }, { DefaultServerPath }, codecs, streams] = await Promise.all([
      import('@yume-chan/adb-scrcpy'), import('@yume-chan/scrcpy'),
      import('@yume-chan/scrcpy-decoder-webcodecs'), import('@yume-chan/stream-extra'),
    ])
    const res = await fetch(SCRCPY_SERVER_URL)
    if (!res.ok) throw new Error(`画面を映す部品が取れません (${res.status})`)
    const server = new Uint8Array(await res.arrayBuffer())
    await Client.pushServer(adb!, new streams.ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(server)
        c.close()
      },
    }))
    const started = await Client.start(adb!, DefaultServerPath, new Options({
      audio: false, control: true, clipboardAutosync: false, maxSize: 1280, maxFps: 30, videoBitRate: 4_000_000,
    }))
    if (mine !== session) {
      await started.close()
      return
    }
    client = started
    void started.output.pipeTo(new streams.WritableStream<string>({
      write: (line) => {
        console.debug('[phone-share] scrcpy', line)
        // 携帯がタップなどを断った理由はここにしか出ない
        if (/WARN|ERROR/.test(line)) phoneLog.value = line.slice(0, 160)
      },
    })).catch(() => {})
    const video = await started.videoStream
    if (!video) throw new Error('携帯から映像が来ません')
    // canvas は最初に使った描き方しか受けない。つなぎ直しで同じ canvas を使うので、WebGL が使えるかで変えず、いつもこれにする
    const renderer = new codecs.BitmapVideoFrameRenderer(canvas)
    decoder = new codecs.WebCodecsVideoDecoder({ codec: video.metadata.codec, renderer })
    size = { width: video.width, height: video.height }
    video.sizeChanged(s => { size = s })
    void video.stream.pipeTo(decoder.writable).catch((e) => {
      if (mine !== session) return
      error.value = `映像が止まりました (${e instanceof Error ? e.message : String(e)})`
      void stop()
    })
  }

  async function run(command: readonly string[]): Promise<string> {
    if (!adb) return ''
    return await adb.subprocess.noneProtocol.spawnWaitText(command)
  }

  async function refreshStatus(): Promise<void> {
    if (!adb) return
    const [manager, role, network, location] = await Promise.all([
      run(PHONE_STATUS_COMMANDS.manager), run(PHONE_STATUS_COMMANDS.role), run(PHONE_STATUS_COMMANDS.network),
      run(PHONE_STATUS_COMMANDS.location),
    ])
    if (!adb) return
    status.value = parsePhoneStatus({ manager, role, network, location })
    await report(null)
  }

  /** 台帳に今の状態を書く。失敗しても携帯の操作は続けられる */
  async function report(phoneNumber: string | null): Promise<void> {
    const s = status.value
    if (!identity || !s) return
    const state = JSON.stringify(s)
    if (state === reported && !phoneNumber) return
    await recorded(async () => {
      record.value = await reportCompanyPhone({
        ...identity!, model: model.value || '不明', phone_number: phoneNumber ?? simNumber,
        manager_version: s.managerVersion, redirect_set: s.redirectSet, wifi_connected: s.wifiConnected,
        connected: !reported,
      })
      reported = state
    })
  }

  /** 記録を書いて、履歴を読み直す */
  async function recorded(job: () => Promise<unknown>): Promise<boolean> {
    recordError.value = ''
    try {
      await job()
      if (record.value) events.value = await listCompanyPhoneEvents(record.value.id)
      return true
    }
    catch (e) {
      recordError.value = `記録できませんでした (${e instanceof Error ? e.message : String(e)})`
      return false
    }
  }

  const addMemo = (text: string) => recorded(async () => {
    if (!record.value) throw new Error('この携帯がまだ台帳にありません')
    await addCompanyPhoneEvent(record.value.id, 'memo', text)
  })

  /** いま映っている画面を PNG にする */
  async function screenshot(): Promise<Blob | null> {
    return await decoder?.snapshot() ?? null
  }

  /** 失敗しても接続は続ける (理由だけ出す) */
  async function guarded(job: () => Promise<unknown>): Promise<void> {
    error.value = ''
    try {
      await job()
    }
    catch (e) {
      error.value = `送れませんでした (${e instanceof Error ? e.message : String(e)})`
    }
  }

  /** 画面を開く。携帯が断ったら理由を投げる */
  async function openScreen(command: readonly string[]): Promise<void> {
    const failed = amStartError(await run(command))
    if (failed) throw new Error(failed)
  }

  /** 携帯の画面が `ok` になるまで読み直す (1 回に 2 秒ほどかかる) */
  async function waitScreen(ok: (xml: string) => boolean, ms: number): Promise<string | null> {
    const until = Date.now() + ms
    do {
      const xml = await run(DUMP_SCREEN)
      if (ok(xml)) return xml
      await new Promise(r => setTimeout(r, 500))
    } while (adb && Date.now() < until)
    return null
  }

  /** 開いている管理ツールの「同期」を押し、日時が変わるのを待つ */
  async function sync(): Promise<string> {
    const before = await waitScreen(xml => !!findSyncButton(xml), 15_000)
    if (!before) throw new Error('管理ツールの画面に「同期」が見つかりません。携帯のロックを外してから、もう一度押してください')
    const p = findSyncButton(before)!
    await run(['input', 'tap', String(p.x), String(p.y)])
    const old = lastSyncedAt(before)
    const changed = (xml: string) => !!lastSyncedAt(xml) && lastSyncedAt(xml) !== old
    // 押せていれば「同期中」になる (短く終わると日時だけが変わる)
    const reacted = await waitScreen(xml => xml.includes('同期中') || changed(xml), 10_000)
    if (!reacted) throw new Error('「同期」を押しましたが「同期中」になりません。携帯の画面を直接押して、動くか確かめてください')
    const after = changed(reacted) ? reacted : await waitScreen(changed, 60_000)
    if (!after) throw new Error(`「同期中」のまま終わりません (最後の同期: ${old || '不明'})。携帯の通信を確かめてください`)
    return `同期できました (${lastSyncedAt(after)})`
  }

  /** 手順の画面を開く。終わったことを伝える言葉があれば返す */
  async function openStep(step: PhoneStep): Promise<string> {
    let done = ''
    await guarded(async () => { done = await runStep(step) })
    return done
  }

  async function runStep(step: PhoneStep): Promise<string> {
    appendDiag(`[phone-share] ${step.label}`)
    if (step.launch) {
      const out = await run(resolveLauncherCommand(step.launch))
      const component = parseLauncherComponent(out, step.launch)
      if (!component) throw new Error(`携帯にアプリが見つかりません: ${out.trim().slice(0, 120)}`)
      // シェルが `$` を変数として読まないように囲む
      await openScreen(['am', 'start', '-n', `'${component}'`])
      const done = await sync()
      appendDiag('[phone-share] 同期できた')
      const phone = record.value
      if (phone) void recorded(() => addCompanyPhoneEvent(phone.id, 'synced', done.match(/\((.+)\)/)?.[1]))
      return done
    }
    else if (step.command) {
      await openScreen(step.command)
    }
    return ''
  }
  const openWifiScanner = () => guarded(() => openScreen(OPEN_WIFI_QR_SCANNER))

  /** USB デバッグをオフにして終わる。オフになると携帯から切れるので、答えを待たない */
  async function finish(): Promise<void> {
    appendDiag('[phone-share] USB デバッグをオフにして終わる')
    if (record.value) await recorded(() => addCompanyPhoneEvent(record.value!.id, 'debugging_off'))
    const off = run(DISABLE_USB_DEBUGGING).catch(() => {})
    await Promise.race([off, new Promise(r => setTimeout(r, 2000))])
    await stop()
  }

  /** 触る・動かす・離す (Android の MotionEvent: 0 = 押す / 1 = 離す / 2 = 動かす) */
  function touch(action: 0 | 1 | 2, pos: { x: number, y: number }, rect: DOMRect): void {
    if (!client?.controller || !size.width) {
      lastTap.value = `送れません (操作の口: ${client?.controller ? 'あり' : 'なし'}、映像: ${size.width}×${size.height})`
      return
    }
    const p = toPhonePoint(pos, rect, size)
    const sent = client.controller.injectTouch({
      action, pointerId: 0n, pointerX: p.x, pointerY: p.y,
      videoWidth: size.width, videoHeight: size.height,
      pressure: action === 1 ? 0 : 1, actionButton: 0, buttons: 0,
    })
    if (action !== 2) lastTap.value = `${action ? '離す' : '押す'} ${p.x},${p.y} / ${size.width}×${size.height} 送信中`
    void sent.then(() => {
      if (action === 1) lastTap.value = `タップ ${p.x},${p.y} / ${size.width}×${size.height} 送れた`
    }).catch((e) => { error.value = `タップを送れませんでした (${e instanceof Error ? e.message : String(e)})` })
  }

  /** 管理者の指 (映像に対する割合) */
  function touchAt(action: 0 | 1 | 2, p: { x: number, y: number }): void {
    touch(action, p, { left: 0, top: 0, width: 1, height: 1 } as DOMRect)
  }

  /** ホイール (下 = 正) を、その位置のスクロールにする */
  function scrollAt(p: { x: number, y: number }, d: number): void {
    if (!client?.controller || !size.width) return
    void client.controller.injectScroll({
      pointerX: Math.round(p.x * (size.width - 1)), pointerY: Math.round(p.y * (size.height - 1)),
      videoWidth: size.width, videoHeight: size.height, scrollX: 0, scrollY: d > 0 ? -1 : 1, buttons: 0,
    }).catch(() => {})
  }

  const wake = () => guarded(() => run(WAKE_SCREEN))

  /** 3 = ホーム / 4 = 戻る / 187 = 履歴 */
  async function key(keyCode: 3 | 4 | 187): Promise<void> {
    await guarded(async () => {
      for (const action of [0, 1] as const) {
        await client?.controller?.injectKeyCode({ action, keyCode, repeat: 0, metaState: 0 })
      }
    })
  }

  /** 携帯でいま選ばれている入力欄に打ち込む (英数字と記号だけ) */
  const typeText = (text: string) => guarded(async () => { await client?.controller?.injectText(text) })

  return {
    phase: readonly(phase), error: readonly(error), model: readonly(model), status: readonly(status),
    lastTap: readonly(lastTap), phoneLog: readonly(phoneLog),
    record: readonly(record), events: readonly(events), recordError: readonly(recordError),
    setPhoneNumber: (digits: string) => report(digits), addMemo, screenshot,
    start, stop, finish, touch, touchAt, scrollAt, key, wake, typeText, openStep, openWifiScanner, refreshStatus: () => guarded(refreshStatus),
  }
}
