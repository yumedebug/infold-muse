# INFOLD — テクノロジーニュースサイト / アプリ

正規ドメインは **https://infold.f5.si**（`infold.amula.me` と
`infold-news.nknk.workers.dev` はそこへ 301 リダイレクト）。
フロントエンド（`html/`）と API・自動投稿を **1つの Cloudflare Worker**
（`infold-news`）にまとめてデプロイする。日本語・英語対応。

## 構成（すべて Workers 1 本に集約）

```
Cloudflare Worker（infold-news）
├── 静的アセット  html/  （index.html = HTML + CSS + JS 全部インライン）
├── API           /api/* （記事・検索・画像配信・通知・ポイント）
├── 管理API        /api/admin/* （セッション保護）
├── D1            DB（記事・ユーザー・セッション・自動投稿状態ほか）
├── D1            POINTS（INFOLD POINT 専用）
├── Workers AI    AI binding（AI記事生成、無料枠）
└── Cron          0 * * * *（毎時 tick。自動投稿は 08:00 / 12:00 / 20:00 JST の1日3回）
```

- フロントエンドは **`html/index.html` に HTML・CSS・JavaScript をすべてインライン**で含む。
  この形式は意図的なもので、CSS/JS の外部化はしない。
- UI 2.0 方針: 企業サイト型の情報設計、黒・白・グレー基調＋アクセントグリーン
  （ダーク `#101114` / `#83C441`、ライト `#FFFFFF` / `#6EAA35`）、両テーマ対応。
  Liquid Glass は廃止済み。広告は **Meax のみ**（Ninja AdMax は使用・導入禁止）。
- アイコンは緑地（`#83C441`）＋黒太字 N。
- 設定ファイル（`wrangler.jsonc`・`package.json`・migrations など）は **html/ に入れない**。
  html/ は公開配信されるため、入れると D1 の database_id などが外部に漏れる。

## 必要なもの

- Node.js 18+
- Cloudflare アカウント（Workers / D1 / Workers AI）
- AI記事生成に外部APIキーは不要（Workers AI binding を使う）

## ローカルで行うコマンド

```bash
npm install                       # 依存関係インストール
npm test                          # 回帰テスト（node:test、tests/）
npm run dev                       # ローカル開発サーバー
npm run deploy                    # Workers へデプロイ（フロント + API + cron 全部）
```

**`npm run deploy` 1回で完了。** html フォルダを個別にアップロードする必要はない
（`wrangler.jsonc` の `assets.directory: "./html"` により自動で同梱される）。

## 設定（wrangler.jsonc の vars）

| var | 現行値・意味 |
| --- | --- |
| `WORKERS_AI_MODEL` | `@cf/google/gemma-4-26b-a4b-it`（AI記事生成モデル。コードはこの環境変数から読む） |
| `BILLING_ENABLED` | `"false"`（課金UIは非表示中。POINT購入コード・Stripe設定は保持。再公開は `"true"` に戻して deploy） |
| `SUPPORT_ENABLED` | `"true"`（Buy Me a Coffee 支援導線を表示。https://www.buymeacoffee.com/infoldtech ） |
| `ALLOWED_ORIGINS` | 空（同一オリジン運用） |
| `TRANSLATION_MODEL` | 翻訳用モデル名。キーは Secret `TRANSLATION_API_KEY`（値は書かない） |

Secret の値は README・ソース・フロントエンドに書かない。

## AI記事生成と自動投稿

- 生成は **Cloudflare Workers AI 無料枠**のみ。モデルIDは環境変数 `WORKERS_AI_MODEL`
  から取得し、コードに固定しない。
- **無料枠を使い切ったらその枠はスキップ**し、有料モデルや他プロバイダへ
  自動で切り替えない（スキップ理由は管理画面に残る）。
- 自動投稿は **1日3回（08:00 / 12:00 / 20:00 JST）**。枠ごとに
  `automation_state` を分け、公開時に Web Push + Android（FCM）通知を送る（重複防止）。
- 候補は出版社リンク優先。同日3記事の重複除外・出典分散あり。
- 公開前品質ゲート: 見出し2未満・段落3未満・本文500字未満・日本語比率50%未満・
  出典URLなしは公開しない。出典リンクが欠落・不正・404/410 の記事は保留する
  （403/429/5xx/通信エラーは bot ブロックの可能性があるため保留しない）。
- 記事ページには出典・生成時刻・公開時刻・訂正履歴と、同一トピックの過去記事
  （「この話題の経緯」）を表示する。
- 通知は `/notifications` の「興味フォロー」（キーワード・カテゴリ）で絞り込める。
  未設定の購読者には全件配信する。

生成の流れ:

```text
Cron（毎時 tick）→ 08:00 / 12:00 / 20:00 JST の枠判定
  → RSS（Google News / 出版社RSS / ITFIS）から候補取得
  → 出典リンク確認 → Workers AI（WORKERS_AI_MODEL）で記事執筆
  → 品質ゲート → 公開 → Web Push + FCM 通知
```

## 課金・支援の現状

- POINT購入（Stripe Checkout + Webhook署名検証）は実装済みだが、
  `BILLING_ENABLED=false` で**課金UIは非表示中**。コード・設定・購入済みポイントは
  削除していない。再公開は本人の明示的な指示がある場合のみ。
- 価格は 1pt = 1円（100pt/100円、550pt/500円、1,200pt/1,000円）、
  購入ポイントは180日期限ロット・期限順消費。
- 月額プランと有料記事単品は未実装。
- 支援導線は Buy Me a Coffee（buymeacoffee.com/infoldtech）を表示中。

## セキュリティ・配信まわり

- CSP は Report-Only（`POST /csp-report` で違反レポートを D1 `csp_reports` に保存、
  直近500件）。集計は管理API `GET /api/admin/csp-reports`
  （ディレクティブ別・ブロック先ホスト別件数と直近サンプル）。
- `/healthz`、`/feed.json`（JSON Feed）、`/rss.xml`、`/news-sitemap.xml`、
  `/llms.txt`、`/.well-known/security.txt`、`/opensearch.xml` を配信する。
- `/admin`・`/search` は noindex。記事には印刷用スタイルあり。

## ポイント機能（INFOLD POINT）

- 読者アカウント（`/account` で登録・ログイン）が記事を読了（30秒経過 + 本文80%スクロール）すると +1 POINT。
  同じ記事は3時間ごとに再獲得可能（`/api/articles/:id/complete`）。
- ポイントページ（`/points`）で「一時的な広告削除」を利用（10pt→6h / 30pt→24h / 70pt→7日間）。
  広告なし中は本文中の meax 広告枠（`html/index.html` の `injectMeax()`）が非表示になります。
- データは**専用D1 `INFOLD_POINTS`**（binding `POINTS`）に保存。既存のニュース用D1のテーブルは変更していません
  （読者アカウントは既存D1に新規テーブル `readers` / `reader_sessions` を追加）。

## 動作確認

| 項目 | 確認方法 |
| --- | --- |
| フロント表示 | https://infold.f5.si を開く |
| API 動作 | `/api/articles` が JSON を返す |
| ヘルスチェック | `/healthz` が 200 |
| 管理者ログイン | `/admin/login` |
| 自動投稿 | 管理画面の automation 状態（08:00 / 12:00 / 20:00 JST の枠ごと） |
| 回帰テスト | `npm test` |

## 注意

- Secret の値をフロントエンドやソースコードに書かない。
- `html/` にはフロントエンドのファイルだけを置く。
  設定・SQL・鍵ファイルは絶対に入れない（公開されてしまう）。
- 既存の API・D1 データ・ログイン・アカウント・INFOLD POINT・Web Push・
  管理画面は全面維持する。UI改修で壊さない。

---

# INFOLD Android アプリ（ネイティブ / Jetpack Compose）

INFOLD を **WebView や TWA を使わない独立したネイティブ Android ニュースアプリ**として実装したものです。

```
Android アプリ（Jetpack Compose のネイティブ UI）
        ↓  HTTP / JSON
INFOLD API（/api/*  Cloudflare Worker）
        ↓
Cloudflare Worker / D1（既存のバックエンドをそのまま使用）
```

- アプリ名: **INFOLD**（ランチャー表示名）
- パッケージ名（application ID）: `jp.infold.news`（バージョン 2.0.0 からネイティブ化）
- **WebView / TWA / Chrome は一切使用しません**。すべての画面（ホーム・記事一覧・記事詳細・カテゴリ・検索・ログイン・アカウント・INFOLD POINT・一時的な広告削除・設定）を Android ネイティブ UI で描画します。
- データは既存の INFOLD API（Cloudflare Worker / D1）から取得します。既存 API を変更せずにそのまま利用できます（認証は Web 版と同じクッキーベース）。
- ブランドカラー（シアン/マゼンタ）・**ダーク/ライトテーマ・日本語/English** をネイティブ UI で再現しています。
  ※ Web 版は UI 2.0（不透明背景・境界線・タイポグラフィ、Liquid Glass は廃止済み）。Android アプリもソリッドな配色です。
- 記事内の**外部リンクのみ**外部ブラウザで開きます。
- 新着記事の **FCM プッシュ通知**に対応しています（通知タップで該当記事のネイティブ詳細画面を開きます）。
- ネットワーク接続できない場合は、ネイティブのエラー画面で「ネットワーク環境が整った場所でこちらのアプリを再度開き直してください。」と表示します。

## Android Studio がなくても APK / AAB を作れる

ローカルの PC に **Android Studio / Android SDK を一切インストールせずに** ビルドできます。

- ビルドは **GitHub Actions のクラウド上**（ubuntu-latest）で実行します。
- `android/` フォルダには Gradle ラッパーが含まれており、GitHub Actions 側で Java 17・Android SDK・Gradle を自動セットアップします。
- ビルド成果物（APK / AAB / ログ）は GitHub 上にのみ保存され、ローカル PC には保存されません。

## GitHub Actions でビルドする方法

`.github/workflows/build-apk.yml` が自動ビルドを行います。

### 自動実行（push）

`main` ブランチへ `android/` またはワークフローを push すると自動的にビルドが開始されます。

### 手動実行

1. GitHub のリポジトリページで **Actions** タブを開く
2. 左側の **「Build INFOLD Android APK」** をクリック
3. **Run workflow** ボタンを押す

### ビルドの中身

1. Java 17（Temurin）をセットアップ
2. Android SDK をセットアップ
3. Gradle をセットアップ（キャッシュ付き）
4. `./gradlew :app:assembleDebug :app:assembleRelease :app:bundleRelease` でビルド
5. 以下を生成（署名鍵が無ければ debug 鍵で署名）
   - **Debug APK**（`app-debug.apk`）
   - **Release APK**（`app-release.apk`）    - **Release AAB**（`app-release.aab`、Galaxy Store 提出用）
6. 成果物を **Artifact** として保存（30日間保持）し、**GitHub Releases** にも公開

ビルドに失敗した場合は、Actions のログ（`--stacktrace` 出力）と `gradle-build-log` Artifact で原因を確認できます。

## ビルド成果物を取得する方法

### 方法1: GitHub Releases（簡単・推奨）

ビルドが成功すると **GitHub Releases** に自動公開されます（タグ `v2.0.0-<ビルド番号>`）。

1. リポジトリの **Releases** ページ（https://github.com/yumedebug/infold/releases）を開く
2. 最新の Release の **Assets** から `app-release.apk`（または `app-release.aab`）をダウンロード

> 直接ダウンロード: `https://github.com/yumedebug/infold/releases/latest/download/app-release.apk`

### 方法2: Actions の Artifact から取得

1. Actions タブ →「Build INFOLD Android APK」→ 実行したワークフローをクリック
2. ページ下部の **Artifacts** セクションから取得
   - `infold-debug-apk` … Debug APK
   - `infold-release` … Release APK + Release AAB
3. ダウンロードした ZIP を解凍して使用

> 注意: Actions の Artifact は GitHub ログインが必要です。ブラウザで GitHub にログインした状態でダウンロードしてください。

## APK を Android 端末へインストールする方法

1. Android 端末で「提供元不明のアプリ」のインストールを許可する（設定 → セキュリティ / アプリ）
2. ダウンロードした `app-release.apk` を端末に転送（USB / クラウド / ブラウザから直接ダウンロード等）
3. ファイルをタップしてインストール
4. ランチャーに **INFOLD** アイコンが表示されます

> 旧バージョン（v1.x の TWA 版）をインストール済みの場合は、署名が異なるため一度アンインストールしてからインストールしてください。

## Release 署名の設定（Galaxy Store 提出時に必須）

### 現状の動作

- **署名鍵（GitHub Secrets）が未設定**の場合: debug 鍵で署名した APK/AAB を生成します。実機テスト・インストールは可能ですが、**Galaxy Store には提出できません**（また、バージョン更新時の署名継続もできません）。
- **署名鍵を設定**した場合: 正規の Release 署名付き APK / AAB を生成します。

### 署名鍵を準備する（Android Studio 不要）

1. GitHub の Actions タブ → **「Generate release keystore」** → Run workflow を実行
2. 完了後、Artifact `infold-release-keystore` をダウンロード
   - `infold-release.keystore` … 署名鍵（**大切に保管**。失うと更新版を公開できなくなります）
   - `keystore-password.txt` … パスワード（鍵と同一）

### GitHub Secrets に設定する

リポジトリの **Settings → Secrets and variables → Actions → New repository secret** で以下を登録します。

| Secret 名 | 値 |
| --- | --- |
| `ANDROID_KEYSTORE_BASE64` | `infold-release.keystore` を base64 エンコードした文字列（例: `base64 -w0 infold-release.keystore` の出力） |
| `ANDROID_KEYSTORE_PASSWORD` | `keystore-password.txt` の内容 |
| `ANDROID_KEY_ALIAS` | `infold` |

> 署名鍵は**絶対にリポジトリへコミットしない**でください（`.gitignore` で除外済み）。

## プッシュ通知（FCM）の設定

新着記事の通知には **Firebase Cloud Messaging（FCM）** を使用します。未設定のままでもアプリ・ビルドは正常に動作します（通知だけが届きません）。

### 1. Firebase プロジェクトを作成

1. [Firebase コンソール](https://console.firebase.google.com/) でプロジェクトを作成（例: `infold-news`）
2. **プロジェクト設定 → 一般 → あなたのアプリ** で Android アプリを追加
   - パッケージ名: `jp.infold.news`
3. **google-services.json** をダウンロードして `android/app/google-services.json` に配置
   - 配置するとビルド時に FCM が自動で有効になります（無い場合は無効のままビルドされます）

### 2. Worker 側の Secret を設定（通知の送信）

1. Firebase コンソール → **プロジェクト設定 → サービスアカウント → 新しい秘密鍵を生成** でサービスアカウントの JSON を取得
2. JSON 内の `project_id`・`client_email`・`private_key` を控える
3. Worker に Secret を設定（ローカルで `wrangler login` 済みの場合）:

```bash
wrangler secret put FCM_PROJECT_ID       # 例: infold-news
wrangler secret put FCM_CLIENT_EMAIL     # 例: xxx@infold-news.iam.gserviceaccount.com
# 秘密鍵（PEM）を base64 エンコードして設定
printf '%s' "$(jq -r .private_key firebase-service-account.json)" | base64 -w0
wrangler secret put FCM_PRIVATE_KEY
```

3. マイグレーションを適用（プッシュ通知用テーブル）:

```bash
wrangler d1 execute news-site-db --remote --file=migrations/0003_push.sql
```

### 通知の仕組み

- Android アプリ起動時・トークン更新時に FCM トークンを `POST /api/push/register` で登録
- Worker の Cron（1時間ごと）が新着記事を検出し、全端末へ FCM 通知を送信（タイトル: INFOLD / 本文: 記事タイトル）
- 管理画面から記事を公開した場合も即時通知（ベストエフォート）
- 通知タップでアプリが起動し、該当記事の**ネイティブ詳細画面**を開きます

## Web Push 通知（Web / iOS ホーム画面アプリ）

Android アプリの FCM とは別に、ブラウザと PWA（iOS の「ホーム画面に追加」を含む）へ
標準の Web Push（VAPID）で新着記事を通知します。FCM と Web Push は独立して動作します。

### 1. VAPID 鍵を生成して Secret に設定

```bash
npm run vapid:generate   # VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY を表示
wrangler secret put VAPID_PUBLIC_KEY
wrangler secret put VAPID_PRIVATE_KEY
wrangler secret put VAPID_SUBJECT       # 任意（例: mailto:you@example.com）
```

鍵が未設定の間は Web Push は何もせず、サイトは通常どおり動作します。

### 2. マイグレーション

```bash
npm run db:migrate:webpush:remote   # ローカルは db:migrate:webpush:local
# = migrations/0005_web_push.sql（追加テーブルのみ）
```

`web_push_subscriptions`（購読）と `web_push_notifications`（送信済み管理）を追加します。
既存テーブルと FCM 用テーブルは変更しません。

### 3. 購読と配信

- `/notifications` の「通知を有効にする」で権限許可と同時に `PushManager.subscribe` を行い、
  `POST /api/push/subscribe` で購読を保存します。公開鍵は `GET /api/push/public-key` から取得します。
- Cron（毎時）が直近に公開された未通知記事を検出し、保存済みの全購読へ配信します。
  管理画面から公開した場合も即時配信します（ベストエフォート）。
- 404 / 410 を返した購読は自動削除します。
- **iOS は「ホーム画面に追加」したアプリからのみ** Web Push を利用できます（Safari のタブでは不可）。
  未追加の場合は通知画面に案内を表示します。

## 技術スタック

- Kotlin / **Jetpack Compose**（Material 3）
- Navigation Compose・Lifecycle ViewModel
- OkHttp（クッキー永続化 CookieJar）+ kotlinx.serialization
- Coil（画像読み込み・SVG 対応）
- Firebase Cloud Messaging（google-services.json 未設定でもビルド可）

## 既存 Web サイトへの影響

- 既存の Web サイト（`html/`）・API・D1・ポイント機能・自動投稿などは変更していません。
- 追加したのは `worker/src/push.js`（プッシュ通知）、`migrations/0003_push.sql`（通知用テーブル）、`/api/push/*` エンドポイントのみです。
- `html/.well-known/assetlinks.json` 等の PWA ファイルは Web サイト側の機能としてそのまま残ります（ネイティブアプリは使用しません）。

## Android アプリのビルドをローカルで試す場合（任意）

Android Studio は不要ですが、JDK 17 と Android SDK が手元にある環境なら以下でもビルドできます（通常は GitHub Actions で十分です）。

```bash
cd android
./gradlew :app:assembleDebug     # Debug APK
./gradlew :app:assembleRelease   # Release APK: android/app/build/outputs/apk/release/app-release.apk
./gradlew :app:bundleRelease     # Release AAB: android/app/build/outputs/bundle/release/app-release.aab
```
