/*
 * 画面共有のアプリ (alc-share.…) に、その PC で開いている alc のウィンドウの端末の鍵を渡す中継 (share-key.html が読む)。
 * 取り決めは web/app/utils/share-app.ts — ここは Nuxt を通らない静的ファイルなので、同じ値を直に書いている。
 *
 * ★ Nuxt のアプリ本体は読み込まない。二重起動の検知のロック (navigator.locks)・機体のシリアル・
 *   保存した鍵 (localStorage) には一切触らない。開いている alc のウィンドウに BroadcastChannel で頼むだけ。
 * ★ 返事は画面共有のアプリのオリジンにだけ送る (postMessage の宛先を固定)。他のサイトが
 *   このページを埋め込んでも、宛先が違うのでブラウザが届けない。頼みも同じオリジンからのものだけ受ける。
 */
;(function (global) {
  'use strict'

  var CHANNEL = 'alc-share-key'
  var REQUEST = 'alc-share-key-request'
  var RESPONSE = 'alc-share-key-response'
  /** 画面共有のアプリ → この中継: 管理者のリモートポインタ。alc の画面へ流すだけ (返事は無い) */
  var POINTER = 'alc-share-pointer'
  /** 開いている alc のウィンドウの返事を待つ時間 (機体の署名を待つことがあるので長め) */
  var WAIT_MS = 10000

  function shareAppOrigin(loc) {
    var host = loc.hostname
    var shareHost = host === 'localhost'
      ? 'alc-share.localhost'
      : host.replace(/^alc/, 'alc-share')
    return loc.protocol + '//' + shareHost + (loc.port ? ':' + loc.port : '')
  }

  function install(win) {
    var target = shareAppOrigin(win.location)
    var Channel = win.BroadcastChannel
    /** ポインタを流すチャネル (move は最大 30Hz なので 1 本を使い回す) */
    var pointerChannel = null

    win.addEventListener('message', function (event) {
      if (event.origin !== target) return
      var data = event.data
      if (data && data.type === POINTER && data.pointer && typeof data.pointer === 'object') {
        if (!Channel) return
        pointerChannel = pointerChannel || new Channel(CHANNEL)
        pointerChannel.postMessage({ type: 'pointer', pointer: data.pointer })
        return
      }
      if (!data || data.type !== REQUEST || typeof data.id !== 'string') return
      var id = data.id
      var done = false
      function reply(token) {
        if (done) return
        done = true
        if (channel) channel.close()
        win.parent.postMessage({ type: RESPONSE, id: id, token: token }, target)
      }
      var channel = Channel ? new Channel(CHANNEL) : null
      if (!channel) {
        reply(null)
        return
      }
      channel.onmessage = function (m) {
        var d = m.data
        if (d && d.type === 'token' && d.id === id && typeof d.token === 'string' && d.token) reply(d.token)
      }
      channel.postMessage({ type: 'request', id: id })
      win.setTimeout(function () { reply(null) }, WAIT_MS)
    })
    return target
  }

  global.alcShareKeyRelay = { install: install, shareAppOrigin: shareAppOrigin, WAIT_MS: WAIT_MS }
  if (global.document && global.parent && global.parent !== global) install(global)
})(typeof window !== 'undefined' ? window : globalThis)
