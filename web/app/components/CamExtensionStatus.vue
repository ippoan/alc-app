<script setup lang="ts">
// 点呼画面の「カメラ配信」: この端末の alc-cam 拡張の状態を 1 行で出し、押すと詳細と操作 (useCamExtension)。
// 目立たせない: カメラが 1 台も無い PC (運行管理者席など。拡張 0.5.4〜 は普通の色で返す) は小さなアイコンだけ (押すと詳細)。
// パソコンの Chrome で拡張が入っていない PC は、小さなアイコンだけ出し、押すと入れ方 (MSI のリンク) を出す
// (画面共有のマウス操作・拠点カメラの配信に使う)。Chrome 以外・スマホ・タブレットでは何も出さない。
// 乗務員も触れる画面なので「停止」は確かめてから送る。詳細は外側のクリック・Esc・× でも閉じる (≡ メニューと同じ作法)。
import { rankLabel, summaryLabel, tokenLabel, updateLabel, useCamExtension, viewersLabel, type CamLabel } from '~/composables/useCamExtension'
import { ALC_CAM_MSI_URL, ALC_CAM_MSI_X86_URL, isDesktopChrome } from '~/utils/alc-cam-extension'

const { supported, found, status, busy, result, control } = useCamExtension()

/** パソコンの Chrome (表示後に決める) */
const desktopChrome = ref(false)
onMounted(() => {
  desktopChrome.value = isDesktopChrome()
})
/** 拡張が入っていない (送る口が無い = 拡張が 1 つも許していない・拡張が答えない・古い) パソコンの Chrome */
const missing = computed(() => desktopChrome.value && (!supported || found.value === false))

const open = ref(false)
const confirmStop = ref(false)
const rootRef = ref<HTMLElement | null>(null)

const summary = computed(() => (status.value ? summaryLabel(status.value) : null))
/** 担当カメラが無く、警告でもない (カメラの無い PC): 1 行の代わりに小さなアイコン */
const compact = computed(() => !!status.value && !status.value.assigned && summary.value?.[1] !== 'warn')

const rows = computed<{ label: string, value: CamLabel }[]>(() => {
  const st = status.value
  if (!st) return []
  const rank = rankLabel(st)
  return [
    { label: '版', value: [`拡張 v${st.version}${st.hostVersion ? `・host v${st.hostVersion}` : ''}`, ''] },
    { label: '鍵', value: tokenLabel(st) },
    { label: '担当カメラ', value: st.assigned ? [`${st.assigned.name} (${st.assigned.id})`, st.config[1]] : st.config },
    ...(rank ? [{ label: '配信の順位', value: rank }] : []),
    { label: 'host', value: st.host },
    { label: 'シグナリング', value: st.signal },
    { label: '見る人・映像', value: viewersLabel(st) },
    { label: 'カメラ', value: st.camera },
    { label: 'host 更新', value: updateLabel(st) },
  ]
})

const toneClass = (cls: string) => (cls === 'ok' ? 'text-green-700' : cls === 'warn' ? 'text-amber-700' : 'text-gray-700')

function toggle() {
  open.value = !open.value
  confirmStop.value = false
}

function close() {
  open.value = false
  confirmStop.value = false
}

function onDocClick(e: Event) {
  if (open.value && !rootRef.value?.contains(e.target as Node)) close()
}
function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') close()
}
onMounted(() => {
  document.addEventListener('click', onDocClick)
  document.addEventListener('keydown', onKeydown)
})
onUnmounted(() => {
  document.removeEventListener('click', onDocClick)
  document.removeEventListener('keydown', onKeydown)
})

async function run(action: 'start' | 'stop' | 'update_check' | 'refetch') {
  confirmStop.value = false
  await control(action)
}
</script>

<template>
  <!-- 置き場所はロールタブ行 (更新ボタンの横)。アイコンは行の中に並び、1 行の要約は次の行へ折り返して全幅 -->
  <div
    v-if="found && status && summary"
    ref="rootRef"
    class="relative"
    :class="compact ? 'shrink-0' : 'basis-full'"
    data-testid="cam-ext-status"
  >
    <div v-if="compact" class="flex justify-end">
      <button
        class="p-1 rounded-md text-gray-300 hover:text-gray-500 hover:bg-gray-100 transition-colors"
        :title="`カメラ配信: ${summary[0]}`"
        :aria-label="`カメラ配信: ${summary[0]}`"
        :aria-expanded="open ? 'true' : 'false'"
        data-testid="cam-ext-icon"
        @click="toggle"
      >
        <svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" aria-hidden="true">
          <path stroke-linecap="round" stroke-linejoin="round" d="M15 10l4.553-2.276A1 1 0 0121 8.618v6.764a1 1 0 01-1.447.894L15 14M5 18h8a2 2 0 002-2V8a2 2 0 00-2-2H5a2 2 0 00-2 2v8a2 2 0 002 2z" />
        </svg>
      </button>
    </div>
    <button
      v-else
      class="w-full flex items-center gap-2 text-xs text-left px-2 py-1 rounded-md hover:bg-gray-100 transition-colors"
      :aria-expanded="open ? 'true' : 'false'"
      data-testid="cam-ext-summary"
      @click="toggle"
    >
      <span class="w-2 h-2 rounded-full shrink-0" :class="summary[1] === 'ok' ? 'bg-green-500' : summary[1] === 'warn' ? 'bg-amber-500' : 'bg-gray-300'" />
      <span class="text-gray-500 shrink-0">カメラ配信:</span>
      <span class="truncate" :class="toneClass(summary[1])">{{ summary[0] }}</span>
    </button>

    <div
      v-if="open"
      class="absolute top-full mt-1 z-40 bg-white rounded-xl shadow-lg border p-4"
      :class="compact ? 'right-0 w-80 max-w-[calc(100vw-2rem)]' : 'left-0 right-0'"
      data-testid="cam-ext-detail"
    >
      <button
        class="absolute top-2 right-2 p-1 rounded-md text-gray-400 hover:text-gray-700 hover:bg-gray-100"
        aria-label="閉じる"
        data-testid="cam-ext-close"
        @click="close"
      >
        <svg class="w-5 h-5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12" />
        </svg>
      </button>
      <dl class="grid grid-cols-[7rem_1fr] gap-x-3 gap-y-1 text-sm mb-4">
        <template v-for="row in rows" :key="row.label">
          <dt class="text-gray-500">{{ row.label }}</dt>
          <dd :class="toneClass(row.value[1])">{{ row.value[0] }}</dd>
        </template>
        <template v-if="status.lastError">
          <dt class="text-gray-500">直近のエラー</dt>
          <dd class="text-red-600" data-testid="cam-ext-error">{{ status.lastError.message }}</dd>
        </template>
      </dl>

      <div v-if="confirmStop" class="bg-red-50 border border-red-200 rounded-lg p-3 mb-3 text-sm" data-testid="cam-ext-confirm">
        <p class="text-red-700 mb-2">カメラ配信を止めますか? 見ている人の映像が切れ、「開始」を押すまで配信しません。</p>
        <div class="flex gap-2">
          <button
            class="px-3 py-1.5 bg-red-600 text-white rounded-lg hover:bg-red-700"
            data-testid="cam-ext-confirm-stop"
            @click="run('stop')"
          >
            止める
          </button>
          <button
            class="px-3 py-1.5 bg-gray-200 text-gray-700 rounded-lg hover:bg-gray-300"
            data-testid="cam-ext-confirm-cancel"
            @click="confirmStop = false"
          >
            やめる
          </button>
        </div>
      </div>

      <div class="flex flex-wrap gap-2">
        <button
          class="px-4 py-2 rounded-lg text-sm font-medium transition-colors disabled:opacity-50"
          :class="status.enabled ? 'bg-red-100 text-red-700 hover:bg-red-200' : 'bg-blue-600 text-white hover:bg-blue-700'"
          :disabled="busy !== null"
          data-testid="cam-ext-toggle"
          @click="status.enabled ? (confirmStop = true) : run('start')"
        >
          {{ status.enabled ? '停止' : '開始' }}
        </button>
        <button
          class="px-4 py-2 bg-gray-100 text-gray-700 rounded-lg text-sm hover:bg-gray-200 transition-colors disabled:opacity-50"
          :disabled="busy !== null"
          data-testid="cam-ext-update"
          @click="run('update_check')"
        >
          更新確認
        </button>
        <button
          class="px-4 py-2 bg-gray-100 text-gray-700 rounded-lg text-sm hover:bg-gray-200 transition-colors disabled:opacity-50"
          :disabled="busy !== null"
          data-testid="cam-ext-refetch"
          @click="run('refetch')"
        >
          担当カメラを取り直す
        </button>
      </div>

      <p
        v-if="result"
        class="text-sm mt-3"
        :class="result.ok ? 'text-green-600' : 'text-red-600'"
        data-testid="cam-ext-result"
      >
        {{ result.message }}
      </p>
    </div>
  </div>

  <!-- 拡張が入っていないパソコンの Chrome: 小さなアイコンだけ。押すと入れ方 -->
  <div v-else-if="missing" ref="rootRef" class="relative shrink-0" data-testid="cam-ext-missing">
    <button
      class="p-1 rounded-md text-gray-300 hover:text-gray-500 hover:bg-gray-100 transition-colors"
      title="拡張 alc-cam が入っていません (押すと入れ方)"
      aria-label="拡張 alc-cam が入っていません (押すと入れ方)"
      :aria-expanded="open ? 'true' : 'false'"
      data-testid="cam-ext-missing-icon"
      @click="toggle"
    >
      <svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" aria-hidden="true">
        <path stroke-linecap="round" stroke-linejoin="round" d="M11 4a2 2 0 114 0v1a1 1 0 001 1h3a1 1 0 011 1v3a1 1 0 01-1 1h-1a2 2 0 100 4h1a1 1 0 011 1v3a1 1 0 01-1 1h-3a1 1 0 01-1-1v-1a2 2 0 10-4 0v1a1 1 0 01-1 1H7a1 1 0 01-1-1v-3a1 1 0 00-1-1H4a2 2 0 110-4h1a1 1 0 001-1V7a1 1 0 011-1h3a1 1 0 001-1V4z" />
      </svg>
    </button>

    <div
      v-if="open"
      class="absolute right-0 top-full mt-1 w-80 max-w-[calc(100vw-2rem)] z-40 bg-white rounded-xl shadow-lg border p-4 text-sm text-gray-700 space-y-2"
      data-testid="cam-ext-install"
    >
      <button
        class="absolute top-2 right-2 p-1 rounded-md text-gray-400 hover:text-gray-700 hover:bg-gray-100"
        aria-label="閉じる"
        data-testid="cam-ext-install-close"
        @click="close"
      >
        <svg class="w-5 h-5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12" />
        </svg>
      </button>
      <p class="font-semibold text-gray-800 pr-8">このパソコンには拡張 alc-cam が入っていません</p>
      <p>
        システム管理者が画面共有からこのパソコンのマウスを操作するとき・拠点カメラを配るときに使います。
        画面を見せるだけなら入れなくても使えます。
      </p>
      <ol class="list-decimal ml-5 space-y-1">
        <li>
          Chrome を閉じて
          <a class="text-blue-700 underline" :href="ALC_CAM_MSI_URL" target="_blank" rel="noopener" data-testid="cam-ext-msi">alc-cam.msi (最新)</a>
          を入れる。最後の画面は「フォルダを開く」のまま [完了] を押す (管理者権限は要りません)。
          「この種類のプロセッサではサポートされていません」と出る 32 ビットの Windows (Windows 7 の PC 等) は
          <a class="text-blue-700 underline" :href="ALC_CAM_MSI_X86_URL" target="_blank" rel="noopener" data-testid="cam-ext-msi-x86">alc-cam-x86.msi (32 ビット版)</a>
        </li>
        <li>Chrome のアドレス欄に <code>chrome://extensions</code> と入れて開き、右上の「デベロッパー モード」を ON にする</li>
        <li>開いたフォルダ (<code>extension</code>) を、その画面へドラッグ&amp;ドロップする</li>
        <li><strong>「デベロッパー モード」は OFF に戻さない</strong> (戻すと拡張が止まります)。以後の更新は自動です</li>
      </ol>
    </div>
  </div>
</template>
