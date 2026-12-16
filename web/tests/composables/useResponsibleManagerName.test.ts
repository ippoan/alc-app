import { describe, it, expect, beforeEach } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { useResponsibleManagerName } from '~/composables/useResponsibleManagerName'
import { useManagerAuth } from '~/composables/useManagerAuth'

// 運行管理者の操作に記録する責任者の氏名 (ログイン名 → 生体で確かめた運行管理者。Refs yhonda-ohishi-alc/alc-app#676)

const authUser = ref<{ name?: string } | null>(null)
mockNuxtImport('useAuth', () => () => ({ user: authUser }))

describe('useResponsibleManagerName', () => {
  beforeEach(() => {
    authUser.value = null
    useManagerAuth().setManagerId(null)
  })

  it('ログイン名があればそれを (前後の空白を除いて) 使い、確かめた運行管理者より先にする', () => {
    authUser.value = { name: ' 管理 花子 ' }
    useManagerAuth().setVerifiedManager({ id: 'm1', name: '運行 一郎' })
    expect(useResponsibleManagerName().name.value).toBe('管理 花子')
  })

  it('ログイン名が無い・空白だけなら、生体で確かめた運行管理者の名前を使う', () => {
    useManagerAuth().setVerifiedManager({ id: 'm1', name: ' 運行 一郎 ' })
    const { name } = useResponsibleManagerName()
    expect(name.value).toBe('運行 一郎')
    authUser.value = { name: '  ' }
    expect(name.value).toBe('運行 一郎')
    authUser.value = {}
    expect(name.value).toBe('運行 一郎')
  })

  it('どちらも無ければ空。確かめていない控え (setManagerId だけ) は使わない', () => {
    useManagerAuth().setManagerId('m-unverified')
    const { name } = useResponsibleManagerName()
    expect(name.value).toBe('')
    useManagerAuth().setVerifiedManager({ id: 'm2', name: '  ' })
    expect(name.value).toBe('')
  })
})
