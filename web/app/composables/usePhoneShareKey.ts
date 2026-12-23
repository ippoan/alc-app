import { getShareKey } from '~/composables/useShareKeyResponder'
import { setPhoneShareKeyGetter } from '~/utils/api'
import { withTimeout } from '~/utils/fetch-timeout'

/**
 * 「スマホの画面を共有」の一時鍵 (auth-worker の `/device/phone-share-token`、1 時間)。
 *
 * 携帯をつなぐために機体 (Vein Station など) の USB を抜くと、機体の鍵で取った JWT は捨てられる。抜く前に
 * (説明ページを開いたとき・システム管理者がこの PC の画面共有を見始めたとき) 引き換えておき、このタブの sessionStorage に置く (読み込み直しても残り、タブを閉じると消える)。
 * 使えるのは、携帯の画面をシステム管理者に見せることと、つないだ 1 台の記録だけ
 */
const STORAGE_KEY = 'alc-phone-share-key'
/** 期限のこの手前で、もう使わない */
const MARGIN_MS = 60_000
const FETCH_TIMEOUT_MS = 10_000

const key = ref<{ token: string, until: number } | null>(null)
let loaded = false

function load(): void {
  if (loaded) return
  loaded = true
  try {
    const v = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? 'null')
    if (typeof v?.token === 'string' && typeof v?.until === 'number') key.value = { token: v.token, until: v.until }
  }
  catch { /* 壊れた値は無いのと同じ */ }
}

export function usePhoneShareKey() {
  load()
  const authWorkerUrl = (useRuntimeConfig().public.authWorkerUrl as string) || 'https://auth.ippoan.org'

  /** 期限内の一時鍵。無ければ null */
  function current(): string | null {
    return key.value && key.value.until - MARGIN_MS > Date.now() ? key.value.token : null
  }
  setPhoneShareKeyGetter(current)

  /** 機体がつながっている間に引き換える。取れなければ、持っている期限内の鍵のまま */
  async function obtain(): Promise<string | null> {
    const deviceJwt = await getShareKey()
    if (!deviceJwt) return current()
    try {
      const res = await fetch(`${authWorkerUrl}/device/phone-share-token`, withTimeout({
        method: 'POST',
        headers: { Authorization: `Bearer ${deviceJwt}` },
      }, FETCH_TIMEOUT_MS))
      if (!res.ok) return current()
      const body = await res.json() as { access_token: string, expires_in: number }
      key.value = { token: body.access_token, until: Date.now() + body.expires_in * 1000 }
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(key.value))
    }
    catch { /* 通信できない: 持っている鍵のまま */ }
    return current()
  }

  return { current, obtain, until: computed(() => key.value?.until ?? 0) }
}
