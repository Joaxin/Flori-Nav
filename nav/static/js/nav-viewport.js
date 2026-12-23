/* nav-viewport.js — 移动端 visualViewport 高度 → CSS 变量（--nav-vvh / --nav-vv-top）。
   iOS Safari 键盘弹起时 100vh/dvh 不缩，弹层靠 html.nav-kb-open + --nav-vvh 限高,
   避免输入框被键盘遮住。纯 DOM,不依赖 jQuery,不发请求。 */
(function () {
    'use strict';
    var root = document.documentElement;
    var vv = window.visualViewport;
    if (!vv) return;

    function sync() {
        root.style.setProperty('--nav-vvh', Math.round(vv.height) + 'px');
        root.style.setProperty('--nav-vv-top', Math.round(vv.offsetTop || 0) + 'px');
        var keyboardOpen = (window.innerHeight - vv.height) > 120;
        root.classList.toggle('nav-kb-open', keyboardOpen);
    }

    vv.addEventListener('resize', sync, { passive: true });
    vv.addEventListener('scroll', sync, { passive: true });
    window.addEventListener('orientationchange', sync, { passive: true });
    sync();
})();
