<script setup lang="ts">
import { listCompanyPhoneEvents, listCompanyPhones, type ApiCompanyPhone, type ApiCompanyPhoneEvent } from '~/utils/api'
import { phoneEventText } from '~/utils/phone-share'

/**
 * 会社の携帯の台帳 (管理画面)。キオスクの「スマホの画面を共有」でつないだ携帯の、いまの状態と対処の記録。
 * 電話番号が並ぶので、ログインした管理画面にだけ置く (端末の鍵では一覧を開けない)
 */
const phones = ref<ApiCompanyPhone[]>([])
const events = ref<ApiCompanyPhoneEvent[]>([])
const selected = ref('')
const error = ref('')
const loaded = ref(false)

const time = (iso: string) => new Date(iso).toLocaleString('ja-JP', { dateStyle: 'short', timeStyle: 'short' })

async function guarded(job: () => Promise<void>) {
  error.value = ''
  try {
    await job()
  }
  catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  }
}

const load = () => guarded(async () => {
  phones.value = await listCompanyPhones()
  loaded.value = true
})

const toggle = (id: string) => guarded(async () => {
  events.value = []
  selected.value = selected.value === id ? '' : id
  if (selected.value) {
    const got = await listCompanyPhoneEvents(id, 'admin')
    if (selected.value === id) events.value = got
  }
})

onMounted(load)
</script>

<template>
  <section class="bg-white rounded-xl shadow p-4" data-testid="company-phones">
    <div class="flex items-center justify-between">
      <h3 class="font-bold">会社の携帯</h3>
      <button type="button" class="text-sm underline text-teal-700" @click="load">読み直す</button>
    </div>
    <p v-if="error" class="mt-2 text-sm text-red-600" data-testid="company-phones-error">{{ error }}</p>
    <p v-else-if="loaded && !phones.length" class="mt-2 text-sm text-gray-500">まだありません。キオスクの「スマホの画面を共有」で携帯をつなぐと、ここに出ます</p>
    <div v-if="phones.length" class="mt-2 overflow-x-auto">
      <table class="w-full text-sm">
        <thead class="text-left text-gray-500">
          <tr><th class="py-1 pr-3">電話番号</th><th class="pr-3">機種</th><th class="pr-3">Android</th><th class="pr-3">管理ツール</th><th class="pr-3">通話転送</th><th>最後につないだ日時</th></tr>
        </thead>
        <tbody>
          <template v-for="p in phones" :key="p.id">
            <tr class="border-t cursor-pointer hover:bg-gray-50" data-testid="company-phones-row" @click="toggle(p.id)">
              <td class="py-2 pr-3">{{ p.phone_number ?? '未登録' }}</td>
              <td class="pr-3">{{ p.model }}</td>
              <td class="pr-3">{{ p.os_version }} ({{ p.build }})</td>
              <td class="pr-3">{{ p.manager_version || 'なし' }}</td>
              <td class="pr-3">{{ p.redirect_set ? '設定済み' : '未設定' }}</td>
              <td>{{ time(p.last_connected_at) }}</td>
            </tr>
            <tr v-if="selected === p.id">
              <td colspan="6" class="bg-gray-50 p-3" data-testid="company-phones-events">
                <p v-for="e in events" :key="e.id"><span class="text-gray-500">{{ time(e.created_at) }}</span> {{ phoneEventText(e) }}</p>
              </td>
            </tr>
          </template>
        </tbody>
      </table>
    </div>
  </section>
</template>
