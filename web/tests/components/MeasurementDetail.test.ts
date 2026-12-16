import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import MeasurementDetail from '~/components/MeasurementDetail.vue'
import { useManagerAuth } from '~/composables/useManagerAuth'
import type { ApiMeasurement } from '~/types'

// 録画・顔写真の表示は MeasurementFacePhoto / MeasurementVideo に分離済み
// (Refs #238, #259, ippoan/alc-app-s3#135)。MeasurementDetail は 2 部品へ measurement を渡し、
// 表示順 (顔写真が先頭、録画は基本情報の後) を保つことだけ確認する。

const excludeMeasurementBpMock = vi.hoisted(() => vi.fn())

vi.mock('~/utils/api', () => ({
  fetchFacePhoto: vi.fn(async () => null),
  fetchMeasurementVideo: vi.fn(async () => null),
  excludeMeasurementBp: excludeMeasurementBpMock,
}))

const authUser = ref<{ name: string } | null>(null)
mockNuxtImport('useAuth', () => () => ({ user: authUser }))

function baseMeasurement(overrides: Partial<ApiMeasurement> = {}): ApiMeasurement {
  return {
    id: 'm-1',
    tenant_id: 't-1',
    employee_id: 'emp-1',
    alcohol_value: 0,
    result_type: 'normal',
    device_use_count: 1,
    measured_at: '2026-09-12T00:33:00Z',
    created_at: '2026-09-12T00:33:00Z',
    updated_at: '2026-09-12T00:33:00Z',
    status: 'completed',
    ...overrides,
  }
}

async function mountDetail(overrides: Partial<ApiMeasurement> = {}) {
  return mountSuspended(MeasurementDetail, {
    props: { measurement: baseMeasurement(overrides), employeeName: '山田太郎' },
    global: { stubs: { MeasurementFacePhoto: true, MeasurementVideo: true } },
  })
}

describe('MeasurementDetail — 顔写真・録画の委譲と表示順', () => {
  beforeEach(() => {
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => 'blob:http://localhost/x'),
      revokeObjectURL: vi.fn(),
    })
  })

  it('MeasurementFacePhoto と MeasurementVideo が描画され measurement が渡る', async () => {
    const measurement = baseMeasurement({ video_url: 'https://example.com/video.webm' })
    const wrapper = await mountSuspended(MeasurementDetail, {
      props: { measurement, employeeName: '山田太郎' },
      global: { stubs: { MeasurementFacePhoto: true, MeasurementVideo: true } },
    })

    const facePhoto = wrapper.findComponent({ name: 'MeasurementFacePhoto' })
    const video = wrapper.findComponent({ name: 'MeasurementVideo' })
    expect(facePhoto.exists()).toBe(true)
    expect(video.exists()).toBe(true)
    expect(facePhoto.props('measurement')).toEqual(measurement)
    expect(video.props('measurement')).toEqual(measurement)
    // scope を渡さなければ既定の鍵
    expect(facePhoto.props('scope')).toBe('default')
    expect(video.props('scope')).toBe('default')
    wrapper.unmount()
  })

  it('scope を渡すと顔写真・動画の取得にもその鍵を使う (運行管理者席は tenko-monitor)', async () => {
    const wrapper = await mountSuspended(MeasurementDetail, {
      props: { measurement: baseMeasurement(), employeeName: '山田太郎', scope: 'tenko-monitor' },
      global: { stubs: { MeasurementFacePhoto: true, MeasurementVideo: true } },
    })
    expect(wrapper.findComponent({ name: 'MeasurementFacePhoto' }).props('scope')).toBe('tenko-monitor')
    expect(wrapper.findComponent({ name: 'MeasurementVideo' }).props('scope')).toBe('tenko-monitor')
    wrapper.unmount()
  })

  it('録画 (MeasurementVideo) は基本情報 (乗務員・測定日時) より後にある', async () => {
    const wrapper = await mountDetail()
    const html = wrapper.html()
    const employeeIdx = html.indexOf('山田太郎')
    const videoStubIdx = html.indexOf('measurement-video-stub')
    expect(employeeIdx).toBeGreaterThan(-1)
    expect(videoStubIdx).toBeGreaterThan(-1)
    expect(videoStubIdx).toBeGreaterThan(employeeIdx)
    wrapper.unmount()
  })

  it('顔写真 (MeasurementFacePhoto) は本文の先頭にある', async () => {
    const wrapper = await mountDetail()
    const html = wrapper.html()
    const facePhotoIdx = html.indexOf('measurement-face-photo-stub')
    const employeeIdx = html.indexOf('山田太郎')
    expect(facePhotoIdx).toBeGreaterThan(-1)
    expect(facePhotoIdx).toBeLessThan(employeeIdx)
    wrapper.unmount()
  })

  it('Escape で close を emit する', async () => {
    const wrapper = await mountDetail()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(wrapper.emitted('close')).toBeTruthy()
    wrapper.unmount()
  })
})

describe('MeasurementDetail — 血圧を外す (Refs ippoan/alc-app#676)', () => {
  const flush = () => new Promise(resolve => setTimeout(resolve, 0))
  const bp = { systolic: 150, diastolic: 90 }

  beforeEach(() => {
    excludeMeasurementBpMock.mockReset()
    authUser.value = { name: '運行 太郎' }
    useManagerAuth().setManagerId(null)
  })

  it('血圧の無い測定には外す操作を出さない', async () => {
    const wrapper = await mountDetail({ temperature: 36.5 })
    expect(wrapper.find('[data-testid="bp-exclude-open"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="bp-excluded"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('外した血圧は取り消し線と「外した (理由・氏名・日時)」を出し、外す操作は出さない', async () => {
    const wrapper = await mountDetail({
      ...bp,
      bp_excluded_at: '2026-09-12T01:00:00Z',
      bp_excluded_reason: '別の人の血圧',
      bp_excluded_by_name: '運行 太郎',
    })
    expect(wrapper.find('[data-testid="bp-excluded"]').text()).toContain('外した (別の人の血圧・運行 太郎・')
    expect(wrapper.find('.line-through').text()).toBe('150/90')
    expect(wrapper.find('[data-testid="bp-exclude-open"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('理由が空のうちは外せない。氏名はログイン名を書き換えられない表示で出し、理由と氏名を送り、外した測定を updated で返して閉じる', async () => {
    const updated = baseMeasurement({ ...bp, bp_excluded_at: '2026-09-12T01:00:00Z', bp_excluded_reason: 'テレコ', bp_excluded_by_name: '運行 太郎' })
    excludeMeasurementBpMock.mockResolvedValueOnce(updated)
    const wrapper = await mountDetail(bp)
    expect(wrapper.find('.line-through').exists()).toBe(false)
    await wrapper.find('[data-testid="bp-exclude-open"]').trigger('click')
    const submit = wrapper.find('[data-testid="bp-exclude-submit"]')
    expect(submit.attributes('disabled')).toBeDefined()
    await wrapper.find('[data-testid="bp-exclude-reason"]').setValue('   ')
    expect(submit.attributes('disabled')).toBeDefined()
    // 押せない状態で呼ばれても送らない
    await (wrapper.vm as unknown as { $: { setupState: { submitExclude: () => Promise<void> } } }).$.setupState.submitExclude()
    expect(excludeMeasurementBpMock).not.toHaveBeenCalled()

    // 氏名は入力欄でなく表示だけ
    expect(wrapper.find('[data-testid="bp-exclude-by-name"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="bp-exclude-form"] input:not([data-testid="bp-exclude-reason"])').exists()).toBe(false)
    expect(wrapper.find('[data-testid="bp-exclude-by-name-fixed"]').text()).toBe('運行管理者: 運行 太郎')
    await wrapper.find('[data-testid="bp-exclude-reason"]').setValue(' テレコ ')
    expect(submit.attributes('disabled')).toBeUndefined()
    await submit.trigger('click')
    await flush()
    expect(excludeMeasurementBpMock).toHaveBeenCalledWith('m-1', { reason: 'テレコ', excluded_by_name: '運行 太郎' })
    expect(wrapper.emitted('updated')).toEqual([[updated]])
    expect(wrapper.find('[data-testid="bp-exclude-form"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('ログインしていなければ生体で確かめた運行管理者の名前を表示だけで出し、本文に入れる', async () => {
    authUser.value = null
    useManagerAuth().setVerifiedManager({ id: 'mgr-1', name: ' 運行 一郎 ' })
    excludeMeasurementBpMock.mockResolvedValueOnce(baseMeasurement(bp))
    const wrapper = await mountDetail(bp)
    await wrapper.find('[data-testid="bp-exclude-open"]').trigger('click')
    expect(wrapper.find('[data-testid="bp-exclude-by-name-fixed"]').text()).toBe('運行管理者: 運行 一郎')
    await wrapper.find('[data-testid="bp-exclude-reason"]').setValue('テレコ')
    await wrapper.find('[data-testid="bp-exclude-submit"]').trigger('click')
    await flush()
    expect(excludeMeasurementBpMock).toHaveBeenCalledWith('m-1', { reason: 'テレコ', excluded_by_name: '運行 一郎' })
    wrapper.unmount()
  })

  it('ログイン名も確かめた運行管理者も無ければ「本人確認をしてください」で外せない', async () => {
    authUser.value = null
    const wrapper = await mountDetail(bp)
    await wrapper.find('[data-testid="bp-exclude-open"]').trigger('click')
    expect(wrapper.find('[data-testid="bp-exclude-by-name-fixed"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="bp-exclude-needs-manager"]').text()).toBe('運行管理者の本人確認をしてください')
    await wrapper.find('[data-testid="bp-exclude-reason"]').setValue('テレコ')
    expect(wrapper.find('[data-testid="bp-exclude-submit"]').attributes('disabled')).toBeDefined()
    await (wrapper.vm as unknown as { $: { setupState: { submitExclude: () => Promise<void> } } }).$.setupState.submitExclude()
    expect(excludeMeasurementBpMock).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('送信中は「外しています...」で二度押しを受けない', async () => {
    let finish!: (m: ApiMeasurement) => void
    excludeMeasurementBpMock.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
    const wrapper = await mountDetail(bp)
    await wrapper.find('[data-testid="bp-exclude-open"]').trigger('click')
    await wrapper.find('[data-testid="bp-exclude-reason"]').setValue('テレコ')
    await wrapper.find('[data-testid="bp-exclude-submit"]').trigger('click')
    expect(wrapper.find('[data-testid="bp-exclude-submit"]').text()).toBe('外しています...')
    await (wrapper.vm as unknown as { $: { setupState: { submitExclude: () => Promise<void> } } }).$.setupState.submitExclude()
    expect(excludeMeasurementBpMock).toHaveBeenCalledTimes(1)
    finish(baseMeasurement(bp))
    await flush()
    wrapper.unmount()
  })

  it('409 は「すでに外されています」、他の失敗は文言、文言の無い失敗は既定の文言。やめると閉じ、開き直すと入力を消す', async () => {
    excludeMeasurementBpMock
      .mockRejectedValueOnce(Object.assign(new Error('API エラー (409): already_excluded'), { status: 409 }))
      .mockRejectedValueOnce(new Error('API エラー (500): x'))
      .mockRejectedValueOnce(null)
    const wrapper = await mountDetail(bp)
    await wrapper.find('[data-testid="bp-exclude-open"]').trigger('click')
    await wrapper.find('[data-testid="bp-exclude-reason"]').setValue('テレコ')
    const submit = () => wrapper.find('[data-testid="bp-exclude-submit"]').trigger('click').then(flush)
    const errorText = () => wrapper.find('[data-testid="bp-exclude-error"]').text()

    await submit()
    expect(errorText()).toBe('この血圧はすでに外されています')
    await submit()
    expect(errorText()).toBe('API エラー (500): x')
    await submit()
    expect(errorText()).toBe('血圧を外せませんでした')
    expect(wrapper.emitted('updated')).toBeUndefined()

    await wrapper.find('[data-testid="bp-exclude-cancel"]').trigger('click')
    expect(wrapper.find('[data-testid="bp-exclude-form"]').exists()).toBe(false)
    await wrapper.find('[data-testid="bp-exclude-open"]').trigger('click')
    expect((wrapper.find('[data-testid="bp-exclude-reason"]').element as HTMLInputElement).value).toBe('')
    expect(wrapper.find('[data-testid="bp-exclude-error"]').exists()).toBe(false)
    wrapper.unmount()
  })
})

describe('MeasurementDetail — 中断した測定の状態 (Refs ippoan/alc-app#857)', () => {
  /** 「状態」の札 (文言と class) */
  function statusBadge(wrapper: Awaited<ReturnType<typeof mountDetail>>) {
    return wrapper.findAll('span.rounded-full').find(s => s.element.previousElementSibling?.textContent === '状態')!
  }

  it.each([
    ['cancel', '中断 (キャンセル)'],
    ['left', '中断 (画面を離れた)'],
    [null, '中断'],
    [undefined, '中断'],
  ] as const)('interrupt_reason が %s なら「%s」を灰で出す (顔写真があっても「写真あり」にしない)', async (interrupt_reason, label) => {
    const wrapper = await mountDetail({ status: 'interrupted', interrupt_reason, face_photo_url: 'https://example.com/f.jpg' })
    const badge = statusBadge(wrapper)
    expect(badge.text()).toBe(label)
    expect(badge.classes()).toEqual(expect.arrayContaining(['bg-gray-100', 'text-gray-600']))
    wrapper.unmount()
  })

  it('完了・開始は今どおり', async () => {
    const done = await mountDetail()
    expect(statusBadge(done).text()).toBe('完了')
    done.unmount()
    const started = await mountDetail({ status: 'started' })
    expect(statusBadge(started).text()).toBe('開始')
    started.unmount()
  })

  it('未完了で吹きかけの写真だけある測定は「写真あり」(顔認証の結果ではない)', async () => {
    const wrapper = await mountDetail({ status: 'started', face_photo_url: 'https://example.com/f.jpg' })
    expect(statusBadge(wrapper).text()).toBe('写真あり')
    wrapper.unmount()
  })
})
