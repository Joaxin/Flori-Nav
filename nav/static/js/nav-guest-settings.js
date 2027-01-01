/* 访客「全部设置 → 维护」：本机分类排序只写 localStorage。 */
// 访客「全部设置 → 维护」：分类排序不再借用主人接口，直接把同一张
// #catOrderList 填成本机分类；保存/恢复只写 localStorage，不动服务端。
(function () {
    if (!window.NAV_GUEST_MODE || !window.navGuestLocal) return;
    var settings = document.getElementById('navSettingsMenu');
    var list = document.getElementById('catOrderList');
    if (!list) return;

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

    function snapshotCatNames() {
        var names = [];
        document.querySelectorAll('#navGroups > .nav-cat[data-category]').forEach(function (el) {
            var c = el.getAttribute('data-collapse-id') || '';
            if (c && names.indexOf(c) < 0) names.push(c);
        });
        return names;
    }
    var serverCatOrder = snapshotCatNames();

    function applySnapshotCatOrder() {
        var root = document.getElementById('navGroups');
        if (!root) return;
        var cats = Array.prototype.slice.call(root.querySelectorAll(':scope > .nav-cat[data-category]'));
        if (!cats.length) return;
        var go = window.navGuestLocal.groupOrder();
        var order = go.order || [], hidden = go.hidden || [];
        cats.forEach(function (el) {
            var c = el.getAttribute('data-collapse-id') || '';
            el.classList.toggle('d-none', hidden.indexOf(c) >= 0);
        });
        // order 为空 = 恢复默认,按页面原始顺序排;自定义项排在前面,其余按原始顺序
        cats.sort(function (a, b) {
            function pos(el) {
                var c = el.getAttribute('data-collapse-id') || '';
                var i = order.indexOf(c);
                if (i >= 0) return i;
                var base = serverCatOrder.indexOf(c);
                return order.length + (base < 0 ? 9999 : base);
            }
            return pos(a) - pos(b);
        });
        cats.forEach(function (el) { root.appendChild(el); });
    }

    function buildGuestCatSort() {
        var sites = window.navGuestLocal.list();
        var counts = {}, names = [];
        sites.forEach(function (s) {
            if (s.archived) return;
            var c = s.category || '未分类';
            if (!counts[c]) { counts[c] = 0; names.push(c); }
            counts[c] += 1;
        });
        // 快照分类只读,但访客仍能调它们的展示顺序/显隐(只存本机)
        snapshotCatNames().forEach(function (c) { if (names.indexOf(c) < 0) names.push(c); });
        var go = window.navGuestLocal.groupOrder();
        var order = (go.order || []).filter(function (n) { return names.indexOf(n) >= 0; })
            .concat(names.filter(function (n) { return (go.order || []).indexOf(n) < 0; }));
        var hidden = go.hidden || [];
        list.textContent = '';
        if (!order.length) {
            var empty = document.createElement('li');
            empty.className = 'small text-muted py-1';
            empty.textContent = T('gst.empty', null, '本机还没有书签分类');
            list.appendChild(empty);
            return;
        }
        function mkBtn(cls, title, icon) {
            var b = document.createElement('button');
            b.type = 'button';
            b.className = 'btn btn-sm btn-outline-secondary py-0 px-1 ' + cls;
            b.title = title;
            var i = document.createElement('i');
            i.className = 'fas ' + icon;
            b.appendChild(i);
            return b;
        }
        order.forEach(function (c) {
            var isHidden = hidden.indexOf(c) >= 0;
            var li = document.createElement('li');
            li.className = 'd-flex align-items-center justify-content-between gap-2 py-1' + (isHidden ? ' cat-hidden' : '');
            li.setAttribute('data-cat', c);
            var name = document.createElement('span');
            name.className = 'small text-truncate';
            name.textContent = window.navGuestCatLabel ? window.navGuestCatLabel(c) : c;
            // #13 访客本机排序复用主人端同款手柄(.cat-order-handle)与 HTML5 拖拽交互;
            // 拖拽/落库走 initCatOrderDrag 委托与本机 groupOrder 存储,不新增键。
            var left = document.createElement('span');
            left.className = 'd-flex align-items-center gap-1 min-w-0';
            var grip = document.createElement('span');
            grip.className = 'cat-order-handle';
            grip.setAttribute('aria-hidden', 'true');
            grip.title = T('order.drag-sort', null, '拖拽排序');
            var gripIcon = document.createElement('i');
            gripIcon.className = 'fas fa-grip-vertical';
            grip.appendChild(gripIcon);
            left.appendChild(grip);
            left.appendChild(name);
            var ops = document.createElement('span');
            ops.className = 'd-flex gap-1 flex-shrink-0';
            ops.appendChild(mkBtn('cat-toggle', T('gst.toggle', null, '显示/隐藏'), isHidden ? 'fa-eye-slash' : 'fa-eye'));
            ops.appendChild(mkBtn('cat-rename', T('menu.rename-category', null, '重命名分类'), 'fa-pen'));
            li.appendChild(left);
            li.appendChild(ops);
            list.appendChild(li);
        });
        var save = document.getElementById('catOrderSave');
        if (save) save.disabled = true;
    }

    document.addEventListener('click', function (ev) {
        var btn = ev.target.closest ? ev.target.closest('#catOrderSave, #catOrderReset') : null;
        if (!btn) return;
        ev.preventDefault();
        ev.stopImmediatePropagation();
        var save = document.getElementById('catOrderSave');
        if (btn.id === 'catOrderSave') {
            var order = [], hidden = [];
            list.querySelectorAll('li[data-cat]').forEach(function (li) {
                order.push(li.getAttribute('data-cat'));
                if (li.classList.contains('cat-hidden')) hidden.push(li.getAttribute('data-cat'));
            });
            if (save) { save.disabled = true; save.textContent = T('tidy.saving', null, '保存中…'); }
            window.navGuestLocal.setCatOrder(order, hidden).then(function (ok) {
                if (save) { save.disabled = true; save.textContent = T('card.save-order', null, '保存排序'); }
                window.navGuestLocal.toast(ok ? T('tidy.order-saved', null, '本机排序已保存') : T('gst.save_failed', null, '本机排序保存失败'));
                buildGuestCatSort();
            });
            return;
        }
        window.navGuestLocal.resetCatOrder().then(function () {
            window.navGuestLocal.toast(T('fai.sort-default', null, '已恢复本机默认排序'));
            buildGuestCatSort();
        });
    }, true);

    if (settings) settings.addEventListener('shown.bs.offcanvas', buildGuestCatSort);
    window.navGuestLocal.onRender(function () { applySnapshotCatOrder(); buildGuestCatSort(); });
    setTimeout(function () { applySnapshotCatOrder(); buildGuestCatSort(); }, 0);
})();
