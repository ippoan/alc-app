import type { Ref, ComputedRef } from 'vue'

/**
 * インストールの単位。`index.vue` の RoleTab 5 つ (運行者 / 運行管理者 / システム管理者 /
 * 汎用管理 / 点呼受付) に、運行者タブの中の血圧測定タブ (`?tab=bp`) を別アプリとして
 * 切り出した `'bp'` を足したもの (Refs ippoan/alc-app-s3#135)。`?role=` に書けるのは
 * RoleTab の 5 つ (と旧 `it_tenko`) だけで、`'bp'` は `?tab=` から決まる。
 */
export type ManifestRole = 'driver' | 'manager' | 'admin' | 'general' | 'tenko_desk' | 'bp' | 'share'

/** `?role=` として受け付ける値 (= index.vue の RoleTab) */
const ROLES: ManifestRole[] = ['driver', 'manager', 'admin', 'general', 'tenko_desk']

/**
 * 旧「IT点呼」の役割タブの `?role=`。点呼受付へ一本化したので、この値は点呼受付として開く。
 * インストール済みの IT点呼 の PWA は start_url と manifest の id がこの値なので受け続ける
 */
export const LEGACY_IT_TENKO_ROLE = 'it_tenko'

/** 血圧測定タブの `?tab=` (index.vue の DriverSubTab と同じ値) */
export const BP_TAB = 'bp'

/** `<link rel="manifest">` と `<meta name="theme-color">` の組 */
export interface RoleManifest {
  href: string
  themeColor: string
}

/**
 * 運行者 (点呼キオスク) 用。`admin` / `general` もこちらを使う — 別アプリにはしない。
 */
export const DRIVER_MANIFEST: RoleManifest = {
  href: '/manifest-driver.webmanifest',
  themeColor: '#1e40af',
}

/** 運行管理者用。`id` / `start_url` が違うので Chrome は別アプリとして扱う */
export const MANAGER_MANIFEST: RoleManifest = {
  href: '/manifest-manager.webmanifest',
  themeColor: '#b45309',
}

/**
 * 血圧測定端末用 (Refs ippoan/alc-app-s3#135)。測る場所と点呼する場所を分けたいので、
 * 血圧だけを測る端末を別アイコンでインストールできるようにする。
 * `start_url` が `?tab=bp` なので、起動すると血圧測定タブが開く。
 */
export const BP_MANIFEST: RoleManifest = {
  href: '/manifest-bp.webmanifest',
  themeColor: '#0f766e',
}

/**
 * 運行管理者側の受け画面「点呼受付」用 (Refs ippoan/alc-app#387)。役割タブ「点呼受付」
 * (`?role=tenko_desk`) を別アイコンでインストールできるようにする。
 *
 * **ファイルと manifest の `id` は旧「IT点呼」のまま** (`/?role=it_tenko`)。id が同じなので、
 * 席にインストール済みの IT点呼 の PWA は作り直さずに名前と start_url だけが点呼受付へ更新される。
 *
 * **manifest は URL の `?role=` だけで決まる** (SSR の HTML に出すため)。受け画面はどの端末でも
 * `?role=tenko_desk` (旧 `?role=it_tenko`) で開くので (`index.vue`)、画面と manifest は常に揃う。
 */
export const TENKO_DESK_MANIFEST: RoleManifest = {
  href: '/manifest-it-tenko.webmanifest',
  themeColor: '#6d28d9',
}

/**
 * 画面共有のアプリ用。システム管理者にパソコンの画面を見せる専用のドメイン (`SHARE_APP_ORIGIN`) を別アイコンで入れる。
 * 点呼の画面と別のウィンドウに置けるので、どの画面を操作していても共有が切れない。
 *
 * **別ドメインにしているのは Chrome のため** — alc.ippoan.org の各アプリは scope が `/` なので、同じドメインの
 * ページは入れてあるアプリ (点呼受付など) の範囲に入り、Chrome がインストールの代わりに「点呼受付で開く」を出す
 */
export const SHARE_MANIFEST: RoleManifest = {
  href: '/manifest-share.webmanifest',
  themeColor: '#0369a1',
}

/** 画面共有のアプリのドメイン (本番)。worker の custom domain (`web/wrangler.jsonc`) と同じ値 */
export const SHARE_APP_ORIGIN = 'https://alc-share.ippoan.org'

/**
 * 画面共有のアプリのドメインか。先頭のラベルが `alc-share` で始まるもの (本番 `alc-share.ippoan.org`、
 * 名前を揃えた staging など)。このドメインではトップ (`/`) がそのまま画面共有の画面になる
 */
export function isShareAppHost(hostname: string): boolean {
  return hostname.split('.')[0]!.startsWith('alc-share')
}

/** 運行者以外の manifest。ここに無いロールは運行者と同じ扱い (別アプリにしない) */
const MANIFEST_BY_ROLE: Partial<Record<ManifestRole, RoleManifest>> = {
  manager: MANAGER_MANIFEST,
  tenko_desk: TENKO_DESK_MANIFEST,
  bp: BP_MANIFEST,
  share: SHARE_MANIFEST,
}

/** vue-router は同名クエリが複数あると配列で返すので先頭だけ見る (index.vue の queryTab と同じ) */
function first(v: unknown): string | undefined {
  const s = Array.isArray(v) ? v[0] : v
  return typeof s === 'string' ? s : undefined
}

/**
 * URL クエリからインストールの単位を決める。`index.vue` の activeRole の初期値と同じ規則:
 * 着信通知からの直行 (`?mode=incoming_call`) は運行管理者、それ以外は `?role=`、
 * 未知の値と無指定は運行者。
 *
 * ただし運行者のうち血圧測定タブ (`?tab=bp`) だけは別アプリ (`'bp'`) として扱う —
 * 血圧しか測らない端末を別アイコンで入れるため。`?tab=` は運行者のときしか
 * サブタブの意味を持たないので (index.vue の onAdminTabChange 参照)、
 * 運行管理者・システム管理者・点呼受付 の `?tab=bp` は素通しする。
 */
export function manifestRoleFromQuery(query: Record<string, unknown>): ManifestRole {
  if (first(query.mode) === 'incoming_call') return 'manager'
  const raw = first(query.role)
  const role = (raw === LEGACY_IT_TENKO_ROLE ? 'tenko_desk' : raw) as ManifestRole | undefined
  const resolved = role && ROLES.includes(role) ? role : 'driver'
  if (resolved === 'driver' && first(query.tab) === BP_TAB) return 'bp'
  return resolved
}

/** ホスト名と URL クエリからインストールの単位を決める。画面共有のアプリのドメインだけはホスト名で決まる */
export function manifestRoleFromRoute(hostname: string, query: Record<string, unknown>): ManifestRole {
  if (isShareAppHost(hostname)) return 'share'
  return manifestRoleFromQuery(query)
}

/**
 * 運行者・運行管理者・血圧測定端末・点呼受付 を別々の PWA としてインストールできるように、
 * manifest を出し分ける (Refs #179, ippoan/alc-app-s3#135, ippoan/alc-app#387)。実体は
 * `web/public/manifest-{driver,manager,bp,it-tenko}.webmanifest`。
 *
 * 呼び出すのは `app.vue` 1 か所だけ — トップ画面 (`index.vue`) から呼ぶと、
 * 認証の初期化が終わるまで `app.vue` がスピナーだけを描くぶん SSR の HTML に
 * `<link rel="manifest">` が出ず、Chrome が初回ロード時点で manifest を読めない。
 */
export function useRoleManifest(role: Ref<ManifestRole> | ComputedRef<ManifestRole>) {
  const manifest = computed(() => MANIFEST_BY_ROLE[role.value] ?? DRIVER_MANIFEST)
  const manifestHref = computed(() => manifest.value.href)
  const themeColor = computed(() => manifest.value.themeColor)
  return { manifest, manifestHref, themeColor }
}

/**
 * 画面の中で役割を切り替えたときの manifest の役割。`index.vue` は役割タブを押すと URL を
 * `history.replaceState` で書き換えるだけで、ルーター (`route.query`) には伝わらない。そのままだと
 * `/` で開いて「点呼受付」を押した画面が運行者の manifest (点呼キオスク) を指し続け、
 * その状態でインストールすると「点呼キオスク」として入る。`index.vue` が URL を書き換えるたびに
 * ここへ書き、`app.vue` は値があれば URL より優先する (null = まだ切り替えていない = URL のまま)。
 *
 * 二重起動の検知 (`useSingleInstance`) は起動時の URL のままにする — 切り替えのたびにロックを
 * 取り直すと、同じ窓の中で自分自身と衝突する。
 */
export function useManifestRoleOverride() {
  return useState<ManifestRole | null>('alc-manifest-role-override', () => null)
}

/** `history.replaceState` に渡す検索文字列 (先頭の `?` は有っても無くてもよい) から役割を決める */
export function manifestRoleFromSearch(search: string): ManifestRole {
  return manifestRoleFromQuery(Object.fromEntries(new URLSearchParams(search)))
}
