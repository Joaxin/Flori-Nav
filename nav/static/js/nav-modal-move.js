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

        var sx = 0, sy = 0, ox = 0, oy = 0, on = false;

        handle.addEventListener('pointerdown', function (e) {
            if (e.pointerType === 'mouse' && e.button !== 0) return;
            // 标题栏里的按钮/输入框照常点,不抢它们的交互
            if (e.target.closest('button, a, input, textarea, select, [role="button"]')) return;
            var r = pinToPixels(el);
            sx = e.clientX; sy = e.clientY; ox = r.left; oy = r.top;
            on = true;
            try { if (handle.setPointerCapture) handle.setPointerCapture(e.pointerId); } catch (err) {}
            e.preventDefault();
        });
        handle.addEventListener('pointermove', function (e) {
            if (!on) return;
            var r = el.getBoundingClientRect();
            var modal = el.closest ? el.closest('.modal') : null;
            var keepInViewport = !!(modal && modal.hasAttribute('data-keep-in-viewport'));
            var maxTop = keepInViewport
                ? Math.max(EDGE, window.innerHeight - r.height - EDGE)
                : Math.max(EDGE, window.innerHeight - TITLE_KEEP);
            el.style.left = clamp(ox + (e.clientX - sx), EDGE, Math.max(EDGE, window.innerWidth - r.width - EDGE)) + 'px';
            el.style.top = clamp(oy + (e.clientY - sy), EDGE, maxTop) + 'px';
        });
        function stop() { on = false; }
        handle.addEventListener('pointerup', stop);
        handle.addEventListener('pointercancel', stop);
        handle.addEventListener('lostpointercapture', stop);
        window.addEventListener('blur', stop);
        document.addEventListener('visibilitychange', function () { if (document.hidden) stop(); });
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
        corner.addEventListener('pointerdown', function (e) {
            on = true; sx = e.clientX; sy = e.clientY;
            var r = el.getBoundingClientRect(); ow = r.width; oh = r.height;
            try { if (corner.setPointerCapture) corner.setPointerCapture(e.pointerId); } catch (err) {}
            e.preventDefault(); e.stopPropagation();
        });
        corner.addEventListener('pointermove', function (e) {
            if (!on) return;
            el.style.width = clamp(ow + (e.clientX - sx), MIN_W, window.innerWidth - 2 * EDGE) + 'px';
            el.style.height = clamp(oh + (e.clientY - sy), MIN_H, window.innerHeight - 2 * EDGE) + 'px';
            el.style.maxHeight = 'none';
        });
        function stop() { on = false; }
        corner.addEventListener('pointerup', stop);
        corner.addEventListener('pointercancel', stop);
        corner.addEventListener('lostpointercapture', stop);
        window.addEventListener('blur', stop);
        document.addEventListener('visibilitychange', function () { if (document.hidden) stop(); });
    }

    function mountModal(m) {
        if (!m || m.__navMoveMounted) return;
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
