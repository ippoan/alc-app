<script setup lang="ts">
import type { ApiVeinGeneration, ApiVeinGenerationNote } from '~/utils/api'
import { formatJst } from '~/utils/vein-trim-view'
import {
  approvalText,
  entryCountText,
  generationHeadText,
  generationNote,
  genLabel,
  latestNoteText,
  noteInputError,
  parseNoteTags,
  rollbackTarget,
  servingOf,
  wouldLeaveNoApproved,
} from '~/utils/vein-generations'

/**
 * 人ごとのタブの 1 人分の世代の一覧 (新しい順。Refs ippoan/alc-app#745)。世代ごとに 状態・承認の方法・登録した端末と時刻・枚数・
 * 備考を出し、承認 / 取り消し / 承認し直し / 1 つ前に戻す / 備考を書く・取り下げ をする。呼ぶのは親 (サーバーへの送信と読み直しは親が持つ)。
 * 端末ごとに、その端末で登録した承認済みの一番新しい世代 (無ければ全体の最新) を配る。承認待ちの世代は登録した端末だけが使い、承認すると、この世代を配る端末が切り替わる
 */
const props = defineProps<{
  name: string
  generations: ApiVeinGeneration[]
  /** 世代 id → 備考 (取り下げ済みも含む。古い順) */
  notes: Record<string, ApiVeinGenerationNote[]>
  deviceLabel: (id: string | null) => string
  busy: boolean
}>()

const emit = defineEmits<{
  approve: [g: ApiVeinGeneration]
  revoke: [g: ApiVeinGeneration, allowEmpty: boolean]
  rollback: []
  addNote: [g: ApiVeinGeneration, body: string, tags: string[]]
  retractNote: [note: ApiVeinGenerationNote]
}>()

const serving = computed(() => servingOf(props.generations))
const rollback = computed(() => rollbackTarget(props.generations))

/** 確認を出している操作 (世代 id と種類)。1 つだけ */
const confirm = ref<{ id: string, kind: 'revoke' | 'revoke-last' | 'rollback' | 'approve-old' } | null>(null)

function ask(g: ApiVeinGeneration, kind: 'revoke' | 'approve'): void {
  if (kind === 'approve') {
    // 取り消した世代の承認し直しは、いま配っている世代より古ければ配られない (履歴のまま承認済みになる)
    confirm.value = g.status === 'revoked' ? { id: g.id, kind: 'approve-old' } : null
    if (!confirm.value) emit('approve', g)
    return
  }
  confirm.value = { id: g.id, kind: wouldLeaveNoApproved(props.generations, g) ? 'revoke-last' : 'revoke' }
}

function okConfirm(g: ApiVeinGeneration): void {
  const kind = confirm.value?.kind
  confirm.value = null
  if (kind === 'approve-old') emit('approve', g)
  else emit('revoke', g, kind === 'revoke-last')
}

function okRollback(): void {
  confirm.value = null
  emit('rollback')
}

interface Draft { open: boolean, body: string, tags: string, error: string | null }
const drafts = reactive<Record<string, Draft>>({})

function draftOf(g: ApiVeinGeneration): Draft {
  return (drafts[g.id] ??= { open: false, body: '', tags: '', error: null })
}

function sendNote(g: ApiVeinGeneration): void {
  const d = draftOf(g)
  const tags = parseNoteTags(d.tags)
  d.error = noteInputError(d.body, tags)
  if (d.error) return
  emit('addNote', g, d.body.trim(), tags)
  d.body = ''
  d.tags = ''
  d.open = false
}

/** 備考を全部出している世代 */
const expanded = reactive<Record<string, boolean>>({})

function statusClass(g: ApiVeinGeneration): string {
  if (g.status === 'pending') return 'bg-amber-100 text-amber-800'
  if (g.status === 'approved') return g.serving ? 'bg-green-100 text-green-800' : 'bg-gray-100 text-gray-600'
  return 'bg-gray-100 text-gray-500'
}
</script>

<template>
  <div class="space-y-2" data-testid="vgp-root">
    <div v-if="rollback" class="flex flex-wrap items-center gap-2">
      <button data-testid="vgp-rollback" :disabled="busy" class="rounded border border-gray-400 px-2 py-0.5" @click="confirm = { id: '', kind: 'rollback' }">
        1 つ前 ({{ genLabel(rollback.to.generation) }}) に戻す
      </button>
      <span class="text-gray-500">{{ genLabel(rollback.revoke.generation) }} を取り消し、{{ genLabel(rollback.to.generation) }} を配ります (取り消した世代は後で承認し直せます)</span>
    </div>
    <div v-if="confirm?.kind === 'rollback' && rollback" data-testid="vgp-rollback-confirm" class="space-y-1 rounded border border-amber-300 bg-amber-50 p-2">
      <p>{{ name }} さんの {{ genLabel(rollback.revoke.generation) }} を取り消し、{{ genLabel(rollback.to.generation) }} に戻します。この世代を配る端末が次の同期で {{ genLabel(rollback.to.generation) }} に書き直されます</p>
      <button data-testid="vgp-rollback-ok" :disabled="busy" class="mr-2 rounded bg-red-600 px-2 py-0.5 text-white" @click="okRollback">戻す</button>
      <button data-testid="vgp-rollback-cancel" class="rounded border border-gray-300 px-2 py-0.5" @click="confirm = null">やめる</button>
    </div>

    <p v-if="generations.length === 0" data-testid="vgp-none" class="text-gray-500">世代がありません</p>
    <ul v-else class="space-y-2">
      <li
        v-for="g in generations"
        :key="g.id"
        data-testid="vgp-gen"
        class="rounded border border-gray-200 bg-white p-2"
        :class="g.status === 'revoked' ? 'opacity-70' : ''"
      >
        <p class="flex flex-wrap items-center gap-2">
          <span class="rounded px-1.5 py-0.5 text-xs font-bold" :class="statusClass(g)" data-testid="vgp-badge">{{ genLabel(g.generation) }}{{ g.serving ? ' 配信中' : '' }}</span>
          <span data-testid="vgp-head">{{ generationHeadText(g, deviceLabel) }}</span>
        </p>
        <p v-if="approvalText(g)" class="text-gray-600" data-testid="vgp-approval">{{ approvalText(g) }}</p>
        <p v-if="g.status === 'revoked' && g.revoked_at" class="text-gray-600" data-testid="vgp-revoked">{{ formatJst(g.revoked_at) }} に取り消し</p>
        <p class="text-gray-600" data-testid="vgp-count">{{ entryCountText(g) }}</p>
        <p v-if="generationNote(g, serving, deviceLabel)" class="text-gray-600" data-testid="vgp-note">{{ generationNote(g, serving, deviceLabel) }}</p>

        <div class="mt-1 flex flex-wrap items-center gap-2">
          <button v-if="g.status === 'pending'" data-testid="vgp-approve" :disabled="busy" class="rounded bg-emerald-600 px-2 py-0.5 text-white disabled:opacity-50" @click="ask(g, 'approve')">承認する</button>
          <button v-if="g.status === 'revoked'" data-testid="vgp-reapprove" :disabled="busy" class="rounded border border-emerald-600 px-2 py-0.5 text-emerald-700 disabled:opacity-50" @click="ask(g, 'approve')">承認し直す</button>
          <button v-if="g.status !== 'revoked'" data-testid="vgp-revoke" :disabled="busy" class="rounded border border-red-600 px-2 py-0.5 text-red-700 disabled:opacity-50" @click="ask(g, 'revoke')">取り消す</button>
          <button data-testid="vgp-note-open" class="rounded border border-gray-300 px-2 py-0.5" @click="draftOf(g).open = !draftOf(g).open">備考を書く</button>
        </div>
        <div v-if="confirm?.id === g.id && confirm.kind !== 'rollback'" data-testid="vgp-confirm" class="mt-1 space-y-1 rounded border border-amber-300 bg-amber-50 p-2">
          <p v-if="confirm.kind === 'revoke-last'">{{ genLabel(g.generation) }} は承認済みの最後の世代です。取り消すと全端末から {{ name }} さんの指静脈が消え、登録し直しまで照合できません</p>
          <p v-else-if="confirm.kind === 'revoke'">{{ genLabel(g.generation) }} を取り消します{{ g.serving ? ' (その世代を配っていた端末が 1 つ前の承認済みの世代に書き直されます)' : '' }}</p>
          <p v-else>{{ genLabel(g.generation) }} を承認し直します{{ serving && g.generation < serving.generation ? ` (${genLabel(serving.generation)} より古いので、承認しても配られません)` : '' }}</p>
          <button data-testid="vgp-confirm-ok" :disabled="busy" class="mr-2 rounded bg-red-600 px-2 py-0.5 text-white" @click="okConfirm(g)">{{ confirm.kind === 'approve-old' ? '承認し直す' : '取り消す' }}</button>
          <button data-testid="vgp-confirm-cancel" class="rounded border border-gray-300 px-2 py-0.5" @click="confirm = null">やめる</button>
        </div>

        <div class="mt-1" data-testid="vgp-notes">
          <p v-if="g.note_count > 0" data-testid="vgp-notes-summary">
            備考 {{ g.note_count }} 件
            <span v-if="latestNoteText(notes[g.id])" data-testid="vgp-notes-latest" class="text-gray-600">: {{ latestNoteText(notes[g.id]) }}</span>
            <button data-testid="vgp-notes-toggle" class="ml-1 text-gray-500 underline" @click="expanded[g.id] = !expanded[g.id]">{{ expanded[g.id] ? '閉じる' : '開く' }}</button>
          </p>
          <ul v-if="expanded[g.id]" class="mt-1 space-y-1" data-testid="vgp-notes-list">
            <li v-for="n in notes[g.id] ?? []" :key="n.id" data-testid="vgp-note-item" class="rounded bg-gray-50 px-2 py-1" :class="n.retracted_at ? 'text-gray-400 line-through' : ''">
              <span class="whitespace-pre-wrap">{{ n.body }}</span>
              <span v-if="n.tags.length" class="ml-1 text-gray-500">[{{ n.tags.join(' / ') }}]</span>
              <span class="ml-1 text-gray-500">{{ formatJst(n.created_at) }} 管理者</span>
              <span v-if="n.retracted_at" data-testid="vgp-note-retracted" class="ml-1 no-underline">(取り下げ済み {{ formatJst(n.retracted_at) }})</span>
              <button v-else data-testid="vgp-note-retract" :disabled="busy" class="ml-2 text-red-700 underline" @click="emit('retractNote', n)">取り下げる</button>
            </li>
          </ul>
          <div v-if="draftOf(g).open" data-testid="vgp-note-form" class="mt-1 space-y-1 rounded border border-gray-300 bg-gray-50 p-2">
            <textarea v-model="draftOf(g).body" data-testid="vgp-note-body" rows="2" class="w-full rounded border border-gray-300 p-1" placeholder="例: 中指は写らないので薬指で登録" />
            <input v-model="draftOf(g).tags" data-testid="vgp-note-tags" class="w-full rounded border border-gray-300 p-1" placeholder="タグ (任意。カンマか空白で区切る)">
            <p v-if="draftOf(g).error" data-testid="vgp-note-error" class="text-red-600">{{ draftOf(g).error }}</p>
            <p class="text-gray-500">書いた備考は消せません (間違いは取り下げます)。端末には出ません</p>
            <button data-testid="vgp-note-send" :disabled="busy" class="rounded bg-blue-600 px-2 py-0.5 text-white disabled:opacity-50" @click="sendNote(g)">備考を残す</button>
          </div>
        </div>
      </li>
    </ul>
  </div>
</template>
