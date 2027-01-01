/* 超级搜索框：输入镜像进 stars-filter.js 的 #navSearch 管道（复用多词 AND / 标签 / 空分类隐藏），并弹出匹配面板。
   首行「用 X 搜索」，最多 6 个站内命中；打开站点走真实卡片 click（埋点/最近使用/子页一致），不另开 window.open。 */
(function () {
    'use strict';

    var MAX_ROWS = 6;
    var sel = -1;          // 当前高亮行:-1 = 第一行「用 X 搜索」
    var rows = [];         // [{url, name}]
    var rafId = 0;         // 面板重绘的合并帧
    var pendingValue = null;
    var aiSearchSeq = 0;   // 站内语义找站请求序号，防止旧响应覆盖新输入

    var $q = null, $form = null, $panel = null, $mirror = null;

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
    function aiFindAvailable() {
        if (window.NAV_GUEST_MODE || !document.getElementById('navAiModal')) return false;
        // 未配置 AI 时「增强型 AI 找站」静默隐藏;独立入口仍在 AI 菜单里(带未配置徽章)
        try { return !!(typeof NAV_SITE_URLS !== 'undefined' && NAV_SITE_URLS.aiConfigured); }
        catch (e) { return false; }
    }

    function csrfToken() {
        try {
            var row = document.cookie.split('; ').find(function (r) { return r.indexOf('csrftoken=') === 0; });
            if (row) return row.split('=')[1];
        } catch (e) {}
        var inp = document.querySelector('input[name=csrfmiddlewaretoken]');
        return inp ? inp.value : '';
    }
    function aiLibraryAvailable() {
        if (window.NAV_GUEST_MODE) return false;
        try { return !!(NAV_SITE_URLS.aiConfigured && NAV_SITE_URLS.aiSearch); }
        catch (e) { return false; }
    }
    function hostOf(url) {
        try { return String(url || '').replace(/^https?:\/\//i, '').replace(/\/.*$/, '').replace(/^www\./i, ''); }
        catch (e) { return ''; }
    }

    function pinyinOn() { return window.navPinyinSearchEnabled ? window.navPinyinSearchEnabled() : window.navStorageGet('navPinyinSearch') !== '0'; }

    /* 卡片清单：优先用 stars-filter.js 的内存索引（hay 即 data-search），缺失时退回 DOM 扫描 */
    function cardPool() {
        var idx = window.navFilterIndex && window.navFilterIndex();
        if (idx && idx.items && idx.items.length) return idx.items;
        var out = [];
        $('.nav-hub [data-site-item]').each(function () {
            var url = this.getAttribute('data-url') || '';
            out.push({el: this, hay: String(this.getAttribute('data-search') || '').toLowerCase(),
                      name: this.getAttribute('data-name') || '',
                      initial: String(this.getAttribute('data-initial') || '').toLowerCase(),
                      pinyin: String(this.getAttribute('data-pinyin') || '').toLowerCase(),
                      host: hostOf(url),
                      tags: [], usage: Number(this.getAttribute('data-usage')) || 0});
        });
        return out;
    }

    // 相关性排序（2026-12-31）：不再扫到前 6 条就停，而是全量打分后取前 6。
    // 打分公式在 stars-filter.js 的 navScoreItem 里（精确 > 前缀 > 域名/标签 > 全拼/首拼 > 全文 > 模糊，
    // 再乘使用热度加成），搜索建议与 Ctrl+K 命令面板共用同一套口径。
    function findMatches(raw) {
        var words = String(raw || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
        if (!words.length) return [];
        var pool = cardPool();
        var on = pinyinOn();
        var scored = [];
        var seenUrl = {};
        for (var i = 0; i < pool.length; i++) {
            var it = pool[i];
            var el = it.el;
            if (!el) continue;
            var sc = window.navScoreItem
                ? window.navScoreItem(it, words, {usePinyin: on})
                : ((it.hay || '').indexOf(words[0]) >= 0 ? 1 : 0);
            if (!sc) continue;
            var url = el.getAttribute('data-url') || '';
            if (!url) continue;
            // 同一个网址常被重复收录(手动加一次 + 内置种子里又一次)，按 URL 去重保留分数最高的那条
            if (seenUrl[url] !== undefined) {
                var prev = seenUrl[url];
                if (sc > prev.score) {
                    prev.score = sc; prev.name = el.getAttribute('data-name') || prev.name; prev.i = i;
                }
                continue;
            }
            var rec = {name: el.getAttribute('data-name') || '', url: url, score: sc, i: i};
            seenUrl[url] = rec;
            scored.push(rec);
        }
        scored.sort(function (a, b) { return b.score - a.score || a.i - b.i; });
        return scored.slice(0, MAX_ROWS).map(function (r) { return {name: r.name, url: r.url}; });
    }

    function rowEl(icon, title, meta, idx, extra) {
        var $row = $('<button type="button" class="nav-suggest__row">').attr('data-row', idx);
        if (extra) $row.addClass(extra);
        $('<i>').addClass(icon).appendTo($row);
        $('<span class="nav-suggest__t">').text(title).appendTo($row);
        if (meta) $('<span class="nav-suggest__u">').text(meta).appendTo($row);
        return $row;
    }

    function hide() {
        aiSearchSeq++;
        // 收起时取消还没画的那一帧:否则 blur 之后它会把面板又画出来
        if (rafId) { window.cancelAnimationFrame(rafId); rafId = 0; pendingValue = null; }
        rows = [];
        sel = -1;
        $panel.prop('hidden', true).empty();
        if ($q) $q.attr('aria-expanded', 'false');
    }

    function render(raw) {
        var q = String(raw || '').trim();
        if (!q) { hide(); return; }
        var list = findMatches(q);
        var eng = ($('#navEngineLabel').text() || 'Google').trim();
        rows = list;
        sel = -1;

        var $frag = $('<div>');
        rowEl('fas fa-earth-asia', T('search.web_engine', { engine: eng, query: q }, '用 {engine} 搜索「{query}」'), 'Enter', -1, 'nav-suggest__row--web').appendTo($frag);
        if (list.length) $('<div class="nav-suggest__sep">').appendTo($frag);   // 全网搜索 / 站内命中 之间留一条分界
        list.forEach(function (it, i) {
            rowEl('fas fa-globe', it.name, hostOf(it.url), i).appendTo($frag);
        });
        // 站内 0 命中 → ① 让 AI 从自己收藏的库里按意图捞站;② 再找外部候选(2026-12-18)
        if (!list.length && aiLibraryAvailable()) {
            $('<div class="nav-suggest__sep">').appendTo($frag);
            $('<button type="button" class="nav-suggest__row nav-suggest__row--ai nav-suggest__row--wrap" data-ai-library-search="1">')
                .append($('<i>').addClass('fas fa-magnifying-glass-chart'))
                .append($('<span class="nav-suggest__t">').text(T('search.library_intent', { query: q }, '从我的库里智能找「{query}」')))
                .append($('<span class="nav-suggest__u nav-suggest__u--wrap">').text(T('search.library_intent_hint', null, '按用途匹配 · 会把站点清单发给 AI 接口')))
                .attr('title', T('search.library_privacy_title', null, '会把站点的名称、网址、分类、标签和简介发送到你在设置里配置的 AI 接口'))
                .appendTo($frag);
        }
        if (!list.length && aiFindAvailable()) {
            if (!aiLibraryAvailable()) $('<div class="nav-suggest__sep">').appendTo($frag);
            $('<button type="button" class="nav-suggest__row nav-suggest__row--ai" data-ai-find="1">')
                .append($('<i>').addClass('fas fa-wand-magic-sparkles'))
                .append($('<span class="nav-suggest__t">').text(T('search.ai_find', { query: q }, '让 AI 帮我找「{query}」')))
                .append($('<span class="nav-suggest__u">').text(T('search.ai_find_hint', null, '生成候选并测活')))
                .appendTo($frag);
        }
        $('<div class="nav-suggest__hint">')
            .text(list.length ? T('search.hint_nav', null, '↑↓ 选择 · Enter 打开 · Esc 关闭') : T('search.hint_no_match', null, '站内没有匹配,Enter 直接全网搜索'))
            .appendTo($frag);

        $panel.empty().append($frag.children()).prop('hidden', false);
        $q.attr('aria-expanded', 'true');
    }

    function highlight(next) {
        var n = rows.length;
        // 循环:-1(全网搜索) → 0 .. n-1 → 回到 -1
        if (next > n - 1) sel = -1;
        else if (next < -1) sel = n - 1;
        else sel = next;
        $panel.find('[data-row]').removeClass('on');
        $panel.find('[data-row="' + sel + '"]').addClass('on');
    }

    function openSite(url) {
        var $card = null;
        $('.nav-hub [data-site-item]').each(function () {
            if (this.getAttribute('data-url') === url) {
                $card = $(this).find('a.site-card').first();
                return false;
            }
        });
        hide();
        if ($card && $card.length) $card.trigger('click');
        else if (url) { if (window.navOpenUrl) window.navOpenUrl(url); else window.open(url, '_blank', 'noopener'); }
    }

    $(function () {
        $q = $('#navEngineQ');
        $form = $('#navWebSearch');
        $panel = $('#navSuggest');
        $mirror = $('#navSearch');
        if (!$q.length || !$panel.length) return;

        /* 打字 → 镜像进站内过滤 + 弹面板；⚠️ IME 组合期间（拼音）跳过，compositionend 后再同步 */
        var composing = false;

        function sync(v) {
            if ($mirror.length) $mirror.val(v).trigger('input');
            scheduleRender(v);
        }
        // 面板重绘按帧合并:连打多个字符只画最后一帧,不会每个字符都重建一遍 DOM
        function scheduleRender(v) {
            pendingValue = v;
            if (rafId) return;
            rafId = window.requestAnimationFrame(function () {
                rafId = 0;
                var val = pendingValue;
                pendingValue = null;
                render(val == null ? $q.val() : val);
            });
        }
        // 键盘动作前先把还没画的这帧补上,避免 ↑↓/Enter 用到旧 rows
        function flushRender() {
            if (!rafId) return;
            window.cancelAnimationFrame(rafId);
            rafId = 0;
            var val = pendingValue;
            pendingValue = null;
            render(val == null ? $q.val() : val);
        }

        $q.on('compositionstart', function () { composing = true; });
        $q.on('compositionend', function () {
            composing = false;
            sync(this.value);
        });
        $q.on('input', function (e) {
            if (composing || (e.originalEvent && e.originalEvent.isComposing)) return;
            sync(this.value);
        });
        var blurHideTimer = 0;
        // 重新聚焦已有内容时把面板叫回来(和普通搜索引擎一致)
        $q.on('focus', function () {
            clearTimeout(blurHideTimer);
            blurHideTimer = 0;
            if (this.value.trim()) render(this.value);
        });
        $q.on('blur', function () {
            clearTimeout(blurHideTimer);
            blurHideTimer = setTimeout(function () {
                blurHideTimer = 0;
                if (document.activeElement !== $q[0]) hide();
            }, 140);
        });

        // 按下行时不能先失焦,否则 blur → hide 抢在 click 前面
        $panel.on('mousedown', function (e) { e.preventDefault(); });

        function openAiFinder(q) {
            var run = function () {
                if (typeof window.navAiOpen !== 'function') return false;
                var scene = document.getElementById('navAiScene');
                if (scene) scene.value = q;
                window.navAiOpen();
                return true;
            };
            if (run()) return;
            if (window.navLoadDeferred) window.navLoadDeferred();
            var tries = 0;
            var timer = setInterval(function () {
                if (run() || ++tries > 60) clearInterval(timer);
            }, 60);
        }
        // 站内语义捞站：字面 0 命中时调用 AI 从自己的站点里按用途挑，结果直接点开原卡片
        function renderAiLibraryResults(q, results) {
            rows = results.map(function (it) {
                return {url: it.url || '', name: it.name || hostOf(it.url)};
            });
            sel = -1;
            var $frag = $('<div>');
            $('<div class="nav-suggest__hint">').text(
                results.length
                    ? T('search.library_hit_n', { n: results.length }, '从你的库里找到 {n} 个相关站点')
                    : T('search.library_empty', null, 'AI 也没从你的库里找到相关站点')
            ).appendTo($frag);
            results.forEach(function (it, i) {
                var $row = $('<button type="button" class="nav-suggest__row nav-suggest__row--ai">')
                    .attr('data-ai-result', '1').attr('data-row', i).attr('data-url', it.url || '');
                $('<i>').addClass('fas fa-bookmark').appendTo($row);
                $('<span class="nav-suggest__t">').text(it.name || hostOf(it.url)).appendTo($row);
                $('<span class="nav-suggest__u">').text(it.reason || it.category || hostOf(it.url)).appendTo($row);
                $row.appendTo($frag);
            });
            if (!results.length) {
                $('<button type="button" class="nav-suggest__row nav-suggest__row--ai" data-ai-find="1">')
                    .append($('<i>').addClass('fas fa-wand-magic-sparkles'))
                    .append($('<span class="nav-suggest__t">').text(T('search.ai_find', { query: q }, '让 AI 帮我找「{query}」')))
                    .append($('<span class="nav-suggest__u">').text(T('search.ai_find_hint', null, '生成候选并测活')))
                    .appendTo($frag);
            }
            $('<div class="nav-suggest__hint">').text(T('search.result_hint', null, '点击结果直接打开 · Esc 关闭')).appendTo($frag);
            $panel.empty().append($frag.children()).prop('hidden', false);
            $q.attr('aria-expanded', 'true');
        }
        $panel.on('click', '[data-ai-library-search]', function (e) {
            e.preventDefault();
            e.stopPropagation();
            var q = String($q.val() || '').trim();
            if (!q) return;
            var url = '';
            try { url = NAV_SITE_URLS.aiSearch || ''; } catch (err) {}
            if (!url) return;
            var seq = ++aiSearchSeq;
            var $btn = $(this).addClass('is-busy').prop('disabled', true);
            $btn.find('.nav-suggest__u').text(T('search.library_loading', null, '正在翻你的库…'));
            $.ajax({
                url: url, type: 'POST', contentType: 'application/json', timeout: 30000,
                headers: { 'X-CSRFToken': csrfToken() },
                data: JSON.stringify({ query: q }),
                success: function(res) {
                    if (seq !== aiSearchSeq) return;
                    if (!res || res.status !== 'ok') {
                        $btn.removeClass('is-busy').prop('disabled', false);
                        $btn.find('.nav-suggest__u').text((res && res.message) || T('search.library_failed', null, '智能找站失败，稍后再试'));
                        return;
                    }
                    renderAiLibraryResults(q, Array.isArray(res.results) ? res.results : []);
                },
                error: function(xhr) {
                    if (seq !== aiSearchSeq) return;
                    var msg = '';
                    try { msg = JSON.parse(xhr.responseText).message || ''; } catch (err) {}
                    $btn.removeClass('is-busy').prop('disabled', false);
                    $btn.find('.nav-suggest__u').text(msg || T('search.library_failed', null, '智能找站失败，稍后再试'));
                }
            });
        });
        // AI 库内结果也带 data-row，点击与键盘 ↑↓/Enter 统一走上面 rows 的打开逻辑
        $panel.on('click', '[data-ai-find]', function (e) {
            e.preventDefault();
            e.stopPropagation();
            var q = String($q.val() || '').trim();
            hide();
            if (q) openAiFinder(q);
        });

        $panel.on('click', '[data-row]', function () {
            var idx = parseInt(this.getAttribute('data-row'), 10);
            if (idx < 0) {   // 「用 X 搜索」= 走表单默认动作
                hide();
                $form.trigger('submit');
                return;
            }
            if (rows[idx]) openSite(rows[idx].url);
        });

        // 键盘导航必须抢在 stars-filter.js 的「↑↓ 选卡」之前:它在目标节点上冒泡处理,
        // 这里用 document 捕获阶段 + stopPropagation,避免两套高亮同时动。
        document.addEventListener('keydown', function (e) {
            // 输入法候选窗开着时,↑↓ 是"选字"、Esc 是"取消这次输入"、Enter 是"确认候选词"。
            // 不判断就会把候选操作抢走(Esc 甚至会清空整个搜索框)。
            if (e.isComposing || e.keyCode === 229) return;
            if ($panel.prop('hidden') || document.activeElement !== $q[0]) return;
            flushRender();
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                e.stopPropagation();
                highlight(sel + (e.key === 'ArrowDown' ? 1 : -1));
            } else if (e.key === 'Enter') {
                // Shift+Enter 是「三开」快捷键:建议面板正开着也不能把它截成打开选中建议/隐藏面板(2026-12-26)
                if (e.shiftKey && window.navHotkeys && window.navHotkeys.match('searchTriple', e)) return;
                if (sel >= 0 && rows[sel]) {
                    e.preventDefault();
                    e.stopPropagation();
                    openSite(rows[sel].url);
                } else {
                    hide();   // 不选结果:交给表单,按当前引擎走全网搜索
                }
            } else if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                $q.val('');
                sync('');   // 站内过滤同步清空(走同一条镜像管道)
                hide();
            }
        }, true);

        // 懒加载补齐全部分类后，当前词的建议面板要用完整索引重画一次
        document.addEventListener('nav:all-loaded', function () {
            if ($q && $q.length && $q.val().trim() && document.activeElement === $q[0]) {
                render($q.val());
            }
        });

        document.addEventListener('click', function (e) {
            if (!$(e.target).closest('.nav-search-wrap').length) hide();
        });

        // 表单提交(点箭头 / 回车不选结果)→ 面板收起
        $form.on('submit', function () { hide(); });
    });
})();
