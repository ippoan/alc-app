<script setup lang="ts">
import {
  allowConfigDir, canPickConfigDir, createBackup, isConfigDirAllowed, listBackups, loadConfigDir, micOf,
  pickConfigDir, readServerIni, restoreBackup, saveConfigDir, swapMic, VOICE_BRIDGE_INSTALLER_URL,
  type Backup, type ConfigDir,
} from '~/utils/it-server-config'

/** IT点呼 (`IT_Server`) の設定ファイルの場所・控え・入れ替え。その PC のファイルだけを触り、サーバーには送らない */
const supported = ref(true)
const dir = shallowRef<ConfigDir | null>(null)
const allowed = ref(false)
const mic = ref<string | null>(null)
const backups = ref<Backup[]>([])
const label = ref('')
const busy = ref(false)
const message = ref('')
const error = ref('')
/** 確かめている入れ替え */
const pending = ref<{ name: string, kind: 'mic' | 'all' } | null>(null)

async function refresh() {
  const ini = await readServerIni(dir.value!)
  if (!ini) throw new Error('server.ini がありません。IT点呼のフォルダを選び直してください')
  mic.value = micOf(ini)
  backups.value = await listBackups(dir.value!)
}

/** 終わるまでほかのボタンを止め、失敗は画面に出す */
async function run(f: () => Promise<string | void>) {
  busy.value = true
  message.value = ''
  error.value = ''
  try {
    message.value = await f() ?? ''
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    busy.value = false
  }
}

const pick = () => run(async () => {
  const picked = await pickConfigDir()
  if (!picked) return
  if (!await readServerIni(picked)) throw new Error('server.ini がありません。IT点呼のフォルダを選んでください')
  dir.value = picked
  allowed.value = true
  await saveConfigDir(picked)
  await refresh()
})

const allow = () => run(async () => {
  allowed.value = await allowConfigDir(dir.value!)
  if (!allowed.value) throw new Error('フォルダの読み書きが許可されませんでした')
  await refresh()
})

const backup = () => run(async () => {
  const name = await createBackup(dir.value!, label.value)
  label.value = ''
  await refresh()
  return `控えを取りました: ${name}`
})

const replace = () => run(async () => {
  const { name, kind } = pending.value!
  pending.value = null
  const before = await (kind === 'mic' ? swapMic : restoreBackup)(dir.value!, name)
  await refresh()
  return `入れ替えました。IT点呼を起動し直すと反映されます。戻すときは「${before}」を使ってください`
})

onMounted(() => run(async () => {
  supported.value = canPickConfigDir()
  if (!supported.value) return
  dir.value = await loadConfigDir() ?? null
  if (!dir.value) return
  allowed.value = await isConfigDirAllowed(dir.value)
  if (allowed.value) await refresh()
}))
</script>

<template>
  <section class="bg-white rounded-xl shadow-sm p-4 space-y-4">
    <h2 class="font-bold text-gray-800">IT点呼の設定ファイル</h2>

    <p v-if="!supported" class="text-sm text-red-600">
      このブラウザでは使えません。PC の Chrome か Edge で開いてください
    </p>
    <template v-else>
      <div class="flex flex-wrap items-center gap-2 text-sm">
        <span>場所: <b data-testid="dir">{{ dir?.name ?? '未選択' }}</b></span>
        <button class="px-3 py-1.5 rounded-lg border border-gray-300 disabled:opacity-50" :disabled="busy" data-testid="pick" @click="pick">
          フォルダを選ぶ
        </button>
        <button v-if="dir && !allowed" class="px-3 py-1.5 rounded-lg bg-blue-600 text-white disabled:opacity-50" :disabled="busy" data-testid="allow" @click="allow">
          読み書きを許可する
        </button>
      </div>
      <p v-if="!dir" class="text-xs text-gray-500">server.ini の在るフォルダを選びます (例: C:\TenkoPro の中)</p>

      <template v-if="dir && allowed">
        <p class="text-sm">今のマイク: <b data-testid="mic">{{ mic || '未設定' }}</b></p>

        <form class="flex flex-wrap gap-2" @submit.prevent="backup">
          <input v-model="label" maxlength="40" placeholder="控えの名前 (例: 席で受ける)" class="border border-gray-300 rounded-lg px-3 py-1.5 text-sm">
          <button class="px-3 py-1.5 rounded-lg bg-blue-600 text-white text-sm disabled:opacity-50" :disabled="busy" data-testid="backup">
            今の設定の控えを取る
          </button>
        </form>

        <ul class="divide-y divide-gray-100 text-sm">
          <li v-for="b in backups" :key="b.name" class="py-2 space-y-2" data-testid="item">
            <div class="flex flex-wrap items-center gap-2">
              <span class="flex-1 min-w-48">{{ b.name }}<br><small class="text-gray-500">マイク: {{ b.mic || '未設定' }}</small></span>
              <button class="px-2 py-1 rounded border border-gray-300 disabled:opacity-50" :disabled="busy" data-testid="swap-mic" @click="pending = { name: b.name, kind: 'mic' }">
                マイクだけ入れ替える
              </button>
              <button class="px-2 py-1 rounded border border-gray-300 disabled:opacity-50" :disabled="busy" data-testid="restore" @click="pending = { name: b.name, kind: 'all' }">
                全部入れ替える
              </button>
            </div>
            <div v-if="pending?.name === b.name" class="bg-amber-50 rounded-lg p-3 space-y-2" data-testid="confirm">
              <p>
                {{ pending.kind === 'mic' ? 'マイクの設定だけ' : '設定ファイル全部 (名簿・伝達事項も)' }}をこの控えに入れ替えます。
                <b>先に IT点呼を閉じてください。</b>今の設定の控えは自動で取ります。
              </p>
              <button class="px-3 py-1 rounded bg-amber-600 text-white mr-2" data-testid="yes" @click="replace">入れ替える</button>
              <button class="px-3 py-1 rounded border border-gray-300" data-testid="no" @click="pending = null">やめる</button>
            </div>
          </li>
          <li v-if="!backups.length" class="py-2 text-gray-500">控えはまだありません</li>
        </ul>
      </template>

      <p v-if="message" class="text-sm text-green-700" data-testid="message">{{ message }}</p>
      <p v-if="error" class="text-sm text-red-600" data-testid="error">{{ error }}</p>
    </template>

    <p class="text-xs text-gray-500 border-t border-gray-100 pt-3">
      マイクの機器 (Voice Bridge) のファームは
      <a :href="VOICE_BRIDGE_INSTALLER_URL" target="_blank" rel="noopener" class="text-blue-600 underline" data-testid="installer">書き込みページ</a>
      から入れます (Windows 10 以降の PC で開く)
    </p>
  </section>
</template>
