# nav/models.py
from django.db import models
from django.utils.translation import gettext_lazy as _


class NavSite(models.Model):
    """网址导航条目(通用模块)。内置站点由 nav_data.DEFAULT_SITES 种子导入,可增删和 JSON 导入导出。
    children 为子网页/子站点列表:[{name, url}],点击主站时弹窗选择。
    alternates 为备用网址列表:[{name, url}],同一站点的镜像/资源/备份地址。"""
    name = models.CharField(max_length=100, verbose_name=_("网站名称"))
    url = models.URLField(max_length=2048, unique=True, verbose_name=_("网址"))
    category = models.CharField(max_length=50, db_index=True, verbose_name=_("分类"))
    subcat = models.CharField(max_length=50, blank=True, db_index=True, verbose_name=_("小分类"))
    description = models.CharField(max_length=200, blank=True, verbose_name=_("简介"))
    # 主人私用备注：仅主人端可见/可编辑，不进访客公开快照，随 JSON 导出。
    note = models.CharField(max_length=200, blank=True, default='', verbose_name=_("备注"))
    site_title = models.CharField(max_length=200, blank=True, verbose_name=_("页面标题"))
    favicon = models.URLField(max_length=2048, blank=True, verbose_name=_("站点图标"))
    icon_text = models.CharField(max_length=8, blank=True, verbose_name=_("自定义图标文字"))
    icon_color = models.CharField(max_length=9, blank=True, verbose_name=_("自定义图标底色"))
    icon_size = models.PositiveSmallIntegerField(default=0, verbose_name=_("自定义图标字号(0=默认)"))
    children = models.JSONField(default=list, blank=True, verbose_name=_("子网页"))
    alternates = models.JSONField(default=list, blank=True, verbose_name=_("备用网址"))
    tags = models.JSONField(default=list, blank=True, verbose_name=_("标签"))
    order = models.IntegerField(null=True, blank=True, default=None, verbose_name=_("拖拽排序"))
    is_builtin = models.BooleanField(default=False, verbose_name=_("内置站点"))
    click_count = models.PositiveIntegerField(default=0, verbose_name=_("点击次数"))
    # Frecency（2026-12-26）：点击时按 14 天半衰期衰减累积，last_click_at 记录最近一次点击。
    # usage_score=0 的老数据回退按 click_count 排序，避免升级后常用度突然归零。
    usage_score = models.FloatField(default=0, verbose_name=_("常用度衰减分"))
    last_click_at = models.DateTimeField(null=True, blank=True, default=None,
                                          verbose_name=_("最近点击时间"))
    last_check_at = models.DateTimeField(null=True, blank=True, default=None,
                                         verbose_name=_("上次体检时间"))
    last_check_ok = models.BooleanField(null=True, blank=True, default=None,
                                       verbose_name=_("上次体检可否打开"))
    last_check_note = models.CharField(max_length=60, blank=True,
                                       verbose_name=_("上次体检结果说明"))
    # 状态点/悬停详情用(2026-11-10):测活时顺手记 HTTP 码与耗时,
    # 卡片上就不用在打开页面时再探一遍;老记录为空 = 还没测过。
    last_check_code = models.PositiveSmallIntegerField(null=True, blank=True, default=None,
                                                       verbose_name=_("上次体检 HTTP 状态码"))
    last_check_ms = models.PositiveIntegerField(null=True, blank=True, default=None,
                                                verbose_name=_("上次体检耗时(毫秒)"))
    # 休眠(2026-10-30):删之前先收起来。主列表不渲染,数据/星标/体检记录全部原样保留,
    # 打开页面时也不发任何请求——纯展示层开关,可唤醒。必须进导出 JSON,否则换机即复活。
    archived_at = models.DateTimeField(null=True, blank=True, default=None,
                                       verbose_name=_("休眠时间(空=正常显示)"))
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        verbose_name_plural = _("网址导航")
        ordering = ['category', 'name']
        indexes = [
            models.Index(fields=['archived_at', 'order'], name='navsite_arch_order_idx'),
            models.Index(fields=['category', 'subcat'], name='navsite_cat_subcat_idx'),
        ]

    def __str__(self):
        return f"{self.category} - {self.name}"

    def _url_host(self):
        """按当前 url 缓存的 hostname:模板里 host/fav_url/fav_url_alt 各取一次,只解析一遍。"""
        from urllib.parse import urlparse
        cache = self.__dict__.get('_nav_url_host_cache')
        if cache is not None and cache[0] == self.url:
            return cache[1]
        try:
            host = urlparse(self.url or '').hostname or ''
        except ValueError:
            host = ''
        self.__dict__['_nav_url_host_cache'] = (self.url, host)
        return host

    @property
    def fav_url(self):
        """卡片图标:抓取到的真实 favicon 优先,否则走 favicon.im 兜底(icon.horse 在本机网络常整段超时,Google s2 国内常不可达,见 fav_url_alt);拿不到主机名返回空。"""
        if self.favicon:
            return self.favicon
        host = self._url_host()
        if not host:
            return ''
        return f'https://favicon.im/{host}'

    @property
    def host(self):
        """去掉 www. 的主机名,给「媒体行」布局当副标题用(2026-11-13)。

        列表/大图标这类一行一项的布局需要在站名下面有一行副标题,简介常常是空的,
        主机名则永远有 —— 播放器那一行「歌名 + 歌手」的对应物。
        """
        host = self._url_host()
        return host[4:] if host.startswith('www.') else host

    @property
    def fav_url_alt(self):
        """图标第二来源:Google s2(挂代理时可用),前端 onerror 级联用。"""
        host = self._url_host()
        if not host:
            return ''
        return f'https://www.google.com/s2/favicons?domain={host}&sz=32'

    @property
    def display_description(self):
        """卡片上显示的简介(2026-12-13):把半角逗号换成间隔号,原文不动。

        只影响展示;编辑弹窗、导出、搜索索引仍读 self.description。
        """
        from nav.textfmt import tidy_description
        return tidy_description(self.description)

    @property
    def pinyin_initial(self):
        """卡片搜索用的拼音首字母串;随页面渲染自动生成,无需手动刷新静态表。"""
        from .pinyin import name_initial
        return name_initial(self.name)

    @property
    def pinyin_full(self):
        """卡片搜索用的全拼串（如 知乎 → zhihu）;与首字母共用预生成表。"""
        from .pinyin import name_pinyin
        return name_pinyin(self.name)

    @property
    def check_failed(self):
        """上次体检明确判为打不开(从未体检过 = None,不算失败,不显示标记)。"""
        return self.last_check_ok is False

    @property
    def check_age_text(self):
        """距上次体检多久,写成「2 小时前检测」这种卡片上看得懂的话。

        刚测完和昨天测的只显示天数看起来一样,这里按小时/天给更细的文本。未体检过返回 ''。
        """
        if not self.last_check_at:
            return ''
        from django.utils import timezone
        secs = max(0, int((timezone.now() - self.last_check_at).total_seconds()))
        if secs < 120:
            return '刚刚检测'
        if secs < 3600:
            return f'{secs // 60} 分钟前检测'
        if secs < 86400:
            return f'{secs // 3600} 小时前检测'
        return f'{secs // 86400} 天前检测'

    @property
    def check_tip(self):
        """卡片状态点的悬停提示(第一行结论,第二行时间/状态码/耗时)。

        模板里只写 data-tip="{{ site.check_tip }}",判断都留在模型里 ——
        模板里做 None > 1500 这类比较容易在没测过的站点上炸掉。
        """
        if not self.last_check_at:
            return ''
        if self.check_failed:
            head = '测活异常:上次检测无法访问'
        elif (self.last_check_ms or 0) > 1500:
            head = f'访问偏慢:{self.last_check_ms}ms'
        else:
            head = '访问正常'
        bits = [self.check_age_text]
        if self.last_check_code:
            bits.append(f'HTTP {self.last_check_code}')
        if self.last_check_ms and not self.check_failed:
            bits.append(f'{self.last_check_ms}ms')
        tail = ' · '.join([b for b in bits if b])
        return f'{head}\n{tail}' if tail else head

    @property
    def is_archived(self):
        """是否处于休眠态(只有 archived_at 一个真相来源,别在别处再判一次)。"""
        return self.archived_at is not None


class NavCategory(models.Model):
    """导航分类的自定义显示顺序与显隐(通用模块)。表为空时按内置顺序 + 名称排序兜底。"""
    name = models.CharField(max_length=50, unique=True, verbose_name=_("分类名称"))
    order = models.PositiveIntegerField(default=0, verbose_name=_("排序"))
    hidden = models.BooleanField(default=False, verbose_name=_("已隐藏"))

    class Meta:
        verbose_name_plural = _("导航分类排序")
        ordering = ['order', 'name']

    def __str__(self):
        return f"{self.order} - {self.name}"


class NavSubcategory(models.Model):
    """显式创建过的二级/三级分类节点(通用模块)。

    站点归属仍以 NavSite.subcat 的 `二级 / 三级` 字符串为准，这张表只用来记住
    「还没有站点的空分类」，让分类管理面板可以新建空二级/三级、改名和删除。
    展示层合并站点派生树与本表节点，不改变既有数据口径。
    """
    category = models.CharField(max_length=50, db_index=True, verbose_name=_("所属大类"))
    parent = models.CharField(max_length=50, blank=True, default='', verbose_name=_("二级父级"))
    name = models.CharField(max_length=50, verbose_name=_("子分类名称"))
    level = models.PositiveSmallIntegerField(default=2, verbose_name=_("层级(2=二级,3=三级)"))

    class Meta:
        verbose_name_plural = _("导航子分类节点")
        ordering = ['category', 'level', 'parent', 'name']
        constraints = [
            models.UniqueConstraint(fields=['category', 'level', 'parent', 'name'],
                                    name='nav_subcat_unique_node'),
        ]

    def __str__(self):
        return f"{self.category} / {self.parent + ' / ' if self.parent else ''}{self.name}"



class NavTombstone(models.Model):
    """已删除的内置站点墓碑(2026-12-23)。

    内置站点由 `_seed_nav_sites()` 自动补齐;如果删掉后不留记录,空库访问 /nav/ 或
    换机导入时它又会复活。导出带上墓碑,导入后维持「这个内置站已被删掉」的状态。
    """
    url = models.URLField(max_length=2048, unique=True, verbose_name=_("已删除内置站 URL"))
    deleted_at = models.DateTimeField(auto_now_add=True, verbose_name=_("删除时间"))

    class Meta:
        verbose_name_plural = _("已删除内置站点")
        ordering = ('-id',)

    def __str__(self):
        return self.url

class NavPublicConfig(models.Model):
    """游客页内容范围（单例，pk=1）。

    只影响公开快照 `nav-public.json` 的生成，不影响主人页：
    - public：所有未隐藏分类、未休眠站点（历史行为）
    - builtin：只导出 `is_builtin=True` 的内置站点
    """
    SCOPE_PUBLIC = 'public'
    SCOPE_BUILTIN = 'builtin'
    SCOPE_CHOICES = (
        (SCOPE_PUBLIC, '公开（全部未隐藏站点）'),
        (SCOPE_BUILTIN, '仅内置站点'),
    )

    scope = models.CharField('游客页显示范围', max_length=10, choices=SCOPE_CHOICES,
                             default=SCOPE_PUBLIC)
    # 2026-11-25 访客准入答题:题目/答案都在主人后台配,答对才放行(答案不进公开快照)
    gate_enabled = models.BooleanField('访客需答题', default=False)
    quiz_question = models.CharField('题目', max_length=200, blank=True)
    quiz_answers = models.TextField('可接受答案(每行一个,忽略大小写与首尾空白)', blank=True)
    quiz_hint = models.CharField('提示(可空)', max_length=200, blank=True)
    # 公开快照主存储（2026-12-26）：Vercel 等 Serverless 部署目录只读，快照写数据库；
    # 本地/自托管环境再镜像一份静态 JSON 供旧调用方兜底，文件写失败不再阻断写接口。
    snapshot_json = models.TextField('公开快照 JSON', blank=True, default='')
    snapshot_at = models.DateTimeField('快照生成时间', null=True, blank=True, default=None)
    updated_at = models.DateTimeField('更新时间', auto_now=True)

    class Meta:
        verbose_name_plural = _("游客页公开配置")

    def __str__(self):
        return self.get_scope_display()

    def answer_list(self):
        """可接受答案列表:每行一个,去空白、忽略大小写。"""
        return [a.strip().casefold() for a in (self.quiz_answers or '').splitlines() if a.strip()]

    def accepts(self, raw):
        """用户答的内容是否在可接受答案里(大小写不敏感)。"""
        given = (raw or '').strip().casefold()
        return bool(given) and given in self.answer_list()

    def gate_ready(self):
        """开关打开且题目与答案都填了,才算真启用。"""
        return bool(self.gate_enabled and (self.quiz_question or '').strip()
                    and self.answer_list())

    @classmethod
    def safe_current(cls):
        """渲染路径专用:迁移还没跑/列缺失/库暂时不可用时,回退内存默认值(准入门关闭)。

        2026-11-25:新增 4 个准入门字段后,线上没跑迁移时主人页会直接 500
        (`no such column: navpublicconfig.gate_enabled`)。页面不该因为一道可选的
        门而整站打不开,所以读配置的地方一律走这里;保存类接口仍用 current(),
        它们需要真表,会给出明确的"请先迁移"提示。
        """
        try:
            return cls.current()
        except Exception:
            return cls(scope=cls.SCOPE_PUBLIC)

    @classmethod
    def current(cls):
        """返回单例行；不存在时按默认 public 创建。"""
        obj, _ = cls.objects.get_or_create(pk=1, defaults={'scope': cls.SCOPE_PUBLIC})
        return obj


class NavTool(models.Model):
    """导航里托管的单文件 HTML 小工具(用户自己上传,本机自用)。依赖 MEDIA_ROOT。"""
    name = models.CharField(max_length=100, unique=True, verbose_name=_("工具名称"))
    category = models.CharField(max_length=50, default='我的工具', db_index=True, verbose_name=_("分类"))
    description = models.CharField(max_length=200, blank=True, verbose_name=_("简介"))
    favicon = models.CharField(max_length=2000, blank=True, verbose_name=_("图标(绝对 URL 或 data URI)"))
    file = models.FileField(upload_to='nav_tools/', verbose_name=_("HTML 文件"))
    original_filename = models.CharField(max_length=200, blank=True, verbose_name=_("原始文件名"))
    size = models.PositiveIntegerField(default=0, verbose_name=_("字节数"))
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        verbose_name_plural = _("导航小工具")
        ordering = ['category', 'name']

    @property
    def pinyin_initial(self):
        from .pinyin import name_initial
        return name_initial(self.name)

    @property
    def pinyin_full(self):
        from .pinyin import name_pinyin
        return name_pinyin(self.name)

    def __str__(self):
        return f"{self.category} - {self.name}"


class NavAiConfig(models.Model):
    """导航 AI 找网站功能的接口配置(单例,pk=1,OpenAI 兼容)。
    与 content_engine 的 AiConfig 相互独立:按移植规则,nav 不依赖其他 app。
    base_url 形如 https://api.deepseek.com 或 http://127.0.0.1:11434/v1(本地 Ollama)。

    api_key 可空(2026-11-19):本地 Ollama / 本机网关通常不验 Key,强制填 Key 会把
    这类接口挡在门外;云端接口仍然照常填 Key,留空保存时保持原值。
    model_classify / model_pet 是「按任务分配模型」的可选覆盖,空 = 用默认模型。"""
    base_url = models.CharField("接口地址", max_length=300, default='')
    # 加密落库后密文长度大于明文，预留到 512；未配置密钥时仍为明文。
    api_key = models.CharField("API Key", max_length=512, default='', blank=True)
    model = models.CharField("模型名", max_length=100, default='')
    model_classify = models.CharField("分类模型(可选)", max_length=100, default='', blank=True)
    model_pet = models.CharField("桌宠模型(可选)", max_length=100, default='', blank=True)
    # 2026-12-31 统一模型路由矩阵:主模型 / 分类 / 桌宠 / 快模型 / 可选 Embedding。
    # 快模型承接碎碎念、录入建议、站内语义重排等短任务;留空一律回落主模型。
    model_fast = models.CharField("快模型(可选)", max_length=100, default='', blank=True)
    model_embed = models.CharField("Embedding 模型(可选)", max_length=100, default='', blank=True)
    # Embedding 可以走独立接口(如硅基流动/本地 Ollama);留空复用上面的主接口地址与 Key。
    embed_base_url = models.CharField("Embedding 接口地址(可选)", max_length=300, default='', blank=True)
    embed_api_key = models.CharField("Embedding API Key(可选)", max_length=512, default='', blank=True)
    # 桌宠 AI(移植 dsh-pet):人设/对话记忆。与「AI 找网站」共用同一接口配置。
    pet_persona = models.TextField("桌宠人设", default='', blank=True)
    pet_memory = models.JSONField("桌宠对话记忆", default=list, blank=True)
    pet_memory_rounds = models.PositiveSmallIntegerField("对话记忆轮数", default=5)
    # 最近一次模型探活结果(2026-11-19):失败原因不只在当次提示里,关掉弹窗后还能回看
    last_check_at = models.DateTimeField("最近检测时间", null=True, blank=True, default=None)
    last_check_ok = models.BooleanField("最近检测可用", null=True, blank=True, default=None)
    last_check_ms = models.PositiveIntegerField("最近检测耗时(ms)", null=True, blank=True, default=None)
    last_check_model = models.CharField("最近检测模型", max_length=100, default='', blank=True)
    last_check_message = models.CharField("最近检测说明", max_length=200, default='', blank=True)
    updated_at = models.DateTimeField("更新时间", auto_now=True)

    class Meta:
        verbose_name_plural = _("导航 AI 配置")

    def __str__(self):
        return f"NavAI: {self.model or '未配置'}"

    @classmethod
    def get_solo(cls):
        obj, _ = cls.objects.get_or_create(pk=1)
        return obj

    @classmethod
    def is_configured(cls):
        cfg = cls.get_solo()
        # 只要地址和模型就够了:本地接口不验 Key,没 Key 也应当能聊、能分类
        return bool(cfg.base_url and cfg.model)


class NavSiteEmbedding(models.Model):
    """站点的语义向量(2026-12-31 混合检索):与 NavSite 一对一，随站点删除级联。

    vector 存小端 Float32 二进制(SQLite BLOB / Postgres bytea 都可用，不绑 pgvector)。
    source_hash 记录生成向量时站点文本的 sha1：文本改了哈希对不上就视为过期，
    下次增量索引会重算，不会拿旧向量硬搜。
    """
    site = models.OneToOneField(NavSite, on_delete=models.CASCADE, related_name='embedding')
    model = models.CharField("向量模型", max_length=100, default='', blank=True)
    dim = models.PositiveIntegerField("维度", default=0)
    source_hash = models.CharField("源文本哈希", max_length=40, default='', blank=True)
    vector = models.BinaryField(default=b'')
    updated_at = models.DateTimeField("更新时间", auto_now=True)

    class Meta:
        verbose_name_plural = _("导航站点向量")
        indexes = [models.Index(fields=['model'], name='navembed_model_idx')]

    def __str__(self):
        return f"embedding({self.site_id}) · {self.model or '-'} · {self.dim}d"


class NavAiEndpoint(models.Model):
    """成功用过的接口档案(2026-12-02 用户要求)。

    一台机器可能填过多个 OpenAI 兼容接口(云端/本机网关/不同账号)。填成功过的
    地址连同 Key、模型留一份,下次从「接口地址 ▾」里直接选,不用重新粘贴。
    Key 只存服务端,GET 接口只回是否已存和末四位,不回明文。"""
    base_url = models.CharField("接口地址", max_length=300, unique=True, default='')
    api_key = models.CharField("API Key", max_length=512, default='', blank=True)
    model = models.CharField("最近成功模型", max_length=100, default='', blank=True)
    last_ok_at = models.DateTimeField("最近成功时间", null=True, blank=True, default=None)
    created_at = models.DateTimeField("创建时间", auto_now_add=True)
    updated_at = models.DateTimeField("更新时间", auto_now=True)

    class Meta:
        verbose_name_plural = _("导航 AI 接口档案")
        ordering = ('-last_ok_at', '-id')

    def __str__(self):
        return self.base_url or '未命名接口'

    def key_hint(self):
        """只给末四位,够用户认出是哪把 Key,又不至于把 Key 交给浏览器。

        走安全解密路径读明文;解密失败/密文损坏视为无 Key,绝不把密文片段当 hint。
        方法内局部 import,避免 models 与 ai_key 循环导入。
        """
        from .ai_key import decrypt_or_blank
        plain = (decrypt_or_blank(self.api_key) or '').strip()
        if not plain:
            return ''
        return ('••••' + plain[-4:]) if len(plain) >= 8 else '•' * len(plain)


class NavAiCallLog(models.Model):
    """最近 AI 调用记录(环形保留最近 NAV_AI_LOG_KEEP 条)。

    排查时最需要回答的是「刚才那一下到底是谁失败了」:接口挂了、模型拒答、
    还是解析失败。只留结构化摘要,不存完整提示词/回复 —— 那些含站点清单,
    体积大且没有必要长期留。
    """
    task = models.CharField("任务", max_length=24, default='chat')
    model = models.CharField("模型", max_length=100, default='', blank=True)
    ok = models.BooleanField("成功", default=True)
    elapsed_ms = models.PositiveIntegerField("耗时(ms)", null=True, blank=True, default=None)
    http_status = models.PositiveSmallIntegerField("HTTP 状态", null=True, blank=True, default=None)
    message = models.CharField("摘要", max_length=200, default='', blank=True)
    created_at = models.DateTimeField("时间", auto_now_add=True, db_index=True)

    class Meta:
        verbose_name_plural = _("AI 调用记录")
        ordering = ('-id',)

    def __str__(self):
        return f"{self.task} · {self.model} · {'ok' if self.ok else 'fail'}"


class NavRateLimit(models.Model):
    """共享限流计数（2026-12-26）：按 scope:ip 记失败时间戳，多实例 Serverless 共用。

    hits 为 Unix 秒时间戳列表，读取时按窗口过滤并顺手裁剪；过期行由周期性清理删除。
    """
    key = models.CharField(max_length=120, primary_key=True)
    hits = models.JSONField(default=list)
    updated_at = models.DateTimeField(auto_now=True, db_index=True)

    class Meta:
        verbose_name_plural = _("导航限流计数")


class NavUserState(models.Model):
    """跨端同步的单例状态（pk=1）：星标 / 最近使用 / 偏好（2026-12-31 同步 API）。

    stars 为 URL 字符串列表；recent 为 [{url, name?, at?}] 按最新在前；prefs 为
    浅合并的键值偏好。rev 为单调递增版本号，每次成功写入 +1，供客户端做冲突检测。
    """
    stars = models.JSONField(default=list, blank=True, verbose_name=_("星标站点"))
    recent = models.JSONField(default=list, blank=True, verbose_name=_("最近使用"))
    prefs = models.JSONField(default=dict, blank=True, verbose_name=_("偏好"))
    rev = models.PositiveIntegerField(default=0, verbose_name=_("版本号"))
    updated_at = models.DateTimeField(auto_now=True, verbose_name=_("更新时间"))

    class Meta:
        verbose_name_plural = _("导航用户状态")

    @classmethod
    def current(cls):
        obj, _ = cls.objects.get_or_create(pk=1)
        return obj


class NavSmartCollection(models.Model):
    """智能集合：按规则条件动态匹配站点（2026-12-31 规则视图后端）。

    rules 结构见 nav/smart_rules.py：{'match': 'all'|'any', 'conditions': [...]}。
    builtin 仅作标记，不自动播种，避免改变既有首页站点数量与断言。
    """
    name = models.CharField(max_length=50, verbose_name=_("集合名称"))
    icon = models.CharField(max_length=50, blank=True, default='', verbose_name=_("图标"))
    rules = models.JSONField(default=dict, blank=True, verbose_name=_("匹配规则"))
    order = models.IntegerField(null=True, blank=True, default=None, verbose_name=_("排序"))
    builtin = models.BooleanField(default=False, verbose_name=_("内置集合"))
    created_at = models.DateTimeField(auto_now_add=True, verbose_name=_("创建时间"))

    class Meta:
        verbose_name_plural = _("智能集合")
        ordering = ['order', 'id']
