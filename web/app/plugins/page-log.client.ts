/**
 * ルートが変わるたびに `PC PAGE <ルート名>` を端末ログへ 1 行出す (Refs ippoan/alc-app#813)。
 * 名前の付け方と重複抑止は `utils/page-log.ts`。最初のルートは afterEach が拾えないことがあるので
 * `isReady` の後にも 1 回出す (同じ名前なら重複抑止で 1 行)。
 */
import { notePage, routeLogName } from '~/utils/page-log'

export default defineNuxtPlugin(() => {
  const router = useRouter()
  router.afterEach(to => notePage(routeLogName(to)))
  void router.isReady().then(() => notePage(routeLogName(router.currentRoute.value)))
})
