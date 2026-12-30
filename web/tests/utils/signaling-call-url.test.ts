import { describe, expect, it } from 'vitest'
import { signalingCallUrl } from '~/utils/signaling-call-url'

describe('signalingCallUrl', () => {
  it.each([
    ['https://s.test', 'a+b', 'https://s.test/watchers?token=a%2Bb'],
    ['https://s.test/', null, 'https://s.test/watchers'],
    ['wss://s.test', 'jwt', 'https://s.test/watchers?token=jwt'],
    ['ws://localhost:8787/', 'jwt', 'http://localhost:8787/watchers?token=jwt'],
  ])('%s + %s', (base, token, url) => {
    expect(signalingCallUrl(base, '/watchers', token)).toBe(url)
  })
})
