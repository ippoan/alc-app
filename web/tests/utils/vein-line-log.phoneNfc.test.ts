import { expect, it } from 'vitest'
import { clearVeinLines, recordVeinLine, snapshotVeinLines } from '~/utils/vein-line-log'

it('★ 携帯の答え (EVT PHONE の 50 桁) は、診断ログで値も署名も伏せる (Refs ippoan/alc-app#1250)', () => {
  clearVeinLines()
  recordVeinLine('EVT PHONE 00112233445566775a010203041a664f74fa377b48d065d762')
  expect(snapshotVeinLines()).toMatch(/ EVT PHONE <hex 25 B>$/)
  clearVeinLines()
})
