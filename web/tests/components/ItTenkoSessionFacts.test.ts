import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import ItTenkoSessionFacts from '~/components/ItTenkoSessionFacts.vue'

// IT点呼 の受け画面の点呼の項目。通話の全画面は 2 列 (grid)、通話なしの枠は 1 列 (list)

const FULL = { alcohol_result: 'pass', alcohol_value: 0, temperature: 36.5, systolic: 120, diastolic: 80 }
const EMPTY = { alcohol_result: null, alcohol_value: null, temperature: null, systolic: null, diastolic: null }

async function mountFacts(session: Record<string, unknown>, layout: 'list' | 'grid', identityLabel: string | null = '運転免許証') {
  return await mountSuspended(ItTenkoSessionFacts, {
    props: { session: session as never, driverName: '山田 太郎', identityLabel, startedAt: '12/10 9:00', layout },
  })
}

describe('ItTenkoSessionFacts', () => {
  it('★ grid は 2 列で、見出しの下に値を出す', async () => {
    const w = await mountFacts(FULL, 'grid')
    expect(w.find('[data-testid="it-facts-grid"]').classes()).toContain('grid-cols-2')
    const text = w.text()
    for (const t of ['乗務員', '山田 太郎', '本人確認', '運転免許証', '開始時刻', '12/10 9:00', '36.5°C', '120/80 mmHg', '0 mg/L']) {
      expect(text).toContain(t)
    }
  })

  it('list は 1 列。値が無い項目は「-」、本人確認が無ければ行ごと出さない', async () => {
    const w = await mountFacts(EMPTY, 'list', null)
    expect(w.find('[data-testid="it-facts-list"]').exists()).toBe(true)
    expect(w.find('[data-testid="it-identity-method"]').exists()).toBe(false)
    expect(w.text()).not.toContain('mg/L')
    expect(w.text()).not.toContain('°C')
    expect(w.findAll('span').filter(s => s.text() === '-')).toHaveLength(3)
  })
  it('結果だけあって値の無いアルコールは、結果だけ出す', async () => {
    const w = await mountFacts({ ...EMPTY, alcohol_result: 'pass' }, 'grid')
    expect(w.text()).toContain('アルコール')
    expect(w.text()).not.toContain('mg/L')
  })
})
