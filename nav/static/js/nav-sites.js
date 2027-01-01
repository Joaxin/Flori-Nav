/* 导航站点页主脚本（自 nav_sites.html 抽出；URL 改从 #navSiteUrls 等配置块读取）。
   ⚠️ 不包 IIFE：页内多处 onclick 等直接按全局函数名调用。 */
const NAV_SITE_URLS = (() => {
    try { return JSON.parse(document.getElementById('navSiteUrls').textContent) || {}; } catch (e) { return {}; }
})();
// 整页空态时,服务端把「有站点但被隐藏的分类」名单放在这里;其它情况是空数组。
const NAV_HIDDEN_CATS = (() => {
    const el = document.getElementById('navHiddenCats');
    if (!el) return [];
    try { return JSON.parse(el.textContent) || []; } catch (e) { return []; }
})();


$(function() {
    function csrf() { return document.cookie.split('; ').find(row => row.startsWith('csrftoken='))?.split('=')[1]; }
    window.navCsrf = csrf;                     // 桌宠等拆分模块经 window 取用(pet.js 边界约定)
    // 动态文案统一走词条表:英文页由词典返回英文;中文页 / 无词典 / key 未收录回退本地中文默认,{name} 本地插值。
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
    let toastTimer = null;
    let toastAction = null;   // 当前正显示的提示带不带动作按钮(带动作的不许被后来的普通提示顶掉)
    const toastQueue = [];
    function renderToast(msg, action) {
        clearTimeout(toastTimer);
        const $t = $('#navToast').stop(true, true).empty();
        $('<span>').text(msg).appendTo($t);
        if (action && action.label) {
            $('<button type="button" class="nav-toast-act ms-2"></button>').text(action.label)
                .on('click', function() { clearTimeout(toastTimer); $t.fadeOut(150, nextToast); action.fn(); })
                .appendTo($t);
        }
        $t.fadeIn(120);
        toastAction = (action && action.label) ? action : null;
        toastTimer = setTimeout(function() { toastAction = null; $t.fadeOut(250, nextToast); },
                                (action && action.ms) || 2200);
    }
    function nextToast() {
        toastAction = null;
        const next = toastQueue.shift();
        if (next) renderToast(next.msg, next.action);
    }
    // showToast(msg) 纯文字;showToast(msg, {label, fn, ms}) 右侧多一个动作按钮(如删除后的"撤销")。
    // 「撤销」还在屏上时,后来的提示排队等它收场;普通提示之间照旧后来居上(2026-12-27)
    // 按钮用 DOM 构建,不拼 innerHTML——文字可能是用户自己起的站点名。
    function showToast(msg, action) {
        if (toastAction || toastQueue.some(function(q) { return q.action; })) {
            if (toastQueue.length >= 4) toastQueue.shift();
            toastQueue.push({ msg: msg, action: action });
            return;
        }
        toastQueue.length = 0;
        renderToast(msg, action);
    }
    window.navToast = showToast;

    // 页内确认层：替代浏览器原生弹窗，仅用于不可恢复操作；navConfirm({title, body, confirmLabel, cancelLabel, danger, onOk}) → Promise<boolean>。
    // 纯原生 DOM + textContent；默认焦点在「取消」，Esc/点遮罩取消，关闭后焦点归还触发元素。
    const navConfirmStack = [];
    function navConfirmOpen(back) {
        navConfirmStack.push(back);
        document.body.classList.add('nav-confirm-open');
    }
    function navConfirmClose(back) {
        const i = navConfirmStack.indexOf(back);
        if (i >= 0) navConfirmStack.splice(i, 1);
        if (!navConfirmStack.length) document.body.classList.remove('nav-confirm-open');
    }
    function navConfirmIsTop(back) {
        return navConfirmStack.length > 0 && navConfirmStack[navConfirmStack.length - 1] === back;
    }
    function navConfirmTrapTab(event, card) {
        const items = Array.prototype.slice.call(card.querySelectorAll('button, input:not([disabled])'));
        if (!items.length) return;
        const idx = items.indexOf(document.activeElement);
        event.preventDefault();
        const next = event.shiftKey
            ? (idx <= 0 ? items.length - 1 : idx - 1)
            : (idx < 0 || idx === items.length - 1 ? 0 : idx + 1);
        items[next].focus();
    }
    function navConfirmRestoreFocus(previous) {
        if (navConfirmStack.length) {
            // 下面还压着确认层：焦点交给新的最顶层，别落回背后页面
            const top = navConfirmStack[navConfirmStack.length - 1];
            const target = top.querySelector('.nav-confirm-row button, input');
            if (target && typeof target.focus === 'function') target.focus();
            return;
        }
        if (previous && previous.isConnected && typeof previous.focus === 'function') previous.focus();
    }
    function navConfirm(opts) {
        opts = opts || {};
        return new Promise(function (resolve) {
            const back = document.createElement('div');
            back.className = 'nav-confirm-back';
            const card = document.createElement('div');
            card.className = 'nav-confirm';
            card.setAttribute('role', 'alertdialog');
            card.setAttribute('aria-modal', 'true');

            const title = document.createElement('h3');
            title.textContent = opts.title || T('sites.confirm-continue', null, '确定要继续？');
            if (opts.danger) title.classList.add('nav-confirm-danger');
            card.appendChild(title);

            if (opts.body) {
                const p = document.createElement('p');
                p.textContent = String(opts.body);   // pre-line:文案里的换行照原样出
                card.appendChild(p);
            }

            const row = document.createElement('div');
            row.className = 'nav-confirm-row';
            const cancel = document.createElement('button');
            cancel.type = 'button';
            cancel.textContent = opts.cancelLabel || T('common.cancel', null, '取消');
            const go = document.createElement('button');
            go.type = 'button';
            go.className = 'nav-confirm-go' + (opts.danger ? ' nav-confirm-danger' : '');
            go.textContent = opts.confirmLabel || T('card.ok', null, '确定');
            row.appendChild(cancel);
            row.appendChild(go);
            card.appendChild(row);
            back.appendChild(card);

            const previous = document.activeElement;
            let settled = false;
            function finish(answer) {
                if (settled) return;                 // Esc / 遮罩 / 按钮只认第一次
                settled = true;
                // 淡出这 160ms 仍算「确认层开着」:滚动锁等 finalize 真正移除节点时再解(2026-12-26)
                document.removeEventListener('keydown', onKey, true);
                back.classList.remove('show');       // 与入场对称淡出，再移除节点
                back.style.pointerEvents = 'none';
                const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
                const finalize = function () {
                    if (back.parentNode) back.remove();
                    navConfirmClose(back);
                    navConfirmRestoreFocus(previous);
                    resolve(answer);
                    if (answer && typeof opts.onOk === 'function') opts.onOk();
                };
                if (reduce) finalize();
                else setTimeout(finalize, 160);
            }
            function onKey(event) {
                if (!navConfirmIsTop(back)) return;
                if (event.key === 'Tab') { navConfirmTrapTab(event, card); return; }
                if (event.key !== 'Escape') return;
                event.preventDefault();
                event.stopPropagation();   // 层在最上面,Esc 只归它管:别让背后的抽屉/键盘流跟着动
                finish(false);
            }
            cancel.addEventListener('click', function () { finish(false); });
            go.addEventListener('click', function () { finish(true); });
            back.addEventListener('click', function (event) { if (event.target === back) finish(false); });
            back.addEventListener('mousedown', function (event) { if (event.target === back) event.preventDefault(); });
            document.addEventListener('keydown', onKey, true);

            document.body.appendChild(back);
            navConfirmOpen(back);
            requestAnimationFrame(function () { if (!settled) back.classList.add('show'); });
            cancel.focus();
        });
    }
    window.navConfirm = navConfirm;   // 拆分模块(batch.js / health.js 等)一律经 window 取用

    // 页内输入层：替代 window.prompt，同一套遮罩 + 卡片，文案/初值走 textContent/.value；navPrompt(opts) → Promise<string|null>。
    function navPrompt(opts) {
        opts = opts || {};
        return new Promise(function (resolve) {
            const back = document.createElement('div');
            back.className = 'nav-confirm-back';
            const card = document.createElement('div');
            card.className = 'nav-confirm';
            card.setAttribute('role', 'dialog');
            card.setAttribute('aria-modal', 'true');

            const title = document.createElement('h3');
            title.textContent = opts.title || T('sites.prompt-new-name', null, '输入新名称');
            card.appendChild(title);

            const input = document.createElement('input');
            input.type = 'text';
            input.className = 'nav-confirm-input';
            input.maxLength = 50;
            input.value = String(opts.value || '');
            if (opts.placeholder) input.placeholder = String(opts.placeholder);
            card.appendChild(input);

            const row = document.createElement('div');
            row.className = 'nav-confirm-row';
            const cancel = document.createElement('button');
            cancel.type = 'button';
            cancel.textContent = opts.cancelLabel || T('common.cancel', null, '取消');
            const go = document.createElement('button');
            go.type = 'button';
            go.className = 'nav-confirm-go';
            go.textContent = opts.confirmLabel || T('card.ok', null, '确定');
            row.appendChild(cancel);
            row.appendChild(go);
            card.appendChild(row);
            back.appendChild(card);

            const previous = document.activeElement;
            let settled = false;
            function finish(answer) {
                if (settled) return;
                settled = true;
                // 淡出这 160ms 仍算「确认层开着」:滚动锁等 finalize 真正移除节点时再解(2026-12-26)
                document.removeEventListener('keydown', onKey, true);
                back.classList.remove('show');
                back.style.pointerEvents = 'none';
                const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
                const finalize = function () {
                    if (back.parentNode) back.remove();
                    navConfirmClose(back);
                    navConfirmRestoreFocus(previous);
                    resolve(answer);
                };
                if (reduce) finalize();
                else setTimeout(finalize, 160);
            }
            function onKey(event) {
                if (!navConfirmIsTop(back)) return;
                if (event.key === 'Tab') { navConfirmTrapTab(event, card); return; }
                if (event.isComposing || event.keyCode === 229) return;   // 输入法选词回车/取消候选窗,别当成提交/取消
                if (event.key === 'Escape') {
                    event.preventDefault();
                    event.stopPropagation();
                    finish(null);
                } else if (event.key === 'Enter' && document.activeElement === input) {
                    event.preventDefault();
                    finish(input.value.trim());
                }
            }
            cancel.addEventListener('click', function () { finish(null); });
            go.addEventListener('click', function () { finish(input.value.trim()); });
            back.addEventListener('click', function (event) { if (event.target === back) finish(null); });
            back.addEventListener('mousedown', function (event) { if (event.target === back) event.preventDefault(); });
            document.addEventListener('keydown', onKey, true);

            document.body.appendChild(back);
            navConfirmOpen(back);
            requestAnimationFrame(function () { if (!settled) back.classList.add('show'); });
            input.focus();
            input.select();
        });
    }
    window.navPrompt = navPrompt;

    // 界面模式：浏览/专注只是本机键的预设组合，逐项微调保留并显示「自定义」；两入口共用 navPrefSet。
    // 已撤销「编辑」模式，只有「常显卡片操作按钮」偏好 navShowActions。
    const NAV_UI_MODES = {
        browse: {clock: 1, toc: 1, search: 1, recent: 1, tools: 0, url: 0, cardactions: 1, actions: 0},
        zen:    {clock: 0, toc: 0, search: 0, recent: 0, tools: 0, url: 0, cardactions: 1, actions: 0},
    };
    // 旧偏好一次性迁移:navShowEdit / navShowDelete 任一为 1 → 合并成 navShowActions=1,旧键清掉
    (function migrateActionsPref() {
        if (window.navStorageGet('navShowActions') !== null) return;
        const legacyOn = window.navStorageGet('navShowEdit') === '1'
            || window.navStorageGet('navShowDelete') === '1';
        if (legacyOn) try { localStorage.setItem('navShowActions', '1'); } catch (e) {}
        try { localStorage.removeItem('navShowEdit'); } catch (e) {}
        try { localStorage.removeItem('navShowDelete'); } catch (e) {}
        navSyncPref('navShowActions');
    })();
    // 2026-12-19:「我的 HTML 工具」默认改为收起;一次清掉旧默认/旧预设写下的值,之后用户手动打开才写回 '1'。
    (function migrateToolsDefaultOff() {
        if (window.navStorageGet('navToolsDefaultOffV1')) return;
        try { localStorage.removeItem('navShowTools'); } catch (e) {}
        try { localStorage.setItem('navToolsDefaultOffV1', '1'); } catch (e) {}
    })();
    const NAV_UI_PREFS = [
        {k: 'clock', key: 'navShowClock', def: true, input: '#setShowClock',
         apply: on => { $('#navClockLine').toggleClass('d-none', !on); $('#navClockExtra').toggleClass('d-none', !on); $('#navGreetHi').toggleClass('d-none', !on); if (window.navTickClock) navTickClock(); }},
        {k: 'toc', key: 'navShowToc', def: true, input: '#setShowToc',
         apply: on => applyShowToc(on)},
        {k: 'search', key: 'navShowSearch', def: true, input: '#setShowSearch',
         apply: on => {
             $('#navWebSearch').toggle(on);
             if (window.navSyncWeatherSwitchState) window.navSyncWeatherSwitchState();
             if (window.navWxChipApply) window.navWxChipApply();
         }},
        {k: 'recent', key: 'navShowRecent', def: true, input: '#setShowRecent',
         apply: () => window.renderNavRecent && window.renderNavRecent()},   // stars-filter.js(第五刀拆出)
        {k: 'tools', key: 'navShowTools', def: false, input: '#setShowTools',
         apply: on => $('.nav-hub').toggleClass('show-tools', on)},          // 默认收起,打开后整块 + 目录入口一起显示
        {k: 'url', key: 'navShowUrl', def: false, input: '#setShowUrl',
         apply: on => { $('.nav-hub').toggleClass('show-url', on); navSyncUrlModeRow(on); }},
        {k: 'cardactions', key: 'navShowCardActions', def: true, input: '#setCardActions',
         apply: on => $('.nav-hub').toggleClass('hide-actions', !on)},
        {k: 'actions', key: 'navShowActions', def: false, input: '#setShowActions',
         apply: on => $('.nav-hub').toggleClass('show-actions', on)},
        // R-10 简介行数档:枚举型偏好(1|2|3),不走勾选布尔语义,单独 enum 标记;
        // 注册进同一注册表,供 applyPresetNow 重刷与模式行计算统一收口。
        {k: 'descLines', key: 'navCardDescLines', def: '2', enum: true, values: ['1', '2', '3'],
         input: '#navDescLinesGroup', apply: v => paintNavDescLines(v)},
        // R-14 目录宽度档:枚举型偏好(auto|narrow|card),与六档 tocStyle 并存不互斥。
        {k: 'tocWidth', key: 'navTocWidth', def: 'auto', enum: true, values: ['auto', 'narrow'],
         input: '#tocWidthGroup', apply: v => paintTocWidth(v)},
    ];
    // localStorage 读写收口:禁用/隐私模式等异常静默回落,不抛错、不发请求(同 nav-presets.js 风格)
    function navSafeGet(key) { try { return window.navStorageGet(key); } catch (e) { return null; } }
    function navSyncPref(key) {
        try {
            if (!window.NavSync) return;
            if (window.NavSync.isPrefKey && !window.NavSync.isPrefKey(key)) return;
            window.NavSync.push();
        } catch (e) { /* 同步失败不得影响本地写入/UI */ }
    }
    function navSafeSet(key, v) {
        try { localStorage.setItem(key, String(v)); } catch (e) { return false; }
        navSyncPref(key);
        return true;
    }
    // 枚举型偏好取值:非法值 / 缺失一律回落 def,不写盘纠正
    function navEnumVal(p) {
        const v = navSafeGet(p.key);
        return (p.values.indexOf(v) >= 0) ? v : p.def;
    }
    function navPrefVal(p) {
        if (p.enum) return navEnumVal(p);
        const v = navSafeGet(p.key);
        return v === null ? p.def : v === '1';
    }
    function navPrefSet(p, on) {
        navSafeSet(p.key, on ? '1' : '0');
        $(p.input).prop('checked', on);
        p.apply(on);
        navSyncFocusClass();
    }
    function navUiModeNow() {
        const cur = {};
        const boolPrefs = NAV_UI_PREFS.filter(p => !p.enum);
        boolPrefs.forEach(p => cur[p.k] = navPrefVal(p));
        return Object.keys(NAV_UI_MODES).find(
            m => boolPrefs.every(p => !!NAV_UI_MODES[m][p.k] === cur[p.k])) || 'custom';
    }
    function navPaintUiMode() {
        const now = navUiModeNow();
        $('#navUiModeGroup .btn, #navQuickUiModeGroup .btn').each(function() {
            $(this).toggleClass('btn-secondary', String($(this).data('ui-mode')) === now)
                   .toggleClass('btn-outline-secondary', String($(this).data('ui-mode')) !== now);
        });
        $('#navUiModeNow').text(now === 'custom' ? T('sites.ui-mode-custom', null, '当前:自定义(逐项微调过)') : '');
    }
    // 专注模式不只收偏好项:顶栏/独立回顶/主区视图条也要退场,右上角专用退出钮兜住。
    // 视图条里的「专注」按钮同时承担进入/退出状态回显。
    function navPaintFocusToggle() {
        const btn = document.getElementById('navFocusToggle');
        if (!btn) return;
        const isFocus = navUiModeNow() === 'zen';
        const icon = btn.querySelector('i');
        const text = btn.querySelector('span');
        if (icon) icon.className = 'fas ' + (isFocus ? 'fa-compress' : 'fa-expand');
        if (text) text.textContent = isFocus ? T('sites.focus-exit-short', null, '退出专注') : T('quick.mode_focus', null, '专注');
        const label = isFocus ? T('order.exit-focus-mode', null, '退出专注模式') : T('nav.enter_focus', null, '进入专注模式');
        btn.title = label;
        btn.setAttribute('aria-label', label);
        btn.setAttribute('aria-pressed', isFocus ? 'true' : 'false');
        btn.classList.toggle('active', isFocus);
    }
    function navSyncFocusClass() {
        document.body.classList.toggle('nav-focus-mode', navUiModeNow() === 'zen');
        navPaintFocusToggle();
    }
    // 2026-11-28:专注入口要能恢复用户原来的逐项偏好。
    // 只快照 NAV_UI_PREFS 里的布尔项;进入 zen 前存一份,退出时原样还原,不粗暴回 browse。
    let navUiModeBeforeFocus = null;
    function navUiBoolSnapshot() {
        const s = {};
        NAV_UI_PREFS.forEach(function(p) { if (!p.enum) s[p.k] = navPrefVal(p); });
        return s;
    }
    function navApplyModePrefs(prefs) {
        NAV_UI_PREFS.forEach(function(p) {
            if (p.enum || !prefs || prefs[p.k] === undefined) return;
            navPrefSet(p, !!prefs[p.k]);
        });
        navPaintUiMode();
    }
    function navApplyUiMode(name) {
        const mode = NAV_UI_MODES[name];
        if (!mode) return;
        // 不管是工具条还是设置里的「专注」按钮进来,都先给逐项偏好拍快照;
        // 这样从任一入口退出都能回到用户原来的「自定义」组合,而不是粗暴回 browse。
        if (name === 'zen') {
            if (navUiModeNow() !== 'zen') navUiModeBeforeFocus = navUiBoolSnapshot();
        } else {
            navUiModeBeforeFocus = null;
        }
        navApplyModePrefs(mode);
    }
    function navToggleFocus() {
        if (navUiModeNow() === 'zen') {
            const prev = navUiModeBeforeFocus;
            navUiModeBeforeFocus = null;
            navApplyModePrefs(prev || NAV_UI_MODES.browse);
            return false;
        }
        navApplyUiMode('zen');
        return true;
    }
    window.NavUiMode = {
        current: navUiModeNow,
        isFocus: function() { return navUiModeNow() === 'zen'; },
        toggleFocus: navToggleFocus,
        apply: navApplyUiMode
    };
    // 2026-12-21 手机端视图条折叠:默认收进第一个分类标题行最右侧，点开才在底部浮出
    // 标签筛选/多选/整理/专注；桌面端仍留在原视图条位置。
    (function bindMobileViewMore() {
        const toggle = document.getElementById('navViewMoreToggle');
        const bar = document.getElementById('navViewBar');
        if (!toggle || !bar) return;
        const mq = window.matchMedia ? window.matchMedia('(max-width: 1023.98px)') : null;
        const paint = function (open) {
            bar.classList.toggle('is-open', open);
            toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
            toggle.setAttribute('aria-label', open ? T('sites.view-tools-less', null, '收起筛选与整理工具') : T('nav.view_more', null, '展开筛选与整理工具'));
            const span = toggle.querySelector('span');
            if (span) span.textContent = open ? T('sites.view-tools-short-less', null, '收起工具') : T('sites.view-tools-short', null, '筛选/整理');
        };
        toggle.addEventListener('click', function (e) {
            if (e && e.stopPropagation) e.stopPropagation();
            paint(!bar.classList.contains('is-open'));
        });
        function placeToggle() {
            const mobile = mq ? mq.matches : window.innerWidth <= 1023.98;
            document.querySelectorAll('.nav-has-view-toggle').forEach(function (el) {
                if (el !== toggle.parentElement) el.classList.remove('nav-has-view-toggle');
            });
            if (mobile) {
                let host = toggle.closest('.nav-cat-title');
                if (!host || host.closest('.d-none')) {
                    host = document.querySelector('#navGroups .nav-cat:not(.d-none) > .nav-cat-title') ||
                           document.querySelector('#navGroups .nav-cat > .nav-cat-title') ||
                           document.querySelector('#toolsSection .nav-cat-title');
                }
                if (host) {
                    if (toggle.parentElement !== host) host.appendChild(toggle);
                    host.classList.add('nav-has-view-toggle');
                    return;
                }
            }
            if (toggle.parentElement !== bar) bar.insertBefore(toggle, bar.firstElementChild);
            paint(false);
        }
        placeToggle();
        if (mq) {
            if (mq.addEventListener) mq.addEventListener('change', placeToggle);
            else if (mq.addListener) mq.addListener(placeToggle);
        }
        window.addEventListener('resize', placeToggle);
        const groups = document.getElementById('navGroups');
        if (groups && window.MutationObserver) {
            let raf = 0;
            new MutationObserver(function () {
                if (raf) return;
                raf = window.requestAnimationFrame(function () { raf = 0; placeToggle(); });
            }).observe(groups, { childList: true });
        }
        paint(false);
    })();
    const focusExit = document.getElementById('navFocusExit');
    if (focusExit) focusExit.addEventListener('click', navToggleFocus);
    const focusToggle = document.getElementById('navFocusToggle');
    if (focusToggle) focusToggle.addEventListener('click', navToggleFocus);
    navPaintFocusToggle();
    // 2026-12-13:视图条「整理」代管 nav-site-sort.js 的开关。
    // 排序脚本是懒加载的,首屏 1.5 秒内点按钮时先踢一次装载,等它挂上 API 再补执行这一下。
    const sortToggle = document.getElementById('navSortToggle');
    if (sortToggle) {
        sortToggle.addEventListener('click', function () {
            const run = function () {
                if (!window.navSiteSort) return false;
                if (window.navSiteSort.isOn()) window.navSiteSort.exit();
                else window.navSiteSort.beginAll();
                return true;
            };
            if (run()) return;
            if (window.navLoadDeferred) window.navLoadDeferred();
            let tries = 0;
            const timer = setInterval(function () {
                if (run() || ++tries > 60) clearInterval(timer);
            }, 60);
        });
    }
    document.addEventListener('keydown', function(e) {
        if (e.key === 'Escape' && navUiModeNow() === 'zen') navToggleFocus();
    });
    // 逐项微调改过任何一项,模式行跟着重算(委托在祖先,复选框自己的处理器先跑完才轮到它)
    $('#navSettingsMenu').on('change', 'input[type=checkbox]', navPaintUiMode);
    $('#navUiModeGroup, #navQuickUiModeGroup').on('click', '.btn', function() {
        navApplyUiMode(String($(this).data('ui-mode')));
    });
    $('#setFineTuneToggle').on('click', function() {
        const hidden = $('#setFineTune').toggleClass('d-none').hasClass('d-none');
        $(this).find('> i').removeClass('fa-chevron-right fa-chevron-down')
               .addClass(hidden ? 'fa-chevron-right' : 'fa-chevron-down');
    });
    // 外观 Tab「动效与桌宠 → 宠物设置…」:关闭抽屉并打开宠物设置;pet.js 未加载时按需加载后再开
    $('#navOpenPetSettings').on('click', function() {
        const off = document.getElementById('navSettingsMenu');
        if (off && window.bootstrap && bootstrap.Offcanvas) bootstrap.Offcanvas.getOrCreateInstance(off).hide();
        const open = function() {
            if (typeof window.petOpenSettings === 'function') { window.petOpenSettings(); return true; }
            return false;
        };
        if (open()) return;
        if (window.navLoadPet) window.navLoadPet();
        let tries = 0;
        const timer = setInterval(function() {
            if (open() || ++tries > 80) clearInterval(timer);
        }, 60);
    });
    // 维护 Tab「顺序整理」:分类顺序 / 站点顺序 分段切换(保留两侧原有 id 与逻辑)
    $('#navOrderTabGroup').on('click', '[data-order-pane]', function() {
        const key = String($(this).data('order-pane')) === 'site' ? 'site' : 'cat';
        $('#navOrderTabGroup [data-order-pane]').each(function() {
            const on = String($(this).data('order-pane')) === key;
            $(this).toggleClass('active btn-secondary', on).toggleClass('btn-outline-secondary', !on)
                   .attr('aria-pressed', on ? 'true' : 'false');
        });
        $('#navOrderCatPane').toggleClass('d-none', key !== 'cat');
        $('#navOrderSitePane').toggleClass('d-none', key !== 'site');
    });
    navPaintUiMode();
    navSyncFocusClass();

    // 设置面板 tab(默认"显示",记住上次所在)。
    // 访客态「维护」页签被 CSS 隐藏;若记住的正是它,回落到「外观」,避免所有 pane 全空。
    const setTabKey = 'navSetTab';
    const SET_TABS = ['view', 'content', 'keys', 'sort'];
    let lastTab = window.navStorageGet(setTabKey);
    let lastBtn = lastTab && document.getElementById('tabBtn-' + lastTab);
    if (!SET_TABS.includes(lastTab) || !lastBtn || getComputedStyle(lastBtn).display === 'none') {
        lastTab = 'view';
    }
    bootstrap.Tab.getOrCreateInstance(document.getElementById('tabBtn-' + lastTab)).show();
    $('#navSettingsMenu').on('shown.bs.tab', 'button[data-bs-toggle="tab"]', function(e) {
        try { localStorage.setItem(setTabKey, e.target.id.replace('tabBtn-', '')); } catch (e) {}
    });

    // 设置:左侧目录显隐(默认显示)。2026-11-19 归并:主开关在目录齿轮里,
    // 快捷设置「显隐」区留一个入口(目录关掉后齿轮自己也看不见,必须有地方能打开),两处同键同步。
    const showTocKey = 'navShowToc';
    // D5 父子开关联动:「显示左侧目录」关掉时,目录形态/样式/二级三级显隐/展开折叠这些
    // 子项一并置灰禁用;主开关恢复后子项解锁。复用 navShowToc 同一本机键,不新增存储。
    function navSyncTocChildren(on) {
        const $groups = $('#navTocModeGroup, #tocStyleGroup, #tocGearModeGroup');
        $groups.toggleClass('nav-child-locked', !on);
        $groups.find('button').prop('disabled', !on)
            .attr('aria-disabled', !on ? 'true' : 'false');
        $('#tocExpandSubs, #tocCollapseSubs, #tocGearExpand, #tocGearCollapse').prop('disabled', !on)
            .attr('aria-disabled', !on ? 'true' : 'false')
            .toggleClass('opacity-50', !on);
        ['#tocShowNums', '#tocShowSubs', '#tocShowSub3', '#tocGearShowSubs', '#tocGearShowSub3'].forEach(function (sel) {
            const $i = $(sel);
            if (!$i.length) return;
            $i.prop('disabled', !on)
              .closest('.form-check').toggleClass('opacity-50', !on);
        });
    }
    function applyShowToc(on) {
        $('#navToc').toggleClass('d-none', !on);
        $('#navTocRail').prop('hidden', !on);   // 目录整个关掉时,把手也一起收起来
        if (!on) $('.nav-hub').removeClass('toc-open');
        try { localStorage.setItem(showTocKey, on ? '1' : '0'); } catch (e) {}
        navSyncPref(showTocKey);
        $('#setShowToc, #navQuickShowToc').prop('checked', !!on);
        navSyncTocChildren(on);
    }
    const tocOn = window.navStorageGet(showTocKey) !== '0';
    applyShowToc(tocOn);
    $('#setShowToc, #navQuickShowToc').on('change', function() {
        applyShowToc(this.checked);
        navPaintUiMode();   // 手改一项,模式行要变成「自定义」
    });

    // 目录:常驻侧栏 / 抽屉 两态(2026-11-10)。抽屉态下 .nav-toc 变成 fixed 覆盖层,
    // 文档流里只剩把手按钮,内容区自然变宽;移动端(<768)本来就走 Bootstrap offcanvas,不参与。
    const tocModeKey = 'navTocMode';
    function tocSyncRail() {
        const hub = document.querySelector('.nav-hub');
        if (!hub) return;
        const drawer = hub.classList.contains('toc-drawer');
        const open = hub.classList.contains('toc-open');
        // 常驻 = 往左收;抽屉关着 = 往右拉出;抽屉开着 = 往左收
        const icon = (!drawer || open) ? 'fa-chevron-left' : 'fa-chevron-right';
        const $rail = $('#navTocRail');
        $rail.attr('aria-expanded', open ? 'true' : 'false')
             .attr('title', !drawer ? T('nav.toc_to_drawer', null, '把目录收成抽屉') : (open ? T('sites.toc-drawer-close', null, '收起目录抽屉') : T('sites.toc-drawer-open', null, '展开目录抽屉')))
             .find('i').attr('class', 'fas ' + icon);
    }
    // 抽屉从吸顶栏下沿开始（--nav-toc-top）：顶栏高度会因字体/按钮换行变化，初始化、resize、ResizeObserver 与 load 后都要重量。
    function tocSyncTop() {
        const bar = document.querySelector('.nav-topbar');
        const hub = document.querySelector('.nav-hub');
        if (!hub) return;
        const bottom = bar ? Math.max(0, Math.round(bar.getBoundingClientRect().bottom)) : 0;
        hub.style.setProperty('--nav-toc-top', bottom + 'px');
    }
    // 推开量 = 抽屉实际宽度 + 16 - 主区原始左边距；宽度用 getBoundingClientRect 量（页面宽度档会 zoom 目录，不能写死 280）。
    function tocSyncPush() {
        const hub = document.querySelector('.nav-hub');
        const main = document.querySelector('.nav-main');
        if (!hub || !main) return;
        // 量「没被推开时」的左边界：临时清零 margin 再量，不能用当前 left - margin 推算（常驻→抽屉后旧 margin 会算大）。
        const cur = parseFloat(getComputedStyle(main).marginLeft) || 0;
        let base;
        if (cur) {
            const prev = main.style.marginLeft;
            const prevTrans = main.style.transition;
            // 主区 margin 带 .22s 过渡：清零前先关过渡并落一次布局，否则量到的是过渡起点，抽屉开着时 resize/换宽度档会把推开量算成 0。
            main.style.transition = 'none';
            main.style.marginLeft = '0px';
            base = main.getBoundingClientRect().left;
            main.style.marginLeft = prev;
            main.getBoundingClientRect();   // 先落稳还原后的布局再恢复过渡，免得出现 0→推开量 的回弹
            main.style.transition = prevTrans;
        } else {
            base = main.getBoundingClientRect().left;
        }
        const tocEl = document.getElementById('navToc');
        const tocW = tocEl ? Math.round(tocEl.getBoundingClientRect().width) : 280;
        hub.style.setProperty('--toc-w', tocW + 'px');   // 把手贴抽屉右边缘用
        const want = Math.max(0, Math.round(tocW + 16 - base));
        hub.style.setProperty('--toc-push', want + 'px');
    }
    tocSyncTop();
    tocSyncPush();
    // 顶栏首屏透明、滚过一点后再切到毛玻璃底栏(2026-12-18)
    (function navTopbarStuckWatch() {
        const bar = document.querySelector('.nav-topbar');
        if (!bar) return;
        let ticking = false;
        function sync() {
            ticking = false;
            const y = window.pageYOffset || document.documentElement.scrollTop || 0;
            bar.classList.toggle('is-stuck', y > 12);
        }
        window.addEventListener('scroll', function() {
            if (ticking) return;
            ticking = true;
            (window.requestAnimationFrame || function(fn) { setTimeout(fn, 16); })(sync);
        }, { passive: true });
        sync();
    })();
    (function() {
        const bar = document.querySelector('.nav-topbar');
        if (bar && window.ResizeObserver) {
            new ResizeObserver(function() { tocSyncTop(); tocSyncPush(); }).observe(bar);
        }
        window.addEventListener('load', function() { tocSyncTop(); tocSyncPush(); });
        window.addEventListener('resize', tocSyncPush);
        // 字体替换也会把顶栏撑高,拿到字体信息后再补量一次
        if (document.fonts && document.fonts.ready) {
            document.fonts.ready.then(function() { tocSyncTop(); tocSyncPush(); });
        }
    })();
    function tocApplyMode(mode, open) {
        const drawer = mode === 'drawer';
        $('.nav-hub').toggleClass('toc-drawer', drawer).toggleClass('toc-open', drawer && !!open);
        try { localStorage.setItem(tocModeKey, drawer ? 'drawer' : 'dock'); } catch (e) {}
        navSyncPref(tocModeKey);
        // 设置面板里的「目录形态」、目录齿轮与把手/图钉共用这一个状态,谁改都要回显
        $('#navTocModeGroup .btn, #tocGearModeGroup .btn').each(function() {
            const on = String($(this).data('toc-mode')) === (drawer ? 'drawer' : 'dock');
            $(this).toggleClass('btn-secondary', on).toggleClass('btn-outline-secondary', !on);
        });
        tocSyncTop();
        tocSyncPush();   // 常驻↔抽屉会改变主区基准位置,必须重算推开量
        tocSyncRail();
    }
    function tocCloseDrawer() {
        if (!$('.nav-hub').hasClass('toc-open')) return;
        $('.nav-hub').removeClass('toc-open');
        tocSyncPush();
        tocSyncRail();
    }
    tocApplyMode(window.navStorageGet(tocModeKey) === 'drawer' ? 'drawer' : 'dock', false);
    $('#navTocRail').on('click', function() {
        const $hub = $('.nav-hub');
        if (!$hub.hasClass('toc-drawer')) { tocApplyMode('drawer', true); return; }   // 第一次点:收成抽屉并直接打开
        tocSyncTop();   // 打开前再量一次:顶栏可能刚换行变高
        $hub.toggleClass('toc-open');
        tocSyncPush();  // 打开/收起都要重算,否则用上一次的推开量
        tocSyncRail();
    });
    $('#navTocBackdrop').on('click', tocCloseDrawer);
    $('#navTocPin').on('click', function() { tocApplyMode('dock', false); });        // 回常驻侧栏
    // 设置面板里直接选形态(选「抽屉」不自动弹开 —— 面板还开着,弹出来也是被压在下面)
    // 目录齿轮里也放了一份(不复制控件 ID,共用同一键)
    $('#navTocModeGroup, #tocGearModeGroup').on('click', '.btn', function() {
        tocApplyMode(String($(this).data('toc-mode')), false);
    });
    $(document).on('keydown', function(e) {
        if (e.key !== 'Escape' || !$('.nav-hub').hasClass('toc-open')) return;
        // 目录抽屉不是最上层时别抢 Esc:弹窗/确认层/命令面板/足迹/下拉菜单/抽屉菜单开着,先归它们收(2026-12-26)
        if (document.querySelector('.modal.show, .modal.closing, .nav-confirm-back, .offcanvas.show, .offcanvas.showing')) return;
        if (document.body.classList.contains('nav-cmd-open') || document.body.classList.contains('nav-foot-open')) return;
        const openMenus = document.querySelectorAll('.dropdown-menu.show');
        for (let i = 0; i < openMenus.length; i++) {
            if ((openMenus[i]._uiAutoClose || 'true') !== 'false') return;
        }
        tocCloseDrawer();
    });
    // 抽屉里点分类后仅窄屏自动收起；桌面是推开式，收起会打断连续浏览。
    $('#navToc').on('click', '.toc-scroll a', function() {
        if (!$('.nav-hub').hasClass('toc-open')) return;
        if (window.innerWidth >= 1024) return;
        setTimeout(tocCloseDrawer, 120);
    });

    // 目录:大类下的二级分类列表可单独折叠(状态独立于页面折叠,存本机)
    const tocCollapsedKey = 'navTocCollapsed';
    function tocCollapsedSet() {
        try { return new Set(JSON.parse(window.navStorageGet(tocCollapsedKey) || '[]')); }
        catch (e) { return new Set(); }
    }
    (function() {
        const s = tocCollapsedSet();
        $('#navToc .toc-item').each(function() {
            if (!s.has(String($(this).data('toc-cat')))) return;
            $(this).find('> .toc-subs').addClass('d-none');
            $(this).find('> .toc-row > .toc-cheve').addClass('rot');
        });
    })();
    $('#navToc').on('click', '.toc-cheve', function(e) {
        e.preventDefault();
        const $item = $(this).closest('.toc-item'), cat = String($item.data('toc-cat'));
        const s = tocCollapsedSet();
        if (s.has(cat)) s.delete(cat); else s.add(cat);
        try { localStorage.setItem(tocCollapsedKey, JSON.stringify([...s])); } catch (e) {}
        $item.find('> .toc-subs').toggleClass('d-none');
        $(this).toggleClass('rot');
    });
    // 三级分类逐项展开/收起：只动这一组，不改全局「显示三级分类」开关
    $('#navToc').on('click', '.toc-cheve3', function(e) {
        e.preventDefault();
        e.stopPropagation();
        const $row = $(this).closest('.toc-subrow'), collapsed = !$row.hasClass('toc-sub3-collapsed');
        $row.toggleClass('toc-sub3-collapsed', collapsed);
        $(this).toggleClass('rot', collapsed).attr('aria-expanded', collapsed ? 'false' : 'true');
    });

    // 目录齿轮:目录专属设置(与右上角页面设置分开),均存本机
    // defOn:localStorage 里还没写过这个键时的默认值(不传=开,保持原有二级开关行为)
    function bindTocSwitch(btnIds, prefKey, hubCls, defOn) {
        const idList = Array.isArray(btnIds) ? btnIds : [btnIds];
        const sel = idList.join(',');
        const fallback = (defOn === undefined) ? true : !!defOn;
        const saved = window.navStorageGet(prefKey);
        const on = (saved === null) ? fallback : (saved !== '0');
        $(sel).prop('checked', on);
        $('#navToc').toggleClass(hubCls, !on);
        $(sel).on('change', function() {
            const next = this.checked;
            $('#navToc').toggleClass(hubCls, !next);
            try { localStorage.setItem(prefKey, next ? '1' : '0'); } catch (e) {}
            navSyncPref(prefKey);
            $(sel).prop('checked', next);   // 齿轮菜单与总设置两个开关同步
        });
    }
    bindTocSwitch('#tocShowNums', 'navTocNums', 'hide-nums');
    bindTocSwitch(['#tocShowSubs', '#tocGearShowSubs'], 'navTocSubs', 'hide-subs');
    // 三级分类默认收起:展开时目录会一口气列出几十条三级,滚动条直接翻倍;设置里仍可打开
    bindTocSwitch(['#tocShowSub3', '#tocGearShowSub3'], 'navTocSub3', 'hide-sub3', false);
    // 目录列表样式:默认 / 极简 / 时间轴 / 胶囊 / 柔光 / 缎带(存本机;「卡片」样式 2026-11-19 按用户要求删除)
    function applyTocStyle(v) {
        const toc = document.getElementById('navToc');
        if (!toc) return;
        toc.classList.remove('seeseed', 'toc-style-timeline', 'toc-style-pill',
                              'toc-style-soft', 'toc-style-ribbon', 'toc-style-card');
        const styleClass = {
            seeseed: 'seeseed',
            timeline: 'toc-style-timeline',
            pill: 'toc-style-pill',
            soft: 'toc-style-soft',
            ribbon: 'toc-style-ribbon',
            card: 'toc-style-card'
        }[v];
        if (styleClass) toc.classList.add(styleClass);
        $('#tocStyleGroup .btn').each(function() {
            const on = String($(this).data('toc-style')) === (v || 'default');
            $(this).toggleClass('btn-secondary', on).toggleClass('btn-outline-secondary', !on);
        });
    }
    // 白卡从「目录宽度」搬到「列表样式」(2026-12-13):它本来就是表面样式,不是宽度档。
    // 旧存储里 navTocWidth=card 的,一次性折进 navTocStyle,宽度回到自适应。
    if (window.navStorageGet('navTocWidth') === 'card') {
        try { localStorage.setItem('navTocStyle', 'card'); } catch (e) {}
        try { localStorage.setItem('navTocWidth', 'auto'); } catch (e) {}
        navSyncPref('navTocStyle');
    }
    // 旧版存过 'cards' 的浏览器:选项已不存在,回落到默认,否则目录会「没有任何按钮选中」
    let tocStyleSaved = window.navStorageGet('navTocStyle') || 'default';
    if (tocStyleSaved === 'cards') {
        tocStyleSaved = 'default';
        try { localStorage.setItem('navTocStyle', 'default'); } catch (e) {}
        navSyncPref('navTocStyle');
    }
    applyTocStyle(tocStyleSaved);
    $('#tocStyleGroup').on('click', '.btn', function() {
        const v = String($(this).data('toc-style'));
        try { localStorage.setItem('navTocStyle', v); } catch (e) {}
        navSyncPref('navTocStyle');
        applyTocStyle(v);
    });
    // ===== R-14 目录宽度档(auto|narrow)：类挂 #navToc（存储键 navTocWidth），与 tocStyle 叠加；白卡已并入列表样式。
    // 窄栏把首字写入 data-ini 渲染字块，整名放 title，中英切换后由 MutationObserver 重算。
    function tocPaintIni() {
        const toc = document.getElementById('navToc');
        if (!toc) return;
        toc.querySelectorAll('.toc-scroll > a, .toc-row > a').forEach(function (a) {
            const label = a.querySelector('.text-truncate') || a.querySelector('span');
            let txt = (label ? label.textContent : a.textContent) || '';
            txt = txt.replace(/\s+/g, ' ').trim();
            a.setAttribute('data-ini', txt ? Array.from(txt)[0] : '·');
            if (txt) a.setAttribute('title', txt);
        });
    }
    // 目录条目会随筛选/翻译重画;用轻量观察器兜住,不额外挂钩子
    (function watchTocIni() {
        const toc = document.getElementById('navToc');
        if (!toc || !window.MutationObserver) return;
        let timer = 0;
        new MutationObserver(function () {
            clearTimeout(timer);
            timer = setTimeout(tocPaintIni, 120);
        }).observe(toc, { childList: true, subtree: true, characterData: true });
    })();
    window.navTocPaintIni = tocPaintIni;
    function paintTocWidth(v) {
        v = ['auto', 'narrow'].indexOf(String(v)) >= 0 ? String(v) : 'auto';
        const toc = document.getElementById('navToc');
        if (toc) {
            toc.classList.remove('toc-width-narrow', 'toc-width-card');
            if (v !== 'auto') toc.classList.add('toc-width-' + v);
        }
        $('#tocWidthGroup .btn').each(function() {
            const on = String($(this).data('toc-width')) === v;
            $(this).toggleClass('btn-secondary', on)
                   .toggleClass('btn-outline-secondary', !on);
        });
        tocPaintIni();
    }
    function initTocWidth() {
        const key = 'navTocWidth', def = 'auto';
        function read() { const v = navSafeGet(key); return ['auto', 'narrow'].indexOf(v) >= 0 ? v : def; }
        paintTocWidth(read());
        $('#tocWidthGroup').on('click', '.btn', function() {
            const v = String($(this).data('toc-width'));
            navSafeSet(key, v);
            paintTocWidth(v);
        });
    }
    function tocExpandAll() {
        try { localStorage.setItem(tocCollapsedKey, '[]'); } catch (e) {}
        $('#navToc .toc-subs').removeClass('d-none');
        $('#navToc .toc-cheve').removeClass('rot');
    }
    function tocCollapseAll() {
        const cats = $('#navToc .toc-item[data-toc-cat]').map(function() {
            return String($(this).data('toc-cat'));
        }).get();
        try { localStorage.setItem(tocCollapsedKey, JSON.stringify(cats)); } catch (e) {}
        $('#navToc .toc-subs').addClass('d-none');
        $('#navToc .toc-cheve').addClass('rot');
    }
    $('#tocExpandSubs, #tocGearExpand').on('click', tocExpandAll);
    $('#tocCollapseSubs, #tocGearCollapse').on('click', tocCollapseAll);
    // 齿轮的「更多目录设置」:收掉菜单,直接打开全部设置并停在「布局 → 目录与页面」
    $('#tocGearMore').on('click', function() {
        try { if (window.bootstrap && bootstrap.Dropdown) bootstrap.Dropdown.clearMenus(); } catch (e) {}
        const drawer = document.getElementById('navSettingsMenu');
        if (!drawer) return;
        const offcanvas = bootstrap.Offcanvas.getOrCreateInstance(drawer);
        try {
            bootstrap.Tab.getOrCreateInstance(document.getElementById('tabBtn-content')).show();
        } catch (e) {}
        drawer.addEventListener('shown.bs.offcanvas', function onShown() {
            drawer.removeEventListener('shown.bs.offcanvas', onShown);
            const block = document.getElementById('tocSettingsMenu');
            if (block) block.scrollIntoView({ block: 'start', behavior: 'smooth' });
        });
        offcanvas.show();
    });

    // D5 展开/折叠读写：沿用现有键 navCollapsed / navTocCollapsed，不新增存储；expandAll/collapseAll 触发现有按钮处理器。
    window.navCollapse = {
        page: {
            collapsed: function () {
                try { return new Set(JSON.parse(window.navStorageGet('navCollapsed') || '[]')); }
                catch (e) { return new Set(); }
            },
            expandAll: function () { $('#navExpandAll').trigger('click'); },
            collapseAll: function () { $('#navCollapseAll').trigger('click'); }
        },
        toc: {
            collapsed: tocCollapsedSet,
            expandAll: function () { $('#tocExpandSubs').trigger('click'); },
            collapseAll: function () { $('#tocCollapseSubs').trigger('click'); }
        }
    };

    // 目录标题栏的「一键展开 / 收起」:和齿轮里的同一套页面折叠状态,不新增存储键。
    // 图标按当前状态翻转;单点分类头、齿轮全展开/全折叠后都回来同步一次。
    function navPageCats() {
        return document.querySelectorAll('#navGroups > .nav-cat[data-collapse-id]');
    }
    function navAllCatsCollapsed() {
        const cats = navPageCats();
        if (!cats.length) return false;
        return Array.prototype.every.call(cats, function (c) { return c.classList.contains('is-collapsed'); });
    }
    function navSyncTocQuick() {
        const btn = document.getElementById('tocQuickToggle');
        if (!btn) return;
        const allCollapsed = navAllCatsCollapsed();
        const icon = btn.querySelector('i');
        if (icon) icon.className = 'fas ' + (allCollapsed ? 'fa-chevron-down' : 'fa-chevron-up');
        const txt = btn.querySelector('.toc-quick-text');
        if (txt) txt.textContent = allCollapsed ? T('sites.expand', null, '展开') : T('toc.collapse_text', null, '收起');
        const label = allCollapsed ? T('order.expand-all-categories', null, '全部展开分类') : T('order.collapse-all-categorie', null, '全部收起分类');
        btn.title = label;
        btn.setAttribute('data-tip', label);
        btn.setAttribute('aria-label', label);
        btn.setAttribute('aria-pressed', allCollapsed ? 'true' : 'false');
    }
    function navToggleAllCats() {
        if (!navPageCats().length) return;
        const allCollapsed = navAllCatsCollapsed();
        if (window.navCollapse && window.navCollapse.page) {
            if (allCollapsed) window.navCollapse.page.expandAll();
            else window.navCollapse.page.collapseAll();
        } else {
            // API 还没挂好时的兜底:只切类,不动存储,避免造第二套真相。
            Array.prototype.forEach.call(navPageCats(), function (c) {
                c.classList.toggle('is-collapsed', !allCollapsed);
                const t = c.querySelector('.nav-cat-title');
                if (t) t.setAttribute('aria-expanded', String(allCollapsed));
            });
        }
        window.setTimeout(navSyncTocQuick, 60);
    }
    $('#tocQuickToggle').on('click', navToggleAllCats);
    document.addEventListener('click', function (e) {
        if (!e.target || !e.target.closest) return;
        if (e.target.closest('#navGroups .nav-cat-title, #navExpandAll, #navCollapseAll')) {
            window.setTimeout(navSyncTocQuick, 80);
        }
    });
    navSyncTocQuick();

    // 设置:卡片显示详细网址 / 显示编辑按钮(同样只存本机)
    function bindPrefSwitch(btnId, hubCls, prefKey, defOn) {
        const raw = window.navStorageGet(prefKey);
        const on = raw === null ? !!defOn : raw === '1';   // defOn:没存过时的默认值
        $(btnId).prop('checked', on);
        $('.nav-hub').toggleClass(hubCls, on);
        $(btnId).on('change', function() {
            $('.nav-hub').toggleClass(hubCls, this.checked);
            try { localStorage.setItem(prefKey, this.checked ? '1' : '0'); } catch (e) {}
            navSyncPref(prefKey);
        });
    }
    bindPrefSwitch('#setShowUrl', 'show-url', 'navShowUrl');
    // 「网址显示」整行只在上面的开关打开时才有意义(2026-11-18):关掉还摆着这个下拉,
    // 调它卡片毫无变化,只会让人以为设置坏了。三处要同步:初始态、拨开关、切界面模式。
    navSyncUrlModeRow($('#setShowUrl').prop('checked'));
    $('#setShowUrl').on('change', function() { navSyncUrlModeRow(this.checked); });
    bindPrefSwitch('#setShowActions', 'show-actions', 'navShowActions');
    bindPrefSwitch('#setShowTools', 'show-tools', 'navShowTools', false);   // 「我的 HTML 工具」默认收起,存过 '1' 才显示
    // 标签与体检状态显隐(2026-11-18):默认显示,存 '0' 才藏;独立于界面模式(浏览/编辑/专注不控制)
    function bindShowSwitch(btnId, hideCls, prefKey) {
        const off = window.navStorageGet(prefKey) === '0';
        $(btnId).prop('checked', !off);
        const apply = on => $('.nav-hub').toggleClass(hideCls, !on);
        apply(!off);
        $(btnId).on('change', function() {
            apply(this.checked);
            try { localStorage.setItem(prefKey, this.checked ? '1' : '0'); } catch (e) {}
            navSyncPref(prefKey);
        });
    }
    bindShowSwitch('#setShowTags', 'hide-tags', 'navShowTags');
    bindShowSwitch('#setShowHealth', 'hide-health', 'navShowHealth');
    // 内置网站分组显隐(2026-11-23 用户要求「选项里可以打开和关闭」):
    // 只加一个 body 级 class,整组(卡片区 + 左侧目录 + 分类条/tab)一起收起,站点本身不动。
    function navSyncBuiltinTip() {
        const tip = document.getElementById('navBuiltinTip');
        if (!tip) return;
        const hub = document.querySelector('.nav-hub');
        const hide = !!(hub && hub.classList.contains('hide-builtin'));
        const visibleCats = Array.prototype.filter.call(
            document.querySelectorAll('#navGroups .nav-cat'),
            function(el) { return el.getClientRects().length > 0; }
        ).length;
        // 只在「关掉了 + 页面上再没有别的分类」时提示,否则提示条反而添乱
        tip.classList.toggle('d-none', !(hide && visibleCats === 0));
    }
    window.navSyncBuiltinTip = navSyncBuiltinTip;
    bindShowSwitch('#setShowBuiltinCat', 'hide-builtin', 'navShowBuiltinCat');
    $('#setShowBuiltinCat').on('change', function() {
        // 可见分组数变了:分类条 / 吸顶 tabs 要重算,否则会留下一条空导航
        if (window.navRefreshCatNav) window.navRefreshCatNav();
        navSyncBuiltinTip();
    });
    $('#navBuiltinTipShow').on('click', function() {
        $('#setShowBuiltinCat').prop('checked', true).trigger('change');
        navSyncBuiltinTip();
    });
    navSyncBuiltinTip();
    // 卡片操作按钮总开关：关掉后悬停/常显/触屏都不出 ✎/×，编辑/删除仍可走卡片右键菜单。
    bindShowSwitch('#setCardActions', 'hide-actions', 'navShowCardActions');
    function navSyncCardActionsRow() {
        const on = window.navStorageGet('navShowCardActions') !== '0';
        $('#setShowActions').prop('disabled', !on)
            .closest('.form-check').toggleClass('opacity-50', !on);
    }
    navSyncCardActionsRow();
    $('#setCardActions').on('change', navSyncCardActionsRow);

    // 网址显示方式(2026-11-12):clip=单行省略号,wrap=完整换行
    // 整行显隐由「卡片显示详细网址」开关驱动(2026-11-18),见 navSyncUrlModeRow
    function navSyncUrlModeRow(on) { $('#setUrlModeRow').toggleClass('d-none', !on); }
    (function initUrlMode() {
        const key = 'navUrlMode';
        function apply(v) { $('.nav-hub').toggleClass('url-wrap', v === 'wrap'); }
        const val = window.navStorageGet(key) || 'clip';
        $('#setUrlMode').val(val).on('change', function() {
            try { localStorage.setItem(key, this.value); } catch (e) {}
            navSyncPref(key);
            apply(this.value);
        });
        apply(val);
    })();

    // 字号档位(2026-11-12):写 html[data-nav-fs],CSS 只缩放文字不改栅格。
    // 没选过时不写属性,由 CSS 的 ≥1600px 媒体查询自动放大到 1.1。
    (function initNavFontScale() {
        const key = 'navFontScale';
        function paint(v) {
            const root = document.documentElement;
            if (v) root.setAttribute('data-nav-fs', v);
            else root.removeAttribute('data-nav-fs');
            $('#navFontScaleGroup .btn').each(function() {
                const mine = String($(this).data('nav-fs'));
                $(this).toggleClass('btn-secondary', mine === v)
                       .toggleClass('btn-outline-secondary', mine !== v);
            });
        }
        paint(window.navStorageGet(key) || '');
        window.__navPaintFontScale = paint;
        $('#navFontScaleGroup').on('click', '.btn', function() {
            const v = String($(this).data('nav-fs'));
            try { localStorage.setItem(key, v); } catch (e) {}
            navSyncPref(key);
            paint(v);
        });
    })();

    // 卡片密度三档(2026-11-19):只改间距/内边距/行高,不改栅格与字号。
    (function initNavDensity() {
        const key = 'navDensity';
        function paint(v) {
            v = ['compact', 'relaxed'].includes(v) ? v : 'comfortable';
            const hub = document.querySelector('.nav-hub');
            if (hub) {
                hub.classList.remove('dens-compact', 'dens-comfortable', 'dens-relaxed');
                hub.classList.add('dens-' + v);
            }
            $('#navDensityGroup .btn').each(function() {
                const mine = String($(this).data('density'));
                $(this).toggleClass('btn-secondary', mine === v)
                       .toggleClass('btn-outline-secondary', mine !== v);
            });
        }
        paint(window.navStorageGet(key) || 'comfortable');
        window.__navPaintDensity = paint;
        $('#navDensityGroup').on('click', '.btn', function() {
            const v = String($(this).data('density'));
            try { localStorage.setItem(key, v); } catch (e) {}
            navSyncPref(key);
            paint(v);
        });
    })();

    // ===== R-10 简介行数档(1|2|3)：存储键 navCardDescLines（默认 2，非法回落 2），写 --nav-desc-lines 并同步按钮态 =====
    function paintNavDescLines(v) {
        v = ['1', '2', '3'].indexOf(String(v)) >= 0 ? String(v) : '2';
        document.documentElement.style.setProperty('--nav-desc-lines', v);
        $('#navDescLinesGroup .btn').each(function() {
            const on = String($(this).data('desc-lines')) === v;
            $(this).toggleClass('btn-secondary', on)
                   .toggleClass('btn-outline-secondary', !on);
        });
    }
    function initNavDescLines() {
        const key = 'navCardDescLines', def = '2';
        function read() { const v = navSafeGet(key); return ['1', '2', '3'].indexOf(v) >= 0 ? v : def; }
        paintNavDescLines(read());
        $('#navDescLinesGroup').on('click', '.btn', function() {
            const v = String($(this).data('desc-lines'));
            navSafeSet(key, v);
            paintNavDescLines(v);
        });
    }

    // 设置:卡片布局(默认卡片/大图标/紧凑列表)与主题色(覆盖 .nav-hub 内 --accent,不影响宿主)
    const navLayoutKey = 'navLayout', navAccentKey = 'navAccent',
          navColsEvenKey = 'navColsEven', navColsCountKey = 'navColsCount';
    // 2026-11-23:恢复 11-21 的六档布局(卡片 / 大图标 / 媒体行 / 杂志 / 极简 / 分栏)。
    // 11-22 曾精简为三档并把退役值归并;本次回迁后白名单恢复六值,未知值仍回落卡片。
    const NAV_LAYOUT_SURVIVORS = ['card', 'icon', 'list', 'mag', 'min', 'cols'];
    const NAV_LAYOUT_LEGACY = {};
    function navNormalizeLayout(v) {
        if (NAV_LAYOUT_SURVIVORS.indexOf(v) >= 0) return v;
        if (NAV_LAYOUT_LEGACY[v]) return NAV_LAYOUT_LEGACY[v];
        return 'card';
    }
    // 2026-12-21 新版审核：手机端首次访问默认用「媒体行」（左图标 + 标题/简介一行），
    // 桌面端仍默认卡片；用户一旦手动选过布局，以本机保存值为准。
    function navDefaultLayout() {
        try {
            if (window.matchMedia && window.matchMedia('(max-width: 767.98px)').matches) return 'list';
        } catch (e) {}
        return 'card';
    }
    function applyNavLayout(v) {
        v = navNormalizeLayout(v);
        const $hub = $('.nav-hub');
        $hub.removeClass('lyr-icon lyr-list lyr-mag lyr-min lyr-cols cols-even');
        if (v !== 'card') $hub.addClass('lyr-' + v);
        // 「齐列」是分栏的从属开关,切到别的布局就失效(不删设置,切回来还在)
        $hub.toggleClass('cols-even', v === 'cols' && window.navStorageGet(navColsEvenKey) === '1');
        $('#navLayoutGroup .btn, #navQuickLayoutGroup .btn').each(function() {
            const on = String($(this).data('layout')) === v;
            $(this).toggleClass('btn-secondary', on).toggleClass('btn-outline-secondary', !on);
        });
        navSyncLayoutDeps(v);
        // 点击热力把颜色刷在「外层列」上;大图标需要它完全退场,切布局后重算一次
        if (typeof window.navApplyClickHeat === 'function') window.navApplyClickHeat();
    }
    // 只对特定布局生效的设置项,不适用时直接隐藏(免得选了没反应像坏了)
    function navSyncLayoutDeps(v) {
        const layout = v || window.navStorageGet(navLayoutKey) || navDefaultLayout();
        $('#setIconBlock').toggleClass('d-none', layout !== 'icon');
        $('#setColsBlock').toggleClass('d-none', layout !== 'cols');
        $('#setShowUrl').closest('.form-check').toggleClass('d-none', layout === 'min');
    }
    navSyncLayoutDeps();
    (function initNavLayout() {
        const raw = window.navStorageGet(navLayoutKey) || navDefaultLayout();
        const norm = navNormalizeLayout(raw);
        if (norm !== raw) { try { localStorage.setItem(navLayoutKey, norm); } catch (e) {} navSyncPref(navLayoutKey); }
        applyNavLayout(norm);
    })();
    // 布局细节(大图标):每行最多/对齐/图标大小/间距 —— 写 CSS 变量,.lyr-icon 的网格与图标全部跟着走
    function navApplyLayoutExtras() {
        const cols = window.navStorageGet('navIconCols') || 'auto';
        const align = window.navStorageGet('navIconAlign') || 'start';
        const fav = window.navStorageGet('navIconSize') || '34';
        const gap = window.navStorageGet('navIconGap') || 'normal';
        let colsVal;
        if (cols !== 'auto' && align !== 'start') colsVal = 'repeat(' + cols + ', 104px)';
        else if (cols !== 'auto') colsVal = 'repeat(' + cols + ', minmax(0, 1fr))';
        else if (align !== 'start') colsVal = 'repeat(auto-fit, 104px)';
        const hub = document.querySelector('.nav-hub');
        if (!hub) return;
        hub.classList.toggle('ialign', align !== 'start');   // 对齐模式切 flex:grid 空轨道会吃掉 justify 空隙
        hub.style.setProperty('--icon-cols', colsVal || 'repeat(auto-fill, minmax(104px, 1fr))');
        hub.style.setProperty('--icon-justify', align === 'center' ? 'center' : align === 'between' ? 'space-between' : align === 'evenly' ? 'space-evenly' : 'start');
        let rowMax = 'none';
        if (cols !== 'auto') {
            const n = parseInt(cols, 10);
            rowMax = (n * 104 + (n - 1) * 12) + 'px';   // 容器封顶:满行恰好 N 个
        }
        hub.style.setProperty('--icon-row-max', rowMax);
        hub.style.setProperty('--icon-favsize', fav + 'px');
        hub.style.setProperty('--icon-gap', gap === 'tight' ? '.5rem' : gap === 'wide' ? '1.3rem' : '.9rem');
    }
    navApplyLayoutExtras();
    [['#setIconCols', 'navIconCols'], ['#setIconAlign', 'navIconAlign'],
     ['#setIconSize', 'navIconSize'], ['#setIconGap', 'navIconGap']].forEach(function(pair) {
        $(pair[0]).val(window.navStorageGet(pair[1]) || (pair[0] === '#setIconSize' ? '34' : pair[0] === '#setIconGap' ? 'normal' : pair[0] === '#setIconAlign' ? 'start' : 'auto'));
        $(pair[0]).on('change', function() {
            try { localStorage.setItem(pair[1], this.value); } catch (e) {}
            navSyncPref(pair[1]);
            navApplyLayoutExtras();
        });
    });
    $('#navLayoutGroup, #navQuickLayoutGroup').on('click', '.btn', function() {
        const v = navNormalizeLayout(String($(this).data('layout')));
        try { localStorage.setItem(navLayoutKey, v); } catch (e) {}
        navSyncPref(navLayoutKey);
        applyNavLayout(v);
    });
    // ===== R-02 / R-03 布局预设接线：只把 NavPresets.apply 写入的既有键刷回控件，不写存储、不发请求；用户仍可单独改卡型 =====
    function syncPresetButtons(id) {
        // 抽屉预设按钮选中态由本函数
        // 唯一写入;禁止在别处另写一套 active / aria-pressed。
        $('#navPresetGroup .btn').each(function() {
            const on = String($(this).data('preset')) === id;
            $(this).toggleClass('active', on)
                   .attr('aria-pressed', on ? 'true' : 'false');
        });
    }
    function applyPresetNow(id) {
        if (!id) return;
        // 1. 卡型布局:既有 applier(白名单仍只有 card / icon / list)
        applyNavLayout(window.navStorageGet(navLayoutKey) || navDefaultLayout());
        // 2. 目录形态 / 目录样式:既有 applier
        tocApplyMode(window.navStorageGet(tocModeKey) === 'drawer' ? 'drawer' : 'dock', false);
        applyTocStyle(window.navStorageGet('navTocStyle') || 'default');
        // 3. 显隐子开关:按注册表重刷勾选与界面类(clock/toc/search/recent/tools/url/cardactions/actions)
        //    枚举型偏好(descLines/tocWidth)走自身 applier 重刷,不写勾选框。
        NAV_UI_PREFS.forEach(function(p) {
            if (p.enum) { p.apply(navEnumVal(p)); return; }
            const on = navPrefVal(p);
            p.apply(on);
            $(p.input).prop('checked', on);
        });
        // 4. 标签 / 体检状态 / 网址换行:既有本机键对应类名同步(对应 bindShowSwitch / initUrlMode)
        $('.nav-hub').toggleClass('hide-tags', window.navStorageGet('navShowTags') === '0');
        $('.nav-hub').toggleClass('hide-health', window.navStorageGet('navShowHealth') === '0');
        $('.nav-hub').toggleClass('url-wrap', window.navStorageGet('navUrlMode') === 'wrap');
        // 2026-11-24 修「开关关了绿点还在」:预设会写 navShowTags / navShowHealth,
        // 原来只同步了 hub 类、没同步复选框 —— 于是面板显示"关"、页面上点还在(或反过来)。
        $('#setShowTags').prop('checked', window.navStorageGet('navShowTags') !== '0');
        $('#setShowHealth').prop('checked', window.navStorageGet('navShowHealth') !== '0');
        // 4b. R-17:gallery / portal 预设 hub 标记类(纯类名、无新节点);其余档摘类。只加这一步,不重排原有顺序。
        $('.nav-hub').toggleClass('nav-preset-gallery', id === 'gallery');
        $('.nav-hub').toggleClass('nav-preset-portal', id === 'portal');
        // 5. 密度:直接调用 paint 刷新（之前 .trigger('click') 的合成点击冒泡到 document，
        //    会被下拉垫片当成「点菜单外」把快捷设置收起；这里只刷界面，不伪造用户点击）。
        const dens = window.navStorageGet('navDensity') || 'comfortable';
        if (window.__navPaintDensity) window.__navPaintDensity(dens);
        // 6. 字号:同上直接 paint；空值也走 paint，让「自动」按钮保持正确高亮。
        const fs = window.navStorageGet('navFontScale') || '';
        if (window.__navPaintFontScale) window.__navPaintFontScale(fs);
        // 7. 页面宽度:既有 applier
        navApplyPageWidth();
        navPaintUiMode();
        // 8. 两组 preset 按钮选中态唯一写入点
        syncPresetButtons(id);
    }
    // 点击 [data-preset]:交 NavPresets.apply 写键;它写完派发 nav:presetchange,
    // 由下方监听统一刷界面,本段不直接改布局类名。
    $(document).on('click', '[data-preset]', function() {
        const id = String($(this).data('preset'));
        if (window.NavPresets && typeof window.NavPresets.apply === 'function') {
            window.NavPresets.apply(id);
        }
    });
    document.addEventListener('nav:presetchange', function(e) {
        const id = e.detail && e.detail.id;
        applyPresetNow(id);
        navSyncPref('navLayoutPreset');   // 预设批量写盘后合并回推一次（防抖由 NavSync 内部合并）
    });
    // 初始化:按本机已存 preset 同步一次按钮选中态与 hub 标记类(首帧界面由既有初始化链路刷好,
    // 这里只对齐选中态;portal / gallery 的视觉类必须在这里补一次,否则首帧只读到键、读不到类)
    (function initPresetSync() {
        let id = 'classic';
        try {
            if (window.NavPresets && typeof window.NavPresets.read === 'function') {
                id = window.NavPresets.read().id;
            }
        } catch (e) {}
        syncPresetButtons(id);
        const hub = document.querySelector('.nav-hub');
        if (hub) {
            hub.classList.toggle('nav-preset-gallery', id === 'gallery');
            hub.classList.toggle('nav-preset-portal', id === 'portal');
        }
    })();
    // 分栏细节:齐列 / 流入(默认)。只在分栏布局下露出,值存本机
    function navColsEvenChanged(on) {
        try { localStorage.setItem(navColsEvenKey, on ? '1' : '0'); } catch (e) {}
        navSyncPref(navColsEvenKey);
        $('#setColsEven').prop('checked', on);
        $('.nav-hub').toggleClass('cols-even', on);
    }
    $('#setColsEven').prop('checked', window.navStorageGet(navColsEvenKey) === '1')
        .on('change', function() { navColsEvenChanged(this.checked); });
    // 分栏列数:设置里选 2/3/4,这里按窗口宽度封顶后写 --cols-count
    // (≥1200 用所选值;992–1199 最多 2;992 以下 1)。流入与齐列共用这一个数。
    function navApplyColsCount() {
        const hub = document.querySelector('.nav-hub');
        if (!hub) return;
        const want = parseInt(window.navStorageGet(navColsCountKey) || '3', 10) || 3;
        const w = window.innerWidth;
        const cap = w >= 1200 ? want : (w >= 992 ? Math.min(want, 2) : 1);
        hub.style.setProperty('--cols-count', String(cap));
    }
    navApplyColsCount();
    let navColsRaf = 0;   // 窗口拖动时每次 resize 都改 CSS 变量会抖,合并到一帧
    // P1 新增的量宽类(R-12 分类溢出条)挂到这条既有 rAF resize 链路里,不再另起第二个全局 resize 监听。
    const navResizeHooks = [];
    // 2026-11-23:分类导航(分类条 / 吸顶 tabs)显隐重算。设置里开关「内置网站」后不触发 resize,
    // 但可见分组数变了,必须让两套导航重新判断自己该不该出现。
    const navCatNavRefreshHooks = [];
    window.addEventListener('resize', function() {
        if (navColsRaf) return;
        navColsRaf = requestAnimationFrame(function() {
            navColsRaf = 0;
            navApplyColsCount();
            tocSyncTop();   // 顶栏换行高度会变,抽屉起点跟着改
            navResizeHooks.forEach(function(fn) { if (typeof fn === 'function') fn(); });
        });
    });
    function navColsCountChanged(v) {
        try { localStorage.setItem(navColsCountKey, String(v)); } catch (e) {}
        navSyncPref(navColsCountKey);
        $('#setColsCount').val(String(v));
        navApplyColsCount();
    }
    $('#setColsCount').val(window.navStorageGet(navColsCountKey) || '3')
        .on('change', function() { navColsCountChanged(this.value); });
    // 每栏条目:分栏布局下每个分类内部一行放 1 条还是 2 条(0 = 交给容器宽度自适应)
    const navCardsColsKey = 'navCardsCols';
    function navApplyCardsCols() {
        const v = window.navStorageGet(navCardsColsKey) || '0';
        const $hub = $('.nav-hub');
        if (v === '1' || v === '2') $hub.attr('data-cards-cols', v);
        else $hub.removeAttr('data-cards-cols');
    }
    function navCardsColsChanged(v) {
        try { localStorage.setItem(navCardsColsKey, String(v)); } catch (e) {}
        navSyncPref(navCardsColsKey);
        $('#setCardsCols, #qcCardsCols').val(String(v));
        navApplyCardsCols();
    }
    $('#setCardsCols').val(window.navStorageGet(navCardsColsKey) || '0')
        .on('change', function() { navCardsColsChanged(this.value); });
    $('#qcCardsCols').val(window.navStorageGet(navCardsColsKey) || '0')
        .on('change', function() { navCardsColsChanged(this.value); });
    navApplyCardsCols();
    // 主题色:预设均为明暗双档(data-accent / data-accent-dark),自定义色在暗色下自动提亮
    function navIsDark() {
        // html 上的 data-bs-theme 恒有值(light/dark),不能再用 || 短路 —— 否则
        // 极光皮挂在 body 上的 data-bs-theme=dark 永远读不到(2026-12-16)
        const html = document.documentElement.getAttribute('data-bs-theme');
        const body = document.body && document.body.getAttribute('data-bs-theme');
        if (html === 'dark' || body === 'dark') return true;
        if (html === 'light' || body === 'light') return false;
        return !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
    }
    function navHexToRgb(v) {
        const m = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.exec(String(v || ''));
        if (!m) return null;
        let h = m[1];
        if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
        const n = parseInt(h, 16);
        return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    }
    function navRgbLum(rgb) {
        const f = function(c) { c /= 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
        return 0.2126 * f(rgb[0]) + 0.7152 * f(rgb[1]) + 0.0722 * f(rgb[2]);
    }
    // 暗色下自定义色自动提亮：按亮度补白到预设亮度水平（~0.28，封顶 62%），避免中灰被冲成近白导致白字不可读。
    function navLiftForDark(hex) {
        const base = navHexToRgb(hex);
        if (!base) return 'color-mix(in srgb, ' + hex + ' 78%, white)';
        let rgb = base, lum = navRgbLum(rgb), mix = 0;
        if (lum >= 0.24) return hex;   // 本身就够亮,别再往白里推
        while (mix < 0.62 && lum < 0.28) {
            mix += 0.06;
            rgb = base.map(function(c) { return Math.round(c + (255 - c) * mix); });
            lum = navRgbLum(rgb);
        }
        return '#' + rgb.map(function(x) { return ('0' + x.toString(16)).slice(-2); }).join('');
    }
    function resolveAccent(v) {
        if (!v) return '';
        if (navIsDark()) {
            const hex = /^#[0-9a-fA-F]{3,8}$/.test(v) ? v : '';
            const paired = hex ? $('#navAccentRow .nav-swatch[data-accent="' + hex + '"]').attr('data-accent-dark') : '';
            return paired || navLiftForDark(v);
        }
        return v;
    }
    function applyNavAccent(v) {
        const rv = resolveAccent(v);
        // :root 与 body 同时写：皮肤把 --nav-accent 声明在 body[data-nav-theme] 上，只写 :root 会被覆盖；清空时一起移除。
        [document.documentElement, document.body].forEach(function(el) {
            if (!el) return;
            if (rv) el.style.setProperty('--nav-accent', rv);
            else el.style.removeProperty('--nav-accent');
        });
        $('#navAccentRow .nav-swatch').each(function() {
            $(this).toggleClass('active', String($(this).data('accent') || '') === String(v || ''));
        });
    }
    window.applyNavAccent = applyNavAccent; window.navAccentKey = navAccentKey;   // theme.js 取用(壁纸取色自动跟随)
    if (navIsDark()) {
        // 暗色下色板圆点也预览各自那一档的颜色
        $('#navAccentRow .nav-swatch[data-accent-dark]').each(function() {
            this.style.background = this.getAttribute('data-accent-dark');
        });
    }
    const navAccentVal = window.navStorageGet(navAccentKey) || '';
    if (navAccentVal) $('#navAccentCustom').val(navAccentVal);
    applyNavAccent(navAccentVal);
    $('#navAccentRow').on('click', '.nav-swatch', function() {
        const v = String($(this).data('accent') || '');
        if (v) try { localStorage.setItem(navAccentKey, v); } catch (e) {} else { try { localStorage.removeItem(navAccentKey); } catch (e) {} }
        navSyncPref(navAccentKey);
        applyNavAccent(v);
    });
    $('#navAccentCustom').on('input', function() {
        try { localStorage.setItem(navAccentKey, this.value); } catch (e) {}
        navSyncPref(navAccentKey);
        applyNavAccent(this.value);
    });
    // 壁纸主题色:手动取色 + 自动跟随开关(色片点击走 navAccentRow 的委托,与预设色同路)
    $('#navWallPaletteBtn').on('click', function() { if (window.navExtractAndStore) navExtractAndStore(true); });
    $('#navWallAccentAuto').prop('checked', window.navStorageGet('navWallAccentAuto') === '1')
        .on('change', function() {
            try { localStorage.setItem('navWallAccentAuto', this.checked ? '1' : '0'); } catch (e) {}
            navSyncPref('navWallAccentAuto');
            if (this.checked && window.navExtractAndStore) navExtractAndStore(true);   // 开启即取一次并应用
        });
    // 壁纸 tab:更换壁纸(触发隐藏的文件框)+ 遮罩/模糊滑杆
    $('#navWallChangeBtn').on('click', function() { $('#navBgUpload').trigger('click'); });
    $('#navWallMaskR').on('input', function() { try { localStorage.setItem('navWallMask', this.value); } catch (e) {} navSyncPref('navWallMask'); if (window.navApplyWallTweaks) navApplyWallTweaks(); });
    $('#navWallBlurR').on('input', function() { try { localStorage.setItem('navWallBlur', this.value); } catch (e) {} navSyncPref('navWallBlur'); if (window.navApplyWallTweaks) navApplyWallTweaks(); });

    // 设置:顶部搜索框显隐(默认可见,仅当本机存了 '0' 才隐藏)
    const showSearchOn = window.navStorageGet('navShowSearch') !== '0';
    $('#setShowSearch').prop('checked', showSearchOn);
    $('#navWebSearch').toggle(showSearchOn);
    // 设置:搜索框右侧天气胶囊显隐(2026-12-18 P21,默认开,仅当 navShowWeather 存了 '0' 才关)
    // 全部设置与快捷设置两个开关同键同步;body 级 class 立刻生效,pet.js 懒加载时按同一键初始化。
    const showWeatherOn = window.navStorageGet('navShowWeather') !== '0';
    // 2026-12-21:搜索框是天气胶囊的挂载点；搜索框隐藏时两个天气开关置灰并显示原因，
    // 重新打开搜索框后恢复可用，同时立刻重算胶囊显隐，避免出现“开关开着但胶囊不见了”的错觉。
    window.navSyncWeatherSwitchState = function () {
        const searchOn = $('#setShowSearch').prop('checked');
        const weatherInputs = $('#setShowWeather, #navQuickShowWeather');
        weatherInputs.prop('disabled', !searchOn)
            .closest('.form-check').toggleClass('opacity-50', !searchOn)
            .attr('title', searchOn ? '' : T('sites.weather-needs-search', null, '先打开顶部搜索框才能显示天气胶囊'));
        weatherInputs.closest('.form-check').find('label').attr('title', searchOn ? '' : T('sites.weather-needs-search', null, '先打开顶部搜索框才能显示天气胶囊'));
    };
    $('#setShowWeather, #navQuickShowWeather').prop('checked', showWeatherOn);
    document.body.classList.toggle('nav-hide-wxchip', !showWeatherOn);
    window.navSyncWeatherSwitchState();
    $('#setShowWeather, #navQuickShowWeather').on('change', function() {
        const on = !!this.checked;
        $('#setShowWeather, #navQuickShowWeather').prop('checked', on);
        document.body.classList.toggle('nav-hide-wxchip', !on);
        try { localStorage.setItem('navShowWeather', on ? '1' : '0'); } catch (e) {}
        navSyncPref('navShowWeather');
        window.navWxChipApply && window.navWxChipApply();
    });
    $('#setShowSearch').on('change', function() {
        const on = !!this.checked;
        $('#navWebSearch').toggle(on);
        try { localStorage.setItem('navShowSearch', on ? '1' : '0'); } catch (e) {}
        navSyncPref('navShowSearch');
        window.navSyncWeatherSwitchState();
        window.navWxChipApply && window.navWxChipApply();
    });
    // 手机端把低频的布局预设、文件夹备份默认折叠；桌面端自动展开，保留原来的直达体验。
    (function syncMobileLowFreqDetails() {
        const mq = window.matchMedia ? window.matchMedia('(max-width: 1023.98px)') : null;
        const apply = function () {
            const mobile = !!(mq && mq.matches);
            const presets = document.getElementById('navPresetDetails');
            if (presets) presets.open = !mobile;
            const fsDetails = document.getElementById('navFsDetails');
            if (fsDetails) fsDetails.open = !mobile;
        };
        apply();
        if (mq && mq.addEventListener) mq.addEventListener('change', apply);
        else if (mq && mq.addListener) mq.addListener(apply);
    })();
    // 设置:页面宽度(蒸馏 Pinsflora --wrap-w)——写到 <html> 的 --nav-wrap-w(base 壳 main 的 max-width),
    // 同时落 data-nav-wrap 档位,CSS 按档位对目录做 zoom(宽度+字号一起缩放)
    function navApplyPageWidth() {
        const w = window.navStorageGet('navPageWidth') || 'default';
        document.documentElement.style.setProperty('--nav-wrap-w',
            w === 'default' ? '1400px' : (w === '100' ? '100%' : w + '%'));
        document.documentElement.setAttribute('data-nav-wrap', 'w' + w);
        // 宽度档会 zoom 目录，推开量与抽屉起点得跟着重新量
        tocSyncTop();
        tocSyncPush();
    }
    $('#setPageWidth').val(window.navStorageGet('navPageWidth') || 'default');
    $('#setPageWidth').on('change', function() {
        try { localStorage.setItem('navPageWidth', this.value); } catch (e) {}
        navSyncPref('navPageWidth');
        navApplyPageWidth();
    });
    navApplyPageWidth();

    // 设置:站点打开方式(2026-12-19):blank=新标签页(newblank,默认) / self=页面内打开(当前标签页)。
    // 卡片、子页/备用行、最近使用/星标 chips、右键/长按菜单和快捷键统一走这一份偏好。
    const NAV_OPEN_SEL = 'a.site-card, .sub-item-row, .nav-mini-row a.nav-chip, .nav-empty-rec';
    function navOpenMode() { return navSafeGet('navOpenMode') === 'self' ? 'self' : 'blank'; }
    function navApplyOpenMode(root) {
        const self = navOpenMode() === 'self';
        const scope = (root && root.querySelectorAll) ? root : document;
        const list = [];
        if (scope.matches && scope.matches(NAV_OPEN_SEL)) list.push(scope);
        scope.querySelectorAll(NAV_OPEN_SEL).forEach(function (a) { list.push(a); });
        list.forEach(function (a) {
            a.target = self ? '_self' : '_blank';
            if (self) a.removeAttribute('rel');
            else a.setAttribute('rel', 'noopener noreferrer');
        });
    }
    function navOpenUrl(url) {
        if (!url) return;
        if (navOpenMode() === 'self') window.location.href = url;
        else window.open(url, '_blank', 'noopener');
    }

    // 子页/备用浮动按钮(2026-12-19):实现统一在 nav-card-render.js，这里保留既有入口名。
    function navSyncSubBtn(col) {
        if (window.NavCardRender && window.NavCardRender.syncSubActions) {
            return window.NavCardRender.syncSubActions(col);
        }
    }
    window.navSyncSubBtn = navSyncSubBtn;
    document.querySelectorAll('.nav-hub [data-site-item]').forEach(function (col) { navSyncSubBtn(col); });
    window.navOpenMode = navOpenMode;
    window.navApplyOpenMode = navApplyOpenMode;
    window.navOpenUrl = navOpenUrl;
    $('#setOpenMode').val(navOpenMode()).on('change', function() {
        try { localStorage.setItem('navOpenMode', this.value === 'self' ? 'self' : 'blank'); } catch (e) {}
        navSyncPref('navOpenMode');
        navApplyOpenMode(document);
    });
    navApplyOpenMode(document);

    // ===== 通知三通道：桌面通知 + 语音朗读（受 navPetSpeak 控制）+ 宠物气泡（工作档不被碎碎念顶掉）；任一不可用不影响其余 =====
    function petNotify(title, body, opts) {
        const o = opts || {};
        const head = String(title || '');
        const text = String(body || T('sites.default-nav-title', null, '网址导航'));
        if (window.navPetSay) window.navPetSay('🔔 ' + head + (body ? ' · ' + text : ''), o.ms || 4200, 3);
        if (o.speak !== false && window.petSpeak) { try { window.petSpeak(head + '。' + text); } catch (e) {} }
        if (window.navStorageGet('navPetNotify') !== '1' || !window.Notification) return 'off';
        const fire = function() {
            try { new Notification(T('sites.pet-prefix', null, '小鲸鱼 · ') + head, { body: text, tag: 'nav-pet' }); return 'sent'; }
            catch (e) { return 'error'; }
        };
        if (Notification.permission === 'granted') return fire();
        if (Notification.permission !== 'denied') {
            Notification.requestPermission().then(function(p) { if (p === 'granted') fire(); });
            return 'pending';
        }
        return 'denied';
    }
    window.petNotify = petNotify;

    // ===== 设置面板问号统一走 nav-tip.js 气泡（data-tip），点击固定/收起；旧 help-bubble 已移除 =====
    document.addEventListener('click', function(e) {
        const icon = e.target.closest('.nav-help');
        if (!icon) return;
        e.stopPropagation();   // 防止垫片的外点关闭逻辑把设置菜单一起收起
        if (window.navTipToggle) window.navTipToggle(icon);
    });

    document.addEventListener('click', function(e) {
        const el = e.target.closest('[data-proxy-click]');
        if (!el) return;
        const sel = el.getAttribute('data-proxy-click') || '';
        if (!sel) return;
        let target = null;
        try { target = document.querySelector(sel); } catch (err) { return; }
        if (target && target !== el) target.click();
    });
    // 手机「更多」菜单点完一项即收起(弹窗/抽屉随后由 data-bs-toggle 打开)
    document.addEventListener('click', function(e) {
        const item = e.target.closest('.nav-mobile-more-menu .dropdown-item');
        if (!item) return;
        const menu = item.closest('.dropdown-menu');
        if (!menu) return;
        // 统一走 shim 的 closeMenu:派发 hide/hidden、归位 portal、把 aria-expanded 还给真正的开关(2026-12-26)
        const toggle = menu._uiToggle || document.getElementById('navMoreBtn');
        if (window.bootstrap && bootstrap.Dropdown && toggle) {
            bootstrap.Dropdown.getOrCreateInstance(toggle).hide();
            return;
        }
        menu.classList.remove('show');
        if (toggle) toggle.setAttribute('aria-expanded', 'false');
    });

    // ===== 内联 onclick 改用 data-on-click 委托，集中逻辑且兼容严格 CSP；不额外 preventDefault =====
    document.addEventListener('click', function(e) {
        const el = e.target.closest('[data-on-click]');
        if (!el) return;
        const act = el.getAttribute('data-on-click');
        if (act === 'toggle') {
            const sel = el.getAttribute('data-target');
            if (sel) $(sel).toggleClass('d-none');
            return;
        }
        if (act === 'copy-value') {
            const sel = el.getAttribute('data-source');
            const $src = sel ? $(sel) : null;
            if (window.navCopyText && $src && $src.length) window.navCopyText($src.val());
            return;
        }
        const fn = window[act];
        if (typeof fn === 'function') { fn(); return; }
        // 桌宠 AI 按需加载：pet-ai.js 未到位时先拉脚本再执行入口
        if (act === 'petAiOpen' && typeof window.navLoadPetAi === 'function') {
            window.navLoadPetAi(function() {
                if (typeof window.petAiOpen === 'function') window.petAiOpen();
            });
            return;
        }
        // 目录体检/周报、书签问答脚本按需加载:点得比脚本下载快时先记一笔,加载完自动打开
        if (act === 'navInsightsOpen' || act === 'navRagOpen') {
            window[act === 'navRagOpen' ? '__navRagPending' : '__navInsightsPending'] = true;
            if (typeof window.navLoadDeferred === 'function') window.navLoadDeferred();
        }
    });

    // ===== 大搜索框搜索历史(像正常搜索引擎:点击输入框弹出历史列表,底部清除所有) =====
    const HISTORY_KEY = 'navSearchHistory';
    const HISTORY_MAX = 12;
    function navHistorySave(q) {
        let list = navLsGet(HISTORY_KEY).filter(function(x) { return x && x !== q; });
        list.unshift(q);
        navLsSet(HISTORY_KEY, list.slice(0, HISTORY_MAX));
    }
    function navHistoryClose() { $('#navHistoryPanel').remove(); }
    function navHistoryPanel() {
        navHistoryClose();
        const list = navLsGet(HISTORY_KEY);
        if (!list.length) return;
        const $panel = $('<div class="nav-history-panel" id="navHistoryPanel">');
        list.forEach(function(q) {
            const $item = $('<button type="button" class="nav-history-item">');
            $item.append('<i class="fas fa-clock-rotate-left"></i>');
            $item.append($('<span class="flex-grow-1 text-truncate">').text(q));
            $item.on('click', function() {
                navHistoryClose();
                $('#navEngineQ').val(q);
                $('#navWebSearch').trigger('submit');
            });
            $panel.append($item);
        });
        const $clear = $('<button type="button" class="nav-history-clear">');
        $clear.append('<i class="fas fa-broom"></i>' + T('sites.history-clear-all', null, '清除所有历史'));
        $clear.on('click', function() {
            navLsSet(HISTORY_KEY, []);
            navHistoryClose();
            showToast(T('sites.history-cleared', null, '搜索历史已清除'));
        });
        $panel.append($clear);
        $('#navWebSearch').append($panel);   // 搜索框已不是 input-group(2026-11-13 合并成单个 .nav-search)
    }
    $('#navEngineQ').on('focus', function() {
        if (!this.value.trim()) navHistoryPanel();   // 空值点击/聚焦才弹历史
    });
    $('#navEngineQ').on('input', function() {
        if (this.value.trim()) navHistoryClose();    // 一输入就收起(站内过滤接管)
    });
    $('#navEngineQ').on('keydown', function(e) {
        if (e.key === 'Escape') navHistoryClose();
    });
    document.addEventListener('click', function(e) {
        if (!e.target.closest('#navWebSearch')) navHistoryClose();   // 点搜索框外关闭
    });

    // ===== 添加/编辑站点弹窗:每个 tab 一份完整站点表单,"+"批量多开 =====
    const SF_MAX = 20;
    let editingId = null, editLock = false, sfSeq = 0;
    let navPendingCat = '';   // 「在某分类下新建」带过来的预填分类,只对下一次打开有效
    const SF_TPL = ''
        + '<div class="sf-form">'
        + '<div class="row g-2">'
        + '<div class="col-12"><label class="form-label small mb-1">' + T('form.url', null, '网址') + ' <span class="text-danger">*</span></label>'
        + '<div class="input-group input-group-sm"><input class="form-control form-control-sm f-url" maxlength="2048" placeholder="' + T('form.dhl-com-https-added-au', null, 'dhl.com（自动加 https://）') + '">'
        + '<button type="button" class="btn btn-outline-secondary f-meta" title="' + T('gm.meta_title', null, '抓取对方首页的标题、图标和简介') + '"><i class="fas fa-wand-magic-sparkles me-1"></i>' + T('gm.auto_recognize', null, '智能识别') + '</button></div>'
        + '<div class="f-dup small mt-1"></div></div>'
        + '<div class="col-7"><label class="form-label small mb-1">' + T('form.name', null, '名称') + ' <span class="text-danger">*</span></label>'
        + '<div class="d-flex align-items-center gap-2">'
        + '<button type="button" class="sf-icon-preview f-icon" title="' + T('gm.icon_change', null, '点击更换图标') + '"><img class="site-fav f-fav d-none" alt=""><span class="site-fav fav-letter f-fav-custom d-none"></span><span class="sf-icon-plus"><i class="fas fa-plus"></i></span></button>'
        + '<input class="form-control form-control-sm f-name" maxlength="100" placeholder="' + T('form.e-g-dhl-express', null, '例如：DHL Express') + '"></div></div>'
        + '<div class="col-5"><label class="form-label small mb-1">' + T('menu.description', null, '简介') + ' <button type="button" class="btn btn-link btn-sm p-0 f-fetch-desc" title="' + T('form.fetch-the-site-s-meta-', null, '按网址抓取对方网站的 meta description') + '">' + T('form.fetch', null, '抓取') + '</button></label>'
        + '<input class="form-control form-control-sm f-desc" maxlength="200" placeholder="' + T('form.one-line-on-what-it-is', null, '一句话说明用途') + '"></div>'
        + '</div>'
        + '<div class="d-flex align-items-center gap-2 my-2 flex-wrap sf-ai-row">'
        + '<button type="button" class="btn btn-sm btn-outline-primary f-ai" title="' + T('sites.ai-btn-title', null, '按名称/网址让 AI 推荐分类、标签和图标文字；分类只从库里现有清单里挑，实在不合适才建议新建') + '"><i class="fas fa-robot me-1"></i>' + T('gm.ai_suggest', null, 'AI 推荐') + '</button>'
        + '<label class="form-check form-check-inline small text-muted mb-0" title="' + T('gm.ai_links_title', null, '勾上才让 AI 一起给子网页、备用网址和官方国内版/国外版入口；它只给确定存在的地址，不确定就留空') + '"><input class="form-check-input f-ai-links" type="checkbox"><span class="ms-1">' + T('gm.ai_links_label', null, '顺带生成子页/备用/国内外入口') + '</span></label>'
        + '<span class="small text-muted f-status"></span></div>'
        + '<div class="f-moved small mb-2"></div>'
        + '<div class="row g-2 mb-2">'
        + '<div class="col-4"><label class="form-label small mb-1">' + T('menu.category', null, '大类') + '</label><input class="form-control form-control-sm f-cat" maxlength="50" list="navCategoryList" placeholder="' + T('form.type-a-new-name-to-cre', null, '输入新名称即新建') + '"></div>'
        + '<div class="col-4"><label class="form-label small mb-1">' + T('form.subcategory', null, '二级分类') + ' <span class="text-muted">（' + T('fai.placeholder-sub', null, '可空') + '）</span></label><input class="form-control form-control-sm f-subcat" maxlength="50" placeholder="' + T('form.e-g-video', null, '如：视频') + '"></div>'
        + '<div class="col-4"><label class="form-label small mb-1">' + T('form.level-3', null, '三级') + ' <span class="text-muted">' + T('form.optional', null, '（可选）') + '</span></label><input class="form-control form-control-sm f-subcat2" maxlength="50" placeholder="' + T('form.e-g-image-to-video', null, '如：图生视频') + '"></div>'
        + '</div>'
        /* 标签与备注同一行(2026-12-05):备注不额外占一行,弹窗默认高度与访客端保持一致。
           备注仅主人可见,不进游客快照。 */
        + '<div class="row g-2 mb-2">'
        + '<div class="col-7"><label class="form-label small mb-1">' + T('form.tags', null, '标签') + ' <span class="text-muted">' + T('form.optional-comma-separat-2', null, '（可选，逗号分隔，最多 8 个）') + '</span></label><input class="form-control form-control-sm f-tags" maxlength="120" placeholder=\"' + T('form.e-g-free-common-reason', null, '如：免费，常用，推理') + '\"></div>'
        + '<div class="col-5"><label class="form-label small mb-1">' + T('menu.note', null, '备注') + ' <span class="text-muted">' + T('form.visible-only-to-you', null, '（仅自己可见）') + '</span></label><input class="form-control form-control-sm f-note" maxlength="200" placeholder="' + T('form.e-g-3-accounts-main-pl', null, '如：3 个号，主号 Plus 到 12/20') + '"></div>'
        + '</div>'
        /* 高级选项折叠(2026-11-18):子网页/备用网址低频,首屏只留 名称/网址/分类/简介/标签,
           降低「打开弹窗就被一堆字段吓退」的摩擦;编辑已有子页/备用时自动展开 */
        + '<button type="button" class="btn btn-sm btn-link p-0 mb-1 f-adv-toggle" aria-expanded="false"><i class="fas fa-chevron-down me-1"></i>' + T('form.advanced-sub-pages-alt', null, '高级选项（子网页 / 备用网址）') + '</button>'
        + '<div class="collapse f-adv mb-1">'
        + '<label class="form-label small mb-1">' + T('form.sub-pages-sub-sites', null, '子网页 / 子站点') + ' <span class="text-muted">' + T('gm.children_note', null, '（可选，点卡片底部的「子页 / 备用」胶囊选择；每行可填标签，同标签自动分 Tab）') + '</span></label>'
        + '<div class="f-subrows"></div>'
        + '<button type="button" class="btn btn-sm btn-outline-secondary mt-1 f-addsub"><i class="fas fa-plus me-1"></i>' + T('form.add-sub-page', null, '添加子页') + '</button>'
        + '<label class="form-label small mb-1 mt-2 d-block">' + T('form.alternate-urls-mirrors', null, '备用网址 / 镜像') + ' <span class="text-muted">' + T('gm.alts_note', null, '（可选，同一站点的资源站 / 备份 / 新域名 / 国内版 / 国外版等，点胶囊选择；同标签自动分 Tab）') + '</span></label>'
        + '<div class="f-altrows"></div>'
        + '<button type="button" class="btn btn-sm btn-outline-secondary mt-1 f-addalt"><i class="fas fa-plus me-1"></i>' + T('form.add-alternate-url', null, '添加备用网址') + '</button>'
        + '</div>'
        + '<datalist class="f-subcat-list"></datalist>'
        + '<datalist class="f-subcat2-list"></datalist>'
        + '<div class="text-danger small mt-1 f-error"></div>'
        + '</div>';

    function sfTabButton(id, label) {
        return $('<li class="nav-item" role="presentation">'
            + '<button class="nav-link py-1 px-2 d-flex align-items-center gap-1" type="button" role="tab">'
            + '<span class="sf-label text-nowrap"></span>'
            + '<span class="sf-x text-muted" style="cursor:pointer;padding:0 2px" title="' + T('form.close-this-form', null, '关闭此表单') + '">×</span>'
            + '</button></li>')
            .find('button').attr({'data-bs-toggle': 'tab', 'data-bs-target': '#' + id, 'id': id + '-btn'}).end()
            .find('.sf-label').text(label).end();
    }
    // 大类 → 二级候选 / 二级 → 三级候选(都只是提示,仍可自定义)
    let catSubs = {};
    try { catSubs = JSON.parse(document.getElementById('navCatSubs').textContent) || {}; } catch (err) {}
    // 与后端 NAV_SUBCAT_SEPS 对齐:' / ' 或 ' > ' 视为「二级 / 三级」
    function sfSplitSubcat(s) {
        s = String(s || '').trim();
        for (const sep of [' / ', ' > ']) {
            const i = s.indexOf(sep);
            if (i > 0) {
                const parent = s.slice(0, i).trim();
                const leaf = s.slice(i + sep.length).trim();
                if (parent && leaf) return [parent, leaf];
            }
        }
        return [s, ''];
    }
    function sfRefreshSubcats($form) {
        const cat = $form.find('.f-cat').val().trim();
        const pairs = (catSubs[cat] || []).map(sfSplitSubcat);
        const parent = $form.find('.f-subcat').val().trim();
        const $dl1 = $form.find('.f-subcat-list').empty();
        const $dl2 = $form.find('.f-subcat2-list').empty();
        [...new Set(pairs.map(function(p) { return p[0]; }).filter(Boolean))]
            .forEach(function(name) { $dl1.append($('<option>').val(name)); });
        pairs.filter(function(p) { return p[1] && (!parent || p[0] === parent); })
            .forEach(function(p) { $dl2.append($('<option>').val(p[1])); });
        // 与后端 50 字总长上限一致：有二级时按剩余空间限制三级输入，不再静默截断
        const $child = $form.find('.f-subcat2');
        if ($child.length) {
            const room = parent ? Math.max(0, 50 - 3 - parent.length) : 50;
            $child.attr('maxlength', String(room));
            if (room > 0 && String($child.val() || '').length > room) {
                $child.val(String($child.val()).slice(0, room));
            }
        }
    }
    // 简介抓取(2026-11-12):编辑/新增时按网址取对方 meta description,省得手写
    $(document).on('click', '.f-fetch-desc', function() {
        const $form = $(this).closest('.sf-form');
        const url = ($form.find('.f-url').val() || '').trim();
        const $btn = $(this).prop('disabled', true);
        if (!url) { showToast(T('form.fill-in-the-url-first', null, '先填写网址')); $btn.prop('disabled', false); return; }
        $.ajax({
            url: '/api/nav/fetch-meta/', type: 'POST', contentType: 'application/json', timeout: 20000,
            data: JSON.stringify({url: url}), beforeSend: xhr => xhr.setRequestHeader('X-CSRFToken', csrf())
        }).done(function(res) {
            if (res && res.description) {
                $form.find('.f-desc').val(res.description);
                showToast(T('form.description-filled', null, '已填入简介'));
            } else {
                showToast((res && res.message) || T('sites.desc-not-found', null, '没抓到简介,可手动填写'));
            }
        }).fail(function() { showToast(T('form.fetch-failed-fill-it-i', null, '抓取失败，可手动填写')); })
          .always(function() { $btn.prop('disabled', false); });
    });
    // 手改二级分类时,三级候选跟着换
    $(document).on('input change', '.sf-form .f-subcat', function() {
        sfRefreshSubcats($(this).closest('.sf-form'));
    });
    function sfAddForm(prefill) {
        if ($('#siteFormPanes .tab-pane').length >= SF_MAX) {
            showToast(T('sites.max-forms', { n: SF_MAX }, '最多 {n} 个表单'));
            return null;
        }
        const id = 'sfPane-' + (++sfSeq);
        const $btn = sfTabButton(id, T('gm.tab_index', { n: sfSeq }, '站点 {n}'));
        $('#siteFormTabs').append($btn);
        const $pane = $('<div class="tab-pane fade" id="' + id + '" role="tabpanel">').append(SF_TPL);
        // 未配置 AI 时单站「AI 推荐」静默隐藏(2026-12-18):不把增强触点变成报错打扰
        if (!NAV_SITE_URLS.aiConfigured) $pane.find('.sf-ai-row').addClass('d-none');
        $('#siteFormPanes').append($pane);
        const $form = $pane.find('.sf-form');
        $form.find('.f-ai-links').prop('checked', aiLinksPref());
        const dlId = 'sfSubDL-' + sfSeq;
        const dl2Id = 'sfSub2DL-' + sfSeq;
        $form.find('.f-subcat-list').attr('id', dlId);
        $form.find('.f-subcat').attr('list', dlId);
        $form.find('.f-subcat2-list').attr('id', dl2Id);
        $form.find('.f-subcat2').attr('list', dl2Id);
        if (prefill) {
            $form.find('.f-name').val(prefill.name);
            $form.find('.f-url').val(prefill.url);
            $form.find('.f-cat').val(prefill.category);
            const subParts = sfSplitSubcat(prefill.subcat);
            $form.find('.f-subcat').val(subParts[0]);
            $form.find('.f-subcat2').val(subParts[1]);
            $form.find('.f-desc').val(prefill.description);
            $form.find('.f-note').val(prefill.note || '');
            $form.find('.f-tags').val((prefill.tags || []).join(', '));
            sfRefreshSubcats($form);
            $form.data({origTitle: prefill.site_title || '', origFavicon: prefill.favicon || ''});
            if (prefill.favicon) $form.find('.f-fav').attr('src', prefill.favicon).removeClass('d-none');
            if (prefill.iconText) {   // 已有自定义字母图标:回填选择状态与预览
                $form.data('iconPick', { mode: 'text', text: prefill.iconText,
                                         color: prefill.iconColor || '#B23A2B', size: parseInt(prefill.iconSize, 10) || 34 });
                $form.find('.f-fav-custom').removeClass('d-none')
                    .text(prefill.iconText)
                    .css({ background: prefill.iconColor || '#B23A2B', '--fav-fs': '10px' });
            }
            (prefill.children || []).forEach(function(c) { sfAddSubRow($form.find('.f-subrows'), c.name, c.url, c.tag); });
            (prefill.alternates || []).forEach(function(a) { sfAddSubRow($form.find('.f-altrows'), a.name, a.url, a.tag); });
            // 编辑时已有子页/备用:高级区自动展开(2026-11-18 折叠配套)
            if ((prefill.children || []).length || (prefill.alternates || []).length) {
                $form.find('.f-adv').addClass('show');
                $form.find('.f-adv-toggle').attr('aria-expanded', 'true')
                    .find('i').removeClass('fa-chevron-down').addClass('fa-chevron-up');
            }
        }
        sfShowPane($pane);
        return $pane;
    }
    function sfShowPane($pane) {
        const btn = document.getElementById($pane.attr('id') + '-btn');
        if (btn) bootstrap.Tab.getOrCreateInstance(btn).show();
    }
    function sfReset(keepEdit) {
        if (!keepEdit) editingId = null;
        $('#siteFormTabs').empty();
        $('#siteFormPanes').empty();
        $('#addFormError').text('');
    }
    $('#sfAddTab').on('click', function() { if (!editingId) sfAddForm(); });
    // 关闭某个表单 tab(× 不触发切换)
    $('#siteFormTabs').on('click', '.sf-x', function(e) {
        e.preventDefault();
        e.stopPropagation();
        if ($('#siteFormPanes .tab-pane').length <= 1) { showToast(T('gm.keep_one', null, '至少保留一个表单')); return; }
        const target = $(this).closest('button').attr('data-bs-target');
        const wasActive = $(this).closest('button').hasClass('active');
        $(this).closest('li').remove();
        $(target).remove();
        if (wasActive) sfShowPane($('#siteFormPanes .tab-pane').first());
    });

    // 子网页行(按表单作用域)
    function sfAddSubRow($rows, name, url, tag) {
        if ($rows.children().length >= 30) { showToast(T('sites.sub-max-30', null, '子网页最多 30 条')); return; }
        $('<div class="sub-row input-group input-group-sm mb-1">'
        + '<input class="form-control sub-name" maxlength="100" placeholder="' + T('sites.sub-name-placeholder', null, '名称,如 联系页') + '">'
        + '<input class="form-control sub-url" maxlength="2048" placeholder="https://example.com/contact">'
        + '<input class="form-control sub-row-tag" maxlength="20" placeholder="' + T('gm.link_tag_ph', null, '标签（可选）') + '" title="' + T('gm.link_tag_title', null, '自定义标签: 相同标签会在子页弹窗里分到同一个 Tab') + '">'
        + '<button class="btn btn-outline-secondary sub-del-row" type="button" title="' + T('sites.remove-row', null, '移除') + '"><i class="fas fa-times"></i></button>'
        + '</div>').appendTo($rows)
          .find('.sub-name').val(name || '').end()
          .find('.sub-url').val(url || '').end()
          .find('.sub-row-tag').val(tag || '');
    }
    $('#siteFormPanes').on('click', '.f-addsub', function() {
        sfAddSubRow($(this).closest('.sf-form').find('.f-subrows'), '', '');
    });
    $('#siteFormPanes').on('click', '.f-addalt', function() {
        sfAddSubRow($(this).closest('.sf-form').find('.f-altrows'), '', '');
    });
    // 高级选项折叠开关(2026-11-18):手写 toggle(.collapse 的 show 类),批量多表单互不影响
    $('#siteFormPanes').on('click', '.f-adv-toggle', function() {
        const $adv = $(this).closest('.sf-form').find('.f-adv');
        const open = !$adv.hasClass('show');
        $adv.toggleClass('show', open);
        $(this).attr('aria-expanded', open)
            .find('i').toggleClass('fa-chevron-down', !open).toggleClass('fa-chevron-up', open);
    });
    $('#siteFormPanes').on('click', '.sub-del-row', function() { $(this).closest('.sub-row').remove(); });

    // ===== AI 推荐(2026-11-25):分类优先复用库里现有清单,标签优先词表;子网页/备用默认不要 =====
    var AI_LINKS_KEY = 'navAiSuggestLinks';
    function aiLinksPref() { try { return window.navStorageGet(AI_LINKS_KEY) === '1'; } catch (e) { return false; } }
    $('#siteFormPanes').on('change', '.f-ai-links', function() {
        var on = this.checked;
        try { localStorage.setItem(AI_LINKS_KEY, on ? '1' : '0'); } catch (e) {}
        $('#siteFormPanes .f-ai-links').each(function() { this.checked = on; });
    });
    // 文字图标默认值:中文取前两个汉字;英文多词取各词首字母(最多 2),单词取前 2 个字母
    function sfDefaultIconText(name) {
        var s = String(name || '').replace(/^https?:\/\//, '').replace(/[^A-Za-z0-9\u4e00-\u9fa5 ]/g, '').trim();
        if (!s) return 'Go';
        var cjk = s.match(/[\u4e00-\u9fa5]/g);
        if (cjk && cjk.length) return cjk.slice(0, 2).join('');
        var words = s.split(/\s+/).filter(Boolean);
        if (words.length >= 2) return (words[0].charAt(0) + words[1].charAt(0)).toUpperCase();
        return s.slice(0, 2).toUpperCase();
    }
    // 应用 AI 建议：手动「AI 推荐」保持原行为；自动推荐只在字段还空着/还是刚抓的原文时填，避免覆盖用户手改
    function applyAiSuggestion($form, sug, auto) {
        var notes = [];
        var $cat = $form.find('.f-cat');
        if (sug.category && (!auto || !($cat.val() || '').trim())) {
            $cat.val(sug.category).trigger('input'); notes.push(T('menu.categories', null, '分类'));
        }
        if (sug.subcat && (!auto || !($form.find('.f-subcat').val() || '').trim())) {
            $form.find('.f-subcat').val(sug.subcat);
        }
        if (sug.subcat2 && (!auto || !($form.find('.f-subcat2').val() || '').trim())) {
            $form.find('.f-subcat2').val(sug.subcat2);
        }
        sfRefreshSubcats($form);
        if (sug.tags && sug.tags.length) {
            var cur = ($form.find('.f-tags').val() || '').split(/[,，]/).map(function(x) { return x.trim(); }).filter(Boolean);
            // 自动模式只补空标签；手动点 AI 推荐仍合并已有标签
            if (!auto || !cur.length) {
                var merged = cur.concat(sug.tags.filter(function(t) { return cur.indexOf(t) < 0; })).slice(0, 8);
                $form.find('.f-tags').val(merged.join(','));
                notes.push(T('form.tags', null, '标签'));
            }
        }
        if (sug.description) {
            var $desc = $form.find('.f-desc');
            var curDesc = ($desc.val() || '').trim();
            // 只写空简介，或替换刚刚自动抓取、用户没动过的 meta 原文
            if (!curDesc || curDesc === ($form.data('metaDesc') || '')) {
                $desc.val(String(sug.description).slice(0, 200));
                $form.data('metaDesc', $desc.val());
                notes.push(T('menu.description', null, '简介'));
            }
        }
        var hasPrefIcon = !!$form.data('iconPick') || !$form.find('.f-fav').hasClass('d-none');
        if (sug.icon_text && (!auto || !hasPrefIcon)) {
            var color = '#B23A2B';
            $form.data('iconPick', { mode: 'text', text: sug.icon_text, color: color, size: 34 });
            $form.find('.f-fav-custom').removeClass('d-none').text(sug.icon_text)
                .css({ background: color, '--fav-fs': '10px' });
            $form.find('.f-fav').addClass('d-none');
            notes.push(T('gm.note_icon', { text: sug.icon_text }, '图标 {text}'));
        }
        if (!auto && sug.subs && sug.subs.length) {
            $form.find('.f-subrows').empty();
            sug.subs.forEach(function(x) { sfAddSubRow($form.find('.f-subrows'), x.name, x.url, x.tag); });
            $form.find('.f-adv').addClass('show');
            $form.find('.f-adv-toggle').attr('aria-expanded', true)
                .find('i').removeClass('fa-chevron-down').addClass('fa-chevron-up');
            notes.push(T('gm.note_child', { n: sug.subs.length }, '子网页 {n}'));
        }
        if (sug.alts && sug.alts.length) {
            var addedAlts = 0;
            sug.alts.forEach(function(x) {
                if (!x || !x.url || sfAltHas($form, x.url)) return;
                sfAddSubRow($form.find('.f-altrows'), x.name, x.url, x.tag);
                addedAlts++;
            });
            if (addedAlts) {
                $form.find('.f-adv').addClass('show');
                $form.find('.f-adv-toggle').attr('aria-expanded', true)
                    .find('i').removeClass('fa-chevron-down').addClass('fa-chevron-up');
                notes.push(T('gm.note_alt', { n: addedAlts }, '入口/备用 {n}'));
            }
        }
        var extra = sug.new_category ? T('sites.ai-new-category', { cat: sug.category }, '（AI 建议新建大类：{cat}）') : '';
        $form.find('.f-status').text(T('gm.ai_filled', null, 'AI 已填：') + (notes.join(' / ') || T('tip.none', null, '无')) + extra);
        return notes;
    }
    function runAiSuggest($form, opts) {
        var auto = !!(opts && opts.auto);
        var $btn = $form.find('.f-ai');
        var name = ($form.find('.f-name').val() || '').trim();
        var url = ($form.find('.f-url').val() || '').trim();
        var desc = ($form.find('.f-desc').val() || '').trim();
        if (!name && !url) {
            if (!auto) showToast(T('gm.need_name_url', null, '先填名称或网址'));
            return;
        }
        // 同一个表单 + 同一个网址的自动推荐只触发一次（失焦 + 手动点按钮不重复轰炸）
        if (auto && $form.data('aiAutoUrl') === url) return;
        if (url) $form.data('aiAutoUrl', url);
        $btn.prop('disabled', true);
        var wantLinks = !auto && $form.find('.f-ai-links').prop('checked');
        if (auto) $form.data('aiAutoBusy', true);
        $form.find('.f-status').text(auto ? T('gm.ai_auto_loading', null, 'AI 自动推荐中…') : T('gm.ai_loading', null, 'AI 推荐中…'));
        $.ajax({
            url: '/api/nav/ai/suggest/', type: 'POST', contentType: 'application/json', timeout: 50000,
            data: JSON.stringify({ name: name, url: url, description: desc,
                                   want_subs: wantLinks, want_alts: wantLinks }),
            beforeSend: function(xhr) { xhr.setRequestHeader('X-CSRFToken', csrf()); }
        }).done(function(res) {
            var sug = res && res.suggestion;
            if (!sug) {
                if (!auto) { $form.find('.f-status').text(''); showToast(T('gm.ai_no_suggest', null, 'AI 没给出建议')); }
                return;
            }
            if (auto) { $form.data('aiAutoDone', url); $form.data('aiAutoBusy', false); }
            applyAiSuggestion($form, sug, auto);
        }).fail(function(xhr) {
            if (auto) {
                if ($form.data('aiAutoBusy')) {
                    $form.find('.f-status').text('');
                    $form.data('aiAutoBusy', false);
                }
                return;
            }
            var b = (xhr && xhr.responseJSON) || {};
            if (b.code === 'ai_not_configured') showToast(T('sites.ai-not-configured', null, '还没配置 AI 接口：到 设置 → AI 工具 里填地址与密钥'));
            else showToast(b.message || T('gm.ai_failed', null, 'AI 推荐失败'));
            $form.find('.f-status').text('');
        }).always(function() { $btn.prop('disabled', false); });
    }
    function maybeAutoAiSuggest($form) {
        if (window.NAV_GUEST_MODE || editingId) return;   // 编辑已有站点不自动改分类/简介
        try { if (!NAV_SITE_URLS.aiConfigured) return; } catch (e) { return; }
        var url = ($form.find('.f-url').val() || '').trim();
        if (!url) return;
        runAiSuggest($form, { auto: true });
    }
    $('#siteFormPanes').on('click', '.f-ai', function() {
        runAiSuggest($(this).closest('.sf-form'), { auto: false });
    });

    // 识别标题/图标/简介(按表单作用域;失焦自动一次,按钮可强制重抓)
    // 同一次抓取顺带做"迁移新地址"提示:候选可一键加入本表单的备用网址行
    function sfUrlKey(s) {
        s = String(s || '').trim().toLowerCase();
        if (!/^https?:\/\//.test(s)) s = 'https://' + s;
        return s.replace(/\/+$/, '');
    }
    function sfAltHas($form, u) {
        const k = sfUrlKey(u);
        if (!k || k === 'https://') return false;
        if (sfUrlKey($form.find('.f-url').val()) === k) return true;
        let hit = false;
        $form.find('.f-altrows .sub-row').each(function() {
            if (sfUrlKey($(this).find('.sub-url').val()) === k) hit = true;
        });
        return hit;
    }
    function fetchMetaFor($form, force) {
        const url = $form.find('.f-url').val().trim();
        if (!url) return;
        if (!force && $form.data('metaUrl') === url && $form.data('meta')) return;
        // 2026-12-12:网址框失焦会自动识别，点右侧「智能识别」又会触发一次；
        // 同一 URL 已有请求在飞时直接复用，避免双击/失焦+点击打两次。显式点「智能识别」时可打断重来。
        if (!force && $form.data('metaPendingUrl') === url) return;
        const oldMetaXhr = $form.data('metaXhr');
        const metaSeq = ($form.data('metaSeq') || 0) + 1;
        $form.data('metaSeq', metaSeq);
        if (oldMetaXhr && typeof oldMetaXhr.abort === 'function') { try { oldMetaXhr.abort(); } catch (e) {} }
        $form.data('metaPendingUrl', url);
        $form.find('.f-status').text(T('sites.recognizing', null, '识别中...'));
        const metaXhr = $.ajax({
            url: NAV_SITE_URLS.fetchMeta, type: 'POST', contentType: 'application/json',
            data: JSON.stringify({url: url}), timeout: 15000,
            beforeSend: xhr => xhr.setRequestHeader('X-CSRFToken', csrf()),
            success: function(data) {
                if ($form.data('metaSeq') !== metaSeq) return;   // 旧 URL 的迟到响应不覆盖新 URL
                if ($form.data('metaPendingUrl') === url) $form.removeData('metaPendingUrl');
                $form.removeData('metaXhr');
                $form.data({meta: data, metaUrl: url});
                if (data.favicon) { $form.find('.f-fav').attr('src', data.favicon).removeClass('d-none'); }
                else { $form.find('.f-fav').addClass('d-none'); }
                const $name = $form.find('.f-name');
                if (data.title && !$name.val().trim()) $name.val(data.title.slice(0, 100));
                const $desc = $form.find('.f-desc');
                if (data.description && !$desc.val().trim()) {
                    $desc.val(data.description.slice(0, 200));
                    $form.data('metaDesc', $desc.val());
                }
                $form.find('.f-status').text((data.title || data.favicon || data.description) ? T('sites.recognized-editable', null, '已识别,可修改') : T('sites.meta-missing', null, '页面没解析到标题/图标/简介'));
                // 自动 AI 推荐（仅新建站点）：抓完标题/图标/简介后顺手补分类与浓缩简介
                maybeAutoAiSuggest($form);
                if ($form.data('aiAutoUrl') === url && $form.data('aiAutoDone') === url) {
                    $form.find('.f-status').text(T('sites.ai-filled-editable', null, 'AI 已填建议，可修改'));   // 第二次识别同 URL 不再请求 AI，但别把已填状态冲掉
                }
                const $mv = $form.find('.f-moved').empty();
                const moved = data.moved || [];
                if (moved.length) {
                    $mv.append($('<div class="text-warning-emphasis fw-semibold">')
                        .text(moved.length > 1 ? T('sites.moved-n-addresses', { n: moved.length }, '页面内容指向 {n} 个可能的新地址,请逐个确认:') : T('sites.moved-maybe', null, '页面可能已迁移,新地址:')));
                    moved.forEach(function(c) {
                        const $line = $('<div class="d-flex align-items-center gap-2 flex-wrap">');
                        const reasonLabel = (typeof LT_REASON_LABELS !== 'undefined' && LT_REASON_LABELS[c.reason]) || c.reason || '';
                        $('<a target="_blank" rel="noopener noreferrer">').attr('href', c.url)
                            .text(c.url + '(' + reasonLabel + ')').appendTo($line);
                        $('<button class="btn btn-sm btn-outline-primary py-0 px-1" type="button">').text(T('lt.add-alt', null, '加入备用'))
                            .on('click', function() {
                                if (sfAltHas($form, c.url)) { showToast(T('sites.already-alt', null, '该网址已在备用/主站中')); return; }
                                sfAddSubRow($form.find('.f-altrows'), T('sites.migrate-check', null, '迁移检测'), c.url);
                                showToast(T('sites.alt-added', null, '已加入备用网址,保存后生效'));
                            }).appendTo($line);
                        $mv.append($line);
                    });
                }
            },
            error: function(xhr, textStatus) {
                if ($form.data('metaSeq') !== metaSeq) return;
                if ($form.data('metaPendingUrl') === url) $form.removeData('metaPendingUrl');
                $form.removeData('metaXhr');
                $form.removeData('meta');
                $form.find('.f-moved').empty();
                $form.find('.f-status').text(textStatus === 'timeout'
                    ? T('sites.recognize-timeout', null, '识别超时,可手动填写')
                    : ((xhr.responseJSON && xhr.responseJSON.message) || T('gm.recognize_failed_manual', null, '识别失败，可手动填写')));
                maybeAutoAiSuggest($form);
            }
        });
        $form.data('metaXhr', metaXhr);
    }
    // 粘贴网址即判重(2026-12-18):与保存接口同口径,命中就在输入框下方直接指出库里那条;
    // 编辑时 exclude 自己;输入后防抖 350ms,失焦立即查。保存端仍会再次拦截,这里只提前提示。
    function checkDuplicate($form) {
        if (!NAV_SITE_URLS.checkUrl) return;
        const url = ($form.find('.f-url').val() || '').trim();
        const $out = $form.find('.f-dup');
        const seq = ($form.data('dupSeq') || 0) + 1;
        $form.data('dupSeq', seq);
        const oldDupXhr = $form.data('dupXhr');
        if (oldDupXhr && typeof oldDupXhr.abort === 'function') { try { oldDupXhr.abort(); } catch (e) {} }
        if (!url) { $form.removeData('dupXhr'); $out.removeClass('text-danger').text(''); return; }
        const dupXhr = $.ajax({
            url: NAV_SITE_URLS.checkUrl, type: 'GET', dataType: 'json', timeout: 10000,
            data: {url: url, exclude: editingId || ''}
        }).done(function(res) {
            if ($form.data('dupSeq') !== seq) return;
            $form.removeData('dupXhr');
            if (res && res.exists) {
                const path = (res.category || '') + (res.subcat ? ' / ' + res.subcat : '');
                $out.addClass('text-danger').text(
                    T('sites.dup-in-nav', { path: path || T('order.uncategorized', null, '未分类'), name: res.name || '' }, '已在导航「{path}」：{name}')
                    + (res.archived ? T('sites.dormant', null, '（休眠中）') : ''));
            } else {
                $out.removeClass('text-danger').text('');
            }
        }).fail(function(xhr, textStatus) {
            if ($form.data('dupSeq') !== seq) return;
            $form.removeData('dupXhr');
            if (textStatus === 'timeout') $out.removeClass('text-danger').text(T('sites.dup-check-timeout', null, '查重超时，保存时仍会校验'));
        });
        $form.data('dupXhr', dupXhr);
    }
    $('#siteFormPanes').on('input', '.f-url', function() {
        const $form = $(this).closest('.sf-form');
        clearTimeout($form.data('dupTimer'));
        $form.data('dupTimer', setTimeout(function() { checkDuplicate($form); }, 350));
    });
    $('#siteFormPanes').on('blur', '.f-url', function() {
        const $form = $(this).closest('.sf-form');
        clearTimeout($form.data('dupTimer'));
        checkDuplicate($form);
        fetchMetaFor($form, false);
    });
    $('#siteFormPanes').on('click', '.f-meta', function() { fetchMetaFor($(this).closest('.sf-form'), true); });

    // ===== 选择图标(纯色文字/在线获取/本地上传):抓不到图标或想自定义时用 =====
    let ipCtx = null;   // {$form, mode:'text'|'online'|'local', text, color, size, url}
    let ipExternal = null;   // 非表单调用方(访客编辑弹窗)传进来的 onPick 回调;有它就不写 .sf-form
    function ipShowPreview() {
        if (!ipCtx) return;
        if (ipCtx.mode === 'text') {
            $('#ipPreviewText').removeClass('d-none').text(ipCtx.text || 'Go')
                .css({ background: ipCtx.color, fontSize: ipCtx.size + 'px' });
            $('#ipPreviewImg').addClass('d-none');
        } else {
            $('#ipPreviewText').addClass('d-none');
            $('#ipPreviewImg').removeClass('d-none').toggleClass('d-none', !ipCtx.url).attr('src', ipCtx.url || '');
        }
    }
    function ipRenderOnline() {
        const formUrl = ipCtx.$form && ipCtx.$form.length ? ipCtx.$form.find('.f-url').val() : '';
        const raw = ($('#ipOnlineUrl').val() || formUrl || (ipCtx.urlFallback ? ipCtx.urlFallback() : '') || '').trim();
        let host = '';
        try { host = new URL(/^https?:\/\//i.test(raw) ? raw : 'https://' + raw).hostname; } catch (e) { host = ''; }
        const $row = $('#ipOnlineRow').empty();
        if (!host) { $row.html('<span class="small text-muted">' + T('form.fill-in-the-url-first', null, '先填写网址') + '</span>'); return; }
        [['favicon.im', 'https://favicon.im/' + host], ['Google s2', 'https://www.googleapis.com/s2/favicons?domain=' + host + '&sz=64']].forEach(function(pair) {
            const $b = $('<button type="button" class="ip-online btn" title="' + pair[0] + '">').append($('<img alt="">').attr('src', pair[1]));
            if (ipCtx.url === pair[1]) $b.addClass('active');
            $b.on('click', function() {
                ipCtx.url = pair[1];
                $row.find('.ip-online').removeClass('active');
                $b.addClass('active');
                ipShowPreview();
            });
            $row.append($b);
        });
    }
    function ipOpen(seed, $form, onPick) {
        ipExternal = typeof onPick === 'function' ? onPick : null;
        ipCtx = { $form: $form || $(), mode: 'text', text: '', color: '#B23A2B', size: 34, url: '' };
        seed = seed || {};
        if (seed.mode === 'url' && seed.url) {
            ipCtx.url = seed.url;
        } else {
            ipCtx.text = seed.text || sfDefaultIconText(seed.fallbackName || '');
            if (seed.color) ipCtx.color = seed.color;
            if (seed.size) ipCtx.size = seed.size;
        }
        $('#ipText').val(ipCtx.text); $('#ipSizeR').val(ipCtx.size); $('#ipSizeV').text(ipCtx.size);
        $('#ipColors .ip-color').removeClass('active');
        $('#ipColorCustom').val(ipCtx.color);
        $('#ipOnlineUrl').val('');
        $('#ipModeGroup .btn').each(function() { $(this).toggleClass('active', this.getAttribute('data-ip-mode') === (ipCtx.url ? 'online' : 'text')); });
        $('#ipPaneText').toggle(!ipCtx.url);
        $('#ipPaneOnline').toggle(!!ipCtx.url);
        $('#ipPaneLocal').hide();
        ipShowPreview();
        bootstrap.Modal.getOrCreateInstance(document.getElementById('iconPickerModal')).show();
    }
    // 2026-11-27:访客「添加/编辑本机书签」也复用这一个图标选择器。
    // 访客那边没有 .sf-form,拿到结果自己写字段;有 onPick 时 ipOk 不碰主人表单。
    window.navIconPickerOpen = function (seed, onPick) { ipOpen(seed || {}, $(), onPick); };
    $('#siteFormPanes').on('click', '.f-icon', function() {
        const $form = $(this).closest('.sf-form');
        const saved = $form.data('iconPick');
        const name = $form.find('.f-name').val().trim() || $form.find('.f-url').val().trim();
        ipOpen(saved || { text: sfDefaultIconText(name) }, $form);
    });
    $('#ipModeGroup').on('click', '.btn', function() {
        ipCtx.mode = String($(this).data('ip-mode'));
        const btn = this;
        $('#ipModeGroup .btn').each(function() { $(this).toggleClass('active', this === btn); });
        $('#ipPaneText').toggle(ipCtx.mode === 'text');
        $('#ipPaneOnline').toggle(ipCtx.mode === 'online');
        $('#ipPaneLocal').toggle(ipCtx.mode === 'local');
        if (ipCtx.mode === 'online') ipRenderOnline();
        ipShowPreview();
    });
    $('#ipText').on('input', function() { ipCtx.text = this.value; ipShowPreview(); });
    $('#ipSizeR').on('input', function() { ipCtx.size = parseInt(this.value, 10); $('#ipSizeV').text(this.value); ipShowPreview(); });
    $('#ipColors').on('click', '.ip-color', function() {
        ipCtx.color = String($(this).data('ip-color'));
        $('#ipColors .ip-color').removeClass('active');
        $(this).addClass('active');
        ipShowPreview();
    });
    $('#ipColorCustom').on('input', function() {
        ipCtx.color = this.value;
        $('#ipColors .ip-color').removeClass('active');
        ipShowPreview();
    });
    $('#ipOnlineUrl').on('input', function() { ipCtx.url = ''; ipRenderOnline(); });
    $('#ipFileBtn').on('click', function() { $('#ipFile').trigger('click'); });
    $('#ipFile').on('change', function() {
        const f = this.files && this.files[0];
        if (!f || !ipCtx) return;
        $('#ipLocalStatus').text(T('sites.uploading', null, '上传中…'));
        const fd = new FormData();
        fd.append('file', f);
        $.ajax({
            url: NAV_SITE_URLS.iconUpload, method: 'POST', data: fd, processData: false, contentType: false, timeout: 60000,
            headers: { 'X-CSRFToken': csrf() },
            success: function(d) {
                if (d.status === 'ok') {
                    ipCtx.url = d.url;
                    $('#ipLocalStatus').text(T('sites.uploaded-preview', null, '已上传,预览见上方'));
                    ipShowPreview();
                } else { $('#ipLocalStatus').text(d.message || T('sites.upload-failed', null, '上传失败')); }
            },
            error: function(xhr) { $('#ipLocalStatus').text((xhr.responseJSON && xhr.responseJSON.message) || T('sites.upload-failed', null, '上传失败')); }
        });
    });
    $('#ipOk').on('click', function() {
        if (!ipCtx) return;
        if (ipExternal) {
            let pick;
            if (ipCtx.mode === 'text') {
                pick = { mode: 'text', text: ipCtx.text || 'Go', color: ipCtx.color, size: ipCtx.size };
            } else {
                if (!ipCtx.url) { showToast(T('sites.pick-icon-first', null, '先点选一个图标')); return; }
                pick = { mode: 'url', url: ipCtx.url };
            }
            const cb = ipExternal;
            ipExternal = null;
            cb(pick);
            bootstrap.Modal.getOrCreateInstance(document.getElementById('iconPickerModal')).hide();
            return;
        }
        if (ipCtx.mode === 'text') {
            ipCtx.$form.data('iconPick', { mode: 'text', text: ipCtx.text || 'Go', color: ipCtx.color, size: ipCtx.size });
            ipCtx.$form.find('.f-fav-custom').removeClass('d-none')
                .text(ipCtx.text || 'Go')
                .css({ background: ipCtx.color, '--fav-fs': '10px' });
            ipCtx.$form.find('.f-fav').addClass('d-none');
        } else {
            if (!ipCtx.url) { showToast(T('sites.pick-icon-first', null, '先点选一个图标')); return; }
            ipCtx.$form.data('iconPick', { mode: 'url', url: ipCtx.url });
            ipCtx.$form.find('.f-fav').attr('src', ipCtx.url).removeClass('d-none');
            ipCtx.$form.find('.f-fav-custom').addClass('d-none');
        }
        bootstrap.Modal.getOrCreateInstance(document.getElementById('iconPickerModal')).hide();
    });
    // 换了大类 → 刷新小分类候选(下拉可直选,也可输入新名称)
    $('#siteFormPanes').on('input change', '.f-cat', function() {
        sfRefreshSubcats($(this).closest('.sf-form'));
    });

    // 打开弹窗：非编辑入口重置为添加模式 + 单个空表单。
    // ===== 一键收藏：书签栏小工具带 URL/标题/简介回来直接开「添加站点」；只认 http(s)，读完 ?add=1 即抹掉 =====
    var navPrefill = (function () {
        var q;
        try { q = new URLSearchParams(location.search); } catch (e) { return null; }
        if (q.get('add') !== '1') return null;
        var url = (q.get('url') || '').trim();
        if (!/^https?:\/\//i.test(url)) return null;
        return {
            url: url,
            name: (q.get('name') || '').trim().slice(0, 120),
            description: (q.get('desc') || '').trim().slice(0, 300),
            category: '', subcat: '', tags: []
        };
    })();
    if (navPrefill) {
        try {   // 参数读完就从地址栏抹掉;其它查询参数(分类内新建等)原样保留
            var u0 = new URL(location.href);
            ['add', 'url', 'name', 'desc'].forEach(function (k) { u0.searchParams.delete(k); });
            history.replaceState(null, '', u0.pathname + (u0.search || '') + u0.hash);
        } catch (e) {}
    }
    function navBookmarkletHref() {
        var base = location.origin + '/nav/';
        // 目标页里只做三件事:取标题、取 description、带上当前地址开新页;不注入任何第三方代码
        var js = '(function(){var d=document,m=d.querySelector(\'meta[name="description"]\')||'
            + 'd.querySelector(\'meta[property="og:description"]\');'
            + 'window.open(\'' + base + '?add=1&url=\'+encodeURIComponent(location.href)'
            + '+\'&name=\'+encodeURIComponent((d.title||\'\').slice(0,120))'
            + '+\'&desc=\'+encodeURIComponent(((m&&m.content)||\'\').slice(0,240)),\'_blank\');})();';
        return 'javascript:' + js;
    }
    if (document.getElementById('navBookmarklet')) {
        var bmHref = navBookmarkletHref();
        $('#navBookmarklet').attr('href', bmHref);
        $('#navBookmarkletCode').val(bmHref);
        // 点一下别在当前页执行 javascript: 把页面刷成空白,直接复制代码提示用户走书签栏
        $('#navBookmarkletCode').on('click', function () { this.select(); });
    }

    if ($('#siteFormPanes').length && navPrefill && !window.NAV_GUEST_MODE
        && document.getElementById('addSiteModal')) {
        setTimeout(function () {
            bootstrap.Modal.getOrCreateInstance(document.getElementById('addSiteModal')).show();
        }, 0);
    }

    $('#addSiteModal').on('show.bs.modal', function() {
        if (editLock) { editLock = false; navPendingCat = ''; return; }
        editingId = null;
        sfReset();
        var pre = navPrefill;
        navPrefill = null;
        sfAddForm(pre || undefined);
        if (pre) {   // 标题/简介已由书签带来,只差图标和迁移检测,让服务端补一次
            var $pf = $('#siteFormPanes .sf-form').last();
            if ($pf.length) fetchMetaFor($pf, false);
        }
        if (navPendingCat) {   // 分类内「新建站点」:预填大类并刷新小分类候选
            const $f = $('#siteFormPanes .sf-form').last();
            if ($f.length) { $f.find('.f-cat').val(navPendingCat); sfRefreshSubcats($f); }
            navPendingCat = '';
        }
        $('#addSiteModalTitle').text(T('card.add-site', null, '添加站点'));
        $('#addSiteSubmit').text(T('card.save', null, '保存'));
    });
    $('#addSiteModal').on('hidden.bs.modal', function() { editingId = null; editLock = false; });
    // 兜底:万一 show 阶段 sfAddForm 没跑成(脚本半途报错/缓存了旧版),弹窗打开后是空白的。
    // 这里补一次,并把错误显式写在弹窗里,而不是让用户面对一个空壳。
    $('#addSiteModal').on('shown.bs.modal', function() {
        if ($('#siteFormPanes .tab-pane').length) return;
        try {
            sfAddForm();
        } catch (err) {
            $('#addFormError').text(T('sites.form-init-failed', { err: (err && err.message ? err.message : err) }, '表单初始化失败: {err}'));
        }
    });

    // ===== 分类就地操作：排序/显隐复用设置面板「分类排序」的整表提交路径 =====
    function navCfgUrls() {
        try { return JSON.parse(document.getElementById('navStarsUrls').textContent) || {}; } catch (e) { return {}; }
    }
    // 本页会话内被隐藏的分类块:再点眼睛显示时直接放回,不必为「看不见」的分类整页刷新
    const navCatStash = {};
    function navApplyCategoryOrder(rows) {
        const groupsEl = document.getElementById('navGroups');
        const tocScroll = document.querySelector('#navToc .toc-scroll');
        if (!groupsEl) return false;
        let missing = false;
        rows.forEach(function (row, idx) {
            const name = String(row.name || '');
            const hidden = !!row.hidden;
            let catEl = null, tocEl = null;
            Array.prototype.forEach.call(groupsEl.children, function (el) {
                if (!catEl && el.classList && el.classList.contains('nav-cat') &&
                    String(el.getAttribute('data-collapse-id')) === name) catEl = el;
            });
            if (tocScroll) Array.prototype.forEach.call(tocScroll.children, function (el) {
                if (!tocEl && el.classList && el.classList.contains('toc-item') &&
                    String(el.getAttribute('data-toc-cat')) === name) tocEl = el;
            });
            if (hidden) {
                if (catEl) {
                    navCatStash[name] = {cat: catEl, toc: tocEl, pos: idx};
                    catEl.remove();
                }
                if (tocEl) tocEl.remove();
                return;
            }
            if (!catEl) {
                const st = navCatStash[name];
                if (!st) { missing = true; return; }
                catEl = st.cat; tocEl = tocEl || st.toc;
                delete navCatStash[name];
            }
            groupsEl.appendChild(catEl);   // 按 order 顺序依次落到末尾 = 完成重排
            if (tocEl && tocScroll) tocScroll.appendChild(tocEl);
        });
        if (missing) return false;   // 本次会话里没见过这一组(比如第一次取消隐藏),退回刷新
        return true;
    }
    function navSaveCategoryOrder() {
        const order = $('#catOrderList li').map(function() {
            return { name: String($(this).data('cat')), hidden: $(this).hasClass('cat-hidden') };
        }).get();
        if (!order.length) { showToast(T('sites.cat-list-not-ready', null, '分类列表未就绪,刷新后再试')); return; }
        $.ajax({
            url: navCfgUrls().categoryOrder, type: 'POST', contentType: 'application/json', timeout: 15000,
            data: JSON.stringify({ order: order }),
            beforeSend: xhr => xhr.setRequestHeader('X-CSRFToken', csrf()),
            success: function (res) {
                if (res && res.status && res.status !== 'ok') {
                    showToast((res && res.message) || T('tip.action-failed-please-r', null, '操作失败,请重试'));
                    return;
                }
                // 2026-12-13:排序/隐藏成功后就地重排,不再整页刷新
                if (!navApplyCategoryOrder(order)) { location.reload(); return; }
                showToast(T('sites.cat-order-saved', null, '已保存分类顺序'));
            },
            error: () => showToast(T('tip.action-failed-please-r', null, '操作失败,请重试'))
        });
    }

    // ===== 分类管理面板：一至三级统一新建/改名/删除（支持空分类，有站点时拒绝删除） =====
    function navCatSubsAdd(name) {
        if (!Object.prototype.hasOwnProperty.call(catSubs, name)) catSubs[name] = [];
        $('.sf-form').each(function () { sfRefreshSubcats($(this)); });
    }
    function navSyncCatSettingsAdd(name) {
        const $list = $('#catOrderList');
        if ($list.length && !$list.find('li').filter(function () {
            return String($(this).data('cat')) === name;
        }).length) {
            const $li = $('<li class="d-flex align-items-center justify-content-between gap-2 py-1"></li>').attr('data-cat', name);
            const $left = $('<span class="d-flex align-items-center gap-1 min-w-0"></span>');
            $('<span class="cat-order-handle" aria-hidden="true" title="' + T('order.drag-sort', null, '拖拽排序') + '"><i class="fas fa-grip-vertical"></i></span>').appendTo($left);
            $('<span class="small text-truncate"></span>').text(name).appendTo($left);
            const $ops = $('<span class="d-flex gap-1 flex-shrink-0"></span>');
            $('<button type="button" class="btn btn-sm btn-outline-secondary py-0 px-1 cat-toggle" title="' + T('order.show-hide', null, '显示 / 隐藏') + '"></button>')
                .attr('aria-label', T('order.toggle-aria', { name: name }, '显示或隐藏 {name}'))
                .append('<i class="fas fa-eye"></i>').appendTo($ops);
            $('<button type="button" class="btn btn-sm btn-outline-secondary py-0 px-1 cat-rename" title="' + T('menu.rename-category', null, '重命名分类') + '"></button>')
                .attr('aria-label', T('order.rename-aria', { name: name }, '重命名分类 {name}'))
                .append('<i class="fas fa-pen"></i>').appendTo($ops);
            $li.append($left).append($ops).appendTo($list);
            $li.attr('draggable', 'true');
        }
        const $sel = $('#siteOrderCatSelect');
        if ($sel.length && !$sel.find('option').filter(function () {
            return String($(this).attr('value') || '') === name;
        }).length) {
            $sel.append($('<option>').val(name).attr('data-hidden', '0').text(name));
        }
    }
    function navSyncCatSettingsRemove(name) {
        $('#catOrderList li').filter(function () { return String($(this).data('cat')) === name; }).remove();
        $('#siteOrderCatSelect option').filter(function () { return String($(this).attr('value') || '') === name; }).remove();
        $('#navCategoryList option').filter(function () { return String($(this).attr('value') || '') === name; }).remove();
    }
    function navRemoveCategoryDom(name) {
        $('.nav-cat').filter(function () {
            return String($(this).attr('data-collapse-id') || '') === name;
        }).remove();
        $('.toc-item').filter(function () {
            return String($(this).attr('data-toc-cat') || '') === name;
        }).remove();
        delete catSubs[name];
        navSyncCatSettingsRemove(name);
        $('.sf-form').each(function () { sfRefreshSubcats($(this)); });
    }

    const navCatMgr = (function () {
        let tree = [];
        let reloadSeq = 0;
        function esc(v) {
            return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
                return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
            });
        }
        function countLabel(item) {
            const count = Number(item.count) || 0;
            const total = Number(item.total) || 0;
            let txt = T('sites.sites-n', { n: count }, '{n} 个站点');
            if (total > count) txt += T('sites.dormant-n', { n: total - count }, '（含休眠 {n}）');
            return txt;
        }
        function request(url, payload) {
            return new Promise(function (resolve, reject) {
                $.ajax({
                    url: url, type: 'POST', contentType: 'application/json', timeout: 20000,
                    data: JSON.stringify(payload),
                    beforeSend: xhr => xhr.setRequestHeader('X-CSRFToken', csrf()),
                }).done(function (res) {
                    if (res && res.status === 'ok') resolve(res);
                    else reject(new Error((res && res.message) || '操作失败'));
                }).fail(function (xhr) {
                    let msg = '操作失败';
                    try {
                        msg = (xhr.responseJSON && xhr.responseJSON.message) || JSON.parse(xhr.responseText).message || msg;
                    } catch (e) {}
                    reject(new Error(msg));
                });
            });
        }
        function render() {
            const $root = $('#navCatMgrTree');
            if (!tree.length) {
                $root.html('<div class="text-muted small py-3 text-center">' + T('sites.no-cat-yet', null, '还没有分类，先新建一个一级分类。') + '</div>');
                $('#navCatMgrHint').text('');
                return;
            }
            let html = '';
            tree.forEach(function (cat) {
                let subsHtml = '';
                (cat.subcats || []).forEach(function (sub) {
                    let kidsHtml = '';
                    (sub.children || []).forEach(function (kid) {
                        kidsHtml += '<div class="nav-cat-mgr-row lv3" data-level="3" data-cat="' + esc(cat.name) + '" data-parent="' + esc(sub.name) + '" data-name="' + esc(kid.name) + '">'
                            + '<div class="nav-cat-mgr-main"><i class="fas fa-chevron-right text-muted me-1"></i><span class="nav-cat-mgr-name">' + esc(kid.name) + '</span><span class="nav-cat-mgr-count">' + countLabel(kid) + '</span></div>'
                            + '<div class="nav-cat-mgr-ops"><button type="button" class="btn btn-sm btn-link p-0" data-mgr-act="rename">' + T('sites.rename', null, '改名') + '</button><button type="button" class="btn btn-sm btn-link p-0 text-danger" data-mgr-act="delete">' + T('card.delete', null, '删除') + '</button></div></div>';
                    });
                    subsHtml += '<div class="nav-cat-mgr-sub">'
                        + '<div class="nav-cat-mgr-row lv2" data-level="2" data-cat="' + esc(cat.name) + '" data-parent="' + esc(sub.name) + '" data-name="' + esc(sub.name) + '">'
                        + '<div class="nav-cat-mgr-main"><i class="fas fa-folder text-muted me-1"></i><span class="nav-cat-mgr-name">' + esc(sub.name) + '</span><span class="nav-cat-mgr-count">' + countLabel(sub) + '</span></div>'
                        + '<div class="nav-cat-mgr-ops"><button type="button" class="btn btn-sm btn-link p-0" data-mgr-act="add-level3">' + T('sites.add-level3', null, '+ 三级') + '</button><button type="button" class="btn btn-sm btn-link p-0" data-mgr-act="rename">' + T('sites.rename', null, '改名') + '</button><button type="button" class="btn btn-sm btn-link p-0 text-danger" data-mgr-act="delete">' + T('card.delete', null, '删除') + '</button></div></div>'
                        + (kidsHtml ? '<div class="nav-cat-mgr-children">' + kidsHtml + '</div>' : '')
                        + '</div>';
                });
                html += '<div class="nav-cat-mgr-cat" data-cat="' + esc(cat.name) + '">'
                    + '<div class="nav-cat-mgr-row lv1" data-level="1" data-cat="' + esc(cat.name) + '" data-name="' + esc(cat.name) + '">'
                    + '<div class="nav-cat-mgr-main"><span class="fw-semibold"><i class="fas fa-layer-group me-1 text-muted"></i>' + esc(cat.name) + '</span>'
                    + (cat.hidden ? '<span class="badge text-bg-secondary">' + T('sites.hidden', null, '已隐藏') + '</span>' : '')
                    + '<span class="nav-cat-mgr-count">' + countLabel(cat) + '</span></div>'
                    + '<div class="nav-cat-mgr-ops"><button type="button" class="btn btn-sm btn-outline-secondary py-0 px-2" data-mgr-act="add-level2">' + T('sites.add-level2', null, '+ 二级') + '</button><button type="button" class="btn btn-sm btn-link p-0" data-mgr-act="rename">' + T('sites.rename', null, '改名') + '</button><button type="button" class="btn btn-sm btn-link p-0 text-danger" data-mgr-act="delete">' + T('card.delete', null, '删除') + '</button></div>'
                    + '</div>'
                    + (subsHtml ? '<div class="nav-cat-mgr-children">' + subsHtml + '</div>' : '<div class="small text-muted ps-3 pb-2">' + T('sites.no-subcat', null, '暂无二级分类') + '</div>')
                    + '</div>';
            });
            $root.html(html);
            $('#navCatMgrHint').text(T('sites.level1-count', { n: tree.length }, '共 {n} 个一级分类'));
        }
        function reload() {
            const url = NAV_SITE_URLS.categoryTree;
            if (!url) return Promise.resolve();
            const $root = $('#navCatMgrTree');
            if (!$root.children().length) $root.html('<div class="text-muted small py-3 text-center">' + T('nav.cat_reading', null, '正在读取分类…') + '</div>');
            const seq = reloadSeq += 1;   // 只认最后一次请求:快速重开/连续增删时,慢回来的旧树不能盖掉新树(2026-12-27)
            return new Promise(function (resolve) {
                $.ajax({url: url, dataType: 'json', timeout: 15000}).done(function (res) {
                    if (seq !== reloadSeq) { resolve(); return; }
                    tree = (res && res.categories) || [];
                    render();
                    resolve();
                }).fail(function () {
                    if (seq !== reloadSeq) { resolve(); return; }
                    $root.html('<div class="text-danger small py-3 text-center">' + T('sites.cat-read-failed', null, '分类读取失败，请重试') + '</div>');
                    resolve();
                });
            });
        }
        function open() {
            const el = document.getElementById('navCategoryManageModal');
            if (!el) return;
            try { bootstrap.Offcanvas.getOrCreateInstance(document.getElementById('navSettingsMenu')).hide(); } catch (e) {}
            bootstrap.Modal.getOrCreateInstance(el).show();
            reload();
        }
        function createLevel1(rawName) {
            const name = String(rawName || '').trim();
            if (!name) { showToast(T('sites.enter-cat-name', null, '请输入分类名称')); return Promise.resolve(false); }
            return request(NAV_SITE_URLS.categoryCreate, { level: 1, name: name }).then(function () {
                navEnsureCategoryBlock(name, 0);
                navSyncCatSettingsAdd(name);
                navCatSubsAdd(name);
                showToast(T('sites.cat-created-l1', { name: name }, '已创建一级分类「{name}」'));
                return reload().then(function () { return true; });
            }).catch(function (err) { showToast(err.message || T('sites.create-failed', null, '创建失败')); return false; });
        }
        function createSub(level, category, parent, rawName) {
            const name = String(rawName || '').trim();
            if (!name) { showToast(T('sites.enter-cat-name', null, '请输入分类名称')); return Promise.resolve(false); }
            return request(NAV_SITE_URLS.categoryCreate, {
                level: level, category: category, parent: parent || '', name: name,
            }).then(function () {
                if (level === 2) navSyncCatSubs(category, 2, '', name, name, 'create');
                else navSyncCatSubs(category, 3, parent, '', name, 'create');
                var levelLabel = level === 2 ? T('sites.cat-level2', null, '二级') : T('form.level-3', null, '三级');
                showToast(T('sites.cat-created-sub', { level: levelLabel, name: name }, '已创建{level}分类「{name}」'));
                return reload().then(function () { return true; });
            }).catch(function (err) { showToast(err.message || T('sites.create-failed', null, '创建失败')); return false; });
        }
        function deleteNode(level, category, parent, leaf) {
            const label = level === 1 ? T('sites.cat-label-l1', { cat: category }, '一级分类「{cat}」')
                : (level === 2 ? T('sites.cat-label-l2', { parent: parent }, '二级分类「{parent}」') : T('sites.cat-label-l3', { parent: parent, leaf: leaf }, '三级分类「{parent} / {leaf}」'));
            return navConfirm({
                title: T('sites.confirm-delete-cat', { label: label }, '删除 {label}？'),
                body: T('sites.delete-cat-body', null, '只有空分类可以删除；如果下面还有空的子分类会一并删除。'),
                confirmLabel: T('card.delete', null, '删除'), danger: true,
            }).then(function (ok) {
                if (!ok) return false;
                return request(NAV_SITE_URLS.categoryDelete, {
                    level: level, category: category, parent: parent || '', leaf: leaf || '',
                }).then(function () {
                    if (level === 1) navRemoveCategoryDom(category);
                    else navSyncCatSubs(category, level, parent, leaf, '', 'delete');
                    showToast(T('sites.cat-deleted', { label: label }, '已删除 {label}'));
                    return reload().then(function () { return true; });
                }).catch(function (err) { showToast(err.message || T('hs.delete-failed', null, '删除失败')); return false; });
            });
        }
        function bind() {
            $(document).on('click', '#navCatMgrOpen', function () { open(); });
            $(document).on('keydown', '#navCatMgrNewLevel1', function (e) {
                if (e.key === 'Enter') { e.preventDefault(); $('#navCatMgrAddLevel1').trigger('click'); }
            });
            $(document).on('click', '#navCatMgrAddLevel1', function () {
                const $input = $('#navCatMgrNewLevel1');
                createLevel1($input.val()).then(function (ok) { if (ok) $input.val(''); });
            });
            $(document).on('click', '#navCatMgrOrderBtn', function () {
                const el = document.getElementById('navCategoryManageModal');
                if (el) bootstrap.Modal.getOrCreateInstance(el).hide();
                const setEl = document.getElementById('navSettingsMenu');
                if (setEl) bootstrap.Offcanvas.getOrCreateInstance(setEl).show();
                setTimeout(function () {
                    const pane = document.getElementById('navOrderCatPane');
                    if (pane && pane.scrollIntoView) pane.scrollIntoView({ block: 'nearest' });
                }, 260);
            });
            $(document).on('click', '#navCatMgrTree [data-mgr-act]', function () {
                const $row = $(this).closest('.nav-cat-mgr-row');
                const level = Number($row.attr('data-level')) || 0;
                const cat = String($row.attr('data-cat') || '');
                const parent = String($row.attr('data-parent') || '');
                const name = String($row.attr('data-name') || cat);
                const act = String($(this).attr('data-mgr-act') || '');
                if (!cat || !level) return;
                if (act === 'add-level2') {
                    navPrompt({ title: T('sites.prompt-new-subcat', { cat: cat }, '在「{cat}」下新建二级分类:'), placeholder: T('sites.subcat-name-ph', null, '新二级分类名(最多 50 字)') })
                        .then(function (v) { if (v !== null) createSub(2, cat, '', v); });
                } else if (act === 'add-level3') {
                    navPrompt({ title: T('sites.prompt-new-subcat3', { cat: cat, parent: parent }, '在「{cat} / {parent}」下新建三级分类:'), placeholder: T('sites.subcat3-name-ph', null, '新三级分类名(最多 50 字)') })
                        .then(function (v) { if (v !== null) createSub(3, cat, parent, v); });
                } else if (act === 'rename') {
                    const job = level === 1 ? renameCategory(cat)
                        : (level === 2 ? renameSubcat(cat, 2, parent, '') : renameSubcat(cat, 3, parent, name));
                    job.then(function (ok) { if (ok) reload(); });
                } else if (act === 'delete') {
                    deleteNode(level, cat, parent, name);
                }
            });
        }
        bind();
        return { open: open, reload: reload };
    })();
    window.navCatMgr = navCatMgr;

    // ===== D5 维护 Tab 分类排序拖拽：松手改 DOM 顺序并点亮保存；主人提交 categoryOrder 整表，访客存本机 groupOrder =====
    (function initCatOrderDrag() {
        const $list = $('#catOrderList');
        if (!$list.length) return;
        let dragSrc = null;

        function markDirty() {
            const $save = $('#catOrderSave');
            if ($save.length) $save.prop('disabled', false);
        }
        function armLi($li) { $li.attr('draggable', 'true'); }
        $list.find('li[data-cat]').each(function () { armLi($(this)); });

        $list.on('dragstart', 'li[data-cat]', function (e) {
            dragSrc = this;
            $(this).addClass('cat-dragging');
            e.originalEvent.effectAllowed = 'move';
            try { e.originalEvent.dataTransfer.setData('text/plain', String($(this).data('cat') || '')); } catch (err) {}
        });
        // ⚠️ 落点判定不能用 offsetY（target 常是行内 span 会错位）：list 层监听 clientY，对宿主 li 的 rect 取中点。
        $list.on('dragover', function (e) {
            if (!dragSrc) return;
            const li = $(e.target).closest('li[data-cat]')[0];
            if (!li || li === dragSrc) return;
            e.preventDefault();
            const rect = li.getBoundingClientRect();
            if (e.originalEvent.clientY < rect.top + rect.height / 2) $(li).before(dragSrc);
            else $(li).after(dragSrc);
        });
        $list.on('drop', function (e) {
            if (!dragSrc) return;
            e.preventDefault();
            dragSrc = null;
            markDirty();
        });
        $list.on('dragend', 'li[data-cat]', function () {
            dragSrc = null;
            $list.find('li').removeClass('cat-dragging');
        });
        // 访客维护块会重建 list 子项;子项出现后补挂 draggable 属性
        if (window.MutationObserver) {
            new MutationObserver(function () {
                $list.find('li[data-cat]').each(function () {
                    if ($(this).attr('draggable') !== 'true') armLi($(this));
                });
            }).observe($list[0], { childList: true });
        }

        window.navCatOrder = {
            snapshot: function () {
                return $list.find('li[data-cat]').map(function () {
                    return { name: String($(this).data('cat')), hidden: $(this).hasClass('cat-hidden') };
                }).get();
            },
            dirty: markDirty,
            save: function () { $('#catOrderSave').trigger('click'); }
        };
    })();

    // ===== 维护 Tab 三级级联排序：主人读 owner-only /api/nav/site-tree/（含隐藏/懒加载站），访客读本机快照 DOM；只提交当前显示分组 =====
    (function initSiteOrderTree() {
        const IS_GUEST = !!window.NAV_GUEST_MODE;
        const $catSel = $('#siteOrderCatSelect');
        const $groupSel = $('#siteOrderGroupSelect');
        const $leafSel = $('#siteOrderLeafSelect');
        const $list = $('#siteOrderList');
        const $saveBtn = $('#siteOrderSave');
        const $resetBtn = $('#siteOrderReset');
        const $scopeHint = $('#siteOrderScopeHint');
        const $hiddenTip = $('#siteOrderHiddenTip');
        if (!$catSel.length || !$groupSel.length || !$leafSel.length || !$list.length) return;

        const TREE_URL = NAV_SITE_URLS.siteTree || '/api/nav/site-tree/';
        const SAVE_URL = NAV_SITE_URLS.siteOrder || '/api/nav/site-order/';
        const SAVE_LABEL = IS_GUEST ? T('card.save-local-order', null, '保存本机排序') : T('card.save-group-order', null, '保存本组排序');
        let tree = null;
        let treeLoad = null;
        let catMap = new Map();
        let currentCategory = null;
        let currentLeaf = null;
        let dragSrc = null;

        function escHtml(str) {
            return String(str == null ? '' : str).replace(/[&<>"']/g, function(c) {
                return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
            });
        }

        function toast(msg) {
            if (typeof showToast === 'function') showToast(msg);
        }

        function clearList(message) {
            $list.html('<li class="text-muted small text-center py-2" id="siteOrderEmpty">' +
                       escHtml(message || T('card.select-a-category-abov', null, '请先在上方选择分类')) + '</li>');
            $saveBtn.prop('disabled', true);
            $resetBtn.prop('disabled', true);
            if ($scopeHint.length) $scopeHint.text(message || '');
            if ($hiddenTip.length) $hiddenTip.addClass('d-none');
        }

        function markDirty() {
            if (!currentLeaf) return;
            $saveBtn.prop('disabled', false);
            $resetBtn.prop('disabled', false);
        }

        function hostOf(url) {
            try {
                return new URL(String(url || '')).host.replace(/^www\./, '');
            } catch (e) {
                return '';
            }
        }

        function categoryLabel(cat) {
            return cat.name + (cat.hidden ? T('card.hidden', null, '（已隐藏）') : '') + ' · ' + cat.count;
        }

        function groupLabel(group) {
            return (group.level2 ? group.level2 : T('sites.direct-sites', null, '直属站点')) + ' · ' +
                   group.count;
        }

        function leafLabel(group) {
            if (group.level3) return group.level3 + ' · ' + group.count;
            return (group.level2 ? T('sites.direct-sites-level', null, '本级直属站点') : T('sites.direct-sites', null, '直属站点')) + ' · ' + group.count;
        }

        function rebuildCategorySelect() {
            const keep = String($catSel.val() || '');
            $catSel.empty().append($('<option>').val('').text(T('card.select-a-category-to-o', null, '-- 选择分类以排列站点 --')));
            tree.categories.forEach(function(cat) {
                $catSel.append($('<option>').val(cat.name).text(categoryLabel(cat))
                    .attr('data-hidden', cat.hidden ? '1' : '0'));
            });
            $catSel.val(keep && catMap.has(keep) ? keep : '');
        }

        function splitSubcat(subcat) {
            const s = String(subcat || '').trim();
            const seps = [' / ', ' > '];
            for (let i = 0; i < seps.length; i++) {
                const sep = seps[i];
                const at = s.indexOf(sep);
                if (at < 0) continue;
                const parent = s.slice(0, at).trim();
                const leaf = s.slice(at + sep.length).trim();
                if (parent && leaf) return { level2: parent, level3: leaf };
            }
            return { level2: s, level3: '' };
        }

        function buildGuestTree() {
            const byCat = new Map();
            $('.nav-hub [data-site-item][data-id]').each(function() {
                const $item = $(this);
                const cat = String($item.data('cat') || $item.attr('data-cat') || '');
                if (!cat) return;
                const id = parseInt($item.data('id') || $item.attr('data-id'), 10);
                if (!id) return;
                const subWrapper = $item.closest('.nav-sub, .nav-sub2')[0];
                const subcat = subWrapper
                    ? String(subWrapper.getAttribute('data-collapse-id') || '').split('/').slice(1).join('/')
                    : '';
                if (!byCat.has(cat)) byCat.set(cat, []);
                byCat.get(cat).push({
                    subcat: subcat,
                    site: {
                        id: id,
                        name: String($item.data('name') || $item.find('.site-name').text().trim() || T('sites.site-hash', { id: id }, '站点 #{id}')),
                        url: String($item.data('url') || $item.attr('data-url') || '')
                    }
                });
            });
            const names = [];
            $catSel.find('option').each(function() {
                const name = String($(this).val() || '');
                if (name && names.indexOf(name) < 0) names.push(name);
            });
            byCat.forEach(function(_entries, cat) {
                if (names.indexOf(cat) < 0) names.push(cat);
            });
            let total = 0;
            const categories = [];
            names.forEach(function(cat) {
                const entries = byCat.get(cat) || [];
                const groupMap = new Map();
                entries.forEach(function(entry) {
                    if (!groupMap.has(entry.subcat)) groupMap.set(entry.subcat, []);
                    groupMap.get(entry.subcat).push(entry.site);
                });
                const groups = [];
                groupMap.forEach(function(sites, subcat) {
                    const parts = splitSubcat(subcat);
                    groups.push({
                        subcat: subcat,
                        level2: parts.level2,
                        level3: parts.level3,
                        count: sites.length,
                        sites: sites
                    });
                });
                total += entries.length;
                categories.push({
                    name: cat, hidden: false, builtin: false,
                    count: entries.length, groups: groups
                });
            });
            return { status: 'ok', categories: categories, total: total };
        }

        function fetchTree() {
            if (tree) return Promise.resolve(tree);
            if (treeLoad) return treeLoad;
            clearList(T('sites.reading-tree', null, '正在读取分类树…'));
            if (IS_GUEST) {
                // 访客不能读主人库：按当前本机快照页面重建同形状的树。
                tree = buildGuestTree();
                catMap = new Map();
                tree.categories.forEach(function(cat) { catMap.set(cat.name, cat); });
                rebuildCategorySelect();
                return Promise.resolve(tree);
            }
            treeLoad = new Promise(function(resolve, reject) {
                $.ajax({ url: TREE_URL, type: 'GET', dataType: 'json', timeout: 15000 })
                    .done(function(res) {
                        if (!res || res.status !== 'ok' || !Array.isArray(res.categories)) {
                            reject(new Error((res && res.message) || T('sites.tree-bad-format', null, '分类树格式不正确')));
                            return;
                        }
                        tree = res;
                        catMap = new Map();
                        tree.categories.forEach(function(cat) { catMap.set(cat.name, cat); });
                        rebuildCategorySelect();
                        resolve(tree);
                    })
                    .fail(function(xhr) {
                        const msg = (xhr.responseJSON && xhr.responseJSON.message) ||
                                    T('sites.tree-load-failed', null, '分类树加载失败，请重试');
                        reject(new Error(msg));
                    })
                    .always(function() { treeLoad = null; });
            });
            return treeLoad;
        }

        function applyCategory(cat) {
            currentCategory = cat;
            currentLeaf = null;
            if ($hiddenTip.length) $hiddenTip.toggleClass('d-none', !cat.hidden);
            fillGroups();
        }

        function matchesForCurrentGroup() {
            if (!currentCategory) return [];
            const level2 = String($groupSel.val() || '');
            return currentCategory.groups.filter(function(g) {
                return String(g.level2 || '') === level2;
            });
        }

        function fillGroups() {
            $groupSel.empty();
            $leafSel.empty().prop('disabled', true)
                .append($('<option>').val('').text(T('card.no-subgroup', null, '-- 无三级分组 --')));
            if (!currentCategory) {
                $groupSel.prop('disabled', true)
                    .append($('<option>').val('').text(IS_GUEST ? T('card.select-a-category-firs', null, '-- 先选分类 --') : T('card.select-a-top-level-cat', null, '-- 先选一级分类 --')));
                clearList(T('card.select-a-category-abov', null, '请先在上方选择分类'));
                return;
            }
            const seen = new Set();
            const rows = [];
            const rowMap = new Map();
            currentCategory.groups.forEach(function(g) {
                const key = String(g.level2 || '');
                if (!seen.has(key)) {
                    seen.add(key);
                    const row = { key: key, count: 0 };
                    rows.push(row);
                    rowMap.set(key, row);
                }
                rowMap.get(key).count += g.count;
            });
            if (!rows.length) {
                $groupSel.prop('disabled', true)
                    .append($('<option>').val('').text(T('sites.no-group', null, '-- 该分类暂无分组 --')));
                clearList(T('sites.no-sites-cat', null, '该分类下暂无站点'));
                return;
            }
            rows.forEach(function(row) {
                $groupSel.append($('<option>').val(row.key)
                    .text(groupLabel({ level2: row.key, count: row.count })));
            });
            $groupSel.prop('disabled', false).val(rows[0].key);
            fillLeaves();
        }

        function fillLeaves() {
            const matches = matchesForCurrentGroup();
            $leafSel.empty();
            if (!matches.length) {
                $leafSel.prop('disabled', true)
                    .append($('<option>').val('').text(T('card.no-subgroup', null, '-- 无三级分组 --')));
                clearList(T('sites.no-sites-group', null, '该分组下暂无站点'));
                return;
            }
            const hasThird = matches.some(function(g) { return String(g.level3 || '') !== ''; });
            if (hasThird) {
                $leafSel.prop('disabled', false);
                matches.forEach(function(g) {
                    $leafSel.append($('<option>').val(String(g.subcat || '')).text(leafLabel(g)));
                });
                // 默认落到第一个真正的三级叶子；父级直属组仍留在下拉里可选。
                const initial = matches.find(function(g) { return String(g.level3 || '') !== ''; }) || matches[0];
                $leafSel.val(String(initial.subcat || ''));
                selectLeaf(initial);
            } else {
                // 两级分类或只有大类直属：第三级没有可选叶子，保留当前组并禁用。
                $leafSel.append($('<option>').val(String(matches[0].subcat || ''))
                    .text(leafLabel(matches[0]))).prop('disabled', true);
                $leafSel.val(String(matches[0].subcat || ''));
                selectLeaf(matches[0]);
            }
        }

        function selectLeaf(group) {
            currentLeaf = group;
            renderSites();
        }

        function renderSites() {
            $list.empty();
            if (!currentCategory || !currentLeaf) {
                clearList(T('card.select-a-category-abov', null, '请先在上方选择分类'));
                return;
            }
            const sites = currentLeaf.sites || [];
            if (!sites.length) {
                clearList(T('sites.no-sites-group', null, '该分组下暂无站点'));
                return;
            }
            sites.forEach(function(site) {
                const id = String(site.id);
                const host = hostOf(site.url);
                const $li = $(
                    '<li class="d-flex align-items-center justify-content-between gap-2 py-1 px-1 border-bottom border-light" data-site-id="' + escHtml(id) + '" draggable="true">' +
                        '<span class="d-flex align-items-center gap-1 min-w-0">' +
                            '<span class="cat-order-handle" aria-hidden="true" title="' + T('order.drag-sort', null, '拖拽排序') + '"><i class="fas fa-grip-vertical"></i></span>' +
                            '<span class="d-flex flex-column min-w-0">' +
                                '<span class="small text-truncate" title="' + escHtml(site.name) + '">' + escHtml(site.name) + '</span>' +
                                (host ? '<span class="text-muted text-truncate" style="font-size:10px;">' + escHtml(host) + '</span>' : '') +
                            '</span>' +
                        '</span>' +
                        '<span class="d-flex gap-1 flex-shrink-0">' +
                            '<button type="button" class="btn btn-sm btn-outline-secondary py-0 px-1 site-order-move-top" title="' + T('card.pin', null, '置顶') + '"><i class="fas fa-angle-double-up"></i></button>' +
                            '<button type="button" class="btn btn-sm btn-outline-secondary py-0 px-1 site-order-move-up" title="' + T('card.move-up', null, '上移') + '"><i class="fas fa-arrow-up"></i></button>' +
                            '<button type="button" class="btn btn-sm btn-outline-secondary py-0 px-1 site-order-move-down" title="' + T('card.move-down', null, '下移') + '"><i class="fas fa-arrow-down"></i></button>' +
                            '<button type="button" class="btn btn-sm btn-outline-secondary py-0 px-1 site-order-move-bottom" title="' + T('tip.pin-to-bottom', null, '置底') + '"><i class="fas fa-angle-double-down"></i></button>' +
                        '</span>' +
                    '</li>'
                );
                $list.append($li);
            });
            if ($scopeHint.length) {
                const parts = [currentCategory.name];
                if (currentLeaf.level2) parts.push(currentLeaf.level2);
                if (currentLeaf.level3) parts.push(currentLeaf.level3);
                else if (currentLeaf.level2) parts.push(T('sites.direct-level', null, '本级直属'));
                else parts.push(T('sites.direct-sites', null, '直属站点'));
                $scopeHint.text(parts.join(' / ') + ' · ' + T('sites.sites-n', { n: sites.length }, '{n} 个站点'));
            }
            if ($hiddenTip.length) $hiddenTip.toggleClass('d-none', !currentCategory.hidden);
            $saveBtn.prop('disabled', true);
            $resetBtn.prop('disabled', true);
        }

        function syncPageCards(ids) {
            const cards = [];
            for (let i = 0; i < ids.length; i++) {
                const card = document.querySelector(
                    '.nav-hub [data-site-item][data-id="' + String(ids[i]) + '"]');
                if (!card) return false;
                cards.push(card);
            }
            if (!cards.length) return false;
            const parent = cards[0].parentElement;
            if (!parent || cards.some(function(c) { return c.parentElement !== parent; })) return false;
            cards.forEach(function(c) { parent.appendChild(c); });
            return true;
        }

        $catSel.on('change', function() {
            const catName = String($(this).val() || '');
            currentCategory = null;
            currentLeaf = null;
            $groupSel.empty().prop('disabled', true)
                .append($('<option>').val('').text(T('card.select-a-top-level-cat', null, '-- 先选一级分类 --')));
            $leafSel.empty().prop('disabled', true)
                .append($('<option>').val('').text(T('card.no-subgroup', null, '-- 无三级分组 --')));
            if (!catName) {
                clearList(T('card.select-a-category-abov', null, '请先在上方选择分类'));
                return;
            }
            clearList(T('sites.reading-tree', null, '正在读取分类树…'));
            fetchTree().then(function() {
                const cat = catMap.get(catName);
                if (!cat) {
                    clearList(T('sites.tree-cat-missing', null, '分类树里没有该分类'));
                    toast(T('sites.tree-cat-missing-retry', null, '分类树里没有该分类，请刷新页面后重试'));
                    return;
                }
                applyCategory(cat);
            }).catch(function(err) {
                clearList((err && err.message) || T('sites.tree-load-failed', null, '分类树加载失败，请重试'));
                toast((err && err.message) || T('sites.tree-load-failed', null, '分类树加载失败，请重试'));
            });
        });

        $groupSel.on('change', function() {
            if (!currentCategory) return;
            fillLeaves();
        });

        $leafSel.on('change', function() {
            if (!currentCategory) return;
            const group = matchesForCurrentGroup().find(function(g) {
                return String(g.subcat || '') === String($leafSel.val() || '');
            });
            if (group) selectLeaf(group);
            else clearList(T('sites.no-sites-group', null, '该分组下暂无站点'));
        });

        // 拖拽/箭头只改当前列表；保存前不碰服务端，失败也不会回滚已保存的库。
        $list.on('dragstart', 'li[data-site-id]', function(e) {
            dragSrc = this;
            $(this).addClass('site-dragging');
            if (e.originalEvent) e.originalEvent.effectAllowed = 'move';
            try {
                e.originalEvent.dataTransfer.setData('text/plain', String($(this).data('site-id') || ''));
            } catch (err) {}
        });

        $list.on('dragover', function(e) {
            if (!dragSrc) return;
            const li = $(e.target).closest('li[data-site-id]')[0];
            if (!li || li === dragSrc) return;
            e.preventDefault();
            const rect = li.getBoundingClientRect();
            if (e.originalEvent.clientY < rect.top + rect.height / 2) $(li).before(dragSrc);
            else $(li).after(dragSrc);
        });

        $list.on('drop', function(e) {
            if (!dragSrc) return;
            e.preventDefault();
            dragSrc = null;
            markDirty();
        });

        $list.on('dragend', 'li[data-site-id]', function() {
            dragSrc = null;
            $list.find('li').removeClass('site-dragging');
        });

        $list.on('click', '.site-order-move-top', function() {
            const $li = $(this).closest('li');
            if ($li.index() > 0) {
                $li.prependTo($list);
                markDirty();
            }
        });
        $list.on('click', '.site-order-move-up', function() {
            const $li = $(this).closest('li');
            const $prev = $li.prev('li[data-site-id]');
            if ($prev.length) {
                $prev.before($li);
                markDirty();
            }
        });
        $list.on('click', '.site-order-move-down', function() {
            const $li = $(this).closest('li');
            const $next = $li.next('li[data-site-id]');
            if ($next.length) {
                $next.after($li);
                markDirty();
            }
        });
        $list.on('click', '.site-order-move-bottom', function() {
            const $li = $(this).closest('li');
            if ($li.index() < $list.find('li[data-site-id]').length - 1) {
                $li.appendTo($list);
                markDirty();
            }
        });

        $resetBtn.on('click', function() {
            if (currentLeaf) renderSites();
        });

        $saveBtn.on('click', function() {
            if (!currentCategory || !currentLeaf) return;
            const cat = currentCategory;
            const group = currentLeaf;
            const ids = $list.find('li[data-site-id]').map(function() {
                return parseInt($(this).data('site-id'), 10);
            }).get().filter(function(id) { return id > 0; });
            if (!ids.length) return;

            if (IS_GUEST) {
                // 先按当前分组重排页面卡片，再让访客快照按父容器落本机顺序。
                if (!syncPageCards(ids)) {
                    $saveBtn.text(SAVE_LABEL).prop('disabled', false);
                    toast(T('sites.cards-missing', null, '页面里没有找齐这个分组的卡片，请刷新后重试'));
                    return;
                }
                const byId = new Map(group.sites.map(function(s) { return [String(s.id), s]; }));
                group.sites = ids.map(function(id) { return byId.get(String(id)); })
                                  .filter(function(s) { return !!s; });
                if (window.navGuestSnapshot && typeof window.navGuestSnapshot.saveOrder === 'function') {
                    window.navGuestSnapshot.saveOrder();
                }
                toast(T('sites.order-local-applied', null, '本组排序已在本机生效'));
                if (currentLeaf === group) {
                    $saveBtn.text(SAVE_LABEL).prop('disabled', true);
                    $resetBtn.prop('disabled', true);
                }
                return;
            }

            $saveBtn.prop('disabled', true).text(T('tidy.saving', null, '保存中…'));
            $.ajax({
                url: SAVE_URL,
                type: 'POST',
                contentType: 'application/json',
                timeout: 30000,
                data: JSON.stringify({ category: cat.name, subcat: group.subcat, order: ids }),
                beforeSend: function(xhr) { xhr.setRequestHeader('X-CSRFToken', csrf()); },
                success: function(res) {
                    if (res && res.status === 'ok') {
                        const byId = new Map(group.sites.map(function(s) { return [String(s.id), s]; }));
                        group.sites = ids.map(function(id) { return byId.get(String(id)); })
                                          .filter(function(s) { return !!s; });
                        if (!syncPageCards(ids)) {
                            toast(T('sites.order-saved-sync', null, '本组排序已保存，但页面卡片未同步，请刷新页面查看'));
                        } else {
                            toast(T('sites.order-saved', null, '本组排序已保存'));
                        }
                        if (currentLeaf === group) {
                            $saveBtn.text(SAVE_LABEL).prop('disabled', true);
                            $resetBtn.prop('disabled', true);
                        } else {
                            $saveBtn.text(SAVE_LABEL);
                        }
                    } else {
                        $saveBtn.text(SAVE_LABEL);
                        if (currentLeaf === group) $saveBtn.prop('disabled', false);
                        toast((res && res.message) || T('nail.save-failed', null, '保存失败'));
                    }
                },
                error: function(xhr) {
                    $saveBtn.text(SAVE_LABEL);
                    if (currentLeaf === group) $saveBtn.prop('disabled', false);
                    const msg = xhr.responseJSON && xhr.responseJSON.message;
                    toast(msg || T('sites.save-order-failed', null, '保存本组排序失败，请重试'));
                }
            });
        });

        // 浏览器可能记住了上次选择；有值就按新树恢复级联。
        if ($catSel.val()) $catSel.trigger('change');
        else clearList(T('card.select-a-category-abov', null, '请先在上方选择分类'));
    })();

    // 空态「显示这些站点」:只取消隐藏,不动分类表其余记录(见 api_nav_category_unhide)。
    $('#navEmptyUnhide').on('click', function() {
        const $btn = $(this).prop('disabled', true);
        $.ajax({
            url: NAV_SITE_URLS.unhide, type: 'POST', contentType: 'application/json', timeout: 30000,
            data: JSON.stringify({names: NAV_HIDDEN_CATS}),
            beforeSend: xhr => xhr.setRequestHeader('X-CSRFToken', csrf()),
            success: () => location.reload(),
            error: function(xhr) {
                $btn.prop('disabled', false);
                showToast((xhr.responseJSON && xhr.responseJSON.message) || T('tip.restore-failed', null, '恢复失败'));
            }
        });
    });
    // ⚠️ 这里不能停掉冒泡:垫片的下拉是 document 上的委托(见 bootstrap-shim.js),
    //    stopPropagation 会让「···」点不开。折叠的误触改在 stars-filter.js 的 .collapsible 里拦。
    $('.nav-hub').on('click', '.nav-cat-add', function(e) {
        e.preventDefault();
        navPendingCat = String($(this).data('cat') || '');
        bootstrap.Modal.getOrCreateInstance(document.getElementById('addSiteModal')).show();
    });
    // 分类改名的唯一入口:分类「···」菜单和设置里的分类排序列表都走这里。
    function renameCategory(cat) {
        return navPrompt({ title: T('sites.prompt-rename-cat', { cat: cat }, '把分类「{cat}」改名为:'), value: cat, placeholder: T('sites.rename-name-ph', null, '新分类名(最多 50 字)') })
            .then(function(input) {
                if (input === null) return false;
                const next = String(input).trim();
                if (!next || next === cat) return false;
                return new Promise(function (resolve) {
                    $.ajax({
                        url: navCfgUrls().categoryRename, type: 'POST', contentType: 'application/json', timeout: 15000,
                        data: JSON.stringify({ old: cat, new: next }),
                        beforeSend: xhr => xhr.setRequestHeader('X-CSRFToken', csrf()),
                        success: res => {
                            if (!res || res.status !== 'ok') {
                                showToast((res && res.message) || T('sites.rename-failed', null, '改名失败'));
                                resolve(false);
                                return;
                            }
                            // 2026-12-13:原地换标识与标题;分类没有独立主表,结构本身不变,
                            // 不必为一个字符串重排整页。
                            navApplyCategoryRename(cat, next);
                            showToast(T('sites.renamed', null, '已改名'));
                            resolve(true);
                        },
                        error: xhr => {
                            let msg = T('sites.rename-failed', null, '改名失败');
                            try { msg = JSON.parse(xhr.responseText).message || msg; } catch (err) {}
                            showToast(msg);
                            resolve(false);
                        }
                    });
                });
            });
    }
    // 二级 / 三级分类改名:父级不动,只替换目标那一段;后端按分隔符重组 subcat。
    function renameSubcat(cat, level, parent, leaf) {
        const isLeaf = level === 3;
        const title = isLeaf
            ? T('sites.prompt-rename-sub3', { parent: parent, leaf: leaf }, '把三级分类「{parent} / {leaf}」改名为:')
            : T('sites.prompt-rename-sub', { parent: parent }, '把二级分类「{parent}」改名为:');
        return navPrompt({ title: title, value: isLeaf ? leaf : parent, placeholder: isLeaf ? T('sites.subcat3-name-ph', null, '新三级分类名(最多 50 字)') : T('sites.subcat-name-ph', null, '新二级分类名(最多 50 字)') })
            .then(function(input) {
                if (input === null) return false;
                const next = String(input).trim();
                const current = isLeaf ? leaf : parent;
                if (!next || next === current) return false;
                return new Promise(function (resolve) {
                    $.ajax({
                        url: navCfgUrls().subcatRename, type: 'POST', contentType: 'application/json', timeout: 15000,
                        data: JSON.stringify({ category: cat, level: level, parent: parent, leaf: leaf, new: next }),
                        beforeSend: xhr => xhr.setRequestHeader('X-CSRFToken', csrf()),
                        success: res => {
                            if (!res || res.status !== 'ok') {
                                showToast((res && res.message) || T('sites.rename-failed', null, '改名失败'));
                                resolve(false);
                                return;
                            }
                            navApplySubcatRename(cat, level, parent, leaf, next);
                            navSyncCatSubs(cat, level, parent, leaf, next, 'rename');
                            showToast(T('sites.renamed', null, '已改名'));
                            resolve(true);
                        },
                        error: xhr => {
                            let msg = T('sites.rename-failed', null, '改名失败');
                            try { msg = JSON.parse(xhr.responseText).message || msg; } catch (err) {}
                            showToast(msg);
                            resolve(false);
                        }
                    });
                });
            });
    }
    $(document).on('click', '[data-sub-act="rename"]', function(e) {
        e.preventDefault();
        const level = Number($(this).data('sub-level')) || 0;
        const cat = String($(this).data('cat') || '');
        const parent = String($(this).data('sub-parent') || '');
        const leaf = String($(this).data('sub-leaf') || '');
        if (!cat || !parent || (level !== 2 && level !== 3)) return;
        renameSubcat(cat, level, parent, leaf);
    });
    // 设置 → 分类排序列表里的改名:隐藏/空分类也在这里改,不必先让它在页面上露出来。
    $(document).on('click', '#catOrderList .cat-rename', function(e) {
        e.preventDefault();
        const cat = String($(this).closest('li').data('cat') || '');
        if (cat) renameCategory(cat);
    });
    // 分栏里分类菜单会临时挂到 body 上(见 bootstrap-shim.js 的 portalMenu),
    // 委托不能只挂 .nav-hub,否则菜单一浮出点击就没人接;分类名同时从 data-cat 兜底。
    $(document).on('click', '[data-cat-act]', function(e) {
        e.preventDefault();
        // 菜单收起由垫片按 data-bs-auto-close 处理(2026-11-14 起垫片真的实现了这个属性)
        const act = String($(this).data('cat-act'));
        // ⚠️ 分类名在 data-collapse-id 上;.nav-cat 的 data-category 只是"这是个分类"的裸标记,取不到值
        const cat = String($(this).data('cat')
            || $(this).closest('.nav-cat').data('collapse-id')
            || $(this).closest('.dropdown-menu').data('cat') || '');
        if (!cat) return;
        if (act === 'manage') {
            if (window.navCatMgr) window.navCatMgr.open();
            return;
        }
        if (act === 'add') {
            navPendingCat = cat;
            bootstrap.Modal.getOrCreateInstance(document.getElementById('addSiteModal')).show();
            return;
        }
        if (act === 'sort') {
            if (window.navSiteSort && typeof window.navSiteSort.begin === 'function') {
                window.navSiteSort.begin(cat);
            } else {
                showToast(T('sites.sort-module-missing', null, '排序模块未加载，请刷新后重试'));
            }
            return;
        }
        const $li = $('#catOrderList li').filter(function() { return String($(this).data('cat')) === cat; });
        if (act === 'rename') {
            renameCategory(cat);
            return;
        }
        if (!$li.length) { showToast(T('sites.cat-list-not-ready', null, '分类列表未就绪,刷新后再试')); return; }
        if (act === 'hide') {
            $li.addClass('cat-hidden');
        } else if (act === 'up') {
            const $prev = $li.prev('li');
            if (!$prev.length) return;
            $li.insertBefore($prev);
        } else if (act === 'down') {
            const $next = $li.next('li');
            if (!$next.length) return;
            $li.insertAfter($next);
        } else {
            return;
        }
        navSaveCategoryOrder();
    });

    // ===== 分类菜单:页面只保留一份 <template>,点击分类「···」时克隆到 body 并定位 =====
    // 2026-12-11:40 个分类原来各带一份 1KB 的 dropdown,首屏 HTML 白付 42KB。
    (function () {
        function closeCatMenu() {
            var el = document.getElementById('navCatMenuGlobal');
            if (!el) return;
            el.classList.remove('show');
            if (el._owner) el._owner.setAttribute('aria-expanded', 'false');
        }
        function ensureCatMenu() {
            var el = document.getElementById('navCatMenuGlobal');
            if (el) return el;
            var tpl = document.getElementById('navCatMenuTpl');
            if (!tpl || !tpl.content) return null;
            el = tpl.content.firstElementChild.cloneNode(true);
            el.id = 'navCatMenuGlobal';
            el.classList.add('nav-menu-portal');
            document.body.appendChild(el);
            return el;
        }
        $(document).on('click', '.nav-cat-more[data-cat-menu]', function (e) {
            e.preventDefault();
            var btn = this;
            var cat = String($(btn).data('cat-menu') || '');
            var el = ensureCatMenu();
            if (!el || !cat) return;
            if (el.classList.contains('show') && el._owner === btn) { closeCatMenu(); return; }
            if (el._owner) el._owner.setAttribute('aria-expanded', 'false');
            el._owner = btn;
            el._uiToggle = btn;   // 让 shim 的 closeMenu 把 aria-expanded 还给真正的开关(2026-12-26)
            el.setAttribute('data-cat', cat);
            $(el).find('[data-cat-act]').attr('data-cat', cat);
            el.classList.add('show');
            el.style.maxHeight = '';
            el.style.overflowY = '';
            var r = btn.getBoundingClientRect();
            var w = el.offsetWidth, h = el.offsetHeight;
            var left = Math.max(8, Math.min(r.right - w, window.innerWidth - w - 8));
            var top = r.bottom + 4;
            if (top + h > window.innerHeight - 8 && r.top - h - 4 >= 8) {
                top = r.top - h - 4;
            } else if (top + h > window.innerHeight - 8) {
                // 上下都放不下:钉在视口顶部并允许菜单内部滚动,不再向底部溢出
                top = 8;
                el.style.maxHeight = Math.max(80, window.innerHeight - 16) + 'px';
                el.style.overflowY = 'auto';
            }
            el.style.position = 'fixed';
            el.style.left = left + 'px';
            el.style.top = top + 'px';
            el.style.right = 'auto';
            el.style.bottom = 'auto';
            el.style.margin = '0';
            el.style.zIndex = '1980';   // 与 CSS 的 .nav-menu-portal 同档:压在命令面板/足迹之上,低于 tooltip
            btn.setAttribute('aria-expanded', 'true');
        });
        $(document).on('click', '#navCatMenuGlobal [data-cat-act]', function () { closeCatMenu(); });
        $(document).on('click', function (e) {
            var el = document.getElementById('navCatMenuGlobal');
            if (!el || !el.classList.contains('show')) return;
            if (e.target.closest('#navCatMenuGlobal') || e.target.closest('.nav-cat-more')) return;
            closeCatMenu();
        });
    })();

    // ===== 卡片右键菜单统一在 static/js/card-menu.js：旧的 .nav-ctx 菜单已移除，避免右键叠出两层 =====


    // 卡片 ✎ 编辑:单表单预填(含小分类与子网页)
    $('.nav-hub').on('click', '.site-edit', function(e) {
        e.preventDefault();
        e.stopPropagation();
        const d = $(this).data();
        const subs = [];
        $(this).closest('[data-site-item]').find('.site-sub').each(function() {
            subs.push({name: String($(this).data('name') || ''), url: $(this).attr('href'),
                       tag: String($(this).attr('data-tag') || '')});
        });
        const alts = [];
        $(this).closest('[data-site-item]').find('.site-alt').each(function() {
            alts.push({name: String($(this).data('name') || ''), url: $(this).attr('href'),
                       tag: String($(this).attr('data-tag') || '')});
        });
        sfReset();
        editLock = true;
        editingId = d.id;
        sfAddForm({name: String(d.name || ''), url: String(d.url || ''),
                   category: String(d.category || ''), subcat: String(d.subcat || ''),
                   description: String(d.desc || ''), site_title: String(d.title || ''),
                   note: String(d.note || ''),
                   tags: String(d.tags || '').split(',').map(s=>s.trim()).filter(Boolean),
                   favicon: String(d.favicon || ''), children: subs, alternates: alts,
                   iconText: String(d.iconText || ''), iconColor: String(d.iconColor || ''), iconSize: d.iconSize || 0});
        checkDuplicate($('#siteFormPanes .sf-form').last());
        $('#addSiteModalTitle').text(T('card.edit-site', null, '编辑站点'));
        $('#addSiteSubmit').text(T('sites.save-changes', null, '保存修改'));
        bootstrap.Modal.getOrCreateInstance(document.getElementById('addSiteModal')).show();
    });

    // 保存:新增模式逐个提交所有非空表单(批量),编辑模式提交单表单
    $('#addSiteSubmit').on('click', function() {
        const $btn = $(this).prop('disabled', true);
        $('#addFormError').text('');
        const jobs = [];
        let firstInvalid = null;
        $('#siteFormPanes .tab-pane').each(function() {
            const $pane = $(this);
            const $form = $pane.find('.sf-form');
            $form.find('.f-error').text('');
            const name = $form.find('.f-name').val().trim();
            const url = $form.find('.f-url').val().trim();
            if (!name && !url && !editingId) return; // 空白表单跳过(仅新增模式)
            if (!name || !url) {
                $form.find('.f-error').text(T('sites.name-url-required', null, '名称和网址必填'));
                if (!firstInvalid) firstInvalid = $pane;
                return;
            }
            const children = [];
            $form.find('.f-subrows .sub-row').each(function() {
                const sn = $(this).find('.sub-name').val().trim();
                const su = $(this).find('.sub-url').val().trim();
                const st = $(this).find('.sub-row-tag').val().trim();
                if (sn || su) children.push({name: sn, url: su, tag: st});
            });
            const alternates = [];
            $form.find('.f-altrows .sub-row').each(function() {
                const an = $(this).find('.sub-name').val().trim();
                const au = $(this).find('.sub-url').val().trim();
                const at = $(this).find('.sub-row-tag').val().trim();
                if (an || au) alternates.push({name: an, url: au, tag: at});
            });
            const meta = $form.data('meta') || {};
            const pick = $form.data('iconPick') || {};
            jobs.push({
                $pane: $pane, $form: $form,
                payload: {
                    name: name, url: url,
                    category: $form.find('.f-cat').val().trim(),
                     subcat: (function() {
                         const p = $form.find('.f-subcat').val().trim();
                         const c = $form.find('.f-subcat2').val().trim();
                         return c ? (p ? p + ' / ' + c : c) : p;
                     })(),
                    description: $form.find('.f-desc').val().trim(),
                    note: $form.find('.f-note').val().trim(),
                    site_title: meta.title || String($form.data('origTitle') || ''),
                    favicon: pick.mode === 'url' ? pick.url : (meta.favicon || String($form.data('origFavicon') || '')),
                    icon_text: pick.mode === 'text' ? String(pick.text || '') : '',
                    icon_color: pick.mode === 'text' ? String(pick.color || '') : '',
                    icon_size: pick.mode === 'text' ? (parseInt(pick.size, 10) || 0) : 0,
                    children: children,
                    alternates: alternates,
                    tags: $form.find('.f-tags').val().split(/[,，]/).map(s => s.trim()).filter(Boolean),
                },
            });
        });
        if (firstInvalid) { sfShowPane(firstInvalid); $btn.prop('disabled', false); return; }
        if (!jobs.length) { $('#addFormError').text(T('sites.no-saveable', null, '没有可保存的站点')); $btn.prop('disabled', false); return; }
        if (editingId) jobs.forEach(j => { j.payload.id = editingId; });
        const apiUrl = editingId ? NAV_SITE_URLS.edit : NAV_SITE_URLS.add;
        let okCount = 0;
        const newIds = [];
        (function step(i) {
            if (i >= jobs.length) {
                if (okCount === jobs.length) {
                    // 「保存后继续添加」(2026-11-12):批量录入时不必反复开关弹窗
                    if (!editingId && $('#addSiteKeepOpen').is(':checked')) {
                        try { sfAddForm(); } catch (err) {}
                        $('#addFormError').text('');
                        $btn.prop('disabled', false);
                        showToast(T('sites.saved-n-more', { n: jobs.length }, '已保存 {n} 条,可继续添加'));
                        return;
                    }
                    try { var _wnames = jobs.map(j => j.payload.name).slice(0, 3).join('、'); sessionStorage.setItem('navPetWelcome', jobs.length > 3 ? T('sites.welcome-n', { names: _wnames, n: jobs.length }, '{names} 等 {n} 个') : _wnames); } catch (e) {}
                    // 2026-12-13:保存成功不再整页刷新。编辑:原地换掉那一张卡;
                    // 新增:把新卡插到目标分类里,原来要等一次白屏才看得到结果。
                    if (editingId) {
                        const oldCat = String($('[data-site-item]').filter(function () {
                            return String($(this).attr('data-id')) === String(editingId);
                        }).first().attr('data-cat') || '');
                        navRefreshCard(editingId, {oldCategory: oldCat});
                        bootstrap.Modal.getOrCreateInstance(document.getElementById('addSiteModal')).hide();
                        $btn.prop('disabled', false);
                        showToast(T('tidy.saved', null, '已保存'));
                        return;
                    }
                    newIds.forEach(function (id) { navRefreshCard(id, {}); });
                    bootstrap.Modal.getOrCreateInstance(document.getElementById('addSiteModal')).hide();
                    $btn.prop('disabled', false);
                    showToast(T('sites.added-n-sites', { n: jobs.length }, '已添加 {n} 个站点'));
                    return;
                }
                $btn.prop('disabled', false);
                showToast(T('sites.batch-result', { ok: okCount, fail: jobs.length - okCount }, '成功 {ok} 条,失败 {fail} 条(见各表单红字)'));
                return;
            }
            const j = jobs[i];
            $.ajax({
                url: apiUrl, type: 'POST', contentType: 'application/json', timeout: 30000,
                data: JSON.stringify(j.payload),
                beforeSend: xhr => xhr.setRequestHeader('X-CSRFToken', csrf()),
                success: function(res) {
                    okCount++;
                    if (res && res.id) newIds.push(res.id);
                    step(i + 1);
                },
                error: function(xhr) {
                    j.$form.find('.f-error').text((xhr.responseJSON && xhr.responseJSON.message) || T('nail.save-failed', null, '保存失败'));
                    sfShowPane(j.$pane);
                    step(i + 1);
                }
            });
        })(0);
    });

    // 删除站点直接删，成功 toast 带撤销（替代全站下线的原生 confirm）。
    // 撤销不再刷新页面：删除前记下卡片/分类块/位置，detach 节点，撤销时原地插回并换恢复后的新 id（批量删除复用 navCardTake/navCardPutBack）。
    function navCardTake(cardEl) {
        if (!cardEl) return null;
        const rec = {
            el: cardEl,
            oldId: String(cardEl.getAttribute('data-id') || ''),
            gridEl: cardEl.parentNode,
            prevEl: cardEl.previousElementSibling,   // 必须在 detach 之前取
        };
        // 兄弟节点也可能被别人删掉,再记一份下标当兜底
        rec.gridIndex = rec.gridEl ? Array.prototype.indexOf.call(rec.gridEl.children, cardEl) : -1;
        const $cat = $(cardEl).closest('[data-category]');
        rec.catEl = $cat.get(0) || null;
        rec.catParentEl = rec.catEl ? rec.catEl.parentNode : null;
        rec.catPrevEl = rec.catEl ? rec.catEl.previousElementSibling : null;
        rec.catIndex = rec.catParentEl ? Array.prototype.indexOf.call(rec.catParentEl.children, rec.catEl) : -1;
        $(cardEl).detach();
        // 一类被删空时连分类块一起摘掉;撤销时按位置放回,否则卡片插进游离节点里,屏幕上看不见
        if (rec.catEl && !$cat.find('[data-site-item]').length) $cat.detach();
        return rec;
    }

    function navCardPutBack(rec, newId) {
        if (!rec || !rec.el) return false;
        const catEl = rec.catEl;
        if (catEl && !document.contains(catEl)) {
            const parent = rec.catParentEl;
            if (!parent || !document.contains(parent)) return false;
            // 页面若已经重新渲染出同一个分类块（懒加载 / 切视图），别再插一份旧节点
            const catKey = catEl.getAttribute('data-category') ||
                           catEl.getAttribute('data-collapse-id') || '';
            if (catKey) {
                const fresh = Array.prototype.some.call(parent.children, function (el) {
                    return el !== catEl && (el.getAttribute('data-category') === catKey ||
                                            el.getAttribute('data-collapse-id') === catKey);
                });
                if (fresh) return false;
            }
            let ref = (rec.catPrevEl && rec.catPrevEl.parentNode === parent)
                ? rec.catPrevEl.nextSibling : null;
            if (!ref && rec.catIndex >= 0) ref = parent.children[rec.catIndex] || null;
            parent.insertBefore(catEl, ref);   // ref 为 null 时等于 append
        }
        let host = (rec.gridEl && document.contains(rec.gridEl)) ? rec.gridEl : null;
        if (!host && catEl) host = catEl.querySelector('.row, .cat-body');
        if (!host) return false;
        // 同一个网址已经在网格里（页面重建过），别再插第二张
        const url = String(rec.el.getAttribute('data-url') || '');
        if (url) {
            const dup = Array.prototype.some.call(
                host.querySelectorAll('[data-site-item]'),
                function (el) { return el !== rec.el && el.getAttribute('data-url') === url; });
            if (dup) return false;
        }
        if (rec.prevEl && rec.prevEl.parentNode === host) {
            host.insertBefore(rec.el, rec.prevEl.nextSibling);
        } else {
            // 前一个兄弟也被删了:按下标插回原来的位置,下标也失效就退到末尾
            const ref = rec.gridIndex >= 0 ? (host.children[rec.gridIndex] || null) : null;
            if (ref) host.insertBefore(rec.el, ref);
            else host.appendChild(rec.el);
        }
        if (!document.contains(rec.el)) return false;
        const nid = String(newId || '');
        if (nid && rec.oldId) {
            $(rec.el).find('[data-id]').addBack('[data-id]').each(function () {
                if (String($(this).attr('data-id')) === rec.oldId) $(this).attr('data-id', nid);
            });
            rec.oldId = nid;   // 同一张卡连着删/撤两次不会拿旧 id 去比对
        }
        return true;
    }
    window.navCardTake = navCardTake;
    window.navCardPutBack = navCardPutBack;

    // ===== 保存站点后原地重绘卡：编辑/换分类/新增成功后用 /api/nav/site-card/ 的 SSR 卡片替换节点，不刷新页面 =====
    function navNormSub(txt) {
        return String(txt || '').replace(/\s*[\/>]\s*/g, '/').trim();
    }
    function navCatByName(name) {
        const want = String(name || '');
        if (!want) return null;
        return $('.nav-cat').filter(function () {
            return String($(this).attr('data-collapse-id')) === want;
        }).get(0) || null;
    }
    // 新大类首站保存不再整页刷新：按 SSR 分类块同款结构克隆一个空块 + 目录项 + datalist 选项
    function navEnsureCategoryBlock(name, count) {
        let cat = navCatByName(name);
        if (cat) return cat;
        const tpl = document.getElementById('navCatBlockTpl');
        const groups = document.getElementById('navGroups');
        if (!tpl || !tpl.content || !groups) return null;
        cat = tpl.content.firstElementChild.cloneNode(true);
        let maxNo = 0;
        groups.querySelectorAll('.nav-cat[data-cat-no]').forEach(function (el) {
            const n = parseInt(el.getAttribute('data-cat-no'), 10) || 0;
            if (n > maxNo) maxNo = n;
        });
        const nextNo = maxNo + 1;
        cat.id = 'navCat' + nextNo;
        cat.setAttribute('data-collapse-id', name);
        cat.setAttribute('data-cat-no', String(nextNo));
        const nameEl = cat.querySelector('.nav-cat-name');
        if (nameEl) nameEl.textContent = name;
        const countEl = cat.querySelector('.nav-cat-count');
        if (countEl) countEl.textContent = String(count || 0);
        cat.querySelectorAll('[data-cat]').forEach(function (el) { el.setAttribute('data-cat', name); });
        const more = cat.querySelector('.nav-cat-more');
        if (more) more.setAttribute('data-cat-menu', name);
        // 整页原本为空时会有一句「还没有站点…」占位文案；插入首个分类块后应移除，避免空态与新分类并排出现
        if (!groups.querySelector('.nav-cat')) {
            Array.prototype.slice.call(groups.children).forEach(function (ch) {
                if (ch.classList && ch.classList.contains('text-center')) ch.remove();
            });
        }
        groups.appendChild(cat);

        const tocScroll = document.querySelector('#navToc .toc-scroll');
        if (tocScroll && !Array.prototype.some.call(tocScroll.children, function (el) {
            return el.classList && el.classList.contains('toc-item') &&
                String(el.getAttribute('data-toc-cat') || '') === name;
        })) {
            const item = document.createElement('div');
            item.className = 'toc-item';
            item.setAttribute('data-toc-cat', name);
            const row = document.createElement('div');
            row.className = 'toc-row';
            const a = document.createElement('a');
            a.href = '#' + cat.id;
            const label = document.createElement('span');
            label.className = 'text-truncate';
            label.textContent = name;
            const num = document.createElement('span');
            num.className = 'toc-num';
            num.textContent = String(count || 0);
            a.appendChild(label); a.appendChild(num);
            row.appendChild(a); item.appendChild(row); tocScroll.appendChild(item);
        }
        if (!$('#navCategoryList option').filter(function () {
            return String($(this).attr('value') || '') === name;
        }).length) {
            $('#navCategoryList').append($('<option>').val(name).text(name));
        }
        return cat;
    }
    function navRowForSub(catEl, subcat) {
        const body = catEl.querySelector('.cat-body');
        if (!body) return null;
        const want = navNormSub(subcat);
        if (!want) {
            // 无小分类:优先复用分类体里的「直属 row」(未分类块 / 三级模式的未分类块)
            const direct = Array.prototype.filter.call(body.children, function (ch) {
                return ch.classList && ch.classList.contains('row') && ch.classList.contains('g-2');
            })[0];
            if (direct) return direct;
            const made = document.createElement('div');
            made.className = 'row g-2';
            body.appendChild(made);
            return made;
        }
        const catKey = String(catEl.getAttribute('data-collapse-id') || '');
        let hit = null;
        body.querySelectorAll('[data-collapse-id]').forEach(function (el) {
            if (hit) return;
            const key = String(el.getAttribute('data-collapse-id') || '');
            if (key.indexOf(catKey + '/') !== 0) return;
            if (navNormSub(key.slice(catKey.length + 1)) === want) hit = el;
        });
        if (!hit) return null;
        const inner = hit.querySelector(':scope > .cat-body') || hit.querySelector('.cat-body');
        if (!inner) return null;
        if (inner.classList.contains('row')) return inner;
        // 三级模式的父级块里,直属卡放在第一个直属 row 里;没有就自己建一个
        const row = Array.prototype.filter.call(inner.children, function (ch) {
            return ch.classList && ch.classList.contains('row');
        })[0];
        if (row) return row;
        const made = document.createElement('div');
        made.className = 'row g-2';
        inner.appendChild(made);
        return made;
    }
    function navSetCatCount(catName, count) {
        if (count == null) return;
        const catEl = navCatByName(catName);
        if (catEl) {
            const $num = $(catEl).children('.nav-cat-title').find('span.text-muted').first();
            if ($num.length) $num.text(String(count));
        }
        $('.toc-item').each(function () {
            const $it = $(this);
            if (String($it.attr('data-toc-cat') || '') !== String(catName || '')) return;
            $it.find('> .toc-row > a > .toc-num').first().text(String(count));
        });
    }
    // 隐藏/恢复单张卡时只改显示计数,不重新请求整组:分类标题与左侧目录同步增减
    function navBumpCatCount(catName, delta) {
        const want = String(catName || '');
        if (!want || !delta) return;
        const bump = function ($el) {
            if (!$el.length) return;
            const cur = parseInt($el.text(), 10);
            $el.text(String(Math.max(0, (isNaN(cur) ? 0 : cur) + delta)));
        };
        const catEl = navCatByName(want);
        if (catEl) bump($(catEl).children('.nav-cat-title').find('span.text-muted').first());
        $('.toc-item').each(function () {
            const $it = $(this);
            if (String($it.attr('data-toc-cat') || '') !== want) return;
            bump($it.find('> .toc-row > a > .toc-num').first());
        });
    }
    window.navBumpCatCount = navBumpCatCount;
    function navRefreshCard(id, opts) {
        const o = opts || {};
        if (!NAV_SITE_URLS.card) return null;
        return $.ajax({
            url: NAV_SITE_URLS.card, type: 'POST', contentType: 'application/json', timeout: 20000,
            data: JSON.stringify({id: id, old_category: String(o.oldCategory || '')}),
            beforeSend: xhr => xhr.setRequestHeader('X-CSRFToken', csrf()),
        }).done(function (res) {
            if (!res || res.status !== 'ok' || !res.html) return;
            const $old = $('[data-site-item]').filter(function () {
                return String($(this).attr('data-id')) === String(res.id);
            });
            const node = $($.parseHTML(res.html)).filter('[data-site-item]').get(0);
            if (!node) return;
            let catEl = navCatByName(res.category);
            // 新大类第一站：目标分类块还没在 DOM 里时，克隆同款空块后插入，不再退回整页刷新
            if (!catEl && res.category) catEl = navEnsureCategoryBlock(res.category, 0);
            let placed = false;
            const movedCat = $old.length &&
                String($old.first().attr('data-cat') || '') !== String(res.category || '');
            if ($old.length && !movedCat) {
                $old.first().replaceWith(node);
                placed = true;
            } else if (catEl) {
                // 换分类(或新增):落到目标分类对应的小分组末尾
                const row = navRowForSub(catEl, res.subcat);
                if (row) { row.appendChild(node); placed = true; }
            }
            if (placed && catEl) $(catEl).find('.nav-cat-empty').remove();
            if (placed && $old.length && movedCat) $old.remove();
            window.navApplyOpenMode && window.navApplyOpenMode(node);
            if (!placed) {
                // 目标分类此刻不在页面上(隐藏 / 懒加载还没展开):退回刷新,别把卡片插丢
                if (!o.noReloadFallback) location.reload();
                return;
            }
            const counts = res.counts || {};
            Object.keys(counts).forEach(function (k) { navSetCatCount(k, counts[k]); });
            try { window.syncStarButtons && window.syncStarButtons(); } catch (e) { console.warn('[nav-sites] 星标状态同步失败', e); }
            try { window.navSyncTocQuick && window.navSyncTocQuick(); } catch (e) { console.warn('[nav-sites] 目录快捷入口同步失败', e); }
            // 换进来的新卡没有筛选状态:搜索/标签过滤开着时,重跑一遍过滤再定显隐
            try { window.navApplyFilter && window.navApplyFilter(); } catch (e) { console.warn('[nav-sites] 过滤状态同步失败', e); }
            // 多选态下新卡缺复选框,交给批量模块补挂
            try { window.navBulk && window.navBulk.refresh && window.navBulk.refresh(); } catch (e) { console.warn('[nav-sites] 多选复选框补挂失败', e); }
        }).fail(function () {
            // 重绘失败不该拦着用户:数据已经存好了,退回刷新至少能看到结果
            if (o.reloadOnFail) location.reload();
        });
    }
    window.navRefreshCard = navRefreshCard;   // card-menu.js 的单卡换分类也复用它

    // ===== 分类改名：原地替换标识/标题/目录项/设置列表，不整页刷新 =====
    function navTocRelabel() {
        // 目录项正文按指向的块标题回填:改名后二级/三级目录不用逐处拼字符串
        $('#navToc a.toc-sub, #navToc a.toc-sub3').each(function () {
            const href = String($(this).attr('href') || '');
            if (href.charAt(0) !== '#') return;
            const target = document.getElementById(href.slice(1));
            if (!target) return;
            const nameEl = target.querySelector('.nav-sub-name');
            if (nameEl) $(this).children('span.text-truncate').text(nameEl.textContent.trim());
        });
    }
    function navPatchCatSettings(oldName, newName) {
        $('#catOrderList li').each(function () {
            const $li = $(this);
            if (String($li.attr('data-cat') || '') !== oldName) return;
            $li.attr('data-cat', newName);
            $li.find('.text-truncate').first().text(newName);
            $li.find('.cat-rename').attr('aria-label', T('order.rename-aria', { name: newName }, '重命名分类 {name}'));
            $li.find('.cat-toggle').attr('aria-label', T('order.toggle-aria', { name: newName }, '显示或隐藏 {name}'));
        });
        $('#navCategoryList option').each(function () {
            if (String($(this).attr('value') || '') !== oldName) return;
            $(this).attr('value', newName).text(newName);
        });
        $('.f-cat').each(function () {
            if (String($(this).val() || '') === oldName) $(this).val(newName);
        });
        $('#navCatMenuGlobal [data-cat]').each(function () {
            if (String($(this).attr('data-cat') || '') === oldName) $(this).attr('data-cat', newName);
        });
    }
    function navApplyCategoryRename(oldName, newName) {
        if (Object.prototype.hasOwnProperty.call(catSubs, oldName)) {
            catSubs[newName] = catSubs[oldName];
            delete catSubs[oldName];
        }
        navPatchCatSettings(oldName, newName);
        // 目录:项标识 + 标题
        $('.toc-item').each(function () {
            const $it = $(this);
            if (String($it.attr('data-toc-cat') || '') !== oldName) return;
            $it.attr('data-toc-cat', newName);
            $it.find('a[href^="#navCat"]').first().find('span.text-truncate').text(newName);
        });
        const catEl = navCatByName(oldName);
        if (!catEl) return;   // 隐藏分类:页面上没有块,设置列表改完就够
        $(catEl).attr('data-collapse-id', newName);
        if (catEl.hasAttribute('data-lazy-cat')) catEl.setAttribute('data-lazy-cat', newName);
        const nameEl = catEl.querySelector(':scope > .nav-cat-title .nav-cat-name');
        if (nameEl) nameEl.textContent = newName;
        // 所有仍写着旧分类名的 data-cat(改名按钮、新建按钮、子分类按钮…)
        catEl.querySelectorAll('[data-cat]').forEach(function (el) {
            if (String(el.getAttribute('data-cat') || '') === oldName) el.setAttribute('data-cat', newName);
        });
        const more = catEl.querySelector(':scope > .nav-cat-title .nav-cat-more');
        if (more) more.setAttribute('data-cat-menu', newName);
        // 子块路径(`旧类/子` → `新类/子`)与提交排序用的 data-sub-key
        catEl.querySelectorAll('[data-collapse-id], [data-sub-key]').forEach(function (el) {
            ['data-collapse-id', 'data-sub-key'].forEach(function (attr) {
                const v = String(el.getAttribute(attr) || '');
                if (v.indexOf(oldName + '/') !== 0) return;
                el.setAttribute(attr, newName + v.slice(oldName.length));
            });
        });
        // 卡片:data-cat / 搜索串 / 编辑按钮上的分类
        catEl.querySelectorAll('[data-site-item]').forEach(function (card) {
            card.setAttribute('data-cat', newName);
            const ds = String(card.getAttribute('data-search') || '');
            if (ds) card.setAttribute('data-search', ds.split(oldName).join(newName));
            const edit = card.querySelector('.site-edit');
            if (edit) edit.setAttribute('data-category', newName);
        });
        navTocRelabel();
        try { window.navSyncTocQuick && window.navSyncTocQuick(); } catch (e) {}
    }

    function navApplySubcatRename(cat, level, parent, leaf, next) {
        const catEl = navCatByName(cat);
        const sep = ' / ';
        const same = function (a, b) { return navNormSub(a) === navNormSub(b); };
        function newSubOf(subcat) {
            const raw = String(subcat || '');
            // 与后端一致:只有两侧带空格的「 / 」「 > 」才算分层,别把「TCP/IP」拆开
            const parts = raw.split(/\s+[\/>]\s+/).filter(Boolean);
            if (level === 2) {
                if (!parts.length || !same(parts[0], parent)) return raw;
                parts[0] = next;
                return parts.join(sep);
            }
            if (parts.length < 2 || !same(parts[0], parent) || !same(parts[1], leaf)) return raw;
            parts[1] = next;
            return parts.join(sep);
        }
        // 卡片上存的是「二级 / 三级」全路径,跟着换
        const cards = catEl ? catEl.querySelectorAll('[data-site-item]') : [];
        Array.prototype.forEach.call(cards, function (card) {
            const oldSub = String(card.getAttribute('data-subcat') || '');
            const nextSub = newSubOf(oldSub);
            if (nextSub === oldSub) return;
            card.setAttribute('data-subcat', nextSub);
            const ds = String(card.getAttribute('data-search') || '');
            if (ds) card.setAttribute('data-search', ds.split(oldSub).join(nextSub));
            const edit = card.querySelector('.site-edit');
            if (edit) edit.setAttribute('data-subcat', nextSub);
        });
        if (!catEl) return;
        // 块标识、标题、按钮参数
        const blocks = catEl.querySelectorAll('.nav-sub, .nav-sub2');
        Array.prototype.forEach.call(blocks, function (blk) {
            const path = String(blk.getAttribute('data-collapse-id') || '');
            if (path.indexOf(cat + '/') !== 0) return;
            const rest = path.slice(cat.length + 1);
            const nextRest = newSubOf(rest);
            if (nextRest === rest) return;
            const nextPath = cat + '/' + nextRest;
            blk.setAttribute('data-collapse-id', nextPath);
            const depth = rest.split(/\s+[\/>]\s+/).filter(Boolean).length;
            if ((level === 2 && depth === 1) || (level === 3 && depth === 2)) {
                const nameEl = blk.querySelector('.nav-sub-name');
                if (nameEl) nameEl.textContent = next;
            }
            blk.querySelectorAll('[data-sub-act="rename"]').forEach(function (btn) {
                btn.setAttribute('data-sub-key', nextPath);
                if (level === 2) btn.setAttribute('data-sub-parent', next);
                else btn.setAttribute('data-sub-leaf', next);
            });
        });
        // 二级改名会波及所有子块的 data-sub-parent
        if (level === 2) {
            catEl.querySelectorAll('[data-sub-parent]').forEach(function (el) {
                if (same(el.getAttribute('data-sub-parent') || '', parent)) {
                    el.setAttribute('data-sub-parent', next);
                }
            });
        }
        navTocRelabel();
    }
    // 表单联想缓存跟着改名/新建/删除同步，避免继续提示旧名称
    function navSyncCatSubs(cat, level, parent, leaf, next, mode) {
        const list = Array.isArray(catSubs[cat]) ? catSubs[cat].slice() : [];
        let out = [];
        if (mode === 'rename') {
            list.forEach(function (raw) {
                const parts = sfSplitSubcat(raw);
                if (level === 2 && parts[0] === parent) {
                    out.push(parts[1] ? (next + ' / ' + parts[1]) : next);
                } else if (level === 3 && parts[0] === parent && parts[1] === leaf) {
                    out.push(parent + ' / ' + next);
                } else {
                    out.push(raw);
                }
            });
        } else if (mode === 'delete') {
            list.forEach(function (raw) {
                const parts = sfSplitSubcat(raw);
                if (level === 2 && parts[0] === parent) return;
                if (level === 3 && parts[0] === parent && parts[1] === leaf) return;
                out.push(raw);
            });
        } else {
            out = list.slice();
            const full = level === 3
                ? (parent + ' / ' + next)
                : (level === 2 ? next : parent);
            if (full) out.push(full);
        }
        catSubs[cat] = Array.from(new Set(out.filter(Boolean)));
        $('.sf-form').each(function () { sfRefreshSubcats($(this)); });
    }

    $('.nav-hub').on('click', '.site-del', function(e) {
        e.preventDefault();
        e.stopPropagation();
        const $card = $(this).closest('[data-site-item]');
        const cardEl = $card.get(0) || null;
        const delName = String($(this).data('name') || '');

        $.ajax({
            url: NAV_SITE_URLS.delete, type: 'POST', contentType: 'application/json', timeout: 15000,
            data: JSON.stringify({id: $(this).data('id')}),
            beforeSend: xhr => xhr.setRequestHeader('X-CSRFToken', csrf()),
            success: function(resp) {
                // 删除确认成功后才摘卡:请求失败时卡片必须原样留在页面上
                const row = resp && resp.site;
                const rec = navCardTake(cardEl);
                if (!row) { showToast(T('sites.deleted', null, '已删除')); return; }
                showToast(T('hs.deleted', { name: delName }, '已删除「{name}」'),
                    {label: T('tidy.undo', null, '撤销'), ms: 8000, fn: function() {
                    $.ajax({
                        url: NAV_SITE_URLS.restore, type: 'POST', contentType: 'application/json', timeout: 15000,
                        data: JSON.stringify({site: row}),
                        beforeSend: xhr => xhr.setRequestHeader('X-CSRFToken', csrf()),
                        success: function(r) {
                            // 只有整理模式/切视图把节点换掉(原容器已不在文档里)才整页刷新
                            if (!navCardPutBack(rec, r && r.id)) { location.reload(); return; }
                            showToast(T('hs.restored-name', { name: delName }, '已恢复「{name}」'));
                            if (window.navPetState) navPetState('happy');
                            if (window.navPetSay) navPetSay(T('sites.welcome-back', { name: delName }, '「{name}」回来了,欢迎~'), 2400);
                        },
                        error: function(xhr) { showToast((xhr.responseJSON && xhr.responseJSON.message) || T('tip.restore-failed', null, '恢复失败')); }
                    });
                }});
                if (window.navPetState) {   // 任务联动:送别搬走的站点
                    navPetState('fail');
                    navPetSay(T('sites.moved-bye', { name: delName }, '「{name}」搬走了,我送送它~'), 2600);
                }
            },
            error: () => showToast(T('hs.delete-failed', null, '删除失败'))
        });
    });

    // 编辑工具:只改名称/分类/简介(文件与托管地址不动,工具自己的本机数据保留)
    let toolEditId = null;
    $('.nav-hub').on('click', '.tool-edit', function(e) {
        e.preventDefault();
        e.stopPropagation();
        const $b = $(this);
        toolEditId = $b.data('id');
        $('#toolEditName').val(String($b.data('name') || ''));
        $('#toolEditCategory').val(String($b.data('category') || ''));
        $('#toolEditDesc').val(String($b.data('desc') || ''));
        $('#toolEditError').text('');
        bootstrap.Modal.getOrCreateInstance(document.getElementById('toolEditModal')).show();
    });
    $('#toolEditSubmit').on('click', function() {
        if (!toolEditId) return;
        $('#toolEditError').text('');
        const $btn = $(this).prop('disabled', true);
        $.ajax({
            url: NAV_SITE_URLS.toolEdit, type: 'POST', contentType: 'application/json', timeout: 20000,
            data: JSON.stringify({id: toolEditId, name: $('#toolEditName').val().trim(),
                                  category: $('#toolEditCategory').val().trim(),
                                  description: $('#toolEditDesc').val().trim()}),
            beforeSend: xhr => xhr.setRequestHeader('X-CSRFToken', csrf()),
            success: function() {
                // 2026-12-13:工具只是本机文件的一项元数据,改完就地刷新那张卡
                const name = $('#toolEditName').val().trim();
                const cat = $('#toolEditCategory').val().trim();
                const desc = $('#toolEditDesc').val().trim();
                const card = Array.prototype.filter.call(
                    document.querySelectorAll('#toolsGrid [data-site-item]'),
                    function (el) {
                        const edit = el.querySelector('.tool-edit');
                        return edit && String(edit.getAttribute('data-id')) === String(toolEditId);
                    })[0];
                if (card) {
                    const $name = $(card.querySelector('.site-name'));
                    $name.contents().filter(function () {
                        return this.nodeType === 3 && this.textContent.trim();
                    }).first().replaceWith(' ' + name + ' ');
                    const $badge = $name.children('.badge').first();
                    if (!card.querySelector('.site-desc') && desc) {
                        const $d = $('<div class="site-desc"></div>').text(desc);
                        $(card.querySelector('.tool-meta')).before($d);
                    } else if (card.querySelector('.site-desc')) {
                        $(card.querySelector('.site-desc')).text(desc).toggle(!!desc);
                    }
                    const $meta = $(card.querySelector('.tool-meta'));
                    if ($meta.length && cat) {
                        $meta.text(String($meta.text()).replace(/^[^·]*/, cat + ' '));
                    }
                    $(card).attr('data-search', [name, desc, cat].join(' '));
                    const editBtn = card.querySelector('.tool-edit');
                    if (editBtn) {
                        editBtn.setAttribute('data-name', name);
                        editBtn.setAttribute('data-category', cat);
                        editBtn.setAttribute('data-desc', desc);
                    }
                }
                bootstrap.Modal.getOrCreateInstance(document.getElementById('toolEditModal')).hide();
                $btn.prop('disabled', false);
                showToast(T('tidy.saved', null, '已保存'));
            },
            error: function(xhr) {
                $btn.prop('disabled', false);
                $('#toolEditError').text((xhr.responseJSON && xhr.responseJSON.message) || T('nail.save-failed', null, '保存失败'));
            }
        });
    });

    // C:选完文件立即把 <title>/meta description 回填到名称/简介(只填空字段,你填过的不动)
    $('#toolFile').on('change', function() {
        const file = this.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = function() {
            const doc = new DOMParser().parseFromString(String(reader.result || ''), 'text/html');
            const title = ((doc.querySelector('title') || {}).textContent || '').trim().slice(0, 100);
            const desc = ((doc.querySelector('meta[name="description"]') || {}).getAttribute('content') || '').trim().slice(0, 200);
            let filled = [];
            if (!$('#toolName').val() && title) { $('#toolName').val(title); filled.push(T('form.name', null, '名称')); }
            if (!$('#toolDesc').val() && desc) { $('#toolDesc').val(desc); filled.push(T('menu.description', null, '简介')); }
            if (filled.length) showToast(T('sites.filled-from-file', { fields: filled.join('/') }, '已从文件回填{fields},可再改'));
        };
        reader.readAsText(file);
    });

    // 工具区空态「+ 上传本机 HTML 小工具」:主人端点开 #addToolModal(访客态由页面内联脚本直接走本机上传)
    (function initOwnerToolsEmptyUpload() {
        const empty = document.getElementById('toolsEmpty');
        if (!empty || window.NAV_GUEST_MODE) return;
        empty.addEventListener('click', function(e) {
            if (e.target && e.target.closest && e.target.closest('.nav-help')) return;
            const modalEl = document.getElementById('addToolModal');
            if (!modalEl || !window.bootstrap) return;
            $('#toolFormError').text('');
            bootstrap.Modal.getOrCreateInstance(modalEl).show();
        });
    })();
    // 上传 HTML 工具
    $('#addToolSubmit').on('click', function() {
        const fileInput = $('#toolFile')[0];
        $('#toolFormError').text('');
        if (!fileInput.files.length) { $('#toolFormError').text(T('sites.pick-html-file', null, '请选择 .html / .htm 文件')); return; }
        const file = fileInput.files[0];
        if (!/\.html?$/i.test(file.name)) { $('#toolFormError').text(T('sites.html-only', null, '只支持 .html / .htm 单文件工具')); return; }
        if (file.size > 2 * 1024 * 1024) { $('#toolFormError').text(T('sites.file-too-big', null, '文件超过 2MB 上限')); return; }
        const fd = new FormData();
        fd.append('tool_file', file);
        fd.append('name', $('#toolName').val().trim());
        fd.append('category', $('#toolCategory').val().trim());
        fd.append('description', $('#toolDesc').val().trim());
        const $btn = $(this).prop('disabled', true);
        $.ajax({
            url: NAV_SITE_URLS.toolUpload, type: 'POST', data: fd, timeout: 90000,
            processData: false, contentType: false,
            beforeSend: xhr => xhr.setRequestHeader('X-CSRFToken', csrf()),
            success: function() { location.reload(); },
            error: function(xhr) {
                $btn.prop('disabled', false);
                $('#toolFormError').text((xhr.responseJSON && xhr.responseJSON.message) || T('sites.upload-failed', null, '上传失败'));
            }
        });
    });

    // 删除工具:文件会从库里一起移除,而且没有恢复通道(站点删除才有 nav_restore),
    // 所以这道确认必须留着——只是换成页内的 navConfirm,不再是锁整页的原生框。
    $('.nav-hub').on('click', '.tool-del', function(e) {
        e.preventDefault();
        e.stopPropagation();
        const $btn = $(this);
        navConfirm({
            title: T('sites.confirm-delete-tool', { name: String($btn.data('name') || '') }, '删除工具「{name}」？'),
            body: T('sites.delete-tool-body', null, '文件会从库里一起移除，删掉不能恢复。'),
            danger: true,
            confirmLabel: T('card.delete', null, '删除'),
            onOk: function() {
                const $card = $btn.closest('[data-site-item]');
                $.ajax({
                    url: NAV_SITE_URLS.toolDelete, type: 'POST', contentType: 'application/json', timeout: 15000,
                    data: JSON.stringify({id: $btn.data('id')}),
                    beforeSend: xhr => xhr.setRequestHeader('X-CSRFToken', csrf()),
                    success: function() {
                        $card.remove();
                        if (!$('#toolsGrid [data-site-item]').length) {
                            $('#toolsGrid').html('<div class="col-12 text-muted small">' + T('sites.no-tools', null, '还没有工具，点右上角"上传 HTML 工具"。') + '</div>');
                        }
                        showToast(T('sites.tool-deleted', null, '工具已删除'));
                    },
                    error: () => showToast(T('hs.delete-failed', null, '删除失败'))
                });
            }
        });
    });

    // 链接测活数据(2026-12-11):懒拉 /api/nav/link-index/；先挂空对象保持 window.siteMap 引用稳定，拉回后原地填充。
    const catUrls = window.catUrls = window.catUrls || {};
    const catChildUrls = window.catChildUrls = window.catChildUrls || {};
    const siteMap = window.siteMap = window.siteMap || {};
    let navLinkIndexPromise = null;
    window.navEnsureLinkIndex = function () {
        if (navLinkIndexPromise) return navLinkIndexPromise;
        const url = (typeof NAV_SITE_URLS !== 'undefined' && NAV_SITE_URLS) ? NAV_SITE_URLS.linkIndex : '';
        if (!url) return Promise.reject(new Error('未配置 linkIndex'));
        const ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
        const timer = ctrl ? setTimeout(function () { try { ctrl.abort(); } catch (e) {} }, 15000) : 0;
        navLinkIndexPromise = fetch(url, {credentials: 'same-origin', headers: {'Accept': 'application/json'},
                                          signal: ctrl ? ctrl.signal : undefined})
            .then(function (r) {
                if (!r.ok) throw new Error('HTTP ' + r.status);
                return r.json();
            })
            .then(function (d) {
                function fill(target, src) {
                    Object.keys(target).forEach(function (k) { delete target[k]; });
                    Object.assign(target, src || {});
                }
                fill(catUrls, d.catUrls);
                fill(catChildUrls, d.catChildUrls);
                fill(siteMap, d.siteMap);
                return d;
            })
            .catch(function (err) { navLinkIndexPromise = null; throw err; })
            .finally(function () { if (timer) clearTimeout(timer); });
        return navLinkIndexPromise;
    };

    // 齿轮快捷下拉明暗三档：自动(跟随系统) / 浅色 / 深色；旧 manual 在 base.html 首帧前迁移为 light。
    const NAV_CM_KEY = 'navColorMode';
    function navCmGet() {
        const v = window.navStorageGet(NAV_CM_KEY);
        return (v === 'light' || v === 'dark') ? v : 'auto';
    }
    window.navPaintColorMode = function navPaintColorMode() {
        const mode = navCmGet();
        $('#navColorModeGroup [data-nav-color-mode]').each(function() {
            const on = this.getAttribute('data-nav-color-mode') === mode;
            $(this).toggleClass('btn-secondary', on).toggleClass('btn-outline-secondary', !on)
                   .attr('aria-pressed', on ? 'true' : 'false');
        });
    };
    $('#navColorModeGroup').on('click', '[data-nav-color-mode]', function() {
        if (this.disabled) return;
        const mode = this.getAttribute('data-nav-color-mode');
        if (!mode) return;
        try { localStorage.setItem(NAV_CM_KEY, mode); } catch (e) {}
        navSyncPref(NAV_CM_KEY);
        if (window.navSetColorMode) window.navSetColorMode(mode);   // 真正切 data-bs-theme 在 base.html 的早期脚本里
        if (typeof applyNavAccent === 'function') applyNavAccent(window.navStorageGet('navAccent') || '');   // 主题色是明暗双档,切完要重算
        window.navPaintColorMode();
    });
    window.navPaintColorMode();

    // 全部设置面板形态：抽屉(默认)/居中弹窗，存本机，共用同一 offcanvas 实例，只切 #navSettingsMenu 的 nav-set-center。
    (function initSetForm() {
        const key = 'navSetForm';
        function paint(v) {
            $('#navSettingsMenu').toggleClass('nav-set-center', v === 'center');
            $('#navSetFormGroup .btn').each(function() {
                const on = String($(this).data('set-form')) === v;
                $(this).toggleClass('btn-secondary', on).toggleClass('btn-outline-secondary', !on);
            });
        }
        const val = window.navStorageGet(key) === 'center' ? 'center' : 'drawer';
        paint(val);
        $('#navSetFormGroup').on('click', '.btn', function() {
            const v = String($(this).data('set-form')) === 'center' ? 'center' : 'drawer';
            try { localStorage.setItem(key, v); } catch (e) {}
            paint(v);
        });
    })();

    // 快捷下拉底部「全部设置 →」:先收起下拉,再打开右侧抽屉(抽屉里是原来的完整设置面板,含内置站点维护)
    $('#navOpenAllSettings').on('click', function() {
        // 先经 Dropdown.hide 正常收起(派发事件/清 portal/还 aria),再开右侧抽屉
        const toggle = document.getElementById('navSettingsToggle');
        if (window.bootstrap && bootstrap.Dropdown && toggle) {
            bootstrap.Dropdown.getOrCreateInstance(toggle).hide();
        } else {
            $('#navQuickSettingsMenu').removeClass('show');
            $('#navSettingsToggle').attr('aria-expanded', 'false');
        }
        bootstrap.Offcanvas.getOrCreateInstance(document.getElementById('navSettingsMenu')).show();
    });

    initNavDescLines();
    initTocWidth();
    // 拆分后的 nav-sites-search.js / nav-sites-nav.js 共享入口（均在其 ready 回调里读取）
    window.NavSitesBridge = Object.assign(window.NavSitesBridge || {}, {
        resizeHooks: navResizeHooks,
        catNavRefreshHooks: navCatNavRefreshHooks,
        navSyncTocQuick: navSyncTocQuick,
        tocCloseDrawer: tocCloseDrawer,
        navHistorySave: navHistorySave
    });

});
