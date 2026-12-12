import { describe, it, expect, vi } from 'vitest'
import { ref } from 'vue'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import VeinRegistration from '~/components/VeinRegistration.vue'

/**
 * 指静脈の登録の画面に、撮った枚ごとの判定 (○ / × / 判定待ち) と「あと N 枚」を出す (Refs ippoan/alc-app#745)。
 * 採点そのものは useVeinEnroll.test.ts。ここは判定の表示だけ (登録の手順は偽物に差し替える)。
 */

const chooseStrict = vi.fn()
type Judge = { passes: number; worst: number | null; total: number }
const state = {
  shots: ref<{ n: number; state: 'ok' | 'ng' | 'pending' | 'check'; reason: 'self' | 'other' | null }[]>([]),
  strictChoice: ref<{ out: { n: number; median: number }[]; canRetry: boolean; baseline?: { old: Judge; next: Judge } } | null>(null),
  registered: ref(false),
  baselineCompare: ref<{ old: Judge; next: Judge } | null>(null),
  remaining: ref(6),
  brightness: ref<{ gray: number; level: 'dark' | 'ok' | 'bright' } | null>(null),
}
mockNuxtImport('useVeinEnroll', () => () => ({
  isConnected: ref(true),
  registering: ref(true),
  error: ref(null),
  registered: state.registered,
  baselineCompare: state.baselineCompare,
  outcome: ref(null),
  notice: ref('もう一度置いてください (3 枚目)'),
  consented: ref(true),
  disabledReason: ref(null),
  strictEnroll: ref(false),
  shots: state.shots,
  remaining: state.remaining,
  brightness: state.brightness,
  strictChoice: state.strictChoice,
  chooseStrict,
  enroll: vi.fn(),
  agreeConsent: vi.fn(),
  reset: vi.fn(),
}))
mockNuxtImport('useVeinEmployeeIdentify', () => () => ({
  ready: ref(true), busy: ref(false), again: ref(false), error: ref(null), reRegister: ref(null),
  identify: vi.fn(), sync: vi.fn(), prewrite: vi.fn(),
}))

describe('VeinRegistration: 撮った枚の判定', () => {
  it('撮る前は判定の欄を出さない', async () => {
    state.shots.value = []
    const wrapper = await mountSuspended(VeinRegistration, { props: { employee: { id: 'emp-test-1', name: '試験 一郎' } } })
    expect(wrapper.find('[data-testid="vein-shots"]').exists()).toBe(false)
  })

  it('★ 枚ごとに ○ / × (理由) / 判定待ちと、あと N 枚を出す。そろったら「あと」は消す', async () => {
    state.shots.value = [
      { n: 1, state: 'ok', reason: null },
      { n: 2, state: 'ng', reason: 'self' },
      { n: 3, state: 'ng', reason: 'other' },
      { n: 4, state: 'pending', reason: null },
      { n: 5, state: 'check', reason: null },
    ]
    state.remaining.value = 4
    const wrapper = await mountSuspended(VeinRegistration, { props: { employee: { id: 'emp-test-1', name: '試験 一郎' } } })
    expect(wrapper.get('[data-testid="vein-shot-1"]').text()).toBe('1 枚目: ○ 合っています')
    expect(wrapper.get('[data-testid="vein-shot-2"]').text()).toBe('2 枚目: × 他の撮影と合いません (使いません)')
    expect(wrapper.get('[data-testid="vein-shot-3"]').text()).toBe('3 枚目: × 他の人と似ています (使いません)')
    expect(wrapper.get('[data-testid="vein-shot-4"]').text()).toBe('4 枚目: … 判定待ち')
    // 6 枚の後の照合の撮影 (Refs ippoan/alc-app-s3#390)
    expect(wrapper.get('[data-testid="vein-shot-5"]').text()).toBe('5 枚目: 確認の撮影')
    expect(wrapper.get('[data-testid="vein-remaining"]').text()).toBe('あと 4 枚')

    state.remaining.value = 0
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-testid="vein-remaining"]').exists()).toBe(false)
  })
})

describe('VeinRegistration: 撮影の明るさ', () => {
  it('★ 直前の撮影の明るさと置き方の案内を出す。ファームが出さなければ欄ごと出さない', async () => {
    state.shots.value = []
    state.brightness.value = null
    const wrapper = await mountSuspended(VeinRegistration, { props: { employee: { id: 'emp-test-1', name: '試験 一郎' } } })
    expect(wrapper.find('[data-testid="vein-brightness"]').exists()).toBe(false)
    state.brightness.value = { gray: 26, level: 'dark' }
    await wrapper.vm.$nextTick()
    expect(wrapper.get('[data-testid="vein-brightness"]').text()).toBe('明るさ 26: 暗い — 押しつけすぎず、指の力を抜いて置いてください')
    state.brightness.value = { gray: 213, level: 'bright' }
    await wrapper.vm.$nextTick()
    expect(wrapper.get('[data-testid="vein-brightness"]').text()).toBe('明るさ 213: 明るすぎる — 指を奥まで入れて、窓をすき間なく覆ってください')
    state.brightness.value = { gray: 78, level: 'ok' }
    await wrapper.vm.$nextTick()
    expect(wrapper.get('[data-testid="vein-brightness"]').text()).toBe('明るさ 78: ちょうどよい')
  })
})

describe('VeinRegistration: 外れる枚が残ったときに選ばせる (Refs ippoan/alc-app-s3#390)', () => {
  it('★ 外れる枚と中央値を出し、「もう一度撮って差し替える」「このまま登録する」を返す。選ばせていなければ出さない', async () => {
    state.shots.value = []
    state.brightness.value = null
    state.strictChoice.value = null
    const wrapper = await mountSuspended(VeinRegistration, { props: { employee: { id: 'emp-test-1', name: '試験 一郎' } } })
    expect(wrapper.find('[data-testid="vein-strict-choice"]').exists()).toBe(false)
    state.strictChoice.value = { out: [{ n: 5, median: 72.5 }, { n: 2, median: 60 }], canRetry: true }
    await wrapper.vm.$nextTick()
    expect(wrapper.get('[data-testid="vein-strict-choice"] p').text()).toBe('合わない撮影が 2 枚あります (5 枚目: 中央値 73、2 枚目: 中央値 60)')
    expect(wrapper.find('[data-testid="vein-strict-limit"]').exists()).toBe(false)
    await wrapper.get('[data-testid="vein-strict-retry"]').trigger('click')
    expect(chooseStrict).toHaveBeenLastCalledWith('retry')
    await wrapper.get('[data-testid="vein-strict-register"]').trigger('click')
    expect(chooseStrict).toHaveBeenLastCalledWith('register')
  })

  it('撮る回数の上限に届いたら「もう一度」は押せず、その旨を出す', async () => {
    state.strictChoice.value = { out: [{ n: 5, median: 80 }], canRetry: false }
    const wrapper = await mountSuspended(VeinRegistration, { props: { employee: { id: 'emp-test-1', name: '試験 一郎' } } })
    expect(wrapper.get('[data-testid="vein-strict-retry"]').attributes('disabled')).toBeDefined()
    expect(wrapper.get('[data-testid="vein-strict-limit"]').text()).toBe('撮る回数の上限に届きました')
    state.strictChoice.value = null
  })
})

describe('VeinRegistration: 今の記録との比べ (Refs ippoan/alc-app-s3#390)', () => {
  const cmp = { old: { passes: 8, worst: 30, total: 10 }, next: { passes: 7, worst: null, total: 10 } }

  it('★ 照合が今の記録より良くならなければ、比べと「もう一度撮る」「それでも登録する」「今の記録を残す」を出す', async () => {
    state.strictChoice.value = { out: [], canRetry: true, baseline: cmp }
    const wrapper = await mountSuspended(VeinRegistration, { props: { employee: { id: 'emp-test-1', name: '試験 一郎' } } })
    expect(wrapper.get('[data-testid="vein-strict-baseline"]').text()).toBe('照合: 今の記録 8/10 (最悪 30) → 新しい記録 7/10 (最悪 -)')
    expect(wrapper.get('[data-testid="vein-strict-retry"]').text()).toBe('もう一度撮る')
    expect(wrapper.get('[data-testid="vein-strict-register"]').text()).toBe('それでも登録する')
    await wrapper.get('[data-testid="vein-strict-keep-old"]').trigger('click')
    expect(chooseStrict).toHaveBeenLastCalledWith('keep_old')
    state.strictChoice.value = null
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-testid="vein-strict-keep-old"]').exists()).toBe(false)
  })

  it('★ 登録できた画面に比べの 1 行を出す。比べなかったときは出さない', async () => {
    state.registered.value = true
    const wrapper = await mountSuspended(VeinRegistration, { props: { employee: { id: 'emp-test-1', name: '試験 一郎' } } })
    expect(wrapper.find('[data-testid="vein-registered-baseline"]').exists()).toBe(false)
    state.baselineCompare.value = cmp
    await wrapper.vm.$nextTick()
    expect(wrapper.get('[data-testid="vein-registered-baseline"]').text()).toBe('照合: 今の記録 8/10 (最悪 30) → 新しい記録 7/10 (最悪 -)')
    state.registered.value = false
    state.baselineCompare.value = null
  })
})
