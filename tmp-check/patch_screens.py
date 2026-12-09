import io
import re

NEWLINE = chr(10)
CRLF_PAT = chr(13) + '?' + chr(10)

def edit(path, pairs):
    with io.open(path, encoding='utf-8', newline='') as f:
        s = f.read()
    for old, new in pairs:
        pat = re.escape(old).replace(NEWLINE, CRLF_PAT)
        s, n = re.subn(pat, lambda m: new, s, count=1)
        if n == 0:
            raise SystemExit('NOT FOUND in %s:\n%r' % (path, old[:160]))
    with io.open(path, 'w', encoding='utf-8', newline='') as f:
        f.write(s)
    print(path, 'ok')


root = 'android/app/src/main/java/jp/infold/news/'

edit(root + 'ui/article/ArticleDetailScreen.kt', [
("""    Column(
        modifier = Modifier.fillMaxSize(),
    ) {
        SubTopBar(title = context.getString(R.string.nav_articles), onBack = onBack)""",
"""    Box(
        modifier = Modifier.fillMaxSize(),
    ) {
        SubTopBar(
            title = context.getString(R.string.nav_articles),
            onBack = onBack,
            modifier = Modifier.align(Alignment.TopCenter).zIndex(1f),
        )"""),
("""                LazyColumn(
                    state = scrollState,
                    modifier = Modifier.fillMaxSize(),
                ) {""",
"""                LazyColumn(
                    state = scrollState,
                    modifier = Modifier.fillMaxSize(),
                    contentPadding = PaddingValues(top = InfoldTopBarHeight),
                ) {"""),
])

edit(root + 'ui/login/LoginScreen.kt', [
("""    Column(modifier = Modifier.fillMaxSize()) {
        SubTopBar(title = context.getString(R.string.account_title), onBack = onBack)""",
"""    Box(modifier = Modifier.fillMaxSize()) {
        SubTopBar(
            title = context.getString(R.string.account_title),
            onBack = onBack,
            modifier = Modifier.align(Alignment.TopCenter).zIndex(1f),
        )"""),
("""            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            Spacer(Modifier.height(16.dp))""",
"""            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            Spacer(Modifier.height(InfoldTopBarHeight + 16.dp))"""),
])

edit(root + 'ui/points/PointsScreen.kt', [
("""    Column(modifier = Modifier.fillMaxSize()) {
        SubTopBar(title = context.getString(R.string.nav_points), onBack = onBack)""",
"""    Box(modifier = Modifier.fillMaxSize()) {
        SubTopBar(
            title = context.getString(R.string.nav_points),
            onBack = onBack,
            modifier = Modifier.align(Alignment.TopCenter).zIndex(1f),
        )"""),
("""                    LazyColumn(modifier = Modifier.fillMaxSize()) {""",
"""                    LazyColumn(
                        modifier = Modifier.fillMaxSize(),
                        contentPadding = PaddingValues(top = InfoldTopBarHeight),
                    ) {"""),
])
