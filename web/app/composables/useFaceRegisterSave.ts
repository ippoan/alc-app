import { uploadFacePhoto, updateEmployeeFace } from '~/utils/api'
import { getFaceDescriptor } from '~/utils/face-db'
import { FACE_MODEL_VERSION } from '~/composables/useFaceDetection'

/**
 * 顔の登録 (`FaceAuth` の `registered`) の後の保存: 撮った写真を上げ、端末に覚えた顔の特徴量と
 * モデルの版を社員に書く (`PUT /api/employees/{id}/face`)。
 * 顔登録のページ (`pages/register.vue`) とハンバーガーの「顔の登録」(`FaceRegistration`) の 2 か所が使う。
 *
 * 失敗しても登録自体は済んでいる (特徴量は端末の face-db に入っている) ので、`uploadError` に理由を出すだけで投げない。
 */
export function useFaceRegisterSave() {
  const uploading = ref(false)
  const uploadError = ref<string | null>(null)

  async function save(employeeId: string, snapshot: Blob | null): Promise<void> {
    uploading.value = true
    uploadError.value = null
    try {
      const url = snapshot ? await uploadFacePhoto(snapshot) : undefined
      const embedding = await getFaceDescriptor(employeeId)
      await updateEmployeeFace(employeeId, url, embedding ?? undefined, FACE_MODEL_VERSION)
    } catch (e) {
      uploadError.value = e instanceof Error ? e.message : '顔写真アップロードエラー'
    } finally {
      uploading.value = false
    }
  }

  function reset(): void {
    uploadError.value = null
  }

  return { uploading: readonly(uploading), uploadError: readonly(uploadError), save, reset }
}
