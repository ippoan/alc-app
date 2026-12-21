import { getVeinStudyCheck, type VeinStudyCheckReply } from '~/utils/api'

/**
 * 管理者が端末へ出した命令 (`page_update`・`print_doc`・`printer_info`・指静脈の覚えの確かめ等) の返事を待つ。
 * `intervalMs` おきに最大 `maxTries` 回、命令の id で返事を読み ({@link getVeinStudyCheck})、終わった返事 (`done`) の中身を返す。
 * 返事が来なければ null。読むのに失敗したら投げる (文言は呼ぶ側が決める)
 */
export async function awaitKioskReply(
  commandId: string,
  intervalMs: number,
  maxTries: number,
): Promise<NonNullable<VeinStudyCheckReply['payload']> | null> {
  for (let i = 0; i < maxTries; i++) {
    await new Promise<void>(resolve => setTimeout(resolve, intervalMs))
    const reply = await getVeinStudyCheck(commandId)
    if (!reply.pending && reply.payload?.done) return reply.payload
  }
  return null
}
