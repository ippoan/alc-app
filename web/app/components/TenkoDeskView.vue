<script setup lang="ts">
/**
 * 点呼受付: 遠隔点呼と IT点呼 を 1 つの画面で受ける (2026-11-02 ユーザー指示。旧「IT点呼」の役割タブは 2026-12-02 にこちらへ一本化した)。
 *
 * 画面は IT点呼 の受け画面 (`TenkoItAdminView`) そのもので、着信の一覧に遠隔点呼の部屋も「遠隔」の行として並べる
 * (「行で IT か遠隔かわかればよくね」)。遠隔の行の「通話する」は、埋め込んだ `TenkoRemoteAdminView` (自前の一覧は
 * 出さない) が受け持つ — 全画面の通話・判定は今までの遠隔点呼と同じ。通話前の本人確認は IT点呼 と同じ席の確認を
 * 通し、そこで生体 (顔・指静脈) で確かめた人なら遠隔点呼では確かめ直さない (Refs ippoan/alc-app#1015)。
 *
 * 最上段の役割タブ `tenko_desk` に置く。IT点呼 と同じく**ログインなし**。判定者は今までどおり別々
 * (IT点呼 は席に登録した運行管理者、遠隔点呼は通話前に指静脈で確かめた運行管理者)。
 *
 * 2 つは同じマイク・カメラと指静脈の機器を使うので、片方が通話中・確認中の間はもう片方を止める
 * (`busy` を受けて相手に `blocked` を渡す)。携帯への電話 (`PhoneCallReception`) も同じマイクを使うので、同じ決まりに入れる。
 */
import type { ApiEmployee } from '~/types'
import { splitRooms } from '~/utils/it-tenko'

const { activeRooms } = useActiveRooms()
const remoteRooms = computed(() => splitRooms(activeRooms.value).remote)
const remoteBusy = ref(false)
const itBusy = ref(false)
const phoneBusy = ref(false)
const remote = ref<{ requestCall: (roomId: string, manager?: ApiEmployee) => unknown } | null>(null)

/**
 * 遠隔の行の「通話する」。席の確認 (顔・指静脈・社員番号) を通った後に来る。生体で確かめた運行管理者が渡されたら、
 * 遠隔点呼は確かめ直さずに通話を始める (Refs ippoan/alc-app#1015)。席の busy が遠隔の `blocked` から
 * 下りるのを待ってから渡す
 */
async function onRemoteCall(roomId: string, manager?: ApiEmployee) {
  await nextTick()
  remote.value?.requestCall(roomId, manager)
}

/** 2 つの表の文字の大きさを、この PC だけに覚えておく鍵 */
const TEXT_SIZE_STORAGE_KEY = 'tenko-desk-text-size'
/**
 * 文字の大きさの選択肢。大・特大は倍率のぶん場所を取るので、横に並べる幅の境目を 1536px に上げ、
 * 点呼履歴の表の高さ (画面の高さから決まる) は倍率で割って画面に収める。
 * クラスは Tailwind が拾えるように、組み立てずにそのまま書く
 */
const STANDARD_SIZE = { key: 'standard', label: '標準', grid: 'xl:max-w-7xl xl:grid-cols-5', phone: 'xl:col-span-3', punch: 'xl:col-span-2' }
const TEXT_SIZES = [
  STANDARD_SIZE,
  {
    key: 'large',
    label: '大',
    grid: '[zoom:1.2] 2xl:max-w-7xl 2xl:grid-cols-5 [&_[data-testid=today-punch-scroll]]:max-h-[calc((100vh-10rem)/1.2)]',
    phone: '2xl:col-span-3',
    punch: '2xl:col-span-2',
  },
  {
    key: 'xlarge',
    label: '特大',
    grid: '[zoom:1.4] 2xl:max-w-7xl 2xl:grid-cols-5 [&_[data-testid=today-punch-scroll]]:max-h-[calc((100vh-10rem)/1.4)]',
    phone: '2xl:col-span-3',
    punch: '2xl:col-span-2',
  },
]
const textSize = ref(STANDARD_SIZE)
function selectTextSize(size: typeof STANDARD_SIZE) {
  textSize.value = size
  localStorage.setItem(TEXT_SIZE_STORAGE_KEY, size.key)
}
onMounted(() => {
  const saved = localStorage.getItem(TEXT_SIZE_STORAGE_KEY)
  textSize.value = TEXT_SIZES.find(s => s.key === saved) ?? STANDARD_SIZE
})
</script>

<template>
  <div data-testid="tenko-desk">
    <PhoneCallReception :blocked="itBusy || remoteBusy" @busy="phoneBusy = $event" />
    <TenkoRemoteAdminView ref="remote" embedded :blocked="itBusy || phoneBusy" @busy="remoteBusy = $event" />
    <TenkoItAdminView
      :blocked="remoteBusy || phoneBusy"
      :remote-rooms="remoteRooms"
      @busy="itBusy = $event"
      @remote-call="onRemoteCall"
    />
    <div class="mt-4 flex items-center justify-center gap-2 text-sm text-gray-600" role="group" aria-label="文字の大きさ">
      <span>文字の大きさ:</span>
      <button
        v-for="size in TEXT_SIZES"
        :key="size.key"
        type="button"
        :data-testid="`desk-text-size-${size.key}`"
        :aria-pressed="textSize.key === size.key"
        class="px-3 py-1 rounded border"
        :class="textSize.key === size.key ? 'bg-blue-600 border-blue-600 text-white' : 'bg-white text-gray-600 hover:bg-gray-100'"
        @click="selectTextSize(size)"
      >
        {{ size.label }}
      </button>
    </div>
    <!-- 電話の着信履歴と、昨日・今日の点呼履歴 (運行者の通常点呼の下の打刻履歴と同じ部品を席の鍵で出す)。真ん中に寄せて横に並べ、ウィンドウを半分の幅にしたとき (1280px 未満。文字が大・特大なら 1536px 未満) は縦に積む -->
    <div class="mt-4 mx-auto max-w-4xl grid grid-cols-1 gap-4 items-start" :class="textSize.grid" data-testid="desk-histories">
      <PhoneCallHistory class="min-w-0" :class="textSize.phone" />
      <TodayPunchHistory :days="2" scope="manager-device" collapsible class="min-w-0" :class="textSize.punch" />
    </div>
  </div>
</template>
