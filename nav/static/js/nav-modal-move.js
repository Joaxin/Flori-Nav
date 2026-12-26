/* 通用「浮层可拖动 / 可缩放」共享模块（主客两端共用）。
   用法：NavModalMove.enable(el, handle) / resize(el, cornerEl)；所有 .modal 在 shown.bs.modal 自动挂载，data-no-resize 跳过缩放角。
   拖动/缩放写 left/top/width/height 像素并清 transform/margin，结束后夹在视口内。 */
(function () {
    'use strict';
    if (window.NavModalMove) return;

    var MIN_W = 280, MIN_H = 200, EDGE = 4, TITLE_KEEP = 56;

    function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

    function pinToPixels(el) {
        // 直接改成 fixed 并按当前视口坐标落位：普通 margin:auto 弹窗、以及
        // 「.modal 用 flex 居中」的宠物设置窗都能一次对齐，缩放改宽高时也不会再漂移。
        var r = el.getBoundingClientRect();
        el.style.position = 'fixed';
        el.style.transform = 'none';
        el.style.margin = '0';
        el.style.right = 'auto';
        el.style.bottom = 'auto';
        el.style.left = r.left + 'px';
        el.style.top = r.top + 'px';
        return r;
    }

    function enable(el, handle) {
        if (!el || !handle || el.__navMoveBound) return;
        el.__navMoveBound = true;
        if (getComputedStyle(el).position === 'static') el.style.position = 'relative';
        handle.style.cursor = 'move';
        handle.style.touchAction = 'none';
        handle.style.userSelect = 'none';

        var sx = 0, sy = 0, ox = 0, oy = 0, on = false, moved = false;

        function onVisibility() { if (document.hidden) stop(); }
        handle.addEventListener('pointerdown', function (e) {
            if (e.pointerType === 'mouse' && e.button !== 0) return;
            // 标题栏里的按钮/输入框照常点,不抢它们的交互
            if (e.target.closest('button, a, input, textarea, select, [role="button"]')) return;
            sx = e.clientX; sy = e.clientY;
            on = true;
            moved = false;
            // blur/visibilitychange 只在拖动期间挂,不再每个弹窗常驻一对监听(2026-12-26)
            window.addEventListener('blur', stop);
            document.addEventListener('visibilitychange', onVisibility);
            try { if (handle.setPointerCapture) handle.setPointerCapture(e.pointerId); } catch (err) {}
            e.preventDefault();
        });
        handle.addEventListener('pointermove', function (e) {
            if (!on) return;
            if (!moved) {
                // 单击标题栏不钉成 fixed(2026-12-26):拖出阈值位移才转像素定位,避免点一下就失去居中/滚动
                if (Math.abs(e.clientX - sx) <= 3 && Math.abs(e.clientY - sy) <= 3) return;
                moved = true;
                var base = pinToPixels(el);
                ox = base.left; oy = base.top;
                trackPinned(el);
            }
            var r = el.getBoundingClientRect();
            var modal = el.closest ? el.closest('.modal') : null;
            var keepInViewport = !!(modal && modal.hasAttribute('data-keep-in-viewport'));
            var maxTop = keepInViewport
                ? Math.max(EDGE, window.innerHeight - r.height - EDGE)
                : Math.max(EDGE, window.innerHeight - TITLE_KEEP);
            el.style.left = clamp(ox + (e.clientX - sx), EDGE, Math.max(EDGE, window.innerWidth - r.width - EDGE)) + 'px';
            el.style.top = clamp(oy + (e.clientY - sy), EDGE, maxTop) + 'px';
        });
        function stop() {
            if (!on) return;
            on = false;
            window.removeEventListener('blur', stop);
            document.removeEventListener('visibilitychange', onVisibility);
        }
        handle.addEventListener('pointerup', stop);
        handle.addEventListener('pointercancel', stop);
        handle.addEventListener('lostpointercapture', stop);
    }

    function resize(el, corner) {
        if (!el || !corner || corner.__navResizeBound) return;
        corner.__navResizeBound = true;
        corner.style.position = 'absolute';
        corner.style.right = '0';
        corner.style.bottom = '0';
        corner.style.width = '16px';
        corner.style.height = '16px';
        corner.style.cursor = 'nwse-resize';
        corner.style.zIndex = '6';
        corner.style.touchAction = 'none';

        var sx = 0, sy = 0, ow = 0, oh = 0, on = false;
        function onVisibility() { if (document.hidden) stop(); }
        corner.addEventListener('pointerdown', function (e) {
            if (e.pointerType === 'mouse' && e.button !== 0) return;
            on = true; sx = e.clientX; sy = e.clientY;
            var r = el.getBoundingClientRect(); ow = r.width; oh = r.height;
            window.addEventListener('blur', stop);
            document.addEventListener('visibilitychange', onVisibility);
            try { if (corner.setPointerCapture) corner.setPointerCapture(e.pointerId); } catch (err) {}
            e.preventDefault(); e.stopPropagation();
        });
        corner.addEventListener('pointermove', function (e) {
            if (!on) return;
            var cur = el.getBoundingClientRect();
            var maxW = Math.max(MIN_W, window.innerWidth - cur.left - EDGE);
            var maxH = Math.max(MIN_H, window.innerHeight - cur.top - EDGE);
            el.style.width = clamp(ow + (e.clientX - sx), MIN_W, maxW) + 'px';
            el.style.height = clamp(oh + (e.clientY - sy), MIN_H, maxH) + 'px';
            el.style.maxHeight = 'none';
        });
        function stop() {
            if (!on) return;
            on = false;
            window.removeEventListener('blur', stop);
            document.removeEventListener('visibilitychange', onVisibility);
            clampPinned(el);
        }
        corner.addEventListener('pointerup', stop);
        corner.addEventListener('pointercancel', stop);
        corner.addEventListener('lostpointercapture', stop);
    }

    function mountModal(m) {
        if (!m) return;
        if (m.__navMoveMounted) {
            // 拖动过的弹窗关闭期间窗口被缩小/转屏:再次打开时也要回夹,别停在旧视口坐标里(2026-12-26)
            var d0 = m.querySelector('.modal-dialog');
            if (d0) clampPinned(d0);
            return;
        }
        m.__navMoveMounted = true;
        var dlg = m.querySelector('.modal-dialog');
        var head = m.querySelector('.modal-header');
        if (!dlg || !head) return;
        enable(dlg, head);
        if (!m.hasAttribute('data-no-resize') && dlg.querySelector('.nav-resize-corner') === null) {
            var c = document.createElement('span');
            c.className = 'nav-resize-corner';
            dlg.appendChild(c);
            resize(dlg, c);
        }
        dlg.style.maxHeight = 'calc(100vh - 24px)';
    }

    // 监听 document 的 shown.bs.modal，静态与首次打开才创建的动态弹窗都能挂上拖拽与缩放角。
    function autoMountModals() {
        document.querySelectorAll('.modal.show').forEach(mountModal);
    }

    // 已拖成 fixed 像素定位的弹窗：窗口缩小/横竖屏切换后回夹回视口，别把标题栏留在屏外拖不回来。
    var pinnedDialogs = [];
    function trackPinned(el) {
        if (pinnedDialogs.indexOf(el) < 0) pinnedDialogs.push(el);
    }
    function clampPinned(el) {
        if (!el || el.style.position !== 'fixed') return;
        var r = el.getBoundingClientRect();
        if (!r.width && !r.height) return;
        // 手动拉大后窗口缩小/转屏:宽高也收回视口,否则右/下边缘和关闭按钮会留在屏外
        var maxW = Math.max(MIN_W, window.innerWidth - 2 * EDGE);
        var maxH = Math.max(MIN_H, window.innerHeight - 2 * EDGE);
        if (r.width > maxW + 0.5) {
            el.style.maxWidth = 'none';
            el.style.width = maxW + 'px';
            r = el.getBoundingClientRect();
        }
        if (r.height > maxH + 0.5) {
            el.style.maxHeight = 'none';
            el.style.height = maxH + 'px';
            r = el.getBoundingClientRect();
        }
        var modal = el.closest ? el.closest('.modal') : null;
        var keepInViewport = !!(modal && modal.hasAttribute('data-keep-in-viewport'));
        // 弹窗整体放得下视口时整块收回屏内;只有本身高于视口的超大弹窗才退而只保标题栏可见
        var fitsViewport = r.height <= window.innerHeight - 2 * EDGE;
        var maxTop = (keepInViewport || fitsViewport)
            ? Math.max(EDGE, window.innerHeight - r.height - EDGE)
            : Math.max(EDGE, window.innerHeight - TITLE_KEEP);
        var maxLeft = Math.max(EDGE, window.innerWidth - r.width - EDGE);
        el.style.left = clamp(r.left, EDGE, maxLeft) + 'px';
        el.style.top = clamp(r.top, EDGE, maxTop) + 'px';
    }
    function clampAllPinned() {
        pinnedDialogs = pinnedDialogs.filter(function (el) { return el && el.isConnected; });
        pinnedDialogs.forEach(clampPinned);
    }
    window.addEventListener('resize', clampAllPinned);
    window.addEventListener('orientationchange', clampAllPinned);

    window.NavModalMove = { enable: enable, resize: resize, mount: mountModal };
    document.addEventListener('shown.bs.modal', function (ev) {
        var m = ev.target && ev.target.closest ? ev.target.closest('.modal') : null;
        if (m) mountModal(m);
    });
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', autoMountModals);
    } else {
        autoMountModals();
    }
})();
