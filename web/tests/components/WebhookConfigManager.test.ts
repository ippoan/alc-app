// Webhook 設定 (システム管理者の画面)。新しく作るときに選べるのはサーバーが実際に送る種類だけ。
// 以前に作った (今は選べない種類の) 設定も、一覧では名前で出る
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import type { WebhookConfig } from '~/types'
import WebhookConfigManager from '~/components/WebhookConfigManager.vue'

const api = vi.hoisted(() => ({
  listWebhooks: vi.fn(),
  createWebhook: vi.fn(),
  deleteWebhook: vi.fn(),
  getWebhookDeliveries: vi.fn(),
}))
vi.mock('~/utils/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/utils/api')>()),
  ...api,
}))

function cfg(event_type: string, id = event_type): WebhookConfig {
  return {
    id, tenant_id: 't1', event_type, url: `https://example.test/${id}`, enabled: true,
    created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z',
  }
}

async function mountIt(configs: WebhookConfig[] = []) {
  api.listWebhooks.mockResolvedValue(configs)
  const w = await mountSuspended(WebhookConfigManager)
  await flushPromises()
  return w
}

describe('WebhookConfigManager', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('新しく作るときの選択肢は、サーバーが送る 8 つ', async () => {
    const w = await mountIt()
    const add = w.findAll('button').find(b => b.text().includes('新規作成'))!
    await add.trigger('click')
    const values = w.findAll('select option').map(o => o.attributes('value'))
    expect(values).toEqual(['', 'alcohol_detected', 'tenko_overdue', 'tenko_interrupted', 'inspection_ng', 'tenko_completed', 'tenko_cancelled', 'safety_judgment_fail', 'equipment_failure'])
    const text = w.find('select').text()
    for (const label of ['点呼完了', '点呼キャンセル', '安全判定不合格', '機器故障']) {
      expect(text).toContain(label)
    }
  })

  it('一覧は種類を名前で出す。知らない値はそのまま出る', async () => {
    const w = await mountIt([
      cfg('alcohol_detected'),
      cfg('tenko_completed'),
      cfg('tenko_cancelled'),
      cfg('safety_judgment_fail'),
      cfg('equipment_failure'),
      cfg('something_new'),
    ])
    const text = w.text()
    for (const label of ['アルコール検出', '点呼完了', '点呼キャンセル', '安全判定不合格', '機器故障', 'something_new']) {
      expect(text).toContain(label)
    }
  })
})
