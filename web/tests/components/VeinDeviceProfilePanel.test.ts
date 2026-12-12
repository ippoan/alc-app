import { describe, it, expect, vi, beforeEach } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { ref } from 'vue'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import VeinDeviceProfilePanel from '~/components/VeinDeviceProfilePanel.vue'
import { resetReloadContext, useKioskScreen } from '~/composables/useKioskScreen'
import { recordVeinLine } from '~/utils/vein-line-log'

// 指静脈の診断の画面。乗務員・社員 ID はすべて合成値

const { getEmployeesMock, loadEntriesMock, detailMock, pendingMock, trailsMock, authShotMock, sendMock } = vi.hoisted(() => ({
  sendMock: vi.fn(),
  getEmployeesMock: vi.fn(),
  pendingMock: vi.fn(),
  loadEntriesMock: vi.fn(),
  detailMock: vi.fn(),
  trailsMock: vi.fn(),
  authShotMock: vi.fn(),
}))
vi.mock('~/utils/api', async importOriginal => ({
  ...(await importOriginal<typeof import('~/utils/api')>()),
  getEmployees: getEmployeesMock,
  postVeinShotDetail: detailMock,
  getVeinEnrollTrails: trailsMock,
  postVeinAuthShot: authShotMock,
  getPendingVeinModuleTemplates: pendingMock,
  postVeinDiagnosisReport: sendMock,
}))
vi.mock('~/utils/vein-db', async importOriginal => ({
  ...(await importOriginal<typeof import('~/utils/vein-db')>()),
  loadVeinModuleEntries: loadEntriesMock,
}))
const vein = vi.hoisted(() => ({
  isSupported: true,
  isConnected: { value: true },
  connect: vi.fn(),
  identifyKeep: vi.fn(),
}))
mockNuxtImport('useVeinSerial', () => () => ({ ...vein, isConnected: ref(vein.isConnected.value) }))

// 社員 ID は作り物 (頭 8 文字で見分けられるように)
const ID_A = 'aaaaaaaa-0000-4000-8000-000000000001'
const ID_X = 'cccccccc-0000-4000-8000-000000000003'
const ID_U = 'dddddddd-0000-4000-8000-000000000004'
const ENTRY = { index: 0, scores: [60, 61, 80], coarse: 2, rule: 'A', verified: true, pass: true, shift: { dx: -3, dy: 1, overlap: 700, overlap0: 600 } }
const TOP10 = {
  result: 'match', error: null, logic_version: 'v',
  candidates: [
    { rank: 1, employee_id: ID_X, is_self: false, scores: [62, 63, 81], coarse: 1, rule: 'A', matched: true },
    { rank: 2, employee_id: ID_A, is_self: true, scores: [60, 61, 80], coarse: 2, rule: 'A', matched: true },
    { rank: 3, employee_id: ID_U, is_self: false, scores: [30, 31, 40], coarse: null, rule: null, matched: false },
  ],
}

async function mountPanel(props: Record<string, unknown> = {}) {
  const w = await mountSuspended(VeinDeviceProfilePanel, { props })
  await flushPromises()
  return w
}

describe('VeinDeviceProfilePanel', () => {
  beforeEach(() => {
    vein.isConnected.value = true
    vein.identifyKeep.mockReset().mockResolvedValue({ id: 10, record: new Uint8Array([1]), score: 70, thresholds: null, firmware: null })
    loadEntriesMock.mockReset().mockResolvedValue([
      { employeeId: 'emp-b', moduleId: 12, updatedAt: 't', approved: false },
      { employeeId: ID_A, moduleId: 10, updatedAt: 't', approved: true },
    ])
    getEmployeesMock.mockReset().mockResolvedValue([{ id: ID_A, name: '試験 一郎' }, { id: 'emp-b', name: '試験 二郎' }, { id: 'emp-c', name: '試験 三郎' }, { id: ID_X, name: '試験 四郎' }])
    detailMock.mockReset().mockResolvedValue({ matched: true, scores: [60, 61, 80], rule: 'A', coarse: 2, entries: [ENTRY], top10: TOP10 })
    trailsMock.mockReset().mockResolvedValue([])
    authShotMock.mockReset()
    pendingMock.mockReset().mockResolvedValue([])
    sendMock.mockReset().mockResolvedValue({})
  })

  it('★ 選んだ人が承認待ちなら、計る前に警告を出す (計ることはできる)。承認待ちは渡した鍵で引く', async () => {
    pendingMock.mockResolvedValue([{ employee_id: ID_A, name: '試験 一郎', updated_at: 'v2' }])
    const w = await mountPanel({ scope: 'bp-station' })
    expect(pendingMock).toHaveBeenCalledWith('bp-station')
    expect(w.find('[data-testid="vein-profile-pending-warning"]').exists()).toBe(false)
    await w.find('[data-testid="vein-profile-employee"]').setValue(ID_A)
    expect(w.find('[data-testid="vein-profile-pending-warning"]').text()).toContain('承認待ち')
    expect(w.find('[data-testid="vein-profile-start"]').attributes('disabled')).toBeUndefined()
  })

  it('★ 計った回にサーバーが承認済みの記録が無いと返したら、警告と、その回の理由を出す', async () => {
    detailMock.mockResolvedValue({ matched: false, scores: null, rule: null, coarse: null, entries: [], top10: null })
    const w = await mountPanel()
    await w.find('[data-testid="vein-profile-employee"]').setValue(ID_A)
    await w.find('[data-testid="vein-profile-count"]').setValue('1')
    await w.find('[data-testid="vein-profile-start"]').trigger('click')
    await flushPromises()
    expect(w.find('[data-testid="vein-profile-pending-warning"]').exists()).toBe(true)
    expect(w.find('[data-testid="vein-profile-table"]').text()).toContain('サーバーに承認済みの記録がありません')
  })

  it('モジュールにいる人 (承認待ちは印付き) と、いない人を分けて選べ、選ぶまで始められない。名前は渡した鍵で引く', async () => {
    const w = await mountPanel({ scope: 'manager-device' })
    const select = w.find('[data-testid="vein-profile-employee"]')
    expect(select.findAll('optgroup').map(g => g.attributes('label'))).toEqual(['この端末のモジュールにいる人', 'モジュールにいない人'])
    const options = select.findAll('option').map(o => o.text())
    expect(options).toEqual(['選んでください', '10: 試験 一郎', '12: 試験 二郎 (承認待ち)', '試験 三郎', '試験 四郎'])
    expect(w.find('[data-testid="vein-profile-empty"]').exists()).toBe(false)
    expect(getEmployeesMock).toHaveBeenCalledWith('manager-device')
    expect(w.find('[data-testid="vein-profile-start"]').attributes('disabled')).toBeDefined()
  })

  it('★ 計測すると 1 回ずつの表と、この端末の個体値を出す', async () => {
    const w = await mountPanel({ scope: 'bp-station' })
    await w.find('[data-testid="vein-profile-employee"]').setValue(ID_A)
    await w.find('[data-testid="vein-profile-count"]').setValue('1')
    await w.find('[data-testid="vein-profile-start"]').trigger('click')
    await flushPromises()
    expect(vein.identifyKeep).toHaveBeenCalledTimes(1)
    expect(detailMock.mock.calls[0]![2]).toBe('bp-station')
    expect(authShotMock).not.toHaveBeenCalled()
    const rows = w.find('[data-testid="vein-profile-table"]').findAll('tbody tr')
    expect(rows).toHaveLength(1)
    expect(rows[0]!.text()).toContain('本人')
    expect(rows[0]!.text()).toContain('60/61/80')
    const summary = w.find('[data-testid="vein-profile-summary"]').text()
    expect(summary).toContain('この端末の個体値 (1 回)')
    expect(w.find('h2').text()).toBe('指静脈の診断')
    expect(summary).toContain('dx: -3.0 ± 0.0 (1)')
  })

  it('★ 結果を送信: 置く前は押せず、置いた後に押すと送信中 → 時刻と「送信しました」。本文に氏名は入らない (Refs ippoan/alc-app-s3#390)', async () => {
    const w = await mountPanel({ scope: 'bp-station' })
    const btn = () => w.find('[data-testid="vein-profile-send"]')
    expect(btn().attributes('disabled')).toBeDefined()
    expect(w.find('[data-testid="vein-profile-send-status"]').exists()).toBe(false)
    await w.find('[data-testid="vein-profile-employee"]').setValue(ID_A)
    await w.find('[data-testid="vein-profile-count"]').setValue('1')
    await w.find('[data-testid="vein-profile-start"]').trigger('click')
    await flushPromises()
    // 計測だけでは送らない
    expect(sendMock).not.toHaveBeenCalled()
    expect(btn().attributes('disabled')).toBeUndefined()

    let finish!: (v: unknown) => void
    sendMock.mockImplementationOnce(() => new Promise((r) => { finish = r }))
    await btn().trigger('click')
    expect(w.find('[data-testid="vein-profile-send-status"]').text()).toBe('送信中…')
    expect(btn().attributes('disabled')).toBeDefined()
    finish({})
    await flushPromises()
    expect(w.find('[data-testid="vein-profile-send-status"]').text()).toMatch(/^\d{2}:\d{2} 送信しました$/)
    expect(btn().attributes('disabled')).toBeUndefined()

    const [body, scope] = sendMock.mock.calls[0]!
    expect(scope).toBe('bp-station')
    expect(body.employee_id).toBe(ID_A)
    expect(body.shot_images).toHaveLength(1)
    // 画面が引いた氏名は送らない (上位 10 人も ID のまま)
    expect(JSON.stringify(body)).not.toContain('試験')
  })

  it('★ 結果を送信が失敗したら理由を出し、押し直せる', async () => {
    sendMock.mockRejectedValueOnce(new Error('HTTP 502'))
    const w = await mountPanel()
    await w.find('[data-testid="vein-profile-employee"]').setValue(ID_A)
    await w.find('[data-testid="vein-profile-count"]').setValue('1')
    await w.find('[data-testid="vein-profile-start"]').trigger('click')
    await flushPromises()
    await w.find('[data-testid="vein-profile-send"]').trigger('click')
    await flushPromises()
    expect(w.find('[data-testid="vein-profile-send-status"]').text()).toBe('送信できませんでした (HTTP 502)')
    expect(w.find('[data-testid="vein-profile-send"]').attributes('disabled')).toBeUndefined()
    await w.find('[data-testid="vein-profile-send"]').trigger('click')
    await flushPromises()
    expect(w.find('[data-testid="vein-profile-send-status"]').text()).toContain('送信しました')
    expect(sendMock).toHaveBeenCalledTimes(2)
  })

  it('計測中は結果を送信を押せない', async () => {
    let finish: (v: unknown) => void = () => {}
    vein.identifyKeep.mockImplementationOnce(async () => ({ id: 10, record: new Uint8Array([1]), score: 70, thresholds: null, firmware: null }))
    vein.identifyKeep.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
    const w = await mountPanel()
    await w.find('[data-testid="vein-profile-employee"]').setValue(ID_A)
    await w.find('[data-testid="vein-profile-count"]').setValue('2')
    await w.find('[data-testid="vein-profile-start"]').trigger('click')
    await vi.waitFor(() => expect(vein.identifyKeep).toHaveBeenCalledTimes(2), { timeout: 5000 })
    await flushPromises()
    expect(w.findAll('[data-testid="vein-profile-table"] tbody tr')).toHaveLength(1)
    expect(w.find('[data-testid="vein-profile-send"]').attributes('disabled')).toBeDefined()
    finish({ id: 10, record: new Uint8Array([1]), score: 70, thresholds: null, firmware: null })
    await flushPromises()
    expect(w.find('[data-testid="vein-profile-send"]').attributes('disabled')).toBeUndefined()
    w.unmount()
  })

  it('★ 計測の間だけ「機体を使用中」と申告する (指静脈端末の更新をその間は始めない。Refs ippoan/alc-app#813)', async () => {
    resetReloadContext()
    const { isDeviceBusy } = useKioskScreen()
    let finish: (v: unknown) => void = () => {}
    vein.identifyKeep.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
    const w = await mountPanel()
    expect(isDeviceBusy.value).toBe(false)
    await w.find('[data-testid="vein-profile-employee"]').setValue(ID_A)
    await w.find('[data-testid="vein-profile-count"]').setValue('1')
    await w.find('[data-testid="vein-profile-start"]').trigger('click')
    await flushPromises()
    expect(isDeviceBusy.value).toBe(true)
    finish({ id: 10, record: new Uint8Array([1]), score: 70, thresholds: null, firmware: null })
    await flushPromises()
    expect(isDeviceBusy.value).toBe(false)
    w.unmount()
  })

  it('★ 1 回ごとの詳細: 撮れ方・モジュールの判定・動作記録・サーバーの結果・記録の各枚・上位 10 人 (氏名 + ID の頭 8 文字、本人の行を目立たせる)', async () => {
    vein.identifyKeep.mockImplementationOnce(async () => {
      recordVeinLine('VEIN CAPLOG 0-Gray:155 | [0]-Ir:23,40 Gray:60 | XG_Create:0,973 | 0-Gray:67 | [0]-Ir:60,40 Gray:97 &&&lineW | XG_Create:0,733,126')
      recordVeinLine('VEIN MATCHLOG posEnd:9 | 1:N->C:10, 1,70,57,78, 69 | 1-NO:3 | PS_Search OK:FV=10(10),FP=10 | USER:10, 1,70,57,78')
      return { id: 10, record: new Uint8Array([1]), score: 69, thresholds: [70, 57, 78], via: 'FV', fvSlot: 10, fpSlot: 10, firmware: null }
    })
    detailMock.mockResolvedValueOnce({ matched: true, scores: [60, 61, 80], rule: 'A', coarse: 2, entries: [ENTRY, { ...ENTRY, index: 1, scores: null, coarse: null, rule: null, verified: false, pass: false, shift: null }], top10: TOP10 })
    const w = await mountPanel()
    await w.find('[data-testid="vein-profile-employee"]').setValue(ID_A)
    await w.find('[data-testid="vein-profile-count"]').setValue('1')
    await w.find('[data-testid="vein-profile-start"]').trigger('click')
    await flushPromises()
    const d = w.find('[data-testid="vein-profile-detail-1"]')
    expect(d.text()).toContain('記録用 60 (2 回)　照合用 97 (2 回)　線の途切れ')
    expect(d.text()).toContain('本人 (枠 10)　点数 69　閾値 70/57/78　経路 FV　FV 10 FP 10')
    expect(d.find('[data-testid="vein-profile-matchlog"]').text()).toContain('1:N→C:10 点数 69 (閾値 70/57/78) ／ 検索 OK FV=10 FP=10 ／ USER 10 ／ 覚え NO:3')
    expect(d.text()).toContain('本人と一致　点数 60/61/80　粗 2　規則 A')
    const entries = d.find('[data-testid="vein-profile-entries"]').findAll('tbody tr').map(r => r.findAll('td').map(c => c.text()))
    expect(entries).toEqual([
      ['1', '60/61/80', '2', 'A', '○', '○', '-3', '1', '700'],
      ['2', '—', '—', '—', '×', '×', '—', '—', '—'],
    ])
    const top = d.find('[data-testid="vein-profile-top10"]').findAll('tbody tr')
    expect(top.map(r => r.findAll('td').map(c => c.text()))).toEqual([
      ['1', '試験 四郎 cccccccc', '62/63/81', '1', 'A', '○'],
      ['2', '試験 一郎 aaaaaaaa (本人)', '60/61/80', '2', 'A', '○'],
      ['3', '(名前不明) dddddddd', '30/31/40', '—', '—', '×'],
    ])
    expect(top.map(r => r.attributes('data-self'))).toEqual([undefined, 'true', undefined])
    expect(top[1]!.classes()).toContain('bg-amber-100')
    // 撮影・記録そのものは出さない
    expect(w.html()).not.toContain('AQ==')
  })

  it('動作記録・明るさ・上位 10 人が無い回 (古いファーム・古いサーバー・失敗) は無いと出す', async () => {
    vein.identifyKeep.mockResolvedValueOnce({ id: null, record: new Uint8Array([1]) })
    detailMock.mockResolvedValueOnce({ matched: false, scores: null, rule: null, top10: { result: 'error', error: 'no_gallery', logic_version: 'v', candidates: [] } })
    const w = await mountPanel()
    await w.find('[data-testid="vein-profile-employee"]').setValue(ID_A)
    await w.find('[data-testid="vein-profile-count"]').setValue('1')
    await w.find('[data-testid="vein-profile-start"]').trigger('click')
    await flushPromises()
    const d1 = w.find('[data-testid="vein-profile-detail-1"]')
    expect(d1.text()).toContain('撮れ方: —')
    expect(d1.text()).toContain('不一致　点数 —　閾値 —　経路 —　FV — FP —')
    expect(d1.text()).toContain('動作記録: 動作記録なし')
    expect(d1.text()).toContain('本人と不一致')
    expect(d1.text()).toContain('上位 10 人 (判定 error / no_gallery)')
    expect(d1.find('[data-testid="vein-profile-entries"]').exists()).toBe(false)
    expect(d1.find('[data-testid="vein-profile-top10"]').exists()).toBe(false)
    w.unmount()

    // 読み取りそのものが失敗した回はモジュールの判定もサーバーの結果も無い
    vein.identifyKeep.mockRejectedValueOnce(new Error('TIMEOUT'))
    const w2 = await mountPanel()
    await w2.find('[data-testid="vein-profile-employee"]').setValue(ID_A)
    await w2.find('[data-testid="vein-profile-count"]').setValue('1')
    await w2.find('[data-testid="vein-profile-start"]').trigger('click')
    await flushPromises()
    const d2 = w2.find('[data-testid="vein-profile-detail-1"]')
    expect(d2.text()).toContain('モジュール: —')
    expect(d2.text()).toContain('本人と—')
  })

  it('★ 選んだ人の登録の失敗 (24 時間以内) を出す: 日時・理由・撮影・残った枚数・1 枚ごと・他人に近かった枚・撮影の保存・番号の頭', async () => {
    trailsMock.mockResolvedValue([
      {
        run_id: '12345678-0000-4000-8000-000000000009', created_at_ms: Date.UTC(2026, 11, 12, 3, 0), device_id: null, reason: 'not_enough', shots: 5, kept: 2, line: null, outcome: null,
        shot_results: [{ n: 1, verdict: 'ok' }, { n: 2, verdict: 'self' }, { n: 3, verdict: 'other', rival: { employee_id: ID_X, scores: [70, 71, 80], coarse: 1 } }],
        near: [{ shot: 4, employee_id: ID_U, scores: [50, 51, 60], coarse: null }],
        has_shot_images: true,
      },
      { run_id: null, created_at_ms: 1, device_id: null, reason: 'mystery', shots: null, kept: null, line: null, outcome: null, shot_results: [{ n: 1, verdict: 'odd' }], near: [], has_shot_images: false },
      { run_id: null, created_at_ms: 2, device_id: null, reason: null, shots: 1, kept: 0, line: null, outcome: null, shot_results: [], near: [], has_shot_images: false },
    ])
    const w = await mountPanel({ scope: 'manager-device' })
    expect(w.find('[data-testid="vein-profile-trails"]').exists()).toBe(false)
    await w.find('[data-testid="vein-profile-employee"]').setValue(ID_A)
    await flushPromises()
    expect(trailsMock).toHaveBeenCalledWith(ID_A, 10, 'manager-device')
    const rows = w.find('[data-testid="vein-profile-trails-table"]').findAll('tbody tr').map(r => r.findAll('td').map(c => c.text()))
    expect(rows[0]!.slice(1)).toEqual([
      '揃った枚数が足りない', '5', '2',
      '1: 良2: 自分の他の枚と合わない3: 他の人と似ている (試験 四郎 cccccccc 70/71/80)',
      '4 枚目: (名前不明) dddddddd 50/51/60',
      '有り', '12345678',
    ])
    expect(rows[0]![0]).not.toBe('')
    expect(rows[1]!.slice(1)).toEqual(['mystery', '—', '—', '1: odd', '', '無し', '—'])
    expect(rows[2]![1]).toBe('—')
  })

  it('★ 登録の失敗が無ければ無いと出し、読めない (404 など) ときは「読めない」と出すだけで計測は続けられる', async () => {
    const w = await mountPanel()
    await w.find('[data-testid="vein-profile-employee"]').setValue(ID_A)
    await flushPromises()
    expect(w.find('[data-testid="vein-profile-trails-empty"]').exists()).toBe(true)

    trailsMock.mockRejectedValue(new Error('HTTP 404'))
    await w.find('[data-testid="vein-profile-employee"]').setValue('emp-c')
    await flushPromises()
    expect(w.find('[data-testid="vein-profile-trails-error"]').text()).toBe('登録の失敗の履歴を読めません (HTTP 404)')
    expect(w.find('[data-testid="vein-profile-start"]').attributes('disabled')).toBeUndefined()
  })

  it('登録の失敗を読んでいる間は読み込み中と出す', async () => {
    trailsMock.mockImplementation(() => new Promise(() => {}))
    const w = await mountPanel()
    await w.find('[data-testid="vein-profile-employee"]').setValue(ID_A)
    await flushPromises()
    expect(w.find('[data-testid="vein-profile-trails"]').text()).toContain('読み込み中')
  })

  it('★ 乗務員の一覧が読めない画面 (未ログイン) では、端末の登録が要ると出すだけで画面は壊さない', async () => {
    getEmployeesMock.mockRejectedValue(new Error('401'))
    loadEntriesMock.mockResolvedValue([])
    const w = await mountPanel()
    expect(w.find('[data-testid="vein-profile-employees-error"]').text()).toContain('この端末の登録 (ログイン) が要ります')
    expect(w.find('h2').text()).toBe('指静脈の診断')
  })

  it('Vein Station がつながっていなければ理由を出して始められない。閉じるで close', async () => {
    vein.isConnected.value = false
    const w = await mountPanel({ closeLabel: '通常点呼に戻る' })
    expect(w.find('[data-testid="vein-profile-disabled"]').text()).toContain('接続されていません')
    await w.find('[data-testid="vein-profile-employee"]').setValue(ID_A)
    expect(w.find('[data-testid="vein-profile-start"]').attributes('disabled')).toBeDefined()
    await w.find('[data-testid="vein-profile-close"]').trigger('click')
    expect(w.find('[data-testid="vein-profile-close"]').text()).toBe('通常点呼に戻る')
    expect(w.emitted('close')).toHaveLength(1)
  })
})

describe('VeinDeviceProfilePanel — モジュールが空の端末', () => {
  it('モジュールに誰もいなくても、乗務員の一覧から選んで計れる', async () => {
    vein.isConnected.value = true
    loadEntriesMock.mockReset().mockResolvedValue([])
    getEmployeesMock.mockReset().mockResolvedValue([{ id: ID_A, name: '試験 一郎' }])
    const w = await mountPanel()
    expect(w.find('[data-testid="vein-profile-empty"]').text()).toContain('モジュールにいない人も選べます')
    expect(w.find('[data-testid="vein-profile-employee"]').findAll('option').map(o => o.text())).toEqual(['選んでください', '試験 一郎'])
    await w.find('[data-testid="vein-profile-employee"]').setValue(ID_A)
    expect(w.find('[data-testid="vein-profile-start"]').attributes('disabled')).toBeUndefined()
  })
})
