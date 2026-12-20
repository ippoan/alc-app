<script setup lang="ts">
/**
 * 電話の前後の車両の位置の窓。着信の行 (`PhoneCallHistory`) の住所・速度を押すと開く。
 *
 * 電話の前後 1 時間のデジタコの行を、上の地図 (Google マップ) と下の表に出す。記録は約 10 分おきで時刻も分までなので、
 * 電話の瞬間の位置に見せない: 電話の実際の時刻を表に 1 行はさみ、一番近い行は目立たせて電話とのずれを添える。
 * 電話の前か後の 1 時間に記録が 1 件も無ければ、その側に「記録なし」の行を出す。
 * 地図の点を押すと表の行が、行を押すと地図の点が選ばれる。位置 (緯度経度) の無い行は表にだけ出す。
 * 閉じるのは閉じるボタン・背景・Esc・A (着信の表では A で開く)。
 * 地図は出す点が在るときだけ読み込む。読めなくても (鍵が断られても) 表は出る。
 */
import type { PhoneCall, PhoneCallPoint } from '~/types'
import { listPhoneCallPositions } from '~/utils/api'
import { googleMapDenied, loadGoogleMaps } from '~/utils/google-map'
import { jstMonthDay, jstTodayDate } from '~/utils/jst'

const props = defineProps<{ call: PhoneCall }>()
const emit = defineEmits<{ close: [] }>()

const points = ref<PhoneCallPoint[]>([])
const loaded = ref(false)
const error = ref<string | null>(null)
const drawError = ref<string | null>(null)
const mapError = computed(() => googleMapDenied.value ? '地図を出せませんでした: Google マップの鍵が断られました' : drawError.value)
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
const latLng = (p: PhoneCallPoint): google.maps.LatLngLiteral | null => p.latitude === null || p.longitude === null ? null : { lat: p.latitude, lng: p.longitude }
const hasMap = computed(() => points.value.some(latLng))

const JST_MS = 9 * 60 * 60_000
/** 日本時間の `HH:mm:ss` */
const clock = (iso: string) => new Date(Date.parse(iso) + JST_MS).toISOString().slice(11, 19)
/** 記録が電話からどれだけずれているか。記録の時刻は分までしか無いので、秒は出さない */
function gapText(p: PhoneCallPoint): string {
  if (distance(p) < 60_000) return '電話とほぼ同じ時刻 (1 分以内)'
  return `電話の約 ${Math.round(distance(p) / 60_000)} 分${Date.parse(p.at) < Date.parse(props.call.started_at) ? '前' : '後'}`
}
const HOUR_MS = 60 * 60_000
/** 電話の前 (-1) か後 (1) の 1 時間に、記録が 1 件も無いことを伝える文。後の 1 時間がまだ過ぎていなければ「まだ」 */
function gapRowText(side: -1 | 1): string {
  const started = Date.parse(props.call.started_at)
  const [from, to] = [started, started + side * HOUR_MS].sort((a, b) => a - b).map(ms => clock(new Date(ms).toISOString()).slice(0, 5))
  return `${from}〜${to} ${started + side * HOUR_MS > Date.now() ? 'まだ' : ''}記録なし`
}
const title = computed(() => `${jstMonthDay(jstTodayDate(new Date(props.call.started_at)))} ${clock(props.call.started_at)}`)

/** 線と点の、地図の端からの余白 (px) */
const PADDING = 30
let map: google.maps.Map | undefined
const markers = new Map<number, google.maps.Marker>()

function styleOf(i: number): google.maps.MarkerOptions {
  const on = i === selected.value
  return {
    // 電話に一番近い点を一番上に
    zIndex: i === nearest.value ? points.value.length : i,
    icon: {
      path: google.maps.SymbolPath.CIRCLE,
      scale: i === nearest.value ? 10 : on ? 8 : 5,
      strokeColor: on ? '#111827' : '#ffffff',
      strokeWeight: on ? 3 : 1,
      fillColor: i === nearest.value ? '#dc2626' : '#2563eb',
      fillOpacity: 1,
    },
  }
}

function scrollToRow(i: number) {
  table.value?.querySelectorAll('[data-testid="phone-positions-row"]')[i]?.scrollIntoView({ block: 'nearest' })
}

function select(i: number) {
  const before = selected.value
  selected.value = i
  for (const n of [before, i]) if (n !== null) markers.get(n)?.setOptions(styleOf(n))
  // 地図の外に在るときだけ、見える所まで動かす
  if (markers.has(i)) map!.panToBounds(new google.maps.LatLngBounds(latLng(points.value[i]!)), PADDING)
  scrollToRow(i)
}

async function drawMap() {
  await loadGoogleMaps()
  // 読み込みの間に閉じられた・鍵が断られている
  if (!mapBox.value) return
  map = new google.maps.Map(mapBox.value, {
    minZoom: 5,
    // 点が 1 つでも寄りすぎない。全部の点が入ったら、下で手で寄れるようにする
    maxZoom: 16,
    gestureHandling: 'greedy',
    clickableIcons: false,
    mapTypeControl: false,
    streetViewControl: false,
    fullscreenControl: false,
  })
  google.maps.event.addListenerOnce(map, 'idle', () => map!.setOptions({ maxZoom: 18 }))

  // 通った順に線でつなぐ。車両が替わったら切る
  const bounds = new google.maps.LatLngBounds()
  const lines: google.maps.LatLngLiteral[][] = []
  points.value.forEach((p, i) => {
    if (i === 0 || p.vehicle_name !== points.value[i - 1]!.vehicle_name) lines.push([])
    const position = latLng(p)
    if (!position) return
    lines.at(-1)!.push(position)
    bounds.extend(position)
    const marker = new google.maps.Marker({ map, position, ...styleOf(i) })
    marker.addListener('click', () => select(i))
    markers.set(i, marker)
  })
  for (const path of lines) if (path.length > 1) new google.maps.Polyline({ map, path, strokeColor: '#2563eb', strokeWeight: 3, strokeOpacity: 0.6, clickable: false })
  map.fitBounds(bounds, PADDING)
}

function onKeydown(e: KeyboardEvent) {
  // 着信の表で開くのに使った A は、ここにも届くことがある (`defaultPrevented`)。開いてすぐ閉じない
  const a = e.code === 'KeyA' && !e.repeat && !e.ctrlKey && !e.altKey && !e.metaKey && !e.defaultPrevented
  if (e.key === 'Escape' || a) emit('close')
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
    drawError.value = `地図を出せませんでした: ${(e as Error).message}`
  }
})
onUnmounted(() => document.removeEventListener('keydown', onKeydown))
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
          <div v-else-if="hasMap" ref="mapBox" class="h-[45vh] rounded border" data-testid="phone-positions-map" />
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
                  <tr v-if="i === callAt && i === 0" class="border-b border-gray-100 text-xs text-gray-500" data-testid="phone-positions-gap">
                    <td class="py-1 px-2" colspan="4">{{ gapRowText(-1) }}</td>
                  </tr>
                  <tr v-if="i === callAt" class="border-b border-gray-100 text-red-600 font-bold" data-testid="phone-positions-call">
                    <td class="py-1 px-2">{{ clock(call.started_at) }} 電話</td>
                    <td colspan="3" />
                  </tr>
                  <tr v-if="i === callAt && !p" class="border-b border-gray-100 text-xs text-gray-500" data-testid="phone-positions-gap">
                    <td class="py-1 px-2" colspan="4">{{ gapRowText(1) }}</td>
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
                    <td class="py-1 px-2 whitespace-normal"><AddressLines v-if="p.address" :address="p.address" /><template v-else-if="!latLng(p)">位置なし</template></td>
                    <td class="py-1 px-2 text-right"><SpeedBadge :speed="p.speed" /></td>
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
