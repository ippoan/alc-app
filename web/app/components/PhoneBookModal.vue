<script setup lang="ts">
/**
 * 電話帳 (番号 → 名前) の窓。着信履歴 (`PhoneCallHistory`) の「電話帳」と、行の「電話帳に登録」で開く。
 *
 * - 着信の一覧は、社員でない番号にここの名前を出す。LINE の知らせも、ここに在る番号は送らない
 * - 直せるのは名前だけ。番号を変えるときは消して足す (同じ番号で足すと名前が書き換わる)
 * - `initial` を渡すと、その番号を入れた登録の欄から始まる。足した・消したら `changed` を出す
 */
import type { PhoneBookEntry } from '~/types'
import { cleanPhoneNumber, deletePhoneBookEntry, listPhoneBook, savePhoneBookEntry } from '~/utils/api'

const props = defineProps<{ initial?: { number: string, name: string } }>()
const emit = defineEmits<{ close: [], changed: [] }>()

const entries = ref<PhoneBookEntry[]>([])
const loaded = ref(false)
const error = ref<string | null>(null)
const query = ref('')
/** 入力中の欄。`locked` は番号を変えさせない (名前の編集) */
const form = ref<{ number: string, name: string, locked: boolean } | null>(props.initial ? { ...props.initial, locked: false } : null)
const saving = ref(false)

const squash = (s: string) => s.normalize('NFKC').replace(/\s/g, '').toLowerCase()
const shown = computed(() => {
  const q = squash(query.value)
  const number = q.replace(/[‐－ー−–—()-]/g, '')
  return entries.value.filter(e => squash(e.name).includes(q) || (number !== '' && e.number.includes(number)))
})

async function load() {
  try {
    entries.value = (await listPhoneBook()).entries
    loaded.value = true
    error.value = null
  }
  catch (e) {
    error.value = `電話帳を読めませんでした: ${(e as Error).message}`
  }
}

async function submit() {
  const f = form.value!
  saving.value = true
  error.value = null
  try {
    const number = cleanPhoneNumber(f.number)
    if (!/\d/.test(number)) throw new Error('電話番号を入れてください')
    const name = f.name.trim()
    if (!name) throw new Error('名前を入れてください')
    await savePhoneBookEntry(number, name)
    form.value = null
    emit('changed')
    await load()
  }
  catch (e) {
    error.value = `保存できませんでした: ${(e as Error).message}`
  }
  saving.value = false
}

async function remove(e: PhoneBookEntry) {
  if (!confirm(`${e.name} (${e.number}) を電話帳から消します。元に戻せません。`)) return
  try {
    await deletePhoneBookEntry(e.id)
    emit('changed')
    await load()
  }
  catch (err) {
    error.value = `消せませんでした: ${(err as Error).message}`
  }
}

function onKeydown(e: KeyboardEvent) {
  // 日本語の変換を取り消す Esc では閉じない
  if (e.key === 'Escape' && !e.isComposing) emit('close')
}
onMounted(() => {
  void load()
  document.addEventListener('keydown', onKeydown)
})
onUnmounted(() => {
  document.removeEventListener('keydown', onKeydown)
})

// 入力の途中で新しい版への読み込み直しをさせない
useKioskScreen().declareReloadBlocked(() => form.value !== null)
</script>

<template>
  <!-- 点呼受付では着信履歴が拡大表示 (zoom) の中に居るので、外に出す -->
  <Teleport to="body">
    <div class="fixed inset-0 z-50 flex items-center justify-center bg-black/50" data-testid="phone-book-modal" @click.self="emit('close')">
      <div class="bg-white rounded-2xl shadow-xl w-full max-w-xl mx-4 p-4 space-y-3 max-h-[95vh] overflow-y-auto text-sm">
        <div class="flex items-center justify-between gap-2">
          <h4 class="font-bold">電話帳</h4>
          <button type="button" class="px-3 py-1 rounded border" data-testid="phone-book-close" @click="emit('close')">閉じる</button>
        </div>
        <p v-if="error" class="px-3 py-2 rounded text-red-700 bg-red-50" data-testid="phone-book-error">{{ error }}</p>

        <form v-if="form" class="p-3 rounded-lg bg-blue-50 space-y-2" data-testid="phone-book-form" @submit.prevent="submit">
          <label class="block">電話番号<input v-model="form.number" type="tel" required autocomplete="off" :disabled="form.locked" class="mt-1 w-full rounded border px-2 py-1 disabled:bg-gray-100 disabled:text-gray-500" data-testid="phone-book-number"></label>
          <label class="block">名前<input v-model="form.name" required maxlength="100" autocomplete="off" class="mt-1 w-full rounded border px-2 py-1" data-testid="phone-book-name"></label>
          <p v-if="!form.locked" class="text-xs text-gray-500">同じ番号が登録してあれば、名前を書き換えます</p>
          <div class="flex gap-2">
            <button type="submit" :disabled="saving" class="px-4 py-1.5 rounded bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50">保存</button>
            <button type="button" class="px-4 py-1.5 rounded bg-gray-200 hover:bg-gray-300" data-testid="phone-book-cancel" @click="form = null">やめる</button>
          </div>
        </form>
        <div v-else class="flex gap-2">
          <input v-model="query" type="search" placeholder="名前・番号で探す" autocomplete="off" class="flex-1 min-w-0 rounded border px-2 py-1" data-testid="phone-book-query">
          <button type="button" class="px-3 py-1 rounded bg-blue-600 text-white hover:bg-blue-700" data-testid="phone-book-add" @click="form = { number: '', name: '', locked: false }">追加</button>
        </div>

        <p v-if="shown.length === 0" class="py-4 text-center text-gray-400" data-testid="phone-book-empty">{{ entries.length ? '見つかりません' : loaded ? 'まだ登録がありません' : error ? '' : '読み込み中…' }}</p>
        <ul v-else class="max-h-96 overflow-auto divide-y">
          <li v-for="e in shown" :key="e.id" class="py-2 flex items-center gap-2" data-testid="phone-book-row">
            <span class="flex-1 min-w-0 break-words">{{ e.name }}</span>
            <span class="font-mono text-gray-600">{{ e.number }}</span>
            <button type="button" class="px-2 py-1 rounded border text-xs hover:bg-gray-50" data-testid="phone-book-edit" @click="form = { number: e.number, name: e.name, locked: true }">編集</button>
            <button type="button" class="px-2 py-1 rounded border border-red-200 text-red-600 text-xs hover:bg-red-50" data-testid="phone-book-delete" @click="remove(e)">削除</button>
          </li>
        </ul>
      </div>
    </div>
  </Teleport>
</template>
