# 期限つきTodo(Web Push通知つき)

タスクに制限時間を設定すると、期限の時刻(と事前通知の時刻)にプッシュ通知が届くTodoアプリです。
アプリを閉じていても、iPhoneのロック画面に通知が届きます。

## 構成

```
public/                     フロントエンド(そのまま配信される)
  index.html / style.css / app.js
  sw.js                     Service Worker(Pushを受け取って通知を表示)
  manifest.json, icons/     ホーム画面アプリ(PWA)用
netlify/
  functions/
    vapid-key.mjs           GET  /api/vapid-key  公開鍵を返す
    sync.mjs                POST /api/sync       端末のタスク一覧を保存 / DELETE で購読解除
    send-due.mjs            1分ごとに実行。時刻が来たタスクにWeb Pushを送る
  lib/push.mjs              共通処理(保存・鍵・入力チェック・送信判定)
test/                       npm test で実行
netlify.toml                Netlifyの設定
```

## しくみ

1. アプリで「通知を許可する」→ ブラウザがプッシュサービス(iPhoneならApple)に登録し、宛先(購読情報)を受け取る
2. タスクを追加・変更するたびに、購読情報とタスク一覧を `/api/sync` に送る → Netlify Blobs に保存
3. `send-due` が1分ごとに全端末のタスクを確認し、期限・事前通知の時刻が来たものを Web Push で送る
4. 端末の `sw.js` が受け取って通知を表示する

- 送信済みの記録を持っているので、同じ通知は1回だけ送られます。「+10分」で延長すると、新しい期限でまた通知されます。
- VAPID鍵(サーバーの身分証明)は、初回アクセス時に自動で作って Blobs に保存します。設定は不要です。
  自分で決めた鍵を使う場合は、環境変数 `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` を設定してください(鍵を変えると、登録済みの端末は通知の許可をやり直す必要があります)。

## 公開(Netlify + GitHub)

1. このフォルダを GitHub のリポジトリにする
2. Netlify で「Add new project → Import an existing project → GitHub」を選び、そのリポジトリを選ぶ
3. 設定は `netlify.toml` から自動で読まれるので、そのまま「Deploy」
4. デプロイ後、Netlify の「Functions」画面に `send-due` が「Scheduled」として表示されていればOK

※ 定期実行(`send-due`)は本番の公開URLでだけ動きます(Deploy Preview では動きません)。

## iPhoneでの使い方

1. 公開したURLを Safari か Chrome で開く
2. 共有 →「ホーム画面に追加」(iOS 26以降は「Webアプリとして開く」をオンのまま)
3. ホーム画面のアイコンから開き、「通知を許可する」をタップ
4. ボタンが「通知オン」になり、「アプリを閉じていても…届きます」と表示されれば完了

## テスト

```sh
npm install
npm test
```

## 注意

- 通知は最大1分ほど遅れることがあります(1分ごとの確認のため)。
- タスクのデータ本体は各端末の localStorage にあります。サーバーには通知に必要な分(タイトル・期限など)だけを送っています。
- 1分ごとの実行は Netlify の無料枠を少しずつ使います。使用量は Netlify の「Usage」画面で確認してください。
