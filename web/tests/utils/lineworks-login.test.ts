import { describe, it, expect } from 'vitest'
import { lineworksLoginUrl } from '~/utils/lineworks-login'

describe('lineworksLoginUrl', () => {
  it('auth-worker の LINE WORKS ログインへ、戻り先を同じ origin の役割の画面にして送る', () => {
    const url = lineworksLoginUrl('https://auth.example.test/', 'https://alc.example.test', 'user@example.test', 'manager')
    expect(url).toBe(
      'https://auth.example.test/oauth/lineworks/redirect?address=user%40example.test'
      + '&redirect_uri=https%3A%2F%2Falc.example.test%2F%3Frole%3Dmanager',
    )
  })

  it('auth-worker の URL が未設定なら本番の auth-worker を使う', () => {
    expect(lineworksLoginUrl('', 'https://alc.example.test', 'example.test', 'general'))
      .toMatch(/^https:\/\/auth\.ippoan\.org\/oauth\/lineworks\/redirect\?address=example\.test&redirect_uri=/)
  })
})
