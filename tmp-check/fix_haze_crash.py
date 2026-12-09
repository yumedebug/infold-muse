import io, sys, os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BASE = os.path.join(ROOT, "android/app/src/main/java/jp/infold/news/ui")

def load(rel):
    p = os.path.join(BASE, rel)
    with io.open(p, "r", encoding="utf-8", newline="") as f:
        return p, f.read()

def save(p, data):
    with io.open(p, "w", encoding="utf-8", newline="") as f:
        f.write(data)

def nl(data):
    return "\r\n" if "\r\n" in data else "\n"

def edit(rel, pairs):
    p, data = load(rel)
    n = nl(data)
    for old, new in pairs:
        o = old.replace("\n", n)
        w = new.replace("\n", n)
        if data.count(o) != 1:
            print("FAIL(%d) %s :: %r" % (data.count(o), rel, old[:60]))
            sys.exit(1)
        data = data.replace(o, w)
    save(p, data)
    print("ok", rel)

IMPORT = "import jp.infold.news.ui.components.infoldHazeSource\n"

def add_import(rel, data, after):
    pass

# 1. Common.kt: HazeSourceContent -> Modifier.infoldHazeSource
old_block = '''/**
 * 画面内容をブラー元として登録するラッパー。
 * 下部バーはこの内容（スクロール中の記事・画像）と固定背景を
 * Haze でサンプリングするため、重なった部分が実際にぼやけて透ける。
 * zIndex を固定背景（0）より大きくして、内側のガラス面が
 * 自分自身をサンプリングしないようにしている。
 */
@Composable
fun HazeSourceContent(
    modifier: Modifier = Modifier,
    content: @Composable () -> Unit,
) {
    val haze = LocalInfoldHaze.current
    Box(
        modifier = if (haze != null) modifier.hazeSource(haze, zIndex = 1f) else modifier,
    ) {
        content()
    }
}
'''
new_block = '''/**
 * スクロール領域をブラー元として登録する。
 *
 * Haze は「ブラー元の内側にあるブラー」がそのブラー元を参照すると
 * 循環描画になり例外で落ちる（BlurEffect.kt の require(!area.contentDrawing)）。
 * そのためブラー元は「ヘッダーの外側にあるスクロール領域だけ」に付け、
 * 上に重なるヘッダー・下部バー・スナックバーから参照させる。
 * zIndex を固定背景（0）より大きくして、カード等の内側のガラス面が
 * スクロール内容を再帰的にサンプリングしないようにしている。
 */
@Composable
fun Modifier.infoldHazeSource(zIndex: Float = 1f): Modifier {
    val haze = LocalInfoldHaze.current
    return if (haze != null) hazeSource(haze, zIndex = zIndex) else this
}
'''
edit("components/Common.kt", [(old_block, new_block)])

# 2. InfoldNavHost.kt: 画面全体のブラー元ラッパーを削除
edit("nav/InfoldNavHost.kt", [
    ("import jp.infold.news.ui.components.HazeSourceContent\n", ""),
    ('''                HazeSourceContent(modifier = Modifier.fillMaxSize()) {
                    NavHost(''', '''                NavHost('''),
    ('''                        onOpenArticle = { id -> navController.navigate("article/$id") },
                    )
                        }
                    }
                }

                if (showBottomBar) {''', '''                        onOpenArticle = { id -> navController.navigate("article/$id") },
                    )
                        }
                    }

                if (showBottomBar) {'''),
])

# 3. 各画面のスクロール領域に infoldHazeSource を付与
edit("home/HomeScreen.kt", [
    ("import jp.infold.news.ui.components.GlassCard\n",
     "import jp.infold.news.ui.components.GlassCard\n" + IMPORT),
    ('''                LazyColumn(
                    modifier = Modifier.fillMaxSize(),
                    contentPadding = androidx.compose.foundation.layout.PaddingValues(top = InfoldHomeHeaderHeight),''',
     '''                LazyColumn(
                    modifier = Modifier.fillMaxSize().infoldHazeSource(),
                    contentPadding = androidx.compose.foundation.layout.PaddingValues(top = InfoldHomeHeaderHeight),'''),
])

edit("account/AccountScreen.kt", [
    ('''        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(top = InfoldTopBarHeight),''',
     '''        LazyColumn(
            modifier = Modifier.fillMaxSize().infoldHazeSource(),
            contentPadding = PaddingValues(top = InfoldTopBarHeight),'''),
])

edit("settings/SettingsScreen.kt", [
    ('''        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(top = InfoldTopBarHeight),''',
     '''        LazyColumn(
            modifier = Modifier.fillMaxSize().infoldHazeSource(),
            contentPadding = PaddingValues(top = InfoldTopBarHeight),'''),
])

edit("points/PointsScreen.kt", [
    ('''                    LazyColumn(
                        modifier = Modifier.fillMaxSize(),
                        contentPadding = PaddingValues(top = InfoldTopBarHeight),''',
     '''                    LazyColumn(
                        modifier = Modifier.fillMaxSize().infoldHazeSource(),
                        contentPadding = PaddingValues(top = InfoldTopBarHeight),'''),
])

edit("article/ArticleDetailScreen.kt", [
    ('''                LazyColumn(
                    state = scrollState,
                    modifier = Modifier.fillMaxSize(),''',
     '''                LazyColumn(
                    state = scrollState,
                    modifier = Modifier.fillMaxSize().infoldHazeSource(),'''),
])

edit("login/LoginScreen.kt", [
    ('''            modifier = Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())''',
     '''            modifier = Modifier
                .fillMaxSize()
                .infoldHazeSource()
                .verticalScroll(rememberScrollState())'''),
])

edit("categories/CategoriesScreen.kt", [
    ("LazyColumn(modifier = Modifier.fillMaxSize()) {",
     "LazyColumn(modifier = Modifier.fillMaxSize().infoldHazeSource()) {"),
])

edit("articles/ArticlesScreen.kt", [
    ('''            else -> LazyColumn(
                state = listState,
                modifier = Modifier.fillMaxSize(),''',
     '''            else -> LazyColumn(
                state = listState,
                modifier = Modifier.fillMaxSize().infoldHazeSource(),'''),
])

edit("search/SearchScreen.kt", [
    ("searched -> LazyColumn(modifier = Modifier.fillMaxSize()) {",
     "searched -> LazyColumn(modifier = Modifier.fillMaxSize().infoldHazeSource()) {"),
    ('''            else -> androidx.compose.foundation.lazy.LazyColumn(
                modifier = Modifier.fillMaxSize(),''',
     '''            else -> androidx.compose.foundation.lazy.LazyColumn(
                modifier = Modifier.fillMaxSize().infoldHazeSource(),'''),
])

# 4. 各ファイルに import 追加
for rel, anchor in [
    ("account/AccountScreen.kt", None),
    ("settings/SettingsScreen.kt", None),
    ("points/PointsScreen.kt", None),
    ("article/ArticleDetailScreen.kt", None),
    ("login/LoginScreen.kt", None),
    ("categories/CategoriesScreen.kt", None),
    ("articles/ArticlesScreen.kt", None),
    ("search/SearchScreen.kt", None),
]:
    p, data = load(rel)
    if "infoldHazeSource" in data and "import jp.infold.news.ui.components.infoldHazeSource" not in data:
        n = nl(data)
        # 既存の components import 群のうち、辞書順で infoldHazeSource の直前に入れる
        lines = data.split(n)
        idx = None
        for i, line in enumerate(lines):
            if line.startswith("import jp.infold.news.ui.components."):
                name = line[len("import jp.infold.news.ui.components."):]
                if name.lower() > "infoldhazesource":
                    idx = i
                    break
                idx = i + 1
        assert idx is not None, rel
        lines.insert(idx, "import jp.infold.news.ui.components.infoldHazeSource")
        save(p, n.join(lines))
        print("import ok", rel)
