
'use strict';
/* ============================================================
   INFOLD — single-file frontend (public site + admin CMS)
   ============================================================ */

/* ---------------- state ---------------- */
const state = {
  lang: localStorage.getItem('infold_lang') || 'ja',
  theme: null, // resolved in init
  categories: [],
  categoriesLoaded: false,
  me: null,
  reader: null,
  adFree: false,
  backendDown: false,
  articleList: null, // list page state
  adminList: null,
  catAdmin: { editing: null },
};

/* OGP: 記事に画像が無いときの共通カード画像（html/ogp.png） */
const SITE_OG_IMAGE = 'https://infold.amula.me/ogp.png';

const $ = (sel, root) => (root || document).querySelector(sel);
const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

/* ---------------- helpers ---------------- */
function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function safeUrl(u) {
  const s = String(u || '');
  if (/^https?:\/\//i.test(s)) return s;
  if (/^data:image\//i.test(s)) return s;
  if (s.startsWith('/')) return s;
  return '';
}
function debounce(fn, ms) {
  let t;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}
function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}
function fmtDate(iso, withTime) {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  const locale = state.lang === 'ja' ? 'ja-JP' : 'en-US';
  const opts = withTime
    ? { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }
    : { year: 'numeric', month: 'long', day: 'numeric' };
  return d.toLocaleDateString(locale, opts);
}
function toLocalInput(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + 'T' + p(d.getHours()) + ':' + p(d.getMinutes());
}
function absUrl(p) {
  if (/^https?:/i.test(p)) return p;
  if (location.protocol === 'file:') return '';
  return location.origin + (p.startsWith('/') ? p : '/' + p);
}
function categoryName(slug) {
  const c = (state.categories || []).find((x) => x.slug === slug);
  if (!c) return slug || 'other';
  return state.lang === 'ja' ? (c.name || c.name_en) : (c.name_en || c.name);
}
/* 画像が未設定・読み込み失敗のときの共通カード画像。
   ジャンルごとの画像を設定していない記事・カテゴリは、生成した INFOLD 画像
   (html/ogp.png) を使う。公開サイトも管理画面も同じ画像に揃える。 */
const SITE_CARD_IMAGE = '/ogp.png';
function thumbSrc(t) {
  const u = safeUrl(t);
  return u || SITE_CARD_IMAGE;
}
/* 画像URLが壊れている（記事ページURL等）場合は INFOLD 画像へ差し替える。
   それも読めない場合だけ非表示にして、壊れた画像アイコンを出さない。 */
function __infoldImgFail(el) {
  if (!el) return;
  const src = el.getAttribute('src') || '';
  if (src === SITE_CARD_IMAGE) { el.classList.add('img-fail'); el.onerror = null; return; }
  el.classList.add('img-fallback');
  el.src = SITE_CARD_IMAGE;
  el.onerror = () => { el.classList.add('img-fail'); el.onerror = null; };
}
window.__infoldImgFail = __infoldImgFail;

/* ---------------- i18n ---------------- */
const I18N = {
  ja: {
    'a11y.skip': 'コンテンツへスキップ',
    'nav.home': 'ホーム',
    'nav.articles': '記事',
    'nav.categories': 'カテゴリ',
    'nav.search': '検索',
    'nav.admin': '管理画面',
    'nav.adminLogin': '管理者ログイン',
    'nav.menu': 'メニュー',
    'header.searchPlaceholder': '記事を検索…',
    'common.readMore': '続きを読む',
    'common.viewAll': 'すべて見る',
    'common.loading': '読み込み中…',
    'common.failedToLoad': '読み込みに失敗しました',
    'common.noArticles': '記事がありません',
    'common.loadMore': 'もっと見る',
    'common.endOfList': 'すべての記事を表示しました',
    'common.cancel': 'キャンセル',
    'common.save': '保存',
    'common.delete': '削除',
    'common.edit': '編集',
    'common.confirm': '実行',
    'common.back': '戻る',
    'common.close': '閉じる',
    'common.published': '公開日',
    'common.source': '情報源',
    'common.offline': 'ネットワークに接続できません。通信環境を確認して、ページを再読み込みしてください。',
    'common.language': '言語',
    'common.theme': 'テーマ',
    'common.switchToLight': 'ライトテーマに切り替え',
    'common.switchToDark': 'ダークテーマに切り替え',
    'common.auto': '自動',
    'home.heroTag': '注目の記事',
    'home.latest': '最新ニュース',
    'home.featured': 'おすすめ記事',
    'home.latestArticles': '最新記事',
    'home.categories': 'カテゴリ',
    'home.allArticles': 'すべての記事',
    'nav.latestNews': '最新ニュース',
    'nav.ai': 'AI',
    'nav.it': 'IT',
    'nav.technology': 'テクノロジー',
    'nav.itfis': 'ITFIS',
    'nav.notifications': '通知',
    'home.latestNews': 'Latest News',
    'home.latestNewsDesc': 'INFOLDが選ぶ、いま読むべきテクノロジーニュース。',
    'home.featuredStories': '注目ニュース',
    'home.readStory': '記事を読む',
    'home.viewCategory': 'カテゴリを見る',
    'home.aboutTitle': 'INFOLDについて',
    'home.aboutLead': 'Technology, Clearly.',
    'home.aboutBody1': 'INFOLDは、IT・AI・Windows・Android・Apple・Web・Programmingの最新ニュースを、分野ごとに整理して届けるテクノロジーニュースメディアです。',
    'home.aboutBody2': '情報をただ並べるのではなく、背景・影響・次に注目すべき点までわかりやすく伝えます。毎日のニュースを、もっと明確に。',
    'home.aboutPoint1Title': '整理された情報設計',
    'home.aboutPoint1': '分野別のセクションで、興味のあるニュースに自然に出会えます。',
    'home.aboutPoint2Title': '読みやすい記事',
    'home.aboutPoint2': '長文でも快適に読めるタイポグラフィと、明確な情報階層。',
    'home.aboutPoint3Title': 'AIによる記事制作',
    'home.aboutPoint3': 'OpenRouterの無料モデルを活用し、独自の視点で記事を執筆します。',
    'home.aboutCta': 'すべての記事を見る',
    'notifications.title': '通知',
    'notifications.desc': '新着記事やINFOLDからのお知らせを確認できます。',
    'notifications.browser': 'ブラウザ通知',
    'notifications.browserDesc': 'このブラウザで新着記事の通知を受け取る設定です。',
    'notifications.permission': '通知権限',
    'notifications.enable': '通知を有効にする',
    'notifications.granted': '有効',
    'notifications.denied': 'ブロック中',
    'notifications.default': '未設定',
    'notifications.newArticles': '新着記事',
    'notifications.history': '通知履歴',
    'notifications.noHistory': '通知履歴はありません。',
    'notifications.android': 'Androidアプリ',
    'notifications.androidDesc': 'AndroidアプリではFCMによるプッシュ通知に対応しています。',
    'notifications.statusTitle': '通知の状態',
    'notifications.test': 'テスト通知を送る',
    'notifications.unsupported': '非対応',
    'notifications.unsupportedHint': 'このブラウザは通知APIに対応していません。',
    'notifications.blockedHint': '通知がブロックされています。ブラウザの設定からこのサイトの通知を許可してください。',
    'notifications.enabledToast': '通知を有効にしました',
    'notifications.webPushNote': 'このページはこの端末での通知表示に対応しています。サーバーからのプッシュ配信は、既存のAndroidアプリ（FCM）が担っています。',
    'admin.ai': 'AI記事生成',
    'admin.aiTitle': 'AI Article Studio',
    'admin.aiDesc': 'OpenRouterの無料モデルで、RSSのニュースからINFOLD独自の記事を執筆します。',
    'admin.aiStatus': 'API接続状態',
    'admin.aiConfigured': '設定済み',
    'admin.aiNotConfigured': '未設定',
    'admin.aiProvider': 'プロバイダー',
    'admin.aiModel': 'モデルID',
    'admin.aiDailyLimit': '1日の生成上限',
    'admin.aiEnabled': 'AI記事生成を有効化',
    'admin.aiAutoGenerate': 'Cronで自動生成',
    'admin.aiAutoPublish': '生成後すぐ公開',
    'admin.aiSave': '設定を保存',
    'admin.aiTest': '接続テスト',
    'admin.aiTestOk': '接続OK',
    'admin.aiTestFail': '接続できません',
    'admin.aiToday': '今日の生成数',
    'admin.aiSuccess': '成功',
    'admin.aiFailed': '失敗',
    'admin.aiReview': '要確認',
    'admin.aiDrafts': '下書き',
    'admin.aiPublished': '公開済み',
    'admin.aiNews': '取得済みニュース',
    'admin.aiRefresh': 'ニュースを取得',
    'admin.aiGenerate': '記事を生成',
    'admin.aiRegenerate': '再生成',
    'admin.aiHistory': '生成履歴',
    'admin.aiNoNews': 'ニュースがありません。「ニュースを取得」を押してください。',
    'admin.aiNoHistory': '生成履歴はありません。',
    'admin.aiSelect': 'ニュースを選択してください。',
    'admin.aiKeyNote': 'APIキーはこの画面から登録できます（Cloudflare D1に保存され、再表示はされません）。保存したキーが優先され、未設定のときは Cloudflare Secrets の OPENROUTER_API_KEY が使われます。',
    'admin.aiApiKey': 'APIキー',
    'admin.aiApiKeyPlaceholder': 'sk-or-v1-... を貼り付け',
    'admin.aiApiKeySaved': '•••••••• 設定済み（変更する場合のみ入力）',
    'admin.aiApiKeyStateSet': 'APIキーは設定済みです。変更するときだけ入力して保存してください。',
    'admin.aiApiKeyStateEnv': '現在は Cloudflare Secrets の OPENROUTER_API_KEY を使用中です。保存するとこちらのキーが優先されます。',
    'admin.aiApiKeyStateNone': 'APIキーが未設定です。上の欄に貼り付けて保存してください。',
    'admin.aiFreeOnly': '無料モデル（:free / openrouter/free）のみ使用できます。',
    'admin.aiGenerating': '生成中…',
    'admin.aiGenerated': '記事を生成しました',
    'admin.aiNeedsReview': '情報不足のため要確認になりました。',
    'admin.aiPublish': '公開',
    'admin.aiEdit': '編集',
    'admin.aiView': 'プレビュー',
    'admin.aiSource': '元記事',
    'admin.aiModelSourceEnv': '環境変数 OPENROUTER_MODEL が優先されています',
    'admin.aiModelSourceSetting': '管理画面の設定を使用中',
    'admin.aiRateLimited': '無料枠の上限に達しました。時間をおいて再試行してください。',
    'admin.aiDailyReached': '1日の生成上限に達しました。',
    'admin.aiNotConfiguredMsg': 'APIキーが未設定です。この画面で登録してください。',
    'admin.aiTestConnection': 'OpenRouter接続テスト',
    'admin.aiConfirmPublish': 'この記事を公開しますか？',
    'admin.aiGeneratedAt': '生成日時',
    'err.duplicateSlug': '同じスラッグの記事がすでに存在します。',
    'home.articlesCount': '記事',
    'article.readTime': '{n}分で読めます',
    'article.pointsNote': '記事を最後まで読むと +1 POINT。30秒以上滞在し、本文の80%以上をスクロールすると獲得できます。',
    'admin.aiConfirmRegenerate': '過去の生成結果は履歴に残したまま、この記事を再生成しますか？',
    'articles.title': '記事一覧',
    'articles.filterAll': 'すべて',
    'articles.searchHint': 'タイトル・概要・本文・カテゴリから検索できます',
    'search.title': '検索',
    'search.placeholder': 'キーワードを入力…',
    'search.noResults': '記事が見つかりませんでした',
    'search.resultsFor': '「{q}」の検索結果',
    'search.resultsCount': '{n}件の記事が見つかりました',
    'search.submit': '検索',
    'article.backToList': '記事一覧に戻る',
    'article.category': 'カテゴリ',
    'article.published': '公開日',
    'article.source': '情報源',
    'article.automated': '自動生成',
    'article.featured': 'おすすめ',
    'article.related': '関連記事',
    'article.noRelated': '関連記事はありません',
    'article.readOriginal': '元記事を読む',
    'article.linkLoading': 'リンク情報を取得中…',
    'notfound.title': 'ページが見つかりません',
    'notfound.desc': 'お探しのページは存在しないか、移動しました。',
    'notfound.home': 'トップページへ',
    'nav.points': 'ポイント',
    'nav.account': 'アカウント',
    'account.title': 'アカウント',
    'account.loginTab': 'ログイン',
    'account.registerTab': '新規登録',
    'account.email': 'メールアドレス',
    'account.password': 'パスワード',
    'account.name': '名前（任意）',
    'account.loginDesc': 'ログインしてポイントを確認・利用できます。',
    'account.registerDesc': 'アカウントを作成すると、記事を読んでポイントを貯められます。',
    'account.signIn': 'ログイン',
    'account.register': 'アカウント作成',
    'account.logout': 'ログアウト',
    'account.alreadyLoggedIn': 'すでにログインしています。',
    'account.emailTaken': 'このメールアドレスは既に登録されています',
    'account.passwordShort': 'パスワードは8文字以上にしてください',
    'account.profile': 'プロフィール',
    'account.loginState': 'ログイン状態',
    'account.signedIn': 'ログイン中',
    'account.adFreeState': '広告削除の状態',
    'account.pointsCta': 'INFOLD POINTを開く',
    'account.settings': '設定',
    'account.themeLight': 'ライト',
    'account.themeDark': 'ダーク',
    'account.notifySettings': '通知設定を開く',
    'toast.registered': 'アカウントを作成しました',
    'toast.loggedInReader': 'ログインしました',
    'toast.loggedOutReader': 'ログアウトしました',
    'points.title': 'INFOLD POINT',
    'points.aboutTitle': 'INFOLD POINTとは？',
    'points.about1': 'INFOLDの記事を読むことでポイントを獲得できます。',
    'points.about2': '獲得したポイントを使用して、現在は「一時的な広告削除」を利用できます。',
    'points.about3': 'ポイントはINFOLD内で利用できるポイントであり、現金ではありません。',
    'points.balanceLabel': '現在のポイント',
    'points.earnRule': '記事を開いて30秒以上経過し、本文の80%以上をスクロールすると +1 POINT を獲得できます。同じ記事は3時間ごとに再獲得できます。',
    'points.adFreeTitle': '一時的な広告削除',
    'points.adFreeDesc': 'ポイントを使って、一定時間INFOLDの広告・プロモーションを非表示にできます。',
    'points.adFreeAuto': '期間終了後は自動的に通常の表示へ戻ります。',
    'points.statusLabel': '広告なしモード',
    'points.statusOn': 'ON',
    'points.statusOff': 'OFF',
    'points.remaining': '残り時間：',
    'points.remainingFmt': '{h}時間{m}分',
    'points.planPoints': '必要ポイント',
    'points.planDuration': '非表示時間',
    'points.dur6h': '6時間',
    'points.dur24h': '24時間',
    'points.dur7d': '7日間',
    'points.use': '利用する',
    'points.historyTitle': 'ポイント履歴',
    'points.historyRead': '記事を読了',
    'points.historyAdFree6h': '広告なし6時間を利用',
    'points.historyAdFree24h': '広告なし24時間を利用',
    'points.historyAdFree7d': '広告なし7日間を利用',
    'points.historyEmpty': 'まだポイント履歴がありません',
    'points.confirmTitle': '広告を{duration}非表示にしますか？',
    'points.confirmPoints': '{points} POINTを使用します。',
    'points.confirmBalance': '現在の残高：{points} POINT',
    'points.confirmOk': '利用する',
    'points.insufficient': 'ポイントが不足しています',
    'points.used': '広告なしを開始しました',
    'points.loginRequired': 'ポイント機能を利用するにはログインが必要です',
    'points.loginCta': 'ログイン / 新規登録',
    'points.readToast': '記事を読了しました',
    'points.reclaimIn': 'この記事のポイントは{time}時間後に再獲得できます',
    'points.alreadyEarned': 'この記事のポイントは獲得済みです',
    'admin.loginTitle': '管理者ログイン',
    'admin.loginSub': '管理用アカウントでログインしてください',
    'admin.email': 'メールアドレス',
    'admin.password': 'パスワード',
    'admin.signIn': 'ログイン',
    'admin.logout': 'ログアウト',
    'admin.viewSite': 'サイトを見る',
    'admin.dashboard': 'ダッシュボード',
    'admin.articles': '記事管理',
    'admin.newArticle': '新規記事',
    'admin.categories': 'カテゴリ管理',
    'admin.settings': '自動投稿設定',
    'admin.welcome': 'ようこそ',
    'admin.total': '総記事数',
    'admin.published': '公開記事',
    'admin.drafts': '下書き',
    'admin.featured': 'おすすめ',
    'admin.latestArticles': '最新の記事',
    'admin.quickActions': 'クイック操作',
    'admin.createArticle': '記事を作成',
    'admin.manageCategories': 'カテゴリを管理',
    'admin.automationCard': '今日の自動投稿',
    'admin.articlesTable.search': '記事を検索…',
    'admin.articlesTable.empty': '記事がありません',
    'admin.articlesTable.title': 'タイトル',
    'admin.articlesTable.category': 'カテゴリ',
    'admin.articlesTable.status': '状態',
    'admin.articlesTable.updated': '更新日時',
    'admin.articlesTable.actions': '操作',
    'admin.status.draft': '下書き',
    'admin.status.published': '公開中',
    'admin.articleForm.newTitle': '新規記事作成',
    'admin.articleForm.editTitle': '記事を編集',
    'admin.articleForm.title': 'タイトル',
    'admin.articleForm.titlePh': '記事のタイトル',
    'admin.articleForm.summary': '概要',
    'admin.articleForm.summaryPh': '記事の概要（一覧・OGPに表示）',
    'admin.articleForm.content': '本文',
    'admin.articleForm.contentHint': '## 見出し / - リスト / 空行で段落（マークダウン風）',
    'admin.articleForm.thumbnail': 'サムネイル',
    'admin.articleForm.category': 'カテゴリ',
    'admin.articleForm.publishedAt': '公開日時',
    'admin.articleForm.now': '今',
    'admin.articleForm.status': '状態',
    'admin.articleForm.draft': '下書き',
    'admin.articleForm.publish': '公開',
    'admin.articleForm.featured': 'おすすめ記事にする',
    'admin.articleForm.create': '作成',
    'admin.articleForm.update': '更新',
    'admin.articleForm.sourceInfo': '情報源（自動投稿記事用）',
    'admin.articleForm.sourceUrl': '元記事URL',
    'admin.articleForm.sourceName': 'ソース名',
    'admin.articleForm.dragDrop': '画像をドラッグ&ドロップ、またはクリックして選択（PNG / JPEG / WebP / GIF、5MBまで）',
    'admin.articleForm.imageUrlPh': '画像URL（/api/images/… または https://…）',
    'admin.articleForm.uploading': 'アップロード中…',
    'admin.categories.name': 'カテゴリ名（日本語）',
    'admin.categories.nameEn': 'カテゴリ名（English）',
    'admin.categories.slug': 'スラッグ',
    'admin.categories.articles': '記事数',
    'admin.categories.add': '追加',
    'admin.categories.save': '保存',
    'admin.categories.deleteConfirm': 'このカテゴリを削除しますか？既存記事のカテゴリ表示は変更されません。',
    'admin.categories.empty': 'カテゴリがありません',
    'admin.settings.title': '自動投稿設定',
    'admin.settings.desc': '毎日 08:00（Asia/Tokyo）にGoogle News RSSからニュースを取得し、Gemini API（gemini-flash-latest）で記事を自動生成して公開します。',
    'admin.settings.enabled': '自動投稿',
    'admin.settings.on': 'ON',
    'admin.settings.off': 'OFF',
    'admin.settings.time': '投稿時刻',
    'admin.settings.timezone': 'タイムゾーン',
    'admin.settings.dailyCount': '1日の投稿数',
    'admin.settings.cron': 'Cronスケジュール',
    'admin.settings.model': '使用モデル',
    'admin.settings.todayStatus': '今日の状態',
    'admin.settings.lastAttempt': '最終試行',
    'admin.settings.nextRetry': '次回試行',
    'admin.settings.attemptCount': '試行回数',
    'admin.settings.error': 'エラー',
    'admin.settings.runNow': '今すぐ実行',
    'admin.settings.runningNow': '実行中…',
    'admin.settings.noState': '今日はまだ実行されていません',
    'admin.settings.note': 'Cronは1時間ごと（0 * * * *）に実行され、毎回ITFIS記事を取り込みます。日次の自動投稿（08:00）は状態管理により1日1回だけ実行されます。FreeプランのCron最短間隔は1時間のため、これが最大頻度です（10分間隔は有料プランが必要）。',
    'admin.status.pending': '未実行',
    'admin.status.running': '実行中',
    'admin.status.success': '成功',
    'admin.status.retrying': '再試行中',
    'admin.status.failed': '失敗',
    'toast.saved': '保存しました',
    'toast.deleted': '削除しました',
    'toast.created': '作成しました',
    'toast.error': 'エラーが発生しました',
    'toast.uploaded': '画像をアップロードしました',
    'toast.uploadFailed': 'アップロードに失敗しました',
    'toast.required': '必須項目を入力してください',
    'toast.loggedIn': 'ログインしました',
    'toast.loggedOut': 'ログアウトしました',
    'toast.network': 'ネットワークエラー：サーバーに接続できません',
    'toast.unauthorized': 'ログインが必要です',
    'err.invalidCredentials': 'メールアドレスまたはパスワードが正しくありません',
    'err.titleRequired': 'タイトルは必須です',
    'err.unknown': 'エラーが発生しました（{msg}）',
    'automation.alreadyDone': '今日はすでに自動投稿済みです',
    'automation.inProgress': '自動投稿が実行中です',
    'automation.runSuccess': '自動投稿を実行しました',
    'automation.runFailed': '自動投稿に失敗しました',
    'meta.homeTitle': 'INFOLD | テクノロジーニュースメディア',
    'meta.homeDesc': 'IT・AI・Windows・Android・Apple・Web・プログラミングの最新ニュースを毎日お届けするニュースメディア。',
  },
  en: {
    'a11y.skip': 'Skip to content',
    'nav.home': 'Home',
    'nav.articles': 'Articles',
    'nav.categories': 'Categories',
    'nav.search': 'Search',
    'nav.admin': 'Admin',
    'nav.adminLogin': 'Admin Login',
    'nav.menu': 'Menu',
    'header.searchPlaceholder': 'Search articles…',
    'common.readMore': 'Read more',
    'common.viewAll': 'View all',
    'common.loading': 'Loading…',
    'common.failedToLoad': 'Failed to load',
    'common.noArticles': 'No articles available',
    'common.loadMore': 'Load more',
    'common.endOfList': 'You have seen all articles',
    'common.cancel': 'Cancel',
    'common.save': 'Save',
    'common.delete': 'Delete',
    'common.edit': 'Edit',
    'common.confirm': 'Confirm',
    'common.back': 'Back',
    'common.close': 'Close',
    'common.published': 'Published',
    'common.source': 'Source',
    'common.offline': 'No internet connection. Check your connection and try reloading the page.',
    'common.language': 'Language',
    'common.theme': 'Theme',
    'common.switchToLight': 'Switch to light theme',
    'common.switchToDark': 'Switch to dark theme',
    'common.auto': 'Auto',
    'home.heroTag': 'Featured story',
    'home.latest': 'Latest news',
    'home.featured': 'Featured Articles',
    'home.latestArticles': 'Latest Articles',
    'home.categories': 'Categories',
    'home.allArticles': 'All articles',
    'nav.latestNews': 'Latest News',
    'nav.ai': 'AI',
    'nav.it': 'IT',
    'nav.technology': 'Technology',
    'nav.itfis': 'ITFIS',
    'nav.notifications': 'Notifications',
    'home.latestNews': 'Latest News',
    'home.latestNewsDesc': 'The technology stories INFOLD recommends reading now.',
    'home.featuredStories': 'Featured Stories',
    'home.readStory': 'Read story',
    'home.viewCategory': 'View category',
    'home.aboutTitle': 'About INFOLD',
    'home.aboutLead': 'Technology, Clearly.',
    'home.aboutBody1': 'INFOLD is a technology news publication that organizes the latest stories across IT, AI, Windows, Android, Apple, Web and Programming.',
    'home.aboutBody2': 'We go beyond headlines to explain the context, impact and what to watch next. Daily technology news, made clear.',
    'home.aboutPoint1Title': 'Organized information',
    'home.aboutPoint1': 'Category sections help you discover the stories that matter to you.',
    'home.aboutPoint2Title': 'Readable journalism',
    'home.aboutPoint2': 'Clear hierarchy and typography designed for long-form reading.',
    'home.aboutPoint3Title': 'AI-assisted writing',
    'home.aboutPoint3': 'Original articles written with OpenRouter free models.',
    'home.aboutCta': 'Browse all articles',
    'notifications.title': 'Notifications',
    'notifications.desc': 'Stay up to date with new articles and INFOLD announcements.',
    'notifications.browser': 'Browser notifications',
    'notifications.browserDesc': 'Receive new-article notifications in this browser.',
    'notifications.permission': 'Permission',
    'notifications.enable': 'Enable notifications',
    'notifications.granted': 'Enabled',
    'notifications.denied': 'Blocked',
    'notifications.default': 'Not set',
    'notifications.newArticles': 'New articles',
    'notifications.history': 'Notification history',
    'notifications.noHistory': 'No notification history yet.',
    'notifications.android': 'Android app',
    'notifications.androidDesc': 'The Android app supports push notifications via FCM.',
    'notifications.statusTitle': 'Notification status',
    'notifications.test': 'Send a test notification',
    'notifications.unsupported': 'Unsupported',
    'notifications.unsupportedHint': 'This browser does not support the Notification API.',
    'notifications.blockedHint': 'Notifications are blocked. Allow them for this site in your browser settings.',
    'notifications.enabledToast': 'Notifications enabled',
    'notifications.webPushNote': 'This page supports on-device notifications. Server-side push delivery is handled by the existing Android app (FCM).',
    'admin.ai': 'AI Writing',
    'admin.aiTitle': 'AI Article Studio',
    'admin.aiDesc': 'Draft original INFOLD articles from RSS news with an OpenRouter free model.',
    'admin.aiStatus': 'API status',
    'admin.aiConfigured': 'Configured',
    'admin.aiNotConfigured': 'Not configured',
    'admin.aiProvider': 'Provider',
    'admin.aiModel': 'Model ID',
    'admin.aiDailyLimit': 'Daily generation limit',
    'admin.aiEnabled': 'Enable AI article generation',
    'admin.aiAutoGenerate': 'Auto-generate on Cron',
    'admin.aiAutoPublish': 'Publish immediately',
    'admin.aiSave': 'Save settings',
    'admin.aiTest': 'Test connection',
    'admin.aiTestOk': 'Connection OK',
    'admin.aiTestFail': 'Connection failed',
    'admin.aiToday': 'Generated today',
    'admin.aiSuccess': 'Succeeded',
    'admin.aiFailed': 'Failed',
    'admin.aiReview': 'Needs review',
    'admin.aiDrafts': 'Drafts',
    'admin.aiPublished': 'Published',
    'admin.aiNews': 'Collected news',
    'admin.aiRefresh': 'Fetch news',
    'admin.aiGenerate': 'Generate article',
    'admin.aiRegenerate': 'Regenerate',
    'admin.aiHistory': 'Generation history',
    'admin.aiNoNews': 'No news items yet. Press “Fetch news”.',
    'admin.aiNoHistory': 'No generation history yet.',
    'admin.aiSelect': 'Select a news item.',
    'admin.aiKeyNote': 'You can set the API key right here. It is stored in Cloudflare D1 and never shown again. A saved key wins; when none is saved the OPENROUTER_API_KEY Workers Secret is used.',
    'admin.aiApiKey': 'API key',
    'admin.aiApiKeyPlaceholder': 'Paste sk-or-v1-...',
    'admin.aiApiKeySaved': '•••••••• saved (enter a value only to replace it)',
    'admin.aiApiKeyStateSet': 'An API key is saved. Enter a new value only when you want to replace it.',
    'admin.aiApiKeyStateEnv': 'Currently using the OPENROUTER_API_KEY Workers Secret. Saving a key here overrides it.',
    'admin.aiApiKeyStateNone': 'No API key yet. Paste one above and save.',
    'admin.aiFreeOnly': 'Only free models (:free or openrouter/free) are allowed.',
    'admin.aiGenerating': 'Generating…',
    'admin.aiGenerated': 'Article generated',
    'admin.aiNeedsReview': 'Marked for review because the source information was insufficient.',
    'admin.aiPublish': 'Publish',
    'admin.aiEdit': 'Edit',
    'admin.aiView': 'Preview',
    'admin.aiSource': 'Source',
    'admin.aiModelSourceEnv': 'OPENROUTER_MODEL environment variable is overriding this value',
    'admin.aiModelSourceSetting': 'Using the value saved in the admin settings',
    'admin.aiRateLimited': 'The free-tier limit was reached. Try again later.',
    'admin.aiDailyReached': 'The daily generation limit was reached.',
    'admin.aiNotConfiguredMsg': 'No API key configured yet. Add it on this screen.',
    'admin.aiTestConnection': 'Test OpenRouter connection',
    'admin.aiConfirmPublish': 'Publish this article?',
    'admin.aiGeneratedAt': 'Generated at',
    'err.duplicateSlug': 'An article with this slug already exists.',
    'home.articlesCount': 'articles',
    'article.readTime': '{n} min read',
    'article.pointsNote': 'Read an article to the end to earn +1 POINT. Stay 30+ seconds and scroll through 80% of the body.',
    'admin.aiConfirmRegenerate': 'Regenerate this article while keeping the previous results in the history?',
    'articles.title': 'All Articles',
    'articles.filterAll': 'All',
    'articles.searchHint': 'Search across titles, summaries, content and categories',
    'search.title': 'Search',
    'search.placeholder': 'Enter keywords…',
    'search.noResults': 'No articles found',
    'search.resultsFor': 'Results for "{q}"',
    'search.resultsCount': '{n} articles found',
    'search.submit': 'Search',
    'article.backToList': 'Back to articles',
    'article.category': 'Category',
    'article.published': 'Published',
    'article.source': 'Source',
    'article.automated': 'Auto-generated',
    'article.featured': 'Featured',
    'article.related': 'Related articles',
    'article.noRelated': 'No related articles',
    'article.readOriginal': 'Read the original article',
    'article.linkLoading': 'Loading link preview…',
    'notfound.title': 'Page not found',
    'notfound.desc': 'The page you are looking for does not exist or has been moved.',
    'notfound.home': 'Go to home',
    'nav.points': 'Points',
    'nav.account': 'Account',
    'account.title': 'Account',
    'account.loginTab': 'Sign In',
    'account.registerTab': 'Sign Up',
    'account.email': 'Email',
    'account.password': 'Password',
    'account.name': 'Name (optional)',
    'account.loginDesc': 'Sign in to check and use your points.',
    'account.registerDesc': 'Create an account to earn points by reading articles.',
    'account.signIn': 'Sign In',
    'account.register': 'Create Account',
    'account.logout': 'Sign Out',
    'account.alreadyLoggedIn': 'You are already signed in.',
    'account.emailTaken': 'This email is already registered',
    'account.passwordShort': 'Password must be at least 8 characters',
    'account.profile': 'Profile',
    'account.loginState': 'Login state',
    'account.signedIn': 'Signed in',
    'account.adFreeState': 'Ad removal status',
    'account.pointsCta': 'Open INFOLD POINT',
    'account.settings': 'Settings',
    'account.themeLight': 'Light',
    'account.themeDark': 'Dark',
    'account.notifySettings': 'Open notification settings',
    'toast.registered': 'Account created',
    'toast.loggedInReader': 'Signed in',
    'toast.loggedOutReader': 'Signed out',
    'points.title': 'INFOLD POINT',
    'points.aboutTitle': 'What is INFOLD POINT?',
    'points.about1': 'Earn points by reading INFOLD articles.',
    'points.about2': 'Earned points can currently be used for temporary ad removal.',
    'points.about3': 'Points are only usable inside INFOLD and have no cash value.',
    'points.balanceLabel': 'Current points',
    'points.earnRule': 'Open an article for 30+ seconds and scroll through 80% of the body to earn +1 POINT. The same article can be re-earned once every 3 hours.',
    'points.adFreeTitle': 'Temporary Ad Removal',
    'points.adFreeDesc': 'Use points to hide INFOLD ads and promotions for a limited time.',
    'points.adFreeAuto': 'Display returns to normal automatically when the period ends.',
    'points.statusLabel': 'Ad-free mode',
    'points.statusOn': 'ON',
    'points.statusOff': 'OFF',
    'points.remaining': 'Time remaining: ',
    'points.remainingFmt': '{h}h {m}m',
    'points.planPoints': 'Points required',
    'points.planDuration': 'Hidden duration',
    'points.dur6h': '6 hours',
    'points.dur24h': '24 hours',
    'points.dur7d': '7 days',
    'points.use': 'Use',
    'points.historyTitle': 'Point history',
    'points.historyRead': 'Read an article',
    'points.historyAdFree6h': 'Used 6-hour ad removal',
    'points.historyAdFree24h': 'Used 24-hour ad removal',
    'points.historyAdFree7d': 'Used 7-day ad removal',
    'points.historyEmpty': 'No point history yet',
    'points.confirmTitle': 'Hide ads for {duration}?',
    'points.confirmPoints': 'This will use {points} POINT.',
    'points.confirmBalance': 'Current balance: {points} POINT',
    'points.confirmOk': 'Use',
    'points.insufficient': 'Not enough points',
    'points.used': 'Ad removal started',
    'points.loginRequired': 'Please sign in to use the points feature',
    'points.loginCta': 'Sign in / Sign up',
    'points.readToast': 'Article read complete',
    'points.reclaimIn': 'You can earn points for this article again in {time} hour(s)',
    'points.alreadyEarned': 'Points already earned for this article',
    'admin.loginTitle': 'Admin Sign In',
    'admin.loginSub': 'Sign in with your admin account',
    'admin.email': 'Email',
    'admin.password': 'Password',
    'admin.signIn': 'Sign In',
    'admin.logout': 'Sign Out',
    'admin.viewSite': 'View site',
    'admin.dashboard': 'Dashboard',
    'admin.articles': 'Articles',
    'admin.newArticle': 'New Article',
    'admin.categories': 'Categories',
    'admin.settings': 'Automation',
    'admin.welcome': 'Welcome',
    'admin.total': 'Total Articles',
    'admin.published': 'Published',
    'admin.drafts': 'Drafts',
    'admin.featured': 'Featured',
    'admin.latestArticles': 'Latest Articles',
    'admin.quickActions': 'Quick Actions',
    'admin.createArticle': 'Create Article',
    'admin.manageCategories': 'Manage Categories',
    'admin.automationCard': "Today's Automation",
    'admin.articlesTable.search': 'Search articles…',
    'admin.articlesTable.empty': 'No articles yet',
    'admin.articlesTable.title': 'Title',
    'admin.articlesTable.category': 'Category',
    'admin.articlesTable.status': 'Status',
    'admin.articlesTable.updated': 'Updated',
    'admin.articlesTable.actions': 'Actions',
    'admin.status.draft': 'Draft',
    'admin.status.published': 'Published',
    'admin.articleForm.newTitle': 'New Article',
    'admin.articleForm.editTitle': 'Edit Article',
    'admin.articleForm.title': 'Title',
    'admin.articleForm.titlePh': 'Article title',
    'admin.articleForm.summary': 'Summary',
    'admin.articleForm.summaryPh': 'Short summary (shown in lists & OGP)',
    'admin.articleForm.content': 'Content',
    'admin.articleForm.contentHint': '## heading / - list / blank line for paragraphs (markdown-ish)',
    'admin.articleForm.thumbnail': 'Thumbnail',
    'admin.articleForm.category': 'Category',
    'admin.articleForm.publishedAt': 'Publish date/time',
    'admin.articleForm.now': 'Now',
    'admin.articleForm.status': 'Status',
    'admin.articleForm.draft': 'Draft',
    'admin.articleForm.publish': 'Published',
    'admin.articleForm.featured': 'Mark as featured',
    'admin.articleForm.create': 'Create',
    'admin.articleForm.update': 'Update',
    'admin.articleForm.sourceInfo': 'Source (for automated articles)',
    'admin.articleForm.sourceUrl': 'Original article URL',
    'admin.articleForm.sourceName': 'Source name',
    'admin.articleForm.dragDrop': 'Drag & drop an image, or click to select (PNG / JPEG / WebP / GIF, max 5 MB)',
    'admin.articleForm.imageUrlPh': 'Image URL (/api/images/… or https://…)',
    'admin.articleForm.uploading': 'Uploading…',
    'admin.categories.name': 'Name (Japanese)',
    'admin.categories.nameEn': 'Name (English)',
    'admin.categories.slug': 'Slug',
    'admin.categories.articles': 'Articles',
    'admin.categories.add': 'Add',
    'admin.categories.save': 'Save',
    'admin.categories.deleteConfirm': 'Delete this category? Existing articles keep their category label.',
    'admin.categories.empty': 'No categories yet',
    'admin.settings.title': 'Automation Settings',
    'admin.settings.desc': 'Every day at 08:00 (Asia/Tokyo), fetches news from Google News RSS and publishes an article generated with the Gemini API (gemini-flash-latest).',
    'admin.settings.enabled': 'Auto-posting',
    'admin.settings.on': 'ON',
    'admin.settings.off': 'OFF',
    'admin.settings.time': 'Post time',
    'admin.settings.timezone': 'Timezone',
    'admin.settings.dailyCount': 'Posts per day',
    'admin.settings.cron': 'Cron schedule',
    'admin.settings.model': 'Model',
    'admin.settings.todayStatus': "Today's status",
    'admin.settings.lastAttempt': 'Last attempt',
    'admin.settings.nextRetry': 'Next retry',
    'admin.settings.attemptCount': 'Attempts',
    'admin.settings.error': 'Error',
    'admin.settings.runNow': 'Run now',
    'admin.settings.runningNow': 'Running…',
    'admin.settings.noState': 'Not run yet today',
    'admin.settings.note': 'Cron runs hourly (0 * * * *) and imports ITFIS articles on every tick; the daily 08:00 auto-posting still runs at most once per day. Hourly is the tightest interval on the Free plan (10-minute schedules require a Paid plan).',
    'admin.status.pending': 'Not run',
    'admin.status.running': 'Running',
    'admin.status.success': 'Success',
    'admin.status.retrying': 'Retrying',
    'admin.status.failed': 'Failed',
    'toast.saved': 'Saved',
    'toast.deleted': 'Deleted',
    'toast.created': 'Created',
    'toast.error': 'An error occurred',
    'toast.uploaded': 'Image uploaded',
    'toast.uploadFailed': 'Upload failed',
    'toast.required': 'Please fill in the required fields',
    'toast.loggedIn': 'Signed in',
    'toast.loggedOut': 'Signed out',
    'toast.network': 'Network error: cannot reach the server',
    'toast.unauthorized': 'Please sign in',
    'err.invalidCredentials': 'Invalid email or password',
    'err.titleRequired': 'Title is required',
    'err.unknown': 'An error occurred ({msg})',
    'automation.alreadyDone': 'Already posted today',
    'automation.inProgress': 'Automation is already running',
    'automation.runSuccess': 'Automation executed',
    'automation.runFailed': 'Automation failed',
    'meta.homeTitle': 'INFOLD | Technology News Media',
    'meta.homeDesc': 'Daily technology news covering IT, AI, Windows, Android, Apple, Web and programming.',
  },
};
function t(key, vars) {
  let s = (I18N[state.lang] && I18N[state.lang][key]) || I18N.ja[key] || key;
  if (vars) for (const k of Object.keys(vars)) s = s.replace('{' + k + '}', vars[k]);
  return s;
}

/* ---------------- theme ---------------- */
function setTheme(mode, persist) {
  state.theme = mode;
  document.documentElement.setAttribute('data-theme', mode);
  if (persist) localStorage.setItem('infold_theme', mode);
  const btn = $('#theme-btn');
  if (btn) {
    const next = mode === 'dark' ? 'light' : 'dark';
    btn.innerHTML = next === 'dark'
      ? '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="4.5"/><path d="M12 2v2.5M12 19.5V22M2 12h2.5M19.5 12H22M4.9 4.9l1.8 1.8M17.3 17.3l1.8 1.8M19.1 4.9l-1.8 1.8M6.7 17.3l-1.8 1.8"/></svg>'
      : '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>';
    btn.setAttribute('aria-label', t(next === 'dark' ? 'common.switchToDark' : 'common.switchToLight'));
    btn.title = t(next === 'dark' ? 'common.switchToDark' : 'common.switchToLight');
  }
}
function initTheme() {
  const saved = localStorage.getItem('infold_theme');
  if (saved === 'light' || saved === 'dark') return setTheme(saved, false);
  // Near-future look: default to the dark theme.
  setTheme('dark', false);
}

/* ---------------- api ---------------- */
const api = {
  async request(method, path, body) {
    let res;
    try {
      const opts = { method, headers: { 'X-Requested-With': 'XMLHttpRequest' }, credentials: 'include' };
      if (body !== undefined) {
        opts.headers['Content-Type'] = 'application/json';
        opts.body = JSON.stringify(body);
      }
      res = await fetch(path, opts);
    } catch (err) {
      state.backendDown = true;
      updateOfflineBanner();
      const e = new Error('network');
      e.isNetwork = true;
      throw e;
    }
    if (!res) throw new Error('no response');
    let data = null;
    try { data = await res.json(); } catch (_) { /* ignore */ }
    if (!res.ok) {
      const e = new Error((data && data.error) || 'HTTP ' + res.status);
      e.status = res.status;
      e.data = data || {};
      throw e;
    }
    state.backendDown = false;
    updateOfflineBanner();
    return data;
  },
  get: (p) => api.request('GET', p),
  post: (p, b) => api.request('POST', p, b),
  put: (p, b) => api.request('PUT', p, b),
  del: (p) => api.request('DELETE', p),
  async upload(file) {
    const data = await fileToBase64(file);
    return api.post('/api/admin/upload', { fileName: file.name, contentType: file.type || 'application/octet-stream', data });
  },
};
function updateOfflineBanner() {
  const el = $('#offline-banner');
  if (!el) return;
  el.classList.toggle('show', state.backendDown);
  $('#offline-msg').textContent = t('common.offline');
}

/* ---------------- chrome: header & footer ---------------- */
function logoMark(size) {
  // INFOLD 2.0 mark: a folded "N" cut from a solid accent tile.
  return '<svg width="' + size + '" height="' + size + '" viewBox="0 0 40 40" aria-hidden="true">' +
    '<rect width="40" height="40" rx="2" fill="var(--primary)"/>' +
    '<path d="M9 30V10h4.7l12.6 14.1V10H31v20h-4.6L13.7 15.8V30H9Z" fill="var(--on-primary)"/>' +
    '<path d="M26.3 10H31v20h-4.7V10Z" fill="var(--on-primary)" opacity=".55"/>' +
    '</svg>';
}
function renderHeader() {
  const header = $('#site-header');
  header.innerHTML = `
  <div class="util-bar">
    <div class="container util-inner">
      <span class="util-mark"></span>
      <span>INFOLD / Technology, Clearly.</span>
      <span class="util-links">
        <a data-nav="/articles">${esc(t('nav.latestNews'))}</a>
        <a data-nav="/notifications">${esc(t('nav.notifications'))}</a>
        <a data-nav="${state.me ? '/admin' : '/admin/login'}">${esc(state.me ? 'Admin' : t('nav.adminLogin'))}</a>
      </span>
    </div>
  </div>
  <div class="container header-inner">
    <a class="brand" data-nav="/" aria-label="INFOLD">
      ${logoMark(36)}
      <span class="brand-name">INFOLD</span>
    </a>
    <nav class="main-nav" aria-label="Main">
      <a class="nav-link ${currentPath() === '/' ? 'active' : ''}" data-nav="/">${esc(t('nav.home'))}</a>
      <a class="nav-link ${currentPath() === '/articles' ? 'active' : ''}" data-nav="/articles">${esc(t('nav.latestNews'))}</a>
      <div class="dropdown" id="cat-dropdown">
        <button class="nav-link" data-action="cat-toggle" aria-haspopup="true" aria-expanded="false">
          ${esc(t('nav.categories'))}
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M6 9l6 6 6-6"/></svg>
        </button>
        <div class="dropdown-menu" id="cat-menu"></div>
      </div>
      <a class="nav-link ${currentPath() === '/category/ai' ? 'active' : ''}" data-nav="/category/ai">${esc(t('nav.ai'))}</a>
      <a class="nav-link ${currentPath() === '/category/it' ? 'active' : ''}" data-nav="/category/it">${esc(t('nav.it'))}</a>
      <a class="nav-link ${currentPath() === '/category/it' ? 'active' : ''}" data-nav="/category/it">${esc(t('nav.technology'))}</a>
      <a class="nav-link ${currentPath() === '/search?q=ITFIS' ? 'active' : ''}" data-nav="/search?q=ITFIS">${esc(t('nav.itfis'))}</a>
    </nav>
    <div class="header-actions">
      <button class="icon-btn" data-action="toggle-search" aria-label="${esc(t('nav.search'))}" title="${esc(t('nav.search'))}">
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/></svg>
      </button>
      <a class="icon-btn" data-nav="/notifications" aria-label="${esc(t('nav.notifications'))}" title="${esc(t('nav.notifications'))}">
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9"/><path d="M10 21h4"/></svg>
      </a>
      <div class="lang-switch" role="group" aria-label="${esc(t('common.language'))}">
        <button data-action="set-lang-ja" class="${state.lang === 'ja' ? 'active' : ''}">日本語</button>
        <span class="sep">|</span>
        <button data-action="set-lang-en" class="${state.lang === 'en' ? 'active' : ''}">English</button>
      </div>
      <button class="icon-btn" id="theme-btn" data-action="toggle-theme"></button>
      <a class="icon-btn" data-nav="${state.reader ? '/points' : '/account'}" aria-label="${esc(t(state.reader ? 'nav.points' : 'nav.account'))}" title="${esc(t(state.reader ? 'nav.points' : 'nav.account'))}">
        ${state.reader
          ? '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v10M9.5 9.5h4a1.8 1.8 0 0 1 0 3.6h-3a1.8 1.8 0 0 0 0 3.6h4"/></svg>'
          : '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 3.6-6 8-6s8 2 8 6"/></svg>'}
      </a>
      <button class="icon-btn hamburger" data-action="toggle-menu" aria-label="${esc(t('nav.menu'))}">
        <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M4 7h16M4 12h16M4 17h16"/></svg>
      </button>
    </div>
  </div>
  <div class="search-bar" id="search-bar">
    <div class="container">
      <form class="search-form" id="header-search-form">
        <input class="search-input" type="search" id="header-search-input" placeholder="${esc(t('header.searchPlaceholder'))}" aria-label="${esc(t('nav.search'))}">
        <button class="btn btn-primary" type="submit">${esc(t('search.submit'))}</button>
      </form>
    </div>
  </div>
  <div class="mobile-menu" id="mobile-menu">
    <form class="mm-search" id="mobile-search-form" role="search">
      <input class="search-input" type="search" id="mobile-search-input" placeholder="${esc(t('header.searchPlaceholder'))}" aria-label="${esc(t('nav.search'))}">
      <button class="btn btn-primary" type="submit" aria-label="${esc(t('search.submit'))}">🔍</button>
    </form>
    <a class="nav-link" data-nav="/">${esc(t('nav.home'))}</a>
    <a class="nav-link" data-nav="/articles">${esc(t('nav.latestNews'))}</a>
    <a class="nav-link" data-nav="/search">${esc(t('nav.search'))}</a>
    <a class="nav-link" data-nav="/category/ai">${esc(t('nav.ai'))}</a>
    <a class="nav-link" data-nav="/category/it">${esc(t('nav.technology'))}</a>
    <a class="nav-link" data-nav="/search?q=ITFIS">${esc(t('nav.itfis'))}</a>
    <a class="nav-link" data-nav="/notifications">${esc(t('nav.notifications'))}</a>
    <div id="mobile-cat" class="mm-cats"></div>
    <div class="mm-section">
      <div class="lang-switch" role="group">
        <button data-action="set-lang-ja" class="${state.lang === 'ja' ? 'active' : ''}">日本語</button>
        <span class="sep">|</span>
        <button data-action="set-lang-en" class="${state.lang === 'en' ? 'active' : ''}">English</button>
      </div>
      <button class="btn btn-ghost btn-sm" data-action="toggle-theme">${state.theme === 'dark' ? '☀️' : '🌙'}</button>
      <a class="btn btn-ghost btn-sm" data-nav="${state.reader ? '/points' : '/account'}">${esc(t(state.reader ? 'nav.points' : 'nav.account'))}</a>
      <a class="btn btn-ghost btn-sm" data-nav="${state.me ? '/admin' : '/admin/login'}">${esc(t(state.me ? 'nav.admin' : 'nav.adminLogin'))}</a>
    </div>
  </div>`;
  setTheme(state.theme, false); // refresh theme button icon
  buildCategoryMenu();
  const form = $('#header-search-form');
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const q = $('#header-search-input').value.trim();
    if (!q) return;
    closeSearchBar();
    navigate('/search?q=' + encodeURIComponent(q));
  });
  const mform = $('#mobile-search-form');
  if (mform) {
    mform.addEventListener('submit', (e) => {
      e.preventDefault();
      const q = $('#mobile-search-input').value.trim();
      if (!q) return;
      closeMobileMenu();
      navigate('/search?q=' + encodeURIComponent(q));
    });
  }
}
function buildCategoryMenu() {
  const menu = $('#cat-menu');
  const mobile = $('#mobile-cat');
  if (!menu) return;
  if (!state.categories.length) {
    menu.innerHTML = '<a data-nav="/articles">' + esc(t('nav.articles')) + '</a>';
    return;
  }
  menu.innerHTML = state.categories
    .map((c) => '<a data-nav="/category/' + esc(c.slug) + '"><span>' + esc(categoryName(c.slug)) + '</span><span class="cnt">' + c.article_count + '</span></a>')
    .join('');
  if (mobile) {
    mobile.innerHTML = state.categories
      .map((c) => '<a class="nav-link" data-nav="/category/' + esc(c.slug) + '">' + esc(categoryName(c.slug)) + '</a>')
      .join('');
  }
}
function renderFooter() {
  $('#site-footer').innerHTML = `
  <div class="container">
    <div class="footer-grid">
      <div>
        <div class="footer-brand">${logoMark(30)}<span class="brand-name">INFOLD</span></div>
        <p class="footer-about">${esc(t('meta.homeDesc'))}</p>
      </div>
      <div class="footer-col">
        <h4>${esc(t('nav.categories'))}</h4>
        <ul id="footer-cats"></ul>
      </div>
      <div class="footer-col">
        <h4>${esc(t('nav.home'))}</h4>
        <ul>
          <li><a data-nav="/articles">${esc(t('nav.articles'))}</a></li>
          <li><a data-nav="/search">${esc(t('nav.search'))}</a></li>
          <li><a data-nav="${state.me ? '/admin' : '/admin/login'}">${esc(t(state.me ? 'nav.admin' : 'nav.adminLogin'))}</a></li>
        </ul>
      </div>
    </div>
    <div class="footer-bottom">
      <span>© 2026 INFOLD</span>
      <div class="foot-links">
        <span>⚙️ Powered by Cloudflare</span>
        <a data-nav="/admin">${esc(t('nav.admin'))}</a>
      </div>
    </div>
  </div>`;
  const cats = $('#footer-cats');
  if (cats) {
    cats.innerHTML = state.categories.length
      ? state.categories.map((c) => '<li><a data-nav="/category/' + esc(c.slug) + '">' + esc(categoryName(c.slug)) + '</a></li>').join('')
      : '<li><a data-nav="/articles">' + esc(t('nav.articles')) + '</a></li>';
  }
}

/* ---------------- navigation ---------------- */
let useHash = location.protocol === 'file:';
function currentPath() {
  if (useHash) return location.hash.replace(/^#/, '') || '/';
  const p = location.pathname;
  return p.startsWith('/') ? p : '/' + p;
}
function navigate(path) {
  if (useHash) {
    location.hash = '#' + path;
  } else {
    if (location.pathname + location.search === path || (location.pathname === path && !location.search)) {
      render();
    } else {
      history.pushState({}, '', path);
      render();
    }
  }
  window.scrollTo({ top: 0, behavior: 'auto' });
}
function parsePath() {
  const full = currentPath();
  const qi = full.indexOf('?');
  const path = qi === -1 ? full : full.slice(0, qi);
  const query = new URLSearchParams(qi === -1 ? '' : full.slice(qi + 1));
  return { path: path === '' ? '/' : path, query };
}

/* ---------------- components ---------------- */
/* 自動生成バッジのラベル: ITFIS由来の記事は「ITFIS」、それ以外は「自動生成」 */
function automatedLabel(a) {
  return a && a.source_name === 'ITFIS' ? 'ITFIS' : t('article.automated');
}
function articleCard(a, opts) {
  opts = opts || {};
  const img = thumbSrc(a.thumbnail);
  const date = fmtDate(a.published_at || a.created_at);
  const badges = [];
  badges.push('<span class="badge badge-' + esc(a.category || 'other') + '">' + esc(categoryName(a.category)) + '</span>');
  if (a.featured) badges.push('<span class="badge badge-primary">★ ' + esc(t('article.featured')) + '</span>');
  return `
  <a class="article-card" data-nav="/article/${a.id}">
    <div class="thumb">
      ${img ? '<img loading="lazy" src="' + esc(img) + '" alt="' + esc(a.title) + '" onerror="this.classList.add(\'img-fail\')">' : ''}
    </div>
    <div class="card-body">
      <div class="card-badges">${badges.join('')}${a.is_automated ? '<span class="badge badge-neutral">⚡ ' + esc(automatedLabel(a)) + '</span>' : ''}</div>
      <h3 class="card-title">${esc(a.title)}</h3>
      ${opts.desc !== false && a.description ? '<p class="card-desc">' + esc(a.description) + '</p>' : ''}
      <div class="card-meta">
        <time>${esc(date)}</time>
        ${a.source_name ? '<span class="dot"></span><span>' + esc(a.source_name) + '</span>' : ''}
      </div>
    </div>
  </a>`;
}
function skeletonCards(n) {
  return Array.from({ length: n }, () => `
    <div class="sk-card">
      <div class="skeleton sk-thumb"></div>
      <div class="sk-lines">
        <div class="skeleton sk-line w60"></div>
        <div class="skeleton sk-line w90"></div>
        <div class="skeleton sk-line w40"></div>
      </div>
    </div>`).join('');
}
function skeletonHome() {
  return `
  <div class="container page-enter">
    <div class="skeleton sk-hero" style="margin-top:26px"></div>
    <div class="section"><div class="skeleton sk-line w40" style="height:24px"></div>
    <div class="grid auto-grid" style="margin-top:18px">${skeletonCards(6)}</div></div>
  </div>`;
}
function stateBox(icon, title, desc) {
  return `<div class="state-box"><div class="state-icon">${icon}</div>${title ? '<h3>' + esc(title) + '</h3>' : ''}${desc ? '<p>' + esc(desc) + '</p>' : ''}</div>`;
}
function errorBox(err) {
  if (err && err.isNetwork) {
    return stateBox('📡', t('common.failedToLoad'), t('common.offline'));
  }
  return stateBox('⚠️', t('common.failedToLoad'), (err && err.message) || '');
}
function emptyBox() {
  return stateBox('📭', t('common.noArticles'), '');
}
function toast(message, type) {
  const root = $('#toast-root');
  const el = document.createElement('div');
  el.className = 'toast toast-' + (type || 'info');
  el.textContent = message;
  root.appendChild(el);
  requestAnimationFrame(() => el.classList.add('show'));
  setTimeout(() => { el.classList.remove('show'); setTimeout(() => el.remove(), 320); }, 3800);
}
function confirmDialog(opts) {
  return new Promise((resolve) => {
    const root = $('#modal-root');
    root.innerHTML = `
    <div class="modal-backdrop" data-modal-close>
      <div class="modal" role="dialog" aria-modal="true" aria-label="${esc(opts.title)}">
        <h3 class="modal-title">${esc(opts.title)}</h3>
        <p class="modal-message">${esc(opts.message || '')}</p>
        <div class="modal-actions">
          <button class="btn btn-ghost" data-modal-cancel>${esc(t('common.cancel'))}</button>
          <button class="btn ${opts.danger === false ? 'btn-primary' : 'btn-danger'}" data-modal-ok>${esc(opts.confirmText || t('common.confirm'))}</button>
        </div>
      </div>
    </div>`;
    root.classList.add('open');
    const close = (val) => { root.classList.remove('open'); root.innerHTML = ''; document.removeEventListener('keydown', onKey); resolve(val); };
    const onKey = (e) => { if (e.key === 'Escape') close(false); };
    document.addEventListener('keydown', onKey);
    $('[data-modal-ok]', root).onclick = () => close(true);
    $('[data-modal-cancel]', root).onclick = () => close(false);
    $('[data-modal-close]', root).onclick = (e) => { if (e.target === e.currentTarget) close(false); };
    $('[data-modal-ok]', root).focus();
  });
}
function statusChip(status) {
  const keys = { pending: 'admin.status.pending', running: 'admin.status.running', success: 'admin.status.success', retrying: 'admin.status.retrying', failed: 'admin.status.failed' };
  return '<span class="status-chip status-' + esc(status) + '"><span class="sdot"></span>' + esc(t(keys[status] || 'admin.status.pending')) + '</span>';
}

/* ---------------- content renderer (sanitized) ---------------- */
const URL_RE = /(https?:\/\/[^\s<>"']+)/gi;
function inlineFormat(s) {
  let out = s.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
  // NOTE: input is already HTML-escaped (renderContent escapes first), and
  // URL_RE excludes quotes/<>/whitespace, so inserting the matched URL
  // directly into href is safe and avoids double-escaping (& -> &amp;amp;).
  out = out.replace(URL_RE, (m, url) => {
    const safeUrl2 = safeUrl(url);
    if (!safeUrl2) return m;
    const trimmed = safeUrl2.replace(/[.,;:!?。、）)]+$/, '');
    const tail = safeUrl2.slice(trimmed.length);
    return '<a href="' + trimmed + '" target="_blank" rel="noopener noreferrer">' + trimmed + '</a>' + tail;
  });
  return out;
}
function renderContent(text) {
  const safe = esc(text || '');
  const lines = safe.split(/\n/);
  const blocks = [];
  let cur = [];
  for (const line of lines) {
    if (line.trim() === '') {
      if (cur.length) { blocks.push(cur); cur = []; }
      continue;
    }
    cur.push(line);
  }
  if (cur.length) blocks.push(cur);
  const parts = blocks.map((block) => {
    const first = block[0];
    if (first.startsWith('## ')) {
      return '<h2>' + inlineFormat(first.slice(3)) + '</h2>' + block.slice(1).map((p) => '<p>' + inlineFormat(p) + '</p>').join('');
    }
    if (block.every((l) => l.startsWith('- ') || l.startsWith('* '))) {
      return '<ul>' + block.map((l) => '<li>' + inlineFormat(l.replace(/^[-*] /, '')) + '</li>').join('') + '</ul>';
    }
    // A single line that is just a URL -> OGP link card
    if (block.length === 1 && /^https?:\/\/\S+$/i.test(first.trim())) {
      return linkCard(first.trim());
    }
    return '<p>' + block.map(inlineFormat).join('<br>') + '</p>';
  });
  return withAdSlots(parts);
}

/* ---------------- in-article ads (meax) ---------------- */
const MEAX_SRC = 'https://maa-sdk.dstk.jp/tag/v1.js';
const MEAX_APP = 'app-c2b1dcceb0d4';
const MEAX_UNIT = 'unit-42ba5ed414cc';

/* placeholder div (実際の広告タグは injectMeax() で差し込む) */
function adSlotHtml() {
  return '<div class="ad-meax-slot"></div>';
}

/* 本文のブロック(段落・見出し)の間に広告を 1〜2 回配置する。
   6ブロック以上: 1/3 と 2/3 の位置に2回 / 2〜5ブロック: 中央に1回 / 1ブロック以下: 広告なし */
function withAdSlots(parts) {
  const n = parts.length;
  if (!n) return '';
  const at = [];
  if (n >= 6) at.push(Math.floor(n / 3), Math.floor((2 * n) / 3));
  else if (n >= 2) at.push(Math.floor((n - 1) / 2));
  if (!at.length) return parts.join('');
  let html = '';
  parts.forEach((part, i) => {
    html += part;
    if (at.indexOf(i) !== -1) html += adSlotHtml();
  });
  return html;
}

/* innerHTML で挿入した <script> は実行されないため、
   プレースホルダを meax の広告タグに置き換えてから SDK を読み込む */
let meaxSdkLoading = false;
function loadMeaxSdk() {
  if (meaxSdkLoading) return;
  meaxSdkLoading = true;
  const s = document.createElement('script');
  s.src = MEAX_SRC;
  s.async = true;
  // 読み込み後にフラグを戻し、SPA遷移後の再描画でも広告枠を走査させる
  s.onload = () => { meaxSdkLoading = false; };
  s.onerror = () => { meaxSdkLoading = false; };
  document.head.appendChild(s);
}
function injectMeax(root) {
  // 広告なしモード中は広告枠ごと挿入しない（空きスペースも残さない）
  if (document.documentElement.dataset.adfree === '1') return;
  const slots = $$('.ad-meax-slot', root);
  if (!slots.length) return;
  slots.forEach((slot) => {
    const wrap = document.createElement('div');
    wrap.className = 'ad-in-article ad-meax';
    const ad = document.createElement('div');
    ad.className = 'meax-ad';
    ad.setAttribute('data-meax-app', MEAX_APP);
    ad.setAttribute('data-meax-unit', MEAX_UNIT);
    ad.setAttribute('data-meax-size', 'article');
    ad.setAttribute('data-meax-layout', 'card');
    wrap.appendChild(ad);
    slot.replaceWith(wrap);
  });
  loadMeaxSdk();
}
function linkCard(url) {
  // url is already HTML-escaped here (renderContent escapes the whole text),
  // so insert it directly into attributes/display to avoid double-escaping.
  const clean = url.replace(/[.,;:!?。、）)]+$/, '');
  return `<div class="link-card" data-ogp-url="${clean}">
    <a href="${safeUrl(clean)}" target="_blank" rel="noopener noreferrer">
      <span class="link-card-thumb"></span>
      <span class="link-card-body">
        <span class="link-card-host">${hostName(clean)}</span>
        <span class="link-card-title">${clean}</span>
        <span class="link-card-desc">${esc(t('article.linkLoading'))}</span>
      </span>
    </a>
  </div>`;
}
async function hydrateLinkCards(root) {
  const cards = Array.from((root || document).querySelectorAll('.link-card[data-ogp-url]'));
  for (const card of cards) {
    const url = card.getAttribute('data-ogp-url');
    if (!url) continue;
    try {
      const res = await api.get('/api/ogp?url=' + encodeURIComponent(url));
      const img = res.image && safeUrl(res.image) ? res.image : '';
      card.querySelector('.link-card-title').textContent = res.title || url;
      card.querySelector('.link-card-desc').textContent = res.description || '';
      if (img) {
        const cssSafe = img.replace(/["\\()]/g, ''); // CSS url() context — strip dangerous chars
        card.querySelector('.link-card-thumb').style.backgroundImage = 'url("' + cssSafe + '")';
        card.classList.add('has-img');
      }
      card.querySelector('a').href = safeUrl(url);
    } catch (_) {
      card.querySelector('.link-card-desc').textContent = '';
    }
  }
}
function hostName(u) {
  try { return new URL(u).hostname; } catch (_) { return u; }
}

/* ---------------- router ---------------- */
let renderLock = Promise.resolve();
function render() {
  renderLock = renderLock.then(renderNow).catch((err) => {
    console.error(err);
    const app = $('#app');
    if (app && !app.childElementCount) app.innerHTML = errorBox(err);
  });
}
async function renderNow() {
  closeMenus();
  const { path, query } = parsePath();
  const app = $('#app');
  // 管理画面ではサイト内 AIChat の FAB が表に重なるので隠す
  document.documentElement.toggleAttribute('data-admin', path === '/admin' || path.startsWith('/admin/'));
  if (path === '/' ) return renderHome(app);
  if (path === '/articles') return renderArticleList(app, query, null);
  const mArticle = path.match(/^\/article\/(\d+)$/);
  if (mArticle) return renderArticleDetail(app, mArticle[1]);
  const mCat = path.match(/^\/category\/([^/]+)$/);
  if (mCat) return renderArticleList(app, query, decodeURIComponent(mCat[1]));
  if (path === '/search') return renderSearch(app, query);
  if (path === '/notifications') return renderNotifications(app);
  if (path === '/account') return renderAccount(app);
  if (path === '/points') return renderPoints(app);
  if (path === '/admin' || path.startsWith('/admin/')) return renderAdmin(app, path, query);
  renderNotFound(app);
}

/* ---------------- public pages ---------------- */
async function loadCategories() {
  if (state.categoriesLoaded) return state.categories;
  try {
    const res = await api.get('/api/categories');
    state.categories = res.categories || [];
    state.categoriesLoaded = true;
    buildCategoryMenu();
    renderFooter();
    return state.categories;
  } catch (err) {
    if (!err.isNetwork) state.categoriesLoaded = true;
    return state.categories;
  }
}

function setDocMeta(title, desc, image, canonicalPath) {
  document.title = title;
  // OGP は property=、twitter は name= で読まれる（取り違えるとカードが出ない）
  const setMeta = (key, content) => {
    const attr = key.startsWith('og:') ? 'property' : 'name';
    let el = document.querySelector('meta[' + attr + '="' + key + '"]');
    if (!el) { el = document.createElement('meta'); el.setAttribute(attr, key); document.head.appendChild(el); }
    el.setAttribute('content', content || '');
  };
  setMeta('description', desc || '');
  setMeta('og:title', title);
  setMeta('og:description', desc || '');
  setMeta('og:type', canonicalPath && canonicalPath.startsWith('/article/') ? 'article' : 'website');
  const img = thumbSrc(image);
  // 記事画像が無い / data URI のときは共通の OGP 画像を使う
  const ogImg = /^https?:/i.test(img) ? absUrl(img) : SITE_OG_IMAGE;
  setMeta('og:image', ogImg);
  if (ogImg === SITE_OG_IMAGE) {
    setMeta('og:image:width', '1200');
    setMeta('og:image:height', '630');
  }
  setMeta('og:image:alt', title);
  setMeta('twitter:image', ogImg);
  setMeta('twitter:title', title);
  setMeta('twitter:description', desc || '');
  if (location.protocol !== 'file:') {
    const url = absUrl(canonicalPath || '/');
    let link = document.querySelector('link[rel="canonical"]');
    if (!link) { link = document.createElement('link'); link.rel = 'canonical'; document.head.appendChild(link); }
    link.href = url;
    setMeta('og:url', url);
  }
}

const CATEGORY_INTRO = {
  ai: {
    ja: '生成AI、機械学習、LLM、AIエージェント。知能の進化が産業と社会をどう変えるかを追います。',
    en: 'Generative AI, machine learning, LLMs and AI agents. How intelligence is reshaping industry and society.',
  },
  it: {
    ja: '半導体、クラウド、データセンター、通信。テクノロジー産業の基盤と最新動向を整理します。',
    en: 'Semiconductors, cloud, data centers and networks. The infrastructure and business of technology.',
  },
  windows: {
    ja: 'Windows、Microsoft、Copilot。PC OSと生産性ソフトウェアの最新アップデートを届けます。',
    en: 'Windows, Microsoft and Copilot. The latest across PC operating systems and productivity software.',
  },
  android: {
    ja: 'Android、Pixel、Galaxy。モバイルOSとスマートフォンの新機能・新製品を紹介します。',
    en: 'Android, Pixel and Galaxy. New features and devices across mobile OS and smartphones.',
  },
  apple: {
    ja: 'iPhone、Mac、iPad、Vision Pro。Appleの製品・OS・サービスの動きを追います。',
    en: 'iPhone, Mac, iPad and Vision Pro. Apple products, operating systems and services.',
  },
  web: {
    ja: 'ブラウザ、Web標準、フロントエンド。Webプラットフォームの現在と未来を解説します。',
    en: 'Browsers, web standards and frontend. The present and future of the web platform.',
  },
  programming: {
    ja: '言語、開発ツール、OSS、エンジニアリング。開発者の生産性を高める情報を届けます。',
    en: 'Languages, developer tools, OSS and engineering. Information that helps developers build better.',
  },
  other: {
    ja: 'IT・テクノロジー周辺の注目ニュースを幅広く取り上げます。',
    en: 'A wider view of notable stories across technology and beyond.',
  },
};
function categoryIntro(slug) {
  const item = CATEGORY_INTRO[slug] || CATEGORY_INTRO.other;
  return state.lang === 'en' ? item.en : item.ja;
}
/* 読了時間の目安（日本語は1分あたり約450字で計算） */
function readingMinutes(text) {
  const len = String(text || '').replace(/\s+/g, '').length;
  return Math.max(1, Math.round(len / 450));
}
function latestItem(a, i) {
  const rank = String((Number(i) || 0) + 1).padStart(2, '0');
  return `<a class="latest-item" data-nav="/article/${a.id}">
    <span class="rank">${rank}</span>
    <div><h3>${esc(a.title)}</h3><time>${esc(fmtDate(a.published_at || a.created_at))}</time></div>
    <div class="thumb"><img loading="lazy" src="${esc(thumbSrc(a.thumbnail))}" alt="" onerror="__infoldImgFail(this)"></div>
  </a>`;
}
function categorySection(cat, articles, index) {
  if (!articles.length) return '';
  return `<section class="category-block ${index % 2 ? 'alt' : ''}">
    <div class="container">
      <div class="category-head">
        <div>
          <div class="category-kicker">Field 0${index + 1} / INFOLD</div>
          <h2 class="category-title">${esc(categoryName(cat.slug))}</h2>
          <p class="category-desc">${esc(categoryIntro(cat.slug))}</p>
        </div>
        <a class="view-all" data-nav="/category/${esc(cat.slug)}">${esc(t('home.viewCategory'))} →</a>
      </div>
      <div class="grid grid-4">
        ${articles.map((a) => articleCard(a)).join('')}
      </div>
    </div>
  </section>`;
}

async function renderHome(app) {
  app.innerHTML = skeletonHome();
  setDocMeta(t('meta.homeTitle'), t('meta.homeDesc'), '', '/');
  await loadCategories();
  try {
    const [listRes, featRes] = await Promise.all([
      api.get('/api/articles?limit=50'),
      api.get('/api/articles?featured=1&limit=6'),
    ]);
    const all = listRes.articles || [];
    if (!all.length) { app.innerHTML = '<div class="container" style="padding-top:40px">' + emptyBox() + '</div>'; return; }

    const hero = all[0];
    const latest = all.slice(1, 10);
    const lead = latest[0] || hero;
    const latestList = latest.slice(1, 5);
    const latestGrid = latest.slice(5, 8);
    const heroImg = thumbSrc(hero.thumbnail);

    const categories = state.categories.length
      ? state.categories
      : Array.from(new Set(all.map((a) => a.category))).map((slug, i) => ({ slug, sort_order: i, article_count: all.filter((a) => a.category === slug).length }));
    const catSections = categories
      .map((c) => ({ cat: c, articles: all.filter((a) => a.category === c.slug).slice(0, 4) }))
      .filter((x) => x.articles.length)
      .map((x, i) => categorySection(x.cat, x.articles, i))
      .join('');

    const featured = (featRes.articles && featRes.articles.length ? featRes.articles : all.slice(0, 3)).slice(0, 3);

    app.innerHTML = `
    <div class="home page-enter">
      <section class="home-hero">
        <div class="container">
          <a class="hero-feature" data-nav="/article/${hero.id}">
            <img src="${esc(heroImg)}" alt="${esc(hero.title)}" onerror="__infoldImgFail(this)">
            <div class="hero-shade"></div>
            <div class="hero-feature-body">
              <div class="hero-feature-kicker">
                <span class="hero-pick">${esc(t('home.heroTag'))}</span>
                <span>${esc(categoryName(hero.category))}</span>
                <span class="hero-dot">/</span>
                <span>${esc(hero.source_name || 'INFOLD')}</span>
              </div>
              <h1>${esc(hero.title)}</h1>
              ${hero.description ? '<p>' + esc(hero.description) + '</p>' : ''}
              <div class="hero-feature-foot">
                <span class="btn btn-primary">${esc(t('home.readStory'))} →</span>
                <time>${esc(fmtDate(hero.published_at || hero.created_at))}</time>
              </div>
            </div>
          </a>
        </div>
      </section>

      <section class="section">
        <div class="container">
          <div class="section-head">
            <div>
              <div class="category-kicker">Explore / Fields</div>
              <h2 class="section-title">${esc(t('home.categories'))}</h2>
            </div>
            <a class="view-all" data-nav="/articles">${esc(t('common.viewAll'))} →</a>
          </div>
          <div class="cat-rail">
            ${categories.map((c) => '<a class="cat-tile" data-nav="/category/' + esc(c.slug) + '">' +
              '<span class="cat-tile-name">' + esc(categoryName(c.slug)) + '</span>' +
              '<span class="cat-tile-count">' + (Number(c.article_count) || 0) + ' ' + esc(t('home.articlesCount')) + '</span>' +
              '<span class="cat-tile-arrow">→</span></a>').join('')}
          </div>
        </div>
      </section>

      <section class="section">
        <div class="container">
          <div class="section-head">
            <div>
              <div class="category-kicker">Latest / Updated hourly</div>
              <h2 class="section-title">${esc(t('home.latestNews'))}</h2>
            </div>
            <a class="view-all" data-nav="/articles">${esc(t('common.viewAll'))} →</a>
          </div>
          <div class="latest-layout">
            <div class="latest-lead">${articleCard(lead, { desc: true })}</div>
            <div class="latest-list">${latestList.map(latestItem).join('')}</div>
          </div>
          ${latestGrid.length ? '<div class="grid grid-3 section-sub">' + latestGrid.map((a) => articleCard(a)).join('') + '</div>' : ''}
        </div>
      </section>

      ${featured.length ? `
      <section class="section">
        <div class="container">
          <div class="section-head">
            <div>
              <div class="category-kicker">Editor's pick / INFOLD</div>
              <h2 class="section-title">${esc(t('home.featuredStories'))}</h2>
            </div>
            <a class="view-all" data-nav="/articles">${esc(t('common.viewAll'))} →</a>
          </div>
          <div class="grid grid-3">${featured.map((a) => articleCard(a, { desc: true })).join('')}</div>
        </div>
      </section>` : ''}

      ${catSections}

      <section class="about-infolf">
        <div class="container">
          <div class="about-grid">
            <div>
              <div class="category-kicker" style="color:#83C441">About INFOLD</div>
              <h2 class="about-title">${esc(t('home.aboutTitle'))}<br><span>${esc(t('home.aboutLead'))}</span></h2>
            </div>
            <div class="about-body">
              <p>${esc(t('home.aboutBody1'))}</p>
              <p>${esc(t('home.aboutBody2'))}</p>
              <div class="about-points">
                <div class="about-point"><b>01</b><span>${esc(t('home.aboutPoint1Title'))}<br>${esc(t('home.aboutPoint1'))}</span></div>
                <div class="about-point"><b>02</b><span>${esc(t('home.aboutPoint2Title'))}<br>${esc(t('home.aboutPoint2'))}</span></div>
                <div class="about-point"><b>03</b><span>${esc(t('home.aboutPoint3Title'))}<br>${esc(t('home.aboutPoint3'))}</span></div>
              </div>
              <div style="margin-top:28px"><a class="btn btn-primary" data-nav="/articles">${esc(t('home.aboutCta'))} →</a></div>
            </div>
          </div>
        </div>
      </section>
    </div>`;
  } catch (err) {
    app.innerHTML = '<div class="container" style="padding-top:40px">' + errorBox(err) + '</div>';
  }
}
function chipRow() {
  if (!state.categories.length) return '';
  return `<div class="chip-row">${state.categories.map((c) => '<a class="chip" data-nav="/category/' + esc(c.slug) + '"><span>' + esc(categoryName(c.slug)) + '</span><span class="cnt">' + c.article_count + '</span></a>').join('')}</div>`;
}

async function renderArticleList(app, query, category) {
  state.articleList = { category, page: 1, loading: false, total: 0, end: false };
  await loadCategories();
  const title = category ? categoryName(category) : t('articles.title');
  setDocMeta(category ? title + ' | INFOLD' : t('meta.homeTitle'), t('meta.homeDesc'), '', category ? '/category/' + encodeURIComponent(category) : '/articles');
  app.innerHTML = `
  <div class="container page page-enter">
    <header class="page-head">
      <h1 class="page-title">${esc(title)}</h1>
      <p class="page-sub">${esc(category ? t('meta.homeDesc') : t('articles.searchHint'))}</p>
      <div class="filter-pills">
        <button class="filter-pill ${!category ? 'active' : ''}" data-nav="/articles">${esc(t('articles.filterAll'))}</button>
        ${state.categories.map((c) => '<button class="filter-pill ' + (category === c.slug ? 'active' : '') + '" data-nav="/category/' + esc(c.slug) + '">' + esc(categoryName(c.slug)) + '</button>').join('')}
      </div>
    </header>
    <div id="list-grid"><div class="grid auto-grid">${skeletonCards(6)}</div></div>
    <div class="load-more-wrap" id="load-more-wrap"></div>
  </div>`;
  await loadMoreArticles();
}
async function loadMoreArticles() {
  const st = state.articleList;
  if (!st || st.loading || st.end) return;
  st.loading = true;
  const grid = $('#list-grid');
  const wrap = $('#load-more-wrap');
  const params = new URLSearchParams({ page: st.page, limit: 9 });
  if (st.category) params.set('category', st.category);
  try {
    const res = await api.get('/api/articles?' + params.toString());
    const articles = res.articles || [];
    st.total = res.total || 0;
    if (st.page === 1) {
      if (!articles.length) { grid.innerHTML = emptyBox(); wrap.innerHTML = ''; st.end = true; return; }
      grid.innerHTML = '<div class="grid auto-grid">' + articles.map((a) => articleCard(a)).join('') + '</div>';
    } else {
      grid.insertAdjacentHTML('beforeend', '<div class="grid auto-grid" style="margin-top:22px">' + articles.map((a) => articleCard(a)).join('') + '</div>');
    }
    st.page += 1;
    const loaded = (st.page - 1) * 9;
    st.end = loaded >= st.total;
    wrap.innerHTML = st.end
      ? '<span class="hint">' + esc(t('common.endOfList')) + '</span>'
      : '<button class="btn btn-ghost" data-action="load-more">' + esc(t('common.loadMore')) + '</button>';
  } catch (err) {
    if (st.page === 1) grid.innerHTML = errorBox(err);
    wrap.innerHTML = '';
  } finally {
    st.loading = false;
  }
}

async function renderArticleDetail(app, id) {
  app.innerHTML = '<div class="container" style="padding-top:30px">' + skeletonCards(3) + '</div>';
  await loadCategories();
  try {
    const res = await api.get('/api/articles/' + id);
    const a = res.article;
    setDocMeta(a.title + ' | INFOLD', a.description || '', a.thumbnail, '/article/' + a.id);
    const img = thumbSrc(a.thumbnail);
    app.innerHTML = `
    <div class="container article-page page-enter">
      <article>
        <div class="article-hero">${img ? '<img src="' + esc(img) + '" alt="' + esc(a.title) + '" onerror="this.classList.add(\'img-fail\')">' : ''}</div>
        <header class="article-head">
          <a class="back-link" data-nav="/articles">← ${esc(t('article.backToList'))}</a>
          <div class="badges">
            <span class="badge badge-${esc(a.category || 'other')}">${esc(categoryName(a.category))}</span>
            ${a.featured ? '<span class="badge badge-primary">★ ' + esc(t('article.featured')) + '</span>' : ''}
            ${a.is_automated ? '<span class="badge badge-neutral">⚡ ' + esc(automatedLabel(a)) + '</span>' : ''}
          </div>
          <h1>${esc(a.title)}</h1>
          <div class="meta">
            <span>${esc(t('article.published'))}: <strong>${esc(fmtDate(a.published_at || a.created_at))}</strong></span>
            ${a.source_name ? '<span class="sep"></span><span>' + esc(t('article.source')) + ': <strong>' + esc(a.source_name) + '</strong></span>' : ''}
            <span class="sep"></span><span>${esc(t('article.readTime', { n: readingMinutes(a.content) }))}</span>
          </div>
        </header>
        <div class="article-body">
          <div class="article-main">
            <div class="prose">${renderContent(a.content)}</div>
        ${a.source_url || a.source_name ? `
        <div class="source-box">
          <span class="src-label">${esc(t('article.source'))}</span>
          <span class="src-name">${esc(a.source_name || '')}</span>
          ${safeUrl(a.source_url) ? '<a class="src-link btn btn-ghost btn-sm" href="' + esc(safeUrl(a.source_url)) + '" target="_blank" rel="noopener noreferrer">' + esc(t('article.readOriginal')) + ' ↗</a>' : ''}
        </div>` : ''}
          </div>
          <aside class="article-rail" aria-label="Article info">
            <div class="spec">
              <div class="spec-row"><span class="spec-k">Category</span><span class="spec-v">${esc(categoryName(a.category))}</span></div>
              <div class="spec-row"><span class="spec-k">Published</span><span class="spec-v">${esc(fmtDate(a.published_at || a.created_at))}</span></div>
              <div class="spec-row"><span class="spec-k">Read</span><span class="spec-v">${readingMinutes(a.content)} min</span></div>
            </div>
          </aside>
        </div>
        <div class="points-note">
          <strong>INFOLD POINT</strong>
          <span class="pn-text">${esc(t('article.pointsNote'))}</span>
          <a class="btn btn-ghost btn-sm" data-nav="${state.reader ? '/points' : '/account'}">${esc(t(state.reader ? 'points.title' : 'account.signIn'))}</a>
        </div>
      </article>
      ${res.related && res.related.length ? `
      <section class="related">
        <div class="section-head">
          <h2 class="section-title">${esc(t('article.related'))}</h2>
        </div>
        <div class="grid grid-3">${res.related.map((r) => articleCard(r)).join('')}</div>
      </section>` : ''}
    </div>`;
    hydrateLinkCards(app);
    injectMeax(app);
    startReadingTracking(a.id);
    maybeTranslateArticle(app, a);
  } catch (err) {
    if (err.status === 404) renderNotFound(app);
    else app.innerHTML = '<div class="container" style="padding-top:40px">' + errorBox(err) + '</div>';
  }
}

/* Auto-translate the article body when the UI language is English. */
async function maybeTranslateArticle(app, a) {
  if (state.lang !== 'en' || !a || !a.content) return;
  const key = 'infold_tr_' + a.id + '_en';
  const cached = sessionStorage.getItem(key);
  let translated = cached;
  if (!translated) {
    const prose = $('.prose', app);
    if (!prose) return;
    const original = prose.innerHTML;
    prose.innerHTML = '<p style="opacity:.6">Translating…</p>';
    try {
      const res = await api.post('/api/translate', { text: a.content, target: 'en' });
      translated = res && res.translated ? res.translated : null;
      if (translated) sessionStorage.setItem(key, translated);
    } catch (_) {
      translated = null;
    }
    if (!translated) { prose.innerHTML = original; return; }
  }
  const prose = $('.prose', app);
  if (prose) prose.innerHTML = renderContent(translated);
  // Re-hydrate any OGP link cards created by the translated text.
  hydrateLinkCards(app);
  injectMeax(app);
  // Keep the original Japanese reachable via a small toggle (per article view).
  const head = $('.article-head', app);
  if (head && !head.querySelector('.tr-toggle')) {
    const btn = document.createElement('button');
    btn.className = 'btn btn-ghost btn-sm tr-toggle';
    btn.style.marginTop = '14px';
    btn.textContent = '日本語の原文を表示';
    btn.onclick = () => {
      const p = $('.prose', app);
      if (p) p.innerHTML = renderContent(a.content);
      injectMeax(p);
      btn.remove();
    };
    head.appendChild(btn);
  }
}

async function renderSearch(app, query) {
  const q = query.get('q') || '';
  setDocMeta(t('search.title') + ' | INFOLD', t('search.placeholder'), '', '/search');
  app.innerHTML = `
  <div class="container page search-page page-enter">
    <header class="page-head">
      <h1 class="page-title">${esc(t('search.title'))}</h1>
      <form class="search-form" id="search-form">
        <input class="search-input" type="search" id="search-input" value="${esc(q)}" placeholder="${esc(t('search.placeholder'))}" autofocus>
        <button class="btn btn-primary" type="submit">${esc(t('search.submit'))}</button>
      </form>
    </header>
    <div id="search-results"></div>
  </div>`;
  const doSearch = debounce(async (kw) => {
    const box = $('#search-results');
    if (!kw) { box.innerHTML = ''; return; }
    box.innerHTML = '<div class="grid auto-grid">' + skeletonCards(3) + '</div>';
    try {
      const res = await api.get('/api/search?q=' + encodeURIComponent(kw));
      const articles = res.articles || [];
      if (!articles.length) {
        box.innerHTML = stateBox('🔍', t('search.noResults'), '');
        return;
      }
      box.innerHTML = '<p class="result-count">' + esc(t('search.resultsCount', { n: articles.length })) + '</p><div class="grid auto-grid">' + articles.map((a) => articleCard(a)).join('') + '</div>';
    } catch (err) {
      box.innerHTML = errorBox(err);
    }
  }, 350);
  $('#search-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const kw = $('#search-input').value.trim();
    history.replaceState ? history.replaceState({}, '', '/search?q=' + encodeURIComponent(kw)) : null;
    doSearch(kw);
  });
  $('#search-input').addEventListener('input', (e) => {
    const kw = e.target.value.trim();
    history.replaceState ? history.replaceState({}, '', '/search?q=' + encodeURIComponent(kw)) : null;
    doSearch(kw);
  });
  if (q) doSearch(q);
}

function renderNotFound(app) {
  setDocMeta(t('notfound.title') + ' | INFOLD', t('notfound.desc'), '', '');
  app.innerHTML = `<div class="container" style="padding-top:60px">${stateBox('🧭', t('notfound.title'), t('notfound.desc'))}
    <div style="text-align:center;margin-top:10px"><a class="btn btn-primary" data-nav="/">${esc(t('notfound.home'))}</a></div></div>`;
}

/* ---------------- notifications ----------------
   Web 版に存在する範囲だけを正直に表示する:
   - ブラウザ通知権限の取得と端末内通知（Notification API）
   - 新着記事（通知の対象になる最新記事）
   - この端末で表示した通知の履歴（localStorage）
   サーバー主導のプッシュ配信は既存の Android アプリ（FCM）が担う。*/
const NOTIFY_LOG_KEY = 'infold_notify_log';
function notifySupported() { return typeof Notification !== 'undefined'; }
function notifyPermission() {
  if (!notifySupported()) return 'unsupported';
  return Notification.permission;
}
function notifyPermissionLabel(perm) {
  if (perm === 'granted') return t('notifications.granted');
  if (perm === 'denied') return t('notifications.denied');
  if (perm === 'unsupported') return t('notifications.unsupported');
  return t('notifications.default');
}
function readNotifyLog() {
  try {
    const raw = localStorage.getItem(NOTIFY_LOG_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr.slice(0, 20) : [];
  } catch (_) { return []; }
}
function writeNotifyLog(entry) {
  try {
    const arr = readNotifyLog();
    arr.unshift(entry);
    localStorage.setItem(NOTIFY_LOG_KEY, JSON.stringify(arr.slice(0, 20)));
  } catch (_) { /* storage unavailable: skip silently */ }
}
function showLocalNotification(title, body, url) {
  if (notifyPermission() !== 'granted') return false;
  try {
    const n = new Notification(title, { body: body || '', icon: '/icons/icon-192.png', tag: 'infold-' + Date.now() });
    n.onclick = () => { try { window.focus(); } catch (_) {} if (url) navigate(url); n.close(); };
    writeNotifyLog({ title: title, body: body || '', url: url || '/', at: new Date().toISOString() });
    return true;
  } catch (_) { return false; }
}
function noticeListItems(rows, withSource) {
  return rows.map((a) => {
    const url = a.url || ('/article/' + a.id);
    const when = fmtDate(a.at || a.published_at || a.created_at, true);
    const src = withSource && a.source_name ? ' · ' + a.source_name : '';
    return '<li><a data-nav="' + esc(url) + '">' + esc(a.title || '') + '</a><time>' + esc(when + src) + '</time></li>';
  }).join('');
}

async function renderNotifications(app) {
  setDocMeta(t('notifications.title') + ' | INFOLD', t('notifications.desc'), '', '/notifications');
  app.innerHTML = '<div class="container"><div class="notice-page">' + skeletonCards(2) + '</div></div>';
  let latest = [];
  try {
    const res = await api.get('/api/articles?limit=6');
    latest = res.articles || [];
  } catch (_) { latest = []; }

  const perm = notifyPermission();
  const permLabel = notifyPermissionLabel(perm);
  const swOn = 'serviceWorker' in navigator;
  const log = readNotifyLog();

  let actionHtml = '';
  if (perm === 'default') {
    actionHtml = '<div class="ai-config-actions"><button class="btn btn-primary btn-sm" id="notif-enable">' + esc(t('notifications.enable')) + '</button></div>';
  } else if (perm === 'granted') {
    actionHtml = '<div class="ai-config-actions"><button class="btn btn-ghost btn-sm" id="notif-test">' + esc(t('notifications.test')) + '</button></div>';
  } else {
    actionHtml = '<p class="ai-note" style="margin-top:12px">' + esc(t(perm === 'denied' ? 'notifications.blockedHint' : 'notifications.unsupportedHint')) + '</p>';
  }

  const newHtml = latest.length
    ? '<ul class="notice-list">' + noticeListItems(latest, true) + '</ul>'
    : '<p class="ai-note">' + esc(t('notifications.noHistory')) + '</p>';
  const logHtml = log.length
    ? '<ul class="notice-list">' + noticeListItems(log, false) + '</ul>'
    : '<p class="ai-note">' + esc(t('notifications.noHistory')) + '</p>';

  app.innerHTML = [
    '<div class="container"><div class="notice-page page-enter">',
      '<header class="page-head page-head-split">',
        '<div class="page-head-main">',
          '<div class="category-kicker">Notifications</div>',
          '<h1>' + esc(t('notifications.title')) + '</h1>',
          '<p class="page-sub">' + esc(t('notifications.desc')) + '</p>',
        '</div>',
      '</header>',
      '<div class="notice-grid">',
        '<section class="panel">',
          '<div class="panel-head"><h2>' + esc(t('notifications.browser')) + '</h2></div>',
          '<p class="ai-note">' + esc(t('notifications.browserDesc')) + '</p>',
          '<div class="notice-state ' + (perm === 'granted' ? 'on' : '') + '"><span class="dot"></span>' + esc(t('notifications.permission')) + ': <b>' + esc(permLabel) + '</b></div>',
          actionHtml,
        '</section>',
        '<section class="panel">',
          '<div class="panel-head"><h2>' + esc(t('notifications.statusTitle')) + '</h2></div>',
          '<div class="notice-state ' + (swOn ? 'on' : '') + '"><span class="dot"></span>Service Worker: <b>' + (swOn ? 'ON' : 'OFF') + '</b></div>',
          '<div class="notice-state ' + (perm === 'granted' ? 'on' : '') + '"><span class="dot"></span>Notification API: <b>' + esc(permLabel) + '</b></div>',
          '<div class="panel-head panel-head-sub"><h2>' + esc(t('notifications.android')) + '</h2></div>',
          '<p class="ai-note">' + esc(t('notifications.androidDesc')) + '</p>',
          '<p class="ai-note">' + esc(t('notifications.webPushNote')) + '</p>',
        '</section>',
      '</div>',
      '<section class="panel notice-panel">',
        '<div class="panel-head"><h2>' + esc(t('notifications.newArticles')) + '</h2></div>',
        newHtml,
      '</section>',
      '<section class="panel notice-panel">',
        '<div class="panel-head"><h2>' + esc(t('notifications.history')) + '</h2></div>',
        logHtml,
      '</section>',
    '</div></div>',
  ].join('');

  const enableBtn = $('#notif-enable', app);
  if (enableBtn) {
    enableBtn.onclick = async () => {
      enableBtn.disabled = true;
      try {
        const result = await Notification.requestPermission();
        if (result === 'granted') {
          showLocalNotification('INFOLD', t('notifications.enabledToast'), '/notifications');
          toast(t('notifications.enabledToast'), 'success');
        }
      } catch (_) { toast(t('toast.error'), 'error'); }
      renderNotifications(app);
    };
  }
  const testBtn = $('#notif-test', app);
  if (testBtn) {
    testBtn.onclick = () => {
      const top = latest[0];
      const ok = showLocalNotification('INFOLD', top ? top.title : t('notifications.desc'), top ? '/article/' + top.id : '/');
      if (ok) renderNotifications(app);
      else toast(t('toast.error'), 'error');
    };
  }
}

/* ---------------- points / reader account (points feature) ---------------- */
let adFreeTimer = null;
function setAdFree(active) {
  state.adFree = !!active;
  if (active) document.documentElement.setAttribute('data-adfree', '1');
  else document.documentElement.removeAttribute('data-adfree');
}
async function refreshAdFree() {
  if (!state.reader) { setAdFree(false); return; }
  try {
    const res = await api.get('/api/points/ad-free');
    setAdFree(!!(res && res.active));
    if (res && res.active && res.expiresAt) scheduleAdFreeRefresh(res.expiresAt);
  } catch (_) { setAdFree(false); }
}
function scheduleAdFreeRefresh(expiresAt) {
  clearTimeout(adFreeTimer);
  const wait = new Date(expiresAt).getTime() - Date.now() + 1000;
  adFreeTimer = setTimeout(() => { refreshAdFree(); }, Math.max(0, Math.min(wait, 2147483647)));
}
async function refreshReaderState() {
  try {
    const res = await api.get('/api/auth/me');
    state.reader = res.user || null;
  } catch (_) {
    state.reader = null;
  }
  await refreshAdFree();
  renderHeader(); renderFooter();
}
function fmtRemaining(seconds) {
  const s = Math.max(0, Math.floor(seconds || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return t('points.remainingFmt', { h, m });
}
const PTS_DUR_KEYS = { '6h': 'points.dur6h', '24h': 'points.dur24h', '7d': 'points.dur7d' };
const PTS_HIST_ADFREE = { 10: 'points.historyAdFree6h', 30: 'points.historyAdFree24h', 70: 'points.historyAdFree7d' };

async function renderAccountDashboard(app) {
  let summary = null;
  try { summary = await api.get('/api/points'); } catch (_) { summary = null; }
  const points = summary ? Number(summary.points) || 0 : 0;
  const adFree = (summary && summary.adFree) || { active: false };
  const r = state.reader || {};
  const adFreeLine = adFree.active
    ? t('points.statusOn') + ' · ' + t('points.remaining') + fmtRemaining(adFree.remainingSeconds)
    : t('points.statusOff');
  const themeBtn = (mode, label) =>
    '<button class="btn btn-sm ' + (state.theme === mode ? 'btn-primary' : 'btn-ghost') + '" data-action="account-theme" data-theme="' + mode + '">' + esc(label) + '</button>';
  const langBtn = (code, label) =>
    '<button class="btn btn-sm ' + (state.lang === code ? 'btn-primary' : 'btn-ghost') + '" data-action="set-lang-' + code + '">' + esc(label) + '</button>';

  app.innerHTML = [
    '<div class="container page-enter"><div class="pts-wrap">',
      '<div class="pts-hero">',
        '<div>',
          '<div class="pts-balance-label">' + esc(t('account.profile')) + '</div>',
          '<div class="pts-balance" style="font-size:clamp(24px,4vw,36px)">' + esc(r.name || r.email || 'INFOLD') + '</div>',
          '<div class="pts-remaining">' + esc(r.email || '') + '</div>',
        '</div>',
        '<div class="pts-status">',
          '<div><span>' + esc(t('account.loginState')) + '</span> <span class="pts-chip on">● ' + esc(t('account.signedIn')) + '</span></div>',
          '<a class="btn btn-ghost btn-sm" data-nav="/points">' + esc(t('points.title')) + ' →</a>',
          '<button class="btn btn-ghost btn-sm" data-action="reader-logout">' + esc(t('account.logout')) + '</button>',
        '</div>',
      '</div>',
      '<div class="pts-card">',
        '<h2>💰 ' + esc(t('points.title')) + '</h2>',
        '<p><strong style="color:var(--primary);font-size:26px">' + points.toLocaleString() + '</strong> POINT</p>',
        '<p>' + esc(t('account.adFreeState')) + ': <b>' + esc(adFreeLine) + '</b></p>',
        '<div class="ai-config-actions"><a class="btn btn-primary btn-sm" data-nav="/points">' + esc(t('account.pointsCta')) + '</a></div>',
      '</div>',
      '<div class="pts-card">',
        '<h2>⚙ ' + esc(t('account.settings')) + '</h2>',
        '<div class="info-list">',
          '<div class="info-item"><div class="k">' + esc(t('common.theme')) + '</div><div class="v">' + themeBtn('light', '☀️ ' + t('account.themeLight')) + themeBtn('dark', '🌙 ' + t('account.themeDark')) + '</div></div>',
          '<div class="info-item"><div class="k">' + esc(t('common.language')) + '</div><div class="v">' + langBtn('ja', '日本語') + langBtn('en', 'English') + '</div></div>',
          '<div class="info-item"><div class="k">' + esc(t('notifications.title')) + '</div><div class="v"><a class="btn btn-ghost btn-sm" data-nav="/notifications">' + esc(t('account.notifySettings')) + '</a></div></div>',
        '</div>',
      '</div>',
    '</div></div>',
  ].join('');
}

async function renderAccount(app) {
  setDocMeta(t('account.title') + ' | INFOLD', '', '', '/account');
  if (!state.reader) await refreshReaderState();
  if (state.reader) { await renderAccountDashboard(app); return; }
  let tab = 'login';
  const draw = () => {
    app.innerHTML = `
    <div class="login-wrap page-enter">
      <div class="login-card">
        <div class="login-logo">${logoMark(40)}<span class="brand-name">INFOLD</span></div>
        <h1>${esc(t('account.title'))}</h1>
        <p class="login-sub">${tab === 'login' ? esc(t('account.loginDesc')) : esc(t('account.registerDesc'))}</p>
        <div class="acc-tabs">
          <button class="${tab === 'login' ? 'active' : ''}" data-acc-tab="login">${esc(t('account.loginTab'))}</button>
          <button class="${tab === 'register' ? 'active' : ''}" data-acc-tab="register">${esc(t('account.registerTab'))}</button>
        </div>
        <div class="form-error" id="acc-error"></div>
        <form id="acc-form" class="form-card" novalidate>
          ${tab === 'register' ? `<label class="field">${esc(t('account.name'))}
            <input class="input" type="text" name="name" autocomplete="name" maxlength="50"></label>` : ''}
          <label class="field">${esc(t('account.email'))}
            <input class="input" type="email" name="email" autocomplete="email" required></label>
          <label class="field">${esc(t('account.password'))}
            <input class="input" type="password" name="password" autocomplete="${tab === 'login' ? 'current-password' : 'new-password'}" required></label>
          <button class="btn btn-primary btn-block" type="submit" id="acc-btn">${esc(tab === 'login' ? t('account.signIn') : t('account.register'))}</button>
        </form>
        <div class="form-footer"><a data-nav="/">← ${esc(t('admin.viewSite'))}</a></div>
      </div>
    </div>`;
    $$('[data-acc-tab]', app).forEach((b) => {
      b.onclick = () => { tab = b.dataset.accTab; draw(); };
    });
    $('#acc-form', app).addEventListener('submit', async (e) => {
      e.preventDefault();
      const errEl = $('#acc-error');
      errEl.classList.remove('show');
      const email = $('input[name=email]', e.target).value.trim();
      const password = $('input[name=password]', e.target).value;
      const name = $('input[name=name]', e.target) ? $('input[name=name]', e.target).value.trim() : '';
      if (!email || !password) { errEl.textContent = t('toast.required'); errEl.classList.add('show'); return; }
      if (tab === 'register' && password.length < 8) { errEl.textContent = t('account.passwordShort'); errEl.classList.add('show'); return; }
      const btn = $('#acc-btn', e.target);
      btn.disabled = true; btn.classList.add('loading');
      btn.innerHTML = '<span class="spin"></span>' + esc(tab === 'login' ? t('account.signIn') : t('account.register'));
      try {
        const res = await api.post(tab === 'login' ? '/api/auth/login' : '/api/auth/register', { email, password, name });
        state.reader = res.user || null;
        toast(tab === 'login' ? t('toast.loggedInReader') : t('toast.registered'), 'success');
        await refreshAdFree();
        renderHeader(); renderFooter();
        navigate('/points');
      } catch (err) {
        btn.disabled = false; btn.classList.remove('loading');
        btn.innerHTML = esc(tab === 'login' ? t('account.signIn') : t('account.register'));
        if (err.isNetwork) errEl.textContent = t('toast.network');
        else if (err.status === 401) errEl.textContent = t('err.invalidCredentials');
        else if (err.status === 409) errEl.textContent = t('account.emailTaken');
        else if (err.data && err.data.error === 'password_too_short') errEl.textContent = t('account.passwordShort');
        else errEl.textContent = t('toast.error');
        errEl.classList.add('show');
      }
    });
  };
  draw();
}

async function renderPoints(app) {
  setDocMeta(t('points.title') + ' | INFOLD', t('points.about1'), '', '/points');
  if (!state.reader) await refreshReaderState();
  if (!state.reader) {
    app.innerHTML = `
    <div class="container page-enter">
      <div class="pts-wrap">
        <div class="pts-card pts-login">
          <div style="font-size:44px;line-height:1">💰</div>
          <h2 style="margin:14px 0 6px">${esc(t('points.title'))}</h2>
          <p>${esc(t('points.loginRequired'))}</p>
          <div><a class="btn btn-primary" data-nav="/account">${esc(t('points.loginCta'))}</a></div>
        </div>
      </div>
    </div>`;
    return;
  }
  try {
    const [sum, hist] = await Promise.all([
      api.get('/api/points'),
      api.get('/api/points/history?limit=50'),
    ]);
    const points = sum.points || 0;
    const adFree = sum.adFree || { active: false };
    const plans = sum.plans || [];
    app.innerHTML = `
    <div class="container page-enter">
      <div class="pts-wrap">
        <div class="pts-hero">
          <div>
            <div class="pts-balance-label">${esc(t('points.balanceLabel'))}</div>
            <div class="pts-balance">${Number(points).toLocaleString()}<small>POINT</small></div>
          </div>
          <div class="pts-status">
            <div>
              <span>${esc(t('points.statusLabel'))}</span>
              <span class="pts-chip ${adFree.active ? 'on' : 'off'}">${adFree.active ? '● ' + esc(t('points.statusOn')) : '○ ' + esc(t('points.statusOff'))}</span>
            </div>
            ${adFree.active ? '<div class="pts-remaining">' + esc(t('points.remaining')) + '<strong>' + esc(fmtRemaining(adFree.remainingSeconds)) + '</strong></div>' : ''}
            <button class="btn btn-ghost btn-sm" data-action="reader-logout">${esc(t('account.logout'))}</button>
          </div>
        </div>
        <div class="pts-card">
          <h2>💡 ${esc(t('points.aboutTitle'))}</h2>
          <p>${esc(t('points.about1'))}</p>
          <p>${esc(t('points.about2'))}</p>
          <p>${esc(t('points.about3'))}</p>
          <p>📖 ${esc(t('points.earnRule'))}</p>
        </div>
        <div class="pts-card">
          <h2>🚫 ${esc(t('points.adFreeTitle'))}</h2>
          <p>${esc(t('points.adFreeDesc'))}</p>
          <p>${esc(t('points.adFreeAuto'))}</p>
          <div class="pts-grid">
            ${plans.map((p) => `
              <div class="pts-plan">
                <div class="pp-name">${esc(t('points.adFreeTitle'))}</div>
                <div class="pp-points">${Number(p.points).toLocaleString()}<small> POINT</small></div>
                <div class="pp-dur">${esc(t('points.planDuration'))}: ${esc(t(PTS_DUR_KEYS[p.durationLabel] || 'points.dur6h'))}</div>
                <button class="btn btn-primary btn-block" data-use-plan="${p.points}">${esc(t('points.use'))}</button>
              </div>`).join('')}
          </div>
        </div>
        <div class="pts-card">
          <h2>📜 ${esc(t('points.historyTitle'))}</h2>
          ${hist.history && hist.history.length ? `
          <ul class="pts-history">
            ${hist.history.map((h) => {
              const amount = Number(h.amount) || 0;
              const reasonKey = h.type === 'ad_free' ? (PTS_HIST_ADFREE[Math.abs(amount)] || 'points.historyRead') : 'points.historyRead';
              return `<li>
                <span class="ph-amount ${amount > 0 ? 'pos' : 'neg'}">${amount > 0 ? '+' : ''}${amount.toLocaleString()} POINT</span>
                <span class="ph-reason">${esc(t(reasonKey))}</span>
                <span class="ph-date">${esc(fmtDate(h.created_at, true))}</span>
              </li>`;
            }).join('')}
          </ul>` : `<div class="pts-empty">${esc(t('points.historyEmpty'))}</div>`}
        </div>
      </div>
    </div>`;
    $$('[data-use-plan]', app).forEach((btn) => {
      btn.onclick = () => useAdFreePlan(Number(btn.dataset.usePlan), points);
    });
  } catch (err) {
    app.innerHTML = '<div class="container" style="padding-top:40px">' + errorBox(err) + '</div>';
  }
}

async function useAdFreePlan(planPoints, currentBalance) {
  const durKey = { 10: 'points.dur6h', 30: 'points.dur24h', 70: 'points.dur7d' }[planPoints];
  if (!durKey) return;
  const ok = await confirmDialog({
    title: t('points.confirmTitle', { duration: t(durKey) }),
    message: t('points.confirmPoints', { points: Number(planPoints).toLocaleString() }) + '\n' + t('points.confirmBalance', { points: Number(currentBalance).toLocaleString() }),
    confirmText: t('points.confirmOk'),
    danger: false,
  });
  if (!ok) return;
  try {
    const res = await api.post('/api/points/ad-free', { plan: planPoints });
    toast(t('points.used'), 'success');
    setAdFree(true);
    if (res.expiresAt) scheduleAdFreeRefresh(res.expiresAt);
    renderPoints($('#app'));
  } catch (err) {
    if (err.status === 409 || (err.data && err.data.error === 'insufficient_points')) toast(t('points.insufficient'), 'error');
    else toast(t('toast.error'), 'error');
  }
}

/* 記事読了 +1 POINT 通知（控えめな表示） */
let readNoticeTimer = null;
function showReadNotice(earned, nextAt) {
  let el = $('#read-notice');
  if (!el) { el = document.createElement('div'); el.id = 'read-notice'; el.className = 'read-notice'; document.body.appendChild(el); }
  let msg;
  if (earned) {
    msg = '<span>✓</span><span>' + esc(t('points.readToast')) + '</span><span class="rn-plus">+1 POINT</span>';
  } else if (nextAt) {
    const h = Math.max(1, Math.ceil((new Date(nextAt).getTime() - Date.now()) / 3600000));
    msg = '<span>🕒</span><span>' + esc(t('points.reclaimIn', { time: h })) + '</span>';
  } else {
    msg = '<span>🕒</span><span>' + esc(t('points.alreadyEarned')) + '</span>';
  }
  el.innerHTML = msg;
  el.classList.add('show');
  clearTimeout(readNoticeTimer);
  readNoticeTimer = setTimeout(() => el.classList.remove('show'), 4500);
}

/* 記事読了検知: 30秒経過 + 本文80%スクロール → サーバーに読了を報告 */
const reading = { articleId: null, startedAt: 0, submitted: false };
function startReadingTracking(id) {
  reading.articleId = id;
  reading.startedAt = Date.now();
  reading.submitted = false;
}
function checkReading() {
  if (!reading.articleId || reading.submitted || !state.reader) return;
  if (Date.now() - reading.startedAt < 30000) return;
  const prose = $('.prose');
  if (!prose || !document.body.contains(prose)) return;
  const rect = prose.getBoundingClientRect();
  const readPx = window.scrollY + window.innerHeight - rect.top;
  if (readPx / Math.max(1, rect.height) < 0.8) return;
  reading.submitted = true;
  api.post('/api/articles/' + reading.articleId + '/complete')
    .then((res) => {
      if (res && res.awarded) showReadNotice(true);
      else if (res && res.nextAvailableAt) showReadNotice(false, res.nextAvailableAt);
      else reading.submitted = false;
    })
    .catch(() => { reading.submitted = false; });
}
setInterval(checkReading, 1000);

/* ---------------- admin ---------------- */
async function requireAdmin() {
  try {
    const res = await api.get('/api/admin/me');
    state.me = res.user;
    return res.user;
  } catch (err) {
    state.me = null;
    if (err.status === 401) { navigate('/admin/login'); return null; }
    throw err;
  }
}
/* 管理画面のアイコン（絵文字をやめて線のアイコンに統一） */
const ADMIN_ICONS = {
  grid: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="3" y="3" width="7.5" height="7.5"/><rect x="13.5" y="3" width="7.5" height="7.5"/><rect x="3" y="13.5" width="7.5" height="7.5"/><rect x="13.5" y="13.5" width="7.5" height="7.5"/></svg>',
  file: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M5 4h14v16H5z"/><path d="M8.5 9h7M8.5 13h7M8.5 17h4"/></svg>',
  plus: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
  spark: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.9 4.6 4.6 1.9-4.6 1.9L12 16l-1.9-4.6L5.5 9.5l4.6-1.9z"/><path d="M18 15l.9 2.1 2.1.9-2.1.9L18 21l-.9-2.1-2.1-.9 2.1-.9z"/></svg>',
  tag: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M20.6 13.4l-7.2 7.2a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8z"/><circle cx="7.5" cy="7.5" r="1.5"/></svg>',
  sliders: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 8h10M18 8h2M4 16h4M12 16h8"/><circle cx="16" cy="8" r="2.5"/><circle cx="10" cy="16" r="2.5"/></svg>',
  home: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M3 12l9-8 9 8"/><path d="M5 10v10h14V10"/></svg>',
  logout: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="M16 17l5-5-5-5M21 12H9"/></svg>',
  news: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 5h13v14H4z"/><path d="M17 9h3v8a2 2 0 0 1-2 2h-1"/><path d="M7 9h7M7 13h7M7 17h4"/></svg>',
  check: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12.5l5 5L20 6.5"/></svg>',
  draft: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 20h4L20 8l-4-4L4 16z"/></svg>',
  star: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M12 4l2.5 5.2 5.5.8-4 3.9 1 5.6-5-2.7-5 2.7 1-5.6-4-3.9 5.5-.8z"/></svg>',
  refresh: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M20 11a8 8 0 1 0-2.6 6"/><path d="M20 5v6h-6"/></svg>',
  play: '<svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5l11 7-11 7z"/></svg>',
};

/** 管理画面共通のページ見出し（kicker + タイトル + 説明 + 右側アクション） */
function adminHead(opts) {
  const o = opts || {};
  return '<header class="admin-head">' +
    '<div class="admin-head-main">' +
      (o.kicker ? '<div class="category-kicker">' + esc(o.kicker) + '</div>' : '') +
      '<h1>' + esc(o.title || '') + '</h1>' +
      (o.sub ? '<p class="page-sub">' + esc(o.sub) + '</p>' : '') +
    '</div>' +
    (o.actions ? '<div class="admin-head-actions">' + o.actions + '</div>' : '') +
  '</header>';
}

function adminSidebar(active) {
  const items = [
    ['/admin', 'admin.dashboard', ADMIN_ICONS.grid],
    ['/admin/articles', 'admin.articles', ADMIN_ICONS.file],
    ['/admin/articles/new', 'admin.newArticle', ADMIN_ICONS.plus],
    ['/admin/ai', 'admin.ai', ADMIN_ICONS.spark],
    ['/admin/categories', 'admin.categories', ADMIN_ICONS.tag],
    ['/admin/settings', 'admin.settings', ADMIN_ICONS.sliders],
  ];
  return `
  <aside class="admin-side">
    <div class="side-user">
      <span class="side-kicker">Admin Console</span>
      <b>${esc(state.me ? state.me.name : '')}</b>
      <span class="side-mail">${esc(state.me ? state.me.email : '')}</span>
    </div>
    <nav class="admin-nav">
      ${items.map(([path, key, icon]) => '<a class="admin-nav-item ' + (active === path ? 'active' : '') + '" data-nav="' + path + '">' + icon + '<span>' + esc(t(key)) + '</span></a>').join('')}
    </nav>
    <div class="admin-side-foot">
      <a class="admin-nav-item" data-nav="/">${ADMIN_ICONS.home}<span>${esc(t('admin.viewSite'))}</span></a>
      <button class="admin-nav-item" data-action="admin-logout">${ADMIN_ICONS.logout}<span>${esc(t('admin.logout'))}</span></button>
    </div>
  </aside>`;
}
function adminShell(active, contentHtml) {
  return '<div class="container admin-layout">' + adminSidebar(active) + '<div class="admin-content">' + contentHtml + '</div></div>';
}

async function renderAdmin(app, path) {
  if (path === '/admin/login') return renderAdminLogin(app);
  const user = await requireAdmin();
  if (!user) return;
  // カテゴリ名（slug ではなく表示名）で一覧を出すため先に読み込む
  await loadCategories().catch(() => {});
  renderHeader(); renderFooter(); // refresh admin link in chrome
  if (path === '/admin' || path === '/admin/') return renderAdminDashboard(app, user);
  if (path === '/admin/articles') return renderAdminArticles(app);
  if (path === '/admin/articles/new') return renderAdminArticleForm(app, null);
  const mEdit = path.match(/^\/admin\/articles\/(\d+)\/edit$/);
  if (mEdit) return renderAdminArticleForm(app, mEdit[1]);
  if (path === '/admin/categories') return renderAdminCategories(app);
  if (path === '/admin/ai') return renderAdminAI(app);
  if (path === '/admin/settings') return renderAdminSettings(app);
  renderNotFound(app);
}

function renderAdminLogin(app) {
  setDocMeta(t('admin.loginTitle') + ' | INFOLD', t('admin.loginSub'), '', '/admin/login');
  app.innerHTML = `
  <div class="login-wrap page-enter">
    <div class="login-card">
      <div class="category-kicker" style="color:var(--primary)">Admin Sign In</div>
      <div class="login-logo">${logoMark(40)}<span class="brand-name">INFOLD</span></div>
      <h1>${esc(t('admin.loginTitle'))}</h1>
      <p class="login-sub">${esc(t('admin.loginSub'))}</p>
      <div class="form-error" id="login-error"></div>
      <form id="login-form" class="form-card" novalidate>
        <label class="field">${esc(t('admin.email'))}
          <input class="input" type="email" name="email" autocomplete="username" required>
        </label>
        <label class="field">${esc(t('admin.password'))}
          <input class="input" type="password" name="password" autocomplete="current-password" required>
        </label>
        <button class="btn btn-primary btn-block" type="submit" id="login-btn">${esc(t('admin.signIn'))}</button>
      </form>
      <div class="form-footer"><a data-nav="/">← ${esc(t('admin.viewSite'))}</a></div>
    </div>
  </div>`;
  $('#login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = $('#login-error');
    errEl.classList.remove('show');
    const email = $('input[name=email]', e.target).value.trim();
    const password = $('input[name=password]', e.target).value;
    if (!email || !password) {
      errEl.textContent = t('toast.required'); errEl.classList.add('show'); return;
    }
    const btn = $('#login-btn');
    btn.disabled = true; btn.classList.add('loading'); btn.innerHTML = '<span class="spin"></span>' + esc(t('admin.signIn'));
    try {
      const res = await api.post('/api/admin/login', { email, password });
      state.me = res.user;
      renderHeader(); renderFooter();
      toast(t('toast.loggedIn'), 'success');
      navigate('/admin');
    } catch (err) {
      btn.disabled = false; btn.classList.remove('loading'); btn.innerHTML = esc(t('admin.signIn'));
      if (err.isNetwork) errEl.textContent = t('toast.network');
      else if (err.status === 401) errEl.textContent = t('err.invalidCredentials');
      else errEl.textContent = t('toast.error');
      errEl.classList.add('show');
    }
  });
}

async function renderAdminDashboard(app, user) {
  setDocMeta(t('admin.dashboard') + ' | INFOLD', '', '', '/admin');
  app.innerHTML = adminShell('/admin', [
    adminHead({
      kicker: 'ADMIN / OVERVIEW',
      title: t('admin.dashboard'),
      actions: '<span class="badge badge-ok">' + esc(t('admin.welcome')) + ', ' + esc(user.name || user.email) + '</span>',
    }),
    '<div class="stat-grid" id="stats-grid">',
      Array.from({ length: 4 }, () => '<div class="stat-card"><span class="stat-ic">' + ADMIN_ICONS.grid + '</span><div class="skeleton sk-line w40" style="height:30px"></div><div class="skeleton sk-line w80" style="height:12px;margin-top:8px"></div></div>').join(''),
    '</div>',
    '<div class="panel" id="auto-panel"><div class="panel-head"><h2>' + esc(t('admin.automationCard')) + '</h2></div><div id="auto-body"><div class="skeleton sk-line w90"></div><div class="skeleton sk-line w60" style="margin-top:10px"></div></div></div>',
    '<div class="panel" id="latest-panel"><div class="panel-head"><h2>' + esc(t('admin.latestArticles')) + '</h2></div><div id="latest-body"><div class="skeleton sk-line w90"></div></div></div>',
  ].join(''));
  try {
    const res = await api.get('/api/admin/stats');
    const s = res.stats;
    const statCard = (icon, num, label) => '<div class="stat-card"><span class="stat-ic">' + icon + '</span><div class="stat-num">' + num + '</div><div class="stat-label">' + esc(label) + '</div></div>';
    $('#stats-grid').innerHTML =
      statCard(ADMIN_ICONS.news, s.total, t('admin.total')) +
      statCard(ADMIN_ICONS.check, s.published, t('admin.published')) +
      statCard(ADMIN_ICONS.draft, s.drafts, t('admin.drafts')) +
      statCard(ADMIN_ICONS.star, s.featured, t('admin.featured'));
    const at = res.automation;
    const today = at.today;
    $('#auto-body').innerHTML =
      '<div class="info-list">' +
        '<div class="info-item"><div class="k">' + esc(t('admin.settings.todayStatus')) + '</div><div class="v">' + statusChip(today ? today.status : 'pending') + '<span class="small">' + esc(at.todayDate) + '</span></div></div>' +
        '<div class="info-item"><div class="k">' + esc(t('admin.settings.time')) + '</div><div class="v">' + esc(at.settings.time + ' (' + at.settings.timezone + ')') + '</div></div>' +
        (today && today.attempt_count ? '<div class="info-item"><div class="k">' + esc(t('admin.settings.attemptCount')) + '</div><div class="v">' + today.attempt_count + '</div></div>' : '') +
        (today && today.error ? '<div class="info-item"><div class="k">' + esc(t('admin.settings.error')) + '</div><div class="v" style="color:var(--danger)">' + esc(today.error) + '</div></div>' : '') +
      '</div>' +
      '<div class="panel-actions"><a class="btn btn-ghost btn-sm" data-nav="/admin/settings">' + esc(t('admin.settings.title')) + ' →</a></div>';
    const latest = res.latest || [];
    $('#latest-body').innerHTML = (latest.length
      ? '<div class="table-wrap"><table class="data-table"><thead><tr><th>' + esc(t('admin.articlesTable.title')) + '</th><th>' + esc(t('admin.articlesTable.category')) + '</th><th>' + esc(t('admin.articlesTable.status')) + '</th><th>' + esc(t('admin.articlesTable.updated')) + '</th><th></th></tr></thead><tbody>' +
        latest.map((a) => '<tr><td class="td-title">' + esc(a.title) + '</td><td>' + esc(categoryName(a.category)) + '</td><td>' + statusChip(a.status === 'published' ? 'published' : 'draft').replace('status-published', 'status-published').replace('status-draft', 'status-draft') + '</td><td style="white-space:nowrap">' + esc(fmtDate(a.updated_at || a.published_at, true)) + '</td><td><a class="btn btn-ghost btn-sm" data-nav="/admin/articles/' + a.id + '/edit">' + esc(t('common.edit')) + '</a></td></tr>').join('') +
        '</tbody></table></div>'
      : '<div style="padding:20px 0">' + esc(t('admin.articlesTable.empty')) + '</div>');
  } catch (err) {
    $('#stats-grid').innerHTML = '<div class="admin-error">' + errorBox(err) + '</div>';
    $('#auto-body').innerHTML = ''; $('#latest-body').innerHTML = '';
  }
}

async function renderAdminArticles(app) {
  setDocMeta(t('admin.articles') + ' | INFOLD', '', '', '/admin/articles');
  state.adminList = { status: 'all', q: '' };
  app.innerHTML = adminShell('/admin/articles', [
    adminHead({
      kicker: 'ADMIN / ARTICLES',
      title: t('admin.articles'),
      actions: '<a class="btn btn-primary" data-nav="/admin/articles/new">' + ADMIN_ICONS.plus + ' ' + esc(t('admin.newArticle')) + '</a>',
    }),
    '<div class="admin-toolbar">',
      '<div class="filter-pills" id="status-tabs">',
        '<button class="filter-pill active" data-action="status-tab" data-status="all">' + esc(t('articles.filterAll')) + '</button>',
        '<button class="filter-pill" data-action="status-tab" data-status="draft">' + esc(t('admin.status.draft')) + '</button>',
        '<button class="filter-pill" data-action="status-tab" data-status="published">' + esc(t('admin.status.published')) + '</button>',
      '</div>',
      '<input class="input admin-search" id="admin-search" placeholder="' + esc(t('admin.articlesTable.search')) + '">',
    '</div>',
    '<div id="admin-articles-list"><div class="skeleton sk-line w90"></div></div>',
  ].join(''));
  const search = $('#admin-search');
  search.addEventListener('input', debounce(() => { state.adminList.q = search.value.trim(); loadAdminArticles(); }, 350));
  await loadAdminArticles();
}
async function loadAdminArticles() {
  const st = state.adminList;
  const box = $('#admin-articles-list');
  if (!box) return;
  const params = new URLSearchParams();
  if (st.status !== 'all') params.set('status', st.status);
  if (st.q) params.set('q', st.q);
  try {
    const res = await api.get('/api/admin/articles?' + params.toString());
    const articles = res.articles || [];
    if (!articles.length) { box.innerHTML = stateBox('📭', t('admin.articlesTable.empty'), ''); return; }
    box.innerHTML = '<div class="table-wrap"><table class="data-table"><thead><tr>' +
      '<th></th><th>' + esc(t('admin.articlesTable.title')) + '</th><th>' + esc(t('admin.articlesTable.category')) + '</th><th>' + esc(t('admin.articlesTable.status')) + '</th><th>' + esc(t('admin.articlesTable.updated')) + '</th><th style="text-align:right">' + esc(t('admin.articlesTable.actions')) + '</th>' +
      '</tr></thead><tbody>' + articles.map((a) => `
      <tr>
        <td><div class="td-thumb">${thumbSrc(a.thumbnail) ? '<img loading="lazy" src="' + esc(thumbSrc(a.thumbnail)) + '" alt="" onerror="this.classList.add(\'img-fail\')">' : ''}</div></td>
        <td class="td-title">${a.featured ? '⭐ ' : ''}${esc(a.title)}</td>
        <td>${esc(categoryName(a.category))}</td>
        <td>${a.status === 'published' ? '<span class="status-chip status-published"><span class="sdot"></span>' + esc(t('admin.status.published')) + '</span>' : '<span class="status-chip status-draft"><span class="sdot"></span>' + esc(t('admin.status.draft')) + '</span>'}</td>
        <td style="white-space:nowrap">${esc(fmtDate(a.updated_at || a.published_at, true))}</td>
        <td><div class="row-actions">
          <a class="btn btn-ghost btn-sm" data-nav="/admin/articles/${a.id}/edit">${esc(t('common.edit'))}</a>
          <button class="btn btn-ghost btn-sm btn-quiet-danger" data-action="delete-article" data-id="${a.id}" data-title="${esc(a.title)}">${esc(t('common.delete'))}</button>
        </div></td>
      </tr>`).join('') + '</tbody></table></div>';
  } catch (err) {
    box.innerHTML = errorBox(err);
  }
}

async function renderAdminArticleForm(app, id) {
  const user = await requireAdmin();
  if (!user) return;
  const cats = await loadCategories();
  let article = null;
  if (id) {
    try {
      const res = await api.get('/api/admin/articles/' + id);
      article = res.article;
    } catch (err) {
      app.innerHTML = adminShell('/admin/articles', errorBox(err));
      return;
    }
  }
  setDocMeta((article ? t('admin.articleForm.editTitle') : t('admin.articleForm.newTitle')) + ' | INFOLD', '', '', '/admin/articles' + (article ? '/' + article.id + '/edit' : '/new'));
  const status = article ? article.status : 'draft';
  const featured = article ? !!article.featured : false;
  app.innerHTML = adminShell('/admin/articles', `
    ${adminHead({
      kicker: 'ADMIN / ARTICLES',
      title: article ? t('admin.articleForm.editTitle') : t('admin.articleForm.newTitle'),
      actions: '<a class="btn btn-ghost btn-sm" data-nav="/admin/articles">← ' + esc(t('common.back')) + '</a>',
    })}
    <form id="article-form" class="form-card" novalidate>
      <div class="form-grid">
        <div class="form-main">
          <label class="field">${esc(t('admin.articleForm.title'))} <span class="req">*</span>
            <input class="input" name="title" maxlength="200" required value="${esc(article ? article.title : '')}" placeholder="${esc(t('admin.articleForm.titlePh'))}">
          </label>
          <label class="field">${esc(t('admin.articleForm.summary'))}
            <textarea class="input" name="description" rows="3" maxlength="2000" placeholder="${esc(t('admin.articleForm.summaryPh'))}">${esc(article ? article.description : '')}</textarea>
          </label>
          <label class="field">${esc(t('admin.articleForm.content'))} <span class="req">*</span>
            <textarea class="input" name="content" rows="16" required style="min-height:340px">${esc(article ? article.content : '')}</textarea>
            <span class="hint">${esc(t('admin.articleForm.contentHint'))}</span>
          </label>
        </div>
        <div class="form-side">
          <label class="field">${esc(t('admin.articleForm.category'))}
            <select class="input" name="category">
              ${cats.map((c) => '<option value="' + esc(c.slug) + '" ' + ((article ? article.category : 'other') === c.slug ? 'selected' : '') + '>' + esc(categoryName(c.slug)) + '</option>').join('')}
            </select>
          </label>
          <div class="field">
            <span class="label-text">${esc(t('admin.articleForm.status'))}</span>
            <div class="radio-pills">
              <label><input type="radio" name="status" value="draft" ${status === 'draft' ? 'checked' : ''}><span>${esc(t('admin.articleForm.draft'))}</span></label>
              <label><input type="radio" name="status" value="published" ${status === 'published' ? 'checked' : ''}><span>${esc(t('admin.articleForm.publish'))}</span></label>
            </div>
          </div>
          <label class="field">${esc(t('admin.articleForm.publishedAt'))}
            <div class="dt-row">
              <input class="input" type="datetime-local" name="publishedAt" value="${esc(article && article.published_at ? toLocalInput(article.published_at) : '')}">
              <button class="btn btn-ghost btn-sm" type="button" data-action="set-now">${esc(t('admin.articleForm.now'))}</button>
            </div>
          </label>
          <label class="switch-row">
            <input type="checkbox" name="featured" ${featured ? 'checked' : ''}>
            <span class="switch-ui"></span>
            <span>${esc(t('admin.articleForm.featured'))}</span>
          </label>
          <div class="field">
            <span class="label-text">${esc(t('admin.articleForm.thumbnail'))}</span>
            <div class="thumb-box" id="thumb-box">${'<img src="' + esc(thumbSrc(article ? article.thumbnail : '')) + '" alt="" onerror="__infoldImgFail(this)">'}</div>
            <div class="drop-zone" id="drop-zone" tabindex="0" role="button" aria-label="${esc(t('admin.articleForm.thumbnail'))}">
              ${esc(t('admin.articleForm.dragDrop'))}
              <input type="file" id="thumb-file" accept="image/png,image/jpeg,image/webp,image/gif" hidden>
            </div>
            <input class="input" type="text" name="thumbnail" placeholder="${esc(t('admin.articleForm.imageUrlPh'))}" value="${esc(article ? article.thumbnail : '')}">
          </div>
          <details class="source-details">
            <summary>${esc(t('admin.articleForm.sourceInfo'))}</summary>
            <label class="field">${esc(t('admin.articleForm.sourceUrl'))}
              <input class="input" type="url" name="sourceUrl" value="${esc(article ? article.source_url : '')}">
            </label>
            <label class="field">${esc(t('admin.articleForm.sourceName'))}
              <input class="input" name="sourceName" value="${esc(article ? article.source_name : '')}">
            </label>
          </details>
          <div class="form-actions">
            <button class="btn btn-primary btn-block" type="submit" id="article-submit">${esc(article ? t('admin.articleForm.update') : t('admin.articleForm.create'))}</button>
          </div>
        </div>
      </div>
    </form>`);
  bindArticleForm(id, !!article);
}
function bindArticleForm(id, isEdit) {
  const form = $('#article-form');
  // upload
  const zone = $('#drop-zone');
  const fileInput = $('#thumb-file');
  const thumbInput = form.querySelector('input[name=thumbnail]');
  const thumbBox = $('#thumb-box');
  const setThumb = (url) => {
    thumbInput.value = url;
    thumbBox.innerHTML = '<img src="' + esc(thumbSrc(url)) + '" alt="" onerror="__infoldImgFail(this)">';
    thumbBox.classList.toggle('is-fallback', !url);
  };
  zone.addEventListener('click', () => fileInput.click());
  zone.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); } });
  zone.addEventListener('dragover', (e) => { e.preventDefault(); zone.classList.add('drag'); });
  zone.addEventListener('dragleave', () => zone.classList.remove('drag'));
  zone.addEventListener('drop', (e) => { e.preventDefault(); zone.classList.remove('drag'); if (e.dataTransfer.files.length) uploadThumb(e.dataTransfer.files[0]); });
  fileInput.addEventListener('change', () => { if (fileInput.files.length) uploadThumb(fileInput.files[0]); fileInput.value = ''; });
  thumbInput.addEventListener('input', () => {
    thumbBox.innerHTML = '<img src="' + esc(thumbSrc(thumbInput.value)) + '" alt="" onerror="__infoldImgFail(this)">';
    thumbBox.classList.toggle('is-fallback', !thumbInput.value);
  });
  async function uploadThumb(file) {
    if (!file.type.startsWith('image/')) { toast(t('toast.uploadFailed'), 'error'); return; }
    if (file.size > 5 * 1024 * 1024) { toast(t('toast.uploadFailed') + ' (5MB)', 'error'); return; }
    zone.textContent = t('admin.articleForm.uploading') + '…';
    try {
      const res = await api.upload(file);
      setThumb(res.url);
      toast(t('toast.uploaded'), 'success');
    } catch (err) {
      toast(t('toast.uploadFailed'), 'error');
    } finally {
      zone.textContent = t('admin.articleForm.dragDrop');
    }
  }
  // submit
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    const payload = {
      title: String(fd.get('title') || '').trim(),
      description: String(fd.get('description') || '').trim(),
      content: String(fd.get('content') || ''),
      category: String(fd.get('category') || 'other'),
      status: fd.get('status') === 'published' ? 'published' : 'draft',
      featured: fd.get('featured') === 'on',
      thumbnail: String(fd.get('thumbnail') || '').trim(),
      publishedAt: String(fd.get('publishedAt') || '') ? new Date(String(fd.get('publishedAt'))).toISOString() : null,
      sourceUrl: String(fd.get('sourceUrl') || '').trim() || null,
      sourceName: String(fd.get('sourceName') || '').trim() || null,
    };
    if (!payload.title) { toast(t('toast.required'), 'warn'); form.querySelector('input[name=title]').focus(); return; }
    const btn = $('#article-submit');
    btn.disabled = true; btn.classList.add('loading'); btn.innerHTML = '<span class="spin"></span>' + esc(isEdit ? t('admin.articleForm.update') : t('admin.articleForm.create'));
    try {
      if (isEdit) await api.put('/api/admin/articles/' + id, payload);
      else await api.post('/api/admin/articles', payload);
      toast(t('toast.saved'), 'success');
      navigate('/admin/articles');
    } catch (err) {
      btn.disabled = false; btn.classList.remove('loading');
      btn.innerHTML = esc(isEdit ? t('admin.articleForm.update') : t('admin.articleForm.create'));
      toast(err.isNetwork ? t('toast.network') : (err.data && err.data.error === 'title_required' ? t('err.titleRequired') : t('toast.error')), 'error');
    }
  });
}

async function renderAdminCategories(app) {
  const user = await requireAdmin();
  if (!user) return;
  setDocMeta(t('admin.categories') + ' | INFOLD', '', '', '/admin/categories');
  state.catAdmin = { editing: null, editingValues: {} };
  app.innerHTML = adminShell('/admin/categories', `
    ${adminHead({ kicker: 'ADMIN / TAXONOMY', title: t('admin.categories') })}
    <div class="panel">
      <div class="panel-head"><h2>${esc(t('admin.categories.add'))}</h2></div>
      <form id="cat-add-form" style="display:grid;grid-template-columns:1fr 1fr 1fr auto;gap:12px" class="cat-form-grid">
        <input class="input" name="name" placeholder="${esc(t('admin.categories.name'))}" required>
        <input class="input" name="nameEn" placeholder="${esc(t('admin.categories.nameEn'))}">
        <input class="input" name="slug" placeholder="${esc(t('admin.categories.slug'))}">
        <button class="btn btn-primary" type="submit">${esc(t('admin.categories.add'))}</button>
      </form>
    </div>
    <div class="panel" id="cat-list"><div class="skeleton sk-line w90"></div></div>
  `);
  const grid = $('.cat-form-grid');
  grid.querySelector('input[name=name]').addEventListener('input', (e) => {
    const slug = grid.querySelector('input[name=slug]');
    if (!slug.dataset.touched) {
      slug.value = e.target.value.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    }
  });
  $('#cat-add-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const payload = { name: String(fd.get('name') || '').trim(), nameEn: String(fd.get('nameEn') || '').trim(), slug: String(fd.get('slug') || '').trim() };
    if (!payload.name) return;
    try {
      await api.post('/api/admin/categories', payload);
      toast(t('toast.created'), 'success');
      e.target.reset();
      await refreshCategoriesForAdmin();
    } catch (err) {
      toast(err.status === 409 ? t('err.duplicateSlug') : t('toast.error'), 'error');
    }
  });
  await refreshCategoriesForAdmin();
}
async function refreshCategoriesForAdmin() {
  const list = $('#cat-list');
  try {
    const res = await api.get('/api/categories');
    state.categories = res.categories || [];
    state.categoriesLoaded = true;
    buildCategoryMenu(); renderFooter();
    const cats = state.categories;
    if (!cats.length) { list.innerHTML = stateBox('🏷️', t('admin.categories.empty'), ''); return; }
    list.innerHTML = '<div class="table-wrap"><table class="data-table"><thead><tr>' +
      '<th>' + esc(t('admin.categories.name')) + '</th><th>' + esc(t('admin.categories.nameEn')) + '</th><th>' + esc(t('admin.categories.slug')) + '</th><th>' + esc(t('admin.categories.articles')) + '</th><th style="text-align:right">' + esc(t('admin.articlesTable.actions')) + '</th></tr></thead><tbody>' +
      cats.map((c) => {
        if (state.catAdmin.editing === c.id) {
          return '<tr><td colspan="5"><form class="cat-edit-form" data-id="' + c.id + '" style="display:grid;grid-template-columns:1fr 1fr 1fr auto;gap:10px">' +
            '<input class="input" name="name" value="' + esc(state.catAdmin.editingValues.name || c.name) + '" required>' +
            '<input class="input" name="nameEn" value="' + esc(state.catAdmin.editingValues.nameEn || c.name_en) + '">' +
            '<input class="input" name="slug" value="' + esc(state.catAdmin.editingValues.slug || c.slug) + '">' +
            '<div style="display:flex;gap:8px"><button class="btn btn-primary btn-sm" type="submit">' + esc(t('admin.categories.save')) + '</button>' +
            '<button class="btn btn-ghost btn-sm" type="button" data-action="cat-edit-cancel">' + esc(t('common.cancel')) + '</button></div></form></td></tr>';
        }
        return '<tr><td>' + esc(c.name) + '</td><td>' + esc(c.name_en || '') + '</td><td><code>' + esc(c.slug) + '</code></td><td>' + c.article_count + '</td>' +
          '<td><div class="row-actions"><button class="btn btn-ghost btn-sm" data-action="cat-edit" data-id="' + c.id + '">' + esc(t('common.edit')) + '</button>' +
          '<button class="btn btn-ghost btn-sm btn-quiet-danger" data-action="cat-delete" data-id="' + c.id + '">' + esc(t('common.delete')) + '</button></div></td></tr>';
      }).join('') + '</tbody></table></div>';
    $$('.cat-edit-form').forEach((form) => {
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(form);
        const payload = { name: String(fd.get('name') || '').trim(), nameEn: String(fd.get('nameEn') || '').trim(), slug: String(fd.get('slug') || '').trim() };
        try {
          await api.put('/api/admin/categories/' + form.dataset.id, payload);
          toast(t('toast.saved'), 'success');
          state.catAdmin.editing = null;
          await refreshCategoriesForAdmin();
        } catch (err) { toast(t('toast.error'), 'error'); }
      });
    });
  } catch (err) {
    list.innerHTML = errorBox(err);
  }
}

/* ---------------- admin: AI article studio (OpenRouter) ----------------
   PART 9: ダッシュボード / モデル設定 / 記事生成ワークスペース / 編集導線 / 生成履歴。
   APIキーは Cloudflare Secrets にのみ存在し、この画面からは送信も表示もしない。*/
function aiStatusChip(status) {
  const map = {
    draft: ['draft', 'admin.status.draft'],
    published: ['published', 'admin.status.published'],
    failed: ['failed', 'admin.status.failed'],
    needs_review: ['retrying', 'admin.aiReview'],
  };
  const entry = map[status] || ['pending', 'admin.status.pending'];
  return '<span class="status-chip status-' + entry[0] + '"><span class="sdot"></span>' + esc(t(entry[1])) + '</span>';
}
function aiErrorText(err) {
  const code = (err && err.data && err.data.error) || '';
  const detail = (err && err.data && err.data.message) || '';
  if (err && err.isNetwork) return t('toast.network');
  if (code === 'rate_limited') return t('admin.aiRateLimited');
  if (code === 'daily_limit_reached') return t('admin.aiDailyReached');
  if (code === 'not_configured') return t('admin.aiNotConfiguredMsg');
  if (code === 'needs_review') return t('admin.aiNeedsReview');
  if (code === 'free_model_required' || code === 'not_free_model') return t('admin.aiFreeOnly');
  if (code === 'model_unavailable') return t('admin.aiTestFail') + (detail ? ' — ' + detail : '');
  return detail || t('toast.error');
}

async function renderAdminAI(app) {
  const user = await requireAdmin();
  if (!user) return;
  setDocMeta(t('admin.aiTitle') + ' | INFOLD', t('admin.aiDesc'), '', '/admin/ai');
  app.innerHTML = adminShell('/admin/ai', [
    adminHead({
      kicker: 'ADMIN / AI STUDIO',
      title: t('admin.aiTitle'),
      sub: t('admin.aiDesc'),
      actions: '<button class="btn btn-ghost btn-sm" id="ai-refresh-news">' + ADMIN_ICONS.refresh + ' ' + esc(t('admin.aiRefresh')) + '</button>',
    }),
    '<div class="ai-summary" id="ai-stats"></div>',
    '<div class="panel">',
      '<div class="panel-head"><h2>' + esc(t('admin.aiStatus')) + '</h2><span class="ai-note" id="ai-model-note" style="margin:0"></span></div>',
      '<div class="ai-form">',
        '<label class="field field-wide">' + esc(t('admin.aiApiKey')) + '<input class="input" id="ai-api-key" type="password" autocomplete="off" spellcheck="false" placeholder="' + esc(t('admin.aiApiKeyPlaceholder')) + '"></label>',
        '<label class="field">' + esc(t('admin.aiModel')) + '<input class="input" id="ai-model" spellcheck="false" placeholder="openrouter/free"><span class="hint">' + esc(t('admin.aiFreeOnly')) + '</span></label>',
        '<label class="field">' + esc(t('admin.aiDailyLimit')) + '<input class="input" id="ai-limit" type="number" min="1" max="100"></label>',
      '</div>',
      '<div class="ai-toggles">',
        '<label class="switch-row"><input type="checkbox" id="ai-enabled"><span class="switch-ui"></span><span>' + esc(t('admin.aiEnabled')) + '</span></label>',
        '<label class="switch-row"><input type="checkbox" id="ai-auto-generate"><span class="switch-ui"></span><span>' + esc(t('admin.aiAutoGenerate')) + '</span></label>',
        '<label class="switch-row"><input type="checkbox" id="ai-auto-publish"><span class="switch-ui"></span><span>' + esc(t('admin.aiAutoPublish')) + '</span></label>',
      '</div>',
      '<div class="ai-config-actions">',
        '<button class="btn btn-primary btn-sm" id="ai-save">' + esc(t('admin.aiSave')) + '</button>',
        '<button class="btn btn-ghost btn-sm" id="ai-test">' + esc(t('admin.aiTest')) + '</button>',
      '</div>',
      '<div class="ai-test-result" id="ai-test-result" style="display:none"></div>',
      '<p class="ai-note" id="ai-key-state"></p>',
      '<p class="ai-note">' + esc(t('admin.aiKeyNote')) + '</p>',
    '</div>',
    '<div class="panel">',
      '<h2>' + esc(t('admin.aiNews')) + '</h2>',
      '<div class="ai-workspace">',
        '<div class="ai-news-list" id="ai-news-list"><div class="ai-empty">' + esc(t('common.loading')) + '</div></div>',
        '<div class="ai-preview" id="ai-preview">' + esc(t('admin.aiSelect')) + '</div>',
      '</div>',
    '</div>',
    '<div class="panel">',
      '<h2>' + esc(t('admin.aiHistory')) + '</h2>',
      '<div class="ai-history" id="ai-history"><div class="ai-empty">' + esc(t('common.loading')) + '</div></div>',
    '</div>',
  ].join(''));

  let status = null;
  let items = [];
  let selectedId = 0;

  const drawStatus = () => {
    const s = status || {};
    const today = s.today || {};
    const arts = s.articles || {};
    const cards = [
      [t('admin.aiStatus'), s.configured ? t('admin.aiConfigured') : t('admin.aiNotConfigured')],
      [t('admin.aiModel'), s.model || '—'],
      [t('admin.aiToday'), String(today.today || 0)],
      [t('admin.aiSuccess'), String(today.success || 0)],
      [t('admin.aiFailed'), String(today.failed || 0)],
      [t('admin.aiReview'), String(today.review || 0)],
      [t('admin.aiDrafts'), String(arts.drafts || 0)],
      [t('admin.aiPublished'), String(arts.published || 0)],
    ];
    $('#ai-stats').innerHTML = cards.map((pair) =>
      '<div class="ai-sum"><span class="k">' + esc(pair[0]) + '</span><span class="v">' + esc(String(pair[1])) + '</span></div>'
    ).join('');
  };

  const fillForm = () => {
    const s = status || {};
    const modelEl = $('#ai-model');
    if (modelEl && document.activeElement !== modelEl) modelEl.value = s.model || '';
    $('#ai-limit').value = s.dailyLimit || 10;
    $('#ai-enabled').checked = !!s.enabled;
    $('#ai-auto-generate').checked = !!s.autoGenerate;
    $('#ai-auto-publish').checked = !!s.autoPublish;
    const note = $('#ai-model-note');
    if (note) note.textContent = s.modelSource === 'env' ? t('admin.aiModelSourceEnv') : t('admin.aiModelSourceSetting');
    const keyEl = $('#ai-api-key');
    if (keyEl) {
      keyEl.value = '';
      keyEl.placeholder = s.apiKeySource === 'setting'
        ? t('admin.aiApiKeySaved')
        : t('admin.aiApiKeyPlaceholder');
    }
    const keyState = $('#ai-key-state');
    if (keyState) {
      keyState.textContent = s.apiKeySource === 'env'
        ? t('admin.aiApiKeyStateEnv')
        : (s.apiKeySet ? t('admin.aiApiKeyStateSet') : t('admin.aiApiKeyStateNone'));
    }
    if (!s.configured) {
      const res = $('#ai-test-result');
      if (res) { res.style.display = ''; res.className = 'ai-test-result err'; res.textContent = t('admin.aiNotConfiguredMsg'); }
    }
  };

  const drawNews = () => {
    const box = $('#ai-news-list');
    if (!box) return;
    if (!items.length) { box.innerHTML = '<div class="ai-empty">' + esc(t('admin.aiNoNews')) + '</div>'; return; }
    box.innerHTML = items.map((n) => {
      const gen = n.generation_status || '';
      const meta = [esc(n.source_name || ''), esc(fmtDate(n.published_at || n.created_at, true))];
      if (gen) meta.push(aiStatusChip(gen));
      const actions = [];
      if (gen === 'draft' || gen === 'published') {
        if (n.article_id) actions.push('<a class="btn btn-ghost btn-sm" data-nav="/admin/articles/' + n.article_id + '/edit">' + esc(t('admin.aiEdit')) + '</a>');
        actions.push('<button class="btn btn-ghost btn-sm" data-ai-generate="' + n.id + '" data-force="1">' + esc(t('admin.aiRegenerate')) + '</button>');
      } else {
        actions.push('<button class="btn btn-primary btn-sm" data-ai-generate="' + n.id + '" data-force="0">' + esc(t('admin.aiGenerate')) + '</button>');
      }
      return '<div class="ai-news-item' + (selectedId === n.id ? ' is-selected' : '') + '" data-ai-select="' + n.id + '">' +
        '<div><h3>' + esc(n.title) + '</h3><div class="ai-news-meta">' + meta.map((m) => '<span>' + m + '</span>').join('') + '</div></div>' +
        '<div class="ai-news-actions">' + actions.join('') + '</div>' +
      '</div>';
    }).join('');
  };

  const drawPreview = (n) => {
    const box = $('#ai-preview');
    if (!box) return;
    if (!n) { box.innerHTML = esc(t('admin.aiSelect')); return; }
    const link = safeUrl(n.source_url);
    box.innerHTML = [
      '<div class="category-kicker">' + esc(n.source_name || 'INFOLD') + '</div>',
      '<h2>' + esc(n.title) + '</h2>',
      '<p class="lead">' + esc(n.description || '') + '</p>',
      '<div class="preview-body">',
        '<div class="ai-news-meta" style="margin-bottom:12px"><span>' + esc(fmtDate(n.published_at || n.created_at, true)) + '</span></div>',
        link ? '<a class="btn btn-ghost btn-sm" href="' + esc(link) + '" target="_blank" rel="noopener noreferrer">' + esc(t('admin.aiSource')) + ' ↗</a>' : '',
      '</div>',
    ].join('');
  };

  const drawHistory = (rows) => {
    const box = $('#ai-history');
    if (!box) return;
    if (!rows.length) { box.innerHTML = '<div class="ai-empty">' + esc(t('admin.aiNoHistory')) + '</div>'; return; }
    box.innerHTML = '<div class="table-wrap"><table class="data-table"><thead><tr>' +
      '<th>' + esc(t('admin.aiGeneratedAt')) + '</th>' +
      '<th>' + esc(t('admin.aiSource')) + '</th>' +
      '<th>' + esc(t('admin.aiModel')) + '</th>' +
      '<th>' + esc(t('admin.articlesTable.status')) + '</th>' +
      '<th>' + esc(t('admin.articlesTable.title')) + '</th>' +
      '<th style="text-align:right">' + esc(t('admin.articlesTable.actions')) + '</th>' +
      '</tr></thead><tbody>' + rows.map((g) => {
        const src = g.source_url ? '<a href="' + esc(safeUrl(g.source_url) || '#') + '" target="_blank" rel="noopener noreferrer" style="font-size:12.5px">' + esc(g.source_name || hostName(g.source_url)) + '</a>' : esc(g.source_name || '—');
        const label = g.title ? esc(g.title) : (g.error ? esc(g.error) : '—');
        return '<tr>' +
          '<td style="white-space:nowrap">' + esc(fmtDate(g.created_at, true)) + '</td>' +
          '<td style="max-width:240px">' + src + '</td>' +
          '<td style="font-size:11.5px">' + esc(g.model || '') + '</td>' +
          '<td>' + aiStatusChip(g.status) + '</td>' +
          '<td class="td-title">' + label + '</td>' +
          '<td><div class="row-actions">' + (g.article_id ? '<a class="btn btn-ghost btn-sm" data-nav="/admin/articles/' + g.article_id + '/edit">' + esc(t('admin.aiEdit')) + '</a>' : '') + '</div></td>' +
        '</tr>';
      }).join('') + '</tbody></table></div>';
  };

  const loadStatus = async () => {
    status = await api.get('/api/admin/ai/status');
    drawStatus();
    fillForm();
  };
  const loadNews = async (refresh) => {
    const res = await api.get('/api/admin/ai/news' + (refresh ? '?refresh=1' : ''));
    items = res.items || [];
    drawNews();
    return items;
  };
  const loadHistory = async () => {
    const res = await api.get('/api/admin/ai/generations');
    drawHistory(res.generations || []);
  };

  async function runGenerate(newsItemId, force, btn) {
    const publishEl = $('#ai-auto-publish');
    const autoPublish = !!(publishEl && publishEl.checked);
    if (force) {
      const ok = await confirmDialog({ title: t('admin.aiRegenerate'), message: t('admin.aiConfirmRegenerate'), confirmText: t('admin.aiRegenerate'), danger: false });
      if (!ok) return;
    }
    const original = btn ? btn.textContent : '';
    if (btn) { btn.disabled = true; btn.textContent = t('admin.aiGenerating'); }
    try {
      const res = await api.post('/api/admin/ai/generate', { newsItemId: newsItemId, force: force, autoPublish: autoPublish });
      toast(t('admin.aiGenerated') + (res && res.status === 'published' ? ' · ' + t('admin.aiPublished') : ''), 'success');
      if (res && res.editorialNotes) toast(t('admin.aiNeedsReview'), 'warn');
      await loadStatus();
      await loadNews();
      await loadHistory();
    } catch (err) {
      toast(aiErrorText(err), err && err.data && err.data.error === 'needs_review' ? 'warn' : 'error');
      loadStatus().catch(() => {});
      loadNews().catch(() => {});
      loadHistory().catch(() => {});
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = original; }
    }
  }

  $('#ai-save').onclick = async () => {
    const btn = $('#ai-save');
    btn.disabled = true;
    try {
      const keyEl = $('#ai-api-key');
      const apiKey = keyEl ? keyEl.value.trim() : '';
      const payload = {
        model: $('#ai-model').value.trim(),
        dailyLimit: Number($('#ai-limit').value) || 1,
        enabled: $('#ai-enabled').checked,
        autoGenerate: $('#ai-auto-generate').checked,
        autoPublish: $('#ai-auto-publish').checked,
      };
      if (apiKey) payload.apiKey = apiKey;
      status = await api.post('/api/admin/ai/settings', payload);
      drawStatus();
      fillForm();
      toast(t('toast.saved'), 'success');
    } catch (err) {
      toast(aiErrorText(err), 'error');
    } finally { btn.disabled = false; }
  };

  $('#ai-test').onclick = async () => {
    const btn = $('#ai-test');
    const box = $('#ai-test-result');
    const model = $('#ai-model').value.trim();
    const typedKey = $('#ai-api-key') ? $('#ai-api-key').value.trim() : '';
    btn.disabled = true;
    box.style.display = '';
    box.className = 'ai-test-result';
    box.textContent = t('common.loading');
    try {
      const testBody = {};
      if (model) testBody.model = model;
      if (typedKey) testBody.apiKey = typedKey;
      const res = await api.post('/api/admin/ai/test', testBody);
      if (res && res.ok) {
        box.className = 'ai-test-result ok';
        box.textContent = t('admin.aiTestOk') + ' — ' + (res.model || '') + (res.warning ? ' (' + t('admin.aiRateLimited') + ')' : '');
      } else {
        box.className = 'ai-test-result err';
        box.textContent = t('admin.aiTestFail') + (res && res.message ? ' — ' + res.message : '');
      }
    } catch (err) {
      box.className = 'ai-test-result err';
      box.textContent = aiErrorText(err);
    } finally { btn.disabled = false; }
  };

  $('#ai-refresh-news').onclick = async () => {
    const btn = $('#ai-refresh-news');
    btn.disabled = true;
    try {
      const list = await loadNews(true);
      toast(t('admin.aiNews') + ': ' + list.length, 'success');
    } catch (err) {
      toast(aiErrorText(err), 'error');
    } finally { btn.disabled = false; }
  };

  $('#ai-news-list').addEventListener('click', (e) => {
    if (e.target.closest('[data-nav]')) return; // let the global nav handler run
    const genBtn = e.target.closest('[data-ai-generate]');
    if (genBtn) {
      e.preventDefault();
      runGenerate(Number(genBtn.getAttribute('data-ai-generate')), genBtn.getAttribute('data-force') === '1', genBtn);
      return;
    }
    const row = e.target.closest('[data-ai-select]');
    if (!row) return;
    selectedId = Number(row.getAttribute('data-ai-select'));
    drawNews();
    drawPreview(items.find((x) => x.id === selectedId) || null);
  });

  loadStatus().catch((err) => { $('#ai-stats').innerHTML = errorBox(err); });
  loadNews().catch((err) => { $('#ai-news-list').innerHTML = errorBox(err); });
  loadHistory().catch((err) => { $('#ai-history').innerHTML = errorBox(err); });
}

async function renderAdminSettings(app) {
  const user = await requireAdmin();
  if (!user) return;
  setDocMeta(t('admin.settings') + ' | INFOLD', '', '', '/admin/settings');
  app.innerHTML = adminShell('/admin/settings', `
    ${adminHead({ kicker: 'ADMIN / AUTOMATION', title: t('admin.settings.title'), sub: t('admin.settings.desc') })}
    <div class="panel">
      <div class="automation-banner">
        <label class="switch-row" style="margin:0">
          <input type="checkbox" id="auto-toggle">
          <span class="switch-ui"></span>
          <span>${esc(t('admin.settings.enabled'))}</span>
        </label>
        <span id="auto-toggle-label" class="badge" style="margin:0"></span>
        <span class="msg"></span>
      </div>
      <div class="info-list" id="info-list"></div>
      <div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap;margin-top:22px">
        <button class="btn btn-primary" id="run-now-btn">${ADMIN_ICONS.play} ${esc(t('admin.settings.runNow'))}</button>
        <span class="hint" id="run-now-hint"></span>
      </div>
      <p class="hint" style="margin-top:16px">${esc(t('admin.settings.note'))}</p>
    </div>`);
  let data = null;
  try {
    data = await api.get('/api/admin/automation');
  } catch (err) {
    $('#info-list').innerHTML = errorBox(err);
    return;
  }
  const render = () => {
    const toggle = $('#auto-toggle');
    toggle.checked = data.enabled;
    const label = $('#auto-toggle-label');
    label.textContent = t(data.enabled ? 'admin.settings.on' : 'admin.settings.off');
    label.className = 'badge ' + (data.enabled ? 'badge-ok' : 'badge-neutral');
    $('#info-list').innerHTML = [
      [t('admin.settings.time'), esc(data.settings.time + ' (Asia/Tokyo)')],
      [t('admin.settings.timezone'), esc(data.settings.timezone)],
      [t('admin.settings.dailyCount'), esc(String(data.settings.dailyCount))],
      [t('admin.settings.model'), esc(data.settings.model)],
      [t('admin.settings.cron'), esc(data.settings.cron)],
    ].map(([k, v]) => '<div class="info-item"><div class="k">' + k + '</div><div class="v">' + v + '</div></div>').join('');
    const today = data.today;
    $('#run-now-hint').textContent = '';
    if (!today) {
      $('#info-list').insertAdjacentHTML('beforeend', '<div class="info-item"><div class="k">' + esc(t('admin.settings.todayStatus')) + '</div><div class="v">' + statusChip('pending') + ' <span class="small">' + esc(t('admin.settings.noState')) + '</span></div></div>');
    } else {
      $('#info-list').insertAdjacentHTML('beforeend',
        '<div class="info-item"><div class="k">' + esc(t('admin.settings.todayStatus')) + '</div><div class="v">' + statusChip(today.status) + ' <span class="small">' + esc(data.todayDate) + '</span></div></div>' +
        '<div class="info-item"><div class="k">' + esc(t('admin.settings.lastAttempt')) + '</div><div class="v" style="font-size:13.5px">' + esc(today.last_attempt_at ? fmtDate(today.last_attempt_at, true) : '—') + '</div></div>' +
        '<div class="info-item"><div class="k">' + esc(t('admin.settings.nextRetry')) + '</div><div class="v" style="font-size:13.5px">' + esc(today.next_retry_at ? fmtDate(today.next_retry_at, true) : '—') + '</div></div>' +
        '<div class="info-item"><div class="k">' + esc(t('admin.settings.attemptCount')) + '</div><div class="v">' + today.attempt_count + '</div></div>');
      if (today.error) {
        $('#run-now-hint').textContent = t('admin.settings.error') + ': ' + today.error;
        $('#run-now-hint').style.color = 'var(--danger)';
      }
      if (today.status === 'success') {
        $('#run-now-hint').textContent = t('automation.alreadyDone');
      }
    }
  };
  render();
  $('#auto-toggle').addEventListener('change', async (e) => {
    try {
      const res = await api.post('/api/admin/automation/toggle', { enabled: e.target.checked });
      data.enabled = res.enabled;
      render();
      toast(t('toast.saved'), 'success');
    } catch (err) { e.target.checked = !e.target.checked; toast(t('toast.error'), 'error'); }
  });
  $('#run-now-btn').addEventListener('click', async () => {
    const btn = $('#run-now-btn');
    btn.disabled = true; btn.innerHTML = '<span class="spin"></span>' + esc(t('admin.settings.runningNow'));
    try {
      const res = await api.post('/api/admin/automation/run');
      if (res.ok) toast(t('automation.runSuccess'), 'success');
      else toast(mapAutoCode(res.code), 'warn');
      data = await api.get('/api/admin/automation');
      render();
    } catch (err) {
      toast(err.isNetwork ? t('toast.network') : mapAutoCode((err.data && err.data.code) || 'failed'), 'error');
    } finally {
      btn.disabled = false; btn.innerHTML = ADMIN_ICONS.play + ' ' + esc(t('admin.settings.runNow'));
    }
  });
}
function mapAutoCode(code) {
  if (code === 'already_done') return t('automation.alreadyDone');
  if (code === 'in_progress') return t('automation.inProgress');
  if (code === 'failed') return t('automation.runFailed');
  return t('toast.error');
}

/* ---------------- global actions ---------------- */
function closeMenus() {
  const dd = $('#cat-dropdown');
  if (dd) dd.classList.remove('open');
  closeSearchBar();
  closeMobileMenu();
}
function closeSearchBar() {
  const sb = $('#search-bar');
  if (sb) sb.classList.remove('open');
}
function closeMobileMenu() {
  const mm = $('#mobile-menu');
  if (mm) mm.classList.remove('open');
}
function setLang(lang) {
  if (state.lang === lang) return;
  state.lang = lang;
  localStorage.setItem('infold_lang', lang);
  document.documentElement.lang = lang;
  renderHeader();
  renderFooter();
  render();
}

document.addEventListener('click', (e) => {
  const navEl = e.target.closest('[data-nav]');
  if (navEl) {
    e.preventDefault();
    const target = navEl.getAttribute('data-nav');
    closeMenus();
    if (target.startsWith('http')) { window.open(target, '_blank', 'noopener'); return; }
    navigate(target);
    return;
  }
  const actEl = e.target.closest('[data-action]');
  if (!actEl) {
    // close dropdown on outside click
    const dd = $('#cat-dropdown');
    if (dd && dd.classList.contains('open') && !e.target.closest('#cat-dropdown')) dd.classList.remove('open');
    return;
  }
  const action = actEl.getAttribute('data-action');
  switch (action) {
    case 'toggle-search': {
      const sb = $('#search-bar');
      sb.classList.toggle('open');
      if (sb.classList.contains('open')) setTimeout(() => $('#header-search-input').focus(), 60);
      break;
    }
    case 'toggle-theme': {
      const next = state.theme === 'dark' ? 'light' : 'dark';
      setTheme(next, true);
      renderHeader();
      break;
    }
    case 'set-lang-ja': setLang('ja'); break;
    case 'set-lang-en': setLang('en'); break;
    case 'toggle-menu': $('#mobile-menu').classList.toggle('open'); break;
    case 'cat-toggle': {
      const dd = $('#cat-dropdown');
      dd.classList.toggle('open');
      const btn = dd.querySelector('[data-action=cat-toggle]');
      if (btn) btn.setAttribute('aria-expanded', dd.classList.contains('open') ? 'true' : 'false');
      break;
    }
    case 'load-more': loadMoreArticles(); break;
    case 'status-tab': {
      if (state.adminList) {
        state.adminList.status = actEl.getAttribute('data-status');
        $$('#status-tabs .filter-pill').forEach((p) => p.classList.toggle('active', p === actEl));
        loadAdminArticles();
      }
      break;
    }
    case 'delete-article': {
      const id = actEl.getAttribute('data-id');
      const title = actEl.getAttribute('data-title') || '';
      confirmDialog({ title: t('common.delete'), message: title, confirmText: t('common.delete') }).then(async (ok) => {
        if (!ok) return;
        try {
          await api.del('/api/admin/articles/' + id);
          toast(t('toast.deleted'), 'success');
          loadAdminArticles();
        } catch (err) { toast(t('toast.error'), 'error'); }
      });
      break;
    }
    case 'cat-edit': {
      state.catAdmin.editing = Number(actEl.getAttribute('data-id'));
      refreshCategoriesForAdmin();
      break;
    }
    case 'cat-edit-cancel': {
      state.catAdmin.editing = null;
      refreshCategoriesForAdmin();
      break;
    }
    case 'cat-delete': {
      const id = actEl.getAttribute('data-id');
      confirmDialog({ title: t('common.delete'), message: t('admin.categories.deleteConfirm'), confirmText: t('common.delete') }).then(async (ok) => {
        if (!ok) return;
        try {
          await api.del('/api/admin/categories/' + id);
          toast(t('toast.deleted'), 'success');
          await refreshCategoriesForAdmin();
        } catch (err) { toast(t('toast.error'), 'error'); }
      });
      break;
    }
    case 'set-now': {
      const input = $('input[name=publishedAt]');
      if (input) input.value = toLocalInput(new Date().toISOString());
      break;
    }
    case 'admin-logout': {
      api.post('/api/admin/logout').catch(() => {});
      state.me = null;
      renderHeader(); renderFooter();
      toast(t('toast.loggedOut'), 'success');
      navigate('/');
      break;
    }
    case 'account-theme': {
      setTheme(actEl.getAttribute('data-theme') === 'light' ? 'light' : 'dark', true);
      renderHeader();
      render();
      break;
    }
    case 'reader-logout': {
      api.post('/api/auth/logout').catch(() => {});
      state.reader = null;
      setAdFree(false);
      renderHeader(); renderFooter();
      toast(t('toast.loggedOutReader'), 'success');
      navigate('/account');
      break;
    }
  }
});

/* ---------------- device detection ----------------
   Classify the device (phone / tablet / desktop) from the user agent and
   the actual viewport width, then expose it as data attributes so CSS can
   deliver width-appropriate sizing on every model. */
function detectDevice() {
  const d = document.documentElement;
  const w = innerWidth;
  const ua = navigator.userAgent;
  const isPhoneUA = /iPhone|Android.*Mobile|Windows Phone|Mobile\b|webOS|IEMobile/i.test(ua);
  const isTabletUA = /iPad|Android(?!.*Mobile)|Tablet/i.test(ua) || (isPhoneUA && w >= 700);
  let device = 'desktop';
  if (w <= 480 || (isPhoneUA && w <= 920)) device = 'phone';
  else if (w <= 920 || isTabletUA) device = 'tablet';
  d.dataset.device = device;
}
detectDevice();
window.addEventListener('resize', () => { detectDevice(); });
window.addEventListener('orientationchange', () => setTimeout(detectDevice, 200));

/* ---------------- init ---------------- */
document.documentElement.lang = state.lang;
initTheme();
renderHeader();
renderFooter();
refreshReaderState(); // points feature: reader login state + ad-free status
if (!useHash) {
  window.addEventListener('popstate', () => { render(); window.scrollTo(0, 0); });
} else {
  window.addEventListener('hashchange', () => { render(); });
}
render();

/* ============================================================
   AIChat (WebLLM) — ブラウザ内で動くAIチャット
   ============================================================ */
const AICHAT_CDN = 'https://esm.run/@mlc-ai/web-llm@0.2.84';
const AICHAT_DL_KEY = 'infold_aichat_ready';
const AICHAT_MODELS = {
  '1.5b': { id: 'Qwen2.5-1.5B-Instruct-q4f16_1-MLC', label: '標準版 1.5B' },
  '0.5b': { id: 'Qwen2.5-0.5B-Instruct-q4f16_1-MLC', label: '軽量版 0.5B' },
};
const AICHAT_DEFAULT_MODEL = '1.5b';
const aichat = {
  webllm: null,
  engine: null,
  modelKey: AICHAT_DEFAULT_MODEL,
  ready: false,
  busy: false,
  loading: false,
  msgs: [{ role: 'system', content: 'あなたはニュースメディア「INFOLD」のAIアシスタント「AIChat」です。質問には日本語で簡潔かつ丁寧に答えてください。' }],
};
function aichatUI() {
  return {
    root: $('#aichat-root'), fab: $('#aichat-fab'), close: $('#aichat-close'),
    msgs: $('#aichat-msgs'), dl: $('#aichat-dl'),
    status: $('#aichat-status'), progWrap: $('#aichat-progress'), progBar: $('#aichat-progress-bar'),
    form: $('#aichat-form'), input: $('#aichat-input'), send: $('#aichat-send'),
    dlYes: $('#aichat-dl-yes'), dlNo: $('#aichat-dl-no'),
    modelSel: $('#aichat-model-sel'),
  };
}
function aichatStatus(label, pct) {
  const ui = aichatUI();
  if (label) {
    ui.status.textContent = label;
    ui.status.classList.toggle('is-ready', /完了|準備完了/.test(label));
  }
  if (pct == null) ui.progWrap.style.display = 'none';
  else { ui.progWrap.style.display = 'block'; ui.progBar.style.width = Math.max(2, Math.min(100, pct)) + '%'; }
}
/* 軽量マークダウン風レンダリング（モデル出力を安全に表示） */
function chatMd(text) {
  let s = esc(text || '');
  s = s.replace(/```([\s\S]*?)```/g, (m, code) => '<pre>' + esc(code).replace(/\n/g, '<br>') + '</pre>');
  s = s.replace(/`([^`\n]+)`/g, '<code>$1</code>');
  s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  const lines = s.split('\n');
  let out = '', inList = false;
  for (const ln of lines) {
    const t = ln.trim();
    if (!t) continue;
    if (/^[-*•]\s+/.test(t)) {
      if (!inList) { out += '<ul>'; inList = true; }
      out += '<li>' + t.replace(/^[-*•]\s+/, '') + '</li>';
      continue;
    }
    if (inList) { out += '</ul>'; inList = false; }
    out += (out ? '<br>' : '') + ln;
  }
  if (inList) out += '</ul>';
  return out;
}
function aichatAppend(role, html) {
  const ui = aichatUI();
  const wrap = document.createElement('div');
  wrap.className = 'aichat-msg ' + (role === 'user' ? 'is-user' : 'is-ai');
  const bub = document.createElement('div');
  bub.className = 'aichat-bubble';
  bub.innerHTML = html;
  wrap.appendChild(bub);
  ui.msgs.appendChild(wrap);
  ui.msgs.scrollTop = ui.msgs.scrollHeight;
  return bub;
}
function aichatTyping(on) {
  const ui = aichatUI();
  let el = ui.msgs.querySelector('.aichat-typing');
  if (on && !el) {
    el = document.createElement('div');
    el.className = 'aichat-msg is-ai aichat-typing';
    el.innerHTML = '<div class="aichat-bubble"><span class="dots"><i></i><i></i><i></i></span></div>';
    ui.msgs.appendChild(el);
    ui.msgs.scrollTop = ui.msgs.scrollHeight;
  } else if (!on && el) el.remove();
}
function aichatSetInput(dis) {
  const ui = aichatUI();
  ui.input.disabled = dis;
  ui.send.disabled = dis;
}
function aichatOpen() {
  const ui = aichatUI();
  if (ui.root.classList.contains('open')) return;
  ui.root.classList.add('open');
  ui.root.setAttribute('aria-hidden', 'false');
  document.body.style.overflow = 'hidden';
  if (!ui.msgs.children.length) aichatAppend('ai', chatMd('こんにちは！AIChatです 🤖\nテクノロジーやニュースのこと、その他なんでも気軽に質問してください。'));
  if (!aichat.ready && !aichat.engine) {
    // どれかのモデルをダウンロード済みなら直接読み込み、未ダウンロードなら確認を表示
    const saved = Object.keys(AICHAT_MODELS).find((k) => localStorage.getItem(AICHAT_DL_KEY + '_' + k) === '1');
    if (saved) aichatLoadModel(AICHAT_MODELS[saved].id);
    else ui.dl.classList.add('show');
  } else if (aichat.ready) {
    aichatStatus('準備完了 ✓（' + AICHAT_MODELS[aichat.modelKey].label + '）');
    aichatSetInput(false);
  }
}
function aichatClose() {
  const ui = aichatUI();
  if (!ui.root.classList.contains('open')) return;
  ui.root.classList.remove('open');
  ui.root.setAttribute('aria-hidden', 'true');
  document.body.style.overflow = '';
}
async function aichatLoadModel(modelId) {
  const ui = aichatUI();
  ui.dl.classList.remove('show');
  if (aichat.loading) return;
  if (!navigator.gpu) {
    aichatStatus('WebGPU非対応のブラウザです');
    aichatAppend('ai', chatMd('お使いのブラウザは **WebGPU** に対応していないため、ブラウザ内AIを利用できません。\n最新の **Google Chrome**（PC / Android）や **Safari** などWebGPU対応ブラウザをご利用ください。'));
    return;
  }
  aichat.loading = true;
  aichatStatus('モデルを準備中…', 2);
  aichatSetInput(true);
  ui.modelSel.disabled = true;
  try {
    const webllm = aichat.webllm || (aichat.webllm = await import(AICHAT_CDN));
    if (!aichat.engine) {
      aichat.engine = new webllm.MLCEngine({
        useWebWorker: false,
        initProgressCallback: (p) => {
          const frac = (p && typeof p.progress === 'number') ? p.progress : 0;
          if (frac >= 1) aichatStatus('モデル読み込み完了', 100);
          else if (frac > 0) aichatStatus('モデルをダウンロード中 ' + Math.floor(frac * 100) + '%', Math.floor(frac * 100));
          else aichatStatus('モデルを準備中…', 2);
        },
      });
    }
    await aichat.engine.reload(modelId);
    aichat.modelKey = Object.keys(AICHAT_MODELS).find((k) => AICHAT_MODELS[k].id === modelId) || AICHAT_DEFAULT_MODEL;
    aichat.ready = true;
    try { localStorage.setItem(AICHAT_DL_KEY + '_' + aichat.modelKey, '1'); } catch (_) {}
    aichatStatus('準備完了 ✓（' + AICHAT_MODELS[aichat.modelKey].label + '）');
    aichatSetInput(false);
    ui.modelSel.value = aichat.modelKey;
    ui.modelSel.disabled = false;
    aichatAppend('ai', chatMd('✅ モデルの準備ができました！\n何でも質問してください。'));
  } catch (err) {
    console.error('AIChat load failed:', err);
    aichat.ready = false;
    aichatStatus('モデルの読み込みに失敗しました');
    aichatAppend('ai', chatMd('モデルの読み込みに失敗しました。\n通信環境を確認してもう一度お試しください（ダウンロードは再開できます）。'));
    aichatSetInput(true);
    ui.modelSel.disabled = false;
  }
  aichat.loading = false;
}
async function aichatSend(raw) {
  const text = (raw || '').trim();
  if (!text || aichat.busy || aichat.loading || !aichat.ready || !aichat.engine) return;
  aichat.busy = true;
  aichatSetInput(true);
  aichatAppend('user', chatMd(text));
  aichat.msgs.push({ role: 'user', content: text });
  aichatTyping(true);
  let bub = null;
  try {
    const chunks = await aichat.engine.chat.completions.create({
      messages: aichat.msgs,
      temperature: 0.7,
      stream: true,
    });
    let reply = '';
    for await (const chunk of chunks) {
      const delta = chunk.choices && chunk.choices[0] ? chunk.choices[0].delta : null;
      if (delta && delta.content) reply += delta.content;
      if (!bub) { aichatTyping(false); bub = aichatAppend('ai', ''); }
      bub.innerHTML = chatMd(reply);
      aichatUI().msgs.scrollTop = aichatUI().msgs.scrollHeight;
    }
    if (!bub) { aichatTyping(false); bub = aichatAppend('ai', chatMd('（返信がありませんでした）')); }
    aichat.msgs.push({ role: 'assistant', content: reply });
    if (aichat.msgs.length > 30) aichat.msgs.splice(1, aichat.msgs.length - 30); // 会話履歴を直近に制限
  } catch (err) {
    console.error('AIChat send failed:', err);
    aichatTyping(false);
    if (!bub) bub = aichatAppend('ai', '');
    bub.innerHTML = chatMd('エラーが発生しました。もう一度お試しください。');
  }
  aichat.busy = false;
  aichatSetInput(!aichat.ready);
}
function initAIChat() {
  const ui = aichatUI();
  ui.fab.addEventListener('click', () => {
    if (ui.root.classList.contains('open')) aichatClose();
    else aichatOpen();
  });
  ui.close.addEventListener('click', aichatClose);
  ui.root.querySelector('.aichat-backdrop').addEventListener('click', aichatClose);
  ui.dlYes.addEventListener('click', () => {
    const checked = ui.root.querySelector('#aichat-model-pills input:checked');
    if (checked) aichat.modelKey = checked.value;
    aichatLoadModel(AICHAT_MODELS[aichat.modelKey].id);
  });
  ui.dlNo.addEventListener('click', () => {
    ui.dl.classList.remove('show');
    aichatStatus('モデル未ダウンロード');
  });
  // モデル切替（読み込み後・ヘッダーのセレクト）
  ui.modelSel.addEventListener('change', () => {
    if (aichat.loading || ui.modelSel.value === aichat.modelKey) return;
    aichatAppend('ai', chatMd('モデルを **' + AICHAT_MODELS[ui.modelSel.value].label + '** に切り替えています…'));
    aichatLoadModel(AICHAT_MODELS[ui.modelSel.value].id);
  });
  ui.form.addEventListener('submit', (e) => {
    e.preventDefault();
    const v = ui.input.value;
    ui.input.value = '';
    ui.input.style.height = 'auto';
    aichatSend(v);
  });
  ui.input.addEventListener('input', () => {
    ui.input.style.height = 'auto';
    ui.input.style.height = Math.min(ui.input.scrollHeight, 140) + 'px';
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && ui.root.classList.contains('open')) aichatClose();
  });
}
initAIChat();

/* ---------------- PWA: Service Worker 登録 ---------------- */
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {
      /* 登録失敗してもサイト自体は通常どおり動作する */
    });
  });
}
