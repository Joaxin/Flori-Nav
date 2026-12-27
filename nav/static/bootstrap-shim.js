/* Bootstrap JS 兼容垫片(2026-09-30,弃用 BS5 改用 Tailwind):
   模拟 nav 页面用到的 Bootstrap JS API(Modal/Dropdown/Offcanvas/Tooltip/Tabs/Alert),
   全部 vanilla 实现,CSS 由 Tailwind 兼容层(nav/base.html 的 text/tailwindcss 块)提供。 */
(function () {
    'use strict';

    /* ---------- 通用 ---------- */
    function getTarget(el, attr) {
        const sel = el.getAttribute(attr);
        return sel ? document.querySelector(sel) : null;
    }
    function findModal(el) { return el.closest('.modal'); }
    function findOffcanvas(el) { return el.closest('.offcanvas-md, .offcanvas'); }

    /* 带硬超时的 fetch:响应头与 json()/text() 响应体读取都受 ms 约束,超时 abort 并 reject。
       调用方用法与原生 fetch 相同,自己判 r.ok / 解析 JSON。 */
    window.navFetchTimeout = function (url, opts, ms) {
        const limit = ms || 20000;
        const ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
        const options = Object.assign({}, opts || {});
        if (ctrl) options.signal = ctrl.signal;
        function timeoutErr() { return new Error('timeout'); }
        return new Promise(function (resolve, reject) {
            let settled = false;
            const timer = setTimeout(function () {
                if (settled) return;
                settled = true;
                if (ctrl) { try { ctrl.abort(); } catch (e) {} }
                reject(timeoutErr());
            }, limit);
            fetch(url, options).then(function (r) {
                if (settled) return;
                ['json', 'text'].forEach(function (method) {
                    const orig = r[method];
                    if (typeof orig !== 'function') return;
                    try {
                        r[method] = function () {
                            return new Promise(function (res2, rej2) {
                                let done2 = false;
                                const t2 = setTimeout(function () {
                                    if (done2) return;
                                    done2 = true;
                                    if (ctrl) { try { ctrl.abort(); } catch (e) {} }
                                    rej2(timeoutErr());
                                }, limit);
                                orig.apply(r, arguments).then(function (v) {
                                    if (done2) return;
                                    done2 = true; clearTimeout(t2); res2(v);
                                }, function (err) {
                                    if (done2) return;
                                    done2 = true; clearTimeout(t2); rej2(err);
                                });
                            });
                        };
                    } catch (e) {}
                });
                settled = true;
                clearTimeout(timer);
                resolve(r);
            }, function (err) {
                if (settled) return;
                settled = true; clearTimeout(timer);
                reject(err);
            });
        });
    };

    let backdropEl = null, backdropTimer = 0, backdropCount = 0, modalOpenCount = 0;
    function topOpenModal() {
        const modals = document.querySelectorAll('.modal.show');
        let top = null, best = -Infinity;
        for (let i = 0; i < modals.length; i++) {
            const el = modals[i];
            let z = parseInt(el.style.zIndex, 10);
            if (isNaN(z)) z = parseInt(getComputedStyle(el).zIndex, 10) || 0;
            if (z >= best) { best = z; top = el; }
        }
        return top;
    }
    function backdropFadeMs() {
        return (window.matchMedia && window.matchMedia('(max-width: 767.98px), (pointer: coarse)').matches) ? 0 : 200;
    }
    function showBackdrop() {
        // 快速重开时复用还没淡出完的旧遮罩，避免页面上短暂叠出两层遮罩。
        if (backdropTimer) { clearTimeout(backdropTimer); backdropTimer = 0; }
        if (!backdropEl) {
            backdropEl = document.createElement('div');
            backdropEl.className = 'ui-backdrop show';
            // 点遮罩 = 关闭最上层浮层。缺这一条时:点外部抽屉不关,但透明遮罩留在页面上,
            // 之后所有点击都被它吃掉 —— 表现就是"设置打不开/页面点不动"(2026-11-12 实测)。
            backdropEl.addEventListener('click', function () {
                const modal = topOpenModal();
                if (modal && typeof Modal !== 'undefined' && Modal.getOrCreateInstance) {
                    Modal.getOrCreateInstance(modal).hide();
                    return;
                }
                const off = document.querySelector('.offcanvas.showing, .offcanvas-md.showing');
                if (off) Offcanvas.getOrCreateInstance(off).hide();
            });
            document.body.appendChild(backdropEl);
        }
        const firstForThisLock = backdropCount === 0;
        if (backdropEl.isConnected) backdropEl.style.transition = 'none';
        backdropEl.style.pointerEvents = '';
        backdropEl.classList.remove('fade');
        backdropEl.classList.add('show');
        if (backdropEl.isConnected) { void backdropEl.offsetWidth; backdropEl.style.transition = ''; }
        if (firstForThisLock) lockScroll();
        backdropCount += 1;
    }
    /* 锁定页面滚动时把滚动条占的宽度补回 body(2026-11-12)。
       不补的话:一开弹窗 overflow:hidden 让滚动条消失,整页内容向右跳 15px,
       关掉再跳回来 —— 就是"每次弹窗页面晃一下"。CSS 的 scrollbar-gutter:stable
       是主手段,这里是给不支持该属性/浮层嵌套时的兜底,用计数器避免嵌套时提前解锁。 */
    let scrollLocks = 0;
    function lockScroll() {
        scrollLocks += 1;
        if (scrollLocks > 1) return;
        // 支持 scrollbar-gutter 的浏览器已经预留了滚动条位,再补 body padding 会双重补偿、内容横跳。
        const hasGutter = !!(window.CSS && CSS.supports && CSS.supports('scrollbar-gutter', 'stable'));
        const gap = hasGutter ? 0 : Math.round(window.innerWidth - document.documentElement.clientWidth);
        document.body.style.overflow = 'hidden';
        if (gap > 0) {
            document.body.style.paddingRight = gap + 'px';
            document.body.dataset.navScrollPad = String(gap);
        }
    }
    function unlockScroll() {
        scrollLocks = Math.max(0, scrollLocks - 1);
        if (scrollLocks > 0) return;
        document.body.style.overflow = '';
        if (document.body.dataset.navScrollPad) {
            document.body.style.paddingRight = '';
            delete document.body.dataset.navScrollPad;
        }
    }

    function hideBackdrop() {
        backdropCount = Math.max(0, backdropCount - 1);
        if (backdropCount === 0 && backdropEl) {
            const b = backdropEl;
            unlockScroll();
            b.classList.add('fade');
            b.classList.remove('show');
            b.style.pointerEvents = 'none';
            if (backdropTimer) clearTimeout(backdropTimer);
            const ms = backdropFadeMs();
            const remove = function () {
                backdropTimer = 0;
                if (backdropEl === b && backdropCount === 0) {
                    backdropEl = null;
                    b.remove();
                }
            };
            if (ms <= 0) remove();
            else backdropTimer = setTimeout(remove, ms);
        }
    }
    // ESC 逐层出栈:旧实现只有单个全局处理器,后开的弹窗会覆盖前一个的,
    // 关掉第二个后第一个弹窗按 ESC 失灵(2026-10-06 修复)
    const escStack = [];
    function onEsc(cb) { escStack.push(cb); return cb; }
    function offEsc(cb) {
        const i = escStack.lastIndexOf(cb);
        if (i >= 0) escStack.splice(i, 1);
    }
    document.addEventListener('keydown', function (e) {
        if (e.key !== 'Escape' || !escStack.length) return;
        // 页内确认层/输入层在弹窗之上：Esc 先归最顶层 confirm 处理，别顺手把背后的弹窗也关了
        // 命令面板 / 足迹面板同理：它们自己收 Esc，这里不再往下关弹窗(2026-12-26)
        if (document.querySelector('.nav-confirm-back')
            || document.body.classList.contains('nav-cmd-open')
            || document.body.classList.contains('nav-foot-open')) return;
        // 下拉菜单开着时 Esc 先收菜单(交给下方冒泡监听 closeOpenMenus),别把背后的弹窗一起关掉(2026-12-26)
        const openMenus = document.querySelectorAll('.dropdown-menu.show');
        for (let i = 0; i < openMenus.length; i++) {
            if ((openMenus[i]._uiAutoClose || 'true') !== 'false') return;
        }
        const cb = escStack[escStack.length - 1];
        cb();
    }, true);

    // 焦点管理(2026-12-27):弹窗/抽屉打开时把焦点收进去并在内部循环 Tab,关闭后还给触发元素。
    // 不往背景加 inert(页面里有 fixed 的桌宠/提示层),靠 Tab 循环把焦点关在浮层内。
    const focusTraps = [];
    function focusablesIn(root) {
        return Array.prototype.slice.call(root.querySelectorAll(
            'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
        )).filter(function (el) { return !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length); });
    }
    function topOverlayOwnsFocus() {
        // 确认层/命令面板/足迹面板自己管焦点(Tab 陷阱或按键),弹窗陷阱别抢
        return !!(document.querySelector('.nav-confirm-back')
            || document.body.classList.contains('nav-cmd-open')
            || document.body.classList.contains('nav-foot-open'));
    }
    function pushFocusTrap(el, target) {
        if (focusTraps.some(function (t) { return t.el === el; })) return;
        const prev = document.activeElement;
        if (target && !target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1');
        focusTraps.push({ el: el, root: target || el, prev: prev });
        if (target) {
            target.style.outline = 'none';
            try { target.focus({ preventScroll: true }); } catch (e) { try { target.focus(); } catch (e2) {} }
        }
    }
    function popFocusTrap(el) {
        for (let i = focusTraps.length - 1; i >= 0; i--) {
            if (focusTraps[i].el !== el) continue;
            const t = focusTraps.splice(i, 1)[0];
            if (t.prev && t.prev.isConnected && !t.el.contains(t.prev) && typeof t.prev.focus === 'function') {
                try { t.prev.focus({ preventScroll: true }); } catch (e) { try { t.prev.focus(); } catch (e2) {} }
            }
            break;
        }
    }
    document.addEventListener('keydown', function (e) {
        if (e.key !== 'Tab' || !focusTraps.length || topOverlayOwnsFocus()) return;
        const t = focusTraps[focusTraps.length - 1];
        const items = focusablesIn(t.root);
        if (!items.length) {
            e.preventDefault();
            try { t.root.focus({ preventScroll: true }); } catch (err) {}
            return;
        }
        const idx = items.indexOf(document.activeElement);
        if (idx < 0) {
            e.preventDefault();
            (e.shiftKey ? items[items.length - 1] : items[0]).focus();
        } else if (!e.shiftKey && idx === items.length - 1) {
            e.preventDefault(); items[0].focus();
        } else if (e.shiftKey && idx === 0) {
            e.preventDefault(); items[items.length - 1].focus();
        }
    }, true);

    // 弹窗进出场动画(animate skill 规范:occasional 档,200ms 强 ease-out,只动 transform+opacity;
    // 动画挂 .modal-content——拖拽用的 transform 在 .modal-dialog 上,互不打架;减少动态时退化为纯淡入)
    (function () {
        const st = document.createElement('style');
        st.textContent =
            // 2026-12-22:入场动画只留给桌面鼠标端(悬停精确指针 + 宽屏)。手机/触屏(尤其 iOS WebKit)
            // 对「新合成层 + transform 动画」容易白闪/掉帧重绘,弹窗与遮罩改为同一帧直接出现、完全不做动画。
            '@media (prefers-reduced-motion: no-preference) and (hover: hover) and (pointer: fine) and (min-width: 768px) {' +
            '  .modal.show .modal-content { animation: uiModalIn .18s cubic-bezier(0.23, 1, 0.32, 1); }' +
            '  .modal.closing .modal-content { animation: uiModalOut .18s cubic-bezier(0.4, 0, 0.2, 1) forwards; }' +
            '}' +
            '@media (prefers-reduced-motion: reduce), (hover: none), (pointer: coarse), (max-width: 767.98px) {' +
            '  .modal.show .modal-content { animation: none; }' +
            '  .modal.closing .modal-content { animation: none; }' +
            '}' +
            '.modal.closing, .modal.closing .modal-content { pointer-events: none !important; }' +
            // 2026-12-21:入场只做 6px 轻抬升,不再从 opacity:0 淡入——遮罩已同帧变暗,
            // 避免移动端低帧率下第一帧透明、下一帧直接全显的“闪一下”观感。
            '@keyframes uiModalIn { from { transform: translateY(6px); } to { transform: none; } }' +
            '@keyframes uiModalOut { from { opacity: 1; transform: none; } to { opacity: 0; transform: translateY(6px); } }';
        document.head.appendChild(st);
    })();

    // 界面开合音效钩子(2026-10-25):实现在 pet.js(开关 navPetUiSound),这里只负责喊一嗓子
    function uiSound(kind) {
        try { if (window.petUiSound) window.petUiSound(kind); } catch (e) {}
    }
    /* ---------- Modal ---------- */
    // 事件桥接:页面 JS 用 jQuery .on('show.bs.modal') 监听,原生 CustomEvent 到不了 jQuery 处理器,
    // 必须双发(原生给非 jQuery 监听者,jQuery trigger 给 .on 监听者)——缺了它"添加站点"的表单重置从不执行
    function uiFire(el, type) {
        el.dispatchEvent(new CustomEvent(type, { bubbles: true }));
        if (window.jQuery) window.jQuery(el).trigger(type);
    }
    // 弹窗可拖拽/可缩放(全局增强,用户要求"窗口不要一直一个大小"):
    // 标题栏拖拽移动(双击标题栏复位),右下角拉拽缩放。只在首次 show 时装配一次。
    // ⚠️ 尺寸来源:兼容层里 .modal-dialog 是 w-auto,宽窄全靠 max-width(max-w-lg / modal-lg)。
    // 直接把 max-width 置 none,width:auto 就会退回"铺满整屏"——先把上限量成显式宽度再放开,
    // 初始尺寸不变、缩放又有余量。窄屏用 min() 让它在视口内收窄。
    function uiMakeMovable(modalEl) {
        if (modalEl._uiMovable) return;
        modalEl._uiMovable = true;
        const dialog = modalEl.querySelector('.modal-dialog');
        if (!dialog) return;
        // 点击弹窗内容以外的区域(遮罩/弹窗容器空白)= 关闭当前弹窗；要求按下与抬起都在内容外，
        // 防止在输入框里拖选文字、松手滑到外面时把弹窗误关。
        let modalDownOutside = false;
        function modalOutsideTarget(target) {
            return !(target && target.closest && (target.closest('.modal-content') || target.closest('.nav-resize-corner')));
        }
        modalEl.addEventListener('pointerdown', function (ev) {
            modalDownOutside = modalOutsideTarget(ev.target);
        }, true);
        modalEl.addEventListener('click', function (ev) {
            const inst = modalEl._uiModal;
            const outside = modalOutsideTarget(ev.target);
            const fromOutside = modalDownOutside;
            modalDownOutside = false;
            if (!inst || inst._static) return;
            if (!outside) return;
            if (ev.isTrusted && !fromOutside) return;
            inst.hide();
        });
        // 2026-11-28:宠物设置窗要自己守 max-width/max-height(拖拽缩放也不能越界),
        // 用 data-keep-max-width 标记后这里不把 max-width 置 none。
        const keepMaxWidth = modalEl.hasAttribute('data-keep-max-width');
        dialog._uiKeepMaxWidth = keepMaxWidth;
        const cap = parseFloat(getComputedStyle(dialog).maxWidth);
        if (cap > 0 && !keepMaxWidth) {
            dialog._uiBaseWidth = 'min(' + Math.round(cap) + 'px, calc(100vw - 2rem))';
            dialog.style.width = dialog._uiBaseWidth;
            dialog.style.maxWidth = 'none';
        }
        // 原生 resize:both 的抓手会盖在 .nav-resize-corner 上并绕过视口上限,统一交给 nav-modal-move 的 JS 缩放角
        dialog.style.resize = 'none';
        dialog.style.overflow = 'auto';
        // ⚠️ 缩放抓手的命门:tailwind 里 `.modal-dialog{pointer-events:none}`(点击透传给
        // .modal-content),而原生 resize 抓手属于 dialog 本身 —— 不改成 auto,右下角
        // 能看见斜纹却怎么也拖不动(2026-11-18 用户实测"拖拽大小没反应")。
        dialog.style.pointerEvents = 'auto';
        // 标题栏拖动/缩放统一交给 nav-modal-move.js（pointer events + left/top + 缩放角），
        // 这里只保留弹窗初始宽度和双击标题栏复位，避免两套拖拽同时改 transform 与 left/top。
        const header = dialog.querySelector('.modal-header');
        if (header) {
            header.style.userSelect = 'none';
            header.addEventListener('dblclick', function (ev) {
                if (ev.target.closest('.btn, .btn-close, input, select, textarea, a, label')) return;
                dialog.style.position = '';
                dialog.style.transform = '';
                dialog.style.left = '';
                dialog.style.top = '';
                dialog.style.right = '';
                dialog.style.bottom = '';
                dialog.style.margin = '';
                dialog.style.maxHeight = dialog.querySelector('.nav-resize-corner') ? 'calc(100vh - 24px)' : '';
                if (dialog._uiBaseWidth && !dialog._uiKeepMaxWidth) {
                    dialog.style.width = dialog._uiBaseWidth;
                    dialog.style.removeProperty('max-width');
                } else {
                    dialog.style.removeProperty('width');
                    if (!dialog._uiKeepMaxWidth) dialog.style.removeProperty('max-width');
                }
                dialog.style.height = '';
            });
        }
    }
    const Modal = function (el, config) {
        this._el = typeof el === 'string' ? document.querySelector(el) : el;
        this._static = !!(config && config.backdrop === 'static');
    };
    function canAnimateModal() {
        return !!(window.matchMedia && window.matchMedia(
            '(prefers-reduced-motion: no-preference) and (hover: hover) and (pointer: fine) and (min-width: 768px)'
        ).matches);
    }
    Modal.prototype.show = function () {
        const el = this._el;
        // 关闭淡出途中重新打开:取消收尾定时器,继续用同一个弹窗
        if (el._uiHideTimer) { clearTimeout(el._uiHideTimer); el._uiHideTimer = 0; }
        el.classList.remove('closing');
        el.style.pointerEvents = '';
        if (el.classList.contains('show')) return;   // 已显示:重复 show 不重复计数/不加遮罩
        uiSound('open');
        uiFire(el, 'show.bs.modal');
        if (!el._uiModal) el._uiModal = this;
        uiMakeMovable(el);
        el.classList.add('show');
        el.style.display = 'block';
        modalOpenCount += 1;
        // 2026-11-27:叠开弹窗(添加站点 → 选择图标)时后开的必须压在上面。
        // 原来所有 .modal.show 同一层,z-index 相同、DOM 靠后的反而盖住后开的,
        // 图标选择器就被「添加站点」整块挡住、点不到。
        // 叠层按当前还看得见的弹窗(含 180ms 淡出中的)算，别让新弹窗复用正在淡出那层的 z(2026-12-26)
        var visibleLayers = 0;
        document.querySelectorAll('.modal.show, .modal.closing').forEach(function (m) {
            if (m !== el) visibleLayers += 1;
        });
        el.style.zIndex = String(1050 + (visibleLayers + 1) * 10);
        document.body.classList.add('ui-modal-open');
        if (!this._static) showBackdrop();
        const self = this;
        this._escCb = onEsc(function () { if (!self._static) self.hide(); });
        pushFocusTrap(el, el.querySelector('.modal-content') || el);
        uiFire(el, 'shown.bs.modal');
    };
    Modal.prototype.hide = function () {
        const el = this._el;
        if (!el.classList.contains('show')) { offEsc(this._escCb); return; }   // 未显示只摘 ESC,不误减计数
        uiSound('close');
        uiFire(el, 'hide.bs.modal');
        el.classList.remove('show');
        el.classList.add('closing');
        modalOpenCount = Math.max(0, modalOpenCount - 1);   // 叠开的另一个弹窗还在时不能解锁 body 滚动
        if (modalOpenCount === 0) document.body.classList.remove('ui-modal-open');
        if (!this._static) hideBackdrop();
        offEsc(this._escCb);
        popFocusTrap(el);
        const finishHide = function () {
            if (el._uiHideTimer) { clearTimeout(el._uiHideTimer); el._uiHideTimer = 0; }
            el.classList.remove('closing');
            if (!el.classList.contains('show')) el.style.display = 'none';
            uiFire(el, 'hidden.bs.modal');
        };
        if (canAnimateModal()) el._uiHideTimer = setTimeout(finishHide, 180);
        else finishHide();
    };
    Modal.getInstance = function (el) {
        const el2 = typeof el === 'string' ? document.querySelector(el) : el;
        return el2 && el2._uiModal ? el2._uiModal : null;
    };
    Modal.getOrCreateInstance = function (el, config) {
        const el2 = typeof el === 'string' ? document.querySelector(el) : el;
        if (!el2) return { show() {}, hide() {} };
        if (!el2._uiModal) el2._uiModal = new Modal(el2, config);
        return el2._uiModal;
    };
    Modal.prototype.dispose = function () {};

    /* ---------- Dropdown ---------- */
    /* 分栏模式(.lyr-cols 的 CSS columns)下,分类头的 ... 菜单是列内绝对定位:
       菜单一旦向下超出一个分类,就会被后续分类的卡片(半透明毛玻璃)盖住甚至裁掉。
       另外弹窗 .modal-body 自带 overflow:auto,里面的地址/模型下拉也会被滚动区裁掉。
       打开时把菜单临时挂到 body 上做 fixed 定位,关闭时原位插回 —— 不再受列碎片、
       后续兄弟或滚动容器影响。只在分栏容器或弹窗正文内生效,顶栏/筛选等其他下拉不走这条路。 */
    function portalMenu(menu, toggle) {
        // 2026-12-21:手机端标签筛选 / 顶栏「更多」不再挂在小按钮下，统一挂到 body 做底部抽屉；
        // 既不受 sticky 顶栏毛玻璃包含块影响，也不会再向右溢出屏幕。
        const mobileSheet = menu.classList.contains('nav-mobile-sheet-menu') &&
            window.matchMedia && window.matchMedia('(max-width: 767.98px)').matches;
        if (!mobileSheet && !menu.closest('.nav-hub.lyr-cols') && !menu.closest('.modal-body')) return;
        // 分类菜单原来靠 closest('.nav-cat') 找分类;挂到 body 后链断了,先把分类名带上。
        const cat = menu.closest('.nav-cat');
        if (cat && cat.getAttribute('data-collapse-id')) {
            menu.setAttribute('data-cat', cat.getAttribute('data-collapse-id'));
        }
        menu._uiHome = { parent: menu.parentNode, next: menu.nextSibling };
        document.body.appendChild(menu);
        menu._uiPortal = true;
        menu.classList.add('nav-menu-portal');
        if (mobileSheet) {
            menu.classList.add('nav-mobile-sheet');
            return;
        }
        placePortalMenu(menu, toggle);
    }
    function placePortalMenu(menu, toggle) {
        if (!menu._uiPortal) return;
        const tr = toggle.getBoundingClientRect();
        menu.style.maxHeight = '';
        menu.style.overflowY = '';
        const mw = menu.offsetWidth;
        const mh = menu.offsetHeight;
        let left = tr.right - mw;
        let top = tr.bottom + 4;
        if (top + mh > window.innerHeight - 8) {
            if (tr.top - mh - 4 >= 8) top = tr.top - mh - 4;
            else {
                top = 8;
                menu.style.maxHeight = Math.max(120, window.innerHeight - 16) + 'px';
                menu.style.overflowY = 'auto';
            }
        }
        left = Math.max(8, Math.min(left, window.innerWidth - mw - 8));
        menu.style.position = 'fixed';
        menu.style.left = left + 'px';
        menu.style.top = top + 'px';
        menu.style.right = 'auto';
        menu.style.bottom = 'auto';
        menu.style.margin = '0';
    }
    function unportalMenu(menu) {
        if (!menu || !menu._uiPortal) return;
        menu.classList.remove('nav-menu-portal');
        menu.classList.remove('nav-mobile-sheet');
        ['position', 'left', 'top', 'right', 'bottom', 'margin', 'maxHeight', 'overflowY']
            .forEach(function (p) { menu.style[p] = ''; });
        const home = menu._uiHome;
        if (home && home.parent) home.parent.insertBefore(menu, home.next);
        menu._uiPortal = false;
        menu._uiHome = null;
    }
    // 页面滚动/改窗口大小时,列坐标已经变了,直接收起而不是让菜单悬在原地。
    window.addEventListener('scroll', function () {
        document.querySelectorAll('.nav-menu-portal.show').forEach(closeMenu);
    }, { capture: true, passive: true });
    window.addEventListener('resize', function () {
        document.querySelectorAll('.nav-menu-portal.show').forEach(closeMenu);
    });

    /* 关闭单个菜单:统一走事件 + aria(2026-11-14)。
       旧实现直接 remove('show'),于是"点空白关闭"这条路径上:
         - hide.bs.dropdown 从不派发 → 靠它收尾的逻辑(标签云、tooltip)收不到通知;
         - 没有 _uiToggle 的菜单会留下 aria-expanded="true"。 */
    function closeMenu(menu) {
        if (!menu || !menu.classList.contains('show')) return;
        uiFire(menu, 'hide.bs.dropdown');
        menu.classList.remove('show');
        unportalMenu(menu);
        const toggle = menu._uiToggle ||
            (menu.parentElement && menu.parentElement.querySelector('[data-bs-toggle="dropdown"]'));
        if (toggle) toggle.setAttribute('aria-expanded', 'false');
        uiFire(menu, 'hidden.bs.dropdown');
    }
    function closeOpenMenus(except) {
        document.querySelectorAll('.dropdown-menu.show').forEach(function (m) {
            if (m === except) return;
            // auto-close=false:点外面也不收(Bootstrap 同义)
            if ((m._uiAutoClose || 'true') === 'false') return;
            closeMenu(m);
        });
    }
    function toggleDropdown(toggle) {
        // 优先取紧邻的下一个兄弟(工具栏同排多组下拉),否则在父元素内找
        let menu = null;
        const next = toggle.nextElementSibling;
        if (next && next.classList.contains('dropdown-menu')) menu = next;
        else menu = toggle.parentElement.querySelector('.dropdown-menu') ||
                   getTarget(toggle, 'data-bs-target');
        // 分栏菜单已挂到 body,不在 toggle 兄弟/父容器里了,回查上一次的引用
        if (!menu && toggle._uiMenu && toggle._uiMenu._uiPortal) menu = toggle._uiMenu;
        if (!menu) return;
        const opening = !menu.classList.contains('show');
        // auto-close 语义:true(默认)/ outside / false —— 旧实现完全忽略这个属性,
        // 于是"点条目菜单不收"只能由各调用点自己补(nav-sites.js 里就有两处补丁)。
        menu._uiAutoClose = (toggle.getAttribute('data-bs-auto-close') || 'true').toLowerCase();
        closeOpenMenus(opening ? menu : null);
        // ⚠️ 事件必须派发(与 Modal/Offcanvas 一致):页面用 'show.bs.dropdown' 做面板懒渲染,
        // 少这一句会让监听者永远收不到事件、面板静默空白(2026-10-16 标签云面板实测踩到)。
        // 目标取 menu(页面监听的正是 #navTagFilterMenu),bubbles 让 .dropdown 容器上的监听也能收到。
        uiSound(opening ? 'open' : 'close');
        if (opening) uiFire(menu, 'show.bs.dropdown'); else uiFire(menu, 'hide.bs.dropdown');
        menu.classList.toggle('show', opening);
        toggle.setAttribute('aria-expanded', opening ? 'true' : 'false');
        menu._uiToggle = toggle;
        toggle._uiMenu = menu;
        if (opening) {
            portalMenu(menu, toggle);
            uiFire(menu, 'shown.bs.dropdown');
        } else {
            unportalMenu(menu);
            uiFire(menu, 'hidden.bs.dropdown');
        }
    }

    /* ---------- Offcanvas ---------- */
    const Offcanvas = function (el) { this._el = typeof el === 'string' ? document.querySelector(el) : el; };
    Offcanvas.prototype.show = function () {
        const el = this._el;
        if (el.classList.contains('showing')) return;   // 幂等:重复 show 不重复计数
        uiSound('open');
        uiFire(el, 'show.bs.offcanvas');
        // Bootstrap 的约定是 showing(过渡中) + show(已打开) 两个类都要有;
        // 这里原来只加 showing,而样式层只给 .show 写了 transform:none ——
        // 于是抽屉一直停在 translateX(100%),完全在视口外(2026-11-14 实测)。
        el.classList.add('showing');
        el.classList.add('show');
        showBackdrop();
        const self = this;
        this._escCb = onEsc(function () { self.hide(); });
        pushFocusTrap(el, el);
        uiFire(el, 'shown.bs.offcanvas');
    };
    Offcanvas.prototype.hide = function () {
        const el = this._el;
        if (!el.classList.contains('showing')) { offEsc(this._escCb); return; }
        uiSound('close');
        uiFire(el, 'hide.bs.offcanvas');
        el.classList.remove('showing');
        el.classList.remove('show');
        hideBackdrop();
        offEsc(this._escCb);
        popFocusTrap(el);
        uiFire(el, 'hidden.bs.offcanvas');
    };
    Offcanvas.getInstance = function (el) {
        const el2 = typeof el === 'string' ? document.querySelector(el) : el;
        return el2 && el2._uiOff ? el2._uiOff : null;
    };
    Offcanvas.getOrCreateInstance = function (el) {
        const el2 = typeof el === 'string' ? document.querySelector(el) : el;
        if (!el2) return { show() {}, hide() {} };
        if (!el2._uiOff) el2._uiOff = new Offcanvas(el2);
        return el2._uiOff;
    };

    /* ---------- Tooltip(原生 title 兜底,无需真实现) ---------- */
    const Tooltip = function () {};
    Tooltip.prototype.dispose = function () {};

    /* ---------- Tab(点击即激活,委托层处理 pane 切换) ---------- */
    const Tab = function (el) { this._el = typeof el === 'string' ? document.querySelector(el) : el; };
    Tab.prototype.show = function () {
        this._el.dispatchEvent(new Event('click', { bubbles: true }));
    };
    Tab.getOrCreateInstance = function (el) {
        return new Tab(typeof el === 'string' ? document.querySelector(el) : el);
    };

    /* ---------- 全局事件委托 ---------- */
    document.addEventListener('click', function (e) {
        const toggle = e.target.closest('[data-bs-toggle]');
        const dismiss = e.target.closest('[data-bs-dismiss]');
        // 数据开关
        if (toggle) {
            const type = toggle.getAttribute('data-bs-toggle');
            if (type === 'dropdown') toggleDropdown(toggle);
            else if (type === 'modal') {
                e.preventDefault();
                bootstrap.Modal.getOrCreateInstance(getTarget(toggle, 'data-bs-target')).show();
            }
            else if (type === 'offcanvas') {
                e.preventDefault();
                Offcanvas.getOrCreateInstance(getTarget(toggle, 'data-bs-target')).show();
            }
            else if (type === 'tab') {
                e.preventDefault();
                const pane = getTarget(toggle, 'data-bs-target');
                if (pane) {
                    const nav = toggle.closest('[role="tablist"]') || toggle.parentElement;
                    nav.querySelectorAll('[data-bs-toggle="tab"]').forEach(function (t) {
                        t.classList.remove('active');
                        const p = getTarget(t, 'data-bs-target');
                        if (p) { p.classList.remove('active', 'show'); }
                    });
                    toggle.classList.add('active');
                    pane.classList.add('active', 'show');
                    // 页面靠这个事件记「上次所在 tab」,不发就等于读得到、写不进
                    uiFire(toggle, 'shown.bs.tab');
                }
            }
            else if (type === 'collapse') {
                // 2026-11-24:垫片原先没实现 collapse,任何 data-bs-toggle="collapse"
                // (访客 AI「手动粘贴 AI 回复」)点了完全没反应,面板永久 display:none。
                e.preventDefault();
                const pane = getTarget(toggle, 'data-bs-target');
                if (pane) {
                    const opening = !pane.classList.contains('show');
                    pane.classList.toggle('show', opening);
                    toggle.setAttribute('aria-expanded', opening ? 'true' : 'false');
                    uiFire(pane, opening ? 'shown.bs.collapse' : 'hidden.bs.collapse');
                }
            }
            /* type === 'tooltip':原生 title 兜底,忽略 */
        }
        // 关闭按钮(data-bs-dismiss)
        if (dismiss) {
            const type = dismiss.getAttribute('data-bs-dismiss');
            if (type === 'modal') { const m = findModal(dismiss); if (m && m._uiModal) m._uiModal.hide(); }
            else if (type === 'offcanvas') { const o = findOffcanvas(dismiss); if (o && o._uiOff) o._uiOff.hide(); }
            else if (type === 'alert') { const a = dismiss.closest('.alert'); if (a) a.remove(); }
        }
        // 点条目后按 auto-close 决定收不收:true(默认)收了,outside / false 留着
        const item = e.target.closest('.dropdown-menu .dropdown-item');
        if (item) {
            const m = item.closest('.dropdown-menu');
            if (m && m.classList.contains('show') && (m._uiAutoClose || 'true') === 'true') closeMenu(m);
        }
        // 点击菜单外关闭下拉(auto-close=false 的除外)
        if (!e.target.closest('.dropdown-menu') && !e.target.closest('[data-bs-toggle="dropdown"]')) {
            closeOpenMenus(null);
        }
    });
    document.addEventListener('keydown', function (e) {
        if (e.key === 'Escape') closeOpenMenus(null);
    });

    // Dropdown 不是空壳:页面里有 `bootstrap.Dropdown.getOrCreateInstance(btn).hide()`
    // 和 `clearMenus()` 两处调用,空函数会让「选完档案收下拉」直接抛 TypeError。
    function Dropdown() {}
    Dropdown.getOrCreateInstance = function (toggle) {
        return {
            hide: function () {
                const menu = (toggle && toggle._uiMenu && toggle._uiMenu.classList.contains('show'))
                    ? toggle._uiMenu
                    : (toggle && toggle.parentElement ? toggle.parentElement.querySelector('.dropdown-menu') : null);
                if (menu) closeMenu(menu);
            },
            show: function () { if (toggle) toggleDropdown(toggle); }
        };
    };
    Dropdown.clearMenus = function () { closeOpenMenus(null); };
    window.bootstrap = { Modal: Modal, Dropdown: Dropdown, Offcanvas: Offcanvas, Tooltip: Tooltip, Tab: Tab };
})();
