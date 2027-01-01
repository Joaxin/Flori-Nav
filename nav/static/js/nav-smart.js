/* nav-smart.js — 智能集合 / 规则视图（主人态）。
   顶部筛选 chip 列出服务端规则集合；点击后按集合返回站点过滤主列表，可一键清除恢复全部；
   弹窗内新建 / 编辑 / 删除集合（名称、图标、规则条件行、match all/any），可预览命中数。
   访客态（window.NAV_GUEST_MODE）整块不发请求、入口隐藏。
   对外：window.NavSmart = { activeKeys, clearFilter, refresh }。
   契约（后端工作线对接）：
     GET    /api/nav/smart-collections/            → {status:'ok', collections:[{id,name,icon,rules,order,count?}]}
     POST   /api/nav/smart-collections/            {name,icon?,rules} → {status:'ok', collection:{...}}
     PATCH  /api/nav/smart-collections/<id>/       {name?,icon?,rules?} → {status:'ok', collection:{...}}
     DELETE /api/nav/smart-collections/<id>/       → {status:'ok'}
     GET    /api/nav/smart-collections/<id>/sites/  → {status:'ok', sites:[{id?,url,name}]}
     POST   /api/nav/smart-collections/preview/    {rules} → {status:'ok', sites:[...], total}
   规则结构：{match:'all'|'any', conditions:[{field,op,value}]}；字段/操作符白名单与后端 smart_rules.py 对齐。 */
(function () {
    'use strict';

    var IS_GUEST = !!window.NAV_GUEST_MODE;

    var FIELD_OPTIONS = [
        ['name', 'form.name', '名称'], ['url', 'form.url', '网址'], ['category', 'menu.categories', '分类'],
        ['subcat', 'fai.label-sub', '小分类'], ['description', 'smart.field-description', '描述'],
        ['tag', 'form.tags', '标签'], ['clicks', 'smart.field-clicks', '点击次数'],
        ['check_failed', 'menu.unreachable', '打不开'], ['archived', 'menu.dormant', '休眠'],
        ['created_days', 'smart.field-age', '创建天数']
    ];
    var OP_OPTIONS = [
        ['eq', 'smart.op-eq', '等于'], ['ne', 'smart.op-ne', '不等于'], ['contains', 'smart.op-contains', '包含'],
        ['not_contains', 'smart.op-not-contains', '不包含'], ['in', 'smart.op-in', '属于'],
        ['gte', 'smart.op-gte', '≥'], ['lte', 'smart.op-lte', '≤'], ['exists', 'smart.op-exists', '存在']
    ];
    var EXISTS_OPS = { exists: 1 };

    var baseUrl = '/api/nav/smart-collections/';
    var previewUrl = '/api/nav/smart-collections/preview/';
    var collections = [];
    var active = null;   // {id, name, keys:Set}
    var editingId = null;
    var $bar = null, $chips = null, $filterBar = null, $modal = null;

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

    function readIslands() {
        try {
            var el = document.getElementById('navSmartUrls');
            if (el) {
                var cfg = JSON.parse(el.textContent || '{}') || {};
                if (typeof cfg.collections === 'string' && cfg.collections) baseUrl = cfg.collections;
                if (typeof cfg.preview === 'string' && cfg.preview) previewUrl = cfg.preview;
            }
        } catch (e) { /* 配置岛损坏不阻断本机 */ }
    }
    function detailUrl(id) { return baseUrl.replace(/\/+$/, '') + '/' + encodeURIComponent(id) + '/'; }
    function sitesUrl(id) { return detailUrl(id) + 'sites/'; }

    function csrfToken() {
        try {
            var row = document.cookie.split('; ').find(function (r) { return r.indexOf('csrftoken=') === 0; });
            if (row) return row.split('=')[1];
        } catch (e) { /* 无令牌 cookie */ }
        var inp = document.querySelector('input[name=csrfmiddlewaretoken]');
        return inp ? inp.value : '';
    }

    function api(method, url, body) {
        var opts = { method: method, headers: { 'Accept': 'application/json' }, credentials: 'same-origin' };
        if (body !== undefined) {
            opts.headers['Content-Type'] = 'application/json';
            opts.body = JSON.stringify(body);
            var token = csrfToken();
            if (token) opts.headers['X-CSRFToken'] = token;
        }
        return fetch(url, opts).then(function (resp) {
            return resp.json().catch(function () { return {}; }).then(function (data) {
                if (!resp.ok || (data && data.status && data.status !== 'ok')) {
                    throw new Error(data && data.message || ('smart-http-' + resp.status));
                }
                return data;
            });
        });
    }

    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
        });
    }

    // ---------- 主列表过滤 ----------
    function itemKey(el) {
        var id = el.getAttribute('data-id');
        var url = el.getAttribute('data-url') || '';
        return { id: id ? String(id) : '', url: url };
    }
    function setItemVisible(el, show) {
        var want = show ? '' : 'none';
        if (el.style.display !== want) el.style.display = want;
    }
    function applyVisibility() {
        var keys = active ? active.keys : null;
        document.querySelectorAll('.nav-hub [data-site-item]').forEach(function (el) {
            var k = itemKey(el);
            var hit = !keys || keys.has(k.url) || (k.id && keys.has(k.id));
            setItemVisible(el, hit);
        });
        // 收起没有可见站点的分类 / 二级分组（与搜索过滤同一套容器）
        document.querySelectorAll('.nav-hub .nav-cat, .nav-hub .nav-sub2, .nav-hub .nav-sub').forEach(function (grp) {
            var has = grp.querySelector('[data-site-item]:not([style*="none"])');
            setItemVisible(grp, !!has);
        });
        if ($filterBar) {
            $filterBar.classList.toggle('d-none', !active);
            if (active) {
                var crumb = $filterBar.querySelector('.nav-smart-filter-crumb');
                if (crumb) crumb.textContent = T('smart.filter-crumb', { name: active.name, n: active.keys.size }, '智能集合：{name}（{n}）');
            }
        }
    }

    function clearFilter() {
        active = null;
        document.querySelectorAll('.nav-smart-chip').forEach(function (c) { c.classList.remove('on'); });
        applyVisibility();
        if (window.navApplyFilter) window.navApplyFilter();
    }

    function applyActiveFromData(coll, data) {
        var keys = new Set();
        (data.sites || []).forEach(function (it) {
            if (it && it.url) keys.add(String(it.url));
            if (it && it.id != null) keys.add(String(it.id));
        });
        active = { id: String(coll.id), name: coll.name, keys: keys };
        document.querySelectorAll('.nav-smart-chip').forEach(function (c) {
            c.classList.toggle('on', String(c.getAttribute('data-id')) === String(coll.id));
        });
        applyVisibility();
        // 与当前搜索 / 标签条件重新 AND；懒加载重绘由 nav-lazy 再调 navApplyFilter 兜底
        if (window.navApplyFilter) window.navApplyFilter();
    }

    function openCollection(coll) {
        api('GET', sitesUrl(coll.id)).then(function (data) {
            applyActiveFromData(coll, data);
        }).catch(function () { /* 拉取失败静默：保持当前列表 */ });
    }

    // ---------- chip 渲染 ----------
    function renderChips() {
        if (!$chips) return;
        $chips.textContent = '';
        var frag = document.createDocumentFragment();
        collections.forEach(function (c) {
            var b = document.createElement('button');
            b.type = 'button';
            b.className = 'nav-smart-chip' + (active && String(active.id) === String(c.id) ? ' on' : '');
            b.setAttribute('data-id', String(c.id));
            var icon = c.icon ? esc(c.icon) + ' ' : '';
            var hitCount = (c.match_count != null) ? c.match_count : c.count;
            var count = (hitCount != null) ? T('smart.count-paren', { n: esc(hitCount) }, '（{n}）') : '';
            b.innerHTML = '<span class="nav-smart-chip__icon">' + icon + '</span><span class="nav-smart-chip__name">' + esc(c.name) + '</span><span class="nav-smart-chip__n">' + count + '</span>';
            b.addEventListener('click', function () {
                if (active && String(active.id) === String(c.id)) { clearFilter(); return; }
                openCollection(c);
            });
            frag.appendChild(b);
        });
        $chips.appendChild(frag);
    }

    function refresh() {
        if (IS_GUEST) return Promise.resolve();
        return api('GET', baseUrl).then(function (data) {
            collections = Array.isArray(data.collections) ? data.collections : [];
            renderChips();
            if ($bar) $bar.classList.toggle('d-none', collections.length === 0);
        }).catch(function () { /* 集合列表拉取失败：入口保持空，不报错 */ });
    }

    // ---------- 新建 / 编辑弹窗 ----------
    function fieldLabel(val) {
        for (var i = 0; i < FIELD_OPTIONS.length; i++) if (FIELD_OPTIONS[i][0] === val) return T(FIELD_OPTIONS[i][1], null, FIELD_OPTIONS[i][2]);
        return val;
    }
    function opLabel(val) {
        for (var i = 0; i < OP_OPTIONS.length; i++) if (OP_OPTIONS[i][0] === val) return T(OP_OPTIONS[i][1], null, OP_OPTIONS[i][2]);
        return val;
    }

    function condRow(cond) {
        cond = cond || {};
        var row = document.createElement('div');
        row.className = 'sm-cond-row';
        var field = document.createElement('select');
        field.className = 'form-select form-select-sm sm-cond-field';
        FIELD_OPTIONS.forEach(function (f) {
            var o = document.createElement('option');
            o.value = f[0]; o.textContent = T(f[1], null, f[2]);
            if (f[0] === cond.field) o.selected = true;
            field.appendChild(o);
        });
        var op = document.createElement('select');
        op.className = 'form-select form-select-sm sm-cond-op';
        OP_OPTIONS.forEach(function (o2) {
            var o = document.createElement('option');
            o.value = o2[0]; o.textContent = T(o2[1], null, o2[2]);
            if (o2[0] === cond.op) o.selected = true;
            op.appendChild(o);
        });
        var val = document.createElement('input');
        val.className = 'form-control form-control-sm sm-cond-value';
        val.placeholder = T('smart.cond-value', null, '值');
        val.value = cond.value == null ? '' : String(cond.value);
        var del = document.createElement('button');
        del.type = 'button'; del.className = 'btn btn-sm btn-outline-danger sm-cond-del';
        del.setAttribute('aria-label', T('smart.cond-del', null, '删除条件'));
        del.innerHTML = '<i class="fas fa-xmark"></i>';
        del.addEventListener('click', function () { row.remove(); syncPreview(); });
        op.addEventListener('change', function () {
            val.disabled = !!EXISTS_OPS[op.value];
            syncPreview();
        });
        field.addEventListener('change', syncPreview);
        val.addEventListener('input', syncPreview);
        row.appendChild(field); row.appendChild(op); row.appendChild(val); row.appendChild(del);
        if (EXISTS_OPS[cond.op]) val.disabled = true;
        return row;
    }

    function readRules() {
        var match = document.getElementById('smMatch');
        var conditions = [];
        document.querySelectorAll('#smConditions .sm-cond-row').forEach(function (row) {
            var f = row.querySelector('.sm-cond-field').value;
            var o = row.querySelector('.sm-cond-op').value;
            var v = row.querySelector('.sm-cond-value').value.trim();
            conditions.push({ field: f, op: o, value: v });
        });
        return { match: match && match.value === 'any' ? 'any' : 'all', conditions: conditions };
    }

    function syncPreview() {
        if (IS_GUEST) return;
        var rules = readRules();
        var box = document.getElementById('smPreviewCount');
        if (!rules.conditions.length) { if (box) box.textContent = ''; return; }
        api('POST', previewUrl, { rules: rules }).then(function (data) {
            if (box) box.textContent = T('smart.preview-hit', { n: data.total != null ? data.total : (data.sites || []).length }, '命中 {n}');
        }).catch(function () { if (box) box.textContent = ''; });
    }

    function openModal(coll) {
        if (!modalEl()) return;
        editingId = coll ? coll.id : null;
        document.getElementById('smName').value = coll ? coll.name : '';
        document.getElementById('smIcon').value = coll ? (coll.icon || '') : '';
        var match = document.getElementById('smMatch');
        var rules = (coll && coll.rules) || { match: 'all', conditions: [] };
        match.value = rules.match === 'any' ? 'any' : 'all';
        var box = document.getElementById('smConditions');
        box.innerHTML = '';
        (rules.conditions || []).forEach(function (c) { box.appendChild(condRow(c)); });
        document.getElementById('smError').textContent = '';
        document.getElementById('smPreviewCount').textContent = '';
        var delBtn = document.getElementById('smDeleteBtn');
        if (delBtn) delBtn.classList.toggle('d-none', !coll);
        var title = document.getElementById('smModalTitle');
        if (title) title.textContent = coll ? T('smart.edit-title', null, '编辑智能集合') : T('smart.new-title', null, '新建智能集合');
        bootstrap.Modal.getOrCreateInstance(modalEl()).show();
    }

    function modalEl() { return document.getElementById('navSmartModal'); }

    function saveCollection() {
        var name = document.getElementById('smName').value.trim();
        var icon = document.getElementById('smIcon').value.trim();
        var rules = readRules();
        var err = document.getElementById('smError');
        if (!name) { err.textContent = T('smart.name-required', null, '请填写集合名称'); return; }
        if (!rules.conditions.length) { err.textContent = T('smart.rule-required', null, '至少添加一条规则条件'); return; }
        var payload = { name: name, icon: icon, rules: rules };
        var savedId = editingId;
        var req = savedId ? api('PATCH', detailUrl(savedId), payload) : api('POST', baseUrl, payload);
        req.then(function (data) {
            bootstrap.Modal.getOrCreateInstance(modalEl()).hide();
            var saved = data && data.collection;
            // 先刷新集合列表（其它集合 chip 数量一并更新）；若当前激活的正是被编辑集合，
            // 再按新规则重新拉取命中站点，更新 activeKeys / 提示条 / chip 计数，无需再次点击。
            refresh().then(function () {
                if (!active || !savedId || String(active.id) !== String(savedId) || !saved) return;
                api('GET', sitesUrl(savedId)).then(function (sitesData) {
                    applyActiveFromData({ id: savedId, name: saved.name }, sitesData);
                }).catch(function () { /* 重拉失败：保留旧过滤态 */ });
            });
        }).catch(function (e) { err.textContent = String(e && e.message || T('smart.save-failed', null, '保存失败，稍后再试')); });
    }

    function deleteCollection() {
        if (!editingId) return;
        var delId = editingId;
        api('DELETE', detailUrl(delId)).then(function () {
            bootstrap.Modal.getOrCreateInstance(modalEl()).hide();
            // 删除的正是当前激活集合：先清除过滤态恢复全部站点，再刷新 chip 列表
            if (active && String(active.id) === String(delId)) clearFilter();
            refresh();
        }).catch(function (e) {
            var err = document.getElementById('smError');
            if (err) err.textContent = String(e && e.message || T('smart.delete-failed', null, '删除失败，稍后再试'));
        });
    }

    function bind() {
        var newBtn = document.getElementById('navSmartNewBtn');
        if (newBtn) newBtn.addEventListener('click', function () { openModal(null); });
        var saveBtn = document.getElementById('smSaveBtn');
        if (saveBtn) saveBtn.addEventListener('click', saveCollection);
        var delBtn = document.getElementById('smDeleteBtn');
        if (delBtn) delBtn.addEventListener('click', deleteCollection);
        var addBtn = document.getElementById('smAddCond');
        if (addBtn) addBtn.addEventListener('click', function () {
            var box = document.getElementById('smConditions');
            if (box) box.appendChild(condRow(null));
        });
        var matchSel = document.getElementById('smMatch');
        if (matchSel) matchSel.addEventListener('change', syncPreview);
        var clearBtn = document.getElementById('navSmartClearBtn');
        if (clearBtn) clearBtn.addEventListener('click', clearFilter);
    }

    function init() {
        readIslands();
        $bar = document.getElementById('navSmartBar');
        $chips = document.getElementById('navSmartChips');
        $filterBar = document.getElementById('navSmartFilterBar');
        if (IS_GUEST) {
            // 访客态：入口整段隐藏，不发任何请求
            if ($bar) $bar.classList.add('d-none');
            return;
        }
        bind();
        refresh();
    }

    window.NavSmart = {
        activeKeys: function () { return active ? active.keys : null; },
        clearFilter: clearFilter,
        refresh: refresh
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init, { once: true });
    } else {
        init();
    }
})();
