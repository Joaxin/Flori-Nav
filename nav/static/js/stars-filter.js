/* 星标 / 最近使用 / 站内过滤索引 / 键盘导航 / 拖拽排序。
   ⚠️ 本文件定义并通过 window 暴露 navLsGet/navLsSet/navCardInfo/renderNavStars/navTouchRecent，必须早于 pet.js 加载；
   URL 读 #navStarsUrls；对外还有 navApplyFilter/navFilterHits/renderNavRecent。 */
jQuery(function ($) {
    'use strict';
    const csrf = window.navCsrf, showToast = window.navToast;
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
    const SF_URLS = (() => { try { return JSON.parse(document.getElementById('navStarsUrls').textContent) || {}; } catch (e) { return {}; } })();
    const AI_URLS = (() => { try { return JSON.parse(document.getElementById('navAiUrls').textContent) || {}; } catch (e) { return {}; } })();
    // 整页缓存命中时卡片上的点击统计可能是渲染那一刻的旧值;首屏先用 #navClickStats
    // 注入的最新值回写 data-clicks / data-usage / data-last-click,排序、热力、
    // 搜索索引都以回写后的值为准(索引首次构建在下面的过滤/排序路径里,早于此执行)。
    (function applyServerClickStats() {
        let stats = null;
        try {
            const el = document.getElementById('navClickStats');
            if (el) stats = JSON.parse(el.textContent || '{}');
        } catch (e) { stats = null; }
        if (!stats) return;
        document.querySelectorAll('[data-site-item][data-id]').forEach(function(wrap) {
            const rec = stats[String(wrap.getAttribute('data-id'))];
            if (!rec) return;
            if (rec.c != null) wrap.setAttribute('data-clicks', String(rec.c));
            if (rec.u != null) wrap.setAttribute('data-usage', String(rec.u));
            if (rec.t != null) wrap.setAttribute('data-last-click', String(rec.t));
        });
    })();
    // 一次页面生命周期内记下加载失败的 favicon;星标/最近每次重绘先查这里,
    // 不再对同一个坏地址反复发请求、反复走 onerror。
    const navFavBad = Object.create(null);
    window.navFavIsFailed = function(url) { return !!navFavBad[String(url || '')]; };
    // ===== 星标 / 最近使用 / 键盘导航 / 拖拽排序 =====
    // 星标和最近全部只存本机 localStorage;只有"卡片顺序"提交服务端(NavSite.order)
    function navLsGet(k) { try { const v = JSON.parse(window.navStorageGet(k)); return Array.isArray(v) ? v : []; } catch (e) { return []; } }
    // 写也兜一层:隐私模式/配额满时 setItem 会抛,不接住会中断调用它的点击处理
    function navLsSet(k, v) {
        try { localStorage.setItem(k, JSON.stringify(v)); return true; }
        catch (e) { return false; }
    }
    window.navLsGet = navLsGet; window.navLsSet = navLsSet;   // pet.js 取用
    const NAV_RECENT_MAX = 12;
    function navCardInfo(url) {
        let info = null;
        $('.nav-hub [data-site-item][data-url]').each(function() {
            if (String(this.getAttribute('data-url')) === url) {
                info = { name: String(this.getAttribute('data-name') || url), url: url,
                         fav: $(this).find('.site-fav').attr('src') || '' };
                return false;
            }
        });
        return info;
    }
    function navRenderMini($sec, $row, urls, kind) {
        const items = [];
        urls.forEach(function(u) { const info = navCardInfo(u); if (info) items.push(info); });
        $row.empty();
        if (!items.length) { $sec.addClass('d-none'); return; }
        $sec.removeClass('d-none');
        // 先在离屏 fragment 里拼好,最后只写一次 DOM;逐条 appendTo 活节点会让每张 chip 都触发一次布局。
        const frag = document.createDocumentFragment();
        items.forEach(function(en) {
            const $a = $('<a class="nav-chip">').attr('href', en.url)
                .attr('target', '_blank').attr('rel', 'noopener noreferrer').attr('title', en.url);
            if (en.fav && !window.navFavIsFailed(en.fav)) {
                $('<img>').attr('src', en.fav).attr('loading', 'lazy').attr('decoding', 'async').attr('alt', '')
                    .attr('data-name', en.name)
                    .on('error', function() {
                        if (window.navFavFail) window.navFavFail(this); else this.remove();
                    })
                    .appendTo($a);
            } else {
                $(en.url.indexOf('/nav/tools/') === 0 ? '<i class="fas fa-wrench acc-ico"></i>' : '<i class="fas fa-globe"></i>').appendTo($a);
            }
            $('<span class="chip-name">').text(en.name).appendTo($a);
            $('<button type="button" class="chip-x">×</button>')
                .attr('title', kind === 'star' ? T('tip.unstar', null, '取消星标') : T('sf.remove-from-list', null, '从列表移除'))
                .attr('data-kind', kind).attr('data-url', en.url).appendTo($a);
            frag.appendChild($a[0]);
        });
        $row.append(frag);
        if (window.navApplyOpenMode) window.navApplyOpenMode($row[0]);
        navMarkMiniOverflow($row);
    }
    function navMarkMiniOverflow($row) {
        const el = $row && $row[0];
        if (!el) return;
        requestAnimationFrame(function() {
            if (!el.isConnected) return;
            $row.toggleClass('is-overflow', el.scrollWidth > el.clientWidth + 1);
        });
    }
    function renderNavStars() { navRenderMini($('#navStarSec'), $('#navStarRow'), navLsGet('navStars'), 'star'); }
    window.navCardInfo = navCardInfo; window.renderNavStars = renderNavStars; window.navTouchRecent = navTouchRecent;   // pet.js 取用
    window.syncStarButtons = syncStarButtons;   // 批量收藏后刷新星标状态(函数声明已提升,此处赋值即可)
    window.navSyncStarButtons = syncStarButtons;   // 懒加载插入卡片后补星标状态
    // 多标签同步(2026-12-27):别的标签改了星标/最近使用,这边收到 storage 立刻重绘,别拿旧状态再写回把对方改动盖掉
    window.addEventListener('storage', function(e) {
        if (e.key === 'navStars') { syncStarButtons(); renderNavStars(); }
        else if (e.key === 'navRecent') { renderNavRecent(); }
    });
    $(window).on('resize', function() {
        $('.nav-mini-row').each(function() { navMarkMiniOverflow($(this)); });
    });
    function renderNavRecent() {
        if (window.navStorageGet('navShowRecent') === '0') { $('#navRecentSec').addClass('d-none'); return; }
        navRenderMini($('#navRecentSec'), $('#navRecentRow'),
                      navLsGet('navRecent').slice(0, NAV_RECENT_MAX).map(x => x.url), 'recent');
    }
    function navTouchRecent(url) {
        const prev = navLsGet('navRecent');
        const hit = prev.find(x => x && x.url === url);
        const list = prev.filter(x => x && x.url !== url);
        list.unshift({ url: url, ts: Date.now(), n: ((hit && hit.n) || 0) + 1 });
        navLsSet('navRecent', list.slice(0, 40));
        renderNavRecent();
        if (window.NavSync) window.NavSync.push();
    }
    // 点卡片记一次"最近使用"(星标/编辑/删除按钮都 stopPropagation,不会误记)
    $('.nav-hub').on('click', '[data-site-item] a.site-card', function() {
        const u = $(this).closest('[data-site-item]').attr('data-url');
        if (u) navTouchRecent(String(u));
    });

    // ===== 点击统计埋点(2026-12-31 前移到首屏脚本;原在延迟加载的 find-ai.js,快点会丢统计) =====
    // ⚠️ 属性名必须与 _nav_site_card.html 一致，改动需同步 NavClickStatTests。
    document.addEventListener('click', function(ev) {
        const a = ev.target.closest('a.site-card');
        if (!a) return;
        if (ev.target.closest('.site-star, .site-edit, .site-del')) return;
        const href = a.getAttribute('href');
        if (!href || href === '#') return;   // 弹子页选择器的卡片不计
        const wrap = a.closest('[data-site-item]');
        if (!wrap) return;
        const sid = Number(wrap.getAttribute('data-id'));
        if (!sid) return;                    // HTML 工具卡无 data-id,不计数
        const prevClicks = Number(wrap.dataset.clicks) || 0;
        const prevUsage = Number(wrap.dataset.usage) || 0;
        wrap.dataset.clicks = prevClicks + 1;
        // 先本地立即更新 Frecency 分（老数据 usage=0 时按 click_count 为基数），后端返回后再校准
        wrap.dataset.usage = (prevUsage > 0 ? prevUsage : prevClicks) + 1;
        wrap.dataset.lastClick = String(Math.floor(Date.now() / 1000));
        if (window.navRefreshSiteStats) window.navRefreshSiteStats(wrap);
        if (AI_URLS.click) {
            $.ajax({
                url: AI_URLS.click, method: 'POST', contentType: 'application/json', timeout: 15000,
                headers: { 'X-CSRFToken': csrf() },
                data: JSON.stringify({ id: sid }),
                success: function(d) {
                    if (d && d.status === 'ok') {
                        if (d.usage_score != null) wrap.dataset.usage = String(d.usage_score);
                        if (d.last_click_at) wrap.dataset.lastClick = String(d.last_click_at);
                        if (window.navRefreshSiteStats) window.navRefreshSiteStats(wrap);
                        if (window.navStorageGet('navSortMode') === 'usage' && window.navApplySiteSort) {
                            window.navApplySiteSort('usage');
                        }
                    }
                },
                error: function() {}
            });
        }
        if (window.navApplyClickHeat) navApplyClickHeat();   // 点击热力跟着点亮
        if (window.navStorageGet('navSortMode') === 'usage' && window.navApplySiteSort) {
            window.navApplySiteSort('usage');
        }
    }, true);
    $('.nav-mini-row').on('click', 'a.nav-chip', function() {
        const u = $(this).attr('href');
        if (u) navTouchRecent(u);
    });
    $('.nav-mini-row').on('click', '.chip-x', function(e) {
        e.preventDefault(); e.stopPropagation();
        const url = String($(this).attr('data-url') || '');
        if ($(this).attr('data-kind') === 'star') {
            navLsSet('navStars', navLsGet('navStars').filter(u => u !== url));
            syncStarButtons(); renderNavStars();
        } else {
            navLsSet('navRecent', navLsGet('navRecent').filter(x => x && x.url !== url));
            renderNavRecent();
        }
        if (window.NavSync) window.NavSync.push();
    });
    function syncStarButtons() {
        const s = new Set(navLsGet('navStars'));
        $('.site-star').each(function() {
            const on = s.has(String($(this).attr('data-url') || ''));
            $(this).toggleClass('on', on);
            $(this).children('i').attr('class', on ? 'fas fa-star' : 'far fa-star');
            // 悬停提示跟着状态走:没收藏时「加入」,收藏后「取消」
            $(this).attr('data-tip', on ? T('sf.unfavorite', null, '取消收藏') : T('nav.favorite_tool', null, '加入常用收藏'))
                   .attr('aria-label', on ? T('sf.unfavorite', null, '取消收藏') : T('nav.favorite_tool', null, '加入常用收藏'));
        });
    }
    $('.nav-hub').on('click', '.site-star', function(e) {
        e.preventDefault(); e.stopPropagation();
        const url = String($(this).attr('data-url') || '');
        if (!url) return;
        const stars = navLsGet('navStars');
        const on = stars.indexOf(url) >= 0;
        navLsSet('navStars', on ? stars.filter(u => u !== url) : stars.concat([url]));
        syncStarButtons(); renderNavStars();
        if (window.NavSync) window.NavSync.push();
        showToast(on ? T('sf.star-removed', null, '已取消星标') : T('sf.starred-pinned', null, '已星标,置顶显示'));
    });
    // 设置:「最近使用」行显隐(默认可见)
    const recentVisOn = window.navStorageGet('navShowRecent') !== '0';
    $('#setShowRecent').prop('checked', recentVisOn);
    $('#setShowRecent').on('change', function() {
        try { localStorage.setItem('navShowRecent', this.checked ? '1' : '0'); } catch (e) {}
        renderNavRecent();
        if (window.NavSync) window.NavSync.push();
    });

    // 键盘:Ctrl/Cmd+K 或 / 聚焦搜索(大框为主入口);搜索框内 ↑↓ 在结果间移动,Enter 打开
    let navKbIdx = -1;
    function navVisibleCards() { return $('.nav-hub [data-site-item]:visible').children('a.site-card'); }
    function navKbMove(step) {
        const $cards = navVisibleCards();
        if (!$cards.length) return;
        $('.site-card.kb-sel').removeClass('kb-sel');
        navKbIdx = (navKbIdx + step + $cards.length) % $cards.length;
        const el = $cards[navKbIdx];
        el.classList.add('kb-sel');
        el.scrollIntoView({ block: 'nearest' });
    }
    // 2026-12-16:快捷键配置统一走 window.navHotkeys(设置 → 快捷键 可开关 / 改键);
    // 未加载时按默认键兜底,保证旧行为不断。
    $(document).on('keydown', function(e) {
        const tag = (e.target.tagName || '').toLowerCase();
        const typing = tag === 'input' || tag === 'textarea' || tag === 'select' || e.target.isContentEditable;
        if (e.key === 'Escape') { $('.site-card.kb-sel').removeClass('kb-sel'); navKbIdx = -1; return; }
        const hk = window.navHotkeys;
        const cmdHit = hk ? hk.match('command', e)
            : ((e.key === 'k' || e.key === 'K') && (e.ctrlKey || e.metaKey));
        const searchHit = hk ? hk.match('focusSearch', e) : (e.key === '/');
        if (cmdHit) {
            // 命令面板已加载时由 nav-cmd.js 的捕获监听先接管;这里只是懒加载没到之前的退路
            e.preventDefault(); $('#navEngineQ').trigger('focus').select();
        } else if (searchHit && !typing) {
            e.preventDefault(); $('#navEngineQ').trigger('focus');
        }
    });
    // ↑↓ 选卡 / Enter 打开(2026-11-14 清理):
    //   · 删掉 `#navSearch` 上的 keydown —— 它在模板里是 type="hidden",永远拿不到焦点,是顶栏搜索框的遗留;
    //   · `#navEngineQ` 的 input 处理器原来注册了两遍,内容完全一样,保留一份。
    $('#navEngineQ').on('keydown', function(e) {
        // 输入法候选窗开着时 ↑↓ 是选字、Enter 是确认候选词,不能被这里抢走
        if (e.isComposing || e.keyCode === 229) return;
        navFlushFilter();
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            if (!navVisibleCards().length) return;   // 无站内匹配,让光标自由移动
            e.preventDefault(); navKbMove(e.key === 'ArrowDown' ? 1 : -1);
        } else if (e.key === 'Enter' && !e.shiftKey && navKbIdx >= 0) {
            // Shift+Enter 留给引擎「三开」(nav-sites-search.js),别同时把选中的卡片也打开(2026-12-26)
            const $cards = navVisibleCards();
            if (!$cards.length) return;
            e.preventDefault();   // 已选中站内卡片:打开它,不做全网搜索
            ($cards[navKbIdx] || $cards[0]).click();
        }
    });
    $('#navEngineQ').on('input', function() {
        navKbIdx = -1; $('.site-card.kb-sel').removeClass('kb-sel');
    });

    // 拖拽排序:开关打开才能拖;拖完出现保存条,点保存才提交(与分类排序同款交互)
    function setNavDrag(on) {
        $('.nav-hub').toggleClass('drag-on', on);
        // 拖拽句柄必须是卡片本体(.site-card-box),不能是外层栅格列:
        // 列里包着 <a>,链接默认可拖,先起的是"拖链接"而不是"拖卡片",于是拖不动(2026-11-12)。
        $('[data-site-item][data-id]').each(function () {
            const box = this.querySelector('.site-card-box');
            if (box) box.setAttribute('draggable', on ? 'true' : 'false');
            else this.setAttribute('draggable', on ? 'true' : 'false');
        });
    }
    // 卡片拖拽已退役(2026-11-12):3000 站点时整页重排成本过高,改用右键菜单的单条排序。
    // 代码保留但不再启用;分类拖拽(设置 → 分类)不受影响。
    setNavDrag(false);
    let $dragSrc = null;
    let navTocMoved = false;   // 本次拖拽落在了目录上(换分类),跳过排序保存条
    // 拖拽即存(2026-11-10):拖完松手自动保存,不再要求点「保存排序」。
    // 快照 + 定时器放在外面:连续拖动只发一次请求,失败了按快照把 DOM 顺序还原。
    let navOrderSnapshot = [];
    let navOrderTimer = 0;
    function navCollectOrderIds() {
        const ids = [];
        $('.nav-hub [data-site-item][data-id]').each(function() {
            const n = parseInt(this.getAttribute('data-id'), 10);
            if (n) ids.push(n);
        });
        return ids;
    }
    function navApplyOrderIds(ids) {   // 只在自己的父节点内重排,不跨分类搬卡片
        const byId = {};
        $('.nav-hub [data-site-item][data-id]').each(function() {
            byId[String(this.getAttribute('data-id'))] = this;
        });
        ids.forEach(function(id) {
            const el = byId[String(id)];
            if (el && el.parentNode) el.parentNode.appendChild(el);
        });
    }
    function navSaveSiteOrder(opts) {
        opts = opts || {};
        // 「按常用度/名称/最近添加」是用 appendChild 改的真 DOM 顺序,存下去会把当前视图顺序当手工顺序
        if (navSortModeGet() !== 'default') {
            if (!opts.silent) showToast(T('sf.sort-mode-block-save', null, '当前按常用度显示，先关掉这个开关再保存顺序'));
            return;
        }
        const ids = navCollectOrderIds();
        if (!ids.length) return;
        $.ajax({
            url: SF_URLS.siteOrder, method: 'POST', contentType: 'application/json', timeout: 15000,
            headers: { 'X-CSRFToken': csrf() },
            data: JSON.stringify({ order: ids }),
            success: function() {
                if (!opts.silent) showToast(T('sf.order-saved', null, '顺序已保存'));
            },
            error: function() {
                if (opts.snapshot && opts.snapshot.length) {
                    navApplyOrderIds(opts.snapshot);
                    showToast(T('sf.save-failed-order-restored', null, '保存失败，顺序已恢复'));
                } else {
                    showToast(T('sf.save-failed-please-retry', null, '保存失败，请重试'));
                }
            }
        });
    }
    // 拖拽收尾统一走这里:dragend 没送到(源节点被重渲染移除)时也能把目录高亮/drag-armed 清干净(2026-12-26)
    function resetNavDrag() {
        $('.drag-src').removeClass('drag-src');
        $('#navToc').removeClass('drag-armed');
        $('#navToc .drop-target').removeClass('drop-target');
        $dragSrc = null;
        window.navDragSrcEl = null;
    }
    $('.nav-hub').on('dragstart', '[data-site-item][data-id]', function(e) {
        if (!$('.nav-hub').hasClass('drag-on')) { e.preventDefault(); return; }
        if ($dragSrc) resetNavDrag();   // 上一次拖拽没收尾的残留先清掉
        navOrderSnapshot = navCollectOrderIds();   // 拖之前的样子,保存失败要能退回去
        // pet.js 要把卡片拖到桌宠上星标,但它够不到这里的闭包变量(之前直接写 $dragSrc,
        // 每次拖拽都抛 ReferenceError,功能从上线起就是坏的)。这里挂一个显式句柄给它。
        window.navDragSrcEl = this;
        $dragSrc = $(this).addClass('drag-src');
        $('#navToc').addClass('drag-armed');   // 目录进入"可接卡片换分类"状态
        try {
            e.originalEvent.dataTransfer.effectAllowed = 'move';
            e.originalEvent.dataTransfer.setData('text/plain', String(this.getAttribute('data-id')));
        } catch (err) { /* IE 兜底,拖拽本身不依赖 */ }
    });
    // dragover 每秒会触发几十上百次,每次都搬 DOM 会强制重排 —— 卡片一多就"拖起来很卡"。
    // 改成每帧最多搬一次,并把最后一次位置记下来在 rAF 里执行。
    let navDragRaf = 0;
    let navDragLast = null;
    $('.nav-hub').on('dragover', '[data-site-item][data-id]', function(e) {
        if ($dragSrc && (!$dragSrc[0] || !$dragSrc[0].isConnected)) resetNavDrag();   // 源卡片已被移出文档:当作拖拽已结束
        if (!$dragSrc || $dragSrc[0] === this) return;
        e.preventDefault();
        navDragLast = { target: this, x: e.originalEvent.clientX };
        if (navDragRaf) return;
        navDragRaf = window.requestAnimationFrame(function() {
            navDragRaf = 0;
            if (!navDragLast || !$dragSrc) return;
            const target = navDragLast.target;
            const r = target.getBoundingClientRect();
            const after = (navDragLast.x - r.left) > r.width / 2;
            if (after) target.after($dragSrc[0]); else target.before($dragSrc[0]);
        });
    });
    $('.nav-hub').on('drop', '[data-site-item]', function(e) { e.preventDefault(); });
    // 拖拽卡片到左侧目录 = 换分类/小分类(立即生效);小分类取自对应内容区的 data-collapse-id
    $('#navToc').on('dragover', 'a[href^="#"]', function(e) {
        if (!$dragSrc) return;
        e.preventDefault();
        if (e.originalEvent.dataTransfer) e.originalEvent.dataTransfer.dropEffect = 'move';
        $(this).addClass('drop-target');
    });
    $('#navToc').on('dragleave', 'a[href^="#"]', function() {
        $(this).removeClass('drop-target');
    });
    $('#navToc').on('drop', 'a[href^="#"]', function(e) {
        if (!$dragSrc) return;
        e.preventDefault(); e.stopPropagation();
        $('#navToc .drop-target').removeClass('drop-target');
        const section = document.querySelector(this.getAttribute('href'));
        if (!section) return;
        let category = section.getAttribute('data-category') || '';
        let subcat = '';
        if (!category) {
            // 小分类区:分类名/小分类名 编在 data-collapse-id 里
            const pair = String(section.getAttribute('data-collapse-id') || '').split('/');
            category = pair[0] || '';
            subcat = pair.slice(1).join('/') || '';
        }
        if (!category) return;   // HTML 工具区等非站点分类
        const id = parseInt($dragSrc.data('id'), 10);
        if (!id) return;
        navTocMoved = true;
        const targetHref = this.getAttribute('href');
        $.ajax({
            url: SF_URLS.move, method: 'POST', contentType: 'application/json', timeout: 15000,
            headers: { 'X-CSRFToken': csrf() },
            data: JSON.stringify({id: id, category: category, subcat: subcat}),
            success: function() {
                // 刷新后自动滚到新分类位置(B4)
                try { sessionStorage.setItem('navScrollTo', targetHref); } catch (err) {}
                location.reload();
            },
            error: function() { showToast(T('sf.move-cat-failed', null, '换分类失败')); }
        });
    });
    $('.nav-hub').on('dragend', '[data-site-item]', function() {
        if (!$dragSrc) return;
        resetNavDrag();
        if (navTocMoved) { navTocMoved = false; return; }   // 换分类会整页刷新,不需要保存顺序
        // 松手即存:600ms 内继续拖只保留最后一次,不会一边拖一边发请求
        clearTimeout(navOrderTimer);
        navOrderTimer = setTimeout(function() {
            navSaveSiteOrder({ snapshot: navOrderSnapshot });
        }, 600);
    });
    // 2026-11-14:原来的「保存排序 / 放弃」浮动条已删(从未显示过,拖拽早已松手即存)
    // pet.js 拖到桌宠星标后要告诉这里"这次拖拽已处理,别弹保存条"
    window.navDragMarkMoved = function() { navTocMoved = true; };

    syncStarButtons(); renderNavStars(); renderNavRecent();

    // 设置:分类排序与显隐(先只改列表,点"保存排序"才提交)
    const $catSave = $('#catOrderSave');
    function markCatDirty() { $catSave.prop('disabled', false); }
    $('#catOrderList').on('click', '.cat-toggle', function() {
        const $li = $(this).closest('li').toggleClass('cat-hidden');
        $(this).find('> i').toggleClass('fa-eye fa-eye-slash');
        markCatDirty();
    });
    $catSave.on('click', function() {
        const order = $('#catOrderList li').map(function() {
            return {name: String($(this).data('cat')), hidden: $(this).hasClass('cat-hidden')};
        }).get();
        $catSave.prop('disabled', true);
        $.ajax({
            url: SF_URLS.categoryOrder, type: 'POST', contentType: 'application/json', timeout: 15000,
            data: JSON.stringify({order: order}),
            beforeSend: xhr => xhr.setRequestHeader('X-CSRFToken', csrf()),
            success: function() { location.reload(); },
            error: function() { $catSave.prop('disabled', false); showToast(T('gss.order_save_failed', null, '排序保存失败')); }
        });
    });
    $('#catOrderReset').on('click', function() {
        $.ajax({
            url: SF_URLS.categoryOrder, type: 'POST', contentType: 'application/json', timeout: 15000,
            data: JSON.stringify({order: []}),
            beforeSend: xhr => xhr.setRequestHeader('X-CSRFToken', csrf()),
            success: function() { location.reload(); },
            error: () => showToast(T('ie.operation-failed', null, '操作失败'))
        });
    });

    // 站内实时过滤：空分类/小分类隐藏。
    // ⚠️ 清空恢复不能靠 :visible 判断（2026-10-04 全页空白 bug）；改为过滤前拍内联样式快照，清空原样还原。
    // 卡片 haystack 与分类→卡片层级建成一次内存索引，输入时只做纯字符串匹配 + 差异写 DOM。
    function navFilterQuery() {
        return String($('#navSearch').val() || '');
    }
    // 拼音/首字母检索:服务端随卡片渲染 data-initial（首字母）与 data-pinyin（全拼）。
    // 2026-12-31:最小长度 3 → 2（微信 wx / 知乎 zh / 淘宝 tb 这类两字站终于能首拼命中）,
    // 同时支持全拼（zhihu）与 ASCII 误键模糊容错（gthb → github）。
    const PINYIN_SEARCH_KEY = 'navPinyinSearch';
    const PINYIN_MIN_LEN = 2;
    function navPinyinEnabled() { return window.navStorageGet(PINYIN_SEARCH_KEY) !== '0'; }
    function navPinyinEligible(q) {
        return /^[a-z0-9]+$/.test(q) && q.length >= PINYIN_MIN_LEN;
    }
    // 模糊容错:查询是目标串的子序列,且首尾跨度不超过查询长度 + 2（只用于 ≥4 位 ASCII 词）
    function navFuzzyHit(word, target) {
        if (!word || !target || word.length < 4 || target.length < word.length) return false;
        if (!/^[a-z0-9]+$/.test(word)) return false;
        let wi = 0, start = -1, last = -1;
        for (let ti = 0; ti < target.length && wi < word.length; ti++) {
            if (target.charAt(ti) === word.charAt(wi)) {
                if (start < 0) start = ti;
                last = ti;
                wi++;
            }
        }
        return wi === word.length && (last - start + 1) <= word.length + 2;
    }
    // 单词相关性打分:标题精确 > 标题前缀 > 标题包含 > 域名/标签 > 全拼/首字母 > 全文 > 模糊,再乘使用热度加成
    function navScoreItemWord(it, word, usePinyin) {
        const w = String(word || '').toLowerCase();
        if (!w) return 0;
        const name = String(it.name || '').toLowerCase();
        const hay = String(it.hay || '').toLowerCase();
        const pinyin = usePinyin ? String(it.pinyin || '').toLowerCase() : '';
        const initial = usePinyin ? String(it.initial || '').toLowerCase() : '';
        const host = String(it.host || '').toLowerCase();
        const tags = (Array.isArray(it.tags) ? it.tags : []).join(' ').toLowerCase();
        let base = 0;
        if (name === w) base = 120;
        else if (name && name.indexOf(w) === 0) base = 100;
        else if (name && name.indexOf(w) >= 0) base = 80;
        else if (host && host.indexOf(w) >= 0) base = 62;
        else if (tags && tags.indexOf(w) >= 0) base = 55;
        else if (pinyin && pinyin.indexOf(w) === 0) base = 48;
        else if (pinyin && pinyin.indexOf(w) >= 0) base = 40;
        else if (initial && initial.indexOf(w) === 0) base = 38;
        else if (initial && initial.indexOf(w) >= 0) base = 30;
        else if (hay && hay.indexOf(w) >= 0) base = 22;
        else if (usePinyin && (navFuzzyHit(w, name) || navFuzzyHit(w, host) || navFuzzyHit(w, pinyin))) base = 14;
        if (!base) return 0;
        const usage = Math.max(0, Number(it.usage) || 0);
        return base * (1 + Math.min(2.5, Math.log1p(usage)));
    }
    // 多词 AND:每个词都要命中任一字段,总分为各词得分之和(供搜索建议面板与命令面板共用)
    function navScoreItem(it, words, opts) {
        if (!it) return 0;
        const list = Array.isArray(words) ? words : String(words || '').trim().toLowerCase().split(/\s+/);
        if (!list.length) return 0;
        const usePinyin = opts && opts.usePinyin !== undefined ? !!opts.usePinyin : navPinyinEnabled();
        let total = 0;
        for (let i = 0; i < list.length; i++) {
            if (!list[i]) continue;
            const sc = navScoreItemWord(it, list[i], usePinyin);
            if (!sc) return 0;
            total += sc;
        }
        return total;
    }
    $('#setPinyinSearch').prop('checked', navPinyinEnabled());
    $('#setPinyinSearch').on('change', function() {
        try { localStorage.setItem(PINYIN_SEARCH_KEY, this.checked ? '1' : '0'); } catch (e) {}
        navApplyFilter();
    });
    // 纯函数:索引条目 + 查询词 → 命中布尔数组(不碰 DOM,便于 node 单测)
    function navFilterHits(items, q, opts) {
        const useInitial = Boolean(opts && opts.useInitial);
        const hits = new Array(items.length);
        for (let i = 0; i < items.length; i++) {
            const it = items[i];
            const hay = String(it.hay || '');
            let hit = hay.indexOf(q) >= 0;
            if (!hit && useInitial) {
                hit = Boolean((it.initial && it.initial.indexOf(q) >= 0)
                    || (it.pinyin && it.pinyin.indexOf(q) >= 0)
                    || navFuzzyHit(q, hay) || navFuzzyHit(q, it.pinyin || '') || navFuzzyHit(q, it.name || ''));
            }
            hits[i] = hit;
        }
        return hits;
    }
    // 建索引:items(卡片+haystack+标签)/subs/cats(容器 → 所含卡片序号)/nodes(元素身份指纹)。
    // 卡片数变化(删除/撤销)自动重建;数量不变但节点被替换(删1增1/编辑换新节点)靠身份比对抓到
    let navIdx = null;
    function navBuildIndex() {
        const pos = new Map();
        const items = [];
        const nodes = [];
        const elItem = new Map();   // 元素 → 条目,排序比较器 O(1) 取键(2026-11-27)
        $('[data-site-item]').each(function() {
            pos.set(this, items.length);
            let tags = [];
            try { tags = JSON.parse(this.getAttribute('data-tags') || '[]'); } catch (e) { tags = []; }
            if (!Array.isArray(tags)) tags = [];
            const name = String(this.getAttribute('data-name') || '');
            const clicks = Number(this.getAttribute('data-clicks')) || 0;
            let usage = Number(this.getAttribute('data-usage')) || 0;
            if (!usage) usage = clicks;   // 老数据无衰减分时回退点击数
            let host = '';
            try {
                host = String(this.getAttribute('data-url') || '').toLowerCase()
                    .replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '');
            } catch (e) { host = ''; }
            const item = {el: this, hay: String(this.getAttribute('data-search') || '').toLowerCase(),
                        tags: tags.map(t => String(t)),
                        name: name,
                        initial: String(this.getAttribute('data-initial') || '').toLowerCase(),
                        pinyin: String(this.getAttribute('data-pinyin') || '').toLowerCase(),
                        host: host,
                        clicks: clicks,
                        usage: usage,
                        lastClick: Number(this.getAttribute('data-last-click')) || 0,
                        created: Number(this.getAttribute('data-created')) || 0,
                        originalIndex: items.length,
                        parent: this.parentElement};
            items.push(item);
            elItem.set(this, item);
            nodes.push(this);
        });
        function group(sel) {
            const out = [];
            $(sel).each(function() {
                const idx = [];
                $(this).find('[data-site-item]').each(function() {
                    const p = pos.get(this);
                    if (p !== undefined) idx.push(p);
                });
                out.push({el: this, items: idx});
            });
            return out;
        }
        navIdx = {items: items, subs: group('.nav-sub, .nav-sub2'), cats: group('[data-category]'), nodes: nodes, elItem: elItem};
    }
    function navFilterIndex() {
        // 按数量 + 元素身份 + 所在行校验重建；不按文档顺序比对，避免同组排序导致索引失效。
        const cur = document.querySelectorAll('[data-site-item]');
        if (navIdx && navIdx.nodes.length === cur.length) {
            let same = true;
            for (let i = 0; i < cur.length && same; i++) {
                const it = navIdx.elItem.get(cur[i]);
                if (!it || it.parent !== cur[i].parentElement) same = false;
            }
            if (same) return navIdx;
        }
        navBuildIndex();
        return navIdx;
    }
    // 给 nav-search.js 的搜索建议面板复用(2026-11-14):
    // 不然它每次按键都要自己全量扫一遍 [data-site-item] + getAttribute。
    window.navFilterIndex = navFilterIndex;
    // 点击后 data-usage / data-clicks 变了：同步刷新缓存条目，避免随后按常用度排序仍用旧值
    window.navRefreshSiteStats = function(el) {
        if (!el) return;
        const idx = navFilterIndex();
        const it = idx.elItem.get(el);
        if (!it) return;
        it.clicks = Number(el.getAttribute('data-clicks')) || 0;
        let usage = Number(el.getAttribute('data-usage')) || 0;
        if (!usage) usage = it.clicks;
        it.usage = usage;
        it.lastClick = Number(el.getAttribute('data-last-click')) || 0;
    };
    window.navPinyinSearchEnabled = navPinyinEnabled;
    window.navPinyinInitialEligible = navPinyinEligible;
    window.navScoreItem = navScoreItem;
    window.navFuzzyHit = navFuzzyHit;

    // ===== 卡片排序:默认顺序 / 常用度 / 名称 / 最近添加(只在各自父分组内重排) =====
    const NAV_SORT_KEY = 'navSortMode';
    const SORT_ROW_SEL = '.cat-body.row, .nav-cat > .row.g-2, .cat-body > .row.g-2';
    function navSortModeGet() {
        const v = window.navStorageGet(NAV_SORT_KEY);
        return ['usage', 'name', 'created'].includes(v) ? v : 'default';
    }
    /* 排序性能：排序键一次性建表，比较只读缓存字段；顺序未变不动 DOM，变化用 DocumentFragment 整批替换 */
    const NAV_SORT_COLLATOR = new Intl.Collator('zh-Hans-CN');
    const NAV_SORT_EMPTY = {name: '', clicks: 0, usage: 0, lastClick: 0, created: 0, originalIndex: 0};
    function navSortKeyMap() {
        return navFilterIndex().elItem;   // 索引本身就是 元素→条目 的 Map,直接复用
    }
    function navSortCards(a, b, mode, map) {
        const ia = map.get(a) || NAV_SORT_EMPTY, ib = map.get(b) || NAV_SORT_EMPTY;
        if (mode === 'usage') return (ib.usage - ia.usage) || ia.originalIndex - ib.originalIndex;
        if (mode === 'created') return (ib.created - ia.created) || ia.originalIndex - ib.originalIndex;
        if (mode === 'name') return NAV_SORT_COLLATOR.compare(ia.name, ib.name) || ia.originalIndex - ib.originalIndex;
        return ia.originalIndex - ib.originalIndex;
    }
    window.navApplySiteSort = function(mode) {
        mode = mode || navSortModeGet();
        const map = navSortKeyMap();
        $(SORT_ROW_SEL).each(function() {
            const cards = Array.from(this.querySelectorAll(':scope > [data-site-item]'));
            if (cards.length < 2) return;
            const sorted = cards.slice().sort((a, b) => navSortCards(a, b, mode, map));
            let changed = false;
            for (let i = 0; i < cards.length && !changed; i++) if (sorted[i] !== cards[i]) changed = true;
            if (!changed) return;             // 默认顺序/已排好:零 DOM 操作
            const frag = document.createDocumentFragment();
            for (let i = 0; i < sorted.length; i++) frag.appendChild(sorted[i]);
            this.appendChild(frag);
        });
    };
    window.navSetSortMode = function(mode) {
        mode = ['usage', 'name', 'created'].includes(mode) ? mode : 'default';
        try { localStorage.setItem(NAV_SORT_KEY, mode); } catch (e) {}
        window.navApplySiteSort(mode);
        const sel = document.getElementById('navSortMode');
        if (sel) sel.value = mode;
        navSyncSortSolidify();
    };
    // 2026-12-22:加载时把下拉框回填成本机已保存的排序方式(之前只在切换时赋值,
    // 刷新后仍显示「默认顺序」,与页面实际按常用度排好的状态对不上)。
    const navSortSelInit = document.getElementById('navSortMode');
    if (navSortSelInit) navSortSelInit.value = navSortModeGet();
    if (navSortModeGet() !== 'default') window.navApplySiteSort(navSortModeGet());
    $(document).on('change', '#navSortMode', function() {
        window.navSetSortMode(this.value);
        if (this.value === 'usage') showToast(T('fai.sort-usage', null, '已按常用度排序'));
        else if (this.value === 'default') showToast(T('sf.default-order-restored', null, '已恢复默认顺序'));
    });

    // ===== 2026-12-22:把「按常用度」的顺序固化进数据库(写 NavSite.order) =====
    // 平时「按常用度」只改这台浏览器的 DOM 顺序;这个按钮是唯一把常用度写进共享数据的入口,
    // 必须走 navConfirm 二次确认(会覆盖现有手工 order,并影响所有设备与访客页快照)。
    // 只有排序方式 = usage 时才露出按钮;成功后切回「默认顺序」并刷新页面。
    const NAV_SOLIDIFY_ROW = document.getElementById('navSortSolidifyRow');
    const NAV_SOLIDIFY_BTN = document.getElementById('navSortSolidify');
    function navSyncSortSolidify() {
        if (NAV_SOLIDIFY_ROW) NAV_SOLIDIFY_ROW.classList.toggle('d-none', navSortModeGet() !== 'usage');
    }
    if (NAV_SOLIDIFY_BTN) {
        NAV_SOLIDIFY_BTN.addEventListener('click', function() {
            if (NAV_SOLIDIFY_BTN.disabled || !SF_URLS.usageOrder) return;
            if (!window.navConfirm) return;   // 没有确认层就绝不写库
            const ask = window.navConfirm({
                title: T('order.write-most-used-order--2', null, '把常用度顺序写入默认顺序？'),
                body: T('sf.solidify-body', null,
                    '每个分组内会按点击次数从高到低重新编号并写入数据库，之后所有设备和访客页都默认按这个顺序显示。\n现有手工顺序会被覆盖，无法撤销；写入后自动切回「默认顺序」。'),
                confirmLabel: T('order.write-overwrite', null, '写入并覆盖'),
                danger: true
            });
            ask.then(function(ok) {
                if (!ok) return;
                NAV_SOLIDIFY_BTN.disabled = true;
                $.ajax({
                    url: SF_URLS.usageOrder, method: 'POST', contentType: 'application/json', timeout: 20000,
                    headers: { 'X-CSRFToken': csrf() },
                    data: '{}'
                }).then(function(d) {
                    if (!d || d.status !== 'ok') {
                        showToast(T('order.save-failed-please-ret', null, '写入失败，请重试'));
                        NAV_SOLIDIFY_BTN.disabled = false;
                        return;
                    }
                    const n = Number(d.total) || 0;
                    showToast(T('sf.solidify-n', { n: n }, '已按常用度写入默认顺序（{n} 个站点）'));
                    try { localStorage.setItem(NAV_SORT_KEY, 'default'); } catch (err) { /* 隐私模式忽略 */ }
                    setTimeout(function() { window.location.reload(); }, 700);
                }).catch(function() {
                    showToast(T('order.save-failed-please-ret', null, '写入失败，请重试'));
                    NAV_SOLIDIFY_BTN.disabled = false;
                });
            });
        });
    }
    navSyncSortSolidify();

    // ===== 搜索高亮:缓存原始文本,清空搜索时原样还原 =====
    const navTextCache = new WeakMap();
    function navHighlightTargets(el) {
        return ['.site-title', '.site-meta', '.site-desc', '.site-url', '.site-tagchip']
            .map(sel => el.querySelector(sel)).filter(Boolean);
    }
    function navTextOriginal(el) {
        if (!navTextCache.has(el)) navTextCache.set(el, el.textContent || '');
        return navTextCache.get(el);
    }
    function navEscapeReg(s) { return String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
    function navResetHighlights(root) {
        const cards = root && root.matches && root.matches('[data-site-item]')
            ? [root]
            : (root || document).querySelectorAll('.nav-hub [data-site-item]');
        cards.forEach(card => {
            navHighlightTargets(card).forEach(el => {
                if (navTextCache.has(el)) el.textContent = navTextCache.get(el);
            });
        });
    }
    function navHighlightCard(card, re) {
        navHighlightTargets(card).forEach(el => {
            const original = navTextOriginal(el);
            if (!original || !re) return;
            el.textContent = original;
            const hay = original.toLowerCase();
            if (!re.test(hay)) return;
            el.textContent = '';
            let last = 0, match;
            re.lastIndex = 0;
            while ((match = re.exec(original)) !== null) {
                if (match.index > last) el.append(original.slice(last, match.index));
                const mark = document.createElement('mark');
                mark.className = 'nav-search-mark';
                mark.textContent = match[0];
                el.appendChild(mark);
                last = match.index + match[0].length;
                if (match[0].length === 0) re.lastIndex++;
            }
            if (last < original.length) el.append(original.slice(last));
        });
    }
    function navClearAllHighlights() { navResetHighlights(document); }

    // ===== 空结果推荐:最近使用 → 星标 → 高频 → 新站 =====
    function navEmptyRecs() {
        const idx = navFilterIndex();
        const byUrl = new Map();
        idx.items.forEach(it => {
            const url = it.el.getAttribute('data-url') || '';
            if (url && !byUrl.has(url)) byUrl.set(url, it);
        });
        const out = [], seen = new Set();
        const push = it => {
            const url = it.el.getAttribute('data-url') || '';
            if (!url || seen.has(url)) return;
            seen.add(url); out.push(it);
        };
        navLsGet('navRecent').slice(0, 8).forEach(x => {
            const url = x && x.url;
            if (url && byUrl.has(url)) push(byUrl.get(url));
        });
        navLsGet('navStars').slice(0, 8).forEach(url => { if (byUrl.has(url)) push(byUrl.get(url)); });
        idx.items.slice().sort((a, b) => b.usage - a.usage || b.created - a.created)
            .slice(0, 6).forEach(push);
        return out.slice(0, 6);
    }
    function navRenderEmptyRecs(show) {
        const box = document.getElementById('navNoResultRecs');
        if (!box) return;
        box.textContent = '';
        if (!show) return;
        navEmptyRecs().forEach(it => {
            const url = it.el.getAttribute('data-url') || '';
            const a = document.createElement('a');
            a.className = 'nav-empty-rec';
            a.href = url;
            a.target = '_blank';
            a.rel = 'noopener noreferrer';
            a.textContent = it.name || url;
            a.dataset.url = url;
            if (window.navOpenMode && window.navOpenMode() === 'self') { a.target = '_self'; a.removeAttribute('rel'); }
            box.appendChild(a);
        });
        box.classList.toggle('d-none', !box.children.length);
    }
    // 已选标签(多选,AND 语义):与顶栏搜索框组合过滤。点标签云/chips 增删,不写进搜索框
    const navSelectedTags = new Set();
    function navTagToggle(t) {
        t = String(t || '').trim();
        if (!t) return;
        if (navSelectedTags.has(t)) navSelectedTags.delete(t); else navSelectedTags.add(t);
        navTagCloudSync();
        navApplyFilter();
    }
    function navTagClear() {
        if (!navSelectedTags.size) return;
        navSelectedTags.clear();
        navTagCloudSync();
        navApplyFilter();
    }
    // 整理模式进入前清空搜索词 + 已选标签,保证「所见即所排」:被过滤隐藏的卡片不会卡在
    // 容器里打乱拖拽落点。返回是否真的清过,供调用方提示;筛选本身状态仍是同一套。
    function navClearFilters() {
        let changed = false;
        if (navFilterQuery()) { $('#navSearch').val(''); changed = true; }
        if (navSelectedTags.size) {
            navSelectedTags.clear();
            navTagCloudSync();
            changed = true;
        }
        if (changed) {
            if (navFilterRaf) { window.cancelAnimationFrame(navFilterRaf); navFilterRaf = 0; }
            navApplyFilter();
        }
        return changed;
    }
    window.navClearFilters = navClearFilters;
    // 连续打字时按帧合并过滤:同一帧内多次 input 只跑最后一次,避免逐字符重复遍历索引/写 DOM。
    let navFilterRaf = 0;
    function navScheduleFilter() {
        if (navFilterRaf) return;
        navFilterRaf = window.requestAnimationFrame(function() {
            navFilterRaf = 0;
            navApplyFilter();
        });
    }
    function navFlushFilter() {
        if (!navFilterRaf) return;
        window.cancelAnimationFrame(navFilterRaf);
        navFilterRaf = 0;
        navApplyFilter();
    }
    window.navFlushFilter = navFlushFilter;
    window.navApplyFilter = navApplyFilter;
    // 搜索命中过多时按相关度折叠：仅展开命中数最多的前 3 个分类，其余显示「命中 N 项」折叠条。
    // 不改 localStorage 的 navCollapsed 记忆，清空搜索后 CSS 层退出 search-hit-folded 即还原。
    function navApplySearchFold(on) {
        const hub = document.querySelector('.nav-hub');
        if (!hub) return;
        $('.nav-hub .nav-search-fold-tip').remove();
        $('.nav-hub .nav-cat').removeClass('search-hit-folded search-force-open');
        if (!on) return;
        const cats = Array.prototype.slice.call(document.querySelectorAll('.nav-hub .nav-cat'));
        const ranked = [];
        cats.forEach(function(cat) {
            let n = 0;
            cat.querySelectorAll('[data-site-item]').forEach(function(el) {
                if (el.style.display !== 'none') n++;
            });
            if (n > 0) ranked.push({cat: cat, n: n});
        });
        if (ranked.length <= 3) return;   // 命中分类不多时全部展开
        ranked.sort(function(a, b) { return b.n - a.n; });
        ranked.slice(3).forEach(function(row) {
            row.cat.classList.add('search-hit-folded');
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'nav-search-fold-tip';
            btn.textContent = T('sf.search-hit-n', { n: row.n }, '命中 {n} 项 · 点击展开');
            btn.addEventListener('click', function(e) {
                e.stopPropagation();
                row.cat.classList.add('search-force-open');
                row.cat.classList.remove('search-hit-folded');
                btn.remove();
            });
            const body = row.cat.querySelector(':scope > .cat-body');
            if (body) row.cat.insertBefore(btn, body); else row.cat.appendChild(btn);
        });
    }
    window.navApplySearchFold = navApplySearchFold;
    function navApplyFilter() {
        // 大页面分类体还没拉完时先补齐；否则搜索/标签过滤只覆盖已加载的卡片。
        // ensureAll 内部把失败分类标记为 error，不会在这里反复重试。
        if (window.navLazy && window.navLazy.hasPending()) {
            if (navFilterRaf) { window.cancelAnimationFrame(navFilterRaf); navFilterRaf = 0; }
            window.navLazy.ensureAll().then(function () { navApplyFilter(); });
            return;
        }
        if (navFilterRaf) { window.cancelAnimationFrame(navFilterRaf); navFilterRaf = 0; }
        const q = navFilterQuery().trim().toLowerCase();
        // 搜索框多词 AND:"设计 素材"不再要求连续子串,两词都出现即命中(中文搜索更直觉);
        // 纯函数 navFilterHits 仍按单词跑,多词合并放在编排层,纯函数契约不动
        const words = q ? q.split(/\s+/).filter(Boolean) : [];
        const sel = [];
        navSelectedTags.forEach(function(t) { sel.push(t); });
        const filtering = words.length > 0 || sel.length > 0;
        $('.nav-hub').toggleClass('searching', filtering);
        const SELS = ['[data-site-item]', '.nav-sub', '.nav-sub2', '[data-category]'];
        const idx = navFilterIndex();
        // 智能集合视图(nav-smart.js)处于激活态时:与搜索/标签条件取 AND,避免懒加载重绘把集合过滤冲掉
        const smartKeys = (window.NavSmart && typeof window.NavSmart.activeKeys === 'function') ? window.NavSmart.activeKeys() : null;
        function smartOk(el) {
            if (!smartKeys || !el) return true;
            const id = el.getAttribute('data-id');
            const url = el.getAttribute('data-url') || '';
            return smartKeys.has(url) || (id && smartKeys.has(String(id)));
        }
        let visible = 0;
        if (filtering) {
            // 快照按元素本身记录(Map)而非序号:过滤期间删了卡片再清空,按序号还原会错位
            if (!navApplyFilter.snap) {
                navApplyFilter.snap = new Map();
                SELS.forEach(function(s2) {
                    $(s2).each(function() { navApplyFilter.snap.set(this, this.style.display || ''); });
                });
            }
            // 搜索词 AND:逐词跑纯函数再合并;拼音开关只读取一次,避免每个词/每张卡重复读本机存储
            const pinyinOn = navPinyinEnabled();
            const wordsRe = words.length ? new RegExp('(' + words.map(navEscapeReg).join('|') + ')', 'ig') : null;
            let hits = null;
            for (let w = 0; w < words.length; w++) {
                const h = navFilterHits(idx.items, words[w], {useInitial: pinyinOn && navPinyinEligible(words[w])});
                if (!hits) { hits = h; continue; }
                for (let i = 0; i < h.length; i++) hits[i] = hits[i] && h[i];
            }
            // 标签 AND:数组成员精确匹配(整词,不受搜索框拆词影响)
            if (sel.length) {
                if (!hits) hits = new Array(idx.items.length).fill(true);
                for (let s = 0; s < sel.length; s++) {
                    const tag = sel[s];
                    for (let i = 0; i < idx.items.length; i++) {
                        if (hits[i] && idx.items[i].tags.indexOf(tag) < 0) hits[i] = false;
                    }
                }
            }
            for (let i = 0; i < idx.items.length; i++) {
                const it = idx.items[i];
                const ok = hits[i] && smartOk(it.el);
                const want = ok ? '' : 'none';
                if (it.el.style.display !== want) it.el.style.display = want;   // 只写变化项
                if (ok) {
                    visible++;
                    if (words.length) navHighlightCard(it.el, wordsRe); else navResetHighlights(it.el);
                } else {
                    navResetHighlights(it.el);
                }
            }
            function applyGroup(list) {
                for (let g = 0; g < list.length; g++) {
                    const grp = list[g];
                    let hit = false;
                    for (let k = 0; k < grp.items.length && !hit; k++) {
                        const j = grp.items[k];
                        if (hits[j] && smartOk(idx.items[j].el)) hit = true;
                    }
                    const want = hit ? '' : 'none';
                    if (grp.el.style.display !== want) grp.el.style.display = want;
                }
            }
            applyGroup(idx.subs);
            applyGroup(idx.cats);
            navApplySearchFold(true);
        } else {
            navApplySearchFold(false);
            if (navApplyFilter.snap) {
                navApplyFilter.snap.forEach(function(val, el) { el.style.display = val; });
                navApplyFilter.snap = null;
                navClearAllHighlights();
            }
            // 无搜索/标签条件但智能集合激活:在还原快照后再按集合键隐藏非命中卡片与空分组
            if (smartKeys) {
                idx.items.forEach(function(it) { setItemDisplay(it.el, smartOk(it.el)); });
                function setItemDisplay(el, show) {
                    const want = show ? '' : 'none';
                    if (el.style.display !== want) el.style.display = want;
                }
                [idx.subs, idx.cats].forEach(function(list) {
                    (list || []).forEach(function(grp) {
                        let hit = false;
                        for (let k = 0; k < grp.items.length && !hit; k++) {
                            if (smartOk(idx.items[grp.items[k]].el)) hit = true;
                        }
                        const want = hit ? '' : 'none';
                        if (grp.el.style.display !== want) grp.el.style.display = want;
                    });
                });
            }
        }
        const noHit = filtering && visible === 0;
        $('#navNoResult').toggleClass('d-none', !noHit);
        navRenderEmptyRecs(noHit);
        // 点标签等非输入方式改筛选后,键盘高亮若落在被隐藏的卡上就清掉,别留视觉残影(2026-12-27)
        $('.site-card.kb-sel').each(function() {
            if (!this.offsetParent) { navKbIdx = -1; $(this).removeClass('kb-sel'); }
        });
    }
    $('#navSearch').on('input', function() {
        navKbIdx = -1; $('.site-card.kb-sel').removeClass('kb-sel');
        navScheduleFilter();
    });

    // 标签云面板:汇总全部标签(带站点计数,按热度降序),点击 = 多选 AND 过滤(与搜索框组合)。
    // 数据源走内存索引 items[].tags(2000 站零 DOM 扫描);每次打开面板重渲染(懒加载),删卡后计数自动新鲜
    function navTagCloudData() {
        const seen = new Map();
        navFilterIndex().items.forEach(function(it) {
            it.tags.forEach(function(t) { seen.set(t, (seen.get(t) || 0) + 1); });
        });
        const out = [];
        seen.forEach(function(c, t) { out.push({tag: t, count: c}); });
        out.sort(function(a, b) { return b.count - a.count || (a.tag < b.tag ? -1 : 1); });
        return out;
    }
    function navTagCloudRender() {
        // 标签云按全量卡片统计；懒加载未补齐时先补齐，避免标签数量/筛选少一截。
        if (window.navLazy && window.navLazy.hasPending()) {
            window.navLazy.ensureAll().then(function () { navTagCloudRender(); });
            return;
        }
        const data = navTagCloudData();
        // 自洁:选中的标签若已随卡片删除而绝迹,剪掉,免得留下永远 0 命中的幽灵筛选
        let pruned = false;
        const alive = new Set();
        data.forEach(function(d) { alive.add(d.tag); });
        navSelectedTags.forEach(function(t) { if (!alive.has(t)) { navSelectedTags.delete(t); pruned = true; } });
        const $m = $('#navTagCloudList').empty();
        if (!data.length) { $m.append('<span class="small text-muted">' + T('sf.no-tags', null, '还没有标签') + '</span>'); }
        else {
            data.forEach(function(d) {
                const on = navSelectedTags.has(d.tag);
                const size = d.count >= 10 ? 'lg' : (d.count >= 5 ? 'md' : 'sm');
                $('<button type="button" class="tagcloud-item tz-' + size + (on ? ' on' : '') + '">')
                    .attr('data-tag', d.tag).attr('aria-pressed', on ? 'true' : 'false')
                    .append($('<span>').text(d.tag), $('<span class="tagcloud-n">').text(d.count))
                    .on('click', function() { navTagToggle(d.tag); })
                    .appendTo($m);
            });
        }
        navTagCloudSync();
        if (pruned) navApplyFilter();
    }
    // 选中态同步:不全量重渲染,只切 class + 计数 + 顶栏按钮徽章(保住面板滚动位置)
    function navTagCloudSync() {
        $('#navTagCloudList .tagcloud-item').each(function() {
            const on = navSelectedTags.has($(this).attr('data-tag'));
            $(this).toggleClass('on', on).attr('aria-pressed', on ? 'true' : 'false');
        });
        const n = navSelectedTags.size;
        $('#navTagSelCount').text(n ? T('sf.selected-n', { n: n }, '已选 {n} 个') : '');
        $('#navTagClearBtn').toggleClass('d-none', !n);
        // 顶栏 🏷 按钮:有选中时亮成 primary,关掉面板也一眼看得出过滤生效中
        $('#navTagFilterBtn').toggleClass('btn-primary', !!n).toggleClass('btn-outline-secondary', !n);
    }
    $('#navTagFilterMenu').on('show.bs.dropdown', navTagCloudRender);
    $('#navTagClearBtn').on('click', function(e) { e.stopPropagation(); navTagClear(); });
    navTagCloudSync();
    // 卡片上的标签 chips:点击 = 加入/移出多选(阻止冒泡,避免点开卡片链接)
    $('.nav-hub').on('click', '.site-tagchip', function(e) {
        e.preventDefault();
        e.stopPropagation();
        navTagToggle($(this).attr('data-tag') || $(this).text());
    });
    $(document).on('click', '.nav-empty-rec', function(e) {
        const url = String(this.dataset.url || '');
        if (!url) return;
        const $card = $('.nav-hub [data-site-item][data-url="' + CSS.escape(url) + '"]').first();
        if ($card.length) {
            e.preventDefault();
            $card.find('a.site-card').first().trigger('click');
        }
    });

    // 标签防过载(2026-11-18):每卡最多平铺 3 个 tagchip,其余折进「+N」,点一下就地展开。
    // 用独立类 site-tag-more(不带 site-tagchip),免得被上面的筛选委托当成标签名
    $('.nav-hub .site-tags').each(function() {
        const $chips = $(this).find('.site-tagchip');
        if ($chips.length <= 3) return;
        $chips.slice(3).addClass('d-none');
        $('<button type="button" class="site-tag-more">').text('+' + ($chips.length - 3))
            .on('click', function(e) {
                e.stopPropagation();
                $chips.removeClass('d-none');
                $(this).remove();
            })
            .appendTo($(this));
    });

    // 换分类刷新后(B4):自动展开并滚到目标分类,高亮 2 秒
    (function() {
        let target = null;
        try { target = sessionStorage.getItem('navScrollTo'); } catch (e) {}
        if (!target) return;
        try { sessionStorage.removeItem('navScrollTo'); } catch (e) {}
        const el = document.querySelector(target);
        if (!el) return;
        el.classList.remove('is-collapsed');
        el.scrollIntoView({ behavior: 'smooth', block: 'start' });
        el.classList.add('flash-target');
        setTimeout(() => el.classList.remove('flash-target'), 2400);
    })();

    // favicon 两个源(favicon.im → Google s2)都失败:换成首字母色块,不留白。
    // 坏地址记进 navFavBad,后续星标/最近重绘直接跳过,不再重复请求。
    window.navFavFail = function(el) {
        const src = String(el.getAttribute('src') || '');
        const alt = String(el.getAttribute('data-alt') || '');
        const orig = String(el.getAttribute('data-fav-orig') || '');
        if (src) navFavBad[src] = 1;
        if (alt) navFavBad[alt] = 1;
        if (orig) navFavBad[orig] = 1;
        const name = String($(el).closest('[data-site-item]').data('name')
            || el.getAttribute('data-name') || el.getAttribute('alt') || '?').trim();
        const ch = name.charAt(0).toUpperCase();
        const span = document.createElement('span');
        span.className = 'site-fav fav-letter'
            + (window.navLetterIsCjk && window.navLetterIsCjk(ch) ? ' is-cjk' : '');
        span.style.background = window.navLetterColor ? window.navLetterColor(name) : '#b23a2b';
        span.textContent = ch;
        el.replaceWith(span);
    };
    // base.html 的捕获器在 navFavFail 定义前先入队,这里统一兜底。
    (window.__navFavQueue || []).forEach(function (el) { window.navFavFail(el); });
    window.__navFavQueue = [];

    // 目录跟随滚动高亮(唯一一套):视口上沿之上的最后一个可见分组/小分类置 active。
    // 2026-12-19:nav-ux.js 里第二套评分逻辑不再参与写 active，避免隐藏的 #toolsSection
    // 或已滚出视口的条目把高亮抢走；这里统一要求目标块与目录链接都可见。
    (function navTocSpy() {
        const $links = $('#navToc a[href^="#"]');
        const targets = [];
        function isShown(node) {
            return !!(node && node.getClientRects().length && node.offsetParent !== null);
        }
        function collectTargets() {
            targets.length = 0;
            $links.each(function() {
                const el = document.getElementById(this.getAttribute('href').slice(1));
                if (el) targets.push([el, this]);
            });
        }
        function firstVisible() {
            for (let i = 0; i < targets.length; i++) {
                if (isShown(targets[i][0]) && isShown(targets[i][1])) return targets[i][1];
            }
            return null;
        }
        function lastVisible() {
            for (let i = targets.length - 1; i >= 0; i--) {
                if (isShown(targets[i][0]) && isShown(targets[i][1])) return targets[i][1];
            }
            return null;
        }
        collectTargets();
        if (!targets.length) return;
        let ticking = false;
        function mark() {
            ticking = false;
            let cur = null;
            for (const [el, a] of targets) {
                if (!isShown(el) || !isShown(a)) continue;
                if (el.getBoundingClientRect().top <= 100) cur = a; else break;
            }
            if (!cur) {
                cur = firstVisible();
            } else if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4) {
                cur = lastVisible() || cur;
            }
            const $a = cur ? $(cur) : null;
            if ($a && !$a.hasClass('active')) { $links.removeClass('active'); $a.addClass('active'); }
            else if (!$a) $links.removeClass('active');
        }
        function queueMark() {
            if (ticking) return;
            ticking = true;
            requestAnimationFrame(mark);
        }
        // 外部(目录跳转 / DOM 变化)主动刷新一次，不另起第二套滚动监听。
        window.navTocSpyRefresh = function() { collectTargets(); mark(); };
        $(window).on('scroll resize', queueMark);
        document.addEventListener('nav:category-loaded', function() { collectTargets(); mark(); });
        document.addEventListener('click', function(e) {
            if (e.target && e.target.closest && e.target.closest('#navToc')) queueMark();
        });
        mark();
    })();

    // 折叠/展开(大类与小分类两级,状态存本机 localStorage)
    const collapsedKey = 'navCollapsed';
    const coldExpandedKey = 'navColdExpanded';
    function collapsedSet() {
        try { return new Set(JSON.parse(window.navStorageGet(collapsedKey) || '[]')); }
        catch (e) { return new Set(); }
    }
    function coldExpandedSet() {
        try { return new Set(JSON.parse(window.navStorageGet(coldExpandedKey) || '[]')); }
        catch (e) { return new Set(); }
    }
    function saveCollapsedSet(s) {
        try { localStorage.setItem(collapsedKey, JSON.stringify([...s])); } catch (e) {}
    }
    function saveColdExpandedSet(s) {
        try { localStorage.setItem(coldExpandedKey, JSON.stringify([...s])); } catch (e) {}
    }
    function collapsibleHead($w) {
        return $w.children('.collapsible').first();
    }
    function autoCollapseColdOn() {
        return window.navStorageGet('navAutoCollapseCold') === '1';
    }
    function accordionOn() {
        return window.navStorageGet('navAccordionMode') === '1';
    }
    // 冷门分类：没有任何点击记录，或最近一次点击早于 30 天；懒加载未展开的组没有卡片时不判冷。
    function catIsCold($w) {
        const cards = $w.find('[data-site-item]');
        if (!cards.length) return false;
        const cutoff = Date.now() - 30 * 24 * 3600 * 1000;
        let hot = false;
        cards.each(function() {
            const clicks = Number(this.getAttribute('data-clicks')) || 0;
            const last = Number(this.getAttribute('data-last-click')) || 0;
            if (clicks > 0 && (!last || last * 1000 >= cutoff)) hot = true;
        });
        return !hot;
    }
    function navApplyCollapsed() {
        const s = collapsedSet();
        const coldExpanded = coldExpandedSet();
        const autoCold = autoCollapseColdOn();
        $('[data-collapse-id]').each(function() {
            const $w = $(this);
            const $head = collapsibleHead($w);
            const id = String($w.data('collapse-id'));
            $w.removeClass('is-collapsed is-auto-collapsed');
            $head.children('.cheve').removeClass('rot');
            // 单二级分类的标题被去重成 d-none(模板注释:节点留给面包屑),折了就没有
            // 可点开的入口 —— 存量 localStorage 里的这类 id 在这里顺手清掉。
            if ($head.hasClass('d-none')) { return; }
            if (s.has(id)) {
                $w.addClass('is-collapsed');
                $head.children('.cheve').addClass('rot');
                return;
            }
            // 长尾自动折叠：只折没有点击热度的大类，用户手动展开过（navColdExpanded）的不折
            if (autoCold && $w.hasClass('nav-cat') && !coldExpanded.has(id) && catIsCold($w)) {
                $w.addClass('is-collapsed is-auto-collapsed');
                $head.children('.cheve').addClass('rot');
            }
        });
    }
    navApplyCollapsed();
    function navAccordionCollapseOthers($keep, s) {
        $('#navGroups > .nav-cat').each(function() {
            const $other = $(this);
            if (this === $keep[0]) return;
            const $oh = collapsibleHead($other);
            if ($oh.hasClass('d-none')) return;
            const oid = String($other.data('collapse-id'));
            s.add(oid);
            $other.removeClass('is-auto-collapsed').addClass('is-collapsed');
            $oh.children('.cheve').addClass('rot');
        });
    }
    $('.nav-hub').on('click', '.collapsible', function(e) {
        // 分类头的「···」菜单和一级/二级/三级改名笔都长在折叠标题里,点它们别把分类折起来
        if ($(e.target).closest('.nav-cat-menu, .nav-cat-rename, .nav-sub-rename, #navViewMoreToggle').length) return;
        const $w = $(this).closest('[data-collapse-id]');
        const id = String($w.data('collapse-id'));
        const s = collapsedSet();
        const coldExpanded = coldExpandedSet();
        const wasAuto = $w.hasClass('is-auto-collapsed');
        if (wasAuto) {
            // 自动折起状态点击 = 展开并记住手动展开覆盖，不写进 navCollapsed（否则点一下反而折上）
            $w.removeClass('is-collapsed is-auto-collapsed');
            $(this).children('.cheve').removeClass('rot');
            coldExpanded.add(id);
            saveColdExpandedSet(coldExpanded);
            if (accordionOn() && $w.hasClass('nav-cat')) {
                navAccordionCollapseOthers($w, s);
                saveCollapsedSet(s);
            }
            return;
        }
        // 以 DOM 当前显隐为准:目录跳转临时展开后 navCollapsed 里可能还留着 id,按 DOM 判才不会点一下反而折上
        const willExpand = $w.hasClass('is-collapsed');
        if (willExpand) s.delete(id); else s.add(id);
        $w.toggleClass('is-collapsed');
        $(this).children('.cheve').toggleClass('rot');
        if ($w.hasClass('nav-cat')) {
            // 冷门分类被手动展开时记住覆盖自动折叠；收起时清掉覆盖记录
            if (willExpand && autoCollapseColdOn() && catIsCold($w)) coldExpanded.add(id);
            else coldExpanded.delete(id);
            saveColdExpandedSet(coldExpanded);
        }
        // 手风琴模式：展开某个大类时自动收起其它大类
        if (willExpand && accordionOn() && $w.hasClass('nav-cat')) {
            navAccordionCollapseOthers($w, s);
        }
        saveCollapsedSet(s);
    });
    // 目录齿轮里的智能折叠开关（自动收起冷门分类 / 手风琴模式）
    const autoColdCk = document.getElementById('tocGearAutoCold');
    if (autoColdCk) {
        autoColdCk.checked = autoCollapseColdOn();
        autoColdCk.addEventListener('change', function() {
            try { localStorage.setItem('navAutoCollapseCold', this.checked ? '1' : '0'); } catch (e) {}
            if (!this.checked) {
                try { localStorage.removeItem(coldExpandedKey); } catch (e) {}
            }
            navApplyCollapsed();
        });
    }
    const accordionCk = document.getElementById('tocGearAccordion');
    if (accordionCk) {
        accordionCk.checked = accordionOn();
        accordionCk.addEventListener('change', function() {
            try { localStorage.setItem('navAccordionMode', this.checked ? '1' : '0'); } catch (e) {}
        });
    }
    $('#navExpandAll').on('click', function() {
        try { localStorage.setItem(collapsedKey, '[]'); } catch (e) {}
        try { localStorage.removeItem(coldExpandedKey); } catch (e) {}
        $('[data-collapse-id]').removeClass('is-collapsed is-auto-collapsed');
        $('[data-collapse-id] .collapsible .cheve').removeClass('rot');
    });
    $('#navCollapseAll').on('click', function() {
        // 只折「标题可见」的块;单二级那种 d-none 头折了就再也点不回来了(2026-11-24)
        const $w = $('[data-collapse-id]').filter(function() {
            return !collapsibleHead($(this)).hasClass('d-none');
        });
        try { localStorage.setItem(collapsedKey, JSON.stringify($w.map(function() {
            return String($(this).data('collapse-id'));
        }).get())); } catch (e) {}
        $w.removeClass('is-auto-collapsed').addClass('is-collapsed');
        $w.children('.collapsible').children('.cheve').addClass('rot');
    });

    // 含子页/备用的站点:卡片主体直接进主站(高频路径不再多点一次),
    // 只有底部「子页 N / 备用 N」胶囊才打开选择弹窗。
    function subFaviconFor(url) {
        try {
            const u = new URL(String(url || ''));
            if (!/^https?:$/.test(u.protocol)) return '';
            return 'https://favicon.im/' + encodeURIComponent(u.hostname.replace(/^www\./i, ''));
        } catch (e) {
            return '';
        }
    }
    function subInitial(name) {
        const s = String(name || '?').trim();
        const m = s.match(/[A-Za-z0-9\u4e00-\u9fff]/);
        return (m ? m[0] : '?').toUpperCase();
    }
    function subTone(name) {
        return window.navLetterColor ? window.navLetterColor(name) : '#b23a2b';
    }
    function openSubModal($card) {
        const name = String($card.data('name') || '');
        $('#subModalTitle').text(name);
        const $body = $('#subModalBody').empty();
        const mainUrl = String($card.data('main-url') || '');
        const favSrc = $card.closest('[data-site-item]').find('img.site-fav').attr('src') || '';
        // 富行:图标 + 名称 + 网址小字 + 类型徽章 + 外链箭头。
        // 主站沿用父卡图标；子页/备用按各自 URL 拉 favicon，失败则保留名称首字色块。
        const TAG_LABEL = { '主站': 'sf.sub-main', '子页': 'sf.sub-page', '备用': 'sf.sub-alt' };
        function subItem(tag, name, url, ico, groupTag) {
            const $a = $('<a class="list-group-item list-group-item-action sub-item-row" target="_blank" rel="noopener noreferrer">')
                .attr('href', url)
                .attr('data-sub-main', tag === '主站' ? '1' : '0')
                .attr('data-sub-tag', tag === '主站' ? '' : String(groupTag || ''));
            const $ico = $('<span class="sub-ico">');
            const rowFav = tag === '主站' ? favSrc : subFaviconFor(url);
            // 主站用父卡图标/房子；子页与备用先用各自名称首字色块，favicon 成功后再覆盖。
            // 这样同域名（如多个 Grok 入口）即使 favicon 相同，离线或抓取失败时也不会多行一模一样。
            if (tag === '主站') {
                $ico.append($('<i class="fas ' + ico + '">'));
            } else {
                $ico.append($('<span class="sub-ico-letter">')
                    .text(subInitial(name))
                    .css('background', subTone(name)));
            }
            if (rowFav) {
                const $img = $('<img class="sub-ico-img">').attr('src', rowFav)
                    .attr('loading', 'lazy').attr('decoding', 'async').attr('alt', '')
                    .attr('referrerpolicy', 'no-referrer');
                $img.on('load', function() { $ico.addClass('fav-loaded'); });
                $img.on('error', function() { $(this).remove(); });
                $ico.append($img);
            }
            const $txt = $('<div class="min-w-0 flex-grow-1">');
            $txt.append($('<div class="sub-item-name text-truncate">').text(name));
            $txt.append($('<div class="sub-item-url text-truncate">').text(url));
            $a.append($ico, $txt,
                $('<span class="sub-tag">').text(T(TAG_LABEL[tag] || 'sf.sub-main', null, tag)),
                $('<i class="fas fa-arrow-up-right-from-square sub-open" aria-hidden="true">'));
            return $a;
        }
        if (mainUrl) {
            $body.append(subItem('主站', name, mainUrl, 'fa-house'));
        }
        $card.closest('[data-site-item]').find('.site-sub').each(function() {
            const url = $(this).attr('href');
            if (!url) return;
            $body.append(subItem('子页', String($(this).data('name') || url), url, 'fa-link',
                String($(this).attr('data-tag') || '').trim()));
        });
        $card.closest('[data-site-item]').find('.site-alt').each(function() {
            const url = $(this).attr('href');
            if (!url) return;
            $body.append(subItem('备用', String($(this).data('name') || url), url, 'fa-shield-halved',
                String($(this).attr('data-tag') || '').trim()));
        });
        // 备注(2026-12-05):只在子页/备用选择弹窗的最下方出现,卡片上不占位。
        // 数据来自卡片容器的 data-note;游客卡片没有这个属性,自然不渲染。
        const note = String($card.closest('[data-site-item]').attr('data-note') || '').trim();
        if (note) {
            const $note = $('<div class="sub-note">');
            $note.append($('<i class="fas fa-note-sticky me-1" aria-hidden="true">'));
            $note.append($('<span>').text(note));
            $body.append($note);
        }
        // 自定义标签分 Tab(2026-12-16):子页/备用填了相同标签时,顶部按标签切换分组显示。
        // 主站行不带标签且始终保留;只有一种分组(或全未填标签)时保持原样平铺,不凭空多一排 Tab。
        const $rows = $body.children('.sub-item-row');
        const $tabs = $('#subModalTabs');
        if ($tabs.length) {
            $tabs.empty().addClass('d-none').off('click keydown');
            const tags = [];
            let hasUntagged = false;
            $rows.each(function() {
                if ($(this).attr('data-sub-main') === '1') return;
                const t = String($(this).attr('data-sub-tag') || '');
                if (!t) hasUntagged = true;
                else if (tags.indexOf(t) < 0) tags.push(t);
            });
            const showUntagged = hasUntagged && tags.length > 0;
            const groupCount = tags.length + (showUntagged ? 1 : 0);
            if (groupCount >= 2) {
                const makeTab = function(value, label) {
                    return $('<button type="button" class="sub-tab" role="tab">')
                        .attr('data-sub-tab', value).attr('aria-selected', 'false').text(label);
                };
                $tabs.append(makeTab('', T('menu.all', null, '全部')));
                tags.forEach(function(t) { $tabs.append(makeTab(t, t)); });
                if (showUntagged) $tabs.append(makeTab('__untagged__', T('sf.untagged', null, '未分组')));
                const apply = function(value) {
                    $tabs.find('.sub-tab').removeClass('active').attr('aria-selected', 'false');
                    $tabs.find('.sub-tab').filter(function() {
                        return String($(this).attr('data-sub-tab') || '') === value;
                    }).addClass('active').attr('aria-selected', 'true');
                    $rows.each(function() {
                        const $row = $(this);
                        if ($row.attr('data-sub-main') === '1') { $row.removeClass('d-none'); return; }
                        const t = String($row.attr('data-sub-tag') || '');
                        const show = !value || (value === '__untagged__' ? !t : t === value);
                        $row.toggleClass('d-none', !show);
                    });
                    $body.scrollTop(0);
                };
                $tabs.on('click', '.sub-tab', function() {
                    apply(String($(this).attr('data-sub-tab') || ''));
                }).on('keydown', '.sub-tab', function(e) {
                    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
                    e.preventDefault();
                    const $all = $tabs.find('.sub-tab');
                    const idx = $all.index(this);
                    const next = e.key === 'ArrowRight' ? (idx + 1) % $all.length : (idx - 1 + $all.length) % $all.length;
                    $all.eq(next).trigger('click').trigger('focus');
                });
                $tabs.removeClass('d-none');
                apply('');
            }
        }
        if (window.navApplyOpenMode) window.navApplyOpenMode($body[0]);
        bootstrap.Modal.getOrCreateInstance($('#subModal')[0]).show();
    }
    // 子页/备用入口是 <a> 的兄弟原生按钮 .site-sub-btn(不在 <a> 内):阻止冒泡,
    // 避免触到卡片/长按菜单;卡片主体仍由原生 <a> 打开。
    $('.nav-hub').on('click', '.site-sub-btn', function(e) {
        e.preventDefault();
        e.stopPropagation();
        var $col = $(this).closest('[data-site-item]');
        var $card = $col.find('a.site-card').first();
        if ($card.length) openSubModal($card);
    });
    $('.nav-hub').on('keydown', '.site-sub-btn', function(e) {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault();
        e.stopPropagation();
        var $col = $(this).closest('[data-site-item]');
        var $card = $col.find('a.site-card').first();
        if ($card.length) openSubModal($card);
    });

    // ===== 快捷键直达:Alt+1~9 打开前九个常用站(读 navRecent;2026-10-25 brainstorm 落地) =====
    // ⚠️ Chrome 把 Ctrl+1~9 保留给"切标签页",页面拦不到,所以主键位是 Alt;Ctrl 也试着拦(Firefox 可用)
    document.addEventListener('keydown', function(e) {
        if (!(e.altKey || e.ctrlKey) || e.shiftKey || e.metaKey) return;
        if (window.navHotkeys && !window.navHotkeys.enabled('openRecent')) return;
        const tag = (e.target && e.target.tagName) || '';
        if (/^(INPUT|TEXTAREA|SELECT)$/.test(tag) || (e.target && e.target.isContentEditable)) return;
        const num = parseInt(e.key, 10);
        if (!(num >= 1 && num <= 9)) return;
        if (!e.altKey && !e.ctrlKey) return;
        const recents = navLsGet('navRecent').filter(Boolean);
        const hit = recents[num - 1];
        if (!hit || !hit.url) return;
        e.preventDefault();
        if (window.navOpenUrl) window.navOpenUrl(hit.url); else window.open(hit.url, '_blank', 'noopener');
        navTouchRecent(hit.url);
        if (window.navPetSay) window.navPetSay('Alt+' + num + ':「' + (hit.name || hit.url) + '」!', 2200);
    });

    // ===== 键盘流(2026-10-25 brainstorm):数字切大类 → 字母选卡 → 回车打开,手不离键盘 =====
    // 与 Alt+1~9(直达常用站)、Ctrl+K(聚焦搜索)拼成完整键盘流;输入框聚焦时不抢键
    let kbdCatIdx = 0, kbdCardEl = null;   // 当前大类上下文 / 当前高亮的卡
    function kbdClearCand() {
        if (kbdCardEl) { kbdCardEl.style.outline = ''; kbdCardEl = null; }
    }
    function kbdCardsOfCat(idx) {
        const item = document.querySelectorAll('#navToc .toc-item')[idx];
        if (!item) return [];
        const a = item.querySelector('a');
        if (!a) return [];
        const target = document.querySelector(a.getAttribute('href') || '');
        if (!target) return [];
        return Array.prototype.slice.call(target.querySelectorAll('[data-site-item][data-url]'));
    }
    document.addEventListener('keydown', function(e) {
        if (e.altKey || e.ctrlKey || e.metaKey) return;
        const tag = (e.target && e.target.tagName) || '';
        if (/^(INPUT|TEXTAREA|SELECT)$/.test(tag) || (e.target && e.target.isContentEditable)) return;
        // 1) 数字 1-9:切到第 N 个大类(目录点击 = 滚动+展开),并建立"字母选卡"上下文
        const num = parseInt(e.key, 10);
        if (num >= 1 && num <= 9) {
            if (window.navHotkeys && !window.navHotkeys.enabled('catJump')) return;
            const items = document.querySelectorAll('#navToc .toc-item');
            if (num > items.length) return;
            kbdClearCand();
            kbdCatIdx = num - 1;
            const a = items[kbdCatIdx].querySelector('a');
            if (a) a.click();
            const catName = (items[kbdCatIdx].textContent || '').trim().split('\\n')[0];
            if (window.navPetSay) window.navPetSay(T('sf.kbd-cat-pick', { num: num, cat: catName }, '⌨️ 第 {num} 类「{cat}」:字母选卡,回车打开'), 3200);
            return;
        }
        // 2) 字母 a-z:在当前大类里选中第 N 张卡(超过 26 张的尾部用数字 8/9/0 键?先只支持前 26)
        if (/^[a-z]$/i.test(e.key) && kbdCatIdx >= 0) {
            if (window.navHotkeys && !window.navHotkeys.enabled('cardPick')) return;
            const cards = kbdCardsOfCat(kbdCatIdx);
            const pos = e.key.toLowerCase().charCodeAt(0) - 97;
            if (pos >= cards.length) return;
            kbdClearCand();
            kbdCardEl = cards[pos];
            kbdCardEl.style.outline = '2px solid var(--accent)';
            kbdCardEl.scrollIntoView({block: 'center', behavior: 'smooth'});
            return;
        }
        // 3) 回车:打开当前高亮的卡;Esc:取消高亮
        if (e.key === 'Enter' && kbdCardEl) {
            e.preventDefault();
            const url = kbdCardEl.getAttribute('data-url');
            if (window.navOpenUrl) window.navOpenUrl(url); else window.open(url, '_blank', 'noopener');
            if (typeof navTouchRecent === 'function') navTouchRecent(url);
            kbdClearCand();
            return;
        }
        if (e.key === 'Escape') kbdClearCand();
    });
});
