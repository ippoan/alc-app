<script setup lang="ts">
// 端末の管理 (`DeviceRegistrationManager`) の登録済みデバイス 1 台分 (Refs ippoan/alc-app#1340)。
// 1 行目 = 名前・通知が届くか・版、2 行目 = IT点呼の呼び出し、3 行目 = 席の警報。ほかの操作と詳しい情報は「その他」に畳む。
import type { FunctionalComponent } from 'vue'
import type { CallSchedule, Device } from '~/types'
import {
  authorizeRepair, deleteDevice, disableDevice, enableDevice,
  testFcmNotification, testSeatAlarm, triggerUpdate, updateDeviceCallSettings,
} from '~/utils/api'
import { formatJst } from '~/utils/cam-clips'
import { signalingCallUrl } from '~/utils/signaling-call-url'

const props = defineProps<{
  device: Device
  /** 端末が今アプリを開いている (呼び出しを待つ接続がある) か。分からなければ null */
  connected: boolean | null
}>()
/** 端末を変えた。`patch` は変わった項目 (一覧を読み直すまでの間に出す値) */
const emit = defineEmits<{ changed: [patch: Partial<Device>] }>()

const signalingUrl = useRuntimeConfig().public.signalingUrl as string || ''
const { accessToken } = useAuth()

const moreOpen = ref(false)
const canNotify = computed(() => !!props.device.fcm_token)
const isActive = computed(() => props.device.status === 'active')

type Place = 'call' | 'seat' | 'more'
interface Result { ok: boolean; message: string }
/** 結果の文。押したボタンのある行に出す */
const result = ref<(Result & { place: Place }) | null>(null)
/** 動いている操作 */
const busy = ref<string | null>(null)

async function run(name: string, place: Place, failed: string, action: () => Promise<Result>) {
  if (busy.value) return
  busy.value = name
  result.value = null
  try {
    result.value = { place, ...(await action()) }
  } catch (e) {
    console.error(`[DeviceRow] ${name} failed device=${props.device.id}:`, e)
    result.value = { place, ok: false, message: failed }
  } finally {
    busy.value = null
  }
}

// --- 入切 ---

type SwitchKey = 'call_enabled' | 'seat_alarm_enabled' | 'always_on'
/** 保存している間だけ出す値。保存に失敗したら消えて元に戻る */
const pending = ref<Partial<Record<SwitchKey, boolean>>>({})
const isOn = (key: SwitchKey) => pending.value[key] ?? !!props.device[key]

function toggle(key: SwitchKey, place: Place, messages: { on: string; off: string }) {
  return run(key, place, '変えられませんでした。元の設定のままです', async () => {
    const dev = props.device
    const on = !dev[key]
    pending.value = { [key]: on }
    try {
      // 呼び出しの設定は上書きされるので、今の値を一緒に送る
      if (key === 'call_enabled') {
        const schedule = withEnabled(dev.call_schedule, on)
        await updateDeviceCallSettings(dev.id, on, schedule)
        await syncSchedule(schedule)
        emit('changed', { call_schedule: schedule })
      } else if (key === 'seat_alarm_enabled') {
        await updateDeviceCallSettings(dev.id, dev.call_enabled, dev.call_schedule, undefined, undefined, on)
      } else {
        await updateDeviceCallSettings(dev.id, dev.call_enabled, dev.call_schedule, on)
      }
      emit('changed', { [key]: on })
      // 親が渡し直した値に替わってから、保存中の値を消す (間に元の値を出さない)
      await nextTick()
    } finally {
      pending.value = {}
    }
    return { ok: true, message: on ? messages.on : messages.off }
  })
}

/** 時間帯の `enabled` は入切と揃える。false のままだと、入切がオンでもサーバーが呼び出しの通知を送らない */
function withEnabled(schedule: CallSchedule | null | undefined, enabled: boolean): CallSchedule | null {
  return schedule ? { ...schedule, enabled } : null
}

const toggleCall = () => toggle('call_enabled', 'call', {
  on: 'オンにしました。IT点呼の呼び出しで鳴ります',
  off: 'オフにしました。IT点呼の呼び出しでは鳴りません',
})
const toggleSeatAlarm = () => toggle('seat_alarm_enabled', 'seat', {
  on: 'オンにしました。席が止まったときに鳴ります',
  off: 'オフにしました。席が止まっても鳴りません',
})
const toggleAlwaysOn = () => toggle('always_on', 'more', {
  on: '常時起動をオンにしました',
  off: '常時起動をオフにしました',
})

// --- 受ける時間帯 ---

const defaultSchedule: CallSchedule = {
  enabled: false, startHour: 8, startMin: 0, endHour: 17, endMin: 0, days: [1, 2, 3, 4, 5],
}
/** 直している時間帯。閉じている間は null */
const editing = ref<CallSchedule | null>(null)

function toggleSchedule() {
  editing.value = editing.value ? null : { ...(props.device.call_schedule ?? defaultSchedule) }
}

const saveSchedule = () => run('schedule', 'call', '時間帯を保存できませんでした', async () => {
  const dev = props.device
  const schedule = withEnabled(editing.value, dev.call_enabled)
  await updateDeviceCallSettings(dev.id, dev.call_enabled, schedule)
  await syncSchedule(schedule)
  emit('changed', { call_schedule: schedule })
  return { ok: true, message: '時間帯を保存しました' }
})

const deleteSchedule = () => run('schedule', 'call', '時間帯を消せませんでした', async () => {
  const dev = props.device
  await updateDeviceCallSettings(dev.id, dev.call_enabled, null)
  await syncSchedule(null)
  editing.value = null
  emit('changed', { call_schedule: null })
  return { ok: true, message: '時間帯を消しました' }
})

/** 呼び出しを送る側 (signaling) が持つ時間帯の写しを合わせる。null なら消す。届かなくても設定の保存は成立している */
async function syncSchedule(schedule: CallSchedule | null) {
  if (!signalingUrl) return
  try {
    const res = await fetch(signalingCallUrl(signalingUrl, `/device-schedule/${props.device.id}`, accessToken.value), schedule
      ? { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(schedule) }
      : { method: 'DELETE' })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
  } catch (e) {
    console.error(`[DeviceRow] syncSchedule failed device=${props.device.id}:`, e)
  }
}

// --- 試す ---

const CALL_FAILED = '呼び出しを送れませんでした。端末の電源と通信を確かめてください'

/** 通知の宛先が在れば通知で、無ければアプリを開いている端末への接続で送る */
const tryCall = () => run('try-call', 'call', CALL_FAILED, () => canNotify.value ? tryCallByPush() : tryCallBySocket())

/** 通知の試しは、入切と時間帯を見ずに必ず鳴る。本当の呼び出しと違うところを添える */
async function tryCallByPush(): Promise<Result> {
  const { call_enabled, call_schedule } = props.device
  const { success } = await testFcmNotification(props.device.id)
  if (!success) return { ok: false, message: CALL_FAILED }
  const note = !call_enabled
    ? '。今はオフなので、本当の呼び出しでは鳴りません'
    : call_schedule ? '。試しは、受ける時間帯の外でも鳴ります' : ''
  return { ok: true, message: `呼び出しを送りました${note}` }
}

/** こちらの試しは、入切と時間帯の外なら鳴らさずに理由を返す */
async function tryCallBySocket(): Promise<Result> {
  if (!signalingUrl) return { ok: false, message: CALL_FAILED }
  const res = await fetch(signalingCallUrl(signalingUrl, `/test-call/${props.device.id}`, accessToken.value), { method: 'POST' })
  if (res.status === 404) return { ok: false, message: '端末でアプリを開いていないので、届きませんでした' }
  if (!res.ok) return { ok: false, message: CALL_FAILED }
  const { blocked, reason } = await res.json() as { blocked: boolean; reason?: string }
  return blocked
    ? { ok: false, message: `受けない設定なので鳴らしませんでした${reason ? ` (${reason})` : ''}` }
    : { ok: true, message: '呼び出しを送りました' }
}

const trySeatAlarm = () => run('try-seat', 'seat', '送れませんでした。もう一度押してください', async () => {
  const { success } = await testSeatAlarm(props.device.id)
  return success
    ? { ok: true, message: '警報を送りました。携帯で「止める」を押してください' }
    : { ok: false, message: '警報を送れませんでした。携帯の電源と通信を確かめてください' }
})

// --- その他 ---

const updateApp = () => run('update', 'more', '更新の合図を送れませんでした', async () => {
  const [r] = (await triggerUpdate({ device_ids: [props.device.id] })).results
  if (!r?.success) return { ok: false, message: '更新の合図を送れませんでした' }
  return { ok: true, message: r.error === 'already up-to-date' ? 'アプリは最新です' : '更新の合図を送りました' }
})

// 再認証 window を開ける (Refs rust-alc-api#495)。端末が起動時 auto-retry や
// 「再認証」ボタンで credential を再取得できるようになる (既定 15 分間)。
const allowRepair = () => run('repair', 'more', '再認証を許可できませんでした', async () => {
  await authorizeRepair(props.device.id)
  emit('changed', {})
  return { ok: true, message: '再認証を許可しました。端末で「再認証」を押してください' }
})

/** 再認証を許可している残りの分。許可していない・過ぎたなら null */
const repairMinutes = computed(() => {
  const until = props.device.re_pair_authorized_until
  const ms = until ? Date.parse(until) - Date.now() : 0
  return ms > 0 ? Math.ceil(ms / 60000) : null
})

const setActive = (active: boolean) => run('status', 'more', active ? '有効にできませんでした' : '無効にできませんでした', async () => {
  await (active ? enableDevice : disableDevice)(props.device.id)
  emit('changed', { status: active ? 'active' : 'disabled' })
  return { ok: true, message: active ? '有効にしました' : '無効にしました' }
})

function remove() {
  if (!confirm('このデバイスを削除しますか?')) return
  return run('delete', 'more', '削除できませんでした', async () => {
    await deleteDevice(props.device.id)
    emit('changed', {})
    return { ok: true, message: '削除しました' }
  })
}

const details = computed(() => {
  const dev = props.device
  const isManager = dev.last_login_employee_role?.some(r => r === 'manager' || r === 'admin')
  const repaired = dev.last_re_pair_at ? ` (最後は ${formatJst(dev.last_re_pair_at).slice(0, 16)})` : ''
  return [
    ['アプリ', props.connected === null ? null : props.connected ? '開いている' : '開いていない'],
    ['種類', dev.device_type === 'kiosk' ? 'キオスク' : 'Android'],
    ['電話番号', dev.phone_number],
    ['登録した日', formatJst(dev.created_at).slice(0, 10)],
    ['最後にログインした人', dev.last_login_employee_name && `${dev.last_login_employee_name}${isManager ? ' (管理者)' : ''}`],
    ['再認証した回数', dev.re_pair_count > 0 && `${dev.re_pair_count} 回${repaired}`],
  ].filter(([, value]) => value)
})

// --- 部品 ---

const OnOffSwitch: FunctionalComponent<{ on: boolean; label: string }> = ({ on, label }) =>
  h('button', {
    'type': 'button',
    'role': 'switch',
    'aria-checked': on,
    'aria-label': label,
    'class': ['inline-flex shrink-0 items-center gap-1.5 text-xs font-medium disabled:opacity-50', on ? 'text-green-700' : 'text-gray-500'],
  }, [
    h('span', { class: ['relative h-6 w-10 rounded-full transition-colors', on ? 'bg-green-600' : 'bg-gray-300'] }, [
      h('span', { class: ['absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all', on ? 'left-[18px]' : 'left-0.5'] }),
    ]),
    // 「オン」と「オフ」で幅が変わらないようにする
    h('span', { class: 'w-6 text-left' }, on ? 'オン' : 'オフ'),
  ])
OnOffSwitch.props = ['on', 'label']

const ResultText: FunctionalComponent<{ place: Place }> = ({ place }) =>
  result.value?.place === place
    ? h('p', { 'role': 'status', 'class': ['mt-1 text-xs', result.value.ok ? 'text-green-700' : 'text-red-600'] }, result.value.message)
    : null
ResultText.props = ['place']

const buttonClass = 'px-3 py-1.5 text-xs border border-gray-300 rounded text-gray-700 hover:bg-gray-50 disabled:opacity-50 disabled:hover:bg-transparent'
</script>

<template>
  <div class="px-4 py-3" data-testid="device-row">
    <!-- 名前・通知・版 -->
    <div class="flex items-start justify-between gap-2">
      <div class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <span class="break-all text-sm font-medium" :class="isActive ? 'text-gray-800' : 'text-gray-400'">{{ device.device_name || device.id.slice(0, 8) }}</span>
        <span v-if="!isActive" class="rounded bg-gray-200 px-1 text-[10px] font-medium text-gray-600">無効</span>
        <span v-if="device.is_dev_device" class="rounded bg-indigo-100 px-1 text-[10px] font-medium text-indigo-700">開発者</span>
        <span v-if="device.is_device_owner" class="rounded bg-amber-100 px-1 text-[10px] font-medium text-amber-700">owner</span>
        <span
          class="rounded px-1.5 py-0.5 text-xs"
          :class="canNotify ? 'bg-green-100 text-green-700' : 'bg-red-50 text-red-700'"
          data-testid="device-notify"
        >通知: {{ canNotify ? '届く' : '届かない' }}</span>
        <span v-if="device.app_version_name" class="text-xs text-gray-500">v{{ device.app_version_name }}</span>
      </div>
      <button
        type="button"
        class="shrink-0"
        :class="buttonClass"
        :aria-expanded="moreOpen"
        data-testid="device-more"
        @click="moreOpen = !moreOpen"
      >
        {{ moreOpen ? '閉じる' : 'その他' }}
      </button>
    </div>

    <!-- IT点呼の呼び出し -->
    <div class="mt-2">
      <div class="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span class="text-sm text-gray-700 sm:w-52">IT点呼の呼び出しを受ける</span>
        <OnOffSwitch
          :on="isOn('call_enabled')"
          label="IT点呼の呼び出しを受ける"
          :disabled="!!busy"
          data-testid="call-toggle"
          @click="toggleCall"
        />
        <div class="flex gap-2">
          <button type="button" :class="buttonClass" :aria-expanded="!!editing" data-testid="call-schedule" @click="toggleSchedule">
            {{ editing ? '時間帯を閉じる' : '受ける時間帯' }}
          </button>
          <button type="button" :class="buttonClass" :disabled="!!busy" data-testid="call-test" @click="tryCall">
            {{ busy === 'try-call' ? '送信中...' : '試す' }}
          </button>
        </div>
      </div>
      <ResultText place="call" />
      <div v-if="editing" class="mt-2 border-l-2 border-blue-200 pl-3">
        <CallScheduleSettings v-model="editing" />
        <div class="mt-2 flex gap-2">
          <button
            type="button"
            class="rounded bg-blue-600 px-3 py-1.5 text-xs text-white hover:bg-blue-700 disabled:opacity-50"
            :disabled="!!busy"
            data-testid="call-schedule-save"
            @click="saveSchedule"
          >
            保存
          </button>
          <button
            v-if="device.call_schedule"
            type="button"
            :class="buttonClass"
            :disabled="!!busy"
            data-testid="call-schedule-delete"
            @click="deleteSchedule"
          >
            時間帯を消す
          </button>
        </div>
      </div>
    </div>

    <!-- 席の警報 (通知の届く携帯にだけ送れる。オンのまま届かなくなった端末は、オフにだけできる) -->
    <div class="mt-2">
      <div class="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span class="text-sm text-gray-700 sm:w-52">席の警報を受ける</span>
        <OnOffSwitch
          :on="isOn('seat_alarm_enabled')"
          label="席の警報を受ける"
          :disabled="!!busy || (!canNotify && !device.seat_alarm_enabled)"
          data-testid="seat-alarm-toggle"
          @click="toggleSeatAlarm"
        />
        <button type="button" :class="buttonClass" :disabled="!!busy || !canNotify" data-testid="seat-alarm-test" @click="trySeatAlarm">
          {{ busy === 'try-seat' ? '送信中...' : '試す' }}
        </button>
        <span v-if="!canNotify" class="text-xs text-gray-500">通知が届かない端末では使えません</span>
      </div>
      <ResultText place="seat" />
    </div>

    <!-- その他 -->
    <div v-if="moreOpen" class="mt-3 rounded-lg bg-gray-50 p-3" data-testid="device-more-panel">
      <div class="flex flex-wrap items-center gap-3">
        <span class="text-sm text-gray-700">常時起動</span>
        <OnOffSwitch :on="isOn('always_on')" label="常時起動" :disabled="!!busy" data-testid="always-on-toggle" @click="toggleAlwaysOn" />
      </div>
      <div class="mt-3 flex flex-wrap gap-2">
        <button v-if="canNotify" type="button" :class="buttonClass" :disabled="!!busy" data-testid="device-update" @click="updateApp">
          {{ busy === 'update' ? '送信中...' : 'アプリを更新' }}
        </button>
        <button v-if="isActive" type="button" :class="buttonClass" :disabled="!!busy" data-testid="device-repair" @click="allowRepair">
          {{ repairMinutes ? `再認証を許可中 (残り ${repairMinutes} 分)` : '再認証を許可' }}
        </button>
        <button type="button" :class="buttonClass" :disabled="!!busy" data-testid="device-status" @click="setActive(!isActive)">
          {{ isActive ? '無効化' : '有効化' }}
        </button>
        <button
          type="button"
          class="rounded border border-red-300 px-3 py-1.5 text-xs text-red-600 hover:bg-red-50 disabled:opacity-50"
          :disabled="!!busy"
          data-testid="device-delete"
          @click="remove"
        >
          削除
        </button>
      </div>
      <ResultText place="more" />
      <dl class="mt-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
        <template v-for="[name, value] in details" :key="name">
          <dt class="text-gray-500">{{ name }}</dt>
          <dd class="break-all text-gray-800">{{ value }}</dd>
        </template>
      </dl>
    </div>
  </div>
</template>
