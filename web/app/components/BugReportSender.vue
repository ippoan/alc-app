<script setup lang="ts">
import { captureViewport } from '~/utils/device-screenshot'
import {
  BUG_REPORT_MAX_BYTES, BUG_REPORT_MAX_FILES, BUG_REPORT_MAX_IMAGES, bugReportAttachmentKind, bugReportPage, bugReportToken,
  imagesFromClipboard, sendBugReport, type BugReportChannel,
} from '~/utils/bug-report'
import { formatFileSize } from '~/utils/share-file'

/**
 * 全画面の右下の「報告 メール」「報告 LINE WORKS」(同じ部品を `channel` 違いで 2 回置く。`app.vue`)。
 * 押した瞬間の画面を自動で撮り、文字と一緒に送る (`utils/bug-report`。recorder が R2 に残し、
 * `mail` はシステム管理者へメールで、`lineworks` は報告者の LINE WORKS のグループ「alc報告 ○○」に届ける)。
 * 画像は貼り付け (Ctrl+V)・ファイル選択で足せる。「報告 メール」は、画像のほかのファイル (ログ・表など) も
 * 貼り付け・選択・ドラッグ＆ドロップで足せる。
 * 「報告 メール」は全画面に、「報告 LINE WORKS」は LINE WORKS でログインした人にだけ出す
 */
const props = defineProps<{ channel: BugReportChannel }>()
const LABELS: Record<BugReportChannel, { button: string, title: string, done: string }> = {
  mail: { button: '報告 メール', title: 'システム管理者にメールで報告', done: 'システム管理者にメールで報告しました' },
  lineworks: {
    button: '報告 LINE WORKS',
    title: 'LINE WORKS で報告 (alc報告 <名前> のグループに届きます)',
    done: 'LINE WORKS で報告しました',
  },
}
const label = computed(() => LABELS[props.channel])
const open = ref(false)
const capturing = ref(false)
const sending = ref(false)
const text = ref('')
/** ボタンの名前。携帯の幅では絵だけなので `aria-label` にも入れる */
const startLabel = computed(() => capturing.value ? '画面を撮っています...' : label.value.button)
const reporter = ref('')
const images = ref<{ blob: Blob, url: string }[]>([])
/** 画像のほかのファイル (「報告 メール」だけ) */
const files = shallowRef<File[]>([])
const isMail = computed(() => props.channel === 'mail')
const error = ref('')
const done = ref(false)
const fileInput = ref<HTMLInputElement | null>(null)
const attachmentInput = ref<HTMLInputElement | null>(null)

function addImages(blobs: Blob[]) {
  for (const blob of blobs) {
    if (images.value.length >= BUG_REPORT_MAX_IMAGES) {
      error.value = `画像は ${BUG_REPORT_MAX_IMAGES} 枚までです`
      return
    }
    images.value.push({ blob, url: URL.createObjectURL(blob) })
  }
}

/** 「報告 メール」に足す。画像は画像の並びへ、ほかはファイルの一覧へ。受け口が断るものは足さずに理由を出す */
function addAttachments(list: File[]) {
  error.value = ''
  for (const file of list) {
    const kind = bugReportAttachmentKind(file)
    const total = [...images.value.map(i => i.blob), ...files.value].reduce((sum, b) => sum + b.size, file.size)
    if (!kind) error.value = 'この種類のファイルは付けられません'
    else if (file.size === 0) error.value = '空のファイルは付けられません'
    else if (total > BUG_REPORT_MAX_BYTES) error.value = '添付が大きすぎます'
    else if (kind === 'image') addImages([file])
    else if (files.value.length >= BUG_REPORT_MAX_FILES) error.value = `ファイルは ${BUG_REPORT_MAX_FILES} 個までです`
    else files.value = [...files.value, file]
  }
}

function removeFile(i: number) {
  files.value = files.value.filter((_, n) => n !== i)
}

function removeImage(i: number) {
  URL.revokeObjectURL(images.value.splice(i, 1)[0]!.url)
}

function clearAttachments() {
  for (const img of images.value) URL.revokeObjectURL(img.url)
  images.value = []
  files.value = []
}

async function start() {
  error.value = ''
  done.value = false
  clearAttachments()
  capturing.value = true
  try {
    // 窓を開く前に撮る (窓が写らないように)
    addImages([await captureViewport()])
  }
  catch {
    error.value = '画面を撮れませんでした。画像は貼り付けかファイルで足せます'
  }
  finally {
    capturing.value = false
  }
  const name = useAuth().user.value?.name
  if (name && !reporter.value) reporter.value = name
  open.value = true
}

function close() {
  open.value = false
  clearAttachments()
  text.value = ''
  error.value = ''
}

const add = (list: File[]) => isMail.value ? addAttachments(list) : addImages(list)

function onPaste(e: ClipboardEvent) {
  const pasted = isMail.value ? Array.from(e.clipboardData?.files ?? []) : imagesFromClipboard(e.clipboardData)
  if (pasted.length === 0) return
  e.preventDefault()
  add(pasted)
}

function onFiles(e: Event) {
  const input = e.target as HTMLInputElement
  add(Array.from(input.files ?? []))
  input.value = ''
}

/** ファイルのドラッグだけを受ける (選んだ文字のドラッグは、今までどおり入力欄に入る) */
function onDrag(e: DragEvent) {
  if (!isMail.value || !e.dataTransfer?.types.includes('Files')) return
  e.preventDefault()
  if (e.type === 'drop') addAttachments(Array.from(e.dataTransfer.files))
}

async function send() {
  if (!text.value.trim()) {
    error.value = '内容を入力してください'
    return
  }
  sending.value = true
  error.value = ''
  try {
    const r = await sendBugReport(String(useRuntimeConfig().public.recorderUrl), await bugReportToken(props.channel), {
      channel: props.channel,
      text: text.value,
      reporter: reporter.value,
      images: images.value.map(i => i.blob),
      files: files.value,
      ...bugReportPage(),
    })
    if (r.ok) {
      close()
      done.value = true
      setTimeout(() => { done.value = false }, 4000)
    }
    else {
      error.value = `送れませんでした (${r.reason})`
    }
  }
  finally {
    sending.value = false
  }
}
</script>

<template>
  <div class="flex flex-col items-end">
    <div
      v-if="done"
      class="mb-1 rounded-lg shadow bg-green-50 border border-green-200 px-3 py-2 text-xs text-green-800"
      data-testid="bug-report-done"
    >
      {{ label.done }}
    </div>
    <button
      type="button"
      class="flex items-center gap-1.5 p-2 sm:px-3 sm:py-0 sm:w-48 sm:h-8 rounded-full shadow bg-white/90 border border-gray-200 hover:bg-gray-50 text-gray-600 text-xs font-medium transition-colors disabled:opacity-50"
      :disabled="capturing"
      :aria-label="startLabel"
      :title="startLabel"
      :data-testid="`bug-report-start-${channel}`"
      @click="start"
    >
      <!-- 携帯の幅では絵だけにする。2 つ並ぶと見分けが付かないので、LINE WORKS は吹き出しにする -->
      <svg v-if="channel === 'lineworks'" class="sm:hidden w-5 h-5 text-green-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
          d="M8 10h8M8 14h5M21 12a8 8 0 01-8 8H4l2.2-3.3A8 8 0 1121 12z" />
      </svg>
      <svg :class="['w-5 h-5 sm:w-3.5 sm:h-3.5 text-amber-600', channel === 'lineworks' && 'hidden sm:block']" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
          d="M12 9v3.75m0 3.75h.008M10.34 3.94L1.82 18a1.875 1.875 0 001.6 2.82h17.16a1.875 1.875 0 001.6-2.82L13.66 3.94a1.875 1.875 0 00-3.32 0z" />
      </svg>
      <span class="hidden sm:inline">{{ startLabel }}</span>
    </button>

    <Teleport to="body">
      <div
        v-if="open"
        class="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 p-4"
        data-testid="bug-report-dialog"
        @paste="onPaste"
        @dragover="onDrag"
        @drop="onDrag"
      >
        <div class="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-xl bg-white shadow-xl p-5 space-y-3">
          <h2 class="text-lg font-bold text-gray-900" data-testid="bug-report-title">{{ label.title }}</h2>
          <label class="block text-sm text-gray-700">
            内容 <span class="text-red-600">*</span>
            <textarea
              v-model="text"
              rows="5"
              maxlength="4000"
              class="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"
              placeholder="何をしたら、どうなったか"
              data-testid="bug-report-text"
            />
          </label>
          <label class="block text-sm text-gray-700">
            お名前 (任意)
            <input
              v-model="reporter"
              type="text"
              maxlength="100"
              class="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"
              data-testid="bug-report-reporter"
            >
          </label>
          <div>
            <p class="text-sm text-gray-700">画像 ({{ images.length }}/{{ BUG_REPORT_MAX_IMAGES }})<span class="text-xs text-gray-500"> — 貼り付け (Ctrl+V) でも足せます</span></p>
            <div class="mt-1 flex flex-wrap gap-2">
              <div v-for="(img, i) in images" :key="img.url" class="relative">
                <img :src="img.url" alt="添付する画像" class="h-24 rounded border border-gray-200 object-contain bg-gray-50" data-testid="bug-report-image">
                <button
                  type="button"
                  class="absolute -top-2 -right-2 w-6 h-6 rounded-full bg-gray-700 text-white text-xs"
                  aria-label="この画像を外す"
                  data-testid="bug-report-image-remove"
                  @click="removeImage(i)"
                >
                  ×
                </button>
              </div>
              <button
                v-if="images.length < BUG_REPORT_MAX_IMAGES"
                type="button"
                class="h-24 w-24 rounded border-2 border-dashed border-gray-300 text-xs text-gray-500 hover:bg-gray-50"
                data-testid="bug-report-add-image"
                @click="fileInput?.click()"
              >
                ＋ 画像を追加
              </button>
              <input ref="fileInput" type="file" accept="image/*" multiple class="hidden" data-testid="bug-report-file" @change="onFiles">
            </div>
          </div>
          <div v-if="isMail" data-testid="bug-report-attachments">
            <p class="text-sm text-gray-700">ファイル ({{ files.length }}/{{ BUG_REPORT_MAX_FILES }})<span class="text-xs text-gray-500"> — 貼り付け (Ctrl+V)・ドラッグでも足せます</span></p>
            <div v-for="(file, i) in files" :key="i" class="mt-1 flex items-center gap-2 text-sm text-gray-800" data-testid="bug-report-attachment">
              <span class="min-w-0 break-all">{{ file.name }}</span>
              <span class="shrink-0 text-xs text-gray-500">{{ formatFileSize(file.size) }}</span>
              <button
                type="button"
                class="shrink-0 w-6 h-6 rounded-full bg-gray-700 text-white text-xs"
                aria-label="このファイルを外す"
                data-testid="bug-report-attachment-remove"
                @click="removeFile(i)"
              >
                ×
              </button>
            </div>
            <button
              v-if="files.length < BUG_REPORT_MAX_FILES"
              type="button"
              class="mt-1 px-3 py-2 rounded border-2 border-dashed border-gray-300 text-xs text-gray-500 hover:bg-gray-50"
              data-testid="bug-report-add-attachment"
              @click="attachmentInput?.click()"
            >
              ＋ ファイルを追加
            </button>
            <input ref="attachmentInput" type="file" multiple class="hidden" data-testid="bug-report-attachment-input" @change="onFiles">
          </div>
          <p v-if="error" class="text-sm text-red-600" data-testid="bug-report-error">{{ error }}</p>
          <div class="flex justify-end gap-2 pt-1">
            <button type="button" class="px-4 py-2 rounded-lg bg-gray-100 hover:bg-gray-200 text-sm" data-testid="bug-report-cancel" @click="close">
              やめる
            </button>
            <button
              type="button"
              class="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium disabled:opacity-50"
              :disabled="sending"
              data-testid="bug-report-send"
              @click="send"
            >
              {{ sending ? '送信中...' : '送信' }}
            </button>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>
