import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import TenkoSessionActions from '~/components/TenkoSessionActions.vue'
import { useManagerVitalsAction } from '~/composables/useManagerVitalsAction'
import { useManagerAuth } from '~/composables/useManagerAuth'
import { VITALS_CANCEL_REASON_DEFAULT, VITALS_CANCEL_ALTERNATIVE_DEFAULT } from '~/utils/vitals-cancel-texts'

// 点呼 1 件の中断・再開・取消 (運行管理者の点呼タブと点呼の一覧の行に置く部品)

const interruptMock = vi.fn(async (..._a: any[]) => ({}))
const resumeMock = vi.fn(async (..._a: any[]) => ({}))
const cancelMock = vi.fn(async (..._a: any[]) => ({}))
const closeMock = vi.fn(async (..._a: any[]) => ({}))
const settingsMock = vi.fn(async (): Promise<any> => ({ overdue_minutes: 60 }))
const listSessionsMock = vi.fn(async (..._a: any[]): Promise<any> => ({ sessions: [] }))
vi.mock('~/utils/api', async (importOriginal) => ({
  apiErrorMessage: (await importOriginal<typeof import('~/utils/api')>()).apiErrorMessage,
  listTenkoSessions: (...a: any[]) => listSessionsMock(...a),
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

  it('★ 運行管理者が再開した中断は「再開」の代わりに「再開済み (運行管理者: 氏名)」を出し、キャンセルは出さない (Refs yhonda-ohishi-alc/alc-app#676)', async () => {
    const w = await mountSuspended(TenkoSessionActions, {
      props: { sessionId: 's1', status: 'interrupted', session: { resumed_by_name: '運行 太郎', resume_identity_method: null } },
    })
    expect(w.find('[data-testid="tenko-session-resumed"]').text()).toBe('再開済み (運行管理者: 運行 太郎)')
    expect(btn(w, '再開')).toBeUndefined()
    expect(btn(w, 'キャンセル')).toBeUndefined()
    w.unmount()
  })

  it('★ 子の点呼で続けた親は「再開して続けた」だけを出す (再開・中断で終了・キャンセル・中断は出さない。Refs yhonda-ohishi-alc/alc-app#676)', async () => {
    for (const session of [
      { resumed_by_name: '運行 太郎', resume_identity_method: null, interrupt_closed_at: null, interrupt_closed_by_name: null, child_session_id: 'c1' },
      // サーバーが段階を返せばそれに従う (子の id が応答に無くても)
      { resumed_by_name: '運行 太郎', resume_identity_method: null, interrupt_closed_at: null, interrupt_closed_by_name: null, phase: 'continued' as const },
    ]) {
      const w = await mountSuspended(TenkoSessionActions, { props: { sessionId: 's1', status: 'interrupted', session } })
      expect(w.find('[data-testid="tenko-session-continued"]').text()).toBe('再開して続けた')
      expect(w.findAll('button')).toHaveLength(0)
      w.unmount()
    }
  })

  it('★ 判定待ちはキャンセルだけを出し、中断は出さない (サーバーが判定待ちの中断を 400 で断る。Refs yhonda-ohishi-alc/alc-app#676)', async () => {
    for (const props of [
      { sessionId: 's1', status: 'judgment_pending' },
      // サーバーが段階を返せばそれに従う
      { sessionId: 's1', status: 'judgment_pending', session: { resumed_by_name: null, resume_identity_method: null, interrupt_closed_at: null, interrupt_closed_by_name: null, phase: 'judgment_pending' as const } },
    ]) {
      const w = await mountSuspended(TenkoSessionActions, { props })
      expect(btn(w, '中断')).toBeUndefined()
      expect(w.find('[data-testid="tenko-session-interrupt"]').exists()).toBe(false)
      expect(btn(w, 'キャンセル')).toBeDefined()
      expect(btn(w, '再開')).toBeUndefined()
      w.unmount()
    }
  })

  it('★ 進行中は中断・キャンセルの両方を出す', async () => {
    for (const status of ['identity_verified', 'medical_pending']) {
      const w = await mountSuspended(TenkoSessionActions, { props: { sessionId: 's1', status } })
      expect(btn(w, '中断')).toBeDefined()
      expect(btn(w, 'キャンセル')).toBeDefined()
      w.unmount()
    }
  })

  it('★ 中断の段階 (中断中・再開済み・子で続けた・中断で終了) には中断を出さない', async () => {
    for (const session of [
      { resumed_by_name: null, resume_identity_method: null, interrupt_closed_at: null, interrupt_closed_by_name: null },
      { resumed_by_name: '運行 太郎', resume_identity_method: null, interrupt_closed_at: null, interrupt_closed_by_name: null },
      { resumed_by_name: null, resume_identity_method: null, interrupt_closed_at: null, interrupt_closed_by_name: null, child_session_id: 'c1' },
      { resumed_by_name: null, resume_identity_method: null, interrupt_closed_at: '2026-12-16T00:00:00Z', interrupt_closed_by_name: '運行 太郎' },
    ]) {
      const w = await mountSuspended(TenkoSessionActions, { props: { sessionId: 's1', status: 'interrupted', session } })
      expect(w.find('[data-testid="tenko-session-interrupt"]').exists()).toBe(false)
      w.unmount()
    }
  })

  it('★ 中断の欄を開いたまま判定待ちに変わったら欄を閉じ、キャンセルだけを出す', async () => {
    const w = await mountSuspended(TenkoSessionActions, { props: { sessionId: 's1', status: 'identity_verified' } })
    await btn(w, '中断').trigger('click')
    expect(w.find('input[placeholder="理由 (任意)"]').exists()).toBe(true)
    await w.setProps({ status: 'judgment_pending' })
    expect(w.find('input[placeholder="理由 (任意)"]').exists()).toBe(false)
    expect(btn(w, '中断')).toBeUndefined()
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
    authUser.value = { name: '鈴木' }
    const w = await mountSuspended(TenkoSessionActions, { props: { sessionId: 's1', status: 'interrupted' } })
    resumeMock.mockRejectedValueOnce(new Error('再開できません'))
    await btn(w, '再開').trigger('click')
    await w.find('input[placeholder="再開理由"]').setValue('復帰')
    await btn(w, '再開').trigger('click')
    await flush()
    expect(w.emitted('error')).toEqual([['再開できません']])
    expect(w.find('[data-testid="resume-by-name-fixed"]').exists()).toBe(true)
    await btn(w, '取消').trigger('click')
    authUser.value = null

    await w.setProps({ status: 'in_progress' })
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
    authUser.value = { name: '鈴木' }
    const w = await mountSuspended(TenkoSessionActions, { props: { sessionId: 's1', status: 'interrupted' } })
    resumeMock.mockRejectedValueOnce(null)
    await btn(w, '再開').trigger('click')
    await w.find('input[placeholder="再開理由"]').setValue('復帰')
    await btn(w, '再開').trigger('click')
    await flush()
    expect(w.emitted('error')).toEqual([['再開エラー']])
    authUser.value = null
    w.unmount()
  })
})

describe('TenkoSessionActions — 再開の氏名', () => {
  it('ログイン中の利用者名を書き換えられない表示で出し (入力欄は無い)、理由が空なら送らない', async () => {
    resumeMock.mockReset()
    authUser.value = { name: '田中花子' }
    const w = await mountSuspended(TenkoSessionActions, { props: { sessionId: 's1', status: 'interrupted' } })
    await btn(w, '再開').trigger('click')
    expect(w.find('[data-testid="resume-by-name"]').exists()).toBe(false)
    expect(w.findAll('input').map((i: any) => i.attributes('placeholder'))).toEqual(['再開理由'])
    expect(w.find('[data-testid="resume-by-name-fixed"]').text()).toBe('運行管理者: 田中花子')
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
      authUser.value = { name: '鈴木' }
      await btn(w, '再開').trigger('click')
      await w.find('input[placeholder="再開理由"]').setValue('復帰')
      await btn(w, '再開').trigger('click')
      await vi.advanceTimersByTimeAsync(0)
      expect(done(w).text()).toBe('再開しました')
      authUser.value = null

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
        expect(btn(held, 'キャンセル')).toBeUndefined()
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
      expect(btn(held, 'キャンセル')).toBeUndefined()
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

  it('未終了の中断は「再開」と「中断で終了」だけを出す (キャンセルは出さない)。進行中・再開済みには出さない', async () => {
    const held = await mountSuspended(TenkoSessionActions, { props: { sessionId: 's1', status: 'interrupted', session: { resumed_by_name: null, resume_identity_method: null, interrupt_closed_at: null, interrupt_closed_by_name: null } } })
    const labels = held.findAll('button').map((b: any) => b.text())
    expect(labels).toEqual(['再開', '中断で終了'])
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

  const held = (session: Record<string, unknown> = {}) => mountSuspended(TenkoSessionActions, {
    props: { sessionId: 's9', status: 'interrupted', session: { resumed_by_name: null, resume_identity_method: null, interrupt_closed_at: null, interrupt_closed_by_name: null, ...session } as any },
  })
  const field = (w: any, id: string) => w.find(`[data-testid="${id}"]`)
  const submit = (w: any) => field(w, 'close-submit')
  const optionValues = (w: any, id: string) => field(w, id).findAll('option').map((o: any) => o.attributes('value'))

  it('押すと入力欄を開き、理由・代替措置がそろうまで送れない。送る本文に理由・代替措置・氏名 (表示のログイン名) の 3 つが入る', async () => {
    authUser.value = { name: ' 田中花子 ' }
    const w = await held()
    await closeBtn(w).trigger('click')
    await flush()
    expect(closeMock).not.toHaveBeenCalled()
    // 理由の欄に初期値は入れない。氏名はログイン名を書き換えられない表示で出す (入力欄は理由・代替措置の 2 つだけ)
    expect((field(w, 'close-reason').element as HTMLInputElement).value).toBe('')
    expect(field(w, 'close-by-name').exists()).toBe(false)
    expect(w.findAll('input').map((i: any) => i.attributes('data-testid'))).toEqual(['close-reason', 'close-alternative'])
    expect(field(w, 'close-by-name-fixed').text()).toBe('運行管理者: 田中花子')
    expect(submit(w).attributes('disabled')).toBeDefined()
    await field(w, 'close-reason').setValue(' 体調不良 ')
    expect(submit(w).attributes('disabled')).toBeDefined()
    await field(w, 'close-alternative').setValue(' 別の運転者に交代 ')
    expect(submit(w).attributes('disabled')).toBeUndefined()
    await submit(w).trigger('click')
    await flush()
    expect(closeMock).toHaveBeenCalledWith('s9', { reason: '体調不良', alternative_measure: '別の運転者に交代', closed_by_name: '田中花子' }, 'tenko-monitor')
    expect(w.emitted('done')).toHaveLength(1)
    expect(field(w, 'close-reason').exists()).toBe(false)
    expect(w.find('[data-testid="tenko-action-done"]').text()).toBe('中断で終了しました')
    authUser.value = null
    w.unmount()
  })

  it('取消で欄を閉じる (送らない)', async () => {
    const w = await held()
    await closeBtn(w).trigger('click')
    await field(w, 'close-dismiss').trigger('click')
    expect(field(w, 'close-reason').exists()).toBe(false)
    expect(closeMock).not.toHaveBeenCalled()
    w.unmount()
  })

  it('候補は欄を開いたときに 1 回だけ引く。判定結果・③ 中止の文 (設定が空なら既定文)・終えた中断の理由・代替措置を新しい順・重複なしで', async () => {
    listSessionsMock.mockReset()
    listSessionsMock.mockResolvedValue({
      sessions: [
        { interrupt_close_reason: '古い理由', alternative_measure: '古い措置', interrupt_closed_at: '2026-12-01T00:00:00Z' },
        { interrupt_close_reason: ' 新しい理由 ', alternative_measure: '新しい措置', interrupt_closed_at: '2026-12-10T00:00:00Z' },
        { interrupt_close_reason: '新しい理由', alternative_measure: null, interrupt_closed_at: '2026-12-05T00:00:00Z' },
        // 理由が空の行 (まだ終えていない中断・古い記録) は候補にしない
        { interrupt_close_reason: null, alternative_measure: '混ぜない', interrupt_closed_at: null },
        { interrupt_close_reason: '  ', alternative_measure: '混ぜない', interrupt_closed_at: null },
        // 時刻の無い古い記録はいちばん後ろ
        { interrupt_close_reason: '時刻なし', alternative_measure: '時刻なし措置' },
      ],
    })
    const w = await held({ safety_judgment: { status: 'fail', failed_items: ['temperature', 'systolic'], judged_at: '', medical_diffs: null } })
    expect(listSessionsMock).not.toHaveBeenCalled()
    await closeBtn(w).trigger('click')
    await flush()
    expect(listSessionsMock).toHaveBeenCalledTimes(1)
    // 中断で終了したものだけを引く (Refs yhonda-ohishi-alc/alc-app#676)
    expect(listSessionsMock).toHaveBeenCalledWith({ status: 'interrupted', phase: 'interrupt_closed', per_page: 100 }, 'tenko-monitor')
    expect(optionValues(w, 'close-reason-options')).toEqual(['体温・収縮期血圧が許容外', VITALS_CANCEL_REASON_DEFAULT, '新しい理由', '古い理由', '時刻なし'])
    expect(optionValues(w, 'close-alternative-options')).toEqual([VITALS_CANCEL_ALTERNATIVE_DEFAULT, '新しい措置', '古い措置', '時刻なし措置'])
    // 欄と候補は行ごとに結ぶ (同じ画面に何行も並ぶ)
    expect(field(w, 'close-reason').attributes('list')).toBe('close-reason-options-s9')
    expect(field(w, 'close-reason-options').attributes('id')).toBe('close-reason-options-s9')
    expect(field(w, 'close-alternative').attributes('list')).toBe('close-alternative-options-s9')
    w.unmount()
    listSessionsMock.mockReset()
    listSessionsMock.mockResolvedValue({ sessions: [] })
  })

  it('候補は各 20 件まで。判定が無い・不合格項目が無ければ判定結果は候補に出さない', async () => {
    listSessionsMock.mockResolvedValueOnce({
      sessions: Array.from({ length: 25 }, (_, i) => ({
        interrupt_close_reason: `理由${i}`, alternative_measure: `措置${i}`, interrupt_closed_at: `2026-12-${String(i + 1).padStart(2, '0')}T00:00:00Z`,
      })),
    })
    const w = await held({ safety_judgment: { status: 'pass', failed_items: [], judged_at: '', medical_diffs: null } })
    await closeBtn(w).trigger('click')
    await flush()
    // 前回までの入力は各 20 件 + ③ 中止の文 1 件
    const reasons = optionValues(w, 'close-reason-options')
    expect(reasons).toHaveLength(21)
    expect(reasons.slice(0, 2)).toEqual([VITALS_CANCEL_REASON_DEFAULT, '理由24'])
    expect(optionValues(w, 'close-alternative-options')).toHaveLength(21)
    w.unmount()
  })

  it('候補が取れなくても入力して送れる', async () => {
    listSessionsMock.mockRejectedValueOnce(new Error('network'))
    authUser.value = { name: '田中' }
    const w = await held()
    await closeBtn(w).trigger('click')
    await flush()
    // 前回までの入力が取れなくても ③ 中止の文 (既定文) は出す
    expect(optionValues(w, 'close-reason-options')).toEqual([VITALS_CANCEL_REASON_DEFAULT])
    expect(optionValues(w, 'close-alternative-options')).toEqual([VITALS_CANCEL_ALTERNATIVE_DEFAULT])
    await field(w, 'close-reason').setValue('体調不良')
    await field(w, 'close-alternative').setValue('交代')
    await submit(w).trigger('click')
    await flush()
    expect(closeMock).toHaveBeenCalledWith('s9', { reason: '体調不良', alternative_measure: '交代', closed_by_name: '田中' }, 'tenko-monitor')
    authUser.value = null
    w.unmount()
  })

  it('③ 中止の文は企業設定が ③ 以外でもいつも候補に入れる。設定の文があればそれ (前回までの入力と重複しない)', async () => {
    // 開く前に読む (行の描画で ① / ② の設定を読ませておく)
    await useManagerVitalsAction().load()
    settingsMock.mockResolvedValueOnce({
      overdue_minutes: 60, vitals_out_of_range_action: 'auto_remote',
      vitals_cancel_reason: ' 体温が高いので中止 ', vitals_cancel_alternative_measure: '別の運転者に交代',
    })
    listSessionsMock.mockResolvedValueOnce({
      sessions: [{ interrupt_close_reason: '体温が高いので中止', alternative_measure: '別の運転者に交代', interrupt_closed_at: '2026-12-10T00:00:00Z' },
        { interrupt_close_reason: '体調不良', alternative_measure: '翌日に延期', interrupt_closed_at: '2026-12-09T00:00:00Z' }],
    })
    const w = await held()
    settingsMock.mockClear()
    await closeBtn(w).trigger('click')
    await flush()
    expect(settingsMock).toHaveBeenCalledTimes(1)
    expect(optionValues(w, 'close-reason-options')).toEqual(['体温が高いので中止', '体調不良'])
    expect(optionValues(w, 'close-alternative-options')).toEqual(['別の運転者に交代', '翌日に延期'])
    w.unmount()
  })

  it('設定の文が空白だけなら既定文、設定が読めなくても既定文だけを入れて送れる', async () => {
    authUser.value = { name: '田中' }
    const w = await held()
    settingsMock.mockReset()
    settingsMock.mockResolvedValueOnce({ overdue_minutes: 60, vitals_cancel_reason: '  ', vitals_cancel_alternative_measure: null })
    await closeBtn(w).trigger('click')
    await flush()
    expect(optionValues(w, 'close-reason-options')).toEqual([VITALS_CANCEL_REASON_DEFAULT])
    expect(optionValues(w, 'close-alternative-options')).toEqual([VITALS_CANCEL_ALTERNATIVE_DEFAULT])
    await field(w, 'close-dismiss').trigger('click')

    settingsMock.mockRejectedValueOnce(new Error('network'))
    await closeBtn(w).trigger('click')
    await flush()
    expect(optionValues(w, 'close-reason-options')).toEqual([VITALS_CANCEL_REASON_DEFAULT])
    expect(optionValues(w, 'close-alternative-options')).toEqual([VITALS_CANCEL_ALTERNATIVE_DEFAULT])
    await field(w, 'close-reason').setValue('体調不良')
    await field(w, 'close-alternative').setValue('交代')
    await submit(w).trigger('click')
    await flush()
    expect(closeMock).toHaveBeenCalledWith('s9', { reason: '体調不良', alternative_measure: '交代', closed_by_name: '田中' }, 'tenko-monitor')
    settingsMock.mockReset()
    settingsMock.mockImplementation(async () => ({ overdue_minutes: 60 }))
    authUser.value = null
    w.unmount()
  })

  it('400 はサーバーの文言を出す。読めなければ Error の文、Error でなければ既定の文', async () => {
    authUser.value = { name: '田中' }
    const w = await held()
    await closeBtn(w).trigger('click')
    await field(w, 'close-reason').setValue('体調不良')
    await field(w, 'close-alternative').setValue('交代')
    closeMock.mockRejectedValueOnce(new Error('API error 400: {"error":"reason_and_alternative_required","message":"理由と代替措置を入れてください"}'))
    await submit(w).trigger('click')
    await flush()
    expect(w.emitted('error')).toEqual([['理由と代替措置を入れてください']])
    expect(w.find('[data-testid="tenko-action-error"]').text()).toBe('理由と代替措置を入れてください')
    // 欄は開いたまま
    expect(field(w, 'close-reason').exists()).toBe(true)
    closeMock.mockRejectedValueOnce(new Error('この中断は終えられません'))
    await submit(w).trigger('click')
    await flush()
    expect(w.emitted('error')![1]).toEqual(['この中断は終えられません'])
    closeMock.mockRejectedValueOnce(null)
    await submit(w).trigger('click')
    await flush()
    expect(w.emitted('error')![2]).toEqual(['中断の終了エラー'])
    authUser.value = null
    w.unmount()
  })
})

describe('TenkoSessionActions — 責任者の氏名 (ログイン名 → 生体で確かめた運行管理者。Refs yhonda-ohishi-alc/alc-app#676)', () => {
  beforeEach(() => {
    closeMock.mockReset()
    closeMock.mockImplementation(async () => ({}))
    resumeMock.mockReset()
    authUser.value = null
    useManagerAuth().setManagerId(null)
  })

  const field = (w: any, id: string) => w.find(`[data-testid="${id}"]`)
  const mountHeld = () => mountSuspended(TenkoSessionActions, { props: { sessionId: 's5', status: 'interrupted' } })

  it('ログイン名が無ければ、生体で確かめた運行管理者の名前を書き換えられない表示で使う (中断で終了)', async () => {
    useManagerAuth().setVerifiedManager({ id: 'm1', name: '運行 一郎' })
    const w = await mountHeld()
    await field(w, 'tenko-session-close').trigger('click')
    expect(field(w, 'close-by-name').exists()).toBe(false)
    expect(field(w, 'close-by-name-fixed').text()).toBe('運行管理者: 運行 一郎')
    await field(w, 'close-reason').setValue('体調不良')
    await field(w, 'close-alternative').setValue('交代')
    await field(w, 'close-submit').trigger('click')
    await flush()
    expect(closeMock).toHaveBeenCalledWith('s5', { reason: '体調不良', alternative_measure: '交代', closed_by_name: '運行 一郎' }, 'tenko-monitor')
    w.unmount()
  })

  it('ログイン名が無ければ、生体で確かめた運行管理者の名前で再開する', async () => {
    useManagerAuth().setVerifiedManager({ id: 'm1', name: '運行 一郎' })
    const w = await mountHeld()
    await field(w, 'tenko-session-resume').trigger('click')
    expect(field(w, 'resume-by-name').exists()).toBe(false)
    expect(field(w, 'resume-by-name-fixed').text()).toBe('運行管理者: 運行 一郎')
    await w.find('input[placeholder="再開理由"]').setValue('復帰')
    await field(w, 'resume-submit').trigger('click')
    await flush()
    expect(resumeMock).toHaveBeenCalledWith('s5', { reason: '復帰', resumed_by_name: '運行 一郎' }, 'tenko-monitor')
    w.unmount()
  })

  it('ログイン名があればそれを先に使う (書き換えられない表示で、本文にその名前が入る)', async () => {
    authUser.value = { name: '管理 花子' }
    useManagerAuth().setVerifiedManager({ id: 'm1', name: '運行 一郎' })
    const w = await mountHeld()
    await field(w, 'tenko-session-resume').trigger('click')
    expect(field(w, 'resume-by-name').exists()).toBe(false)
    expect(field(w, 'resume-by-name-fixed').text()).toBe('運行管理者: 管理 花子')
    await w.find('input[placeholder="再開理由"]').setValue('復帰')
    await field(w, 'resume-submit').trigger('click')
    await flush()
    expect(resumeMock).toHaveBeenCalledWith('s5', { reason: '復帰', resumed_by_name: '管理 花子' }, 'tenko-monitor')
    w.unmount()
  })

  it('どちらも無ければ (確かめていない控えだけ) 送れず、本人確認を促す (再開・中断で終了)', async () => {
    // 端末の控え (Android の残り・last_login) は setManagerId だけで入る — 氏名には使わない
    useManagerAuth().setManagerId('m-unverified')
    const w = await mountHeld()
    await field(w, 'tenko-session-resume').trigger('click')
    expect(field(w, 'resume-needs-manager').text()).toBe('運行管理者の本人確認をしてください')
    await w.find('input[placeholder="再開理由"]').setValue('復帰')
    expect(field(w, 'resume-submit').attributes('disabled')).toBeDefined()
    await (w.vm as any).handleResume()
    expect(resumeMock).not.toHaveBeenCalled()
    await w.findAll('button').find((b: any) => b.text() === '取消').trigger('click')

    await field(w, 'tenko-session-close').trigger('click')
    expect(field(w, 'close-needs-manager').text()).toBe('運行管理者の本人確認をしてください')
    await field(w, 'close-reason').setValue('体調不良')
    await field(w, 'close-alternative').setValue('交代')
    expect(field(w, 'close-submit').attributes('disabled')).toBeDefined()
    // 開いたまま確かめれば、その名前で送れる
    useManagerAuth().setVerifiedManager({ id: 'm2', name: '運行 二郎' })
    await flush()
    expect(field(w, 'close-by-name-fixed').text()).toBe('運行管理者: 運行 二郎')
    expect(field(w, 'close-submit').attributes('disabled')).toBeUndefined()
    w.unmount()
  })
})
