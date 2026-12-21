<script setup lang="ts">
/**
 * デジタコの位置の記録を、上の地図 (Google マップ) と下の表に出す部品。電話の前後の位置の窓 (`PhoneCallPositions`) と、
 * 点呼簿の車のその日の動態の窓 (`VehicleDayTrack`) が使う。
 *
 * 地図の点を押すと表の行が、行を押すと地図の点が選ばれる。位置 (緯度経度) の無い行は表にだけ出す。
 * 点は通った順に線でつなぐ (車両が替わったら切る)。`nearest` の行は目立たせ、地図の点を赤く大きくする。
 * 地図は出す点が在るときだけ読み込む。読めなくても (鍵が断られても) 表は出る。
 * 表の各行の前に `before` (最後に `p` が null の 1 回) を、時刻の後ろに `time` を差し込める。
 */
import type { PhoneCallPoint } from '~/types'
import { googleMapDenied, loadGoogleMaps } from '~/utils/google-map'

const props = withDefaults(defineProps<{
  points: PhoneCallPoint[]
  /** 目立たせる行の番目 (無ければ -1) */
  nearest?: number
  /** 状態の列で、休息を目立つ色にする */
  markRest?: boolean
}>(), { nearest: -1, markRest: false })
defineSlots<{
  note?: () => unknown
  before?: (p: { i: number, p: PhoneCallPoint | null }) => unknown
  time?: (p: { i: number, p: PhoneCallPoint }) => unknown
}>()

const drawError = ref<string | null>(null)
const mapError = computed(() => googleMapDenied.value ? '地図を出せませんでした: Google マップの鍵が断られました' : drawError.value)
const mapBox = useTemplateRef<HTMLElement>('mapBox')
const table = useTemplateRef<HTMLElement>('table')
/** 押した行の番目 */
const selected = ref<number | null>(null)

const latLng = (p: PhoneCallPoint): google.maps.LatLngLiteral | null => p.latitude === null || p.longitude === null ? null : { lat: p.latitude, lng: p.longitude }
const hasMap = computed(() => props.points.some(latLng))
/** 日本時間の `HH:mm` */
const time = (p: PhoneCallPoint) => new Date(Date.parse(p.at) + 9 * 60 * 60_000).toISOString().slice(11, 16)

/** 線と点の、地図の端からの余白 (px) */
const PADDING = 30
let map: google.maps.Map | undefined
const markers = new Map<number, google.maps.Marker>()

function styleOf(i: number): google.maps.MarkerOptions {
  const on = i === selected.value
  return {
    // 目立たせる点を一番上に
    zIndex: i === props.nearest ? props.points.length : i,
    icon: {
      path: google.maps.SymbolPath.CIRCLE,
      scale: i === props.nearest ? 10 : on ? 8 : 5,
      strokeColor: on ? '#111827' : '#ffffff',
      strokeWeight: on ? 3 : 1,
      fillColor: i === props.nearest ? '#dc2626' : '#2563eb',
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
  if (markers.has(i)) map!.panToBounds(new google.maps.LatLngBounds(latLng(props.points[i]!)), PADDING)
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
  props.points.forEach((p, i) => {
    if (i === 0 || p.vehicle_name !== props.points[i - 1]!.vehicle_name) lines.push([])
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

onMounted(async () => {
  scrollToRow(props.nearest)
  if (!hasMap.value) return
  try {
    await drawMap()
  }
  catch (e) {
    drawError.value = `地図を出せませんでした: ${(e as Error).message}`
  }
})
</script>

<template>
  <p v-if="mapError" class="px-3 py-2 rounded text-red-700 bg-red-50" data-testid="phone-positions-map-error">{{ mapError }}</p>
  <div v-else-if="hasMap" ref="mapBox" class="h-[45vh] rounded border" data-testid="phone-positions-map" />
  <p v-else class="text-gray-500" data-testid="phone-positions-no-map">地図に出せる位置がありません</p>
  <slot name="note" />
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
        <!-- 最後の null は、どの記録よりも後に差し込む行の場所 -->
        <template v-for="(p, i) in [...points, null]" :key="i">
          <slot name="before" :i="i" :p="p" />
          <tr
            v-if="p"
            class="border-b border-gray-100 cursor-pointer"
            :class="[i === nearest ? 'bg-red-50 font-bold' : 'hover:bg-gray-50', { 'outline outline-2 -outline-offset-2 outline-gray-900': i === selected }]"
            :aria-selected="i === selected"
            data-testid="phone-positions-row"
            @click="select(i)"
          >
            <td class="py-1 px-2">{{ time(p) }}<slot name="time" :i="i" :p="p" /></td>
            <td class="py-1 px-2 whitespace-normal"><AddressLines v-if="p.address" :address="p.address" /><template v-else-if="!latLng(p)">位置なし</template></td>
            <td class="py-1 px-2 text-right"><SpeedBadge :speed="p.speed" /></td>
            <td class="py-1 px-2" :class="{ 'text-purple-700 font-medium': markRest && p.state === '休息' }" data-testid="phone-positions-state">{{ p.state }}</td>
          </tr>
        </template>
      </tbody>
    </table>
  </div>
</template>
