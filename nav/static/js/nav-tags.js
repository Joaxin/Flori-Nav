/* R-23 标签前端词表 + 稳定哈希配色：从卡片收集标签生成 datalist 建议；同名标签按稳定哈希映射到主题强调色的同族档位（data-nav-tag-color / --nav-tag-c）。
   零网络、零存储、不改后端；经 NavWidgets 注册表挂载（或 __navWidgetQueue 兜底）。 */
(function () {
    'use strict';

    // --- 集中常量:公开键名 / 词表上限 / 调色板 ---

    // datalist 注入节点 id;标签输入 list= 指向它。
    var TAG_DATALIST_ID = 'navTagWordList';

    // 词表上限:只取当前页出现过的标签,频次降序、同频按词名稳定排序;
    // 上限封顶避免 datalist 过长影响建议下拉体验(60 条足够覆盖常用标签)。
    var MAX_SUGGEST_WORDS = 60;

    // 标签色只取主题强调色的同族三档:同一标签恒定一档,换主题整行一起走,不再出现彩色噪点。
    var TAG_VARIANTS = [
        {dh: 0, s: 1},
        {dh: 16, s: .8},
        {dh: -16, s: .64}
    ];

    var root = null;
    var mounted = false;
    var observer = null;
    var themeObserver = null;
    var datalist = null;
    var raf = 0;

    function i18nApply(tpl, vars) {
        if (!vars || tpl == null) return tpl;
        return String(tpl).replace(/\{(\w+)\}/g, function (_, n) {
            return Object.prototype.hasOwnProperty.call(vars, n) ? vars[n] : _;
        });
    }
    function T(key, vars, zh) {
        try {
            if (window.NavI18n) {
                var K = window.NavI18n.keyToZh;
                if (K && Object.prototype.hasOwnProperty.call(K, key)) {
                    if (window.NavI18n.getLang && window.NavI18n.getLang() === 'en') return window.NavI18n.tKw(key, vars);
                    return i18nApply(K[key], vars);
                }
            }
        } catch (e) { /* 取不到词典就中文回退 */ }
        return i18nApply(zh, vars);
    }

    /* ---------- 稳定哈希:FNV-1a 32-bit,纯字符串确定性映射 ---------- */

    function hashTag(name) {
        var hash = 0x811c9dc5;
        var str = String(name == null ? '' : name);
        for (var i = 0; i < str.length; i++) {
            hash ^= str.charCodeAt(i);
            hash = Math.imul(hash, 0x01000193);
        }
        return hash >>> 0;
    }

    /* ---------- 配色:读主题强调色,按变体档位派生 ---------- */

    function rgbToHsl(r, g, b) {
        r /= 255; g /= 255; b /= 255;
        var max = Math.max(r, g, b), min = Math.min(r, g, b);
        var l = (max + min) / 2, d = max - min, h = 0, s = 0;
        if (d) {
            s = d / (1 - Math.abs(2 * l - 1));
            if (max === r) h = ((g - b) / d) % 6;
            else if (max === g) h = (b - r) / d + 2;
            else h = (r - g) / d + 4;
            h *= 60;
            if (h < 0) h += 360;
        }
        return {h: h, s: s, l: l};
    }

    // 探针读 --nav-accent 的计算色,兼容 #hex / rgb() / 自定义皮肤。
    function accentHsl() {
        var probe = document.createElement('span');
        probe.style.cssText = 'position:absolute;left:-9999px;width:0;height:0;color:var(--nav-accent,#B23A2B)';
        document.body.appendChild(probe);
        var rgb = '';
        try { rgb = window.getComputedStyle(probe).color; } catch (e) { rgb = ''; }
        document.body.removeChild(probe);
        var m = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/.exec(rgb);
        if (!m) return {h: 8, s: .6, l: .43};
        return rgbToHsl(+m[1], +m[2], +m[3]);
    }

    // 标签名 → 同族档位;同一字符串恒等同档,色相与饱和度都从强调色派生。
    function colorFor(name) {
        var base = accentHsl();
        var v = TAG_VARIANTS[hashTag(name) % TAG_VARIANTS.length];
        var h = Math.round((base.h + v.dh + 360) % 360);
        var sat = Math.round(Math.min(Math.max(base.s * v.s, .18), .62) * 100);
        var lig = Math.round(Math.min(Math.max(base.l, .36), .5) * 100);
        return {hue: h, css: 'hsl(' + h + ' ' + sat + '% ' + lig + '%)'};
    }

    /* ---------- 词表收集:扫描卡片 data-tags JSON,兜底扫 chip 文本 ---------- */

    function collectWords() {
        var counts = new Map();
        var cards = document.querySelectorAll('[data-tags]');
        Array.prototype.forEach.call(cards, function (card) {
            var raw = card.getAttribute('data-tags');
            var parsed = [];
            try {
                parsed = JSON.parse(raw || '[]');
            } catch (e) {
                parsed = [];
            }
            if (!Array.isArray(parsed)) parsed = [];
            parsed.forEach(function (t) {
                var word = String(t == null ? '' : t).trim();
                if (word) counts.set(word, (counts.get(word) || 0) + 1);
            });
        });
        // 兜底:JSON 缺失时从 chip 文本补扫,避免漏词。
        var chips = document.querySelectorAll('.site-tagchip[data-tag]');
        Array.prototype.forEach.call(chips, function (chip) {
            var word = String(chip.getAttribute('data-tag') || '').trim();
            if (word) counts.set(word, (counts.get(word) || 0) + 1);
        });
        return counts;
    }

    function suggestWords() {
        var counts = collectWords();
        var words = Array.from(counts.keys());
        // 频次降序;同频按词名排序,结果稳定可复现。
        words.sort(function (a, b) {
            var ca = counts.get(b) - counts.get(a);
            return ca !== 0 ? ca : a.localeCompare(b, 'zh-Hans-CN');
        });
        return words.slice(0, MAX_SUGGEST_WORDS);
    }

    /* ---------- 配色:给 chip 写属性与 CSS 变量 ---------- */

    function paintChip(chip) {
        var name = String(chip.getAttribute('data-tag') || '').trim();
        if (!name) return;
        var c = colorFor(name);
        var hueText = String(c.hue);
        // 值未变时不写:本文件在 body 上挂了 childList/attribute 观察器,
        // 重复写同一属性会制造无意义的 mutation,极端时形成每帧自激。
        if (chip.getAttribute('data-nav-tag-color') !== hueText) {
            chip.setAttribute('data-nav-tag-color', hueText);
        }
        if (chip.style.getPropertyValue('--nav-tag-c') !== c.css) {
            chip.style.setProperty('--nav-tag-c', c.css);
        }
    }

    function paintAllChips() {
        var chips = document.querySelectorAll('.site-tagchip[data-tag]');
        Array.prototype.forEach.call(chips, paintChip);
    }

    /* ---------- datalist 注入(幂等) ---------- */

    function ensureDatalist() {
        if (!datalistExists()) {
            datalist = document.createElement('datalist');
            datalist.id = TAG_DATALIST_ID;
            datalist.setAttribute('aria-label', T('gt.tags-datalist-aria', null, '常用标签建议'));
            document.body.appendChild(datalist);
        } else {
            datalist = document.getElementById(TAG_DATALIST_ID);
        }
        refreshDatalist();
    }

    function datalistExists() {
        return !!document.getElementById(TAG_DATALIST_ID);
    }

    function refreshDatalist() {
        if (!datalist) return;
        var words = suggestWords();
        // 词表未变直接返回，避免清空重填触发 mutation → rAF 的 60fps 自激循环。
        var existing = Array.prototype.map.call(datalist.options, function (opt) {
            return opt.value;
        });
        if (existing.length === words.length && existing.every(function (word, i) {
            return word === words[i];
        })) return;
        while (datalist.firstChild) datalist.removeChild(datalist.firstChild);
        words.forEach(function (word) {
            var opt = document.createElement('option');
            opt.value = word;
            datalist.appendChild(opt);
        });
    }

    /* ---------- 给标签输入挂 list= 建议 ---------- */

    function bindTagInputs() {
        var inputs = document.querySelectorAll('.f-tags');
        Array.prototype.forEach.call(inputs, function (input) {
            if (input.getAttribute('list') !== TAG_DATALIST_ID) {
                input.setAttribute('list', TAG_DATALIST_ID);
            }
        });
    }

    /* ---------- 懒渲染兜底:观察卡片子树变化,重刷配色与词表 ---------- */

    function scheduleRefresh() {
        if (raf) return;
        raf = window.requestAnimationFrame(function () {
            raf = 0;
            paintAllChips();
            refreshDatalist();
            bindTagInputs();
        });
    }

    function startObserver() {
        if (typeof MutationObserver === 'undefined') return;
        observer = new MutationObserver(function () {
            scheduleRefresh();
        });
        observer.observe(document.body, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ['data-tag', 'data-tags']
        });
        // 换肤 / 换暗色 / 自定义皮肤改主色时整行重刷,标签色跟着强调色走。
        themeObserver = new MutationObserver(function () {
            scheduleRefresh();
        });
        themeObserver.observe(document.body, {attributes: true, attributeFilter: ['data-nav-theme', 'data-bs-theme']});
        themeObserver.observe(document.documentElement, {attributes: true, attributeFilter: ['data-bs-theme', 'style']});
    }

    function stopObserver() {
        if (observer) { observer.disconnect(); observer = null; }
        if (themeObserver) { themeObserver.disconnect(); themeObserver = null; }
        if (raf) { window.cancelAnimationFrame(raf); raf = 0; }
    }

    /* ---------- 挂载 / 卸载 ---------- */

    function mount() {
        if (mounted) return;
        paintAllChips();
        ensureDatalist();
        bindTagInputs();
        startObserver();
        mounted = true;
    }

    function unmount() {
        if (!mounted) return;
        stopObserver();
        if (datalist && datalist.parentNode) datalist.parentNode.removeChild(datalist);
        datalist = null;
        var inputs = document.querySelectorAll('.f-tags');
        Array.prototype.forEach.call(inputs, function (input) {
            input.removeAttribute('list');
        });
        var chips = document.querySelectorAll('.site-tagchip[data-nav-tag-color]');
        Array.prototype.forEach.call(chips, function (chip) {
            chip.removeAttribute('data-nav-tag-color');
            chip.style.removeProperty('--nav-tag-c');
        });
        mounted = false;
    }

    var descriptor = {
        id: 'nav-tags',
        name: 'R-23 标签词表与稳定配色',
        // 落点挂主容器;本组件不向该容器插入自有节点,只借选择器避开注册表
        // 对 body 的 el-busy 占用判定(与 nav-skin 互不抢落点)。
        selector: '.nav-container',
        priority: 40,
        mount: mount,
        unmount: unmount
    };

    /* 注册表协议:有注册表就 register;没有就进兜底队列,等注册表 drain。
       不实现第二套注册表;mount 本身幂等,重复调用不会挂出第二份 DOM。 */
    if (window.NavWidgets && typeof window.NavWidgets.register === 'function') {
        window.NavWidgets.register(descriptor);
    } else {
        window.__navWidgetQueue = window.__navWidgetQueue || [];
        window.__navWidgetQueue.push(descriptor);
    }

    // 暴露描述符供测试 / 集成层 drain 与核对;不做网络请求。
    window.__navTagsDescriptor = descriptor;
})();
