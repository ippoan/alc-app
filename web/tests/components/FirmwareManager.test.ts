import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ref } from 'vue'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import type { FirmwareDevice } from '~/utils/api'
import FirmwareManager from '~/components/FirmwareManager.vue'
import AdminDashboard from '~/components/AdminDashboard.vue'
import BpNotifyManager from '~/components/BpNotifyManager.vue'
import TenkoFilingManager from '~/components/TenkoFilingManager.vue'
import TenkoOfficeManager from '~/components/TenkoOfficeManager.vue'
import { resetDeviceNames } from '~/composables/useDeviceNames'

// AdminDashboard は画面共有の知らせのために部屋の一覧を購読する。ここでは張らない
mockNuxtImport('useSysAdminScreenRooms', () => () => ({
  rooms: ref<string[]>([]),
  start: () => {},
  stop: () => {},
  reload: async () => true,
  token: () => null,
}))


// 管理者の画面のタブ「端末のファーム」(Refs ippoan/alc-app#403)。
// api の 2 関数は mock、manifest の fetch と confirm は stubGlobal。

const { listFirmwareDevices, updateFirmware, renameDevice, listCamHostKeys, listDeviceLabels, requestPageUpdate, requestPageReload, getVeinStudyCheck } = vi.hoisted(() => ({
  requestPageUpdate: vi.fn(),
  requestPageReload: vi.fn(),
  getVeinStudyCheck: vi.fn(),
  listFirmwareDevices: vi.fn(),
  updateFirmware: vi.fn(),
  renameDevice: vi.fn(),
  listCamHostKeys: vi.fn(),
  listDeviceLabels: vi.fn(),
}))
vi.mock('~/utils/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/utils/api')>()),
  listFirmwareDevices,
  updateFirmware,
  renameDevice,
  requestPageUpdate,
  requestPageReload,
  getVeinStudyCheck,
  listCamHostKeys,
  listDeviceLabels,
  getBpNotifySettings: vi.fn(async () => ({ employees: [] })),
  getLineworksUsers: vi.fn(async () => ({ users: [] })),
  getTenkoOffices: vi.fn(async () => ({ offices: [], vehicles: [], carins_bases: [] })),
  getEmployees: vi.fn(async () => []),
}))

const NOW = new Date('2026-10-01T03:00:00Z').getTime()
const MIN = 60_000

const MANIFESTS: Record<string, string | null> = {
  'manifest.json': '1.2.0',
  'manifest-wifi.json': '1.3.0',
  'manifest-dev.json': null, // 取れない
  // 指静脈端末 (timecard-station の 3 flavor。Refs ippoan/alc-app-s3#352)
  'manifest-timecard-station.json': '0.5.0',
  'manifest-timecard-vein-r12-b.json': '0.6.0',
  'manifest-timecard-vein-gps.json': null,
}

function stubFetch() {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const key = Object.keys(MANIFESTS).find(k => url.endsWith(`/${k}`))!
    const version = MANIFESTS[key]
    if (version === null) return { ok: false, json: async () => ({}) }
    return { ok: true, json: async () => ({ version }) }
  }))
}

function dev(over: Partial<FirmwareDevice> = {}): FirmwareDevice {
  return {
    device_id: 'devaaaaa-bbbb',
    label: 'ロビー',
    kind: 'cores3',
    board: 'cores3',
    flavor: 'cores3',
    version: '1.0.0',
    phase: 'idle',
    reported_at_ms: NOW - MIN,
    ...over,
  }
}

const flush = async () => {
  for (let i = 0; i < 6; i++) await Promise.resolve()
}

async function mountManager(devices: FirmwareDevice[] = [dev()]) {
  listFirmwareDevices.mockResolvedValue({ devices })
  const wrapper = await mountSuspended(FirmwareManager)
  await vi.advanceTimersByTimeAsync(0)
  await flush()
  return wrapper
}

const rows = (w: Awaited<ReturnType<typeof mountManager>>) => w.findAll('[data-testid="firmware-row"]')
// 端末名の欄は「名前を変える」ボタンも持つので、名前の部分だけを読む
const col = (row: ReturnType<ReturnType<typeof rows>['at']>, name: string) =>
  (name === 'name' ? row!.find('[data-testid="firmware-name"]') : row!.find(`[data-col="${name}"]`)).text()
const button = (row: ReturnType<ReturnType<typeof rows>['at']>) => row!.find('[data-testid="firmware-update"]')

describe('FirmwareManager', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'Date'] })
    vi.setSystemTime(NOW)
    vi.clearAllMocks()
    // 名前の表 (useDeviceNames) は module に覚えるので、テストごとに捨てて引き直させる
    resetDeviceNames()
    listCamHostKeys.mockResolvedValue({ keys: [], names: [] })
    listDeviceLabels.mockResolvedValue({ devices: [] })
    stubFetch()
    vi.stubGlobal('confirm', vi.fn(() => true))
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  describe('一覧の引き直し', () => {
    it('mount で 1 回引き、10 秒ごとに引き直し、unmount で止まる', async () => {
      const wrapper = await mountManager()
      expect(listFirmwareDevices).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(10_000)
      expect(listFirmwareDevices).toHaveBeenCalledTimes(2)
      await vi.advanceTimersByTimeAsync(10_000)
      expect(listFirmwareDevices).toHaveBeenCalledTimes(3)
      wrapper.unmount()
      await vi.advanceTimersByTimeAsync(60_000)
      expect(listFirmwareDevices).toHaveBeenCalledTimes(3)
    })

    it('前の回が返っていない間は重ねて呼ばない', async () => {
      let resolve!: (v: { devices: FirmwareDevice[] }) => void
      listFirmwareDevices.mockReturnValue(new Promise((r) => { resolve = r }))
      const wrapper = await mountSuspended(FirmwareManager)
      await vi.advanceTimersByTimeAsync(30_000)
      expect(listFirmwareDevices).toHaveBeenCalledTimes(1)
      resolve({ devices: [] })
      await vi.advanceTimersByTimeAsync(10_000)
      expect(listFirmwareDevices).toHaveBeenCalledTimes(2)
      wrapper.unmount()
    })

    it('最新の版は 5 分ごとに引き直す', async () => {
      const wrapper = await mountManager()
      const calls = () => (fetch as ReturnType<typeof vi.fn>).mock.calls.length
      // CoreS3 の 3 flavor + 指静脈端末の 3 flavor
      expect(calls()).toBe(6)
      expect((fetch as ReturnType<typeof vi.fn>).mock.calls[0]![1]).toEqual({ cache: 'no-store' })
      await vi.advanceTimersByTimeAsync(5 * MIN)
      expect(calls()).toBe(12)
      wrapper.unmount()
    })
  })

  describe('列', () => {
    it('label が在る行 / null の行 (device_id の先頭 8 文字)', async () => {
      const wrapper = await mountManager([
        dev({ device_id: 'aaaaaaaa-1', label: 'ロビー' }),
        dev({ device_id: 'bbbbbbbb-2', label: null }),
      ])
      // 名前順なので英字の行が先
      expect(col(rows(wrapper)[0], 'name')).toBe('bbbbbbbb')
      expect(col(rows(wrapper)[1], 'name')).toBe('ロビー')
      wrapper.unmount()
    })

    it('★ 行は名前順 (数字は数として比べる)。名前が同じなら device_id の順 (Refs ippoan/alc-app#813)', async () => {
      const wrapper = await mountManager([
        dev({ device_id: 'c', label: '北九州 10' }),
        dev({ device_id: 'b2', label: '北九州 2' }),
        dev({ device_id: 'b1', label: '北九州 2' }),
        dev({ device_id: 'a', label: '長崎' }),
      ])
      expect(rows(wrapper).map(r => col(r, 'name'))).toEqual(['長崎', '北九州 2', '北九州 2', '北九州 10'])
      expect(rows(wrapper).map(r => r.find('[data-testid="firmware-device-id"]').text())).toEqual(['a', 'b1', 'b2', 'c'])
      wrapper.unmount()
    })

    it('種類は報告の kind / flavor (flavor が無ければ -)', async () => {
      const wrapper = await mountManager([
        dev({ device_id: 'a1' }),
        dev({ device_id: 'a2', board: undefined, flavor: undefined }),
        dev({ device_id: 'alarm-0123456789abcdef', kind: 'timecard', board: undefined, flavor: 'timecard-vein' }),
      ])
      expect(col(rows(wrapper)[0], 'kind')).toBe('cores3 / cores3')
      expect(col(rows(wrapper)[1], 'kind')).toBe('cores3 / -')
      expect(col(rows(wrapper)[2], 'kind')).toBe('timecard / timecard-vein')
      wrapper.unmount()
    })

    it('★ 指静脈端末 (kind: timecard): label も鍵のラベルも無ければ「Vein Station <指紋 8 字>」、最新の版は timecard-station の manifest から引き、更新は id 1 台宛て (Refs ippoan/alc-app-s3#352)', async () => {
      vi.stubGlobal('confirm', vi.fn(() => true))
      updateFirmware.mockResolvedValue({ sent: 1 })
      const wrapper = await mountManager([
        dev({ device_id: 'alarm-0123456789abcdef', label: null, kind: 'timecard', board: undefined, flavor: 'timecard-vein', version: '0.5.9' }),
        dev({ device_id: 'alarm-fedcba9876543210', label: '事務所の指静脈', kind: 'timecard', board: undefined, flavor: 'timecard-station', version: '0.5.0' }),
      ])
      expect(col(rows(wrapper)[0], 'name')).toBe('Vein Station 01234567')
      expect(col(rows(wrapper)[1], 'name')).toBe('事務所の指静脈')
      // 見分け用に id 全体を title に残す
      expect(rows(wrapper)[0]!.find('[data-col="name"]').attributes('title')).toBe('alarm-0123456789abcdef')
      expect(col(rows(wrapper)[0], 'latest')).toBe('0.6.0')
      expect(col(rows(wrapper)[1], 'latest')).toBe('0.5.0')
      // 版が同じ行は押せない
      expect(button(rows(wrapper)[1]).attributes('disabled')).toBeDefined()
      await button(rows(wrapper)[0]).trigger('click')
      expect(updateFirmware).toHaveBeenCalledTimes(1)
      expect(updateFirmware).toHaveBeenCalledWith('alarm-0123456789abcdef')
      wrapper.unmount()
    })

    it('端末の名前: label が在ればそれ / 無ければ機体の鍵のラベル (失効は「(失効)」付き) / どちらも無ければ Vein Station <指紋 8 字> (Refs ippoan/alc-app-s3#352)', async () => {
      listCamHostKeys.mockResolvedValue({ keys: [], names: [
        { device_id: 'alarm:1111111111111111', label: '鍵のラベル (無視される)' },
        { device_id: 'alarm:2222222222222222', label: '2 階の指静脈' },
        { device_id: 'alarm:3333333333333333', label: '旧事務所', revoked: true },
      ] })
      const vein = (device_id: string, label: string | null) => dev({ device_id, label, kind: 'timecard', board: undefined, flavor: 'timecard-station' })
      const wrapper = await mountManager([
        vein('alarm-1111111111111111', '登録簿のラベル'),
        vein('alarm-2222222222222222', null),
        vein('alarm-3333333333333333', null),
        vein('alarm-4444444444444444', null),
        dev({ device_id: 'timecard-no-key', label: null, kind: 'timecard' }),
      ])
      expect(rows(wrapper).map(r => col(r, 'name'))).toEqual([
        '2 階の指静脈', 'timecard-no-key', 'Vein Station 44444444', '旧事務所 (失効)', '登録簿のラベル',
      ])
      wrapper.unmount()
    })

    it('現在の版: version が無ければ「不明 (古い版)」', async () => {
      const wrapper = await mountManager([dev({ device_id: 'a1' }), dev({ device_id: 'a2', version: undefined })])
      expect(col(rows(wrapper)[0], 'version')).toBe('1.0.0')
      expect(col(rows(wrapper)[1], 'version')).toBe('不明 (古い版)')
      wrapper.unmount()
    })

    it('最新の版: flavor ごと / 取れない flavor・flavor 無し・表に無い flavor は -', async () => {
      const wrapper = await mountManager([
        dev({ device_id: 'a1', flavor: 'cores3' }),
        dev({ device_id: 'a2', flavor: 'cores3-wifi' }),
        dev({ device_id: 'a3', flavor: 'cores3-dev' }),
        dev({ device_id: 'a4', flavor: undefined }),
        dev({ device_id: 'a5', flavor: 'unknown' }),
      ])
      expect(rows(wrapper).map(r => col(r, 'latest'))).toEqual(['1.2.0', '1.3.0', '-', '-', '-'])
      wrapper.unmount()
    })

    it('manifest が例外・version が文字列でないときも行は壊れない', async () => {
      vi.stubGlobal('fetch', vi.fn()
        .mockRejectedValueOnce(new Error('network'))
        .mockResolvedValueOnce({ ok: true, json: async () => ({ version: 3 }) })
        .mockResolvedValueOnce({ ok: true, json: async () => ({ version: '9.9.9' }) }))
      const wrapper = await mountManager([dev({ device_id: 'a1', flavor: 'cores3' }), dev({ device_id: 'a2', flavor: 'cores3-dev' })])
      expect(rows(wrapper).map(r => col(r, 'latest'))).toEqual(['-', '9.9.9'])
      wrapper.unmount()
    })

    it('最終報告は ja-JP の日時', async () => {
      const wrapper = await mountManager([dev()])
      const expected = new Date(NOW - MIN).toLocaleString('ja-JP', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
      expect(col(rows(wrapper)[0], 'reported')).toBe(expected)
      wrapper.unmount()
    })
  })

  describe('状態', () => {
    const status = async (over: Partial<FirmwareDevice>) => {
      const wrapper = await mountManager([dev(over)])
      // 状態の文言だけ (前回の結果の行は別の test で見る)
      const text = rows(wrapper)[0]!.find('[data-testid="firmware-status"]').text()
      wrapper.unmount()
      return text
    }

    it('応答なし: 10 分以上古い報告は phase に関係なく最優先', async () => {
      expect(await status({ phase: 'writing', reported_at_ms: NOW - 10 * MIN })).toBe('応答なし')
      expect(await status({ phase: 'done', reported_at_ms: NOW - 11 * MIN })).toBe('応答なし')
      expect(await status({ phase: 'idle', reported_at_ms: NOW - 10 * MIN + 1 })).toBe('待機中')
    })

    it('idle / 更新中は段ごと (進み具合の数があれば %) / done (Refs ippoan/alc-app#813)', async () => {
      expect(await status({ phase: 'idle' })).toBe('待機中')
      expect(await status({ phase: 'downloading' })).toBe('取得中')
      expect(await status({ phase: 'writing' })).toBe('書き込み中')
      expect(await status({ phase: 'rebooting' })).toBe('再起動中')
      expect(await status({ phase: 'confirming' })).toBe('確かめ中')
      expect(await status({ phase: 'writing', pct: 42 })).toBe('書き込み中 42%')
      expect(await status({ phase: 'downloading', pct: 0 })).toBe('取得中 0%')
      expect(await status({ phase: 'done' })).toBe('更新しました')
    })

    it('★ 合図待ち: 待機中で、前回の結果より後に合図が出ていて 15 分以内 (Refs ippoan/alc-app#813)', async () => {
      const WAIT = '合図待ち (キオスクが待機画面になると始まります)'
      expect(await status({ phase: 'idle', requested_at_ms: NOW - MIN })).toBe(WAIT)
      expect(await status({ phase: 'idle', requested_at_ms: NOW - 15 * MIN + 1 })).toBe(WAIT)
      // 15 分を過ぎたら待機中に戻す
      expect(await status({ phase: 'idle', requested_at_ms: NOW - 15 * MIN })).toBe('待機中')
      // 前回の結果が合図より新しければ (もう終わった) 待機中
      expect(await status({ phase: 'idle', requested_at_ms: NOW - 3 * MIN, last_outcome: { phase: 'done', at_ms: NOW - 2 * MIN } })).toBe('待機中')
      expect(await status({ phase: 'idle', requested_at_ms: NOW - 2 * MIN, last_outcome: { phase: 'done', at_ms: NOW - 3 * MIN } })).toBe(WAIT)
      // 更新中・結果の行は合図があっても段・結果を出す。応答なしが最優先
      expect(await status({ phase: 'writing', requested_at_ms: NOW - MIN })).toBe('書き込み中')
      expect(await status({ phase: 'idle', requested_at_ms: NOW - MIN, reported_at_ms: NOW - 11 * MIN })).toBe('応答なし')
    })

    it('★ 前回の結果を状態の下に出す。今の状態が結果のとき・前回が無いときは出さない (Refs ippoan/alc-app#813)', async () => {
      const at = NOW - 5 * MIN
      const time = new Date(at).toLocaleString('ja-JP', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
      const lastOf = async (over: Partial<FirmwareDevice>) => {
        const wrapper = await mountManager([dev(over)])
        const p = rows(wrapper)[0]!.find('[data-testid="firmware-last-outcome"]')
        const text = p.exists() ? p.text() : null
        const st = rows(wrapper)[0]!.find('[data-testid="firmware-status"]').text()
        wrapper.unmount()
        return [st, text]
      }
      expect(await lastOf({ phase: 'idle', last_outcome: { phase: 'done', at_ms: at } })).toEqual(['待機中', `前回: 更新しました — ${time}`])
      expect(await lastOf({ phase: 'idle', last_outcome: { phase: 'failed', reason: 'crc', at_ms: at } })).toEqual(['待機中', `前回: 失敗 (crc) — ${time}`])
      expect(await lastOf({ phase: 'writing', last_outcome: { phase: 'skipped', reason: 'busy', at_ms: at } })).toEqual(['書き込み中', `前回: 更新しませんでした: 使用中でした — ${time}`])
      expect(await lastOf({ phase: 'failed', reason: 'crc', last_outcome: { phase: 'failed', reason: 'crc', at_ms: at } })).toEqual(['失敗 (crc)', null])
      expect(await lastOf({ phase: 'idle' })).toEqual(['待機中', null])
    })

    it('failed: reason が在れば括弧で添える', async () => {
      expect(await status({ phase: 'failed', reason: 'crc' })).toBe('失敗 (crc)')
      expect(await status({ phase: 'failed' })).toBe('失敗')
    })

    it('skipped: 画面からの更新を受けられない版 (reflash_needed) は、書き直しが要ると出す (Refs ippoan/alc-app#425)', async () => {
      expect(await status({ phase: 'skipped', reason: 'reflash_needed' })).toBe('更新しませんでした: 配布ページからの書き直しが必要です')
    })

    it('skipped: 理由 4 つ + 未知の理由 + 理由なし', async () => {
      expect(await status({ phase: 'skipped', reason: 'up_to_date' })).toBe('更新しませんでした: 最新です')
      expect(await status({ phase: 'skipped', reason: 'busy' })).toBe('更新しませんでした: 使用中でした')
      expect(await status({ phase: 'skipped', reason: 'unsupported' })).toBe('更新しませんでした: 対象外の機種です')
      expect(await status({ phase: 'skipped', reason: 'flavor_mismatch' })).toBe('更新しませんでした: 対象外の種類です')
      expect(await status({ phase: 'skipped', reason: 'other_reason' })).toBe('更新しませんでした: other_reason')
      expect(await status({ phase: 'skipped' })).toBe('更新しませんでした: 理由なし')
    })
  })

  describe('「更新する」の押せる条件', () => {
    it('押せる: 版が違い、応答があり、更新中でなく、最新の版が分かる', async () => {
      const wrapper = await mountManager([dev()])
      expect(button(rows(wrapper)[0]).attributes('disabled')).toBeUndefined()
      wrapper.unmount()
    })

    it('押せない: 版が同じ / 応答なし / 更新中 / version 無し / 最新の版が不明', async () => {
      const wrapper = await mountManager([
        dev({ device_id: 'a1', version: '1.2.0' }),
        dev({ device_id: 'a2', reported_at_ms: NOW - 20 * MIN }),
        dev({ device_id: 'a3', phase: 'writing' }),
        dev({ device_id: 'a4', version: undefined }),
        dev({ device_id: 'a5', flavor: 'cores3-dev' }),
      ])
      for (const r of rows(wrapper)) expect(button(r).attributes('disabled')).toBeDefined()
      wrapper.unmount()
    })

    it('版の大小は見ない (最新より新しくても不一致なら押せる)', async () => {
      const wrapper = await mountManager([dev({ version: '9.0.0' })])
      expect(button(rows(wrapper)[0]).attributes('disabled')).toBeUndefined()
      wrapper.unmount()
    })
  })

  describe('「更新する」を押す', () => {
    it('confirm をキャンセルしたら updateFirmware を呼ばない', async () => {
      vi.stubGlobal('confirm', vi.fn(() => false))
      const wrapper = await mountManager([dev()])
      await button(rows(wrapper)[0]).trigger('click')
      expect(confirm).toHaveBeenCalledWith('ロビー を 1.2.0 に更新します。よろしいですか?')
      expect(updateFirmware).not.toHaveBeenCalled()
      wrapper.unmount()
    })

    it('disabled の属性を外して click されても、条件を満たさない行 / busy の行は confirm も updateFirmware も呼ばない', async () => {
      let resolve!: (v: { sent: number }) => void
      updateFirmware.mockReturnValue(new Promise((r) => { resolve = r }))
      const wrapper = await mountManager([
        dev({ device_id: 'a1', version: '1.2.0' }), // 版が同じ = 押せない
        dev({ device_id: 'a2' }),
      ])
      const enable = (i: number) => (rows(wrapper)[i]!.find('[data-testid="firmware-update"]').element as HTMLButtonElement).removeAttribute('disabled')

      enable(0)
      await button(rows(wrapper)[0]).trigger('click')
      expect(confirm).not.toHaveBeenCalled()
      expect(updateFirmware).not.toHaveBeenCalled()

      await button(rows(wrapper)[1]).trigger('click') // 1 回目: 送る (busy になる)
      expect(updateFirmware).toHaveBeenCalledTimes(1)
      enable(1)
      await button(rows(wrapper)[1]).trigger('click') // busy の間は 2 回目を送らない
      expect(confirm).toHaveBeenCalledTimes(1)
      expect(updateFirmware).toHaveBeenCalledTimes(1)
      resolve({ sent: 1 })
      await flush()
      wrapper.unmount()
    })

    it('OK なら device_id で 1 回呼び、呼んでいる間その行だけ disabled', async () => {
      let resolve!: (v: { sent: number }) => void
      updateFirmware.mockReturnValue(new Promise((r) => { resolve = r }))
      const wrapper = await mountManager([dev({ device_id: 'a1' }), dev({ device_id: 'a2' })])
      await button(rows(wrapper)[0]).trigger('click')
      expect(updateFirmware).toHaveBeenCalledTimes(1)
      expect(updateFirmware).toHaveBeenCalledWith('a1')
      expect(button(rows(wrapper)[0]).attributes('disabled')).toBeDefined()
      expect(button(rows(wrapper)[1]).attributes('disabled')).toBeUndefined()
      resolve({ sent: 1 })
      await flush()
      await wrapper.vm.$nextTick()
      expect(button(rows(wrapper)[0]).attributes('disabled')).toBeUndefined()
      wrapper.unmount()
    })
  })

  describe('押した直後の合図待ち (Refs ippoan/alc-app#813)', () => {
    it('★ 届いた (sent > 0) ら次の読み込みを待たずに合図待ち。届かなかった (sent: 0) ら待機中のまま', async () => {
      const wrapper = await mountManager([dev({ device_id: 'a1', label: 'A' }), dev({ device_id: 'a2', label: 'B' })])
      updateFirmware.mockResolvedValueOnce({ sent: 1 }).mockResolvedValueOnce({ sent: 0 })
      await button(rows(wrapper)[0]).trigger('click')
      await flush()
      await button(rows(wrapper)[1]).trigger('click')
      await flush()
      await wrapper.vm.$nextTick()
      const st = rows(wrapper).map(r => r.find('[data-testid="firmware-status"]').text())
      expect(st).toEqual(['合図待ち (キオスクが待機画面になると始まります)', '待機中'])
      wrapper.unmount()
    })
  })

  describe('Vein Station をまとめて更新 (Refs ippoan/alc-app#813)', () => {
    const bulk = (w: Awaited<ReturnType<typeof mountManager>>) => w.find('[data-testid="firmware-update-all-vein"]')
    const notice = (w: Awaited<ReturnType<typeof mountManager>>) => w.find('[data-testid="firmware-notice"]')
    const vein = (device_id: string, label: string, over: Partial<FirmwareDevice> = {}) =>
      dev({ device_id, label, kind: 'timecard', board: undefined, flavor: 'timecard-station', ...over })

    it('★ 対象は指静脈端末で更新できる行だけ (CoreS3・応答なし・更新中・最新は除く)。名前を並べて確かめ、1 台ずつ device_id で呼ぶ', async () => {
      updateFirmware.mockResolvedValue({ sent: 1 })
      const wrapper = await mountManager([
        vein('alarm-b', 'B'),
        vein('alarm-a', 'A'),
        dev({ device_id: 'cores3-1', label: 'CoreS3' }),
        vein('alarm-stale', '応答なし', { reported_at_ms: NOW - 11 * MIN }),
        vein('alarm-busy', '更新中', { phase: 'writing' }),
        vein('alarm-latest', '最新', { version: '0.5.0' }),
      ])
      expect(bulk(wrapper).text()).toBe('Vein Station をまとめて更新 (2 台)')
      await bulk(wrapper).trigger('click')
      await flush()
      await wrapper.vm.$nextTick()
      expect(confirm).toHaveBeenCalledWith('次の Vein Station 2 台を最新の版に更新します。よろしいですか?\nA\nB')
      expect(updateFirmware.mock.calls).toEqual([['alarm-a'], ['alarm-b']])
      // device_id 無しの合図は出さない
      expect(updateFirmware.mock.calls.every(c => typeof c[0] === 'string' && c[0])).toBe(true)
      expect(notice(wrapper).text()).toBe('2 台に合図を送りました')
      // 送った行は合図待ちになり、対象から外れない (版はまだ古い) が、状態で分かる
      const st = rows(wrapper).filter(r => ['A', 'B'].includes(col(r, 'name'))).map(r => r.find('[data-testid="firmware-status"]').text())
      expect(st).toEqual(['合図待ち (キオスクが待機画面になると始まります)', '合図待ち (キオスクが待機画面になると始まります)'])
      wrapper.unmount()
    })

    it('対象 0 台なら押せず、押されても (属性を外しても) 何も呼ばない', async () => {
      const wrapper = await mountManager([dev(), vein('alarm-latest', '最新', { version: '0.5.0' })])
      expect(bulk(wrapper).text()).toBe('Vein Station をまとめて更新 (0 台)')
      expect(bulk(wrapper).attributes('disabled')).toBeDefined()
      ;(bulk(wrapper).element as HTMLButtonElement).disabled = false
      await bulk(wrapper).trigger('click')
      expect(confirm).not.toHaveBeenCalled()
      expect(updateFirmware).not.toHaveBeenCalled()
      wrapper.unmount()
    })

    it('confirm をキャンセルしたら呼ばない', async () => {
      vi.mocked(confirm).mockReturnValue(false)
      const wrapper = await mountManager([vein('alarm-a', 'A')])
      await bulk(wrapper).trigger('click')
      expect(updateFirmware).not.toHaveBeenCalled()
      wrapper.unmount()
    })

    it('★ 一部失敗 (例外 / 開いているキオスク無し) は名前を添え、残りは続ける。送っている間はボタンを押せない', async () => {
      let resolveFirst!: (v: { sent: number }) => void
      updateFirmware
        .mockReturnValueOnce(new Promise((r) => { resolveFirst = r }))
        .mockRejectedValueOnce(new Error('boom'))
        .mockResolvedValueOnce({ sent: 0 })
      const wrapper = await mountManager([vein('alarm-a', 'A'), vein('alarm-b', 'B'), vein('alarm-c', 'C')])
      await bulk(wrapper).trigger('click')
      await wrapper.vm.$nextTick()
      expect(bulk(wrapper).attributes('disabled')).toBeDefined()
      // 送っている最中にもう一度押されても重ねない
      ;(bulk(wrapper).element as HTMLButtonElement).disabled = false
      await bulk(wrapper).trigger('click')
      expect(updateFirmware).toHaveBeenCalledTimes(1)
      resolveFirst({ sent: 1 })
      await flush()
      await flush()
      await wrapper.vm.$nextTick()
      expect(updateFirmware.mock.calls).toEqual([['alarm-a'], ['alarm-b'], ['alarm-c']])
      expect(notice(wrapper).text()).toBe('1 台に合図を送りました (失敗 2 台: B、C)')
      wrapper.unmount()
    })
  })

  describe('結果の文言', () => {
    const notice = (w: Awaited<ReturnType<typeof mountManager>>) => w.find('[data-testid="firmware-notice"]')

    async function press(wrapper: Awaited<ReturnType<typeof mountManager>>) {
      await button(rows(wrapper)[0]).trigger('click')
      await flush()
      await wrapper.vm.$nextTick()
    }

    it('sent: 0', async () => {
      updateFirmware.mockResolvedValue({ sent: 0 })
      const wrapper = await mountManager()
      await press(wrapper)
      expect(notice(wrapper).text()).toBe('開いているキオスクがありません。キオスクの画面を開いてから、もう一度押してください。')
      wrapper.unmount()
    })

    it('sent: 2 は台数を画面に出さない', async () => {
      updateFirmware.mockResolvedValue({ sent: 2 })
      const wrapper = await mountManager()
      await press(wrapper)
      expect(notice(wrapper).text()).toBe('合図を送りました。キオスクが待機画面のときに更新が始まります。')
      expect(notice(wrapper).text()).not.toContain('2')
      wrapper.unmount()
    })

    it('403 + dev_token_write_forbidden', async () => {
      updateFirmware.mockRejectedValue(Object.assign(new Error('API エラー (403): {"error":"dev_token_write_forbidden"}'), { status: 403 }))
      const wrapper = await mountManager()
      await press(wrapper)
      expect(notice(wrapper).text()).toBe('確認用のログインでは更新できません。')
      wrapper.unmount()
    })

    it('それ以外の失敗は message をそのまま出す (403 でも本文が違えば)', async () => {
      updateFirmware.mockRejectedValueOnce(Object.assign(new Error('API エラー (403): forbidden'), { status: 403 }))
      const wrapper = await mountManager()
      await press(wrapper)
      expect(notice(wrapper).text()).toBe('API エラー (403): forbidden')
      updateFirmware.mockRejectedValueOnce(new Error('API エラー (500): boom'))
      await press(wrapper)
      expect(notice(wrapper).text()).toBe('API エラー (500): boom')
      wrapper.unmount()
    })

    it('10 秒で消える', async () => {
      updateFirmware.mockResolvedValue({ sent: 1 })
      const wrapper = await mountManager()
      await press(wrapper)
      expect(notice(wrapper).exists()).toBe(true)
      await vi.advanceTimersByTimeAsync(10_000)
      expect(notice(wrapper).exists()).toBe(false)
      wrapper.unmount()
    })

    it('続けて押したら前の消去の timer を引き継がず新しい文言が 10 秒残る', async () => {
      updateFirmware.mockResolvedValue({ sent: 1 })
      const wrapper = await mountManager()
      await press(wrapper)
      await vi.advanceTimersByTimeAsync(6_000)
      await press(wrapper)
      await vi.advanceTimersByTimeAsync(6_000)
      expect(notice(wrapper).exists()).toBe(true)
      await vi.advanceTimersByTimeAsync(4_000)
      expect(notice(wrapper).exists()).toBe(false)
      wrapper.unmount()
    })
  })

  describe('「名前を変える」(Refs ippoan/alc-app-s3#352)', () => {
    const q = (row: ReturnType<ReturnType<typeof rows>['at']>, id: string) => row!.find(`[data-testid="${id}"]`)

    it('★ 押すとその行だけ入力になり、今の名前が入る。保存で renameDevice → 名前の表と一覧を引き直す', async () => {
      renameDevice.mockResolvedValue({ ok: true, device_id: 'a1', label: '倉庫' })
      const wrapper = await mountManager([dev({ device_id: 'a1', label: 'ロビー' }), dev({ device_id: 'a2', label: '事務所' })])
      await q(rows(wrapper)[0], 'firmware-rename').trigger('click')
      expect(q(rows(wrapper)[0], 'firmware-rename-form').exists()).toBe(true)
      expect(q(rows(wrapper)[1], 'firmware-rename-form').exists()).toBe(false)
      const input = q(rows(wrapper)[0], 'firmware-rename-input')
      expect((input.element as HTMLInputElement).value).toBe('ロビー')
      await input.setValue('  倉庫 ')
      const listCalls = listFirmwareDevices.mock.calls.length
      const labelCalls = listDeviceLabels.mock.calls.length
      listFirmwareDevices.mockResolvedValue({ devices: [dev({ device_id: 'a1', label: '倉庫' }), dev({ device_id: 'a2', label: '事務所' })] })
      await q(rows(wrapper)[0], 'firmware-rename-form').trigger('submit')
      await flush()
      expect(renameDevice).toHaveBeenCalledWith('a1', '倉庫')
      expect(listFirmwareDevices.mock.calls.length).toBe(listCalls + 1)
      expect(listDeviceLabels.mock.calls.length).toBe(labelCalls + 1)
      await wrapper.vm.$nextTick()
      expect(wrapper.find('[data-testid="firmware-rename-form"]').exists()).toBe(false)
      // 名前が変わると並びも変わる (事務所 → 倉庫)
      expect(rows(wrapper).map(r => col(r, 'name'))).toEqual(['事務所', '倉庫'])
      wrapper.unmount()
    })

    it('鍵の端末 (alarm-) は鍵のラベルを「(失効)」抜きで入れる。名前が無ければ空', async () => {
      listCamHostKeys.mockResolvedValue({ keys: [], names: [{ device_id: 'alarm:0123456789abcdef', label: '事務所の指静脈', revoked: true }] })
      // 名前順で zzzzzzzz の行が先、鍵の端末が後
      const wrapper = await mountManager([
        dev({ device_id: 'zzzzzzzz-1', label: null }),
        dev({ device_id: 'alarm-0123456789abcdef', label: null, kind: 'timecard' }),
      ])
      await q(rows(wrapper)[1], 'firmware-rename').trigger('click')
      expect((q(rows(wrapper)[1], 'firmware-rename-input').element as HTMLInputElement).value).toBe('事務所の指静脈')
      await q(rows(wrapper)[1], 'firmware-rename-cancel').trigger('click')
      await q(rows(wrapper)[0], 'firmware-rename').trigger('click')
      expect((q(rows(wrapper)[0], 'firmware-rename-input').element as HTMLInputElement).value).toBe('')
      // 空のままでは保存できない (押しても送らない)
      expect(q(rows(wrapper)[0], 'firmware-rename-save').attributes('disabled')).toBeDefined()
      await q(rows(wrapper)[0], 'firmware-rename-form').trigger('submit')
      expect(renameDevice).not.toHaveBeenCalled()
      wrapper.unmount()
    })

    it('★ やめるで元の表示に戻り、送らない', async () => {
      const wrapper = await mountManager([dev({ device_id: 'a1', label: 'ロビー' })])
      await q(rows(wrapper)[0], 'firmware-rename').trigger('click')
      await q(rows(wrapper)[0], 'firmware-rename-input').setValue('別の名前')
      await q(rows(wrapper)[0], 'firmware-rename-cancel').trigger('click')
      expect(q(rows(wrapper)[0], 'firmware-rename-form').exists()).toBe(false)
      expect(col(rows(wrapper)[0], 'name')).toBe('ロビー')
      expect(renameDevice).not.toHaveBeenCalled()
      wrapper.unmount()
    })

    it('★ 保存中は二重に送らず、やめる・別の行の編集も効かない', async () => {
      let resolve!: (v: unknown) => void
      renameDevice.mockReturnValue(new Promise((r) => { resolve = r }))
      const wrapper = await mountManager([dev({ device_id: 'a1', label: 'ロビー' }), dev({ device_id: 'a2', label: '事務所' })])
      await q(rows(wrapper)[0], 'firmware-rename').trigger('click')
      await q(rows(wrapper)[0], 'firmware-rename-input').setValue('倉庫')
      await q(rows(wrapper)[0], 'firmware-rename-form').trigger('submit')
      await q(rows(wrapper)[0], 'firmware-rename-form').trigger('submit')
      expect(renameDevice).toHaveBeenCalledTimes(1)
      expect(q(rows(wrapper)[0], 'firmware-rename-save').attributes('disabled')).toBeDefined()
      await q(rows(wrapper)[0], 'firmware-rename-cancel').trigger('click')
      expect(q(rows(wrapper)[0], 'firmware-rename-form').exists()).toBe(true)
      // disabled を外して押されても編集を始めない
      ;(wrapper.vm as unknown as { startRename(d: FirmwareDevice): void }).startRename(dev({ device_id: 'a2' }))
      expect(q(rows(wrapper)[1], 'firmware-rename-form').exists()).toBe(false)
      resolve({ ok: true, device_id: 'a1', label: '倉庫' })
      await flush()
      expect(renameDevice).toHaveBeenCalledTimes(1)
      wrapper.unmount()
    })

    it.each([
      ['duplicate_label の 409', Object.assign(new Error('API エラー (409): {"error":"duplicate_label"}'), { status: 409 }), '同じ名前の端末があります'],
      ['revoked の 409', Object.assign(new Error('API エラー (409): {"error":"revoked"}'), { status: 409 }), '失効した端末は変えられません'],
      ['確認用ログインの 403', Object.assign(new Error('API エラー (403): dev_token_write_forbidden'), { status: 403 }), '確認用のログインでは名前を変えられません'],
      ['ほかの 409', Object.assign(new Error('API エラー (409): {"error":"conflict"}'), { status: 409 }), '名前を変えられませんでした'],
      ['502', Object.assign(new Error('API エラー (502): x'), { status: 502 }), '名前を変えられませんでした'],
      ['Error でない失敗', 'boom', '名前を変えられませんでした'],
    ])('★ %s は行の下に文言を出し、入力は残す。やめるで消える', async (_name, err, text) => {
      renameDevice.mockRejectedValue(err)
      const wrapper = await mountManager([dev({ device_id: 'a1', label: 'ロビー' }), dev({ device_id: 'a2', label: '事務所' })])
      await q(rows(wrapper)[0], 'firmware-rename').trigger('click')
      await q(rows(wrapper)[0], 'firmware-rename-input').setValue('事務所')
      await q(rows(wrapper)[0], 'firmware-rename-form').trigger('submit')
      await flush()
      expect(q(rows(wrapper)[0], 'firmware-rename-error').text()).toBe(text)
      expect(q(rows(wrapper)[1], 'firmware-rename-error').exists()).toBe(false)
      expect(q(rows(wrapper)[0], 'firmware-rename-form').exists()).toBe(true)
      await q(rows(wrapper)[0], 'firmware-rename-cancel').trigger('click')
      expect(q(rows(wrapper)[0], 'firmware-rename-error').exists()).toBe(false)
      wrapper.unmount()
    })
  })

  describe('一覧の取得の失敗・0 件', () => {
    const err = (w: Awaited<ReturnType<typeof mountManager>>) => w.find('[data-testid="firmware-list-error"]')

    it('失敗が表の上に出て、前回の一覧が残り、次に成功したら消える', async () => {
      const wrapper = await mountManager([dev()])
      listFirmwareDevices.mockRejectedValueOnce(new Error('API エラー (500): x'))
      await vi.advanceTimersByTimeAsync(10_000)
      await wrapper.vm.$nextTick()
      expect(err(wrapper).text()).toBe('API エラー (500): x')
      expect(rows(wrapper)).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(10_000)
      await wrapper.vm.$nextTick()
      expect(err(wrapper).exists()).toBe(false)
      wrapper.unmount()
    })

    it('Error でない失敗は既定の文言', async () => {
      listFirmwareDevices.mockRejectedValue('boom')
      const wrapper = await mountSuspended(FirmwareManager)
      await vi.advanceTimersByTimeAsync(0)
      await wrapper.vm.$nextTick()
      expect(err(wrapper).text()).toBe('一覧を取得できませんでした')
      wrapper.unmount()
    })

    it('0 件の文言と、注意書き 2 行', async () => {
      const wrapper = await mountManager([])
      expect(wrapper.find('[data-testid="firmware-empty"]').text()).toBe('報告している端末がありません。キオスクに CoreS3 / 指静脈端末を USB で繋ぎ、キオスクの画面を開いたままにしてください。')
      expect(wrapper.text()).toContain('更新は、その端末を USB で繋いでいるキオスクの画面が開いているときだけ始まります。')
      expect(wrapper.text()).toContain('更新中 (1〜2 分) は、キオスクの画面に「端末を更新しています」と表示され、操作できません。')
      wrapper.unmount()
    })
  })

  describe('名前の下の id (同じ名前の見分け。Refs ippoan/alc-app-s3#352)', () => {
    const idOf = (row: ReturnType<ReturnType<typeof rows>['at']>) => row!.find('[data-testid="firmware-device-id"]')

    it('同じ名前の 2 行は、名前の下の id で見分けられる', async () => {
      const wrapper = await mountManager([
        dev({ device_id: 'alarm-0000aaaa', label: 'vein-base', kind: 'timecard', flavor: 'timecard-vein-gps' }),
        dev({ device_id: 'alarm-1111bbbb', label: 'vein-base', kind: 'timecard', flavor: 'timecard-vein-gps' }),
      ])
      const [a, b] = [rows(wrapper).at(0), rows(wrapper).at(1)]
      expect(col(a, 'name')).toBe('vein-base')
      expect(col(b, 'name')).toBe('vein-base')
      expect(idOf(a).text()).toBe('alarm-0000aa…')
      expect(idOf(b).text()).toBe('alarm-1111bb…')
      wrapper.unmount()
    })

    it('12 字を超える id は先頭 12 字 + 「…」、title に全文。12 字以下はそのまま', async () => {
      // 名前 (label) が同じなので device_id の順: 短い方が先
      const wrapper = await mountManager([
        dev({ device_id: 'cores3-dummy-0123456789' }),
        dev({ device_id: 'cores3-dummy' }),
      ])
      const long = idOf(rows(wrapper).at(1))
      expect(long.text()).toBe('cores3-dummy…')
      expect(long.attributes('title')).toBe('cores3-dummy-0123456789')
      const short = idOf(rows(wrapper).at(0))
      expect(short.text()).toBe('cores3-dummy')
      expect(short.attributes('title')).toBe('cores3-dummy')
      wrapper.unmount()
    })

    it('名前が無い行も、いつもの表示に加えて id の行を出す', async () => {
      const wrapper = await mountManager([dev({ device_id: 'devaaaaa-bbbb-cccc', label: null })])
      const row = rows(wrapper).at(0)
      expect(col(row, 'name')).toBe('devaaaaa')
      expect(idOf(row).text()).toBe('devaaaaa-bbb…')
      wrapper.unmount()
    })
  })

  describe('Chrome の版 (Refs ippoan/alc-app#1062)', () => {
    const chromeOf = (w: Awaited<ReturnType<typeof mountManager>>, i: number) =>
      rows(w).at(i)!.find('[data-testid="firmware-chrome-version"]')

    it('報告に Chrome の版があれば「Chrome 158」と出し、無い行は何も出さない', async () => {
      const w = await mountManager([
        dev({ label: 'A', chrome_version: 158 }),
        dev({ device_id: 'alarm-0123456789abcdef', label: 'B', kind: 'timecard', chrome_version: 158 }),
        dev({ device_id: 'cores3-other', label: 'C' }),
      ])
      expect(chromeOf(w, 0).text()).toBe('Chrome 158')
      expect(chromeOf(w, 0).classes()).not.toContain('text-red-600')
      expect(chromeOf(w, 1).text()).toBe('Chrome 158')
      expect(chromeOf(w, 2).exists()).toBe(false)
      w.unmount()
    })

    it('★ 109 以下 (Win7 の席) は赤の太字で目立たせ、110 は普通', async () => {
      const w = await mountManager([
        dev({ label: 'A', chrome_version: 109 }),
        dev({ device_id: 'cores3-other', label: 'B', chrome_version: 110 }),
      ])
      expect(chromeOf(w, 0).text()).toBe('Chrome 109')
      expect(chromeOf(w, 0).classes()).toEqual(expect.arrayContaining(['text-red-600', 'font-semibold']))
      expect(chromeOf(w, 1).classes()).not.toContain('text-red-600')
      expect(chromeOf(w, 1).classes()).not.toContain('font-semibold')
      w.unmount()
    })
  })

  describe('画面の版と「画面を更新」(Refs ippoan/alc-app#813)', () => {
    const VEIN = (over: Partial<FirmwareDevice> = {}) => dev({
      device_id: 'alarm-0123456789abcdef', label: '大阪', kind: 'timecard', flavor: 'timecard-station', version: '0.5.0', ...over,
    })
    const pageCol = (w: Awaited<ReturnType<typeof mountManager>>) => rows(w).at(0)!.find('[data-col="page"]')
    const pageButton = (w: Awaited<ReturnType<typeof mountManager>>) => pageCol(w).find('[data-testid="firmware-page-update"]')
    const pageMessage = (w: Awaited<ReturnType<typeof mountManager>>) => pageCol(w).find('[data-testid="firmware-page-update-message"]').text()

    it('Vein Station の行に画面の版を出し、CoreS3 の行は「-」(ボタンも無い)', async () => {
      const w = await mountManager([dev({ label: 'A' }), VEIN({ label: 'B', app_version: 'a'.repeat(40) }), VEIN({ label: 'C', device_id: 'alarm-1111111111111111' })])
      const r = rows(w)
      expect(r.at(0)!.find('[data-col="page"]').text()).toBe('-')
      expect(r.at(0)!.find('[data-testid="firmware-page-update"]').exists()).toBe(false)
      expect(r.at(1)!.find('[data-testid="firmware-page-version"]').text()).toBe('aaaaaaa')
      expect(r.at(2)!.find('[data-testid="firmware-page-version"]').text()).toBe('不明')
    })

    it('★ 押せるのは、応答のある・命令を知っている・この画面と違う版の行だけ (押せない行は押しても送らない)', async () => {
      const cases: Array<[Partial<FirmwareDevice>, boolean]> = [
        [{ app_version: 'v0.0.646' }, true],
        [{ app_version: 'dev' }, false], // この画面と同じ版
        [{ app_version: 'v0.0.645' }, false], // 命令を知らない
        [{}, false], // 版の報告が無い
        [{ app_version: 'v0.0.646', reported_at_ms: NOW - 11 * MIN }, false], // 応答なし
      ]
      for (const [over, enabled] of cases) {
        const w = await mountManager([VEIN(over)])
        expect(pageButton(w).attributes('disabled') === undefined).toBe(enabled)
        if (!enabled) {
          // disabled を外して押されても送らない
          pageButton(w).element.removeAttribute('disabled')
          await pageButton(w).trigger('click')
          await flush()
        }
        w.unmount()
      }
      expect(requestPageUpdate).not.toHaveBeenCalled()
    })

    it('★ 押すと 1 台宛てに命令を出し、返事を 2 秒おきに待って結果を出す (待つ間は押せない)', async () => {
      requestPageUpdate.mockResolvedValue({ id: 'cmd-1' })
      getVeinStudyCheck
        .mockResolvedValueOnce({ pending: true })
        .mockResolvedValueOnce({ payload: { done: true, ok: true, result: { from_version: 'v0.0.646' } } })
        // 読み込み直したあとの問い直し: 新しい版は無い (= 新しい版で立ち上がった)
        .mockResolvedValueOnce({ payload: { done: true, ok: false, error: 'no_update', app_version: 'v0.0.647' } })
      const w = await mountManager([VEIN({ app_version: 'v0.0.646' })])
      await pageButton(w).trigger('click')
      await flush()
      expect(requestPageUpdate).toHaveBeenCalledWith('alarm-0123456789abcdef')
      expect(pageMessage(w)).toBe('端末に問い合わせています…')
      expect(pageButton(w).attributes('disabled')).toBeDefined()
      await vi.advanceTimersByTimeAsync(4_000)
      await flush()
      expect(getVeinStudyCheck).toHaveBeenCalledWith('cmd-1')
      expect(requestPageUpdate).toHaveBeenCalledTimes(1)
      expect(pageMessage(w)).toBe('更新を始めました (v0.0.646 から)。新しい版で立ち上がるのを待っています…')
      expect(pageButton(w).attributes('disabled')).toBeDefined()
      // 少し待って同じ命令で問い直し、新しい版で立ち上がっていれば完了を出す
      await vi.advanceTimersByTimeAsync(10_000)
      await flush()
      expect(requestPageUpdate).toHaveBeenCalledTimes(2)
      expect(pageMessage(w)).toBe('更新が終わりました (v0.0.647)')
    })

    it('端末の返事ごとの文言 (使用中・まだ届いていない・受けなかった・それ以外・返事なし・送れない)', async () => {
      const payloads: Array<[unknown, string]> = [
        [{ done: true, ok: false, error: 'device_busy' }, '使用中でした。空いてからもう一度'],
        [{ done: true, ok: false, error: 'wrong_screen' }, 'この画面では更新できません。点呼受付か運行者の画面に切り替えてからもう一度'],
        [{ done: true, ok: false, error: 'no_update' }, '新しい版が見つかりませんでした。少し待ってもう一度'],
        [{ done: true, ok: false, error: 'not_accepted', app_version: 'v0.0.645' }, 'この端末は受けませんでした (画面 v0.0.645)'],
        [{ done: true, ok: false, error: 'not_accepted' }, 'この端末は受けませんでした (画面 不明)'],
        [{ done: true, ok: false, error: 'boom' }, '画面を更新できませんでした (boom)'],
        [{ done: true, ok: false }, '画面を更新できませんでした (理由不明)'],
      ]
      requestPageUpdate.mockResolvedValue({ id: 'cmd-1' })
      for (const [payload, text] of payloads) {
        getVeinStudyCheck.mockResolvedValueOnce({ payload })
        const w = await mountManager([VEIN({ app_version: 'v0.0.646' })])
        await pageButton(w).trigger('click')
        await vi.advanceTimersByTimeAsync(2_000)
        await flush()
        expect(pageMessage(w)).toBe(text)
        w.unmount()
      }

      // 60 秒返事が無い
      getVeinStudyCheck.mockResolvedValue({ pending: true })
      let w = await mountManager([VEIN({ app_version: 'v0.0.646' })])
      await pageButton(w).trigger('click')
      await vi.advanceTimersByTimeAsync(60_000)
      await flush()
      expect(pageMessage(w)).toBe('端末から返事がありません (画面が開いていない可能性)')
      w.unmount()

      // 命令を出せない (Error とそれ以外)
      for (const [err, text] of [[new Error('ログインが必要です'), 'ログインが必要です'], ['x', '画面を更新できませんでした']] as const) {
        requestPageUpdate.mockRejectedValueOnce(err)
        w = await mountManager([VEIN({ app_version: 'v0.0.646' })])
        await pageButton(w).trigger('click')
        await flush()
        expect(pageMessage(w)).toBe(text)
        w.unmount()
      }
    })

    it('★ 強制で開き直す: 確かめてから 1 台宛てに出す。版が同じでも押せ、古い画面・応答なしの行は押せない', async () => {
      const button = (w: Awaited<ReturnType<typeof mountManager>>) => w.find('[data-testid="firmware-page-reload"]')
      for (const over of [{ app_version: 'v0.0.1063' }, {}, { app_version: 'v0.0.1064', reported_at_ms: NOW - 11 * MIN }]) {
        const w = await mountManager([VEIN(over)])
        expect(button(w).attributes('disabled')).toBeDefined()
        button(w).element.removeAttribute('disabled')
        await button(w).trigger('click')
        w.unmount()
      }
      expect(requestPageReload).not.toHaveBeenCalled()

      requestPageReload.mockResolvedValue({ id: 'cmd-r' })
      getVeinStudyCheck.mockResolvedValueOnce({ payload: { done: true, ok: true, result: {} } })
      const w = await mountManager([VEIN({ app_version: 'v0.0.1064' })])
      confirm.mockReturnValueOnce(false)
      await button(w).trigger('click')
      expect(requestPageReload).not.toHaveBeenCalled()
      await button(w).trigger('click')
      expect(confirm.mock.calls.at(-1)![0]).toContain('入力途中の内容は消えます')
      expect(requestPageReload).toHaveBeenCalledWith('alarm-0123456789abcdef')
      await vi.advanceTimersByTimeAsync(2_000)
      await flush()
      expect(pageMessage(w)).toContain('開き直しています')
      w.unmount()
    })

    describe('画面をまとめて更新', () => {
      const bulkPage = (w: Awaited<ReturnType<typeof mountManager>>) => w.find('[data-testid="firmware-page-update-all"]')
      const notice = (w: Awaited<ReturnType<typeof mountManager>>) => w.find('[data-testid="firmware-notice"]')
      const messages = (w: Awaited<ReturnType<typeof mountManager>>) =>
        rows(w).map(r => r.find('[data-testid="firmware-page-update-message"]')).map(m => (m.exists() ? m.text() : null))

      it('★ 対象は「画面を更新」を押せる行だけ。名前を並べて確かめ、1 台ずつ同時に命令を出して結果を各行に出す', async () => {
        requestPageUpdate.mockImplementation(async (id: string) => ({ id: `cmd-${id}` }))
        // A は始めたあと、問い直しで新しい版 (no_update) を返す。B は使用中
        let askedA = 0
        getVeinStudyCheck.mockImplementation(async (id: string) => (id === 'cmd-alarm-b'
          ? { payload: { done: true, ok: false, error: 'device_busy' } }
          : askedA++ === 0
            ? { payload: { done: true, ok: true, result: { from_version: 'v0.0.646' } } }
            : { payload: { done: true, ok: false, error: 'no_update', app_version: 'v0.0.647' } }))
        const w = await mountManager([
          VEIN({ device_id: 'alarm-b', label: 'B', app_version: 'v0.0.646' }),
          VEIN({ device_id: 'alarm-a', label: 'A', app_version: 'v0.0.646' }),
          dev({ device_id: 'cores3-1', label: 'C' }),
          VEIN({ device_id: 'alarm-d', label: 'D', app_version: 'dev' }), // この画面と同じ版
          VEIN({ device_id: 'alarm-e', label: 'E', app_version: 'v0.0.646', reported_at_ms: NOW - 11 * MIN }), // 応答なし
        ])
        expect(bulkPage(w).text()).toBe('画面をまとめて更新 (2 台)')
        await bulkPage(w).trigger('click')
        await flush()
        expect(confirm).toHaveBeenCalledWith('次の Vein Station 2 台の画面を新しい版に読み込み直します。よろしいですか?\nA\nB')
        // 返事を待たずに 2 台とも出す
        expect(requestPageUpdate.mock.calls).toEqual([['alarm-a'], ['alarm-b']])
        expect(bulkPage(w).attributes('disabled')).toBeDefined()
        // 問い合わせ中にもう一度押されても重ねない
        ;(bulkPage(w).element as HTMLButtonElement).disabled = false
        await bulkPage(w).trigger('click')
        expect(requestPageUpdate).toHaveBeenCalledTimes(2)
        await vi.advanceTimersByTimeAsync(12_000)
        await flush()
        await w.vm.$nextTick()
        expect(messages(w)).toEqual(['更新が終わりました (v0.0.647)', '使用中でした。空いてからもう一度', null, null, null])
        expect(notice(w).text()).toBe('2 台の画面の更新が終わりました。結果は各行の「画面」の欄に出ています')
        w.unmount()
      })

      it('対象 0 台なら押せず、押されても (属性を外しても) 何も呼ばない', async () => {
        const w = await mountManager([dev(), VEIN({ app_version: 'dev' })])
        expect(bulkPage(w).text()).toBe('画面をまとめて更新 (0 台)')
        expect(bulkPage(w).attributes('disabled')).toBeDefined()
        ;(bulkPage(w).element as HTMLButtonElement).disabled = false
        await bulkPage(w).trigger('click')
        expect(confirm).not.toHaveBeenCalled()
        expect(requestPageUpdate).not.toHaveBeenCalled()
        w.unmount()
      })

      it('confirm をキャンセルしたら呼ばない', async () => {
        vi.mocked(confirm).mockReturnValue(false)
        const w = await mountManager([VEIN({ app_version: 'v0.0.646' })])
        await bulkPage(w).trigger('click')
        expect(requestPageUpdate).not.toHaveBeenCalled()
        w.unmount()
      })
    })
  })
})

// AdminDashboard のタブ。専用のテストが無かったので、このタブの分だけ小さく見る。
// 「端末のファーム」は更新の有無に関係なく常に並びに出す (更新状況を見に行けるように。Refs ippoan/alc-app-s3#352)。
describe('AdminDashboard — 端末のファームのタブ', () => {
  // ファーム以外のタブの並び (17 個。端末の指静脈・血圧の通知は Refs ippoan/alc-app#436、点呼の届出は届出の様式のダウンロード、
  // 点呼の営業所は対面点呼の判定で使う所属)
  const TABS_BEFORE = [
    '乗務員', '画面共有', 'テスト着信・席のログアウト', '免許証', '送信キュー', 'Webhook', '中間点呼', 'リモートカメラ',
    '拠点カメラ', 'カメラ一覧', '拠点カメラの録画', '録画データの取り出し', 'タイムカード', 'デバイス管理', 'プリンター', '環境センサー', '点呼', 'ハブ測定値', '端末の指静脈', '認証の履歴', '指静脈の登録 (人ごと)', '血圧の通知', '通知メール', 'LINE WORKS 通知',
    '点呼の届出', '点呼の営業所',
  ]
  const TAB = '端末のファーム'

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'Date'] })
    vi.setSystemTime(NOW)
    vi.clearAllMocks()
    resetDeviceNames()
    listCamHostKeys.mockResolvedValue({ keys: [], names: [] })
    listDeviceLabels.mockResolvedValue({ devices: [] })
    listFirmwareDevices.mockResolvedValue({ devices: [] })
    stubFetch()
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  const mountAdmin = async (initialTab?: string) => {
    const wrapper = await mountSuspended(AdminDashboard, { props: { initialTab } })
    await vi.advanceTimersByTimeAsync(0)
    await flush()
    await wrapper.vm.$nextTick()
    return wrapper
  }
  const labels = (w: Awaited<ReturnType<typeof mountAdmin>>) => w.findAll('button').map(b => b.text())
  // 「端末の鍵の状態」は常に出るタブ (ファームの隣。専用のテストは DeviceKeyStatus.test.ts) なので並びから除く
  const tabLabels = (w: Awaited<ReturnType<typeof mountAdmin>>) => labels(w).slice(0, labels(w).indexOf('ログアウト')).filter(l => l !== '端末の鍵の状態')

  it('★ 更新できる端末が 1 台も無くても、一番最後に常に出る。開くまで一覧は引かない (Refs ippoan/alc-app-s3#352)', async () => {
    const wrapper = await mountAdmin()
    expect(tabLabels(wrapper)).toEqual([...TABS_BEFORE, TAB])
    expect(listFirmwareDevices).not.toHaveBeenCalled()
    expect(wrapper.findComponent(FirmwareManager).exists()).toBe(false)

    await wrapper.findAll('button').find(b => b.text() === TAB)!.trigger('click')
    expect(wrapper.findComponent(FirmwareManager).exists()).toBe(true)
    wrapper.unmount()
  })

  it('「血圧の通知」のタブを押すと BpNotifyManager が描画される (?tab=bp_notify でも開ける)', async () => {
    const wrapper = await mountAdmin()
    expect(wrapper.findComponent(BpNotifyManager).exists()).toBe(false)
    await wrapper.findAll('button').find(b => b.text() === '血圧の通知')!.trigger('click')
    expect(wrapper.findComponent(BpNotifyManager).exists()).toBe(true)
    wrapper.unmount()
    const direct = await mountAdmin('bp_notify')
    expect(direct.findComponent(BpNotifyManager).exists()).toBe(true)
    direct.unmount()
  })

  it('「点呼の届出」のタブを押すと TenkoFilingManager が描画される (?tab=tenko_filing でも開ける)', async () => {
    const wrapper = await mountAdmin()
    expect(wrapper.findComponent(TenkoFilingManager).exists()).toBe(false)
    await wrapper.findAll('button').find(b => b.text() === '点呼の届出')!.trigger('click')
    expect(wrapper.findComponent(TenkoFilingManager).exists()).toBe(true)
    wrapper.unmount()
    const direct = await mountAdmin('tenko_filing')
    expect(direct.findComponent(TenkoFilingManager).exists()).toBe(true)
    direct.unmount()
  })

  it('「点呼の営業所」のタブを押すと TenkoOfficeManager が描画される (?tab=tenko_offices でも開ける)', async () => {
    const wrapper = await mountAdmin()
    expect(wrapper.findComponent(TenkoOfficeManager).exists()).toBe(false)
    await wrapper.findAll('button').find(b => b.text() === '点呼の営業所')!.trigger('click')
    expect(wrapper.findComponent(TenkoOfficeManager).exists()).toBe(true)
    wrapper.unmount()
    const direct = await mountAdmin('tenko_offices')
    expect(direct.findComponent(TenkoOfficeManager).exists()).toBe(true)
    direct.unmount()
  })

  it('?tab=firmware (initialTab) で開くと FirmwareManager が描画され、ほかのタブへ移ってもタブは残る', async () => {
    const wrapper = await mountAdmin('firmware')
    expect(wrapper.findComponent(FirmwareManager).exists()).toBe(true)
    await wrapper.findAll('button').find(b => b.text() === '乗務員')!.trigger('click')
    expect(wrapper.findComponent(FirmwareManager).exists()).toBe(false)
    expect(tabLabels(wrapper)).toEqual([...TABS_BEFORE, TAB])
    wrapper.unmount()
  })
})
