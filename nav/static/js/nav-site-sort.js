/* nav-site-sort.js — 分类就地组内排序 + 「整理模式」（一次点亮当前页所有可见分类）。
   边界：仅点亮分组生效；组内换位限于单个显示分组，跨分类走拖动卡片到目录条目；松手自动保存 {category, subcat, order}（上限 NAV_SITE_ORDER_MAX）。
   懒加载分类先经 window.navLazy.loadCategory 拉全组再排序。 */
(function () {
    'use strict';

    var ORDER_MAX = 500;   // 与后端 nav/views_nav_base.py 的 NAV_SITE_ORDER_MAX 对齐

    jQuery(function ($) {
        var hub = document.querySelector('.nav-hub');
        if (!hub) return;
        var tocEl = document.getElementById('navToc');
        var cfgEl = document.getElementById('navStarsUrls');
        var orderUrl = '';
        try {
            var cfg = cfgEl ? JSON.parse(cfgEl.textContent || '{}') : {};
            orderUrl = String(cfg.siteOrder || '');
        } catch (e) { orderUrl = ''; }
        if (!orderUrl) return;

        var state = {
            entries: [],        // [{name, el, groups}]
            bar: null,
            dragged: null,
            dragCat: '',
            dragGroup: null,
            dragSnapshot: [],
            dragSubcat: '',
            pending: [],
            timer: 0,
            loading: false,
            loadToken: 0,
            keyHandler: null,
            toggleBtn: document.getElementById('navSortToggle'),
            tocHit: null,
            single: false
        };
        var pointerDrag = null;   // 触屏/触控笔拖拽的 activity 状态(见 startPointerDrag)
        var lastDragOverAt = 0;   // HTML5 dragover 节流:DOM 换位/量矩形不必每个 dragover 事件都跑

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

        /* 动态文案翻译（2026-12-13）：NavI18n.t() 只认整条静态词条，带数字/分类名的
           句子对不上词条表，所以这里直接给中英两版，语言从同一份 NavI18n 状态读。 */
        function T(zh, en) {
            try {
                if (window.NavI18n && window.NavI18n.getLang &&
                    window.NavI18n.getLang() === 'en') return en;
            } catch (e) { /* 双语只是锦上添花，取不到就走中文 */ }
            return zh;
        }

        /* 左侧目录此刻能不能当落点：整块关掉（navShowToc=0）或收成抽屉没展开时，
           屏幕上根本没有左侧目录，整理条的提示就不该再让用户「拖到左侧目录」。 */
        function tocUsable() {
            if (!tocEl) return false;
            var cs = window.getComputedStyle(tocEl);
            if (cs.display === 'none' || cs.visibility === 'hidden') return false;
            if (hub.classList.contains('toc-drawer') && !hub.classList.contains('toc-open')) return false;
            return tocEl.getBoundingClientRect().right > 4;
        }

        /* 整理模式前清空搜索词/标签过滤:被 display:none 隐藏的卡片仍留在行容器里,
           会让拖拽落点的插入位置不可见。清空后「所见即所排」;返回是否清过,给 toast 提示。 */
        function clearViewFilters() {
            if (typeof window.navClearFilters !== 'function') return false;
            try { return !!window.navClearFilters(); } catch (e) { return false; }
        }

        function allCatEls() {
            return Array.prototype.slice.call(
                document.querySelectorAll('.nav-cat[data-collapse-id]'));
        }

        function catByName(name) {
            var cats = allCatEls();
            for (var i = 0; i < cats.length; i++) {
                if (String(cats[i].getAttribute('data-collapse-id') || '') === String(name)) {
                    return cats[i];
                }
            }
            return null;
        }

        function entryOfEl(el) {
            for (var i = 0; i < state.entries.length; i++) {
                if (state.entries[i].el === el) return state.entries[i];
            }
            return null;
        }

        function entryOfNode(node) {
            for (var i = 0; i < state.entries.length; i++) {
                if (state.entries[i].el.contains(node)) return state.entries[i];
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
            state.entries.forEach(function (entry) {
                var hinted = entry.el.querySelectorAll(
                    '.site-sort-drop-before, .site-sort-drop-after');
                Array.prototype.forEach.call(hinted, function (card) {
                    card.classList.remove('site-sort-drop-before', 'site-sort-drop-after');
                });
            });
        }

        function setStatus(text) {
            if (!state.bar) return;
            var el = state.bar.querySelector('.nav-site-sort-status');
            if (el) el.textContent = text || '';
        }

        function syncToggle(on) {
            var btn = state.toggleBtn;
            if (!btn) return;
            btn.removeAttribute('aria-busy');
            btn.setAttribute('aria-pressed', on ? 'true' : 'false');
            btn.classList.toggle('active', !!on);
            var label = btn.querySelector('span');
            if (label) label.textContent = on ? T('完成', 'Done') : T('整理', 'Tidy');
            btn.setAttribute('aria-label',
                on ? T('退出整理模式', 'Exit tidy mode') : T('整理站点顺序', 'Tidy site order'));
        }

        /* 批量展开分类期间按钮先禁用，避免连点两次又叠一轮请求；顺手报进度 */
        function setToggleBusy(busy, done, total) {
            var btn = state.toggleBtn;
            if (!btn) return;
            var label = btn.querySelector('span');
            if (busy) {
                var text = T('载入中', 'Loading');
                if (typeof done === 'number' && total) text += ' ' + done + '/' + total;
                if (label) label.textContent = text;
                btn.setAttribute('aria-busy', 'true');
            } else {
                btn.removeAttribute('aria-busy');
                syncToggle(state.entries.length > 0);
            }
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
                grip.setAttribute('title', T('拖拽排序', 'Drag to reorder'));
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

        /* 整理条提示语：目录在不在，说法必须跟着变，否则用户按提示拖过去没有落点 */
        function hintText(groupCount) {
            if (state.single) {
                return T('只整理当前分类，其他区域已锁定；拖拽卡片换位，松手自动保存（' + groupCount + ' 个分组）',
                    'Only this category is unlocked; drag to reorder, drop to save (' + groupCount + ' groups)');
            }
            return tocUsable()
                ? T('拖拽卡片换位，松手自动保存；拖到左侧目录条目可直接换分类（共 ' + groupCount + ' 个分组）',
                    'Drag to reorder, drop to save; drop on a sidebar entry to move category (' + groupCount + ' groups)')
                : T('拖拽卡片换位，松手自动保存；目录已收起，展开左侧目录或右键卡片「换分类」再换组（共 ' + groupCount + ' 个分组）',
                    'Drag to reorder, drop to save; the sidebar is hidden — open it or use “Move category” on the card (' + groupCount + ' groups)');
        }

        function groupCountOf() {
            return state.entries.reduce(function (sum, entry) {
                return sum + entry.groups.length;
            }, 0);
        }

        // 整理模式里随时可能开关目录 / 收放抽屉，提示语和「展开目录」按钮要跟着刷新
        var barObserver = null;
        function watchToc() {
            if (barObserver || !window.MutationObserver) return;
            barObserver = new MutationObserver(function () { refreshHint(); });
            barObserver.observe(hub, { attributes: true, attributeFilter: ['class'] });
            if (tocEl) {
                barObserver.observe(tocEl, { attributes: true, attributeFilter: ['class', 'style'] });
            }
        }
        function unwatchToc() {
            if (barObserver) { barObserver.disconnect(); barObserver = null; }
        }
        function refreshHint() {
            if (!state.bar) return;
            var hint = state.bar.querySelector('.nav-site-sortbar-hint');
            if (hint) hint.textContent = hintText(groupCountOf());
            var btn = state.bar.querySelector('.nav-site-sort-open-toc');
            if (btn) btn.hidden = state.single || tocUsable();   // 单分类聚焦时目录被锁定,不需要出口
        }

        /* 目录收起时给一个真的能点的出口：别只留一句"请展开左侧目录"。
           整块关掉就按本机键恢复显示；抽屉态则点一下把手，让 nav-sites.js 自己算推开量。 */
        function openToc() {
            if (!tocEl) return;
            if (tocEl.classList.contains('d-none')) {
                tocEl.classList.remove('d-none');
                var rail = document.getElementById('navTocRail');
                if (rail) rail.hidden = false;
                try { localStorage.setItem('navShowToc', '1'); } catch (e) { /* 隐私模式写不了就算了 */ }
                ['setShowToc', 'navQuickShowToc'].forEach(function (id) {
                    var box = document.getElementById(id);
                    if (box) box.checked = true;
                });
            }
            if (hub.classList.contains('toc-drawer') && !hub.classList.contains('toc-open')) {
                var handle = document.getElementById('navTocRail');
                if (handle) handle.click();   // 抽屉的位移/推开量由 nav-sites.js 统一处理
            }
            refreshHint();
        }

        function buildBar(entries) {
            var names = entries.map(function (entry) { return entry.name; });
            var groupCount = groupCountOf();

            var bar = document.createElement('div');
            bar.className = 'nav-site-sortbar';
            bar.setAttribute('role', 'region');
            bar.setAttribute('aria-label', T('站点整理模式', 'Tidy site order'));

            var label = document.createElement('span');
            label.className = 'nav-site-sortbar-label';
            var icon = document.createElement('i');
            icon.className = 'fas fa-grip-vertical';
            icon.setAttribute('aria-hidden', 'true');
            label.appendChild(icon);
            label.appendChild(document.createTextNode(
                names.length === 1
                    ? T('正在整理「' + names[0] + '」', 'Tidying “' + names[0] + '”')
                    : T('整理模式 · ' + names.length + ' 个分类',
                        'Tidy mode · ' + names.length + ' categories')));
            bar.appendChild(label);

            var hint = document.createElement('span');
            hint.className = 'nav-site-sortbar-hint';
            hint.textContent = hintText(groupCount);
            bar.appendChild(hint);

            // 目录收起时的快捷出口（可用时隐藏，见 refreshHint）
            var tocBtn = document.createElement('button');
            tocBtn.type = 'button';
            tocBtn.className = 'btn btn-sm btn-outline-secondary nav-site-sort-open-toc';
            tocBtn.textContent = T('展开目录', 'Show sidebar');
            tocBtn.addEventListener('click', openToc);
            tocBtn.hidden = state.single || tocUsable();
            bar.appendChild(tocBtn);

            var status = document.createElement('span');
            status.className = 'nav-site-sort-status';
            status.setAttribute('aria-live', 'polite');
            bar.appendChild(status);

            var done = document.createElement('button');
            done.type = 'button';
            done.className = 'btn btn-sm btn-primary nav-site-sort-done';
            done.textContent = T('完成', 'Done');
            done.addEventListener('click', function () { exit(); });
            bar.appendChild(done);
            return bar;
        }

        // 排序态统一在 hub 捕获阶段吞掉卡片内的点击（链接 / 星标 / 编辑 / 删除）
        function clickHandler(e) {
            if (!state.entries.length) return;
            if (!entryOfNode(e.target)) return;
            var hit = e.target.closest('a.site-card, .site-star, .site-edit, .site-del');
            if (!hit) return;
            e.preventDefault();
            e.stopPropagation();
        }

        function enter(entries, filtersCleared) {
            if (state.entries.length) exit(true);
            state.entries = entries;
            // 单分类聚焦模式:只解锁这一个分类,区域外全部遮罩禁用(性能也只需装饰这一组的卡片)
            state.single = entries.length === 1;

            entries.forEach(function (entry) {
                entry.el.classList.add('site-sort-on');
                entry.groups.forEach(function (group) {
                    group.cards.forEach(decorateCard);
                });
            });
            $(hub).addClass('site-sort-active');
            hub.classList.toggle('site-sort-focus', state.single);
            document.body.classList.toggle('site-sort-focus', state.single);
            if (state.single) document.body.classList.remove('site-sort-crosscat');
            else document.body.classList.add('site-sort-crosscat');

            // 排序条只留一条，贴在最上面一个被点亮的分类之前；纵向滚动时吸顶。
            var firstEl = entries[0].el;
            var bar = buildBar(entries);
            if (firstEl.parentNode) firstEl.parentNode.insertBefore(bar, firstEl);
            else hub.insertBefore(bar, hub.firstChild);
            state.bar = bar;
            watchToc();

            hub.addEventListener('click', clickHandler, true);

            state.keyHandler = function (e) {
                if (e.key !== 'Escape' || !state.entries.length) return;
                var tag = (document.activeElement && document.activeElement.tagName) || '';
                if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
                e.preventDefault();
                exit();
            };
            document.addEventListener('keydown', state.keyHandler, true);
            syncToggle(true);

            var done = bar.querySelector('.nav-site-sort-done');
            if (done) {
                try { done.focus({ preventScroll: true }); } catch (e) { /* 焦点只是锦上添花 */ }
            }
            var enterMsg = state.single
                ? T('已进入「' + entries[0].name + '」排序：只解锁当前分类，其他区域已锁定',
                    'Tidy on for “' + entries[0].name + '”: only this category is unlocked')
                : (tocUsable()
                    ? T('整理模式：所有分类都能拖，也能拖到左侧目录换分类',
                        'Tidy mode: every category is draggable, or drop on the sidebar')
                    : T('整理模式：所有分类都能拖；目录已收起，可用卡片右键菜单换分类',
                        'Tidy mode: every category is draggable; sidebar hidden — use the card menu to move category'));
            if (filtersCleared) enterMsg += T('；已清空当前搜索/标签筛选', '; search/tag filters cleared');
            toast(enterMsg);
        }

        function exit(flush) {
            if (!state.entries.length && !state.loading && !state.bar) return;
            abortPointerDrag();
            clearTimeout(state.timer);
            state.timer = 0;
            state.loading = false;
            state.loadToken += 1;   // 让还在飞的懒加载 lane 回来后自动作废
            var pending = state.pending;
            state.pending = [];
            if (pending.length && flush !== false) {
                pending.forEach(function (item) {
                    try { saveGroup(item.cat, item.row, item.snapshot, item.subcat); } catch (e) {}
                });
            }
            try {
                clearDropHints();
                unwatchToc();
                if (state.bar && state.bar.parentNode) state.bar.parentNode.removeChild(state.bar);
                state.bar = null;
                state.entries.forEach(function (entry) {
                    entry.el.classList.remove('site-sort-on');
                    entry.groups.forEach(function (group) {
                        group.cards.forEach(undecorateCard);
                    });
                });
            } catch (e) {
                // 单个节点清理失败也不能把「完成」卡死在半退出状态
                if (state.bar && state.bar.parentNode) state.bar.parentNode.removeChild(state.bar);
                state.bar = null;
            }
            $(hub).removeClass('site-sort-active site-sort-focus');
            document.body.classList.remove('site-sort-crosscat', 'site-sort-focus');
            state.single = false;
            clearTocHit();
            hub.removeEventListener('click', clickHandler, true);
            if (state.keyHandler) document.removeEventListener('keydown', state.keyHandler, true);
            state.keyHandler = null;
            state.entries = [];
            state.dragged = null;
            state.dragCat = '';
            state.dragGroup = null;
            state.dragSnapshot = [];
            state.dragSubcat = '';
            syncToggle(false);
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

        function saveGroup(cat, row, snapshot, subcat, quiet) {
            if (!cat || !row) return;
            var ids = idsOfRow(row);
            if (!ids.length) return;
            if (ids.length > ORDER_MAX) {
                restoreRow(row, snapshot);
                toast(T('本组超过 ' + ORDER_MAX + ' 个站点，拖拽排序不可用；请用卡片菜单逐条移动',
                        'This group has over ' + ORDER_MAX +
                        ' sites — drag sorting is off; move them one by one from the card menu'));
                return;
            }
            if (!quiet) setStatus(T('保存中…', 'Saving…'));
            $.ajax({
                url: orderUrl,
                type: 'POST',
                contentType: 'application/json',
                timeout: 20000,
                data: JSON.stringify({ category: cat, subcat: subcat, order: ids }),
                beforeSend: function (xhr) { xhr.setRequestHeader('X-CSRFToken', csrf()); },
                success: function (res) {
                    if (res && res.status === 'ok') {
                        if (!quiet) {
                            setStatus(T('已保存', 'Saved'));
                            toast(T('排序已保存', 'Order saved'));
                        }
                    } else {
                        restoreRow(row, snapshot);
                        setStatus('');
                        toast((res && res.message) || T('排序保存失败，已恢复原顺序',
                            'Save failed; original order restored'));
                    }
                },
                error: function (xhr) {
                    restoreRow(row, snapshot);
                    setStatus('');
                    var msg = xhr.responseJSON && xhr.responseJSON.message;
                    toast(msg || T('排序保存失败，已恢复原顺序', 'Save failed; original order restored'));
                }
            });
        }

        function queueSave(cat, row, snapshot, subcat) {
            clearTimeout(state.timer);
            state.pending = state.pending.filter(function (item) {
                return item.row !== row;
            });
            state.pending.push({ cat: cat, row: row, snapshot: snapshot, subcat: subcat });
            setStatus(T('保存中…', 'Saving…'));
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
            if (!state.entries.length) return;
            var card = cardFrom(e.target);
            if (!card) return;
            var entry = entryOfNode(card);
            if (!entry) return;
            var group = groupRow(card);
            if (!group || !entry.el.contains(group)) return;
            state.dragged = card;
            state.dragCat = entry.name;
            state.dragGroup = group;
            state.dragSnapshot = idsOfRow(group);
            state.dragSubcat = subcatOf(card);
            lastDragOverAt = 0;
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
            if (!card) return;
            var entry = entryOfNode(card);
            if (!entry || entry.name !== state.dragCat) return;
            var group = groupRow(card);
            if (!group || group !== state.dragGroup) return;
            e.preventDefault();
            if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
            if (card === state.dragged) return;
            var now = Date.now();
            if (now - lastDragOverAt < 35) return;
            lastDragOverAt = now;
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
            if (!card) return;
            var entry = entryOfNode(card);
            if (!entry || entry.name !== state.dragCat) return;
            if (groupRow(card) !== state.dragGroup) return;
            e.preventDefault();
        }

        /* ===== 拖到左侧目录换分类：nav_move 改归属 → 卡片塞进目标行末尾 → 源/目标分组各存 order；
           懒加载分类先拉整组再放 ===== */
        var MOVE_URL = '/api/nav/move/';

        function tocText(a) {
            var span = a.querySelector('.text-truncate');
            return String((span ? span.textContent : a.textContent) || '').trim();
        }

        function tocLinkOf(node) {
            if (!node || !node.closest || !tocEl) return null;
            var link = node.closest('.toc-sub3, .toc-sub, .toc-row > a');
            return link && tocEl.contains(link) ? link : null;
        }

        function tocTargetOf(link) {
            var item = link.closest('.toc-item');
            var cat = item ? String(item.getAttribute('data-toc-cat') || '') : '';
            if (!cat) return null;
            var label = tocText(link);
            var href = String(link.getAttribute('href') || '');
            var isSub3 = link.classList.contains('toc-sub3');
            var isSub = link.classList.contains('toc-sub');
            if (isSub3) {
                var box = link.closest('.toc-subs3');
                var pa = box ? box.previousElementSibling : null;
                if (pa && pa.classList.contains('toc-sub')) label = tocText(pa) + ' / ' + label;
            }
            return {
                cat: cat,
                label: label,
                anchor: href.charAt(0) === '#' ? href.slice(1) : '',
                level: isSub3 ? 3 : (isSub ? 2 : 1)
            };
        }

        function clearTocHit() {
            if (!tocEl) { state.tocHit = null; return; }
            Array.prototype.forEach.call(tocEl.querySelectorAll('.site-sort-toc-hit'), function (el) {
                el.classList.remove('site-sort-toc-hit');
            });
            state.tocHit = null;
        }

        /* 目标容器的直属卡片行：.nav-cat 自己是行；.nav-sub 的行包在 .cat-body 里；
           未分类块（navSubU*）本身就是那个 .row，容器即目标行（2026-12-13）。 */
        function directRow(container) {
            if (!container) return null;
            if (container.classList && container.classList.contains('row')) return container;
            var kids = container.children;
            for (var i = 0; i < kids.length; i++) {
                var el = kids[i];
                if (el.classList.contains('row')) return el;
                if (el.classList.contains('cat-body')) {
                    for (var j = 0; j < el.children.length; j++) {
                        if (el.children[j].classList.contains('row')) return el.children[j];
                    }
                }
            }
            return null;
        }

        function subcatOfContainer(container, cat) {
            var key = String((container && container.getAttribute('data-collapse-id')) || '');
            if (!key || key === cat) return '';
            var head = cat + '/';
            return key.indexOf(head) === 0 ? key.slice(head.length) : key.split('/').slice(1).join('/');
        }

        /* 卡片换组后重算这个分类的分组列表，别让后续拖拽还按旧行算 */
        function refreshEntry(name) {
            var el = catByName(name);
            if (!el) return;
            var entry = null;
            for (var i = 0; i < state.entries.length; i++) {
                if (state.entries[i].name === name) { entry = state.entries[i]; break; }
            }
            if (!entry) {
                entry = { name: name, el: el, groups: [] };
                state.entries.push(entry);
                el.classList.add('site-sort-on');
            }
            entry.groups = groupsIn(el);
            entry.groups.forEach(function (group) {
                group.cards.forEach(decorateCard);
            });
        }

        function moveCardTo(card, target, fromCat, fromRow, fromSnapshot, fromSubcat) {
            var id = parseInt(card.getAttribute('data-id'), 10);
            if (!id) return;
            var catEl = catByName(target.cat);
            if (!catEl) {
                toast(T('「' + target.cat + '」不在当前页面，刷新后再试',
                        '“' + target.cat + '” is not on this page — refresh and try again'));
                return;
            }
            var place = function () {
                var container = target.anchor ? document.getElementById(target.anchor) : null;
                /* 两级模式下「未分类」块没有独立容器（目录里也不单列它），落点就是
                   分类自己的直属行；锚点失效时按分类名兜一层，别让用户白拖一次。 */
                if (!container && target.level >= 2 && /未分类|Uncategor/i.test(target.label)) {
                    container = catEl;
                }
                var destRow = directRow(container);
                if (!destRow) {
                    toast(target.level === 1
                        ? T('「' + target.label + '」下面只有子分组，请拖到具体的二级分类',
                            '“' + target.label + '” only holds sub-groups — drop on a more specific one')
                        : T('目标分组还没渲染，刷新后再拖一次',
                            'The target group is not rendered yet — refresh and try again'));
                    return;
                }
                var destSubcat = subcatOfContainer(container, target.cat);
                if (destRow === fromRow) {
                    toast(T('已经在「' + target.label + '」', 'Already in “' + target.label + '”'));
                    return;
                }
                var destSnapshot = idsOfRow(destRow);
                destRow.appendChild(card);
                setStatus(T('移动中…', 'Moving…'));

                var rollback = function () {
                    if (fromRow && card.parentNode !== fromRow) fromRow.appendChild(card);
                    restoreRow(fromRow, fromSnapshot);
                    setStatus('');
                };

                $.ajax({
                    url: MOVE_URL,
                    type: 'POST',
                    contentType: 'application/json',
                    timeout: 20000,
                    data: JSON.stringify({ id: id, category: target.cat, subcat: destSubcat }),
                    beforeSend: function (xhr) { xhr.setRequestHeader('X-CSRFToken', csrf()); },
                    success: function (res) {
                        if (!res || res.status !== 'ok') {
                            rollback();
                            toast((res && res.message) || T('换分类失败，已放回原位',
                                'Move failed; card restored'));
                            return;
                        }
                        refreshEntry(target.cat);
                        refreshEntry(fromCat);
                        refreshHint();   // 分组数可能变了（空分组被建成/拆掉）
                        // quiet:换分类的提示不能被随后的「排序已保存」盖掉
                        saveGroup(fromCat, fromRow, fromSnapshot, fromSubcat, true);
                        saveGroup(target.cat, destRow, destSnapshot, destSubcat, true);
                        setStatus(T('已移到「' + target.label + '」', 'Moved to “' + target.label + '”'));
                        toast(T('已移到「' + target.label + '」', 'Moved to “' + target.label + '”'));
                    },
                    error: function (xhr) {
                        rollback();
                        var msg = xhr.responseJSON && xhr.responseJSON.message;
                        toast(msg || T('换分类失败，已放回原位', 'Move failed; card restored'));
                    }
                });
            };
            if (catEl.getAttribute('data-lazy-cat') && window.navLazy &&
                typeof window.navLazy.loadCategory === 'function') {
                window.navLazy.loadCategory(catEl).then(place, place);
            } else {
                place();
            }
        }

        function onTocDragOver(e) {
            if (!state.dragged || state.single) return;
            var link = tocLinkOf(e.target);
            if (!link) return;
            e.preventDefault();
            if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
            if (state.tocHit !== link) {
                clearTocHit();
                state.tocHit = link;
                link.classList.add('site-sort-toc-hit');
            }
        }

        function onTocDragLeave(e) {
            if (!state.tocHit) return;
            if (e.relatedTarget && tocEl && tocEl.contains(e.relatedTarget)) return;
            clearTocHit();
        }

        function onTocDrop(e) {
            if (!state.dragged || state.single) return;
            var link = tocLinkOf(e.target);
            if (!link) return;
            e.preventDefault();
            var card = state.dragged;
            var target = tocTargetOf(link);
            var fromCat = state.dragCat;
            var fromRow = state.dragGroup;
            var fromSnapshot = state.dragSnapshot;
            var fromSubcat = state.dragSubcat;
            clearTocHit();
            // 这一拖交给目录落点处理，dragend 不要再按「组内换位」存一次
            state.dragged = null;
            state.dragCat = '';
            state.dragGroup = null;
            state.dragSnapshot = [];
            state.dragSubcat = '';
            card.classList.remove('site-sort-dragging');
            var box = card.querySelector('.site-card-box');
            if (box) box.classList.remove('site-sort-dragging');
            if (target) moveCardTo(card, target, fromCat, fromRow, fromSnapshot, fromSubcat);
        }

        function onDragEnd() {
            var card = state.dragged;
            var group = state.dragGroup;
            var snapshot = state.dragSnapshot;
            var subcat = state.dragSubcat;
            var cat = state.dragCat;
            clearDropHints();
            if (card) {
                card.classList.remove('site-sort-dragging');
                var box = card.querySelector('.site-card-box');
                if (box) box.classList.remove('site-sort-dragging');
            }
            state.dragged = null;
            state.dragCat = '';
            state.dragGroup = null;
            state.dragSnapshot = [];
            state.dragSubcat = '';
            if (!cat || !group) return;
            var ids = idsOfRow(group);
            if (sameIds(ids, snapshot)) return;
            queueSave(cat, group, snapshot, subcat);
        }

        // 懒加载分类先补齐卡片，否则拖到一半页面会被重排
        function ensureLoaded(catEl) {
            if (!catEl.getAttribute('data-lazy-cat') || !window.navLazy ||
                typeof window.navLazy.loadCategory !== 'function') {
                return Promise.resolve();
            }
            return window.navLazy.loadCategory(catEl).catch(function () { return null; });
        }

        function makeEntry(name, catEl) {
            var groups = groupsIn(catEl);
            if (!groups.length) return null;
            var entry = { name: name, el: catEl, groups: groups };
            for (var i = 0; i < groups.length; i++) {
                if (groups[i].cards.length > ORDER_MAX) {
                    return { tooBig: true, name: name };
                }
            }
            return entry;
        }

        function begin(catName) {
            if (window.NAV_GUEST_MODE) {
                toast(T('访客模式不能修改主人排序', 'Guest mode cannot change the owner’s order'));
                return;
            }
            var name = String(catName || '').trim();
            if (!name) return;
            var catEl = catByName(name);
            if (!catEl) {
                toast(T('分类「' + name + '」不在当前页面，刷新后再试',
                        'Category “' + name + '” is not on this page — refresh and try again'));
                return;
            }
            if (entryOfEl(catEl)) {
                toast(T('这个分类已经在排序模式', 'This category is already in tidy mode'));
                return;
            }
            if (state.entries.length) exit(true);
            state.loadToken += 1;
            var token = state.loadToken;
            state.loading = true;
            ensureLoaded(catEl).then(function () {
                if (token !== state.loadToken) return;
                state.loading = false;
                var entry = makeEntry(name, catEl);
                if (!entry) { toast(T('该分类下暂无站点', 'No sites in this category')); return; }
                if (entry.tooBig) {
                    toast(T('「' + name + '」中有分组超过 ' + ORDER_MAX + ' 个站点，拖拽排序不可用；请用卡片菜单逐条移动',
                            'A group in “' + name + '” has over ' + ORDER_MAX +
                            ' sites — drag sorting is off; use the card menu instead'));
                    return;
                }
                enter([entry], clearViewFilters());
            });
        }

        function beginAll() {
            if (window.NAV_GUEST_MODE) {
                toast(T('访客模式不能修改主人排序', 'Guest mode cannot change the owner’s order'));
                return;
            }
            if (state.entries.length || state.loading) { exit(); return; }
            state.loadToken += 1;
            var token = state.loadToken;
            var filtersCleared = clearViewFilters();
            var els = allCatEls().filter(function (el) {
                return el.style.display !== 'none' && getComputedStyle(el).display !== 'none';
            });
            if (!els.length) {
                toast(T('当前页面没有可整理的分类', 'No tidyable categories on this page'));
                return;
            }
            state.loading = true;
            setToggleBusy(true, 0, els.length);
            /* 懒加载分类展开：4 路并发拉 category-body（同域连接有限），按钮上顺带报进度 */
            var queue = els.slice();
            var LANES = 4;
            var loadedCount = 0;
            function lane() {
                if (token !== state.loadToken) return Promise.resolve(null);
                var el = queue.shift();
                if (!el) return Promise.resolve(null);
                return ensureLoaded(el).then(function () {
                    loadedCount += 1;
                    if (token === state.loadToken) setToggleBusy(true, loadedCount, els.length);
                    return lane();
                });
            }
            var lanes = [];
            for (var i = 0; i < Math.min(LANES, queue.length); i++) lanes.push(lane());
            Promise.all(lanes).then(function () {
                if (token !== state.loadToken) return;
                state.loading = false;
                setToggleBusy(false);
                var entries = [];
                var oversized = '';
                els.forEach(function (el) {
                    var name = String(el.getAttribute('data-collapse-id') || '');
                    if (!name) return;
                    var entry = makeEntry(name, el);
                    if (!entry) return;
                    if (entry.tooBig) { oversized = oversized || entry.name; return; }
                    entries.push(entry);
                });
                if (!entries.length) {
                    toast(oversized
                        ? T('「' + oversized + '」分组过大，拖拽排序不可用',
                            'The “' + oversized + '” group is too large for drag sorting')
                        : T('当前页面没有可整理的站点', 'No tidyable sites on this page'));
                    return;
                }
                if (oversized) {
                    toast(T('「' + oversized + '」分组超过 ' + ORDER_MAX + ' 个站点，已跳过',
                            '“' + oversized + '” has over ' + ORDER_MAX + ' sites — skipped'));
                }
                enter(entries, filtersCleared);
            });
        }

        /* ===== 触屏拖拽：Pointer Events + elementFromPoint，按住 .site-sort-grip 组内换位，
           松手复用 onDragEnd 保存；桌面仍走 HTML5 拖拽 ===== */
        function startPointerDrag(e) {
            if (pointerDrag) return;   // 已有一根手指在拖:忽略第二根手指,别覆盖状态导致旧卡 pointer-events 永不恢复
            if (!state.entries.length) return;
            if (e.pointerType === 'mouse' || e.button > 0) return;
            var grip = e.target && e.target.closest ? e.target.closest('.site-sort-grip') : null;
            if (!grip) return;
            var card = cardFrom(grip);
            if (!card) return;
            var entry = entryOfNode(card);
            if (!entry) return;
            var group = groupRow(card);
            if (!group || !entry.el.contains(group)) return;
            e.preventDefault();
            e.stopPropagation();
            clearDropHints();
            state.dragged = card;
            state.dragCat = entry.name;
            state.dragGroup = group;
            state.dragSnapshot = idsOfRow(group);
            state.dragSubcat = subcatOf(card);
            lastDragOverAt = 0;
            card.classList.add('site-sort-dragging');
            var box = card.querySelector('.site-card-box');
            if (box) box.classList.add('site-sort-dragging');
            var prevPE = card.style.pointerEvents;
            card.style.pointerEvents = 'none';   // 让 elementFromPoint 命中下方的卡片
            pointerDrag = { id: e.pointerId, card: card, prevPE: prevPE };
            document.addEventListener('pointermove', onPointerMove, { capture: true, passive: false });
            document.addEventListener('pointerup', onPointerUp, true);
            document.addEventListener('pointercancel', onPointerCancel, true);
        }

        function onPointerMove(e) {
            if (!pointerDrag || e.pointerId !== pointerDrag.id || !state.dragged) return;
            if (!state.dragged.isConnected) { finishPointerDrag(true); return; }
            e.preventDefault();
            // 靠近视口上下边缘时自动滚动,长分类也能一路拖到底
            var vh = window.innerHeight || document.documentElement.clientHeight;
            if (e.clientY < 72) window.scrollBy(0, -12);
            else if (e.clientY > vh - 72) window.scrollBy(0, 12);
            var under = document.elementFromPoint(e.clientX, e.clientY);
            var card = under && under.closest ? under.closest('[data-site-item][data-id]') : null;
            if (!card || card === state.dragged) return;
            var entry = entryOfNode(card);
            if (!entry || entry.name !== state.dragCat) return;
            var group = groupRow(card);
            if (!group || group !== state.dragGroup) return;
            var rect = card.getBoundingClientRect();
            var after = (e.clientX - rect.left) > rect.width / 2;
            clearDropHints();
            card.classList.add(after ? 'site-sort-drop-after' : 'site-sort-drop-before');
            if (after) {
                if (card.nextElementSibling !== state.dragged) {
                    card.parentNode.insertBefore(state.dragged, card.nextSibling);
                }
            } else if (state.dragged.nextElementSibling !== card) {
                card.parentNode.insertBefore(state.dragged, card);
            }
        }

        function finishPointerDrag(cancelled) {
            var pd = pointerDrag;
            if (!pd) return;
            pointerDrag = null;
            document.removeEventListener('pointermove', onPointerMove, true);
            document.removeEventListener('pointerup', onPointerUp, true);
            document.removeEventListener('pointercancel', onPointerCancel, true);
            if (pd.card) {
                if (pd.prevPE) pd.card.style.pointerEvents = pd.prevPE;
                else pd.card.style.removeProperty('pointer-events');
            }
            if (cancelled) {
                var card = state.dragged;
                var group = state.dragGroup;
                var snapshot = state.dragSnapshot;
                clearDropHints();
                if (card) {
                    card.classList.remove('site-sort-dragging');
                    var box = card.querySelector('.site-card-box');
                    if (box) box.classList.remove('site-sort-dragging');
                }
                if (group && snapshot && group.isConnected) restoreRow(group, snapshot);
                state.dragged = null;
                state.dragCat = '';
                state.dragGroup = null;
                state.dragSnapshot = [];
                state.dragSubcat = '';
                return;
            }
            onDragEnd();
        }

        function onPointerUp(e) {
            if (!pointerDrag || e.pointerId !== pointerDrag.id) return;
            finishPointerDrag(false);
        }

        function onPointerCancel(e) {
            if (!pointerDrag || e.pointerId !== pointerDrag.id) return;
            finishPointerDrag(true);
        }
        function onPointerDragLoss() {
            if (pointerDrag) finishPointerDrag(true);
        }
        function onPointerDragVisibility() {
            if (document.hidden) onPointerDragLoss();
        }
        window.addEventListener('blur', onPointerDragLoss);
        document.addEventListener('visibilitychange', onPointerDragVisibility);

        function abortPointerDrag() {
            var pd = pointerDrag;
            if (!pd) return;
            pointerDrag = null;
            document.removeEventListener('pointermove', onPointerMove, true);
            document.removeEventListener('pointerup', onPointerUp, true);
            document.removeEventListener('pointercancel', onPointerCancel, true);
            if (pd.card) {
                if (pd.prevPE) pd.card.style.pointerEvents = pd.prevPE;
                else pd.card.style.removeProperty('pointer-events');
                pd.card.classList.remove('site-sort-dragging');
                var box = pd.card.querySelector('.site-card-box');
                if (box) box.classList.remove('site-sort-dragging');
            }
        }

        hub.addEventListener('pointerdown', startPointerDrag, true);
        hub.addEventListener('dragstart', onDragStart, true);
        hub.addEventListener('dragover', onDragOver, true);
        hub.addEventListener('drop', onDrop, true);
        hub.addEventListener('dragend', onDragEnd, true);

        // 左侧目录 = 跨分类落点（2026-12-13）。目录在 .nav-hub 之外，单独挂。
        if (tocEl) {
            tocEl.addEventListener('dragover', onTocDragOver, true);
            tocEl.addEventListener('dragleave', onTocDragLeave, true);
            tocEl.addEventListener('drop', onTocDrop, true);
        }

        // 视图条按钮的点击统一由 nav-sites.js 代管：那个文件是常驻脚本，
        // 首屏 1.5 秒内点「整理」也不会因为本文件还没懒加载而丢一次点击。
        window.navSiteSort = {
            begin: begin,
            beginAll: beginAll,
            isOn: function () { return state.entries.length > 0 || state.loading; },
            exit: function () { exit(); }
        };
    });
})();