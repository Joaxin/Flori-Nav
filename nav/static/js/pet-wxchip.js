/* 桌宠天气底座（拆自 pet-weather.js，2026-12-26）：实况数据层 + 搜索框右侧天气胶囊，随桌宠链先加载。
   天气气泡 / 天气卡片 / 预警巡检 / 导航推荐 / 每日英语留在 pet-weather.js，用到时才按需拉取。 */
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
        } catch (e) { /* 取不到词典就中文回退 */ }
        return i18nApply(zh, vars);
    }
    const PET_AI_URLS = (() => { try { return JSON.parse(document.getElementById('navPetAiUrls').textContent) || {}; } catch (e) { return {}; } })();

    // 天气实况走本服务端代理（气象局优先、Open-Meteo 兜底、缓存 10 分钟），前端不直连上游。
    // 天气前端状态层(2026-12-18):
    //  - 多城市快照存 localStorage(navPetWxCacheV2)，按坐标最多留 PET_WX_CACHE_MAX 城；
    //  - 同城市单在途；切城后旧响应丢弃；先缓存后后台刷新，30 分钟内新鲜、12 小时内可顶旧值。
    const PET_WX_LS = 'navPetWxCacheV2';
    const PET_WX_FRESH_MS = 30 * 60000;
    const PET_WX_STALE_MS = 12 * 3600000;
    const PET_WX_CACHE_MAX = 6;
    let petWxInflight = {};   // cacheKey → 在途 Promise:同一城市只允许一个在途请求
    function petWxMapRead() {
        try {
            const m = JSON.parse(window.navStorageGet(PET_WX_LS) || 'null');
            return (m && typeof m === 'object' && !Array.isArray(m)) ? m : {};
        } catch (e) { return {}; }
    }
    function petWxMapWrite(m) {
        try { localStorage.setItem(PET_WX_LS, JSON.stringify(m)); } catch (e) { /* 存不了就算了 */ }
    }
    function petWeatherCacheRead(key) {
        const c = petWxMapRead()[key];
        // 只认带时间戳的条目(防旧版本/手改脏数据)
        if (!c || typeof c !== 'object' || typeof c.t !== 'number') return null;
        return c;
    }
    function petWeatherCacheWrite(key, snap) {
        if (!key) return;
        const m = petWxMapRead();
        m[key] = snap;
        // 超量按时间从旧到新裁:只留最近用过的几个城市
        const keys = Object.keys(m).sort(function(a, b) { return (m[b].t || 0) - (m[a].t || 0); });
        for (let i = PET_WX_CACHE_MAX; i < keys.length; i++) delete m[keys[i]];
        petWxMapWrite(m);
    }
    // 缓存键:有坐标就按坐标(0.01° 精度),没坐标按城市名 —— IP 定位和手动选城不会互相串
    function petWxKey(p) {
        if (petGeoValid(p)) return petGeoNum(p.lat).toFixed(2) + ',' + petGeoNum(p.lon).toFixed(2);
        return String((p && p.name) || window.navStorageGet('navPetCity') || '广州').trim() || '广州';
    }
    function petWeatherFromServer(city, lat, lon, placeLabel, geo, cacheKey, fresh) {
        if (!petGeoValid({lat: lat, lon: lon})) return Promise.reject(new Error('bad coords'));
        const key = cacheKey || petWxKey({ lat: lat, lon: lon });
        const silent = !!(geo && geo.quiet);   // 搜索框右侧胶囊静默刷新:只落缓存不弹气泡(P21)
        // 手动刷新(fresh)不搭在途便车:要的就是重新打一次;普通调用仍单在途防重复
        if (!fresh && petWxInflight[key]) return petWxInflight[key];   // 同一城市单在途:重复调用不再打上游
        const q = '?lat=' + petGeoNum(lat) + '&lon=' + petGeoNum(lon) + '&name=' + encodeURIComponent(city || '')
            + (fresh ? '&fresh=1' : '');
        const p = petFetchJson(PET_AI_URLS.weather + q, 16000)
            .then(function(res) {
                const wx = res && res.weather;
                if (!res || res.status !== 'ok' || !wx) throw new Error('no weather');
                const rawTemp = petGeoNum(wx.temp);
                if (!isFinite(rawTemp) || rawTemp < -60 || rawTemp > 60) throw new Error('bad temp');
                const text = wx.text || PET_WX_TEXT[wx.code] || '未知天象';
                const place = placeLabel || wx.place || city || T('petwx.current_location', {}, '当前位置');
                const temp = Math.round(rawTemp);
                const feels = (typeof wx.feels === 'number') ? Math.round(wx.feels) : NaN;
                const windKmh = (typeof wx.windKmh === 'number') ? Math.round(wx.windKmh) : NaN;
                const obs = String(wx.obs || '');
                const humidity = (typeof wx.humidity === 'number') ? Math.round(wx.humidity) : null;
                const stale = !!wx.stale;   // 服务端 stale-if-error 顶上的 12 小时内旧快照
                // 回来的路上切了城市/换了选择:旧城市结果直接丢,别覆盖当前页面
                if (key !== petWxKey(petGeoSaved() || {})) return;
                if (!stale) {
                    const snap = { t: Date.now(), place: place, temp: temp, feels: feels,
                                   humidity: humidity, text: text, windKmh: windKmh, obs: obs };
                    if (Array.isArray(wx.days) && wx.days.length) snap.days = wx.days;   // 七日预报留给天气卡片
                    snap.alarms = Array.isArray(wx.alarms) ? wx.alarms.slice(0, 6) : [];   // 气象预警(P3):新快照总覆盖,旧的过期不残留
                    petWeatherCacheWrite(key, snap);
                    // 天气卡片开着:实况刷新回来了顺手重画一次,并补拉还没拿到的预报(2026-12-18 P10)
                    if (petWxCardModal && petWxCardModal.classList.contains('show')) petWxCardSync();
                    petWxChipRender();   // 搜索框右侧胶囊同步(P21)
                }
                if (!silent) petWeatherShow(place, temp, feels, text, windKmh, obs, { lat: petGeoNum(lat), lon: petGeoNum(lon) }, stale);
            })
            .finally(function() { if (petWxInflight[key] === p) delete petWxInflight[key]; });
        petWxInflight[key] = p;
        return p;
    }
    // pet-weather.js 加载后把自己那份实现挂到 window；没加载时这两个入口什么都不做
    function petWeatherShow(place, temp, feels, text, windKmh, obs, geo, stale) {
        if (typeof window.NavPetWxShow === 'function') window.NavPetWxShow(place, temp, feels, text, windKmh, obs, geo, stale);
    }
    function petWxCardSync() {
        if (typeof window.NavPetWxCardSync === 'function') window.NavPetWxCardSync();
    }
    // 天气:Open-Meteo(免 key),城市可配,缓存 30 分钟
    const PET_WX_TEXT = { 0: '晴', 1: '基本晴', 2: '局部多云', 3: '阴', 45: '雾', 48: '雾凇', 51: '毛毛雨', 53: '毛毛雨', 55: '浓毛毛雨', 56: '冻毛毛雨', 57: '浓冻毛毛雨', 61: '小雨', 63: '中雨', 65: '大雨', 66: '冻雨', 67: '冻雨', 71: '小雪', 73: '中雪', 75: '大雪', 77: '雪粒', 80: '阵雨', 81: '阵雨', 82: '强阵雨', 85: '阵雪', 86: '阵雪', 95: '雷暴', 96: '雷暴冰雹', 99: '雷暴冰雹' };
    // 天气：城市解析走 api_nav_pet_geo（服务端打分消歧 + Nominatim 回落）；实况走 api_nav_pet_weather（气象局优先、Open-Meteo 兜底、10 分钟缓存）。
    function petFetchJson(url, ms) {
        const ctrl = new AbortController();
        const timer = setTimeout(function() { ctrl.abort(); }, ms || 8000);
        return fetch(url, { signal: ctrl.signal })
            .then(function(r) { return r.json(); })
            .finally(function() { clearTimeout(timer); });
    }
    function petWindBeaufort(kmh) {   // km/h → 蒲福风级(国人习惯"几级风")
        const caps = [1, 5, 11, 19, 28, 38, 49, 61, 74, 88, 102, 117];
        for (let i = 0; i < caps.length; i++) { if (kmh < caps[i]) return i; }
        return 12;
    }
    // 定位校验：统一收口本机旧值 / 省市列表 / 地名解析 / IP 定位的经纬度，过滤 NaN、越界与 (0,0)。
    function petGeoNum(v) {
        const n = typeof v === 'number' ? v : parseFloat(v);
        return isFinite(n) ? n : NaN;
    }
    function petGeoValid(p) {
        if (!p) return false;
        const lat = petGeoNum(p.lat), lon = petGeoNum(p.lon);
        if (!isFinite(lat) || !isFinite(lon)) return false;
        if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return false;
        if (Math.abs(lat) < 1e-6 && Math.abs(lon) < 1e-6) return false;   // (0,0) 是大西洋,不是城市
        if (p.name != null && String(p.name).length > 60) return false;
        return true;
    }
    function petGeoSave(name, lat, lon, src) {
        try {
            try { localStorage.setItem('navPetCity', String(name || '').slice(0, 50)); } catch (e) {}
            try { localStorage.setItem('navPetCityLat', String(lat)); } catch (e) {}
            try { localStorage.setItem('navPetCityLon', String(lon)); } catch (e) {}
            try { localStorage.setItem('navPetCitySrc', src || ''); } catch (e) {}
            try { localStorage.setItem('navPetGeoAt', String(Date.now())); } catch (e) {}
        } catch (e) { /* 存不了只影响下次刷新,本次照常 */ }
    }
    // 读本机已存坐标;坏值直接清掉,让后面的兜底接手(否则每次问天气都拿 NaN 打一次空请求)
    function petGeoSaved() {
        let lat, lon, city = '';
        try {
            lat = petGeoNum(window.navStorageGet('navPetCityLat'));
            lon = petGeoNum(window.navStorageGet('navPetCityLon'));
            city = String(window.navStorageGet('navPetCity') || '').trim();
        } catch (e) { return null; }
        if (!petGeoValid({lat: lat, lon: lon, name: city})) {
            if (isFinite(lat) || isFinite(lon)) {
                try {
                    try { localStorage.removeItem('navPetCityLat'); } catch (e) {}
                    try { localStorage.removeItem('navPetCityLon'); } catch (e) {}
                    try { localStorage.removeItem('navPetCitySrc'); } catch (e) {}
                } catch (e) {}
            }
            return null;
        }
        return {lat: lat, lon: lon, name: city};
    }
    // 没选过城市时的出口 IP 定位兜底:结果同样落本机,下次直接命中,不再打网络。
    function petLocateByIp() {
        if (!PET_AI_URLS.ipGeo) return Promise.reject(new Error('no ip geo url'));
        return petFetchJson(PET_AI_URLS.ipGeo, 8000).then(function (res) {
            const p = res && res.place;
            if (!res || res.status !== 'ok' || !petGeoValid(p)) throw new Error('ip geo invalid');
            const name = String(p.name || p.region || '').trim() || T('petwx.local', {}, '本地');
            petGeoSave(name, p.lat, p.lon, 'ip');
            return {lat: p.lat, lon: p.lon, name: name, region: p.region || '', source: p.source || 'ip'};
        });
    }
    function petWxEsc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, function(c) {
            return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
        });
    }
    // 天气文字 → 图标种类(按文字分,不按来源码表:cma 的 dayCode 和 open-meteo 的 WMO 码不是同一张表)
    function petWxKind(text, isDay) {
        const s = String(text || '');
        if (s.indexOf('雷') >= 0 || s.indexOf('冰雹') >= 0) return 'thunder';
        if (s.indexOf('雪') >= 0 || s.indexOf('粒') >= 0) return 'snow';
        if (s.indexOf('雨') >= 0) return 'rain';
        if (s.indexOf('雾') >= 0 || s.indexOf('霾') >= 0) return 'fog';
        if (s.indexOf('云') >= 0 || s.indexOf('阴') >= 0) return 'cloud';
        return isDay === false ? 'moon' : 'sun';
    }
    function petWxIcon(kind, cls) {
        const inner = ({
            sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M19.1 4.9l-1.4 1.4M6.3 17.7l-1.4 1.4"/>',
            moon: '<path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5z"/>',
            cloud: '<path d="M7 18h10a4 4 0 0 0 .6-7.96A6 6 0 0 0 6 11.2 3.5 3.5 0 0 0 7 18z"/>',
            rain: '<path d="M7 15h10a4 4 0 0 0 .6-7.96A6 6 0 0 0 6 8.2 3.5 3.5 0 0 0 7 15z"/><path d="M8 18v2M12 18v3M16 18v2"/>',
            snow: '<path d="M7 14h10a4 4 0 0 0 .6-7.96A6 6 0 0 0 6 7.2 3.5 3.5 0 0 0 7 14z"/><circle cx="8" cy="19" r="1"/><circle cx="12" cy="20" r="1"/><circle cx="16" cy="19" r="1"/>',
            thunder: '<path d="M7 14h10a4 4 0 0 0 .6-7.96A6 6 0 0 0 6 7.2 3.5 3.5 0 0 0 7 14z"/><path d="M13 15l-2 4h3l-2 4"/>',
            fog: '<path d="M4 8h16M3 12h18M5 16h14M8 20h8"/>'
        })[kind] || '';
        return '<svg class="nav-wx-ico nav-wx-ico--' + kind + (cls ? ' ' + cls : '') +
            '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"' +
            ' stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + inner + '</svg>';
    }
    let petWxBrief = null;   // 最近一次 brief(空气/预警)：pet-weather.js 加载后经 NavPetWx.setBrief 同步过来，胶囊取用
    // ===== 搜索框右侧天气胶囊(2026-12-18 P21)=====
    // 复用 navPetWxCacheV2 实况快照与天气卡片：不新增接口/输入框；开关键 navShowWeather 默认开，
    // 空间不足 / 专注模式 / 搜索框隐藏时自动收起。
    let petWxChipIpTried = false;
    function petWxChipPrefOn() {
        try {
            return window.navStorageGet('navShowWeather') !== '0'
                && window.navStorageGet('navShowSearch') !== '0';
        } catch (e) { return true; }
    }
    function petWxChipAlarmList(snap, key) {
        const bf = (petWxBrief && petWxBrief.key === key) ? petWxBrief : null;
        if (bf && Array.isArray(bf.alarms) && (bf.t || 0) >= ((snap && snap.t) || 0)) return bf.alarms;
        return (snap && Array.isArray(snap.alarms)) ? snap.alarms : [];
    }
    function petWxChipFit() {
        const btn = document.getElementById('navWxChip');
        if (!btn) return;
        if (btn.classList.contains('is-hidden') || document.body.classList.contains('nav-hide-wxchip')
            || document.body.classList.contains('nav-focus-mode')) return;
        const wrap = btn.closest('.nav-search-wrap');
        const main = btn.closest('.nav-main') || (wrap && wrap.parentElement);
        if (!wrap || !main) return;
        // 先露出量宽度,再看搜索框右边到内容区右缘还剩多少;放不下就收起(is-tight),不撑出横向滚动条
        btn.classList.remove('is-tight');
        const room = main.getBoundingClientRect().right - wrap.getBoundingClientRect().right - 12;
        if (room < btn.offsetWidth + 4) btn.classList.add('is-tight');
    }
    function petWxChipRender() {
        const form = document.querySelector('#navWebSearch');
        if (!form) return;
        let btn = document.getElementById('navWxChip');
        if (!btn) {
            btn = document.createElement('button');
            btn.type = 'button';
            btn.id = 'navWxChip';
            btn.className = 'nav-wx-chip is-hidden';
            btn.setAttribute('aria-label', T('petwx.chip_aria', {}, '查看天气卡片'));
            btn.addEventListener('click', function() {
                if (window.NavPetWeather && window.NavPetWeather.petWeatherCardOpen) { window.NavPetWeather.petWeatherCardOpen(); return; }
                if (typeof window.navLoadPetWeather === 'function') window.navLoadPetWeather(function() {
                    if (window.NavPetWeather && window.NavPetWeather.petWeatherCardOpen) window.NavPetWeather.petWeatherCardOpen();
                });
            });
            form.appendChild(btn);
        }
        const saved = petGeoSaved();
        const key = petWxKey(saved || {});
        const snap = petWeatherCacheRead(key);
        const temp = snap ? Math.round(Number(snap.temp)) : NaN;
        if (!petWxChipPrefOn() || !saved || !snap || !isFinite(temp)) {
            btn.classList.add('is-hidden');
            return;
        }
        const kind = petWxKind(snap.text || '', true);
        const placeFull = String(snap.place || saved.name || '').trim();
        const placeShort = placeFull.split(/[·→]/)[0].slice(0, 6);
        const alarms = petWxChipAlarmList(snap, key);
        const alarmLead = alarms.length
            ? (String((alarms[0].type || '') + (alarms[0].level || '')) || T('petwx.alarm_default', {}, '气象')) + T('petwx.alarm_suffix', {}, '预警') : '';
        const stale = (Date.now() - (snap.t || 0)) >= PET_WX_FRESH_MS;
        const sig = [kind, temp, placeShort, alarms.length ? alarmLead : ''].join('|');
        if (btn.dataset.sig !== sig) {   // 内容没变不重写 innerHTML,留住按钮焦点
            btn.innerHTML = petWxIcon(kind, 'nav-wx-chip__ico') +
                '<span class="nav-wx-chip__temp">' + temp + '°</span>' +
                '<span class="nav-wx-chip__place">' + petWxEsc(placeShort) + '</span>' +
                (alarms.length ? '<span class="nav-wx-chip__alarm" aria-hidden="true">⚠</span>' : '');
            btn.dataset.sig = sig;
        }
        const tip = placeFull + ' · ' + (snap.text || '') + ' ' + temp + '°'
            + (alarms.length ? ' · ' + alarmLead + (alarms.length > 1 ? T('petwx.alarm_more', { n: alarms.length }, '等 {n} 条') : '') : '')
            + (stale ? T('petwx.stale', {}, ' · 非实时(缓存)') : '') + T('petwx.chip_tip_action', {}, ' · 点击查看天气卡片');
        btn.title = tip;
        btn.setAttribute('aria-label', tip);
        btn.classList.toggle('is-stale', stale);
        btn.classList.remove('is-hidden');
        petWxChipFit();
    }
    function petWxChipCheck() {
        if (!petWxChipPrefOn() || document.body.classList.contains('nav-focus-mode')) return;
        const saved = petGeoSaved();
        if (!saved) {
            // 没存过城市:静默走一次出口 IP 定位(与天气卡片同一套,成功后落本机);失败不提示不重试
            if (petWxChipIpTried || !PET_AI_URLS.ipGeo) return;
            petWxChipIpTried = true;
            petLocateByIp().then(function() { petWxChipRender(); petWxChipCheck(); }).catch(function() {});
            return;
        }
        const key = petWxKey(saved);
        const cache = petWeatherCacheRead(key);
        petWxChipRender();
        if (cache && Date.now() - cache.t < PET_WX_FRESH_MS) return;
        if (petWxInflight[key]) return;
        // 静默取实况(geo.quiet 只决定不弹气泡,落盘和卡片同步照旧);失败保留旧快照
        petWeatherFromServer(saved.name, saved.lat, saved.lon, null,
                             { lat: saved.lat, lon: saved.lon, quiet: true }, key)
            .then(petWxChipRender)
            .catch(function() {});
    }
    let petWxChipTimer = 0;
    let petWxChipFitT = 0;
    function petWxChipInit() {
        const form = document.querySelector('#navWebSearch');
        if (!form) return;
        petWxChipRender();
        petWxChipCheck();
        window.navWxChipApply = function() { petWxChipRender(); petWxChipCheck(); };
        window.addEventListener('resize', function() {
            clearTimeout(petWxChipFitT);
            petWxChipFitT = setTimeout(petWxChipFit, 120);
        });
        // 搜索行/主区宽度变化(打开目录抽屉、切换页面宽度档、横竖屏旋转)也重新量可用空间，
        // 不再只依赖 1099.98px 一条断点决定显隐
        if (window.ResizeObserver) {
            var fitRoT = 0;
            var fitRo = new ResizeObserver(function() {
                clearTimeout(fitRoT);
                fitRoT = setTimeout(petWxChipFit, 60);
            });
            var wrapEl = form.closest('.nav-search-wrap');
            var mainEl = form.closest('.nav-main');
            if (wrapEl) fitRo.observe(wrapEl);
            if (mainEl) fitRo.observe(mainEl);
        }
        document.addEventListener('visibilitychange', function() {
            if (!document.hidden) petWxChipCheck();
        });
        // 页面常开:每分钟轻量看一眼,快照超过 30 分钟就后台静默刷新,换了城市也能跟着重画
        petWxChipTimer = setInterval(function() { if (!document.hidden) petWxChipCheck(); }, 60000);
        window.addEventListener('pagehide', function(ev) {
            if (!ev.persisted) {
                clearInterval(petWxChipTimer); petWxChipTimer = 0;
                clearTimeout(petWxChipFitT); petWxChipFitT = 0;
            }
        });
    }
    // ===== 命令面板注册(2026-12-18 P9):Ctrl+K 搜「天气」直接开天气卡片 =====
    // nav-cmd.js 与 pet.js 均懒加载：navCmdPal 未就绪时每 400ms 重试，最多 12 次；桌宠关闭时 when() 隐藏该命令。
    let petCmdTries = 0;
    function petRegisterCommands() {
        if (!window.navCmdPal || typeof window.navCmdPal.registerCommand !== 'function') {
            if (petCmdTries++ < 12) setTimeout(petRegisterCommands, 400);
            return;
        }
        window.navCmdPal.registerCommand({
            id: 'pet-weather',
            icon: 'fa-cloud-sun',
            title: T('petwx.cmd_title', {}, '查看天气'),
            hint: T('petwx.cmd_hint', {}, '桌宠'),
            when: function () { return window.navPetWanted ? window.navPetWanted() : window.navStorageGet('navPetOn') !== '0'; },
            run: function () {   // 天气模块按需加载：脚本到位后再开卡片
                window.navLoadPetWeather(function() {
                    if (window.NavPetWeather) { window.NavPetWeather.petWeather(); window.NavPetWeather.petWeatherCardOpen(); }
                });
            }
        });
    }
    window.NavPetWx = {
        PET_WX_TEXT: PET_WX_TEXT, PET_WX_FRESH_MS: PET_WX_FRESH_MS,
        PET_WX_STALE_MS: PET_WX_STALE_MS, PET_WX_CACHE_MAX: PET_WX_CACHE_MAX,
        inflight: petWxInflight, fetchJson: petFetchJson, windBeaufort: petWindBeaufort,
        geoNum: petGeoNum, geoValid: petGeoValid, geoSave: petGeoSave, geoSaved: petGeoSaved, locateByIp: petLocateByIp,
        cacheRead: petWeatherCacheRead,
        wxKey: petWxKey, fromServer: petWeatherFromServer,
        esc: petWxEsc, kind: petWxKind, icon: petWxIcon,
        setBrief: function (v) { petWxBrief = v; },
        renderChip: petWxChipRender
    };
    petWxChipInit();
    petRegisterCommands();
})();
