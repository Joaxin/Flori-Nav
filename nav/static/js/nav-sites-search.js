/* 顶部搜索：搜索引擎管理 / Bang 前缀 / 搜索提交（拆分自 nav-sites.js，2026-12-19）。
   共享入口：window.navToast、window.NavSitesBridge.navHistorySave。 */
jQuery(function ($) {
    'use strict';
    const B = window.NavSitesBridge || {};
    function showToast(msg, action) { if (window.navToast) window.navToast(msg, action); }
    function navHistorySave(q) { if (B.navHistorySave) B.navHistorySave(q); }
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
    // 顶部搜索引擎框:引擎选择记住在本机,{query} 占位替换后新标签页打开
    const $engineSel = $('#navEngineSel');
    const ENGINE_KEY = 'navEngines';
    function navEnginesGet() {
        try { const a = JSON.parse(window.navStorageGet(ENGINE_KEY) || '[]'); return Array.isArray(a) ? a : []; }
        catch (e) { return []; }
    }
    const ENGINE_HIDDEN_KEY = 'navEngineHiddenV1';
    const ENGINE_DEFAULTS_KEY = 'navEngineDefaultsV2';
    // 2026-11-28:这几家默认收进「管理搜索引擎」,不占顶部下拉;用户勾选后可恢复。
    const ENGINE_DEFAULT_HIDDEN = [
        'https://duckduckgo.com/?q={query}',
        'https://www.perplexity.ai/search?q={query}',
        'https://www.sogou.com/web?query={query}',
        'https://www.so.com/s?q={query}',
        'https://quark.sm.cn/s?q={query}'
    ];
    function navEngineHiddenGet() {
        let raw = null;
        try { raw = window.navStorageGet(ENGINE_HIDDEN_KEY); } catch (e) { raw = null; }
        if (raw === null) {
            // 首次使用:默认把非高频引擎收起来,并落盘,之后用户勾选就按用户的来
            navEngineHiddenSet(ENGINE_DEFAULT_HIDDEN);
            try { localStorage.setItem(ENGINE_DEFAULTS_KEY, '1'); } catch (e) {}
            return ENGINE_DEFAULT_HIDDEN.slice();
        }
        let stored = [];
        try {
            const a = JSON.parse(raw);
            stored = Array.isArray(a) ? a.filter(function (u) { return typeof u === 'string'; }) : [];
        } catch (e) { stored = []; }
        // 旧版本已经写过 navEngineHiddenV1(可能是空数组):一次性并入新的默认隐藏项
        if (!window.navStorageGet(ENGINE_DEFAULTS_KEY)) {
            const merged = stored.slice();
            ENGINE_DEFAULT_HIDDEN.forEach(function (u) { if (merged.indexOf(u) < 0) merged.push(u); });
            navEngineHiddenSet(merged);
            try { localStorage.setItem(ENGINE_DEFAULTS_KEY, '1'); } catch (e) {}
            return merged;
        }
        return stored;
    }
    function navEngineHiddenSet(list) {
        const uniq = [];
        (list || []).forEach(function (u) { if (typeof u === 'string' && uniq.indexOf(u) < 0) uniq.push(u); });
        try { localStorage.setItem(ENGINE_HIDDEN_KEY, JSON.stringify(uniq)); } catch (e) {}
    }
    function navAllEngItems() {
        return $('#navEngineMenu .dropdown-item[data-url]').toArray();
    }
    function navVisibleEngItems() {
        return navAllEngItems().filter(function (el) { return !el.classList.contains('d-none'); });
    }
    function navEngineKeepOne(hidden) {
        const all = navAllEngItems().map(function (el) { return String(el.dataset.url || ''); }).filter(Boolean);
        const visible = all.filter(function (u) { return hidden.indexOf(u) < 0; });
        if (all.length && !visible.length) return hidden.filter(function (u) { return u !== all[0]; });
        return hidden;
    }
    function navEngineSelectFirstVisible() {
        const items = navVisibleEngItems();
        if (items.length) navEngineSelect(String(items[0].dataset.url || ''));
    }
    function navEngineEnsureSelection() {
        const cur = String($engineSel.val() || '');
        if (cur && navVisibleEngItems().some(function (el) { return el.dataset.url === cur; })) return;
        navEngineSelectFirstVisible();
    }
    function renderEngManageList() {
        const $list = $('#engCustomList').empty();
        const all = navAllEngItems();
        const hidden = navEngineHiddenGet();
        if (!all.length) { $list.append('<div class="text-muted">' + T('eng.no-engines', null, '暂无引擎') + '</div>'); return; }
        all.forEach(function (el) {
            const url = String(el.dataset.url || '');
            const name = String(el.dataset.name || url);
            const custom = el.classList.contains('eng-custom');
            const visible = hidden.indexOf(url) < 0;
            const $row = $('<div class="d-flex align-items-center gap-2 py-1 border-bottom">');
            const $cb = $('<input type="checkbox" class="form-check-input eng-visible">')
                .attr('data-url', url).prop('checked', visible)
                .prop('disabled', visible && navVisibleEngItems().length === 1);
            $row.append($cb);
            const $chip = $('<span class="eng-chip" aria-hidden="true">');
            paintEngChip($chip[0], name, url);
            $row.append($chip);
            $row.append($('<span class="flex-grow-1 text-truncate">').text(name));
            $row.append($('<span class="badge text-bg-light">').text(custom ? T('quick.custom', null, '自定义') : T('eng.builtin', null, '内置')));
            if (custom) {
                $('<button type="button" class="btn btn-sm btn-outline-danger py-0 px-1 eng-del">×</button>')
                    .attr('data-url', url).appendTo($row);
            }
            $list.append($row);
        });
        const shown = all.length - hidden.filter(function (u) { return all.some(function (el) { return el.dataset.url === u; }); }).length;
        $('#engVisibleHint').text(T('eng.visible-count', { shown: shown, total: all.length }, '显示 {shown} / {total}，至少保留一个'));
    }
    function applyEngineVisibility() {
        const before = navEngineHiddenGet();
        let hidden = navEngineKeepOne(before);
        if (hidden.length !== before.length) navEngineHiddenSet(hidden);
        navAllEngItems().forEach(function (el) {
            el.classList.toggle('d-none', hidden.indexOf(String(el.dataset.url || '')) >= 0);
        });
        renderEngManageList();
    }
    function navEnginesSet(list) {
        try { localStorage.setItem(ENGINE_KEY, JSON.stringify(list)); } catch (e) {}
        renderEngOptions();
    }
    function renderEngOptions() {
        // 本机上次选的引擎优先于服务端默认值；否则自定义引擎每次刷新都会被 Google 顶回去。
        const cur = String(window.navStorageGet('navSearchEngine') || $engineSel.val() || '');
        const $menu = $('#navEngineMenu');
        $menu.find('.dropdown-item[data-url]').each(function() {
            paintEngChip(this.querySelector('.eng-chip'), this.getAttribute('data-name'), this.getAttribute('data-url'));
        });
        $menu.find('.eng-custom').remove();
        // 自定义引擎插在「分隔线 + 添加搜索引擎」之前(2026-11-13):
        // 直接 append 会落到菜单最后一行「+ 添加搜索引擎」的下面,顺序看起来像内置项被截断
        const $tail = $menu.find('.dropdown-divider').first();
        navEnginesGet().forEach(function(en) {
            const $item = $('<button type="button" class="dropdown-item eng-custom">')
                .attr('data-url', en.url).attr('data-name', en.name || en.url)
                .append('<span class="eng-chip" aria-hidden="true"></span>')
                .append($('<span>').text(en.name || en.url));
            paintEngChip($item.find('.eng-chip')[0], en.name || en.url, en.url);
            if ($tail.length) $item.insertBefore($tail); else $item.appendTo($menu);
        });
        applyEngineVisibility();
        if (cur && navVisibleEngItems().some(function (el) { return el.dataset.url === cur; })) navEngineSelect(cur);
        else navEngineEnsureSelection();
    }
    // 引擎徽章：每引擎一颗首字母色块，内置四家用品牌色，自定义用域名首字母 + 中性灰；不依赖外网 favicon。
    const NAV_ENG_BADGE = {
        google: { t: 'G', bg: '#4285f4' },
        bing: { t: 'B', bg: '#0c59a4' },
        duckduckgo: { t: 'D', bg: '#de5833' },
        '百度': { t: '百', bg: '#2932e1' },
        baidu: { t: '百', bg: '#2932e1' },
        perplexity: { t: 'P', bg: '#1fb8cd' },
        '搜狗': { t: '搜', bg: '#ff6a00' },
        sogou: { t: '搜', bg: '#ff6a00' },
        '360 搜索': { t: '360', bg: '#1a9e57' },
        '360': { t: '360', bg: '#1a9e57' },
        '夸克': { t: '夸', bg: '#5a5cff' },
        quark: { t: '夸', bg: '#5a5cff' },
        yandex: { t: 'Я', bg: '#fc3f1d' },
    };
    function navEngBadge(name) {
        const raw = String(name || '').trim();
        const key = raw.toLowerCase();
        const hit = NAV_ENG_BADGE[key] || NAV_ENG_BADGE[raw];
        if (hit) return hit;
        const first = (raw.match(/[A-Za-z0-9\u4e00-\u9fa5]/) || ['?'])[0];
        const palette = ['#6b7280', '#0f766e', '#7c3aed', '#b45309', '#be123c', '#1d4ed8'];
        let h = 0;
        for (let i = 0; i < raw.length; i++) h = (h * 31 + raw.charCodeAt(i)) % palette.length;
        return { t: first.toUpperCase(), bg: palette[h] };
    }
    // 2026-12-12:内置引擎用官方/品牌矢量图形，统一放进白色小圆角底；自定义引擎仍走首字母兜底。
    // 只在这里放可信的静态 SVG；自定义引擎仍走首字母兜底，避免把用户输入塞进 innerHTML。
    const NAV_ENG_ICONS = {
        google: '<svg viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.611 20.083H42V20H24v8h11.303c-1.649 4.657-6.08 8-11.303 8-6.627 0-12-5.373-12-12s5.373-12 12-12c3.059 0 5.842 1.154 7.961 3.039l5.657-5.657C34.046 6.053 29.268 4 24 4 12.955 4 4 12.955 4 24s8.955 20 20 20 20-8.955 20-20c0-1.341-.138-2.65-.389-3.917z"/><path fill="#FF3D00" d="m6.306 14.691 6.571 4.819C14.655 15.108 18.961 12 24 12c3.059 0 5.842 1.154 7.961 3.039l5.657-5.657C34.046 6.053 29.268 4 24 4 16.318 4 9.656 8.337 6.306 14.691z"/><path fill="#4CAF50" d="M24 44c5.166 0 9.86-1.977 13.409-5.192l-6.19-5.238C29.211 35.091 26.715 36 24 36c-5.202 0-9.619-3.317-11.283-7.946l-6.522 5.025C9.505 39.556 16.227 44 24 44z"/><path fill="#1976D2" d="M43.611 20.083H42V20H24v8h11.303c-.792 2.237-2.231 4.166-4.087 5.571l6.19 5.238C36.971 39.205 44 34 44 24c0-1.341-.138-2.65-.389-3.917z"/></svg>',
        bing: '<svg viewBox="0 0 32 32" aria-hidden="true"><defs><linearGradient id="bingGrad" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#00B7C3"/><stop offset="1" stop-color="#0B5CAD"/></linearGradient></defs><path fill="url(#bingGrad)" d="m4.807 0 6.391 2.25v22.495l9.005-5.193-4.411-2.073-2.786-6.932 14.188 4.984v7.245L11.204 32l-6.396-3.563z"/></svg>',
        baidu: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="#2932E1" d="M9.154 0C7.71 0 6.54 1.658 6.54 3.707c0 2.051 1.171 3.71 2.615 3.71 1.446 0 2.614-1.659 2.614-3.71C11.768 1.658 10.6 0 9.154 0zm7.025.594C14.86.58 13.347 2.589 13.2 3.927c-.187 1.745.25 3.487 2.179 3.735 1.933.25 3.175-1.806 3.422-3.364.252-1.555-.995-3.364-2.362-3.674a1.218 1.218 0 0 0-.261-.03zM3.582 5.535a2.811 2.811 0 0 0-.156.008c-2.118.19-2.428 3.24-2.428 3.24-.287 1.41.686 4.425 3.297 3.864 2.617-.561 2.262-3.68 2.183-4.362-.125-1.018-1.292-2.773-2.896-2.75zm16.534 1.753c-2.308 0-2.617 2.119-2.617 3.616 0 1.43.121 3.425 2.988 3.362 2.867-.063 2.553-3.238 2.553-3.988 0-.745-.62-2.99-2.924-2.99zm-8.264 2.478c-1.424.014-2.708.925-3.323 1.947-1.118 1.868-2.863 3.05-3.112 3.363-.25.309-3.61 2.116-2.864 5.42.746 3.301 3.365 3.237 3.365 3.237s1.93.19 4.171-.31c2.24-.495 4.17.123 4.17.123s5.233 1.748 6.665-1.616c1.43-3.364-.808-5.109-.808-5.109s-2.99-2.306-4.736-4.798c-1.072-1.665-2.348-2.268-3.528-2.257zm-2.234 3.84l1.542.024v8.197H7.758c-1.47-.291-2.055-1.292-2.13-1.462-.072-.173-.488-.976-.268-2.343.635-2.049 2.447-2.196 2.447-2.196h1.81zm3.964 2.39v3.881c.096.413.612.488.612.488h1.614v-4.343h1.689v5.782h-3.915c-1.517-.39-1.59-1.465-1.59-1.465v-4.317zm-5.458 1.147c-.66.197-.978.708-1.05.928-.076.22-.247.78-.1 1.269.294 1.095 1.248 1.144 1.248 1.144h1.37v-3.34z"/></svg>',
        yandex: '<svg viewBox="0 0 256 512" aria-hidden="true"><path fill="#FC3F1D" d="M153.1 315.8 65.7 512H2l96-209.8c-45.1-22.9-75.2-64.4-75.2-141.1C22.7 53.7 90.8 0 171.7 0H254v512h-55.1V315.8h-45.8zm45.8-269.3h-29.4c-44.4 0-87.4 29.4-87.4 114.6 0 82.3 39.4 108.8 87.4 108.8h29.4V46.5z"/></svg>',
        duckduckgo: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="#DE5833" d="M12 0C5.37 0 0 5.37 0 12s5.37 12 12 12 12-5.37 12-12S18.63 0 12 0zm0 .984C18.083.984 23.016 5.916 23.016 12S18.084 23.016 12 23.016.984 18.084.984 12C.984 5.917 5.916.984 12 .984zm0 .938C6.434 1.922 1.922 6.434 1.922 12c0 4.437 2.867 8.205 6.85 9.55-.237-.82-.776-2.753-1.6-6.052-1.184-4.741-2.064-8.606 2.379-9.813.047-.011.064-.064.03-.093-.514-.467-1.382-.548-2.233-.38a.06.06 0 0 1-.07-.058c0-.011 0-.023.011-.035.205-.286.572-.507.822-.64a1.843 1.843 0 0 0-.607-.335c-.059-.022-.059-.12-.006-.144.006-.006.012-.012.024-.012 1.749-.233 3.586.292 4.49 1.448.011.011.023.017.035.023 2.968.635 3.509 4.837 3.328 5.998a9.607 9.607 0 0 0 2.346-.576c.746-.286 1.008-.222 1.101-.053.1.193-.018.513-.28.81-.496.567-1.393 1.01-2.974 1.137-.546.044-1.029.024-1.445.006-.789-.035-1.339-.059-1.633.39-.192.298-.041.998 1.487 1.22 1.09.157 2.078.047 2.798-.034.643-.07 1.073-.118 1.172.069.21.402-.996 1.207-3.066 1.224-.158 0-.315-.006-.467-.011-1.283-.065-2.227-.414-2.816-.735a.094.094 0 0 1-.035-.017c-.105-.059-.31.045-.188.267.07.134.444.478 1.004.776-.058.466.087 1.184.338 2l.088-.016c.041-.009.087-.019.134-.025.507-.082.775.012.926.175.717-.536 1.913-1.294 2.03-1.154.583.694.66 2.332.53 2.99-.004.012-.017.024-.04.035-.274.117-1.783-.296-1.783-.511-.059-1.075-.26-1.173-.493-1.225h-.156c.006.006.012.018.018.03l.052.12c.093.257.24 1.063.13 1.26-.112.199-.835.297-1.284.303-.443.006-.543-.158-.637-.408-.07-.204-.103-.675-.103-.95a.857.857 0 0 1 .012-.216c-.134.058-.333.193-.397.281-.017.262-.017.682.123 1.149.07.221-1.518 1.164-1.74.99-.227-.181-.634-1.952-.459-2.67-.187.017-.338.075-.42.191-.367.508.093 2.933.582 3.248.257.169 1.54-.553 2.176-1.095.105.145.305.158.553.158.326-.012.782-.06 1.103-.158.192.45.423.972.613 1.388 4.47-1.032 7.803-5.037 7.803-9.82 0-5.566-4.512-10.078-10.078-10.078zm1.791 5.646c-.42 0-.678.146-.795.332-.023.047.047.094.094.07.14-.075.357-.161.701-.156.328.006.516.09.67.159l.023.01c.041.017.088-.03.059-.065-.134-.18-.332-.35-.752-.35zm-5.078.198a1.24 1.24 0 0 0-.522.082c-.454.169-.67.526-.67.76 0 .051.112.057.141.011.081-.123.21-.31.617-.478.408-.17.73-.146.951-.094.047.012.083-.041.041-.07a.989.989 0 0 0-.558-.211zm5.434 1.423a.651.651 0 0 0-.655.647.652.652 0 0 0 1.307 0 .646.646 0 0 0-.652-.647zm.283.262h.008a.17.17 0 0 1 .17.17c0 .093-.077.17-.17.17a.17.17 0 0 1-.17-.17c0-.09.072-.165.162-.17zm-5.358.076a.752.752 0 0 0-.758.758c0 .42.338.758.758.758s.758-.337.758-.758a.756.756 0 0 0-.758-.758zm.328.303h.01c.112 0 .2.089.2.2 0 .11-.088.197-.2.197a.195.195 0 0 1-.197-.198c0-.107.082-.194.187-.199z"/></svg>',
        perplexity: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="#1FB8CD" d="M22.3977 7.0896h-2.3106V.0676l-7.5094 6.3542V.1577h-1.1554v6.1966L4.4904 0v7.0896H1.6023v10.3976h2.8882V24l6.932-6.3591v6.2005h1.1554v-6.0469l6.9318 6.1807v-6.4879h2.8882V7.0896zm-3.4657-4.531v4.531h-5.355l5.355-4.531zm-13.2862.0676 4.8691 4.4634H5.6458V2.6262zM2.7576 16.332V8.245h7.8476l-6.1149 6.1147v1.9723H2.7576zm2.8882 5.0404v-3.8852h.0001v-2.6488l5.7763-5.7764v7.0111l-5.7764 5.2993zm12.7086.0248-5.7766-5.1509V9.0618l5.7766 5.7766v6.5588zm2.8882-5.0652h-1.733v-1.9723L13.3948 8.245h7.8478v8.087z"/></svg>',
        sogou: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="#FB6022" d="M16.801 22.74L17.79 24c1.561-.676 2.926-1.62 4.051-2.851l-.946-1.318c-1.11 1.289-2.475 2.279-4.08 2.909h-.014zM12 22.199c-5.775 0-10.455-4.619-10.455-10.35C1.545 6.15 6.225 1.53 12 1.53s10.456 4.65 10.456 10.35c0 2.55-.946 4.891-2.507 6.69l.945 1.261C22.801 17.729 24 14.939 24 11.88 24 5.295 18.63 0 12 0S0 5.311 0 11.85c0 6.57 5.37 11.88 12 11.88 1.71 0 3.33-.346 4.801-.99l-.961-1.26c-1.2.45-2.49.719-3.84.719zM18 12.646c-2.25-1.86-5.34-2.101-7.801-3.556-.75-.479-.148-1.395.602-1.425 2.699-.45 5.369.63 7.889 1.5l.151-2.655c-3.151-1.14-6.57-1.875-9.901-1.35-1.2.3-2.4.675-3.254 1.56-1.171 1.2-.961 3.36.389 4.32 2.236 1.755 5.176 2.011 7.621 3.36.96.39.555 1.68-.391 1.77-2.925.555-5.805-.721-8.325-2.1-.03 1.02-.06 2.01-.06 3 3.195 1.409 6.75 2.069 10.2 1.529 1.17-.225 2.37-.6 3.225-1.454 1.229-1.2 1.111-3.511-.33-4.5H18z"/></svg>',
        '360 搜索': '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="#1A9E57" d="M12 1.5 20.4 4.9v6.9c0 5.2-3.5 8.9-8.4 10.4-4.9-1.5-8.4-5.2-8.4-10.4V4.9L12 1.5z"/><text x="12" y="15.7" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="8" font-weight="700" fill="#fff">360</text></svg>',
        '夸克': '<svg viewBox="0 0 24 24" aria-hidden="true"><defs><linearGradient id="quarkGrad" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#6D5BFF"/><stop offset="1" stop-color="#22C7F2"/></linearGradient></defs><circle cx="12" cy="12" r="9" fill="url(#quarkGrad)"/><circle cx="11.4" cy="11.4" r="4.5" fill="#fff"/><circle cx="16.5" cy="16.5" r="2.5" fill="#fff"/></svg>',
    };
    NAV_ENG_ICONS['百度'] = NAV_ENG_ICONS.baidu;
    NAV_ENG_ICONS['搜狗'] = NAV_ENG_ICONS.sogou;
    NAV_ENG_ICONS['360'] = NAV_ENG_ICONS['360 搜索'];
    NAV_ENG_ICONS.quark = NAV_ENG_ICONS['夸克'];
    function navEngDomain(url) {
        try {
            const u = new URL(String(url || '').replace(/\{query\}/g, ''));
            if (!/^https?:$/.test(u.protocol)) return '';
            return u.hostname.replace(/^www\./i, '');
        } catch (e) {
            return '';
        }
    }
    let navEngIconUid = 0;
    function paintEngChip(el, name, url) {
        if (!el) return;
        const raw = String(name || '').trim();
        const key = raw.toLowerCase();
        const icon = NAV_ENG_ICONS[key] || NAV_ENG_ICONS[raw];
        const b = navEngBadge(name);
        el.classList.remove('eng-chip--fav-loaded');
        el.dataset.eng = icon ? key : '';
        el.classList.toggle('eng-chip--brand', !!icon);
        if (icon) {
            el.innerHTML = icon;
            // 同一枚带渐变的内联 SVG 会在下拉、管理列表和顶部各渲染一次；
            // 复用 id 时浏览器只认第一份渐变，后面的图标会变成空白。
            const grad = el.querySelector('linearGradient[id]');
            if (grad) {
                const oldId = grad.id;
                const newId = oldId + '-' + (++navEngIconUid);
                grad.id = newId;
                el.querySelectorAll('[fill], [stroke]').forEach(function (node) {
                    ['fill', 'stroke'].forEach(function (attr) {
                        if (node.getAttribute(attr) === 'url(#' + oldId + ')') {
                            node.setAttribute(attr, 'url(#' + newId + ')');
                        }
                    });
                });
            }
            el.style.background = '';
            el.style.color = '';
            el.style.removeProperty('--eng-color');
            return;
        }
        // 自定义引擎：先放品牌色首字母兜底，再尝试拉站点 favicon；失败就保留首字母，
        // 不依赖外网也能用。只对内联常量用 innerHTML，用户输入始终走 textContent。
        el.innerHTML = '<span class="eng-chip__letter"></span>';
        const letter = el.querySelector('.eng-chip__letter');
        letter.textContent = b.t;
        el.style.background = '';
        el.style.color = '';
        el.style.setProperty('--eng-color', b.bg);
        const host = navEngDomain(url);
        if (!host) return;
        const img = document.createElement('img');
        img.className = 'eng-chip__fav';
        img.alt = '';
        img.loading = 'lazy';
        img.setAttribute('referrerpolicy', 'no-referrer');
        img.src = 'https://favicon.im/' + encodeURIComponent(host);
        img.addEventListener('load', function () {
            if (img.naturalWidth) el.classList.add('eng-chip--fav-loaded');
        });
        img.addEventListener('error', function () { img.remove(); });
        el.appendChild(img);
    }
    function navEngineSelect(v) {
        if (!v) return;
        const $item = $('#navEngineMenu .dropdown-item').filter(function() {
            return this.dataset.url === v && !this.classList.contains('d-none');
        }).first();
        if (!$item.length) return;
        const engName = $item.attr('data-name') || $item.text();
        $engineSel.val(v);
        $('#navEngineLabel').text(engName);
        paintEngChip(document.getElementById('navEngineIcon'), engName, v);
        $('#navEngineMenu .dropdown-item').removeClass('active');
        $item.addClass('active');
        try { localStorage.setItem('navSearchEngine', v); } catch (e) {}
    }
    renderEngOptions();
    navEngineSelect(window.navStorageGet('navSearchEngine'));
    if (!$engineSel.val()) {   // 从没选过引擎/存的已隐藏:回落第一个可见项,否则搜索会打开空白标签页
        navEngineSelectFirstVisible();
    }
    $('#navEngineMenu').on('click', '.dropdown-item', function() {
        if (!this.dataset.url) return;   // 「+ 添加搜索引擎」是菜单最后一行,交给 modal,不参与引擎切换
        navEngineSelect(this.dataset.url);
        // 收起下拉由垫片的 auto-close 负责(默认 true);不再拿 body 的 click 事件兜底
    });
    $('#engAddBtn').on('click', function() {
        const name = $('#engName').val().trim();
        let url = $('#engUrl').val().trim();
        const $err = $('#engError');
        function fail(msg) { $err.text(msg).removeClass('d-none'); }
        if (!name || !url) return fail(T('eng.name-url-required', null, '名称和网址模板都要填'));
        if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(url)) {
            if (!/^https?:\/\//i.test(url)) return fail(T('eng.http-only', null, '只支持 http/https 搜索地址'));
        } else {
            url = 'https://' + url;
        }
        if (url.indexOf('{query}') < 0) return fail(T('eng.query-placeholder', null, '网址模板里必须包含 {query} 占位符,例如 https://www.so.com/s?q={query}'));
        // 查重要同时看内置菜单项和本机自定义列表;旧代码 $engineSel.find('option') 是
        // select 时代残留,hidden input 没有 option,查重永远不命中
        const dup = navEnginesGet().some(function(en) { return en.url === url; }) ||
            $('#navEngineMenu .dropdown-item').toArray().some(function(el) { return el.dataset.url === url; });
        if (dup) return fail(T('eng.duplicate', null, '该引擎已在列表里(内置或已添加过)'));
        $err.addClass('d-none');
        const list = navEnginesGet();
        list.push({name: name, url: url});
        // 同一个 URL 之前被隐藏过:添加后自动恢复显示
        navEngineHiddenSet(navEngineHiddenGet().filter(function (u) { return u !== url; }));
        navEnginesSet(list);
        // navEngineSelect 同时写 hidden 值、按钮文字/图标与 localStorage;
        // 旧写法只写 $engineSel.val(url),左侧显示的仍是上一个引擎(误以为没添加成功)
        navEngineSelect(url);
        $('#engName,#engUrl').val('');
        showToast(T('eng.added', { name: name }, '已添加引擎「{name}」'));
    });
    $('#engCustomList').on('click', '.eng-del', function() {
        const url = String($(this).data('url') || '');
        navEnginesSet(navEnginesGet().filter(function(en) { return en.url !== url; }));
        navEngineHiddenSet(navEngineHiddenGet().filter(function (u) { return u !== url; }));
        if ($engineSel.val() === url) {
            // hidden input 没有 selectedIndex;清掉后回落第一个可见引擎
            $engineSel.val('');
            try { localStorage.removeItem('navSearchEngine'); } catch (e) {}
            navEngineEnsureSelection();
        }
        renderEngManageList();
    });
    // 显示/隐藏:勾选=出现在顶部下拉,取消=只留管理清单。至少保留一个可见项。
    $('#engCustomList').on('change', '.eng-visible', function() {
        const url = String($(this).data('url') || '');
        const checked = !!this.checked;
        let hidden = navEngineHiddenGet();
        if (!checked) {
            if (navVisibleEngItems().length <= 1) {
                this.checked = true;
                showToast(T('eng.keep-one-engine', null, '至少保留一个搜索引擎'));
                return;
            }
            if (hidden.indexOf(url) < 0) hidden.push(url);
        } else {
            hidden = hidden.filter(function (u) { return u !== url; });
        }
        navEngineHiddenSet(hidden);
        applyEngineVisibility();
        navEngineEnsureSelection();
    });
    // ===== 搜索前缀 Bang：如 /g、!bd 直接按对应引擎搜索；别名取引擎名/URL 片段，不另存配置 =====
    const NAV_BANG_ALIAS = { g: 'google', bd: 'baidu', b: 'bing', ddg: 'duckduckgo',
                             ppl: 'perplexity', sg: '搜狗', 360: '360 搜索', qk: '夸克',
                             yd: 'yandex',
                             gh: 'github', yt: 'youtube', w: 'wikipedia' };
    function navBangResolve(alias) {
        const key = String(alias || '').toLowerCase();
        const guess = NAV_BANG_ALIAS[key] || key;
        const items = navVisibleEngItems().map(function(el) {
            return { name: String(el.dataset.name || '').toLowerCase(), url: String(el.dataset.url || '') };
        }).filter(function(it) { return it.url; });
        const hit = items.find(function(it) { return it.name === guess; })
            || items.find(function(it) { return it.name.indexOf(guess) === 0; })
            || items.find(function(it) { return it.url.toLowerCase().indexOf(guess) >= 0; });
        return hit || null;
    }
    function navBangParse(raw) {
        const m = /^\s*[/!]([a-zA-Z][\w+-]{0,15})\s+([\s\S]+)$/.exec(String(raw || ''));
        if (!m) return null;
        const hit = navBangResolve(m[1]);
        return hit ? { url: hit.url, q: m[2].trim() } : null;   // 未知别名 → null,按普通关键词搜
    }
    // `/` 聚焦搜索框、Esc 清空并失焦(焦点已在输入框里时不劫持)。
    // 2026-12-16:按键改由 window.navHotkeys 决定(默认 /,可在 设置 → 快捷键 改键/关闭)。
    $(document).on('keydown', function(e) {
        if (window.navHotkeys) { if (!window.navHotkeys.match('focusSearch', e)) return; }
        else if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
        const t = e.target;
        if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
        if (!$('#navWebSearch').is(':visible')) return;
        e.preventDefault();
        $('#navEngineQ').trigger('focus');
    });
    // jQuery 事件不透出 isComposing(只在 originalEvent 上),连同 keyCode 229 一起判输入法组合期
    function navIsComposingKey(e) {
        return !!(e.isComposing || e.keyCode === 229 || (e.originalEvent && e.originalEvent.isComposing));
    }
    $('#navEngineQ').on('keydown', function(e) {
        // 输入法候选窗开着时,回车是确认候选词:拦掉默认动作,别触发 <form> 隐式提交去搜半截拼音(2026-12-27)
        if (navIsComposingKey(e)) {
            if (e.key === 'Enter') e.preventDefault();
            return;
        }
        if (e.key === 'Escape') { $(this).val('').trigger('blur'); }
    });

    $('#navWebSearch').on('submit', function(e) {
        e.preventDefault();
        const typed = $('#navEngineQ').val().trim();
        if (!typed) { showToast(T('eng.empty-query', null, '先输入要搜索的内容')); $('#navEngineQ').trigger('focus'); return; }
        // 前缀命中就临时换引擎,但不改用户已选的引擎(下拉里保持原样)
        const bang = navBangParse(typed);
        const q = bang ? bang.q : typed;
        navHistorySave(typed);
        try { localStorage.setItem('navSearchEngine', $engineSel.val()); } catch (e) {}
        const tpl = bang ? bang.url : ($engineSel.val() || '');
        if (window.navPetState) { navPetState('work'); navPetSay(T('eng.pet-search', { q: q.length > 18 ? q.slice(0, 18) + '…' : q }, '我帮你搜「{q}」!'), 2200); }   // 任务联动
        window.open(tpl.replace('{query}', encodeURIComponent(q)), '_blank', 'noopener');
    });
    // Shift+回车一键三开前三个可见引擎；必须拦 keydown（submit 事件没有 shiftKey）；开关走 window.navHotkeys。
    $('#navEngineQ').on('keydown', function(e) {
        if (navIsComposingKey(e)) return;   // 输入法选词回车别触发三开(2026-12-27)
        if (window.navHotkeys) { if (!window.navHotkeys.match('searchTriple', e)) return; }
        else if (e.key !== 'Enter' || !e.shiftKey) return;
        e.preventDefault();
        e.stopImmediatePropagation();   // 同元素上的其它 keydown(如「Enter 打开选中卡片」)别再收到同一个事件(2026-12-26)
        const q = $(this).val().trim();
        if (!q) return;
        navHistorySave(q);
        navVisibleEngItems().map(function(el) { return el.getAttribute('data-url'); })
            .filter(Boolean).slice(0, 3).forEach(function(u) {   // 只在可见引擎里取前三
            window.open(u.replace('{query}', encodeURIComponent(q)), '_blank', 'noopener');
        });
    });
});
