<script setup lang="ts">
/**
 * 点呼 1 件の中断・再開・取消 (運行管理者の操作)。点呼の一覧 (`TenkoSessionMonitor`) と
 * 点呼の表 (`HubMeasurementsViewer` の運行管理者の画面) の行に置く。
 *
 * 進行中は「中断・キャンセル」、中断中は「再開・キャンセル」、終わった点呼 (完了・取消) は何も出さない。
 * 送り方は `'tenko-monitor'` (運行管理者席の鍵でも通る口。auth-worker の許可表と対)。
 */
import type { CancelTenkoSession } from '~/types'
import { interruptTenkoSession, resumeTenkoSession, cancelTenkoSession } from '~/utils/api'

const props = defineProps<{ sessionId: string, status: string }>()
const emit = defineEmits<{ done: [], error: [message: string] }>()

// 再開の判断を行った運行管理者の氏名の初期値 (ログイン中の利用者名)。席の鍵だけのときは空
const { user } = useAuth()

const isActive = computed(() => !['completed', 'cancelled', 'interrupted'].includes(props.status))

/** 開いている入力欄 */
const mode = ref<'' | 'interrupt' | 'resume' | 'cancel'>('')
const interruptReason = ref('')
const resumeReason = ref('')
const resumeByName = ref('')
const cancelReason = ref('')
const cancelAlternative = ref('')

function startResume() {
  mode.value = 'resume'
  resumeReason.value = ''
  resumeByName.value = user.value?.name ?? ''
}

function startCancel() {
  mode.value = 'cancel'
  cancelReason.value = ''
  cancelAlternative.value = ''
}

async function run(send: () => Promise<unknown>, fallback: string) {
  try {
    await send()
    mode.value = ''
    emit('done')
  } catch (e) {
    emit('error', e instanceof Error ? e.message : fallback)
  }
}

function handleInterrupt() {
  return run(async () => {
    await interruptTenkoSession(props.sessionId, { reason: interruptReason.value || undefined }, 'tenko-monitor')
    interruptReason.value = ''
  }, '中断エラー')
}

function handleResume() {
  if (!resumeReason.value.trim() || !resumeByName.value.trim()) return
  return run(() => resumeTenkoSession(props.sessionId, {
    reason: resumeReason.value.trim(),
    resumed_by_name: resumeByName.value.trim(),
  }, 'tenko-monitor'), '再開エラー')
}

function handleCancel() {
  const body: CancelTenkoSession = { reason: cancelReason.value || '' }
  const alt = cancelAlternative.value.trim()
  if (alt) body.alternative_measure = alt
  return run(() => cancelTenkoSession(props.sessionId, body, 'tenko-monitor'), 'キャンセルエラー')
}
</script>

<template>
  <div v-if="isActive || status === 'interrupted'" class="flex items-center gap-1" data-testid="tenko-session-actions" @click.stop>
    <template v-if="mode === 'interrupt'">
      <input v-model="interruptReason" type="text" placeholder="理由 (任意)" class="px-2 py-1 border border-gray-300 rounded text-xs w-24">
      <button class="px-2 py-1 bg-orange-600 text-white rounded text-xs" @click="handleInterrupt">中断</button>
      <button class="px-2 py-1 bg-gray-200 text-gray-700 rounded text-xs" @click="mode = ''">取消</button>
    </template>
    <template v-else-if="mode === 'resume'">
      <input v-model="resumeReason" type="text" placeholder="再開理由" class="px-2 py-1 border border-gray-300 rounded text-xs w-24">
      <input v-model="resumeByName" type="text" placeholder="再開の判断を行った運行管理者の氏名" data-testid="resume-by-name" class="px-2 py-1 border border-gray-300 rounded text-xs w-40">
      <button :disabled="!resumeReason.trim() || !resumeByName.trim()" class="px-2 py-1 bg-green-600 text-white rounded text-xs disabled:opacity-50" @click="handleResume">再開</button>
      <button class="px-2 py-1 bg-gray-200 text-gray-700 rounded text-xs" @click="mode = ''">取消</button>
    </template>
    <template v-else-if="mode === 'cancel'">
      <input v-model="cancelReason" type="text" placeholder="理由 (任意)" class="px-2 py-1 border border-gray-300 rounded text-xs w-24">
      <textarea v-model="cancelAlternative" rows="1" placeholder="代替措置の内容 (任意)" data-testid="cancel-alternative" class="px-2 py-1 border border-gray-300 rounded text-xs w-36" />
      <button class="px-2 py-1 bg-red-600 text-white rounded text-xs" @click="handleCancel">確定</button>
      <button class="px-2 py-1 bg-gray-200 text-gray-700 rounded text-xs" @click="mode = ''">取消</button>
    </template>
    <template v-else>
      <button v-if="isActive" class="px-2 py-1 text-orange-600 hover:bg-orange-50 rounded text-xs" @click="mode = 'interrupt'">中断</button>
      <button v-else class="px-2 py-1 text-green-600 hover:bg-green-50 rounded text-xs" @click="startResume">再開</button>
      <button class="px-2 py-1 text-red-600 hover:bg-red-50 rounded text-xs" @click="startCancel">キャンセル</button>
    </template>
  </div>
  <span v-else class="text-gray-400 text-xs">-</span>
</template>
