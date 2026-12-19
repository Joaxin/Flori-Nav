/* nav-ux.js — 回到顶部 / 新站红点。纯 DOM，不依赖 jQuery，不发请求。
   目录滚动高亮自 2026-12-19 起统一由 stars-filter.js 的 navTocSpy 负责（唯一 active 写入方）。 */
(function () {
    'use strict';

    function each(list, fn) { Array.prototype.forEach.call(list, fn); }

    /* ---------- 2. 回到顶部 ---------- */
    function bindBackTop() {
        var btn = document.getElementById('navBackTop');
        if (!btn) return;
        function sync() { btn.classList.toggle('show', (window.pageYOffset || 0) > 400); }
        window.addEventListener('scroll', sync, { passive: true });
        sync();
        btn.addEventListener('click', function () {
            window.scrollTo({ top: 0, behavior: 'smooth' });
        });
    }

    /* ---------- 3. 新站红点 ---------- */
    function markNewSites() {
        var now = Date.now() / 1000;
        each(document.querySelectorAll('[data-site-item][data-created]'), function (el) {
            var ts = Number(el.getAttribute('data-created') || 0);
            if (!ts || now - ts > 7 * 86400) return;
            var title = el.querySelector('.site-title');
            if (!title || el.querySelector('.site-new-dot')) return;
            var dot = document.createElement('span');
            dot.className = 'site-new-dot';
            dot.textContent = 'NEW';
            dot.title = (window.NavI18n && window.NavI18n.t) ? window.NavI18n.t('最近 7 天新增') : '最近 7 天新增';
            title.appendChild(dot);
        });
    }

    function boot() {
        bindBackTop();
        markNewSites();
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', boot);
    } else {
        boot();
    }
})();
