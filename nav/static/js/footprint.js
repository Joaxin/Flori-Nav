/* 足迹热力图：纯本机（IndexedDB navStore 的 navFootprintsV1），不上报、不跟账号。
   只记真实卡片 click（子页弹窗算主站一次）；面板固定 12 周、5 档热度 + 累计最常打开站点，唯一写操作是清空本机足迹。 */
(function () {
    'use strict';

    function navTr(key, zhDefault, vars) {
        try {
            if (window.NavI18n && window.NavI18n.t) {
                var v = window.NavI18n.t(key, vars);
                if (v && v !== key) return v;
            }
        } catch (e) {}
        var s = zhDefault || key;
        if (vars) s = s.replace(/\{(\w+)\}/g, function (m, k) { return vars[k] != null ? vars[k] : m; });
        return s;
    }

    var KEY = 'navFootprintsV1';
    var KEEP_DAYS = 180;     // 超过半年的日子直接裁掉,IDB 里不会无限长
    var MAX_SITES = 200;     // 单站清单上限,超出按最后访问时间淘汰
    var data = null;         // {v:1, days:{...}, sites:{...}, total, updated}
    var loading = null;
    var saveTimer = null;
    var pending = null;      // 还没落盘的增量:写回时叠到最新存档上,两个标签各记各的也不会互相覆盖(2026-12-27)

    function todayStr(d) {
        d = d || new Date();
        var m = d.getMonth() + 1, day = d.getDate();
        return d.getFullYear() + '-' + (m < 10 ? '0' + m : m) + '-' + (day < 10 ? '0' + day : day);
    }
    function dayKeyOf(url, name) { return url; }
    function emptyData() { return {v: 1, days: {}, sites: {}, total: 0, updated: 0}; }
    function normalize(raw) {
        var d = (raw && typeof raw === 'object') ? raw : emptyData();
        if (!d.days || typeof d.days !== 'object') d.days = {};
        if (!d.sites || typeof d.sites !== 'object') d.sites = {};
        d.v = 1;
        d.total = Number(d.total) || 0;
        d.updated = Number(d.updated) || 0;
        return d;
    }
    function lsRead() {
        try { return JSON.parse(window.navStorageGet(KEY) || 'null'); } catch (e) { return null; }
    }
    function storeGet() {
        if (window.navStore && window.navStore.get) {
            return window.navStore.get(KEY, null).then(function (v) {
                return normalize(v == null ? lsRead() : v);
            }).catch(function () { return normalize(lsRead()); });
        }
        return Promise.resolve(normalize(lsRead()));
    }
    function storeSet(val) {
        if (window.navStore && window.navStore.set) return window.navStore.set(KEY, val);
        try { localStorage.setItem(KEY, JSON.stringify(val)); return Promise.resolve(true); }
        catch (e) { return Promise.resolve(false); }
    }
    function load() {
        if (!loading) loading = storeGet().then(function (d) { data = d; return d; });
        return loading;
    }
    function addDelta(url, name, day) {
        var d = pending || (pending = {days: {}, sites: {}, total: 0});
        var bucket = d.days[day] || (d.days[day] = {});
        bucket[url] = (Number(bucket[url]) || 0) + 1;
        var site = d.sites[url] || (d.sites[url] = {name: '', n: 0, last: 0});
        site.name = String(name || site.name || url).slice(0, 80);
        site.n += 1;
        site.last = Date.now();
        d.total += 1;
    }
    // 把 delta(只含增量)叠进 base(已 normalize,原地改),顺手裁掉过期数据
    function mergeDelta(base, delta) {
        Object.keys(delta.days).forEach(function (day) {
            var b = base.days[day] || (base.days[day] = {});
            var src = delta.days[day];
            Object.keys(src).forEach(function (u) { b[u] = (Number(b[u]) || 0) + src[u]; });
        });
        Object.keys(delta.sites).forEach(function (u) {
            var s = base.sites[u] || (base.sites[u] = {name: '', n: 0, last: 0});
            var ds = delta.sites[u];
            s.n = (Number(s.n) || 0) + ds.n;
            if (ds.last >= (Number(s.last) || 0)) { s.last = ds.last; if (ds.name) s.name = ds.name; }
            else if (!s.name && ds.name) s.name = ds.name;
        });
        base.total = (Number(base.total) || 0) + delta.total;
        prune(base);
        return base;
    }
    // 打开面板/写回前重读最新存档:别的标签写进去的记录也能看到,内存里没落盘的增量照旧叠在上面
    function refresh() {
        return storeGet().then(function (d) {
            data = pending ? mergeDelta(d, pending) : d;
            return data;
        });
    }
    function prune(d) {
        var limit = new Date();
        limit.setDate(limit.getDate() - KEEP_DAYS);
        var limitStr = todayStr(limit);
        Object.keys(d.days).forEach(function (k) { if (k < limitStr) delete d.days[k]; });
        var urls = Object.keys(d.sites);
        if (urls.length > MAX_SITES) {
            urls.sort(function (a, b) { return (d.sites[a].last || 0) - (d.sites[b].last || 0); });
            urls.slice(0, urls.length - MAX_SITES).forEach(function (u) { delete d.sites[u]; });
        }
    }
    function persist() {
        if (!data) return;
        clearTimeout(saveTimer);
        saveTimer = setTimeout(flush, 900);
    }
    // 落盘:不整包覆写,而是在 navStore.update 的单个事务里读最新存档→叠增量→写回
    function flush() {
        saveTimer = 0;
        var delta = pending;
        pending = null;
        if (!delta) return;
        var ns = window.navStore;
        function apply(cur) {
            var merged = mergeDelta(normalize(cur), delta);
            merged.updated = Date.now();
            return merged;
        }
        var p = (ns && ns.update)
            ? ns.update(KEY, emptyData(), apply)
            : storeGet().then(function (cur) {
                var merged = apply(cur);
                return storeSet(merged).then(function () { return merged; });
            });
        Promise.resolve(p).then(function (merged) {
            merged = normalize(merged);
            if (pending) data = mergeDelta(merged, pending);   // 写回期间又有新点击:内存视图补上
            else data = merged;
            if (panel && panel.classList.contains('show')) render();
        }).catch(function () {});
    }

    // 记一次打开:成功/失败都不影响点站本身,所有异常就地吞掉
    function record(url, name) {
        url = String(url || '').trim();
        if (!url) return;
        Promise.resolve(load()).then(function () {
            if (!data) data = emptyData();
            var day = todayStr();
            var bucket = data.days[day] || (data.days[day] = {});
            var key = dayKeyOf(url, name);
            bucket[key] = (Number(bucket[key]) || 0) + 1;
            var site = data.sites[url] || (data.sites[url] = {name: '', n: 0, last: 0});
            site.name = String(name || site.name || url).slice(0, 80);
            site.n = (Number(site.n) || 0) + 1;
            site.last = Date.now();
            data.total = (Number(data.total) || 0) + 1;
            addDelta(url, name, day);
            persist();
        }).catch(function () { /* 本机存储坏了不影响上网 */ });
    }

    // ---------- 统计 ----------
    function stats() {
        var d = data || emptyData();
        var days = Object.keys(d.days).filter(function (k) {
            var sum = 0;
            Object.keys(d.days[k] || {}).forEach(function (u) { sum += Number(d.days[k][u]) || 0; });
            return sum > 0;
        });
        var active = days.length;
        // 连续天数:从今天往回数,断一天就停(今天还没开站就从昨天起算,避免早上打开面板显示 0)
        var streak = 0;
        var probe = new Date();
        if (!days.length) return {total: 0, active: 0, streak: 0, sites: 0};
        if (days.indexOf(todayStr(probe)) < 0) probe.setDate(probe.getDate() - 1);
        while (days.indexOf(todayStr(probe)) >= 0) { streak++; probe.setDate(probe.getDate() - 1); }
        return {total: Number(d.total) || 0, active: active, streak: streak,
                sites: Object.keys(d.sites).length};
    }
    function topSites(n) {
        var d = data || emptyData();
        return Object.keys(d.sites).map(function (url) {
            var s = d.sites[url] || {};
            return {url: url, name: s.name || url, n: Number(s.n) || 0};
        }).sort(function (a, b) { return b.n - a.n; }).slice(0, n || 8);
    }

    // ---------- 面板 ----------
    var panel = null, listBox = null, statsBox = null, topBox = null, monthsBox = null;

    function levelOf(count) {
        if (!count) return 0;
        if (count <= 1) return 1;
        if (count <= 3) return 2;
        if (count <= 7) return 3;
        return 4;
    }
    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
            return {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c];
        });
    }
    function render() {
        if (!panel) return;
        var st = stats();
        statsBox.innerHTML =
            '<span>' + navTr('foot.opened-n', '<b>{n}</b> 次打开', { n: st.total }) + '</span>' +
            '<span>' + navTr('foot.active-days', '<b>{n}</b> 天有记录', { n: st.active }) + '</span>' +
            '<span>' + navTr('foot.streak-days', '<b>{n}</b> 天连续', { n: st.streak }) + '</span>' +
            '<span>' + navTr('foot.sites-n', '<b>{n}</b> 个站', { n: st.sites }) + '</span>';

        // 12 周 × 7 天,周一为每列第一格;末尾对齐到今天所在的周
        var today = new Date();
        var mondayOffset = (today.getDay() + 6) % 7;        // 0=周一
        var lastMonday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - mondayOffset);
        var start = new Date(lastMonday.getFullYear(), lastMonday.getMonth(), lastMonday.getDate() - 11 * 7);
        var cells = [];
        for (var i = 0; i < 84; i++) {
            var d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
            var key = todayStr(d);
            var count = 0;
            if (data && data.days[key]) {
                Object.keys(data.days[key]).forEach(function (u) { count += Number(data.days[key][u]) || 0; });
            }
            var future = d > today;
            cells.push({date: key, md: (d.getMonth() + 1) + '-' + d.getDate(), count: count,
                        future: future, level: future ? -1 : levelOf(count)});
        }
        listBox.innerHTML = cells.map(function (c) {
            var cls = c.future ? 'nav-foot__cell is-future' : 'nav-foot__cell l' + c.level;
            var tip = c.date + ' · ' + (c.future ? navTr('foot.future', '还没到')
                : (c.count ? navTr('gm.clicks_n', '{n} 次', { n: c.count }) : navTr('foot.not-opened', '没打开')));
            return '<span class="' + cls + '" title="' + esc(tip) + '" data-date="' + c.date + '"></span>';
        }).join('');
        listBox.setAttribute('data-days', String(cells.length));

        // 12 列月轴：每个格是一周,标出这周里出现的月初;第一列没跨月时补当前月。
        if (monthsBox) {
            var labels = [];
            for (var w = 0; w < 12; w++) {
                var label = '';
                for (var d = 0; d < 7; d++) {
                    var probe = new Date(start.getFullYear(), start.getMonth(), start.getDate() + w * 7 + d);
                    if (probe.getDate() === 1) label = navTr('foot.month-label', '{n} 月', { n: probe.getMonth() + 1 });
                }
                if (!label && w === 0) {
                    var first = new Date(start.getFullYear(), start.getMonth(), start.getDate());
                    label = navTr('foot.month-label', '{n} 月', { n: first.getMonth() + 1 });
                }
                labels.push(label);
            }
            monthsBox.innerHTML = labels.map(function (m) { return '<span>' + esc(m) + '</span>'; }).join('');
        }

        var top = topSites(8);
        if (!top.length) {
            topBox.innerHTML = '<div class="nav-foot__empty">' + navTr('foot.empty', '还没有记录:点开任意站点卡片就会开始记。') + '</div>';
        } else {
            var max = top[0].n || 1;
            topBox.innerHTML = top.map(function (s) {
                var pct = Math.max(4, Math.round((s.n / max) * 100));
                return '<div class="nav-foot__site"><span class="nav-foot__sname" title="' + esc(s.name) + '">' +
                    esc(s.name) + '</span><span class="nav-foot__bar"><i style="width:' + pct + '%"></i></span>' +
                    '<span class="nav-foot__sn">' + s.n + '</span></div>';
        }).join('');
        }
    }

    function buildPanel() {
        panel = document.createElement('div');
        panel.id = 'navFootPanel';
        panel.className = 'nav-foot';
        panel.setAttribute('aria-hidden', 'true');
        panel.innerHTML =
            '<div class="nav-foot__backdrop" data-foot-close></div>' +
            '<div class="nav-foot__box" role="dialog" aria-modal="true" aria-label="' + navTr('card.activity-heatmap', '足迹热力图') + '">' +
            '  <div class="nav-foot__head"><i class="fas fa-fire"></i><b>' + navTr('card.activity-heatmap', '足迹热力图') + '</b>' +
            '    <span class="nav-foot__tag">' + navTr('gm.stats_local_only', '仅本机') + '</span>' +
            '    <button type="button" class="btn-close ms-auto" aria-label="' + navTr('card.close', '关闭') + '" data-foot-close></button></div>' +
            '  <div class="nav-foot__stats" id="navFootStats"></div>' +
            '  <div class="nav-foot__heatwrap">' +
            '    <div class="nav-foot__wd" aria-hidden="true"><span>' + navTr('foot.wd-mon', '一') + '</span><span></span><span>' + navTr('foot.wd-wed', '三') + '</span><span></span><span>' + navTr('foot.wd-fri', '五') + '</span><span></span><span>' + navTr('foot.wd-sun', '日') + '</span></div>' +
            '    <div class="nav-foot__heatcol">' +
            '      <div class="nav-foot__months" id="navFootMonths" aria-hidden="true"></div>' +
            '      <div class="nav-foot__heat" id="navFootHeat" aria-label="' + navTr('foot.heat-aria', '最近 12 周每日打开次数') + '"></div>' +
            '    </div>' +
            '  </div>' +
            '  <div class="nav-foot__legend"><span>' + navTr('foot.legend-low', '少') + '</span><i class="l0"></i><i class="l1"></i><i class="l2"></i><i class="l3"></i><i class="l4"></i><span>' + navTr('foot.legend-high', '多') + '</span></div>' +
            '  <div class="nav-foot__sub">' + navTr('foot.top-sites', '最常打开的站') + '</div>' +
            '  <div class="nav-foot__top" id="navFootTop"></div>' +
            '  <div class="nav-foot__foot"><span>' + navTr('foot.local-note', '记录只存在这台浏览器,换设备/清缓存即归零。') + '</span>' +
            '    <button type="button" class="btn btn-sm btn-link text-danger p-0 ms-auto" id="navFootClear">' + navTr('foot.clear', '清空本机足迹') + '</button></div>' +
            '</div>';
        document.body.appendChild(panel);
        statsBox = panel.querySelector('#navFootStats');
        listBox = panel.querySelector('#navFootHeat');
        monthsBox = panel.querySelector('#navFootMonths');
        topBox = panel.querySelector('#navFootTop');

        panel.addEventListener('click', function (e) {
            if (e.target.closest('[data-foot-close]')) { closePanel(); return; }
            if (e.target.closest('#navFootClear')) clearAll();
        });
        document.addEventListener('keydown', function (e) {
            if (!panel.classList.contains('show')) return;
            if (e.key === 'Escape' && !e.isComposing) { e.preventDefault(); closePanel(); }
        });
    }

    function openPanel() {
        if (!panel) buildPanel();
        panel.classList.add('show');
        panel.setAttribute('aria-hidden', 'false');
        document.body.classList.add('nav-foot-open');
        document.dispatchEvent(new CustomEvent('nav:overlay-open'));   // 让站内悬停提示收起,别压在面板上
        refresh().then(render);
    }
    function closePanel() {
        if (!panel) return;
        panel.classList.remove('show');
        panel.setAttribute('aria-hidden', 'true');
        document.body.classList.remove('nav-foot-open');
    }
    function clearAll() {
        var done = function () {
            clearTimeout(saveTimer);   // 清空前还没落盘的写入不能再把旧数据写回去
            pending = null;
            data = emptyData();
            storeSet(data);
            loading = Promise.resolve(data);
            render();
            if (window.navToast) window.navToast(navTr('foot.cleared-toast', '本机足迹已清空'));
        };
        if (window.navConfirm) {
            window.navConfirm({title: navTr('foot.clear', '清空本机足迹'),
                               body: navTr('foot.clear-confirm-body', '只删这台浏览器里的打开记录,不影响站点与书签。'),
                               confirmLabel: navTr('menu.clear', '清空'), danger: true}).then(function (ok) { if (ok) done(); });
        } else {
            done();
        }
    }

    // ---------- 采集:真实卡片 click(捕获阶段,子页弹窗也照记) ----------
    document.addEventListener('click', function (e) {
        if (!e.target || !e.target.closest) return;
        var a = e.target.closest('[data-site-item] a.site-card');
        if (!a) return;
        var item = a.closest('[data-site-item]');
        record(item.getAttribute('data-url') || a.getAttribute('href'),
               item.getAttribute('data-name') || (a.textContent || '').trim());
    }, true);

    // 入口:导出菜单 / 更多菜单里的「足迹热力图」(两套菜单可能同时渲染,用 data 属性委托)
    document.addEventListener('click', function (e) {
        if (e.target && e.target.closest && e.target.closest('[data-nav-foot]')) openPanel();
    });

    // 打开面板时把计数先读出来(异步 IDB);提示别的模块可以随时调用
    window.navFootprint = {record: record, openPanel: openPanel, closePanel: closePanel,
                           clear: clearAll, _load: load, _data: function () { return data; }};
})();
