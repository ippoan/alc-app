import { describe, it, expect } from 'vitest'
import { useRouter } from '#imports'

/** 旧パス `/admin/vein-auth-log` は認証の履歴 (`/admin/auth-log`) へ query ごと送る (Refs ippoan/alc-app#975) */
describe('pages/admin/vein-auth-log (旧パス)', () => {
  it('★ /admin/auth-log へ送り、query を引き継ぐ', async () => {
    const router = useRouter()
    await router.push('/admin/vein-auth-log?device_id=alarm%3A01&day=2026-12-01')
    expect(router.currentRoute.value.path).toBe('/admin/auth-log')
    expect(router.currentRoute.value.query).toEqual({ device_id: 'alarm:01', day: '2026-12-01' })
  })
})
