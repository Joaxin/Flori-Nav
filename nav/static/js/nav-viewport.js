/* nav-viewport.js — 移动端 visualViewport 高度 → CSS 变量（--nav-vvh / --nav-vv-top）。
   iOS Safari 键盘弹起时 100vh/dvh 不缩，弹层靠 html.nav-kb-open + --nav-vvh 限高,
   避免输入框被键盘遮住。纯 DOM,不依赖 jQuery,不发请求。 */
(function () {
    'use strict';
    var root = document.documentElement;
    var vv = window.visualViewport;
    if (!vv) return;

    function isEditableFocus() {
        var el = document.activeElement;
        if (!el || el === document.body) return false;
        var tag = (el.tagName || '').toLowerCase();
        if (tag === 'textarea' || tag === 'select') return true;
        if (tag === 'input') {
            var type = (el.getAttribute('type') || 'text').toLowerCase();
            return ['button', 'checkbox', 'radio', 'submit', 'reset', 'file', 'range', 'color', 'hidden', 'image'].indexOf(type) === -1;
        }
        return !!el.isContentEditable;
    }
    function sync() {
        root.style.setProperty('--nav-vvh', Math.round(vv.height) + 'px');
        root.style.setProperty('--nav-vv-top', Math.round(vv.offsetTop || 0) + 'px');
        var scale = typeof vv.scale === 'number' ? vv.scale : 1;
        // 只有「聚焦可编辑控件 + 未双指缩放 + 高度明显缩小」才当软键盘,避免缩放/浮动工具栏误判
        var keyboardOpen = (window.innerHeight - vv.height) > 120
            && Math.abs(scale - 1) < 0.02 && isEditableFocus();
        root.classList.toggle('nav-kb-open', keyboardOpen);
    }

    vv.addEventListener('resize', sync, { passive: true });
    vv.addEventListener('scroll', sync, { passive: true });
    window.addEventListener('orientationchange', sync, { passive: true });
    window.addEventListener('focusin', sync, { passive: true, capture: true });
    window.addEventListener('focusout', function () { setTimeout(sync, 0); }, { passive: true, capture: true });
    sync();
})();
