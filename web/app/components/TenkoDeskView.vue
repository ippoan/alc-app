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
    <!-- 電話の着信履歴と、昨日・今日の点呼履歴 (運行者の通常点呼の下の打刻履歴と同じ部品を席の鍵で出す)。真ん中に寄せて横に並べ、ウィンドウを半分の幅にしたとき (1280px 未満) は縦に積む -->
    <div class="mt-4 mx-auto max-w-4xl xl:max-w-7xl grid grid-cols-1 xl:grid-cols-5 gap-4 items-start" data-testid="desk-histories">
      <PhoneCallHistory class="min-w-0 xl:col-span-3" />
      <TodayPunchHistory :days="2" scope="manager-device" collapsible class="min-w-0 xl:col-span-2" />
    </div>
  </div>
</template>
