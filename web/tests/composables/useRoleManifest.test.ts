import { describe, it, expect } from 'vitest'
import { ref } from 'vue'
import { withSetup } from '../helpers/with-setup'
import {
  useRoleManifest,
  manifestRoleFromQuery,
  manifestRoleFromSearch,
  useManifestRoleOverride,
  DRIVER_MANIFEST,
  MANAGER_MANIFEST,
  BP_MANIFEST,
  TENKO_DESK_MANIFEST,
  SHARE_MANIFEST,
  manifestRoleFromRoute,
  isShareAppHost,
  SHARE_APP_ORIGIN,
  type ManifestRole,
} from '~/composables/useRoleManifest'

describe('useRoleManifest', () => {
  it('manager は運行管理者の manifest と amber の theme-color', () => {
    const role = ref<ManifestRole>('manager')
    const [result, app] = withSetup(() => useRoleManifest(role))
    expect(result.manifestHref.value).toBe('/manifest-manager.webmanifest')
    expect(result.themeColor.value).toBe('#b45309')
    expect(result.manifest.value).toEqual(MANAGER_MANIFEST)
    app.unmount()
  })

  it.each<ManifestRole>(['driver', 'admin', 'general'])(
    '%s は運行者の manifest (別アプリにしない)',
    (r) => {
      const role = ref<ManifestRole>(r)
      const [result, app] = withSetup(() => useRoleManifest(role))
      expect(result.manifestHref.value).toBe('/manifest-driver.webmanifest')
      expect(result.themeColor.value).toBe('#1e40af')
      expect(result.manifest.value).toEqual(DRIVER_MANIFEST)
      app.unmount()
    },
  )

  it('bp は血圧端末の manifest と teal の theme-color (別アプリとしてインストールさせる)', () => {
    const role = ref<ManifestRole>('bp')
    const [result, app] = withSetup(() => useRoleManifest(role))
    expect(result.manifestHref.value).toBe('/manifest-bp.webmanifest')
    expect(result.themeColor.value).toBe('#0f766e')
    expect(result.manifest.value).toEqual(BP_MANIFEST)
    app.unmount()
  })

  it('tenko_desk は点呼受付の manifest と violet の theme-color (別アプリとしてインストールさせる。Refs ippoan/alc-app#387)', () => {
    const role = ref<ManifestRole>('tenko_desk')
    const [result, app] = withSetup(() => useRoleManifest(role))
    expect(result.manifestHref.value).toBe('/manifest-it-tenko.webmanifest')
    expect(result.themeColor.value).toBe('#6d28d9')
    expect(result.manifest.value).toEqual(TENKO_DESK_MANIFEST)
    app.unmount()
  })

  it('ロールタブの切替に追従する', () => {
    const role = ref<ManifestRole>('driver')
    const [result, app] = withSetup(() => useRoleManifest(role))
    expect(result.manifestHref.value).toBe('/manifest-driver.webmanifest')

    role.value = 'manager'
    expect(result.manifestHref.value).toBe('/manifest-manager.webmanifest')
    expect(result.themeColor.value).toBe('#b45309')

    role.value = 'bp'
    expect(result.manifestHref.value).toBe('/manifest-bp.webmanifest')
    expect(result.themeColor.value).toBe('#0f766e')

    role.value = 'tenko_desk'
    expect(result.manifestHref.value).toBe('/manifest-it-tenko.webmanifest')
    expect(result.themeColor.value).toBe('#6d28d9')

    role.value = 'general'
    expect(result.manifestHref.value).toBe('/manifest-driver.webmanifest')
    app.unmount()
  })

  it('share は画面共有の manifest と sky の theme-color (別アプリとしてインストールさせる)', () => {
    const role = ref<ManifestRole>('share')
    const [result, app] = withSetup(() => useRoleManifest(role))
    expect(result.manifestHref.value).toBe('/manifest-share.webmanifest')
    expect(result.themeColor.value).toBe('#0369a1')
    expect(result.manifest.value).toEqual(SHARE_MANIFEST)
    app.unmount()
  })

  it('5 つの manifest は href も theme-color も別 (同じだと Chrome が区別できない)', () => {
    const all = [DRIVER_MANIFEST, MANAGER_MANIFEST, BP_MANIFEST, TENKO_DESK_MANIFEST, SHARE_MANIFEST]
    const hrefs = all.map(m => m.href)
    const colors = all.map(m => m.themeColor)
    expect(new Set(hrefs).size).toBe(hrefs.length)
    expect(new Set(colors).size).toBe(colors.length)
  })
})

describe('manifestRoleFromQuery', () => {
  it.each<[string, Record<string, unknown>, ManifestRole]>([
    ['?role=driver', { role: 'driver' }, 'driver'],
    ['?role=manager', { role: 'manager' }, 'manager'],
    ['?role=admin', { role: 'admin' }, 'admin'],
    ['?role=general', { role: 'general' }, 'general'],
    ['クエリなし', {}, 'driver'],
    ['未知のロール', { role: 'nope' }, 'driver'],
    // 運行管理者側の受け画面「点呼受付」(Refs ippoan/alc-app#387)。別の PWA として入れられる
    ['?role=tenko_desk', { role: 'tenko_desk' }, 'tenko_desk'],
    ['点呼受付 の ?tab=bp は素通し', { role: 'tenko_desk', tab: 'bp' }, 'tenko_desk'],
    // 旧「IT点呼」の役割タブ。インストール済みの IT点呼 の PWA が start_url で開く値なので点呼受付として扱う
    ['旧 ?role=it_tenko は点呼受付', { role: 'it_tenko' }, 'tenko_desk'],
    ['旧 ?role=it_tenko の ?tab=bp も点呼受付', { role: 'it_tenko', tab: 'bp' }, 'tenko_desk'],
    ['着信通知は ?role=it_tenko より優先', { mode: 'incoming_call', role: 'it_tenko' }, 'manager'],
    ['role が空', { role: '' }, 'driver'],
    ['role が null (?role)', { role: null }, 'driver'],
    ['着信通知からの直行', { mode: 'incoming_call' }, 'manager'],
    ['着信通知は role より優先', { mode: 'incoming_call', role: 'driver' }, 'manager'],
    ['mode が別の値', { mode: 'other', role: 'manager' }, 'manager'],
    ['同名クエリが複数 (配列)', { role: ['manager', 'driver'] }, 'manager'],
    ['mode が配列', { mode: ['incoming_call'] }, 'manager'],
    // 血圧測定タブ (`?tab=bp`) は運行者の中の別アプリ (Refs ippoan/alc-app-s3#135)
    ['?role=driver&tab=bp', { role: 'driver', tab: 'bp' }, 'bp'],
    ['role 無しの ?tab=bp', { tab: 'bp' }, 'bp'],
    ['tab が配列', { tab: ['bp', 'tenko'] }, 'bp'],
    ['運行者の別のタブ', { role: 'driver', tab: 'tenko' }, 'driver'],
    ['tab が null', { role: 'driver', tab: null }, 'driver'],
    // `?tab=` は運行者のときしかサブタブの意味を持たない (index.vue の onAdminTabChange)
    ['管理者の ?tab=bp は素通し', { role: 'admin', tab: 'bp' }, 'admin'],
    ['着信通知は ?tab=bp より優先', { mode: 'incoming_call', tab: 'bp' }, 'manager'],
  ])('%s → %s', (_label, query, expected) => {
    expect(manifestRoleFromQuery(query)).toBe(expected)
  })
})

describe('manifestRoleFromSearch (index.vue が書き換えた URL から)', () => {
  it.each<[string, ManifestRole]>([
    ['role=tenko_desk', 'tenko_desk'],
    ['?role=manager', 'manager'],
    ['', 'driver'],
    ['tab=bp&station=bp', 'bp'],
    ['role=admin&tab=devices', 'admin'],
  ])('%s → %s', (search, expected) => {
    expect(manifestRoleFromSearch(search)).toBe(expected)
  })
})

describe('useManifestRoleOverride', () => {
  it('★ 既定は null (= URL のまま)。書いた値はアプリ全体で共有される', () => {
    const a = useManifestRoleOverride()
    a.value = null
    expect(a.value).toBeNull()
    a.value = 'tenko_desk'
    expect(useManifestRoleOverride().value).toBe('tenko_desk')
    a.value = null
  })
})

describe('manifestRoleFromRoute (画面共有のアプリはドメインで決まる)', () => {
  it.each<[string, Record<string, unknown>, ManifestRole]>([
    ['alc-share.ippoan.org', {}, 'share'],
    // `?role=` が付いていてもドメインが優先する
    ['alc-share.ippoan.org', { role: 'manager' }, 'share'],
    ['alc-share-staging.ippoan.org', {}, 'share'],
    ['alc.ippoan.org', { role: 'manager' }, 'manager'],
    ['alc.ippoan.org', {}, 'driver'],
    ['localhost', {}, 'driver'],
    // 先頭のラベル以外に alc-share が在っても画面共有ではない
    ['x.alc-share.ippoan.org', {}, 'driver'],
  ])('%s %o → %s', (hostname, query, expected) => {
    expect(manifestRoleFromRoute(hostname, query)).toBe(expected)
  })

  it('SHARE_APP_ORIGIN は画面共有のアプリのドメイン', () => {
    expect(isShareAppHost(new URL(SHARE_APP_ORIGIN).hostname)).toBe(true)
  })
})
