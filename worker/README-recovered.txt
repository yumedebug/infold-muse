INFOLD Worker 回収コード (2026-12-09)
=====================================
Cloudflare APIから取得した、稼働中Worker「infold-news」の
デプロイ済みスクリプトを回収したもの。

bundle/index.js
  デプロイ済みバンドルそのもの (esbuild出力、133KB)。
  これが本番で動いているコードの完全なコピー。

split/worker/src/*.js
  バンドルをモジュール境界コメント (// worker/src/...) で
  切り分けたもの。util.js / auth.js / push.js / openrouter.js /
  automation.js / reader-auth.js / points.js / index.js の8件。
  注意: バンドル形式のままなので __name() ラッパが残り、
  import/export 文は含まれない。そのままではソースとして
  動かず、モジュール形式への書き戻しが必要。

入っていないもの (本番Workerにも存在しない):
  - worker/src/webpush.js (稼働中WorkerはWeb Push実装より前の版)
  - scripts/build-cloud-deploy.mjs / scripts/create-admin.js
  - Androidアプリのソース一式
