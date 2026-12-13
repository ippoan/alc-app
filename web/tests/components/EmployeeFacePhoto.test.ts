import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import EmployeeFacePhoto from '~/components/EmployeeFacePhoto.vue'

// 顔の登録の写真 (Refs ippoan/alc-app#975)。auto なら出たときに読み、そうでなければ「写真」を押したときに読む

const fetchEmployeeFacePhotoMock = vi.fn(async (_id: string) => null as string | null)
vi.mock('~/utils/api', () => ({
  fetchEmployeeFacePhoto: (id: string) => fetchEmployeeFacePhotoMock(id),
}))

const flush = () => new Promise(resolve => setTimeout(resolve, 0))
const revoke = vi.fn()

describe('EmployeeFacePhoto', () => {
  beforeEach(() => {
    fetchEmployeeFacePhotoMock.mockReset().mockResolvedValue('blob:emp')
    revoke.mockReset()
    vi.stubGlobal('URL', { createObjectURL: vi.fn(), revokeObjectURL: revoke })
  })
  afterEach(() => vi.unstubAllGlobals())

  it('★ auto: 出たときに読んで写真を出す。外すと object URL を手放す', async () => {
    const w = await mountSuspended(EmployeeFacePhoto, { props: { employeeId: 'e1', hasPhoto: true } })
    await flush()
    expect(fetchEmployeeFacePhotoMock).toHaveBeenCalledWith('e1')
    expect(w.find('[data-testid="employee-face-photo-img"]').attributes('src')).toBe('blob:emp')
    w.unmount()
    expect(revoke).toHaveBeenCalledWith('blob:emp')
  })

  it('写真が無ければ読まずに「写真なし」', async () => {
    const w = await mountSuspended(EmployeeFacePhoto, { props: { employeeId: 'e1', hasPhoto: false } })
    await flush()
    expect(fetchEmployeeFacePhotoMock).not.toHaveBeenCalled()
    expect(w.find('[data-testid="employee-face-photo-none"]').exists()).toBe(true)
    // 押す口も無い
    expect(w.find('[data-testid="employee-face-photo-load"]').exists()).toBe(false)
  })

  it('★ auto でなければ「写真」を押したときに読む。読めなければ「写真を読めません」', async () => {
    fetchEmployeeFacePhotoMock.mockResolvedValue(null)
    const w = await mountSuspended(EmployeeFacePhoto, { props: { employeeId: 'e2', hasPhoto: true, auto: false } })
    await flush()
    expect(fetchEmployeeFacePhotoMock).not.toHaveBeenCalled()
    await w.find('[data-testid="employee-face-photo-load"]').trigger('click')
    await flush()
    expect(fetchEmployeeFacePhotoMock).toHaveBeenCalledWith('e2')
    expect(w.find('[data-testid="employee-face-photo-failed"]').text()).toBe('写真を読めません')
    w.unmount()
    expect(revoke).not.toHaveBeenCalled()
  })

  it('読んでいる間は待ちの枠を出し、重ねて読まない。読み終わる前に外れたら届いた URL を手放す', async () => {
    let resolve: (v: string | null) => void = () => {}
    fetchEmployeeFacePhotoMock.mockImplementation(() => new Promise((r) => { resolve = r }))
    const w = await mountSuspended(EmployeeFacePhoto, { props: { employeeId: 'e3', hasPhoto: true, auto: false } })
    await w.find('[data-testid="employee-face-photo-load"]').trigger('click')
    expect(w.find('[data-testid="employee-face-photo-loading"]').exists()).toBe(true)
    await (w.vm as unknown as { $: { setupState: { load: () => Promise<void> } } }).$.setupState.load()
    expect(fetchEmployeeFacePhotoMock).toHaveBeenCalledTimes(1)
    w.unmount()
    resolve('blob:late')
    await flush()
    expect(revoke).toHaveBeenCalledWith('blob:late')
  })

  it('読み終わる前に外れて、届いたのが null なら何も手放さない', async () => {
    let resolve: (v: string | null) => void = () => {}
    fetchEmployeeFacePhotoMock.mockImplementation(() => new Promise((r) => { resolve = r }))
    const w = await mountSuspended(EmployeeFacePhoto, { props: { employeeId: 'e4', hasPhoto: true } })
    w.unmount()
    resolve(null)
    await flush()
    expect(revoke).not.toHaveBeenCalled()
  })
})
