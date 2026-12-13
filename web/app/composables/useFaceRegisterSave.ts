import { uploadFacePhoto, updateEmployeeFace } from '~/utils/api'
import { getFaceDescriptor } from '~/utils/face-db'
import { FACE_MODEL_VERSION } from '~/composables/useFaceDetection'
import { reportFaceEvent, type FaceLogContext } from '~/utils/face-event'

/**
 * 顔の登録 (`FaceAuth` の `registered`) の後の保存: 撮った写真を上げ、端末に覚えた顔の特徴量と
 * モデルの版を社員に書く (`PUT /api/employees/{id}/face`)。
 * 顔登録のページ (`pages/register.vue`) とハンバーガーの「顔の登録」(`FaceRegistration`) の 2 か所が使う。
 *
 * 失敗しても登録自体は済んでいる (特徴量は端末の face-db に入っている) ので、`uploadError` に理由を出すだけで投げない。
 * 保存の成否は `logContext` の画面の名前で顔の履歴へ送る (`kind: 'enroll'`、Refs ippoan/alc-app#975)。
 */
export function useFaceRegisterSave() {
  const uploading = ref(false)
  const uploadError = ref<string | null>(null)

  async function save(employeeId: string, snapshot: Blob | null, logContext: FaceLogContext): Promise<void> {
    uploading.value = true
    uploadError.value = null
    try {
      const url = snapshot ? await uploadFacePhoto(snapshot) : undefined
      const embedding = await getFaceDescriptor(employeeId)
      await updateEmployeeFace(employeeId, url, embedding ?? undefined, FACE_MODEL_VERSION)
      reportFaceEvent({ kind: 'enroll', result: 'success', employee_id: employeeId, screen: logContext.screen }, logContext.scope)
    } catch (e) {
      uploadError.value = e instanceof Error ? e.message : '顔写真アップロードエラー'
      reportFaceEvent({ kind: 'enroll', result: 'failure', employee_id: employeeId, screen: logContext.screen }, logContext.scope)
    } finally {
      uploading.value = false
    }
  }

  function reset(): void {
    uploadError.value = null
  }

  return { uploading: readonly(uploading), uploadError: readonly(uploadError), save, reset }
}
