/* nav-sync.js — 主人态跨端同步：星标 / 最近使用 / 偏好合并到服务端，换机登录后回拉。
   访客态（window.NAV_GUEST_MODE）整块零请求：本机存储原样保留，不读不写服务端。
   对外：window.NavSync = { push, flush, isGuest, state, prefSet, prefRemove, isPrefKey }。
   契约（后端工作线对接）：
     GET  /api/nav/sync/            → {status:'ok', rev, stars:[url...], recent:[{url,...}], prefs:{...}, conflict?}
     POST /api/nav/sync/            body {base_rev, stars?, recent?, prefs?} → 同结构 + 可能 conflict:true
   合并口径：stars 取并集；recent 按 url 去重（本机在前）；prefs 按键浅合并，本机已有值保留。
   任何网络 / 解析失败都静默降级为本机可用，不阻断页面、不弹错。 */
(function () {
    'use strict';

    // 访客闸门：与页面既有判断方式一致（base.html 访客分支置 window.NAV_GUEST_MODE = true）。
    var IS_GUEST = !!window.NAV_GUEST_MODE;

    var STARS_KEY = 'navStars';
    var RECENT_KEY = 'navRecent';
    var DEBOUNCE_MS = 1500;   // 连续星标/浏览/偏好变更合并成一次 POST，约 1.5s 防抖

    // 参与同步的偏好键白名单：只同步持久 UI 偏好；桌宠位置/问候/瞬时状态、访客本机键不同步。
    var PREF_KEYS = [
        // 明暗 / 主题皮肤 / 主色
        'navColorMode', 'navTheme', 'navCustomSkin', 'navAccent', 'navWallAccentAuto',
        // 语言
        'navLang',
        // 显隐开关
        'navShowRecent', 'navShowClock', 'navShowToc', 'navShowSearch', 'navShowWeather',
        'navShowTags', 'navShowHealth', 'navShowTools', 'navShowUrl', 'navShowActions',
        'navShowCardActions', 'navShowBuiltinCat', 'navShowEdit', 'navShowDelete',
        // 排序 / 搜索 / 打开方式
        'navSortMode', 'navSortByUsage', 'navPinyinSearch', 'navOpenMode', 'navUrlMode',
        'navSearchEngine',
        // 布局 / 密度 / 字号 / 页面宽度
        'navDensity', 'navFontScale', 'navPageWidth', 'navLayout', 'navCardDescLines',
        'navColsEven', 'navColsCount', 'navCardsCols',
        'navIconCols', 'navIconSize', 'navIconGap', 'navIconAlign',
        // 目录形态 / 样式 / 子项显隐
        'navTocMode', 'navTocStyle', 'navTocWidth', 'navTocNums', 'navTocSubs', 'navTocSub3',
        // 特效 / 时钟 / 头部
        'navFx', 'navFxStrength', 'navRipple', 'navCompactHeader',
        // 背景 / 壁纸 / 背景装饰
        'navBgSource', 'navBgSkin', 'navBgSkinFollow', 'navWallMask', 'navWallBlur',
        // 折叠 / 手风琴 / 冷置折叠
        'navAccordionMode', 'navAutoCollapseCold',
        // 桌宠开关
        'navPetOn',
        // 布局预设选择
        'navLayoutPreset'
    ];
    var PREF_SET = Object.create(null);
    PREF_KEYS.forEach(function (k) { PREF_SET[k] = 1; });

    var SYNC_URL = '/api/nav/sync/';
    var baseRev = null;
    var timer = 0;
    var inFlight = false;
    var booted = false;
    var queuedAfterBoot = false;
    var suppressPrefHook = false;   // canonical 回补期间静默写入，不触发上报

    function readIslandUrl() {
        try {
            var el = document.getElementById('navSyncUrls');
            if (el) {
                var cfg = JSON.parse(el.textContent || '{}') || {};
                if (typeof cfg.sync === 'string' && cfg.sync) return cfg.sync;
            }
        } catch (e) { /* 配置岛损坏不影响本机 */ }
        return SYNC_URL;
    }

    function lsGet(key) {
        try {
            var v = window.navStorageGet ? window.navStorageGet(key) : null;
            if (v == null) return null;
            try { return JSON.parse(v); } catch (e) { return v; }
        } catch (e) { return null; }
    }
    function lsSet(key, value) {
        try {
            localStorage.setItem(key, typeof value === 'string' ? value : JSON.stringify(value));
            return true;
        } catch (e) { return false; }
    }

    function readStars() {
        var v = lsGet(STARS_KEY);
        if (!Array.isArray(v)) return [];
        return v.map(function (u) { return String(u == null ? '' : u).trim(); }).filter(Boolean);
    }
    function writeStars(arr) { lsSet(STARS_KEY, Array.prototype.slice.call(arr)); }

    function readRecent() {
        var v = lsGet(RECENT_KEY);
        if (!Array.isArray(v)) return [];
        return v.map(function (it) {
            if (typeof it === 'string') return { url: it.trim() };
            if (it && typeof it.url === 'string') return { url: it.url.trim(), ts: it.ts, n: it.n };
            return null;
        }).filter(Boolean);
    }
    function writeRecent(arr) { lsSet(RECENT_KEY, Array.prototype.slice.call(arr)); }

    function readPrefs() {
        var out = {};
        PREF_KEYS.forEach(function (k) {
            var v = lsGet(k);
            if (v != null) out[k] = v;
        });
        return out;
    }
    // 服务端偏好只补本机缺失的键；本机已有值一律保留（本机优先，浅合并）。
    function fillPrefsFrom(serverPrefs) {
        if (!serverPrefs || typeof serverPrefs !== 'object') return;
        // 服务端回补属于 canonical 写入：不触发本机变更上报，避免把刚拉下来的偏好又回传上去。
        suppressPrefHook = true;
        try {
            PREF_KEYS.forEach(function (k) {
                if (lsGet(k) == null && serverPrefs[k] != null) lsSet(k, serverPrefs[k]);
            });
        } finally {
            suppressPrefHook = false;
        }
    }

    function csrfToken() {
        try {
            var row = document.cookie.split('; ').find(function (r) { return r.indexOf('csrftoken=') === 0; });
            if (row) return row.split('=')[1];
        } catch (e) { /* 无 cookie 时放行，服务端按未配置令牌处理 */ }
        var inp = document.querySelector('input[name=csrfmiddlewaretoken]');
        return inp ? inp.value : '';
    }

    function apiRequest(method, body) {
        var opts = {
            method: method,
            headers: { 'Accept': 'application/json' },
            credentials: 'same-origin'
        };
        if (body !== undefined) {
            opts.headers['Content-Type'] = 'application/json';
            opts.body = JSON.stringify(body);
            var token = csrfToken();
            if (token) opts.headers['X-CSRFToken'] = token;
        }
        return fetch(readIslandUrl(), opts).then(function (resp) {
            if (!resp.ok) throw new Error('sync-http-' + resp.status);
            return resp.json();
        });
    }

    // 服务端 canonical 回写本机：冲突或拉取时统一走这里，避免拿旧值再写回去把对方改动盖掉。
    function applyCanonical(data) {
        if (!data || typeof data !== 'object') return;
        if (Array.isArray(data.stars)) {
            var localStars = readStars();
            var serverStars = data.stars.map(function (u) { return String(u == null ? '' : u).trim(); }).filter(Boolean);
            var merged = localStars.concat(serverStars.filter(function (u) { return localStars.indexOf(u) < 0; }));
            writeStars(merged);
        }
        if (Array.isArray(data.recent)) {
            var localRecent = readRecent();
            var seen = {};
            var mergedRecent = [];
            localRecent.forEach(function (it) { if (it.url && !seen[it.url]) { seen[it.url] = 1; mergedRecent.push(it); } });
            data.recent.forEach(function (it) {
                var entry = typeof it === 'string' ? { url: it.trim() } : (it && it.url ? { url: String(it.url).trim() } : null);
                if (entry && entry.url && !seen[entry.url]) { seen[entry.url] = 1; mergedRecent.push(entry); }
            });
            writeRecent(mergedRecent);
        }
        fillPrefsFrom(data.prefs);
        if (data.rev != null) baseRev = data.rev;
    }

    function pull() {
        return apiRequest('GET').then(function (data) {
            applyCanonical(data);
        }).catch(function () { /* 静默降级：本机数据照常可用 */ });
    }

    function push() {
        if (IS_GUEST) return Promise.resolve();
        if (inFlight) { queuedAfterBoot = true; return Promise.resolve(); }
        inFlight = true;
        var payload = {
            base_rev: baseRev == null ? 0 : baseRev,
            stars: readStars(),
            recent: readRecent(),
            prefs: readPrefs()
        };
        return apiRequest('POST', payload).then(function (data) {
            inFlight = false;
            // conflict:true 表示提交时本机 base_rev 已落后：以服务端 canonical 合并回本机。
            if (data && data.conflict) applyCanonical(data);
            else if (data && data.rev != null) baseRev = data.rev;
            if (queuedAfterBoot) { queuedAfterBoot = false; schedulePush(); }
        }).catch(function () {
            inFlight = false;
            queuedAfterBoot = false;   // 失败不堆队列，下一次变更再试
        });
    }

    function schedulePush() {
        if (IS_GUEST) return;
        if (timer) clearTimeout(timer);
        timer = setTimeout(function () { timer = 0; push(); }, DEBOUNCE_MS);
    }

    // 偏好写入集中挂钩：白名单键被任意脚本（theme.js / nav-skins.js / nav-sites.js /
    // nav-presets.js 等）写 localStorage 后，统一在这里防抖上报，分散 setter 不必各自调用 push。
    // 非白名单键（星标 / 最近使用 / 服务端回补）不触发，避免回环；包装失败（隐私模式/沙盒
    // 不可写）时退回各入口显式调用 NavSync.push()。
    function installPrefStorageHook() {
        var store = null;
        try { store = window.localStorage; } catch (e) { return; }
        if (!store || typeof store.setItem !== 'function') return;
        try {
            var origSet = store.setItem.bind(store);
            var origRemove = store.removeItem.bind(store);
            store.setItem = function (key, value) {
                origSet(key, value);
                if (!suppressPrefHook && PREF_SET[key]) schedulePush();
            };
            store.removeItem = function (key) {
                origRemove(key);
                if (!suppressPrefHook && PREF_SET[key]) schedulePush();
            };
        } catch (e) { /* 包装不可用：显式调用路径兜底 */ }
    }

    // 偏好写入辅助：写盘后自动走上面的挂钩防抖上报；调用方无需自己判断白名单。
    function prefSet(key, value) { lsSet(key, value); }
    function prefRemove(key) {
        try { localStorage.removeItem(key); } catch (e) { /* 隐私模式静默 */ }
    }

    // 别的标签页改了星标/最近/偏好：storage 事件只在其它标签触发，这边防抖后合并上去。
    window.addEventListener('storage', function (e) {
        if (!e || !e.key) return;
        if (e.key === STARS_KEY || e.key === RECENT_KEY || PREF_SET[e.key]) schedulePush();
    });

    function boot() {
        if (booted) return;
        booted = true;
        if (IS_GUEST) return;
        pull().then(function () {
            if (queuedAfterBoot) { queuedAfterBoot = false; schedulePush(); }
        });
    }

    window.NavSync = {
        push: schedulePush,        // 变更后调用：防抖合并上报（偏好快照在防抖回调时才读 localStorage，拿到的是最新值）
        flush: push,               // 立即上报（退出页/手动触发用）
        isGuest: function () { return IS_GUEST; },
        state: function () { return { baseRev: baseRev, guest: IS_GUEST }; },
        prefSet: prefSet,          // 写偏好键并触发防抖上报
        prefRemove: prefRemove,    // 删除偏好键并触发防抖上报
        isPrefKey: function (key) { return !!PREF_SET[key]; }
    };

    installPrefStorageHook();

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', boot, { once: true });
    } else {
        boot();
    }
})();
