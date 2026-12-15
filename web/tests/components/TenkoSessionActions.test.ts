import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import TenkoSessionActions from '~/components/TenkoSessionActions.vue'
import { useManagerVitalsAction } from '~/composables/useManagerVitalsAction'

// 点呼 1 件の中断・再開・取消 (運行管理者の点呼タブと点呼の一覧の行に置く部品)

const interruptMock = vi.fn(async (..._a: any[]) => ({}))
const resumeMock = vi.fn(async (..._a: any[]) => ({}))
const cancelMock = vi.fn(async (..._a: any[]) => ({}))
const closeMock = vi.fn(async (..._a: any[]) => ({}))
const settingsMock = vi.fn(async (): Promise<any> => ({ overdue_minutes: 60 }))
vi.mock('~/utils/api', () => ({
  getTenkoSettings: () => settingsMock(),
  interruptTenkoSession: (...a: any[]) => interruptMock(...a),
  resumeTenkoSession: (...a: any[]) => resumeMock(...a),
  cancelTenkoSession: (...a: any[]) => cancelMock(...a),
  closeInterruptedTenkoSession: (...a: any[]) => closeMock(...a),
}))
const authUser = ref<{ name: string } | null>(null)
mockNuxtImport('useAuth', () => () => ({ user: authUser }))

const flush = () => new Promise(resolve => setTimeout(resolve, 0))
const btn = (w: any, text: string) => w.findAll('button').find((b: any) => b.text() === text)

describe('TenkoSessionActions', () => {
  beforeEach(() => {
    interruptMock.mockReset()
    resumeMock.mockReset()
    cancelMock.mockReset()
  })

  it('終わった点呼 (完了・取消) は何も出さない', async () => {
    for (const status of ['completed', 'cancelled']) {
      const w = await mountSuspended(TenkoSessionActions, { props: { sessionId: 's1', status } })
      expect(w.text()).toBe('-')
      expect(w.find('[data-testid="tenko-session-actions"]').exists()).toBe(false)
      w.unmount()
    }
  })

  it('進行中は中断を理由つきで送り、済んだら閉じて done を出す。取消で入力欄を閉じる', async () => {
    const w = await mountSuspended(TenkoSessionActions, { props: { sessionId: 's1', status: 'identity_verified' } })
    expect(btn(w, '再開')).toBeUndefined()
    await btn(w, '中断').trigger('click')
    await btn(w, '取消').trigger('click')
    expect(w.find('input').exists()).toBe(false)
    await btn(w, '中断').trigger('click')
    await w.find('input[placeholder="理由 (任意)"]').setValue('体調不良')
    await btn(w, '中断').trigger('click')
    await flush()
    expect(interruptMock).toHaveBeenCalledWith('s1', { reason: '体調不良' }, 'tenko-monitor')
    expect(w.emitted('done')).toHaveLength(1)
    expect(w.find('input').exists()).toBe(false)
    // 理由が空なら reason を載せない
    await btn(w, '中断').trigger('click')
    await btn(w, '中断').trigger('click')
    await flush()
    expect(interruptMock).toHaveBeenLastCalledWith('s1', { reason: undefined }, 'tenko-monitor')
    w.unmount()
  })

  it('★ 運行管理者が再開した中断は「再開」の代わりに「再開済み (運行管理者: 氏名)」を出し、キャンセルは残す (Refs yhonda-ohishi-alc/alc-app#676)', async () => {
    const w = await mountSuspended(TenkoSessionActions, {
      props: { sessionId: 's1', status: 'interrupted', session: { resumed_by_name: '運行 太郎', resume_identity_method: null } },
    })
    expect(w.find('[data-testid="tenko-session-resumed"]').text()).toBe('再開済み (運行管理者: 運行 太郎)')
    expect(btn(w, '再開')).toBeUndefined()
    expect(btn(w, 'キャンセル')).toBeDefined()
    w.unmount()
  })

  it('再開されていない中断・運転者が続け済みの中断・進行中の点呼は今まで通り', async () => {
    for (const session of [null, { resumed_by_name: null, resume_identity_method: null }, { resumed_by_name: '運行 太郎', resume_identity_method: 'vein' as const }]) {
      const w = await mountSuspended(TenkoSessionActions, { props: { sessionId: 's1', status: 'interrupted', session } })
      expect(w.find('[data-testid="tenko-session-resumed"]').exists()).toBe(false)
      expect(btn(w, '再開')).toBeDefined()
      w.unmount()
    }
    const w = await mountSuspended(TenkoSessionActions, {
      props: { sessionId: 's1', status: 'medical_pending', session: { resumed_by_name: '運行 太郎', resume_identity_method: null } },
    })
    expect(w.find('[data-testid="tenko-session-resumed"]').exists()).toBe(false)
    expect(btn(w, '中断')).toBeDefined()
    w.unmount()
  })

  it('失敗は error で返し、入力欄は開いたまま (Error でなければ既定の文)', async () => {
    const w = await mountSuspended(TenkoSessionActions, { props: { sessionId: 's1', status: 'interrupted' } })
    resumeMock.mockRejectedValueOnce(new Error('再開できません'))
    await btn(w, '再開').trigger('click')
    await w.find('input[placeholder="再開理由"]').setValue('復帰')
    await w.find('[data-testid="resume-by-name"]').setValue('鈴木')
    await btn(w, '再開').trigger('click')
    await flush()
    expect(w.emitted('error')).toEqual([['再開できません']])
    expect(w.find('[data-testid="resume-by-name"]').exists()).toBe(true)
    await btn(w, '取消').trigger('click')

    cancelMock.mockRejectedValueOnce('x')
    await btn(w, 'キャンセル').trigger('click')
    await w.find('input[placeholder="理由 (任意)"]').setValue('二重')
    await w.find('[data-testid="cancel-alternative"]').setValue(' 別便 ')
    await btn(w, '確定').trigger('click')
    await flush()
    expect(w.emitted('error')![1]).toEqual(['キャンセルエラー'])
    expect(cancelMock).toHaveBeenCalledWith('s1', { reason: '二重', alternative_measure: '別便' }, 'tenko-monitor')
    await btn(w, '取消').trigger('click')
    expect(w.find('textarea').exists()).toBe(false)
    w.unmount()
  })

  it('中断の失敗も既定の文で返す', async () => {
    const w = await mountSuspended(TenkoSessionActions, { props: { sessionId: 's1', status: 'pending' } })
    interruptMock.mockRejectedValueOnce(null)
    await btn(w, '中断').trigger('click')
    await btn(w, '中断').trigger('click')
    await flush()
    expect(w.emitted('error')).toEqual([['中断エラー']])
    w.unmount()
  })

  it('再開の失敗も既定の文で返す', async () => {
    const w = await mountSuspended(TenkoSessionActions, { props: { sessionId: 's1', status: 'interrupted' } })
    resumeMock.mockRejectedValueOnce(null)
    await btn(w, '再開').trigger('click')
    await w.find('input[placeholder="再開理由"]').setValue('復帰')
    await w.find('[data-testid="resume-by-name"]').setValue('鈴木')
    await btn(w, '再開').trigger('click')
    await flush()
    expect(w.emitted('error')).toEqual([['再開エラー']])
    w.unmount()
  })
})

describe('TenkoSessionActions — 再開の氏名', () => {
  it('ログイン中の利用者名を初期値にし、理由か氏名が空なら送らない', async () => {
    resumeMock.mockReset()
    authUser.value = { name: '田中花子' }
    const w = await mountSuspended(TenkoSessionActions, { props: { sessionId: 's1', status: 'interrupted' } })
    await btn(w, '再開').trigger('click')
    expect((w.find('[data-testid="resume-by-name"]').element as HTMLInputElement).value).toBe('田中花子')
    await (w.vm as any).handleResume()
    expect(resumeMock).not.toHaveBeenCalled()
    authUser.value = null
    w.unmount()
  })
})

describe('TenkoSessionActions — キャンセル', () => {
  it('理由も代替措置も空なら reason は空文字で、代替措置は載せない', async () => {
    cancelMock.mockReset()
    const w = await mountSuspended(TenkoSessionActions, { props: { sessionId: 's2', status: 'in_progress' } })
    await btn(w, 'キャンセル').trigger('click')
    await btn(w, '確定').trigger('click')
    await flush()
    expect(cancelMock).toHaveBeenCalledWith('s2', { reason: '' }, 'tenko-monitor')
    expect(w.emitted('done')).toHaveLength(1)
    w.unmount()
  })
})

describe('TenkoSessionActions — 押した結果をその行に出す', () => {
  beforeEach(() => {
    interruptMock.mockReset()
    resumeMock.mockReset()
    cancelMock.mockReset()
  })

  const done = (w: any) => w.find('[data-testid="tenko-action-done"]')
  const err = (w: any) => w.find('[data-testid="tenko-action-error"]')

  it('中断・再開・取消が済むと緑の文言を数秒出して消す。取り消して終わった点呼になっても出す', async () => {
    vi.useFakeTimers()
    try {
      const w = await mountSuspended(TenkoSessionActions, { props: { sessionId: 's1', status: 'in_progress' } })
      await btn(w, '中断').trigger('click')
      await btn(w, '中断').trigger('click')
      await vi.advanceTimersByTimeAsync(0)
      expect(done(w).text()).toBe('中断しました')
      await vi.advanceTimersByTimeAsync(3999)
      expect(done(w).exists()).toBe(true)
      await vi.advanceTimersByTimeAsync(1)
      expect(done(w).exists()).toBe(false)

      await w.setProps({ status: 'interrupted' })
      await btn(w, '再開').trigger('click')
      await w.find('input[placeholder="再開理由"]').setValue('復帰')
      await w.find('[data-testid="resume-by-name"]').setValue('鈴木')
      await btn(w, '再開').trigger('click')
      await vi.advanceTimersByTimeAsync(0)
      expect(done(w).text()).toBe('再開しました')

      // 続けて押すと前の文言を消してから出し直す
      await w.setProps({ status: 'in_progress' })
      await btn(w, 'キャンセル').trigger('click')
      await btn(w, '確定').trigger('click')
      await vi.advanceTimersByTimeAsync(0)
      await w.setProps({ status: 'cancelled' })
      expect(done(w).text()).toBe('取り消しました')
      expect(w.find('[data-testid="tenko-session-actions"]').exists()).toBe(false)
      await vi.advanceTimersByTimeAsync(4000)
      expect(w.text()).toBe('-')

      // 出している途中で外されてもタイマーを残さない
      await w.setProps({ status: 'in_progress' })
      await btn(w, '中断').trigger('click')
      await btn(w, '中断').trigger('click')
      await vi.advanceTimersByTimeAsync(0)
      expect(done(w).exists()).toBe(true)
      w.unmount()
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('失敗は赤の文言を行に出し、入力欄を閉じると消える', async () => {
    const w = await mountSuspended(TenkoSessionActions, { props: { sessionId: 's1', status: 'in_progress' } })
    interruptMock.mockRejectedValueOnce(new Error('この点呼は中断できません'))
    await btn(w, '中断').trigger('click')
    await btn(w, '中断').trigger('click')
    await flush()
    expect(err(w).text()).toBe('この点呼は中断できません')
    expect(w.find('input[placeholder="理由 (任意)"]').exists()).toBe(true)
    expect(done(w).exists()).toBe(false)
    // 押し直して通れば赤は消え、緑が出る
    await btn(w, '中断').trigger('click')
    await flush()
    expect(err(w).exists()).toBe(false)
    expect(done(w).text()).toBe('中断しました')

    cancelMock.mockRejectedValueOnce(new Error('取り消せません'))
    await btn(w, 'キャンセル').trigger('click')
    await btn(w, '確定').trigger('click')
    await flush()
    expect(err(w).text()).toBe('取り消せません')
    await btn(w, '取消').trigger('click')
    expect(err(w).exists()).toBe(false)
    w.unmount()
  })

  describe('企業設定「体温・血圧が平時の範囲外のときの動き」で中断・再開を出し分ける (Refs yhonda-ohishi-alc/alc-app#676)', () => {
    async function withAction(action?: 'interrupt' | 'auto_remote' | 'cancel') {
      settingsMock.mockResolvedValueOnce({ overdue_minutes: 60, vitals_out_of_range_action: action })
      await useManagerVitalsAction().load()
    }
    const mountRow = (status: string) => mountSuspended(TenkoSessionActions, { props: { sessionId: 's1', status } })

    it('① 中断 (欄が無いときも): 進行中は中断、中断中は再開を出す', async () => {
      for (const action of ['interrupt', undefined] as const) {
        await withAction(action)
        const active = await mountRow('identity_verified')
        expect(active.find('[data-testid="tenko-session-interrupt"]').exists()).toBe(true)
        active.unmount()
        const held = await mountRow('interrupted')
        expect(held.find('[data-testid="tenko-session-resume"]').exists()).toBe(true)
        expect(btn(held, 'キャンセル')).toBeDefined()
        held.unmount()
      }
    })

    it('② 自動で遠隔: 中断は出さず、再開は出す', async () => {
      await withAction('auto_remote')
      const active = await mountRow('identity_verified')
      expect(active.find('[data-testid="tenko-session-interrupt"]').exists()).toBe(false)
      expect(btn(active, 'キャンセル')).toBeDefined()
      active.unmount()
      const held = await mountRow('interrupted')
      expect(held.find('[data-testid="tenko-session-resume"]').exists()).toBe(true)
      held.unmount()
    })

    it('③ 中止: 中断も再開も出さず、キャンセルは残す', async () => {
      await withAction('cancel')
      const active = await mountRow('identity_verified')
      expect(active.find('[data-testid="tenko-session-interrupt"]').exists()).toBe(false)
      expect(btn(active, 'キャンセル')).toBeDefined()
      active.unmount()
      const held = await mountRow('interrupted')
      expect(held.find('[data-testid="tenko-session-resume"]').exists()).toBe(false)
      // 「中断で終了」は ③ でも出す
      expect(held.find('[data-testid="tenko-session-close"]').exists()).toBe(true)
      expect(btn(held, 'キャンセル')).toBeDefined()
      held.unmount()
      await withAction('interrupt')
    })
  })
})

describe('TenkoSessionActions — 中断で終了 (Refs yhonda-ohishi-alc/alc-app#676)', () => {
  beforeEach(() => {
    closeMock.mockReset()
    closeMock.mockImplementation(async () => ({}))
  })

  const closeBtn = (w: any) => w.find('[data-testid="tenko-session-close"]')
  const closedLabel = (w: any) => w.find('[data-testid="tenko-session-closed"]')

  it('未終了の中断は「再開」の右に「中断で終了」を出す。進行中・再開済みには出さない', async () => {
    const held = await mountSuspended(TenkoSessionActions, { props: { sessionId: 's1', status: 'interrupted', session: { resumed_by_name: null, resume_identity_method: null, interrupt_closed_at: null, interrupt_closed_by_name: null } } })
    const labels = held.findAll('button').map((b: any) => b.text())
    expect(labels).toEqual(['再開', '中断で終了', 'キャンセル'])
    held.unmount()

    const active = await mountSuspended(TenkoSessionActions, { props: { sessionId: 's1', status: 'identity_verified' } })
    expect(closeBtn(active).exists()).toBe(false)
    active.unmount()

    const resumed = await mountSuspended(TenkoSessionActions, { props: { sessionId: 's1', status: 'interrupted', session: { resumed_by_name: '運行 太郎', resume_identity_method: null } } })
    expect(closeBtn(resumed).exists()).toBe(false)
    resumed.unmount()
  })

  it('終えた中断は「中断で終了 (運行管理者: 氏名)」だけを出し、再開・終了・キャンセルを出さない', async () => {
    const w = await mountSuspended(TenkoSessionActions, {
      props: { sessionId: 's1', status: 'interrupted', session: { resumed_by_name: null, resume_identity_method: null, interrupt_closed_at: '2026-12-15T01:00:00Z', interrupt_closed_by_name: '運行 次郎' } },
    })
    expect(closedLabel(w).text()).toBe('中断で終了 (運行管理者: 運行 次郎)')
    expect(w.findAll('button')).toHaveLength(0)
    w.unmount()
  })

  it('③ 中止で自動で終えた中断 (氏名なし) は「中断で終了」だけを出す', async () => {
    const w = await mountSuspended(TenkoSessionActions, {
      props: { sessionId: 's1', status: 'interrupted', session: { resumed_by_name: null, resume_identity_method: null, interrupt_closed_at: '2026-12-15T01:00:00Z', interrupt_closed_by_name: null } },
    })
    expect(closedLabel(w).text()).toBe('中断で終了')
    expect(w.findAll('button')).toHaveLength(0)
    w.unmount()
  })

  it('押すと理由と氏名 (既定はログイン名) の欄を出し、終了で本文と tenko-monitor を送る', async () => {
    authUser.value = { name: '田中花子' }
    const w = await mountSuspended(TenkoSessionActions, { props: { sessionId: 's9', status: 'interrupted' } })
    await closeBtn(w).trigger('click')
    expect((w.find('[data-testid="close-by-name"]').element as HTMLInputElement).value).toBe('田中花子')
    // 取消で閉じる
    await btn(w, '取消').trigger('click')
    expect(w.find('[data-testid="close-by-name"]').exists()).toBe(false)

    await closeBtn(w).trigger('click')
    await w.find('[data-testid="close-reason"]').setValue(' 乗務せず帰宅 ')
    await w.find('[data-testid="close-by-name"]').setValue(' 鈴木 ')
    await w.find('[data-testid="tenko-session-close-confirm"]').trigger('click')
    await flush()
    expect(closeMock).toHaveBeenCalledWith('s9', { reason: '乗務せず帰宅', closed_by_name: '鈴木' }, 'tenko-monitor')
    expect(w.emitted('done')).toHaveLength(1)
    expect(w.find('[data-testid="tenko-action-done"]').text()).toBe('中断で終了しました')
    expect(w.find('[data-testid="close-by-name"]').exists()).toBe(false)

    // 理由が空なら reason を載せない
    await closeBtn(w).trigger('click')
    await w.find('[data-testid="tenko-session-close-confirm"]').trigger('click')
    await flush()
    expect(closeMock).toHaveBeenLastCalledWith('s9', { reason: undefined, closed_by_name: '田中花子' }, 'tenko-monitor')
    authUser.value = null
    w.unmount()
  })

  it('氏名が空なら終了ボタンは押せず、送らない (ログインしていなければ空から始まる)', async () => {
    const w = await mountSuspended(TenkoSessionActions, { props: { sessionId: 's1', status: 'interrupted' } })
    await closeBtn(w).trigger('click')
    const confirm = w.find('[data-testid="tenko-session-close-confirm"]')
    expect((w.find('[data-testid="close-by-name"]').element as HTMLInputElement).value).toBe('')
    expect(confirm.attributes('disabled')).toBeDefined()
    await w.find('[data-testid="close-by-name"]').setValue('   ')
    expect(confirm.attributes('disabled')).toBeDefined()
    await (w.vm as any).handleClose()
    expect(closeMock).not.toHaveBeenCalled()
    w.unmount()
  })

  it('失敗は error で返し、入力欄は開いたまま (Error でなければ既定の文)', async () => {
    const w = await mountSuspended(TenkoSessionActions, { props: { sessionId: 's1', status: 'interrupted' } })
    closeMock.mockRejectedValueOnce(new Error('この中断は終えられません'))
    await closeBtn(w).trigger('click')
    await w.find('[data-testid="close-by-name"]').setValue('鈴木')
    await w.find('[data-testid="tenko-session-close-confirm"]').trigger('click')
    await flush()
    expect(w.emitted('error')).toEqual([['この中断は終えられません']])
    expect(w.find('[data-testid="close-by-name"]').exists()).toBe(true)
    closeMock.mockRejectedValueOnce(null)
    await w.find('[data-testid="tenko-session-close-confirm"]').trigger('click')
    await flush()
    expect(w.emitted('error')![1]).toEqual(['中断の終了エラー'])
    w.unmount()
  })
})
