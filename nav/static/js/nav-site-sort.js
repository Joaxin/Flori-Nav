/* nav-site-sort.js — 阶段二：分类就地组内排序（2026-12-04）
 * ----------------------------------------------------------------------------
 * 入口在分类标题「···」菜单：排序本分类站点。进入后只把当前分类切成可拖拽态，
 * 不打开设置抽屉，也不把整页卡片变成拖拽区。
 *
 * 三条边界：
 *   1. 只在当前分类里生效，退出后立即恢复原样；
 *   2. 只在“一个显示分组”内换位（大类直属 / 二级 / 三级各自一行），
 *      不跨 subcat 搬卡片——显示层先按 subcat 分组，跨组拖了刷新也会还原；
 *   3. 松手自动保存，提交 {category, subcat, order}；后端按同一组校验，
 *      500 条上限沿用 NAV_SITE_ORDER_MAX，超限分组直接拒绝进入。
 *
 * 懒加载分类会先走 window.navLazy.loadCategory 把整组卡片拉下来，再切排序态。
 */
(function () {
    'use strict';

    var ORDER_MAX = 500;   // 与后端 nav/views_nav_base.py 的 NAV_SITE_ORDER_MAX 对齐

    jQuery(function ($) {
        var hub = document.querySelector('.nav-hub');
        if (!hub) return;
        var cfgEl = document.getElementById('navStarsUrls');
        var orderUrl = '';
        try {
            var cfg = cfgEl ? JSON.parse(cfgEl.textContent || '{}') : {};
            orderUrl = String(cfg.siteOrder || '');
        } catch (e) { orderUrl = ''; }
        if (!orderUrl) return;

        var state = {
            cat: '',
            catEl: null,
            bar: null,
            groups: [],
            dragged: null,
            dragGroup: null,
            dragSnapshot: [],
            dragSubcat: '',
            pending: [],
            timer: 0,
            loading: '',
            loadToken: 0,
            clickHandler: null,
            keyHandler: null
        };

        function toast(msg) {
            if (typeof window.navToast === 'function') window.navToast(msg);
        }

        function csrf() {
            if (typeof window.navCsrf === 'function') return window.navCsrf();
            var row = document.cookie.split('; ').find(function (item) {
                return item.indexOf('csrftoken=') === 0;
            });
            return row ? row.split('=')[1] : '';
        }

        function catByName(name) {
            var cats = document.querySelectorAll('.nav-cat[data-collapse-id]');
            for (var i = 0; i < cats.length; i++) {
                if (String(cats[i].getAttribute('data-collapse-id') || '') === String(name)) {
                    return cats[i];
                }
            }
            return null;
        }

        function cardFrom(target) {
            if (!target || !target.closest) return null;
            return target.closest('[data-site-item][data-id]');
        }

        function groupRow(card) {
            return card.closest('.row.g-2') || card.closest('.row') || card.parentElement;
        }

        /* 一个显示分组对应哪段 subcat：大类直属为空，二级/三级取 data-collapse-id
           的 category 之后部分。三级块优先取最近的 .nav-sub2。 */
        function subcatOf(card) {
            var holder = card.closest('.nav-sub2, .nav-sub');
            if (!holder) return '';
            var key = String(holder.getAttribute('data-collapse-id') || '');
            var parts = key.split('/');
            return parts.length > 1 ? parts.slice(1).join('/') : '';
        }

        function groupsIn(catEl) {
            var cards = catEl.querySelectorAll('[data-site-item][data-id]');
            var seen = [];
            var groups = [];
            Array.prototype.forEach.call(cards, function (card) {
                if (!catEl.contains(card)) return;
                var row = groupRow(card);
                if (!row || !catEl.contains(row)) return;
                var group = null;
                for (var i = 0; i < seen.length; i++) {
                    if (seen[i].row === row) { group = seen[i]; break; }
                }
                if (!group) {
                    group = { row: row, subcat: subcatOf(card), cards: [] };
                    seen.push(group);
                    groups.push(group);
                }
                group.cards.push(card);
            });
            return groups;
        }

        function idsOfRow(row) {
            var cards = row.querySelectorAll('[data-site-item][data-id]');
            var ids = [];
            Array.prototype.forEach.call(cards, function (card) {
                var id = parseInt(card.getAttribute('data-id'), 10);
                if (id) ids.push(id);
            });
            return ids;
        }

        function sameIds(a, b) {
            if (!a || !b || a.length !== b.length) return false;
            for (var i = 0; i < a.length; i++) {
                if (a[i] !== b[i]) return false;
            }
            return true;
        }

        function clearDropHints() {
            if (!state.catEl) return;
            var hinted = state.catEl.querySelectorAll('.site-sort-drop-before, .site-sort-drop-after');
            Array.prototype.forEach.call(hinted, function (card) {
                card.classList.remove('site-sort-drop-before', 'site-sort-drop-after');
            });
        }

        function setStatus(text) {
            if (!state.bar) return;
            var el = state.bar.querySelector('.nav-site-sort-status');
            if (el) el.textContent = text || '';
        }

        function decorateCard(card) {
            var box = card.querySelector('.site-card-box');
            if (!box) return;
            if (!box.hasAttribute('data-nav-sort-prev-drag')) {
                var prev = box.getAttribute('draggable');
                box.setAttribute('data-nav-sort-prev-drag', prev === null ? '__none__' : prev);
            }
            box.setAttribute('draggable', 'true');
            if (!box.querySelector('.site-sort-grip')) {
                var grip = document.createElement('span');
                grip.className = 'site-sort-grip';
                grip.setAttribute('aria-hidden', 'true');
                grip.setAttribute('title', '拖拽排序');
                var icon = document.createElement('i');
                icon.className = 'fas fa-grip-vertical';
                grip.appendChild(icon);
                box.appendChild(grip);
            }
        }

        function undecorateCard(card) {
            var box = card.querySelector('.site-card-box');
            if (!box) return;
            var prev = box.getAttribute('data-nav-sort-prev-drag');
            if (prev === '__none__') box.removeAttribute('draggable');
            else if (prev !== null) box.setAttribute('draggable', prev);
            else box.setAttribute('draggable', 'false');
            box.removeAttribute('data-nav-sort-prev-drag');
            box.classList.remove('site-sort-dragging', 'site-sort-drop-before', 'site-sort-drop-after');
            var grip = box.querySelector('.site-sort-grip');
            if (grip) grip.remove();
            card.classList.remove('site-sort-dragging', 'site-sort-drop-before', 'site-sort-drop-after');
        }

        function buildBar(catName, groups) {
            var bar = document.createElement('div');
            bar.className = 'nav-site-sortbar';
            bar.setAttribute('role', 'region');
            bar.setAttribute('aria-label', '分类站点排序');

            var label = document.createElement('span');
            label.className = 'nav-site-sortbar-label';
            var icon = document.createElement('i');
            icon.className = 'fas fa-grip-vertical';
            icon.setAttribute('aria-hidden', 'true');
            label.appendChild(icon);
            label.appendChild(document.createTextNode('正在排序「' + catName + '」'));
            bar.appendChild(label);

            var hint = document.createElement('span');
            hint.className = 'nav-site-sortbar-hint';
            hint.textContent = '拖拽卡片，松手自动保存；只在所在分组内生效' +
                (groups.length > 1 ? '（本分类 ' + groups.length + ' 个分组）' : '');
            bar.appendChild(hint);

            var status = document.createElement('span');
            status.className = 'nav-site-sort-status';
            status.setAttribute('aria-live', 'polite');
            bar.appendChild(status);

            var done = document.createElement('button');
            done.type = 'button';
            done.className = 'btn btn-sm btn-primary nav-site-sort-done';
            done.textContent = '完成';
            done.addEventListener('click', function () { exit(); });
            bar.appendChild(done);
            return bar;
        }

        function enter(catName, catEl, groups) {
            if (state.catEl) exit(true);
            state.cat = catName;
            state.catEl = catEl;
            state.groups = groups;
            catEl.classList.add('site-sort-on');
            $(hub).addClass('site-sort-active');

            var title = catEl.querySelector('.nav-cat-title');
            var bar = buildBar(catName, groups);
            if (title && title.parentNode) title.parentNode.insertBefore(bar, title.nextSibling);
            else catEl.insertBefore(bar, catEl.firstChild);
            state.bar = bar;

            groups.forEach(function (group) {
                group.cards.forEach(decorateCard);
            });

            // 排序态里点卡片不再打开链接/编辑/删除，避免拖拽被误触成跳转。
            state.clickHandler = function (e) {
                if (!state.catEl || !state.catEl.contains(e.target)) return;
                var hit = e.target.closest('a.site-card, .site-star, .site-edit, .site-del');
                if (!hit) return;
                e.preventDefault();
                e.stopPropagation();
            };
            catEl.addEventListener('click', state.clickHandler, true);

            state.keyHandler = function (e) {
                if (e.key !== 'Escape' || !state.catEl) return;
                var tag = (document.activeElement && document.activeElement.tagName) || '';
                if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
                e.preventDefault();
                exit();
            };
            document.addEventListener('keydown', state.keyHandler, true);

            var done = bar.querySelector('.nav-site-sort-done');
            if (done) {
                try { done.focus({ preventScroll: true }); } catch (e) { /* 焦点只是锦上添花 */ }
            }
            toast('已进入排序：拖拽卡片，松手自动保存');
        }

        function exit(flush) {
            if (!state.catEl) return;
            clearTimeout(state.timer);
            state.timer = 0;
            var pending = state.pending;
            state.pending = [];
            if (pending.length && flush !== false) {
                pending.forEach(function (item) {
                    saveGroup(item.cat, item.row, item.snapshot, item.subcat);
                });
            }

            var catEl = state.catEl;
            catEl.classList.remove('site-sort-on');
            $(hub).removeClass('site-sort-active');
            clearDropHints();
            if (state.bar && state.bar.parentNode) state.bar.parentNode.removeChild(state.bar);
            state.bar = null;
            state.groups.forEach(function (group) {
                group.cards.forEach(undecorateCard);
            });
            if (state.clickHandler) catEl.removeEventListener('click', state.clickHandler, true);
            if (state.keyHandler) document.removeEventListener('keydown', state.keyHandler, true);
            state.clickHandler = null;
            state.keyHandler = null;
            state.cat = '';
            state.catEl = null;
            state.groups = [];
            state.dragged = null;
            state.dragGroup = null;
            state.dragSnapshot = [];
            state.dragSubcat = '';
            state.loading = '';
            state.loadToken += 1;
        }

        function restoreRow(row, snapshot) {
            if (!row || !snapshot) return;
            var byId = {};
            var cards = row.querySelectorAll('[data-site-item][data-id]');
            Array.prototype.forEach.call(cards, function (card) {
                byId[String(card.getAttribute('data-id') || '')] = card;
            });
            snapshot.forEach(function (id) {
                var card = byId[String(id)];
                if (card) row.appendChild(card);
            });
            clearDropHints();
        }

        function saveGroup(cat, row, snapshot, subcat) {
            if (!cat || !row) return;
            var ids = idsOfRow(row);
            if (!ids.length) return;
            if (ids.length > ORDER_MAX) {
                restoreRow(row, snapshot);
                toast('本组超过 ' + ORDER_MAX + ' 个站点，拖拽排序不可用；请用卡片菜单逐条移动');
                return;
            }
            setStatus('保存中…');
            $.ajax({
                url: orderUrl,
                type: 'POST',
                contentType: 'application/json',
                data: JSON.stringify({ category: cat, subcat: subcat, order: ids }),
                beforeSend: function (xhr) { xhr.setRequestHeader('X-CSRFToken', csrf()); },
                success: function (res) {
                    if (res && res.status === 'success') {
                        setStatus('已保存');
                        toast('排序已保存');
                    } else {
                        restoreRow(row, snapshot);
                        setStatus('');
                        toast((res && res.message) || '排序保存失败，已恢复原顺序');
                    }
                },
                error: function (xhr) {
                    restoreRow(row, snapshot);
                    setStatus('');
                    var msg = xhr.responseJSON && xhr.responseJSON.message;
                    toast(msg || '排序保存失败，已恢复原顺序');
                }
            });
        }

        function queueSave(cat, row, snapshot, subcat) {
            clearTimeout(state.timer);
            state.pending = state.pending.filter(function (item) {
                return item.row !== row;
            });
            state.pending.push({ cat: cat, row: row, snapshot: snapshot, subcat: subcat });
            setStatus('保存中…');
            state.timer = setTimeout(function () {
                var pending = state.pending;
                state.pending = [];
                state.timer = 0;
                pending.forEach(function (item) {
                    saveGroup(item.cat, item.row, item.snapshot, item.subcat);
                });
            }, 350);
        }

        function onDragStart(e) {
            if (!state.catEl) return;
            var card = cardFrom(e.target);
            if (!card || !state.catEl.contains(card)) return;
            var group = groupRow(card);
            if (!group || !state.catEl.contains(group)) return;
            state.dragged = card;
            state.dragGroup = group;
            state.dragSnapshot = idsOfRow(group);
            state.dragSubcat = subcatOf(card);
            card.classList.add('site-sort-dragging');
            var box = card.querySelector('.site-card-box');
            if (box) box.classList.add('site-sort-dragging');
            e.stopPropagation();   // 不被 stars-filter 的旧全页拖拽接管
            try {
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('text/plain', String(card.getAttribute('data-id') || ''));
            } catch (err) { /* 拖拽本身不依赖 dataTransfer */ }
        }

        function onDragOver(e) {
            if (!state.dragged) return;
            var card = cardFrom(e.target);
            if (!card || !state.catEl || !state.catEl.contains(card)) return;
            var group = groupRow(card);
            if (!group || group !== state.dragGroup) return;
            e.preventDefault();
            if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
            if (card === state.dragged) return;
            clearDropHints();
            var rect = card.getBoundingClientRect();
            var after = (e.clientX - rect.left) > rect.width / 2;
            card.classList.add(after ? 'site-sort-drop-after' : 'site-sort-drop-before');
            if (after) card.parentNode.insertBefore(state.dragged, card.nextSibling);
            else card.parentNode.insertBefore(state.dragged, card);
        }

        function onDrop(e) {
            if (!state.dragged) return;
            var card = cardFrom(e.target);
            if (!card || !state.catEl || !state.catEl.contains(card)) return;
            if (groupRow(card) !== state.dragGroup) return;
            e.preventDefault();
        }

        function onDragEnd() {
            var card = state.dragged;
            var group = state.dragGroup;
            var snapshot = state.dragSnapshot;
            var subcat = state.dragSubcat;
            var cat = state.cat;
            clearDropHints();
            if (card) {
                card.classList.remove('site-sort-dragging');
                var box = card.querySelector('.site-card-box');
                if (box) box.classList.remove('site-sort-dragging');
            }
            state.dragged = null;
            state.dragGroup = null;
            state.dragSnapshot = [];
            state.dragSubcat = '';
            if (!cat || !group) return;
            var ids = idsOfRow(group);
            if (sameIds(ids, snapshot)) return;
            queueSave(cat, group, snapshot, subcat);
        }

        function begin(catName) {
            if (window.NAV_GUEST_MODE) {
                toast('访客模式不能修改主人排序');
                return;
            }
            var name = String(catName || '').trim();
            if (!name) return;
            var catEl = catByName(name);
            if (!catEl) {
                toast('分类「' + name + '」不在当前页面，刷新后再试');
                return;
            }
            if (state.catEl && state.catEl === catEl) {
                toast('这个分类已经在排序模式');
                return;
            }
            if (state.catEl) exit(true);
            state.loadToken += 1;
            var token = state.loadToken;

            var start = function () {
                if (token !== state.loadToken) return;
                state.loading = '';
                var groups = groupsIn(catEl);
                if (!groups.length) {
                    toast('该分类下暂无站点');
                    return;
                }
                for (var i = 0; i < groups.length; i++) {
                    if (groups[i].cards.length > ORDER_MAX) {
                        toast('「' + name + '」中有分组超过 ' + ORDER_MAX +
                              ' 个站点，拖拽排序不可用；请用卡片菜单逐条移动');
                        return;
                    }
                }
                enter(name, catEl, groups);
            };

            if (catEl.getAttribute('data-lazy-cat') && window.navLazy &&
                typeof window.navLazy.loadCategory === 'function') {
                if (state.loading === name) return;
                state.loading = name;
                toast('正在加载「' + name + '」站点…');
                window.navLazy.loadCategory(catEl).then(start).catch(function () {
                    if (token !== state.loadToken) return;
                    state.loading = '';
                    toast('分类内容加载失败，请重试');
                });
                return;
            }
            start();
        }

        hub.addEventListener('dragstart', onDragStart, true);
        hub.addEventListener('dragover', onDragOver, true);
        hub.addEventListener('drop', onDrop, true);
        hub.addEventListener('dragend', onDragEnd, true);

        window.navSiteSort = {
            begin: begin,
            exit: function () { exit(); }
        };
    });
})();
