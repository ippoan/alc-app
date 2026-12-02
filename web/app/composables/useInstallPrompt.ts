/**
 * PWA のインストールの口 (点呼受付の「アプリとして入れる」と、入れ直しの案内)。
 *
 * - Chrome は入れられるページで `beforeinstallprompt` を出す。既定の案内を止めて (preventDefault)
 *   手元に持ち、画面のボタンから `prompt()` で Chrome のインストール画面を開く。同じ id のアプリが
 *   入っているあいだは Chrome がこの合図を出さない (= ボタンは出ない)。
 * - ページからはアンインストールできない。旧名「IT点呼」で入っているアプリは、利用者が ⋮ から
 *   外して入れ直すしかないので、アプリの窓 (standalone) では手順を出す。アプリの名前は
 *   ページから読めないので、「名前は直っている」の確認を端末に覚えて (localStorage) 以後は出さない。
 *   入れた (`appinstalled`) ときも覚える — 新しく入れたアプリは今の名前で入っている。
 */

/** Chrome の `beforeinstallprompt` (標準の型に無い) */
export interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}

/** 「アプリの名前は今の名前になっている」の印 (端末ごと) */
export const APP_NAME_CONFIRMED_KEY = 'alc_pwa_app_name_confirmed'

function readConfirmed(): boolean {
  try {
    return localStorage.getItem(APP_NAME_CONFIRMED_KEY) === '1'
  }
  catch {
    return false
  }
}

function writeConfirmed(): void {
  try {
    localStorage.setItem(APP_NAME_CONFIRMED_KEY, '1')
  }
  catch {
    // 書けない (プライベートウィンドウ等) ときは、この表示の間だけ閉じる
  }
}

export function useInstallPrompt() {
  const deferred = shallowRef<BeforeInstallPromptEvent | null>(null)
  /** アプリの窓で開いているか (SSR では分からないので mount 後に決める) */
  const standalone = ref(false)
  const nameConfirmed = ref(true)
  const canInstall = computed(() => deferred.value !== null)

  function confirmName(): void {
    writeConfirmed()
    nameConfirmed.value = true
  }

  function onPrompt(e: Event): void {
    e.preventDefault()
    deferred.value = e as BeforeInstallPromptEvent
  }

  function onInstalled(): void {
    deferred.value = null
    confirmName()
  }

  onMounted(() => {
    standalone.value = window.matchMedia('(display-mode: standalone)').matches
    nameConfirmed.value = readConfirmed()
    window.addEventListener('beforeinstallprompt', onPrompt)
    window.addEventListener('appinstalled', onInstalled)
  })

  onBeforeUnmount(() => {
    window.removeEventListener('beforeinstallprompt', onPrompt)
    window.removeEventListener('appinstalled', onInstalled)
  })

  /** Chrome のインストール画面を開く。入れたら true。合図が無ければ何もせず false */
  async function install(): Promise<boolean> {
    const e = deferred.value
    if (!e) return false
    // 合図は 1 回しか使えない
    deferred.value = null
    await e.prompt()
    const { outcome } = await e.userChoice
    return outcome === 'accepted'
  }

  return { canInstall, standalone, nameConfirmed, confirmName, install }
}
