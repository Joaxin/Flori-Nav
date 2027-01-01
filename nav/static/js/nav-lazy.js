/* nav-lazy.js — 大页面分类级数据懒加载：超阈值分类只渲染骨架，滚到附近/点目录/筛选时再拉 /api/nav/category-body/。
   边界：首组全量渲染；筛选前先 ensureAll 再走原 DOM 过滤；单分类失败只在块内显示重试。 */
(function () {
    'use strict';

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

    var cfgEl = document.getElementById('navSiteUrls');
    var endpoint = '';
    try {
        var cfg = cfgEl ? JSON.parse(cfgEl.textContent || '{}') : {};
        endpoint = String(cfg.categoryBody || '');
    } catch (e) { endpoint = ''; }

    var cats = Array.prototype.slice.call(
        document.querySelectorAll('.nav-cat[data-lazy-cat]'));
    if (!cats.length || !endpoint) return;

    var allPromise = null;
    var toastShown = false;
    var MAX_PARALLEL = 3;

    function catNo(cat) {
        return String(cat.getAttribute('data-cat-no') || '0');
    }

    function catName(cat) {
        return String(cat.getAttribute('data-lazy-cat') || '');
    }

    // 把骨架块铺成与真实卡片网格一致的占位卡（按剩余条数），避免加载完成时整块替换导致页面跳动。
    // 大分类有几千个站点时不再铺几千个 shimmer 节点：只画前 MAX_SKEL_GHOSTS 个，用 min-height 预留整块高度。
    var MAX_SKEL_GHOSTS = 36;
    function skeletonCols(grid) {
        var gs = window.getComputedStyle(grid);
        if (gs.display === 'block' || gs.display === 'inline-block') return 1;
        var tpl = String(gs.gridTemplateColumns || '').trim();
        if (tpl && tpl.indexOf('repeat(') < 0 && tpl !== 'none') {
            var parts = tpl.split(/\s+/).filter(function (x) { return x && x !== '[masonry]'; });
            if (parts.length) return parts.length;
        }
        // 拿不到已解析的列数时按容器宽度与最常见最小卡宽估算
        var hubEl = grid.closest('.nav-hub');
        var w = grid.clientWidth || (grid.parentElement && grid.parentElement.clientWidth)
            || (hubEl && hubEl.clientWidth) || 0;
        if (!w) return 1;
        var minW = 280, gapW = 12;
        if (hubEl) {
            if (hubEl.classList.contains('nav-preset-portal')) {
                if (window.matchMedia('(max-width: 575.98px)').matches) return 2;
                if (window.matchMedia('(max-width: 1023.98px)').matches) return 3;
                if (window.matchMedia('(max-width: 1199.98px)').matches) return 4;
                return 6;
            }
            if (hubEl.classList.contains('lyr-icon')) { minW = 104; gapW = 14; }
            else if (hubEl.classList.contains('lyr-list')) { minW = 320; gapW = 12; }
            else if (hubEl.classList.contains('lyr-mag')) { minW = 400; gapW = 12; }
            else if (hubEl.classList.contains('lyr-min')) { minW = 260; gapW = 13; }
            else if (window.matchMedia('(max-width: 575.98px)').matches) { minW = 160; gapW = 8; }
        }
        return Math.max(1, Math.floor((w + gapW) / (minW + gapW)));
    }
    function sampleCardHeight(cat, previewBox) {
        if (previewBox) {
            var h = Math.round(previewBox.getBoundingClientRect().height);
            if (h >= 24) return h;
        }
        // 非首组没有 preview：从页面里已有真实卡片取一个高度，量不到就交给 CSS 回退
        var hub = cat.closest('.nav-hub') || document;
        var boxes = hub.querySelectorAll('.cat-body .site-card-box');
        for (var i = 0; i < boxes.length; i++) {
            if (boxes[i].closest('.nav-lazy-skeleton')) continue;
            var r = boxes[i].getBoundingClientRect();
            if (r.height >= 24 && r.width > 0) return Math.round(r.height);
        }
        return 0;
    }
    function buildSkeletonGhosts() {
        cats.forEach(function (cat) {
            var sk = cat.querySelector('.nav-lazy-skeleton');
            if (!sk) return;
            var grid = sk.querySelector('.nav-lazy-skel-grid');
            if (!grid) return;
            var n = parseInt(sk.style.getPropertyValue('--lazy-n'), 10) || 0;
            if (n <= 0) return;
            var previewBox = cat.querySelector('.nav-lazy-preview .site-card-box');
            var measured = sampleCardHeight(cat, previewBox);
            if (measured >= 24) grid.style.setProperty('--skel-h', measured + 'px');
            var count = Math.min(n, MAX_SKEL_GHOSTS);
            var frag = document.createDocumentFragment();
            for (var i = 0; i < count; i++) {
                var card = document.createElement('div');
                card.className = 'nav-lazy-skel-card';
                frag.appendChild(card);
            }
            grid.appendChild(frag);
            // 用刚渲染出的占位卡测实际行高，再把整块总高度补到 min-height，保证加载完成时 CLS 小
            var first = grid.firstElementChild;
            if (first) {
                var gs = window.getComputedStyle(grid);
                var cardH = first.getBoundingClientRect().height;
                if (!(cardH >= 12)) cardH = parseFloat(gs.getPropertyValue('--skel-h')) || 92;
                var blockMode = gs.display === 'block' || gs.display === 'inline-block';
                var rowGap = blockMode ? 4 : (parseFloat(gs.rowGap) || 0);
                var cols = skeletonCols(grid);
                var rows = Math.ceil(n / cols);
                var totalH = Math.ceil(rows * cardH + Math.max(0, rows - 1) * rowGap);
                if (rows > Math.ceil(count / cols) && totalH > 0) {
                    grid.style.minHeight = totalH + 'px';
                }
            }
        });
    }
    buildSkeletonGhosts();

    function bodyOf(cat) {
        return cat.querySelector('.cat-body');
    }

    function isLoaded(cat) {
        return cat.getAttribute('data-lazy-loaded') === '1';
    }

    function hasError(cat) {
        return cat.getAttribute('data-lazy-error') === '1';
    }

    /* 有未加载且未失败的分类 → 搜索/过滤前需要先补齐 */
    function hasPending() {
        for (var i = 0; i < cats.length; i++) {
            if (!isLoaded(cats[i]) && !hasError(cats[i])) return true;
        }
        return false;
    }

    function pendingCats() {
        return cats.filter(function (cat) { return !isLoaded(cat) && !hasError(cat); });
    }

    function showError(cat) {
        var body = bodyOf(cat);
        if (!body) return;
        cat.setAttribute('data-lazy-error', '1');
        // 首组可能已经渲染了预览卡：加载失败时不要把预览也清掉，
        // 只把错误块追加在下面，用户仍可点卡片；重试成功后整块替换。
        var oldError = body.querySelector('.nav-lazy-error');
        if (oldError) oldError.remove();
        if (!body.querySelector('.nav-lazy-preview')) {
            body.innerHTML = '';
        } else {
            // 预览卡保留，但把加载中的骨架移除，避免错误块和转圈同时出现
            var skeletons = body.querySelectorAll('.nav-lazy-skeleton');
            Array.prototype.forEach.call(skeletons, function (n) { n.remove(); });
        }
        var box = document.createElement('div');
        box.className = 'nav-lazy-skeleton nav-lazy-error';
        box.setAttribute('role', 'status');

        var text = document.createElement('span');
        text.className = 'nav-lazy-text';
        text.textContent = T('lazy.cat-failed', { cat: catName(cat) }, '「{cat}」加载失败');
        box.appendChild(text);

        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'nav-lazy-retry';
        btn.textContent = T('care.retry', null, '重试');
        btn.addEventListener('click', function () {
            cat.removeAttribute('data-lazy-error');
            loadCategory(cat).catch(function () { /* 失败会再次显示错误块 */ });
        });
        box.appendChild(btn);
        body.appendChild(box);
    }

    function afterInsert(cat, name) {
        cat.setAttribute('data-lazy-loaded', '1');
        cat.removeAttribute('data-lazy-cat');
        cat.removeAttribute('data-lazy-error');
        var body = bodyOf(cat);
        if (body) body.classList.remove('nav-lazy-body');

        // 卡片是 localStorage 星标、tooltip、拖拽等组件的动态节点：星标状态要补一次，
        // 其余交互都已委托在 document 上。过滤索引会按卡片数量变化自动重建。
        if (typeof window.navSyncStarButtons === 'function') {
            try { window.navSyncStarButtons(); } catch (e) { console.warn('[nav-lazy] 星标状态补同步失败', e); }
        }
        // 如果当前已经有过滤词，补完的卡片也要进入过滤结果
        if (typeof window.navApplyFilter === 'function') {
            var input = document.getElementById('navSearch');
            // 还有其它分类没拉完时不要每拉一块就全量过滤一遍：过滤入口自己会在
            // ensureAll 全部结束后重跑。这里只处理“最后一块/单块手动加载”的情况。
            var pendingOthers = !window.navLazy || !window.navLazy.hasPending();
            if (input && input.value.trim() && pendingOthers) {
                try { window.navApplyFilter(); } catch (e) { console.warn('[nav-lazy] 懒加载后补过滤失败', e); }
            }
        }
        cat.dispatchEvent(new CustomEvent('nav:category-loaded', {
            bubbles: true,
            detail: { category: name, no: catNo(cat) }
        }));
    }

    function loadCategory(cat) {
        if (!cat || isLoaded(cat)) return Promise.resolve();
        if (cat._navLazyPromise) return cat._navLazyPromise;

        var body = bodyOf(cat);
        if (!body) return Promise.resolve();
        cat.removeAttribute('data-lazy-error');

        var url = endpoint + (endpoint.indexOf('?') >= 0 ? '&' : '?') +
            'category=' + encodeURIComponent(catName(cat)) +
            '&no=' + encodeURIComponent(catNo(cat));

        var p = window.navFetchTimeout(url, {
            credentials: 'same-origin',
            headers: { 'Accept': 'application/json' }
        }, 15000).then(function (res) {
            if (!res.ok) throw new Error('HTTP ' + res.status);
            return res.json();
        }).then(function (data) {
            if (!data || data.status !== 'ok' || typeof data.html !== 'string') {
                throw new Error('分类内容格式不对');
            }
            body.innerHTML = data.html;
            afterInsert(cat, catName(cat));
        }).catch(function () {
            showError(cat);
            throw new Error('category body failed');
        }).finally(function () {
            cat._navLazyPromise = null;
        });

        cat._navLazyPromise = p;
        return p;
    }

    /* 搜索/过滤/目录跳转要全量时：最多 3 个并发，失败一个不影响其它。
       返回的 Promise 永远 resolve（失败由错误块自己提示），调用方据此决定是否继续过滤。 */
    function ensureAll() {
        if (allPromise) return allPromise;
        var queue = pendingCats();
        if (!queue.length) return Promise.resolve();
        if (!toastShown && queue.length > 3 && typeof window.navToast === 'function') {
            toastShown = true;
            window.navToast(T('lazy.loading-all', null, '正在加载全部分类…'));
        }
        var failed = 0;
        function runBatch() {
            if (!queue.length) return Promise.resolve();
            var batch = queue.splice(0, MAX_PARALLEL);
            return Promise.all(batch.map(function (cat) {
                return loadCategory(cat).catch(function () { failed += 1; });
            })).then(runBatch);
        }
        allPromise = runBatch().then(function () {
            if (failed && typeof window.navToast === 'function') {
                window.navToast(T('lazy.failed-n', { n: failed }, '{n} 个分类加载失败，可点分类内「重试」'));
            }
            // 搜索建议面板在输入那一刻只看到已加载卡片；补齐后让它按同一个词重画一次，
            // 否则会出现「站内没有匹配」但实际过滤后有命中的矛盾。
            document.dispatchEvent(new CustomEvent('nav:all-loaded'));
        }).finally(function () {
            allPromise = null;
        });
        return allPromise;
    }

    function categoryByNo(no) {
        return document.getElementById('navCat' + String(no));
    }

    /* 左侧目录的二级锚点：目标还没加载时先拉对应分类，再滚过去。
       仅接管“目标此刻不存在”的锚点，已存在的锚点让原有滚动逻辑照常跑。 */
    document.addEventListener('click', function (e) {
        var a = e.target && e.target.closest ? e.target.closest('a[href^="#navSub"]') : null;
        if (!a || (a.closest && a.closest('#navToc'))) return;   // 左侧目录统一由 nav-sites-nav.js 的 initTocJump 接管
        var href = a.getAttribute('href') || '';
        var target = null;
        try { target = document.querySelector(href); } catch (err) { target = null; }
        if (target) return;
        var m = /^#navSub(\d+)_/.exec(href);
        if (!m) return;
        var cat = categoryByNo(m[1]);
        if (!cat || !cat.getAttribute('data-lazy-cat')) return;
        e.preventDefault();
        loadCategory(cat).then(function () {
            var t = null;
            try { t = document.querySelector(href); } catch (err) { t = null; }
            if (t) {
                t.scrollIntoView({ block: 'start' });
                // 原来浏览器默认锚点跳转会写 hash；这里 preventDefault 了，手动补回同一状态
                if (history && history.replaceState) history.replaceState(null, '', href);
                else window.location.hash = href;
            } else window.location.hash = href;
        }).catch(function () { /* 错误块里有重试 */ });
    }, true);

    /* 自动加载:滚到分类附近一点就拉；骨架封顶后不用再提前 600px 预取一大堆分类。
       目录点击跳转时可 pauseAutoLoad(true)：骨架被压扁时 IO 会误判整页都在视口附近，
       暂停期间只由目录跳转自己拉目标分类，解锁后按真实布局重新观察，避免一次灌入七八个分类。 */
    var io = null;
    var ioPaused = false;
    var ioSeenWhilePaused = [];
    function setAutoLoadPaused(on) {
        ioPaused = !!on;
        if (!ioPaused && io && ioSeenWhilePaused.length) {
            var queued = ioSeenWhilePaused.splice(0);
            queued.forEach(function (cat) {
                if (!cat || !cat.getAttribute('data-lazy-cat')) return;
                io.unobserve(cat);
                io.observe(cat);   // 重新观察 → 按解锁后的真实位置再触发一次
            });
        }
    }
    if ('IntersectionObserver' in window) {
        io = new IntersectionObserver(function (entries) {
            entries.forEach(function (en) {
                if (!en.isIntersecting) return;
                if (ioPaused) {
                    if (ioSeenWhilePaused.indexOf(en.target) < 0) ioSeenWhilePaused.push(en.target);
                    return;
                }
                io.unobserve(en.target);
                loadCategory(en.target).catch(function () { /* 错误块里有重试 */ });
            });
        }, { rootMargin: '260px 0px' });
        cats.forEach(function (cat) { io.observe(cat); });
    } else {
        // 老浏览器没有 IO：退化成串行补齐，至少不丢内容
        ensureAll();
    }

    window.navLazy = {
        hasPending: hasPending,
        pendingCount: function () { return pendingCats().length; },
        ensureAll: ensureAll,
        loadCategory: loadCategory,
        pauseAutoLoad: setAutoLoadPaused
    };
})();
