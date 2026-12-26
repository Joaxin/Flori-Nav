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
    // 没弹键盘时的视口高度基准:安卓 interactive-widget=resizes-content 下键盘弹起会同步压低
    // window.innerHeight,只比 innerHeight - vv.height 差值≈0 会永远判不出键盘(2026-12-26)。
    var baseH = 0, baseW = 0;
    function sync() {
        root.style.setProperty('--nav-vvh', Math.round(vv.height) + 'px');
        root.style.setProperty('--nav-vv-top', Math.round(vv.offsetTop || 0) + 'px');
        var scale = typeof vv.scale === 'number' ? vv.scale : 1;
        var editable = isEditableFocus();
        // 宽度明显变化(横竖屏/分屏)时旧高度基准作废
        if (baseW && Math.abs(window.innerWidth - baseW) > 40) { baseH = 0; baseW = window.innerWidth; }
        else if (!baseW) baseW = window.innerWidth;
        // 未聚焦输入框且未缩放时记录基准(只增不减:地址栏收起/工具栏浮动不会把基准压低)
        if (!editable && Math.abs(scale - 1) < 0.02 && vv.height > baseH) baseH = vv.height;
        // iOS:键盘只缩 visualViewport,不缩布局视口;安卓 resizes-content:布局视口一起缩,只能靠基准高度反推
        var shrunk = (window.innerHeight - vv.height) > 120 || (baseH > 0 && (baseH - vv.height) > 120);
        // 只有「聚焦可编辑控件 + 未双指缩放 + 高度明显缩小」才当软键盘,避免缩放/浮动工具栏误判
        var keyboardOpen = shrunk && Math.abs(scale - 1) < 0.02 && editable;
        root.classList.toggle('nav-kb-open', keyboardOpen);
    }

    vv.addEventListener('resize', sync, { passive: true });
    vv.addEventListener('scroll', sync, { passive: true });
    window.addEventListener('orientationchange', function () { baseH = 0; setTimeout(sync, 250); }, { passive: true });
    window.addEventListener('focusin', sync, { passive: true, capture: true });
    window.addEventListener('focusout', function () { setTimeout(sync, 0); }, { passive: true, capture: true });
    sync();
})();
