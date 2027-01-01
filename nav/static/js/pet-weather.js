/* 桌宠天气模块（拆分自 pet.js，2026-12-19；数据底座与搜索框天气胶囊拆到 pet-wxchip.js，2026-12-26）：
   导航推荐 / 天气气泡 / 天气卡片 / 预警巡检 / 每日英语 / 命令注册。用到时才按需加载。 */
(function () {
    'use strict';
    window.NavPetModules = window.NavPetModules || [];
    window.NavPetModules.push(function (B) {
        const csrf = B.csrf, showToast = B.showToast;
        const PET_AI_URLS = B.PET_AI_URLS, PET_BUBBLE_PRIO = B.PET_BUBBLE_PRIO;
        const navCardInfo = B.navCardInfo, navLsGet = B.navLsGet, navLsSet = B.navLsSet, navTouchRecent = B.navTouchRecent;
        const petSay = B.petSay, petScoreAdd = B.petScoreAdd, petBeep = B.petBeep, petPlayByName = B.petPlayByName;
        // pet-wxchip.js 先行加载（实况数据层 + 搜索框天气胶囊），这里接着用同一份缓存/在途表
        const WX = window.NavPetWx || {};
        const PET_WX_TEXT = WX.PET_WX_TEXT || {};
        const PET_WX_FRESH_MS = WX.PET_WX_FRESH_MS, PET_WX_STALE_MS = WX.PET_WX_STALE_MS, PET_WX_CACHE_MAX = WX.PET_WX_CACHE_MAX;
        const petWxInflight = WX.inflight || {};
        const petFetchJson = WX.fetchJson, petWindBeaufort = WX.windBeaufort;
        const petGeoNum = WX.geoNum, petGeoValid = WX.geoValid, petGeoSave = WX.geoSave, petGeoSaved = WX.geoSaved, petLocateByIp = WX.locateByIp;
        const petWeatherCacheRead = WX.cacheRead, petWxKey = WX.wxKey;
        const petWeatherFromServer = WX.fromServer;
        const petWxEsc = WX.esc, petWxKind = WX.kind, petWxIcon = WX.icon, petWxChipRender = WX.renderChip;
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
    // ===== 导航帮手:推荐站点 / 天气 / 问候(桌宠与导航模块联动,用户点名功能) =====
    function petOpenUrl(url) {
        if (window.navOpenUrl) window.navOpenUrl(url); else window.open(url, '_blank', 'noopener');
        if (typeof navTouchRecent === 'function') navTouchRecent(url);   // 计入最近使用
        petScoreAdd(2);   // 通过宠物打开站点:积分
    }
    // 最近/星标只存 url，对应卡片可能被懒加载藏起来、筛掉或已删除；navCardInfo 为 null 时用域名兜底。
    function petUrlName(url) {
        const raw = String(url || '');
        try {
            const host = new URL(raw, location.href).hostname.replace(/^www\./i, '');
            return host || raw;
        } catch (e) { return raw; }
    }
    // 推荐:最近常打开的站(可一键重开)+ 随机一个没逛过的站(纯 DOM 构建,防注入)
    function petSuggest(greetPrefix) {
        const pet = document.getElementById('navPet');
        const b = pet && pet.querySelector('.nav-pet-bubble');
        if (!b) return;
        const recents = navLsGet('navRecent').filter(function(x) { return x && x.url; });
        const all = [];
        document.querySelectorAll('.nav-hub [data-site-item][data-url]').forEach(function(el) {
            all.push({ url: String(el.getAttribute('data-url')), name: String(el.getAttribute('data-name') || '') });
        });
        if (!all.length) { petSay(T('petwx.suggest_empty', {}, '页面上没有站点卡片可推荐'), 2500); return; }
        const starred = navLsGet('navStars').filter(Boolean);
        const seen = new Set(recents.map(function(x) { return x.url; }).concat(starred));
        const freshPool = all.filter(function(x) { return !seen.has(x.url); });
        const fresh = freshPool.length ? freshPool[Math.floor(Math.random() * freshPool.length)] : all[Math.floor(Math.random() * all.length)];
        const freq = recents.slice().sort(function(a, c) { return (c.n || 0) - (a.n || 0); })[0];
        const freqInfo = freq ? (navCardInfo(freq.url) || { name: petUrlName(freq.url), url: freq.url }) : null;
        // 卡片是整块 DOM,不是打字机:先掐掉上一条气泡的逐字定时器与优先级,免得旧字把卡片冲掉
        B.clearTypeTimer();
        B.bubbleReset();
        B.bubbleClearTimeout();
        b.textContent = '';
        b.classList.remove('d-none');
        b.classList.add('nav-pet-bubble-card');
        const mkLabel = function(t) {
            const d = document.createElement('div');
            d.style.margin = '0 0 .25rem';
            d.textContent = t;
            return d;
        };
        const mkBtn = function(label) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'btn btn-outline-secondary btn-sm me-1 py-0 px-1';
            btn.style.fontSize = '.68rem';
            btn.textContent = label;
            return btn;
        };
        if (greetPrefix) b.appendChild(mkLabel('👋 ' + greetPrefix));
        if (freqInfo) {
            const row1 = document.createElement('div');
            row1.appendChild(mkLabel(T('petwx.suggest_frequent', { name: freqInfo.name || petUrlName(freqInfo.url), n: freq.n }, '💡 你常打开:{name}' + (freq.n > 1 ? T('petwx.visited_n', { n: freq.n }, '(去过 {n} 次)') : ''))));
            const open1 = mkBtn(T('petwx.open_help', {}, '🚀 帮我打开'));
            open1.addEventListener('click', function() { petOpenUrl(freqInfo.url); petSay('这就帮你打开~', 1500); });
            row1.appendChild(open1);
            b.appendChild(row1);
        }
        const row2 = document.createElement('div');
        row2.appendChild(mkLabel(T('petwx.suggest_fresh', { name: fresh.name || petUrlName(fresh.url) }, '🎁 试试没逛过的:{name}')));
        const open2 = mkBtn(T('petwx.go_see', {}, '🚀 去看看'));
        open2.addEventListener('click', function() { petOpenUrl(fresh.url); petSay('新的世界~', 1500); });
        row2.appendChild(open2);
        b.appendChild(row2);
        // 冷落星标:星标里最久没打开的一个(navRecent 里 ts 最小/从未打开优先)
        const recMap = {};
        recents.forEach(function(x) { recMap[x.url] = x.ts || 0; });
        let cold = null, coldTs = Infinity;
        starred.forEach(function(url) {
            const ts = (typeof recMap[url] === 'number') ? recMap[url] : -1;
            if (ts < coldTs) { coldTs = ts; cold = url; }
        });
        if (cold) {
            const cInfo = navCardInfo(cold) || { name: petUrlName(cold), url: cold };
            const row3 = document.createElement('div');
            row3.appendChild(mkLabel(T('petwx.cold_star', { name: cInfo.name }, '🕰 星标里的 {name} 好久没开了')));
            const open3 = mkBtn(T('petwx.recheck', {}, '🚀 再看看'));
            open3.addEventListener('click', function() { petOpenUrl(cInfo.url); petSay('这就翻出来~', 1500); });
            row3.appendChild(open3);
            b.appendChild(row3);
        }
        B.bubbleClearTimeout();
        B.bubbleSetTimeout(function() {
            b.classList.add('d-none');
            b.classList.remove('nav-pet-bubble-card');
        }, 10000);
        if (B.petPlaceBubble) B.petPlaceBubble(b);
        petBeep('ding');
    }
    function petWeatherShow(place, temp, feels, text, windKmh, obs, geo, stale) {
        let line = '🌤 ' + place + ' ' + text + ' ' + temp + '°C';
        if (typeof feels === 'number' && !isNaN(feels) && feels !== temp) line += T('petwx.feels', { n: feels }, '(体感 {n}°)');
        if (typeof windKmh === 'number' && !isNaN(windKmh)) line += T('petwx.wind_level', { n: petWindBeaufort(windKmh) }, ' · {n} 级风');
        if (obs) line += T('petwx.obs', { obs: obs }, ' · {obs} 观测');   // 当地观测时间:旧缓存没有就不显示
        if (stale) line += T('petwx.stale', {}, ' · 非实时(缓存)');      // 服务抽风时顶上的旧数据,必须让用户看出来
        petSay(line, 5200);
        petBeep('ding');
        let anim = null;   // 天气换装:按天气/气温挑现成动画(热不热看体感)
        if (text.indexOf('雪') >= 0) anim = '堆雪人';
        else if (text.indexOf('雷') >= 0 || text.indexOf('冰雹') >= 0) anim = '被吓一跳';
        else if (text.indexOf('雾') >= 0) anim = '萌化小幽灵';
        else if (Math.max(temp, isNaN(feels) ? temp : feels) >= 33) anim = '吃冰淇淋融化';
        if (anim) setTimeout(function() {
            if (!document.getElementById('navPet')) return;
            petPlayByName(anim);
            petSay('这种天气,我就这么待着~', 2400);
        }, 5200);
        petWeatherBrief(geo, line);   // 空气 + 明日:拼到同一条气泡里,不覆盖主天气
    }
    // 空气质量 + 明日预报(2026-11-10 P1/P2):后端一次给两段,取不到就静默 —— 主气泡已经显示了
    function petWeatherBrief(geo, baseLine, fresh, silent) {
        const saved = petGeoSaved();
        const p = petGeoValid(geo) ? geo : saved;
        if (!p) return;   // 还没定位到城市:跳过,不报错
        const lat = petGeoNum(p.lat), lon = petGeoNum(p.lon);
        // 带城市显示名:后端天气缓存键含城市名,brief 不带就复用不到实况那一次(会多打一次上游)
        // fresh=1:卡片手动刷新时顺带重取(P8);silent=1:刷新只管刷卡片,不再弹第二行气泡
        const nm = String((p && p.name) || (saved && saved.name) || '').trim();
        petFetchJson(PET_AI_URLS.brief + '?lat=' + lat + '&lon=' + lon + (nm ? '&name=' + encodeURIComponent(nm) : '') + (fresh ? '&fresh=1' : ''))
            .then(function(b) {
                if (!b || b.status !== 'ok') return;
                // 2026-12-18 P7:顺手记一份给天气卡片用(空气指标);卡片开着就重画刷出「空气」
                petWxBrief = { key: petWxKey(p), t: Date.now(), aqi: b.aqi || null, alarms: Array.isArray(b.alarms) ? b.alarms : [] };
                WX.setBrief(petWxBrief);
                if (petWxCardModal && petWxCardModal.classList.contains('show')) petWxCardRender();
                petWxChipRender();
                // 用户主动问过天气/刷过卡片:这几条预警已经露过脸,记成已播报,巡检不再重复冒泡(P14)
                petWxAlarmWrite(petWxKey(p), petWxBrief.alarms.map(petWxAlarmId).filter(Boolean));
                petWxAlarmAt = Date.now();
                const parts = [];
                if (Array.isArray(b.alarms) && b.alarms.length) {
                    const a = b.alarms[0] || {};
                    const tag = String((a.type || '') + (a.level || '')) || T('petwx.alarm_default', {}, '气象');
                    parts.push(T('petwx.alarm_alert', { tag: tag }, '⚠ {tag}预警'));
                }
                if (b.aqi && typeof b.aqi.value === 'number') {
                    parts.push(T('petwx.aqi', { label: b.aqi.label, value: b.aqi.value }, '空气 {label}({value})'));
                }
                if (b.tomorrow) {
                    const t = b.tomorrow;
                    const w = t.text ? t.text + ' ' : (PET_WX_TEXT[t.code] ? PET_WX_TEXT[t.code] + ' ' : '');
                    parts.push(T('petwx.tomorrow', { w: w, lo: t.tmin, hi: t.tmax }, '明天 {w}{lo}~{hi}°') +
                        (t.rain ? T('petwx.rain_chance', { n: t.rain }, ' 降水{n}%') : ''));
                }
                if (parts.length && !silent) {
                    // 拼在同一条气泡里:以前用高优先级 petSay 直接顶掉主天气,用户只看得到空气,
                    // 天气那行停留不到一秒(2026-11-20 实测发现,顺手补掉)
                    const head = baseLine ? baseLine + ' · ' : '';
                    petSay(head + '📊 ' + parts.join(' · '), 6400, PET_BUBBLE_PRIO.work);
                }
            })
            .catch(function() { /* 附加信息缺了不影响天气主气泡 */ });
    }
    // ===== 气象预警主动播报(2026-12-18 P14)=====
    // 60 秒心跳与切回标签页静默查 brief（服务端 10 分钟缓存），出现本城未播报过的预警才冒泡；同一条只报一次，失败静默。
    // 去重表 navPetWxAlarmSeenV1 按城市键存 { "lat,lon": {ids,t} }，最多留 PET_WX_CACHE_MAX 城，按巡检时间淘汰。
    const PET_WX_ALARM_LS = 'navPetWxAlarmSeenV1';
    const PET_WX_ALARM_GAP = 20 * 60000;
    let petWxAlarmAt = 0, petWxAlarmBusy = false;
    function petWxAlarmMapRead() {
        try {
            const m = JSON.parse(window.navStorageGet(PET_WX_ALARM_LS) || 'null');
            // 只认 map 形态:顶层直接带 ids 的旧版单城记录/手改脏数据一律当空
            if (m && typeof m === 'object' && !Array.isArray(m) && !Array.isArray(m.ids)) return m;
        } catch (e) { /* 脏数据当没存过 */ }
        return {};
    }
    function petWxAlarmRead(key) {
        const e = petWxAlarmMapRead()[key];
        if (e && typeof e === 'object' && Array.isArray(e.ids)) {
            return { key: key, ids: e.ids.map(String), t: typeof e.t === 'number' ? e.t : 0 };
        }
        return { key: key, ids: [], t: 0 };
    }
    function petWxAlarmWrite(key, ids) {
        if (!key) return;
        const m = petWxAlarmMapRead();
        m[key] = { ids: ids.slice(0, 20), t: Date.now() };
        const keys = Object.keys(m).sort(function(a, b) {
            return ((m[b] && m[b].t) || 0) - ((m[a] && m[a].t) || 0);
        });
        for (let i = PET_WX_CACHE_MAX; i < keys.length; i++) delete m[keys[i]];
        try { localStorage.setItem(PET_WX_ALARM_LS, JSON.stringify(m)); } catch (e) { /* 存不了只影响去重 */ }
    }
    function petWxAlarmId(a) {
        if (!a || typeof a !== 'object') return '';
        return String(a.id || (((a.type || '') + (a.level || '')) + (a.title || ''))).trim();
    }
    function petWxAlarmTag(a) {
        const tag = String(((a && a.type) || '') + ((a && a.level) || '')).trim();
        return tag || T('petwx.alarm_default', {}, '气象');
    }
    function petWxAlarmSay(fresh) {
        const a = fresh[0] || {};
        const more = fresh.length > 1 ? ' ' + T('petwx.alarm_more', { n: fresh.length }, '等 {n} 条') : '';
        // 最高优先级气泡:别被碎碎念/余额/工作播报盖掉;文案里带上查看路径
        petSay(T('petwx.alarm_active', { tag: petWxAlarmTag(a), more: more }, '⚠ {tag}预警{more}生效中,右键桌宠 → 导航帮手 → 问问天气看详情'), 8000, PET_BUBBLE_PRIO.todo);
    }
    function petWxAlarmWatch() {
        if (petWxAlarmBusy || (window.navPetWanted ? !window.navPetWanted() : window.navStorageGet('navPetOn') === '0') || !PET_AI_URLS.brief) return;
        const petEl = document.getElementById('navPet');
        if (petEl && petEl.dataset.sleeping === '1') return;   // 睡着不打扰,也不记「已播报」,醒了还能补
        const now = Date.now();
        if (now - petWxAlarmAt < PET_WX_ALARM_GAP) return;
        const p = petGeoSaved();
        if (!p || !petGeoValid(p)) return;   // 还没存城市:不为巡检抢跑 IP 定位
        const key = petWxKey(p);
        const old = petWxAlarmRead(key);
        if (old.t && now - old.t < PET_WX_ALARM_GAP) { petWxAlarmAt = now; return; }   // 刷新页面不重复打接口
        petWxAlarmAt = now;
        petWxAlarmBusy = true;
        const lat = petGeoNum(p.lat), lon = petGeoNum(p.lon);
        const nm = String(p.name || '').trim();
        petFetchJson(PET_AI_URLS.brief + '?lat=' + lat + '&lon=' + lon + (nm ? '&name=' + encodeURIComponent(nm) : ''), 10000)
            .then(function(b) {
                if (!b || b.status !== 'ok') return;
                const list = Array.isArray(b.alarms) ? b.alarms : [];
                // 同一条 brief 顺手喂给天气卡片(空气 + 预警条),卡片开着就刷新
                petWxBrief = { key: key, t: Date.now(), aqi: b.aqi || null, alarms: list };
                WX.setBrief(petWxBrief);
                if (petWxCardModal && petWxCardModal.classList.contains('show')) petWxCardRender();
                petWxChipRender();
                // 只播报这座城市没出现过的预警 id;首次看到这座城市时也照此办理(有预警就提醒一次)
                const fresh = list.filter(function(a) {
                    const id = petWxAlarmId(a);
                    return id && old.ids.indexOf(id) < 0;
                });
                if (fresh.length) petWxAlarmSay(fresh);
                petWxAlarmWrite(key, list.map(petWxAlarmId).filter(Boolean));
            })
            .catch(function() { /* 静默巡检,失败不打扰 */ })
            .then(function() { petWxAlarmBusy = false; }, function() { petWxAlarmBusy = false; });
    }
    // 每日英语:服务端接口(金山词霸 dsapi)优先;接口挂掉/被拦时回落本机静态语料,
    // 按一年中的第几天轮换,访客态也能看到句子。
    const PET_DAILY_EN_LOCAL = [
        { en: 'The best time to plant a tree was ten years ago. The second best time is now.', zh: '种一棵树最好的时间是十年前，其次是现在。' },
        { en: 'Small steps every day add up to big results.', zh: '每天一小步，日积月累就是大进步。' },
        { en: 'Curiosity is the engine of learning.', zh: '好奇心是学习的发动机。' },
        { en: 'A smooth sea never made a skilled sailor.', zh: '风平浪静的海面练不出熟练的水手。' },
        { en: 'Read a little every day, and you will know more than most people.', zh: '每天读一点，懂得就会超过多数人。' },
        { en: 'Do one thing at a time, and do it well.', zh: '一次做好一件事，把它做到位。' },
        { en: 'The limits of my language mean the limits of my world.', zh: '语言的边界，就是我世界的边界。' },
        { en: 'Practice does not make perfect; practice makes progress.', zh: '练习不求完美，但求日日有进。' },
        { en: 'Where there is a will, there is a way.', zh: '有志者，事竟成。' },
        { en: 'Keep a notebook: ideas you forget are ideas you lose.', zh: '随身记笔记：忘掉的点子，等于丢掉的点子。' },
        { en: 'Listen more than you speak; you will learn twice as much.', zh: '多听少说，学到的东西会多出一倍。' },
        { en: 'A good question is half the answer.', zh: '一个好问题，已经是答案的一半。' },
        { en: 'Today’s effort is tomorrow’s ease.', zh: '今天下的功夫，是明天的从容。' },
        { en: 'Be patient with yourself; growth takes time.', zh: '对自己有点耐心，成长本来就需要时间。' }
    ];
    function petDailyEnLocal() {
        var now = new Date();
        var day = Math.floor((now - new Date(now.getFullYear(), 0, 0)) / 86400000);
        return PET_DAILY_EN_LOCAL[day % PET_DAILY_EN_LOCAL.length];
    }
    function petDailyEnFallback() {
        var s = petDailyEnLocal();
        petSay('📖 ' + s.en, 7000, PET_BUBBLE_PRIO.work);
        if (s.zh) setTimeout(function () { petSay(s.zh, 7000, PET_BUBBLE_PRIO.work); }, 7200);
    }
    function petDailyEn() {
        petSay(T('petwx.dailyen_loading', {}, '让我翻翻今天的句子…'), 1600);
        petFetchJson(PET_AI_URLS.dailyEn)
            .then(function(d) {
                if (!d || d.status !== 'ok') { petDailyEnFallback(); return; }
                petSay('📖 ' + d.en, 7000, PET_BUBBLE_PRIO.work);
                if (d.zh) setTimeout(function() { petSay(d.zh, 7000, PET_BUBBLE_PRIO.work); }, 7200);
            })
            .catch(function() { petDailyEnFallback(); });
    }
    // 地名解析链路(省市列表之外的手输城市):解析结果与输入去后缀一致就按输入显示;
    // 不一致(重名消歧)展示「输入→解析到哪」,一眼看出对不对。
    function petWeatherByCity(city) {
        const gkey = 'geo:' + city;
        if (petWxInflight[gkey]) return petWxInflight[gkey];   // 同一地名解析也只留一个在途
        const p = petFetchJson(PET_AI_URLS.petGeo + '?name=' + encodeURIComponent(city))
            .then(function(g) {
                if (!g || g.status !== 'ok' || !petGeoValid(g.place)) {
                    const msg = (g && g.message) || T('petwx.geo_not_found', { city: city }, '没找到「{city}」');
                    petSay(msg, 3200);
                    throw { geoFail: true };   // 已经说过原因,别再被上层盖成「天气服务打不开」
                }
                const p = g.place;
                const stripTail = function(s) { return String(s).replace(/(市|县|区|旗)$/, ''); };
                const place = stripTail(p.name) === stripTail(city)
                    ? stripTail(city)
                    : city + '→' + p.name + (p.region ? '·' + p.region : '');
                // 解析结果存本机:下次直接按坐标取天气,不再打一次 Nominatim(1 req/s 的配额省着用)
                petGeoSave(city, p.lat, p.lon, 'geo');
                return petWeatherFromServer(city, p.lat, p.lon, place,
                                            { lat: p.lat, lon: p.lon },
                                            petWxKey({ lat: p.lat, lon: p.lon }));
            })
            .finally(function() { if (petWxInflight[gkey] === p) delete petWxInflight[gkey]; });
        petWxInflight[gkey] = p;
        return p;
    }
    function petWeather() {
        const saved = petGeoSaved();
        const ckey = petWxKey(saved || {});
        const cache = petWeatherCacheRead(ckey);
        const now = Date.now();
        // 1) 先上缓存:30 分钟内的新鲜值直接展示,不再联网
        if (cache && now - cache.t < PET_WX_FRESH_MS) {
            petWeatherShow(cache.place, cache.temp, cache.feels, cache.text, cache.windKmh, cache.obs);
            return;
        }
        if (petWxInflight[ckey]) return;   // 同城市已有在途请求:重复点「天气」不再打上游
        // 2) 过期但还在 12 小时内的旧值:先标「非实时」顶上,随后后台刷新(拿到新值会覆盖气泡)
        let showedOld = false;
        if (cache && now - cache.t < PET_WX_STALE_MS) {
            petWeatherShow(cache.place, cache.temp, cache.feels, cache.text,
                           cache.windKmh, cache.obs, null, true);
            showedOld = true;
        }
        // 服务抽风时的统一出口:旧值已经顶上了就别再盖一句「打不开」;没有旧值才报错
        const fail = function() {
            if (showedOld) return;
            petSay(T('petwx.weather_offline', {}, '天气服务打不开(需要联网),稍后再试吧'), 3000);
        };
        if (saved) {   // 中国城市列表选的 / 上次定位留下的:经纬度直接用,不查地名
            petWeatherFromServer(saved.name, saved.lat, saved.lon, null,
                                 { lat: saved.lat, lon: saved.lon }, ckey).catch(fail);
            return;
        }
        // 设置里手输过城市(经纬度已被清):按名字解析,别先走 IP 定位把用户输入覆盖掉
        const namedCity = (window.navStorageGet('navPetCity') || '').trim();
        if (namedCity) {
            petSay(T('petwx.weather_city', { city: namedCity }, '我看看「{city}」的天气…'), 1600);
            petWeatherByCity(namedCity).catch(function(err) {
                if (err && err.geoFail) return;   // 地名解析已给过提示
                fail();
            });
            return;
        }
        // 没存过(或旧值非法已清掉,也没手输城市):先按出口 IP 定位 —— 这是「没选城市就写死广州」的补丁
        petSay(T('petwx.locating', {}, '我先看看你在哪…'), 1600);
        petLocateByIp()
            .then(function(geo) {
                return petWeatherFromServer(geo.name, geo.lat, geo.lon, null,
                                            { lat: geo.lat, lon: geo.lon }, petWxKey(geo));
            })
            .catch(function() {
                const city = (window.navStorageGet('navPetCity') || '广州').trim() || '广州';
                return petWeatherByCity(city);
            })
            .catch(function(err) {
                if (err && err.geoFail) return;   // 地名解析已给过提示
                fail();
            });
    }
    // ===== 天气卡片(2026-12-18 P2):七日高低温带 / 未来 24 小时 / 日出日落弧线 =====
    // 实况读 navPetWxCacheV2，预报读 /api/nav/pet-forecast/（服务端缓存 30 分钟）；图标全部内联 SVG + --nav-wx-* 变量。
    const PET_WX_FC_LS = 'navPetWxFcCacheV1';
    const PET_WX_FC_TTL = 30 * 60000;
    let petWxCardModal = null;
    let petWxCardView = 'daily';   // daily | hourly | sun
    let petWxCardFc = null;        // 当前城市预报(本机缓存或接口返回)
    let petWxCardFcKey = '';
    let petWxCardFcLoading = false;
    let petWxBrief = null;         // 最近一次 brief(空气/预警),由 petWeatherBrief 写入,卡片按城市键取用
    let petWxCardErr = '';         // 卡片空态时的失败提示(没有本机快照且预报也拉不到)
    let petWxCardRetryT = null, petWxCardRetryN = 0;   // 预报失败自动重试(覆盖 serverless 冷启动/上游抖动)
    const PET_WX_VIEW_LS = 'navPetWxViewV1';   // 记住上次看的页签(P8),下次打开直接落在那一页
    function petWxFcMapRead() {
        try {
            const m = JSON.parse(window.navStorageGet(PET_WX_FC_LS) || 'null');
            return (m && typeof m === 'object' && !Array.isArray(m)) ? m : {};
        } catch (e) { return {}; }
    }
    function petWxFcRead(key) {
        const c = petWxFcMapRead()[key];
        if (!c || typeof c !== 'object' || typeof c.t !== 'number') return null;
        return (Date.now() - c.t < PET_WX_FC_TTL) ? c.fc : null;
    }
    function petWxFcWrite(key, fc) {
        if (!key || !fc) return;
        const m = petWxFcMapRead();
        m[key] = { t: Date.now(), fc: fc };
        const keys = Object.keys(m).sort(function(a, b) { return (m[b].t || 0) - (m[a].t || 0); });
        for (let i = PET_WX_CACHE_MAX; i < keys.length; i++) delete m[keys[i]];
        try { localStorage.setItem(PET_WX_FC_LS, JSON.stringify(m)); } catch (e) { /* 存不了就算了 */ }
    }
    function petWxCardCtx() {
        const saved = petGeoSaved();
        const key = petWxKey(saved || {});
        return { saved: saved, key: key, snap: petWeatherCacheRead(key) };
    }
    function petWxCardBuild() {
        petWxCardModal = document.createElement('div');
        petWxCardModal.id = 'navPetWeatherModal';
        petWxCardModal.className = 'modal';
        // 2026-12-18 P19:补上 dialog 语义(兼容层不给弹窗加 role),读屏能报出「对话框」并用标题当名字
        petWxCardModal.setAttribute('role', 'dialog');
        petWxCardModal.setAttribute('aria-modal', 'true');
        petWxCardModal.setAttribute('aria-labelledby', 'navWxTitle');
        // 带 data-keep-max-width：bootstrap-shim 会在弹窗隐藏时把 min()/clamp() 的 max-width 量成 100px 并写死内联宽度，
        // 导致桌面卡片被压窄；标记后宽度/最大宽度全交给 CSS。
        petWxCardModal.setAttribute('data-keep-max-width', '1');
        petWxCardModal.tabIndex = -1;
        petWxCardModal.innerHTML =
            '<div class="modal-dialog modal-dialog-centered nav-wx-dlg"><div class="modal-content">' +
            '<div class="modal-header"><h6 class="modal-title" id="navWxTitle">' + T('petwx.card_title', {}, '🌤 天气') + '<span id="navWxPlace" class="nav-wx-place"></span><span id="navWxStamp" class="nav-wx-stamp"></span></h6>' +
            '<button type="button" class="nav-wx-refresh" id="navWxRefresh" title="' + T('petwx.refresh', {}, '刷新天气') + '" aria-label="' + T('petwx.refresh', {}, '刷新天气') + '">' +
            '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
            '<path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 5v6h-6"/></svg></button>' +
            '<button type="button" class="btn-close" data-bs-dismiss="modal" aria-label="' + T('card.close', {}, '关闭') + '"></button></div>' +
            '<div class="modal-body nav-wx-bodywrap">' +
            '<div id="navWxAlarms" class="nav-wx-alarms"></div>' +
            '<div id="navWxHero" class="nav-wx-hero"></div>' +
            '<div class="nav-wx-tabs" id="navWxTabs" role="tablist">' +
            '<button type="button" class="nav-wx-tab" data-wx-view="daily" role="tab" aria-controls="navWxBody">' + T('petwx.tab_daily', {}, '七日预报') + '</button>' +
            '<button type="button" class="nav-wx-tab" data-wx-view="hourly" role="tab" aria-controls="navWxBody">' + T('petwx.tab_hourly', {}, '未来 24 小时') + '</button>' +
            '<button type="button" class="nav-wx-tab" data-wx-view="sun" role="tab" aria-controls="navWxBody">' + T('petwx.tab_sun', {}, '日出日落') + '</button>' +
            '</div>' +
            '<div id="navWxBody" class="nav-wx-body" role="tabpanel" aria-live="polite"></div>' +
            '</div></div></div>';
        document.body.appendChild(petWxCardModal);
        petWxCardModal.addEventListener('hidden.bs.modal', petWxCardClearRetry);
        petWxCardModal.querySelector('#navWxTabs').addEventListener('click', function(e) {
            const b = e.target.closest('[data-wx-view]');
            if (!b) return;
            petWxCardSetView(b.getAttribute('data-wx-view'));
        });
        petWxCardModal.querySelector('#navWxRefresh').addEventListener('click', petWxCardRefresh);
        // 键盘 ←/→ 在三页签之间切换(role=tab 的可访问性标配)
        petWxCardModal.querySelector('#navWxTabs').addEventListener('keydown', function(e) {
            if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
            const order = ['daily', 'hourly', 'sun'];
            let i = order.indexOf(petWxCardView);
            i = (i + (e.key === 'ArrowRight' ? 1 : order.length - 1)) % order.length;
            e.preventDefault();
            petWxCardSetView(order[i]);
            const btns = petWxCardModal.querySelectorAll('[data-wx-view]');
            for (let k = 0; k < btns.length; k++) {
                if (btns[k].getAttribute('data-wx-view') === petWxCardView && btns[k].focus) btns[k].focus();
            }
        });
    }
    // 逐小时条鼠标拖拽横滚(触屏走原生惯性滚动,不抢):手机上手指滑,桌面上按住拖
    function petWxScrollDrag(el) {
        if (!el || el._wxDrag) return;
        el._wxDrag = true;
        el.addEventListener('pointerdown', function(e) {
            if (e.pointerType === 'touch' || e.button > 0) return;
            el._wxDragAt = { x: e.clientX, left: el.scrollLeft };
            el.classList.add('is-drag');
            try { el.setPointerCapture(e.pointerId); } catch (err) { /* 老内核没有指针捕获,照样能拖 */ }
        });
        el.addEventListener('pointermove', function(e) {
            const d = el._wxDragAt;
            if (!d) return;
            el.scrollLeft = d.left - (e.clientX - d.x);
        });
        function end() { el._wxDragAt = null; el.classList.remove('is-drag'); }
        el.addEventListener('pointerup', end);
        el.addEventListener('pointercancel', end);
        el.addEventListener('lostpointercapture', end);
        window.addEventListener('blur', end);
    }
    function petWeatherCardOpen() {
        if (!petWxCardModal) petWxCardBuild();
        try {   // 还原上次看的页签;脏值/没存过就保持「七日预报」
            const lastView = window.navStorageGet(PET_WX_VIEW_LS);
            if (lastView === 'daily' || lastView === 'hourly' || lastView === 'sun') petWxCardView = lastView;
        } catch (e) {}
        bootstrap.Modal.getOrCreateInstance(petWxCardModal).show();
        petWxCardClearRetry();
        petWxCardRetryN = 0;
        const ctx = petWxCardCtx();
        petWxCardFcKey = ctx.key;
        petWxCardFc = petWxFcRead(ctx.key);
        petWxCardErr = '';
        petWxCardRender();
        if (!petWxCardFc) petWxCardFetch(ctx);   // 本机 30 分钟内有预报就不重复打
    }
    function petWxCardSetView(v) {
        if (['daily', 'hourly', 'sun'].indexOf(v) < 0) v = 'daily';   // 白名单:localStorage 里的脏值不认
        petWxCardView = v;
        try { localStorage.setItem(PET_WX_VIEW_LS, v); } catch (e) { /* 存不了只影响下次默认页 */ }
        petWxCardRender();
    }
    // 实况落盘/城市变化后对一遍卡片(2026-12-18 P10):卡片开着时重画 + 该城市还没有预报就补拉。
    // 场景:首次用 IP 定位(打开卡片时 ctx.saved 还是空)或命令面板/气泡链路先到实况,预报之后才跟上。
    function petWxCardSync() {
        if (!petWxCardModal || !petWxCardModal.classList.contains('show')) return;
        const ctx = petWxCardCtx();
        if (ctx.key !== petWxCardFcKey) { petWxCardFcKey = ctx.key; petWxCardFc = petWxFcRead(ctx.key); }
        petWxCardRender();
        if (!petWxCardFc) petWxCardFetch(ctx);
    }
    function petWxCardSetLoading(on) {
        if (!petWxCardModal) return;
        const btn = petWxCardModal.querySelector('#navWxRefresh');
        if (btn && btn.classList) btn.classList.toggle('is-spin', !!on);
    }
    function petWxCardClearRetry() {
        if (petWxCardRetryT) { clearTimeout(petWxCardRetryT); petWxCardRetryT = null; }
    }
    function petWxCardRetry(ctx, fresh) {
        if (fresh || petWxCardRetryN >= 2 || petWxCardRetryT) return;
        const delay = petWxCardRetryN === 0 ? 2500 : 6000;
        petWxCardRetryN += 1;
        petWxCardRetryT = setTimeout(function() {
            petWxCardRetryT = null;
            if (!petWxCardModal || !petWxCardModal.classList.contains('show') || petWxCardFc) return;
            const cur = petWxCardCtx();
            if (cur.key !== ctx.key) return;
            petWxCardFetch(cur);
        }, delay);
    }
    function petWxCardFetch(ctx, fresh) {
        if (!ctx.saved || petWxCardFcLoading || !PET_AI_URLS.forecast) return;
        petWxCardFcLoading = true;
        petWxCardErr = '';
        petWxCardSetLoading(true);
        const lat = petGeoNum(ctx.saved.lat), lon = petGeoNum(ctx.saved.lon);
        // 带 name:境外预报源挂掉时,后端降级预报靠它命中实况同源的 CMA 缓存(2026-12-18 P4)
        // fresh=1:手动刷新,后端跳过 30 分钟缓存重取(2026-12-18 P6)
        const nm = String(ctx.saved.name || '').trim();
        // 2026-12-18 P19:预算从 12s 放到 16s —— 后端最坏路径是 Open-Meteo 两次 4s 超时 + 气象局降级兜底
        // (冷缓存还要拉一次站点表),12s 会在降级预报回来前先把浏览器侧掐断,用户只看到「暂时取不到」
        petFetchJson(PET_AI_URLS.forecast + '?lat=' + lat + '&lon=' + lon + '&name=' + encodeURIComponent(nm) + (fresh ? '&fresh=1' : ''), 16000)
            .then(function(res) {
                if (!res || res.status !== 'ok' || !res.forecast) throw new Error('no forecast');
                if (ctx.key !== petWxCardFcKey) return;   // 期间切了城市:丢弃
                petWxCardFc = res.forecast;
                petWxCardRetryN = 0;
                petWxCardClearRetry();
                // 服务端 stale-if-error 顶上的旧预报(标了 stale)照常展示,但不落本机新鲜缓存(2026-12-18 P10)
                if (!res.forecast.stale) petWxFcWrite(ctx.key, res.forecast);
                petWxCardRender();
            })
            .catch(function() {
                /* 预报缺了:实况与本地快照照常看,不打断;连快照都没有时才落一条失败提示(P11) */
                if (!petWxCardCtx().snap) {
                    petWxCardErr = T('petwx.fetch_failed', {}, '天气暂时取不到，检查网络后点右上角 ↻ 再试一次。');
                    petWxCardRender();
                }
            })
            .finally(function() {
                petWxCardFcLoading = false;
                petWxCardSetLoading(false);
                // 成功时上面已重画过;失败(或城市刚切走)且卡片还开着、依旧没有预报,补一次重画,
                // 把「正在获取预报…」换成「暂时取不到」,不会一直停在加载文案上(P13)
                if (!petWxCardFc && petWxCardModal && petWxCardModal.classList.contains('show')) petWxCardRender();
                if (!petWxCardFc) petWxCardRetry(ctx, fresh);
            });
    }
    // 手动刷新(2026-12-18 P6):预报 + 实况一起重拉,分别绕过本机缓存/服务端缓存;失败都保留旧值不清屏
    function petWxCardRefresh() {
        const ctx = petWxCardCtx();
        if (!ctx.saved) { petWeather(); return; }   // 还没定位到城市:走原来的定位 + 取天气链路
        // 手动刷新不预先清缓存：旧预报留在屏上，新预报回来才覆盖，失败则原样保留。
        petWxCardFcKey = ctx.key;
        petWxCardClearRetry();
        petWxCardRetryN = 0;
        // 先等实况刷新落缓存,再并行刷预报/空气:避免三个并发请求里 brief/forecast
        // 抢先读到刷新前的旧实况并把它写进 30 分钟缓存(2026-12-20 复核)。
        petWeatherFromServer(ctx.saved.name, ctx.saved.lat, ctx.saved.lon, null,
                             { lat: ctx.saved.lat, lon: ctx.saved.lon }, ctx.key, true)
            .catch(function() { /* 刷新失败:旧的照常显示,不清屏 */ })
            .finally(function() {
                petWxCardFetch(ctx, true);
                petWeatherBrief(ctx.saved, '', true, true);   // 空气/预警也一起刷(P8),静默不弹第二行气泡
            });
    }
    function petWxCardRender() {
        if (!petWxCardModal) return;
        const ctx = petWxCardCtx();
        const snap = ctx.snap;
        const fc = petWxCardFc;
        const placeEl = petWxCardModal.querySelector('#navWxPlace');
        const stampEl = petWxCardModal.querySelector('#navWxStamp');
        const alarmsEl = petWxCardModal.querySelector('#navWxAlarms');
        const heroEl = petWxCardModal.querySelector('#navWxHero');
        const bodyEl = petWxCardModal.querySelector('#navWxBody');
        // 预警条取快照与巡检 petWxBrief 中较新的一份（各带写入时间 t），过期/新预警能及时反映。
        const bfAlarm = (petWxBrief && petWxBrief.key === ctx.key) ? petWxBrief : null;
        const alarmsShow = (bfAlarm && Array.isArray(bfAlarm.alarms) && (bfAlarm.t || 0) >= (snap.t || 0))
            ? bfAlarm.alarms : (snap && snap.alarms);
        alarmsEl.innerHTML = petWxAlarmStrip(alarmsShow);
        placeEl.textContent = (snap && snap.place) || (ctx.saved && ctx.saved.name) || '';
        const stamps = [];
        if (snap && snap.obs) stamps.push(T('petwx.obs_short', { obs: snap.obs }, '{obs} 观测'));
        if (snap && typeof snap.t === 'number') {
            const d = new Date(snap.t);
            stamps.push(T('petwx.updated', { time: ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2) }, '更新 {time}'));
            if (Date.now() - snap.t >= PET_WX_FRESH_MS) stamps.push(T('petwx.stale_badge', {}, '非实时(缓存)'));
        }
        if (fc && fc.stale) stamps.push(T('petwx.forecast_cached', {}, '预报为缓存'));   // 预报是服务端 stale 旧值(2026-12-18 P10)
        stampEl.textContent = stamps.join(' · ');
        Array.prototype.forEach.call(petWxCardModal.querySelectorAll('[data-wx-view]'), function(b) {
            const on = b.getAttribute('data-wx-view') === petWxCardView;
            b.classList.toggle('is-on', on);
            b.setAttribute('aria-selected', on ? 'true' : 'false');
            b.tabIndex = on ? 0 : -1;   // 漫游 tabindex:Tab 键只停在当前页签上,←/→ 切
        });
        if (!snap) {
            heroEl.innerHTML = '<div class="nav-wx-empty">' + (petWxCardErr || (ctx.saved || window.navStorageGet('navPetCity')
                ? T('petwx.loading', {}, '正在获取天气…') : T('petwx.no_city', {}, '还没定位到城市：去桌宠设置里选个城市，或让桌宠问问天气。'))) + '</div>';
            bodyEl.innerHTML = '';
            return;
        }
        const days = (fc && fc.days && fc.days.length) ? fc.days : (snap.days || []);
        const today = days[0] || {};
        const hi = (typeof today.tmax === 'number') ? today.tmax : null;
        const lo = (typeof today.tmin === 'number') ? today.tmin : null;
        const brief = (petWxBrief && petWxBrief.key === ctx.key) ? petWxBrief : null;
        const aqi = (brief && brief.aqi && typeof brief.aqi.value === 'number') ? brief.aqi : null;
        // 空气指标按国标档位上色(优/良/轻度·中度/重度及以上),悬浮提示补 PM2.5(2026-12-18 P9)
        const aqiLabel = aqi ? String(aqi.label || '') : '';
        const aqiCls = !aqi ? '' : aqiLabel.indexOf('优') >= 0 ? 'nav-wx-mval--good'
            : aqiLabel.indexOf('良') >= 0 ? 'nav-wx-mval--ok'
            : (aqiLabel.indexOf('轻度') >= 0 || aqiLabel.indexOf('中度') >= 0) ? 'nav-wx-mval--bad' : 'nav-wx-mval--very';
        const aqiTip = !aqi ? '' : ((typeof aqi.pm25 === 'number' ? T('petwx.aqi_tip_pm', { v: aqi.pm25 }, 'PM2.5 {v} µg/m³') : T('petwx.aqi_tip_label', { label: aqiLabel }, '空气质量 {label}')));
        heroEl.innerHTML =
            '<div class="nav-wx-hero-main">' +
            '<div class="nav-wx-hero-temp">' + Math.round(snap.temp) + '<span class="nav-wx-deg">°</span></div>' +
            '<div class="nav-wx-hero-info"><div class="nav-wx-hero-text">' + petWxEsc(snap.text || '') + '</div>' +
            ((hi !== null && lo !== null) ? '<div class="nav-wx-hero-hilo">' + lo + '° ~ ' + hi + '°</div>' : '') +
            '</div></div>' +
            '<div class="nav-wx-hero-ico">' + petWxIcon(petWxKind(snap.text, true), 'nav-wx-ico--xl') + '</div>' +
            '<div class="nav-wx-metrics">' +
            petWxMetric(T('petwx.metric_feels', {}, '体感'), (typeof snap.feels === 'number' && !isNaN(snap.feels)) ? snap.feels + '°' : '—') +
            petWxMetric(T('petwx.metric_humidity', {}, '湿度'), (typeof snap.humidity === 'number') ? snap.humidity + '%' : '—') +
            petWxMetric(T('petwx.metric_wind', {}, '风'), (typeof snap.windKmh === 'number' && !isNaN(snap.windKmh)) ? T('petwx.wind_level_short', { n: petWindBeaufort(snap.windKmh) }, '{n} 级') : '—') +
            (aqi ? petWxMetric(T('petwx.metric_air', {}, '空气'), aqiLabel + ' ' + aqi.value, aqiTip, aqiCls)
                 : petWxMetric(T('petwx.metric_obs', {}, '观测'), snap.obs || '—')) +   // 观测时间标题栏已有,有空气质量时这格给它
            '</div>';
        const fcWait = !fc && petWxCardFcLoading;   // 预报请求在途且本机没缓存(P13)
        if (petWxCardView === 'hourly') bodyEl.innerHTML = petWxCardHourly(fc, fcWait);
        else if (petWxCardView === 'sun') bodyEl.innerHTML = petWxCardSun(fc, fcWait);
        else bodyEl.innerHTML = petWxCardDaily(days, fcWait);
        // 切页轻入场(0.24s,scale .96→1);先摘类再强制重排,连续切页每次都重播
        bodyEl.classList.remove('is-enter');
        void bodyEl.offsetWidth;
        bodyEl.classList.add('is-enter');
        if (petWxCardView === 'hourly') petWxScrollDrag(bodyEl.querySelector('.nav-wx-hours'));
    }
    // 气象预警条(2026-12-18 P3):中国气象局 view.alarm(县/市/省台的多条预警全列出来,按严重程度排好)。
    // severity 只认 red/orange/yellow/blue 四个白名单值,其他一律按蓝色画,防脏数据拼坏 class。
    function petWxAlarmStrip(alarms) {
        if (!Array.isArray(alarms) || !alarms.length) return '';
        return alarms.slice(0, 4).map(function(a) {
            if (!a || typeof a !== 'object') return '';
            const sev = ['red', 'orange', 'yellow', 'blue'].indexOf(a.severity) >= 0 ? a.severity : 'blue';
            return '<div class="nav-wx-alarm nav-wx-alarm--' + sev + '">' +
                '<svg class="nav-wx-alarm-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
                '<path d="M12 3.5L22 20H2z"/><path d="M12 10v4.5M12 17.2v.1"/></svg>' +
                '<div class="nav-wx-alarm-txt"><div class="nav-wx-alarm-title">' + petWxEsc(a.title || T('petwx.alarm_title', {}, '气象预警')) + '</div>' +
                (a.effective ? '<div class="nav-wx-alarm-time">' + petWxEsc(a.effective) + T('petwx.alarm_published', {}, ' 发布') + '</div>' : '') +
                '</div></div>';
        }).join('');
    }
    function petWxMetric(label, val, tip, cls) {
        return '<div class="nav-wx-metric"' + (tip ? ' title="' + petWxEsc(tip) + '"' : '') + '>' +
            '<span class="nav-wx-mlabel">' + label + '</span>' +
            '<span class="nav-wx-mval' + (cls ? ' ' + cls : '') + '">' + petWxEsc(val) + '</span></div>';
    }
    function petWxDayLabel(i, date) {
        if (i === 0) return T('petwx.day_today', {}, '今天');
        if (i === 1) return T('petwx.day_tomorrow', {}, '明天');
        const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date || ''));
        if (!m) return '';
        const d = new Date(+m[1], +m[2] - 1, +m[3]);
        if (isNaN(d.getTime())) return '';
        var wd = d.getDay();
        var langEn = !!(window.NavI18n && window.NavI18n.getLang && window.NavI18n.getLang() === 'en');
        var wEn = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][wd];
        var wZh = '日一二三四五六'.charAt(wd);
        return T('petwx.day_week', { w: langEn ? wEn : wZh }, '周{w}');
    }
    function petWxCardDaily(days, loading) {
        if (!days || !days.length) {
            if (loading) return petWxCardPending();
            return '<div class="nav-wx-empty">' + T('petwx.daily_failed', {}, '七日预报暂时取不到，稍后再试。') + '</div>';
        }
        let lo = Infinity, hi = -Infinity;
        days.forEach(function(d) {
            if (typeof d.tmin === 'number' && d.tmin < lo) lo = d.tmin;
            if (typeof d.tmax === 'number' && d.tmax > hi) hi = d.tmax;
        });
        if (!isFinite(lo) || !isFinite(hi)) return '<div class="nav-wx-empty">' + T('petwx.daily_failed', {}, '七日预报暂时取不到，稍后再试。') + '</div>';
        const span = Math.max(1, hi - lo);
        return '<div class="nav-wx-days">' + days.map(function(d, i) {
            const tmin = typeof d.tmin === 'number' ? d.tmin : null;
            const tmax = typeof d.tmax === 'number' ? d.tmax : null;
            let band = '';
            if (tmin !== null && tmax !== null) {
                const left = Math.max(0, Math.min(100, Math.round((tmin - lo) / span * 100)));
                const width = Math.max(6, Math.min(100 - left, Math.round((tmax - tmin) / span * 100)));
                band = '<span class="nav-wx-band" style="left:' + left + '%;width:' + width + '%"></span>';
            }
            const rainPct = (typeof d.rain === 'number' && d.rain >= 20) ? d.rain : null;
            const rain = rainPct !== null
                ? '<span class="nav-wx-dayrain">' + rainPct + '%</span>' : '';
            // 悬浮提示:白天/夜间转场、温差区间、降水 —— 手机上没有 hover 也不影响布局
            const tip = [petWxDayLabel(i, d.date),
                (d.text || '') + ((d.nightText && d.nightText !== d.text) ? T('petwx.night_text', { text: d.nightText }, '转{text}') : ''),
                (tmin !== null && tmax !== null) ? (tmin + '~' + tmax + '°') : '',
                rainPct !== null ? T('petwx.rain_chance_label', { n: rainPct }, '降水 {n}%') : ''].filter(Boolean).join(' · ');
            return '<div class="nav-wx-day" title="' + petWxEsc(tip) + '">' +
                '<span class="nav-wx-daylab">' + petWxEsc(petWxDayLabel(i, d.date)) + '</span>' +
                '<span class="nav-wx-dayico">' + (d.text ? petWxIcon(petWxKind(d.text, true), 'nav-wx-ico--sm') : '') + '</span>' +
                '<span class="nav-wx-daytxt">' + petWxEsc(d.text || '') + '</span>' +
                '<span class="nav-wx-lo">' + (tmin === null ? '—' : tmin + '°') + '</span>' +
                '<span class="nav-wx-track">' + band + '</span>' +
                '<span class="nav-wx-hi">' + (tmax === null ? '—' : tmax + '°') + '</span>' +
                '<span class="nav-wx-dayrain-slot">' + rain + '</span></div>';
        }).join('') + '</div>' +
        '<div class="nav-wx-note">' + T('petwx.daily_note', {}, '高低温带按七天统一刻度；降水概率低于 20% 不显示。') + '</div>';
    }
    // 预报还在路上的占位(P13):此前加载中直接落到「暂时取不到」,点快一点会先看到一句吓人的报错
    function petWxCardPending() {
        return '<div class="nav-wx-empty nav-wx-loading" role="status">' + T('petwx.forecast_loading', {}, '正在获取预报…') + '</div>';
    }
    function petWxCardHourly(fc, loading) {
        const hs = (fc && fc.hourly) || [];
        if (!hs.length) {
            if (!fc && loading) return petWxCardPending();
            return '<div class="nav-wx-empty">' + (fc && fc.source === 'cma-fallback'
                ? T('petwx.hourly_fallback', {}, '逐小时预报源暂时连不上；七日高低温带和日出日落已用本地推算顶上，稍后会自动重试。')
                : T('petwx.hourly_failed', {}, '逐小时预报暂时取不到,稍后再试。')) + '</div>';
        }
        // 「现在」列按 tzOffset + 本机时钟算出当地当前整点去匹配 hourly[].time；缺 tzOffset 退回第一列，找不到匹配不硬贴。
        const curH = petWxNowHour(fc);
        let nowIdx = 0;
        if (curH) {
            nowIdx = -1;
            for (let k = 0; k < hs.length; k++) {
                if (String(hs[k].time || '').slice(0, 5) === curH) { nowIdx = k; break; }
            }
        }
        return '<div class="nav-wx-hours">' + hs.map(function(h, i) {
            const isNow = i === nowIdx;
            const rainPct = (typeof h.rain === 'number' && h.rain >= 20) ? h.rain : null;
            const rain = rainPct !== null
                ? '<span class="nav-wx-hr-rain">' + rainPct + '%</span>' : '<span class="nav-wx-hr-rain"></span>';
            const tip = [isNow ? T('petwx.now', {}, '现在') : (h.time || ''), h.text || '',
                typeof h.temp === 'number' ? h.temp + '°' : '',
                rainPct !== null ? T('petwx.rain_chance_label', { n: rainPct }, '降水 {n}%') : '',
                (typeof h.windKmh === 'number' && !isNaN(h.windKmh)) ? T('petwx.wind_level_pre', { n: petWindBeaufort(h.windKmh) }, ' {n} 级风') : ''
            ].filter(Boolean).join(' · ');
            return '<div class="nav-wx-hr' + (isNow ? ' is-now' : '') + '" title="' + petWxEsc(tip) + '">' +
                '<span class="nav-wx-hr-t">' + (isNow ? T('petwx.now', {}, '现在') : petWxEsc(h.time || '')) + '</span>' +
                '<span class="nav-wx-hr-ico">' + petWxIcon(petWxKind(h.text, h.isDay !== false), '') + '</span>' +
                '<span class="nav-wx-hr-temp">' + (typeof h.temp === 'number' ? h.temp + '°' : '—') + '</span>' + rain + '</div>';
        }).join('') + '</div><div class="nav-wx-note">' + T('petwx.hourly_note', {}, '从当前小时起未来 24 小时（当地时间）。') + '</div>';
    }
    function petWxToMin(hm) {
        const m = /^(\d{1,2}):(\d{2})$/.exec(String(hm || ''));
        return m ? (+m[1]) * 60 + (+m[2]) : null;
    }
    function petWxDur(min) {
        if (min == null || min < 0) return '';
        const h = Math.floor(min / 60), m = Math.round(min % 60);
        if (h && m) return T('petwx.dur_hm', { h: h, m: m }, '{h} 小时 {m} 分');
        if (h) return T('petwx.dur_h', { h: h }, '{h} 小时');
        return T('petwx.dur_m', { m: Math.max(1, m) }, '{m} 分钟');
    }
    // 太阳位置与倒计时用 tzOffset + 本机当前时钟换算当地墙上时间（不要用预报生成时刻 fc.now.time）；
    // 老数据缺 tzOffset 才退回 fc.now.time。petWxNowHour 返回当地当前整点 HH:00。
    function petWxNowHour(fc) {
        if (fc && typeof fc.tzOffset === 'number' && isFinite(fc.tzOffset)) {
            const d = new Date(Date.now() + fc.tzOffset * 1000);
            return ('0' + d.getUTCHours()).slice(-2) + ':00';
        }
        return '';
    }
    function petWxNowMins(fc) {
        if (fc && typeof fc.tzOffset === 'number' && isFinite(fc.tzOffset)) {
            const d = new Date(Date.now() + fc.tzOffset * 1000);
            return d.getUTCHours() * 60 + d.getUTCMinutes();
        }
        return petWxToMin((fc && fc.now && fc.now.time) || '');
    }
    function petWxCardSun(fc, loading) {
        if (!fc || !fc.sunrise || !fc.sunset) {
            if (!fc && loading) return petWxCardPending();
            return '<div class="nav-wx-empty">' + T('petwx.sun_failed', {}, '日出日落依赖预报数据,暂时取不到。') + '</div>';
        }
        const rise = petWxToMin(fc.sunrise), set = petWxToMin(fc.sunset);
        if (rise == null || set == null || set <= rise) return '<div class="nav-wx-empty">' + T('petwx.sun_incomplete', {}, '日出日落数据不完整。') + '</div>';
        const nowM = petWxNowMins(fc);
        const nextRise = petWxToMin(fc.nextSunrise || '');
        let head = T('petwx.daylight', { dur: petWxDur(set - rise) }, '今日白昼 {dur}');
        let p = null;
        if (nowM != null) {
            if (nowM >= rise && nowM <= set) {
                p = (nowM - rise) / (set - rise);
                head = T('petwx.to_sunset', { dur: petWxDur(set - nowM) }, '距日落 {dur}');
            } else if (nowM < rise) {
                head = T('petwx.to_sunrise', { dur: petWxDur(rise - nowM) }, '距日出 {dur}');
            } else {
                const left = (24 * 60 - nowM) + (nextRise != null ? nextRise : rise);
                head = T('petwx.sundown', {}, '已日落') + ((nextRise != null || rise != null) ? T('petwx.to_next_sunrise', { dur: petWxDur(left) }, ' · 距明日日出 {dur}') : '');
            }
        }
        let marker = '';
        if (p !== null) {
            p = Math.max(0, Math.min(1, p));
            const x = (1 - p) * (1 - p) * 10 + 2 * (1 - p) * p * 100 + p * p * 190;
            const y = (1 - p) * (1 - p) * 80 + 2 * (1 - p) * p * (-56) + p * p * 80;
            marker = '<circle class="nav-wx-sun-halo" cx="' + x.toFixed(1) + '" cy="' + y.toFixed(1) + '" r="11"/>' +
                '<circle class="nav-wx-sun-dot" cx="' + x.toFixed(1) + '" cy="' + y.toFixed(1) + '" r="5"/>';
        }
        const rp = Math.max(0, Math.min(100, (rise / 1440) * 100)).toFixed(1);
        const sp = Math.max(0, Math.min(100, (set / 1440) * 100)).toFixed(1);
        const nowP = nowM != null ? Math.max(0, Math.min(100, (nowM / 1440) * 100)).toFixed(1) : null;
        const isNight = nowM != null && (nowM < rise || nowM > set);
        return '<div class="nav-wx-sun' + (isNight ? ' nav-wx-sun--night' : '') + '">' +
            '<svg class="nav-wx-sun-svg" viewBox="0 0 200 92" aria-hidden="true">' +
            '<defs><linearGradient id="navWxNightFade" x1="0" y1="0" x2="0" y2="1">' +
            '<stop offset="0" stop-color="#9db4ff" stop-opacity=".28"/>' +
            '<stop offset="1" stop-color="#9db4ff" stop-opacity="0"/></linearGradient></defs>' +
            '<path class="nav-wx-sun-fill" d="M10 80 Q100 -56 190 80 Z"/>' +
            '<path class="nav-wx-sun-arc" d="M10 80 Q100 -56 190 80"/>' +
            '<line class="nav-wx-sun-horizon" x1="4" y1="80" x2="196" y2="80"/>' + marker + '</svg>' +
            '<div class="nav-wx-sun-times"><span>' + petWxEsc(fc.sunrise) + T('petwx.sunrise', {}, ' 日出') + '</span><span>' + petWxEsc(fc.sunset) + T('petwx.sunset', {}, ' 日落') + '</span></div>' +
            '<div class="nav-wx-sun-head">' + petWxEsc(head) + '</div>' +
            '<div class="nav-wx-daybar" title="' + T('petwx.daybar_title', {}, '24 小时昼夜条') + '">' +
            '<span class="nav-wx-daybar-day" style="left:' + rp + '%;width:' + (sp - rp) + '%"></span>' +
            (nowP !== null ? '<span class="nav-wx-daybar-now" style="left:' + nowP + '%"></span>' : '') +
            (isNight && nowP !== null ? '<span class="nav-wx-daybar-moon" style="left:' + nowP + '%" aria-hidden="true"></span>' : '') +
            '</div>' +
            '<div class="nav-wx-sun-foot"><span>00:00</span><span>24:00</span></div></div>';
    }

    // ===== 页面状态联动（已移至 pet-core.js；保留分界标记） =====

    function petWxInit() {
        // 天气模块到位后把两处实现挂给 pet-wxchip.js 的实况回调
        window.NavPetWxShow = petWeatherShow;
        window.NavPetWxCardSync = function() {
            if (petWxCardModal && petWxCardModal.classList.contains('show')) petWxCardSync();
        };
    }

        window.NavPetWeather = {
            petSuggest: petSuggest,
            petOpenUrl: petOpenUrl,
            petWeather: petWeather,
            petWeatherCardOpen: petWeatherCardOpen,
            petDailyEn: petDailyEn,
            petWxAlarmWatch: petWxAlarmWatch,
            init: petWxInit
        };
    });
})();
