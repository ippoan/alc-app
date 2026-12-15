<script setup lang="ts">
/**
 * 認証の履歴の一覧 (Refs ippoan/alc-app#953、顔は #975)。
 * 日付 (日本時間、既定は今日) を選ぶと、全端末の指静脈と顔の照合・登録を 1 つの表に時刻の古い順で並べる。
 * 列「方法」は指静脈か顔 (`method` が無い古いサーバーの行は指静脈)。顔が通らなかった行は補足に理由と一致度。
 * 照合のときの写真 (`photo_url`。顔は通らなかった回、指静脈は撮れた回すべて) があれば、行が見えたときに
 * 鍵付きの口で取って小さく出し (`AuthLogPhoto`)、押すと大きく出す。
 * 照合は失敗した回・指紋互換で通した回も載る (新しいサーバーだけ。古いサーバーは照合の記録だけを返し、それも同じ表に出る)。
 * 記録は alc-vein-worker の `GET /api/vein/auth-log` (90 日より古いものは消える)。
 *
 * 列「カメラ」: 端末を映すカメラ (`device_ids` に端末が入っている) の名前をボタンで並べ、押すとこの画面の上の窓
 * (`VeinCamRecModal`) でそのカメラを繋ぎ、記録の 10 秒前 (`camRecAt`) から録画を再生する。窓は 1 度に 1 つ。
 * カメラの一覧が読めなければ「-」だけ。
 *
 * ログイン・管理者の判定と `initApi` は**持たない** — 呼ぶ側 (`pages/admin/auth-log.vue` と
 * 管理画面のタブ) が済ませてから、管理者のときだけ出す。運行管理者の画面のタブは `scope="manager-device"`
 * (席の鍵で読む。管理者でログインしていればその鍵)。カメラの一覧も席の鍵の口で読む。
 */
import { getVeinAuthLog, listCamClipsCameras, listCamClipsCamerasForTenko, type AlertMailScope, type ApiVeinAuthLog } from '~/utils/api'
import type { CamClipsCameraSummary } from '~/utils/cam-clips'
import { camerasForEntry, camRecAt, deviceLabel, jstClock, jstToday, kindLabel, methodLabel, noteLabel, personLabel, resultLabel, screenLabel, sortByTime } from '~/utils/vein-auth-log'

const props = defineProps<{
  /** この端末だけに絞る */
  deviceId?: string
  /** 開いたときの日付 (YYYY-MM-DD)。未指定は今日 */
  initialDay?: string
  /** 読む鍵。運行管理者の画面は `'manager-device'` (既定は管理者) */
  scope?: AlertMailScope
}>()
const scope = computed<AlertMailScope>(() => props.scope ?? 'admin')

const today = jstToday()
const day = ref(props.initialDay || today)

const log = ref<ApiVeinAuthLog | null>(null)
const loading = ref(false)
const loadError = ref<string | null>(null)

/** 端末を映すカメラを引くための一覧。読めなければ空のまま (リンクを出さないだけ) */
const cameras = ref<CamClipsCameraSummary[]>([])

async function loadCameras(): Promise<void> {
  try {
    cameras.value = (await (scope.value === 'manager-device' ? listCamClipsCamerasForTenko() : listCamClipsCameras())).cameras
  }
  catch {
    cameras.value = []
  }
}

/** 開いているカメラの窓 (1 度に 1 つ) */
const camModal = ref<{ camera: CamClipsCameraSummary, recAt?: string } | null>(null)

function openCam(camera: CamClipsCameraSummary, at: string): void {
  camModal.value = { camera, recAt: camRecAt(at) ?? undefined }
}

const rows = computed(() => sortByTime(log.value?.entries ?? []))

/** 大きく出している照合のときの写真 */
const bigPhoto = ref<string | null>(null)

async function load(): Promise<void> {
  loading.value = true
  loadError.value = null
  bigPhoto.value = null
  try {
    log.value = await getVeinAuthLog({ day: day.value, deviceId: props.deviceId || undefined }, scope.value)
  }
  catch (e) {
    log.value = null
    loadError.value = `認証の履歴を読み込めませんでした: ${e instanceof Error ? e.message : String(e)}`
  }
  finally {
    loading.value = false
  }
}

watch(day, () => {
  void load()
})

onMounted(() => {
  void load()
  void loadCameras()
})

</script>

<template>
  <div class="space-y-4">
    <div class="flex flex-wrap items-center gap-3 rounded-2xl bg-white p-4 text-sm shadow-sm">
      <label class="flex items-center gap-2">
        日付
        <input v-model="day" data-testid="val-day" type="date" :max="today" class="rounded border px-2 py-1">
      </label>
      <span v-if="deviceId" data-testid="val-filtered" class="text-gray-600">この端末だけを表示中</span>
      <span v-if="loading" class="text-gray-500">読み込み中...</span>
    </div>

    <p v-if="loadError" data-testid="val-load-error" class="rounded-2xl bg-red-50 p-4 text-sm text-red-700">{{ loadError }}</p>

    <p v-else-if="log && rows.length === 0" data-testid="val-empty" class="rounded-2xl bg-white p-6 text-sm text-gray-600 shadow-sm">
      この日の認証の履歴はありません
    </p>

    <section v-else-if="log" class="rounded-2xl bg-white p-4 shadow-sm">
      <p data-testid="val-count" class="mb-2 text-sm text-gray-600">{{ rows.length }} 件</p>
      <div class="overflow-x-auto">
        <table class="w-full text-left text-sm">
          <thead>
            <tr class="border-b text-gray-500">
              <th class="whitespace-nowrap py-1 pr-4">時刻</th>
              <th class="whitespace-nowrap py-1 pr-4">端末</th>
              <th class="whitespace-nowrap py-1 pr-4">画面</th>
              <th class="whitespace-nowrap py-1 pr-4">方法</th>
              <th class="whitespace-nowrap py-1 pr-4">種類</th>
              <th class="whitespace-nowrap py-1 pr-4">名前</th>
              <th class="whitespace-nowrap py-1 pr-4">結果</th>
              <th class="whitespace-nowrap py-1 pr-4">カメラ</th>
              <th class="py-1">補足</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(e, i) in rows" :key="e.id ? `${e.method ?? 'vein'}:${e.id}` : i" data-testid="val-row" class="border-b last:border-0">
              <td class="whitespace-nowrap py-1 pr-4 tabular-nums">{{ jstClock(e.at) }}</td>
              <td class="py-1 pr-4">{{ deviceLabel(e) }}</td>
              <td data-testid="val-screen" class="py-1 pr-4">
                <template v-if="e.kind === 'enroll'">-</template>
                <template v-else>
                  <div>{{ screenLabel(e) }}</div>
                  <div v-if="e.page_url" data-testid="val-page-url" class="text-xs text-gray-400 break-all">{{ e.page_url }}</div>
                </template>
              </td>
              <td data-testid="val-method" class="whitespace-nowrap py-1 pr-4">{{ methodLabel(e) }}</td>
              <td class="whitespace-nowrap py-1 pr-4">{{ kindLabel(e) }}</td>
              <td class="py-1 pr-4">{{ personLabel(e) }}</td>
              <td class="whitespace-nowrap py-1 pr-4">{{ resultLabel(e.module_result) }}</td>
              <td data-testid="val-cameras" class="py-1 pr-4">
                <template v-if="camerasForEntry(cameras, e).length">
                  <button
                    v-for="c in camerasForEntry(cameras, e)"
                    :key="c.id"
                    type="button"
                    data-testid="val-camera-button"
                    class="mr-2 mb-1 whitespace-nowrap rounded border border-blue-600 px-2 py-0.5 text-blue-700 hover:bg-blue-50"
                    @click="openCam(c, e.at)"
                  >{{ c.name }}</button>
                </template>
                <template v-else>-</template>
              </td>
              <td class="py-1 text-gray-600">
                <div>{{ noteLabel(e) }}</div>
                <AuthLogPhoto
                  v-if="e.photo_url && e.id"
                  :method="e.method ?? 'vein'"
                  :id="e.id"
                  :scope="scope"
                  @open="bigPhoto = $event"
                />
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <p v-if="log?.more" data-testid="val-more" class="text-sm text-gray-600">1000 件を超えたため、先頭の 1000 件だけを表示しています</p>

    <div
      v-if="bigPhoto"
      data-testid="val-photo-big"
      class="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
      @click="bigPhoto = null"
    >
      <img :src="bigPhoto" alt="照合のときの写真" class="max-h-full max-w-full rounded-lg">
    </div>

    <VeinCamRecModal v-if="camModal" :camera="camModal.camera" :rec-at="camModal.recAt" @close="camModal = null" />
  </div>
</template>
