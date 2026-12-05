import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import TenkoOperationReport from '~/components/TenkoOperationReport.vue'

describe('TenkoOperationReport — 「報告なし」を左に並べる', () => {
  it('2 項目とも並びを逆にし (報告なしが左)、押したときの色はそのまま', async () => {
    const w = await mountSuspended(TenkoOperationReport)
    const rows = w.findAll('div.flex.gap-2.mb-3')
    expect(rows).toHaveLength(2)
    for (const row of rows) {
      expect(row.classes()).toContain('flex-row-reverse')
      const [has, none] = row.findAll('button')
      expect(has!.text()).toBe('報告あり')
      expect(none!.text()).toBe('報告なし')
      await none!.trigger('click')
      expect(none!.classes()).toContain('bg-green-600')
    }
  })
})
