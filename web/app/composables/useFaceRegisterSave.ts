import { uploadFacePhoto, updateEmployeeFace } from '~/utils/api'
import { getFaceDescriptor } from '~/utils/face-db'
import { FACE_MODEL_VERSION } from '~/composables/useFaceDetection'
import { reportFaceEvent, type FaceLogContext } from '~/utils/face-event'

/**
 * 顔の登録 (`FaceAuth` の `registered`) の後の保存: 撮った写真を上げ、端末に覚えた顔の特徴量と
 * モデルの版を社員に書く (`PUT /api/employees/{id}/face`)。
 * 顔登録のページ (`pages/register.vue`) とハンバーガーの「顔の登録」(`FaceRegistration`) の 2 か所が使う。
 *
 * 写真と特徴量は `logContext.scope` (画面の鍵) で送る。運行管理者席の画面はキオスクの鍵を持たないので、
 * scope を渡さないと送れない。
 *
 * 失敗しても投げず、`uploadError` に理由を出す。特徴量はこの端末の face-db に入っているので、
 * {@link retry} (画面の「再送信」) で同じ写真・同じ人のまま送り直せる。
 * 保存の成否は `logContext` の画面の名前で顔の履歴へ送る (`kind: 'enroll'`、Refs ippoan/alc-app#975)。
 */
export function useFaceRegisterSave() {
  const uploading = ref(false)
  const uploadError = ref<string | null>(null)
  /** 最後に送れなかった中身 (再送信で使う)。送れたら消す */
  let last: { employeeId: string; snapshot: Blob | null; logContext: FaceLogContext } | null = null

  async function save(employeeId: string, snapshot: Blob | null, logContext: FaceLogContext): Promise<void> {
    last = { employeeId, snapshot, logContext }
    uploading.value = true
    uploadError.value = null
    const scope = logContext.scope ?? 'default'
    try {
      const url = snapshot ? await uploadFacePhoto(snapshot, scope) : undefined
      const embedding = await getFaceDescriptor(employeeId)
      await updateEmployeeFace(employeeId, url, embedding ?? undefined, FACE_MODEL_VERSION, scope)
      last = null
      reportFaceEvent({ kind: 'enroll', result: 'success', employee_id: employeeId, screen: logContext.screen }, logContext.scope)
    } catch (e) {
      uploadError.value = e instanceof Error ? e.message : '顔写真アップロードエラー'
      reportFaceEvent({ kind: 'enroll', result: 'failure', employee_id: employeeId, screen: logContext.screen }, logContext.scope)
    } finally {
      uploading.value = false
    }
  }

  /** 送れなかった保存を同じ中身で送り直す。送るものが無い・送っている最中なら何もしない */
  async function retry(): Promise<void> {
    if (!last || uploading.value) return
    await save(last.employeeId, last.snapshot, last.logContext)
  }

  function reset(): void {
    uploadError.value = null
    last = null
  }

  return { uploading: readonly(uploading), uploadError: readonly(uploadError), save, retry, reset }
}
