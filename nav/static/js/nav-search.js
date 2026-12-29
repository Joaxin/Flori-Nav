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

    function T(zh, en) {
        try {
            if (window.NavI18n && window.NavI18n.getLang && window.NavI18n.getLang() === 'en') return en;
        } catch (e) { /* 取不到语言就中文 */ }
        return zh;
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
    function pinyinEligible(w) { return window.navPinyinInitialEligible ? window.navPinyinInitialEligible(w) : /^[a-z0-9]+$/.test(w) && w.length >= 3; }

    // 与 stars-filter.js 的 navFilterHits 同口径:小写、多词 AND;首字母只在开关打开且 ≥3 个字母时参与
    function hitsOf(hay, initial, words) {
        var on = pinyinOn();
        for (var i = 0; i < words.length; i++) {
            var w = words[i];
            var hayHit = hay.indexOf(w) >= 0;
            var initialHit = on && pinyinEligible(w) && initial && initial.indexOf(w) >= 0;
            if (!hayHit && !initialHit) return false;
        }
        return true;
    }

    /* 卡片清单：优先用 stars-filter.js 的内存索引（hay 即 data-search），缺失时退回 DOM 扫描 */
    function cardPool() {
        var idx = window.navFilterIndex && window.navFilterIndex();
        if (idx && idx.items && idx.items.length) return idx.items;
        var out = [];
        $('.nav-hub [data-site-item]').each(function () {
            out.push({el: this, hay: String(this.getAttribute('data-search') || '').toLowerCase(),
                      initial: String(this.getAttribute('data-initial') || '')});
        });
        return out;
    }

    function findMatches(raw) {
        var words = String(raw || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
        if (!words.length) return [];
        var out = [];
        var seen = {};
        var pool = cardPool();
        for (var i = 0; i < pool.length && out.length < MAX_ROWS; i++) {
            var it = pool[i];
            var el = it.el;
            if (!hitsOf(it.hay, it.initial, words)) continue;
            var url = el.getAttribute('data-url') || '';
            // 同一个网址常被重复收录(手动加一次 + 内置种子里又一次),面板里并排三条一模一样的
            // 「Gemini / gemini.google.com」看着像 bug —— 这里按 URL 去重,保留库里第一条
            if (seen[url]) continue;
            seen[url] = 1;
            out.push({name: el.getAttribute('data-name') || '', url: url});
        }
        return out;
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
        rowEl('fas fa-earth-asia', '用 ' + eng + ' 搜索「' + q + '」', 'Enter', -1, 'nav-suggest__row--web').appendTo($frag);
        if (list.length) $('<div class="nav-suggest__sep">').appendTo($frag);   // 全网搜索 / 站内命中 之间留一条分界
        list.forEach(function (it, i) {
            rowEl('fas fa-globe', it.name, hostOf(it.url), i).appendTo($frag);
        });
        // 站内 0 命中 → ① 让 AI 从自己收藏的库里按意图捞站;② 再找外部候选(2026-12-18)
        if (!list.length && aiLibraryAvailable()) {
            $('<div class="nav-suggest__sep">').appendTo($frag);
            $('<button type="button" class="nav-suggest__row nav-suggest__row--ai" data-ai-library-search="1">')
                .append($('<i>').addClass('fas fa-magnifying-glass-chart'))
                .append($('<span class="nav-suggest__t">').text(T('从我的库里智能找「' + q + '」', 'Search my library for “' + q + '” with AI')))
                .append($('<span class="nav-suggest__u">').text(T('按用途匹配 · 会把站点清单发给 AI 接口', 'Match by intent · sends your site list to your AI endpoint')))
                .attr('title', T('会把站点的名称、网址、分类、标签和简介发送到你在设置里配置的 AI 接口', 'Sends each site\'s name, URL, category, tags and description to the AI endpoint configured in settings'))
                .appendTo($frag);
        }
        if (!list.length && aiFindAvailable()) {
            if (!aiLibraryAvailable()) $('<div class="nav-suggest__sep">').appendTo($frag);
            $('<button type="button" class="nav-suggest__row nav-suggest__row--ai" data-ai-find="1">')
                .append($('<i>').addClass('fas fa-wand-magic-sparkles'))
                .append($('<span class="nav-suggest__t">').text(T('让 AI 帮我找「' + q + '」', 'Ask AI to find “' + q + '”')))
                .append($('<span class="nav-suggest__u">').text(T('生成候选并测活', 'Generate & verify')))
                .appendTo($frag);
        }
        $('<div class="nav-suggest__hint">')
            .text(list.length ? '↑↓ 选择 · Enter 打开 · Esc 关闭' : '站内没有匹配,Enter 直接全网搜索')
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
                    ? T('从你的库里找到 ' + results.length + ' 个相关站点', results.length + ' related bookmark(s) in your library')
                    : T('AI 也没从你的库里找到相关站点', 'AI found no matching bookmark in your library')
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
                    .append($('<span class="nav-suggest__t">').text(T('让 AI 帮我找「' + q + '」', 'Ask AI to find “' + q + '”')))
                    .append($('<span class="nav-suggest__u">').text(T('生成候选并测活', 'Generate & verify')))
                    .appendTo($frag);
            }
            $('<div class="nav-suggest__hint">').text(T('点击结果直接打开 · Esc 关闭', 'Click to open · Esc to close')).appendTo($frag);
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
            $btn.find('.nav-suggest__u').text(T('正在翻你的库…', 'Searching your library…'));
            $.ajax({
                url: url, type: 'POST', contentType: 'application/json', timeout: 30000,
                headers: { 'X-CSRFToken': csrfToken() },
                data: JSON.stringify({ query: q }),
                success: function(res) {
                    if (seq !== aiSearchSeq) return;
                    if (!res || res.status !== 'ok') {
                        $btn.removeClass('is-busy').prop('disabled', false);
                        $btn.find('.nav-suggest__u').text((res && res.message) || T('智能找站失败，稍后再试', 'AI search failed'));
                        return;
                    }
                    renderAiLibraryResults(q, Array.isArray(res.results) ? res.results : []);
                },
                error: function(xhr) {
                    if (seq !== aiSearchSeq) return;
                    var msg = '';
                    try { msg = JSON.parse(xhr.responseText).message || ''; } catch (err) {}
                    $btn.removeClass('is-busy').prop('disabled', false);
                    $btn.find('.nav-suggest__u').text(msg || T('智能找站失败，稍后再试', 'AI search failed'));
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
