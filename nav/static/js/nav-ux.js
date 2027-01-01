/* nav-ux.js — 回到顶部 / 新站红点。纯 DOM，不依赖 jQuery，不发请求。
   目录滚动高亮自 2026-12-19 起统一由 stars-filter.js 的 navTocSpy 负责（唯一 active 写入方）。 */
(function () {
    'use strict';

    function each(list, fn) { Array.prototype.forEach.call(list, fn); }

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
            dot.title = T('topbar.new-in-the-last-7-days', null, '最近 7 天新增');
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
