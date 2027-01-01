/* 目录导航链 / 快捷设置折叠 / 批量多选视图同步 / 顶栏下拉收起（拆分自 nav-sites.js，2026-12-19）。
   共享入口由主文件在 ready 时挂到 window.NavSitesBridge。 */
jQuery(function ($) {
    'use strict';
    const B = window.NavSitesBridge || {};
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
    const navResizeHooks = B.resizeHooks || [];
    const navCatNavRefreshHooks = B.catNavRefreshHooks || [];
    function tocCloseDrawer() { if (B.tocCloseDrawer) return B.tocCloseDrawer(); }
    function navSyncTocQuick() { if (B.navSyncTocQuick) return B.navSyncTocQuick(); }
    // ===== 快捷设置:三段可点折叠(2026-12-18 瘦身:移出背景特效/分栏细节/布局预设) =====
    function navQuickSecCollapseInit() {
        const MENU = document.getElementById('navQuickSettingsMenu');
        if (!MENU) return;
        const KEY = 'navQuickSecCollapsed';
        const DEFAULT_COLLAPSED = [];
        function readSet() {
            try {
                const raw = window.navStorageGet(KEY);
                if (raw === null) return new Set(DEFAULT_COLLAPSED);
                const arr = JSON.parse(raw);
                return new Set(Array.isArray(arr) ? arr : DEFAULT_COLLAPSED);
            } catch (e) { return new Set(DEFAULT_COLLAPSED); }
        }
        function saveSet(s) { try { localStorage.setItem(KEY, JSON.stringify([...s])); } catch (e) {} }
        const collapsed = readSet();
        function makeHead(text, cls) {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = cls;
            b.innerHTML = '<span></span><i class="fas fa-chevron-down"></i>';
            b.firstChild.textContent = text;
            return b;
        }
        function bindFold(host, head, key) {
            head.addEventListener('click', function () {
                const on = !host.classList.contains('is-collapsed');
                host.classList.toggle('is-collapsed', on);
                if (on) collapsed.add(key); else collapsed.delete(key);
                saveSet(collapsed);
            });
            if (collapsed.has(key)) host.classList.add('is-collapsed');
        }
        const secs = Array.prototype.slice.call(MENU.querySelectorAll('.nav-quick-sec'));
        const SEC_KEYS = ['look', 'layout', 'showhide'];
        secs.forEach(function (sec, i) {
            if (sec.dataset.quickFold === '1') return;
            const h = sec.querySelector('.form-text.small.mb-1');
            if (!h) return;
            const key = SEC_KEYS[i] || ('sec' + i);
            const head = makeHead(h.textContent.trim(), 'nav-quick-sec-h');
            h.replaceWith(head);
            const body = document.createElement('div');
            body.className = 'nav-quick-sec-body';
            while (head.nextSibling) body.appendChild(head.nextSibling);
            sec.appendChild(body);
            sec.dataset.quickFold = '1';
            bindFold(sec, head, key);
        });
        const look = secs[0];
        const skin = look && look.querySelector('.nav-skin-box');
        const skinBody = look && look.querySelector('.nav-quick-sec-body');
        if (skin && skinBody && skin.parentNode !== skinBody) skinBody.appendChild(skin);
    }
    navQuickSecCollapseInit();
    [0, 600, 1500].forEach(function (t) { setTimeout(navQuickSecCollapseInit, t); });

    // 旧版本曾把齿轮挪到角落;模板每页重建 #navSettingsWrap,这里只清残留定位类。
    (function resetSettingsWrap() {
        const wrap = document.getElementById('navSettingsWrap');
        if (!wrap) return;
        wrap.classList.remove('nav-settings-dock', 'nav-settings-dock--bl', 'nav-settings-dock--br');
    })();

    // ===== P1 导航链路：只消费已渲染 DOM，零网络；滚动高亮唯一真相是 stars-filter.js 的 navTocSpy 写的 .active，这里观察派生 Tabs/胶囊 =====
    const navSpyDependentSync = [];
    // #navGroups 子树重渲染(筛选/搜索/切分类替换卡片)后的派生重跑钩子;
    // 复用 R-16 同一个 MutationObserver,不另起第二套观察器。
    const navGroupsMutateSync = [];
    navGroupsMutateSync.push(navSyncTocQuick);
    navGroupsMutateSync.push(function() { if (typeof window.navTocSpyRefresh === 'function') window.navTocSpyRefresh(); });

    // 当前被目录高亮的链接(可能是大类 / 二级 / 三级)
    function navActiveTocLink() {
        return document.querySelector('#navToc .toc-scroll a.active') || null;
    }
    // 由高亮链接反推所属大类锚点(二级 / 三级链接回挂到其 .toc-item 的大类行链接)
    function tocLinkGroupAnchor(a) {
        if (!a) return '';
        const item = a.closest('.toc-item');
        const rowA = item ? item.querySelector(':scope > .toc-row a') : null;
        const href = (rowA || a).getAttribute('href') || '';
        return href.charAt(0) === '#' ? href : '';
    }
    // 锚点定位:补偿顶栏 + 吸顶分组条高度;CSS 既有 scroll-margin-top 仍兜底
    function navAnchorOffset() {
        let h = 0;
        const bar = document.querySelector('.nav-topbar');
        if (bar) h += bar.getBoundingClientRect().height;
        const tabs = document.getElementById('navGroupTabs');
        if (tabs) h += tabs.getBoundingClientRect().height;
        return h + 8;
    }
    function navScrollToAnchor(target) {
        const el = typeof target === 'string' ? document.querySelector(target) : target;
        if (!el) return;
        const top = el.getBoundingClientRect().top + window.scrollY - navAnchorOffset();
        window.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
    }

    // ----- R-12 顶部分类溢出 More:横滚条可用宽 vs 子项总宽,溢出项移入 More 下拉 -----
    function initCatStrip() {
        const $strip = $('#navCatStrip');
        if (!$strip.length) return;
        const $scroll = $('#navCatStripScroll');
        const $menu = $('#navCatMoreMenu');
        const $wrap = $('#navCatMoreWrap');
        const $btn = $('#navCatMoreBtn');
        let lastSig = '';
        // 每次测量前重新查询清单:横滚条内 + More 菜单内的真实 chip 都纳入,
        // 按 data-cat-target 去重;#navCatMoreBtn 自身带 nav-cat-chip 类,必须排除。
        function queryChips() {
            const seen = new Set();
            const out = [];
            $scroll.find('.nav-cat-chip').add($menu.find('.nav-cat-chip'))
                .not('#navCatMoreBtn').each(function() {
                    if (!seen.has(this)) { seen.add(this); out.push(this); }
                });
            return out;
        }
        function inMenu(el) { return $menu.length && $.contains($menu[0], el); }
        function measure() {
            const chips = queryChips();
            // 2026-11-23:分类条只服务窄屏。桌面上它和吸顶 #navGroupTabs 会并排出现,
            // 分类标题上方因此叠了两条一模一样的分类名;单分类时两套都没有导航价值。
            const narrow = window.matchMedia('(max-width: 1023.98px)').matches;
            const visible = chips.filter(function(el) { return el.getClientRects().length > 0; });
            if (!narrow || visible.length < 2) { $strip.addClass('d-none'); return; }
            $strip.removeClass('d-none');
            const avail = $scroll[0].clientWidth;
            const gap = parseFloat(getComputedStyle($scroll[0]).columnGap) ||
                        parseFloat(getComputedStyle($scroll[0]).gap) || 8;
            let used = 0, overflow = false;
            const plan = visible.map(function(el) {
                const w = el.getBoundingClientRect().width; // 每帧实测,避免尺寸变化后读陈旧缓存
                if (!overflow && used + w > avail) overflow = true;
                if (!overflow) used += w + gap;
                return { el: el, menu: overflow, target: el.dataset.catTarget || '' };
            });
            const sig = plan.map(function(p) {
                return (p.menu ? 'M' : 'S') + '|' + p.target;
            }).join(';');
            if (sig === lastSig) return; // 布局签名一致:自家移动不二次写入,防自激
            plan.forEach(function(p) {
                const el = p.el;
                const $clone = $menu.find('.dropdown-item').filter(function() {
                    return $(this).data('cat-target') === p.target;
                });
                const parked = inMenu(el);
                if (p.menu && !parked) { $menu.append(el); $clone.addClass('d-none'); }
                else if (!p.menu && parked) { $scroll.append(el); $clone.removeClass('d-none'); }
                else if (!p.menu) { $clone.removeClass('d-none'); }
                else { $clone.addClass('d-none'); }
            });
            const $more = $wrap.length ? $wrap : $btn;
            $more.toggleClass('d-none', !overflow);
            lastSig = sig;
        }
        function jump(el) {
            const target = String($(el).data('cat-target') || '');
            if (target) navScrollToAnchor(target);
        }
        $scroll.on('click', '.nav-cat-chip', function() { jump(this); });
        $menu.on('click', '.nav-cat-chip, .dropdown-item', function() { jump(this); });
        navResizeHooks.push(measure);
        navCatNavRefreshHooks.push(measure);
        // 运行时增删 chip:子树 childList 变化经 rAF 合并后重算;自家移动幂等 + 签名比对,不构成循环。
        if (window.MutationObserver) {
            let raf = 0;
            function schedule() {
                if (raf) return;
                raf = requestAnimationFrame(function() { raf = 0; measure(); });
            }
            const mo = new MutationObserver(schedule);
            mo.observe($scroll[0], { childList: true, subtree: true });
            if ($menu[0]) mo.observe($menu[0], { childList: true, subtree: true });
        }
        measure();
    }

    // ----- R-13 吸顶分组 Tabs:点击定位 + 滑块跟随;高亮由目录 spy 的 active 派生 -----
    function initGroupTabs() {
        const $tabs = $('#navGroupTabs');
        if (!$tabs.length) return;
        const $slider = $('#groupTabsSlider');
        const $allTabs = $tabs.find('.group-tab');
        if (!$allTabs.length) return;
        function moveSlider(tabEl) {
            if (!$slider.length) return;
            if (!tabEl) { $slider.css('transform', 'translateX(0px)'); return; }
            $slider.css({ width: tabEl.offsetWidth + 'px',
                          transform: 'translateX(' + tabEl.offsetLeft + 'px)' });
        }
        function setActive($tab) {
            $tabs.find('.group-tab').removeClass('active');
            if ($tab && $tab.length) {
                $tab.addClass('active');
                moveSlider($tab[0]);
                $tab[0].scrollIntoView({ block: 'nearest', inline: 'nearest' });
            } else {
                moveSlider(null);
            }
        }
        $tabs.on('click', '.group-tab', function() {
            const $t = $(this);
            setActive($t);
            const target = String($t.data('group-target') || '');
            if (target) navScrollToAnchor(target);
        });
        function syncFromSpy() {
            const groupHref = tocLinkGroupAnchor(navActiveTocLink());
            const $t = $tabs.find('.group-tab').filter(function() {
                return String($(this).data('group-target')) === groupHref;
            });
            setActive($t);
        }
        syncFromSpy();
        navSpyDependentSync.push(syncFromSpy);
        // 2026-11-23:只在桌面且可见分组 ≥2 时露出;窄屏由分类条负责,避免两套分类名叠加
        function refresh() {
            const wide = window.matchMedia('(min-width: 1024px)').matches;
            const visible = $allTabs.filter(function() { return this.getClientRects().length > 0; });
            if (!wide || visible.length < 2) { $tabs.addClass('d-none'); return; }
            $tabs.removeClass('d-none');
            const $active = $tabs.find('.group-tab.active');
            if ($active.length) moveSlider($active[0]);
        }
        refresh();
        navResizeHooks.push(refresh);
        navCatNavRefreshHooks.push(refresh);
    }

    // ----- R-09 二级胶囊:按当前一级分类的二级分类填充;点击 / 横滚联动 + aria-current -----
    // 抽屉开合复用既有 offcanvas 钩子(tocCloseDrawer / #navTocBackdrop),本函数不另写开关;无持久化键。
    function initSubCapsule() {
        const $cap = $('#navSubCapsule');
        if (!$cap.length) return;
        let lastGroupId = '';
        function setCurrent($el) {
            $cap.find('.nav-sub-capsule').removeAttr('aria-current');
            if ($el && $el.length) $el.attr('aria-current', 'true');
        }
        // 标题取文本节点,剔除数量徽章(.text-muted / .badge / 计数节点)与 R-19 入口按钮,不带数字/按钮文案进胶囊
        function titleText(titleEl) {
            const clone = titleEl.cloneNode(true);
            clone.querySelectorAll('.text-muted, .badge, .toc-num, [class*="count"], .nav-sub-enter').forEach(function(n) { n.remove(); });
            return clone.textContent.trim();
        }
        // R-20 深:块对应的完整 subcat 串取 data-collapse-id 首段斜杠之后;三级 leaf 的末段含「父 / 子」。
        // 模型仍是扁平 NavSite.subcat,层级仅为串内分隔符约定(views_nav_check NAV_SUBCAT_SEPS),不改模型。
        function subcatFull(bl) {
            const cid = String(bl.dataset.collapseId || '');
            const slash = cid.indexOf('/');
            const rest = slash >= 0 ? cid.slice(slash + 1).trim() : '';
            if (rest) return rest;
            const titleEl = bl.querySelector('.nav-sub-title, .nav-sub2-title');
            return titleText(titleEl || bl);
        }
        // 按「 / 」或「 > 」（两侧带空格，与后端 NAV_SUBCAT_SEPS 同口径）拆层级；胶囊只显示最后一段，父级由面包屑承担。
        function splitDepth(txt) {
            const s = (txt || '').trim();
            if (!s) return [];
            return s.split(/\s+[\/>]\s+/).map(function(x) { return x.trim(); }).filter(Boolean);
        }
        function groupFromAnchor(href) {
            if (!href) return null;
            const el = document.getElementById(String(href).slice(1));
            return el && el.classList.contains('nav-cat') ? el : null;
        }
        // 只取当前一级分类下可见且带卡片的二级块;直属站块(data-collapse-id 末段为空)跳过;
        // 筛选/搜索后整块被隐藏或卡片全部藏起的块也不进胶囊,不留空壳。
        function subBlocks(groupEl) {
            if (!groupEl) return [];
            return Array.from(groupEl.querySelectorAll('.nav-sub[id^="navSub"], .nav-sub2[id^="navSub"]')).filter(function(bl) {
                const parts = String(bl.dataset.collapseId || '').split('/');
                if (parts.length < 2 || !parts[1]) return false;
                if (bl.style.display === 'none' || getComputedStyle(bl).display === 'none') return false;
                const items = bl.querySelectorAll('[data-site-item]');
                const probe = items.length ? items : bl.querySelectorAll('.site-card');
                return Array.from(probe).some(function(c) {
                    return c.style.display !== 'none' && getComputedStyle(c).display !== 'none';
                });
            });
        }
        function render(groupEl, activeHref) {
            // 重渲染 / 高亮丢失时沿用上次分组;分组本身已不存在才回退空态
            if (!groupEl && lastGroupId) groupEl = document.getElementById(lastGroupId);
            const subs = subBlocks(groupEl);
            const prevTarget = $cap.find('.nav-sub-capsule[aria-current="true"]').data('capsule-target') || '';
            $cap.empty();
            if (!subs.length) { $cap.addClass('d-none'); if (!document.getElementById(lastGroupId)) lastGroupId = ''; return; }
            subs.forEach(function(bl) {
                const full = subcatFull(bl);
                const parts = splitDepth(full);
                const short = parts.length > 1 ? parts[parts.length - 1] : parts[0];
                const $btn = $('<button type="button" class="nav-sub-capsule">')
                    .attr('data-capsule-target', bl.id)
                    .attr('title', full);
                $('<span class="nav-sub-capsule-seg"></span>').text(short || full).appendTo($btn);
                $btn.appendTo($cap);
            });
            $cap.removeClass('d-none');
            lastGroupId = groupEl ? groupEl.id : '';
            const wanted = String(activeHref || '').replace(/^#/, '');
            function isTargetId(id) {
                return String($(this).attr('data-capsule-target') || '') === id;
            }
            let $c = $cap.find('.nav-sub-capsule').filter(function() { return isTargetId.call(this, wanted); });
            if (!$c.length && wanted) {
                // 高亮落在三级叶子 / 块内锚点时，回挂到它所在的二级胶囊块
                const anchorEl = document.getElementById(wanted);
                const ownerBlock = anchorEl && anchorEl.closest
                    ? anchorEl.closest('.nav-sub[id^="navSub"], .nav-sub2[id^="navSub"]') : null;
                if (ownerBlock && ownerBlock.id) {
                    $c = $cap.find('.nav-sub-capsule').filter(function() {
                        return isTargetId.call(this, ownerBlock.id);
                    });
                }
            }
            if (!$c.length && prevTarget) {
                $c = $cap.find('.nav-sub-capsule').filter(function() {
                    return String($(this).attr('data-capsule-target') || '') === prevTarget;
                });
            }
            setCurrent($c);
            // 只横向滚动胶囊条本身，不能对胶囊调用 scrollIntoView：胶囊在页面顶部，
            // 滚到下方锚点后同步 aria-current 会把整页又拽回顶部（表现为目录点了没反应/跳回顶部）。
            if ($c.length) {
                const btn = $c[0], box = $cap[0];
                const left = btn.offsetLeft, right = left + btn.offsetWidth;
                if (left < box.scrollLeft) box.scrollLeft = left;
                else if (right > box.scrollLeft + box.clientWidth) box.scrollLeft = right - box.clientWidth;
            }
        }
        function activeGroupEl() {
            // R-19 过滤态:胶囊跟随被过滤的二级块所属大类,不被滚动 spy 的漂移高亮带空(与过滤态并存)
            const filtered = document.querySelector('.is-sub-filter-target');
            if (filtered) { const fc = filtered.closest('.nav-cat'); if (fc) return fc; }
            const a = navActiveTocLink();
            const g = groupFromAnchor(tocLinkGroupAnchor(a));
            if (g) return g;
            if (lastGroupId) { const lg = document.getElementById(lastGroupId); if (lg) return lg; }
            return document.querySelector('#navGroups > .nav-cat:not([style*="display: none"])') || null;
        }
        function syncFromSpy() {
            const a = navActiveTocLink();
            render(activeGroupEl(), a ? (a.getAttribute('href') || '') : '');
        }
        $cap.on('click', '.nav-sub-capsule', function() {
            const $c = $(this);
            setCurrent($c);
            const target = String($c.data('capsule-target') || '');
            if (!target) return;
            const bl = document.getElementById(target);
            // 折叠态先展开:摘 is-collapsed 与箭头 rot,再定位
            if (bl && bl.classList.contains('is-collapsed')) {
                bl.classList.remove('is-collapsed');
                const chev = bl.querySelector('.cheve');
                if (chev) chev.classList.remove('rot');
            }
            navScrollToAnchor(target);
            // 窄屏抽屉开着时,点胶囊定位后复用既有关闭钩子收起;桌面推开式不动
            if (window.innerWidth < 1024 && $('.nav-hub').hasClass('toc-open')) tocCloseDrawer();
        });
        syncFromSpy();
        navSpyDependentSync.push(syncFromSpy);
        // 重渲染后重跑派生:保留 aria-current,目标块已不存在则随空壳一并移除
        navGroupsMutateSync.push(syncFromSpy);
    }

    // ----- R-19 二级子页入口:前端过滤态(只看某二级块);清除恢复;与 R-13 Tabs / R-09 胶囊并存 -----
    // 纯前端:零请求、无持久化键;显隐走 .nav-hub 类名 + 块级标记类,不写内联 display,不动既有搜索/折叠样式。
    function initSubFilter() {
        const $bar = $('#navSubFilterBar');
        if (!$bar.length) return;
        const $hub = $('.nav-hub');
        const $groups = $('#navGroups');
        let activeId = '';

        function blockName(bl) {
            const titleEl = bl.querySelector('.nav-sub-title, .nav-sub2-title');
            const clone = (titleEl || bl).cloneNode(true);
            clone.querySelectorAll('.text-muted, .badge, .toc-num, [class*="count"], .nav-sub-enter').forEach(function(n) { n.remove(); });
            return clone.textContent.trim();
        }
        function catName(catEl) {
            const nm = catEl ? catEl.querySelector('.nav-cat-name') : null;
            return nm ? nm.textContent.trim() : (catEl ? String(catEl.dataset.collapseId || '') : '');
        }
        function applyFilter(bl) {
            if (!bl) return;
            activeId = bl.id;
            const cat = bl.closest('.nav-cat');
            // 折叠态先展开:摘 is-collapsed 与箭头 rot,与胶囊点击同口径
            if (bl.classList.contains('is-collapsed')) {
                bl.classList.remove('is-collapsed');
                const chev = bl.querySelector('.cheve');
                if (chev) chev.classList.remove('rot');
            }
            $groups.find('.is-sub-filter-cat').removeClass('is-sub-filter-cat');
            $groups.find('.is-sub-filter-target').removeClass('is-sub-filter-target');
            if (cat) cat.classList.add('is-sub-filter-cat');
            bl.classList.add('is-sub-filter-target');
            $bar.find('.nav-sub-filter-crumb-cat').text(catName(cat));
            $bar.find('.nav-sub-filter-crumb-sub').text(blockName(bl));
            $hub.addClass('nav-sub-filter-on');
            $bar.removeClass('d-none');
            navScrollToAnchor(bl);
        }
        function clearFilter() {
            activeId = '';
            $hub.removeClass('nav-sub-filter-on');
            $groups.find('.is-sub-filter-cat').removeClass('is-sub-filter-cat');
            $groups.find('.is-sub-filter-target').removeClass('is-sub-filter-target');
            $bar.find('.nav-sub-filter-crumb-cat').text('');
            $bar.find('.nav-sub-filter-crumb-sub').text('');
            $bar.addClass('d-none');
        }
        // 捕获阶段拦点击:先于 .nav-hub 上的 .collapsible 委托(stars-filter.js)拦截,
        // stopPropagation 阻止冒泡到折叠标题,入口按钮不触发折叠切换。
        document.addEventListener('click', function(e) {
            const btn = e.target && e.target.closest ? e.target.closest('.nav-sub-enter') : null;
            // 改名笔也带 .nav-sub-enter 的样式类,但不是「只看该二级」入口:放给它自己的委托。
            if (!btn || btn.hasAttribute('data-sub-act')) return;
            e.preventDefault();
            e.stopPropagation();
            const id = String(btn.dataset.subEnter || '');
            const bl = id ? document.getElementById(id.slice(1)) : null;
            applyFilter(bl);
        }, true);
        $bar.on('click', '.nav-sub-filter-clear', function(e) {
            e.preventDefault();
            clearFilter();
        });
        // 与 R-12 分类条 / R-13 Tabs / R-09 胶囊并存:点向过滤范围外的块时先退出过滤态,避免落到隐藏块
        $(document).on('click', '.group-tab, .nav-cat-chip, .nav-sub-capsule', function() {
            if (!activeId) return;
            const raw = String($(this).data('group-target') || $(this).data('cat-target') ||
                                $(this).data('capsule-target') || '');
            if (!raw) return;
            const target = raw.charAt(0) === '#' ? raw.slice(1) : raw;
            const bl = document.getElementById(target);
            if (bl && !bl.classList.contains('is-sub-filter-target') &&
                !bl.closest('.is-sub-filter-target')) clearFilter();
        });
    }

    // ----- R-16 加载环:只在首绘出现,固定定位不占文档流;筛选/多选/整理等本地重渲染不再闪环 -----
    function initNavLoadRing() {
        const $ring = $('#navLoadRing');
        if (!$ring.length) return;
        let hideTimer = 0;
        function hide() { $ring.addClass('d-none'); }
        function hideOnReady() { if (hideTimer) clearTimeout(hideTimer); hideTimer = setTimeout(hide, 120); }
        $ring.removeClass('d-none');
        if (document.readyState === 'complete') hideOnReady();
        else {
            window.addEventListener('load', hideOnReady, { once: true });
            setTimeout(hideOnReady, 2500);   // 外链图标卡住 load 时兜底收起，避免一直转圈
        }
        // 既有筛选 / 排序 / 标签重渲染只回写卡片内联 display(本地 DOM,不走网络);
        // 观察器只负责跑派生视图同步，不再因为每次 DOM 变化反复显示/隐藏加载环。
        if (window.MutationObserver) {
            const groups = document.getElementById('navGroups');
            if (groups) {
                new MutationObserver(function() {
                    navGroupsMutateSync.forEach(function(fn) { if (typeof fn === 'function') fn(); });
                }).observe(groups, { attributes: true, attributeFilter: ['style'], childList: true, subtree: true });
            }
        }
    }

    // 卡片简介:数据里常见「Anthropic 对话,当前…」这种中文后接半角逗号的写法,
    // 展示时统一成「 · 」;只动中文后紧跟内容的逗号,英文逗号/千分位不碰。
    function navTidyDescriptions(root) {
        // 只看还没处理过的简介:懒加载/筛选时 MutationObserver 会频繁触发,全量扫描 2000 张卡没有必要。
        $(root || document).find('.site-desc:not([data-nav-pretty-desc]), .site-meta:not([data-nav-pretty-desc])').each(function() {
            const $el = $(this);
            const raw = $el.text();
            const pretty = raw.replace(/([\u4e00-\u9fff]),\s*(?=\S)/g, '$1 · ');
            if (pretty !== raw) $el.text(pretty);
            $el.attr('data-nav-pretty-desc', '1');
        });
    }
    navTidyDescriptions();
    navGroupsMutateSync.push(function() { navTidyDescriptions(); });

    // ----- R-16 开发态测试钩子:仅 ?navTest=1 挂载;无网络请求、不写存储、无参数访问零差异 -----
    function initP1TestHooks() {
        if (!/[?&]navTest=1(&|$)/.test(location.search)) return;
        const $ring = $('#navLoadRing');
        let emptySnapshot = null;
        window.NavP1TestHooks = {
            showRing: function() { $ring.removeClass('d-none'); },
            hideRing: function() { $ring.addClass('d-none'); },
            forceEmpty: function(on) {
                const $groups = $('#navGroups > .nav-cat');
                if (on) {
                    emptySnapshot = $groups.map(function() { return this.style.display; }).get();
                    $groups.css('display', 'none');
                    $('#navNoResult').removeClass('d-none');
                } else {
                    if (emptySnapshot) {
                        $groups.each(function(i) { this.style.display = emptySnapshot[i] || ''; });
                        emptySnapshot = null;
                    }
                    $('#navNoResult').addClass('d-none');
                }
            }
        };
    }

    // 目录 spy active 变化的唯一观察口:一个 MutationObserver 驱动上面三个派生视图,
    // 不另起滚动监听、不重复算高亮。
    function initSpyDependentSync() {
        const toc = document.getElementById('navToc');
        if (!toc) return;
        function runAll() { navSpyDependentSync.forEach(function(fn) { if (typeof fn === 'function') fn(); }); }
        if (window.MutationObserver) {
            new MutationObserver(runAll).observe(toc, { subtree: true, attributes: true, attributeFilter: ['class'] });
        }
    }

    // 左侧目录点击跳转：统一处理折叠块展开、二级筛选清理、懒加载分类等待与移动抽屉关闭。
    // 2026-12-19 修复“点了没反应”：先立刻滚到已存在的目标（或懒分类标题）给出反馈，
    // 只补拉目标所在分类，不再等它上方所有懒分类串行加载完才动；拉完再精确校正到二级/三级。
    (function initTocJump() {
        const toc = document.getElementById('navToc');
        if (!toc) return;
        let jumpSeq = 0;
        let pendingJump = null;   // {href, catId, at}: 落点后 1.5s 内其它懒分类补齐引起位移时拉回目标
        function clearPendingJump() { pendingJump = null; }
        function resolvePendingTarget(p) {
            if (!p) return null;
            try { return document.querySelector(p.href); } catch (err) {}
            return p.catId ? document.getElementById(p.catId) : null;
        }
        function schedulePendingRealign() {
            const p = pendingJump;
            if (!p) return;
            requestAnimationFrame(function() {
                if (pendingJump !== p) return;
                const t = resolvePendingTarget(p);
                if (t) scrollToTarget(t, p.href);
            });
        }
        document.addEventListener('nav:category-loaded', function() {
            if (!pendingJump) return;
            // 懒加载可能因骨架压缩被 IO 成批触发：只要还在连续补齐，窗口就顺延，直到布局稳定。
            if (Date.now() - pendingJump.at > 5000) { pendingJump = null; return; }
            pendingJump.at = Date.now();
            schedulePendingRealign();
        });
        // 用户自己开始滚轮/触摸/按键滚动时立刻放手，不能和用户抢滚动。
        ['wheel', 'touchmove'].forEach(function(evt) {
            window.addEventListener(evt, clearPendingJump, { passive: true });
        });
        document.addEventListener('keydown', function(e) {
            if (/^(ArrowUp|ArrowDown|PageUp|PageDown|Home|End| )$/.test(e.key)) clearPendingJump();
        });
        // 跳转只临时展开祖先，不写回 navCollapsed 折叠偏好（与胶囊/二级筛选的临时展开同口径）。
        function revealAncestors(el) {
            let node = el ? el.parentElement : null;
            while (node) {
                if (node.matches && node.matches('[data-collapse-id]') && node.classList.contains('is-collapsed')) {
                    node.classList.remove('is-collapsed');
                    const head = node.querySelector(':scope > .collapsible');
                    if (head) {
                        const cheve = head.querySelector(':scope > .cheve');
                        if (cheve) cheve.classList.remove('rot');
                        head.setAttribute('aria-expanded', 'true');
                    }
                }
                node = node.parentElement;
            }
        }
        function clearSubFilter() {
            const hub = document.querySelector('.nav-hub');
            if (!hub || !hub.classList.contains('nav-sub-filter-on')) return;
            const btn = document.querySelector('#navSubFilterBar .nav-sub-filter-clear');
            if (btn) btn.click();
        }
        function closeMobileToc() {
            if (!toc.classList.contains('show') && !toc.classList.contains('showing')) return false;
            try {
                if (window.bootstrap && window.bootstrap.Offcanvas) {
                    const inst = window.bootstrap.Offcanvas.getInstance(toc)
                        || window.bootstrap.Offcanvas.getOrCreateInstance(toc);
                    inst.hide();
                    return true;
                }
            } catch (e) {}
            return false;
        }
        function scrollToTarget(target, href) {
            target.scrollIntoView({ block: 'start' });   // 立即到位;超长页平滑滚动要等很久
            if (window.history && history.replaceState) {
                try { history.replaceState(null, '', href); } catch (e) {}
            } else {
                location.hash = href;
            }
            if (typeof window.navTocSpyRefresh === 'function') {
                requestAnimationFrame(window.navTocSpyRefresh);
            }
        }
        function go(target, href) {
            if (!target) return;
            clearSubFilter();
            revealAncestors(target);
            const bridge = window.NavSitesBridge || {};
            const hub = document.querySelector('.nav-hub');
            const main = document.querySelector('.nav-main');
            let closingPush = false;
            // ≥1024 是推开式抽屉，点目录不收起，免得打断连续浏览（与 nav-sites.js 里的收起条件一致）。
            if (window.innerWidth < 1024 && typeof bridge.tocCloseDrawer === 'function') {
                closingPush = !!(hub && main && hub.classList.contains('toc-drawer') && hub.classList.contains('toc-open'));
                bridge.tocCloseDrawer();
            }
            const willCloseMobile = closeMobileToc();
            const jump = function() {
                requestAnimationFrame(function() { scrollToTarget(target, href); });
            };
            jump();
            // 抽屉收起时 Bootstrap 才解锁 body;落下后再补跳一次,防止第一次被滚动锁吃掉。
            if (willCloseMobile) toc.addEventListener('hidden.bs.offcanvas', jump, { once: true });
            // 窄桌面收抽屉时 .nav-main 的 margin-left 有 .22s 过渡，重排后落点会偏：过渡结束再对齐一次。
            if (closingPush && main) {
                let aligned = false;
                const p0 = pendingJump;
                const realign = function() {
                    if (aligned) return;
                    aligned = true;
                    main.removeEventListener('transitionend', onEnd);
                    clearTimeout(timer);
                    if (p0 && pendingJump !== p0) return;   // 用户滚动了或又点了别处，不抢滚动
                    requestAnimationFrame(function() {
                        if (p0 && pendingJump !== p0) return;
                        const t = p0 ? resolvePendingTarget(p0) : target;
                        if (t) scrollToTarget(t, p0 ? p0.href : href);
                    });
                };
                const onEnd = function(e) {
                    if (e.target === main && e.propertyName === 'margin-left') realign();
                };
                main.addEventListener('transitionend', onEnd);
                const timer = setTimeout(realign, 320);
            }
        }
        document.addEventListener('click', function(e) {
            const a = e.target && e.target.closest ? e.target.closest('#navToc .toc-scroll a[href^="#"]') : null;
            if (!a) return;
            const href = a.getAttribute('href') || '';
            if (!href || href === '#') return;
            let target = null;
            try { target = document.querySelector(href); } catch (err) { target = null; }
            const m = /^#navSub(?:U)?(\d+)(?:_|$)/.exec(href);
            const cat = m ? document.getElementById('navCat' + m[1]) : null;
            if (!target && !cat) return;   // 无效锚点/区块已隐藏：交回浏览器默认行为
            e.preventDefault();
            const seq = ++jumpSeq;
            const host = target ? (target.closest('.nav-cat') || target) : cat;
            const lazy = window.navLazy;
            const pause = lazy && typeof lazy.pauseAutoLoad === 'function' ? lazy.pauseAutoLoad : null;
            const resume = function() { if (pause) pause(false); };
            pendingJump = { href: href, catId: cat ? cat.id : '', at: Date.now() };
            if (pause) pause(true);   // 跳转期间不让 IO 因骨架压缩把相邻分类一起灌进来
            // 第一步：能滚就先滚（目标存在用目标；目标在懒分类里先用分类标题接住点击）。
            go(target || cat || host, href);
            if (!host || !lazy || typeof lazy.loadCategory !== 'function') { resume(); return; }
            const hostCat = host.classList && host.classList.contains('nav-cat')
                ? host : (host.closest ? host.closest('.nav-cat') : null);
            if (!hostCat || !hostCat.hasAttribute('data-lazy-cat')) {
                setTimeout(resume, 120);
                return;
            }
            // 第二步：只拉目标分类；完成后若点击的是子分类且目标已出现，再精确对齐一次。
            let p;
            try { p = lazy.loadCategory(hostCat); } catch (err) { p = Promise.resolve(); }
            Promise.resolve(p).catch(function() {}).then(function() {
                if (seq !== jumpSeq) { resume(); return; }
                let t = null;
                try { t = document.querySelector(href); } catch (err) { t = null; }
                go(t || hostCat, href);
                requestAnimationFrame(function() { setTimeout(resume, 40); });
            });
        }, true);
    })();

    // 初始化链尾部接入(时机与 initPresetSync 同级;DOM 未落地时各 init 内部按选择器长度空转)
    initCatStrip();
    initGroupTabs();
    initSubCapsule();
    initSubFilter();
    initNavLoadRing();
    initP1TestHooks();
    initSpyDependentSync();
    // 供设置面板「显示内置网站」开关调用:可见分组数变了,两套分类导航重算显隐
    window.navRefreshCatNav = function() {
        navCatNavRefreshHooks.forEach(function(fn) { try { fn(); } catch (e) {} });
        if (window.navSyncBuiltinTip) window.navSyncBuiltinTip();
    };

    // ===== D7 多选模式行为层：按 .ms-sel 实时计数；0 项禁用操作并同步 aria-disabled；全选标范围，>10 项经 navConfirm 二次确认 =====
    (function initBulkBehavior() {
        const ACTION_BTNS = ['#navMsGoOpen', '#navMsGoStar', '#navMsGoDel', '#navMsGoCopy',
            '#navMsGoCat', '#navMsGoTags', '#navMsGoArch'];
        let barObserver = null;
        let programmaticAll = false;
        let syncingBar = false;   // 防重入:观察器回调里改文案/属性会再触发回调,守卫断掉循环

        function selCount() { return document.querySelectorAll('.nav-hub .ms-sel').length; }
        function visibleCount() {
            return Array.prototype.filter.call(
                document.querySelectorAll('.nav-hub [data-site-item][data-id]'),
                function (c) { return c.offsetParent !== null; }
            ).length;
        }
        // 写前比对:先读回当前 DOM 值,相等直接 return,避免同值重写触发
        // #navMsBar 子树 childList 观察器再次回调形成自激循环(D7 修法①,非时间窗去重)。
        function setTextIfChanged($el, text) {
            if (!$el || !$el.length) return false;
            if ($el[0].textContent === text) return false;
            $el[0].textContent = text;
            return true;
        }
        function setAttrIfChanged($el, name, val) {
            if (!$el || !$el.length) return false;
            const el = $el[0];
            const want = val == null ? null : String(val);
            if (el.getAttribute(name) === want) return false;
            if (want == null) el.removeAttribute(name); else el.setAttribute(name, want);
            return true;
        }
        function setPropIfChanged($el, name, val) {
            if (!$el || !$el.length) return false;
            if ($el.prop(name) === val) return false;
            $el.prop(name, val);
            return true;
        }
        function syncBar() {
            const $bar = $('#navMsBar');
            if (!$bar.length || syncingBar) return;
            syncingBar = true;
            try {
            const n = selCount();
            const $label = $bar.find('b.small');
            setTextIfChanged($label, T('tip.n-selected', { n: n }, '已选 {n} 项'));
            const $all = $bar.find('#navMsGoAll');
            setTextIfChanged($all, T('tip.select-all-visible', null, '全选当前可见') + T('tip.n', { n: visibleCount() }, '（{n} 项）'));
            const disabled = n === 0;
            ACTION_BTNS.forEach(function (sel) {
                const $b = $bar.find(sel);
                if (!$b.length) return;
                setPropIfChanged($b, 'disabled', disabled);
                setAttrIfChanged($b, 'aria-disabled', disabled ? 'true' : 'false');
            });
            if (window.MutationObserver && !barObserver) {
                barObserver = new MutationObserver(syncBar);
                barObserver.observe($bar[0], { childList: true, subtree: true });
            }
            } finally { syncingBar = false; }
        }
    // 全选 >10 项二次确认;确认后用程序点击放行,避免再次进确认框。
        document.addEventListener('click', function (e) {
            const $all = e.target.closest ? e.target.closest('#navMsGoAll') : null;
            if (!$all) return;
            if (programmaticAll) { programmaticAll = false; return; }
            const n = visibleCount();
            if (n <= 10) return;
            e.preventDefault();
            e.stopPropagation();
            window.navConfirm({
                title: T('tip.select-n-sites-at-once', { n: n }, '一次选中 {n} 个站点？'),
                body: T('nav.bulk-select-body', { n: n }, '当前可见结果共 {n} 个站点,全选后可批量打开 / 收藏 / 分类 / 删除。'),
                confirmLabel: T('tip.select-all', null, '全选'),
                onOk: function () { programmaticAll = true; $all.click(); }
            });
        }, true);
        // 勾选/取消后同步按钮态与计数(委托在 document,卡片与复选框都走得到)
        document.addEventListener('click', function () { requestAnimationFrame(syncBar); }, true);
        document.addEventListener('change', function () { requestAnimationFrame(syncBar); }, true);

        // 顶栏多选按钮:active / aria-pressed / aria-label 与 body.bulk-mode 同步
        function syncToggle() {
            const btn = document.getElementById('navBulkToggle');
            if (!btn) return;
            const on = document.body.classList.contains('bulk-mode');
            btn.classList.toggle('active', on);
            btn.setAttribute('aria-pressed', on ? 'true' : 'false');
            btn.setAttribute('aria-label', on ? T('tip.exit-multi-select', null, '退出多选模式') : T('tip.multi-select-2', null, '批量选择'));
        }
        if (window.MutationObserver) {
            new MutationObserver(syncToggle).observe(document.body,
                { attributes: true, attributeFilter: ['class'] });
        }

        // #11:并入而非覆盖 batch.js / nav-guest-batch.js 挂到同一对象的 enter/exit/isActive/
        // count/render/selectAll;这里只补视图侧的计数与同步辅助。
        window.navBulk = Object.assign(window.navBulk || {}, {
            // count 由两端闭包各自派生(主人 sel.size / 访客选中表),此处不覆盖
            visibleCount: visibleCount,
            syncBar: syncBar,
            syncToggle: syncToggle,
            // 访客内联工具条:按钮文案与多选状态保持一致(靠右布局归 CSS)
            toggleLabel: function (btn, active) {
                if (!btn) return;
                btn.textContent = active ? T('tip.exit-multi-select-2', null, '退出多选') : T('menu.select', null, '多选');
                btn.classList.toggle('active', !!active);
            },
            confirmBulkSelect: function (n) {
                return window.navConfirm({
                    title: T('tip.select-n-sites-at-once', { n: n }, '一次选中 {n} 个站点？'),
                    body: T('nav.bulk-select-body-short', null, '全选后可批量打开 / 收藏 / 分类 / 删除。'),
                    confirmLabel: T('tip.select-all', null, '全选')
                });
            }
        });
    })();});
    /* 顶栏下拉点完条目即收：垫片只在点菜单外才关，一次性动作后还浮着会挡操作。 */
    document.addEventListener('click', function (e) {
        const item = e.target.closest('.nav-bar .dropdown-menu .dropdown-item');
        if (!item) return;
        const menu = item.closest('.dropdown-menu');
        if (!menu) return;
        // 走 shim 的 closeMenu:派发 hide/hidden、清 portal 标记并复位 aria-expanded(2026-12-26)
        const toggle = menu._uiToggle;
        if (window.bootstrap && bootstrap.Dropdown && toggle) {
            bootstrap.Dropdown.getOrCreateInstance(toggle).hide();
            return;
        }
        menu.classList.remove('show');
        if (toggle) toggle.setAttribute('aria-expanded', 'false');
    }, false);
