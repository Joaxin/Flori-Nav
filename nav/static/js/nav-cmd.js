/* 命令面板：Ctrl/Cmd+K 唤起，输入镜像进 #navSearch 复用站内搜索；结果先列命令再列命中站点。
   打开站点走真实卡片 click（点击埋点/子页逻辑一致）；↑↓ 选择、Enter 执行、Esc 关闭，输入法组合期间跳过。 */
(function () {
    'use strict';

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
        } catch (e) {}
        return i18nApply(zh, vars);
    }

    var MAX_SITES = 8;
    var pal = null, input = null, list = null, open = false;
    var rows = [];              // [{kind, cmd?, url?, name?, label?}]
    var sel = 0;
    var savedSearch = null;     // 打开面板前的 #navSearch 值,关闭时还原
    var composing = false;

    function hostOf(url) {
        try { return String(url || '').replace(/^https?:\/\//i, '').replace(/\/.*$/, '').replace(/^www\./i, ''); }
        catch (e) { return ''; }
    }
    function pinyinOn() {
        return window.navPinyinSearchEnabled ? window.navPinyinSearchEnabled()
            : window.navStorageGet('navPinyinSearch') !== '0';
    }
    function pinyinEligible(w) {
        return window.navPinyinInitialEligible ? window.navPinyinInitialEligible(w)
            : /^[a-z0-9]+$/.test(w) && w.length >= 2;
    }
    function openModalById(id) {
        var t = document.querySelector('[data-bs-target="#' + id + '"]');
        if (t) { t.click(); return; }
        var m = document.getElementById(id);
        if (m && window.bootstrap && bootstrap.Modal) bootstrap.Modal.getOrCreateInstance(m).show();
    }
    function nextTheme() {
        var order = ['default', 'paper', 'ink', 'study', 'aurora'];
        var cur = document.body.getAttribute('data-nav-theme') || 'default';
        var next = order[(order.indexOf(cur) + 1 + order.length) % order.length];
        if (window.navApplyTheme) window.navApplyTheme(next);
    }
    function nextColorMode() {
        var modes = ['auto', 'light', 'dark'];
        var cur = window.navStorageGet('navColorMode') || 'auto';
        if (modes.indexOf(cur) < 0) cur = 'auto';
        var next = modes[(modes.indexOf(cur) + 1) % modes.length];
        if (window.navSetColorMode) window.navSetColorMode(next);
        else {
            var b = document.querySelector('#navColorModeGroup [data-nav-color-mode="' + next + '"]');
            if (b) b.click();
        }
    }
    function nextLayout() {
        var order = ['card', 'icon', 'list', 'mag', 'min', 'cols'];
        var active = document.querySelector('#navQuickLayoutGroup .btn.active');
        var cur = active ? active.getAttribute('data-layout') : 'card';
        var next = order[(order.indexOf(cur) + 1 + order.length) % order.length];
        var btn = document.querySelector('#navQuickLayoutGroup [data-layout="' + next + '"]');
        if (btn) btn.click();
    }
    function randomRoam() {
        var idx = window.navFilterIndex && window.navFilterIndex();
        var pool = (idx && idx.items) || [];
        var visible = pool.filter(function (it) { return it.el && it.el.style.display !== 'none'; });
        var arr = visible.length ? visible : pool;
        if (!arr.length) return;
        var it = arr[Math.floor(Math.random() * arr.length)];
        var card = $(it.el).find('a.site-card').first();
        if (card.length) card.trigger('click');
    }

    function cmdTitle(c) { return c.titleKey ? T(c.titleKey, null, c.titleZh) : c.title; }
    function cmdHint(c) { return c.hintKey ? T(c.hintKey, null, c.hintZh) : (c.hint || ''); }

    function builtinCommands() {
        var defs = [
            {id: 'focus', icon: 'fa-magnifying-glass', titleKey: 'shortcuts.focus-search-box', titleZh: '聚焦搜索框', hint: window.navHotkeys ? window.navHotkeys.label('focusSearch') : '/',
             run: function () { var q = document.getElementById('navEngineQ'); if (q) { q.focus(); q.select(); } }},
            {id: 'add-site', icon: 'fa-plus', titleKey: 'card.add-site', titleZh: '添加站点', hintKey: 'cmd.add-site-hint', hintZh: '新建书签',
             when: function () { return !window.NAV_GUEST_MODE; },
             run: function () { openModalById('addSiteModal'); }},
            {id: 'link-test', icon: 'fa-vial', titleKey: 'card.check-links', titleZh: '链接测活', hintKey: 'cmd.link-test-hint', hintZh: '批量检测',
             run: function () { openModalById('linkTestModal'); }},
            {id: 'ai-find', icon: 'fa-wand-magic-sparkles', titleKey: 'menu.ai-site-finder', titleZh: 'AI 找网站', hintKey: 'cmd.ai-hint', hintZh: 'AI',
             when: function () { return typeof window.navAiOpen === 'function'; },
             run: function () { window.navAiOpen(); }},
            {id: 'ai-classify', icon: 'fa-layer-group', titleKey: 'menu.ai-categorize', titleZh: 'AI 分类', hintKey: 'cmd.ai-hint', hintZh: 'AI',
             when: function () { return typeof window.navAiClassifyOpen === 'function'; },
             run: function () { window.navAiClassifyOpen(); }},
            {id: 'basket', icon: 'fa-basket-shopping', titleKey: 'cmd.basket-title', titleZh: '打开体检篮', hintKey: 'settings.maintenance', hintZh: '维护',
             when: function () { return typeof window.navBasketOpen === 'function'; },
             run: function () { window.navBasketOpen(); }},
            {id: 'theme-next', icon: 'fa-palette', titleKey: 'cmd.theme-next', titleZh: '切换皮肤', hintKey: 'quick.appearance', hintZh: '外观',
             run: nextTheme},
            {id: 'mode-next', icon: 'fa-circle-half-stroke', titleKey: 'cmd.mode-next', titleZh: '切换明暗模式', hintKey: 'quick.appearance', hintZh: '外观',
             run: nextColorMode},
            {id: 'layout-next', icon: 'fa-table-cells-large', titleKey: 'cmd.layout-next', titleZh: '切换布局', hintKey: 'quick.appearance', hintZh: '外观',
             run: nextLayout},
            {id: 'random-roam', icon: 'fa-dice', titleKey: 'cmd.random-roam', titleZh: '随机漫游一个站点', hintKey: 'cmd.discover-hint', hintZh: '发现',
             run: randomRoam},
            {id: 'rag', icon: 'fa-comments', titleKey: 'menu.ai_rag', titleZh: '书签问答', hintKey: 'cmd.rag-hint', hintZh: '问书签 / 备注默认不外发',
             when: function () { return typeof window.navRagOpen === 'function'; },
             run: function () { window.navRagOpen(); }},
            {id: 'insights', icon: 'fa-stethoscope', titleKey: 'insights.title', titleZh: '目录体检与寻花周报', hintKey: 'menu.insights', hintZh: '体检 / 周报',
             when: function () { return typeof window.navInsightsOpen === 'function'; },
             run: function () { window.navInsightsOpen(); }},
            {id: 'clear-filters', icon: 'fa-broom', titleKey: 'cmd.clear-filters', titleZh: '清除搜索与筛选', hint: '',
             when: function () { return typeof window.navClearFilters === 'function'; },
             run: function () { window.navClearFilters(); }},
            {id: 'footprints', icon: 'fa-fire', titleKey: 'card.activity-heatmap', titleZh: '足迹热力图', hintKey: 'gm.local', hintZh: '本机',
             run: function () { if (window.navFootprint) window.navFootprint.openPanel(); }},
            {id: 'backup', icon: 'fa-file-export', titleKey: 'card.full-backup', titleZh: '整包备份', hintKey: 'gm.local', hintZh: '本机',
             run: function () { if (window.navBackup) window.navBackup.exportPack(); }},
            {id: 'restore', icon: 'fa-file-import', titleKey: 'menu.full-restore-local', titleZh: '整包恢复(本机)', hintKey: 'gm.local', hintZh: '本机',
             run: function () { if (window.navBackup) window.navBackup.restorePack(); }},
            {id: 'settings', icon: 'fa-gear', titleKey: 'quick.quick-settings', titleZh: '打开快捷设置', hint: '',
             run: function () { var b = document.getElementById('navSettingsToggle'); if (b) b.click(); }},
            {id: 'all-settings', icon: 'fa-sliders', titleKey: 'quick.all_settings', titleZh: '打开全部设置', hintKey: 'cmd.all-settings-hint', hintZh: '主题 / 布局 / 壁纸',
             run: function () { var b = document.getElementById('navOpenAllSettings'); if (b) b.click(); }},
            {id: 'fx', icon: 'fa-wand-magic-sparkles', titleKey: 'quick.background-effects', titleZh: '切换背景特效', hintKey: 'quick.appearance', hintZh: '外观',
             run: function () { if (window.navAppearance) window.navAppearance.toggleFx(); }},
            {id: 'ripple', icon: 'fa-hand-pointer', titleKey: 'appearance.click-ripple', titleZh: '切换点击波纹', hintKey: 'quick.appearance', hintZh: '外观',
             run: function () { if (window.navAppearance) window.navAppearance.toggleRipple(); }},
            {id: 'top', icon: 'fa-arrow-up', titleKey: 'common.back_to_top', titleZh: '回到顶部', hint: '',
             run: function () { window.scrollTo({top: 0, behavior: 'smooth'}); }}
        ];
        return defs.map(function (c) {
            return { id: c.id, icon: c.icon, title: cmdTitle(c), hint: cmdHint(c), run: c.run, when: c.when };
        });
    }

    // 极简注册口:给以后的懒加载模块(桌宠/AI/工具等)挂一条命令,不再改这里的内置数组。
    // 只收 {id, icon, title, hint, run, when};同 id 可覆盖已注册项,但不能顶掉内置命令。
    var registered = [];

    function cleanIcon(raw) {
        var s = String(raw || 'fa-gear').trim().replace(/^fa-/, '');
        return /^[a-z0-9-]+$/.test(s) ? s : 'gear';
    }

    function registerCommand(cmd) {
        if (!cmd || typeof cmd !== 'object' || typeof cmd.run !== 'function') return false;
        var id = String(cmd.id || '').trim();
        var title = String(cmd.title || '').trim();
        if (!id || !title) return false;
        var builtin = builtinCommands();
        for (var i = 0; i < builtin.length; i++) {
            if (builtin[i].id === id) return false;
        }
        var entry = {
            id: id,
            icon: cleanIcon(cmd.icon),
            title: title,
            hint: String(cmd.hint || ''),
            run: cmd.run,
            when: typeof cmd.when === 'function' ? cmd.when : null
        };
        for (var j = 0; j < registered.length; j++) {
            if (registered[j].id === id) { registered[j] = entry; return true; }
        }
        registered.push(entry);
        return true;
    }

    function unregisterCommand(id) {
        id = String(id || '').trim();
        for (var i = 0; i < registered.length; i++) {
            if (registered[i].id === id) { registered.splice(i, 1); return true; }
        }
        return false;
    }

    function commands() {
        var out = builtinCommands();
        for (var i = 0; i < registered.length; i++) {
            var c = registered[i];
            if (c.when) {
                try { if (!c.when()) continue; } catch (e) { continue; }
            }
            out.push(c);
        }
        return out;
    }

    function siteMatches(q) {
        var words = String(q || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
        if (!words.length) return [];
        var idx = window.navFilterIndex && window.navFilterIndex();
        var pool = (idx && idx.items) || [];
        var on = pinyinOn() && words.some(pinyinEligible);
        var scored = [], seen = {};
        for (var i = 0; i < pool.length; i++) {
            var it = pool[i];
            var el = it.el;
            if (!el) continue;
            var sc = window.navScoreItem ? window.navScoreItem(it, words, {usePinyin: on})
                : ((it.hay || '').indexOf(words[0]) >= 0 ? 1 : 0);
            if (!sc) continue;
            var url = el.getAttribute('data-url') || '';
            if (!url) continue;
            if (seen[url] !== undefined) continue;   // 同一网址重复收录时只留第一条
            seen[url] = 1;
            scored.push({kind: 'site', url: url, name: el.getAttribute('data-name') || url, score: sc, i: i});
        }
        scored.sort(function (a, b) { return b.score - a.score || a.i - b.i; });
        return scored.slice(0, MAX_SITES).map(function (r) { return {kind: 'site', url: r.url, name: r.name}; });
    }

    function matchCommands(q) {
        var words = String(q || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
        return commands().filter(function (c) {
            if (!words.length) return true;
            var hay = (c.title + ' ' + (c.hint || '') + ' ' + c.id).toLowerCase();
            for (var i = 0; i < words.length; i++) { if (hay.indexOf(words[i]) < 0) return false; }
            return true;
        });
    }

    function buildRows(q) {
        var out = [];
        var cmds = matchCommands(q);
        cmds.forEach(function (c) { out.push({kind: 'cmd', cmd: c}); });
        if (String(q || '').trim()) {
            out.push({kind: 'web', label: T('search.web_engine', { engine: (($('#navEngineLabel').text() || 'Google').trim()), query: q }, '用 {engine} 搜索「{query}」')});
            siteMatches(q).forEach(function (s) { out.push(s); });
        }
        return out;
    }

    function rowEl(r, i) {
        var d = document.createElement('button');
        d.type = 'button';
        d.className = 'nav-cmd__row';
        d.setAttribute('data-row', String(i));
        var ico = document.createElement('i');
        var icoCls = r.kind === 'cmd' ? String(r.cmd.icon || 'fa-gear')
            : r.kind === 'web' ? 'fa-earth-asia' : 'fa-globe';
        // 动态注册的命令图标经 cleanIcon() 剥掉了 fa- 前缀,内置命令还带着;统一补回
        if (icoCls.indexOf('fa-') !== 0) icoCls = 'fa-' + icoCls;
        ico.className = 'fas ' + icoCls;
        d.appendChild(ico);
        var t = document.createElement('span');
        t.className = 'nav-cmd__t';
        t.textContent = r.kind === 'cmd' ? r.cmd.title : (r.kind === 'web' ? r.label : r.name);
        d.appendChild(t);
        var h = document.createElement('span');
        h.className = 'nav-cmd__h';
        h.textContent = r.kind === 'cmd' ? (r.cmd.hint || '') : (r.kind === 'web' ? 'Enter' : hostOf(r.url));
        d.appendChild(h);
        return d;
    }

    function render(q) {
        rows = buildRows(q);
        sel = 0;
        list.textContent = '';
        if (!rows.length) {
            var empty = document.createElement('div');
            empty.className = 'nav-cmd__empty';
            empty.textContent = T('cmd.no-match', null, '没有匹配的命令或站点');
            list.appendChild(empty);
            return;
        }
        rows.forEach(function (r, i) { list.appendChild(rowEl(r, i)); });
        paint();
        list.scrollTop = 0;
    }

    function paint() {
        var nodes = list.querySelectorAll('[data-row]');
        for (var i = 0; i < nodes.length; i++) nodes[i].classList.toggle('on', i === sel);
        var cur = nodes[sel];
        if (cur && cur.scrollIntoView) cur.scrollIntoView({block: 'nearest'});
    }

    function close(restore) {
        if (!open) return;
        open = false;
        if (input) input.blur();   // 先还焦点,再 aria-hidden(否则 Chrome 报"焦点藏在隐藏层里")
        pal.classList.remove('show');
        pal.setAttribute('aria-hidden', 'true');
        document.body.classList.remove('nav-cmd-open');
        if (restore !== false && savedSearch != null) {
            var $s = $('#navSearch');
            // 只有真的被镜像改过才回写并重过滤,免得每次关面板都白跑一遍站内搜索(2026-12-26)
            if (($s.val() || '') !== savedSearch) $s.val(savedSearch).trigger('input');
        }
        savedSearch = null;
    }

    function openPanel() {
        if (open) { input.focus(); input.select(); return; }
        open = true;
        savedSearch = $('#navSearch').val() || '';
        pal.classList.add('show');
        pal.setAttribute('aria-hidden', 'false');
        document.body.classList.add('nav-cmd-open');
        document.dispatchEvent(new CustomEvent('nav:overlay-open'));
        input.value = '';
        render('');
        // 输入框拿焦点要在下一帧:否则同一个 Ctrl+K 的 keyup 还会落在原节点上
        setTimeout(function () { input.focus(); }, 0);
    }

    function execute(i) {
        var r = rows[i];
        if (!r) return;
        if (r.kind === 'cmd') { close(); if (r.cmd.run) r.cmd.run({close: close, open: openPanel}); return; }
        if (r.kind === 'web') {
            var q = input.value.trim();
            close();
            var $q = $('#navEngineQ'), old = $q.val();
            $q.val(q);
            $('#navWebSearch').trigger('submit');
            $q.val(old);
            return;
        }
        // 站点:走真实卡片 click,点击埋点跟着生效；子页入口在卡片胶囊上
        var card = null;
        $('[data-site-item]').each(function () {
            if (this.getAttribute('data-url') === r.url) {
                card = $(this).find('a.site-card').first();
                return false;
            }
        });
        close();
        if (card && card.length) card.trigger('click');
        else if (r.url) { if (window.navOpenUrl) window.navOpenUrl(r.url); else window.open(r.url, '_blank', 'noopener'); }
    }

    function syncMirror() {
        $('#navSearch').val(input.value).trigger('input');
    }

    function init() {
        pal = document.createElement('div');
        pal.id = 'navCmdPal';
        pal.className = 'nav-cmd';
        pal.setAttribute('aria-hidden', 'true');
        pal.innerHTML =
            '<div class="nav-cmd__backdrop" data-cmd-close></div>' +
            '<div class="nav-cmd__box" role="dialog" aria-modal="true" aria-label="' + T('shortcuts.command-palette', null, '命令面板') + '">' +
            '  <div class="nav-cmd__bar"><i class="fas fa-terminal"></i>' +
            '    <input id="navCmdInput" type="text" autocomplete="off" spellcheck="false" ' +
            '           placeholder="' + T('cmd.placeholder', null, '搜站点、跑命令…(Ctrl/Cmd+K)') + '" aria-label="' + T('cmd.input-aria', null, '命令面板输入') + '">' +
            '    <kbd>Esc</kbd></div>' +
            '  <div class="nav-cmd__list" id="navCmdList" role="listbox"></div>' +
            '  <div class="nav-cmd__foot">' + T('tip.select-enter-run-esc-c', null, '↑↓ 选择 · Enter 执行 · Esc 关闭') + '</div>' +
            '</div>';
        document.body.appendChild(pal);
        input = document.getElementById('navCmdInput');
        list = document.getElementById('navCmdList');

        // 占位符里的组合键跟着当前改键走(设置 → 快捷键 改完即时同步,不用刷新)
        function syncKeyHint() {
            if (!input) return;
            var hk = window.navHotkeys;
            var label = hk ? hk.label('command') : 'Ctrl/Cmd+K';
            input.setAttribute('placeholder', T('cmd.placeholder-hk', { label: label }, '搜站点、跑命令…({label})'));
        }
        syncKeyHint();
        document.addEventListener('nav:hotkeys-changed', syncKeyHint);

        input.addEventListener('compositionstart', function () { composing = true; });
        input.addEventListener('compositionend', function () { composing = false; syncMirror(); render(this.value); });
        input.addEventListener('input', function (e) {
            if (composing || (e.originalEvent && e.originalEvent.isComposing)) return;
            syncMirror();
            render(this.value);
        });

        pal.addEventListener('click', function (e) {
            if (e.target.closest('[data-cmd-close]')) { close(); return; }
            var row = e.target.closest('[data-row]');
            if (row) execute(parseInt(row.getAttribute('data-row'), 10));
        });

        document.addEventListener('keydown', function (e) {
            if (e.isComposing || e.keyCode === 229) return;
            // 2026-12-16:唤起组合键由 window.navHotkeys 决定(默认 Ctrl/Cmd+K,可在设置里改键或关闭)
            var hk = window.navHotkeys;
            var hit = hk ? hk.match('command', e)
                : ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && (e.key === 'k' || e.key === 'K'));
            if (hit) {
                e.preventDefault();
                e.stopPropagation();
                if (open) close(); else openPanel();
                return;
            }
            if (!open) return;
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                e.stopPropagation();
                if (!rows.length) return;
                sel = (sel + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length;
                paint();
            } else if (e.key === 'Enter') {
                e.preventDefault();
                e.stopPropagation();
                execute(sel);
            } else if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                e.stopImmediatePropagation();   // 同节点上的其它捕获监听(如 shim 的 Esc 出栈)也别再收到:面板关掉后 DOM 上类名已变,放过它会连着关背后弹窗(2026-12-26)
                close();
            }
        }, true);

        // 面板开着时点页面其它位置直接关(浏览器后退/切页不需要额外处理)
        document.addEventListener('click', function (e) {
            if (!open) return;
            if (!e.target.closest('#navCmdPal')) close();
        }, true);
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();

    window.navCmdPal = {
        open: openPanel,
        close: close,
        registerCommand: registerCommand,
        unregisterCommand: unregisterCommand
    };
})();
