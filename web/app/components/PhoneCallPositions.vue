<script setup lang="ts">
/**
 * 電話の前後の車両の位置の窓。着信の行 (`PhoneCallHistory`) の住所・速度を押すと開く。
 *
 * 電話の前後 1 時間のデジタコの行を、上の地図 (地理院タイル) と下の表に出す。記録は約 10 分おきで時刻も分までなので、
 * 電話の瞬間の位置に見せない: 電話の実際の時刻を表に 1 行はさみ、一番近い行は目立たせて電話とのずれを添える。
 * 地図の点を押すと表の行が、行を押すと地図の点が選ばれる。位置 (緯度経度) の無い行は表にだけ出す。
 * Leaflet は出す点が在るときだけ読み込む。読めなくても表は出る。
 */
import type { CircleMarker, CircleMarkerOptions, Map as LeafletMap } from 'leaflet'
import type { PhoneCall, PhoneCallPoint } from '~/types'
import { spacedAddress } from '~/utils/address'
import { listPhoneCallPositions } from '~/utils/api'
import { jstMonthDay, jstTodayDate } from '~/utils/jst'

const props = defineProps<{ call: PhoneCall }>()
const emit = defineEmits<{ close: [] }>()

const points = ref<PhoneCallPoint[]>([])
const loaded = ref(false)
const error = ref<string | null>(null)
const mapError = ref<string | null>(null)
const mapBox = useTemplateRef<HTMLElement>('mapBox')
const table = useTemplateRef<HTMLElement>('table')
/** 押した行の番目 */
const selected = ref<number | null>(null)

const distance = (p: PhoneCallPoint) => Math.abs(Date.parse(p.at) - Date.parse(props.call.started_at))
/** 電話の時刻に一番近い行の番目 (行が無ければ -1) */
const nearest = computed(() => points.value.reduce((best, p, i) => best < 0 || distance(p) < distance(points.value[best]!) ? i : best, -1))
/** 電話の行を、この番目の記録の前にはさむ (記録は時刻の順。どれよりも後なら件数と同じ) */
const callAt = computed(() => points.value.filter(p => Date.parse(p.at) <= Date.parse(props.call.started_at)).length)
const vehicles = computed(() => [...new Set(points.value.flatMap(p => p.vehicle_name ?? []))].join(' → '))
const latLng = (p: PhoneCallPoint): [number, number] | null => p.latitude === null || p.longitude === null ? null : [p.latitude, p.longitude]
const hasMap = computed(() => points.value.some(latLng))

const JST_MS = 9 * 60 * 60_000
/** 日本時間の `HH:mm:ss` */
const clock = (iso: string) => new Date(Date.parse(iso) + JST_MS).toISOString().slice(11, 19)
/** 記録が電話からどれだけずれているか。1 分以上は分で */
function gapText(p: PhoneCallPoint): string {
  const seconds = Math.round(distance(p) / 1000)
  if (seconds === 0) return '電話と同じ時刻'
  return `電話の ${seconds < 60 ? `${seconds} 秒` : `${Math.round(seconds / 60)} 分`}${Date.parse(p.at) < Date.parse(props.call.started_at) ? '前' : '後'}`
}
const title = computed(() => `${jstMonthDay(jstTodayDate(new Date(props.call.started_at)))} ${clock(props.call.started_at)}`)

let map: LeafletMap | undefined
const markers = new Map<number, CircleMarker>()

function styleOf(i: number): CircleMarkerOptions {
  const on = i === selected.value
  return {
    radius: i === nearest.value ? 10 : on ? 8 : 5,
    color: on ? '#111827' : '#ffffff',
    weight: on ? 3 : 1,
    fillColor: i === nearest.value ? '#dc2626' : '#2563eb',
    fillOpacity: 1,
  }
}

function scrollToRow(i: number) {
  table.value?.querySelectorAll('[data-testid="phone-positions-row"]')[i]?.scrollIntoView({ block: 'nearest' })
}

function select(i: number) {
  const before = selected.value
  selected.value = i
  for (const n of [before, i]) if (n !== null) markers.get(n)?.setStyle(styleOf(n))
  const marker = markers.get(i)
  if (marker) map!.panInside(marker.getLatLng(), { padding: [30, 30] })
  scrollToRow(i)
}

async function drawMap() {
  const [L] = await Promise.all([import('leaflet'), import('leaflet/dist/leaflet.css')])
  // 読み込みの間に閉じられた
  if (!mapBox.value) return
  map = L.map(mapBox.value)
  map.attributionControl.setPrefix(false)
  L.tileLayer('https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png', {
    minZoom: 5,
    maxZoom: 18,
    attribution: '<a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank" rel="noopener">国土地理院</a>',
  }).addTo(map)

  // 通った順に線でつなぐ。車両が替わったら切る
  const lines: [number, number][][] = []
  points.value.forEach((p, i) => {
    if (i === 0 || p.vehicle_name !== points.value[i - 1]!.vehicle_name) lines.push([])
    const at = latLng(p)
    if (at) lines.at(-1)!.push(at)
  })
  map.fitBounds(L.latLngBounds(lines.flat()), { padding: [30, 30], maxZoom: 16 })
  for (const line of lines) if (line.length > 1) L.polyline(line, { color: '#2563eb', weight: 3, opacity: 0.6 }).addTo(map)
  points.value.forEach((p, i) => {
    const at = latLng(p)
    if (at) markers.set(i, L.circleMarker(at, styleOf(i)).on('click', () => select(i)).addTo(map!))
  })
  markers.get(nearest.value)?.bringToFront()
}

function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') emit('close')
}
onMounted(async () => {
  document.addEventListener('keydown', onKeydown)
  try {
    points.value = (await listPhoneCallPositions(props.call.id)).points
    loaded.value = true
  }
  catch (e) {
    error.value = `位置を読めませんでした: ${(e as Error).message}`
    return
  }
  await nextTick()
  scrollToRow(nearest.value)
  if (!hasMap.value) return
  try {
    await drawMap()
  }
  catch (e) {
    mapError.value = `地図を出せませんでした: ${(e as Error).message}`
  }
})
onUnmounted(() => {
  document.removeEventListener('keydown', onKeydown)
  map?.remove()
})
</script>

<template>
  <!-- 点呼受付では着信履歴が拡大表示 (zoom) の中に居る。地図の点を押す位置がずれるので、外に出す -->
  <Teleport to="body">
    <div class="fixed inset-0 z-50 flex items-center justify-center bg-black/50" data-testid="phone-positions-modal" @click.self="emit('close')">
      <div class="bg-white rounded-2xl shadow-xl w-full max-w-4xl mx-4 p-4 space-y-3 max-h-[95vh] overflow-y-auto text-sm">
        <div class="flex items-center justify-between gap-2">
          <h4 class="font-bold" data-testid="phone-positions-title">{{ title }} の電話の前後 1 時間 <span class="font-normal text-gray-600">{{ call.employee_name }} {{ vehicles }}</span></h4>
          <button type="button" class="px-3 py-1 rounded border shrink-0" data-testid="phone-positions-close" @click="emit('close')">閉じる</button>
        </div>
        <p v-if="error" class="px-3 py-2 rounded text-red-700 bg-red-50" data-testid="phone-positions-error">{{ error }}</p>
        <p v-else-if="points.length === 0" class="py-4 text-center text-gray-400" data-testid="phone-positions-empty">{{ loaded ? 'デジタコの記録がありません' : '読み込み中…' }}</p>
        <template v-else>
          <p v-if="mapError" class="px-3 py-2 rounded text-red-700 bg-red-50" data-testid="phone-positions-map-error">{{ mapError }}</p>
          <!-- isolate: Leaflet の中の重なり順 (z-index) を窓の外へ出さない -->
          <div v-else-if="hasMap" ref="mapBox" class="isolate h-[45vh] rounded border" data-testid="phone-positions-map" />
          <p v-else class="text-gray-500" data-testid="phone-positions-no-map">地図に出せる位置がありません</p>
          <p class="text-xs text-gray-600" data-testid="phone-positions-note">位置はデジタコの約 10 分おきの記録です。電話の瞬間の位置ではありません</p>
          <div ref="table" class="max-h-[30vh] overflow-auto">
            <table class="w-full whitespace-nowrap">
              <thead class="sticky top-0 bg-white">
                <tr class="border-b text-left text-gray-400">
                  <th class="py-1 px-2 font-medium">時刻</th>
                  <th class="py-1 px-2 font-medium">住所</th>
                  <th class="py-1 px-2 font-medium text-right">速度</th>
                  <th class="py-1 px-2 font-medium">状態</th>
                </tr>
              </thead>
              <tbody>
                <!-- 最後の null は、電話がどの記録よりも後のときに電話の行を出す場所 -->
                <template v-for="(p, i) in [...points, null]" :key="i">
                  <tr v-if="i === callAt" class="border-b border-gray-100 text-red-600 font-bold" data-testid="phone-positions-call">
                    <td class="py-1 px-2">{{ clock(call.started_at) }} 電話</td>
                    <td colspan="3" />
                  </tr>
                  <tr
                    v-if="p"
                    class="border-b border-gray-100 cursor-pointer"
                    :class="[i === nearest ? 'bg-red-50 font-bold' : 'hover:bg-gray-50', { 'outline outline-2 -outline-offset-2 outline-gray-900': i === selected }]"
                    :aria-selected="i === selected"
                    data-testid="phone-positions-row"
                    @click="select(i)"
                  >
                    <td class="py-1 px-2">{{ clock(p.at).slice(0, 5) }}<span v-if="i === nearest" class="ml-1 text-xs text-red-600">{{ gapText(p) }}</span></td>
                    <td class="py-1 px-2 whitespace-normal">{{ p.address ? spacedAddress(p.address) : latLng(p) ? '' : '位置なし' }}</td>
                    <td class="py-1 px-2 text-right">{{ p.speed === null ? '' : `${Math.round(p.speed)} km/h` }}</td>
                    <td class="py-1 px-2">{{ p.state }}</td>
                  </tr>
                </template>
              </tbody>
            </table>
          </div>
        </template>
      </div>
    </div>
  </Teleport>
</template>
