import { describe, it, expect, beforeEach } from 'vitest'
import plugin from '~/plugins/page-log.client'
import { resetPageLog } from '~/utils/page-log'
import { clearVeinLines, snapshotVeinLines } from '~/utils/vein-line-log'

describe('plugins/page-log.client', () => {
  beforeEach(() => {
    clearVeinLines()
    resetPageLog()
  })

  it('ルートが変わるたびに PC PAGE を 1 行出し、クエリ・ID は出さない', async () => {
    const router = useRouter()
    ;(plugin as unknown as () => void)()
    await router.isReady()
    await router.push('/login?token=secret')
    await router.push('/login?token=other')
    await router.push('/')
    await new Promise(r => setTimeout(r, 0))
    const text = snapshotVeinLines()
    expect(text).not.toContain('secret')
    expect(text).not.toContain('token')
    const lines = text.split('\n').map(l => l.replace(/^\d\d:\d\d:\d\d\.\d{3} /, ''))
    const login = lines.filter(l => l === 'PC PAGE login')
    expect(login).toHaveLength(1)
    expect(lines.every(l => l.startsWith('PC PAGE '))).toBe(true)
    expect(lines.at(-1)).toBe('PC PAGE index')
  })
})
