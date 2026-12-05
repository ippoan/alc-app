<!-- 拠点カメラの録画: 拠点とカメラを足す手順 (alc-cam の README / ingest/README.md の要約)。表示だけで状態を持たない -->
<template>
  <details class="bg-white rounded-xl p-4 shadow-sm text-sm" data-testid="cam-setup-guide">
    <summary class="font-bold cursor-pointer">拠点・カメラを足す手順</summary>

    <div class="mt-3 space-y-4">
      <p class="text-gray-600">
        ライブ配信 (拠点 PC の拡張) だけなら 4 と 5 だけでよい。SD 録画の切り出しも使うなら 1〜3 も行う。
      </p>

      <section data-testid="cam-setup-guide-tunnel">
        <h4 class="font-semibold">1. Tunnel を作り、拠点 PC に cloudflared を入れる (拠点ごとに 1 回・管理者権限)</h4>
        <ol class="list-decimal ml-5 space-y-1">
          <li>Cloudflare ダッシュボード → Networks → Tunnels → Create a tunnel (Cloudflared)。名前は拠点名、環境は Windows</li>
          <li>表示される <code>cloudflared.exe service install &lt;トークン&gt;</code> を控える。<strong>トークンはチャット・repo・DB に残さない</strong></li>
          <li>
            拠点 PC に公式の
            <a class="text-blue-700 underline" href="https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.msi" target="_blank" rel="noopener">cloudflared の MSI</a>
            を入れ、管理者のコマンドプロンプトで控えたコマンドを実行する (Windows のサービスとして常駐)
          </li>
          <li>ダッシュボードで Tunnel が Healthy になれば完了。<code>cloudflared</code> が見つからなければコマンドプロンプトを開き直す。既にサービスがあれば <code>cloudflared service uninstall</code> してから入れ直す</li>
        </ol>
      </section>

      <section data-testid="cam-setup-guide-vpc">
        <h4 class="font-semibold">2. VPC Service を作る (カメラ 1 台に 1 つ)</h4>
        <p>ダッシュボードの Workers VPC、または wrangler で作る (種類 HTTP・ポート 80・宛先はカメラの LAN の IP・1 の Tunnel)。</p>
        <pre class="bg-gray-50 rounded p-2 overflow-x-auto text-xs">wrangler vpc service create alc-cam-&lt;拠点&gt; --type http --tunnel-id &lt;Tunnel の ID&gt; --ipv4 &lt;カメラの IP&gt; --http-port 80</pre>
        <p class="text-gray-600">Tunnel の ID はダッシュボードの Tunnel の一覧で見る。作ると service_id が出る。</p>
      </section>

      <section data-testid="cam-setup-guide-binding">
        <h4 class="font-semibold">3. binding を足して deploy する</h4>
        <ol class="list-decimal ml-5 space-y-1">
          <li>
            alc-cam の <code>ingest/wrangler.toml</code> に <code>[[vpc_services]]</code> を 1 表足す
            (<code>binding = "CAM_&lt;拠点&gt;"</code>・<code>service_id</code> = 2 の id・<code>remote = true</code>) → PR を merge すると CI が本番へ出す
          </li>
          <li>
            この画面でカメラを追加 (編集) し、「VPC binding」に <strong>binding 名 (<code>CAM_…</code>)</strong> を入れる。
            VPC Service の名前 (<code>alc-cam-…</code>) ではない。deploy が終わる前は「その VPC binding はこの Worker に無い」で弾かれる
          </li>
          <li>ユーザー名・パスワードはカメラの管理画面のログイン</li>
        </ol>
      </section>

      <section data-testid="cam-setup-guide-extension">
        <h4 class="font-semibold">4. 拠点 PC に拡張を入れる (初回だけ・管理者権限は不要)</h4>
        <ol class="list-decimal ml-5 space-y-1">
          <li>
            Chrome を閉じて
            <a class="text-blue-700 underline" href="https://github.com/ippoan/alc-cam/releases/latest/download/alc-cam.msi" target="_blank" rel="noopener">alc-cam.msi (最新)</a>
            を入れる。最後の画面の「フォルダを開く」のまま完了
          </li>
          <li>以前に別の場所から読み込んでいた PC は <code>chrome://extensions</code> で古い「alc-cam 拠点中継」を削除</li>
          <li>
            <code>chrome://extensions</code> → 「デベロッパー モード」を ON → 開いた <code>extension</code> フォルダをドラッグ&amp;ドロップ。
            <strong>デベロッパー モードは OFF に戻さない</strong> (自己更新のときに拡張が無効になる)
          </li>
          <li>以後の更新は自動 (6 時間ごとに Release を確認)</li>
        </ol>
      </section>

      <section data-testid="cam-setup-guide-live">
        <h4 class="font-semibold">5. ライブ配信を結び付ける</h4>
        <ol class="list-decimal ml-5 space-y-1">
          <li>この画面のカメラに RTSP の接続先 (LAN の IP・554・stream2)・結び付ける端末・配信担当 (順位) を入れる</li>
          <li>その拠点 PC の Chrome で点呼の画面を開く。鍵が届くと配信が始まり、拡張のサイドパネルに担当カメラが出る</li>
        </ol>
      </section>
    </div>
  </details>
</template>
