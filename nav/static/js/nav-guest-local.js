/* 访客本机区：书签/小工具只存本机（IndexedDB 优先，localStorage 兜底）。
   从 nav_sites.html 内联脚本拆出（2026-12-19），对外 window.navGuestLocal / navGuestLocalCard / navGuestBulk。 */
/* 访客本机区:书签 / 小工具全部只存本机(IndexedDB 优先,回落 localStorage),不碰服务器。
   增删改、置顶、批量打开/复制、本机工具、分组改名/排序都只作用于这台浏览器的数据。 */
(function () {
    var BOOK_KEY = 'navGuestBookmarksV1';
    var TOOL_KEY = 'navGuestToolsV1';
    var ORDER_KEY = 'navGuestCatOrderV1';
    var FAV_CACHE_KEY = 'navGuestFavCacheV1';
    // 工具分组自有顺序 / 隐藏:与书签大类的 ORDER_KEY 完全独立,不读写书签 hidden
    var TOOL_CAT_ORDER_KEY = 'navGuestToolCatOrderV1';
    var TOOL_CAT_HIDDEN_KEY = 'navGuestToolCatHiddenV1';
    // 访客对主人分享快照的本地覆盖:编辑字段 / 删除(隐藏),只存本机,不回写服务端
    var SNAP_OVR_KEY = 'navGuestSnapshotOverridesV1';
    var TOOL_MAX = 2 * 1024 * 1024;
    // 本机图标缓存上限:单张 ≤100KB;总量 ≤5MB 或 ≤300 张;并发抓取 ≤3
    var FAV_MAX_BYTES = 100 * 1024;
    var FAV_CACHE_MAX_BYTES = 5 * 1024 * 1024;
    var FAV_CACHE_MAX_ITEMS = 300;
    var FAV_CONCURRENCY = 3;

    var btn = document.getElementById('navGuestImportBtn');
    var input = document.getElementById('navGuestImportFile');
    var exportHtmlBtn = document.getElementById('navGuestExportHtml');
    var exportGuestJsonBtn = document.getElementById('navGuestExportGuestJson');
    var toolBtn = document.getElementById('navGuestToolBtn');
    var toolInput = document.getElementById('navGuestToolFile');
    var addBtn = document.getElementById('navGuestAddBtn');
    if (!btn || !input) return;

    var sites = [];
    var tools = [];
    // 分组顺序/隐藏:v2 对象 {order:[], hidden:[]};读到旧字符串数组时在 normalizeOrder 里迁移
    var catOrder = { order: [], hidden: [] };
    // 本机图标缓存 {host: dataURL};只写这个缓存键,绝不回写 book.favicon(底座 500 字符截断会坏图)
    var favCache = {};
    // 工具分组手动顺序 {order:[cat,...]} 与独立隐藏 {hidden:[cat,...]}
    var toolCatOrder = { order: [] };
    var toolCatHidden = { hidden: [] };
    // 快照站点覆盖表,key 为快照原始 URL;{deleted:true} 或 {patch:{...}}
    var snapOverrides = {};
    var bulkMode = false;
    // #11:多选态与 body.bulk-mode 同步(CSS 的卡片操作簇让位规则只认这个类);退出多选即摘掉。
    function syncBulkBody() { document.body.classList.toggle('bulk-mode', bulkMode); }
    var clickSaveTimer = null;

    // ---------- 本机存储(IDB 优先,localStorage 兜底) ----------
    function lsRead(key) {
        try { return JSON.parse(window.navStorageGet(key) || 'null'); } catch (e) { return null; }
    }
    function storeGet(key, fallback) {
        if (window.navStore && window.navStore.get) {
            return window.navStore.get(key, null).then(function (v) { return v == null ? fallback() : v; }).catch(fallback);
        }
        return Promise.resolve(fallback());
    }
    function storeSet(key, val) {
        function done(ok) {
            if (!ok) toast(T('gl.storage_full_export', null, '本机存储空间不足，刚才的修改没有保存；请先导出整包备份再清理空间'));
            return !!ok;
        }
        if (window.navStore && window.navStore.set) {
            return window.navStore.set(key, val).then(done, function () { return done(false); });
        }
        try { localStorage.setItem(key, JSON.stringify(val)); return Promise.resolve(true); }
        catch (e) { return Promise.resolve(done(false)); }
    }
    function storeRemove(key) {
        if (window.navStore && window.navStore.remove) return window.navStore.remove(key);
        return Promise.resolve().then(function () { try { localStorage.removeItem(key); } catch (e) { /* ignore */ } });
    }
    function cleanTags(raw) {
        var list = raw;
        if (typeof list === 'string') list = list.split(/[,，、;；\s]+/);
        if (!Array.isArray(list)) return [];
        var out = [], seen = {};
        list.forEach(function (t) {
            t = String(t == null ? '' : t).trim().slice(0, 10);
            if (t && !seen[t] && out.length < 8) { seen[t] = 1; out.push(t); }
        });
        return out;
    }
    // ---------- schema v2 清洗:唯一入口,缺字段补默认值并截断 ----------
    function tsOrNull(v) { var n = Number(v); return n > 0 ? n : null; }
    function cleanIconUrl(v) {
        var s = String(v || '').trim();
        if (!s) return '';
        if (/^https?:/i.test(s) || /^data:/i.test(s)) return s.slice(0, 500);
        return '';
    }
    function cleanChild(x) {
        if (!x || typeof x.url !== 'string' || !/^https?:/i.test(x.url)) return null;
        var child = {
            name: String(x.name || x.title || x.url).trim().slice(0, 80) || x.url,
            url: x.url,
            description: String(x.description || '').trim().slice(0, 200)
        };
        var ctag = String(x.tag || '').replace(/\s+/g, ' ').trim().slice(0, 20);
        if (ctag) child.tag = ctag;
        return child;
    }
    function cleanAlt(x) {
        if (!x || typeof x.url !== 'string' || !/^https?:/i.test(x.url)) return null;
        var alt = {
            name: String(x.name || '').trim().slice(0, 80),
            url: x.url,
            description: String(x.description || '').trim().slice(0, 200)
        };
        var atag = String(x.tag || '').replace(/\s+/g, ' ').trim().slice(0, 20);
        if (atag) alt.tag = atag;
        return alt;
    }
    // 体检记录:no-cors 下状态码不可靠,拿不到可靠 code 就不写,绝不伪造
    function cleanCheck(x) {
        if (!x || typeof x !== 'object') return null;
        var out = {
            at: Number(x.at) || Date.now(),
            ok: !!x.ok,
            note: String(x.note || '').trim().slice(0, 120),
            ms: Math.max(0, Number(x.ms) || 0)
        };
        if (typeof x.code === 'number' && x.code > 0) out.code = x.code;
        return out;
    }
    function cloneCheck(c) {
        if (!c) return null;
        var out = { at: c.at, ok: !!c.ok, note: c.note || '', ms: c.ms || 0 };
        if (typeof c.code === 'number') out.code = c.code;
        return out;
    }
    function normalizeSite(x) {
        if (!x || typeof x.url !== 'string' || !/^https?:/i.test(x.url)) return null;
        var clicks = Number(x.clicks); clicks = clicks >= 0 ? Math.floor(clicks) : 0;
        var seq = Number(x.seq) || 0;
        var iconSize = Number(x.iconSize);
        // 修复旧版导入残留:Chrome 书签容器层曾被当成大类「Bookmarks bar」。
        // 这类站点的真实分类保存在 subcat(如「搜索与导航」或「AI对话 / 对话工具台」),
        // 加载时把大类还原成 subcat 的第一段,避免页面上出现假的「Bookmarks bar 426」分组。
        var cat = String(x.category || '我的导入').trim().slice(0, 50) || '我的导入';
        var sub = String(x.subcat || '').trim().slice(0, 80);
        if (cat === 'Bookmarks bar' || cat === '书签栏' || cat === 'Bookmarks Toolbar') {
            var first = sub.split(/\s*\/\s*/)[0].trim();
            cat = first || '我的导入';
            sub = first ? sub.slice(first.length).replace(/^\s*\/\s*/, '') : '';
        }
        return {
            id: String(x.id || (seq + '-' + Math.random().toString(36).slice(2, 8))),
            name: String(x.name || x.title || x.url).trim().slice(0, 80) || x.url,
            url: x.url,
            category: cat,
            subcat: sub,
            description: String(x.description || '').trim().slice(0, 200),
            tags: cleanTags(x.tags),
            pinned: !!x.pinned,
            archived: !!x.archived,
            clicks: clicks,
            seq: seq,
            siteTitle: String(x.siteTitle || '').trim().slice(0, 80),
            favicon: cleanIconUrl(x.favicon),
            iconText: String(x.iconText || '').trim().slice(0, 2),
            iconColor: String(x.iconColor || '').trim().slice(0, 40),
            iconSize: iconSize > 0 ? Math.floor(iconSize) : null,
            children: (Array.isArray(x.children) ? x.children : []).map(cleanChild).filter(Boolean),
            alternates: (Array.isArray(x.alternates) ? x.alternates : []).map(cleanAlt).filter(Boolean),
            createdAt: tsOrNull(x.createdAt),
            updatedAt: tsOrNull(x.updatedAt),
            archivedAt: tsOrNull(x.archivedAt),
            lastCheck: cleanCheck(x.lastCheck)
        };
    }
    function normalizeTool(x) {
        if (!x || typeof x.html !== 'string' || !x.html) return null;
        return {
            id: String(x.id || Date.now() + '-' + Math.random().toString(36).slice(2, 8)),
            name: String(x.name || x.original_filename || '未命名工具').trim().slice(0, 100),
            category: String(x.category || '我的工具').trim().slice(0, 50) || '我的工具',
            description: String(x.description || '').trim().slice(0, 200),
            html: x.html.slice(0, TOOL_MAX),
            size: Number(x.size) || x.html.length,
            addedAt: tsOrNull(x.addedAt) || Date.now(),
            iconText: String(x.iconText || '').trim().slice(0, 2),
            iconColor: String(x.iconColor || '').trim().slice(0, 40),
            updatedAt: tsOrNull(x.updatedAt)
        };
    }
    // 分组顺序旧格式迁移:旧字符串数组 → {order: 旧数组, hidden: []}
    function normalizeOrder(raw) {
        if (Array.isArray(raw)) {
            return { order: raw.filter(function (c) { return typeof c === 'string'; }), hidden: [] };
        }
        if (raw && typeof raw === 'object') {
            return {
                order: Array.isArray(raw.order) ? raw.order.filter(function (c) { return typeof c === 'string'; }) : [],
                hidden: Array.isArray(raw.hidden) ? raw.hidden.filter(function (c) { return typeof c === 'string'; }) : []
            };
        }
        return { order: [], hidden: [] };
    }
    function normalizeCatOrder(raw) {
        var arr = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.order) ? raw.order : []);
        return { order: arr.filter(function (c) { return typeof c === 'string'; }) };
    }
    function normalizeCatHidden(raw) {
        var arr = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.hidden) ? raw.hidden : []);
        return { hidden: arr.filter(function (c) { return typeof c === 'string'; }) };
    }
    function loadAll() {
        return Promise.all([
            storeGet(BOOK_KEY, function () {
                var v = lsRead(BOOK_KEY);
                return Array.isArray(v) ? v : (v && Array.isArray(v.sites) ? v.sites : []);
            }),
            storeGet(TOOL_KEY, function () {
                var v = lsRead(TOOL_KEY);
                return Array.isArray(v) ? v : (v && Array.isArray(v.tools) ? v.tools : []);
            }),
            storeGet(ORDER_KEY, function () { return normalizeOrder(lsRead(ORDER_KEY)); }),
            storeGet(FAV_CACHE_KEY, function () { return {}; }),
            storeGet(TOOL_CAT_ORDER_KEY, function () { return { order: [] }; }),
            storeGet(TOOL_CAT_HIDDEN_KEY, function () { return { hidden: [] }; }),
            storeGet(SNAP_OVR_KEY, function () { return {}; })
        ]).then(function (parts) {
            // 旧 localStorage 数据/损坏数据可能不是数组:降级为空列表,别让访客区初始化整体崩掉
            var rawSites = Array.isArray(parts[0]) ? parts[0] : [];
            var rawTools = Array.isArray(parts[1]) ? parts[1] : [];
            sites = rawSites.map(normalizeSite).filter(Boolean);
            sites.forEach(function (s, i) { if (!s.seq) s.seq = 1000 + i; });
            tools = rawTools.map(normalizeTool).filter(Boolean);
            catOrder = normalizeOrder(parts[2]);
            var cache = parts[3];
            favCache = (cache && typeof cache === 'object' && !Array.isArray(cache)) ? cache : {};
            toolCatOrder = normalizeCatOrder(parts[4]);
            toolCatHidden = normalizeCatHidden(parts[5]);
            var ovr = parts[6];
            snapOverrides = (ovr && typeof ovr === 'object' && !Array.isArray(ovr)) ? ovr : {};
        });
    }
    function saveSites() { return storeSet(BOOK_KEY, sites); }
    function saveTools() { return storeSet(TOOL_KEY, tools); }
    function saveOrder() { return storeSet(ORDER_KEY, catOrder); }

    function hostOf(u) { try { return new URL(u).host; } catch (e) { return u; } }
    function splitSub(sub) { return String(sub || '').split(/\s+[/>]\s+/).map(function (s) { return s.trim(); }).filter(Boolean); }
    function escHtml(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
        });
    }
    function toast(msg) { if (window.navToast) window.navToast(msg); }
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

    // ---------- 排序:置顶优先 → 本机手动顺序(seq) → 名称;点击次数另存,供常用排序使用 ----------
    function sortSites(arr) {
        return arr.slice().sort(function (a, b) {
            if (!!b.pinned !== !!a.pinned) return a.pinned ? -1 : 1;
            if ((a.seq || 0) !== (b.seq || 0)) return (a.seq || 0) - (b.seq || 0);
            return a.name.localeCompare(b.name, 'zh');
        });
    }
    function orderedCats() {
        var names = [];
        sites.forEach(function (s) { if (!s.archived && names.indexOf(s.category) < 0) names.push(s.category); });
        var visible = names.filter(function (n) { return catOrder.hidden.indexOf(n) < 0; });
        return catOrder.order.filter(function (n) { return visible.indexOf(n) >= 0; })
            .concat(visible.filter(function (n) { return catOrder.order.indexOf(n) < 0; }));
    }
    function findSite(url) {
        for (var i = 0; i < sites.length; i++) if (sites[i].url === url) return sites[i];
        return null;
    }

    // ---------- 导出:JSON 与 Netscape 书签 HTML,只下载本机这一份 ----------
    function download(filename, text, mime) {
        var blob = new Blob([text], { type: mime });
        var url = URL.createObjectURL(blob);
        var a = document.createElement('a');
        a.href = url; a.download = filename;
        document.body.appendChild(a); a.click();
        setTimeout(function () { URL.revokeObjectURL(url); if (a.parentNode) a.parentNode.removeChild(a); }, 0);
    }
    // ---------- 专用访客 JSON(v2):书签 / 工具元数据 / 分组 / 本机偏好 ----------
    var GUEST_FORMAT = 'pinsflora-nav-guest';
    var GUEST_VERSION = 2;
    // 整包备份格式(nav-backup.js 同源):整包文件不能走书签导入管道,必须明确拒绝。
    var LOCAL_PACK_FORMAT = 'pinsflora-nav-local';
    // AI Key 不落明文:默认 exclude(不带);mask 仅留后 4 位;plain 才带明文(调用方自行知情)
    function sanitizedSettings(keyMode) {
        return storeGet('navGuestAiCfgV1', function () { return null; }).then(function (raw) {
            if (!raw || typeof raw !== 'object') return {};
            var out = {
                baseUrl: String(raw.baseUrl || '').trim().replace(/\/+$/, ''),
                model: String(raw.model || '').trim(),
                modelClassify: String(raw.modelClassify || '').trim(),
                persona: String(raw.persona || '').slice(0, 2000),
                memoryRounds: Math.max(0, Math.min(20, Number(raw.memoryRounds) || 5))
            };
            var key = String(raw.apiKey || '').trim();
            if (key) {
                if (keyMode === 'plain') out.apiKey = key;
                else if (keyMode === 'mask') out.apiKey = '••••' + key.slice(-4);
            }
            return out;
        });
    }
    function buildGuestPayload(opts) {
        opts = opts || {};
        var keyMode = opts.keyMode || 'exclude';
        var includeToolHtml = opts.includeToolHtml !== false;
        return sanitizedSettings(keyMode).then(function (settings) {
            return {
                format: GUEST_FORMAT,
                version: GUEST_VERSION,
                exportedAt: new Date().toISOString(),
                settings: settings,
                groups: { order: catOrder.order.slice(), hidden: catOrder.hidden.slice() },
                sites: sites.map(copySite),
                tools: tools.map(function (t) {
                    var snap = {
                        id: t.id, name: t.name, category: t.category, description: t.description,
                        iconText: t.iconText || '', iconColor: t.iconColor || '', size: t.size,
                        addedAt: t.addedAt, updatedAt: t.updatedAt || null
                    };
                    if (includeToolHtml) snap.html = t.html;
                    return snap;
                })
            };
        });
    }
    // 解析专用文件:v2 / v1 旧文件 / 裸数组 / 老 {sites:[...]} / 文件夹树都能迁移读取
    function parseGuestFile(text) {
        var data;
        try { data = JSON.parse(text); } catch (e) { return null; }
        // 防呆:整包备份拖进「导入(JSON / 书签)」必须明确拒绝,不能被 walkJson 当站点树静默读走。
        if (data && typeof data === 'object' && data.format === LOCAL_PACK_FORMAT) {
            return { localPack: true };
        }
        var sitesRaw = null, toolsRaw = null, groups = null, version = 1;
        if (Array.isArray(data)) {
            sitesRaw = data;
        } else if (data && typeof data === 'object') {
            if (data.format === GUEST_FORMAT) {
                version = Number(data.version) || 1;
                sitesRaw = Array.isArray(data.sites) ? data.sites : [];
                toolsRaw = Array.isArray(data.tools) ? data.tools : [];
                groups = data.groups;
            } else if (Array.isArray(data.sites)) {
                sitesRaw = data.sites;
            } else {
                var walked = []; walkJson(data, [], walked);
                sitesRaw = walked;
            }
        }
        if (!sitesRaw) return null;
        return {
            version: version,
            sites: sitesRaw.map(normalizeSite).filter(Boolean),
            tools: (toolsRaw || []).map(normalizeTool).filter(Boolean),
            groups: normalizeOrder(groups)
        };
    }
    function isEmptyField(v) { return v == null || v === '' || (Array.isArray(v) && !v.length); }
    // 合并:以本机为底补空;覆盖:入站全字段替换;两种都保留本机 clicks/pinned/lastCheck/createdAt
    function applyIncoming(exist, incoming, strategy) {
        var keep = { id: exist.id, clicks: exist.clicks, pinned: exist.pinned, lastCheck: exist.lastCheck, createdAt: exist.createdAt };
        Object.keys(incoming).forEach(function (k) {
            if (strategy === 'overwrite') exist[k] = incoming[k];
            else if (isEmptyField(exist[k]) && !isEmptyField(incoming[k])) exist[k] = incoming[k];
        });
        exist.clicks = keep.clicks; exist.pinned = keep.pinned;
        exist.lastCheck = keep.lastCheck; exist.createdAt = keep.createdAt;
        exist.id = keep.id;
        exist.updatedAt = Date.now();
    }
    function importParsed(parsed, strategy) {
        strategy = strategy === 'overwrite' || strategy === 'merge' ? strategy : 'skip';
        var added = [], updated = [], merged = [], skipped = [];
        var byUrl = {}; sites.forEach(function (s) { byUrl[s.url] = s; });
        parsed.sites.forEach(function (incoming) {
            var exist = byUrl[incoming.url];
            if (!exist) {
                incoming.seq = nextSeq();
                sites.push(incoming); added.push(copySite(incoming));
                return;
            }
            if (strategy === 'skip') { skipped.push({ url: incoming.url, name: incoming.name, reason: '已存在,跳过' }); return; }
            applyIncoming(exist, incoming, strategy);
            updated.push(copySite(exist));
            if (strategy === 'merge') merged.push(copySite(exist));
        });
        var byId = {}; tools.forEach(function (t) { byId[t.id] = t; });
        parsed.tools.forEach(function (tl) {
            var exist = byId[tl.id];
            if (!exist) { tools.push(tl); return; }
            if (strategy === 'skip') return;
            exist.name = tl.name; exist.category = tl.category; exist.description = tl.description;
            exist.iconText = tl.iconText; exist.iconColor = tl.iconColor; exist.updatedAt = Date.now();
        });
        if (parsed.groups) {
            parsed.groups.order.forEach(function (n) { if (catOrder.order.indexOf(n) < 0) catOrder.order.push(n); });
            parsed.groups.hidden.forEach(function (n) { if (catOrder.hidden.indexOf(n) < 0) catOrder.hidden.push(n); });
        }
        var beforeSites = sites.map(copySite), beforeTools = tools.slice(), beforeOrder = groupOrder();
        return Promise.all([saveSites(), saveTools(), saveOrder()]).then(function (res) {
            if (res.indexOf(false) >= 0) {
                sites = beforeSites.map(normalizeSite).filter(Boolean);
                tools = beforeTools; catOrder = normalizeOrder(beforeOrder);
                render();
                return { ok: false, added: [], updated: [], merged: [], skipped: [{ reason: '本机存储空间不足' }] };
            }
            render();
            return { ok: true, added: added, updated: updated, merged: merged, skipped: skipped, strategy: strategy };
        });
    }
    function importGuestJson(text, strategy) {
        var parsed = parseGuestFile(text);
        if (parsed && parsed.localPack) {
            return Promise.resolve({ ok: false, message: T('gl.local_pack_hint', null, '这是本机整包，请用整包恢复'), added: [], updated: [], skipped: [] });
        }
        if (!parsed || (!parsed.sites.length && !parsed.tools.length)) {
            return Promise.resolve({ ok: false, message: T('gl.no_local_data', null, '文件里没有可导入的本机数据'), added: [], updated: [], skipped: [] });
        }
        return importParsed(parsed, strategy);
    }

    function bookmarkALine(it) {
        var line = '<DT><A HREF="' + escHtml(it.url) + '">' + escHtml(it.name || it.url) + '</A>';
        if (it.description) line += '\n<DD>' + escHtml(it.description);
        return line;
    }
    function bookmarkHtml() {
        var byCat = {};
        sites.forEach(function (it) {
            var bucket = byCat[it.category || '我的导入'] = byCat[it.category || '我的导入'] || { direct: [], subs: {} };
            var parts = splitSub(it.subcat);
            if (!parts.length) bucket.direct.push(it);
            else { var key = parts.join(' / '); bucket.subs[key] = bucket.subs[key] || []; bucket.subs[key].push(it); }
        });
        function emitSubs(subs, lines) {
            var tree = {}, direct = [];
            Object.keys(subs).forEach(function (key) {
                var parts = splitSub(key);
                if (!parts.length) { direct = direct.concat(subs[key]); return; }
                var node = tree;
                for (var i = 0; i < parts.length - 1; i++) {
                    node = node[parts[i]] = node[parts[i]] || { kids: {}, sites: [] };
                    node = node.kids;
                }
                var last = parts[parts.length - 1];
                node[last] = node[last] || { kids: {}, sites: [] };
                node[last].sites = node[last].sites.concat(subs[key]);
            });
            function emit(node) {
                Object.keys(node).sort().forEach(function (name) {
                    var entry = node[name];
                    lines.push('<DT><H3>' + escHtml(name) + '</H3>');
                    lines.push('<DL><p>');
                    entry.sites.forEach(function (s) { lines.push(bookmarkALine(s)); });
                    emit(entry.kids);
                    lines.push('</DL><p>');
                });
            }
            emit(tree);
            direct.forEach(function (s) { lines.push(bookmarkALine(s)); });
        }
        var lines = [
            '<!DOCTYPE NETSCAPE-Bookmark-file-1>',
            '<!-- This is an automatically generated file. It will be read by browsers. -->',
            '<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">',
            '<TITLE>Bookmarks</TITLE>', '<H1>Bookmarks</H1>', '<DL><p>'
        ];
        Object.keys(byCat).sort().forEach(function (cat) {
            var bucket = byCat[cat];
            lines.push('<DT><H3>' + escHtml(cat) + '</H3>');
            lines.push('<DL><p>');
            emitSubs(bucket.subs, lines);
            bucket.direct.forEach(function (s) { lines.push(bookmarkALine(s)); });
            lines.push('</DL><p>');
        });
        lines.push('</DL><p>');
        return lines.join('\n');
    }
    function guardExport() {
        if (!sites.length) { toast(T('gl.empty_import', null, '本机还没有导入的书签')); return false; }
        return true;
    }

    // ---------- JSON: {sites:[...]} / 裸数组 / 文件夹树;沿路径保留大类、小分类层级 ----------
    function walkJson(node, path, out) {
        if (!node) return;
        if (typeof node === 'string') {
            if (/^https?:/i.test(node)) out.push({ name: node, url: node, category: path[0] || '', subcat: path.slice(1).join(' / ') });
            return;
        }
        if (Array.isArray(node)) { node.forEach(function (n) { walkJson(n, path, out); }); return; }
        if (typeof node !== 'object') return;
        var childPath = path;
        if (typeof node.url !== 'string') {
            var folderName = node.name || node.title || node.folder || '';
            var kids = node.children || node.folders || node.items || node.links;
            if (folderName) childPath = path.concat([String(folderName)]);
            if (node.roots) Object.keys(node.roots).forEach(function (k) { walkJson(node.roots[k], childPath, out); });
            if (Array.isArray(kids)) kids.forEach(function (n) { walkJson(n, childPath, out); });
            return;
        }
        if (!/^https?:/i.test(node.url)) return;
        var subParts = path.slice(1).concat(splitSub(node.subcat));
        out.push({
            name: String(node.name || node.title || node.url).trim(),
            url: node.url,
            category: String(node.category || path[0] || '我的导入').trim() || '我的导入',
            subcat: subParts.join(' / '),
            description: String(node.description || '')
        });
        if (Array.isArray(node.children)) node.children.forEach(function (n) { walkJson(n, childPath, out); });
    }
    function parseJson(text) {
        var data;
        try { data = JSON.parse(text); } catch (e) { return []; }
        var out = [];
        if (data && typeof data === 'object' && !Array.isArray(data) && Array.isArray(data.sites)) {
            data.sites.forEach(function (n) { walkJson(n, [], out); });
        } else {
            walkJson(data, [], out);
        }
        return out;
    }

    // ---------- HTML 书签:沿嵌套 <DL><H3> 文件夹链取大类 / 小分类 ----------
    function parseHtml(text) {
        var out = [];
        try {
            var doc = new DOMParser().parseFromString(text, 'text/html');
            doc.querySelectorAll('a[href]').forEach(function (a) {
                var href = a.getAttribute('href') || '';
                if (!/^https?:/i.test(href)) return;
                var parts = [];
                var dl = a.closest('dl');
                while (dl) {
                    var h3 = dl.querySelector(':scope > dt > h3');
                    if (h3 && h3.textContent.trim()) parts.unshift(h3.textContent.trim());
                    dl = dl.parentElement ? dl.parentElement.closest('dl') : null;
                }
                out.push({
                    name: (a.textContent || href).trim() || href,
                    url: href,
                    category: parts[0] || '我的导入',
                    subcat: parts.slice(1).join(' / ')
                });
            });
        } catch (e) { /* 解析失败按空处理 */ }
        return out;
    }

    // ---------- 本机动作 ----------
    function bumpClick(url) {
        var it = findSite(url);
        if (!it) return;
        it.clicks = (it.clicks || 0) + 1;
        clearTimeout(clickSaveTimer);
        clickSaveTimer = setTimeout(saveSites, 800);
    }
    function togglePin(url) {
        var it = findSite(url);
        if (!it) return;
        it.pinned = !it.pinned;
        saveSites().then(render);
    }
    function editSite(it) {
        if (window.navGuestEdit) { window.navGuestEdit(it.url); return; }
        if (!window.navPrompt) return;
        window.navPrompt({ title: T('gl.edit_name', null, '编辑名称'), value: it.name, placeholder: T('gl.site_name_ph', null, '站点名称') }).then(function (name) {
            if (name == null) return;
            window.navPrompt({ title: T('menu.category', null, '大类'), value: it.category, placeholder: T('menu.category', null, '大类') }).then(function (cat) {
                if (cat == null) return;
                window.navPrompt({ title: T('gl.subcat_title', null, '小分类(可留空)'), value: it.subcat, placeholder: T('tip.level-2-3', null, '二级 / 三级') }).then(function (sub) {
                    if (sub == null) return;
                    window.navPrompt({ title: T('gl.desc_title', null, '简介(可留空)'), value: it.description }).then(function (desc) {
                        if (desc == null) return;
                        it.name = name.trim() || it.name;
                        it.category = cat.trim() || it.category;
                        it.subcat = (sub || '').trim();
                        it.description = (desc || '').trim();
                        saveSites().then(function (ok) { render(); if (ok) toast(T('gm.saved_local_edit', null, '已保存本机修改')); });
                    });
                });
            });
        });
    }
    function addSite() {
        if (window.navGuestEdit) { window.navGuestEdit(null); return; }
        if (!window.navPrompt) return;
        window.navPrompt({ title: T('gl.site_name_ph', null, '站点名称'), placeholder: T('gl.site_name_ph', null, '站点名称') }).then(function (name) {
            if (name == null) return;
            window.navPrompt({ title: T('form.url', null, '网址'), placeholder: 'https://example.com' }).then(function (rawUrl) {
                if (rawUrl == null) return;
                var url = String(rawUrl || '').trim();
                if (url && !/^https?:\/\//i.test(url)) url = 'https://' + url;
                if (!/^https?:\/\/[^\s]+\.[^\s]+/i.test(url)) { toast(T('gm.url_invalid', null, '网址无效，需要 http/https 链接')); return; }
                if (findSite(url)) { toast(T('gl.dup_local', null, '这个链接已经在本机书签里')); return; }
                window.navPrompt({ title: T('menu.category', null, '大类'), value: '我的导入', placeholder: T('menu.category', null, '大类') }).then(function (cat) {
                    if (cat == null) return;
                    window.navPrompt({ title: T('gl.subcat_title', null, '小分类(可留空)'), placeholder: T('tip.level-2-3', null, '二级 / 三级') }).then(function (sub) {
                        if (sub == null) return;
                        window.navPrompt({ title: T('gl.desc_title', null, '简介(可留空)') }).then(function (desc) {
                            if (desc == null) return;
                            var item = normalizeSite({
                                name: name.trim() || url, url: url,
                                category: cat.trim() || '我的导入',
                                subcat: (sub || '').trim(),
                                description: (desc || '').trim()
                            });
                            if (!item) { toast(T('gl.url_invalid_nosave', null, '网址无效，没有保存')); return; }
                            item.seq = sites.reduce(function (m, s) { return Math.max(m, s.seq || 0); }, 0) + 1;
                            sites.push(item);
                            saveSites().then(function (ok) {
                                if (!ok) { sites.pop(); toast(T('gl.storage_no_save', null, '本机存储空间不足，没有保存')); return; }
                                render(); toast(T('gm.added_one', null, '已添加到本机书签'));
                            });
                        });
                    });
                });
            });
        });
    }
    function deleteSite(it) {
        var doDel = function () {
            sites = sites.filter(function (x) { return x.url !== it.url; });
            saveSites().then(function (ok) { render(); if (ok) toast(T('gm.deleted_local', null, '已删除本机书签')); });
        };
        if (window.navConfirm) {
            window.navConfirm({ title: T('tip.delete-local-bookmark', null, '删除本机书签'), body: T('gl.del_body', { name: it.name }, '只删除这台浏览器里的「{name}」，主人分享的站点不受影响。'), danger: true, confirmLabel: T('card.delete', null, '删除') })
                .then(function (ok) { if (ok) doDel(); });
        } else { doDel(); }
    }
    function archiveSite(it) {
        it.archived = true;
        saveSites().then(function (ok) { render(); if (ok) toast(T('gl.archived_one', null, '已归档，可在归档区恢复')); });
    }
    function restoreSite(it) {
        it.archived = false;
        saveSites().then(function (ok) { render(); if (ok) toast(T('gl.restore_main', null, '已恢复到主列表')); });
    }
    function moveInGroup(it, dir) {
        var bucket = sites.filter(function (s) {
            return !s.archived && s.category === it.category && s.subcat === it.subcat;
        }).sort(function (a, b) { return (a.seq || 0) - (b.seq || 0); });
        var i = -1;
        bucket.forEach(function (s, k) { if (s.url === it.url) i = k; });
        var j = i + dir;
        if (i < 0 || j < 0 || j >= bucket.length) return;
        var a = bucket[i], b = bucket[j];
        var tmp = a.seq; a.seq = b.seq; b.seq = tmp;
        saveSites().then(render);
    }
    // 共享 card-menu.js 只认这一个适配口:上移/下移落本机顺序,置顶/置底落 navGuestBatch。
    // 菜单 DOM / 定位 / 键盘 / 长按全部由 card-menu.js 统一负责,本页不再自建第二套菜单。
    window.navGuestLocalCard = {
        move: function (url, act) {
            var it = findSite(url);
            if (!it) return;
            if (act === 'up' || act === 'down') { moveInGroup(it, act === 'up' ? -1 : 1); return; }
            if ((act === 'pin-top' || act === 'pin-bottom') && window.navGuestBatch) {
                window.navGuestBatch.siteAct(url, act === 'pin-top' ? 'top' : 'bottom');
            }
        },
        hide: function (url) {
            var it = findSite(url);
            if (it) archiveSite(it);
        }
    };
    function renameCat(oldName) {
        if (!window.navPrompt) return;
        window.navPrompt({ title: T('gl.rename_group', null, '重命名分组'), value: oldName, placeholder: T('gl.group_name_ph', null, '新分组名') }).then(function (nn) {
            if (nn == null) return;
            nn = nn.trim();
            if (!nn || nn === oldName) return;
            sites.forEach(function (s) { if (s.category === oldName) s.category = nn; });
            catOrder.order = catOrder.order.map(function (c) { return c === oldName ? nn : c; });
            catOrder.hidden = catOrder.hidden.map(function (c) { return c === oldName ? nn : c; });
            saveSites().then(function (ok) {
                if (!ok) { render(); return; }
                saveOrder().then(function (ok2) { render(); if (ok2) toast(T('gl.group_renamed', null, '分组已重命名')); });
            });
        });
    }
    function moveCat(name, dir) {
        var names = orderedCats();
        var cur = names.indexOf(name);
        var target = cur + dir;
        if (cur < 0 || target < 0 || target >= names.length) return;
        var next = names.slice();
        next.splice(cur, 1);
        next.splice(target, 0, name);
        catOrder.order = next.concat(catOrder.order.filter(function (n) { return next.indexOf(n) < 0; }));
        saveOrder().then(render);
    }
    function selectedUrls() {
        return Array.from(document.querySelectorAll('#navGuestImports .ng-check:checked')).map(function (c) { return c.dataset.url; });
    }
    function bulkOpen(urls) {
        urls = Array.isArray(urls) ? urls : selectedUrls();
        if (!urls.length) { toast(T('tip.select-bookmarks-to-op', null, '先勾选要打开的书签')); return; }
        // 同步逐个打开:既保留同一次点击手势(resize/popup blocker 对同步调用更宽松),
        // 也能拿到返回值判断哪些被拦截;不用 'noopener'(它会让返回值恒为 null)而手动清 opener。
        var opened = 0, blocked = 0;
        urls.forEach(function (u) {
            var w = null;
            try { w = window.open(u, '_blank'); } catch (e) { w = null; }
            if (w) {
                opened += 1;
                try { w.opener = null; } catch (e) {}
            } else {
                blocked += 1;
            }
        });
        if (!blocked) {
            toast(T('tip.opened-n', { n: opened }, '已打开 {n} 个'));
        } else if (!opened) {
            toast(T('tip.opened-n', { n: 0 }, '已打开 {n} 个') + '，' + T('tip.pop-up-blocked-allow-p', null, '浏览器拦截了弹窗，请允许本站弹出窗口后重试'));
        } else {
            toast(T('tip.opened-n', { n: opened }, '已打开 {n} 个') + '，' + T('tip.m-more-blocked-by-the-', { m: blocked }, '另有 {m} 个被浏览器拦截'));
        }
    }
    function bulkCopy(urls, text) {
        urls = Array.isArray(urls) ? urls : selectedUrls();
        if (!urls.length) { toast(T('tip.select-bookmarks-to-co', null, '先勾选要复制的书签')); return; }
        text = typeof text === 'string' ? text : urls.map(function (u) {
            var it = findSite(u) || {};
            return (it.name ? it.name + ' ' : '') + u;
        }).join('\n');
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(text).then(function () { toast(T('tip.copied-n-links', { n: urls.length }, '已复制 {n} 条链接')); }, function () { toast(T('tip.copy-failed', null, '复制失败')); });
        } else { toast(T('tip.copy-not-supported-in-', null, '当前环境不支持复制')); }
    }
    function deleteTool(tl) {
        var doDel = function () {
            tools = tools.filter(function (x) { return x.id !== tl.id; });
            saveTools().then(function (ok) { render(); if (ok) toast(T('gl.tool_deleted', null, '已删除本机工具')); });
        };
        if (window.navConfirm) {
            window.navConfirm({ title: T('gl.tool_del_title', null, '删除本机工具'), body: T('gl.tool_del_body', { name: tl.name }, '只删除这台浏览器里的「{name}」。'), danger: true, confirmLabel: T('card.delete', null, '删除') })
                .then(function (ok) { if (ok) doDel(); });
        } else { doDel(); }
    }
    function editTool(tl) {
        if (!window.navPrompt) return;
        window.navPrompt({ title: T('menu.tool-name', null, '工具名称'), value: tl.name, placeholder: T('menu.tool-name', null, '工具名称') }).then(function (name) {
            if (name == null) return;
            window.navPrompt({ title: T('gl.tool_cat', null, '工具分组'), value: tl.category, placeholder: T('gm.tool_cat_ph', null, '我的工具') }).then(function (cat) {
                if (cat == null) return;
                window.navPrompt({ title: T('gl.tool_desc', null, '工具简介(可留空)'), value: tl.description }).then(function (desc) {
                    if (desc == null) return;
                    tl.name = String(name).trim().slice(0, 100) || tl.name;
                    tl.category = String(cat).trim().slice(0, 50) || '我的工具';
                    tl.description = String(desc).trim().slice(0, 200);
                    saveTools().then(function (ok) { render(); if (ok) toast(T('gm.tool_saved', null, '已保存本机工具')); });
                });
            });
        });
    }
    // 本机工具与服务端工具同一安全基线：放进无 allow-same-origin 的 sandbox iframe，
    // 工具脚本拿不到本机 localStorage/IDB（AI Key、WebDAV 密码）也不能携主人 cookie 调写接口。
    function openTool(tl) {
        var html = String((tl && tl.html) || '');
        var title = escHtml((tl && tl.name) || T('menu.local-tools', null, '本机工具'));
        var w = window.open('', '_blank');
        if (!w) { toast(T('gl.tool_blocked', null, '浏览器拦截了新窗口，请允许弹窗后重试')); return; }
        try { w.opener = null; } catch (e) {}
        try {
            w.document.open();
            w.document.write('<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">'
                + '<meta name="viewport" content="width=device-width,initial-scale=1">'
                + '<title>' + title + '</title>'
                + '<style>html,body{margin:0;height:100%;overflow:hidden}iframe{width:100%;height:100%;border:0;display:block}</style>'
                + '</head><body><iframe id="navToolFrame" sandbox="allow-scripts allow-forms allow-modals allow-popups allow-downloads"'
                + ' referrerpolicy="no-referrer" title="' + title + '"></iframe></body></html>');
            w.document.close();
            var frame = w.document.getElementById('navToolFrame');
            if (frame) frame.srcdoc = html;
        } catch (e) {
            toast(T('gl.tool_open_failed', null, '打开工具失败'));
            try { w.close(); } catch (e2) {}
        }
    }

    // ---------- 卡片：统一由 nav-card-render.js 输出（与服务端 _nav_site_card.html 同一 DOM 契约） ----------
    function siteCard(it, archivedView) {
        if (!window.NavCardRender) return document.createElement('div');
        return window.NavCardRender.buildGuestCard(it, archivedView, {
            bulkMode: bulkMode,
            favCache: favCache,
            hostOf: hostOf,
            onOpen: function () { bumpClick(it.url); },
            onTogglePin: function () { togglePin(it.url); },
            onEdit: function () { editSite(it); },
            onDelete: function () { deleteSite(it); },
            onRestore: function () { restoreSite(it); }
        });
    }
    function toolCard(tl) {
        var card = document.createElement('div'); card.className = 'ng-tool-card';
        var name = document.createElement('div'); name.className = 'site-title';
        var tfav = document.createElement('span'); tfav.className = 'site-favwrap';
        if (tl.iconText) {
            var tText = String(tl.iconText).toUpperCase().slice(0, 2);
            var tf = document.createElement('span');
            tf.className = 'site-fav fav-letter' + (window.navLetterIsCjk && window.navLetterIsCjk(tText) ? ' is-cjk' : '');
            tf.style.background = tl.iconColor || (window.navLetterColor ? window.navLetterColor(tl.name || tText) : '#b23a2b');
            tf.style.setProperty('--fav-fs', '10px');
            tf.textContent = tText;
            tfav.appendChild(tf);
        } else {
            var tic = document.createElement('i'); tic.className = 'fas fa-wrench me-1 acc-ico';
            tfav.appendChild(tic);
        }
        name.appendChild(tfav);
        name.appendChild(document.createTextNode(tl.name));
        var meta = document.createElement('div'); meta.className = 'site-meta text-muted small';
        meta.textContent = (tl.description || '') + ' · ' + Math.max(1, Math.round(tl.size / 1024)) + 'KB';
        var row = document.createElement('div'); row.className = 'd-flex gap-2 mt-2';
        var open = document.createElement('button');
        open.type = 'button'; open.className = 'btn btn-sm btn-outline-primary py-0 px-2';
        open.textContent = T('tip.open', null, '打开');
        open.addEventListener('click', function () { openTool(tl); });
        var del = document.createElement('button');
        del.type = 'button'; del.className = 'btn btn-sm btn-outline-secondary py-0 px-2';
        del.innerHTML = '<i class="fas fa-times"></i>';
        del.title = T('gl.tool_del_title', null, '删除本机工具');
        del.addEventListener('click', function () { deleteTool(tl); });
        var edit = document.createElement('button');
        edit.type = 'button'; edit.className = 'btn btn-sm btn-outline-secondary py-0 px-2';
        edit.innerHTML = '<i class="fas fa-pen"></i>';
        edit.title = T('gl.tool_edit_title', null, '编辑本机工具');
        edit.addEventListener('click', function () {
            if (window.navGuestToolEdit) window.navGuestToolEdit(tl.id); else editTool(tl);
        });
        row.appendChild(open); row.appendChild(edit); row.appendChild(del);
        card.appendChild(name); card.appendChild(meta); card.appendChild(row);
        return card;
    }
    function subTitleEl(label, count, cls) {
        var t = document.createElement('div');
        t.className = (cls || 'nav-sub-title') + ' collapsible';
        t.title = T('nav.collapse_expand', null, '点击折叠/展开');
        var che = document.createElement('i');
        che.className = 'fas fa-chevron-down cheve';
        t.appendChild(che);
        t.appendChild(document.createTextNode(label + ' '));
        var c = document.createElement('span');
        c.className = 'text-muted fw-normal small';
        c.textContent = String(count);
        t.appendChild(c);
        return t;
    }
    // 本机分类头的操作菜单:与主人 .nav-cat-menu / .nav-cat-more / dropdown-menu 同一套标记,
    // 不再用一排 ↑↓✎ 裸按钮(游客端此前是另一套长相)。
    function catMenuItem(icon, label, onClick, danger, attrs) {
        var li = document.createElement('li');
        var b = document.createElement('button');
        b.type = 'button'; b.className = 'dropdown-item' + (danger ? ' text-danger' : '');
        if (attrs) Object.keys(attrs).forEach(function (k) { b.setAttribute(k, attrs[k]); });
        var ic = document.createElement('i'); ic.className = 'fas ' + icon + ' me-2';
        b.appendChild(ic);
        b.appendChild(document.createTextNode(label));
        b.addEventListener('click', function (ev) { ev.preventDefault(); ev.stopPropagation(); onClick(); });
        li.appendChild(b);
        return li;
    }
    function catMenuEl(catName, isFirst) {
        var wrap = document.createElement('div');
        wrap.className = 'dropdown nav-cat-menu';
        var btn = document.createElement('button');
        btn.type = 'button'; btn.className = 'nav-cat-more';
        btn.setAttribute('data-bs-toggle', 'dropdown');
        btn.setAttribute('data-bs-auto-close', 'true');
        btn.title = T('tip.category_menu_hint', null, '分类操作\n新建站点 / 重命名 / 隐藏 / 排序');
        btn.setAttribute('aria-label', T('nav.category_menu', null, '分类操作'));
        var dots = document.createElement('i'); dots.className = 'fas fa-ellipsis'; btn.appendChild(dots);
        var ul = document.createElement('ul');
        ul.className = 'dropdown-menu dropdown-menu-end shadow-sm small';
        ul.appendChild(catMenuItem('fa-plus', T('menu.new-site-in-this-categ', null, '在此分类新建站点'), function () {
            if (window.navGuestEdit) window.navGuestEdit(null, { category: catName });
        }));
        ul.appendChild(catMenuItem('fa-pen', T('menu.rename-category', null, '重命名分类'), function () { renameCat(catName); }));
        ul.appendChild(catMenuItem('fa-eye-slash', T('menu.hide-this-category', null, '隐藏这个分类'), function () {
            setCatHidden(catName, true).then(function (res) { if (res && res.ok) toast(T('gl.group_hidden_toast', { name: catName }, '已隐藏「{name}」')); });
        }));
        ul.appendChild(document.createElement('hr')).className = 'dropdown-divider';
        ul.appendChild(catMenuItem('fa-arrow-up', T('card.move-up', null, '上移'), function () { moveCat(catName, -1); }));
        ul.appendChild(catMenuItem('fa-arrow-down', T('card.move-down', null, '下移'), function () { moveCat(catName, 1); }));
        if (isFirst) {
            ul.appendChild(document.createElement('hr')).className = 'dropdown-divider';
            ul.appendChild(catMenuItem('fa-check-square', T('gl.multi_select', null, '多选本机书签'), function () { bulkMode = true; render(); }, false, { 'data-ngb-enter': '' }));
            ul.appendChild(catMenuItem('fa-trash-can', T('gl.clear_import', null, '清空本机导入'), function () {
                function doClear() {
                    sites = [];
                    saveSites().then(function (ok) {
                        if (ok) {
                            storeRemove(BOOK_KEY); storeRemove(TOOL_KEY); storeRemove(ORDER_KEY);
                        }
                        render(); if (ok) toast(T('gl.import_cleared', null, '本机导入已清空'));
                    });
                }
                if (window.navConfirm) {
                    window.navConfirm({ title: T('gl.clear_title', null, '清空我的导入'), body: T('gl.clear_body', null, '只删除这台浏览器里导入的书签，主人分享的站点不受影响。'), danger: true, confirmLabel: T('menu.clear', null, '清空') })
                        .then(function (ok) { if (ok) doClear(); });
                } else { doClear(); }
            }, true));
        }
        wrap.appendChild(btn); wrap.appendChild(ul);
        return wrap;
    }

    // 工具分组两级排序:先对齐书签大类顺序 → 未对齐的按首次出现;再被工具手动顺序键覆盖
    function toolCatList() {
        var byCat = {}, appear = [];
        tools.forEach(function (tl) {
            var cat = tl.category || '我的工具';
            if (!byCat[cat]) { byCat[cat] = []; appear.push(cat); }
            byCat[cat].push(tl);
        });
        var bookmarkOrder = groupOrder().order; // 只读书签大类顺序,不读其 hidden
        var base = bookmarkOrder.filter(function (n) { return byCat[n]; })
            .concat(appear.filter(function (n) { return bookmarkOrder.indexOf(n) < 0; }));
        var manual = (toolCatOrder.order || []).filter(function (n) { return byCat[n]; });
        var rest = base.filter(function (n) { return manual.indexOf(n) < 0; });
        return { byCat: byCat, order: manual.concat(rest) };
    }
    function groupActBtn(icon, title, action, cat) {
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'btn btn-sm btn-outline-secondary py-0 px-1';
        b.title = title;
        b.setAttribute('data-ngt-' + action, cat);
        var ic = document.createElement('i');
        ic.className = 'fas ' + icon;
        b.appendChild(ic);
        b.addEventListener('click', function () {
            if (action === 'hide') setToolCatHidden(cat, true);
            else moveToolCat(cat, action);
        });
        return b;
    }
    function renderTools() {
        var old = document.getElementById('navGuestTools');
        if (old) old.remove();
        var groupsRoot = document.getElementById('navGroups');
        var ownerTools = document.getElementById('toolsSection');
        if (ownerTools) {
            // 访客有本机工具时整块换成同一位置的「我的 HTML 工具」,不再并排两套;
            // 清空后还原主人侧空态,保证 0 工具时仍有一个上传入口。
            ownerTools.classList.toggle('d-none', tools.length > 0);
            var nativeGrid = document.getElementById('toolsGrid');
            var nativeEmpty = document.getElementById('toolsEmpty');
            if (nativeGrid) nativeGrid.classList.toggle('d-none', tools.length > 0);
            if (nativeEmpty) nativeEmpty.classList.toggle('d-none', tools.length > 0);
        }
        if (!groupsRoot || !tools.length) return;
        var sec = document.createElement('div'); sec.id = 'navGuestTools'; sec.className = 'nav-cat';
        var t = document.createElement('div'); t.className = 'nav-cat-title';
        var ico = document.createElement('i'); ico.className = 'fas fa-screwdriver-wrench me-1 acc-ico';
        t.appendChild(ico);
        t.appendChild(document.createTextNode(T('menu.my-html-tools', null, '我的 HTML 工具') + ' '));
        var c = document.createElement('span');
        c.className = 'text-muted fw-normal small'; c.textContent = String(tools.length);
        t.appendChild(c); sec.appendChild(t);

        var resolved = toolCatList();
        var hiddenNames = toolCatHidden.hidden.slice();
        if (!resolved.order.length) {
            var flat = document.createElement('div'); flat.className = 'ng-tool-grid cat-body';
            tools.forEach(function (tl) { flat.appendChild(toolCard(tl)); });
            sec.appendChild(flat);
            groupsRoot.insertBefore(sec, groupsRoot.firstChild);
            return;
        }
        resolved.order.forEach(function (cat) {
            if (hiddenNames.indexOf(cat) >= 0) return;
            var g = document.createElement('div'); g.className = 'ng-tool-group';
            var gt = document.createElement('div'); gt.className = 'ng-tool-group-title';
            gt.appendChild(document.createTextNode(cat + ' '));
            var gc = document.createElement('span'); gc.className = 'ng-tool-group-count';
            gc.textContent = String(resolved.byCat[cat].length);
            gt.appendChild(gc);
            var acts = document.createElement('span'); acts.className = 'ng-tool-group-acts';
            acts.appendChild(groupActBtn('fa-angle-double-up', T('gl.tool_pin_top', null, '置顶到分组顶'), 'top', cat));
            acts.appendChild(groupActBtn('fa-angle-double-down', T('gl.tool_pin_bottom', null, '置底分组末'), 'bottom', cat));
            acts.appendChild(groupActBtn('fa-chevron-up', T('card.move-up', null, '上移'), 'up', cat));
            acts.appendChild(groupActBtn('fa-chevron-down', T('card.move-down', null, '下移'), 'down', cat));
            acts.appendChild(groupActBtn('fa-eye-slash', T('tip.hide-group', null, '隐藏分组'), 'hide', cat));
            gt.appendChild(acts);
            g.appendChild(gt);
            var grid = document.createElement('div'); grid.className = 'ng-tool-grid cat-body';
            resolved.byCat[cat].forEach(function (tl) { grid.appendChild(toolCard(tl)); });
            g.appendChild(grid); sec.appendChild(g);
        });
        var hiddenRemaining = resolved.order.filter(function (cat) { return hiddenNames.indexOf(cat) >= 0; });
        if (hiddenRemaining.length) {
            var bar = document.createElement('div'); bar.className = 'ng-tool-hidden-bar mt-2';
            var toggle = document.createElement('button');
            toggle.type = 'button'; toggle.className = 'btn btn-sm btn-outline-secondary';
            toggle.textContent = T('gl.hidden_groups_n', { n: hiddenRemaining.length }, '已隐藏分组（{n}）');
            var panel = document.createElement('div'); panel.className = 'ng-tool-hidden-panel d-none mt-1';
            hiddenRemaining.forEach(function (cat) {
                var row = document.createElement('div'); row.className = 'ng-tool-hidden-row d-flex justify-content-between align-items-center py-1';
                var nm = document.createElement('span'); nm.textContent = cat;
                var rb = document.createElement('button');
                rb.type = 'button'; rb.className = 'btn btn-sm btn-outline-primary py-0 px-2';
                rb.textContent = T('card.restore', null, '恢复');
                rb.addEventListener('click', function () { setToolCatHidden(cat, false); });
                row.appendChild(nm); row.appendChild(rb); panel.appendChild(row);
            });
            toggle.addEventListener('click', function () { panel.classList.toggle('d-none'); });
            bar.appendChild(toggle); bar.appendChild(panel); sec.appendChild(bar);
        }
        groupsRoot.insertBefore(sec, groupsRoot.firstChild);
    }

    function render() {
        var old = document.getElementById('navGuestImports');
        if (old) old.remove();
        renderTools();
        var groups = document.getElementById('navGroups');
        if (!groups || !groups.parentNode) return;
        if (!sites.length) {
            // 本机没有导入书签时也要让快照分类的排序/显隐钩子跑起来
            renderHooks.forEach(function (fn) { try { fn(); } catch (e) { /* ignore */ } });
            applySnapshotOverrides();
            return;
        }

        var visible = sites.filter(function (s) { return !s.archived; });
        var archived = sites.filter(function (s) { return s.archived; });

        var cats = {};
        visible.forEach(function (it) {
            var bucket = cats[it.category] = cats[it.category] || { direct: [], subs: {} };
            var parts = splitSub(it.subcat);
            if (!parts.length) bucket.direct.push(it);
            else { var key = parts.join(' / '); bucket.subs[key] = bucket.subs[key] || []; bucket.subs[key].push(it); }
        });

        var root = document.createElement('div');
        root.id = 'navGuestImports';

        // #11 统一工具条钩子:容器先建空,按多选态由 nav-guest-batch.js 画成与主人 #navMsBar
        // 同一形态(已选 N 项 / 打开 / 收藏 / 删除 / 更多 / 退出 + 更多浮层),不再常驻一排裸按钮。
        var bulkBar = document.createElement('div');
        bulkBar.className = 'ng-bulkbar';
        bulkBar.id = 'navBulkBar';
        bulkBar.setAttribute('data-ngb-host', '');
        root.setAttribute('data-bulk', bulkMode ? '1' : '0');
        root.appendChild(bulkBar);
        syncBulkBody();

        orderedCats().forEach(function (catName, ci) {
            var bucket = cats[catName];
            var total = bucket.direct.length + Object.keys(bucket.subs).reduce(function (n, k) { return n + bucket.subs[k].length; }, 0);
            var cat = document.createElement('div'); cat.className = 'nav-cat';
            cat.setAttribute('data-category', catName);
            // 与主人静态分类同构:data-collapse-id + .collapsible + .cheve,
            // 折叠事件与 navCollapsed 持久化才能认到本机分类(此前本机分类点不动)
            cat.setAttribute('data-collapse-id', catName);
            var title = document.createElement('div'); title.className = 'nav-cat-title collapsible';
            title.title = T('nav.collapse_expand', null, '点击折叠/展开');
            var catChe = document.createElement('i');
            catChe.className = 'fas fa-chevron-down cheve';
            title.appendChild(catChe);
            title.appendChild(document.createTextNode(catName + ' '));
            var count = document.createElement('span');
            count.className = 'text-muted fw-normal small'; count.textContent = String(total);
            title.appendChild(count);

            var act = catMenuEl(catName, ci === 0);
            act.style.marginLeft = 'auto';
            title.appendChild(act);

            var body = document.createElement('div'); body.className = 'cat-body';
            if (bucket.direct.length) {
                var row = document.createElement('div'); row.className = 'row g-2';
                sortSites(bucket.direct).forEach(function (it) { row.appendChild(siteCard(it)); });
                body.appendChild(row);
            }
            Object.keys(bucket.subs).forEach(function (key) {
                var parts = splitSub(key);
                var subs = bucket.subs[key];
                var sub = document.createElement('div'); sub.className = 'nav-sub mb-2';
                sub.setAttribute('data-collapse-id', catName + '/' + parts[0]);
                sub.appendChild(subTitleEl(parts[0], subs.length));
                var subBody = document.createElement('div');
                if (parts.length > 1) {
                    subBody.className = 'cat-body';
                    var l2 = document.createElement('div'); l2.className = 'nav-sub2 mb-2';
                    l2.setAttribute('data-collapse-id', catName + '/' + key);
                    l2.appendChild(subTitleEl(parts.slice(1).join(' / '), subs.length, 'nav-sub2-title'));
                    var l2Body = document.createElement('div'); l2Body.className = 'cat-body row g-2';
                    sortSites(subs).forEach(function (it) { l2Body.appendChild(siteCard(it)); });
                    l2.appendChild(l2Body);
                    subBody.appendChild(l2);
                } else {
                    subBody.className = 'cat-body row g-2';
                    sortSites(subs).forEach(function (it) { subBody.appendChild(siteCard(it)); });
                }
                sub.appendChild(subBody);
                body.appendChild(sub);
            });
            cat.appendChild(title); cat.appendChild(body);
            root.appendChild(cat);
        });

        if (archived.length) {
            var arc = document.createElement('div'); arc.className = 'nav-cat';
            var at = document.createElement('div'); at.className = 'nav-cat-title';
            at.appendChild(document.createTextNode(T('gc.archived_one', null, '已归档') + ' '));
            var ac = document.createElement('span');
            ac.className = 'text-muted fw-normal small'; ac.textContent = String(archived.length);
            at.appendChild(ac); arc.appendChild(at);
            var arow = document.createElement('div'); arow.className = 'row g-2';
            archived.forEach(function (it) { arow.appendChild(siteCard(it, true)); });
            arc.appendChild(arow); root.appendChild(arc);
        }
        groups.insertBefore(root, groups.firstChild);
        // 本机导入区每次 render 都重建 DOM;这里把 navCollapsed 里已折的块重新落上,
        // 否则折叠一次后任何排序/编辑触发 render 就全弹开(主人静态 DOM 不受影响)。
        try {
            var collapsed = JSON.parse(window.navStorageGet('navCollapsed') || '[]');
            if (Array.isArray(collapsed) && collapsed.length) {
                var cset = new Set(collapsed);
                root.querySelectorAll('[data-collapse-id]').forEach(function (w) {
                    if (!cset.has(w.getAttribute('data-collapse-id'))) return;
                    w.classList.add('is-collapsed');
                    var h = w.querySelector('.collapsible');
                    if (h) h.classList.add('rot');
                });
            }
        } catch (e) { /* localStorage 坏值不挡渲染 */ }
        if (window.syncStarButtons) window.syncStarButtons();
        renderHooks.forEach(function (fn) { try { fn(); } catch (e) { /* ignore */ } });
        applySnapshotOverrides();
    }

    // ---------- 事件绑定 ----------
    btn.addEventListener('click', function () { input.value = ''; input.click(); });
    if (addBtn) addBtn.addEventListener('click', addSite);
    if (exportHtmlBtn) {
        exportHtmlBtn.addEventListener('click', function () {
            if (!guardExport()) return;
            download('nav_bookmarks.html', bookmarkHtml(), 'text/html; charset=utf-8');
        });
    }
    if (exportGuestJsonBtn) {
        exportGuestJsonBtn.addEventListener('click', function () {
            // 专用访客 JSON:书签全字段 + 工具元数据(含 HTML)+ 分组顺序/隐藏 + 本机偏好;
            // AI Key 默认不导出明文;工具 HTML 一并纳入,文件可能偏大。
            buildGuestPayload({}).then(function (payload) {
                download('nav_guest_v2_' + new Date().toISOString().slice(0, 10) + '.json',
                         JSON.stringify(payload, null, 2), 'application/json; charset=utf-8');
                toast(T('gl.export_json', { sites: payload.sites.length, tools: payload.tools.length }, '已导出访客书签 JSON:书签 {sites} 个,工具 {tools} 个;AI Key 默认不导出明文'));
            });
        });
    }
    // 2026-12-19:访客页没有 #navGuestToolBtn(空态入口就是 #toolsEmpty),旧条件 toolBtn && toolInput 直接不绑定,
    // 手机上点「+ 上传本机 HTML 小工具」永远没反应。改为只要有隐藏文件框就接上工具区空态。
    if (toolInput) {
        if (toolBtn) toolBtn.addEventListener('click', function () { toolInput.value = ''; toolInput.click(); });
        // 工具区空态点一下也进本机上传:访客不上服务端的 #addToolModal
        var toolsEmpty = document.getElementById('toolsEmpty');
        if (toolsEmpty) toolsEmpty.addEventListener('click', function (e) {
            if (e.target && e.target.closest && e.target.closest('.nav-help')) return;
            toolInput.value = '';
            toolInput.click();
        });
        toolInput.addEventListener('change', function () {
            var file = toolInput.files && toolInput.files[0];
            if (!file) return;
            if (!/\.html?$/i.test(file.name)) { toast(T('gl.tool_only_html', null, '只支持 .html / .htm 工具')); return; }
            if (file.size > TOOL_MAX) { toast(T('gl.tool_too_big', null, '工具超过 2MB,本机存不下')); return; }
            var reader = new FileReader();
            reader.onload = function () {
                var html = String(reader.result || '');
                if (!html || html.length > TOOL_MAX) { toast(T('gl.tool_empty_or_big', null, '工具内容为空或过大')); return; }
                var m = /<title>([\s\S]*?)<\/title>/i.exec(html);
                var title = m ? m[1].trim() : '';
                var item = normalizeTool({
                    name: title || file.name.replace(/\.html?$/i, ''),
                    category: '我的工具', html: html, size: file.size, original_filename: file.name
                });
                if (!item) { toast(T('gl.tool_invalid', null, '工具内容无效')); return; }
                tools.push(item);
                saveTools().then(function (ok) {
                    if (!ok) { tools.pop(); toast(T('gl.tool_storage_no_save', null, '本机存储空间不足,工具没有保存')); return; }
                    render(); toast(T('gm.tool_saved', null, '已保存本机工具'));
                });
            };
            reader.onerror = function () { toast(T('ie.read-file-failed', null, '文件读取失败')); };
            reader.readAsText(file, 'utf-8');
        });
    }
    function importDedicatedFlow(parsed) {
        var dup = parsed.sites.filter(function (x) { return findSite(x.url); }).length;
        var run = function (strategy) {
            importParsed(parsed, strategy).then(function (res) {
                if (!res.ok) { toast(T('gl.import_no_save', null, '导入没有保存:本机存储空间不足')); return; }
                var msg = T('gl.import_done_new', { n: res.added.length }, '导入完成:新增 {n} 条');
                if (res.updated.length) msg += T('gl.import_done_updated', { n: res.updated.length }, ',更新 {n} 条');
                if (res.skipped.length) msg += T('tip.skipped-n', { n: res.skipped.length }, ',跳过 {n} 条');
                toast(msg);
            });
        };
        // 有重复链接时才询问策略;无重复直接按跳过入库
        if (!dup || !window.navPrompt) { run('skip'); return; }
        window.navPrompt({ title: T('gl.dup_strategy_title', null, '重复链接怎么处理'), value: T('ie.badge-skip', null, '跳过'), placeholder: T('gl.dup_strategy_ph', null, '输入:跳过 / 覆盖 / 合并') }).then(function (ans) {
            if (ans == null) return;
            var s = ans.indexOf('覆盖') >= 0 ? 'overwrite' : (ans.indexOf('合并') >= 0 ? 'merge' : 'skip');
            run(s);
        });
    }

    input.addEventListener('change', function () {
        var file = input.files && input.files[0];
        if (!file) return;
        var reader = new FileReader();
        reader.onload = function () {
            var text = String(reader.result || '');
            var parsed = /\.json$/i.test(file.name) ? parseGuestFile(text) : null;
            if (parsed && parsed.localPack) { toast(T('gl.local_pack_hint', null, '这是本机整包，请用整包恢复')); return; }
            if (parsed) { importDedicatedFlow(parsed); return; }
            var raw = parseHtml(text);
            var items = raw.map(normalizeSite).filter(Boolean);
            if (!items.length) { toast(T('gl.no_http_sites', null, '文件里没有可导入的 http/https 站点')); return; }
            loadAll().then(function () {
                var seen = {};
                sites.forEach(function (x) { seen[x.url] = 1; });
                var added = 0;
                items.forEach(function (x) {
                    if (seen[x.url]) return;
                    seen[x.url] = 1;
                    x.seq = sites.reduce(function (m, s) { return Math.max(m, s.seq || 0); }, 0) + 1;
                    sites.push(x);
                    added++;
                });
                saveSites().then(function (ok) {
                    if (!ok) { toast(T('gl.import_storage_no_save', null, '本机存储空间不足，导入没有保存')); return; }
                    render();
                    toast(added ? T('gl.imported_n', { n: added }, '已导入 {n} 个站点，只保存在本机') : T('gl.already_imported', null, '这些站点之前已经导入过'));
                });
            });
        };
        reader.onerror = function () { toast(T('ie.read-file-failed', null, '文件读取失败')); };
        reader.readAsText(file, 'utf-8');
    });

    // ---------- 对外只读/本机写 API:给访客 AI 找站、分类、体检篮、统计复用 ----------
    // 所有方法只读写这台浏览器的 navStore / localStorage,不发任何 /api/nav/ 请求。
    var renderHooks = [];
    function copySite(s) {
        return {
            id: s.id,
            name: s.name, url: s.url, category: s.category, subcat: s.subcat || '',
            description: s.description || '', tags: (s.tags || []).slice(),
            pinned: !!s.pinned, archived: !!s.archived, clicks: Number(s.clicks) || 0,
            seq: Number(s.seq) || 0,
            siteTitle: s.siteTitle || '', favicon: s.favicon || '',
            iconText: s.iconText || '', iconColor: s.iconColor || '',
            iconSize: s.iconSize == null ? null : Number(s.iconSize),
            children: (s.children || []).map(function (c) { return Object.assign({ name: c.name, url: c.url, description: c.description || '' }, c.tag ? { tag: c.tag } : {}); }),
            alternates: (s.alternates || []).map(function (a) { return Object.assign({ name: a.name || '', url: a.url, description: a.description || '' }, a.tag ? { tag: a.tag } : {}); }),
            createdAt: s.createdAt == null ? null : Number(s.createdAt),
            updatedAt: s.updatedAt == null ? null : Number(s.updatedAt),
            archivedAt: s.archivedAt == null ? null : Number(s.archivedAt),
            lastCheck: cloneCheck(s.lastCheck)
        };
    }
    function listSites() { return sites.map(copySite); }
    // ---------- 快照站点本地覆盖(访客编辑/删除只影响这台浏览器,不写服务端) ----------
    function snapshotKey(col) {
        return String(col.getAttribute('data-orig-url') || col.getAttribute('data-url') || '');
    }
    function snapshotCardByUrl(url) {
        var root = document.getElementById('navGroups');
        if (!root) return null;
        var found = null;
        root.querySelectorAll('[data-site-item]').forEach(function (col) {
            if (found || col.closest('#navGuestImports')) return;
            if (snapshotKey(col) === url) found = col;
        });
        return found;
    }
    function snapshotCardData(url) {
        var col = snapshotCardByUrl(url);
        if (!col) return null;
        var editBtn = col.querySelector('.site-edit');
        var nameEl = col.querySelector('.site-title');
        var descEl = col.querySelector('.site-desc');
        var tags = [];
        try { tags = JSON.parse(col.getAttribute('data-tags') || '[]'); } catch (e) { tags = []; }
        var children = [], alternates = [];
        col.querySelectorAll('.site-subs .site-sub').forEach(function (a) {
            var item = { name: String(a.getAttribute('data-name') || ''), url: a.getAttribute('href') || '' };
            var tag = String(a.getAttribute('data-tag') || '').trim();
            if (tag) item.tag = tag;
            children.push(item);
        });
        col.querySelectorAll('.site-alts .site-alt').forEach(function (a) {
            var item = { name: String(a.getAttribute('data-name') || ''), url: a.getAttribute('href') || '' };
            var tag = String(a.getAttribute('data-tag') || '').trim();
            if (tag) item.tag = tag;
            alternates.push(item);
        });
        var d = editBtn ? editBtn.dataset : {};
        return {
            url: snapshotKey(col),
            name: String(d.name || (nameEl ? nameEl.textContent : '')),
            category: String(col.getAttribute('data-cat') || d.category || ''),
            subcat: String(d.subcat || ''),
            siteTitle: String(d.title || ''),
            description: String(d.desc || (descEl ? descEl.textContent : '')),
            tags: tags, children: children, alternates: alternates,
            favicon: String(d.favicon || ''),
            iconText: String(d.iconText || ''),
            iconColor: String(d.iconColor || ''),
            iconSize: Number(d.iconSize) || 0
        };
    }
    function cleanSnapshotPatch(raw) {
        raw = raw || {};
        var p = {};
        if (raw.name != null) p.name = String(raw.name).trim().slice(0, 80);
        if (raw.url != null) {
            var u = String(raw.url).trim();
            if (/^https?:\/\//i.test(u)) p.url = u;
        }
        if (raw.category != null) p.category = String(raw.category).trim().slice(0, 50);
        if (raw.subcat != null) p.subcat = String(raw.subcat).trim().slice(0, 80);
        if (raw.description != null) p.description = String(raw.description).trim().slice(0, 200);
        if (raw.siteTitle != null) p.siteTitle = String(raw.siteTitle).trim().slice(0, 80);
        if (raw.tags != null) p.tags = cleanTags(raw.tags);
        if (raw.favicon != null) p.favicon = cleanIconUrl(raw.favicon);
        if (raw.iconText != null) p.iconText = String(raw.iconText).trim().slice(0, 2);
        if (raw.iconColor != null) p.iconColor = String(raw.iconColor).trim().slice(0, 40);
        if (raw.iconSize != null) { var sz = Number(raw.iconSize); p.iconSize = sz > 0 ? Math.floor(sz) : 0; }
        if (raw.children != null) p.children = (Array.isArray(raw.children) ? raw.children : []).map(cleanChild).filter(Boolean);
        if (raw.alternates != null) p.alternates = (Array.isArray(raw.alternates) ? raw.alternates : []).map(cleanAlt).filter(Boolean);
        return p;
    }
    function saveSnapOverrides() { return storeSet(SNAP_OVR_KEY, snapOverrides); }
    function updateSnapshot(url, patch) {
        if (!url) return Promise.resolve({ ok: false, message: T('gl.missing_url', null, '缺少原站点地址') });
        var before = snapOverrides;
        var next = {};
        Object.keys(before).forEach(function (k) { next[k] = before[k]; });
        next[url] = { deleted: false, patch: cleanSnapshotPatch(patch) };
        snapOverrides = next;
        return saveSnapOverrides().then(function (ok) {
            if (!ok) { snapOverrides = before; return { ok: false, message: T('gl.storage_full', null, '本机存储空间不足') }; }
            applySnapshotOverrides();
            return { ok: true };
        });
    }
    function deleteSnapshot(url) {
        if (!url) return Promise.resolve(false);
        var before = snapOverrides;
        var next = {};
        Object.keys(before).forEach(function (k) { next[k] = before[k]; });
        next[url] = { deleted: true, patch: {} };
        snapOverrides = next;
        return saveSnapOverrides().then(function (ok) {
            if (!ok) { snapOverrides = before; return false; }
            applySnapshotOverrides();
            return true;
        });
    }
    function snapshotHiddenCount() {
        return Object.keys(snapOverrides).filter(function (k) { return snapOverrides[k] && snapOverrides[k].deleted; }).length;
    }
    function snapshotOverrideCount() { return Object.keys(snapOverrides).length; }
    function restoreSnapshots() {
        snapOverrides = {};
        return saveSnapOverrides().then(function () { location.reload(); return true; });
    }
    function setFavLetter(favwrap, name, color, size) {
        var f = document.createElement('span');
        var fText = String(name || '?').replace(/^https?:\/\//, '').charAt(0).toUpperCase().slice(0, 2);
        f.className = 'site-fav fav-letter' + (window.navLetterIsCjk && window.navLetterIsCjk(fText) ? ' is-cjk' : '');
        f.style.background = color || (window.navLetterColor ? window.navLetterColor(name || fText) : '#b23a2b');
        f.style.setProperty('--fav-fs', (size || 10) + 'px');
        f.textContent = fText;
        if (favwrap.firstChild) favwrap.replaceChild(f, favwrap.firstChild);
        else favwrap.appendChild(f);
    }
    function rebuildSnapshotTags(col, p, tags) {
        if (!window.NavCardRender) return;
        window.NavCardRender.rebuildTags(col, tags || []);
    }
    function rebuildSnapshotLinks(col, p) {
        if (!window.NavCardRender) return;
        window.NavCardRender.renderSubLinks(col, (p && p.children) || [], (p && p.alternates) || []);
    }
    function moveSnapshotCardToCategory(col, category) {
        var root = document.getElementById('navGroups');
        if (!root || !col || !category) return false;
        var target = null;
        root.querySelectorAll(':scope > .nav-cat[data-collapse-id]').forEach(function (cat) {
            if (!target && cat.getAttribute('data-collapse-id') === category) target = cat;
        });
        if (!target) return false;
        var body = target.querySelector('.cat-body');
        if (!body) return false;
        var row = null;
        Array.prototype.forEach.call(body.children, function (ch) {
            if (!row && ch.classList && ch.classList.contains('row') && ch.classList.contains('g-2')) row = ch;
        });
        if (!row) row = body.querySelector('.row.g-2');
        if (!row) { row = document.createElement('div'); row.className = 'row g-2'; body.appendChild(row); }
        row.appendChild(col);
        col.setAttribute('data-cat', category);
        return true;
    }

    function applySnapshotOverrides() {
        var root = document.getElementById('navGroups');
        if (!root) return;
        root.querySelectorAll('[data-site-item]').forEach(function (col) {
            if (col.closest('#navGuestImports')) return;
            var key = snapshotKey(col);
            var ov = snapOverrides[key];
            if (!ov) return;
            col.setAttribute('data-orig-url', key);
            if (ov.deleted) { col.remove(); return; }
            var p = ov.patch || {};
            var a = col.querySelector('a.site-card');
            var title = col.querySelector('.site-title');
            var meta = col.querySelector('.site-meta');
            var urlEl = col.querySelector('.site-url');
            if (p.name) {
                if (title) title.textContent = p.name;
                col.setAttribute('data-name', p.name);
                var editName = col.querySelector('.site-edit'); if (editName) editName.setAttribute('data-name', p.name);
            }
            if (p.url && a) {
                a.href = p.url;
                col.setAttribute('data-url', p.url);
                if (urlEl) { urlEl.textContent = p.url; urlEl.title = p.url; }
                var delBtn = col.querySelector('.site-del'); if (delBtn) delBtn.setAttribute('data-url', p.url);
                var star = col.querySelector('.site-star'); if (star) star.setAttribute('data-url', p.url);
            }
            if (p.description != null) {
                if (meta) meta.textContent = p.description || p.url || key;
                var descEl = col.querySelector('.site-desc');
                if (p.description) {
                    if (!descEl) {
                        descEl = document.createElement('div'); descEl.className = 'site-desc';
                        if (urlEl && urlEl.parentNode) urlEl.parentNode.insertBefore(descEl, urlEl);
                        else if (a) a.appendChild(descEl);
                    }
                    descEl.textContent = p.description;
                    descEl.removeAttribute('data-nav-pretty-desc');
                } else if (descEl) { descEl.remove(); }
                var editDesc = col.querySelector('.site-edit'); if (editDesc) editDesc.setAttribute('data-desc', p.description);
            }
            if (p.iconText) {
                setFavLetter(col.querySelector('.site-favwrap'), p.name || title && title.textContent || key, p.iconColor, p.iconSize);
            } else if (p.favicon) {
                var favwrap = col.querySelector('.site-favwrap');
                if (favwrap) {
                    var img = favwrap.querySelector('img.site-fav');
                    if (!img) {
                        img = document.createElement('img');
                        img.className = 'site-fav'; img.loading = 'lazy'; img.decoding = 'async'; img.alt = '';
                        img.addEventListener('error', function () { if (window.navFavFail) window.navFavFail(img); });
                        favwrap.insertBefore(img, favwrap.firstChild);
                    }
                    img.src = p.favicon;
                }
            }
            if (p.children != null || p.alternates != null) rebuildSnapshotLinks(col, p);
            if (p.tags || p.children || p.alternates) rebuildSnapshotTags(col, p, p.tags || []);
            if (a && a.getAttribute('data-has-sub') === '1') {
                if (p.name) a.setAttribute('data-name', p.name);
                if (p.url) a.setAttribute('data-main-url', p.url);
            }
            var search = [p.name || '', p.url || key, p.category || col.getAttribute('data-cat') || '', p.subcat || '', p.description || '', (p.tags || []).join(' ')].join(' ').toLowerCase();
            col.setAttribute('data-search', search);
            if (p.category) {
                var oldCat = col.getAttribute('data-cat') || '';
                col.setAttribute('data-cat', p.category);
                if (oldCat !== p.category) moveSnapshotCardToCategory(col, p.category);
            }
            var editBtn = col.querySelector('.site-edit');
            if (editBtn) {
                ['name', 'url', 'category', 'subcat', 'desc', 'title', 'favicon'].forEach(function (k) {
                    var v = p[k === 'desc' ? 'description' : (k === 'title' ? 'siteTitle' : k)];
                    if (v != null) editBtn.setAttribute('data-' + k, v);
                });
                if (p.tags) editBtn.setAttribute('data-tags', p.tags.join(','));
                if (p.category != null) editBtn.setAttribute('data-category', p.category);
                if (p.iconText != null) editBtn.setAttribute('data-icon-text', p.iconText);
                if (p.iconColor != null) editBtn.setAttribute('data-icon-color', p.iconColor);
                if (p.iconSize != null) editBtn.setAttribute('data-icon-size', p.iconSize);
            }
        });
        // 隐藏/删除后重算快照分组计数,避免标题还写着旧数量
        root.querySelectorAll(':scope > .nav-cat').forEach(function (cat) {
            if (!cat.getAttribute('data-collapse-id')) return;
            var n = cat.querySelectorAll('[data-site-item]').length;
            var count = cat.querySelector('.nav-cat-title > span.text-muted');
            if (count) count.textContent = String(n);
        });
        if (window.navGuestSnapshot && typeof window.navGuestSnapshot.applyOrder === 'function') {
            window.navGuestSnapshot.applyOrder();
        }
    }

    function listTools() { return tools.map(function (t) { return { id: t.id, name: t.name, category: t.category, description: t.description, size: t.size, iconText: t.iconText || '', iconColor: t.iconColor || '', updatedAt: t.updatedAt || null }; }); }
    function categoryNames() {
        var out = [];
        sites.forEach(function (s) { if (!s.archived && s.category && out.indexOf(s.category) < 0) out.push(s.category); });
        catOrder.order.forEach(function (c) { if (out.indexOf(c) < 0) out.push(c); });
        return out;
    }
    function subsMap() {
        var map = {};
        sites.forEach(function (s) {
            if (s.archived || !s.category) return;
            var list = map[s.category] = map[s.category] || [];
            String(s.subcat || '').split(/\s+[/>]\s+/).forEach(function (part) {
                part = part.trim();
                if (part && list.indexOf(part) < 0) list.push(part);
            });
        });
        return map;
    }
    function tagVocab() {
        var counts = {};
        sites.forEach(function (s) {
            (s.tags || []).forEach(function (t) { counts[t] = (counts[t] || 0) + 1; });
        });
        return Object.keys(counts).sort(function (a, b) { return counts[b] - counts[a] || a.localeCompare(b, 'zh'); });
    }
    function addLocalSites(items) {
        var added = [], skipped = [], seen = {};
        sites.forEach(function (s) { seen[s.url] = 1; });
        (items || []).forEach(function (raw) {
            var item = normalizeSite(raw);
            if (!item) { skipped.push({ name: (raw && raw.name) || '', url: (raw && raw.url) || '', reason: '网址无效' }); return; }
            if (seen[item.url]) { skipped.push({ name: item.name, url: item.url, reason: '网址已存在' }); return; }
            seen[item.url] = 1;
            item.seq = sites.reduce(function (m, s) { return Math.max(m, s.seq || 0); }, 0) + 1;
            sites.push(item);
            added.push(copySite(item));
        });
        if (!added.length) return Promise.resolve({ ok: true, added: [], skipped: skipped });
        return saveSites().then(function (ok) {
            if (!ok) {
                sites = sites.filter(function (s) { return !added.some(function (a) { return a.url === s.url; }); });
                return { ok: false, added: [], skipped: skipped.concat(added.map(function (a) { return { name: a.name, url: a.url, reason: '本机存储空间不足' }; })) };
            }
            render();
            return { ok: true, added: added, skipped: skipped };
        });
    }
    // 写入字段白名单:单条 patch 与批量 patchMany 共用同一套清洗
    function applyPatchFields(it, changes) {
        if (changes.name != null) it.name = String(changes.name).trim().slice(0, 80) || it.name;
        if (changes.category != null) it.category = String(changes.category).trim().slice(0, 50) || it.category;
        if (changes.subcat != null) it.subcat = String(changes.subcat).trim().slice(0, 80);
        if (changes.description != null) it.description = String(changes.description).trim().slice(0, 200);
        if (changes.tags != null) it.tags = cleanTags(changes.tags);
        if (changes.siteTitle != null) it.siteTitle = String(changes.siteTitle).trim().slice(0, 80);
        if (changes.favicon != null) it.favicon = cleanIconUrl(changes.favicon);
        if (changes.iconText != null) it.iconText = String(changes.iconText).trim().slice(0, 2);
        if (changes.iconColor != null) it.iconColor = String(changes.iconColor).trim().slice(0, 40);
        if (changes.iconSize != null) { var sz = Number(changes.iconSize); it.iconSize = sz > 0 ? Math.floor(sz) : null; }
        if (changes.children != null) it.children = (Array.isArray(changes.children) ? changes.children : []).map(cleanChild).filter(Boolean);
        if (changes.alternates != null) it.alternates = (Array.isArray(changes.alternates) ? changes.alternates : []).map(cleanAlt).filter(Boolean);
        it.updatedAt = Date.now();
    }
    function patchLocalSite(url, changes) {
        var it = findSite(url);
        if (!it) return Promise.resolve({ ok: false, message: T('gl.site_not_local', null, '站点不在本机书签里') });
        changes = changes || {};
        var nextUrl = String(changes.url == null ? it.url : changes.url).trim();
        if (!/^https?:\/\//i.test(nextUrl)) return Promise.resolve({ ok: false, message: T('gl.url_need_http', null, '网址需要 http/https 链接') });
        if (nextUrl !== it.url && findSite(nextUrl)) return Promise.resolve({ ok: false, message: T('gl.dup_local', null, '这个网址已经在本机书签里') });
        var before = copySite(it);
        applyPatchFields(it, changes);
        it.url = nextUrl;
        return saveSites().then(function (ok) {
            if (!ok) Object.keys(before).forEach(function (k) { it[k] = before[k]; });
            render();
            return { ok: !!ok, message: ok ? '' : T('gl.storage_full', null, '本机存储空间不足') };
        });
    }
    function removeLocalSite(url) {
        var before = sites.slice();
        sites = sites.filter(function (s) { return s.url !== url; });
        if (sites.length === before.length) return Promise.resolve(false);
        return saveSites().then(function (ok) { if (!ok) sites = before; render(); return !!ok; });
    }

    // ---------- 批量 / 分组 / 站点排序 / 体检回写 / 工具元数据(冻结 API 底座) ----------
    function nextSeq() { return sites.reduce(function (m, s) { return Math.max(m, s.seq || 0); }, 0) + 1; }
    function rollbackSite(it, snap) { Object.keys(snap).forEach(function (k) { it[k] = snap[k]; }); }

    // 批量通用:先改内存,单次落盘;保存失败按快照逐条回滚,返回 {ok, updated, skipped}
    function bulkApply(urls, mutate) {
        var list = (urls || []).slice();
        var targets = [], skipped = [], seen = {};
        list.forEach(function (u) {
            if (seen[u]) return; seen[u] = 1;
            var it = findSite(u);
            if (it) targets.push(it); else skipped.push({ url: u, reason: '站点不在本机书签里' });
        });
        var before = targets.map(copySite);
        targets.forEach(mutate);
        return saveSites().then(function (ok) {
            if (!ok) {
                before.forEach(function (b) { var it = findSite(b.url); if (it) rollbackSite(it, b); });
                render();
                return { ok: false, updated: 0, skipped: skipped.concat([{ reason: '本机存储空间不足' }]) };
            }
            render();
            return { ok: true, updated: targets.length, skipped: skipped };
        });
    }
    function patchMany(urls, changes) { return bulkApply(urls, function (it) { applyPatchFields(it, changes); }); }
    function bulkSetPinned(urls, pinned) { return bulkApply(urls, function (it) { it.pinned = !!pinned; }); }
    function bulkArchive(urls, archived) {
        return bulkApply(urls, function (it) {
            it.archived = !!archived;
            it.archivedAt = it.archived ? (it.archivedAt || Date.now()) : null;
        });
    }
    function bulkMove(urls, target) {
        var cat = String((target && target.category) || '').trim().slice(0, 50);
        var sub = String((target && target.subcat) || '').trim().slice(0, 80);
        return bulkApply(urls, function (it) { if (cat) it.category = cat; it.subcat = sub; });
    }
    function bulkAddTags(urls, tags) {
        var add = cleanTags(tags);
        return bulkApply(urls, function (it) {
            var have = {}; (it.tags || []).forEach(function (t) { have[t] = 1; });
            add.forEach(function (t) { if (!have[t]) it.tags.push(t); });
        });
    }
    function bulkRemoveTags(urls, tags) {
        var drop = cleanTags(tags);
        return bulkApply(urls, function (it) {
            it.tags = (it.tags || []).filter(function (t) { return drop.indexOf(t) < 0; });
        });
    }
    function bulkDelete(urls) {
        var list = (urls || []).slice();
        var seen = {}, skipped = [];
        list.forEach(function (u) { if (!seen[u]) { seen[u] = 1; if (!findSite(u)) skipped.push({ url: u, reason: '站点不在本机书签里' }); } });
        var beforeSites = sites.map(copySite);
        var beforeTools = tools.slice();
        sites = sites.filter(function (s) { return list.indexOf(s.url) < 0; });
        var removed = beforeSites.length - sites.length;
        return Promise.all([saveSites(), saveTools(), saveOrder()]).then(function (res) {
            if (res.indexOf(false) >= 0) {
                sites = beforeSites.map(normalizeSite).filter(Boolean);
                tools = beforeTools;
                render();
                return { ok: false, updated: 0, skipped: skipped.concat([{ reason: '本机存储空间不足' }]) };
            }
            render();
            return { ok: true, updated: removed, skipped: skipped };
        });
    }

    // ---------- 分组顺序 / 隐藏 ----------
    function groupOrder() { return { order: catOrder.order.slice(), hidden: catOrder.hidden.slice() }; }
    function setCatHidden(name, hidden) {
        name = String(name || '');
        if (!name) return Promise.resolve({ ok: false });
        var idx = catOrder.hidden.indexOf(name);
        if (hidden && idx < 0) catOrder.hidden.push(name);
        if (!hidden && idx >= 0) catOrder.hidden.splice(idx, 1);
        return saveOrder().then(function (ok) { render(); return { ok: !!ok }; });
    }
    function moveCatTo(name, dir) {
        var names = orderedCats();
        var cur = names.indexOf(name);
        if (cur < 0) return Promise.resolve({ ok: false });
        var target;
        if (dir === 'top') target = 0;
        else if (dir === 'bottom') target = names.length - 1;
        else target = cur + (dir === -1 ? -1 : 1);
        if (target < 0 || target >= names.length) return Promise.resolve({ ok: false });
        var next = names.slice();
        next.splice(cur, 1); next.splice(target, 0, name);
        catOrder.order = next.concat(catOrder.order.filter(function (n) { return next.indexOf(n) < 0; }));
        return saveOrder().then(function (ok) { render(); return { ok: !!ok }; });
    }
    function resetCatOrder() {
        catOrder = { order: [], hidden: [] };
        return saveOrder().then(function (ok) { render(); return { ok: !!ok }; });
    }
    // 设置面板「维护 → 分类排序」用:一次性提交整张顺序表,不用逐项 moveCatTo
    function setCatOrder(order, hidden) {
        catOrder = {
            order: (order || []).map(String),
            hidden: (hidden || []).map(String)
        };
        return saveOrder().then(function (ok) { render(); return { ok: !!ok }; });
    }

    // ---------- 工具分组自有顺序 / 隐藏(独立存储,不联动书签大类) ----------
    function saveToolCatOrder() { return storeSet(TOOL_CAT_ORDER_KEY, toolCatOrder); }
    function saveToolCatHidden() { return storeSet(TOOL_CAT_HIDDEN_KEY, toolCatHidden); }
    function toolCatOrderSnapshot() { return { order: toolCatOrder.order.slice() }; }
    function toolCatHiddenSnapshot() { return toolCatHidden.hidden.slice(); }
    function moveToolCat(cat, action) {
        var names = toolCatList().order;
        var cur = names.indexOf(cat);
        if (cur < 0) return Promise.resolve({ ok: false });
        var target;
        if (action === 'top') target = 0;
        else if (action === 'bottom') target = names.length - 1;
        else if (action === 'up') target = cur - 1;
        else if (action === 'down') target = cur + 1;
        else return Promise.resolve({ ok: false });
        if (target < 0 || target >= names.length) return Promise.resolve({ ok: false });
        var next = names.slice();
        next.splice(cur, 1); next.splice(target, 0, cat);
        toolCatOrder = { order: next };
        return saveToolCatOrder().then(function () { renderTools(); return { ok: true }; });
    }
    function setToolCatHidden(cat, hidden) {
        cat = String(cat || '');
        if (!cat) return Promise.resolve({ ok: false });
        var idx = toolCatHidden.hidden.indexOf(cat);
        if (hidden && idx < 0) toolCatHidden.hidden.push(cat);
        if (!hidden && idx >= 0) toolCatHidden.hidden.splice(idx, 1);
        return saveToolCatHidden().then(function () { renderTools(); return { ok: true }; });
    }
    function resetToolCatOrder() {
        toolCatOrder = { order: [] };
        toolCatHidden = { hidden: [] };
        return Promise.all([saveToolCatOrder(), saveToolCatHidden()])
            .then(function () { renderTools(); return { ok: true }; });
    }

    // ---------- 站点排序 / 换分类 ----------
    function moveSiteTo(url, dir) {
        var it = findSite(url);
        if (!it) return Promise.resolve({ ok: false });
        var bucket = sites.filter(function (s) {
            return !s.archived && s.category === it.category && s.subcat === it.subcat;
        }).sort(function (a, b) { return (a.seq || 0) - (b.seq || 0); });
        var i = -1; bucket.forEach(function (s, k) { if (s.url === url) i = k; });
        if (i < 0) return Promise.resolve({ ok: false });
        if (dir === 'top') {
            var min = bucket.reduce(function (m, s) { return Math.min(m, s.seq || 0); }, it.seq || 0);
            it.seq = min - 10;
        } else if (dir === 'bottom') {
            var max = bucket.reduce(function (mx, s) { return Math.max(mx, s.seq || 0); }, it.seq || 0);
            it.seq = max + 10;
        } else {
            var j = i + (dir === -1 ? -1 : 1);
            if (j < 0 || j >= bucket.length) return Promise.resolve({ ok: false });
            var a = bucket[i], b = bucket[j];
            var tmp = a.seq; a.seq = b.seq; b.seq = tmp;
        }
        return saveSites().then(function (ok) { render(); return { ok: !!ok }; });
    }
    function setSiteCategory(url, category, subcat) {
        var it = findSite(url);
        if (!it) return Promise.resolve({ ok: false, message: T('gl.site_not_local', null, '站点不在本机书签里') });
        var before = copySite(it);
        if (category != null) it.category = String(category).trim().slice(0, 50) || it.category;
        if (subcat != null) it.subcat = String(subcat).trim().slice(0, 80);
        it.updatedAt = Date.now();
        return saveSites().then(function (ok) {
            if (!ok) rollbackSite(it, before);
            render();
            return { ok: !!ok };
        });
    }

    // ---------- 体检回写 ----------
    function recordCheck(url, res) {
        var it = findSite(url);
        if (!it) return Promise.resolve({ ok: false, message: T('gl.site_not_local', null, '站点不在本机书签里') });
        res = res || {};
        it.lastCheck = {
            at: Number(res.at) || Date.now(),
            ok: !!res.ok,
            note: String(res.note || '').trim().slice(0, 120),
            ms: Math.max(0, Number(res.ms) || 0)
        };
        // code 仅在能可靠取得时记录;no-cors 探测拿不到状态码,这里不伪造
        if (typeof res.code === 'number' && res.code > 0) it.lastCheck.code = res.code;
        if (it.archived) it.archivedAt = it.archivedAt || Date.now();
        it.updatedAt = Date.now();
        return saveSites().then(function (ok) { if (!ok) it.lastCheck = null; render(); return { ok: !!ok }; });
    }
    function clearCheck(url) {
        var it = findSite(url);
        if (!it) return Promise.resolve({ ok: false });
        it.lastCheck = null;
        return saveSites().then(function (ok) { render(); return { ok: !!ok }; });
    }

    // ---------- 工具元数据 ----------
    function toolMeta(id) {
        var t = tools.filter(function (x) { return x.id === id; })[0];
        if (!t) return null;
        return {
            id: t.id, name: t.name, category: t.category, description: t.description,
            iconText: t.iconText || '', iconColor: t.iconColor || '', size: t.size,
            addedAt: t.addedAt, updatedAt: t.updatedAt || null
        };
    }
    function updateToolMeta(id, changes) {
        var t = tools.filter(function (x) { return x.id === id; })[0];
        if (!t) return Promise.resolve({ ok: false, message: T('gm.tool_not_found', null, '工具不在本机工具里') });
        changes = changes || {};
        if (changes.name != null) t.name = String(changes.name).trim().slice(0, 100) || t.name;
        if (changes.category != null) t.category = String(changes.category).trim().slice(0, 50) || '我的工具';
        if (changes.description != null) t.description = String(changes.description).trim().slice(0, 200);
        if (changes.iconText != null) t.iconText = String(changes.iconText).trim().slice(0, 2);
        if (changes.iconColor != null) t.iconColor = String(changes.iconColor).trim().slice(0, 40);
        t.updatedAt = Date.now();
        return saveTools().then(function (ok) { render(); return { ok: !!ok }; });
    }

    // ---------- 本机图标缓存:best-effort 本地化,纯浏览器直连,不碰服务端、不回写书签 ----------
    function favCacheSnapshot() {
        var out = {};
        Object.keys(favCache).forEach(function (h) { out[h] = favCache[h]; });
        return out;
    }
    function saveFavCache() { return storeSet(FAV_CACHE_KEY, favCache); }
    function favCacheSize() {
        return Object.keys(favCache).reduce(function (n, h) { return n + String(favCache[h] || '').length; }, 0);
    }
    function favCacheFull() {
        return Object.keys(favCache).length >= FAV_CACHE_MAX_ITEMS || favCacheSize() >= FAV_CACHE_MAX_BYTES;
    }
    function readHostOf(url) { try { return new URL(url).hostname; } catch (e) { return ''; } }
    function fetchFavAsDataURL(src) {
        return new Promise(function (resolve) {
            var settled = false;
            var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
            var timer = setTimeout(function () {
                if (ctrl) { try { ctrl.abort(); } catch (e) {} }
                finish({ ok: false, reason: '超时' });
            }, 6000);
            function finish(r) { if (settled) return; settled = true; clearTimeout(timer); resolve(r); }
            var opts = { mode: 'cors' };
            if (ctrl) opts.signal = ctrl.signal;
            fetch(src, opts).then(function (resp) {
                if (!resp.ok) { finish({ ok: false, reason: 'HTTP ' + resp.status }); return; }
                var ct = resp.headers.get('content-type') || '';
                if (ct && ct.indexOf('image/') !== 0) { finish({ ok: false, reason: '非图片' }); return; }
                return resp.blob().then(function (blob) {
                    if (!blob || !blob.size) { finish({ ok: false, reason: '非图片' }); return; }
                    if (blob.size > FAV_MAX_BYTES) { finish({ ok: false, reason: '超过 100KB', bytes: blob.size }); return; }
                    var reader = new FileReader();
                    reader.onload = function () { finish({ ok: true, dataURL: String(reader.result || ''), bytes: blob.size }); };
                    reader.onerror = function () { finish({ ok: false, reason: '读取失败' }); };
                    reader.readAsDataURL(blob);
                });
            }).catch(function (err) {
                var msg = String((err && err.message) || err || '');
                finish({ ok: false, reason: /CORS|Failed to fetch|NetworkError|Load failed/i.test(msg) ? 'CORS 受限' : ('网络错误:' + msg) });
            });
        });
    }
    // urls: 书签 URL 列表;opts.skipCached 默认 true;返回 [{url, host, ok, reason, bytes}]
    function localizeFavicons(urls, opts) {
        opts = opts || {};
        var skipCached = opts.skipCached !== false;
        var queue = (urls || []).slice();
        var results = [];
        var stopped = false;
        function next() {
            if (stopped) return Promise.resolve();
            if (!queue.length) return Promise.resolve();
            if (favCacheFull()) { stopped = true; return Promise.resolve(); }
            var url = queue.shift();
            var host = readHostOf(url);
            if (!/^https?:\/\//i.test(url)) { results.push({ url: url, host: host, ok: false, reason: '非 http/https', bytes: 0 }); return next(); }
            if (/^data:/i.test(url)) { results.push({ url: url, host: host, ok: false, reason: 'data 链接跳过', bytes: 0 }); return next(); }
            if (!host) { results.push({ url: url, host: host, ok: false, reason: '网址无效', bytes: 0 }); return next(); }
            if (skipCached && favCache[host]) { results.push({ url: url, host: host, ok: true, reason: '已缓存', bytes: 0 }); return next(); }
            var it = findSite(url);
            var src = (it && it.favicon && !/^data:/i.test(it.favicon)) ? it.favicon : ('https://api.xinac.net/icon/?url=' + encodeURIComponent(host));
            return fetchFavAsDataURL(src).then(function (r) {
                if (r.ok) {
                    if (favCacheFull()) { stopped = true; results.push({ url: url, host: host, ok: false, reason: '已达上限,剩余未处理', bytes: r.bytes || 0 }); return; }
                    favCache[host] = r.dataURL;
                    results.push({ url: url, host: host, ok: true, reason: '', bytes: r.bytes || 0 });
                } else {
                    results.push({ url: url, host: host, ok: false, reason: r.reason || '失败', bytes: r.bytes || 0 });
                }
                return next();
            });
        }
        var workers = [];
        for (var w = 0; w < FAV_CONCURRENCY; w++) workers.push(next());
        return Promise.all(workers).then(function () {
            var remaining = queue.length;
            return saveFavCache().then(function () {
                render();
                if (stopped && remaining) {
                    results.push({ url: '', host: '', ok: false, reason: '已达上限,剩余 ' + remaining + ' 条未处理', bytes: 0 });
                }
                return results;
            });
        });
    }
    function clearFavCache() {
        favCache = {};
        return storeRemove(FAV_CACHE_KEY).then(function () { render(); return { ok: true }; });
    }

    window.navGuestLocal = {
        list: listSites,
        tools: listTools,
        categories: categoryNames,
        subs: subsMap,
        tagVocab: tagVocab,
        find: function (url) { var it = findSite(url); return it ? copySite(it) : null; },
        addSites: addLocalSites,
        patch: patchLocalSite,
        remove: removeLocalSite,
        edit: function (url) { var it = findSite(url); if (it) editSite(it); },
        openTool: function (id) { var t = tools.filter(function (x) { return x.id === id; })[0]; if (t) openTool(t); },
        render: render,
        // 整包 / 文件夹备份前把内存里的书签、工具、分类顺序落盘,
        // 否则刚改完还没触发 saveSites 的改动会漏出备份。
        saveNow: function () { return Promise.all([saveSites(), saveTools(), saveOrder()]); },
        toast: toast,
        esc: escHtml,
        splitSub: splitSub,
        onRender: function (fn) { if (typeof fn === 'function') renderHooks.push(fn); },
        // ---- 批量(返回 Promise<{ok, updated, skipped}>;保存失败回滚内存) ----
        patchMany: patchMany,
        bulkSetPinned: bulkSetPinned,
        bulkArchive: bulkArchive,
        bulkMove: bulkMove,
        bulkAddTags: bulkAddTags,
        bulkRemoveTags: bulkRemoveTags,
        bulkDelete: bulkDelete,
        bulkOpen: bulkOpen,
        bulkCopy: bulkCopy,
        // ---- 分组顺序 / 隐藏 ----
        groupOrder: groupOrder,
        setCatHidden: setCatHidden,
        moveCatTo: moveCatTo,
        resetCatOrder: resetCatOrder,
        setCatOrder: setCatOrder,
        // ---- 站点排序 / 换分类 ----
        moveSiteTo: moveSiteTo,
        setSiteCategory: setSiteCategory,
        // ---- 体检回写 ----
        recordCheck: recordCheck,
        clearCheck: clearCheck,
        // ---- 本机图标缓存(纯浏览器直连,不回写书签字段) ----
        favCache: favCacheSnapshot,
        localizeFavicons: localizeFavicons,
        clearFavCache: clearFavCache,
        // ---- 工具元数据 ----
        toolMeta: toolMeta,
        updateToolMeta: updateToolMeta,
        // ---- 工具分组顺序 / 独立隐藏 ----
        toolCatOrder: toolCatOrderSnapshot,
        moveToolCat: moveToolCat,
        toolCatHidden: toolCatHiddenSnapshot,
        setToolCatHidden: setToolCatHidden,
        resetToolCatOrder: resetToolCatOrder,
        // ---- 专用访客 JSON 导入导出 ----
        exportGuestJson: function (opts) { return buildGuestPayload(opts); },
        importGuestJson: importGuestJson,
        // ---- 快照站点本地覆盖(编辑/隐藏只存本机) ----
        snapshotCardData: snapshotCardData,
        snapshotOverride: function (url) { return snapOverrides[url] || null; },
        updateSnapshot: updateSnapshot,
        deleteSnapshot: deleteSnapshot,
        applySnapshotOverrides: applySnapshotOverrides,
        snapshotHiddenCount: snapshotHiddenCount,
        snapshotOverrideCount: snapshotOverrideCount,
        restoreSnapshots: restoreSnapshots
    };

    // #11 访客多选桥:把内联 bulkMode 状态暴露给 nav-guest-batch.js,由它挂到统一 window.navBulk。
    window.navGuestBulk = {
        active: function () { return bulkMode; },
        enter: function () { if (!bulkMode) { bulkMode = true; render(); } },
        exit: function () { if (bulkMode) { bulkMode = false; render(); } },
        count: function () { return selectedUrls().length; },
        render: render
    };

    loadAll().then(function () {
        applySnapshotOverrides();
        render();
        // 本机站点顺序也在这时补一次：初始 apply 早于异步渲染，重排会落空。
        if (window.navGuestSnapshot && window.navGuestSnapshot.applyOrder) {
            window.navGuestSnapshot.applyOrder();
        }
    });
})();
