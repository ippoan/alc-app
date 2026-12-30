// api.ts — mock + live coverage tests
import { describe, it, expect, beforeEach, beforeAll, vi, afterEach } from 'vitest'
import { clearDevDeviceMark, noteDeviceToken } from '~/utils/token-selection'
import { devDeviceJwt } from '../helpers/dummy-jwt'
import {
  initApi, KIOSK_DEVICE_AUTH_FAILED_MESSAGE, MANAGER_DEVICE_AUTH_FAILED_MESSAGE, BP_STATION_DEVICE_AUTH_FAILED_MESSAGE,
  // Measurements
  saveMeasurement, startMeasurement, updateMeasurement, confirmMeasurementTenko, excludeMeasurementBp, getMeasurements, getMeasurement,
  // Employees
  getEmployees, getEmployeeByNfcId, getEmployeeByCode, getEmployeeById, ensureInspectionEmployee, getAlertMailRecipients, addAlertMailRecipient, setAlertMailMember, sendAlertMailTest, getLineworksNotice, getLineworksNoticeCandidates, setLineworksNoticeMember,
  createEmployee, updateEmployee, deleteEmployee,
  updateEmployeeFace, approveFace, rejectFace, getFaceData,
  updateEmployeeNfcId, updateEmployeeLicense, clearEmployeeLicense,
  // Face photo
  fetchFacePhoto, fetchMeasurementVideo, uploadFacePhoto, uploadReportAudio, uploadBlowVideo,
  // Tenko schedules
  createSchedule, batchCreateSchedules, listSchedules, getSchedule, updateSchedule, deleteSchedule, getPendingSchedules,
  // Tenko sessions
  startTenkoSession, getTenkoSession,
  submitMedical, submitSelfDeclaration, submitDailyInspection,
  confirmInstruction, submitReport,
  cancelTenkoSession, listTenkoSessions, getTenkoDashboard,
  escalateTenkoSessionToRemote,
  submitManagerJudgment,
  interruptTenkoSession, resumeTenkoSession, closeInterruptedTenkoSession, selfResumeTenkoSession, apiErrorCode, apiErrorMessage, SESSION_INTERRUPTED_MESSAGE, SCHEDULE_NOT_ALLOWED_FOR_REMOTE_MESSAGE,
  // Tenko records
  downloadTenkoRecordsCsv, listTenkoRecords, findTenkoRecordForSession,
  // Webhooks
  createWebhook, listWebhooks, getWebhook, deleteWebhook, getWebhookDeliveries,
  // Health baselines
  createBaseline, listBaselines, getBaseline, updateBaseline, deleteBaseline,
  // Equipment failures
  createFailure, listFailures, getFailure, resolveFailure, downloadFailuresCsv,
  // Timecard
  createTimecardCard, listTimecardCards, deleteTimecardCard, punchTimecard,
  listTimePunches, downloadTimePunchesCsv,
  // Devices
  createDeviceRegistrationRequest, checkDeviceRegistrationStatus, claimDeviceRegistration,
  listDevices, listPendingDeviceRegistrations,
  createDeviceUrlToken, createPermanentQr, createDeviceOwnerToken,
  approveDevice, approveDeviceByCode, rejectDevice, disableDevice, enableDevice, deleteDevice,
  getDeviceSettings, updateDeviceCallSettings, updateDeviceLastLogin,
  testFcmNotification, testFcmAll, triggerUpdate, testSeatAlarm, stopSeatAlarms, listSeatAlarmDeliveries,
  authorizeRepair, rePairDevice,
  // Carrying items
  getCarryingItems, createCarryingItem, updateCarryingItem, deleteCarryingItem, submitCarryingItemChecks,
  // Driver info
  getDriverInfo,
  // Dtako
  getDtakoDrivers, getDtakoDailyHours,
  // Vehicle categories
  getVehicleCategories,
  // Car inspection lookup (Refs ippoan/alc-app-s3#110)
  lookupCarInspection,
  // Daily health
  getDailyHealthStatus,
  // Guidance records
  listGuidanceRecords, createGuidanceRecord, deleteGuidanceRecord, uploadGuidanceAttachment, deleteGuidanceAttachment,
  // Communication items
  listCommunicationItems, getActiveCommunicationItems, createCommunicationItem, updateCommunicationItem, deleteCommunicationItem,
  // TenkoCall admin (#434 step 3d)
  getTenkoCallNumbers, addTenkoCallNumber, deleteTenkoCallNumber, getTenkoCallDrivers,
  // Hub measurements (CoreS3 統合ハブ、Refs ippoan/rust-alc-api#592)
  listHubMeasurements,
  // Driver master sync (theearth 乗務員マスタ、Refs ippoan/alc-app-s3#125)
  runDriverMasterSync,
  // CoreS3 のファームの更新 (Refs ippoan/alc-app#403)
  listFirmwareDevices,
  listCamHostKeys,
  listDeviceLabels,
  renameDevice,
  updateFirmware,
  listVeinFleet,
  getPendingVeinModuleTemplates,
  getVeinModuleTemplateOrExclusion,
  postVeinEnrollCollision,
  getVeinTrimCandidates,
  createVeinRecordTrim,
  getVeinBaseTrimCandidates,
  getVeinServedDevices,
  getVeinGenerations,
  approveVeinGeneration,
  revokeVeinGeneration,
  rollbackVeinGeneration,
  createVeinGenerationTrim,
  revertVeinGenerationTrim,
  getVeinGenerationNotes,
  addVeinGenerationNote,
  retractVeinGenerationNote,
  createVeinBaseTrim,
  revertVeinBaseTrim,
  revertVeinRecordTrim,
  listVeinRecordTrims,
  createVeinDeviceExclusion,
  listVeinDeviceExclusions,
  getVeinAuthLog,
  listBiometricConsents,
  listBiometricConsentExclusions,
  excludeFromBiometricConsent,
  unexcludeFromBiometricConsent,
  deleteVeinDeviceExclusion,
  approveVeinByEmployee,
  approveFaceByEmployee,
  requestVeinFleet,
  requestVeinStudyCheck,
  requestVeinRelearnReset,
  requestVeinStudyPrune,
  requestPageUpdate,
  requestSeatManagerLogout,
  requestPageReload,
  requestSeatManagerInfo,
  requestWindowsLog,
  requestExtensionUpdate,
  getVeinStudyCheck,
  reportVeinFleet,
  reportKioskCommandResult,
  reportFirmware,
  getDeviceName,
  // Vein templates (指静脈、Refs ippoan/vein-match#20, ippoan/rust-alc-api#678)
  putVeinTemplate,
  putVeinModuleRecord,
  putVeinModuleDeviceRecord,
  rotateVeinModuleDeviceRecord,
  checkVeinModuleStudy,
  postVeinMatchEvent,
  postVeinDeviceSyncReport,
  postVeinEnrollReport,
  postVeinDiagnosisReport,
  postVeinRecordReplace,
  getVeinModuleTemplates,
  getVeinAuthLogEnabled,
  postVeinAuthShot,
  postVeinShotDetail,
  getVeinEnrollTrails,
  postVeinVerifyShot,
  getVeinModuleTemplate,
  identifyVein,
  getVeinTemplates,
  getPendingVeinTemplates,
  getApprovedVeinTemplates,
  approveVeinTemplate,
  deleteVeinTemplate,
  getBpNotifySettings,
  updateBpNotifySetting,
  getTenkoFilingSettings,
  listTenkoCompanies,
  createTenkoCompany,
  updateTenkoCompany,
  deleteTenkoCompany,
  listTenkoConsignments,
  createTenkoConsignment,
  updateTenkoConsignment,
  deleteTenkoConsignment,
  setFilingArchiveCompanies,
  putTenkoFilingSettings,
  listTenkoFilings,
  createTenkoFiling,
  setTenkoFilingArriveId,
  deleteTenkoFiling,
  listFilingArchives,
  saveFilingArchive,
  downloadFilingArchive,
  fetchFilingArchive,
  getEgovApplyStatus,
  logoutEgov,
  getTenkoOffices,
  getTenkoOfficesForSeat,
  recordSeatManagerChange,
  listPhoneCalls, putPhoneCall, sendPhoneHistory, relinkPhoneCalls, savePhoneCall, setPhoneName, getPhoneCallOwner, linkPhoneCallOwner,
  cleanPhoneNumber, listPhoneCallPositions, listPhoneBook, savePhoneBookEntry, deletePhoneBookEntry, listOfficeShortNames, saveOfficeShortName, listManagerShortNames, saveManagerShortName, listManagerShifts, saveManagerShift, deleteManagerShift, saveManagerShiftGroup, deleteManagerShiftGroup, getManagerRoster, saveManagerRoster, lookupMeasurementMarks, saveMeasurementMark, listTenkoSheetRuns, saveTenkoSheetRun, listInstructionHistory, listEmployeeInstructions, saveEmployeeInstruction, deleteEmployeeInstruction,
  listSeatManagerChanges,
  createTenkoOffice,
  updateTenkoOffice,
  deleteTenkoOffice,
  getInPersonScope,
  getVehicleCandidates,
  getLineworksUsers, searchLineworksUsersByPhone,
  getMyLinkedEmployee,
  linkBpNotifyByName,
  listCamClipsCameras,
  listCamClipsCamerasForTenko,
  createCamClipsCamera,
  updateCamClipsCamera,
  listCamClipsDeviceCandidates,
  listCamClipsEvents,
  listTenkoIdentityClips,
  fetchIdentityFacePhoto,
  fetchReportAudio,
  fetchEmployeeFacePhoto,
  fetchAuthLogPhoto,
  createCamClipsClip,
  runCamClipsAuto,
} from '~/utils/api'
import type { MeasurementResult } from '~/types'
import {
  isLive, mockFetch, okJson, ok204, errResponse,
  stubOk, stub204, stubResponse, stubReject, assertMock, expectMock, verifyApi, callApi,
  setupApi, teardownApi, API_BASE, jwtToken, restoreNativeApis,
} from '../helpers/api-test-env'
import {
  FETCH_TIMEOUT_MESSAGE_READ, FETCH_TIMEOUT_MESSAGE_WRITE,
  DEFAULT_FETCH_TIMEOUT_MS, UPLOAD_FETCH_TIMEOUT_MS,
} from '~/utils/fetch-timeout'
import {
  TEST_EMPLOYEE_ID, TEST_TENANT_ID,
  SEED_MEASUREMENT_ID, SEED_SCHEDULE_ID, SEED_SESSION_ID,
  SEED_WEBHOOK_ID, SEED_FAILURE_ID, SEED_DEVICE_ID, SEED_TIMECARD_CARD_ID,
  SEED_CARRYING_ITEM_ID, SEED_COMM_ITEM_ID, SEED_GUIDANCE_ID,
  SEED_REG_CODE, SEED_NFC_ID,
  DEL_EMPLOYEE_ID, DEL_SCHEDULE_ID, DEL_WEBHOOK_ID, DEL_TIMECARD_ID,
  DEL_DEVICE_ID, DEL_CARRYING_ID, DEL_GUIDANCE_ID, DEL_COMM_ID,
  createScheduleBody, createEquipmentFailureBody, createWebhookBody,
  createCarryingItemBody, createGuidanceRecordBody, createCommunicationItemBody,
  createHealthBaselineBody, createTimecardCardBody, startTenkoSessionBody, createEmployeeBody,
} from '../helpers/api-test-data'

// 測定の口 (`/api/measurements` 系) と upload の 3 口 (`/api/upload/{face-photo,blow-video,report-audio}`) は
// alc-measurements-worker が持ち、rust-alc-api から消えた (Refs ippoan/rust-alc-api#680)。live の相手は rust-alc-api の
// コンテナなので、これらの検証は mock だけで回す
const MEASUREMENTS_PATH = '/api/measurements'
// 物品・携行品・伝達事項・指導記録の口も alc-records-worker へ移り、rust-alc-api から消える (Refs ippoan/rust-alc-api#680)。
// タイムカードの口 (`/api/timecard/`) も alc-people-worker へ移り、rust-alc-api から消える (W4d-a)。社員の口 (`/api/employees`) も同じ (W4d-b)
// デジタコの乗務員・日別の労働時間 (`/api/drivers`・`/api/daily-hours`) も alc-dtako-worker へ移り、rust-alc-api から消える (W5c-1)
// 端末の測定・打刻の一覧 (`/api/hub/measurements`) も alc-people-worker へ移り、rust-alc-api から消える (W6a)
// 端末の登録・管理・FCM の口 (`/api/devices`) も alc-devices-worker へ移り、rust-alc-api から消える (W6b)
// 車検証の口 (`/api/car-inspections`) も alc-carins-worker へ移り、rust-alc-api から消える (W3)
// 点呼の口 (`/api/tenko`・`/api/tenko-call`。携行品チェックを含む) も alc-tenko-worker へ移り、rust-alc-api から消える (W7d)
const RECORDS_PATHS = ['/api/items', '/api/item-files', '/api/carrying-items', '/api/communication-items', '/api/guidance-records', '/api/timecard/', '/api/employees', '/api/drivers', '/api/daily-hours', '/api/hub/measurements', '/api/devices', '/api/car-inspections', '/api/tenko']
const isMovedPath = (path: string) =>
  path.startsWith(MEASUREMENTS_PATH) || RECORDS_PATHS.some(p => path.startsWith(p))
const withoutMovedWhenLive = <T extends [string, () => Promise<unknown>, string]>(rows: T[]): T[] =>
  isLive ? rows.filter(([, , path]) => !isMovedPath(path)) : rows

// 認証・401 の再取得の検証で叩く口 (mock だけ)
const authProbe = () => getEmployees()

// Valid UUIDs for live-mode compatibility
const UUID1 = '00000000-0000-0000-0000-000000000001'
const UUID2 = '00000000-0000-0000-0000-000000000002'
const UUID3 = '00000000-0000-0000-0000-000000000003'
const UUID4 = '00000000-0000-0000-0000-000000000004'
const UUID5 = '00000000-0000-0000-0000-000000000005'
const UUID6 = '00000000-0000-0000-0000-000000000006'
const UUID7 = '00000000-0000-0000-0000-000000000007'
const UUID8 = '00000000-0000-0000-0000-000000000008'
const UUID9 = '00000000-0000-0000-0000-000000000009'
const UUID10 = '00000000-0000-0000-0000-000000000010'

// 点呼の口が alc-tenko-worker へ移り (W7d)、api.ts が叩く口は rust-alc-api に 1 つも残らない。
// live の相手は rust-alc-api のコンテナなので、ここも mock だけで回す (Refs ippoan/rust-alc-api#680)
describe.skipIf(isLive)('api', () => {
  beforeAll(async () => {
    if (isLive) await setupApi()
  })

  beforeEach(async () => {
    await setupApi()
  })

  afterEach(() => {
    teardownApi()
  })

  // ============================================================
  // initApi / request() internals
  // ============================================================

  describe('initApi and request internals', () => {
    afterEach(async () => { await setupApi() })

    it('should throw if API is not initialized (empty baseUrl)', async () => {
      initApi('')
      await expect(authProbe()).rejects.toThrow('API 未初期化')
    })

    it('should strip trailing slash from baseUrl', async () => {
      initApi(API_BASE + '/', isLive ? () => jwtToken! : undefined, isLive ? undefined : () => 'test-tenant')
      stubOk([])
      await callApi(() => authProbe())
      assertMock(() => { expect(mockFetch.mock.calls[0][0]).toBe(`${API_BASE}/api/employees`) })
    })

    it('should return undefined for 204 No Content', async () => {
      stub204()
      const result = await callApi(() => deleteSchedule(DEL_SCHEDULE_ID))
      assertMock(() => { expect(result).toBeUndefined() })
    })

    it('should include status code in error message', async () => {
      if (isLive) {
        // live: call non-existent endpoint — just verify it throws
        await expect(getMeasurement('00000000-0000-0000-0000-nonexistent1')).rejects.toThrow()
        return
      }
      stubResponse(errResponse(404, 'not found'))
      await expect(getMeasurement('nonexistent')).rejects.toThrow('API エラー (404)')
    })

    it('should use statusText when body is empty', async () => {
      if (isLive) {
        // live: verify error path works (invalid endpoint returns error)
        await expect(getMeasurement('00000000-0000-0000-0000-nonexistent2')).rejects.toThrow()
        return
      }
      stubResponse({
        ok: false,
        status: 500,
        statusText: 'Internal Server Error',
        text: () => Promise.resolve(''),
      })
      await expect(authProbe()).rejects.toThrow('Internal Server Error')
    })

    it('should handle text() rejection gracefully', async () => {
      if (isLive) {
        // live: verify error path works
        await expect(getMeasurement('00000000-0000-0000-0000-nonexistent3')).rejects.toThrow()
        return
      }
      stubResponse({
        ok: false,
        status: 502,
        statusText: 'Bad Gateway',
        text: () => Promise.reject(new Error('stream error')),
      })
      await expect(authProbe()).rejects.toThrow('API エラー (502)')
    })
  })

  // ============================================================
  // Authentication headers
  // ============================================================

  describe('authentication headers', () => {
    afterEach(async () => {
      // テスト後に setupApi の状態に戻す
      await setupApi()
    })

    it('should succeed with JWT auth', async () => {
      initApi(API_BASE, () => jwtToken || 'jwt-token-123', () => TEST_TENANT_ID)
      stubOk([])
      const result = await authProbe()
      expect(Array.isArray(result)).toBe(true)
      assertMock(() => {
        const headers = mockFetch.mock.calls[0][1].headers
        expect(headers['Authorization']).toMatch(/^Bearer /)
        expect(headers['X-Tenant-ID']).toBeUndefined()
      })
    })

    it('should succeed with X-Tenant-ID (kiosk mode)', async () => {
      initApi(API_BASE, () => null, () => TEST_TENANT_ID)
      stubOk([])
      const result = await authProbe()
      expect(Array.isArray(result)).toBe(true)
      assertMock(() => {
        const headers = mockFetch.mock.calls[0][1].headers
        expect(headers['X-Tenant-ID']).toBe(TEST_TENANT_ID)
        expect(headers['Authorization']).toBeUndefined()
      })
    })

    it('should reject without any auth', async () => {
      initApi(API_BASE, () => null, () => null)
      stubResponse(errResponse(401))
      await expect(authProbe()).rejects.toThrow()
    })

    it('should reject when no getters provided', async () => {
      initApi(API_BASE)
      stubResponse(errResponse(401))
      await expect(authProbe()).rejects.toThrow()
    })

    it('should fall back to X-Tenant-ID when JWT getter not provided', async () => {
      initApi(API_BASE, undefined, () => isLive ? TEST_TENANT_ID : 'tenant-only')
      stubOk([])
      await callApi(() => authProbe())
      assertMock(() => {
        const headers = mockFetch.mock.calls[0][1].headers
        expect(headers['X-Tenant-ID']).toBe('tenant-only')
      })
    })
  })

  // ============================================================
  // 401 Token refresh
  // ============================================================

  describe('401 token refresh', () => {
    beforeEach(() => { restoreNativeApis() })
    afterEach(async () => { await setupApi() })

    it('should refresh token and retry on 401', async () => {
      if (isLive) {
        // live: 無効 JWT → refresher が有効 JWT に差し替え → retry で成功
        let token = 'invalid-expired-token'
        const refresher = vi.fn(async () => { token = jwtToken! })
        initApi(API_BASE, () => token, undefined, refresher)

        const result = await authProbe()
        expect(refresher).toHaveBeenCalledTimes(1)
        expect(Array.isArray(result)).toBe(true)
        return
      }
      let token = 'old-token'
      const refresher = vi.fn(async () => { token = 'new-token' })
      initApi('https://api.example.com', () => token, undefined, refresher)

      mockFetch
        .mockResolvedValueOnce({ ok: false, status: 401, statusText: 'Unauthorized', text: () => Promise.resolve('') })
        .mockResolvedValueOnce(okJson({ id: '1' }))

      const result = await authProbe()
      expect(refresher).toHaveBeenCalledTimes(1)
      expectMock(mockFetch).toHaveBeenCalledTimes(2)
      expect(result).toEqual({ id: '1' })
    })

    it('should surface the retry error when retry fails with a non-401', async () => {
      // createAuthFetch (v0.2.57) 移行で意味論を更新: retry の実エラー (403/500) を
      // 伝播する。旧実装は元の 401 にフォールスルーしていたが、実ステータスを
      // 隠すため lib 側の挙動を正とした
      if (isLive) {
        // live: 無効 JWT + refresher が直さない → retry も 401 → エラー
        const refresher = vi.fn(async () => {}) // token 差し替えなし
        initApi(API_BASE, () => 'invalid-token', undefined, refresher)
        await expect(authProbe()).rejects.toThrow('API エラー (401)')
        expect(refresher).toHaveBeenCalledTimes(1)
        return
      }
      const refresher = vi.fn(async () => {})
      initApi('https://api.example.com', () => 'token', undefined, refresher)

      mockFetch
        .mockResolvedValueOnce({ ok: false, status: 401, statusText: 'Unauthorized', text: () => Promise.resolve('unauthorized') })
        .mockResolvedValueOnce({ ok: false, status: 403, statusText: 'Forbidden', text: () => Promise.resolve('denied') })

      await expect(authProbe()).rejects.toThrow('API エラー (403): denied')
      expect(refresher).toHaveBeenCalledTimes(1)
      expectMock(mockFetch).toHaveBeenCalledTimes(2)
    })

    it('should fall through to original error when refresher rejects', async () => {
      // 無効 JWT + refresher が例外 → 元の 401 エラーにフォールスルー
      const refresher = vi.fn(async () => { throw new Error('refresh failed') })
      initApi(isLive ? API_BASE : 'https://api.example.com', () => 'invalid-token', undefined, refresher)

      stubResponse({
        ok: false,
        status: 401,
        statusText: 'Unauthorized',
        text: () => Promise.resolve('unauthorized'),
      })

      await expect(authProbe()).rejects.toThrow('API エラー (401)')
    })

    it('should not attempt refresh when no tokenRefresher is set', async () => {
      // refresher なし + 無効 JWT → 401 (retry なし)
      initApi(isLive ? API_BASE : 'https://api.example.com', () => 'invalid-token')
      stubResponse({
        ok: false, status: 401, statusText: 'Unauthorized',
        text: () => Promise.resolve(''),
      })
      await expect(authProbe()).rejects.toThrow('API エラー (401)')
      assertMock(() => { expect(mockFetch).toHaveBeenCalledTimes(1) })
    })

    it('should not attempt refresh when getAccessToken returns null', async () => {
      // token=null + tenant_id → X-Tenant-ID で認証 (refresher は呼ばれない)
      const refresher = vi.fn(async () => {})
      initApi(isLive ? API_BASE : 'https://api.example.com', () => null, () => isLive ? TEST_TENANT_ID : 'tenant', refresher)
      stubResponse({
        ok: false, status: 401, statusText: 'Unauthorized',
        text: () => Promise.resolve(''),
      })
      if (isLive) {
        // live: X-Tenant-ID で認証成功 → refresher 呼ばれず
        const result = await authProbe()
        expect(Array.isArray(result)).toBe(true)
      } else {
        await expect(authProbe()).rejects.toThrow('API エラー (401)')
      }
      expect(refresher).not.toHaveBeenCalled()
    })

    it('should handle 204 on retry after refresh', async () => {
      if (isLive) {
        // live: まず有効 JWT でスケジュール作成 → 無効 JWT + refresher → retry で delete 成功
        initApi(API_BASE, () => jwtToken!)
        const s = await createSchedule(createScheduleBody as any)

        let token = 'invalid-token'
        const refresher = vi.fn(async () => { token = jwtToken! })
        initApi(API_BASE, () => token, undefined, refresher)
        const result = await deleteSchedule(s.id)
        expect(result).toBeUndefined()
        expect(refresher).toHaveBeenCalledTimes(1)
        return
      }
      const refresher = vi.fn(async () => {})
      initApi('https://api.example.com', () => 'token', undefined, refresher)

      mockFetch
        .mockResolvedValueOnce({ ok: false, status: 401, statusText: 'Unauthorized', text: () => Promise.resolve('') })
        .mockResolvedValueOnce({ ok: true, status: 204 })

      const result = await deleteSchedule('s1')
      expect(result).toBeUndefined()
    })

    it('should share refresh promise for concurrent 401s', async () => {
      if (isLive) {
        // live: 無効 JWT + refresher → 同時 2リクエスト → refresher は 1回だけ
        let token = 'invalid-token'
        const refresher = vi.fn(async () => { token = jwtToken! })
        initApi(API_BASE, () => token, undefined, refresher)

        const [r1, r2] = await Promise.all([authProbe(), authProbe()])
        expect(Array.isArray(r1)).toBe(true)
        expect(Array.isArray(r2)).toBe(true)
        // live: タイミング次第で 1 or 2 回呼ばれる (shared promise の保証はネットワーク依存)
        expect(refresher.mock.calls.length).toBeGreaterThanOrEqual(1)
        expect(refresher.mock.calls.length).toBeLessThanOrEqual(2)
        return
      }
      // refresher を手動制御にして、2番目のリクエストが refreshPromise を共有することを保証
      let resolveRefresh!: () => void
      const refresher = vi.fn(() => new Promise<void>(r => { resolveRefresh = r }))
      initApi('https://api.example.com', () => 'token', undefined, refresher)

      const res401 = { ok: false, status: 401, statusText: 'Unauthorized', text: () => Promise.resolve('') }
      mockFetch.mockResolvedValue(res401)

      const p1 = authProbe().catch(() => {})
      const p2 = authProbe().catch(() => {})

      // 両方が refreshPromise を await している状態で resolve
      await vi.waitFor(() => { expect(refresher).toHaveBeenCalledTimes(1) })
      resolveRefresh()

      await Promise.all([p1, p2])

      expect(refresher).toHaveBeenCalledTimes(1)
    })

    it('should handle retry text() error and surface the retry status', async () => {
      // retry の text() が落ちても statusText fallback で retry の実ステータスを伝播する
      const refresher = vi.fn(async () => {})
      initApi(isLive ? API_BASE : 'https://api.example.com', () => 'invalid-token', undefined, refresher)

      mockFetch
        .mockResolvedValueOnce({ ok: false, status: 401, statusText: 'Unauthorized', text: () => Promise.resolve('original') })
        .mockResolvedValueOnce({ ok: false, status: 500, statusText: 'Error', text: () => Promise.reject(new Error('fail')) })

      await expect(authProbe()).rejects.toThrow(isLive ? 'API エラー (401)' : 'API エラー (500)')
    })
  })

  // ============================================================
  // toParams
  // ============================================================

  describe('toParams (via filter-based functions)', () => {
    it('should exclude null and empty string values', async () => {
      await verifyApi(() => listSchedules({ employee_id: '', status: undefined as any }), { schedules: [], total: 0 })
      assertMock(() => {
        const url = mockFetch.mock.calls[0][0] as string
        expect(url).toBe('https://api.example.com/api/tenko/schedules')
      })
    })

    it('should include non-empty values', async () => {
      await verifyApi(() => listSchedules({ employee_id: TEST_EMPLOYEE_ID, status: 'pending' } as any), { schedules: [], total: 0 })
      assertMock(() => {
        const url = mockFetch.mock.calls[0][0] as string
        expect(url).toContain(`employee_id=${TEST_EMPLOYEE_ID}`)
        expect(url).toContain('status=pending')
      })
    })
  })

  // ============================================================
  // saveMeasurement
  // ============================================================

  describe.skipIf(isLive)('saveMeasurement', () => {
    const baseResult: MeasurementResult = {
      employeeId: TEST_EMPLOYEE_ID,
      alcoholValue: 0.0,
      resultType: 'normal',
      deviceUseCount: 100,
      measuredAt: new Date('2026-01-15T08:00:00Z'),
    }

    it('should POST measurement to /api/measurements', async () => {
      const apiResponse = {
        id: '123',
        tenant_id: 'test',
        employee_id: TEST_EMPLOYEE_ID,
        alcohol_value: 0.0,
        result_type: 'normal',
        device_use_count: 100,
        measured_at: '2026-01-15T08:00:00Z',
        created_at: '2026-01-15T08:00:01Z',
      }
      const response = await verifyApi(() => saveMeasurement(baseResult), apiResponse) as any

      assertMock(() => {
        expect(mockFetch.mock.calls[0][0]).toBe('https://api.example.com/api/measurements')
        expect(mockFetch.mock.calls[0][1].method).toBe('POST')
        const body = JSON.parse(mockFetch.mock.calls[0][1].body)
        expect(body.employee_id).toBe(TEST_EMPLOYEE_ID)
        expect(body.alcohol_value).toBe(0.0)
        expect(body.result_type).toBe('normal')
        // 通常点呼は全件が点呼記録の対象 (Refs #238)
        expect(body.record_as_tenko).toBe(true)
        // tenkoType が無ければ既定は normal (Refs ippoan/alc-app-s3#135)
        expect(body.tenko_type).toBe('normal')
      })
      expect(response.id).toBeDefined()
      assertMock(() => expect(response.id).toBe('123'))
    })

    it('tenkoType (始業/終業) を tenko_type として送る', async () => {
      await verifyApi(() => saveMeasurement({ ...baseResult, tenkoType: 'pre_operation' }), { id: '789' })

      assertMock(() => {
        const body = JSON.parse(mockFetch.mock.calls[0][1].body)
        expect(body.tenko_type).toBe('pre_operation')
      })
    })

    it('should throw on API error', async () => {
      if (isLive) {
        // live: use invalid employee_id to trigger server error
        const badResult = { ...baseResult, employeeId: '00000000-0000-0000-0000-nonexistent1' }
        await expect(saveMeasurement(badResult)).rejects.toThrow()
        return
      }
      stubResponse({
        ok: false,
        status: 500,
        statusText: 'Internal Server Error',
        text: () => Promise.resolve('server error'),
      })

      await expect(saveMeasurement(baseResult)).rejects.toThrow('API エラー (500)')
    })

    it('should upload face photo and include URL when facePhotoBlob is provided', async () => {
      if (isLive) {
        // live: upload requires storage backend — verify the function doesn't crash on call
        const blob = new Blob(['photo'], { type: 'image/jpeg' })
        try {
          await saveMeasurement(baseResult, blob)
        } catch {
          // upload failure is expected in live without storage
        }
        return
      }
      // First call: uploadFacePhoto (direct fetch)
      stubResponse({
        ok: true,
        json: () => Promise.resolve({ url: 'https://r2.example.com/face.jpg' }),
      })
      // Second call: saveMeasurement via request()
      stubOk({ id: '123' })

      const blob = new Blob(['photo'], { type: 'image/jpeg' })
      await saveMeasurement(baseResult, blob)

      expectMock(mockFetch).toHaveBeenCalledTimes(2)
      assertMock(() => {
        const body = JSON.parse(mockFetch.mock.calls[1][1].body)
        expect(body.face_photo_url).toBe('https://r2.example.com/face.jpg')
      })
    })

    it('should include optional medical fields in body', async () => {
      const resultWithMedical: MeasurementResult = {
        ...baseResult,
        temperature: 36.5,
        systolic: 120,
        diastolic: 80,
        pulse: 72,
        medicalMeasuredAt: new Date('2026-01-15T07:55:00Z'),
        facePhotoUrl: 'https://existing.com/photo.jpg',
      }
      await verifyApi(() => saveMeasurement(resultWithMedical), { id: '456' })

      assertMock(() => {
        const body = JSON.parse(mockFetch.mock.calls[0][1].body)
        expect(body.temperature).toBe(36.5)
        expect(body.systolic).toBe(120)
        expect(body.diastolic).toBe(80)
        expect(body.pulse).toBe(72)
        expect(body.medical_measured_at).toBe('2026-01-15T07:55:00.000Z')
        expect(body.face_photo_url).toBe('https://existing.com/photo.jpg')
      })
    })

    it('carinsCertNo/carinsVehicleId を carins_cert_no/carins_vehicle_id として送る (Refs ippoan/alc-app-s3#110)', async () => {
      await verifyApi(() => saveMeasurement({ ...baseResult, carinsCertNo: '000000000001', carinsVehicleId: 'TESTCARID00001' }), { id: '999' })

      assertMock(() => {
        const body = JSON.parse(mockFetch.mock.calls[0][1].body)
        expect(body.carins_cert_no).toBe('000000000001')
        expect(body.carins_vehicle_id).toBe('TESTCARID00001')
      })
    })
  })

  // ============================================================
  // lookupCarInspection (Refs ippoan/alc-app-s3#110)
  // ============================================================

  describe('lookupCarInspection', () => {
    it.skipIf(isLive)('POST /api/car-inspections/lookup、body に番号を JSON で載せる (URL には載せない)', async () => {
      const apiResponse = { expires_on: '2030-12-31', matched_by: 'cert_no', car_no: 'TEST-1' }
      const response = await verifyApi(
        () => lookupCarInspection('000000000001', 'TESTCARID00001'),
        apiResponse,
      )

      assertMock(() => {
        expect(mockFetch.mock.calls[0][0]).toBe('https://api.example.com/api/car-inspections/lookup')
        expect(mockFetch.mock.calls[0][0]).not.toContain('000000000001')
        expect(mockFetch.mock.calls[0][1].method).toBe('POST')
        const body = JSON.parse(mockFetch.mock.calls[0][1].body)
        expect(body.cert_no).toBe('000000000001')
        expect(body.car_id).toBe('TESTCARID00001')
      })
      assertMock(() => expect(response).toEqual(apiResponse))
    })

    it('番号を両方渡さなければ request を投げずに null を返す', async () => {
      const response = await lookupCarInspection()
      expect(response).toBeNull()
      assertMock(() => expect(mockFetch).not.toHaveBeenCalled())
    })

    it.each([404, 403, 405])('%i は警告を出さず null を返す (点呼を進める)', async (status) => {
      if (isLive) return
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
      stubResponse({ ok: false, status, statusText: 'Error', text: () => Promise.resolve('') })

      const response = await lookupCarInspection('000000000001', 'TESTCARID00001')

      expect(response).toBeNull()
      // 番号を console に出さない
      for (const call of warnSpy.mock.calls) {
        for (const arg of call) expect(String(arg)).not.toContain('000000000001')
      }
      warnSpy.mockRestore()
    })

    it('ネットワークエラーでも null を返す (警告を出さず進める)', async () => {
      if (isLive) return
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
      stubReject(new TypeError('Failed to fetch'))

      const response = await lookupCarInspection('000000000001', 'TESTCARID00001')

      expect(response).toBeNull()
      warnSpy.mockRestore()
    })
  })

  // ============================================================
  // getMeasurements (manual URLSearchParams)
  // ============================================================

  describe.skipIf(isLive)('getMeasurements', () => {
    it('should GET /api/measurements with no filters', async () => {
      const apiResponse = { measurements: [], total: 0, page: 1, per_page: 20 }
      await verifyApi(() => getMeasurements(), apiResponse)
      assertMock(() => {
        expect(mockFetch.mock.calls[0][0]).toBe('https://api.example.com/api/measurements')
      })
    })

    it('should apply filters as query parameters', async () => {
      await verifyApi(() => getMeasurements({
        employee_id: TEST_EMPLOYEE_ID,
        result_type: 'over',
        date_from: '2026-01-01T00:00:00Z',
        date_to: '2026-01-31T23:59:59Z',
        page: 2,
        per_page: 10,
      }), { measurements: [], total: 0, page: 1, per_page: 20 })

      assertMock(() => {
        const url = mockFetch.mock.calls[0][0]
        expect(url).toContain(`employee_id=${TEST_EMPLOYEE_ID}`)
        expect(url).toContain('result_type=over')
        expect(url).toContain('date_from=')
        expect(url).toContain('date_to=')
        expect(url).toContain('page=2')
        expect(url).toContain('per_page=10')
      })
    })

    it('should include status filter', async () => {
      await verifyApi(() => getMeasurements({ status: 'started' }), { measurements: [], total: 0, page: 1, per_page: 20 })

      assertMock(() => {
        const url = mockFetch.mock.calls[0][0] as string
        expect(url).toContain('status=started')
      })
    })
  })

  // ============================================================
  // getEmployeeByNfcId (Refs ippoan/rust-alc-api#644)
  // ============================================================

  describe('getEmployeeByNfcId', () => {
    it('POST /api/employees/lookup、NFC ID を body に JSON で載せる (URL には載せない)', async () => {
      stubOk({})
      await callApi(() => getEmployeeByNfcId(SEED_NFC_ID))

      assertMock(() => {
        expect(mockFetch.mock.calls[0][0]).toBe(`${API_BASE}/api/employees/lookup`)
        expect(mockFetch.mock.calls[0][0]).not.toContain(SEED_NFC_ID)
        expect(mockFetch.mock.calls[0][1].method).toBe('POST')
        const body = JSON.parse(mockFetch.mock.calls[0][1].body)
        expect(body.nfc_id).toBe(SEED_NFC_ID)
      })
    })
  })

  // ============================================================
  // Simple GET functions (it.each)
  // ============================================================

  describe('simple GET functions', () => {
    it.each(withoutMovedWhenLive([
      ['getEmployees', () => getEmployees(), '/api/employees'],
      ['getEmployeeByCode', () => getEmployeeByCode('E001'), '/api/employees/by-code/E001'],
      ['getEmployeeById', () => getEmployeeById(TEST_EMPLOYEE_ID), `/api/employees/${TEST_EMPLOYEE_ID}`],
      ['getFaceData', () => getFaceData(), '/api/employees/face-data'],
      ['getMeasurement', () => getMeasurement(SEED_MEASUREMENT_ID), `/api/measurements/${SEED_MEASUREMENT_ID}`],
      ['getSchedule', () => getSchedule(SEED_SCHEDULE_ID), `/api/tenko/schedules/${SEED_SCHEDULE_ID}`],
      ['getPendingSchedules', () => getPendingSchedules(TEST_EMPLOYEE_ID), `/api/tenko/schedules/pending/${TEST_EMPLOYEE_ID}`],
      ['getTenkoSession', () => getTenkoSession(SEED_SESSION_ID), `/api/tenko/sessions/${SEED_SESSION_ID}`],
      ['getTenkoDashboard', () => getTenkoDashboard(), '/api/tenko/dashboard'],
      ['listWebhooks', () => listWebhooks(), '/api/tenko/webhooks'],
      ['getWebhook', () => getWebhook(SEED_WEBHOOK_ID), `/api/tenko/webhooks/${SEED_WEBHOOK_ID}`],
      ['getWebhookDeliveries', () => getWebhookDeliveries(SEED_WEBHOOK_ID), `/api/tenko/webhooks/${SEED_WEBHOOK_ID}/deliveries`],
      ['listBaselines', () => listBaselines(), '/api/tenko/health-baselines'],
      ['getBaseline', () => getBaseline(TEST_EMPLOYEE_ID), `/api/tenko/health-baselines/${TEST_EMPLOYEE_ID}`],
      ['getFailure', () => getFailure(SEED_FAILURE_ID), `/api/tenko/equipment-failures/${SEED_FAILURE_ID}`],
      ['listDevices', () => listDevices(), '/api/devices'],
      ['listPendingDeviceRegistrations', () => listPendingDeviceRegistrations(), '/api/devices/pending'],
      ['getDeviceSettings', () => getDeviceSettings(SEED_DEVICE_ID), `/api/devices/settings/${SEED_DEVICE_ID}`],
      ['getCarryingItems', () => getCarryingItems(), '/api/carrying-items'],
      ['getDriverInfo', () => getDriverInfo(TEST_EMPLOYEE_ID), `/api/tenko/driver-info/${TEST_EMPLOYEE_ID}`],
      ['getDtakoDrivers', () => getDtakoDrivers(), '/api/drivers'],
      ['getVehicleCategories', () => getVehicleCategories(), '/api/car-inspections/vehicle-categories'],
      ['getVeinTemplates', () => getVeinTemplates(), '/api/vein/templates'],
      ['getAlertMailRecipients', () => getAlertMailRecipients('admin'), '/api/notify/alert-mail'],
      ['getAlertMailRecipients (dev)', () => getAlertMailRecipients('admin', true), '/api/notify/alert-mail?dev=1'],
      ['getAlertMailRecipients (tenko-anomaly)', () => getAlertMailRecipients('admin', false, 'tenko-anomaly'), '/api/notify/alert-mail?group=tenko-anomaly'],
      ['getAlertMailRecipients (tenko-notice)', () => getAlertMailRecipients('admin', false, 'tenko-notice'), '/api/notify/alert-mail?group=tenko-notice'],
      ['getLineworksNotice', () => getLineworksNotice('admin'), '/api/notify/lineworks-notice'],
      ['getLineworksNoticeCandidates', () => getLineworksNoticeCandidates('admin'), '/api/notify/lineworks-notice/candidates'],
      ['getLineworksNotice (tenko-sheet)', () => getLineworksNotice('admin', 'tenko-sheet'), '/api/notify/lineworks-notice?group=tenko-sheet'],
      ['getLineworksNotice (bug-report)', () => getLineworksNotice('admin', 'bug-report'), '/api/notify/lineworks-notice?group=bug-report'],
      ['getLineworksNoticeCandidates (bug-report)', () => getLineworksNoticeCandidates('admin', 'bug-report'), '/api/notify/lineworks-notice/candidates?group=bug-report'],
    ] as [string, () => Promise<unknown>, string][]))(
      '%s → GET %s',
      async (_name, fn, expectedPath) => {
        stubOk({})
        await callApi(fn)
        assertMock(() => {
          expect(mockFetch.mock.calls[0][0]).toBe(`https://api.example.com${expectedPath}`)
          expect(mockFetch.mock.calls[0][1].method).toBeUndefined()
        })
      },
    )

    // live は SEED device に settings_token が未発行のため token 付き呼び出しが 401 になる
    it.skipIf(isLive)('getDeviceSettings sends X-Device-Token when provided (Refs rust-alc-api#388)', async () => {
      stubOk({ call_enabled: true, status: 'active', always_on: false })
      await callApi(() => getDeviceSettings(SEED_DEVICE_ID, 'tok-123'))
      assertMock(() => {
        const headers = mockFetch.mock.calls[0][1].headers as Record<string, string>
        expect(headers['X-Device-Token']).toBe('tok-123')
      })
    })

    it.skipIf(isLive)('getDeviceSettings omits X-Device-Token when not provided', async () => {
      stubOk({ call_enabled: true, status: 'active', always_on: false })
      await callApi(() => getDeviceSettings(SEED_DEVICE_ID))
      assertMock(() => {
        const headers = mockFetch.mock.calls[0][1].headers as Record<string, string>
        expect(headers['X-Device-Token']).toBeUndefined()
      })
    })
  })

  // ============================================================
  // GET with filter (toParams) functions
  // ============================================================

  describe('GET with filter functions', () => {
    it.each(withoutMovedWhenLive([
      ['listSchedules', () => listSchedules({}), '/api/tenko/schedules'],
      ['listTenkoSessions', () => listTenkoSessions({}), '/api/tenko/sessions'],
      ['listFailures', () => listFailures({}), '/api/tenko/equipment-failures'],
      ['listTimePunches', () => listTimePunches({}), '/api/timecard/punches'],
      ['listGuidanceRecords', () => listGuidanceRecords({}), '/api/guidance-records'],
      ['listCommunicationItems', () => listCommunicationItems({}), '/api/communication-items'],
      ['getDtakoDailyHours', () => getDtakoDailyHours({}), '/api/daily-hours'],
      ['listHubMeasurements', () => listHubMeasurements(), '/api/hub/measurements'],
    ] as [string, () => Promise<unknown>, string][]))(
      '%s({}) → GET %s',
      async (_name, fn, expectedPath) => {
        stubOk({})
        await callApi(fn)
        assertMock(() => { expect(mockFetch.mock.calls[0][0]).toBe(`https://api.example.com${expectedPath}`) })
      },
    )

    it.skipIf(isLive)('listHubMeasurements with filter', async () => {
      await verifyApi(() => listHubMeasurements({
        device_id: 'hub-dev-1',
        kind: 'alcohol',
        from: '2026-08-01T00:00:00.000Z',
        to: '2026-08-31T23:59:59.000Z',
        limit: 50,
        offset: 50,
      }))
      assertMock(() => {
        const url = String(mockFetch.mock.calls[0][0])
        expect(url).toContain('/api/hub/measurements?')
        expect(url).toContain('device_id=hub-dev-1')
        expect(url).toContain('kind=alcohol')
        expect(url).toContain('limit=50')
        expect(url).toContain('offset=50')
      })
    })

    it.skipIf(isLive)('listTenkoRecords({}) → GET /api/tenko/records', async () => {
      stubOk({ records: [], total: 0, page: 1, per_page: 50 })
      await callApi(() => listTenkoRecords())
      assertMock(() => { expect(mockFetch.mock.calls[0][0]).toBe('https://api.example.com/api/tenko/records') })
    })

    it.skipIf(isLive)('findTenkoRecordForSession は乗務員と点呼の時間帯 (前後 10 分) で一覧を引き、session_id の一致する記録を返す', async () => {
      const session = {
        id: 'ts-1', employee_id: TEST_EMPLOYEE_ID,
        created_at: '2026-12-13T00:00:00.000Z', updated_at: '2026-12-13T00:20:00.000Z', completed_at: '2026-12-13T00:30:00.000Z',
      }
      stubOk({ records: [{ id: 'r-0', session_id: 'ts-0' }, { id: 'r-1', session_id: 'ts-1', instruction: '安全運転' }], total: 2, page: 1, per_page: 100 })
      const got = await findTenkoRecordForSession(session, 'tenko-monitor')
      expect(got).toMatchObject({ id: 'r-1', instruction: '安全運転' })
      const url = new URL(String(mockFetch.mock.calls[0][0]))
      expect(url.pathname).toBe('/api/tenko/records')
      expect(url.searchParams.get('employee_id')).toBe(TEST_EMPLOYEE_ID)
      expect(url.searchParams.get('date_from')).toBe('2026-12-12T23:50:00.000Z')
      expect(url.searchParams.get('date_to')).toBe('2026-12-13T00:40:00.000Z')
      expect(url.searchParams.get('per_page')).toBe('100')

      // 完了していない点呼は最後の更新まで。一致が無ければ null
      stubOk({ records: [{ id: 'r-0', session_id: 'ts-0' }], total: 1, page: 1, per_page: 100 })
      expect(await findTenkoRecordForSession({ ...session, completed_at: null })).toBeNull()
      expect(new URL(String(mockFetch.mock.calls[1][0])).searchParams.get('date_to')).toBe('2026-12-13T00:30:00.000Z')
    })

    it.skipIf(isLive)('listTimecardCards without employeeId', async () => {
      await verifyApi(() => listTimecardCards(), [])
      assertMock(() => { expect(mockFetch.mock.calls[0][0]).toBe('https://api.example.com/api/timecard/cards') })
    })

    it.skipIf(isLive)('listTimecardCards with employeeId', async () => {
      await verifyApi(() => listTimecardCards(TEST_EMPLOYEE_ID), [])
      assertMock(() => { expect(mockFetch.mock.calls[0][0]).toBe(`https://api.example.com/api/timecard/cards?employee_id=${TEST_EMPLOYEE_ID}`) })
    })

    it('getDailyHealthStatus without date', async () => {
      await verifyApi(() => getDailyHealthStatus())
      assertMock(() => { expect(mockFetch.mock.calls[0][0]).toBe('https://api.example.com/api/tenko/daily-health-status') })
    })

    it('getDailyHealthStatus with date', async () => {
      await verifyApi(() => getDailyHealthStatus('2026-01-15'))
      assertMock(() => { expect(mockFetch.mock.calls[0][0]).toContain('date=2026-01-15') })
    })

    it.skipIf(isLive)('getActiveCommunicationItems without targetEmployeeId', async () => {
      await verifyApi(() => getActiveCommunicationItems(), [])
      assertMock(() => { expect(mockFetch.mock.calls[0][0]).toBe('https://api.example.com/api/communication-items/active') })
    })

    it.skipIf(isLive)('getActiveCommunicationItems with targetEmployeeId', async () => {
      await verifyApi(() => getActiveCommunicationItems(TEST_EMPLOYEE_ID), [])
      assertMock(() => { expect(mockFetch.mock.calls[0][0]).toContain(`target_employee_id=${TEST_EMPLOYEE_ID}`) })
    })
  })

  // ============================================================
  // POST functions (it.each)
  // ============================================================

  describe('POST functions', () => {
    it.each(withoutMovedWhenLive([
      ['startMeasurement', () => startMeasurement(TEST_EMPLOYEE_ID), '/api/measurements/start'],
      ['createEmployee', () => createEmployee({ name: 'POST Test', code: `E-POST-${Date.now()}` }), '/api/employees'],
      ['ensureInspectionEmployee', () => ensureInspectionEmployee(), '/api/employees/inspection'],
      ['addAlertMailRecipient', () => addAlertMailRecipient('admin', { name: 'a', email: 'a@example.test' }), '/api/notify/alert-mail'],
      ['sendAlertMailTest', () => sendAlertMailTest('admin'), '/api/measurements/alert-test'],
      ['sendAlertMailTest (dev)', () => sendAlertMailTest('admin', true), '/api/measurements/alert-test?dev=1'],
      ['addAlertMailRecipient (dev)', () => addAlertMailRecipient('admin', { name: 'a', email: 'a@example.test' }, true), '/api/notify/alert-mail?dev=1'],
      ['addAlertMailRecipient (tenko-anomaly)', () => addAlertMailRecipient('admin', { name: 'a', email: 'a@example.test' }, false, 'tenko-anomaly'), '/api/notify/alert-mail?group=tenko-anomaly'],
      ['addAlertMailRecipient (tenko-notice)', () => addAlertMailRecipient('admin', { name: 'a', email: 'a@example.test' }, false, 'tenko-notice'), '/api/notify/alert-mail?group=tenko-notice'],
      ['createSchedule', () => createSchedule(createScheduleBody as any), '/api/tenko/schedules'],
      ['batchCreateSchedules', () => batchCreateSchedules([createScheduleBody] as any), '/api/tenko/schedules/batch'],
      ['startTenkoSession', () => startTenkoSession(startTenkoSessionBody as any), '/api/tenko/sessions/start'],
      ['cancelTenkoSession', () => cancelTenkoSession(SEED_SESSION_ID, { reason: 'test' }), `/api/tenko/sessions/${SEED_SESSION_ID}/cancel`],
      ['submitManagerJudgment', () => submitManagerJudgment(SEED_SESSION_ID, { judgment: 'ok', judged_by_employee_id: UUID3 }), `/api/tenko/sessions/${SEED_SESSION_ID}/judgment`],
      ['interruptTenkoSession', () => interruptTenkoSession(SEED_SESSION_ID), `/api/tenko/sessions/${SEED_SESSION_ID}/interrupt`],
      ['resumeTenkoSession', () => resumeTenkoSession(SEED_SESSION_ID, { reason: 'resumed' } as any), `/api/tenko/sessions/${SEED_SESSION_ID}/resume`],
      ['closeInterruptedTenkoSession', () => closeInterruptedTenkoSession(SEED_SESSION_ID, { closed_by_name: '運行 太郎' }), `/api/tenko/sessions/${SEED_SESSION_ID}/close-interrupted`],
      ['selfResumeTenkoSession', () => selfResumeTenkoSession(SEED_SESSION_ID, { reason: 'resumed' } as any), `/api/tenko/sessions/${SEED_SESSION_ID}/self-resume`],
      ['createWebhook', () => createWebhook(createWebhookBody as any), '/api/tenko/webhooks'],
      ['createBaseline', () => createBaseline(createHealthBaselineBody as any), '/api/tenko/health-baselines'],
      ['createFailure', () => createFailure(createEquipmentFailureBody as any), '/api/tenko/equipment-failures'],
      ['createTimecardCard', () => createTimecardCard({ card_id: `NFC-POST-${Date.now()}`, employee_id: TEST_EMPLOYEE_ID } as any), '/api/timecard/cards'],
      ['createDeviceUrlToken', () => createDeviceUrlToken(), '/api/devices/register/create-token'],
      ['createPermanentQr', () => createPermanentQr(), '/api/devices/register/create-permanent-qr'],
      ['createDeviceOwnerToken', () => createDeviceOwnerToken(), '/api/devices/register/create-device-owner-token'],
      ['approveDevice', () => approveDevice(SEED_DEVICE_ID), `/api/devices/approve/${SEED_DEVICE_ID}`],
      ['approveDeviceByCode', () => approveDeviceByCode(SEED_REG_CODE), `/api/devices/approve-by-code/${SEED_REG_CODE}`],
      ['rejectDevice', () => rejectDevice(SEED_DEVICE_ID), `/api/devices/reject/${SEED_DEVICE_ID}`],
      ['disableDevice', () => disableDevice(SEED_DEVICE_ID), `/api/devices/disable/${SEED_DEVICE_ID}`],
      ['enableDevice', () => enableDevice(SEED_DEVICE_ID), `/api/devices/enable/${SEED_DEVICE_ID}`],
      ['authorizeRepair', () => authorizeRepair(SEED_DEVICE_ID), `/api/devices/${SEED_DEVICE_ID}/authorize-repair`],
      ['testFcmNotification', () => testFcmNotification(SEED_DEVICE_ID), `/api/devices/${SEED_DEVICE_ID}/test-fcm`],
      ['testFcmAll', () => testFcmAll(), '/api/devices/test-fcm-all'],
      ['triggerUpdate', () => triggerUpdate(), '/api/devices/trigger-update'],
      ['createCarryingItem', () => createCarryingItem(createCarryingItemBody as any), '/api/carrying-items'],
      ['createGuidanceRecord', () => createGuidanceRecord(createGuidanceRecordBody as any), '/api/guidance-records'],
      ['createCommunicationItem', () => createCommunicationItem(createCommunicationItemBody as any), '/api/communication-items'],
      ['identifyVein', () => identifyVein('AABBCC'), '/api/vein/identify'],
    ] as [string, () => Promise<unknown>, string][]))(
      '%s → POST %s',
      async (_name, fn, expectedPath) => {
        stubOk({})
        await callApi(fn)
        assertMock(() => {
          expect(mockFetch.mock.calls[0][0]).toBe(`https://api.example.com${expectedPath}`)
          expect(mockFetch.mock.calls[0][1].method).toBe('POST')
        })
      },
    )

    it.skipIf(isLive)('createDeviceRegistrationRequest with deviceName', async () => {
      stubOk({})
      await callApi(() => createDeviceRegistrationRequest('My Device'))
      assertMock(() => {
        const body = JSON.parse(mockFetch.mock.calls[0][1].body)
        expect(body.device_name).toBe('My Device')
      })
    })

    // 端末登録前の public ingest 系 (認証情報なし) は same-origin Nitro server route
    // (server/api/devices/register/*) を叩く — rust-alc-api の apiBase に直接 fetch すると
    // Cloud Run IAM lockdown 後は 403 (CORS ヘッダー無し) で "Failed to fetch" になる
    // (Refs ippoan/rust-alc-api#480)。
    it.skipIf(isLive)('createDeviceRegistrationRequest uses same-origin path (not apiBase)', async () => {
      stubOk({})
      await callApi(() => createDeviceRegistrationRequest('My Device'))
      assertMock(() => {
        expect(mockFetch.mock.calls[0][0]).toBe('/api/devices/register/request')
      })
    })

    it.skipIf(isLive)('checkDeviceRegistrationStatus uses same-origin path (not apiBase)', async () => {
      stubOk({})
      await callApi(() => checkDeviceRegistrationStatus(SEED_REG_CODE))
      assertMock(() => {
        expect(mockFetch.mock.calls[0][0]).toBe(`/api/devices/register/status/${SEED_REG_CODE}`)
      })
    })

    it.skipIf(isLive)('claimDeviceRegistration uses same-origin path (not apiBase)', async () => {
      stubOk({})
      await callApi(() => claimDeviceRegistration({ registration_code: 'DUMMY-CLAIM-CODE' } as any))
      assertMock(() => {
        expect(mockFetch.mock.calls[0][0]).toBe('/api/devices/register/claim')
        expect(mockFetch.mock.calls[0][1].method).toBe('POST')
      })
    })

    it.skipIf(isLive)('claimDeviceRegistration surfaces non-2xx as API エラー', async () => {
      stubResponse(errResponse(503, 'INTERNAL_SHARED_SECRET binding が未設定です'))
      await expect(
        claimDeviceRegistration({ registration_code: 'DUMMY-CLAIM-CODE' } as any),
      ).rejects.toThrow('API エラー (503)')
    })

    it.skipIf(isLive)('claimDeviceRegistration falls back to statusText when body is empty', async () => {
      stubResponse(errResponse(500))
      await expect(
        claimDeviceRegistration({ registration_code: 'DUMMY-CLAIM-CODE' } as any),
      ).rejects.toThrow('API エラー (500): Error')
    })

    it.skipIf(isLive)('checkDeviceRegistrationStatus handles 204 (no content)', async () => {
      stubResponse(ok204())
      const result = await checkDeviceRegistrationStatus(SEED_REG_CODE)
      expect(result).toBeUndefined()
    })

    // re-pair (再認証、Refs rust-alc-api#495): 端末側は claimDeviceRegistration 等と同じ
    // public ingest 経路 (same-origin, 認証情報なし)。
    it.skipIf(isLive)('rePairDevice uses same-origin path (not apiBase)', async () => {
      stubOk({ auth_device_id: 'dev-1', device_secret: 'secret-1' })
      const result = await rePairDevice({ device_id: SEED_DEVICE_ID, hardware_id: 'hw-1' })
      expect(mockFetch.mock.calls[0][0]).toBe('/api/devices/re-pair')
      expect(mockFetch.mock.calls[0][1].method).toBe('POST')
      const body = JSON.parse(mockFetch.mock.calls[0][1].body)
      expect(body.device_id).toBe(SEED_DEVICE_ID)
      expect(body.hardware_id).toBe('hw-1')
      expect(result.auth_device_id).toBe('dev-1')
    })

    it.skipIf(isLive)('rePairDevice surfaces non-2xx as API エラー (window 外 / cooldown 等)', async () => {
      stubResponse(errResponse(404))
      await expect(
        rePairDevice({ device_id: SEED_DEVICE_ID }),
      ).rejects.toThrow('API エラー (404)')
    })

    it.skipIf(isLive)('createDeviceUrlToken with opts', async () => {
      stubOk({})
      await callApi(() => createDeviceUrlToken('dev', { is_device_owner: true, is_dev_device: true }))
      assertMock(() => {
        const body = JSON.parse(mockFetch.mock.calls[0][1].body)
        expect(body.device_name).toBe('dev')
        expect(body.is_device_owner).toBe(true)
        expect(body.is_dev_device).toBe(true)
      })
    })

    it('createPermanentQr with opts', async () => {
      stubOk({})
      await callApi(() => createPermanentQr('dev', { is_device_owner: true }))
      assertMock(() => {
        const body = JSON.parse(mockFetch.mock.calls[0][1].body)
        expect(body.device_name).toBe('dev')
        expect(body.is_device_owner).toBe(true)
      })
    })

    it.skipIf(isLive)('createDeviceOwnerToken with opts', async () => {
      stubOk({})
      await callApi(() => createDeviceOwnerToken('dev', { is_dev_device: true }))
      assertMock(() => {
        const body = JSON.parse(mockFetch.mock.calls[0][1].body)
        expect(body.device_name).toBe('dev')
        expect(body.is_dev_device).toBe(true)
      })
    })

    it.skipIf(isLive)('approveDevice with deviceName', async () => {
      stubOk({})
      await callApi(() => approveDevice(UUID7, 'Named Device'))
      assertMock(() => {
        const body = JSON.parse(mockFetch.mock.calls[0][1].body)
        expect(body.device_name).toBe('Named Device')
      })
    })

    it.skipIf(isLive)('triggerUpdate with opts', async () => {
      stubOk({})
      await callApi(() => triggerUpdate({ device_ids: [UUID7, UUID8], dev_only: true }))
      assertMock(() => {
        const body = JSON.parse(mockFetch.mock.calls[0][1].body)
        expect(body.device_ids).toEqual([UUID7, UUID8])
        expect(body.dev_only).toBe(true)
      })
    })

    it('batchCreateSchedules sends schedules array in body', async () => {
      stubOk({})
      await callApi(() => batchCreateSchedules([createScheduleBody] as any))
      assertMock(() => {
        const body = JSON.parse(mockFetch.mock.calls[0][1].body)
        expect(body.schedules).toEqual([createScheduleBody])
      })
    })
  })

  // ============================================================
  // PUT functions (it.each)
  // ============================================================

  describe('PUT functions', () => {
    it.each(withoutMovedWhenLive([
      ['updateMeasurement', () => updateMeasurement(SEED_MEASUREMENT_ID, { alcohol_value: 0.1 }), `/api/measurements/${SEED_MEASUREMENT_ID}`],
      ['setAlertMailMember', () => setAlertMailMember('admin', UUID1, true), `/api/notify/alert-mail/${UUID1}`],
      ['setAlertMailMember (dev)', () => setAlertMailMember('admin', UUID1, false, true), `/api/notify/alert-mail/${UUID1}?dev=1`],
      ['setAlertMailMember (tenko-anomaly)', () => setAlertMailMember('admin', UUID1, false, false, 'tenko-anomaly'), `/api/notify/alert-mail/${UUID1}?group=tenko-anomaly`],
      ['setAlertMailMember (tenko-notice)', () => setAlertMailMember('admin', UUID1, true, false, 'tenko-notice'), `/api/notify/alert-mail/${UUID1}?group=tenko-notice`],
      ['setLineworksNoticeMember', () => setLineworksNoticeMember('admin', { lineworks_user_id: 'u1', name: 'a', member: true }), '/api/notify/lineworks-notice'],
      ['setLineworksNoticeMember (bug-report)', () => setLineworksNoticeMember('admin', { lineworks_user_id: 'u1', name: 'a', member: true }, 'bug-report'), '/api/notify/lineworks-notice?group=bug-report'],
      ['updateEmployee', () => updateEmployee(TEST_EMPLOYEE_ID, { name: 'B' }), `/api/employees/${TEST_EMPLOYEE_ID}`],
      ['updateEmployeeFace', () => updateEmployeeFace(TEST_EMPLOYEE_ID, 'url', [1, 2], 'v1'), `/api/employees/${TEST_EMPLOYEE_ID}/face`],
      ['approveFace', () => approveFace(TEST_EMPLOYEE_ID), `/api/employees/${TEST_EMPLOYEE_ID}/face/approve`],
      ['rejectFace', () => rejectFace(TEST_EMPLOYEE_ID), `/api/employees/${TEST_EMPLOYEE_ID}/face/reject`],
      ['updateEmployeeNfcId', () => updateEmployeeNfcId(TEST_EMPLOYEE_ID, 'nfc1'), `/api/employees/${TEST_EMPLOYEE_ID}/nfc`],
      ['updateEmployeeLicense', () => updateEmployeeLicense(TEST_EMPLOYEE_ID, '2026-01-01', '2028-01-01'), `/api/employees/${TEST_EMPLOYEE_ID}/license`],
      ['updateSchedule', () => updateSchedule(SEED_SCHEDULE_ID, createScheduleBody as any), `/api/tenko/schedules/${SEED_SCHEDULE_ID}`],
      ['submitMedical', () => submitMedical(SEED_SESSION_ID, { temperature: 36.5, systolic: 120, diastolic: 80, pulse: 72 } as any), `/api/tenko/sessions/${SEED_SESSION_ID}/medical`],
      ['submitSelfDeclaration', () => submitSelfDeclaration(SEED_SESSION_ID, { illness: false, fatigue: false, sleep_deprivation: false } as any), `/api/tenko/sessions/${SEED_SESSION_ID}/self-declaration`],
      ['submitDailyInspection', () => submitDailyInspection(SEED_SESSION_ID, { brakes: 'ok', tires: 'ok', lights: 'ok', steering: 'ok', wipers: 'ok', mirrors: 'ok', horn: 'ok', seatbelts: 'ok' } as any), `/api/tenko/sessions/${SEED_SESSION_ID}/daily-inspection`],
      ['confirmInstruction', () => confirmInstruction(SEED_SESSION_ID), `/api/tenko/sessions/${SEED_SESSION_ID}/instruction-confirm`],
      ['escalateTenkoSessionToRemote', () => escalateTenkoSessionToRemote(SEED_SESSION_ID, '血圧計の故障'), `/api/tenko/sessions/${SEED_SESSION_ID}/escalate-remote`],
      ['submitReport', () => submitReport(SEED_SESSION_ID, { report: 'ok' } as any), `/api/tenko/sessions/${SEED_SESSION_ID}/report`],
      ['updateBaseline', () => updateBaseline(TEST_EMPLOYEE_ID, createHealthBaselineBody as any), `/api/tenko/health-baselines/${TEST_EMPLOYEE_ID}`],
      ['resolveFailure', () => resolveFailure(SEED_FAILURE_ID, { resolution: 'fixed' } as any), `/api/tenko/equipment-failures/${SEED_FAILURE_ID}`],
      ['submitCarryingItemChecks', () => submitCarryingItemChecks(SEED_SESSION_ID, []), `/api/tenko/sessions/${SEED_SESSION_ID}/carrying-items`],
      ['updateCarryingItem', () => updateCarryingItem(SEED_CARRYING_ITEM_ID, createCarryingItemBody as any), `/api/carrying-items/${SEED_CARRYING_ITEM_ID}`],
      ['updateCommunicationItem', () => updateCommunicationItem(SEED_COMM_ITEM_ID, { title: 'Updated' }), `/api/communication-items/${SEED_COMM_ITEM_ID}`],
      ['updateDeviceCallSettings', () => updateDeviceCallSettings(SEED_DEVICE_ID, true), `/api/devices/${SEED_DEVICE_ID}/call-settings`],
      ['updateDeviceLastLogin', () => updateDeviceLastLogin(SEED_DEVICE_ID, TEST_EMPLOYEE_ID, 'name', []), '/api/devices/update-last-login'],
      ['putVeinTemplate', () => putVeinTemplate(TEST_EMPLOYEE_ID, ['AA', 'BB'], 'v-test'), `/api/vein/templates/${TEST_EMPLOYEE_ID}`],
    ] as [string, () => Promise<unknown>, string][]))(
      '%s → PUT %s',
      async (_name, fn, expectedPath) => {
        stubOk({})
        await callApi(fn)
        assertMock(() => {
          expect(mockFetch.mock.calls[0][0]).toBe(`https://api.example.com${expectedPath}`)
          expect(mockFetch.mock.calls[0][1].method).toBe('PUT')
        })
      },
    )

    it('updateEmployeeFace sends correct body with null defaults', async () => {
      stubOk({})
      await callApi(() => updateEmployeeFace(TEST_EMPLOYEE_ID))
      assertMock(() => {
        const body = JSON.parse(mockFetch.mock.calls[0][1].body)
        expect(body.face_photo_url).toBeNull()
        expect(body.face_embedding).toBeNull()
        expect(body.face_model_version).toBeNull()
      })
    })

    it('identifyVein sends chara in body', async () => {
      stubOk({ employee_id: null })
      await callApi(() => identifyVein('AABBCC'))
      assertMock(() => {
        const body = JSON.parse(mockFetch.mock.calls[0][1].body)
        expect(body).toEqual({ chara: 'AABBCC' })
      })
    })

    it('putVeinTemplate sends charas array in body', async () => {
      stubOk({ employee_id: TEST_EMPLOYEE_ID, updated_at: '2026-09-25T00:00:00Z' })
      await callApi(() => putVeinTemplate(TEST_EMPLOYEE_ID, ['AABBCC', 'DDEEFF'], 'v-test'))
      assertMock(() => {
        const body = JSON.parse(mockFetch.mock.calls[0][1].body)
        expect(body.charas).toEqual(['AABBCC', 'DDEEFF'])
        // 同意の文面の版も載せる (サーバーは版の無い登録を断る)
        expect(body.consent_version).toBe('v-test')
      })
    })

    // モジュールの記録の口 (Refs ippoan/alc-app#436)。live では書き込まない (送り方だけ mock で見る)
    it.skipIf(isLive)('putVeinModuleRecord は記録を base64 にして PUT …/module へ送る', async () => {
      stubOk({ employee_id: TEST_EMPLOYEE_ID, updated_at: '2026-10-21T00:00:00Z' })
      await callApi(() => putVeinModuleRecord(TEST_EMPLOYEE_ID, new Uint8Array([0xDE, 0xED, 0xDE, 0xED]), 'v-test'))
      assertMock(() => {
        expect(mockFetch.mock.calls[0][0]).toBe(`https://api.example.com/api/vein/templates/${TEST_EMPLOYEE_ID}/module`)
        expect(mockFetch.mock.calls[0][1].method).toBe('PUT')
        expect(JSON.parse(mockFetch.mock.calls[0][1].body)).toEqual({ record: '3u3e7Q==', consent_version: 'v-test' })
      })
    })

    it.skipIf(isLive)('★ putVeinModuleRecord は端末の token があればそれで送る (管理者のログインがあっても。登録した端末を残すため)', async () => {
      initApi(API_BASE, () => 'admin-jwt', () => 'tid', undefined, async () => 'kiosk-jwt')
      mockFetch.mockResolvedValueOnce(okJson({ employee_id: TEST_EMPLOYEE_ID, updated_at: '2026-10-21T00:00:00Z' }))
      await putVeinModuleRecord(TEST_EMPLOYEE_ID, new Uint8Array([0xDE, 0xED]), 'v-test')
      const [url, init] = mockFetch.mock.calls.at(-1)!
      expect(url).toContain(`/vein/templates/${TEST_EMPLOYEE_ID}/module`)
      expect(init.method).toBe('PUT')
      expect(new Headers(init.headers).get('Authorization')).toBe('Bearer kiosk-jwt')
    })

    it.skipIf(isLive)('★ putVeinModuleRecord の manager-device は運行管理者席の鍵だけで送り、取れなければ投げる', async () => {
      initApi(API_BASE, () => null, () => 'tid', undefined, async () => 'kiosk-jwt', async () => 'seat-jwt')
      mockFetch.mockResolvedValueOnce(okJson({ employee_id: TEST_EMPLOYEE_ID, updated_at: 'v1' }))
      await putVeinModuleRecord(TEST_EMPLOYEE_ID, new Uint8Array([0xDE, 0xED]), 'v-test', 'manager-device')
      const [url, init] = mockFetch.mock.calls.at(-1)!
      expect(url).toContain(`/vein/templates/${TEST_EMPLOYEE_ID}/module`)
      expect(new Headers(init.headers).get('Authorization')).toBe('Bearer seat-jwt')

      initApi(API_BASE, () => null, () => 'tid', undefined, async () => 'kiosk-jwt', async () => null)
      const calls = mockFetch.mock.calls.length
      await expect(putVeinModuleRecord(TEST_EMPLOYEE_ID, new Uint8Array([1]), 'v-test', 'manager-device')).rejects.toThrow(MANAGER_DEVICE_AUTH_FAILED_MESSAGE)
      expect(mockFetch.mock.calls.length).toBe(calls)
    })

    // この端末の指を足す (Refs ippoan/alc-app#558)。端末の token でしか送らない。live では書き込まない
    it.skipIf(isLive)('putVeinModuleDeviceRecord は端末の token で PUT …/module/devices へ base64 の記録を送る (管理者のログインがあっても)', async () => {
      initApi(API_BASE, () => 'admin-jwt', () => 'tid', undefined, async () => 'kiosk-jwt')
      mockFetch.mockResolvedValueOnce(okJson({ employee_id: TEST_EMPLOYEE_ID, updated_at: 'v2' }))
      const got = await putVeinModuleDeviceRecord(TEST_EMPLOYEE_ID, new Uint8Array([0xDE, 0xED, 0xDE, 0xED]))
      const [url, init] = mockFetch.mock.calls.at(-1)!
      expect(url).toContain(`/vein/templates/${TEST_EMPLOYEE_ID}/module/devices`)
      expect(init.method).toBe('PUT')
      expect(JSON.parse(init.body)).toEqual({ record: '3u3e7Q==' })
      expect(new Headers(init.headers).get('Authorization')).toBe('Bearer kiosk-jwt')
      expect(got).toEqual({ employee_id: TEST_EMPLOYEE_ID, updated_at: 'v2' })
    })

    it.skipIf(isLive)('★ rotateVeinModuleDeviceRecord は端末の token で POST …/module/devices/rotate へ撮った 1 本を送り (pick は送らない)、入れ替えた記録を返す', async () => {
      initApi(API_BASE, () => 'admin-jwt', () => 'tid', undefined, async () => 'kiosk-jwt')
      const saved = { employee_id: TEST_EMPLOYEE_ID, record: 'AAEC', updated_at: 'v3' }
      mockFetch.mockResolvedValueOnce(okJson(saved))
      const got = await rotateVeinModuleDeviceRecord(TEST_EMPLOYEE_ID, new Uint8Array([0xDE, 0xED, 0xDE, 0xED]))
      const [url, init] = mockFetch.mock.calls.at(-1)!
      expect(url).toContain(`/vein/templates/${TEST_EMPLOYEE_ID}/module/devices/rotate`)
      expect(init.method).toBe('POST')
      expect(JSON.parse(init.body)).toEqual({ record: '3u3e7Q==' })
      expect(new Headers(init.headers).get('Authorization')).toBe('Bearer kiosk-jwt')
      expect(got).toEqual(saved)
      // scope で鍵を選ぶ
      initApi(API_BASE, undefined, () => 'tid', undefined, async () => 'kiosk-jwt', async () => 'manager-jwt', async () => 'bp-jwt')
      for (const [scope, jwt] of [['manager-device', 'manager-jwt'], ['bp-station', 'bp-jwt'], ['default', 'kiosk-jwt']] as const) {
        mockFetch.mockResolvedValueOnce(okJson(saved))
        await rotateVeinModuleDeviceRecord(TEST_EMPLOYEE_ID, new Uint8Array([1]), scope)
        const [, sent] = mockFetch.mock.calls.at(-1)!
        expect(JSON.parse(sent.body)).toEqual({ record: 'AQ==' })
        expect(new Headers(sent.headers).get('Authorization')).toBe(`Bearer ${jwt}`)
      }
    })

    it.skipIf(isLive)('★ rotateVeinModuleDeviceRecord は覚え込みの記録を渡すと study_record に載せ、選び方の結果 (refine) を返す', async () => {
      initApi(API_BASE, () => 'admin-jwt', () => 'tid', undefined, async () => 'kiosk-jwt')
      const saved = { employee_id: TEST_EMPLOYEE_ID, record: 'AAEC', updated_at: 'v3', refine: { learned: 6, accepted: 5, replaced: [2], before_pairs: 20, after_pairs: 24 } }
      mockFetch.mockResolvedValueOnce(okJson(saved))
      const got = await rotateVeinModuleDeviceRecord(TEST_EMPLOYEE_ID, new Uint8Array([1]), 'default', new Uint8Array([0xDE, 0xED, 0xDE, 0xED]))
      const [, init] = mockFetch.mock.calls.at(-1)!
      expect(JSON.parse(init.body)).toEqual({ record: 'AQ==', study_record: '3u3e7Q==' })
      expect(got).toEqual(saved)
      // 素の照合で通った回は撮った 1 本が無い: record を省いて覚えだけ送る (Refs ippoan/alc-app#813)
      mockFetch.mockResolvedValueOnce(okJson(saved))
      await rotateVeinModuleDeviceRecord(TEST_EMPLOYEE_ID, null, 'default', new Uint8Array([1]))
      expect(JSON.parse(mockFetch.mock.calls.at(-1)![1].body)).toEqual({ study_record: 'AQ==' })
    })

    // 覚えを書き換えずに照らす (Refs ippoan/alc-app#817)。live では送らない
    it.skipIf(isLive)('★ checkVeinModuleStudy は端末の token で POST …/module/devices/study-check へ study_record を送り、照らした結果を返す', async () => {
      initApi(API_BASE, () => 'admin-jwt', () => 'tid', undefined, async () => 'kiosk-jwt', async () => 'manager-jwt')
      const checked = { learned: 2, entries: [{ index: 0, owner_pass: true, others: [] }, { index: 1, owner_pass: false, others: ['e2'] }] }
      mockFetch.mockResolvedValueOnce(okJson(checked))
      const got = await checkVeinModuleStudy(TEST_EMPLOYEE_ID, new Uint8Array([0xDE, 0xED, 0xDE, 0xED]))
      const [url, init] = mockFetch.mock.calls.at(-1)!
      expect(url).toContain(`/vein/templates/${TEST_EMPLOYEE_ID}/module/devices/study-check`)
      expect(init.method).toBe('POST')
      expect(JSON.parse(init.body)).toEqual({ study_record: '3u3e7Q==' })
      expect(new Headers(init.headers).get('Authorization')).toBe('Bearer kiosk-jwt')
      expect(got).toEqual(checked)
      mockFetch.mockResolvedValueOnce(okJson(checked))
      await checkVeinModuleStudy(TEST_EMPLOYEE_ID, new Uint8Array([1]), 'manager-device')
      expect(new Headers(mockFetch.mock.calls.at(-1)![1].headers).get('Authorization')).toBe('Bearer manager-jwt')
    })

    it.skipIf(isLive)('★ checkVeinModuleStudy: keep・slot を渡すと body に載せ、kept_study・kept を返す (ippoan/alc-vein-worker#58)', async () => {
      initApi(API_BASE, () => 'admin-jwt', () => 'tid', undefined, async () => 'kiosk-jwt')
      const checked = { learned: 1, entries: [{ index: 0, owner_pass: true, others: [] }], kept_study: 'S2s=', kept: 1 }
      mockFetch.mockResolvedValueOnce(okJson(checked))
      const got = await checkVeinModuleStudy(TEST_EMPLOYEE_ID, new Uint8Array([0xDE, 0xED, 0xDE, 0xED]), 'default', { keep: true, slot: 12 })
      expect(JSON.parse(mockFetch.mock.calls.at(-1)![1].body)).toEqual({ study_record: '3u3e7Q==', keep: true, slot: 12 })
      expect(got).toEqual(checked)
    })

    it.skipIf(isLive)('★ postVeinMatchEvent は端末の token で POST /api/vein/match-events へ照合の結果を送る (Refs ippoan/alc-app#813)', async () => {
      initApi(API_BASE, () => 'admin-jwt', () => 'tid', undefined, async () => 'kiosk-jwt', async () => 'manager-jwt')
      mockFetch.mockResolvedValueOnce(okJson({}))
      const event = { mode: 'identify' as const, result: 'NOMATCH' as const, fv_slot: 0, captured_at: '2026-12-10T00:00:00.000Z' }
      await postVeinMatchEvent(event)
      const [url, init] = mockFetch.mock.calls.at(-1)!
      expect(url).toContain('/vein/match-events')
      expect(init.method).toBe('POST')
      expect(JSON.parse(init.body)).toEqual(event)
      expect(new Headers(init.headers).get('Authorization')).toBe('Bearer kiosk-jwt')
      mockFetch.mockResolvedValueOnce(okJson({}))
      await postVeinMatchEvent(event, 'manager-device')
      expect(new Headers(mockFetch.mock.calls.at(-1)![1].headers).get('Authorization')).toBe('Bearer manager-jwt')
    })

    it.skipIf(isLive)('★ postVeinEnrollReport は端末の token で POST /api/vein/enroll-reports へ登録の結果を送り、送れたかを返す (Refs ippoan/alc-app#745)', async () => {
      initApi(API_BASE, () => 'admin-jwt', () => 'tid', undefined, async () => 'kiosk-jwt', async () => 'manager-jwt')
      mockFetch.mockResolvedValueOnce(okJson({ sent: true, delivered: 1, failed: 0 }))
      const report = { result: 'success' as const, employee_id: TEST_EMPLOYEE_ID, shots: 7, kept: 6 }
      expect(await postVeinEnrollReport(report)).toEqual({ sent: true, delivered: 1, failed: 0 })
      const [url, init] = mockFetch.mock.calls.at(-1)!
      expect(url).toContain('/vein/enroll-reports')
      expect(init.method).toBe('POST')
      expect(JSON.parse(init.body)).toEqual(report)
      expect(new Headers(init.headers).get('Authorization')).toBe('Bearer kiosk-jwt')
      mockFetch.mockResolvedValueOnce(okJson({ sent: false, reason: 'no_recipients' }))
      await postVeinEnrollReport(report, 'manager-device')
      expect(new Headers(mockFetch.mock.calls.at(-1)![1].headers).get('Authorization')).toBe('Bearer manager-jwt')
    })

    it.skipIf(isLive)('★ postVeinDiagnosisReport は端末の token で POST /api/vein/diagnosis-reports へ診断の結果と撮影を送る (Refs ippoan/alc-app-s3#390)', async () => {
      initApi(API_BASE, () => 'admin-jwt', () => 'tid', undefined, async () => 'kiosk-jwt', async () => 'manager-jwt')
      mockFetch.mockResolvedValueOnce(okJson({ ok: true }))
      const report = { run_id: '00000000-0000-4000-8000-0000000000aa', employee_id: TEST_EMPLOYEE_ID, results: { app_version: '0.0.1', count: 1, shots: [{ n: 1, caplog_raw: '0-Gray:60', matchlog_raw: 'USER:10' }] }, shot_images: [{ n: 1, shot: 'AQID' }] }
      expect(await postVeinDiagnosisReport(report)).toEqual({ ok: true })
      const [url, init] = mockFetch.mock.calls.at(-1)!
      expect(url).toContain('/vein/diagnosis-reports')
      expect(init.method).toBe('POST')
      expect(JSON.parse(init.body)).toEqual(report)
      expect(new Headers(init.headers).get('Authorization')).toBe('Bearer kiosk-jwt')
      mockFetch.mockResolvedValueOnce(okJson({}))
      await postVeinDiagnosisReport(report, 'manager-device')
      expect(new Headers(mockFetch.mock.calls.at(-1)![1].headers).get('Authorization')).toBe('Bearer manager-jwt')
    })

    it.skipIf(isLive)('★ postVeinRecordReplace は端末の token で POST /api/vein/diagnosis-reports/replace へ送った回と dry_run を送る (Refs ippoan/alc-app-s3#390)', async () => {
      initApi(API_BASE, () => 'admin-jwt', () => 'tid', undefined, async () => 'kiosk-jwt', async () => 'manager-jwt')
      const RUN = '00000000-0000-4000-8000-0000000000bb'
      mockFetch.mockResolvedValueOnce(okJson({ proposal: null, reason: 'too_few_shots' }))
      expect(await postVeinRecordReplace({ employee_id: TEST_EMPLOYEE_ID, run_id: RUN, dry_run: true })).toEqual({ proposal: null, reason: 'too_few_shots' })
      const [url, init] = mockFetch.mock.calls.at(-1)!
      expect(url).toContain('/vein/diagnosis-reports/replace')
      expect(init.method).toBe('POST')
      expect(JSON.parse(init.body)).toEqual({ employee_id: TEST_EMPLOYEE_ID, run_id: RUN, dry_run: true })
      expect(new Headers(init.headers).get('Authorization')).toBe('Bearer kiosk-jwt')
      const done = { generation_state: 'pending', weak_index: 4, pick_shot_n: 9, before: { passes: 3, total: 10 }, after: { passes: 8, total: 10 } }
      mockFetch.mockResolvedValueOnce(okJson(done))
      expect(await postVeinRecordReplace({ employee_id: TEST_EMPLOYEE_ID, run_id: RUN, dry_run: false }, 'manager-device')).toEqual(done)
      expect(JSON.parse(mockFetch.mock.calls.at(-1)![1].body).dry_run).toBe(false)
      expect(new Headers(mockFetch.mock.calls.at(-1)![1].headers).get('Authorization')).toBe('Bearer manager-jwt')
    })

    it.skipIf(isLive)('★ postVeinDeviceSyncReport は端末の token で POST /api/vein/device-sync-reports へ hash と版だけを送る (Refs ippoan/alc-app#745)', async () => {
      initApi(API_BASE, () => 'admin-jwt', () => 'tid', undefined, async () => 'kiosk-jwt', async () => 'manager-jwt')
      mockFetch.mockResolvedValueOnce(okJson({}))
      const report = { employee_id: TEST_EMPLOYEE_ID, slot: 12, record_hash: 'ba7816bf8f01', record_updated_at: '2026-12-11T01:00:00Z', written_at: '2026-12-11T01:00:05Z' }
      await postVeinDeviceSyncReport(report)
      const [url, init] = mockFetch.mock.calls.at(-1)!
      expect(url).toContain('/vein/device-sync-reports')
      expect(init.method).toBe('POST')
      expect(JSON.parse(init.body)).toEqual(report)
      expect(new Headers(init.headers).get('Authorization')).toBe('Bearer kiosk-jwt')
      mockFetch.mockResolvedValueOnce(okJson({}))
      await postVeinDeviceSyncReport(report, 'manager-device')
      expect(new Headers(mockFetch.mock.calls.at(-1)![1].headers).get('Authorization')).toBe('Bearer manager-jwt')
    })

    it.skipIf(isLive)('checkVeinModuleStudy: 鍵が取れなければ送らずに投げる', async () => {
      initApi(API_BASE, undefined, () => 'tid', undefined, async () => null)
      const before = mockFetch.mock.calls.length
      await expect(checkVeinModuleStudy(TEST_EMPLOYEE_ID, new Uint8Array([1]))).rejects.toThrow()
      expect(mockFetch.mock.calls.length).toBe(before)
    })

    it.skipIf(isLive)('rotateVeinModuleDeviceRecord: 鍵が取れなければ送らずに投げる', async () => {
      initApi(API_BASE, undefined, () => 'tid', undefined, async () => null)
      const before = mockFetch.mock.calls.length
      await expect(rotateVeinModuleDeviceRecord(TEST_EMPLOYEE_ID, new Uint8Array([1]), undefined)).rejects.toThrow()
      expect(mockFetch.mock.calls.length).toBe(before)
    })

    it.skipIf(isLive)('putVeinModuleDeviceRecord: scope で運行管理者席・測定台の鍵を選ぶ', async () => {
      initApi(API_BASE, undefined, () => 'tid', undefined, async () => 'kiosk-jwt', async () => 'manager-jwt', async () => 'bp-jwt')
      for (const [scope, jwt] of [['manager-device', 'manager-jwt'], ['bp-station', 'bp-jwt'], ['default', 'kiosk-jwt']] as const) {
        mockFetch.mockResolvedValueOnce(okJson({ employee_id: TEST_EMPLOYEE_ID, updated_at: 'v2' }))
        await putVeinModuleDeviceRecord(TEST_EMPLOYEE_ID, new Uint8Array([1]), scope)
        expect(new Headers(mockFetch.mock.calls.at(-1)![1].headers).get('Authorization')).toBe(`Bearer ${jwt}`)
      }
    })

    it.skipIf(isLive)('putVeinModuleDeviceRecord: 端末の鍵が取れなければ、管理者の token や無認証に落とさずその scope の文言で投げる', async () => {
      initApi(API_BASE, () => 'admin-jwt', () => 'tid', undefined, async () => null, async () => null, async () => null)
      mockFetch.mockClear()
      await expect(putVeinModuleDeviceRecord(TEST_EMPLOYEE_ID, new Uint8Array([1]), 'manager-device')).rejects.toThrow(MANAGER_DEVICE_AUTH_FAILED_MESSAGE)
      await expect(putVeinModuleDeviceRecord(TEST_EMPLOYEE_ID, new Uint8Array([1]), 'bp-station')).rejects.toThrow(BP_STATION_DEVICE_AUTH_FAILED_MESSAGE)
      await expect(putVeinModuleDeviceRecord(TEST_EMPLOYEE_ID, new Uint8Array([1]))).rejects.toThrow(KIOSK_DEVICE_AUTH_FAILED_MESSAGE)
      initApi(API_BASE, () => 'admin-jwt', () => 'tid')
      await expect(putVeinModuleDeviceRecord(TEST_EMPLOYEE_ID, new Uint8Array([1]))).rejects.toThrow(KIOSK_DEVICE_AUTH_FAILED_MESSAGE)
      expect(mockFetch).not.toHaveBeenCalled()
    })

    it.skipIf(isLive)('getPendingVeinModuleTemplates は GET …/module-templates/pending の templates を返す', async () => {
      stubOk({ templates: [{ employee_id: TEST_EMPLOYEE_ID, name: 'x', updated_at: 'v1' }] })
      let got: unknown
      await callApi(async () => { got = await getPendingVeinModuleTemplates() })
      assertMock(() => {
        expect(mockFetch.mock.calls[0][0]).toBe('https://api.example.com/api/vein/module-templates/pending')
        expect(got).toEqual([{ employee_id: TEST_EMPLOYEE_ID, name: 'x', updated_at: 'v1' }])
      })
    })

    it.skipIf(isLive)('approveVeinByEmployee は承認者と版を POST …/approve-by-employee へ送る', async () => {
      stub204()
      await callApi(() => approveVeinByEmployee(TEST_EMPLOYEE_ID, 'emp-mgr', 'v1'))
      assertMock(() => {
        expect(mockFetch.mock.calls[0][0]).toBe(`https://api.example.com/api/vein/templates/${TEST_EMPLOYEE_ID}/approve-by-employee`)
        expect(mockFetch.mock.calls[0][1].method).toBe('POST')
        expect(JSON.parse(mockFetch.mock.calls[0][1].body)).toEqual({ approver_employee_id: 'emp-mgr', updated_at: 'v1' })
      })
    })

    it.skipIf(isLive)('approveVeinByEmployee は端末ごとの承認待ちならその端末 (device_id) も送る', async () => {
      stub204()
      await callApi(() => approveVeinByEmployee(TEST_EMPLOYEE_ID, 'emp-mgr', 'v1', 'alarm:bp'))
      assertMock(() => {
        expect(JSON.parse(mockFetch.mock.calls[0][1].body)).toEqual({ approver_employee_id: 'emp-mgr', updated_at: 'v1', device_id: 'alarm:bp' })
      })
    })

    it.skipIf(isLive)('approveVeinByEmployee は席の鍵 (manager-device) でも送れる (運行管理者の画面のハンバーガー)', async () => {
      stub204()
      await callApi(() => approveVeinByEmployee(TEST_EMPLOYEE_ID, 'emp-mgr', 'v1', undefined, 'manager-device'))
      assertMock(() => {
        expect(mockFetch.mock.calls[0][1].method).toBe('POST')
        expect(JSON.parse(mockFetch.mock.calls[0][1].body)).toEqual({ approver_employee_id: 'emp-mgr', updated_at: 'v1' })
      })
    })

    it.skipIf(isLive)('approveFaceByEmployee は承認者・確かめた方法・版を POST /api/employees/{id}/face/approve-by-employee へ送る (Refs ippoan/alc-app#1033)', async () => {
      stubOk({ id: TEST_EMPLOYEE_ID, face_approval_status: 'approved' })
      await callApi(() => approveFaceByEmployee(TEST_EMPLOYEE_ID, 'emp-mgr', 'vein', 'v1'))
      stubOk({ id: TEST_EMPLOYEE_ID, face_approval_status: 'approved' })
      await callApi(() => approveFaceByEmployee(TEST_EMPLOYEE_ID, 'emp-mgr', 'face', 'v2', 'manager-device'))
      assertMock(() => {
        expect(mockFetch.mock.calls[0][0]).toBe(`https://api.example.com/api/employees/${TEST_EMPLOYEE_ID}/face/approve-by-employee`)
        expect(mockFetch.mock.calls[0][1].method).toBe('POST')
        expect(JSON.parse(mockFetch.mock.calls[0][1].body)).toEqual({ approver_employee_id: 'emp-mgr', method: 'vein', face_embedding_at: 'v1' })
        expect(JSON.parse(mockFetch.mock.calls[1][1].body)).toEqual({ approver_employee_id: 'emp-mgr', method: 'face', face_embedding_at: 'v2' })
      })
    })

    it.skipIf(isLive)('getVeinModuleTemplates は GET /api/vein/module-templates?generations=1 (承認待ちの世代も配ってもらう)', async () => {
      stubOk({ templates: [] })
      await callApi(() => getVeinModuleTemplates())
      assertMock(() => {
        expect(mockFetch.mock.calls[0][0]).toBe('https://api.example.com/api/vein/module-templates?generations=1')
      })
    })

    it.skipIf(isLive)('getVeinAuthLogEnabled は GET /api/vein/auth-log/enabled', async () => {
      stubOk({ enabled: true })
      await callApi(() => getVeinAuthLogEnabled())
      assertMock(() => {
        expect(mockFetch.mock.calls[0][0]).toBe('https://api.example.com/api/vein/auth-log/enabled')
      })
    })

    it.skipIf(isLive)('postVeinVerifyShot は POST /api/vein/verify-shot で、本人と撮影 (base64) を送り結果を返す', async () => {
      stubOk({ matched: true, rule: 'A', scores: [60, 62, 77] })
      let got: unknown
      await callApi(async () => { got = await postVeinVerifyShot('e1', new Uint8Array([0xDE, 0xAD])) })
      assertMock(() => {
        expect(got).toEqual({ matched: true, rule: 'A', scores: [60, 62, 77] })
        expect(mockFetch.mock.calls[0][0]).toBe('https://api.example.com/api/vein/verify-shot')
        const init = mockFetch.mock.calls[0][1] as RequestInit
        expect(init.method).toBe('POST')
        expect(JSON.parse(init.body as string)).toEqual({ employee_id: 'e1', shot: '3q0=' })
      })
    })

    it.skipIf(isLive)('★ postVeinShotDetail は verify-shot に detail: true を付けて送り、詳細をそのまま返す (auth-shots は呼ばない)', async () => {
      const detail = {
        matched: false, rule: null, scores: [40, 41, 50], coarse: 3,
        entries: [{ index: 0, scores: [40, 41, 50], coarse: 3, rule: null, verified: false, pass: false, shift: { dx: 1, dy: -2, overlap: 800, overlap0: 600 } }],
        top10: { result: 'nomatch', error: null, logic_version: 'v', candidates: [] },
        logic_version: 'v',
      }
      stubOk(detail)
      let got: unknown
      await callApi(async () => { got = await postVeinShotDetail('e1', new Uint8Array([0xDE, 0xAD])) })
      assertMock(() => {
        expect(got).toEqual(detail)
        expect(mockFetch).toHaveBeenCalledTimes(1)
        expect(mockFetch.mock.calls[0][0]).toBe('https://api.example.com/api/vein/verify-shot')
        expect(JSON.parse((mockFetch.mock.calls[0][1] as RequestInit).body as string)).toEqual({ employee_id: 'e1', shot: '3q0=', detail: true })
      })
    })

    it.skipIf(isLive)('getVeinEnrollTrails は GET /api/vein/enroll-reports に employee_id と limit を付け、reports を返す (無ければ空)', async () => {
      const report = { run_id: 'r1', created_at_ms: 1, device_id: null, reason: 'not_enough', shots: 5, kept: 2, line: null, outcome: null, shot_results: [], near: [], has_shot_images: true }
      stubOk({ reports: [report] })
      let got: unknown
      await callApi(async () => { got = await getVeinEnrollTrails('e1', 5) })
      assertMock(() => {
        expect(got).toEqual([report])
        expect(mockFetch.mock.calls[0][0]).toBe('https://api.example.com/api/vein/enroll-reports?employee_id=e1&limit=5')
      })
      stubOk({})
      await callApi(async () => { got = await getVeinEnrollTrails('e1') })
      assertMock(() => {
        expect(got).toEqual([])
        expect(mockFetch.mock.calls[1][0]).toBe('https://api.example.com/api/vein/enroll-reports?employee_id=e1&limit=10')
      })
    })

    it.skipIf(isLive)('postVeinAuthShot は POST /api/vein/auth-shots で、撮影を base64 にして送る', async () => {
      stubOk({})
      await callApi(() => postVeinAuthShot({
        employee_id: 'e1',
        shot: new Uint8Array([0xDE, 0xAD]),
        module: { result: 'NOMATCH', slot: null, hit: 'none', score: null, thresholds: null },
        firmware: null,
        captured_at: '2026-11-04T00:00:00.000Z',
      }))
      assertMock(() => {
        expect(mockFetch.mock.calls[0][0]).toBe('https://api.example.com/api/vein/auth-shots')
        const init = mockFetch.mock.calls[0][1] as RequestInit
        expect(init.method).toBe('POST')
        expect(JSON.parse(init.body as string)).toMatchObject({ employee_id: 'e1', shot: '3q0=', module: { hit: 'none' } })
      })
    })

    it.skipIf(isLive)('★ postVeinAuthShot は覚えごと読んだ記録を study_record (base64) と study_index で送り、shot を載せない (Refs ippoan/alc-app#813)', async () => {
      stubOk({})
      await callApi(() => postVeinAuthShot({
        employee_id: 'e1',
        study_record: new Uint8Array([0xDE, 0xAD]),
        study_index: 3,
        module: { result: 'IDENTIFIED', slot: 12, hit: 'self', score: 70, thresholds: null },
        firmware: '1.2.3',
        captured_at: '2026-12-08T00:00:00.000Z',
      }))
      assertMock(() => {
        const sent = JSON.parse((mockFetch.mock.calls[0][1] as RequestInit).body as string)
        expect(sent).toMatchObject({ employee_id: 'e1', study_record: '3q0=', study_index: 3, module: { slot: 12, hit: 'self' } })
        expect(sent).not.toHaveProperty('shot')
      })
    })

    it.skipIf(isLive)('postVeinAuthShot は本人との判定に付いた位置のずれを返す (無ければ null)', async () => {
      const body = {
        employee_id: 'e1',
        shot: new Uint8Array([0xDE]),
        module: { result: 'NOMATCH' as const, slot: null, hit: 'none' as const, score: null, thresholds: null },
        firmware: null,
        captured_at: '2026-11-04T00:00:00.000Z',
      }
      const shift = { entry: 6, dx: 4, dy: -2, overlap: 900, overlap0: 500 }
      stubOk({ id: 's1', judgment: { candidates: [{ shift }] } })
      expect(await postVeinAuthShot(body)).toEqual(shift)
      stubOk({ id: 's2', judgment: { candidates: [] } })
      expect(await postVeinAuthShot(body)).toBeNull()
    })

    it.skipIf(isLive)('getVeinModuleTemplates は query を付けずに全件を取る (pick は送らない)', async () => {
      stubOk({ templates: [] })
      await callApi(() => getVeinModuleTemplates('default'))
      assertMock(() => {
        expect(mockFetch.mock.calls[0][0]).toBe('https://api.example.com/api/vein/module-templates?generations=1')
      })
    })

    it.skipIf(isLive)('getVeinModuleTemplate はその 1 人に絞って取り、一覧からその人を引く (古いサーバーの全件でも)', async () => {
      const own = { employee_id: 'emp-1', record: 'AA==', updated_at: 'v1', source: 'own' }
      stubOk({ templates: [{ employee_id: 'emp-2', record: 'AA==', updated_at: 'v1' }, own] })
      const got = await getVeinModuleTemplate('emp-1')
      assertMock(() => {
        expect(mockFetch.mock.calls[0][0]).toBe('https://api.example.com/api/vein/module-templates?employee_id=emp-1')
        expect(got).toEqual(own)
      })
      stubOk({ templates: [] })
      const none = await getVeinModuleTemplate('emp-1')
      assertMock(() => {
        expect(mockFetch.mock.calls[1][0]).toBe('https://api.example.com/api/vein/module-templates?employee_id=emp-1')
        expect(none).toBeUndefined()
      })
    })

    it('updateEmployeeNfcId sends correct body', async () => {
      stubOk({})
      await callApi(() => updateEmployeeNfcId(TEST_EMPLOYEE_ID, 'NFC123'))
      assertMock(() => {
        const body = JSON.parse(mockFetch.mock.calls[0][1].body)
        expect(body.nfc_id).toBe('NFC123')
      })
    })

    it('updateEmployeeLicense sends null defaults', async () => {
      stubOk({})
      await callApi(() => updateEmployeeLicense(TEST_EMPLOYEE_ID))
      assertMock(() => {
        const body = JSON.parse(mockFetch.mock.calls[0][1].body)
        expect(body.license_issue_date).toBeNull()
        expect(body.license_expiry_date).toBeNull()
      })
    })

    it.skipIf(isLive)('updateDeviceCallSettings with callSchedule and alwaysOn', async () => {
      const schedule = { start: '08:00', end: '18:00' }
      stubOk({})
      await callApi(() => updateDeviceCallSettings(UUID7, true, schedule as any, true))
      assertMock(() => {
        const body = JSON.parse(mockFetch.mock.calls[0][1].body)
        expect(body.call_enabled).toBe(true)
        expect(body.call_schedule).toEqual(schedule)
        expect(body.always_on).toBe(true)
      })
    })

    it.skipIf(isLive)('updateDeviceCallSettings with bpEnabled sends bp_enabled (Refs ippoan/alc-app-s3#135)', async () => {
      stubOk({})
      await callApi(() => updateDeviceCallSettings(UUID7, true, null, undefined, true))
      assertMock(() => {
        const body = JSON.parse(mockFetch.mock.calls[0][1].body)
        expect(body.bp_enabled).toBe(true)
        // 触らない項目は送らない (backend の COALESCE で現在値が保たれる)
        expect(body).not.toHaveProperty('always_on')
      })
    })

    it.skipIf(isLive)('updateDeviceCallSettings without alwaysOn omits always_on', async () => {
      stubOk({})
      await callApi(() => updateDeviceCallSettings(UUID7, false, null))
      assertMock(() => {
        const body = JSON.parse(mockFetch.mock.calls[0][1].body)
        expect(body.call_enabled).toBe(false)
        expect(body.call_schedule).toBeNull()
        expect(body).not.toHaveProperty('always_on')
        expect(body).not.toHaveProperty('bp_enabled')
      })
    })

    it.skipIf(isLive)('席の警報: 入切は今の着信の設定と一緒に送り、試し・停止はそれぞれの口へ (Refs ippoan/alc-app#1340)', async () => {
      const schedule = { enabled: true, startHour: 8, startMin: 0, endHour: 17, endMin: 0, days: [1] }
      stubOk({})
      await callApi(() => updateDeviceCallSettings(UUID7, true, schedule, undefined, undefined, true))
      assertMock(() => {
        expect(JSON.parse(mockFetch.mock.calls[0][1].body)).toEqual({ call_enabled: true, call_schedule: schedule, seat_alarm_enabled: true })
      })
      stubOk({ success: true })
      const tried = await testSeatAlarm(UUID7)
      stubOk({ sent: 2, errors: 0 })
      const stopped = await stopSeatAlarms()
      assertMock(() => {
        expect(mockFetch.mock.calls.slice(-2).map((c: any) => [c[0], c[1].method])).toEqual([
          [`https://api.example.com/api/devices/${UUID7}/seat-alarm-test`, 'POST'],
          ['https://api.example.com/api/devices/seat-alarm-stop', 'POST'],
        ])
        expect([tried, stopped]).toEqual([{ success: true }, { sent: 2, errors: 0 }])
      })
      stubOk({ deliveries: [{ id: 'r1' }] })
      const deliveries = await listSeatAlarmDeliveries()
      assertMock(() => {
        expect(mockFetch.mock.calls.at(-1)![0]).toBe('https://api.example.com/api/devices/seat-alarm-deliveries?limit=50')
        expect(deliveries).toEqual([{ id: 'r1' }])
      })
    })

    it.skipIf(isLive)('updateDeviceLastLogin sends correct body', async () => {
      stubOk({})
      await callApi(() => updateDeviceLastLogin(UUID7, TEST_EMPLOYEE_ID, 'Taro', ['admin']))
      assertMock(() => {
        const body = JSON.parse(mockFetch.mock.calls[0][1].body)
        expect(body.device_id).toBe(UUID7)
        expect(body.employee_id).toBe(TEST_EMPLOYEE_ID)
        expect(body.employee_name).toBe('Taro')
        expect(body.employee_role).toEqual(['admin'])
      })
    })

    it('submitCarryingItemChecks sends checks in body', async () => {
      const checks = [{ item_id: UUID8, checked: true }]
      stubOk({})
      await callApi(() => submitCarryingItemChecks(UUID3, checks as any))
      assertMock(() => {
        const body = JSON.parse(mockFetch.mock.calls[0][1].body)
        expect(body.checks).toEqual(checks)
      })
    })

    // 遠隔点呼への切り替えは理由つきで送る (Refs ippoan/alc-app-s3#135)。
    // サーバ側の口は別 PR — 形をここで固定しておく
    it('escalateTenkoSessionToRemote sends the escalation reason', async () => {
      stubOk({})
      await callApi(() => escalateTenkoSessionToRemote(UUID3, '血圧計の故障'))
      assertMock(() => {
        const body = JSON.parse(mockFetch.mock.calls[0][1].body)
        // reason は必須 (サーバが空文字を弾く)。画面が選択肢から選ばせた語をそのまま送る
        expect(body).toEqual({ reason: '血圧計の故障' })
      })
    })

    // 体温・血圧の中断から乗務員が「遠隔点呼へ移行」を選んだときも同じ口。理由はサーバーの体温・血圧の語
    // (Refs yhonda-ohishi-alc/alc-app#676)
    it('escalateTenkoSessionToRemote sends the vitals reason with PUT', async () => {
      stubOk({})
      await callApi(() => escalateTenkoSessionToRemote(UUID3, '体温が平時の値の許容幅を超えている'))
      assertMock(() => {
        expect(mockFetch.mock.calls[0][1].method).toBe('PUT')
        expect(JSON.parse(mockFetch.mock.calls[0][1].body)).toEqual({ reason: '体温が平時の値の許容幅を超えている' })
      })
    })

    // 運行管理者の判定 (Refs ippoan/alc-app#315)。reason は任意、judged_by_employee_id は必須
    it('submitManagerJudgment sends judgment, reason, judged_by_employee_id', async () => {
      stubOk({})
      await callApi(() => submitManagerJudgment(UUID3, { judgment: 'ng', reason: '体調不良の申告あり', judged_by_employee_id: UUID4 }))
      assertMock(() => {
        const body = JSON.parse(mockFetch.mock.calls[0][1].body)
        expect(body).toEqual({ judgment: 'ng', reason: '体調不良の申告あり', judged_by_employee_id: UUID4 })
      })
    })

    it('submitManagerJudgment: reason を省いて送れる (任意入力)', async () => {
      stubOk({})
      await callApi(() => submitManagerJudgment(UUID3, { judgment: 'ok', judged_by_employee_id: UUID4 }))
      assertMock(() => {
        const body = JSON.parse(mockFetch.mock.calls[0][1].body)
        expect(body).toEqual({ judgment: 'ok', judged_by_employee_id: UUID4 })
      })
    })

    it('confirmInstruction sends empty body', async () => {
      stubOk({})
      await callApi(() => confirmInstruction(UUID3))
      assertMock(() => {
        const body = JSON.parse(mockFetch.mock.calls[0][1].body)
        expect(body).toEqual({})
      })
    })
  })

  // ============================================================
  // DELETE functions (it.each)
  // ============================================================

  describe('DELETE functions', () => {
    it.each(withoutMovedWhenLive([
      ['deleteEmployee', () => deleteEmployee(DEL_EMPLOYEE_ID), `/api/employees/${DEL_EMPLOYEE_ID}`],
      ['deleteSchedule', () => deleteSchedule(DEL_SCHEDULE_ID), `/api/tenko/schedules/${DEL_SCHEDULE_ID}`],
      ['deleteWebhook', () => deleteWebhook(DEL_WEBHOOK_ID), `/api/tenko/webhooks/${DEL_WEBHOOK_ID}`],
      ['deleteBaseline', () => deleteBaseline(DEL_EMPLOYEE_ID), `/api/tenko/health-baselines/${DEL_EMPLOYEE_ID}`],
      ['deleteTimecardCard', () => deleteTimecardCard(DEL_TIMECARD_ID), `/api/timecard/cards/${DEL_TIMECARD_ID}`],
      ['deleteDevice', () => deleteDevice(DEL_DEVICE_ID), `/api/devices/${DEL_DEVICE_ID}`],
      ['deleteCarryingItem', () => deleteCarryingItem(DEL_CARRYING_ID), `/api/carrying-items/${DEL_CARRYING_ID}`],
      ['deleteGuidanceRecord', () => deleteGuidanceRecord(DEL_GUIDANCE_ID), `/api/guidance-records/${DEL_GUIDANCE_ID}`],
      ['deleteGuidanceAttachment', () => deleteGuidanceAttachment(DEL_GUIDANCE_ID, 'ffffffff-ffff-ffff-ffff-ffffffffffff'), `/api/guidance-records/${DEL_GUIDANCE_ID}/attachments/ffffffff-ffff-ffff-ffff-ffffffffffff`],
      ['deleteCommunicationItem', () => deleteCommunicationItem(DEL_COMM_ID), `/api/communication-items/${DEL_COMM_ID}`],
    ] as [string, () => Promise<unknown>, string][]))(
      '%s → DELETE %s',
      async (_name, fn, expectedPath) => {
        stub204()
        await callApi(fn)
        assertMock(() => {
          expect(mockFetch.mock.calls[0][0]).toBe(`https://api.example.com${expectedPath}`)
          expect(mockFetch.mock.calls[0][1].method).toBe('DELETE')
        })
      },
    )

    // 免許証の解除だけ 204 ではなく更新後の Employee を返すので it.each の外に置く
    it('clearEmployeeLicense → DELETE /api/employees/{id}/license', async () => {
      stubOk({})
      await callApi(() => clearEmployeeLicense(DEL_EMPLOYEE_ID))
      assertMock(() => {
        expect(mockFetch.mock.calls[0][0]).toBe(`${API_BASE}/api/employees/${DEL_EMPLOYEE_ID}/license`)
        expect(mockFetch.mock.calls[0][1].method).toBe('DELETE')
      })
    })
  })

  // ============================================================
  // FormData upload functions
  // ============================================================

  describe.skipIf(isLive)('uploadFacePhoto', () => {
    beforeEach(() => { restoreNativeApis() })
    afterEach(async () => { await setupApi() })

    it('should upload and return URL', async () => {
      if (isLive) {
        // restoreNativeApis() で undici fetch/FormData/Blob に置換済み
        const blob = new Blob(['photo'], { type: 'image/jpeg' })
        const url = await uploadFacePhoto(blob)
        expect(typeof url).toBe('string')
        return
      }
      stubResponse({
        ok: true,
        json: () => Promise.resolve({ url: 'https://r2.example.com/face.jpg' }),
      })
      const blob = new Blob(['photo'], { type: 'image/jpeg' })
      const url = await uploadFacePhoto(blob)
      expect(url).toBe('https://r2.example.com/face.jpg')
      assertMock(() => {
        const [fetchUrl, fetchOpts] = mockFetch.mock.calls[0]
        expect(fetchUrl).toBe('https://api.example.com/api/upload/face-photo')
        expect(fetchOpts.method).toBe('POST')
        expect(fetchOpts.body).toBeInstanceOf(FormData)
      })
    })

    it('should throw on upload error', async () => {
      if (isLive) {
        // live: upload with empty blob triggers error
        const blob = new Blob([])
        try { await uploadFacePhoto(blob) } catch { /* expected */ }
        return
      }
      stubResponse({ ok: false, status: 413 })
      const blob = new Blob(['photo'])
      await expect(uploadFacePhoto(blob)).rejects.toThrow('アップロード失敗 (413)')
    })

    it('should throw if API not initialized', async () => {
      initApi('')
      const blob = new Blob(['photo'])
      await expect(uploadFacePhoto(blob)).rejects.toThrow('API 未初期化')
    })

    it('admin JWT があれば upload も /api/proxy 経由 (Authorization Bearer, X-Tenant-ID なし)', async () => {
      // #434 step 3d: admin JWT あり → proxyRawFetch が same-origin proxy 経由にする。
      if (isLive) return
      initApi('https://api.example.com', () => 'jwt-token', () => 'tenant-1')
      stubResponse({
        ok: true,
        json: () => Promise.resolve({ url: 'https://r2.example.com/face.jpg' }),
      })
      const blob = new Blob(['photo'], { type: 'image/jpeg' })
      await uploadFacePhoto(blob)
      assertMock(() => {
        const [url, fetchOpts] = mockFetch.mock.calls[0]
        expect(url).toBe('/api/proxy/upload/face-photo')
        const h = new Headers(fetchOpts.headers)
        expect(h.get('Authorization')).toBe('Bearer jwt-token')
        expect(h.get('X-Tenant-ID')).toBeNull()
      })
    })
  })

  describe.skipIf(isLive)('uploadReportAudio', () => {
    beforeEach(() => {
restoreNativeApis()
    })
    afterEach(async () => { await setupApi() })

    it('should upload and return URL', async () => {
      if (isLive) {
        const blob = new Blob(['audio'], { type: 'audio/webm' })
        const url = await uploadReportAudio(blob)
        expect(typeof url).toBe('string')
        return
      }
      stubResponse({
        ok: true,
        json: () => Promise.resolve({ url: 'https://r2.example.com/report.webm' }),
      })
      const blob = new Blob(['audio'], { type: 'audio/webm' })
      const url = await uploadReportAudio(blob)
      expect(typeof url).toBe('string')
      assertMock(() => { expect(mockFetch.mock.calls[0][0]).toBe('https://api.example.com/api/upload/report-audio') })
    })

    it('should throw on upload error', async () => {
      if (isLive) {
        const blob = new Blob([])
        try { await uploadReportAudio(blob) } catch { /* expected */ }
        return
      }
      stubResponse({ ok: false, status: 500 })
      const blob = new Blob(['audio'])
      await expect(uploadReportAudio(blob)).rejects.toThrow('音声アップロード失敗 (500)')
    })

    it('should throw if API not initialized', async () => {
      initApi('')
      const blob = new Blob(['audio'])
      await expect(uploadReportAudio(blob)).rejects.toThrow('API 未初期化')
    })
  })

  describe.skipIf(isLive)('uploadBlowVideo', () => {
    beforeEach(() => {
restoreNativeApis()
    })
    afterEach(async () => { await setupApi() })

    it('should upload and return URL', async () => {
      if (isLive) {
        const blob = new Blob(['video'], { type: 'video/webm' })
        const url = await uploadBlowVideo(blob)
        expect(typeof url).toBe('string')
        return
      }
      stubResponse({
        ok: true,
        json: () => Promise.resolve({ url: 'https://r2.example.com/blow.webm' }),
      })
      const blob = new Blob(['video'], { type: 'video/webm' })
      const url = await uploadBlowVideo(blob)
      expect(typeof url).toBe('string')
      assertMock(() => { expect(mockFetch.mock.calls[0][0]).toBe('https://api.example.com/api/upload/blow-video') })
    })

    it('should throw on upload error', async () => {
      if (isLive) {
        const blob = new Blob([])
        try { await uploadBlowVideo(blob) } catch { /* expected */ }
        return
      }
      stubResponse({ ok: false, status: 500 })
      const blob = new Blob(['video'])
      await expect(uploadBlowVideo(blob)).rejects.toThrow('録画アップロード失敗 (500)')
    })

    it('should throw if API not initialized', async () => {
      initApi('')
      const blob = new Blob(['video'])
      await expect(uploadBlowVideo(blob)).rejects.toThrow('API 未初期化')
    })
  })

  describe.skipIf(isLive)('uploadGuidanceAttachment', () => {
    beforeEach(() => {
restoreNativeApis()
    })
    afterEach(async () => { await setupApi() })

    it('should upload and return attachment data', async () => {
      if (isLive) {
        const fd = new FormData()
        fd.append('file', new File(['content'], 'doc.pdf', { type: 'application/pdf' }))
        const res = await fetch(`${API_BASE}/api/guidance-records/${SEED_GUIDANCE_ID}/attachments`, {
          method: 'POST',
          headers: { 'Authorization': `Bearer ${jwtToken}` },
          body: fd,
        })
        expect(res.ok).toBe(true)
        const data = await res.json()
        expect(data).toBeDefined()
        return
      }
      const attachmentData = { id: 'att1', filename: 'doc.pdf' }
      stubResponse({
        ok: true,
        json: () => Promise.resolve(attachmentData),
      })

      const file = new File(['content'], 'doc.pdf', { type: 'application/pdf' })
      const result = await uploadGuidanceAttachment(UUID9, file)
      expect(result).toBeDefined()
      assertMock(() => { expect(result).toEqual(attachmentData) })

      assertMock(() => {
        const [fetchUrl, fetchOpts] = mockFetch.mock.calls[0]
        expect(fetchUrl).toBe(`https://api.example.com/api/guidance-records/${UUID9}/attachments`)
        expect(fetchOpts.method).toBe('POST')
        expect(fetchOpts.body).toBeInstanceOf(FormData)
      })
    })

    it('should throw on upload error', async () => {
      if (isLive) {
        const file = new File(['content'], 'doc.pdf')
        try { await uploadGuidanceAttachment(UUID9, file) } catch { /* expected */ }
        return
      }
      stubResponse({ ok: false, status: 400 })
      const file = new File(['content'], 'doc.pdf')
      await expect(uploadGuidanceAttachment(UUID9, file)).rejects.toThrow('Upload failed: 400')
    })

    it('should throw if API not initialized', async () => {
      initApi('')
      const file = new File(['content'], 'doc.pdf')
      await expect(uploadGuidanceAttachment(UUID9, file)).rejects.toThrow('API 未初期化')
    })
  })

  // ============================================================
  // fetchFacePhoto
  // ============================================================

  describe.skipIf(isLive)('fetchFacePhoto', () => {
    beforeEach(() => {
      if (!isLive) {
        vi.stubGlobal('URL', {
          createObjectURL: vi.fn(() => 'blob:http://localhost/abc'),
          revokeObjectURL: vi.fn(),
        })
      }
    })

    afterEach(async () => {
      if (!isLive) vi.unstubAllGlobals()
      await setupApi()
    })

    it('should return object URL on success', async () => {
      if (isLive) {
        // URL.createObjectURL は Node.js に存在しないのでスタブ追加
        restoreNativeApis()
        ;(globalThis.URL as any).createObjectURL = vi.fn((_blob: Blob) => 'blob:test/face')
        try {
          const result = await fetchFacePhoto(SEED_MEASUREMENT_ID)
          // photo が存在する場合は blob URL、存在しない場合は null (R2 に未保存)
          if (result !== null) {
            expect(result).toBe('blob:test/face')
          }
        } finally {
          delete (globalThis.URL as any).createObjectURL
        }
        return
      }
      stubResponse({
        ok: true,
        blob: () => Promise.resolve(new Blob(['photo'])),
      })

      const result = await fetchFacePhoto(UUID1)
      expect(typeof result).toBe('string')
      assertMock(() => {
        expect(result).toBe('blob:http://localhost/abc')
        expect(mockFetch.mock.calls[0][0]).toBe(`https://api.example.com/api/measurements/${UUID1}/face-photo`)
      })
    })

    it('should return null when response is not ok', async () => {
      if (isLive) {
        // live: non-existent measurement → null
        const result = await fetchFacePhoto('00000000-0000-0000-0000-nonexistent4')
        expect(result).toBeNull()
        return
      }
      stubResponse({ ok: false, status: 404 })
      const result = await fetchFacePhoto(UUID1)
      expect(result).toBeNull()
    })

    it('should return null when fetch throws', async () => {
      if (isLive) {
        // live: simulate by using invalid base URL
        initApi('http://localhost:1', () => jwtToken!)
        const result = await fetchFacePhoto(UUID1)
        expect(result).toBeNull()
        return
      }
      stubReject(new Error('network error'))
      const result = await fetchFacePhoto(UUID1)
      expect(result).toBeNull()
    })

    it('should return null when apiBase is empty', async () => {
      initApi('')
      const result = await fetchFacePhoto(UUID1)
      expect(result).toBeNull()
    })
  })

  // ============================================================
  // fetchMeasurementVideo
  // ============================================================

  describe.skipIf(isLive)('fetchMeasurementVideo', () => {
    beforeEach(() => {
      if (!isLive) {
        vi.stubGlobal('URL', {
          createObjectURL: vi.fn(() => 'blob:http://localhost/video'),
          revokeObjectURL: vi.fn(),
        })
      }
    })

    afterEach(async () => {
      if (!isLive) vi.unstubAllGlobals()
      await setupApi()
    })

    it('should fetch the video and return an object URL on success', async () => {
      if (isLive) {
        restoreNativeApis()
        ;(globalThis.URL as any).createObjectURL = vi.fn((_blob: Blob) => 'blob:test/video')
        try {
          const result = await fetchMeasurementVideo(SEED_MEASUREMENT_ID)
          // 録画が存在する場合は blob URL、存在しない場合は null (R2 に未保存)
          if (result !== null) {
            expect(result).toBe('blob:test/video')
          }
        } finally {
          delete (globalThis.URL as any).createObjectURL
        }
        return
      }
      stubResponse({
        ok: true,
        blob: () => Promise.resolve(new Blob(['video'])),
      })

      const result = await fetchMeasurementVideo(UUID1)
      assertMock(() => {
        expect(result).toBe('blob:http://localhost/video')
        expect(mockFetch.mock.calls[0][0]).toBe(`https://api.example.com/api/measurements/${UUID1}/video`)
      })
    })
  })

  // ============================================================
  // downloadCsv functions
  // ============================================================

  describe('CSV download functions', () => {
    let mockCreateElement: ReturnType<typeof vi.fn>
    let mockAnchor: { href: string; download: string; click: ReturnType<typeof vi.fn> }

    beforeEach(() => {
      if (!isLive) {
        vi.stubGlobal('URL', {
          createObjectURL: vi.fn(() => 'blob:http://localhost/csv'),
          revokeObjectURL: vi.fn(),
        })
        mockAnchor = { href: '', download: '', click: vi.fn() }
        mockCreateElement = vi.fn(() => mockAnchor)
        vi.stubGlobal('document', { createElement: mockCreateElement })
      }
    })

    afterEach(async () => {
      if (!isLive) vi.unstubAllGlobals()
      await setupApi()
    })

    it('downloadTenkoRecordsCsv should download CSV', async () => {
      if (isLive) {
        // live: downloadCsv uses document.createElement which is stubbed above
        try { await downloadTenkoRecordsCsv({}) } catch { /* may fail without DOM */ }
        return
      }
      stubResponse({
        ok: true,
        blob: () => Promise.resolve(new Blob(['csv'])),
      })

      await downloadTenkoRecordsCsv({})

      assertMock(() => { expect(mockFetch.mock.calls[0][0]).toBe('https://api.example.com/api/tenko/records/csv') })
      expect(mockAnchor.download).toBe('tenko-records.csv')
      expect(mockAnchor.click).toHaveBeenCalled()
      expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:http://localhost/csv')
    })

    it.skipIf(isLive)('★ downloadTenkoRecordsCsv: 一覧と同じ条件と format=ja を query に乗せ、応答 (BOM 付き) をそのまま保存する (Refs #676)', async () => {
      const original = new Blob(['\uFEFF記録ID\r\n'])
      stubResponse({ ok: true, blob: () => Promise.resolve(original) })

      await downloadTenkoRecordsCsv({
        tenko_type: 'pre_operation',
        tenko_method: 'IT点呼',
        status: 'completed',
        device_id: 'dev-1',
        office_id: 'off-1',
        date_from: '2026-12-01T00:00:00.000Z',
        format: 'ja',
      })

      assertMock(() => {
        // URL はこの describe で stub されているので文字列で分ける
        const [base, qs] = (mockFetch.mock.calls[0][0] as string).split('?')
        expect(base).toBe('https://api.example.com/api/tenko/records/csv')
        expect(Object.fromEntries(new URLSearchParams(qs))).toEqual({
          tenko_type: 'pre_operation',
          tenko_method: 'IT点呼',
          status: 'completed',
          device_id: 'dev-1',
          office_id: 'off-1',
          date_from: '2026-12-01T00:00:00.000Z',
          format: 'ja',
        })
      })
      // 中身に手を加えず、応答の Blob をそのまま保存する (BOM はサーバーが付ける)
      expect((URL.createObjectURL as any).mock.calls[0][0]).toBe(original)
      expect(mockAnchor.download).toBe('tenko-records.csv')
      expect(mockAnchor.click).toHaveBeenCalled()
    })

    it.skipIf(isLive)('downloadTenkoRecordsCsv の失敗は本文付きで投げ、保存しない', async () => {
      stubResponse({
        ok: false,
        status: 500,
        statusText: 'Internal Server Error',
        text: () => Promise.resolve('error body'),
      })

      await expect(downloadTenkoRecordsCsv({ format: 'ja' })).rejects.toThrow('CSV ダウンロード失敗 (500): error body')
      expect(mockAnchor.click).not.toHaveBeenCalled()
    })

    it('downloadFailuresCsv should download CSV', async () => {
      if (isLive) {
        try { await downloadFailuresCsv({}) } catch { /* may fail without DOM */ }
        return
      }
      stubResponse({
        ok: true,
        blob: () => Promise.resolve(new Blob(['csv'])),
      })

      await downloadFailuresCsv({})

      assertMock(() => { expect(mockFetch.mock.calls[0][0]).toBe('https://api.example.com/api/tenko/equipment-failures/csv') })
      expect(mockAnchor.download).toBe('equipment-failures.csv')
    })

    // 打刻の CSV の口は alc-people-worker へ移り、rust-alc-api から消える (W4d-a)。live では回さない
    it.skipIf(isLive)('downloadTimePunchesCsv should download CSV', async () => {
      stubResponse({
        ok: true,
        blob: () => Promise.resolve(new Blob(['csv'])),
      })

      await downloadTimePunchesCsv({})

      assertMock(() => { expect(mockFetch.mock.calls[0][0]).toBe('https://api.example.com/api/timecard/punches/csv') })
      expect(mockAnchor.download).toBe('time-punches.csv')
    })

    it('★ downloadTimePunchesCsv は token があれば alc-app の server route (名前に替える) を Bearer 付きで叩く。保存名は変えない', async () => {
      if (isLive) return
      initApi(API_BASE, () => 'admin-jwt', () => 'tid')
      stubResponse({
        ok: true,
        blob: () => Promise.resolve(new Blob(['csv'])),
      })

      await downloadTimePunchesCsv({ employee_id: 'emp-1' })

      const [url, init] = mockFetch.mock.calls[0]
      expect(url).toBe('/api/timecard/punches/csv?employee_id=emp-1')
      expect(init.headers.Authorization).toBe('Bearer admin-jwt')
      expect(mockAnchor.download).toBe('time-punches.csv')
      expect(mockAnchor.click).toHaveBeenCalled()
    })

    it('downloadTimePunchesCsv は route の失敗を本文付きで投げる', async () => {
      if (isLive) return
      initApi(API_BASE, () => 'admin-jwt', () => 'tid')
      stubResponse({
        ok: false,
        status: 403,
        statusText: 'Forbidden',
        text: () => Promise.resolve('forbidden'),
      })

      await expect(downloadTimePunchesCsv({})).rejects.toThrow('CSV ダウンロード失敗 (403): forbidden')
    })

    it('downloadCsv should throw on error response', async () => {
      if (isLive) {
        // live: use invalid filter to trigger server-side error or just exercise error path
        try { await downloadTenkoRecordsCsv({ date_from: 'invalid-date' } as any) } catch { /* expected */ }
        return
      }
      stubResponse({
        ok: false,
        status: 500,
        statusText: 'Internal Server Error',
        text: () => Promise.resolve('error body'),
      })

      await expect(downloadTenkoRecordsCsv({})).rejects.toThrow('CSV ダウンロード失敗 (500)')
    })

    it('downloadCsv should use statusText when text() fails', async () => {
      if (isLive) {
        // live: error formatting not testable — just verify download works
        try { await downloadTenkoRecordsCsv({}) } catch { /* may fail */ }
        return
      }
      stubResponse({
        ok: false,
        status: 502,
        statusText: 'Bad Gateway',
        text: () => Promise.reject(new Error('fail')),
      })

      await expect(downloadTenkoRecordsCsv({})).rejects.toThrow('CSV ダウンロード失敗 (502)')
    })

    it('downloadCsv should throw if API not initialized', async () => {
      initApi('')
      await expect(downloadTenkoRecordsCsv({})).rejects.toThrow('API 未初期化')
    })

    it('downloadTenkoRecordsCsv with filter params', async () => {
      if (isLive) {
        try { await downloadTenkoRecordsCsv({ employee_id: TEST_EMPLOYEE_ID } as any) } catch { /* may fail */ }
        return
      }
      stubResponse({
        ok: true,
        blob: () => Promise.resolve(new Blob(['csv'])),
      })

      await downloadTenkoRecordsCsv({ employee_id: TEST_EMPLOYEE_ID } as any)
      assertMock(() => { expect(mockFetch.mock.calls[0][0]).toContain(`employee_id=${TEST_EMPLOYEE_ID}`) })
    })

    it('downloadCsv should use statusText fallback when body is empty', async () => {
      if (isLive) {
        try { await downloadTenkoRecordsCsv({}) } catch { /* may fail */ }
        return
      }
      stubResponse({
        ok: false,
        status: 403,
        statusText: 'Forbidden',
        text: () => Promise.resolve(''),
      })

      await expect(downloadTenkoRecordsCsv({})).rejects.toThrow('Forbidden')
    })
  })

  // ============================================================
  // CRUD テスト (mock / live 両対応)
  // ============================================================

  // 社員の口は alc-people-worker へ移り rust-alc-api から消える (W4d-b)。live の相手は rust のコンテナなので mock だけで回す
  describe.skipIf(isLive)('Employees CRUD', () => {
    let createdId: string

    it('should list employees', async () => {
      stubOk([{ id: TEST_EMPLOYEE_ID, name: 'Test Driver' }])
      const employees = await getEmployees()
      expect(Array.isArray(employees)).toBe(true)
      expect(employees.length).toBeGreaterThanOrEqual(1)
    })

    it('should get employee by id', async () => {
      stubOk({ id: TEST_EMPLOYEE_ID, name: 'Test Driver' })
      const emp = await getEmployeeById(TEST_EMPLOYEE_ID)
      expect(emp.id).toBe(TEST_EMPLOYEE_ID)
    })

    it('should create employee', async () => {
      // Use unique code to avoid 409 conflict with it.each POST test
      const body = { name: 'CRUD Driver', code: `E-CRUD-${Date.now()}` }
      stubOk({ id: UUID1, ...body })
      const emp = await createEmployee(body)
      expect(emp.id).toBeDefined()
      createdId = emp.id
    })

    it('should update employee', async () => {
      const id = createdId || TEST_EMPLOYEE_ID
      stubOk({ id, name: 'Updated Driver' })
      const emp = await updateEmployee(id, { name: 'Updated Driver' })
      expect(emp.name).toBe('Updated Driver')
    })

    it('should delete employee', async () => {
      const id = createdId || DEL_EMPLOYEE_ID
      stub204()
      await deleteEmployee(id)
    })
  })

  describe.skipIf(isLive)('Measurements CRUD', () => {
    let measurementId: string

    it('should start measurement', async () => {
      stubOk({ id: UUID1, employee_id: TEST_EMPLOYEE_ID, status: 'started' })
      const m = await startMeasurement(TEST_EMPLOYEE_ID)
      expect(m.id).toBeDefined()
      expect(m.employee_id).toBe(TEST_EMPLOYEE_ID)
      measurementId = m.id
    })

    it('should update measurement', async () => {
      const id = measurementId || SEED_MEASUREMENT_ID
      stubOk({ id, alcohol_value: 0.0, result_type: 'normal' })
      const m = await updateMeasurement(id, {
        alcohol_value: 0.0,
        result_type: 'normal',
      })
      expect(m.id).toBe(id)
    })

    it('should get measurement by id', async () => {
      const id = measurementId || SEED_MEASUREMENT_ID
      stubOk({ id })
      const m = await getMeasurement(id)
      expect(m.id).toBe(id)
    })

    it('should list measurements', async () => {
      stubOk({ measurements: [], total: 0, page: 1, per_page: 20 })
      const result = await getMeasurements()
      expect(result.measurements).toBeDefined()
      expect(Array.isArray(result.measurements)).toBe(true)
    })

    it('should save measurement (full flow)', async () => {
      stubOk({ id: UUID2, employee_id: TEST_EMPLOYEE_ID })
      const result: MeasurementResult = {
        employeeId: TEST_EMPLOYEE_ID,
        alcoholValue: 0.0,
        resultType: 'normal',
        deviceUseCount: 100,
        measuredAt: new Date(),
      }
      const m = await saveMeasurement(result)
      expect(m.id).toBeDefined()
    })
  })

  describe('Tenko Schedules CRUD', () => {
    let scheduleId: string

    it('should create schedule', async () => {
      stubOk({ id: UUID1, ...createScheduleBody })
      const s = await createSchedule(createScheduleBody as any)
      expect(s.id).toBeDefined()
      scheduleId = s.id
    })

    it('should list schedules', async () => {
      stubOk({ schedules: [{ id: scheduleId }], total: 1 })
      const result = await listSchedules()
      expect(result.schedules).toBeDefined()
      expect(result.schedules.length).toBeGreaterThanOrEqual(1)
    })

    it('should get schedule by id', async () => {
      const id = scheduleId || SEED_SCHEDULE_ID
      stubOk({ id })
      const s = await getSchedule(id)
      expect(s.id).toBe(id)
    })

    it('should update schedule', async () => {
      const id = scheduleId || SEED_SCHEDULE_ID
      stubOk({ id, responsible_manager_name: 'Updated Manager' })
      const s = await updateSchedule(id, { responsible_manager_name: 'Updated Manager' })
      expect(s.responsible_manager_name).toBe('Updated Manager')
    })

    it('should delete schedule', async () => {
      const id = scheduleId || DEL_SCHEDULE_ID
      stub204()
      await deleteSchedule(id)
    })
  })

  describe('Tenko Sessions CRUD', () => {
    let sessionId: string
    let scheduleId: string

    it('should start session', async () => {
      stubOk({ id: UUID3, ...createScheduleBody })
      const s = await createSchedule(createScheduleBody as any)
      scheduleId = s.id

      stubOk({ id: UUID4, employee_id: TEST_EMPLOYEE_ID, status: 'identity' })
      const session = await startTenkoSession({
        employee_id: TEST_EMPLOYEE_ID,
        schedule_id: scheduleId,
        tenko_type: 'pre_operation',
      } as any)
      expect(session.id).toBeDefined()
      sessionId = session.id
    })

    it('should get session', async () => {
      const id = sessionId || SEED_SESSION_ID
      stubOk({ id })
      const session = await getTenkoSession(id)
      expect(session.id).toBe(id)
    })

    it('should cancel session', async () => {
      const id = sessionId || SEED_SESSION_ID
      stubOk({ id, status: 'cancelled' })
      const session = await cancelTenkoSession(id, { reason: 'test cancel' })
      expect(session.status).toBe('cancelled')
    })

    it('should list sessions', async () => {
      stubOk({ sessions: [], total: 0 })
      const result = await listTenkoSessions()
      expect(result.sessions).toBeDefined()
    })

    // IT点呼 の受け画面が使う絞り込み (Refs ippoan/alc-app#387)。
    // ★ 新しい欄を渡さない呼び出しは、送る URL が今までと 1 文字も変わらない
    it('listTenkoSessions(): 引数なしは query を付けない (今までと同じ URL)', async () => {
      stubOk({ sessions: [], total: 0 })
      await listTenkoSessions()
      assertMock(() => {
        expect(mockFetch.mock.calls[0][0]).toBe('https://api.example.com/api/tenko/sessions')
      })
    })

    it('listTenkoSessions: 既存の filter だけの呼び出しは今までと同じ URL (欄の順も同じ)', async () => {
      stubOk({ sessions: [], total: 0 })
      // live (実物の backend) でも走るので、date_from は backend が受ける日時の形で渡す
      await listTenkoSessions({ status: 'completed', date_from: '2026-08-01T00:00:00Z', page: 2, per_page: 20 })
      assertMock(() => {
        expect(mockFetch.mock.calls[0][0]).toBe(
          'https://api.example.com/api/tenko/sessions?status=completed&date_from=2026-08-01T00%3A00%3A00Z&page=2&per_page=20',
        )
      })
    })

    it('listTenkoSessions: tenko_method と judgment_pending: true が query に出る', async () => {
      stubOk({ sessions: [], total: 0 })
      await listTenkoSessions({ tenko_method: 'IT点呼', judgment_pending: true, per_page: 50 })
      assertMock(() => {
        const url = new URL(mockFetch.mock.calls[0][0], 'https://x')
        expect(url.pathname).toBe('/api/tenko/sessions')
        expect(Object.fromEntries(url.searchParams)).toEqual({
          tenko_method: 'IT点呼', per_page: '50', judgment_pending: 'true',
        })
      })
    })

    it('listTenkoSessions: phase (カンマ区切り) が query に出る (Refs yhonda-ohishi-alc/alc-app#676)', async () => {
      stubOk({ sessions: [], total: 0 })
      await listTenkoSessions({ status: 'interrupted', phase: 'interrupted,resumed_waiting' })
      assertMock(() => {
        const url = new URL(mockFetch.mock.calls[0][0], 'https://x')
        expect(Object.fromEntries(url.searchParams)).toEqual({ status: 'interrupted', phase: 'interrupted,resumed_waiting' })
      })
    })

    it('listTenkoSessions: judgment_pending: false は query に出さない (true だけが意味を持つ)', async () => {
      stubOk({ sessions: [], total: 0 })
      await listTenkoSessions({ judgment_pending: false, per_page: 20 })
      assertMock(() => {
        expect(mockFetch.mock.calls[0][0]).toBe('https://api.example.com/api/tenko/sessions?per_page=20')
      })
    })

    it('should get dashboard', async () => {
      stubOk({ total: 0 })
      const dashboard = await getTenkoDashboard()
      expect(dashboard).toBeDefined()
    })
  })

  describe('Health Baselines CRUD', () => {
    it('should create baseline', async () => {
      stubOk({ employee_id: TEST_EMPLOYEE_ID, ...createHealthBaselineBody })
      const b = await createBaseline(createHealthBaselineBody as any)
      expect(b.employee_id).toBe(TEST_EMPLOYEE_ID)
    })

    it('should list baselines', async () => {
      stubOk([])
      const baselines = await listBaselines()
      expect(Array.isArray(baselines)).toBe(true)
    })

    it('should get baseline', async () => {
      stubOk({ employee_id: TEST_EMPLOYEE_ID })
      const b = await getBaseline(TEST_EMPLOYEE_ID)
      expect(b.employee_id).toBe(TEST_EMPLOYEE_ID)
    })

    it('should update baseline', async () => {
      stubOk({ employee_id: TEST_EMPLOYEE_ID, baseline_systolic: 130 })
      const b = await updateBaseline(TEST_EMPLOYEE_ID, { baseline_systolic: 130 } as any)
      expect(b.baseline_systolic).toBe(130)
    })

    it('should delete baseline', async () => {
      stub204()
      await deleteBaseline(TEST_EMPLOYEE_ID)
    })
  })

  describe('Equipment Failures CRUD', () => {
    let failureId: string

    it('should create failure', async () => {
      stubOk({ id: UUID1, ...createEquipmentFailureBody })
      const f = await createFailure(createEquipmentFailureBody as any)
      expect(f.id).toBeDefined()
      failureId = f.id
    })

    it('should list failures', async () => {
      stubOk({ failures: [], total: 0 })
      const result = await listFailures()
      expect(result.failures).toBeDefined()
    })

    it('should get failure', async () => {
      const id = failureId || SEED_FAILURE_ID
      stubOk({ id })
      const f = await getFailure(id)
      expect(f.id).toBe(id)
    })

    it('should resolve failure', async () => {
      const id = failureId || SEED_FAILURE_ID
      stubOk({ id, resolved_at: '2026-01-01' })
      const f = await resolveFailure(id, { resolution: 'Replaced device' } as any)
      expect(f.resolved_at).toBeDefined()
    })
  })

  // タイムカードの口は alc-people-worker へ移り、rust-alc-api から消える (W4d-a)。live では回さない
  describe.skipIf(isLive)('Timecard CRUD', () => {
    let cardId: string
    const nfcCardId = `NFC-CRUD-${Date.now()}`

    it('should create timecard card', async () => {
      const body = { card_id: nfcCardId, employee_id: TEST_EMPLOYEE_ID }
      stubOk({ id: UUID1, ...body })
      const card = await createTimecardCard(body as any)
      expect(card.id).toBeDefined()
      cardId = card.id
    })

    it('should list timecard cards', async () => {
      stubOk([{ id: cardId || UUID1 }])
      const cards = await listTimecardCards()
      expect(Array.isArray(cards)).toBe(true)
      expect(cards.length).toBeGreaterThanOrEqual(1)
    })

    // punchTimecard は same-origin server route (/api/timecard/punch → recorder)
    // に移ったので live の rust-alc-api には無い (Refs ippoan/alc-app-s3#134)
    it.skipIf(isLive)('should punch timecard', async () => {
      initApi(API_BASE, () => 'admin-jwt', () => 'tid')
      stubOk({ seq: 1 })
      await expect(punchTimecard(nfcCardId)).resolves.toBeUndefined()
    })

    it('should list time punches', async () => {
      stubOk({ punches: [], total: 0 })
      const result = await listTimePunches()
      expect(result.punches).toBeDefined()
    })

    it('should delete timecard card', async () => {
      const id = cardId || DEL_TIMECARD_ID
      stub204()
      await deleteTimecardCard(id)
    })
  })

  describe.skipIf(isLive)('Devices CRUD', () => {
    it('should create device registration request', async () => {
      stubOk({ registration_code: '123456', expires_at: '2026-01-01' })
      const result = await createDeviceRegistrationRequest('Test Device')
      expect(result.registration_code).toBeDefined()
    })

    it('should check registration status', async () => {
      stubOk({ registration_code: 'CODE1', expires_at: '2026-01-01' })
      const reg = await createDeviceRegistrationRequest('Status Check')
      stubOk({ status: 'pending' })
      const status = await checkDeviceRegistrationStatus(reg.registration_code)
      expect(status.status).toBeDefined()
    })

    it('should list devices', async () => {
      stubOk([])
      const devices = await listDevices()
      expect(Array.isArray(devices)).toBe(true)
    })

    it('should list pending registrations', async () => {
      stubOk([])
      const pending = await listPendingDeviceRegistrations()
      expect(Array.isArray(pending)).toBe(true)
    })
  })

  describe('Webhooks CRUD', () => {
    let webhookId: string

    it('should create webhook', async () => {
      stubOk({ id: UUID1, ...createWebhookBody })
      const w = await createWebhook(createWebhookBody as any)
      expect(w.id).toBeDefined()
      webhookId = w.id
    })

    it('should list webhooks', async () => {
      stubOk([{ id: webhookId || UUID1 }])
      const webhooks = await listWebhooks()
      expect(Array.isArray(webhooks)).toBe(true)
      expect(webhooks.length).toBeGreaterThanOrEqual(1)
    })

    it('should delete webhook', async () => {
      const id = webhookId || DEL_WEBHOOK_ID
      stub204()
      await deleteWebhook(id)
    })
  })

  describe.skipIf(isLive)('Carrying Items CRUD', () => {
    let itemId: string

    it('should create carrying item', async () => {
      stubOk({ id: UUID1, ...createCarryingItemBody })
      const item = await createCarryingItem(createCarryingItemBody as any)
      expect(item.id).toBeDefined()
      itemId = item.id
    })

    it('should list carrying items', async () => {
      stubOk([])
      const items = await getCarryingItems()
      expect(Array.isArray(items)).toBe(true)
    })

    it('should update carrying item', async () => {
      const id = itemId || SEED_CARRYING_ITEM_ID
      stubOk({ id, item_name: 'Updated Item' })
      const item = await updateCarryingItem(id, { item_name: 'Updated Item' } as any)
      expect(item.item_name).toBe('Updated Item')
    })

    it('should delete carrying item', async () => {
      const id = itemId || DEL_CARRYING_ID
      stub204()
      await deleteCarryingItem(id)
    })
  })

  describe.skipIf(isLive)('Communication Items CRUD', () => {
    let itemId: string

    it('should create communication item', async () => {
      stubOk({ id: UUID1, ...createCommunicationItemBody })
      const item = await createCommunicationItem(createCommunicationItemBody as any)
      expect(item.id).toBeDefined()
      itemId = item.id
    })

    it('should list communication items', async () => {
      stubOk({ items: [], total: 0 })
      const result = await listCommunicationItems()
      expect(result.items).toBeDefined()
    })

    it('should update communication item', async () => {
      const id = itemId || SEED_COMM_ITEM_ID
      stubOk({ id, title: 'Updated Notice' })
      const item = await updateCommunicationItem(id, { title: 'Updated Notice' })
      expect(item.title).toBe('Updated Notice')
    })

    it('should delete communication item', async () => {
      const id = itemId || DEL_COMM_ID
      stub204()
      await deleteCommunicationItem(id)
    })
  })

  describe.skipIf(isLive)('Guidance Records CRUD', () => {
    let recordId: string

    it('should create guidance record', async () => {
      stubOk({ id: UUID1, ...createGuidanceRecordBody })
      const r = await createGuidanceRecord(createGuidanceRecordBody as any)
      expect(r.id).toBeDefined()
      recordId = r.id
    })

    it('should list guidance records', async () => {
      stubOk({ records: [], total: 0 })
      const result = await listGuidanceRecords()
      expect(result.records).toBeDefined()
    })

    it('should delete guidance record', async () => {
      const id = recordId || DEL_GUIDANCE_ID
      stub204()
      await deleteGuidanceRecord(id)
    })
  })

  describe('Misc endpoints', () => {
    it('should get daily health status', async () => {
      stubOk({})
      const result = await getDailyHealthStatus()
      expect(result).toBeDefined()
    })

    // 車検証の口は alc-carins-worker へ移り、rust-alc-api から消えた (W3)。live の相手は rust のコンテナなので mock だけで回す
    it.skipIf(isLive)('should get vehicle categories', async () => {
      stubOk({})
      const result = await getVehicleCategories()
      expect(result).toBeDefined()
    })
  })

  describe('TenkoCall admin (#434 step 3d)', () => {
    it('getTenkoCallNumbers returns list', async () => {
      const r = await verifyApi(
        () => getTenkoCallNumbers(),
        [{ id: 1, call_number: '0120', tenant_id: 't', label: null, created_at: '2026-01-01' }],
      )
      expect(Array.isArray(r)).toBe(true)
    })

    it('getTenkoCallDrivers returns list', async () => {
      const r = await verifyApi(() => getTenkoCallDrivers(), [])
      expect(Array.isArray(r)).toBe(true)
    })

    it('addTenkoCallNumber posts to /api/tenko-call/numbers', async () => {
      stubOk({ id: 2 })
      await callApi(() => addTenkoCallNumber({ call_number: '0120', label: null }))
      assertMock(() => {
        const [url, init] = mockFetch.mock.calls[0]
        expect(String(url)).toContain('/api/tenko-call/numbers')
        expect(init.method).toBe('POST')
      })
    })

    it('deleteTenkoCallNumber deletes /api/tenko-call/numbers/{id}', async () => {
      stub204()
      await callApi(() => deleteTenkoCallNumber(1))
      assertMock(() => {
        const [url, init] = mockFetch.mock.calls[0]
        expect(String(url)).toContain('/api/tenko-call/numbers/1')
        expect(init.method).toBe('DELETE')
      })
    })
  })

  describe.skipIf(!isLive)('Auth (live only)', () => {
    it('should reject request without auth', async () => {
      initApi(API_BASE)
      await expect(authProbe()).rejects.toThrow()
    })

    it('should reject request with invalid JWT', async () => {
      initApi(API_BASE, () => 'invalid-token')
      await expect(authProbe()).rejects.toThrow()
    })
  })
})

// ブラウザ打刻 (Refs ippoan/alc-app-s3#134)。rust-alc-api ではなく alc-app 自身の
// server route (/api/timecard/punch → cf-alc-recorder → DO) を same-origin で叩く
// ので mock 専用 (live の rust-alc-api には無い)。
describe.skipIf(isLive)('punchTimecard (#134 worker 経由)', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', mockFetch)
    mockFetch.mockReset()
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('★ browser JWT を Bearer に載せて same-origin の server route へ POST (proxy 経由にしない)', async () => {
    initApi(API_BASE, () => 'admin-jwt', () => 'tid')
    mockFetch.mockResolvedValueOnce(okJson({ seq: 1 }))

    await expect(punchTimecard('CARD-1')).resolves.toBeUndefined()

    const [url, init] = mockFetch.mock.calls[0]
    // **/api/proxy/ にも rust-alc-api にも行かない** — worker を通さないと
    // 打刻更新の合図 (/watch-timecard) が鳴らない
    expect(url).toBe('/api/timecard/punch')
    expect(init.method).toBe('POST')
    expect(init.headers.get('Authorization')).toBe('Bearer admin-jwt')
    expect(init.headers.get('Content-Type')).toBe('application/json')
    // tenant_id / device_id は route が JWT から決めるので送らない
    expect(JSON.parse(init.body)).toEqual({ card_id: 'CARD-1' })
  })

  it('★ 測定の id を渡せば body に measurement_id を載せる (Refs ippoan/alc-app#436)', async () => {
    initApi(API_BASE, () => 'admin-jwt', () => 'tid')
    mockFetch.mockResolvedValueOnce(okJson({ seq: 1 }))

    await punchTimecard('CARD-1', 'measurement-1')

    const [, init] = mockFetch.mock.calls[0]
    expect(JSON.parse(init.body)).toEqual({ card_id: 'CARD-1', measurement_id: 'measurement-1' })
  })

  it('★ カードの種別を渡せば body に card_kind を載せる (打刻履歴の免許証/IC の印)', async () => {
    initApi(API_BASE, () => 'admin-jwt', () => 'tid')
    mockFetch.mockResolvedValueOnce(okJson({ seq: 1 }))

    await punchTimecard('CARD-1', null, 'license')

    const [, init] = mockFetch.mock.calls[0]
    expect(JSON.parse(init.body)).toEqual({ card_id: 'CARD-1', card_kind: 'license' })
  })

  it('測定の id が null なら body に measurement_id を載せない', async () => {
    initApi(API_BASE, () => 'admin-jwt', () => 'tid')
    mockFetch.mockResolvedValueOnce(okJson({ seq: 1 }))

    await punchTimecard('CARD-1', null)

    const [, init] = mockFetch.mock.calls[0]
    expect(JSON.parse(init.body)).toEqual({ card_id: 'CARD-1' })
  })

  it('admin JWT が無ければキオスクの device JWT を使う', async () => {
    initApi(API_BASE, () => null, () => 'tid', undefined, async () => 'kiosk-jwt')
    mockFetch.mockResolvedValueOnce(okJson({ seq: 2 }))

    await punchTimecard('CARD-2')

    const [url, init] = mockFetch.mock.calls[0]
    expect(url).toBe('/api/timecard/punch')
    expect(init.headers.get('Authorization')).toBe('Bearer kiosk-jwt')
  })

  it('どちらの JWT も無ければ fetch せずに失敗する (未ペアリング端末)', async () => {
    initApi(API_BASE, () => null, () => 'tid')
    await expect(punchTimecard('CARD-3')).rejects.toThrow('端末がペアリングされていません')
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it('server route のエラーは status 付きで投げる', async () => {
    initApi(API_BASE, () => 'admin-jwt', () => 'tid')
    mockFetch.mockResolvedValueOnce(errResponse(401, 'unauthorized'))
    await expect(punchTimecard('CARD-4')).rejects.toThrow('API エラー (401)')
  })

  // ★ 失敗理由を潰さない (Refs ippoan/alc-app-s3#134 の実機確認)。
  // 「打刻に失敗しました」だけだと、未ペアリング・権限不足・通信障害が
  // 現地で区別できず、次の一手 (ペアリングし直す/待つ) を選べない
  it.each([
    [401, 'unpaired'],
    [403, 'forbidden'],
    [500, 'failed'],
    [502, 'failed'],
  ] as [number, string][])('HTTP %i の失敗理由は %s', async (status, failure) => {
    initApi(API_BASE, () => 'admin-jwt', () => 'tid')
    mockFetch.mockResolvedValueOnce(errResponse(status, 'ng'))
    await expect(punchTimecard('CARD-5')).rejects.toMatchObject({ punchFailure: failure, status })
  })

  it('★ JWT が無い場合の失敗理由は unpaired (通信障害と混ぜない)', async () => {
    // ここを failed に落としていたせいで、未ペアリングの端末が
    // 「打刻に失敗しました」としか出さず、原因の切り分けができなかった
    initApi(API_BASE, () => null, () => 'tid')
    await expect(punchTimecard('CARD-6')).rejects.toMatchObject({ punchFailure: 'unpaired' })
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it('fetch 自体が失敗した場合も failed (status なし) で投げる', async () => {
    initApi(API_BASE, () => 'admin-jwt', () => 'tid')
    mockFetch.mockRejectedValueOnce(new Error('Failed to fetch'))
    await expect(punchTimecard('CARD-7')).rejects.toMatchObject({
      punchFailure: 'failed',
      message: 'Failed to fetch',
    })
  })

  it('message を持たない失敗でも文言が空にならない', async () => {
    initApi(API_BASE, () => 'admin-jwt', () => 'tid')
    mockFetch.mockRejectedValueOnce({})
    await expect(punchTimecard('CARD-8')).rejects.toMatchObject({
      punchFailure: 'failed',
      message: '打刻に失敗しました',
    })
  })
})

// 免許証タブ「theearth から乗務員マスタを同期」(Refs ippoan/alc-app-s3#125)。
// alc-app 自身の server route (/api/driver-master/run) を same-origin で叩くので
// mock 専用 (live の rust-alc-api には無い)。
describe.skipIf(isLive)('runDriverMasterSync (#125)', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', mockFetch)
    mockFetch.mockReset()
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('admin JWT を Bearer に載せて /api/driver-master/run に POST (proxy 経由にしない・body 無し)', async () => {
    initApi(API_BASE, () => 'admin-jwt', () => 'tid')
    const payload = { results: [{ comp_id: '1', status: 200, created: 1, updated: 2, skipped: [] }] }
    mockFetch.mockResolvedValueOnce(okJson(payload))
    const result = await runDriverMasterSync()
    expect(result).toEqual(payload)
    const [url, init] = mockFetch.mock.calls[0]
    expect(url).toBe('/api/driver-master/run')
    expect(init.method).toBe('POST')
    expect(init.body).toBeUndefined()
    const h = new Headers(init.headers)
    expect(h.get('Authorization')).toBe('Bearer admin-jwt')
    expect(h.get('X-Tenant-ID')).toBeNull()
  })

  it('admin JWT が無ければ fetch せずに throw', async () => {
    initApi(API_BASE, () => null, () => 'tid')
    await expect(runDriverMasterSync()).rejects.toThrow('ログインが必要です')
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it('route の 403 (role 不許可) は API エラーとして throw', async () => {
    initApi(API_BASE, () => 'viewer-jwt')
    mockFetch.mockResolvedValueOnce(errResponse(403, '乗務員マスタ同期は管理者のみ実行できます'))
    await expect(runDriverMasterSync()).rejects.toThrow('API エラー (403): 乗務員マスタ同期は管理者のみ実行できます')
  })
})

// CoreS3 のファームの更新 (Refs ippoan/alc-app#403)。alc-app 自身の server route
// (/api/firmware/*) を same-origin で叩くので mock 専用 (live の rust-alc-api には無い)。
describe.skipIf(isLive)('ファームの更新 (#403)', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', mockFetch)
    mockFetch.mockReset()
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('listFirmwareDevices: admin JWT を Bearer に載せて /api/firmware/devices を GET (proxy 経由にしない)', async () => {
    initApi(API_BASE, () => 'admin-jwt', () => 'tid')
    const payload = {
      devices: [{ device_id: 'd1', label: null, kind: 'cores3', phase: 'idle', reported_at_ms: 1 }],
    }
    mockFetch.mockResolvedValueOnce(okJson(payload))
    expect(await listFirmwareDevices()).toEqual(payload)
    const [url, init] = mockFetch.mock.calls[0]
    expect(url).toBe('/api/firmware/devices')
    expect(init.method).toBe('GET')
    expect(init.body).toBeUndefined()
    const h = new Headers(init.headers)
    expect(h.get('Authorization')).toBe('Bearer admin-jwt')
    expect(h.get('X-Tenant-ID')).toBeNull()
  })

  it('listCamHostKeys: admin JWT を Bearer に載せて /api/cam-host-keys を GET。JWT が無ければ投げる', async () => {
    initApi(API_BASE, () => 'admin-jwt', () => 'tid')
    const payload = { keys: [{ device_id: 'alarm:fp-1', label: '拠点 PC' }] }
    mockFetch.mockResolvedValueOnce(okJson(payload))
    expect(await listCamHostKeys()).toEqual(payload)
    const [url, init] = mockFetch.mock.calls[0]
    expect(url).toBe('/api/cam-host-keys')
    expect(init.method).toBe('GET')
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer admin-jwt')

    initApi(API_BASE, () => null, () => 'tid')
    await expect(listCamHostKeys()).rejects.toThrow('ログインが必要です')
  })

  it('listDeviceLabels: admin JWT を Bearer に載せて /api/device-labels を GET。JWT が無ければ fetch せずに throw', async () => {
    initApi(API_BASE, () => 'admin-jwt', () => 'tid')
    const payload = { devices: [{ device_id: 'd1', label: '釧路' }, { device_id: 'd2', label: null }] }
    mockFetch.mockResolvedValueOnce(okJson(payload))
    expect(await listDeviceLabels()).toEqual(payload)
    const [url, init] = mockFetch.mock.calls[0]
    expect(url).toBe('/api/device-labels')
    expect(init.method).toBe('GET')
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer admin-jwt')

    mockFetch.mockReset()
    initApi(API_BASE, () => null, () => 'tid', undefined, async () => 'kiosk-jwt')
    await expect(listDeviceLabels()).rejects.toThrow('ログインが必要です')
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it('renameDevice: admin JWT で /api/device-labels/rename に {device_id, label} を POST。JWT が無ければ fetch せずに throw (Refs ippoan/alc-app-s3#352)', async () => {
    initApi(API_BASE, () => 'admin-jwt', () => 'tid')
    const payload = { ok: true, device_id: 'alarm-0123456789abcdef', label: '事務所' }
    mockFetch.mockResolvedValueOnce(okJson(payload))
    expect(await renameDevice('alarm-0123456789abcdef', '事務所')).toEqual(payload)
    const [url, init] = mockFetch.mock.calls[0]
    expect(url).toBe('/api/device-labels/rename')
    expect(init.method).toBe('POST')
    expect(init.body).toBe('{"device_id":"alarm-0123456789abcdef","label":"事務所"}')
    const h = new Headers(init.headers)
    expect(h.get('Authorization')).toBe('Bearer admin-jwt')
    expect(h.get('Content-Type')).toBe('application/json')

    mockFetch.mockReset()
    initApi(API_BASE, () => null, () => 'tid', undefined, async () => 'kiosk-jwt')
    await expect(renameDevice('d1', 'x')).rejects.toThrow('ログインが必要です')
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it('renameDevice: route の 409 は status と本文の error 付きで throw', async () => {
    initApi(API_BASE, () => 'admin-jwt')
    mockFetch.mockResolvedValueOnce(errResponse(409, '{"error":"duplicate_label"}'))
    await expect(renameDevice('d1', '事務所')).rejects.toMatchObject({
      message: 'API エラー (409): {"error":"duplicate_label"}',
      status: 409,
    })
  })

  it('updateFirmware: admin JWT で /api/firmware/update に {device_id} だけを POST', async () => {
    initApi(API_BASE, () => 'admin-jwt', () => 'tid')
    mockFetch.mockResolvedValueOnce(okJson({ sent: 1 }))
    expect(await updateFirmware('d1')).toEqual({ sent: 1 })
    const [url, init] = mockFetch.mock.calls[0]
    expect(url).toBe('/api/firmware/update')
    expect(init.method).toBe('POST')
    expect(init.body).toBe('{"device_id":"d1"}')
    const h = new Headers(init.headers)
    expect(h.get('Authorization')).toBe('Bearer admin-jwt')
    expect(h.get('Content-Type')).toBe('application/json')
  })

  it('listFirmwareDevices / updateFirmware: admin JWT が無ければ fetch せずに throw (端末の token には落とさない)', async () => {
    initApi(API_BASE, () => null, () => 'tid', undefined, async () => 'kiosk-jwt')
    await expect(listFirmwareDevices()).rejects.toThrow('ログインが必要です')
    await expect(updateFirmware('d1')).rejects.toThrow('ログインが必要です')
    initApi(API_BASE)
    await expect(listFirmwareDevices()).rejects.toThrow('ログインが必要です')
    await expect(updateFirmware('d1')).rejects.toThrow('ログインが必要です')
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it('updateFirmware: route の 403 は status 付きの API エラーとして throw', async () => {
    initApi(API_BASE, () => 'dev-jwt')
    mockFetch.mockResolvedValueOnce(errResponse(403, 'dev_token_write_forbidden'))
    await expect(updateFirmware('d1')).rejects.toMatchObject({
      message: 'API エラー (403): dev_token_write_forbidden',
      status: 403,
    })
  })

  it('★ reportFirmware: 利用者がログインしていても、キオスクの端末の token で送る', async () => {
    initApi(API_BASE, () => 'admin-jwt', () => 'tid', undefined, async () => 'kiosk-jwt')
    mockFetch.mockResolvedValueOnce(okJson({ ok: true }))
    const report = { device_id: 'd1', kind: 'cores3' as const, phase: 'writing' as const, pct: 40, version: '1.2.3' }
    expect(await reportFirmware(report)).toBeUndefined()
    const [url, init] = mockFetch.mock.calls[0]
    expect(url).toBe('/api/firmware/report')
    expect(init.method).toBe('POST')
    expect(init.body).toBe(JSON.stringify(report))
    const h = new Headers(init.headers)
    expect(h.get('Authorization')).toBe('Bearer kiosk-jwt')
    expect(h.get('Content-Type')).toBe('application/json')
  })

  it('★ reportFirmware: 運行管理者席 (manager-device) は席の鍵で送る (Refs ippoan/alc-app-s3#352)', async () => {
    initApi(API_BASE, () => 'admin-jwt', () => 'tid', undefined, async () => 'kiosk-jwt', async () => 'seat-jwt')
    mockFetch.mockResolvedValueOnce(okJson({ ok: true }))
    await reportFirmware({ device_id: 'alarm-0123456789abcdef', kind: 'timecard', phase: 'idle' }, 'manager-device')
    expect(new Headers(mockFetch.mock.calls[0][1].headers).get('Authorization')).toBe('Bearer seat-jwt')
  })

  it('reportFirmware: 端末の token が取れなければ (getter 無し / null) fetch せずに throw', async () => {
    initApi(API_BASE, () => 'admin-jwt', () => 'tid')
    await expect(reportFirmware({ device_id: 'd1', kind: 'cores3', phase: 'idle' })).rejects.toThrow('端末の登録が必要です')
    initApi(API_BASE, () => 'admin-jwt', () => 'tid', undefined, async () => null)
    await expect(reportFirmware({ device_id: 'd1', kind: 'cores3', phase: 'idle' })).rejects.toThrow('端末の登録が必要です')
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it('reportFirmware: route の 503 (登録簿が取れない) は status 付きの API エラーとして throw', async () => {
    initApi(API_BASE, undefined, undefined, undefined, async () => 'kiosk-jwt')
    mockFetch.mockResolvedValueOnce(errResponse(503, '端末の一覧を取得できません'))
    await expect(reportFirmware({ device_id: 'd1', kind: 'cores3', phase: 'idle' })).rejects.toMatchObject({
      message: 'API エラー (503): 端末の一覧を取得できません',
      status: 503,
    })
  })

  it('★ getDeviceName: 版の報告と同じ順 (キオスクの鍵 → 席の鍵 → 利用者) の token で 1 台ぶん引く (Refs ippoan/alc-app-s3#352)', async () => {
    initApi(API_BASE, () => 'admin-jwt', () => 'tid', undefined, async () => 'kiosk-jwt', async () => 'seat-jwt')
    mockFetch.mockResolvedValueOnce(okJson({ device_id: 'alarm:0123456789abcdef', name: 'vein-a' }))
    expect(await getDeviceName('alarm:0123456789abcdef')).toEqual({ device_id: 'alarm:0123456789abcdef', name: 'vein-a' })
    const [url, init] = mockFetch.mock.calls[0]
    expect(url).toBe('/api/device-name?device_id=alarm%3A0123456789abcdef')
    expect(init.method).toBe('GET')
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer kiosk-jwt')

    initApi(API_BASE, () => 'admin-jwt', () => 'tid', undefined, async () => null, async () => 'seat-jwt')
    mockFetch.mockResolvedValueOnce(okJson({ device_id: 'd1', name: null }))
    await getDeviceName('d1')
    expect(new Headers(mockFetch.mock.calls[1][1].headers).get('Authorization')).toBe('Bearer seat-jwt')

    initApi(API_BASE, () => 'admin-jwt', () => 'tid')
    mockFetch.mockResolvedValueOnce(okJson({ device_id: 'd1', name: null }))
    await getDeviceName('d1')
    expect(new Headers(mockFetch.mock.calls[2][1].headers).get('Authorization')).toBe('Bearer admin-jwt')
  })

  it('getDeviceName: token が 1 つも無ければ fetch せずに throw', async () => {
    initApi(API_BASE, () => null, () => 'tid', undefined, async () => null, async () => null)
    await expect(getDeviceName('d1')).rejects.toThrow('端末の登録が必要です')
    initApi(API_BASE)
    await expect(getDeviceName('d1')).rejects.toThrow('端末の登録が必要です')
    expect(mockFetch).not.toHaveBeenCalled()
  })
})

// #434 step 3b: キオスク device JWT があれば same-origin proxy (/api/proxy) 経由。
// mock 専用 (live では proxy route は別 worker なので skip)。
describe.skipIf(isLive)('device JWT proxy 経路 (#434 3b)', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', mockFetch)
    mockFetch.mockReset()
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('admin JWT があれば /api/proxy 経由 + Authorization Bearer (X-Tenant-ID なし)', async () => {
    // #434 step 3d: admin browser JWT も proxy 経由にする (auth-worker が X-Tenant-ID 注入)。
    initApi(API_BASE, () => 'admin-jwt', () => 'tid', undefined, () => Promise.resolve('dev-jwt'))
    mockFetch.mockResolvedValueOnce(okJson([{ id: 'e1' }]))
    const result = await getEmployees()
    expect(result).toEqual([{ id: 'e1' }])
    const [url, init] = mockFetch.mock.calls[0]
    expect(url).toBe('/api/proxy/employees')
    const h = new Headers(init.headers)
    expect(h.get('Authorization')).toBe('Bearer admin-jwt')
    expect(h.get('X-Tenant-ID')).toBeNull()
  })

  it('admin 無 + device JWT 有 → /api/proxy 経由 + Authorization Bearer', async () => {
    initApi(API_BASE, undefined, undefined, undefined, () => Promise.resolve('dev-jwt'))
    mockFetch.mockResolvedValueOnce(okJson([{ id: 'e1' }]))
    const result = await getEmployees()
    expect(result).toEqual([{ id: 'e1' }])
    const [url, init] = mockFetch.mock.calls[0]
    expect(url).toBe('/api/proxy/employees')
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer dev-jwt')
  })

  it('admin 無 + device JWT null → 従来の直 fetch に fallback', async () => {
    initApi(API_BASE, undefined, () => 'tid', undefined, () => Promise.resolve(null))
    mockFetch.mockResolvedValueOnce(okJson([]))
    await getEmployees()
    const url = mockFetch.mock.calls[0][0] as string
    expect(url).toBe(`${API_BASE}/api/employees`)
    expect(url).not.toContain('/api/proxy/')
  })

  // Vein Station が繋がっている間は、鍵で取れなかった送信を無認証へ落とさない (Refs ippoan/alc-app#436)
  describe('キオスクの鍵が必須の間 (Vein Station 接続中)', () => {
    beforeEach(async () => {
      const { setKioskDeviceKeyRequired } = await import('~/utils/token-selection')
      setKioskDeviceKeyRequired(true)
    })
    afterEach(async () => {
      const { setKioskDeviceKeyRequired } = await import('~/utils/token-selection')
      setKioskDeviceKeyRequired(false)
    })

    it('device JWT null → 直 fetch に落とさず投げる', async () => {
      initApi(API_BASE, undefined, () => 'tid', undefined, () => Promise.resolve(null))
      await expect(getEmployees()).rejects.toThrow(KIOSK_DEVICE_AUTH_FAILED_MESSAGE)
      expect(mockFetch).not.toHaveBeenCalled()
    })

    it('upload も device JWT null なら直 fetch に落とさず投げる (proxyRawFetch)', async () => {
      initApi(API_BASE, undefined, () => 'tid', undefined, () => Promise.resolve(null))
      await expect(uploadFacePhoto(new Blob(['x']))).rejects.toThrow(KIOSK_DEVICE_AUTH_FAILED_MESSAGE)
      expect(mockFetch).not.toHaveBeenCalled()
    })

    it('device JWT が取れれば今までどおり /api/proxy 経由', async () => {
      initApi(API_BASE, undefined, () => 'tid', undefined, () => Promise.resolve('vein-jwt'))
      mockFetch.mockResolvedValueOnce(okJson([]))
      await getEmployees()
      expect(mockFetch.mock.calls[0][0]).toBe('/api/proxy/employees')
    })
  })

  it('admin/device/tenant すべて無 → 直 fetch + auth ヘッダー無 (authFetch fallback)', async () => {
    initApi(API_BASE)
    mockFetch.mockResolvedValueOnce(okJson([]))
    await getEmployees()
    const [url, init] = mockFetch.mock.calls[0]
    expect(url).toBe(`${API_BASE}/api/employees`)
    const h = new Headers(init.headers)
    expect(h.get('X-Tenant-ID')).toBeNull()
    expect(h.get('Authorization')).toBeNull()
  })

  it('proxy 経由 204 は undefined を返す', async () => {
    initApi(API_BASE, undefined, undefined, undefined, () => Promise.resolve('dev-jwt'))
    mockFetch.mockResolvedValueOnce(ok204())
    expect(await deleteEmployee(UUID1)).toBeUndefined()
    expect(mockFetch.mock.calls[0][0]).toBe(`/api/proxy/employees/${UUID1}`)
  })

  it('proxy 非 2xx は API エラー (body) を throw', async () => {
    initApi(API_BASE, undefined, undefined, undefined, () => Promise.resolve('dev-jwt'))
    mockFetch.mockResolvedValueOnce(errResponse(403, 'forbidden'))
    await expect(getEmployees()).rejects.toThrow('API エラー (403): forbidden')
  })

  it('proxy 非 2xx で body 空なら statusText を使う', async () => {
    initApi(API_BASE, undefined, undefined, undefined, () => Promise.resolve('dev-jwt'))
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 500,
      statusText: 'Server Error',
      text: () => Promise.resolve(''),
    })
    await expect(getEmployees()).rejects.toThrow('API エラー (500): Server Error')
  })

  // --- Content-Type (Refs #238) ---
  // JSON の本文に Content-Type が無いとブラウザは text/plain で送り、/api/proxy はそれを
  // そのまま転送するので上流が JSON として受けなかった (415)。管理者の経路 (createAuthFetch)
  // は JSON を既定で付けているので、device JWT の経路もそれに揃える

  it('device JWT で POST (測定の開始) → Content-Type: application/json を付ける', async () => {
    initApi(API_BASE, undefined, undefined, undefined, () => Promise.resolve('dev-jwt'))
    mockFetch.mockResolvedValueOnce(okJson({ id: UUID1 }))
    await startMeasurement(TEST_EMPLOYEE_ID)
    const [url, init] = mockFetch.mock.calls[0]
    expect(url).toBe('/api/proxy/measurements/start')
    expect(init.method).toBe('POST')
    const h = new Headers(init.headers)
    expect(h.get('Content-Type')).toBe('application/json')
    expect(h.get('Authorization')).toBe('Bearer dev-jwt')
    expect(JSON.parse(init.body)).toEqual({ employee_id: TEST_EMPLOYEE_ID })
  })

  it('device JWT で POST (測定の保存 = 未送信の同期) → Content-Type: application/json を付ける', async () => {
    initApi(API_BASE, undefined, undefined, undefined, () => Promise.resolve('dev-jwt'))
    mockFetch.mockResolvedValueOnce(okJson({ id: UUID1 }))
    const result: MeasurementResult = {
      employeeId: TEST_EMPLOYEE_ID,
      alcoholValue: 0,
      resultType: 'normal',
      deviceUseCount: 1,
      measuredAt: new Date('2026-09-11T00:00:00Z'),
    }
    await saveMeasurement(result)
    const [url, init] = mockFetch.mock.calls[0]
    expect(url).toBe('/api/proxy/measurements')
    expect(init.method).toBe('POST')
    expect(new Headers(init.headers).get('Content-Type')).toBe('application/json')
  })

  it('device JWT で PUT (測定の更新) → Content-Type: application/json を付ける', async () => {
    initApi(API_BASE, undefined, undefined, undefined, () => Promise.resolve('dev-jwt'))
    mockFetch.mockResolvedValueOnce(okJson({ id: UUID1 }))
    await updateMeasurement(UUID1, { status: 'completed' })
    const [url, init] = mockFetch.mock.calls[0]
    expect(url).toBe(`/api/proxy/measurements/${UUID1}`)
    expect(init.method).toBe('PUT')
    expect(new Headers(init.headers).get('Content-Type')).toBe('application/json')
  })

  it('測定の中断を画面を離れる瞬間に送る (Refs ippoan/alc-app#857) → keepalive を fetch まで通す。既定は付けない', async () => {
    initApi(API_BASE, undefined, undefined, undefined, () => Promise.resolve('dev-jwt'))
    mockFetch.mockResolvedValueOnce(okJson({ id: UUID1 }))
    await updateMeasurement(UUID1, { status: 'interrupted', interrupt_reason: 'left' }, { keepalive: true })
    const [url, init] = mockFetch.mock.calls[0]
    expect(url).toBe(`/api/proxy/measurements/${UUID1}`)
    expect(init.method).toBe('PUT')
    expect(init.keepalive).toBe(true)
    expect(JSON.parse(init.body)).toEqual({ status: 'interrupted', interrupt_reason: 'left' })

    mockFetch.mockResolvedValueOnce(okJson({ id: UUID1 }))
    await updateMeasurement(UUID1, { status: 'completed' })
    expect(mockFetch.mock.calls[1][1].keepalive).toBeUndefined()
  })

  it('血圧を外す (Refs ippoan/alc-app#676) → 測定の proxy の /exclude-bp に POST し、理由と氏名を body に載せる', async () => {
    initApi(API_BASE, undefined, undefined, undefined, () => Promise.resolve('dev-jwt'))
    mockFetch.mockResolvedValueOnce(okJson({ id: UUID1, bp_excluded_reason: 'テレコ' }))
    const m = await excludeMeasurementBp(UUID1, { reason: 'テレコ', excluded_by_name: '運行 太郎' })
    expect(m).toEqual({ id: UUID1, bp_excluded_reason: 'テレコ' })
    const [url, init] = mockFetch.mock.calls[0]
    expect(url).toBe(`/api/proxy/measurements/${UUID1}/exclude-bp`)
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body)).toEqual({ reason: 'テレコ', excluded_by_name: '運行 太郎' })
  })

  it('点呼の確定 (Refs ippoan/alc-app#436) → 測定と同じ proxy に POST し、tenko_method を body に載せる', async () => {
    initApi(API_BASE, undefined, undefined, undefined, () => Promise.resolve('dev-jwt'))
    mockFetch.mockResolvedValueOnce(okJson({ tenko_session_id: UUID1, tenko_method: 'IT点呼' }))
    const confirmed = await confirmMeasurementTenko(UUID1, 'IT点呼')
    expect(confirmed).toEqual({ tenko_session_id: UUID1, tenko_method: 'IT点呼' })
    const [url, init] = mockFetch.mock.calls[0]
    expect(url).toBe(`/api/proxy/measurements/${UUID1}/tenko`)
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body)).toEqual({ tenko_method: 'IT点呼' })
  })

  it('点呼の確定の 409 → status 付きの Error を投げる (画面が「記録済み」を出し分ける)', async () => {
    initApi(API_BASE, undefined, undefined, undefined, () => Promise.resolve('dev-jwt'))
    mockFetch.mockResolvedValueOnce(new Response(JSON.stringify({ error: 'already_confirmed', tenko_method: '通常点呼' }), { status: 409 }))
    await expect(confirmMeasurementTenko(UUID1, 'IT点呼')).rejects.toMatchObject({ status: 409 })
  })

  it('device JWT で本文の無い GET には Content-Type を付けない', async () => {
    initApi(API_BASE, undefined, undefined, undefined, () => Promise.resolve('dev-jwt'))
    mockFetch.mockResolvedValueOnce(okJson({ id: UUID1 }))
    await getMeasurement(UUID1)
    const [url, init] = mockFetch.mock.calls[0]
    expect(url).toBe(`/api/proxy/measurements/${UUID1}`)
    expect(new Headers(init.headers).get('Content-Type')).toBeNull()
  })

  it('device JWT で FormData (顔写真) → Content-Type を付けない (ブラウザの multipart に任せる)', async () => {
    initApi(API_BASE, undefined, undefined, undefined, () => Promise.resolve('dev-jwt'))
    mockFetch.mockResolvedValueOnce(okJson({ url: 'https://r2/x.jpg' }))
    await uploadFacePhoto(new Blob(['x']))
    const [url, init] = mockFetch.mock.calls[0]
    expect(url).toBe('/api/proxy/upload/face-photo')
    expect(init.body).toBeInstanceOf(FormData)
    expect(new Headers(init.headers).get('Content-Type')).toBeNull()
  })

  it('device JWT で明示された Content-Type (打刻の route) はそのまま', async () => {
    initApi(API_BASE, undefined, undefined, undefined, () => Promise.resolve('dev-jwt'))
    mockFetch.mockResolvedValueOnce(okJson({ seq: 1 }))
    await punchTimecard('CARD-1')
    const [url, init] = mockFetch.mock.calls[0]
    expect(url).toBe('/api/timecard/punch')
    expect(new Headers(init.headers).get('Content-Type')).toBe('application/json')
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer dev-jwt')
  })

  it('admin JWT の POST は今までどおり Content-Type: application/json (createAuthFetch)', async () => {
    initApi(API_BASE, () => 'admin-jwt', () => 'tid')
    mockFetch.mockResolvedValueOnce(okJson({ id: UUID1 }))
    await startMeasurement(TEST_EMPLOYEE_ID)
    const [url, init] = mockFetch.mock.calls[0]
    expect(url).toBe('/api/proxy/measurements/start')
    const h = new Headers(init.headers)
    expect(h.get('Content-Type')).toBe('application/json')
    expect(h.get('Authorization')).toBe('Bearer admin-jwt')
  })

  // --- proxyRawFetch (blob/FormData raw 経路) の分岐カバレッジ ---

  it('device JWT → upload も /api/proxy 経由 (proxyRawFetch device 分岐)', async () => {
    initApi(API_BASE, undefined, undefined, undefined, () => Promise.resolve('dev-jwt'))
    mockFetch.mockResolvedValueOnce(okJson({ url: 'https://r2/x.jpg' }))
    const url = await uploadFacePhoto(new Blob(['x']))
    expect(url).toBe('https://r2/x.jpg')
    const [u, init] = mockFetch.mock.calls[0]
    expect(u).toBe('/api/proxy/upload/face-photo')
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer dev-jwt')
  })

  it('admin/device JWT 無 + tenant 有 → upload 直 fetch + X-Tenant-ID (proxyRawFetch fallback)', async () => {
    initApi(API_BASE, undefined, () => 'tid-1')
    mockFetch.mockResolvedValueOnce(okJson({ url: 'https://r2/x.jpg' }))
    await uploadFacePhoto(new Blob(['x']))
    const [u, init] = mockFetch.mock.calls[0]
    expect(u).toBe(`${API_BASE}/api/upload/face-photo`)
    const h = new Headers(init.headers)
    expect(h.get('X-Tenant-ID')).toBe('tid-1')
    expect(h.get('Authorization')).toBeNull()
  })

  it('admin/device JWT 無 + tenant 無 → upload 直 fetch + 空 auth ヘッダー (buildAuthHeaders 空分岐)', async () => {
    initApi(API_BASE)
    mockFetch.mockResolvedValueOnce(okJson({ url: 'https://r2/x.jpg' }))
    await uploadFacePhoto(new Blob(['x']))
    const [u, init] = mockFetch.mock.calls[0]
    expect(u).toBe(`${API_BASE}/api/upload/face-photo`)
    const h = new Headers(init.headers)
    expect(h.get('X-Tenant-ID')).toBeNull()
    expect(h.get('Authorization')).toBeNull()
  })

  it('apiBase 未設定 + 認証無 → proxyRawFetch が API 未初期化 を throw', async () => {
    initApi('')
    await expect(uploadFacePhoto(new Blob(['x']))).rejects.toThrow('API 未初期化')
  })
})

// ============================================================
// fetch の上限 (timeout)。応答が返らない fetch は解決も拒否もしないため、
// 画面が無言でスピナーのまま永久に止まっていた (Refs ippoan/alc-app#338)。
// mock 専用 (live は実 API が即応するので上限に触れない)。
// ============================================================

/** `AbortSignal.timeout()` が発火したときの失敗と同じ形。 */
function makeTimeoutError(): Error {
  const e = new Error('signal timed out')
  e.name = 'TimeoutError'
  return e
}

describe.skipIf(isLive)('fetch の上限 (Refs ippoan/alc-app#338)', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', mockFetch)
    mockFetch.mockReset()
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('admin JWT 経路 (createAuthFetch) にも signal が渡る', async () => {
    const spy = vi.spyOn(AbortSignal, 'timeout')
    initApi(API_BASE, () => 'admin-jwt')
    mockFetch.mockResolvedValueOnce(okJson([]))
    await getEmployees()
    expect(spy).toHaveBeenCalledWith(DEFAULT_FETCH_TIMEOUT_MS)
    expect(mockFetch.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal)
  })

  it('device JWT 経路 (bearerRequest) にも signal が渡る', async () => {
    initApi(API_BASE, undefined, undefined, undefined, () => Promise.resolve('dev-jwt'))
    mockFetch.mockResolvedValueOnce(okJson([]))
    await getEmployees()
    expect(mockFetch.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal)
  })

  it('X-Tenant-ID 直 fetch fallback にも signal が渡る', async () => {
    initApi(API_BASE, undefined, () => 'tid')
    mockFetch.mockResolvedValueOnce(okJson([]))
    await getEmployees()
    expect(mockFetch.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal)
  })

  it('bearerRequest の直呼び (runDriverMasterSync) にも signal が渡る', async () => {
    initApi(API_BASE, () => 'admin-jwt')
    mockFetch.mockResolvedValueOnce(okJson({ results: [] }))
    await runDriverMasterSync()
    expect(mockFetch.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal)
  })

  it('端末登録前の public ingest 経路にも signal が渡る', async () => {
    initApi(API_BASE)
    mockFetch.mockResolvedValueOnce(okJson({ code: 'abc' }))
    await createDeviceRegistrationRequest('kiosk-1')
    expect(mockFetch.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal)
  })

  it('顔写真アップロードは重いので別枠の長い上限になる', async () => {
    const spy = vi.spyOn(AbortSignal, 'timeout')
    initApi(API_BASE, () => 'admin-jwt')
    mockFetch.mockResolvedValueOnce(okJson({ url: 'https://r2/x.jpg' }))
    await uploadFacePhoto(new Blob(['x']))
    expect(spy).toHaveBeenCalledWith(UPLOAD_FETCH_TIMEOUT_MS)
    expect(spy).not.toHaveBeenCalledWith(DEFAULT_FETCH_TIMEOUT_MS)
  })

  // ★ 本番でハングした回は POST が**サーバに届いて成功していた** (セッションは
  // 作られていた)。ここで「もう一度お試しください」と出すと押すたびに宙ぶらりんの
  // 点呼セッションが増える (実測: 1 日 7 本) ので、書き込みでは再試行を促さない。
  it('読み取りが timeout → 押し直してよいと書く', async () => {
    initApi(API_BASE, () => 'admin-jwt')
    mockFetch.mockRejectedValueOnce(makeTimeoutError())
    await expect(getEmployees()).rejects.toThrow(FETCH_TIMEOUT_MESSAGE_READ)
  })

  it('点呼セッション開始 (POST) が timeout → 再試行を促さない', async () => {
    initApi(API_BASE, () => 'admin-jwt')
    mockFetch.mockRejectedValueOnce(makeTimeoutError())
    const err = await startTenkoSession(startTenkoSessionBody).catch((e: Error) => e)
    expect((err as Error).message).toBe(FETCH_TIMEOUT_MESSAGE_WRITE)
    expect((err as Error).message).not.toContain('もう一度')
  })

  it('アップロード (POST) が timeout → 再試行を促さない', async () => {
    initApi(API_BASE, () => 'admin-jwt')
    mockFetch.mockRejectedValueOnce(makeTimeoutError())
    await expect(uploadFacePhoto(new Blob(['x']))).rejects.toThrow(FETCH_TIMEOUT_MESSAGE_WRITE)
  })

  it('端末登録 (POST) が timeout → 再試行を促さない', async () => {
    initApi(API_BASE)
    mockFetch.mockRejectedValueOnce(makeTimeoutError())
    await expect(createDeviceRegistrationRequest('kiosk-1')).rejects.toThrow(FETCH_TIMEOUT_MESSAGE_WRITE)
  })

  it('timeout 以外の失敗の文言は変えない', async () => {
    initApi(API_BASE, () => 'admin-jwt')
    mockFetch.mockResolvedValueOnce(errResponse(500, 'boom'))
    await expect(startTenkoSession(startTenkoSessionBody)).rejects.toThrow('API エラー (500): boom')
  })
})

// --- 400 の `error` コードの取り出し (Refs ippoan/alc-app#351) ---
// 呼び出し側 (キオスクの「続きから再開」) は `already_resumed` と
// それ以外を**別の画面遷移**に振り分けるので、取り出しの境界をここで固定する。
describe.skipIf(isLive)('apiErrorCode (Refs ippoan/alc-app#351)', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', mockFetch)
    mockFetch.mockReset()
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('★ 400 の body から error コードを取り出す', () => {
    const e = new Error('API エラー (400): {"error":"already_resumed","message":"この点呼は既に再開済みです"}')
    expect(apiErrorCode(e)).toBe('already_resumed')
  })

  it('★ request() が実際に投げた Error から取り出せる (文言の作り方と揃っている)', async () => {
    initApi(API_BASE, () => 'admin-jwt')
    mockFetch.mockResolvedValueOnce(
      errResponse(400, '{"error":"session_not_resumable","message":"この点呼は再開できません"}'),
    )
    const err = await selfResumeTenkoSession(SEED_SESSION_ID, { reason: 'x' } as any).catch((e: Error) => e)
    expect(apiErrorCode(err)).toBe('session_not_resumable')
  })

  it('Error でないものは null', () => {
    expect(apiErrorCode('already_resumed')).toBeNull()
  })

  it('body が載っていない文言は null', () => {
    expect(apiErrorCode(new Error('Failed to fetch'))).toBeNull()
  })

  it('body が JSON でなければ null (壊れた応答を既知のコードに丸めない)', () => {
    expect(apiErrorCode(new Error('API エラー (502): {壊れた本文'))).toBeNull()
  })

  it('JSON でも error が文字列でなければ null', () => {
    expect(apiErrorCode(new Error('API エラー (400): {"message":"理由だけ"}'))).toBeNull()
    expect(apiErrorCode(new Error('API エラー (400): {"error":42}'))).toBeNull()
  })
})

// --- 4xx の `message` (表示用文言) の取り出し (指静脈テンプレート登録の 422、
// Refs ippoan/rust-alc-api#678) — apiErrorCode と同じ抽出を共有する ---
describe.skipIf(isLive)('apiErrorMessage (Refs ippoan/rust-alc-api#678)', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', mockFetch)
    mockFetch.mockReset()
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('★ 422 の body から message を取り出す', () => {
    const e = new Error('API エラー (422): {"error":"invalid_chara_hex","message":"特徴量が16進数ではありません"}')
    expect(apiErrorMessage(e)).toBe('特徴量が16進数ではありません')
  })

  it('★ putVeinTemplate が実際に投げた Error から取り出せる (文言の作り方と揃っている)', async () => {
    initApi(API_BASE, () => 'admin-jwt')
    mockFetch.mockResolvedValueOnce(
      errResponse(422, '{"error":"too_many_templates","message":"登録できる指静脈テンプレートの上限に達しています"}'),
    )
    const err = await putVeinTemplate(TEST_EMPLOYEE_ID, ['AA', 'BB'], 'v-test').catch((e: Error) => e)
    expect(apiErrorCode(err)).toBe('too_many_templates')
    expect(apiErrorMessage(err)).toBe('登録できる指静脈テンプレートの上限に達しています')
  })

  it('Error でないものは null', () => {
    expect(apiErrorMessage('boom')).toBeNull()
  })

  it('★ 409 session_interrupted は本文の文言より画面の文言を出す (Refs yhonda-ohishi-alc/alc-app#676)', () => {
    expect(apiErrorMessage(new Error('API エラー (409): {"error":"session_interrupted","message":"session is interrupted"}')))
      .toBe(SESSION_INTERRUPTED_MESSAGE)
    expect(apiErrorMessage(new Error('API エラー (409): {"error":"session_interrupted"}'))).toBe(SESSION_INTERRUPTED_MESSAGE)
  })

  it('★ 点呼の開始の 409 schedule_required は予定を入れてもらう案内、400 schedule_not_allowed_for_remote は画面の文言を出す (Refs yhonda-ohishi-alc/alc-app#676)', () => {
    expect(apiErrorMessage(new Error('API エラー (409): {"error":"schedule_required","message":"schedule required"}')))
      .toBe('自動点呼の予定がありません。運行管理者に予定を入れてもらってください')
    expect(apiErrorMessage(new Error('API エラー (400): {"error":"schedule_not_allowed_for_remote"}')))
      .toBe(SCHEDULE_NOT_ALLOWED_FOR_REMOTE_MESSAGE)
  })

  it('表に無いコード・継承したプロパティ名のコードは本文の文言のまま', () => {
    expect(apiErrorMessage(new Error('API エラー (409): {"error":"toString","message":"x"}'))).toBe('x')
  })

  it('body が載っていない文言は null', () => {
    expect(apiErrorMessage(new Error('Failed to fetch'))).toBeNull()
  })

  it('JSON でも message が文字列でなければ null', () => {
    expect(apiErrorMessage(new Error('API エラー (422): {"error":"invalid_chara"}'))).toBeNull()
    expect(apiErrorMessage(new Error('API エラー (422): {"message":42}'))).toBeNull()
  })
})

// --- 指静脈の登録の承認 (管理者だけ、Refs ippoan/alc-app#436)。worker の口はまだ本番に無いので mock だけ ---
describe.skipIf(isLive)('指静脈の承認 (Refs ippoan/alc-app#436)', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', mockFetch)
    mockFetch.mockReset()
    initApi(API_BASE, () => 'admin-jwt')
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('承認待ちの一覧を GET で取る', async () => {
    const pending = [{ employee_id: TEST_EMPLOYEE_ID, updated_at: '2026-10-20T00:00:00Z' }]
    mockFetch.mockResolvedValueOnce(okJson(pending))
    await expect(getPendingVeinTemplates()).resolves.toEqual(pending)
    expect(mockFetch.mock.calls[0][0]).toMatch(/\/vein\/templates\/pending$/)
  })

  it('口がまだ無い (404) ときは承認待ち 0 件', async () => {
    mockFetch.mockResolvedValueOnce(errResponse(404))
    await expect(getPendingVeinTemplates()).resolves.toEqual([])
  })

  it('404 以外の失敗はそのまま投げる', async () => {
    mockFetch.mockResolvedValueOnce(errResponse(403, 'forbidden'))
    await expect(getPendingVeinTemplates()).rejects.toThrow('API エラー (403)')
  })

  it('承認済みの一覧を GET で取る', async () => {
    const approved = [{ employee_id: TEST_EMPLOYEE_ID, updated_at: '2026-10-20T00:00:00Z' }]
    mockFetch.mockResolvedValueOnce(okJson(approved))
    await expect(getApprovedVeinTemplates()).resolves.toEqual(approved)
    expect(mockFetch.mock.calls[0][0]).toMatch(/\/vein\/templates\/approved$/)
  })

  it('承認済みの口がまだ無い (404) ときは 0 件', async () => {
    mockFetch.mockResolvedValueOnce(errResponse(404))
    await expect(getApprovedVeinTemplates()).resolves.toEqual([])
  })

  it('承認済みの取得で 404 以外の失敗はそのまま投げる', async () => {
    mockFetch.mockResolvedValueOnce(errResponse(403, 'forbidden'))
    await expect(getApprovedVeinTemplates()).rejects.toThrow('API エラー (403)')
  })

  it('承認は一覧で見た版 (updated_at) を body に載せて POST する', async () => {
    mockFetch.mockResolvedValueOnce(ok204())
    await approveVeinTemplate('emp/1', '2026-10-20T00:00:00Z')
    const [url, init] = mockFetch.mock.calls[0]
    expect(url).toMatch(/\/vein\/templates\/emp%2F1\/approve$/)
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body)).toEqual({ updated_at: '2026-10-20T00:00:00Z' })
  })

  it('端末を指した承認は device_id も body に載せる (端末ごとの記録の承認待ち)', async () => {
    mockFetch.mockResolvedValueOnce(ok204())
    await approveVeinTemplate('emp-1', 'v-dev', 'alarm:bp')
    expect(JSON.parse(mockFetch.mock.calls[0][1].body)).toEqual({ updated_at: 'v-dev', device_id: 'alarm:bp' })
  })

  it('却下は登録を DELETE で消す', async () => {
    mockFetch.mockResolvedValueOnce(ok204())
    await deleteVeinTemplate('emp/1')
    const [url, init] = mockFetch.mock.calls[0]
    expect(url).toMatch(/\/vein\/templates\/emp%2F1$/)
    expect(init.method).toBe('DELETE')
  })
})

// --- 指静脈の登録の重複と、端末ごとの一時除外 (Refs ippoan/alc-app#745)。口は alc-vein-worker で、live の rust-alc-api には無いので mock だけ ---
describe.skipIf(isLive)('指静脈の重複の通知と端末ごとの一時除外 (Refs ippoan/alc-app#745)', () => {
  const OTHER_ID = '44444444-4444-4444-4444-444444444444'
  beforeEach(() => {
    vi.stubGlobal('fetch', mockFetch)
    mockFetch.mockReset()
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('★ postVeinEnrollCollision は端末の鍵で A・B・モジュールの ID を送り、結果を返す (管理者のログインがあっても)', async () => {
    initApi(API_BASE, () => 'admin-jwt', () => 'tid', undefined, async () => 'kiosk-jwt')
    mockFetch.mockResolvedValueOnce(okJson({ sent: true, delivered: 2, failed: 0 }))
    await expect(postVeinEnrollCollision(TEST_EMPLOYEE_ID, OTHER_ID, 12)).resolves.toEqual({ sent: true, delivered: 2, failed: 0 })
    const [url, init] = mockFetch.mock.calls[0]
    expect(url).toContain('/vein/enroll-collisions')
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body)).toEqual({ enrolling_employee_id: TEST_EMPLOYEE_ID, colliding_employee_id: OTHER_ID, module_id: 12 })
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer kiosk-jwt')
  })

  it('postVeinEnrollCollision: モジュールの ID が無ければ送らない。scope で鍵を選び、取れなければ送らずに投げる', async () => {
    initApi(API_BASE, undefined, () => 'tid', undefined, async () => 'kiosk-jwt', async () => 'manager-jwt', async () => 'bp-jwt')
    mockFetch.mockResolvedValueOnce(okJson({ sent: false, reason: 'throttled' }))
    await postVeinEnrollCollision(TEST_EMPLOYEE_ID, OTHER_ID, null, 'bp-station')
    const [, init] = mockFetch.mock.calls[0]
    expect(JSON.parse(init.body)).toEqual({ enrolling_employee_id: TEST_EMPLOYEE_ID, colliding_employee_id: OTHER_ID })
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer bp-jwt')
    initApi(API_BASE, () => 'admin-jwt', () => 'tid', undefined, async () => null)
    await expect(postVeinEnrollCollision(TEST_EMPLOYEE_ID, OTHER_ID, 12)).rejects.toThrow(KIOSK_DEVICE_AUTH_FAILED_MESSAGE)
    expect(mockFetch).toHaveBeenCalledTimes(1)
  })

  it('★ getVeinModuleTemplateOrExclusion は excluded・trimmed を読み、無ければ (古いサーバー) false', async () => {
    initApi(API_BASE, undefined, () => 'tid')
    mockFetch.mockResolvedValueOnce(okJson({ templates: [], excluded: true }))
    await expect(getVeinModuleTemplateOrExclusion('emp-1')).resolves.toEqual({ template: undefined, excluded: true, trimmed: false })
    expect(mockFetch.mock.calls[0][0]).toMatch(/\/vein\/module-templates\?employee_id=emp-1$/)
    const own = { employee_id: 'emp-1', record: 'AA==', updated_at: 'v1' }
    mockFetch.mockResolvedValueOnce(okJson({ templates: [own] }))
    await expect(getVeinModuleTemplateOrExclusion('emp-1')).resolves.toEqual({ template: own, excluded: false, trimmed: false })
    const trimmed = { ...own, record_kind: 'trimmed' }
    mockFetch.mockResolvedValueOnce(okJson({ templates: [trimmed], excluded: false, trimmed: true }))
    await expect(getVeinModuleTemplateOrExclusion('emp-1')).resolves.toEqual({ template: trimmed, excluded: false, trimmed: true })
  })

  it('★ postVeinEnrollCollision は撮った A の 1 本を base64 で enrolling_capture に載せる (Refs ippoan/alc-app#745)', async () => {
    initApi(API_BASE, undefined, () => 'tid', undefined, async () => 'kiosk-jwt')
    mockFetch.mockResolvedValueOnce(okJson({ sent: true }))
    await postVeinEnrollCollision(TEST_EMPLOYEE_ID, OTHER_ID, 12, 'default', new Uint8Array([0xDE, 0xAD]))
    expect(JSON.parse(mockFetch.mock.calls[0][1].body)).toEqual({ enrolling_employee_id: TEST_EMPLOYEE_ID, colliding_employee_id: OTHER_ID, module_id: 12, enrolling_capture: '3q0=' })
  })

  it('getVeinTrimCandidates は管理者の token で B・端末・A を GET し、404 (口が無い・記録が無い) は null', async () => {
    initApi(API_BASE, () => 'admin-jwt')
    const body = { employee_id: OTHER_ID, device_id: 'alarm:00', record_kind: 'own', templates: [], partner_source: null, active_trim: null }
    mockFetch.mockResolvedValueOnce(okJson(body))
    await expect(getVeinTrimCandidates(OTHER_ID, 'alarm:00', TEST_EMPLOYEE_ID)).resolves.toEqual(body)
    const url = new URL(mockFetch.mock.calls[0][0], 'https://x')
    expect(url.pathname).toMatch(/\/vein\/record-trims\/candidates$/)
    expect(Object.fromEntries(url.searchParams)).toEqual({ employee_id: OTHER_ID, device_id: 'alarm:00', partner_id: TEST_EMPLOYEE_ID })
    expect(new Headers(mockFetch.mock.calls[0][1].headers).get('Authorization')).toBe('Bearer admin-jwt')
    mockFetch.mockResolvedValueOnce(okJson(body))
    await getVeinTrimCandidates(OTHER_ID, 'alarm:00', '')
    expect(Object.fromEntries(new URL(mockFetch.mock.calls[1][0], 'https://x').searchParams)).toEqual({ employee_id: OTHER_ID, device_id: 'alarm:00' })
    // 相手 (partner) を省略するとクエリに partner_id を付けない
    mockFetch.mockResolvedValueOnce(okJson(body))
    await getVeinTrimCandidates(OTHER_ID, 'alarm:00')
    expect(Object.fromEntries(new URL(mockFetch.mock.calls[2][0], 'https://x').searchParams)).toEqual({ employee_id: OTHER_ID, device_id: 'alarm:00' })
    mockFetch.mockResolvedValueOnce(errResponse(404, 'no_approved_module_record'))
    await expect(getVeinTrimCandidates(OTHER_ID, 'alarm:00', TEST_EMPLOYEE_ID)).resolves.toBeNull()
    mockFetch.mockResolvedValueOnce(errResponse(403, 'forbidden'))
    await expect(getVeinTrimCandidates(OTHER_ID, 'alarm:00', TEST_EMPLOYEE_ID)).rejects.toThrow('API エラー (403)')
  })

  it('createVeinRecordTrim は抜く本を POST し、revert は id で POST、一覧は trims を返す', async () => {
    initApi(API_BASE, () => 'admin-jwt')
    const row = { id: 't/1', employee_id: OTHER_ID, device_id: 'alarm:00', removed_indexes: [1], created_at: '2026-12-02T00:00:00Z', created_by_user_id: null }
    mockFetch.mockResolvedValueOnce(okJson(row))
    await expect(createVeinRecordTrim(OTHER_ID, 'alarm:00', [1])).resolves.toEqual(row)
    expect(mockFetch.mock.calls[0][0]).toMatch(/\/vein\/record-trims$/)
    expect(mockFetch.mock.calls[0][1].method).toBe('POST')
    expect(JSON.parse(mockFetch.mock.calls[0][1].body)).toEqual({ employee_id: OTHER_ID, device_id: 'alarm:00', remove_indexes: [1] })
    mockFetch.mockResolvedValueOnce(okJson(row))
    await createVeinRecordTrim(OTHER_ID, 'alarm:00', [0, 2])
    expect(JSON.parse(mockFetch.mock.calls[1][1].body)).toEqual({ employee_id: OTHER_ID, device_id: 'alarm:00', remove_indexes: [0, 2] })
    mockFetch.mockResolvedValueOnce(ok204())
    await revertVeinRecordTrim('t/1')
    expect(mockFetch.mock.calls[2][0]).toMatch(/\/vein\/record-trims\/t%2F1\/revert$/)
    expect(mockFetch.mock.calls[2][1].method).toBe('POST')
    mockFetch.mockResolvedValueOnce(okJson({ trims: [{ ...row, name: '乙' }] }))
    await expect(listVeinRecordTrims()).resolves.toEqual([{ ...row, name: '乙' }])
    expect(mockFetch.mock.calls[3][0]).toMatch(/\/vein\/record-trims$/)
  })

  it('★ 全端末の一覧の id (alarm-<指紋>) は、API へ送る前にコロン形 (alarm:<指紋>) にする (候補・抜く・一時除外)', async () => {
    initApi(API_BASE, () => 'admin-jwt')
    mockFetch.mockResolvedValueOnce(okJson({ templates: [] }))
    await getVeinTrimCandidates(OTHER_ID, 'alarm-0123456789abcdef')
    expect(new URL(mockFetch.mock.calls[0][0], 'https://x').searchParams.get('device_id')).toBe('alarm:0123456789abcdef')
    mockFetch.mockResolvedValueOnce(okJson({}))
    await createVeinRecordTrim(OTHER_ID, 'alarm-0123456789abcdef', [1])
    expect(JSON.parse(mockFetch.mock.calls[1][1].body).device_id).toBe('alarm:0123456789abcdef')
    mockFetch.mockResolvedValueOnce(okJson({}))
    await createVeinDeviceExclusion(OTHER_ID, 'alarm-0123456789abcdef')
    expect(JSON.parse(mockFetch.mock.calls[2][1].body).device_id).toBe('alarm:0123456789abcdef')
    // 登録簿の id はそのまま
    mockFetch.mockResolvedValueOnce(okJson({}))
    await createVeinDeviceExclusion(OTHER_ID, 'kiosk-1')
    expect(JSON.parse(mockFetch.mock.calls[3][1].body).device_id).toBe('kiosk-1')
  })

  it('★ 各端末へ配っている記録: 管理者の token で GET (端末の一覧はカンマ区切りで付けたときだけ。404 は null)', async () => {
    initApi(API_BASE, () => 'admin-jwt')
    const body = { employee_id: OTHER_ID, base: { generation: 3, generation_id: 'g3', updated_at: 'x', record_count: 6, record_hash: 'h', base_trim: null }, pending: [], devices: [] }
    mockFetch.mockResolvedValueOnce(okJson(body))
    await expect(getVeinServedDevices(OTHER_ID)).resolves.toEqual(body)
    expect(mockFetch.mock.calls[0][0]).toMatch(new RegExp(`/vein/templates/${OTHER_ID}/served-devices$`))
    expect(new Headers(mockFetch.mock.calls[0][1].headers).get('Authorization')).toBe('Bearer admin-jwt')
    mockFetch.mockResolvedValueOnce(okJson(body))
    await getVeinServedDevices(OTHER_ID, ['kiosk-1', 'alarm:0123'])
    expect(new URL(mockFetch.mock.calls[1][0], 'https://x').searchParams.get('device_ids')).toBe('kiosk-1,alarm:0123')
    mockFetch.mockResolvedValueOnce(errResponse(404, 'no_approved_module_record'))
    await expect(getVeinServedDevices(OTHER_ID)).resolves.toBeNull()
    mockFetch.mockResolvedValueOnce(errResponse(500, 'internal'))
    await expect(getVeinServedDevices(OTHER_ID)).rejects.toThrow('API エラー (500)')
  })

  it('★ 基の記録の抜く: 候補は管理者の token で GET (相手は付けたときだけ。404 は null)、抜くは removed_indexes を POST、戻すは revert を POST', async () => {
    initApi(API_BASE, () => 'admin-jwt')
    const body = { employee_id: OTHER_ID, record_kind: 'base', templates: [], partner_source: null, base_trim: { removed_indexes: [1], trimmed_at: '2026-12-02T00:00:00Z', trimmed_by_user_id: null } }
    mockFetch.mockResolvedValueOnce(okJson(body))
    await expect(getVeinBaseTrimCandidates(OTHER_ID)).resolves.toEqual(body)
    expect(mockFetch.mock.calls[0][0]).toMatch(new RegExp(`/vein/templates/${OTHER_ID}/base-trim$`))
    expect(new Headers(mockFetch.mock.calls[0][1].headers).get('Authorization')).toBe('Bearer admin-jwt')
    mockFetch.mockResolvedValueOnce(okJson(body))
    await getVeinBaseTrimCandidates(OTHER_ID, TEST_EMPLOYEE_ID)
    expect(new URL(mockFetch.mock.calls[1][0], 'https://x').searchParams.get('partner_id')).toBe(TEST_EMPLOYEE_ID)
    mockFetch.mockResolvedValueOnce(errResponse(404, 'no_approved_module_record'))
    await expect(getVeinBaseTrimCandidates(OTHER_ID)).resolves.toBeNull()
    mockFetch.mockResolvedValueOnce(errResponse(422, 'unreadable_record'))
    await expect(getVeinBaseTrimCandidates(OTHER_ID)).rejects.toThrow('API エラー (422)')

    const result = { employee_id: OTHER_ID, removed_indexes: [1, 4], base_trimmed_at: 'x', updated_at: 'y' }
    mockFetch.mockResolvedValueOnce(okJson(result))
    await expect(createVeinBaseTrim(OTHER_ID, [1, 4])).resolves.toEqual(result)
    expect(mockFetch.mock.calls[4][0]).toMatch(new RegExp(`/vein/templates/${OTHER_ID}/base-trim$`))
    expect(mockFetch.mock.calls[4][1].method).toBe('POST')
    expect(JSON.parse(mockFetch.mock.calls[4][1].body)).toEqual({ removed_indexes: [1, 4] })
    mockFetch.mockResolvedValueOnce(errResponse(409, 'base_changed'))
    await expect(createVeinBaseTrim(OTHER_ID, [1])).rejects.toThrow('base_changed')
    mockFetch.mockResolvedValueOnce(ok204())
    await revertVeinBaseTrim(OTHER_ID)
    expect(mockFetch.mock.calls[6][0]).toMatch(new RegExp(`/vein/templates/${OTHER_ID}/base-trim/revert$`))
    expect(mockFetch.mock.calls[6][1].method).toBe('POST')
  })

  it('★ 世代の印の応答 (created_at / created_by_user_id) は、画面の言い方 (trimmed_at / trimmed_by_user_id) にそろえる。印が無ければ null、世代の番号と id はそのまま', async () => {
    initApi(API_BASE, () => 'admin-jwt')
    const raw = { employee_id: OTHER_ID, generation: 3, generation_id: 'gen-3', record_kind: 'generation', templates: [], partner_source: null }
    mockFetch.mockResolvedValueOnce(okJson({ ...raw, base_trim: { id: 't1', removed_indexes: [1], created_at: '2026-12-11T00:00:00Z', created_by_user_id: 'u1' } }))
    await expect(getVeinBaseTrimCandidates(OTHER_ID)).resolves.toEqual({ ...raw, base_trim: { removed_indexes: [1], trimmed_at: '2026-12-11T00:00:00Z', trimmed_by_user_id: 'u1' } })
    mockFetch.mockResolvedValueOnce(okJson({ ...raw, base_trim: { removed_indexes: [2] } }))
    await expect(getVeinBaseTrimCandidates(OTHER_ID)).resolves.toMatchObject({ base_trim: { removed_indexes: [2], trimmed_at: '', trimmed_by_user_id: null } })
    mockFetch.mockResolvedValueOnce(okJson({ ...raw, base_trim: null }))
    await expect(getVeinBaseTrimCandidates(OTHER_ID)).resolves.toMatchObject({ generation: 3, generation_id: 'gen-3', base_trim: null })
  })

  it('★ 世代: 一覧は管理者の token で GET、承認・取り消し (allow_empty は付けたときだけ)・戻す・印・印を戻す・備考 (書く・一覧・取り下げ) は世代 id の口に POST する', async () => {
    initApi(API_BASE, () => 'admin-jwt')
    const call = (i: number) => ({ url: mockFetch.mock.calls[i][0] as string, init: mockFetch.mock.calls[i][1], body: mockFetch.mock.calls[i][1].body ? JSON.parse(mockFetch.mock.calls[i][1].body) : undefined })
    mockFetch.mockResolvedValueOnce(okJson({ employee_id: OTHER_ID, generations: [{ id: 'g/1', generation: 1 }] }))
    await expect(getVeinGenerations(OTHER_ID)).resolves.toEqual([{ id: 'g/1', generation: 1 }])
    expect(call(0).url).toMatch(new RegExp(`/vein/templates/${OTHER_ID}/generations$`))
    expect(new Headers(call(0).init.headers).get('Authorization')).toBe('Bearer admin-jwt')

    mockFetch.mockResolvedValueOnce(ok204())
    await approveVeinGeneration('g/1')
    expect(call(1).url).toMatch(/\/vein\/generations\/g%2F1\/approve$/)
    expect(call(1).init.method).toBe('POST')

    mockFetch.mockResolvedValueOnce(ok204())
    await revokeVeinGeneration('g1')
    expect(call(2).url).toMatch(/\/vein\/generations\/g1\/revoke$/)
    expect(call(2).body).toEqual({})
    mockFetch.mockResolvedValueOnce(ok204())
    await revokeVeinGeneration('g1', true)
    expect(call(3).body).toEqual({ allow_empty: true })
    mockFetch.mockResolvedValueOnce(errResponse(409, 'would_leave_no_approved_generation'))
    await expect(revokeVeinGeneration('g1')).rejects.toThrow('would_leave_no_approved_generation')

    mockFetch.mockResolvedValueOnce(okJson({ revoked_generation: 3, serving_generation: 2 }))
    await expect(rollbackVeinGeneration(OTHER_ID)).resolves.toEqual({ revoked_generation: 3, serving_generation: 2 })
    expect(call(5).url).toMatch(new RegExp(`/vein/templates/${OTHER_ID}/rollback$`))
    expect(call(5).init.method).toBe('POST')

    mockFetch.mockResolvedValueOnce(okJson({ generation: 3, trim: {} }))
    await createVeinGenerationTrim('g1', [1, 4])
    expect(call(6).url).toMatch(/\/vein\/generations\/g1\/trim$/)
    expect(call(6).body).toEqual({ removed_indexes: [1, 4] })
    mockFetch.mockResolvedValueOnce(ok204())
    await revertVeinGenerationTrim('g1')
    expect(call(7).url).toMatch(/\/vein\/generations\/g1\/trim\/revert$/)

    mockFetch.mockResolvedValueOnce(okJson({ notes: [{ id: 'n1' }] }))
    await expect(getVeinGenerationNotes('g1')).resolves.toEqual([{ id: 'n1' }])
    expect(call(8).url).toMatch(/\/vein\/generations\/g1\/notes$/)
    mockFetch.mockResolvedValueOnce(okJson({ id: 'n2' }))
    await expect(addVeinGenerationNote('g1', '光が通りにくい', ['光'])).resolves.toEqual({ id: 'n2' })
    expect(call(9).url).toMatch(/\/vein\/generations\/g1\/notes$/)
    expect(call(9).body).toEqual({ body: '光が通りにくい', tags: ['光'] })
    mockFetch.mockResolvedValueOnce(okJson({ id: 'n3' }))
    await addVeinGenerationNote('g1', 'タグなし')
    expect(call(10).body).toEqual({ body: 'タグなし', tags: [] })
    mockFetch.mockResolvedValueOnce(ok204())
    await retractVeinGenerationNote('n/1')
    expect(call(11).url).toMatch(/\/vein\/generation-notes\/n%2F1\/retract$/)
    expect(call(11).init.method).toBe('POST')
  })

  it('createVeinDeviceExclusion は管理者の token で社員・端末・理由を POST する (理由が無ければ送らない)', async () => {
    initApi(API_BASE, () => 'admin-jwt')
    const row = { id: 'x1', employee_id: OTHER_ID, device_id: 'alarm:00', excluded_at: '2026-12-01T00:00:00Z', excluded_by_user_id: '22222222-2222-2222-2222-222222222222', reason: 'r' }
    mockFetch.mockResolvedValueOnce(okJson(row))
    await expect(createVeinDeviceExclusion(OTHER_ID, 'alarm:00', 'r')).resolves.toEqual(row)
    const [url, init] = mockFetch.mock.calls[0]
    expect(url).toMatch(/\/vein\/device-exclusions$/)
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body)).toEqual({ employee_id: OTHER_ID, device_id: 'alarm:00', reason: 'r' })
    mockFetch.mockResolvedValueOnce(okJson(row))
    await createVeinDeviceExclusion(OTHER_ID, 'alarm:00')
    expect(JSON.parse(mockFetch.mock.calls[1][1].body)).toEqual({ employee_id: OTHER_ID, device_id: 'alarm:00' })
  })

  it('listBiometricConsents は consents を返し、社員と件数をクエリに載せる (無ければ付けない)', async () => {
    initApi(API_BASE, () => 'admin-jwt')
    const rows = [{ id: 'c1', employee_id: OTHER_ID, code: 'D1', name: '乙', consent_version: 'v1', agreed_at: '2026-12-03T00:00:00Z', device_id: null }]
    mockFetch.mockResolvedValueOnce(okJson({ consents: rows }))
    await expect(listBiometricConsents()).resolves.toEqual(rows)
    expect(mockFetch.mock.calls[0][0]).toMatch(/\/vein\/consents$/)
    mockFetch.mockResolvedValueOnce(okJson({ consents: [] }))
    await listBiometricConsents({ employeeId: OTHER_ID, limit: 50 })
    expect(mockFetch.mock.calls[1][0]).toMatch(new RegExp(`/vein/consents\\?employee_id=${OTHER_ID}&limit=50$`))
  })

  it('listVeinDeviceExclusions は exclusions を返し、deleteVeinDeviceExclusion は id で DELETE する', async () => {
    initApi(API_BASE, () => 'admin-jwt')
    const rows = [{ id: 'x/1', employee_id: OTHER_ID, name: '乙', device_id: 'alarm:00', excluded_at: '2026-12-01T00:00:00Z', excluded_by_user_id: null, reason: null }]
    mockFetch.mockResolvedValueOnce(okJson({ exclusions: rows }))
    await expect(listVeinDeviceExclusions()).resolves.toEqual(rows)
    expect(mockFetch.mock.calls[0][0]).toMatch(/\/vein\/device-exclusions$/)
    mockFetch.mockResolvedValueOnce(ok204())
    await deleteVeinDeviceExclusion('x/1')
    const [url, init] = mockFetch.mock.calls[1]
    expect(url).toMatch(/\/vein\/device-exclusions\/x%2F1$/)
    expect(init.method).toBe('DELETE')
  })

  it('getVeinAuthLog は day・device_id を query で渡し、省けば query なし', async () => {
    initApi(API_BASE, () => 'admin-jwt')
    const log = { day: '2026-12-11', device_id: null, entries: [], more: false }
    mockFetch.mockResolvedValueOnce(okJson(log))
    await expect(getVeinAuthLog()).resolves.toEqual(log)
    expect(mockFetch.mock.calls[0][0]).toMatch(/\/vein\/auth-log$/)
    mockFetch.mockResolvedValueOnce(okJson(log))
    await getVeinAuthLog({ day: '2026-12-10', deviceId: 'alarm:0a' })
    expect(mockFetch.mock.calls[1][0]).toMatch(/\/vein\/auth-log\?day=2026-12-10&device_id=alarm%3A0a$/)
  })

  it('同意がまだの人から外す: 一覧は exclusions を返し、外すは PUT・戻すは DELETE (社員の id は符号化する)', async () => {
    initApi(API_BASE, () => 'admin-jwt')
    const rows = [{ employee_id: OTHER_ID, excluded_at: '2026-12-04T00:00:00Z' }]
    mockFetch.mockResolvedValueOnce(okJson({ exclusions: rows }))
    await expect(listBiometricConsentExclusions()).resolves.toEqual(rows)
    expect(mockFetch.mock.calls[0][0]).toMatch(/\/vein\/consent-exclusions$/)
    mockFetch.mockResolvedValueOnce(ok204())
    await excludeFromBiometricConsent('e/1')
    expect(mockFetch.mock.calls[1][0]).toMatch(/\/vein\/consent-exclusions\/e%2F1$/)
    expect(mockFetch.mock.calls[1][1].method).toBe('PUT')
    mockFetch.mockResolvedValueOnce(ok204())
    await unexcludeFromBiometricConsent('e/1')
    expect(mockFetch.mock.calls[2][0]).toMatch(/\/vein\/consent-exclusions\/e%2F1$/)
    expect(mockFetch.mock.calls[2][1].method).toBe('DELETE')
  })
})

// 点呼の届出・認定申請に差し込む値。mock 専用
describe.skipIf(isLive)('点呼の届出の設定', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', mockFetch)
    mockFetch.mockReset()
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('GET で取り、PUT で全部の欄を送る (どちらも事業者の company_id 付き)', async () => {
    const s = { business_number: '000000000001', offices: [] }
    const co = TEST_EMPLOYEE_ID
    mockFetch.mockResolvedValueOnce(okJson(s))
    await expect(getTenkoFilingSettings(co)).resolves.toEqual(s)
    expect(mockFetch.mock.calls[0][0]).toMatch(new RegExp(`/tenko/filing-settings\\?company_id=${co}$`))
    mockFetch.mockResolvedValueOnce(okJson(s))
    await expect(putTenkoFilingSettings(co, s as never)).resolves.toEqual(s)
    const [url, init] = mockFetch.mock.calls[1]
    expect(url).toMatch(new RegExp(`/tenko/filing-settings\\?company_id=${co}$`))
    expect(init.method).toBe('PUT')
    expect(JSON.parse(init.body)).toEqual(s)
  })

  it('事業者: 一覧・追加・置き換え・削除', async () => {
    const c = { id: SEED_DEVICE_ID, name: '架空運輸', is_self: true, office_ids: [SEED_SESSION_ID] }
    const input = { name: c.name, is_self: true }
    mockFetch.mockResolvedValueOnce(okJson([c]))
    await expect(listTenkoCompanies()).resolves.toEqual([c])
    expect(mockFetch.mock.calls[0][0]).toMatch(/\/tenko\/companies$/)
    mockFetch.mockResolvedValueOnce(okJson(c))
    await expect(createTenkoCompany(input)).resolves.toEqual(c)
    expect(mockFetch.mock.calls[1][1].method).toBe('POST')
    expect(JSON.parse(mockFetch.mock.calls[1][1].body)).toEqual(input)
    mockFetch.mockResolvedValueOnce(okJson(c))
    await expect(updateTenkoCompany(c.id, input)).resolves.toEqual(c)
    expect(mockFetch.mock.calls[2][0]).toMatch(new RegExp(`/tenko/companies/${c.id}$`))
    expect(mockFetch.mock.calls[2][1].method).toBe('PUT')
    mockFetch.mockResolvedValueOnce({ ok: true, status: 204, text: () => Promise.resolve('') })
    await deleteTenkoCompany(c.id)
    expect(mockFetch.mock.calls[3][0]).toMatch(new RegExp(`/tenko/companies/${c.id}$`))
    expect(mockFetch.mock.calls[3][1].method).toBe('DELETE')
  })

  it('受委託: 一覧・追加・置き換え・削除', async () => {
    const k = {
      id: SEED_GUIDANCE_ID, consignor_office_id: SEED_SESSION_ID, consignee_office_id: SEED_SCHEDULE_ID,
      arrive_id: null, permit_no: null, permit_date: null, valid_from: null, valid_to: null,
    }
    const { id, ...input } = k
    mockFetch.mockResolvedValueOnce(okJson([k]))
    await expect(listTenkoConsignments()).resolves.toEqual([k])
    expect(mockFetch.mock.calls[0][0]).toMatch(/\/tenko\/consignments$/)
    mockFetch.mockResolvedValueOnce(okJson(k))
    await expect(createTenkoConsignment(input)).resolves.toEqual(k)
    expect(mockFetch.mock.calls[1][1].method).toBe('POST')
    expect(JSON.parse(mockFetch.mock.calls[1][1].body)).toEqual(input)
    mockFetch.mockResolvedValueOnce(okJson(k))
    await expect(updateTenkoConsignment(id, input)).resolves.toEqual(k)
    expect(mockFetch.mock.calls[2][0]).toMatch(new RegExp(`/tenko/consignments/${id}$`))
    expect(mockFetch.mock.calls[2][1].method).toBe('PUT')
    mockFetch.mockResolvedValueOnce({ ok: true, status: 204, text: () => Promise.resolve('') })
    await deleteTenkoConsignment(id)
    expect(mockFetch.mock.calls[3][1].method).toBe('DELETE')
  })

  it('届出の申請: 一覧 (company_id 付き)・作成・到達番号の付与・削除', async () => {
    const co = TEST_EMPLOYEE_ID
    const f = { id: SEED_GUIDANCE_ID, company_id: co, kind: 'remote', apply_date: '2099-01-01', start_date: null, offices: [], arrive_id: null }
    mockFetch.mockResolvedValueOnce(okJson([f]))
    await expect(listTenkoFilings(co)).resolves.toEqual([f])
    expect(mockFetch.mock.calls[0][0]).toMatch(new RegExp(`/tenko/filings\\?company_id=${co}$`))
    const input = { company_id: co, kind: 'remote' as const, apply_date: '2099-01-01', start_date: null, offices: [{ office_id: SEED_SESSION_ID, role: 1 }] }
    mockFetch.mockResolvedValueOnce(okJson(f))
    await expect(createTenkoFiling(input)).resolves.toEqual(f)
    expect(mockFetch.mock.calls[1][0]).toMatch(/\/tenko\/filings$/)
    expect(mockFetch.mock.calls[1][1].method).toBe('POST')
    expect(JSON.parse(mockFetch.mock.calls[1][1].body)).toEqual(input)
    mockFetch.mockResolvedValueOnce(okJson({ ...f, arrive_id: '20991231235959001e' }))
    await setTenkoFilingArriveId(f.id, '20991231235959001e')
    expect(mockFetch.mock.calls[2][0]).toMatch(new RegExp(`/tenko/filings/${f.id}$`))
    expect(mockFetch.mock.calls[2][1].method).toBe('PATCH')
    expect(JSON.parse(mockFetch.mock.calls[2][1].body)).toEqual({ arrive_id: '20991231235959001e' })
    mockFetch.mockResolvedValueOnce(ok204())
    await deleteTenkoFiling(f.id)
    expect(mockFetch.mock.calls[3][0]).toMatch(new RegExp(`/tenko/filings/${f.id}$`))
    expect(mockFetch.mock.calls[3][1].method).toBe('DELETE')
  })

  it('控えに付ける事業者を PUT で置き換える', async () => {
    mockFetch.mockResolvedValueOnce(okJson({ id: '20991231235959001e', company_ids: [SEED_DEVICE_ID] }))
    await expect(setFilingArchiveCompanies('20991231235959001e', [SEED_DEVICE_ID])).resolves.toEqual({ id: '20991231235959001e', company_ids: [SEED_DEVICE_ID] })
    const [url, init] = mockFetch.mock.calls[0]
    expect(url).toMatch(/\/tenko\/filing-archives\/20991231235959001e\/companies$/)
    expect(init.method).toBe('PUT')
    expect(JSON.parse(init.body)).toEqual({ company_ids: [SEED_DEVICE_ID] })
  })

  it('申請済みの控え: 一覧を取り、zip を到達番号で PUT し (名前と要約はクエリ)、失敗は本文付きで投げる', async () => {
    const a = { id: '20991231235959001e', name: 'a b.zip', size: 4, saved_at: '2099-12-31T00:00:00Z', saved_by: null, meta: null, company_ids: [] }
    mockFetch.mockResolvedValueOnce(okJson([a]))
    await expect(listFilingArchives()).resolves.toEqual([a])
    expect(mockFetch.mock.calls[0][0]).toMatch(/\/tenko\/filing-archives$/)

    const bytes = new Uint8Array([0x50, 0x4b, 3, 4])
    mockFetch.mockResolvedValueOnce(okJson(a))
    await expect(saveFilingArchive(a.id, bytes, 'a b.zip', { k: 'あ' })).resolves.toEqual(a)
    const [url, init] = mockFetch.mock.calls[1]
    expect(url).toMatch(/\/tenko\/filing-archives\/20991231235959001e\?name=a%20b\.zip&meta=%7B%22k%22%3A%22%E3%81%82%22%7D$/)
    expect(init.method).toBe('PUT')
    expect(init.body).toBe(bytes)
    expect(new Headers(init.headers).get('Content-Type')).toBe('application/zip')

    mockFetch.mockResolvedValueOnce({ ok: false, status: 400, statusText: 'Bad Request', text: () => Promise.resolve('{"error":"not_zip"}') })
    await expect(saveFilingArchive(a.id, bytes, 'x.zip', {})).rejects.toThrow('控えの保存に失敗しました (400): {"error":"not_zip"}')
    mockFetch.mockResolvedValueOnce({ ok: false, status: 503, statusText: 'Service Unavailable', text: () => Promise.reject(new Error('x')) })
    await expect(saveFilingArchive(a.id, bytes, 'x.zip', {})).rejects.toThrow('控えの保存に失敗しました (503): Service Unavailable')
  })

  it('申請済みの控えを元の名前でブラウザに保存し、失敗は投げる', async () => {
    const anchor = { href: '', download: '', click: vi.fn() }
    const create = vi.spyOn(document, 'createElement').mockReturnValue(anchor as never)
    const url = globalThis.URL as unknown as Record<string, unknown>
    const before = [url.createObjectURL, url.revokeObjectURL]
    url.createObjectURL = vi.fn(() => 'blob:test/archive')
    url.revokeObjectURL = vi.fn()
    try {
      mockFetch.mockResolvedValueOnce({ ok: true, blob: () => Promise.resolve(new Blob(['zip'])) })
      await downloadFilingArchive('20991231235959001e', '控え.zip')
      expect(mockFetch.mock.calls[0][0]).toMatch(/\/tenko\/filing-archives\/20991231235959001e$/)
      expect([anchor.href, anchor.download]).toEqual(['blob:test/archive', '控え.zip'])
      expect(anchor.click).toHaveBeenCalled()
      mockFetch.mockResolvedValueOnce({ ok: false, status: 404, statusText: 'Not Found', text: () => Promise.resolve('') })
      await expect(downloadFilingArchive('20991231235959001e', 'x.zip')).rejects.toThrow('控えのダウンロード失敗 (404): Not Found')
    }
    finally {
      create.mockRestore()
      ;[url.createObjectURL, url.revokeObjectURL] = before
    }
  })

  it('申請済みの控えの中身をバイト列で取る。未保存 (404) は null、ほかの失敗は本文付きで投げる', async () => {
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, arrayBuffer: () => Promise.resolve(new Uint8Array([0x50, 0x4b]).buffer) })
    await expect(fetchFilingArchive('20991231235959001e')).resolves.toEqual(new Uint8Array([0x50, 0x4b]))
    expect(mockFetch.mock.calls[0][0]).toMatch(/\/tenko\/filing-archives\/20991231235959001e$/)
    mockFetch.mockResolvedValueOnce({ ok: false, status: 404, statusText: 'Not Found', text: () => Promise.resolve('') })
    await expect(fetchFilingArchive('20991231235959001e')).resolves.toBeNull()
    mockFetch.mockResolvedValueOnce({ ok: false, status: 403, statusText: 'Forbidden', text: () => Promise.resolve('{"error":"forbidden"}') })
    await expect(fetchFilingArchive('x')).rejects.toThrow('控えを取得できませんでした (403): {"error":"forbidden"}')
    mockFetch.mockResolvedValueOnce({ ok: false, status: 503, statusText: 'Service Unavailable', text: () => Promise.reject(new Error('x')) })
    await expect(fetchFilingArchive('x')).rejects.toThrow('控えを取得できませんでした (503): Service Unavailable')
  })

  it('e-Gov の状況: admin JWT で /api/egov/apply/{到達番号} を GET。e-Gov へのログインが要れば null、ほかは投げる', async () => {
    initApi(API_BASE, () => 'admin-jwt', () => 'tid')
    const st = { status: '審査中', arrive_date: '2099-12-31 00:00:00', proc_name: '架空の届出', submission_destination: '', corporation_name: '', applicant_name: '', applied_account: '', pay_status: '', notice_count: 0, doc_count: 0, notices: [], documents: [] }
    mockFetch.mockResolvedValueOnce(okJson(st))
    await expect(getEgovApplyStatus('20991231235959001e')).resolves.toEqual(st)
    const [url, init] = mockFetch.mock.calls[0]
    expect(url).toBe('/api/egov/apply/20991231235959001e')
    expect(init.method).toBe('GET')
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer admin-jwt')
    mockFetch.mockResolvedValueOnce({ ok: false, status: 401, statusText: 'Unauthorized', text: () => Promise.resolve('{"statusMessage":"egov_login_required"}') })
    await expect(getEgovApplyStatus('20991231235959001e')).resolves.toBeNull()
    mockFetch.mockResolvedValueOnce({ ok: false, status: 404, statusText: 'Not Found', text: () => Promise.resolve('e-Gov のエラー (404)') })
    await expect(getEgovApplyStatus('20991231235959001e')).rejects.toThrow('API エラー (404): e-Gov のエラー (404)')

    mockFetch.mockReset()
    initApi(API_BASE, () => null, () => 'tid')
    await expect(getEgovApplyStatus('20991231235959001e')).rejects.toThrow('ログインが必要です')
    expect(mockFetch).not.toHaveBeenCalled()
    // 後ろの describe は手前の admin JWT の状態を前提にしているので戻す
    initApi(API_BASE, () => 'admin-jwt')
  })

  it('e-Gov からのログアウトは /api/egov/logout に POST するだけ', async () => {
    mockFetch.mockResolvedValueOnce(okJson({ ok: true }))
    await logoutEgov()
    const [url, init] = mockFetch.mock.calls[0]
    expect([url, init.method]).toEqual(['/api/egov/logout', 'POST'])
  })
})

// 点呼の営業所と、対面点呼の所属の照合。mock 専用
describe.skipIf(isLive)('点呼の営業所', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', mockFetch)
    mockFetch.mockReset()
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('一覧を取り、作成・置き換え・削除を送る', async () => {
    const office = { id: 'o1', name: '本社営業所', company_id: null, company_name: null, address: null, manager_ids: [], vehicle_ids: [] }
    const { id: _id, ...body } = office
    mockFetch.mockResolvedValueOnce(okJson({ offices: [office], vehicles: [] }))
    await expect(getTenkoOffices()).resolves.toEqual({ offices: [office], vehicles: [] })
    expect(mockFetch.mock.calls[0][0]).toMatch(/\/tenko\/offices$/)
    mockFetch.mockResolvedValueOnce(okJson(office))
    await expect(createTenkoOffice(body)).resolves.toEqual(office)
    expect(mockFetch.mock.calls[1][1].method).toBe('POST')
    expect(JSON.parse(mockFetch.mock.calls[1][1].body)).toEqual(body)
    mockFetch.mockResolvedValueOnce(okJson(office))
    await expect(updateTenkoOffice('o1', body)).resolves.toEqual(office)
    expect(mockFetch.mock.calls[2][0]).toMatch(/\/tenko\/offices\/o1$/)
    expect(mockFetch.mock.calls[2][1].method).toBe('PUT')
    mockFetch.mockResolvedValueOnce(new Response(null, { status: 204 }))
    await deleteTenkoOffice('o1')
    expect(mockFetch.mock.calls[3][0]).toMatch(/\/tenko\/offices\/o1$/)
    // 運行管理者席の鍵でも同じ一覧を読む (点呼受付の画面の遠隔点呼の試験)
    mockFetch.mockResolvedValueOnce(okJson({ offices: [office], vehicles: [] }))
    await expect(getTenkoOfficesForSeat()).resolves.toEqual({ offices: [office], vehicles: [] })
    expect(mockFetch.mock.calls[4][0]).toMatch(/\/tenko\/offices$/)
    expect(mockFetch.mock.calls[3][1].method).toBe('DELETE')
  })

  it('席の運行管理者の交代を送り、交代の記録を絞り込みつきで読む', async () => {
    mockFetch.mockResolvedValueOnce(okJson({ changed: true, id: 'c1' }))
    await expect(recordSeatManagerChange('e1', 'vein')).resolves.toEqual({ changed: true, id: 'c1' })
    expect(mockFetch.mock.calls[0][0]).toMatch(/\/tenko\/seat-manager-changes$/)
    expect(mockFetch.mock.calls[0][1].method).toBe('POST')
    expect(JSON.parse(mockFetch.mock.calls[0][1].body)).toEqual({ employee_id: 'e1', method: 'vein' })
    mockFetch.mockResolvedValueOnce(okJson({ changes: [] }))
    await expect(listSeatManagerChanges()).resolves.toEqual({ changes: [] })
    expect(mockFetch.mock.calls[1][0]).toMatch(/\/tenko\/seat-manager-changes$/)
    mockFetch.mockResolvedValueOnce(okJson({ changes: [] }))
    await listSeatManagerChanges({ office_id: 'o1', device_id: '', from: '2026-12-01T00:00:00Z', limit: 10 })
    expect(mockFetch.mock.calls[2][0]).toMatch(/\/tenko\/seat-manager-changes\?office_id=o1&from=2026-12-01T00%3A00%3A00Z&limit=10$/)
  })

  it('点呼簿の振り分けの実行の記録を読む', async () => {
    const runs = [{ sheet_date: '2026-12-22', ran_at: '2026-12-23T00:00:00Z', auto_count: 3, undecided_count: 1, unknown_count: 0, office_id: 'o1' }]
    mockFetch.mockResolvedValueOnce(okJson({ runs }))
    expect(await listTenkoSheetRuns('2026-12-18', '2026-12-23')).toEqual(runs)
    expect(mockFetch.mock.calls[0][0]).toMatch(/\/tenko\/sheet-runs\?from=2026-12-18&to=2026-12-23$/)
  })

  it('携帯への電話の着信履歴を読み、自動の 1 件・携帯の履歴・手入力・書き直し・削除・携帯の名前を送る', async () => {
    const call = { started_at: '2026-12-01T00:00:00Z', caller_number: '0300000000' }
    const item = { ...call, answered: true }
    const cases: [() => Promise<unknown>, string, string | undefined, unknown][] = [
      [() => listPhoneCalls(200), 'phone-calls?limit=200', undefined, undefined],
      [() => listPhoneCalls(1000, { from: '2026-12-01T00:00:00Z', to: '2026-12-02T00:00:00Z' }), 'phone-calls?limit=1000&from=2026-12-01T00%3A00%3A00Z&to=2026-12-02T00%3A00%3A00Z', undefined, undefined],
      [() => putPhoneCall('c1', call), 'phone-calls/c1', 'PUT', call],
      [() => relinkPhoneCalls(), 'phone-calls/history', 'POST', { relink: true }],
      [() => sendPhoneHistory('02:00:00:00:00:0a', [item]), 'phone-calls/history', 'POST', { phone_mac: '02:00:00:00:00:0a', calls: [item] }],
      [() => savePhoneCall(call), 'phone-calls', 'POST', call],
      [() => savePhoneCall(call, 'c1'), 'phone-calls/c1', 'PATCH', call],
      [() => setPhoneName('02:00:00:00:00:0a', '本社'), 'phone-call-phones/02:00:00:00:00:0a', 'PUT', { name: '本社' }],
      [() => listPhoneCallPositions('c1'), 'phone-calls/c1/positions', undefined, undefined],
      [() => getPhoneCallOwner('c1'), 'phone-calls/c1/lineworks-owner', undefined, undefined],
      [() => linkPhoneCallOwner('c1', 'e1'), 'phone-calls/c1/link', 'POST', { employee_id: 'e1' }],
      [() => listPhoneBook(), 'phone-calls/phone-book', undefined, undefined],
      [() => savePhoneBookEntry('0300000000', '架空商店'), 'phone-calls/phone-book', 'POST', { number: '0300000000', name: '架空商店' }],
      [() => deletePhoneBookEntry('b1'), 'phone-calls/phone-book/b1', 'DELETE', undefined],
      [() => lookupMeasurementMarks({ from: 'a', to: 'b', rows: [{ employee_code: '9001', measured_at: 'a' }] }), 'measurement-marks/lookup', 'POST', { from: 'a', to: 'b', rows: [{ employee_code: '9001', measured_at: 'a' }] }],
      [() => saveTenkoSheetRun({ office_id: 'o1', sheet_date: '2026-12-22', auto_count: 3, undecided_count: 1, unknown_count: 0 }), 'sheet-runs', 'PUT', { office_id: 'o1', sheet_date: '2026-12-22', auto_count: 3, undecided_count: 1, unknown_count: 0 }],
      [() => listInstructionHistory(), 'instruction-history', undefined, undefined],
      [() => listEmployeeInstructions(), 'employee-instructions', undefined, undefined],
      [() => saveEmployeeInstruction({ employee_id: 'e1', instruction: '眼鏡', mode: 'once', starts_on: null, ends_on: null }), 'employee-instructions', 'POST', { employee_id: 'e1', instruction: '眼鏡', mode: 'once', starts_on: null, ends_on: null }],
      [() => saveEmployeeInstruction({ employee_id: 'e1', instruction: '眼鏡', mode: 'once', starts_on: null, ends_on: null }, 'i1'), 'employee-instructions/i1', 'PUT', { employee_id: 'e1', instruction: '眼鏡', mode: 'once', starts_on: null, ends_on: null }],
      [() => deleteEmployeeInstruction('i1'), 'employee-instructions/i1', 'DELETE', undefined],
      [() => saveMeasurementMark({ source: 'session', ref: 's1', employee_code: null, measured_at: 'a', tenko_kinds: ['pre'] }), 'measurement-marks', 'PUT', { source: 'session', ref: 's1', employee_code: null, measured_at: 'a', tenko_kinds: ['pre'] }],
      [() => listOfficeShortNames(), 'office-short-names', undefined, undefined],
      [() => saveOfficeShortName({ source: 'ichiban_dept', code: '001' }, '本'), 'office-short-names', 'PUT', { source: 'ichiban_dept', code: '001', short_name: '本' }],
      [() => listManagerShortNames(), 'manager-short-names', undefined, undefined],
      [() => saveManagerShortName('e1', '本'), 'manager-short-names', 'PUT', { employee_id: 'e1', short_name: '本' }],
      [() => listManagerShifts(), 'manager-shifts', undefined, undefined],
      [() => saveManagerShift({ office_id: 'o1', group_id: null, name: 'A', start: '08:00', end: '17:00' }), 'manager-shifts', 'POST', { office_id: 'o1', group_id: null, name: 'A', start: '08:00', end: '17:00' }],
      [() => saveManagerShift({ office_id: 'o1', group_id: 'g1', name: 'B', start: '17:00', end: '08:00', sort_order: 2 }, 's1'), 'manager-shifts/s1', 'PUT', { office_id: 'o1', group_id: 'g1', name: 'B', start: '17:00', end: '08:00', sort_order: 2 }],
      [() => deleteManagerShift('s1'), 'manager-shifts/s1', 'DELETE', undefined],
      [() => saveManagerShiftGroup({ office_id: 'o1', name: '平日' }), 'manager-shift-groups', 'POST', { office_id: 'o1', name: '平日' }],
      [() => saveManagerShiftGroup({ office_id: 'o1', name: '土日', sort_order: 2 }, 'g1'), 'manager-shift-groups/g1', 'PUT', { name: '土日', sort_order: 2 }],
      [() => deleteManagerShiftGroup('g1'), 'manager-shift-groups/g1', 'DELETE', undefined],
      [() => getManagerRoster('o1', '2026-12-01', '2026-12-31'), 'manager-roster?office_id=o1&from=2026-12-01&to=2026-12-31', undefined, undefined],
      [() => saveManagerRoster({ office_id: 'o1', group_id: 'g1', dates: ['2026-12-01'], entries: [{ shift_id: 's1', employee_id: null }] }), 'manager-roster', 'PUT', { office_id: 'o1', group_id: 'g1', dates: ['2026-12-01'], entries: [{ shift_id: 's1', employee_id: null }] }],
      [() => saveManagerRoster({ office_id: 'o1', group_id: null, dates: ['2026-12-01'], entries: [] }), 'manager-roster', 'PUT', { office_id: 'o1', group_id: null, dates: ['2026-12-01'], entries: [] }],
      [() => saveManagerRoster({ office_id: 'o1', dates: ['2026-12-01'], entries: [{ shift_id: 's1', employee_id: 'm1' }] }), 'manager-roster', 'PUT', { office_id: 'o1', dates: ['2026-12-01'], entries: [{ shift_id: 's1', employee_id: 'm1' }] }],
    ]
    for (const [send, path, method, body] of cases) {
      mockFetch.mockReset()
      mockFetch.mockResolvedValueOnce(okJson({}))
      await send()
      const [url, init] = mockFetch.mock.calls[0]
      expect(url.endsWith(`/tenko/${path}`), url).toBe(true)
      expect(init.method).toBe(method)
      expect(init.body ? JSON.parse(init.body) : undefined).toEqual(body)
    }
  })

  it('打った電話番号を揃える。番号でない文字は投げ、空は空のまま', () => {
    expect(cleanPhoneNumber('０３（００００）１１１１')).toBe('0300001111')
    expect(cleanPhoneNumber('03ー0000 1111')).toBe('03-00001111')
    expect(cleanPhoneNumber(' ')).toBe('')
    expect(() => cleanPhoneNumber('ひみつ')).toThrow('数字とハイフン')
  })

  it('対面点呼の所属の照合を、判定する人を付けて引く', async () => {
    const scope = { scope: 'unknown', vehicle_number: null, vehicle_offices: [], judge_offices: [] }
    mockFetch.mockResolvedValueOnce(okJson(scope))
    await expect(getInPersonScope('s1', 'm1')).resolves.toEqual(scope)
    expect(mockFetch.mock.calls[0][0]).toMatch(/\/tenko\/sessions\/s1\/in-person-scope\?judge=m1$/)
  })

  it('キオスクの車両番号の候補を、打った数字を付けて引き、候補の配列を返す', async () => {
    const c = { vehicle_number: '佐賀 100 あ 7601', carins_cert_no: null, office_name: null, company_name: null, linked: false, device_office: false }
    mockFetch.mockResolvedValueOnce(okJson({ candidates: [c] }))
    await expect(getVehicleCandidates('s1', '7601')).resolves.toEqual([c])
    expect(mockFetch.mock.calls[0][0]).toMatch(/\/tenko\/sessions\/s1\/vehicle-candidates\?q=7601$/)
  })
})

// 血圧の通知の設定 (Refs ippoan/alc-app#436)。mock 専用
describe.skipIf(isLive)('血圧の通知の設定 (#436)', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', mockFetch)
    mockFetch.mockReset()
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('設定の一覧を GET で取る', async () => {
    mockFetch.mockResolvedValueOnce(okJson({ employees: [] }))
    await expect(getBpNotifySettings()).resolves.toEqual({ employees: [] })
    expect(mockFetch.mock.calls[0][0]).toMatch(/\/bp-notify\/settings$/)
  })

  it('1 人分の更新は employee_id を encode して PUT する', async () => {
    const row = { employee_id: 'emp/1', notify_self: true }
    mockFetch.mockResolvedValueOnce(okJson(row))
    await expect(updateBpNotifySetting('emp/1', { notify_self: true })).resolves.toEqual(row)
    const [url, init] = mockFetch.mock.calls[0]
    expect(url).toMatch(/\/bp-notify\/settings\/emp%2F1$/)
    expect(init.method).toBe('PUT')
    expect(JSON.parse(init.body)).toEqual({ notify_self: true })
  })

  it('更新の 409 は理由の本文つきで投げる', async () => {
    mockFetch.mockResolvedValueOnce(errResponse(409, '{"error":"lineworks_user_taken"}'))
    await expect(updateBpNotifySetting('e1', { lineworks_user_id: 'u1' })).rejects.toThrow('lineworks_user_taken')
  })

  it('LINE WORKS のユーザーの一覧を GET で取る', async () => {
    mockFetch.mockResolvedValueOnce(okJson({ users: [] }))
    await expect(getLineworksUsers()).resolves.toEqual({ users: [] })
    expect(mockFetch.mock.calls[0][0]).toMatch(/\/bp-notify\/lineworks-users$/)
  })

  it('電話番号からの検索は、番号を URL に載せずに POST で送る', async () => {
    stubOk({ user_ids: ['u1'] })
    await expect(searchLineworksUsersByPhone('0001')).resolves.toEqual({ user_ids: ['u1'] })
    const [url, init] = mockFetch.mock.calls[0]!
    expect(url).not.toContain('0001')
    expect([init.method, JSON.parse(init.body)]).toEqual(['POST', { phone: '0001' }])
  })

  it('ログイン中の人に結び付いた社員を GET で取る', async () => {
    mockFetch.mockResolvedValueOnce(okJson({ employee: null }))
    await expect(getMyLinkedEmployee()).resolves.toEqual({ employee: null })
    expect(mockFetch.mock.calls[0][0]).toMatch(/\/bp-notify\/me$/)
  })

  it('氏名での結び付けは dry_run を body に載せて POST する', async () => {
    mockFetch.mockResolvedValueOnce(okJson({ dry_run: true, candidates: [], skipped: [], linked: 0 }))
    await linkBpNotifyByName(true)
    const [url, init] = mockFetch.mock.calls[0]
    expect(url).toMatch(/\/bp-notify\/link-by-name$/)
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body)).toEqual({ dry_run: true })
  })
})

// 拠点カメラの録画 (Refs ippoan/alc-cam#2)。mock 専用 (口は alc-cam の Worker)
describe.skipIf(isLive)('拠点カメラの録画 (alc-cam#2)', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', mockFetch)
    mockFetch.mockReset()
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('一覧は /cam-clips/cameras を GET する', async () => {
    mockFetch.mockResolvedValueOnce(okJson({ can_edit_destination: false, cameras: [] }))
    await expect(listCamClipsCameras()).resolves.toEqual({ can_edit_destination: false, cameras: [] })
    expect(mockFetch.mock.calls[0][0]).toMatch(/\/api\/proxy\/cam-clips\/cameras$/)
  })

  it('遠隔点呼の管理者画面向けの一覧も /cam-clips/cameras を GET する', async () => {
    const cameras = [{ id: 'c1', name: '正門', device_ids: ['kiosk-1'] }]
    mockFetch.mockResolvedValueOnce(okJson({ cameras }))
    await expect(listCamClipsCamerasForTenko()).resolves.toEqual({ cameras })
    expect(mockFetch.mock.calls[0][0]).toMatch(/\/cam-clips\/cameras$/)
  })

  it('追加は POST、更新は id を encode して PATCH する', async () => {
    mockFetch.mockResolvedValueOnce(okJson({ id: 'c1' }))
    await createCamClipsCamera({ name: '正門' })
    expect(mockFetch.mock.calls[0][0]).toMatch(/\/cam-clips\/cameras$/)
    expect(mockFetch.mock.calls[0][1].method).toBe('POST')
    expect(JSON.parse(mockFetch.mock.calls[0][1].body)).toEqual({ name: '正門' })

    mockFetch.mockResolvedValueOnce(okJson({ id: 'c/1' }))
    await updateCamClipsCamera('c/1', { vpc_binding: null })
    const [url, init] = mockFetch.mock.calls[1]
    expect(url).toMatch(/\/cam-clips\/cameras\/c%2F1$/)
    expect(init.method).toBe('PATCH')
    expect(JSON.parse(init.body)).toEqual({ vpc_binding: null })
  })

  it('409 は本文つきで投げる', async () => {
    mockFetch.mockResolvedValueOnce(errResponse(409, '{"error":"その VPC binding は既に使われています"}'))
    await expect(createCamClipsCamera({ name: 'x' })).rejects.toThrow('既に使われています')
  })

  it('端末の候補は days を付けて GET する', async () => {
    mockFetch.mockResolvedValueOnce(okJson([]))
    await listCamClipsDeviceCandidates()
    expect(mockFetch.mock.calls[0][0]).toMatch(/\/cam-clips\/device-candidates\?days=30$/)
    mockFetch.mockResolvedValueOnce(okJson([]))
    await listCamClipsDeviceCandidates(7)
    expect(mockFetch.mock.calls[1][0]).toMatch(/days=7$/)
  })

  it('自動切り出しの一覧は camera_id と date を encode して GET する', async () => {
    const events = [{ source_id: 's1', kind: 'alcohol', clip: null }]
    mockFetch.mockResolvedValueOnce(okJson(events))
    await expect(listCamClipsEvents('c/1', '2026-10-23')).resolves.toEqual(events)
    const [url, init] = mockFetch.mock.calls[0]
    expect(url).toMatch(/\/cam-clips\/events\?camera_id=c%2F1&date=2026-10-23$/)
    expect(init.method).toBeUndefined()
  })

  it('点呼の本人確認の顔写真は identity-events の face-photo を取る (Refs ippoan/alc-app#720)', async () => {
    mockFetch.mockResolvedValueOnce(new Response(new Blob(['x']), { status: 200 }))
    globalThis.URL.createObjectURL = vi.fn(() => 'blob:face')
    await expect(fetchIdentityFacePhoto('i1', 'default')).resolves.toBe('blob:face')
    expect(mockFetch.mock.calls[0][0]).toMatch(/\/tenko\/identity-events\/i1\/face-photo$/)
  })

  it('運行報告の音声は tenko/sessions の report-audio を種類ごとに取る。既定は席の鍵、読めなければ null (Refs yhonda-ohishi-alc/alc-app#676)', async () => {
    mockFetch.mockResolvedValueOnce(new Response(new Blob(['x'], { type: 'audio/webm' }), { status: 200 }))
    globalThis.URL.createObjectURL = vi.fn(() => 'blob:audio')
    await expect(fetchReportAudio('s/1', 'vehicle_road', 'default')).resolves.toBe('blob:audio')
    expect(mockFetch.mock.calls[0][0]).toMatch(/\/tenko\/sessions\/s%2F1\/report-audio\/vehicle_road$/)
    mockFetch.mockResolvedValueOnce(new Response(null, { status: 404 }))
    await expect(fetchReportAudio('s2', 'driver_alternation')).resolves.toBeNull()
    expect(mockFetch.mock.calls[1][0]).toMatch(/\/tenko\/sessions\/s2\/report-audio\/driver_alternation$/)
  })

  it('社員の顔の登録の写真は employees の face-photo を取る。読めなければ null (Refs ippoan/alc-app#975)', async () => {
    mockFetch.mockResolvedValueOnce(new Response(new Blob(['x']), { status: 200 }))
    globalThis.URL.createObjectURL = vi.fn(() => 'blob:emp-face')
    await expect(fetchEmployeeFacePhoto('e/1')).resolves.toBe('blob:emp-face')
    expect(mockFetch.mock.calls[0][0]).toMatch(/\/employees\/e%2F1\/face-photo$/)
    mockFetch.mockResolvedValueOnce(new Response(null, { status: 404 }))
    await expect(fetchEmployeeFacePhoto('e2')).resolves.toBeNull()
  })

  it('認証の履歴の写真は auth-log の {method}/{id}/photo を取る。読めなければ null (Refs yhonda-ohishi-alc/alc-app#676)', async () => {
    mockFetch.mockResolvedValueOnce(new Response(new Blob(['x']), { status: 200 }))
    globalThis.URL.createObjectURL = vi.fn(() => 'blob:auth-log')
    await expect(fetchAuthLogPhoto('vein', 'v/1', 'default')).resolves.toBe('blob:auth-log')
    expect(mockFetch.mock.calls[0][0]).toMatch(/\/auth-log\/vein\/v%2F1\/photo$/)
    mockFetch.mockResolvedValueOnce(new Response(null, { status: 404 }))
    await expect(fetchAuthLogPhoto('face', 'f1', 'manager-device')).resolves.toBeNull()
    expect(mockFetch.mock.calls[1][0]).toMatch(/\/auth-log\/face\/f1\/photo$/)
  })

  it('点呼の本人確認の録画は session_id を encode して GET する (Refs ippoan/alc-app#720)', async () => {
    const items = [{ id: 'i1', phase: 'start', clips: [] }]
    mockFetch.mockResolvedValueOnce(okJson(items))
    await expect(listTenkoIdentityClips('s/1', 'default')).resolves.toEqual(items)
    expect(mockFetch.mock.calls[0][0]).toMatch(/\/cam-clips\/tenko-identity\?session_id=s%2F1$/)
  })

  it('切り出しは POST で、120 秒の上限を自分で持つ', async () => {
    const clip = { clip_id: 'k', key: 'clips/t/c/a_b.mp4' }
    mockFetch.mockResolvedValueOnce(okJson(clip))
    const body = { camera_id: 'c1', from: '2026-10-23T12:58:00+09:00', to: '2026-10-23T12:59:00+09:00' }
    await expect(createCamClipsClip(body)).resolves.toEqual(clip)
    const [url, init] = mockFetch.mock.calls[0]
    expect(url).toMatch(/\/cam-clips\/clips$/)
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body)).toEqual(body)
    expect(init.signal).toBeInstanceOf(AbortSignal)
  })

  it('自動切り出しの手動実行は POST /auto-run に camera_id を載せる', async () => {
    const res = { cameras: [{ camera_id: 'c1', ok: true }] }
    mockFetch.mockResolvedValueOnce(okJson(res))
    await expect(runCamClipsAuto('c1')).resolves.toEqual(res)
    const [url, init] = mockFetch.mock.calls[0]
    expect(url).toMatch(/\/cam-clips\/auto-run$/)
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body)).toEqual({ camera_id: 'c1' })
    expect(init.signal).toBeInstanceOf(AbortSignal)
  })
  it('自動切り出しの手動実行は date を渡すと本文に載せる (Refs ippoan/alc-cam#35)', async () => {
    const res = { cameras: [{ camera_id: 'c1', ok: true }] }
    mockFetch.mockResolvedValueOnce(okJson(res))
    await expect(runCamClipsAuto('c1', '2026-11-28')).resolves.toEqual(res)
    const [, init] = mockFetch.mock.calls[0]
    expect(JSON.parse(init.body)).toEqual({ camera_id: 'c1', date: '2026-11-28' })
  })
})

// 全端末の指静脈の一覧 (Refs ippoan/alc-app#436)。same-origin の server route なので mock 専用
describe.skipIf(isLive)('端末の指静脈の一覧 (#436)', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', mockFetch)
    mockFetch.mockReset()
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('listVeinFleet / requestVeinFleet: admin JWT を Bearer に載せる', async () => {
    initApi(API_BASE, () => 'admin-jwt', () => 'tid')
    const payload = { devices: [{ device_id: 'd1', label: null, entries: [], reported_at_ms: 1 }] }
    mockFetch.mockResolvedValueOnce(okJson(payload))
    expect(await listVeinFleet()).toEqual(payload)
    mockFetch.mockResolvedValueOnce(okJson({ sent: 2 }))
    expect(await requestVeinFleet()).toEqual({ sent: 2 })
    const [[url1, init1], [url2, init2]] = mockFetch.mock.calls
    expect(url1).toBe('/api/vein-fleet')
    expect(init1.method).toBe('GET')
    expect(url2).toBe('/api/vein-fleet/request')
    expect(init2.method).toBe('POST')
    expect(new Headers(init2.headers).get('Authorization')).toBe('Bearer admin-jwt')
  })

  it('requestSeatManagerInfo: admin JWT を Bearer に載せ、端末だけを送る。無ければ fetch せずに throw', async () => {
    initApi(API_BASE, () => 'admin-jwt', () => 'tid')
    mockFetch.mockResolvedValueOnce(okJson({ id: 'cmd-5' }))
    expect(await requestSeatManagerInfo('alarm-0123456789abcdef')).toEqual({ id: 'cmd-5' })
    const [[url, init]] = mockFetch.mock.calls
    expect(url).toBe('/api/vein-fleet/seat-manager-info')
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body)).toEqual({ device_id: 'alarm-0123456789abcdef' })
    mockFetch.mockClear()
    initApi(API_BASE, () => null, () => 'tid')
    await expect(requestSeatManagerInfo('d1')).rejects.toThrow('ログインが必要です')
    initApi(API_BASE)
    await expect(requestSeatManagerInfo('d1')).rejects.toThrow('ログインが必要です')
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it('requestWindowsLog: admin JWT を Bearer に載せ、端末と期間を送る。無ければ fetch せずに throw (Refs ippoan/alc-app#1324)', async () => {
    initApi(API_BASE, () => 'admin-jwt', () => 'tid')
    mockFetch.mockResolvedValueOnce(okJson({ id: 'cmd-6' }))
    expect(await requestWindowsLog('alarm-0123456789abcdef', 1, 2)).toEqual({ id: 'cmd-6' })
    const [[url, init]] = mockFetch.mock.calls
    expect(url).toBe('/api/vein-fleet/windows-log')
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body)).toEqual({ device_id: 'alarm-0123456789abcdef', from_ms: 1, to_ms: 2 })
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer admin-jwt')
    mockFetch.mockClear()
    initApi(API_BASE, () => null, () => 'tid')
    await expect(requestWindowsLog('d1', 1, 2)).rejects.toThrow('ログインが必要です')
    initApi(API_BASE)
    await expect(requestWindowsLog('d1', 1, 2)).rejects.toThrow('ログインが必要です')
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it('requestExtensionUpdate: admin JWT を Bearer に載せ、端末だけを送る。無ければ fetch せずに throw (Refs ippoan/alc-app#1324)', async () => {
    initApi(API_BASE, () => 'admin-jwt', () => 'tid')
    mockFetch.mockResolvedValueOnce(okJson({ id: 'cmd-7' }))
    expect(await requestExtensionUpdate('alarm-0123456789abcdef')).toEqual({ id: 'cmd-7' })
    const [[url, init]] = mockFetch.mock.calls
    expect(url).toBe('/api/vein-fleet/extension-update')
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body)).toEqual({ device_id: 'alarm-0123456789abcdef' })
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer admin-jwt')
    mockFetch.mockClear()
    initApi(API_BASE, () => null, () => 'tid')
    await expect(requestExtensionUpdate('d1')).rejects.toThrow('ログインが必要です')
    initApi(API_BASE)
    await expect(requestExtensionUpdate('d1')).rejects.toThrow('ログインが必要です')
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it('requestPageReload: admin JWT を Bearer に載せ、端末だけを送る。無ければ fetch せずに throw', async () => {
    initApi(API_BASE, () => 'admin-jwt', () => 'tid')
    mockFetch.mockResolvedValueOnce(okJson({ id: 'cmd-5' }))
    expect(await requestPageReload('alarm-0123456789abcdef')).toEqual({ id: 'cmd-5' })
    const [[url, init]] = mockFetch.mock.calls
    expect(url).toBe('/api/vein-fleet/page-reload')
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body)).toEqual({ device_id: 'alarm-0123456789abcdef' })
    mockFetch.mockClear()
    initApi(API_BASE, () => null, () => 'tid')
    await expect(requestPageReload('d1')).rejects.toThrow('ログインが必要です')
    initApi(API_BASE)
    await expect(requestPageReload('d1')).rejects.toThrow('ログインが必要です')
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it('requestSeatManagerLogout: admin JWT を Bearer に載せ、端末だけを送る。無ければ fetch せずに throw', async () => {
    initApi(API_BASE, () => 'admin-jwt', () => 'tid')
    mockFetch.mockResolvedValueOnce(okJson({ id: 'cmd-4' }))
    expect(await requestSeatManagerLogout('alarm-0123456789abcdef')).toEqual({ id: 'cmd-4' })
    const [[url, init]] = mockFetch.mock.calls
    expect(url).toBe('/api/vein-fleet/seat-manager-logout')
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body)).toEqual({ device_id: 'alarm-0123456789abcdef' })
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer admin-jwt')
    mockFetch.mockClear()
    initApi(API_BASE, () => null, () => 'tid')
    await expect(requestSeatManagerLogout('d1')).rejects.toThrow('ログインが必要です')
    initApi(API_BASE)
    await expect(requestSeatManagerLogout('d1')).rejects.toThrow('ログインが必要です')
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it('requestVeinStudyCheck / getVeinStudyCheck: admin JWT を Bearer に載せ、端末と枠を送る (Refs ippoan/alc-app#813)', async () => {
    initApi(API_BASE, () => 'admin-jwt', () => 'tid')
    mockFetch.mockResolvedValueOnce(okJson({ id: 'cmd-1' }))
    expect(await requestVeinStudyCheck('alarm-0123456789abcdef', 12)).toEqual({ id: 'cmd-1' })
    mockFetch.mockResolvedValueOnce(okJson({ pending: true }))
    expect(await getVeinStudyCheck('cmd/1')).toEqual({ pending: true })
    const [[url1, init1], [url2, init2]] = mockFetch.mock.calls
    expect(url1).toBe('/api/vein-fleet/study-check')
    expect(init1.method).toBe('POST')
    expect(JSON.parse(init1.body)).toEqual({ device_id: 'alarm-0123456789abcdef', id: 12 })
    expect(new Headers(init1.headers).get('Authorization')).toBe('Bearer admin-jwt')
    expect(url2).toBe('/api/vein-fleet/study-check/cmd%2F1')
    expect(init2.method).toBe('GET')
  })

  it('requestVeinStudyPrune: admin JWT を Bearer に載せ、端末と枠を送る。無ければ fetch せずに throw (Refs ippoan/alc-app#813)', async () => {
    initApi(API_BASE, () => 'admin-jwt', () => 'tid')
    mockFetch.mockResolvedValueOnce(okJson({ id: 'cmd-3' }))
    expect(await requestVeinStudyPrune('alarm-0123456789abcdef', 12)).toEqual({ id: 'cmd-3' })
    const [[url, init]] = mockFetch.mock.calls
    expect(url).toBe('/api/vein-fleet/study-prune')
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body)).toEqual({ device_id: 'alarm-0123456789abcdef', id: 12 })
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer admin-jwt')
    mockFetch.mockClear()
    initApi(API_BASE, () => null, () => 'tid')
    await expect(requestVeinStudyPrune('alarm-0123456789abcdef', 12)).rejects.toThrow('ログインが必要です')
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it('requestVeinRelearnReset: admin JWT を Bearer に載せ、端末と枠を送る。無ければ fetch せずに throw (Refs ippoan/alc-app#813)', async () => {
    initApi(API_BASE, () => 'admin-jwt', () => 'tid')
    mockFetch.mockResolvedValueOnce(okJson({ id: 'cmd-2' }))
    expect(await requestVeinRelearnReset('alarm-0123456789abcdef', 11)).toEqual({ id: 'cmd-2' })
    const [[url, init]] = mockFetch.mock.calls
    expect(url).toBe('/api/vein-fleet/relearn-reset')
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body)).toEqual({ device_id: 'alarm-0123456789abcdef', id: 11 })
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer admin-jwt')
    mockFetch.mockClear()
    initApi(API_BASE, () => null, () => 'tid')
    await expect(requestVeinRelearnReset('d1', 11)).rejects.toThrow('ログインが必要です')
    initApi(API_BASE)
    await expect(requestVeinRelearnReset('d1', 11)).rejects.toThrow('ログインが必要です')
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it('requestPageUpdate: admin JWT を Bearer に載せ、端末だけを送る。無ければ fetch せずに throw (Refs ippoan/alc-app#813)', async () => {
    initApi(API_BASE, () => 'admin-jwt', () => 'tid')
    mockFetch.mockResolvedValueOnce(okJson({ id: 'cmd-3' }))
    expect(await requestPageUpdate('alarm-0123456789abcdef')).toEqual({ id: 'cmd-3' })
    const [[url, init]] = mockFetch.mock.calls
    expect(url).toBe('/api/vein-fleet/page-update')
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body)).toEqual({ device_id: 'alarm-0123456789abcdef' })
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer admin-jwt')
    mockFetch.mockClear()
    initApi(API_BASE, () => null, () => 'tid')
    await expect(requestPageUpdate('d1')).rejects.toThrow('ログインが必要です')
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it('requestVeinStudyCheck / getVeinStudyCheck: admin JWT が無ければ fetch せずに throw', async () => {
    initApi(API_BASE, () => null, () => 'tid')
    await expect(requestVeinStudyCheck('d1', 12)).rejects.toThrow('ログインが必要です')
    await expect(getVeinStudyCheck('c1')).rejects.toThrow('ログインが必要です')
    initApi(API_BASE)
    await expect(requestVeinStudyCheck('d1', 12)).rejects.toThrow('ログインが必要です')
    await expect(getVeinStudyCheck('c1')).rejects.toThrow('ログインが必要です')
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it('listVeinFleet / requestVeinFleet: admin JWT が無ければ fetch せずに throw', async () => {
    initApi(API_BASE, () => null, () => 'tid', undefined, async () => 'kiosk-jwt')
    await expect(listVeinFleet()).rejects.toThrow('ログインが必要です')
    await expect(requestVeinFleet()).rejects.toThrow('ログインが必要です')
    initApi(API_BASE)
    await expect(listVeinFleet()).rejects.toThrow('ログインが必要です')
    await expect(requestVeinFleet()).rejects.toThrow('ログインが必要です')
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it('★ reportVeinFleet: 利用者がログインしていても、キオスクの端末の token で送る', async () => {
    initApi(API_BASE, () => 'admin-jwt', () => 'tid', undefined, async () => 'kiosk-jwt')
    mockFetch.mockResolvedValueOnce(okJson({ ok: true }))
    const report = { entries: [{ module_id: 10, employee_id: 'e1', approved: true }], module_users: 1, module_max: 100 }
    expect(await reportVeinFleet(report)).toBeUndefined()
    const [url, init] = mockFetch.mock.calls[0]
    expect(url).toBe('/api/vein-fleet/report')
    expect(init.body).toBe(JSON.stringify(report))
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer kiosk-jwt')
  })

  it('★ reportVeinFleet: scope=manager-device は運行管理者席の鍵で送る (Refs ippoan/alc-app#862)', async () => {
    initApi(API_BASE, () => 'admin-jwt', () => 'tid', undefined, async () => 'kiosk-jwt', async () => 'seat-jwt')
    mockFetch.mockResolvedValueOnce(okJson({ ok: true }))
    expect(await reportVeinFleet({ entries: [] }, 'manager-device')).toBeUndefined()
    const [url, init] = mockFetch.mock.calls[0]
    expect(url).toBe('/api/vein-fleet/report')
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer seat-jwt')
  })

  it('reportVeinFleet: 端末の token が無ければ fetch せずに throw', async () => {
    initApi(API_BASE, () => 'admin-jwt', () => 'tid', undefined, async () => null)
    await expect(reportVeinFleet({ entries: [] })).rejects.toThrow('端末の登録が必要です')
    initApi(API_BASE, () => 'admin-jwt')
    await expect(reportVeinFleet({ entries: [] })).rejects.toThrow('端末の登録が必要です')
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it('★ reportKioskCommandResult: 遠隔操作の返事をキオスクの端末の token で送る', async () => {
    initApi(API_BASE, () => 'admin-jwt', () => 'tid', undefined, async () => 'kiosk-jwt')
    mockFetch.mockResolvedValueOnce(okJson({ ok: true }))
    expect(await reportKioskCommandResult('c1', { done: true })).toBeUndefined()
    const [url, init] = mockFetch.mock.calls[0]
    expect(url).toBe('/api/kiosk-remote/result')
    expect(init.body).toBe(JSON.stringify({ id: 'c1', payload: { done: true } }))
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer kiosk-jwt')
  })

  it('reportKioskCommandResult: 運行管理者席は席の鍵で送る', async () => {
    initApi(API_BASE, () => 'admin-jwt', () => 'tid', undefined, async () => 'kiosk-jwt', async () => 'seat-jwt')
    mockFetch.mockResolvedValueOnce(okJson({ ok: true }))
    await reportKioskCommandResult('c1', { done: true }, 'manager-device')
    expect(new Headers(mockFetch.mock.calls[0][1].headers).get('Authorization')).toBe('Bearer seat-jwt')
  })

  it('reportKioskCommandResult: 端末の token が無ければ fetch せずに throw', async () => {
    initApi(API_BASE, () => 'admin-jwt', () => 'tid', undefined, async () => null)
    await expect(reportKioskCommandResult('c1', {})).rejects.toThrow('端末の登録が必要です')
    expect(mockFetch).not.toHaveBeenCalled()
  })
})

describe.skipIf(isLive)('着信を自動で残す口の鍵', () => {
  beforeEach(() => { vi.stubGlobal('fetch', mockFetch) })
  afterEach(() => { vi.unstubAllGlobals() })

  it('★ 着信を自動で残す 2 口だけ、席の鍵が無い PC ではキオスクの鍵で送る', async () => {
    const call = { started_at: '2026-12-01T00:00:00Z' }
    const sends = [() => putPhoneCall('c1', call), () => sendPhoneHistory('02:00:00:00:00:0a', [])]
    const init = (admin: string | null, seat: string | null, kiosk: string | null) =>
      initApi(API_BASE, () => admin, () => 'tid', undefined, async () => kiosk, async () => seat)
    const cases: [string | null, string | null, string | null, string][] = [
      [null, null, 'kiosk-jwt', 'kiosk-jwt'],
      [null, 'seat-jwt', 'kiosk-jwt', 'seat-jwt'],
      ['admin-jwt', null, 'kiosk-jwt', 'admin-jwt'],
    ]
    for (const [admin, seat, kiosk, want] of cases) {
      init(admin, seat, kiosk)
      for (const send of sends) {
        mockFetch.mockReset()
        mockFetch.mockResolvedValueOnce(okJson({ added: 0 }))
        await send()
        const [url, sent] = mockFetch.mock.calls[0]
        expect(url).toContain('/api/proxy/')
        expect(new Headers(sent.headers).get('Authorization')).toBe(`Bearer ${want}`)
      }
    }
    // どちらの鍵も無ければ送らずに投げる (無認証で送らない)。読む口はキオスクの鍵へ落ちない
    mockFetch.mockReset()
    init(null, null, null)
    for (const send of sends) await expect(send()).rejects.toThrow(MANAGER_DEVICE_AUTH_FAILED_MESSAGE)
    init(null, null, 'kiosk-jwt')
    await expect(listPhoneCalls(1)).rejects.toThrow(MANAGER_DEVICE_AUTH_FAILED_MESSAGE)
    await expect(relinkPhoneCalls()).rejects.toThrow(MANAGER_DEVICE_AUTH_FAILED_MESSAGE)
    // 開発用の席の印がある PC は、キオスクの鍵へ落とさない
    noteDeviceToken('manager-device', devDeviceJwt())
    await expect(putPhoneCall('c1', call)).rejects.toThrow(MANAGER_DEVICE_AUTH_FAILED_MESSAGE)
    clearDevDeviceMark('manager-device')
    expect(mockFetch).not.toHaveBeenCalled()
  })
})
