/* 导航站点页主脚本（自 nav_sites.html 抽出；URL 改从 #navSiteUrls 等配置块读取）。
   ⚠️ 不包 IIFE：页内多处 onclick 等直接按全局函数名调用。 */
const NAV_SITE_URLS = JSON.parse(document.getElementById('navSiteUrls').textContent);
// 整页空态时,服务端把「有站点但被隐藏的分类」名单放在这里;其它情况是空数组。
const NAV_HIDDEN_CATS = (() => {
    const el = document.getElementById('navHiddenCats');
    if (!el) return [];
    try { return JSON.parse(el.textContent) || []; } catch (e) { return []; }
})();


$(function() {
    function csrf() { return document.cookie.split('; ').find(row => row.startsWith('csrftoken='))?.split('=')[1]; }
    window.navCsrf = csrf;                     // 桌宠等拆分模块经 window 取用(pet.js 边界约定)
    let toastTimer = null;
    // showToast(msg) 纯文字;showToast(msg, {label, fn, ms}) 右侧多一个动作按钮(如删除后的"撤销")。
    // 按钮用 DOM 构建,不拼 innerHTML——文字可能是用户自己起的站点名。
    function showToast(msg, action) {
        clearTimeout(toastTimer);
        const $t = $('#navToast').stop(true, true).empty();
        $('<span>').text(msg).appendTo($t);
        if (action && action.label) {
            $('<button type="button" class="nav-toast-act ms-2"></button>').text(action.label)
                .on('click', function() { clearTimeout(toastTimer); $t.fadeOut(150); action.fn(); })
                .appendTo($t);
        }
        $t.fadeIn(120);
        toastTimer = setTimeout(() => $t.fadeOut(250), (action && action.ms) || 2200);
    }
    window.navToast = showToast;

    // 页内确认层：替代浏览器原生弹窗，仅用于不可恢复操作；navConfirm({title, body, confirmLabel, cancelLabel, danger, onOk}) → Promise<boolean>。
    // 纯原生 DOM + textContent；默认焦点在「取消」，Esc/点遮罩取消，关闭后焦点归还触发元素。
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
            title.textContent = opts.title || '确定要继续？';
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
            cancel.textContent = opts.cancelLabel || '取消';
            const go = document.createElement('button');
            go.type = 'button';
            go.className = 'nav-confirm-go' + (opts.danger ? ' nav-confirm-danger' : '');
            go.textContent = opts.confirmLabel || '确定';
            row.appendChild(cancel);
            row.appendChild(go);
            card.appendChild(row);
            back.appendChild(card);

            const previous = document.activeElement;
            let settled = false;
            function finish(answer) {
                if (settled) return;                 // Esc / 遮罩 / 按钮只认第一次
                settled = true;
                document.removeEventListener('keydown', onKey, true);
                back.remove();
                if (previous && typeof previous.focus === 'function') previous.focus();
                resolve(answer);
                if (answer && typeof opts.onOk === 'function') opts.onOk();
            }
            function onKey(event) {
                if (event.key !== 'Escape') return;
                event.preventDefault();
                event.stopPropagation();   // 层在最上面,Esc 只归它管:别让背后的抽屉/键盘流跟着动
                finish(false);
            }
            cancel.addEventListener('click', function () { finish(false); });
            go.addEventListener('click', function () { finish(true); });
            back.addEventListener('click', function (event) { if (event.target === back) finish(false); });
            document.addEventListener('keydown', onKey, true);

            document.body.appendChild(back);
            requestAnimationFrame(function () { back.classList.add('show'); });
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
            title.textContent = opts.title || '输入新名称';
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
            cancel.textContent = opts.cancelLabel || '取消';
            const go = document.createElement('button');
            go.type = 'button';
            go.className = 'nav-confirm-go';
            go.textContent = opts.confirmLabel || '确定';
            row.appendChild(cancel);
            row.appendChild(go);
            card.appendChild(row);
            back.appendChild(card);

            const previous = document.activeElement;
            let settled = false;
            function finish(answer) {
                if (settled) return;
                settled = true;
                document.removeEventListener('keydown', onKey, true);
                back.remove();
                if (previous && typeof previous.focus === 'function') previous.focus();
                resolve(answer);
            }
            function onKey(event) {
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
            document.addEventListener('keydown', onKey, true);

            document.body.appendChild(back);
            requestAnimationFrame(function () { back.classList.add('show'); });
            input.focus();
            input.select();
        });
    }
    window.navPrompt = navPrompt;

    // 界面模式：浏览/专注只是本机键的预设组合，逐项微调保留并显示「自定义」；两入口共用 navPrefSet。
    // 已撤销「编辑」模式，只有「常显卡片操作按钮」偏好 navShowActions。
    const NAV_UI_MODES = {
        browse: {clock: 1, toc: 1, search: 1, recent: 1, tools: 1, url: 0, cardactions: 1, actions: 0},
        zen:    {clock: 0, toc: 0, search: 0, recent: 0, tools: 0, url: 0, cardactions: 1, actions: 0},
    };
    // 旧偏好一次性迁移:navShowEdit / navShowDelete 任一为 1 → 合并成 navShowActions=1,旧键清掉
    (function migrateActionsPref() {
        if (localStorage.getItem('navShowActions') !== null) return;
        const legacyOn = localStorage.getItem('navShowEdit') === '1'
            || localStorage.getItem('navShowDelete') === '1';
        if (legacyOn) localStorage.setItem('navShowActions', '1');
        localStorage.removeItem('navShowEdit');
        localStorage.removeItem('navShowDelete');
    })();
    const NAV_UI_PREFS = [
        {k: 'clock', key: 'navShowClock', def: true, input: '#setShowClock',
         apply: on => { $('#navClockLine').toggleClass('d-none', !on); $('#navClockExtra').toggleClass('d-none', !on); $('#navGreetHi').toggleClass('d-none', !on); if (window.navTickClock) navTickClock(); }},
        {k: 'toc', key: 'navShowToc', def: true, input: '#setShowToc',
         apply: on => applyShowToc(on)},
        {k: 'search', key: 'navShowSearch', def: true, input: '#setShowSearch',
         apply: on => $('#navWebSearch').toggle(on)},
        {k: 'recent', key: 'navShowRecent', def: true, input: '#setShowRecent',
         apply: () => window.renderNavRecent && window.renderNavRecent()},   // stars-filter.js(第五刀拆出)
        {k: 'tools', key: 'navShowTools', def: true, input: '#setShowTools',
         apply: on => $('.nav-hub').toggleClass('show-tools', on)},          // 整块 + 目录入口一起隐藏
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
    function navSafeGet(key) { try { return localStorage.getItem(key); } catch (e) { return null; } }
    function navSafeSet(key, v) { try { localStorage.setItem(key, String(v)); return true; } catch (e) { return false; } }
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
        $('#navUiModeNow').text(now === 'custom' ? '当前:自定义(逐项微调过)' : '');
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
        if (text) text.textContent = isFocus ? '退出专注' : '专注';
        const label = isFocus ? '退出专注模式' : '进入专注模式';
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
    let lastTab = localStorage.getItem(setTabKey);
    let lastBtn = lastTab && document.getElementById('tabBtn-' + lastTab);
    if (!SET_TABS.includes(lastTab) || !lastBtn || getComputedStyle(lastBtn).display === 'none') {
        lastTab = 'view';
    }
    bootstrap.Tab.getOrCreateInstance(document.getElementById('tabBtn-' + lastTab)).show();
    $('#navSettingsMenu').on('shown.bs.tab', 'button[data-bs-toggle="tab"]', function(e) {
        localStorage.setItem(setTabKey, e.target.id.replace('tabBtn-', ''));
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
        localStorage.setItem(showTocKey, on ? '1' : '0');
        $('#setShowToc, #navQuickShowToc').prop('checked', !!on);
        navSyncTocChildren(on);
    }
    const tocOn = localStorage.getItem(showTocKey) !== '0';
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
             .attr('title', !drawer ? '把目录收成抽屉' : (open ? '收起目录抽屉' : '展开目录抽屉'))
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
            main.style.marginLeft = '0px';
            base = main.getBoundingClientRect().left;
            main.style.marginLeft = prev;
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
        localStorage.setItem(tocModeKey, drawer ? 'drawer' : 'dock');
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
    tocApplyMode(localStorage.getItem(tocModeKey) === 'drawer' ? 'drawer' : 'dock', false);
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
        if (e.key === 'Escape' && $('.nav-hub').hasClass('toc-open')) tocCloseDrawer();
    });
    // 抽屉里点分类后仅窄屏自动收起；桌面是推开式，收起会打断连续浏览。
    $('#navToc').on('click', '.toc-scroll a', function() {
        if (!$('.nav-hub').hasClass('toc-open')) return;
        if (window.innerWidth >= 992) return;
        setTimeout(tocCloseDrawer, 120);
    });

    // 目录:大类下的二级分类列表可单独折叠(状态独立于页面折叠,存本机)
    const tocCollapsedKey = 'navTocCollapsed';
    function tocCollapsedSet() {
        try { return new Set(JSON.parse(localStorage.getItem(tocCollapsedKey) || '[]')); }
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
        localStorage.setItem(tocCollapsedKey, JSON.stringify([...s]));
        $item.find('> .toc-subs').toggleClass('d-none');
        $(this).toggleClass('rot');
    });

    // 目录齿轮:目录专属设置(与右上角页面设置分开),均存本机
    // defOn:localStorage 里还没写过这个键时的默认值(不传=开,保持原有二级开关行为)
    function bindTocSwitch(btnIds, prefKey, hubCls, defOn) {
        const idList = Array.isArray(btnIds) ? btnIds : [btnIds];
        const sel = idList.join(',');
        const fallback = (defOn === undefined) ? true : !!defOn;
        const saved = localStorage.getItem(prefKey);
        const on = (saved === null) ? fallback : (saved !== '0');
        $(sel).prop('checked', on);
        $('#navToc').toggleClass(hubCls, !on);
        $(sel).on('change', function() {
            const next = this.checked;
            $('#navToc').toggleClass(hubCls, !next);
            localStorage.setItem(prefKey, next ? '1' : '0');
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
    if (localStorage.getItem('navTocWidth') === 'card') {
        localStorage.setItem('navTocStyle', 'card');
        localStorage.setItem('navTocWidth', 'auto');
    }
    // 旧版存过 'cards' 的浏览器:选项已不存在,回落到默认,否则目录会「没有任何按钮选中」
    let tocStyleSaved = localStorage.getItem('navTocStyle') || 'default';
    if (tocStyleSaved === 'cards') {
        tocStyleSaved = 'default';
        localStorage.setItem('navTocStyle', 'default');
    }
    applyTocStyle(tocStyleSaved);
    $('#tocStyleGroup').on('click', '.btn', function() {
        const v = String($(this).data('toc-style'));
        localStorage.setItem('navTocStyle', v);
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
        localStorage.setItem(tocCollapsedKey, '[]');
        $('#navToc .toc-subs').removeClass('d-none');
        $('#navToc .toc-cheve').removeClass('rot');
    }
    function tocCollapseAll() {
        const cats = $('#navToc .toc-item[data-toc-cat]').map(function() {
            return String($(this).data('toc-cat'));
        }).get();
        localStorage.setItem(tocCollapsedKey, JSON.stringify(cats));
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
                try { return new Set(JSON.parse(localStorage.getItem('navCollapsed') || '[]')); }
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
        if (icon) icon.className = 'fas ' + (allCollapsed ? 'fa-angles-down' : 'fa-angles-up');
        const label = allCollapsed ? '全部展开分类' : '全部收起分类';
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
        const raw = localStorage.getItem(prefKey);
        const on = raw === null ? !!defOn : raw === '1';   // defOn:没存过时的默认值
        $(btnId).prop('checked', on);
        $('.nav-hub').toggleClass(hubCls, on);
        $(btnId).on('change', function() {
            $('.nav-hub').toggleClass(hubCls, this.checked);
            localStorage.setItem(prefKey, this.checked ? '1' : '0');
        });
    }
    bindPrefSwitch('#setShowUrl', 'show-url', 'navShowUrl');
    // 「网址显示」整行只在上面的开关打开时才有意义(2026-11-18):关掉还摆着这个下拉,
    // 调它卡片毫无变化,只会让人以为设置坏了。三处要同步:初始态、拨开关、切界面模式。
    navSyncUrlModeRow($('#setShowUrl').prop('checked'));
    $('#setShowUrl').on('change', function() { navSyncUrlModeRow(this.checked); });
    bindPrefSwitch('#setShowActions', 'show-actions', 'navShowActions');    // 「显示我的 HTML 工具」默认开:模板上已带 show-tools,存过 '0' 才隐藏
    bindPrefSwitch('#setShowTools', 'show-tools', 'navShowTools', true);
    // 标签与体检状态显隐(2026-11-18):默认显示,存 '0' 才藏;独立于界面模式(浏览/编辑/专注不控制)
    function bindShowSwitch(btnId, hideCls, prefKey) {
        const off = localStorage.getItem(prefKey) === '0';
        $(btnId).prop('checked', !off);
        const apply = on => $('.nav-hub').toggleClass(hideCls, !on);
        apply(!off);
        $(btnId).on('change', function() {
            apply(this.checked);
            localStorage.setItem(prefKey, this.checked ? '1' : '0');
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
        const on = localStorage.getItem('navShowCardActions') !== '0';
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
        const val = localStorage.getItem(key) || 'clip';
        $('#setUrlMode').val(val).on('change', function() {
            localStorage.setItem(key, this.value);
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
        paint(localStorage.getItem(key) || '');
        window.__navPaintFontScale = paint;
        $('#navFontScaleGroup').on('click', '.btn', function() {
            const v = String($(this).data('nav-fs'));
            localStorage.setItem(key, v);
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
        paint(localStorage.getItem(key) || 'comfortable');
        window.__navPaintDensity = paint;
        $('#navDensityGroup').on('click', '.btn', function() {
            const v = String($(this).data('density'));
            localStorage.setItem(key, v);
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
    function applyNavLayout(v) {
        v = navNormalizeLayout(v);
        const $hub = $('.nav-hub');
        $hub.removeClass('lyr-icon lyr-list lyr-mag lyr-min lyr-cols cols-even');
        if (v !== 'card') $hub.addClass('lyr-' + v);
        // 「齐列」是分栏的从属开关,切到别的布局就失效(不删设置,切回来还在)
        $hub.toggleClass('cols-even', v === 'cols' && localStorage.getItem(navColsEvenKey) === '1');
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
        const layout = v || localStorage.getItem(navLayoutKey) || 'card';
        $('#setIconBlock').toggleClass('d-none', layout !== 'icon');
        $('#setColsBlock').toggleClass('d-none', layout !== 'cols');
        $('#setShowUrl').closest('.form-check').toggleClass('d-none', layout === 'min');
    }
    navSyncLayoutDeps();
    (function initNavLayout() {
        const raw = localStorage.getItem(navLayoutKey) || 'card';
        const norm = navNormalizeLayout(raw);
        if (norm !== raw) { try { localStorage.setItem(navLayoutKey, norm); } catch (e) {} }
        applyNavLayout(norm);
    })();
    // 布局细节(大图标):每行最多/对齐/图标大小/间距 —— 写 CSS 变量,.lyr-icon 的网格与图标全部跟着走
    function navApplyLayoutExtras() {
        const cols = localStorage.getItem('navIconCols') || 'auto';
        const align = localStorage.getItem('navIconAlign') || 'start';
        const fav = localStorage.getItem('navIconSize') || '34';
        const gap = localStorage.getItem('navIconGap') || 'normal';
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
        $(pair[0]).val(localStorage.getItem(pair[1]) || (pair[0] === '#setIconSize' ? '34' : pair[0] === '#setIconGap' ? 'normal' : pair[0] === '#setIconAlign' ? 'start' : 'auto'));
        $(pair[0]).on('change', function() {
            localStorage.setItem(pair[1], this.value);
            navApplyLayoutExtras();
        });
    });
    $('#navLayoutGroup, #navQuickLayoutGroup').on('click', '.btn', function() {
        const v = navNormalizeLayout(String($(this).data('layout')));
        localStorage.setItem(navLayoutKey, v);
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
        applyNavLayout(localStorage.getItem(navLayoutKey) || 'card');
        // 2. 目录形态 / 目录样式:既有 applier
        tocApplyMode(localStorage.getItem(tocModeKey) === 'drawer' ? 'drawer' : 'dock', false);
        applyTocStyle(localStorage.getItem('navTocStyle') || 'default');
        // 3. 显隐子开关:按注册表重刷勾选与界面类(clock/toc/search/recent/tools/url/cardactions/actions)
        //    枚举型偏好(descLines/tocWidth)走自身 applier 重刷,不写勾选框。
        NAV_UI_PREFS.forEach(function(p) {
            if (p.enum) { p.apply(navEnumVal(p)); return; }
            const on = navPrefVal(p);
            p.apply(on);
            $(p.input).prop('checked', on);
        });
        // 4. 标签 / 体检状态 / 网址换行:既有本机键对应类名同步(对应 bindShowSwitch / initUrlMode)
        $('.nav-hub').toggleClass('hide-tags', localStorage.getItem('navShowTags') === '0');
        $('.nav-hub').toggleClass('hide-health', localStorage.getItem('navShowHealth') === '0');
        $('.nav-hub').toggleClass('url-wrap', localStorage.getItem('navUrlMode') === 'wrap');
        // 2026-11-24 修「开关关了绿点还在」:预设会写 navShowTags / navShowHealth,
        // 原来只同步了 hub 类、没同步复选框 —— 于是面板显示"关"、页面上点还在(或反过来)。
        $('#setShowTags').prop('checked', localStorage.getItem('navShowTags') !== '0');
        $('#setShowHealth').prop('checked', localStorage.getItem('navShowHealth') !== '0');
        // 4b. R-17:gallery / portal 预设 hub 标记类(纯类名、无新节点);其余档摘类。只加这一步,不重排原有顺序。
        $('.nav-hub').toggleClass('nav-preset-gallery', id === 'gallery');
        $('.nav-hub').toggleClass('nav-preset-portal', id === 'portal');
        // 5. 密度:直接调用 paint 刷新（之前 .trigger('click') 的合成点击冒泡到 document，
        //    会被下拉垫片当成「点菜单外」把快捷设置收起；这里只刷界面，不伪造用户点击）。
        const dens = localStorage.getItem('navDensity') || 'comfortable';
        if (window.__navPaintDensity) window.__navPaintDensity(dens);
        // 6. 字号:同上直接 paint；空值也走 paint，让「自动」按钮保持正确高亮。
        const fs = localStorage.getItem('navFontScale') || '';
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
        localStorage.setItem(navColsEvenKey, on ? '1' : '0');
        $('#setColsEven').prop('checked', on);
        $('.nav-hub').toggleClass('cols-even', on);
    }
    $('#setColsEven').prop('checked', localStorage.getItem(navColsEvenKey) === '1')
        .on('change', function() { navColsEvenChanged(this.checked); });
    // 分栏列数:设置里选 2/3/4,这里按窗口宽度封顶后写 --cols-count
    // (≥1200 用所选值;992–1199 最多 2;992 以下 1)。流入与齐列共用这一个数。
    function navApplyColsCount() {
        const hub = document.querySelector('.nav-hub');
        if (!hub) return;
        const want = parseInt(localStorage.getItem(navColsCountKey) || '3', 10) || 3;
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
        localStorage.setItem(navColsCountKey, String(v));
        $('#setColsCount').val(String(v));
        navApplyColsCount();
    }
    $('#setColsCount').val(localStorage.getItem(navColsCountKey) || '3')
        .on('change', function() { navColsCountChanged(this.value); });
    // 每栏条目:分栏布局下每个分类内部一行放 1 条还是 2 条(0 = 交给容器宽度自适应)
    const navCardsColsKey = 'navCardsCols';
    function navApplyCardsCols() {
        const v = localStorage.getItem(navCardsColsKey) || '0';
        const $hub = $('.nav-hub');
        if (v === '1' || v === '2') $hub.attr('data-cards-cols', v);
        else $hub.removeAttr('data-cards-cols');
    }
    function navCardsColsChanged(v) {
        localStorage.setItem(navCardsColsKey, String(v));
        $('#setCardsCols, #qcCardsCols').val(String(v));
        navApplyCardsCols();
    }
    $('#setCardsCols').val(localStorage.getItem(navCardsColsKey) || '0')
        .on('change', function() { navCardsColsChanged(this.value); });
    $('#qcCardsCols').val(localStorage.getItem(navCardsColsKey) || '0')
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
    const navAccentVal = localStorage.getItem(navAccentKey) || '';
    if (navAccentVal) $('#navAccentCustom').val(navAccentVal);
    applyNavAccent(navAccentVal);
    $('#navAccentRow').on('click', '.nav-swatch', function() {
        const v = String($(this).data('accent') || '');
        if (v) localStorage.setItem(navAccentKey, v); else localStorage.removeItem(navAccentKey);
        applyNavAccent(v);
    });
    $('#navAccentCustom').on('input', function() {
        localStorage.setItem(navAccentKey, this.value);
        applyNavAccent(this.value);
    });
    // 壁纸主题色:手动取色 + 自动跟随开关(色片点击走 navAccentRow 的委托,与预设色同路)
    $('#navWallPaletteBtn').on('click', function() { if (window.navExtractAndStore) navExtractAndStore(true); });
    $('#navWallAccentAuto').prop('checked', localStorage.getItem('navWallAccentAuto') === '1')
        .on('change', function() {
            localStorage.setItem('navWallAccentAuto', this.checked ? '1' : '0');
            if (this.checked && window.navExtractAndStore) navExtractAndStore(true);   // 开启即取一次并应用
        });
    // 壁纸 tab:更换壁纸(触发隐藏的文件框)+ 遮罩/模糊滑杆
    $('#navWallChangeBtn').on('click', function() { $('#navBgUpload').trigger('click'); });
    $('#navWallMaskR').on('input', function() { localStorage.setItem('navWallMask', this.value); if (window.navApplyWallTweaks) navApplyWallTweaks(); });
    $('#navWallBlurR').on('input', function() { localStorage.setItem('navWallBlur', this.value); if (window.navApplyWallTweaks) navApplyWallTweaks(); });

    // 顶部搜索引擎框:引擎选择记住在本机,{query} 占位替换后新标签页打开
    const $engineSel = $('#navEngineSel');
    const ENGINE_KEY = 'navEngines';
    function navEnginesGet() {
        try { const a = JSON.parse(localStorage.getItem(ENGINE_KEY) || '[]'); return Array.isArray(a) ? a : []; }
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
        try { raw = localStorage.getItem(ENGINE_HIDDEN_KEY); } catch (e) { raw = null; }
        if (raw === null) {
            // 首次使用:默认把非高频引擎收起来,并落盘,之后用户勾选就按用户的来
            navEngineHiddenSet(ENGINE_DEFAULT_HIDDEN);
            localStorage.setItem(ENGINE_DEFAULTS_KEY, '1');
            return ENGINE_DEFAULT_HIDDEN.slice();
        }
        let stored = [];
        try {
            const a = JSON.parse(raw);
            stored = Array.isArray(a) ? a.filter(function (u) { return typeof u === 'string'; }) : [];
        } catch (e) { stored = []; }
        // 旧版本已经写过 navEngineHiddenV1(可能是空数组):一次性并入新的默认隐藏项
        if (!localStorage.getItem(ENGINE_DEFAULTS_KEY)) {
            const merged = stored.slice();
            ENGINE_DEFAULT_HIDDEN.forEach(function (u) { if (merged.indexOf(u) < 0) merged.push(u); });
            navEngineHiddenSet(merged);
            localStorage.setItem(ENGINE_DEFAULTS_KEY, '1');
            return merged;
        }
        return stored;
    }
    function navEngineHiddenSet(list) {
        const uniq = [];
        (list || []).forEach(function (u) { if (typeof u === 'string' && uniq.indexOf(u) < 0) uniq.push(u); });
        localStorage.setItem(ENGINE_HIDDEN_KEY, JSON.stringify(uniq));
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
        if (!all.length) { $list.append('<div class="text-muted">暂无引擎</div>'); return; }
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
            $row.append($('<span class="badge text-bg-light">').text(custom ? '自定义' : '内置'));
            if (custom) {
                $('<button type="button" class="btn btn-sm btn-outline-danger py-0 px-1 eng-del">×</button>')
                    .attr('data-url', url).appendTo($row);
            }
            $list.append($row);
        });
        const shown = all.length - hidden.filter(function (u) { return all.some(function (el) { return el.dataset.url === u; }); }).length;
        $('#engVisibleHint').text('显示 ' + shown + ' / ' + all.length + '，至少保留一个');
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
        localStorage.setItem(ENGINE_KEY, JSON.stringify(list));
        renderEngOptions();
    }
    function renderEngOptions() {
        // 本机上次选的引擎优先于服务端默认值；否则自定义引擎每次刷新都会被 Google 顶回去。
        const cur = String(localStorage.getItem('navSearchEngine') || $engineSel.val() || '');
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
        localStorage.setItem('navSearchEngine', v);
    }
    renderEngOptions();
    navEngineSelect(localStorage.getItem('navSearchEngine'));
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
        if (!name || !url) return fail('名称和网址模板都要填');
        if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(url)) {
            if (!/^https?:\/\//i.test(url)) return fail('只支持 http/https 搜索地址');
        } else {
            url = 'https://' + url;
        }
        if (url.indexOf('{query}') < 0) return fail('网址模板里必须包含 {query} 占位符,例如 https://www.so.com/s?q={query}');
        // 查重要同时看内置菜单项和本机自定义列表;旧代码 $engineSel.find('option') 是
        // select 时代残留,hidden input 没有 option,查重永远不命中
        const dup = navEnginesGet().some(function(en) { return en.url === url; }) ||
            $('#navEngineMenu .dropdown-item').toArray().some(function(el) { return el.dataset.url === url; });
        if (dup) return fail('该引擎已在列表里(内置或已添加过)');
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
        showToast('已添加引擎「' + name + '」');
    });
    $('#engCustomList').on('click', '.eng-del', function() {
        const url = String($(this).data('url') || '');
        navEnginesSet(navEnginesGet().filter(function(en) { return en.url !== url; }));
        navEngineHiddenSet(navEngineHiddenGet().filter(function (u) { return u !== url; }));
        if ($engineSel.val() === url) {
            // hidden input 没有 selectedIndex;清掉后回落第一个可见引擎
            $engineSel.val('');
            localStorage.removeItem('navSearchEngine');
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
                showToast('至少保留一个搜索引擎');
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
    $('#navEngineQ').on('keydown', function(e) {
        if (e.key === 'Escape') { $(this).val('').trigger('blur'); }
    });

    $('#navWebSearch').on('submit', function(e) {
        e.preventDefault();
        const typed = $('#navEngineQ').val().trim();
        if (!typed) { showToast('先输入要搜索的内容'); $('#navEngineQ').trigger('focus'); return; }
        // 前缀命中就临时换引擎,但不改用户已选的引擎(下拉里保持原样)
        const bang = navBangParse(typed);
        const q = bang ? bang.q : typed;
        navHistorySave(typed);
        localStorage.setItem('navSearchEngine', $engineSel.val());
        const tpl = bang ? bang.url : ($engineSel.val() || '');
        if (window.navPetState) { navPetState('work'); navPetSay('我帮你搜「' + (q.length > 18 ? q.slice(0, 18) + '…' : q) + '」!', 2200); }   // 任务联动
        window.open(tpl.replace('{query}', encodeURIComponent(q)), '_blank', 'noopener');
    });
    // Shift+回车一键三开前三个可见引擎；必须拦 keydown（submit 事件没有 shiftKey）；开关走 window.navHotkeys。
    $('#navEngineQ').on('keydown', function(e) {
        if (window.navHotkeys) { if (!window.navHotkeys.match('searchTriple', e)) return; }
        else if (e.key !== 'Enter' || !e.shiftKey) return;
        e.preventDefault();
        const q = $(this).val().trim();
        if (!q) return;
        navHistorySave(q);
        navVisibleEngItems().map(function(el) { return el.getAttribute('data-url'); })
            .filter(Boolean).slice(0, 3).forEach(function(u) {   // 只在可见引擎里取前三
            window.open(u.replace('{query}', encodeURIComponent(q)), '_blank', 'noopener');
        });
    });
    // 设置:顶部搜索框显隐(默认可见,仅当本机存了 '0' 才隐藏)
    const showSearchOn = localStorage.getItem('navShowSearch') !== '0';
    $('#setShowSearch').prop('checked', showSearchOn);
    $('#navWebSearch').toggle(showSearchOn);
    $('#setShowSearch').on('change', function() {
        $('#navWebSearch').toggle(this.checked);
        localStorage.setItem('navShowSearch', this.checked ? '1' : '0');
    });
    // 设置:搜索框右侧天气胶囊显隐(2026-12-18 P21,默认开,仅当 navShowWeather 存了 '0' 才关)
    // 全部设置与快捷设置两个开关同键同步;body 级 class 立刻生效,pet.js 懒加载时按同一键初始化。
    const showWeatherOn = localStorage.getItem('navShowWeather') !== '0';
    $('#setShowWeather, #navQuickShowWeather').prop('checked', showWeatherOn);
    document.body.classList.toggle('nav-hide-wxchip', !showWeatherOn);
    $('#setShowWeather, #navQuickShowWeather').on('change', function() {
        const on = !!this.checked;
        $('#setShowWeather, #navQuickShowWeather').prop('checked', on);
        document.body.classList.toggle('nav-hide-wxchip', !on);
        localStorage.setItem('navShowWeather', on ? '1' : '0');
        window.navWxChipApply && window.navWxChipApply();
    });
    // 设置:页面宽度(蒸馏 Pinsflora --wrap-w)——写到 <html> 的 --nav-wrap-w(base 壳 main 的 max-width),
    // 同时落 data-nav-wrap 档位,CSS 按档位对目录做 zoom(宽度+字号一起缩放)
    function navApplyPageWidth() {
        const w = localStorage.getItem('navPageWidth') || 'default';
        document.documentElement.style.setProperty('--nav-wrap-w',
            w === 'default' ? '1400px' : (w === '100' ? '100%' : w + '%'));
        document.documentElement.setAttribute('data-nav-wrap', 'w' + w);
    }
    $('#setPageWidth').val(localStorage.getItem('navPageWidth') || 'default');
    $('#setPageWidth').on('change', function() {
        localStorage.setItem('navPageWidth', this.value);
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

    // 子页/备用浮动按钮(2026-12-19):无标签行的排列(大图标/列表/极简/分栏/门户)用独立 .site-sub-btn 进子页弹窗;
    // 卡片/杂志布局继续用 .site-tags 里的胶囊,此按钮由 CSS 在这些布局隐藏。动态卡/快照重建后调本函数同步数量。
    function navSubLabel(c) {
        const en = window.NavI18n && NavI18n.getLang && NavI18n.getLang() === 'en';
        if (c.subs) return (en ? c.subs + ' subs' : '子页 ' + c.subs);
        return (en ? c.alts + ' alt' : '备用 ' + c.alts);
    }
    function navSyncSubBtn(col) {
        if (!col || !col.querySelector) return;
        const box = col.querySelector('.site-card-box');
        const a = col.querySelector('a.site-card');
        if (!box || !a) return;
        const subs = col.querySelectorAll('.site-subs .site-sub').length;
        const alts = col.querySelectorAll('.site-alts .site-alt').length;
        let btn = box.querySelector(':scope > .site-sub-btn');
        if (!subs && !alts) {
            if (btn) btn.remove();
            a.removeAttribute('data-has-sub'); a.removeAttribute('data-main-url'); a.removeAttribute('data-name');
            return;
        }
        a.setAttribute('data-has-sub', '1');
        if (!a.getAttribute('data-main-url')) a.setAttribute('data-main-url', a.getAttribute('href') || '');
        if (!a.getAttribute('data-name')) a.setAttribute('data-name', col.getAttribute('data-name') || a.getAttribute('data-name') || '');
        if (!btn) {
            btn = document.createElement('button');
            btn.type = 'button'; btn.className = 'site-sub-btn'; btn.setAttribute('data-subpages', '1');
            box.appendChild(btn);
        }
        const en = window.NavI18n && NavI18n.getLang && NavI18n.getLang() === 'en';
        const tip = en ? 'View sub-pages and mirrors (does not open the main site)' : '查看子页与备用（不打开主站）';
        btn.title = tip; btn.setAttribute('aria-label', tip);
        btn.innerHTML = '<i class="fas fa-layer-group" aria-hidden="true"></i><span></span>';
        btn.querySelector('span').textContent = navSubLabel({ subs: subs, alts: alts });
    }
    window.navSyncSubBtn = navSyncSubBtn;
    document.querySelectorAll('.nav-hub [data-site-item]').forEach(function (col) { navSyncSubBtn(col); });
    window.navOpenMode = navOpenMode;
    window.navApplyOpenMode = navApplyOpenMode;
    window.navOpenUrl = navOpenUrl;
    $('#setOpenMode').val(navOpenMode()).on('change', function() {
        localStorage.setItem('navOpenMode', this.value === 'self' ? 'self' : 'blank');
        navApplyOpenMode(document);
    });
    navApplyOpenMode(document);

    // ===== 通知三通道：桌面通知 + 语音朗读（受 navPetSpeak 控制）+ 宠物气泡（工作档不被碎碎念顶掉）；任一不可用不影响其余 =====
    function petNotify(title, body, opts) {
        const o = opts || {};
        const head = String(title || '');
        const text = String(body || '网址导航');
        if (window.navPetSay) window.navPetSay('🔔 ' + head + (body ? ' · ' + text : ''), o.ms || 4200, 3);
        if (o.speak !== false && window.petSpeak) { try { window.petSpeak(head + '。' + text); } catch (e) {} }
        if (localStorage.getItem('navPetNotify') !== '1' || !window.Notification) return 'off';
        const fire = function() {
            try { new Notification('小鲸鱼 · ' + head, { body: text, tag: 'nav-pet' }); return 'sent'; }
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
        if (typeof fn === 'function') fn();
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
        $clear.append('<i class="fas fa-broom"></i>清除所有历史');
        $clear.on('click', function() {
            navLsSet(HISTORY_KEY, []);
            navHistoryClose();
            showToast('搜索历史已清除');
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
        + '<div class="col-12"><label class="form-label small mb-1">网址 <span class="text-danger">*</span></label>'
        + '<div class="input-group input-group-sm"><input class="form-control form-control-sm f-url" maxlength="300" placeholder="dhl.com(自动加 https://)">'
        + '<button type="button" class="btn btn-outline-secondary f-meta" title="抓取对方首页的标题、图标和简介"><i class="fas fa-wand-magic-sparkles me-1"></i>智能识别</button></div>'
        + '<div class="f-dup small mt-1"></div></div>'
        + '<div class="col-7"><label class="form-label small mb-1">名称 <span class="text-danger">*</span></label>'
        + '<div class="d-flex align-items-center gap-2">'
        + '<button type="button" class="sf-icon-preview f-icon" title="点击更换图标"><img class="site-fav f-fav d-none" alt=""><span class="site-fav fav-letter f-fav-custom d-none"></span><span class="sf-icon-plus"><i class="fas fa-plus"></i></span></button>'
        + '<input class="form-control form-control-sm f-name" maxlength="100" placeholder="例如： DHL Express"></div></div>'
        + '<div class="col-5"><label class="form-label small mb-1">简介 <button type="button" class="btn btn-link btn-sm p-0 f-fetch-desc" title="按网址抓取对方网站的 meta description">抓取</button></label>'
        + '<input class="form-control form-control-sm f-desc" maxlength="200" placeholder="一句话说明用途"></div>'
        + '</div>'
        + '<div class="d-flex align-items-center gap-2 my-2 flex-wrap sf-ai-row">'
        + '<button type="button" class="btn btn-sm btn-outline-primary f-ai" title="按名称/网址让 AI 推荐分类、标签和图标文字；分类只从库里现有清单里挑，实在不合适才建议新建"><i class="fas fa-robot me-1"></i>AI 推荐</button>'
        + '<label class="form-check form-check-inline small text-muted mb-0" title="勾上才让 AI 一起给子网页、备用网址和官方国内版/国外版入口；它只给确定存在的地址，不确定就留空"><input class="form-check-input f-ai-links" type="checkbox"><span class="ms-1">顺带生成子页/备用/国内外入口</span></label>'
        + '<span class="small text-muted f-status"></span></div>'
        + '<div class="f-moved small mb-2"></div>'
        + '<div class="row g-2 mb-2">'
        + '<div class="col-4"><label class="form-label small mb-1">大类</label><input class="form-control form-control-sm f-cat" maxlength="50" list="navCategoryList" placeholder="输入新名称即新建"></div>'
        + '<div class="col-4"><label class="form-label small mb-1">二级分类 <span class="text-muted">(可空)</span></label><input class="form-control form-control-sm f-subcat" maxlength="24" placeholder="如:视频"></div>'
        + '<div class="col-4"><label class="form-label small mb-1">三级 <span class="text-muted">(可选)</span></label><input class="form-control form-control-sm f-subcat2" maxlength="24" placeholder="如:图生视频"></div>'
        + '</div>'
        /* 标签与备注同一行(2026-12-05):备注不额外占一行,弹窗默认高度与访客端保持一致。
           备注仅主人可见,不进游客快照。 */
        + '<div class="row g-2 mb-2">'
        + '<div class="col-7"><label class="form-label small mb-1">标签 <span class="text-muted">(可选,逗号分隔,最多 8 个)</span></label><input class="form-control form-control-sm f-tags" maxlength="120" placeholder=\"如:免费,常用,推理\"></div>'
        + '<div class="col-5"><label class="form-label small mb-1">备注 <span class="text-muted">(仅自己可见)</span></label><input class="form-control form-control-sm f-note" maxlength="200" placeholder="如:3 个号,主号 Plus 到 12/20"></div>'
        + '</div>'
        /* 高级选项折叠(2026-11-18):子网页/备用网址低频,首屏只留 名称/网址/分类/简介/标签,
           降低「打开弹窗就被一堆字段吓退」的摩擦;编辑已有子页/备用时自动展开 */
        + '<button type="button" class="btn btn-sm btn-link p-0 mb-1 f-adv-toggle" aria-expanded="false"><i class="fas fa-chevron-down me-1"></i>高级选项(子网页 / 备用网址)</button>'
        + '<div class="collapse f-adv mb-1">'
        + '<label class="form-label small mb-1">子网页 / 子站点 <span class="text-muted">(可选,点卡片底部的「子页/备用」胶囊选择；每行可填标签，同标签自动分 Tab)</span></label>'
        + '<div class="f-subrows"></div>'
        + '<button type="button" class="btn btn-sm btn-outline-secondary mt-1 f-addsub"><i class="fas fa-plus me-1"></i>添加子页</button>'
        + '<label class="form-label small mb-1 mt-2 d-block">备用网址 / 镜像 <span class="text-muted">(可选,同一站点的资源站/备份/新域名/国内版/国外版等,点胶囊选择；同标签自动分 Tab)</span></label>'
        + '<div class="f-altrows"></div>'
        + '<button type="button" class="btn btn-sm btn-outline-secondary mt-1 f-addalt"><i class="fas fa-plus me-1"></i>添加备用网址</button>'
        + '</div>'
        + '<datalist class="f-subcat-list"></datalist>'
        + '<datalist class="f-subcat2-list"></datalist>'
        + '<div class="text-danger small mt-1 f-error"></div>'
        + '</div>';

    function sfTabButton(id, label) {
        return $('<li class="nav-item" role="presentation">'
            + '<button class="nav-link py-1 px-2 d-flex align-items-center gap-1" type="button" role="tab">'
            + '<span class="sf-label text-nowrap"></span>'
            + '<span class="sf-x text-muted" style="cursor:pointer;padding:0 2px" title="关闭此表单">×</span>'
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
    }
    // 简介抓取(2026-11-12):编辑/新增时按网址取对方 meta description,省得手写
    $(document).on('click', '.f-fetch-desc', function() {
        const $form = $(this).closest('.sf-form');
        const url = ($form.find('.f-url').val() || '').trim();
        const $btn = $(this).prop('disabled', true);
        if (!url) { showToast('先填写网址'); $btn.prop('disabled', false); return; }
        $.ajax({
            url: '/api/nav/fetch-meta/', type: 'POST', contentType: 'application/json',
            data: JSON.stringify({url: url}), beforeSend: xhr => xhr.setRequestHeader('X-CSRFToken', csrf())
        }).done(function(res) {
            if (res && res.description) {
                $form.find('.f-desc').val(res.description);
                showToast('已填入简介');
            } else {
                showToast((res && res.message) || '没抓到简介,可手动填写');
            }
        }).fail(function() { showToast('抓取失败,可手动填写'); })
          .always(function() { $btn.prop('disabled', false); });
    });
    // 手改二级分类时,三级候选跟着换
    $(document).on('input change', '.sf-form .f-subcat', function() {
        sfRefreshSubcats($(this).closest('.sf-form'));
    });
    // 表单区的动态文案(站点 1 / 最多 N 个表单)不在词条表的纯文本替换范围内,这里按当前语言现取
    function sfI18n(zh) {
        return (window.NavI18n && NavI18n.getLang && NavI18n.getLang() === 'en')
            ? ((NavI18n.dict && NavI18n.dict[zh]) || zh) : zh;
    }
    function sfAddForm(prefill) {
        if ($('#siteFormPanes .tab-pane').length >= SF_MAX) {
            showToast(sfI18n('最多') + ' ' + SF_MAX + ' ' + sfI18n('个表单'));
            return null;
        }
        const id = 'sfPane-' + (++sfSeq);
        const $btn = sfTabButton(id, sfI18n('站点') + ' ' + sfSeq);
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
                                         color: prefill.iconColor || '#5850ec', size: parseInt(prefill.iconSize, 10) || 34 });
                $form.find('.f-fav-custom').removeClass('d-none')
                    .text(prefill.iconText)
                    .css({ background: prefill.iconColor || '#5850ec', '--fav-fs': '10px' });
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
        if ($('#siteFormPanes .tab-pane').length <= 1) { showToast('至少保留一个表单'); return; }
        const target = $(this).closest('button').attr('data-bs-target');
        const wasActive = $(this).closest('button').hasClass('active');
        $(this).closest('li').remove();
        $(target).remove();
        if (wasActive) sfShowPane($('#siteFormPanes .tab-pane').first());
    });

    // 子网页行(按表单作用域)
    function sfAddSubRow($rows, name, url, tag) {
        if ($rows.children().length >= 30) { showToast('子网页最多 30 条'); return; }
        $('<div class="sub-row input-group input-group-sm mb-1">'
        + '<input class="form-control sub-name" maxlength="100" placeholder="名称,如 联系页">'
        + '<input class="form-control sub-url" maxlength="300" placeholder="https://example.com/contact">'
        + '<input class="form-control sub-row-tag" maxlength="20" placeholder="标签(可选)" title="自定义标签: 相同标签会在子页弹窗里分到同一个 Tab">'
        + '<button class="btn btn-outline-secondary sub-del-row" type="button" title="移除"><i class="fas fa-times"></i></button>'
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
    function aiLinksPref() { try { return localStorage.getItem(AI_LINKS_KEY) === '1'; } catch (e) { return false; } }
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
    $('#siteFormPanes').on('click', '.f-ai', function() {
        var $form = $(this).closest('.sf-form');
        var $btn = $(this).prop('disabled', true);
        var name = ($form.find('.f-name').val() || '').trim();
        var url = ($form.find('.f-url').val() || '').trim();
        var desc = ($form.find('.f-desc').val() || '').trim();
        if (!name && !url) { showToast('先填名称或网址'); $btn.prop('disabled', false); return; }
        var wantLinks = $form.find('.f-ai-links').prop('checked');
        $form.find('.f-status').text('AI 推荐中…');
        $.ajax({
            url: '/api/nav/ai/suggest/', type: 'POST', contentType: 'application/json',
            data: JSON.stringify({ name: name, url: url, description: desc,
                                   want_subs: wantLinks, want_alts: wantLinks }),
            beforeSend: function(xhr) { xhr.setRequestHeader('X-CSRFToken', csrf()); }
        }).done(function(res) {
            var sug = res && res.suggestion;
            if (!sug) { $form.find('.f-status').text(''); showToast('AI 没给出建议'); return; }
            var notes = [];
            if (sug.category) { $form.find('.f-cat').val(sug.category).trigger('input'); notes.push('分类'); }
            if (sug.subcat) $form.find('.f-subcat').val(sug.subcat);
            if (sug.subcat2) $form.find('.f-subcat2').val(sug.subcat2);
            sfRefreshSubcats($form);
            if (sug.tags && sug.tags.length) {
                var cur = ($form.find('.f-tags').val() || '').split(/[,，]/).map(function(x) { return x.trim(); }).filter(Boolean);
                var merged = cur.concat(sug.tags.filter(function(t) { return cur.indexOf(t) < 0; })).slice(0, 8);
                $form.find('.f-tags').val(merged.join(','));
                notes.push('标签');
            }
            if (sug.icon_text) {
                var color = '#5850ec';
                $form.data('iconPick', { mode: 'text', text: sug.icon_text, color: color, size: 34 });
                $form.find('.f-fav-custom').removeClass('d-none').text(sug.icon_text)
                    .css({ background: color, '--fav-fs': '10px' });
                $form.find('.f-fav').addClass('d-none');
                notes.push('图标 ' + sug.icon_text);
            }
            if (sug.subs && sug.subs.length) {
                $form.find('.f-subrows').empty();
                sug.subs.forEach(function(x) { sfAddSubRow($form.find('.f-subrows'), x.name, x.url, x.tag); });
                $form.find('.f-adv').addClass('show');
                $form.find('.f-adv-toggle').attr('aria-expanded', true)
                    .find('i').removeClass('fa-chevron-down').addClass('fa-chevron-up');
                notes.push('子网页 ' + sug.subs.length);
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
                    notes.push('入口/备用 ' + addedAlts);
                }
            }
            var extra = sug.new_category ? '（AI 建议新建大类：' + sug.category + '）' : '';
            $form.find('.f-status').text('AI 已填：' + (notes.join(' / ') || '无') + extra);
        }).fail(function(xhr) {
            var b = (xhr && xhr.responseJSON) || {};
            if (b.code === 'ai_not_configured') showToast('还没配置 AI 接口：到 设置 → AI 工具 里填地址与密钥');
            else showToast(b.message || 'AI 推荐失败');
            $form.find('.f-status').text('');
        }).always(function() { $btn.prop('disabled', false); });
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
        // 同一 URL 已有请求在飞时直接复用，避免双击/失焦+点击打两次。
        if ($form.data('metaPendingUrl') === url) return;
        $form.data('metaPendingUrl', url);
        $form.find('.f-status').text('识别中...');
        $.ajax({
            url: NAV_SITE_URLS.fetchMeta, type: 'POST', contentType: 'application/json',
            data: JSON.stringify({url: url}),
            beforeSend: xhr => xhr.setRequestHeader('X-CSRFToken', csrf()),
            success: function(data) {
                if ($form.data('metaPendingUrl') === url) $form.removeData('metaPendingUrl');
                $form.data({meta: data, metaUrl: url});
                if (data.favicon) { $form.find('.f-fav').attr('src', data.favicon).removeClass('d-none'); }
                else { $form.find('.f-fav').addClass('d-none'); }
                const $name = $form.find('.f-name');
                if (data.title && !$name.val().trim()) $name.val(data.title.slice(0, 100));
                const $desc = $form.find('.f-desc');
                if (data.description && !$desc.val().trim()) $desc.val(data.description.slice(0, 200));
                $form.find('.f-status').text((data.title || data.favicon || data.description) ? '已识别,可修改' : '页面没解析到标题/图标/简介');
                const $mv = $form.find('.f-moved').empty();
                const moved = data.moved || [];
                if (moved.length) {
                    $mv.append($('<div class="text-warning-emphasis fw-semibold">')
                        .text(moved.length > 1 ? `页面内容指向 ${moved.length} 个可能的新地址,请逐个确认:` : '页面可能已迁移,新地址:'));
                    moved.forEach(function(c) {
                        const $line = $('<div class="d-flex align-items-center gap-2 flex-wrap">');
                        const reasonLabel = (typeof LT_REASON_LABELS !== 'undefined' && LT_REASON_LABELS[c.reason]) || c.reason || '';
                        $('<a target="_blank" rel="noopener noreferrer">').attr('href', c.url)
                            .text(c.url + '(' + reasonLabel + ')').appendTo($line);
                        $('<button class="btn btn-sm btn-outline-primary py-0 px-1" type="button">').text('加入备用')
                            .on('click', function() {
                                if (sfAltHas($form, c.url)) { showToast('该网址已在备用/主站中'); return; }
                                sfAddSubRow($form.find('.f-altrows'), '迁移检测', c.url);
                                showToast('已加入备用网址,保存后生效');
                            }).appendTo($line);
                        $mv.append($line);
                    });
                }
            },
            error: function(xhr) {
                if ($form.data('metaPendingUrl') === url) $form.removeData('metaPendingUrl');
                $form.removeData('meta');
                $form.find('.f-moved').empty();
                $form.find('.f-status').text((xhr.responseJSON && xhr.responseJSON.message) || '识别失败,可手动填写');
            }
        });
    }
    // 粘贴网址即判重(2026-12-18):与保存接口同口径,命中就在输入框下方直接指出库里那条;
    // 编辑时 exclude 自己;输入后防抖 350ms,失焦立即查。保存端仍会再次拦截,这里只提前提示。
    function checkDuplicate($form) {
        if (!NAV_SITE_URLS.checkUrl) return;
        const url = ($form.find('.f-url').val() || '').trim();
        const $out = $form.find('.f-dup');
        const seq = ($form.data('dupSeq') || 0) + 1;
        $form.data('dupSeq', seq);
        if (!url) { $out.removeClass('text-danger').text(''); return; }
        $.ajax({
            url: NAV_SITE_URLS.checkUrl, type: 'GET', dataType: 'json',
            data: {url: url, exclude: editingId || ''}
        }).done(function(res) {
            if ($form.data('dupSeq') !== seq) return;
            if (res && res.exists) {
                const path = (res.category || '') + (res.subcat ? ' / ' + res.subcat : '');
                $out.addClass('text-danger').text(
                    '已在导航「' + (path || '未分类') + '」：' + (res.name || '')
                    + (res.archived ? '（休眠中）' : ''));
            } else {
                $out.removeClass('text-danger').text('');
            }
        });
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
        if (!host) { $row.html('<span class="small text-muted">先填网址</span>'); return; }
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
        ipCtx = { $form: $form || $(), mode: 'text', text: '', color: '#5850ec', size: 34, url: '' };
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
        $('#ipLocalStatus').text('上传中…');
        const fd = new FormData();
        fd.append('file', f);
        $.ajax({
            url: NAV_SITE_URLS.iconUpload, method: 'POST', data: fd, processData: false, contentType: false,
            headers: { 'X-CSRFToken': csrf() },
            success: function(d) {
                if (d.status === 'ok') {
                    ipCtx.url = d.url;
                    $('#ipLocalStatus').text('已上传,预览见上方');
                    ipShowPreview();
                } else { $('#ipLocalStatus').text(d.message || '上传失败'); }
            },
            error: function(xhr) { $('#ipLocalStatus').text((xhr.responseJSON && xhr.responseJSON.message) || '上传失败'); }
        });
    });
    $('#ipOk').on('click', function() {
        if (!ipCtx) return;
        if (ipExternal) {
            let pick;
            if (ipCtx.mode === 'text') {
                pick = { mode: 'text', text: ipCtx.text || 'Go', color: ipCtx.color, size: ipCtx.size };
            } else {
                if (!ipCtx.url) { showToast('先点选一个图标'); return; }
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
            if (!ipCtx.url) { showToast('先点选一个图标'); return; }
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
        $('#addSiteModalTitle').text('添加站点');
        $('#addSiteSubmit').text('保存');
    });
    $('#addSiteModal').on('hidden.bs.modal', function() { editingId = null; editLock = false; });
    // 兜底:万一 show 阶段 sfAddForm 没跑成(脚本半途报错/缓存了旧版),弹窗打开后是空白的。
    // 这里补一次,并把错误显式写在弹窗里,而不是让用户面对一个空壳。
    $('#addSiteModal').on('shown.bs.modal', function() {
        if ($('#siteFormPanes .tab-pane').length) return;
        try {
            sfAddForm();
        } catch (err) {
            $('#addFormError').text('表单初始化失败:' + (err && err.message ? err.message : err));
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
        if (!order.length) { showToast('分类列表未就绪,刷新后再试'); return; }
        $.ajax({
            url: navCfgUrls().categoryOrder, type: 'POST', contentType: 'application/json',
            data: JSON.stringify({ order: order }),
            beforeSend: xhr => xhr.setRequestHeader('X-CSRFToken', csrf()),
            success: function (res) {
                if (res && res.status && res.status !== 'success' && res.status !== 'ok') {
                    showToast((res && res.message) || '操作失败,请重试');
                    return;
                }
                // 2026-12-13:排序/隐藏成功后就地重排,不再整页刷新
                if (!navApplyCategoryOrder(order)) { location.reload(); return; }
                showToast(delT('已保存分类顺序', 'Category order saved'));
            },
            error: () => showToast('操作失败,请重试')
        });
    }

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
        const SAVE_LABEL = IS_GUEST ? '保存本机排序' : '保存本组排序';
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
                       escHtml(message || '请先在上方选择分类') + '</li>');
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
            return cat.name + (cat.hidden ? '（已隐藏）' : '') + ' · ' + cat.count;
        }

        function groupLabel(group) {
            return (group.level2 ? group.level2 : '直属站点') + ' · ' +
                   group.count;
        }

        function leafLabel(group) {
            if (group.level3) return group.level3 + ' · ' + group.count;
            return (group.level2 ? '本级直属站点' : '直属站点') + ' · ' + group.count;
        }

        function rebuildCategorySelect() {
            const keep = String($catSel.val() || '');
            $catSel.empty().append($('<option>').val('').text('-- 选择分类以排列站点 --'));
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
                        name: String($item.data('name') || $item.find('.site-name').text().trim() || ('站点 #' + id)),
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
            clearList('正在读取分类树…');
            if (IS_GUEST) {
                // 访客不能读主人库：按当前本机快照页面重建同形状的树。
                tree = buildGuestTree();
                catMap = new Map();
                tree.categories.forEach(function(cat) { catMap.set(cat.name, cat); });
                rebuildCategorySelect();
                return Promise.resolve(tree);
            }
            treeLoad = new Promise(function(resolve, reject) {
                $.ajax({ url: TREE_URL, type: 'GET', dataType: 'json' })
                    .done(function(res) {
                        if (!res || res.status !== 'ok' || !Array.isArray(res.categories)) {
                            reject(new Error((res && res.message) || '分类树格式不正确'));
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
                                    '分类树加载失败，请重试';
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
                .append($('<option>').val('').text('-- 无三级分组 --'));
            if (!currentCategory) {
                $groupSel.prop('disabled', true)
                    .append($('<option>').val('').text(IS_GUEST ? '-- 先选分类 --' : '-- 先选一级分类 --'));
                clearList('请先在上方选择分类');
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
                    .append($('<option>').val('').text('-- 该分类暂无分组 --'));
                clearList('该分类下暂无站点');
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
                    .append($('<option>').val('').text('-- 无三级分组 --'));
                clearList('该分组下暂无站点');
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
                clearList('请先在上方选择分类');
                return;
            }
            const sites = currentLeaf.sites || [];
            if (!sites.length) {
                clearList('该分组下暂无站点');
                return;
            }
            sites.forEach(function(site) {
                const id = String(site.id);
                const host = hostOf(site.url);
                const $li = $(
                    '<li class="d-flex align-items-center justify-content-between gap-2 py-1 px-1 border-bottom border-light" data-site-id="' + escHtml(id) + '" draggable="true">' +
                        '<span class="d-flex align-items-center gap-1 min-w-0">' +
                            '<span class="cat-order-handle" aria-hidden="true" title="拖拽排序"><i class="fas fa-grip-vertical"></i></span>' +
                            '<span class="d-flex flex-column min-w-0">' +
                                '<span class="small text-truncate" title="' + escHtml(site.name) + '">' + escHtml(site.name) + '</span>' +
                                (host ? '<span class="text-muted text-truncate" style="font-size:10px;">' + escHtml(host) + '</span>' : '') +
                            '</span>' +
                        '</span>' +
                        '<span class="d-flex gap-1 flex-shrink-0">' +
                            '<button type="button" class="btn btn-sm btn-outline-secondary py-0 px-1 site-order-move-top" title="置顶"><i class="fas fa-angle-double-up"></i></button>' +
                            '<button type="button" class="btn btn-sm btn-outline-secondary py-0 px-1 site-order-move-up" title="上移"><i class="fas fa-arrow-up"></i></button>' +
                            '<button type="button" class="btn btn-sm btn-outline-secondary py-0 px-1 site-order-move-down" title="下移"><i class="fas fa-arrow-down"></i></button>' +
                            '<button type="button" class="btn btn-sm btn-outline-secondary py-0 px-1 site-order-move-bottom" title="置底"><i class="fas fa-angle-double-down"></i></button>' +
                        '</span>' +
                    '</li>'
                );
                $list.append($li);
            });
            if ($scopeHint.length) {
                const parts = [currentCategory.name];
                if (currentLeaf.level2) parts.push(currentLeaf.level2);
                if (currentLeaf.level3) parts.push(currentLeaf.level3);
                else if (currentLeaf.level2) parts.push('本级直属');
                else parts.push('直属站点');
                $scopeHint.text(parts.join(' / ') + ' · ' + sites.length + ' 个站点');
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
                .append($('<option>').val('').text('-- 先选一级分类 --'));
            $leafSel.empty().prop('disabled', true)
                .append($('<option>').val('').text('-- 无三级分组 --'));
            if (!catName) {
                clearList('请先在上方选择分类');
                return;
            }
            clearList('正在读取分类树…');
            fetchTree().then(function() {
                const cat = catMap.get(catName);
                if (!cat) {
                    clearList('分类树里没有该分类');
                    toast('分类树里没有该分类，请刷新页面后重试');
                    return;
                }
                applyCategory(cat);
            }).catch(function(err) {
                clearList((err && err.message) || '分类树加载失败，请重试');
                toast((err && err.message) || '分类树加载失败，请重试');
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
            else clearList('该分组下暂无站点');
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
                    toast('页面里没有找齐这个分组的卡片，请刷新后重试');
                    return;
                }
                const byId = new Map(group.sites.map(function(s) { return [String(s.id), s]; }));
                group.sites = ids.map(function(id) { return byId.get(String(id)); })
                                  .filter(function(s) { return !!s; });
                if (window.navGuestSnapshot && typeof window.navGuestSnapshot.saveOrder === 'function') {
                    window.navGuestSnapshot.saveOrder();
                }
                toast('本组排序已在本机生效');
                if (currentLeaf === group) {
                    $saveBtn.text(SAVE_LABEL).prop('disabled', true);
                    $resetBtn.prop('disabled', true);
                }
                return;
            }

            $saveBtn.prop('disabled', true).text('保存中…');
            $.ajax({
                url: SAVE_URL,
                type: 'POST',
                contentType: 'application/json',
                data: JSON.stringify({ category: cat.name, subcat: group.subcat, order: ids }),
                beforeSend: function(xhr) { xhr.setRequestHeader('X-CSRFToken', csrf()); },
                success: function(res) {
                    if (res && res.status === 'success') {
                        const byId = new Map(group.sites.map(function(s) { return [String(s.id), s]; }));
                        group.sites = ids.map(function(id) { return byId.get(String(id)); })
                                          .filter(function(s) { return !!s; });
                        syncPageCards(ids);
                        toast('本组排序已保存');
                        if (currentLeaf === group) {
                            $saveBtn.text(SAVE_LABEL).prop('disabled', true);
                            $resetBtn.prop('disabled', true);
                        } else {
                            $saveBtn.text(SAVE_LABEL);
                        }
                    } else {
                        $saveBtn.text(SAVE_LABEL);
                        if (currentLeaf === group) $saveBtn.prop('disabled', false);
                        toast((res && res.message) || '保存失败');
                    }
                },
                error: function(xhr) {
                    $saveBtn.text(SAVE_LABEL);
                    if (currentLeaf === group) $saveBtn.prop('disabled', false);
                    const msg = xhr.responseJSON && xhr.responseJSON.message;
                    toast(msg || '保存本组排序失败，请重试');
                }
            });
        });

        // 浏览器可能记住了上次选择；有值就按新树恢复级联。
        if ($catSel.val()) $catSel.trigger('change');
        else clearList('请先在上方选择分类');
    })();

    // 空态「显示这些站点」:只取消隐藏,不动分类表其余记录(见 api_nav_category_unhide)。
    $('#navEmptyUnhide').on('click', function() {
        const $btn = $(this).prop('disabled', true);
        $.ajax({
            url: NAV_SITE_URLS.unhide, type: 'POST', contentType: 'application/json',
            data: JSON.stringify({names: NAV_HIDDEN_CATS}),
            beforeSend: xhr => xhr.setRequestHeader('X-CSRFToken', csrf()),
            success: () => location.reload(),
            error: function(xhr) {
                $btn.prop('disabled', false);
                showToast((xhr.responseJSON && xhr.responseJSON.message) || '恢复失败');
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
        navPrompt({ title: '把分类「' + cat + '」改名为:', value: cat, placeholder: '新分类名(最多 50 字)' })
            .then(function(input) {
                if (input === null) return;
                const next = String(input).trim();
                if (!next || next === cat) return;
                $.ajax({
                    url: navCfgUrls().categoryRename, type: 'POST', contentType: 'application/json',
                    data: JSON.stringify({ old: cat, new: next }),
                    beforeSend: xhr => xhr.setRequestHeader('X-CSRFToken', csrf()),
                    success: res => {
                        if (!res || res.status !== 'success') {
                            showToast((res && res.message) || '改名失败');
                            return;
                        }
                        // 2026-12-13:原地换标识与标题;分类没有独立主表,结构本身不变,
                        // 不必为一个字符串重排整页。
                        navApplyCategoryRename(cat, next);
                        showToast(delT('已改名', 'Renamed'));
                    },
                    error: xhr => {
                        let msg = '改名失败';
                        try { msg = JSON.parse(xhr.responseText).message || msg; } catch (err) {}
                        showToast(msg);
                    }
                });
            });
    }
    // 二级 / 三级分类改名:父级不动,只替换目标那一段;后端按分隔符重组 subcat。
    function renameSubcat(cat, level, parent, leaf) {
        const isLeaf = level === 3;
        const title = isLeaf
            ? '把三级分类「' + parent + ' / ' + leaf + '」改名为:'
            : '把二级分类「' + parent + '」改名为:';
        navPrompt({ title: title, value: isLeaf ? leaf : parent, placeholder: isLeaf ? '新三级分类名(最多 50 字)' : '新二级分类名(最多 50 字)' })
            .then(function(input) {
                if (input === null) return;
                const next = String(input).trim();
                const current = isLeaf ? leaf : parent;
                if (!next || next === current) return;
                $.ajax({
                    url: navCfgUrls().subcatRename, type: 'POST', contentType: 'application/json',
                    data: JSON.stringify({ category: cat, level: level, parent: parent, leaf: leaf, new: next }),
                    beforeSend: xhr => xhr.setRequestHeader('X-CSRFToken', csrf()),
                    success: res => {
                        if (!res || res.status !== 'success') {
                            showToast((res && res.message) || '改名失败');
                            return;
                        }
                        navApplySubcatRename(cat, level, parent, leaf, next);
                        showToast(delT('已改名', 'Renamed'));
                    },
                    error: xhr => {
                        let msg = '改名失败';
                        try { msg = JSON.parse(xhr.responseText).message || msg; } catch (err) {}
                        showToast(msg);
                    }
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
        if (act === 'add') {
            navPendingCat = cat;
            bootstrap.Modal.getOrCreateInstance(document.getElementById('addSiteModal')).show();
            return;
        }
        if (act === 'sort') {
            if (window.navSiteSort && typeof window.navSiteSort.begin === 'function') {
                window.navSiteSort.begin(cat);
            } else {
                showToast('排序模块未加载，请刷新后重试');
            }
            return;
        }
        const $li = $('#catOrderList li').filter(function() { return String($(this).data('cat')) === cat; });
        if (act === 'rename') {
            renameCategory(cat);
            return;
        }
        if (!$li.length) { showToast('分类列表未就绪,刷新后再试'); return; }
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
            el.setAttribute('data-cat', cat);
            $(el).find('[data-cat-act]').attr('data-cat', cat);
            el.classList.add('show');
            var r = btn.getBoundingClientRect();
            var w = el.offsetWidth, h = el.offsetHeight;
            var left = Math.max(8, Math.min(r.right - w, window.innerWidth - w - 8));
            var top = r.bottom + 4;
            if (top + h > window.innerHeight - 8 && r.top - h - 4 >= 8) top = r.top - h - 4;
            el.style.position = 'fixed';
            el.style.left = left + 'px';
            el.style.top = top + 'px';
            el.style.right = 'auto';
            el.style.bottom = 'auto';
            el.style.margin = '0';
            el.style.zIndex = '1090';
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
        $('#addSiteModalTitle').text('编辑站点');
        $('#addSiteSubmit').text('保存修改');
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
                $form.find('.f-error').text('名称和网址必填');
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
        if (!jobs.length) { $('#addFormError').text('没有可保存的站点'); $btn.prop('disabled', false); return; }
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
                        showToast('已保存 ' + jobs.length + ' 条,可继续添加');
                        return;
                    }
                    try { sessionStorage.setItem('navPetWelcome', jobs.map(j => j.payload.name).slice(0, 3).join('、') + (jobs.length > 3 ? ' 等 ' + jobs.length + ' 个' : '')); } catch (e) {}
                    // 2026-12-13:保存成功不再整页刷新。编辑:原地换掉那一张卡;
                    // 新增:把新卡插到目标分类里,原来要等一次白屏才看得到结果。
                    if (editingId) {
                        const oldCat = String($('[data-site-item]').filter(function () {
                            return String($(this).attr('data-id')) === String(editingId);
                        }).first().attr('data-cat') || '');
                        navRefreshCard(editingId, {oldCategory: oldCat});
                        bootstrap.Modal.getOrCreateInstance(document.getElementById('addSiteModal')).hide();
                        $btn.prop('disabled', false);
                        showToast(delT('已保存', 'Saved'));
                        return;
                    }
                    newIds.forEach(function (id) { navRefreshCard(id, {}); });
                    bootstrap.Modal.getOrCreateInstance(document.getElementById('addSiteModal')).hide();
                    $btn.prop('disabled', false);
                    showToast(delT('已添加 ' + jobs.length + ' 个站点', 'Added ' + jobs.length + ' site(s)'));
                    return;
                }
                $btn.prop('disabled', false);
                showToast(`成功 ${okCount} 条,失败 ${jobs.length - okCount} 条(见各表单红字)`);
                return;
            }
            const j = jobs[i];
            $.ajax({
                url: apiUrl, type: 'POST', contentType: 'application/json',
                data: JSON.stringify(j.payload),
                beforeSend: xhr => xhr.setRequestHeader('X-CSRFToken', csrf()),
                success: function(res) {
                    okCount++;
                    if (res && res.id) newIds.push(res.id);
                    step(i + 1);
                },
                error: function(xhr) {
                    j.$form.find('.f-error').text((xhr.responseJSON && xhr.responseJSON.message) || '保存失败');
                    sfShowPane(j.$pane);
                    step(i + 1);
                }
            });
        })(0);
    });

    // 删除站点直接删，成功 toast 带撤销（替代全站下线的原生 confirm）。
    // 撤销不再刷新页面：删除前记下卡片/分类块/位置，detach 节点，撤销时原地插回并换恢复后的新 id（批量删除复用 navCardTake/navCardPutBack）。
    function delT(zh, en) {
        try {
            if (window.NavI18n && NavI18n.getLang && NavI18n.getLang() === 'en') return en;
        } catch (e) { /* 双语取不到就走中文 */ }
        return zh;
    }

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
        if (!catEl) return;
        const $num = $(catEl).children('.nav-cat-title').find('span.text-muted').first();
        if ($num.length) $num.text(String(count));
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
            url: NAV_SITE_URLS.card, type: 'POST', contentType: 'application/json',
            data: JSON.stringify({id: id, old_category: String(o.oldCategory || '')}),
            beforeSend: xhr => xhr.setRequestHeader('X-CSRFToken', csrf()),
        }).done(function (res) {
            if (!res || res.status !== 'ok' || !res.html) return;
            const $old = $('[data-site-item]').filter(function () {
                return String($(this).attr('data-id')) === String(res.id);
            });
            const node = $($.parseHTML(res.html)).filter('[data-site-item]').get(0);
            if (!node) return;
            const catEl = navCatByName(res.category);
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
            if (placed && $old.length && movedCat) $old.remove();
            window.navApplyOpenMode && window.navApplyOpenMode(node);
            if (!placed) {
                // 目标分类此刻不在页面上(隐藏 / 懒加载还没展开):退回刷新,别把卡片插丢
                if (!o.noReloadFallback) location.reload();
                return;
            }
            const counts = res.counts || {};
            Object.keys(counts).forEach(function (k) { navSetCatCount(k, counts[k]); });
            try { window.syncStarButtons && window.syncStarButtons(); } catch (e) {}
            try { window.navSyncTocQuick && window.navSyncTocQuick(); } catch (e) {}
            // 换进来的新卡没有筛选状态:搜索/标签过滤开着时,重跑一遍过滤再定显隐
            try { window.navApplyFilter && window.navApplyFilter(); } catch (e) {}
            // 多选态下新卡缺复选框,交给批量模块补挂
            try { window.navBulk && window.navBulk.refresh && window.navBulk.refresh(); } catch (e) {}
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
            $li.find('.cat-rename').attr('aria-label', '重命名分类 ' + newName);
            $li.find('.cat-toggle').attr('aria-label', '显示或隐藏 ' + newName);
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

    $('.nav-hub').on('click', '.site-del', function(e) {
        e.preventDefault();
        e.stopPropagation();
        const $card = $(this).closest('[data-site-item]');
        const cardEl = $card.get(0) || null;
        const delName = String($(this).data('name') || '');

        $.ajax({
            url: NAV_SITE_URLS.delete, type: 'POST', contentType: 'application/json',
            data: JSON.stringify({id: $(this).data('id')}),
            beforeSend: xhr => xhr.setRequestHeader('X-CSRFToken', csrf()),
            success: function(resp) {
                // 删除确认成功后才摘卡:请求失败时卡片必须原样留在页面上
                const row = resp && resp.site;
                const rec = navCardTake(cardEl);
                if (!row) { showToast(delT('已删除', 'Deleted')); return; }
                showToast(delT('已删除「' + delName + '」', 'Deleted “' + delName + '”'),
                    {label: delT('撤销', 'Undo'), ms: 8000, fn: function() {
                    $.ajax({
                        url: NAV_SITE_URLS.restore, type: 'POST', contentType: 'application/json',
                        data: JSON.stringify({site: row}),
                        beforeSend: xhr => xhr.setRequestHeader('X-CSRFToken', csrf()),
                        success: function(r) {
                            // 只有整理模式/切视图把节点换掉(原容器已不在文档里)才整页刷新
                            if (!navCardPutBack(rec, r && r.id)) { location.reload(); return; }
                            showToast(delT('已恢复「' + delName + '」', 'Restored “' + delName + '”'));
                            if (window.navPetState) navPetState('happy');
                            if (window.navPetSay) navPetSay(delT('「' + delName + '」回来了,欢迎~', '“' + delName + '” is back — welcome~'), 2400);
                        },
                        error: function(xhr) { showToast((xhr.responseJSON && xhr.responseJSON.message) || delT('恢复失败', 'Restore failed')); }
                    });
                }});
                if (window.navPetState) {   // 任务联动:送别搬走的站点
                    navPetState('fail');
                    navPetSay(delT('「' + delName + '」搬走了,我送送它~', '“' + delName + '” moved out — bye bye~'), 2600);
                }
            },
            error: () => showToast(delT('删除失败', 'Delete failed'))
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
            url: NAV_SITE_URLS.toolEdit, type: 'POST', contentType: 'application/json',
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
                showToast(delT('已保存', 'Saved'));
            },
            error: function(xhr) {
                $btn.prop('disabled', false);
                $('#toolEditError').text((xhr.responseJSON && xhr.responseJSON.message) || '保存失败');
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
            if (!$('#toolName').val() && title) { $('#toolName').val(title); filled.push('名称'); }
            if (!$('#toolDesc').val() && desc) { $('#toolDesc').val(desc); filled.push('简介'); }
            if (filled.length) showToast('已从文件回填' + filled.join('/') + ',可再改');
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
        if (!fileInput.files.length) { $('#toolFormError').text('请选择 .html / .htm 文件'); return; }
        const file = fileInput.files[0];
        if (!/\.html?$/i.test(file.name)) { $('#toolFormError').text('只支持 .html / .htm 单文件工具'); return; }
        if (file.size > 2 * 1024 * 1024) { $('#toolFormError').text('文件超过 2MB 上限'); return; }
        const fd = new FormData();
        fd.append('tool_file', file);
        fd.append('name', $('#toolName').val().trim());
        fd.append('category', $('#toolCategory').val().trim());
        fd.append('description', $('#toolDesc').val().trim());
        const $btn = $(this).prop('disabled', true);
        $.ajax({
            url: NAV_SITE_URLS.toolUpload, type: 'POST', data: fd,
            processData: false, contentType: false,
            beforeSend: xhr => xhr.setRequestHeader('X-CSRFToken', csrf()),
            success: function() { location.reload(); },
            error: function(xhr) {
                $btn.prop('disabled', false);
                $('#toolFormError').text((xhr.responseJSON && xhr.responseJSON.message) || '上传失败');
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
            title: '删除工具「' + String($btn.data('name') || '') + '」？',
            body: '文件会从库里一起移除，删掉不能恢复。',
            danger: true,
            confirmLabel: '删除',
            onOk: function() {
                const $card = $btn.closest('[data-site-item]');
                $.ajax({
                    url: NAV_SITE_URLS.toolDelete, type: 'POST', contentType: 'application/json',
                    data: JSON.stringify({id: $btn.data('id')}),
                    beforeSend: xhr => xhr.setRequestHeader('X-CSRFToken', csrf()),
                    success: function() {
                        $card.remove();
                        if (!$('#toolsGrid [data-site-item]').length) {
                            $('#toolsGrid').html('<div class="col-12 text-muted small">还没有工具，点右上角"上传 HTML 工具"。</div>');
                        }
                        showToast('工具已删除');
                    },
                    error: () => showToast('删除失败')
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
        navLinkIndexPromise = fetch(url, {credentials: 'same-origin', headers: {'Accept': 'application/json'}})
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
            .catch(function (err) { navLinkIndexPromise = null; throw err; });
        return navLinkIndexPromise;
    };

    // 齿轮快捷下拉明暗只留「跟随系统」：manual 固定浅色，深色去选对应皮肤；旧值 light/dark 迁移在 base.html 首帧前脚本。
    const NAV_CM_KEY = 'navColorMode';
    function navCmGet() {
        return localStorage.getItem(NAV_CM_KEY) === 'manual' ? 'manual' : 'auto';
    }
    function navPaintColorMode() {
        $('#setColorModeAuto').prop('checked', navCmGet() === 'auto');
    }
    $('#setColorModeAuto').on('change', function() {
        const on = this.checked;
        localStorage.setItem(NAV_CM_KEY, on ? 'auto' : 'manual');
        if (window.navSetColorMode) window.navSetColorMode(on ? 'auto' : 'manual');   // 真正切 data-bs-theme 在 base.html 的早期脚本里
        applyNavAccent(localStorage.getItem('navAccent') || '');                      // 主题色是明暗双档,切完要重算
        navPaintColorMode();
    });
    navPaintColorMode();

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
        const val = localStorage.getItem(key) === 'center' ? 'center' : 'drawer';
        paint(val);
        $('#navSetFormGroup').on('click', '.btn', function() {
            const v = String($(this).data('set-form')) === 'center' ? 'center' : 'drawer';
            localStorage.setItem(key, v);
            paint(v);
        });
    })();

    // 快捷下拉底部「全部设置 →」:先收起下拉,再打开右侧抽屉(抽屉里是原来的完整设置面板,含内置站点维护)
    $('#navOpenAllSettings').on('click', function() {
        $('#navQuickSettingsMenu').removeClass('show');
        $('#navSettingsToggle').attr('aria-expanded', 'false');
        bootstrap.Offcanvas.getOrCreateInstance(document.getElementById('navSettingsMenu')).show();
    });

    // ===== 快捷设置:三段可点折叠(2026-12-18 瘦身:移出背景特效/分栏细节/布局预设) =====
    function navQuickSecCollapseInit() {
        const MENU = document.getElementById('navQuickSettingsMenu');
        if (!MENU) return;
        const KEY = 'navQuickSecCollapsed';
        const DEFAULT_COLLAPSED = [];
        const T = function (zh) { return (window.NavI18n && NavI18n.t) ? NavI18n.t(zh) : zh; };
        function readSet() {
            try {
                const raw = localStorage.getItem(KEY);
                if (raw === null) return new Set(DEFAULT_COLLAPSED);
                const arr = JSON.parse(raw);
                return new Set(Array.isArray(arr) ? arr : DEFAULT_COLLAPSED);
            } catch (e) { return new Set(DEFAULT_COLLAPSED); }
        }
        function saveSet(s) { try { localStorage.setItem(KEY, JSON.stringify([...s])); } catch (e) {} }
        const collapsed = readSet();
        function makeHead(text, cls) {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = cls;
            b.innerHTML = '<span></span><i class="fas fa-chevron-down"></i>';
            b.firstChild.textContent = T(text);
            return b;
        }
        function bindFold(host, head, key) {
            head.addEventListener('click', function () {
                const on = !host.classList.contains('is-collapsed');
                host.classList.toggle('is-collapsed', on);
                if (on) collapsed.add(key); else collapsed.delete(key);
                saveSet(collapsed);
            });
            if (collapsed.has(key)) host.classList.add('is-collapsed');
        }
        const secs = Array.prototype.slice.call(MENU.querySelectorAll('.nav-quick-sec'));
        const SEC_KEYS = ['look', 'layout', 'showhide'];
        secs.forEach(function (sec, i) {
            if (sec.dataset.quickFold === '1') return;
            const h = sec.querySelector('.form-text.small.mb-1');
            if (!h) return;
            const key = SEC_KEYS[i] || ('sec' + i);
            const head = makeHead(h.textContent.trim(), 'nav-quick-sec-h');
            h.replaceWith(head);
            const body = document.createElement('div');
            body.className = 'nav-quick-sec-body';
            while (head.nextSibling) body.appendChild(head.nextSibling);
            sec.appendChild(body);
            sec.dataset.quickFold = '1';
            bindFold(sec, head, key);
        });
        const look = secs[0];
        const skin = look && look.querySelector('.nav-skin-box');
        const skinBody = look && look.querySelector('.nav-quick-sec-body');
        if (skin && skinBody && skin.parentNode !== skinBody) skinBody.appendChild(skin);
    }
    navQuickSecCollapseInit();
    [0, 600, 1500].forEach(function (t) { setTimeout(navQuickSecCollapseInit, t); });

    // 旧版本曾把齿轮挪到角落;模板每页重建 #navSettingsWrap,这里只清残留定位类。
    (function resetSettingsWrap() {
        const wrap = document.getElementById('navSettingsWrap');
        if (!wrap) return;
        wrap.classList.remove('nav-settings-dock', 'nav-settings-dock--bl', 'nav-settings-dock--br');
    })();

    // ===== P1 导航链路：只消费已渲染 DOM，零网络；滚动高亮唯一真相是 navTocSpy/nav-ux 写的 .active，这里观察派生 Tabs/胶囊/面包屑 =====
    const navSpyDependentSync = [];
    // #navGroups 子树重渲染(筛选/搜索/切分类替换卡片)后的派生重跑钩子;
    // 复用 R-16 同一个 MutationObserver,不另起第二套观察器。
    const navGroupsMutateSync = [];
    navGroupsMutateSync.push(navSyncTocQuick);

    // 当前被目录高亮的链接(可能是大类 / 二级 / 三级)
    function navActiveTocLink() {
        return document.querySelector('#navToc .toc-scroll a.active') || null;
    }
    // 由高亮链接反推所属大类锚点(二级 / 三级链接回挂到其 .toc-item 的大类行链接)
    function tocLinkGroupAnchor(a) {
        if (!a) return '';
        const item = a.closest('.toc-item');
        const rowA = item ? item.querySelector(':scope > .toc-row a') : null;
        const href = (rowA || a).getAttribute('href') || '';
        return href.charAt(0) === '#' ? href : '';
    }
    // 锚点定位:补偿顶栏 + 吸顶分组条高度;CSS 既有 scroll-margin-top 仍兜底
    function navAnchorOffset() {
        let h = 0;
        const bar = document.querySelector('.nav-topbar');
        if (bar) h += bar.getBoundingClientRect().height;
        const tabs = document.getElementById('navGroupTabs');
        if (tabs) h += tabs.getBoundingClientRect().height;
        return h + 8;
    }
    function navScrollToAnchor(target) {
        const el = typeof target === 'string' ? document.querySelector(target) : target;
        if (!el) return;
        const top = el.getBoundingClientRect().top + window.scrollY - navAnchorOffset();
        window.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
    }

    // ----- R-12 顶部分类溢出 More:横滚条可用宽 vs 子项总宽,溢出项移入 More 下拉 -----
    function initCatStrip() {
        const $strip = $('#navCatStrip');
        if (!$strip.length) return;
        const $scroll = $('#navCatStripScroll');
        const $menu = $('#navCatMoreMenu');
        const $wrap = $('#navCatMoreWrap');
        const $btn = $('#navCatMoreBtn');
        let lastSig = '';
        // 每次测量前重新查询清单:横滚条内 + More 菜单内的真实 chip 都纳入,
        // 按 data-cat-target 去重;#navCatMoreBtn 自身带 nav-cat-chip 类,必须排除。
        function queryChips() {
            const seen = new Set();
            const out = [];
            $scroll.find('.nav-cat-chip').add($menu.find('.nav-cat-chip'))
                .not('#navCatMoreBtn').each(function() {
                    if (!seen.has(this)) { seen.add(this); out.push(this); }
                });
            return out;
        }
        function inMenu(el) { return $menu.length && $.contains($menu[0], el); }
        function measure() {
            const chips = queryChips();
            // 2026-11-23:分类条只服务窄屏。桌面上它和吸顶 #navGroupTabs 会并排出现,
            // 分类标题上方因此叠了两条一模一样的分类名;单分类时两套都没有导航价值。
            const narrow = window.matchMedia('(max-width: 991.98px)').matches;
            const visible = chips.filter(function(el) { return el.getClientRects().length > 0; });
            if (!narrow || visible.length < 2) { $strip.addClass('d-none'); return; }
            $strip.removeClass('d-none');
            const avail = $scroll[0].clientWidth;
            const gap = parseFloat(getComputedStyle($scroll[0]).columnGap) ||
                        parseFloat(getComputedStyle($scroll[0]).gap) || 8;
            let used = 0, overflow = false;
            const plan = visible.map(function(el) {
                const w = el.getBoundingClientRect().width; // 每帧实测,避免尺寸变化后读陈旧缓存
                if (!overflow && used + w > avail) overflow = true;
                if (!overflow) used += w + gap;
                return { el: el, menu: overflow, target: el.dataset.catTarget || '' };
            });
            const sig = plan.map(function(p) {
                return (p.menu ? 'M' : 'S') + '|' + p.target;
            }).join(';');
            if (sig === lastSig) return; // 布局签名一致:自家移动不二次写入,防自激
            plan.forEach(function(p) {
                const el = p.el;
                const $clone = $menu.find('.dropdown-item').filter(function() {
                    return $(this).data('cat-target') === p.target;
                });
                const parked = inMenu(el);
                if (p.menu && !parked) { $menu.append(el); $clone.addClass('d-none'); }
                else if (!p.menu && parked) { $scroll.append(el); $clone.removeClass('d-none'); }
                else if (!p.menu) { $clone.removeClass('d-none'); }
                else { $clone.addClass('d-none'); }
            });
            const $more = $wrap.length ? $wrap : $btn;
            $more.toggleClass('d-none', !overflow);
            lastSig = sig;
        }
        function jump(el) {
            const target = String($(el).data('cat-target') || '');
            if (target) navScrollToAnchor(target);
        }
        $scroll.on('click', '.nav-cat-chip', function() { jump(this); });
        $menu.on('click', '.nav-cat-chip, .dropdown-item', function() { jump(this); });
        navResizeHooks.push(measure);
        navCatNavRefreshHooks.push(measure);
        // 运行时增删 chip:子树 childList 变化经 rAF 合并后重算;自家移动幂等 + 签名比对,不构成循环。
        if (window.MutationObserver) {
            let raf = 0;
            function schedule() {
                if (raf) return;
                raf = requestAnimationFrame(function() { raf = 0; measure(); });
            }
            const mo = new MutationObserver(schedule);
            mo.observe($scroll[0], { childList: true, subtree: true });
            if ($menu[0]) mo.observe($menu[0], { childList: true, subtree: true });
        }
        measure();
    }

    // ----- R-13 吸顶分组 Tabs:点击定位 + 滑块跟随;高亮由目录 spy 的 active 派生 -----
    function initGroupTabs() {
        const $tabs = $('#navGroupTabs');
        if (!$tabs.length) return;
        const $slider = $('#groupTabsSlider');
        const $allTabs = $tabs.find('.group-tab');
        if (!$allTabs.length) return;
        function moveSlider(tabEl) {
            if (!$slider.length) return;
            if (!tabEl) { $slider.css('transform', 'translateX(0px)'); return; }
            $slider.css({ width: tabEl.offsetWidth + 'px',
                          transform: 'translateX(' + tabEl.offsetLeft + 'px)' });
        }
        function setActive($tab) {
            $tabs.find('.group-tab').removeClass('active');
            if ($tab && $tab.length) {
                $tab.addClass('active');
                moveSlider($tab[0]);
                $tab[0].scrollIntoView({ block: 'nearest', inline: 'nearest' });
            } else {
                moveSlider(null);
            }
        }
        $tabs.on('click', '.group-tab', function() {
            const $t = $(this);
            setActive($t);
            const target = String($t.data('group-target') || '');
            if (target) navScrollToAnchor(target);
        });
        function syncFromSpy() {
            const groupHref = tocLinkGroupAnchor(navActiveTocLink());
            const $t = $tabs.find('.group-tab').filter(function() {
                return String($(this).data('group-target')) === groupHref;
            });
            setActive($t);
        }
        syncFromSpy();
        navSpyDependentSync.push(syncFromSpy);
        // 2026-11-23:只在桌面且可见分组 ≥2 时露出;窄屏由分类条负责,避免两套分类名叠加
        function refresh() {
            const wide = window.matchMedia('(min-width: 992px)').matches;
            const visible = $allTabs.filter(function() { return this.getClientRects().length > 0; });
            if (!wide || visible.length < 2) { $tabs.addClass('d-none'); return; }
            $tabs.removeClass('d-none');
            const $active = $tabs.find('.group-tab.active');
            if ($active.length) moveSlider($active[0]);
        }
        refresh();
        navResizeHooks.push(refresh);
        navCatNavRefreshHooks.push(refresh);
    }

    // ----- R-09 二级胶囊:按当前一级分类的二级分类填充;点击 / 横滚联动 + aria-current -----
    // 抽屉开合复用既有 offcanvas 钩子(tocCloseDrawer / #navTocBackdrop),本函数不另写开关;无持久化键。
    function initSubCapsule() {
        const $cap = $('#navSubCapsule');
        if (!$cap.length) return;
        let lastGroupId = '';
        function setCurrent($el) {
            $cap.find('.nav-sub-capsule').removeAttr('aria-current');
            if ($el && $el.length) $el.attr('aria-current', 'true');
        }
        // 标题取文本节点,剔除数量徽章(.text-muted / .badge / 计数节点)与 R-19 入口按钮,不带数字/按钮文案进胶囊
        function titleText(titleEl) {
            const clone = titleEl.cloneNode(true);
            clone.querySelectorAll('.text-muted, .badge, .toc-num, [class*="count"], .nav-sub-enter').forEach(function(n) { n.remove(); });
            return clone.textContent.trim();
        }
        // R-20 深:块对应的完整 subcat 串取 data-collapse-id 首段斜杠之后;三级 leaf 的末段含「父 / 子」。
        // 模型仍是扁平 NavSite.subcat,层级仅为串内分隔符约定(views_nav_check NAV_SUBCAT_SEPS),不改模型。
        function subcatFull(bl) {
            const cid = String(bl.dataset.collapseId || '');
            const slash = cid.indexOf('/');
            const rest = slash >= 0 ? cid.slice(slash + 1).trim() : '';
            if (rest) return rest;
            const titleEl = bl.querySelector('.nav-sub-title, .nav-sub2-title');
            return titleText(titleEl || bl);
        }
        // 按「 / 」或「 > 」（两侧带空格，与后端 NAV_SUBCAT_SEPS 同口径）拆层级；胶囊只显示最后一段，父级由面包屑承担。
        function splitDepth(txt) {
            const s = (txt || '').trim();
            if (!s) return [];
            return s.split(/\s+[\/>]\s+/).map(function(x) { return x.trim(); }).filter(Boolean);
        }
        function groupFromAnchor(href) {
            if (!href) return null;
            const el = document.getElementById(String(href).slice(1));
            return el && el.classList.contains('nav-cat') ? el : null;
        }
        // 只取当前一级分类下可见且带卡片的二级块;直属站块(data-collapse-id 末段为空)跳过;
        // 筛选/搜索后整块被隐藏或卡片全部藏起的块也不进胶囊,不留空壳。
        function subBlocks(groupEl) {
            if (!groupEl) return [];
            return Array.from(groupEl.querySelectorAll('.nav-sub[id^="navSub"], .nav-sub2[id^="navSub"]')).filter(function(bl) {
                const parts = String(bl.dataset.collapseId || '').split('/');
                if (parts.length < 2 || !parts[1]) return false;
                if (bl.style.display === 'none' || getComputedStyle(bl).display === 'none') return false;
                const items = bl.querySelectorAll('[data-site-item]');
                const probe = items.length ? items : bl.querySelectorAll('.site-card');
                return Array.from(probe).some(function(c) {
                    return c.style.display !== 'none' && getComputedStyle(c).display !== 'none';
                });
            });
        }
        function render(groupEl, activeHref) {
            // 重渲染 / 高亮丢失时沿用上次分组;分组本身已不存在才回退空态
            if (!groupEl && lastGroupId) groupEl = document.getElementById(lastGroupId);
            const subs = subBlocks(groupEl);
            const prevTarget = $cap.find('.nav-sub-capsule[aria-current="true"]').data('capsule-target') || '';
            $cap.empty();
            if (!subs.length) { $cap.addClass('d-none'); if (!document.getElementById(lastGroupId)) lastGroupId = ''; return; }
            subs.forEach(function(bl) {
                const full = subcatFull(bl);
                const parts = splitDepth(full);
                const short = parts.length > 1 ? parts[parts.length - 1] : parts[0];
                const $btn = $('<button type="button" class="nav-sub-capsule">')
                    .attr('data-capsule-target', bl.id)
                    .attr('title', full);
                $('<span class="nav-sub-capsule-seg"></span>').text(short || full).appendTo($btn);
                $btn.appendTo($cap);
            });
            $cap.removeClass('d-none');
            lastGroupId = groupEl ? groupEl.id : '';
            let $c = $cap.find('.nav-sub-capsule').filter(function() {
                return String($(this).data('capsule-target')) === activeHref;
            });
            if (!$c.length && prevTarget) {
                $c = $cap.find('.nav-sub-capsule').filter(function() {
                    return String($(this).data('capsule-target')) === prevTarget;
                });
            }
            setCurrent($c);
            if ($c.length) $c[0].scrollIntoView({ block: 'nearest', inline: 'nearest' });
        }
        function activeGroupEl() {
            // R-19 过滤态:胶囊跟随被过滤的二级块所属大类,不被滚动 spy 的漂移高亮带空(与过滤态并存)
            const filtered = document.querySelector('.is-sub-filter-target');
            if (filtered) { const fc = filtered.closest('.nav-cat'); if (fc) return fc; }
            const a = navActiveTocLink();
            const g = groupFromAnchor(tocLinkGroupAnchor(a));
            if (g) return g;
            if (lastGroupId) { const lg = document.getElementById(lastGroupId); if (lg) return lg; }
            return document.querySelector('#navGroups > .nav-cat:not([style*="display: none"])') || null;
        }
        function syncFromSpy() {
            const a = navActiveTocLink();
            render(activeGroupEl(), a ? (a.getAttribute('href') || '') : '');
        }
        $cap.on('click', '.nav-sub-capsule', function() {
            const $c = $(this);
            setCurrent($c);
            const target = String($c.data('capsule-target') || '');
            if (!target) return;
            const bl = document.getElementById(target);
            // 折叠态先展开:摘 is-collapsed 与箭头 rot,再定位
            if (bl && bl.classList.contains('is-collapsed')) {
                bl.classList.remove('is-collapsed');
                const chev = bl.querySelector('.cheve');
                if (chev) chev.classList.remove('rot');
            }
            navScrollToAnchor(target);
            // 窄屏抽屉开着时,点胶囊定位后复用既有关闭钩子收起;桌面推开式不动
            if (window.innerWidth < 992 && $('.nav-hub').hasClass('toc-open')) tocCloseDrawer();
        });
        syncFromSpy();
        navSpyDependentSync.push(syncFromSpy);
        // 重渲染后重跑派生:保留 aria-current,目标块已不存在则随空壳一并移除
        navGroupsMutateSync.push(syncFromSpy);
    }

    // ----- R-19 二级子页入口:前端过滤态(只看某二级块);清除恢复;与 R-13 Tabs / R-09 胶囊并存 -----
    // 纯前端:零请求、无持久化键;显隐走 .nav-hub 类名 + 块级标记类,不写内联 display,不动既有搜索/折叠样式。
    function initSubFilter() {
        const $bar = $('#navSubFilterBar');
        if (!$bar.length) return;
        const $hub = $('.nav-hub');
        const $groups = $('#navGroups');
        let activeId = '';

        function blockName(bl) {
            const titleEl = bl.querySelector('.nav-sub-title, .nav-sub2-title');
            const clone = (titleEl || bl).cloneNode(true);
            clone.querySelectorAll('.text-muted, .badge, .toc-num, [class*="count"], .nav-sub-enter').forEach(function(n) { n.remove(); });
            return clone.textContent.trim();
        }
        function catName(catEl) {
            const nm = catEl ? catEl.querySelector('.nav-cat-name') : null;
            return nm ? nm.textContent.trim() : (catEl ? String(catEl.dataset.collapseId || '') : '');
        }
        function applyFilter(bl) {
            if (!bl) return;
            activeId = bl.id;
            const cat = bl.closest('.nav-cat');
            // 折叠态先展开:摘 is-collapsed 与箭头 rot,与胶囊点击同口径
            if (bl.classList.contains('is-collapsed')) {
                bl.classList.remove('is-collapsed');
                const chev = bl.querySelector('.cheve');
                if (chev) chev.classList.remove('rot');
            }
            $groups.find('.is-sub-filter-cat').removeClass('is-sub-filter-cat');
            $groups.find('.is-sub-filter-target').removeClass('is-sub-filter-target');
            if (cat) cat.classList.add('is-sub-filter-cat');
            bl.classList.add('is-sub-filter-target');
            $bar.find('.nav-sub-filter-crumb-cat').text(catName(cat));
            $bar.find('.nav-sub-filter-crumb-sub').text(blockName(bl));
            $hub.addClass('nav-sub-filter-on');
            $bar.removeClass('d-none');
            navScrollToAnchor(bl);
        }
        function clearFilter() {
            activeId = '';
            $hub.removeClass('nav-sub-filter-on');
            $groups.find('.is-sub-filter-cat').removeClass('is-sub-filter-cat');
            $groups.find('.is-sub-filter-target').removeClass('is-sub-filter-target');
            $bar.find('.nav-sub-filter-crumb-cat').text('');
            $bar.find('.nav-sub-filter-crumb-sub').text('');
            $bar.addClass('d-none');
        }
        // 捕获阶段拦点击:先于 .nav-hub 上的 .collapsible 委托(stars-filter.js)拦截,
        // stopPropagation 阻止冒泡到折叠标题,入口按钮不触发折叠切换。
        document.addEventListener('click', function(e) {
            const btn = e.target && e.target.closest ? e.target.closest('.nav-sub-enter') : null;
            // 改名笔也带 .nav-sub-enter 的样式类,但不是「只看该二级」入口:放给它自己的委托。
            if (!btn || btn.hasAttribute('data-sub-act')) return;
            e.preventDefault();
            e.stopPropagation();
            const id = String(btn.dataset.subEnter || '');
            const bl = id ? document.getElementById(id.slice(1)) : null;
            applyFilter(bl);
        }, true);
        $bar.on('click', '.nav-sub-filter-clear', function(e) {
            e.preventDefault();
            clearFilter();
        });
        // 与 R-12 分类条 / R-13 Tabs / R-09 胶囊并存:点向过滤范围外的块时先退出过滤态,避免落到隐藏块
        $(document).on('click', '.group-tab, .nav-cat-chip, .nav-sub-capsule', function() {
            if (!activeId) return;
            const raw = String($(this).data('group-target') || $(this).data('cat-target') ||
                                $(this).data('capsule-target') || '');
            if (!raw) return;
            const target = raw.charAt(0) === '#' ? raw.slice(1) : raw;
            const bl = document.getElementById(target);
            if (bl && !bl.classList.contains('is-sub-filter-target') &&
                !bl.closest('.is-sub-filter-target')) clearFilter();
        });
    }

    // ----- R-16 面包屑:由目录当前激活项派生层级;guest 态同套节点只读渲染 -----
    function paintNavCrumb(a) {
        const $crumb = $('#navCrumb');
        if (!$crumb.length) return;
        let $list = $crumb.find('ol').first();
        if (!$list.length) { $list = $('<ol class="nav-crumb-list"></ol>').appendTo($crumb); }
        $list.empty();
        if (!a) { $crumb.addClass('d-none').attr('aria-hidden', 'true'); return; }
        const item = a.closest('.toc-item');
        const rowA = item ? item.querySelector(':scope > .toc-row a') : null;
        const levels = [];
        const isSub3 = a.classList.contains('toc-sub3');
        const isSub = a.classList.contains('toc-sub');
        if (rowA && rowA !== a) levels.push(rowA);
        if (isSub3) {
            const subs3 = a.closest('.toc-subs3');
            const subA = subs3 ? subs3.parentElement.querySelector(':scope > a.toc-sub') : null;
            if (subA) levels.push(subA);
        }
        if (isSub || isSub3) levels.push(a);
        else if (rowA) levels.push(rowA);
        else levels.push(a);
        function crumbText(link) {
            const src = link.querySelector('.text-truncate') || link;
            const clone = src.cloneNode(true);
            clone.querySelectorAll('.toc-num, .badge, .toc-count, .count, [class*="count"]').forEach(function(n) { n.remove(); });
            return clone.textContent.trim();
        }
        // 2026-12-05:一层面包屑(只有当前大类)和紧随其后的分类标题完全重复,看着像一条
        // 没计数的空标题;至少两级(大类/二级或三级)才显示。拿不到层级同样隐藏。
        if (levels.length < 2) {
            $crumb.addClass('d-none').attr('aria-hidden', 'true');
            return;
        }
        levels.forEach(function(link, i) {
            const li = document.createElement('li');
            li.className = 'nav-crumb-item';
            if (i === levels.length - 1) li.setAttribute('aria-current', 'page');
            li.textContent = crumbText(link);
            $list[0].appendChild(li);
        });
        $crumb.removeClass('d-none').attr('aria-hidden', 'false');
    }
    function initNavCrumb() {
        if (!$('#navCrumb').length) return;
        function syncFromSpy() { paintNavCrumb(navActiveTocLink()); }
        syncFromSpy();
        navSpyDependentSync.push(syncFromSpy);
    }

    // ----- R-16 加载环:首绘 / 既有筛选重渲染前后切显隐;不新拉数据、不发请求 -----
    function initNavLoadRing() {
        const $ring = $('#navLoadRing');
        if (!$ring.length) return;
        let hideTimer = 0;
        function show() { $ring.removeClass('d-none'); }
        function hide() { $ring.addClass('d-none'); }
        show();
        function hideOnReady() { if (hideTimer) clearTimeout(hideTimer); hideTimer = setTimeout(hide, 120); }
        if (document.readyState === 'complete') hideOnReady();
        else window.addEventListener('load', hideOnReady);
        // 既有筛选 / 排序 / 标签重渲染只回写卡片内联 display(本地 DOM,不走网络);
        // 观察该产物批量收尾后收环。stars-filter 未暴露完成回调,这里只观察既有 DOM 变化。
        if (window.MutationObserver) {
            const groups = document.getElementById('navGroups');
            if (groups) {
                new MutationObserver(function() {
                    show();
                    if (hideTimer) clearTimeout(hideTimer);
                    hideTimer = setTimeout(hide, 120);
                    // 子树重渲染后重跑派生视图(胶囊等);复用本观察器,不另起第二套
                    navGroupsMutateSync.forEach(function(fn) { if (typeof fn === 'function') fn(); });
                }).observe(groups, { attributes: true, attributeFilter: ['style'], childList: true, subtree: true });
            }
        }
    }

    // 卡片简介:数据里常见「Anthropic 对话,当前…」这种中文后接半角逗号的写法,
    // 展示时统一成「 · 」;只动中文后紧跟内容的逗号,英文逗号/千分位不碰。
    function navTidyDescriptions(root) {
        // 只看还没处理过的简介:懒加载/筛选时 MutationObserver 会频繁触发,全量扫描 2000 张卡没有必要。
        $(root || document).find('.site-desc:not([data-nav-pretty-desc]), .site-meta:not([data-nav-pretty-desc])').each(function() {
            const $el = $(this);
            const raw = $el.text();
            const pretty = raw.replace(/([\u4e00-\u9fff]),\s*(?=\S)/g, '$1 · ');
            if (pretty !== raw) $el.text(pretty);
            $el.attr('data-nav-pretty-desc', '1');
        });
    }
    navTidyDescriptions();
    navGroupsMutateSync.push(function() { navTidyDescriptions(); });

    // ----- R-16 开发态测试钩子:仅 ?navTest=1 挂载;无网络请求、不写存储、无参数访问零差异 -----
    function initP1TestHooks() {
        if (!/[?&]navTest=1(&|$)/.test(location.search)) return;
        const $ring = $('#navLoadRing');
        let emptySnapshot = null;
        window.NavP1TestHooks = {
            showRing: function() { $ring.removeClass('d-none'); },
            hideRing: function() { $ring.addClass('d-none'); },
            forceEmpty: function(on) {
                const $groups = $('#navGroups > .nav-cat');
                if (on) {
                    emptySnapshot = $groups.map(function() { return this.style.display; }).get();
                    $groups.css('display', 'none');
                    $('#navNoResult').removeClass('d-none');
                } else {
                    if (emptySnapshot) {
                        $groups.each(function(i) { this.style.display = emptySnapshot[i] || ''; });
                        emptySnapshot = null;
                    }
                    $('#navNoResult').addClass('d-none');
                }
            }
        };
    }

    // 目录 spy active 变化的唯一观察口:一个 MutationObserver 驱动上面三个派生视图,
    // 不另起滚动监听、不重复算高亮。
    function initSpyDependentSync() {
        const toc = document.getElementById('navToc');
        if (!toc) return;
        function runAll() { navSpyDependentSync.forEach(function(fn) { if (typeof fn === 'function') fn(); }); }
        if (window.MutationObserver) {
            new MutationObserver(runAll).observe(toc, { subtree: true, attributes: true, attributeFilter: ['class'] });
        }
    }

    // 初始化链尾部接入(时机与 initPresetSync 同级;DOM 未落地时各 init 内部按选择器长度空转)
    initNavDescLines();
    initTocWidth();
    initCatStrip();
    initGroupTabs();
    initSubCapsule();
    initSubFilter();
    initNavCrumb();
    initNavLoadRing();
    initP1TestHooks();
    initSpyDependentSync();
    // 供设置面板「显示内置网站」开关调用:可见分组数变了,两套分类导航重算显隐
    window.navRefreshCatNav = function() {
        navCatNavRefreshHooks.forEach(function(fn) { try { fn(); } catch (e) {} });
        if (window.navSyncBuiltinTip) window.navSyncBuiltinTip();
    };

    // ===== D7 多选模式行为层：按 .ms-sel 实时计数；0 项禁用操作并同步 aria-disabled；全选标范围，>10 项经 navConfirm 二次确认 =====
    (function initBulkBehavior() {
        const ACTION_BTNS = ['#navMsGoOpen', '#navMsGoStar', '#navMsGoDel', '#navMsGoCopy',
            '#navMsGoCat', '#navMsGoTags', '#navMsGoArch'];
        let barObserver = null;
        let programmaticAll = false;
        let syncingBar = false;   // 防重入:观察器回调里改文案/属性会再触发回调,守卫断掉循环

        function selCount() { return document.querySelectorAll('.nav-hub .ms-sel').length; }
        function visibleCount() {
            return Array.prototype.filter.call(
                document.querySelectorAll('.nav-hub [data-site-item][data-id]'),
                function (c) { return c.offsetParent !== null; }
            ).length;
        }
        // 写前比对:先读回当前 DOM 值,相等直接 return,避免同值重写触发
        // #navMsBar 子树 childList 观察器再次回调形成自激循环(D7 修法①,非时间窗去重)。
        function setTextIfChanged($el, text) {
            if (!$el || !$el.length) return false;
            if ($el[0].textContent === text) return false;
            $el[0].textContent = text;
            return true;
        }
        function setAttrIfChanged($el, name, val) {
            if (!$el || !$el.length) return false;
            const el = $el[0];
            const want = val == null ? null : String(val);
            if (el.getAttribute(name) === want) return false;
            if (want == null) el.removeAttribute(name); else el.setAttribute(name, want);
            return true;
        }
        function setPropIfChanged($el, name, val) {
            if (!$el || !$el.length) return false;
            if ($el.prop(name) === val) return false;
            $el.prop(name, val);
            return true;
        }
        function syncBar() {
            const $bar = $('#navMsBar');
            if (!$bar.length || syncingBar) return;
            syncingBar = true;
            try {
            const n = selCount();
            const $label = $bar.find('b.small');
            setTextIfChanged($label, '已选 ' + n + ' 项');
            const $all = $bar.find('#navMsGoAll');
            setTextIfChanged($all, '全选当前可见(' + visibleCount() + ' 项)');
            const disabled = n === 0;
            ACTION_BTNS.forEach(function (sel) {
                const $b = $bar.find(sel);
                if (!$b.length) return;
                setPropIfChanged($b, 'disabled', disabled);
                setAttrIfChanged($b, 'aria-disabled', disabled ? 'true' : 'false');
            });
            if (window.MutationObserver && !barObserver) {
                barObserver = new MutationObserver(syncBar);
                barObserver.observe($bar[0], { childList: true, subtree: true });
            }
            } finally { syncingBar = false; }
        }
    // 全选 >10 项二次确认;确认后用程序点击放行,避免再次进确认框。
        document.addEventListener('click', function (e) {
            const $all = e.target.closest ? e.target.closest('#navMsGoAll') : null;
            if (!$all) return;
            if (programmaticAll) { programmaticAll = false; return; }
            const n = visibleCount();
            if (n <= 10) return;
            e.preventDefault();
            e.stopPropagation();
            window.navConfirm({
                title: '一次选中 ' + n + ' 个站点？',
                body: '当前可见结果共 ' + n + ' 个站点,全选后可批量打开 / 收藏 / 分类 / 删除。',
                confirmLabel: '全选',
                onOk: function () { programmaticAll = true; $all.click(); }
            });
        }, true);
        // 勾选/取消后同步按钮态与计数(委托在 document,卡片与复选框都走得到)
        document.addEventListener('click', function () { requestAnimationFrame(syncBar); }, true);
        document.addEventListener('change', function () { requestAnimationFrame(syncBar); }, true);

        // 顶栏多选按钮:active / aria-pressed / aria-label 与 body.bulk-mode 同步
        function syncToggle() {
            const btn = document.getElementById('navBulkToggle');
            if (!btn) return;
            const on = document.body.classList.contains('bulk-mode');
            btn.classList.toggle('active', on);
            btn.setAttribute('aria-pressed', on ? 'true' : 'false');
            btn.setAttribute('aria-label', on ? '退出多选模式' : '批量选择');
        }
        if (window.MutationObserver) {
            new MutationObserver(syncToggle).observe(document.body,
                { attributes: true, attributeFilter: ['class'] });
        }

        // #11:并入而非覆盖 batch.js / nav-guest-batch.js 挂到同一对象的 enter/exit/isActive/
        // count/render/selectAll;这里只补视图侧的计数与同步辅助。
        window.navBulk = Object.assign(window.navBulk || {}, {
            // count 由两端闭包各自派生(主人 sel.size / 访客选中表),此处不覆盖
            visibleCount: visibleCount,
            syncBar: syncBar,
            syncToggle: syncToggle,
            // 访客内联工具条:按钮文案与多选状态保持一致(靠右布局归 CSS)
            toggleLabel: function (btn, active) {
                if (!btn) return;
                btn.textContent = active ? '退出多选' : '多选';
                btn.classList.toggle('active', !!active);
            },
            confirmBulkSelect: function (n) {
                return window.navConfirm({
                    title: '一次选中 ' + n + ' 个站点？',
                    body: '全选后可批量打开 / 收藏 / 分类 / 删除。',
                    confirmLabel: '全选'
                });
            }
        });
    })();

});


    /* 顶栏下拉点完条目即收：垫片只在点菜单外才关，一次性动作后还浮着会挡操作。 */
    document.addEventListener('click', function (e) {
        const item = e.target.closest('.nav-bar .dropdown-menu .dropdown-item');
        if (!item) return;
        const menu = item.closest('.dropdown-menu');
        if (!menu) return;
        menu.classList.remove('show');
        if (menu._uiToggle) menu._uiToggle.setAttribute('aria-expanded', 'false');
    }, false);
