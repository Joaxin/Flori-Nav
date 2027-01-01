/* 导出 / 导入（JSON 预览 + 浏览器书签）/ 恢复内置。
   共享工具从 window 取用，URL 读 #navIeUrls；对外无接口，仅事件绑定。 */
jQuery(function ($) {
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
    const csrf = window.navCsrf, showToast = window.navToast;
    const siteMap = window.siteMap;
    const IE_URLS = (() => { try { return JSON.parse(document.getElementById('navIeUrls').textContent) || {}; } catch (e) { return {}; } })();

    // 读文本文件:先按 UTF-8 严格解码,失败再回退 GBK(Windows 导出的旧书签常见 GBK),
    // 避免中文书签导入后变乱码。
    function readTextAuto(file) {
        return new Promise(function(resolve, reject) {
            const reader = new FileReader();
            reader.onload = function() {
                const buf = reader.result;
                try { resolve(new TextDecoder('utf-8', {fatal: true}).decode(buf)); return; } catch (e) {}
                try { resolve(new TextDecoder('gbk').decode(buf)); return; } catch (e2) {}
                resolve(new TextDecoder('utf-8').decode(buf));
            };
            reader.onerror = function() { reject(reader.error || new Error('read failed')); };
            reader.readAsArrayBuffer(file);
        });
    }
    // 导出 JSON(直接下载)
    $('#navExportBtn').on('click', function() {
        window.location.href = IE_URLS.export;
    });

    // 导出浏览器书签(Netscape HTML,服务端生成)
    $('#navExportBookmarkBtn').on('click', function() { window.location.href = IE_URLS.exportBookmark; });

    // 退出主人态(2026-11-21 单入口):清 cookie 后同一个地址回到访客页,不换 URL
    $('#navLogoutBtn').on('click', function() {
        $.ajax({
            url: IE_URLS.logout, type: 'POST', timeout: 15000,
            beforeSend: xhr => xhr.setRequestHeader('X-CSRFToken', csrf()),
            success: function() { window.location.href = IE_URLS.home; },
            error: function() { showToast(navTr('ie.logout-failed', '退出失败，请重试')); }
        });
    });

    // 导入 JSON(.html/.htm 走书签解析预览,其余按原 JSON 逻辑)
    $('#navImportBtn').on('click', function() { $('#navImportInput').val('').trigger('click'); });
    $('#navImportInput').on('change', function() {
        const file = this.files[0];
        if (!file) return;
        if (/\.html?$/i.test(file.name || '')) {   // 浏览器书签:先解析预览,再走同一落库管道
            navBmReadFile(file);
            this.value = '';
            return;
        }
        navJsonPreview(file);   // A:先预览确认,不再直接写库
    });
    let bmJsonFile = null;      // 非空 = 当前预览是 JSON 文件(确认时原样上传,工具不进勾选)
    function navJsonPreview(file) {
        readTextAuto(file).then(function(text) {
            let data;
            try { data = JSON.parse(String(text || '')); }
            catch (e) { showToast(navTr('ie.invalid-json', '这不是合法的 JSON 导出文件')); return; }
            if (!data || !Array.isArray(data.sites)) {
                showToast(navTr('ie.bad-format', '格式不对:要的是含 sites 数组的导航 JSON')); return;
            }
            bmJsonFile = file;
            bmCleanSeq++; bmCleanStats = null; bmCleaning = false;
            const known = {};
            Object.keys(siteMap || {}).forEach(function(k) { known[navBmNormalize(k)] = siteMap[k]; });
            bmItems = [];
            bmExcluded.clear();
            const rows = [];
            let added = 0, exists = 0;
            data.sites.forEach(function(it) {
                const url = navBmNormalize(it.url);
                const hit = known[url];
                if (hit) exists++; else added++;
                bmItems.push({name: it.name, url: url, description: it.description || '',
                              category: it.category, subcat: it.subcat});
                rows.push({name: it.name, url: url, cat: it.category, sub: it.subcat,
                           badge: hit ? navTr('ie.badge-exists', '已存在') : navTr('ie.badge-new', '新增'),
                           cls: hit ? 'text-bg-warning' : 'text-bg-success'});
            });
            $('#bmModalTitle').html('<i class="fas fa-file-import me-2 acc-ico"></i>' + navTr('ie.json-preview-title', '导入 JSON 预览')
                + '<small class="text-muted fw-normal fs-6">' + navTr('ie.json-preview-note', '确认后原样入库,工具 {tools} 个随文件一起导入', {tools: (data.tools || []).length}) + '</small>');
            $('#bmSummary').html(navTr('ie.json-summary', '共 {n} 个站点:新增 {added},已存在 {exists} (JSON 文件按整包导入)',
                {n: data.sites.length, added: added, exists: exists}));
            bmRenderRows(rows);
            $('#bmImportConfirm').prop('disabled', bmItems.length === 0);
            $('#bmMetaWrap').addClass('d-none');   // JSON 恢复走原文件,不提供抓简介/合并
            $('#bmMergeWrap').addClass('d-none');
            bootstrap.Modal.getOrCreateInstance(document.getElementById('bookmarkModal')).show();
        }).catch(function() { showToast(navTr('ie.read-file-failed', '读取文件失败')); });
    }
    function _legacy_json_import(file, wipe) {
        const fd = new FormData();
        fd.append('nav_file', file);
        if (wipe) fd.append('wipe', '1');
        $.ajax({
            url: IE_URLS.import, type: 'POST', data: fd, timeout: 120000,
            processData: false, contentType: false,
            beforeSend: xhr => xhr.setRequestHeader('X-CSRFToken', csrf()),
            success: function(data) { try { sessionStorage.setItem('navPetWelcome', navTr('ie.pet-welcome-new', '导入的 {n} 个新伙伴', {n: data.created})); } catch (e) {} showToast(navTr('ie.import-done', '导入完成：新增 {created}，更新 {updated}', {created: data.created, updated: data.updated}) + (data.wiped ? navTr('ie.import-done-wiped', '，已清空 {wiped}', {wiped: data.wiped}) : '')); setTimeout(() => location.reload(), 900); },
            error: function(xhr) { showToast((xhr.responseJSON && xhr.responseJSON.message) || navTr('ie.import-failed', '导入失败')); }
        });
    }
    const bmExcluded = new Set();   // 预览里被取消勾选的 bmItems 下标
    // 导入方式(2026-11-24):合并 = 保留现有、同网址 upsert;覆盖 = 先清空现有站点再导入。
    // 只作用于 NavSite;分类显隐/排序与工具不动。
    let bmMode = 'merge';
    let bmWipeOK = false;   // 覆盖模式已确认过清库(同一次弹窗只问一次)
    $('#bmModeGroup').on('click', '[data-bm-mode]', function () {
        bmMode = String($(this).attr('data-bm-mode')) === 'replace' ? 'replace' : 'merge';
        bmWipeOK = false;
        $('#bmModeGroup [data-bm-mode]').removeClass('btn-secondary').addClass('btn-outline-secondary');
        $(this).removeClass('btn-outline-secondary').addClass('btn-secondary');
        $('#bmReplaceWarn').toggleClass('d-none', bmMode !== 'replace');
    });

    // ===== 浏览器书签导入:前端解析 Netscape HTML → 预览 → 复用 nav_import 端点 =====
    const BM_BATCH = 200;   // 前端分批大小:每批 POST 到 nav_import;大书签集(实测 Firefox 2154 条)逐批全量入库,不再有单次上限
    // 导入时抓 meta description(2026-11-12,可选):每条都真去访问对方首页,单条最坏 8s 超时。
    // 并发只给 2 —— 服务端是同步 WSGI,4 条并发就可能把 worker 占满,入库批次跟着排队。
    const BM_META_CONCURRENCY = 2;
    const BM_META_BUDGET_MS = 4 * 60 * 1000;
    // 2026-12-05:不再往简介里塞「书签分类:xxx」占位(用户要求卡片别显示这行)。
    // 旧数据里可能还留着这种文案,仍要能被认成"没有真简介",所以前缀照旧保留。
    const BM_FALLBACK_DESC = '书签分类:';   // 与后端 NAV_FALLBACK_DESC_PREFIX 同义
    let bmMetaAbort = false;   // 抓简介阶段被取消
    let bmAbortAll = false;    // 整个导入被取消(关掉预览框)
    let bmMetaRunSeq = 0;      // 每轮预览/抓取递增,旧请求的结果不能画进新预览
    let bmMetaXhrs = [];       // 飞行中的抓简介请求,新开预览/关窗时 abort
    function bmAbortMetaXhrs() {
        var list = bmMetaXhrs;
        bmMetaXhrs = [];
        list.forEach(function(x) { try { x.abort(); } catch (e) {} });
    }
    let bmItems = [];          // 当前预览里的可导入条目(新增+已存在);合并模式下含 children
    let bmRaw = [];            // 解析出的原始条目,切换「合并/分别导入」时据此重算
    let bmKnown = {};          // 规范网址 → 库里已有记录 {id,name,d}
    let bmMergeOn = true;      // 同域名合并为一个站点(其余作为子网页)
    let bmDescEls = {};        // 预览行里显示简介的节点,抓取完原地刷新
    let bmMetaHits = 0;
    let bmCleanSeq = 0;       // 自动清洗请求序号:关预览/换文件后旧结果不能画进新预览
    let bmCleanStats = null;  // 最近一次自动清洗统计 {titles,descriptions,categories,subcats}
    let bmCleaning = false;   // 正在向后端清洗标题/简介/分类
    // 网址归一化:去空白、补 https://、只把 scheme/host 转小写(路径/参数大小写敏感,不能整串小写)、去结尾斜杠
    function navBmNormalize(u) {
        u = String(u || '').trim();
        if (!u) return '';
        if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
        const m = u.match(/^(https?):\/\/([^\/?#]*)(.*)$/i);
        if (!m) return u.replace(/\/+$/, '');
        return (m[1].toLowerCase() + '://' + m[2].toLowerCase() + (m[3] || '')).replace(/\/+$/, '');
    }
    function navBmReadFile(file) {
        readTextAuto(file).then(function(text) { navBmOpen(String(text || '')); })
            .catch(function() { showToast(navTr('ie.read-file-failed', '读取文件失败')); });
    }
    // 解析收藏夹 HTML：根 DL → 递归 DT；H3=文件夹（1层大类、2层小分类、3层+拼 ' / '），A=书签；书签栏容器层不占层级。
    function bmIsToolbarFolder(h3) {
        return String(h3.getAttribute('personal_toolbar_folder') || '').toLowerCase() === 'true';
    }
    // 子 DL 定位:标准导出里 <DL> 会被 HTML 解析器嵌进 <DT> 内部;个别来源写成紧随的兄弟 DL,一并容错
    function bmChildDl(node) {
        const inner = node.querySelector(':scope > dl');
        if (inner) return inner;
        const nx = node.nextElementSibling;
        return (nx && nx.nodeName === 'DL') ? nx : null;
    }
    function bmParse(text) {
        const doc = new DOMParser().parseFromString(text, 'text/html');
        // 固定取根 DL：旧逻辑猜书签栏会误中 Firefox 内置「Mozilla Firefox」文件夹（2154 条只解析出 4 条）。
        const rootDl = doc.querySelector('body dl') || doc.querySelector('dl');
        if (!rootDl) return null;
        const out = [];
        const usedDl = new Set();   // 防重复遍历(兄弟 DL 容错与透传可能走到同一个 DL)
        function handleDt(node, category, subcat) {
            const h3 = node.querySelector(':scope > h3');
            const a = node.querySelector(':scope > a');
            if (h3) {
                const name = (h3.textContent || '').trim();
                const childDl = bmChildDl(node);
                if (childDl) usedDl.add(childDl);
                if (bmIsToolbarFolder(h3)) {              // 容器层:透传,不占层级
                    if (childDl) walkList(childDl.children, category, subcat);
                    return;
                }
                if (!category) { if (childDl) walkList(childDl.children, name, ''); return; }          // 第 1 层文件夹 → 大类
                if (!subcat) { if (childDl) walkList(childDl.children, category, name); return; }      // 第 2 层 → 小分类
                if (childDl) { walkList(childDl.children, category, subcat + ' / ' + name); return; }  // 第 3 层及更深 → 拼进小分类
                return;
            }
            if (a) {
                // Netscape 书签的 <DD> 就是描述;老实现只读 <A> 的标题,导入后 description 全是空
                let desc = '';
                const dd = node.nextElementSibling;
                const holder = (dd && dd.nodeName === 'DD') ? dd : node.querySelector(':scope > dd');
                if (holder && !holder.querySelector('dl')) {
                    desc = (holder.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 200);
                }
                // 书签没有 <DD> 就留空:分类路径已经写进 category/subcat,不必再抄一遍当简介
                out.push({name: (a.textContent || '').trim(), url: a.getAttribute('href'),
                          description: desc,
                          category: category || navTr('order.uncategorized', '未分类'), subcat: subcat || ''});
            }
        }
        // DT 按层级处理；DD 与兄弟 DL 是透明容器，必须继续下钻（兼容 Firefox <DT><H3/></DT><DD><DL> 写法，否则丢整棵子树）。
        function walkList(children, category, subcat) {
            Array.prototype.forEach.call(children, function(node) {
                if (node.nodeName === 'DT') { handleDt(node, category, subcat); return; }
                if (node.nodeName === 'DD' || node.nodeName === 'DL') {
                    if (node.nodeName === 'DL') {
                        if (usedDl.has(node)) return;
                        usedDl.add(node);
                    }
                    walkList(node.children, category, subcat);
                }
            });
        }
        walkList(rootDl.children, '', '');
        return out;
    }
    // 同域名归并键:去掉 www. 后取可注册域(常见双段后缀单独列,不建完整 eTLD 表)
    const BM_MULTI_SUFFIX = ['com.cn', 'net.cn', 'org.cn', 'gov.cn', 'edu.cn', 'co.uk', 'org.uk',
                             'ac.uk', 'co.jp', 'ne.jp', 'co.kr', 'com.hk', 'com.tw', 'com.au',
                             'com.br', 'com.mx', 'com.sg', 'com.tr', 'com.ru'];
    function bmHostKey(u) {
        let host = '';
        try { host = new URL(u).hostname.toLowerCase(); } catch (e) { return ''; }
        host = host.replace(/^www\./, '');
        const parts = host.split('.');
        if (parts.length <= 2) return host;
        const tail2 = parts.slice(-2).join('.');
        return BM_MULTI_SUFFIX.indexOf(tail2) >= 0 ? parts.slice(-3).join('.') : tail2;
    }
    // 真简介 vs「书签分类:」兜底占位
    function bmRealDesc(d) {
        d = String(d || '').trim();
        return !!d && d.indexOf(BM_FALLBACK_DESC) !== 0;
    }
    // 这条要不要抓:书签里没真简介,且库里也没有(库里已有就跳过 —— 再次导入只补缺)
    function bmNeedMeta(s) {
        if (bmRealDesc(s.description) && !s._autoDesc) return false;
        const hit = bmKnown[s.url];
        return !(hit && hit.d);
    }
    // 进度条分两段:抓简介 0~50、入库 50~100,抓完不会突然倒回 0
    function bmBar(pct) {
        pct = Math.max(0, Math.min(100, Math.round(pct)));
        $('#bmProgressBar').css('width', pct + '%').attr('aria-valuenow', pct);
    }
    // 抓简介:写回 bmItems 的同一个对象;失败只计数不中断(导入照常进行)
    function bmFetchMetaAll(list) {
        const runSeq = ++bmMetaRunSeq;
        bmAbortMetaXhrs();
        const targets = list.filter(bmNeedMeta);
        return new Promise(function(resolve) {
            const stats = {total: targets.length, ok: 0, fail: 0, stop: 'done', left: 0};
            if (!targets.length) { resolve(stats); return; }
            const started = Date.now();
            let cursor = 0, active = 0, done = 0, closed = false;
            function isStale() { return runSeq !== bmMetaRunSeq; }
            function report() {
                if (closed || isStale()) return;   // 取消/换预览后别再刷新文案,否则会把「已取消」冲掉
                bmBar(done * 50 / targets.length);
                $('#bmSummary').text(navTr('ie.summary-fetch-meta', '抓取简介 {done}/{total} (成功 {ok} · 失败 {fail})',
                    {done: done, total: targets.length, ok: stats.ok, fail: stats.fail}));
            }
            function close(stop) {   // 抓完/取消/超预算都走这里,只 resolve 一次
                if (closed) return;
                closed = true;
                stats.stop = stop;
                stats.left = Math.max(0, targets.length - done);
                resolve(stats);
            }
            function next() {
                if (closed) return;
                if (isStale()) { close('abort'); return; }
                if (bmMetaAbort) { close('abort'); return; }
                if (Date.now() - started > BM_META_BUDGET_MS) { close('budget'); return; }   // 预算用完,剩下不抓
                if (cursor >= targets.length) { if (!active) close('done'); return; }
                const s = targets[cursor++];
                active++;
                const xhr = $.ajax({
                    url: IE_URLS.fetchMeta, type: 'POST', contentType: 'application/json',
                    data: JSON.stringify({url: s.url}), timeout: 12000,
                    beforeSend: x => x.setRequestHeader('X-CSRFToken', csrf()),
                    success: function(data) {
                        if (closed || isStale()) return;
                        const d = String((data && data.description) || '').trim();
                        if (d) { s.description = d.slice(0, 200); s._autoDesc = false; stats.ok++; } else { stats.fail++; }
                        bmPaintDesc(s);
                    },
                    error: function() { if (!closed && !isStale()) stats.fail++; },
                    complete: function() {
                        const i = bmMetaXhrs.indexOf(xhr);
                        if (i >= 0) bmMetaXhrs.splice(i, 1);
                        active--; done++;
                        if (isStale()) close('abort');
                        report(); next();
                    }
                });
                bmMetaXhrs.push(xhr);
                if (active < BM_META_CONCURRENCY) next();
            }
            report();
            next();
        });
    }
    // 预览行的简介栏原地刷新(抓取过程中逐条更新)
    function bmPaintDesc(s) {
        const el = bmDescEls[s._i];
        if (!el) return;
        const real = bmRealDesc(s.description) && !s._autoDesc;
        $(el).text(s.description ? s.description : navTr('ie.desc-empty', '（无简介）')).toggleClass('bm-desc-ok', real);
    }
    // 同域名分组的规模:只用来决定「要不要问用户合并」
    function bmGroupStats() {
        const seen = {}, count = {}, order = [];
        bmRaw.forEach(function(it) {
            const url = navBmNormalize(it.url);
            if (!url || seen[url]) return;
            seen[url] = 1;
            const key = bmHostKey(url) || url;
            if (!count[key]) { count[key] = 1; order.push(key); } else count[key] += 1;
        });
        let groups = 0, kids = 0;
        order.forEach(function(k) { if (count[k] > 1) { groups++; kids += count[k]; } });
        return {groups: groups, kids: kids};
    }
    // 同源合并时选主站的分数:首页/空路径最优先,其次路径更短,查询/锚点靠后
    function bmUrlScore(url) {
        try {
            const u = new URL(url);
            const path = (u.pathname || '/').replace(/\/+$/, '');
            return path.length * 10 + (u.search ? 2 : 0) + (u.hash ? 1 : 0);
        } catch (e) { return 1e6; }
    }
    // 原始解析结果 → 预览数据(切换合并/独立都走这里,不重新解析文件)
    function bmBuild() {
        const seen = {}, entries = [], ops = [];
        let skipped = 0, dup = 0, seq = 0;
        bmRaw.forEach(function(it) {
            const raw = String(it.url || '').trim();
            const url = navBmNormalize(raw);
            // 无 href,或有协议但不是 http(s)(javascript:/ftp:/chrome:// 等)→ 跳过
            if (!raw || (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw) && !/^https?:\/\//i.test(raw))) {
                skipped++;
                ops.push({seq: seq++, skip: {name: it.name, url: raw || navTr('ie.link-none', '(无链接)'), cat: it.category, sub: it.subcat,
                                             badge: navTr('ie.badge-skip', '跳过'), cls: 'text-bg-secondary'}});
                return;
            }
            if (seen[url]) { dup++; return; }   // 同一份文件里重复的网址只留第一条
            seen[url] = 1;
            const rec = {name: it.name, url: url, description: it.description || '',
                         category: it.category, subcat: it.subcat, _autoDesc: !!it._autoDesc};
            entries.push({rec: rec, key: bmHostKey(url) || '', seq: seq++});
        });
        // 同域名分组:先按「首页 > 路径最短」选出主站,其余作为子页挂上去
        const byKey = {}, order = [];
        entries.forEach(function(e) {
            if (!e.key) return;
            if (!byKey[e.key]) { byKey[e.key] = []; order.push(e.key); }
            byKey[e.key].push(e);
        });
        const mainOf = {};
        order.forEach(function(k) {
            const g = byKey[k];
            if (g.length < 2) return;
            let best = g[0];
            g.forEach(function(e) {
                const sc = bmUrlScore(e.rec.url), bs = bmUrlScore(best.rec.url);
                if (sc < bs || (sc === bs && e.seq < best.seq)) best = e;
            });
            mainOf[k] = best;
        });
        const items = [];
        let added = 0, exists = 0, mergedRows = 0, mergedKids = 0;
        entries.forEach(function(e) {
            const key = e.key;
            if (bmMergeOn && key && mainOf[key]) {
                if (e !== mainOf[key]) return;   // 子页在渲染主站时一次性挂上
                const g = byKey[key], kids = [], kidSeen = {};
                g.forEach(function(x) {
                    if (x === e || !x.rec.url || kidSeen[x.rec.url]) return;
                    kidSeen[x.rec.url] = 1;
                    kids.push({name: x.rec.name, url: x.rec.url});
                });
                if (kids.length) {
                    e.rec.children = kids;
                    mergedRows++; mergedKids += kids.length;
                }
            }
            const rec = e.rec;
            if (bmKnown[rec.url]) exists++; else added++;
            rec._i = items.length;
            items.push(rec);
            ops.push({seq: e.seq, item: rec._i});
        });
        ops.sort(function(a, b) { return a.seq - b.seq; });
        const rows = ops.map(function(op) {
            if (op.skip) return op.skip;
            const rec = items[op.item];
            const hit = bmKnown[rec.url];
            const n = (rec.children || []).length;
            return {name: rec.name, url: rec.url, cat: rec.category, sub: rec.subcat, idx: op.item,
                    badge: (hit ? navTr('ie.badge-exists', '已存在') : navTr('ie.badge-new', '新增'))
                        + (n ? navTr('ie.badge-new-sub', '+{n} 子页', {n: n}) : ''),
                    cls: hit ? 'text-bg-warning' : 'text-bg-success'};
        });
        return {items: items, rows: rows, added: added, exists: exists, skipped: skipped,
                dup: dup, mergedRows: mergedRows, mergedKids: mergedKids};
    }
    // 后端自动清洗:去噪标题 / 补 ≤20 字简介 / 对齐库内三级分类;接口异常时返回 null 由预览原样兜底
    function bmCleanItems(raw) {
        if (!IE_URLS.clean || !Array.isArray(raw) || !raw.length) return Promise.resolve(null);
        if (typeof fetch !== 'function') return Promise.resolve(null);
        const subset = raw.slice(0, 5000);
        const ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
        const timer = ctrl ? setTimeout(function() { try { ctrl.abort(); } catch (e) {} }, 15000) : 0;
        return fetch(IE_URLS.clean, {
            method: 'POST', credentials: 'same-origin',
            headers: {'Content-Type': 'application/json', 'X-CSRFToken': csrf()},
            body: JSON.stringify({items: subset}), signal: ctrl ? ctrl.signal : undefined
        }).then(function(r) {
            if (timer) clearTimeout(timer);
            return r.ok ? r.json() : null;
        }).then(function(d) {
            if (!d || d.status !== 'ok' || !Array.isArray(d.items)) return null;
            if (d.items.length !== subset.length) return null;   // 条数对不上就不猜,原样预览
            const cleaned = d.items.map(function(x) {
                const c = Object.assign({}, x);
                if (c.desc_auto) c._autoDesc = true;   // 自动补的短简介不算真简介,抓 meta 时仍可被替换
                return c;
            });
            return {items: cleaned.concat(raw.slice(subset.length)), stats: d.stats || {}};
        }).catch(function() { if (timer) clearTimeout(timer); return null; });
    }
    // 把当前模式渲染进预览(勾选状态随之重建)
    function bmApply() {
        const res = bmBuild();
        bmItems = res.items;
        bmExcluded.clear();
        bmMetaHits = bmItems.filter(bmNeedMeta).length;
        var bmSummary = navTr('ie.summary-parsed', '共解析 {n} 条:入库 {total} 个站点(新增 {added} · 已存在 {exists})',
                {n: bmRaw.length, total: bmItems.length, added: res.added, exists: res.exists});
        bmSummary += res.dup ? navTr('ie.summary-dup', ' · 去掉重复 {n}', {n: res.dup}) : '';
        bmSummary += res.mergedKids ? navTr('ie.summary-merged-kids', ' · 合并子页 {n} 条', {n: res.mergedKids}) : '';
        bmSummary += res.skipped ? navTr('ie.summary-skipped', ' · 跳过 {n}', {n: res.skipped}) : '';
        bmSummary += bmCleanStats ? navTr('ie.summary-cleaned', ' · 自动清洗:标题 {titles} · 补简介 {descriptions} · 分类对齐 {cats}',
            {titles: bmCleanStats.titles || 0, descriptions: bmCleanStats.descriptions || 0,
             cats: (bmCleanStats.categories || 0) + (bmCleanStats.subcats || 0)}) : '';
        bmSummary += bmCleaning ? navTr('ie.summary-cleaning', ' · 正在自动清洗…') : '';
        bmSummary += bmItems.length > BM_BATCH ? navTr('ie.summary-batches', ' · 分 {n} 批导入',
            {n: Math.ceil(bmItems.length / BM_BATCH)}) : '';
        $('#bmSummary').html(bmSummary + navTr('ie.summary-selected', ' (已选 ')
            + '<b id="bmSelCount">' + bmItems.length + '</b>)');
        bmRenderRows(res.rows);
        $('#bmImportConfirm').prop('disabled', bmItems.length === 0 || bmCleaning);
        $('#bmMetaWrap').toggleClass('d-none', bmItems.length === 0);
        $('#bmFetchMeta').prop('checked', window.navStorageGet('navBmFetchMeta') === '1');
        $('#bmMetaCount').text(bmMetaHits ? navTr('ie.meta-count-has', '本次将抓取 {n} 条的简介。', {n: bmMetaHits})
                                          : navTr('ie.meta-count-none', '这批站点都已有简介,不用再抓。'));
        $('#bmProgressWrap').addClass('d-none');
        bmBar(0);
    }
    function bmPaintMergeButtons() {
        $('#bmMergeGroup .btn').each(function() {
            const on = String($(this).data('merge')) === (bmMergeOn ? '1' : '0');
            $(this).toggleClass('btn-primary', on).toggleClass('btn-outline-secondary', !on);
        });
    }
    // 解析 → 预览(同域名合并/独立两种模式都由 bmApply 渲染)
    function navBmOpen(text) {
        bmJsonFile = null;
        bmExcluded.clear();
        $('#bmModalTitle').html('<i class="fas fa-bookmark me-2 acc-ico"></i>' + navTr('menu.import-browser-bookmar', '导入浏览器书签')
            + ' <small class="text-muted fw-normal fs-6">' + navTr('bm.title_note', '解析收藏夹 HTML，预览后入库') + '</small>');
        const parsed = bmParse(text);
        if (!parsed) { showToast(navTr('ie.no-bookmark-structure', '没找到书签结构')); return; }
        const cleanSeq = ++bmCleanSeq;
        bmRaw = parsed;
        bmCleanStats = null;
        bmCleaning = !!(IE_URLS.clean && parsed.length);
        bmKnown = {};
        Object.keys(siteMap || {}).forEach(function(k) { bmKnown[navBmNormalize(k)] = siteMap[k]; });
        // 有同域名分组才问「要不要合并」;选择记在本机,下次沿用
        const g = bmGroupStats();
        bmMergeOn = g.groups ? window.navStorageGet('navBmMerge') !== '0' : true;
        $('#bmMergeWrap').toggleClass('d-none', g.groups === 0);
        if (g.groups) {
            $('#bmMergeText').html(navTr('ie.merge-detected', '检测到 <b>{groups}</b> 组同域名书签(涉及 {kids} 条):',
                {groups: g.groups, kids: g.kids}));
            bmPaintMergeButtons();
        }
        bmApply();
        bootstrap.Modal.getOrCreateInstance(document.getElementById('bookmarkModal')).show();
        if (bmCleaning) {
            // 先出预览再异步清洗;清洗期间禁用确认,结果回来重绘(保留用户已取消勾选的过期索引重置)
            bmCleanItems(parsed).then(function(cleaned) {
                if (cleanSeq !== bmCleanSeq) return;   // 预览已关闭/换文件/重新打开
                bmCleaning = false;
                if (cleaned) {
                    bmRaw = cleaned.items;
                    bmCleanStats = cleaned.stats || {};
                }
                bmApply();
            });
        }
    }
    // 预览行渲染:可导入条目带勾选框(默认全选)+ 简介栏;跳过行不可勾
    function bmRenderRows(rows) {
        bmMetaRunSeq++;
        bmAbortMetaXhrs();
        const $p = $('#bmPreview').empty();
        bmDescEls = {};
        rows.forEach(function(r) {
            const checkable = typeof r.idx === 'number';
            const $line = $('<div class="d-flex gap-2 align-items-baseline">');
            if (checkable) {
                $('<input type="checkbox" class="form-check-input mt-0 bm-check" style="flex:0 0 auto" checked>')
                    .attr('data-idx', r.idx).appendTo($line);
            }
            // 列宽固定比例/固定像素:各行列边界对齐,不会因名字长短把分类列顶得前后不一
            $('<span class="text-truncate" style="flex:0 0 22%">').attr('title', r.name || '').text(r.name || navTr('ie.name-none', '(无名)')).appendTo($line);
            $('<span class="text-truncate text-muted" style="flex:1 1 auto;min-width:0">').text(r.url).appendTo($line);
            $('<span class="text-truncate text-muted" style="flex:0 0 96px">')
                .text((r.cat || '') + (r.sub ? ' / ' + r.sub : ''))
                .attr('title', (r.cat || '') + (r.sub ? ' / ' + r.sub : '')).appendTo($line);
            if (checkable) {
                const rec = bmItems[r.idx] || {};
                const real = bmRealDesc(rec.description);
                const $d = $('<span class="text-truncate text-muted bm-desc" style="flex:0 1 24%">')
                    .attr('data-idx', r.idx)
                    .text(real ? rec.description : navTr('ie.desc-empty', '（无简介）'))
                    .toggleClass('bm-desc-ok', real);
                bmDescEls[r.idx] = $d[0];
                $d.appendTo($line);
            }
            $('<span class="badge ' + r.cls + '" style="flex:0 0 auto">').text(r.badge).appendTo($line);
            $line.appendTo($p);
        });
        $p.show();
    }
    // 同域名合并 / 分别导入(用户的选择记在本机)
    $('#bmMergeGroup').on('click', '.btn', function() {
        bmMergeOn = String($(this).data('merge')) === '1';
        try { localStorage.setItem('navBmMerge', bmMergeOn ? '1' : '0'); } catch (e) {}
        bmPaintMergeButtons();
        bmApply();
    });
    $('#bmPreview').on('change', '.bm-check', function() {
        const idx = parseInt(this.getAttribute('data-idx'), 10);
        if (this.checked) bmExcluded.delete(idx); else bmExcluded.add(idx);
        const sel = bmItems.length - bmExcluded.size;
        $('#bmSelCount').text(sel);
        $('#bmImportConfirm').prop('disabled', sel === 0);
    });
    $('#bmPickFile').on('click', function() { $('#bmFileInput').val('').trigger('click'); });
    $('#bmFileInput').on('change', function() {
        const file = this.files[0];
        this.value = '';
        if (file) navBmReadFile(file);
    });
    // 抓简介开关:选择记在本机(默认关),条数提示就在下面
    $('#bmFetchMeta').on('change', function() {
        try { localStorage.setItem('navBmFetchMeta', this.checked ? '1' : '0'); } catch (e) {}
    });
    // 预览框被关掉(取消/×/Esc)= 放弃这次导入:抓简介的循环和入库批次都看这两个标记
    $('#bookmarkModal').on('hidden.bs.modal', function() {
        bmMetaAbort = true; bmAbortAll = true;
        bmCleaning = false; bmCleanSeq++;
        bmAbortMetaXhrs();
    });
    // 分批提交（每批 BM_BATCH 条，payload 与 JSON 导出同构）；单批失败不中断，最后汇总失败批数。
    $('#bmImportConfirm').on('click', function() {
        // 覆盖是破坏性且不可撤销的:先走站内确认遮罩(navConfirm),确认后再进原流程
        if (bmMode === 'replace' && !bmWipeOK) {
            if (!window.navConfirm) return;
            window.navConfirm({
                title: navTr('ie.replace-confirm-title', '覆盖导入会先清空站点'),
                body: navTr('ie.replace-confirm-body', '当前全部站点(含内置与休眠)会被删除,只保留这次导入的内容;分类顺序与快捷工具不受影响。'),
                confirmLabel: navTr('ie.replace-confirm-label', '清空并导入'), danger: true
            }).then(function (ok) {
                if (!ok) return;
                bmWipeOK = true;
                $('#bmImportConfirm').trigger('click');
            });
            return;
        }
        if (bmJsonFile) {   // JSON 导入:原文件原样上传(勾选只过滤站点展示,工具随文件走)
            const f = bmJsonFile;
            bmJsonFile = null;
            _legacy_json_import(f, bmMode === 'replace');
            return;
        }
        const bmBatch = bmItems.filter(function(s, i) { return !bmExcluded.has(i); });   // ⚠️ 别叫 bmItems:const 与外层 let 同名会形成 TDZ,上一行就会 ReferenceError
        if (!bmBatch.length) return;
        const $btn = $(this).prop('disabled', true);
        const total = bmBatch.length, batches = Math.ceil(total / BM_BATCH);
        bmMetaAbort = false;
        bmAbortAll = false;
        $('#bmProgressWrap').removeClass('d-none');
        bmBar(0);
        let created = 0, updated = 0, failed = 0, done = 0, metaInfo = '';
        function tick() {
            bmBar(50 + done * 50 / total);   // 后半段才是入库
            $('#bmSummary').text(navTr('ie.importing', '导入中 {done}/{total} (新增 {created} · 更新 {updated})',
                {done: done, total: total, created: created, updated: updated})
                + (failed ? navTr('ie.importing-failed', ' · 失败 {n} 批', {n: failed}) : '') + ')');
        }
        function upload() {
            (function nextBatch(k) {
                if (bmAbortAll) {   // 用户关掉预览框:剩下的批次不再发
                    $('#bmSummary').text(navTr('ie.import-cancelled', '已取消导入(已写入的批次保留)'));
                    $btn.prop('disabled', false);
                    return;
                }
                if (k >= batches) {
                    bmBar(100);
                    showToast(navTr('ie.import-done-toast', '导入完成:新增 {created},更新 {updated}',
                        {created: created, updated: updated})
                        + metaInfo + (failed ? navTr('ie.import-done-failed-batch', ',失败 {n} 批', {n: failed}) : ''));
                    setTimeout(() => location.reload(), 1200);
                    return;
                }
                const chunk = bmBatch.slice(k * BM_BATCH, (k + 1) * BM_BATCH);
                const payload = {format: 'pinsflora-nav', version: 10,
                                 sites: chunk.map(function(s) {
                                     const o = {name: s.name, url: s.url, category: s.category,
                                                subcat: s.subcat, description: s.description || ''};
                                     if (s.children && s.children.length) o.children = s.children;
                                     return o;
                                 })};
                const blob = new Blob([JSON.stringify(payload)], {type: 'application/json'});
                const fd = new FormData();
                fd.append('nav_file', new File([blob], 'bookmarks.json', {type: 'application/json'}));
                // 覆盖模式只让第一批清库,否则每批都会把上一批删掉
                if (bmMode === 'replace' && k === 0) fd.append('wipe', '1');
                $.ajax({
                    url: IE_URLS.import, type: 'POST', data: fd, timeout: 120000,
                    processData: false, contentType: false,
                    beforeSend: xhr => xhr.setRequestHeader('X-CSRFToken', csrf()),
                    success: function(data) {
                        created += (data.created || 0);
                        updated += (data.updated || 0);
                        done += chunk.length;
                        tick();
                        nextBatch(k + 1);
                    },
                    error: function() {
                        failed++;
                        done += chunk.length;
                        tick();
                        nextBatch(k + 1);
                    }
                });
            })(0);
        }
        // 抓简介是可选项:勾了就先抓(带进度),抓完/到预算/用户取消再入库;
        // 不勾直接入库 —— 大书签集导入保持原来的一次到底。
        if (!$('#bmFetchMeta').prop('checked')) { tick(); upload(); return; }
        $('#bmSummary').text(navTr('ie.fetch-preparing', '准备抓取网站简介...'));
        bmFetchMetaAll(bmBatch).then(function(st) {
            if (st.stop === 'abort') {   // 用户中途关掉预览框:一条都不写库
                $('#bmSummary').text(navTr('ie.import-aborted-none', '已取消,未导入任何站点'));
                $btn.prop('disabled', false);
                showToast(navTr('ie.import-aborted-none', '已取消,未导入任何站点'));   // 弹窗已经关了,只能靠 toast 说话
                return;
            }
            if (st.stop === 'budget' && st.left > 0) {   // 到预算就收工:说清还剩多少没抓
                metaInfo = navTr('ie.meta-budget-left', '(简介 {ok}/{total},还有 {left} 条未抓)',
                    {ok: st.ok, total: st.total, left: st.left});
                showToast(navTr('ie.fetch-timeout', '抓取超时:还剩 {left} 条没抓,先导入已抓到的', {left: st.left}));
            } else {
                metaInfo = st.total ? navTr('ie.meta-fetched', '(简介抓到 {ok}/{total})', {ok: st.ok, total: st.total}) : '';
            }
            tick();
            upload();
        });
    });

    // 恢复内置站点
    $('#navResetBtn').on('click', function() {
        $.ajax({
            url: IE_URLS.reset, type: 'POST', data: '{}', timeout: 20000,
            beforeSend: xhr => xhr.setRequestHeader('X-CSRFToken', csrf()),
            success: function(data) { showToast(navTr('ie.reset-done', '内置站点已补齐,共 {total} 个', {total: data.total})); setTimeout(() => location.reload(), 900); },
            error: () => showToast(navTr('ie.operation-failed', '操作失败'))
        });
    });
});
