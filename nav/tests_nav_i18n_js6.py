# -*- coding: utf-8 -*-
"""第六批 JS 动态文案 key 化回归(2027-01-01,桌宠 4 文件)。

归属文件:
- ``js/pet-core.js``(右键菜单/点播弹窗/设置面板/养成状态/家底与等级/盲盒/捕捞/白噪音)
- ``js/pet-ai.js``(AI 聊天窗/快捷操作/余额/模型与分类/工具进度/确认动作)
- ``js/pet-weather.js``(天气气泡/24h 与七日卡片/预警/日出日落/推荐口播)
- ``js/pet-wxchip.js``(天气胶囊/码表/卡片同步)

契约:
- 闭包内本地 helper ``T(key, vars, zh)``:词典可用且 key 命中时,英文页走
  ``NavI18n.tKw``,中文页/无词典/未命中回退本地中文默认,``{name}`` 占位符本地插值。
- ``T(...)`` 引用(含动态表 key)全部收录进 ``KEYS`` 词条表。
- 残留裸写中文仅限下方允许清单:台词/语录/形态名/动画与表情包名/宜忌/节日祝福/
  命令回话/吃白饭相位台词/天气码表与匹配字/星期中文/上游数据/兜底城市/内部标识,
  以及数据表中与 i18n key 配对的中文回退默认。
"""

import json
import re
import shutil
import subprocess
import tempfile

from django.test import SimpleTestCase

from .tests_nav_common import static_text
from .tests_nav_i18n_cleanup import _key_entries

_I18N_JS = static_text('js/nav-i18n.js')

_MIGRATED = (
    'js/pet-core.js',
    'js/pet-ai.js',
    'js/pet-weather.js',
    'js/pet-wxchip.js',
)

# 形如 '域.词条' 的字面量(含动态查表 T(map[k], {}, zh) 用的 key)
_KEY_RE = re.compile(r"'([a-z][a-z0-9_]*(?:\.[a-z0-9_]+)+)'")
# Bootstrap 事件名(点号属框架事件,不是 i18n key)
_BOOTSTRAP_KEYS = {
    'hide.bs.modal', 'show.bs.modal', 'shown.bs.modal', 'shown.bs.tab',
    'hidden.bs.modal', 'show.bs.offcanvas', 'shown.bs.offcanvas',
    'hide.bs.offcanvas', 'hidden.bs.offcanvas',
}

_CJK = re.compile(r'[一-鿿]')

# 有意保留、不走 T 的中文(台词/数据/注释/码表/上游匹配字/兜底城市/数据回退默认)
_ALLOWED = {
    'js/pet-core.js': {
        ' 入住导航!',
        ' 分钟~',
        ' 周末愉快!',
        ' 啦!',
        ' 天,纪念日快乐!',
        '/吃',
        '/惊',
        '/懒',
        '/指令',
        '/挥',
        '/气',
        '/照镜',
        '/白饭',
        '/睡',
        '/笑',
        '/羞',
        '/舞',
        'Ctrl+K 一秒聚焦搜索框',
        'token给妈妈保管',
        '✨ 进化!我现在是「',
        '✨ 金色体色',
        '」啦(Lv.',
        '七夕,今晚有鹊桥',
        '万圣夜,要不要扮个小幽灵',
        '万站过尽,云淡风轻',
        '三球抛接',
        '下五子棋',
        '下午好,提神继续冲',
        '东张西望',
        '中午好,吃饱了再逛',
        '中秋快乐!赏月吃月饼',
        '中秋赏月吃月饼',
        '今天也一路成长中',
        '今天也很可爱',
        '今天收藏新网站了吗?',
        '今天是我们认识第 ',
        '今晚除夕!明天春节,提前年个吉祥',
        '休闲风',
        '优雅女仆舞',
        '传奇也要偶尔摸鱼',
        '传奇鲸',
        '传奇鲸标配',
        '伸个懒腰~',
        '余额',
        '余额-分文不剩',
        '余额-数金皱眉',
        '余额-袋空如洗',
        '余额-金袋叮当',
        '余额-钱袋如常',
        '余额-钱袋满溢',
        '你只管收藏,烂链有我',
        '侧身急躁跑',
        '假如给我三天多模态',
        '偷吃零食被抓住',
        '儿童节快乐!永葆童心',
        '元宵节,来碗汤圆',
        '元旦快乐!新的一年一起冲',
        '先养着吧',
        '写代码',
        '写福字',
        '冬至,记得吃饺子',
        '凭空生花',
        '分类又变好看了呢',
        '别急,一个一个来',
        '别戳了!再戳真生气了!',
        '动作点播弹窗解锁「✨ 稀有」组(蓝鲸现世/凭空生花/扑克魔术/鲸鱼吐泡泡)',
        '动物环绕',
        '劳动节快乐!放下活儿逛一逛',
        '厉害了我的鲸',
        '压力一只大肥鱼',
        '原地专心玩魔方',
        '原地小憩沉眠',
        '原地左转奔跑',
        '原地敲击桌面互动',
        '原地漂浮踏步',
        '原地跳跃抓碎头顶物品',
        '原地蹲下玩玩具汽车',
        '原地重力下蹲压缩',
        '双击我看看家底',
        '变鸽子',
        '可爱',
        '可爱宅舞',
        '吃Token',
        '吃冰淇淋融化',
        '吃午餐',
        '吃大闸蟹',
        '吃年糕',
        '吃早餐',
        '吃晚餐',
        '吃汤圆',
        '吃白饭',
        '吃白饭!',
        '吃白饭的大肥鱼',
        '吃粽子',
        '吃糖葫芦',
        '吃腊八粥',
        '吃西瓜',
        '吃重阳糕',
        '吃长寿面',
        '吃青团',
        '吃饭',
        '吃饭·碗饭',
        '吃饭团',
        '吃饱饱摸肚子',
        '吃饺子',
        '吓我一跳!',
        '吹气球',
        '吹笛子',
        '哈欠连天',
        '哎呀…',
        '哦鲸鲸',
        '哪来的电脑病毒',
        '哼!',
        '唔…醒了醒了',
        '啊呜~ 吃饱啦!',
        '嗨~',
        '嘘…我睡一会儿,点我就醒',
        '嘿嘿~',
        '回应',
        '回来啦!我等了 ',
        '国庆快乐!放假逛起来',
        '圣诞快乐!记得吃顿好的',
        '堆雪人',
        '壮年鲸',
        '夜深了,逛完早点休息',
        '大口吃零食',
        '大师这个区是什么意思',
        '大烧货',
        '大的药来了',
        '大的要来啦',
        '女仆屈膝礼仪',
        '好嘞~',
        '妇女节快乐!',
        '学霸风',
        '完蛋了把黄油删了',
        '宜保持微笑,忌皱眉头',
        '宜准时吃饭,忌忙到跳过',
        '宜出门走走,忌久坐不动',
        '宜动手做点小事,忌只想不做',
        '宜多喝热水,忌贪杯冰饮',
        '宜奖励自己一顿好的,忌将就',
        '宜少说多做,忌夸夸其谈',
        '宜开窗透气,忌空气不流通',
        '宜当面沟通,忌胡乱猜疑',
        '宜把事做完,忌半途而废',
        '宜整理心情,忌钻牛角尖',
        '宜早做计划,忌临阵磨枪',
        '宜早点收工,忌无限加班',
        '宜早睡早起,忌熬夜刷屏',
        '宜晒晒太阳,忌闷在屋里',
        '宜穿得舒服,忌将就形象',
        '宜给家人打电话,忌忙到忘记',
        '宜虚心请教,忌不懂装懂',
        '宜读几页书,忌刷短视频',
        '宜运动出汗,忌躺平一天',
        '导航如水,收放自如',
        '小幅度原地360度旋转展示',
        '小提琴演奏',
        '少年鲸',
        '就一碗',
        '就骚了怎么滴吧',
        '工作',
        '工作状态-原地踱步张望',
        '工作状态-垂头叹气冒汗',
        '工作状态-忙碌点按',
        '工作状态-思考冒泡',
        '工作状态-清点归档',
        '工作状态-雀跃庆祝',
        '幼鲸',
        '广州',
        '开心小跑',
        '开饭!',
        '开饭啦~',
        '待机',
        '待机呼吸休闲',
        '心情',
        '悠闲哼歌',
        '情人节,鲸鱼也要甜甜的',
        '愚人节,我今天说的话别全信哦',
        '我不更新你们用什么',
        '我出来啦~',
        '我去逛逛~',
        '我在哦~ 右键还有菜单',
        '我躲好了,点我出来~',
        '扑克魔术',
        '打瞌睡被惊醒',
        '找不到网站?上面大框直接搜',
        '抽陀螺',
        '拆礼物',
        '拉满松手,发射!',
        '拖我挪窝,甩一下也行',
        '挂在顶栏上啦,点我下来~',
        '插茱萸赏菊',
        '搜索引擎随时可以换',
        '摇扇纳凉',
        '撸猫',
        '收红包',
        '放孔明灯',
        '放河灯',
        '放烟花',
        '放风筝',
        '教师节快乐!',
        '整体换装试色',
        '整理收藏,即是整理心情',
        '新的死链?交给我',
        '无聊',
        '早上好!今天想逛点啥',
        '春节快乐!新年大吉',
        '是啊，吃什么',
        '晚上好,夜逛模式开启',
        '晨间刷牙',
        '有话快说,我忙着变强',
        '期待开饭',
        '植树节,种棵树吧',
        '欢迎新伙伴 ',
        '死掉了',
        '死链清完,神清气爽',
        '没事做,我先睡一觉,动动我就醒',
        '测活这种小事包在我身上',
        '海阔凭鲸跃',
        '涮火锅',
        '深度思考碎碎念',
        '深度睡眠',
        '点击回应-傲娇生气',
        '点击回应-元气挥手',
        '点击回应-害羞惊讶',
        '点击回应-开心跃动',
        '点击回应-挠痒咯咯笑',
        '点卡片角上的 ☆ 就能星标',
        '照镜子',
        '玩水枪',
        '玩游戏气急败坏',
        '玩耍',
        '用鲸鱼尾巴拍打地面',
        '电死你',
        '百年导航,此刻最静',
        '看我的!',
        '睡一会儿',
        '睡觉',
        '睡觉-开始',
        '睡觉-循环',
        '睡觉-起来',
        '碎碎念-发呆碎碎念',
        '碎碎念-对屏碎碎念',
        '碎碎念-擦桌碎碎念',
        '程序员节(1024),代码无 bug!',
        '稳了',
        '稳住,我们能赢',
        '穿针乞巧',
        '端午安康!',
        '精力',
        '绅士风',
        '给小鲸鱼镀一层金(纯滤镜,不换素材)',
        '腊八节,喝腊八粥啦',
        '舞狮头',
        '节日',
        '荡秋千',
        '萌化小幽灵',
        '蓝鲸现世',
        '蝴蝶蜜蜂环绕头顶开花',
        '螃蟹走路',
        '表演',
        '被吓一跳',
        '被落叶淹没',
        '被鼠标拖拽悬空反馈',
        '装点圣诞树',
        '要不直接骂他',
        '誓死践行开源精神',
        '讨糖南瓜灯',
        '设置里能换必应今日壁纸',
        '走路 / 拖拽',
        '起这么早,喝口水慢慢逛',
        '超大伸懒腰',
        '踢毽子',
        '轻快摇摆舞',
        '轻快记录',
        '还没睡呢~',
        '这导航被我整理得明明白白',
        '这批站质量不错',
        '重阳节,记得问候长辈',
        '钓着呢,别催~',
        '链接测活帮你扫死链',
        '除了调情没啥用',
        '骑木马',
        '鱼片有资源吗',
        '鲸鱼吐泡泡特效',
        '黎曼猜想没证明喵',
        '🎁 宝箱!里面是 30 分!',
        '🎁 宝箱里是一张藏宝图…我看看今天哪站你没逛过~',
        '🎁 宝箱里藏着一张表情包!',
        '🎉 升级!我现在是 Lv.',
        '🎓 学士帽',
        '🎣 去水边钓一会儿…',
        '🎣 抛竿中…嘘,有耐心',
        '🎨 菜单里能换主题皮肤',
        '🎩 礼帽',
        '🎬 稀有动作包',
        '🐟 钓到一条肥鱼!美餐一顿,+10 分',
        '👑 皇冠',
        '💨 空钩…今天鱼不咬,改天再来',
        '🔮 抽签中…',
        '🥾 只捞到一只旧靴子…谁扔的!',
        '🧢 棒球帽',
    },
    'js/pet-ai.js': {
        '一口一个',
        '一整碗!',
        '先吃这碗',
        '准备书签草稿',
        '准备切换主题',
        '分析分类结构',
        '分类',
        '吃白饭开始~',
        '吃饭·碗饭',
        '吃饭团',
        '吃饱啦!',
        '坐好等饭~',
        '对话',
        '开心小跑',
        '开饭开饭!',
        '快点快点!',
        '找网站',
        '抽检链接死活',
        '排查闲置站点',
        '期待开饭',
        '格式修复',
        '桌宠聊天',
        '看看站点统计',
        '碎碎念',
        '碗呢?碗呢?',
        '翻找书签',
        '还没吃完呢,排队~',
        '这碗归我~',
        '这顿值了~',
        '闻着味儿就来了~',
        '随机来一个站点',
        '饭团也不错~',
        '饭来了饭来了!',
        '香!',
        '🎲 随机站',
        '🏷 AI 分类',
        '📊 站点统计',
        '🔎 搜站',
        '🤖 AI 找站',
    },
    'js/pet-weather.js': {
        '一个好问题，已经是答案的一半。',
        '一次做好一件事，把它做到位。',
        '中度',
        '今天下的功夫，是明天的从容。',
        '优',
        '冰雹',
        '吃冰淇淋融化',
        '堆雪人',
        '多听少说，学到的东西会多出一倍。',
        '好奇心是学习的发动机。',
        '对自己有点耐心，成长本来就需要时间。',
        '广州',
        '新的世界~',
        '日一二三四五六',
        '有志者，事竟成。',
        '每天一小步，日积月累就是大进步。',
        '每天读一点，懂得就会超过多数人。',
        '种一棵树最好的时间是十年前，其次是现在。',
        '练习不求完美，但求日日有进。',
        '良',
        '萌化小幽灵',
        '被吓一跳',
        '语言的边界，就是我世界的边界。',
        '轻度',
        '这就帮你打开~',
        '这就翻出来~',
        '这种天气,我就这么待着~',
        '随身记笔记：忘掉的点子，等于丢掉的点子。',
        '雪',
        '雷',
        '雾',
        '风平浪静的海面练不出熟练的水手。',
    },
    'js/pet-wxchip.js': {
        '中雨',
        '中雪',
        '云',
        '冰雹',
        '冻毛毛雨',
        '冻雨',
        '基本晴',
        '大雨',
        '大雪',
        '小雨',
        '小雪',
        '局部多云',
        '广州',
        '强阵雨',
        '晴',
        '未知天象',
        '毛毛雨',
        '浓冻毛毛雨',
        '浓毛毛雨',
        '粒',
        '阴',
        '阵雨',
        '阵雪',
        '雨',
        '雪',
        '雪粒',
        '雷',
        '雷暴',
        '雷暴冰雹',
        '雾',
        '雾凇',
        '霾',
    },
}


def _strip_comments(src):
    out, i, n = [], 0, len(src)
    while i < n:
        if src[i:i + 2] == '//':
            j = src.find('\n', i)
            i = n if j < 0 else j
        elif src[i:i + 2] == '/*':
            j = src.find('*/', i + 2)
            i = n if j < 0 else j + 2
        else:
            out.append(src[i])
            i += 1
    return ''.join(out)


def _quoted_chinese(src):
    for m in re.finditer(r"(['\"])(.*?)\1", src, flags=re.S):
        if _CJK.search(m.group(2)):
            yield m.group(2)


class PetHelperTests(SimpleTestCase):
    """本地 T helper 形态在位:词典判存 / key 索引 / tKw / 占位符插值 / 中文回退。"""

    def test_helper_present_in_each_file(self):
        for rel in _MIGRATED:
            src = static_text(rel)
            self.assertIn('function T(key, vars, zh)', src, rel + ' 缺少本地 T helper')
            self.assertIn('function i18nApply(tpl, vars)', src, rel + ' 缺少 i18nApply 插值')
            self.assertIn('keyToZh', src, rel + ' helper 未走 key 索引')
            self.assertIn('tKw', src, rel + ' helper 未走 tKw 翻译')
            self.assertIn(r'replace(/\{(\w+)\}/g', src, rel + ' helper 未做 {name} 占位符插值')

    def test_no_old_inline_ai_helper_left(self):
        for rel in _MIGRATED:
            src = static_text(rel)
            self.assertNotRegex(src, r'function\s+petAiT\s*\(', rel + ' 残留旧 petAiT 内联 helper')
            self.assertNotIn('petAiIsEn', src, rel + ' 残留旧 petAiIsEn 判定')


class PetKeyCoverageTests(SimpleTestCase):
    """引用 key(含动态表)全部收录,中英非空。"""

    def setUp(self):
        self.entries = dict((k, (z, e)) for k, z, e in _key_entries(_I18N_JS))

    def test_every_referenced_key_exists(self):
        missing = []
        for rel in _MIGRATED:
            src = static_text(rel)
            for key in set(_KEY_RE.findall(src)):
                if key in _BOOTSTRAP_KEYS:
                    continue
                if key not in self.entries:
                    missing.append((rel, key))
        self.assertEqual(missing, [], 'JS 引用了未收录的 i18n key: %s' % missing)

    def test_referenced_keys_have_zh_and_en(self):
        bad = []
        for rel in _MIGRATED:
            src = static_text(rel)
            for key in set(_KEY_RE.findall(src)):
                if key in _BOOTSTRAP_KEYS:
                    continue
                if key in self.entries:
                    zh, en = self.entries[key]
                    if not zh.strip() or not en.strip():
                        bad.append((rel, key))
        self.assertEqual(bad, [], '词条中文/英文为空: %s' % bad)

    def test_sample_new_keys_present(self):
        for key in ('petcore.daily_report', 'petcore.cmd_list', 'petcore.group_work',
                    'petcore.vital_mood', 'petcore.shop_gold_name', 'petcore.shop_rare_desc',
                    'petai.task_site', 'petai.quick_random', 'petai.tool_running',
                    'petwx.day_week', 'petwx.aqi_tip_pm', 'petwx.weather_city'):
            self.assertIn(key, self.entries, '缺少词条: ' + key)


class PetResidualChineseTests(SimpleTestCase):
    """除允许清单外,不再残留裸写的用户可见中文 UI 文案。"""

    def test_no_bare_chinese_outside_allowlist(self):
        leftovers = {}
        for rel in _MIGRATED:
            src = _strip_comments(static_text(rel))
            allowed = _ALLOWED.get(rel, set())
            bad = []
            for line in src.splitlines():
                if not _CJK.search(line):
                    continue
                if 'T(' in line:
                    continue  # 该行中文属于 T 的中文回退默认
                for lit in _quoted_chinese(line):
                    if lit not in allowed:
                        bad.append(lit)
            if bad:
                leftovers[rel] = sorted(set(bad))
        self.assertEqual(leftovers, {}, '存在未 key 化的裸写中文文案: %s' % leftovers)


class PetRuntimeTests(SimpleTestCase):
    """node 沙箱:无词典回退中文;en 走词典取英文且占位符已插值。"""

    def _sandbox(self, lang):
        return (
            "var document = { cookie: 'nav_lang=%s', addEventListener: function () {}, "
            "readyState: 'complete', documentElement: { getAttribute: function () { return '' } }, "
            "body: null, getElementById: function () { return null } };\n"
            "var window = {};\n"
            "var localStorage = { getItem: function () { return null }, setItem: function () {} };\n"
            "var requestAnimationFrame = function () {};\n"
            "var MutationObserver = function () { this.observe = function () {} };\n"
        ) % lang

    def _extract_helper(self, src):
        def block(start):
            i = src.index('{', start)
            depth, j, n = 0, i, len(src)
            while j < n:
                c = src[j]
                if c == '{':
                    depth += 1
                elif c == '}':
                    depth -= 1
                    if depth == 0:
                        return j + 1
                j += 1
            return j
        a = src.index('function i18nApply')
        b = block(a)
        t = src.index('function T(', b)
        return src[a:block(t)]

    def test_runtime_falls_back_to_zh_without_dict(self):
        node = shutil.which('node')
        if not node:
            self.skipTest('node 不可用,跳过运行时校验')
        helper = self._extract_helper(static_text('js/pet-core.js'))
        probe = (
            "console.log(JSON.stringify({\n"
            "  report: T('petcore.daily_report', { sites: 5, stars: 2, clicks: 10, days: 3, signed: '(signed in today)' }, '📊 家底速报:{sites} 个站点 · 星标 {stars} · 累计打开 {clicks} 次 · 连签 {days} 天{signed}'),\n"
            "  list: T('petcore.cmd_list', { list: '/help /eat' }, '指令: {list}(直接打字发送即可)')\n"
            "}));"
        )
        with tempfile.TemporaryDirectory() as tmp:
            script = tmp + '/js6_zh.js'
            with open(script, 'w', encoding='utf-8') as fh:
                fh.write(self._sandbox('') + helper + '\n' + probe)
            out = subprocess.run([node, script], capture_output=True, text=True, timeout=30)
        self.assertEqual(out.returncode, 0, 'helper 运行时报错: ' + out.stderr)
        info = json.loads(out.stdout.strip().splitlines()[-1])
        self.assertIn('5', info['report'])
        self.assertIn('10', info['report'])
        self.assertNotIn('{sites}', info['report'])
        self.assertNotIn('{clicks}', info['report'])
        self.assertIn('/help /eat', info['list'])

    def test_runtime_resolves_en_via_dict(self):
        node = shutil.which('node')
        if not node:
            self.skipTest('node 不可用,跳过运行时校验')
        js = _I18N_JS.replace('window.NavI18n =', 'globalThis.NavI18n =')
        helper = self._extract_helper(static_text('js/pet-ai.js'))
        probe = (
            "console.log(JSON.stringify({\n"
            "  add: T('petai.action_add', { name: 'Demo', url: 'https://x.cn', category: 'Tools', subcat: '/dev' }),\n"
            "  day: T('petwx.day_week', { w: 'Mon' }),\n"
            "  pm: T('petwx.aqi_tip_pm', { v: 35 }),\n"
            "  running: T('petai.tool_running', { name: 'Searching bookmarks' })\n"
            "}));"
        )
        with tempfile.TemporaryDirectory() as tmp:
            script = tmp + '/js6_en.js'
            with open(script, 'w', encoding='utf-8') as fh:
                fh.write(self._sandbox('en') + js + '\nwindow.NavI18n = NavI18n;\n' + helper + '\n' + probe)
            out = subprocess.run([node, script], capture_output=True, text=True, timeout=30)
        self.assertEqual(out.returncode, 0, '词典运行时报错: ' + out.stderr)
        info = json.loads(out.stdout.strip().splitlines()[-1])
        self.assertIn('Demo', info['add'])
        self.assertIn('https://x.cn', info['add'])
        self.assertNotIn('{name}', info['add'])
        self.assertNotIn('{url}', info['add'])
        self.assertEqual(info['day'], 'Day Mon')
        self.assertIn('35', info['pm'])
        self.assertNotIn('{v}', info['pm'])
        self.assertIn('Searching bookmarks', info['running'])
