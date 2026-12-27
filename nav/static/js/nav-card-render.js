/* 站点卡片渲染契约（2026-12-19 统一入口）
   - 服务端首屏：templates/nav/components/_nav_site_card.html 按同一 DOM 契约输出 SSR 卡片。
   - 客户端动态卡（访客本机书签 / 快照覆盖重建 / 子页按钮同步）全部走这里，不再各拼一套。
   契约：.site-card-box > a.site-card（含 .site-name/.site-text/.site-title/.site-meta/.site-tags/.site-url）
        + .site-sub-btn[data-subpages] + .site-star + .site-subs/.site-alts。 */
(function () {
    'use strict';

    // 字母兜底色块:低饱和同族色板,同名恒定一色,不随主题跳色。
    var LETTER_COLORS = ['#b23a2b', '#a35a34', '#8a6a3c', '#6b7a45', '#3f7a68', '#3f6a8a', '#5f5a8c', '#8a4a66'];
    function letterColor(name) {
        var str = String(name == null ? '' : name);
        var h = 0x811c9dc5;
        for (var i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); }
        return LETTER_COLORS[(h >>> 0) % LETTER_COLORS.length];
    }
    // 中文单字在小瓦片里会顶到边,加类去掉左右内边距。
    function letterIsCjk(text) {
        return /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]/.test(String(text || '').charAt(0));
    }
    window.navLetterColor = letterColor;
    window.navLetterIsCjk = letterIsCjk;

    function isEn() {
        return document.documentElement.getAttribute('data-nav-lang') === 'en';
    }
    function subTitle() {
        return isEn() ? 'View sub-pages and mirrors (does not open the main site)'
                      : '查看子页与备用（不打开主站）';
    }
    function subLabel(subs, alts) {
        if (subs) return isEn() ? (subs + ' subs') : ('子页 ' + subs);
        return isEn() ? (alts + ' alt') : ('备用 ' + alts);
    }
    function countLinks(col, counts) {
        var subs = counts && counts.subs != null ? Number(counts.subs)
            : col.querySelectorAll('.site-subs .site-sub').length;
        var alts = counts && counts.alts != null ? Number(counts.alts)
            : col.querySelectorAll('.site-alts .site-alt').length;
        return { subs: subs || 0, alts: alts || 0 };
    }

    // 同步 a[data-has-sub] 与浮动 .site-sub-btn；无子页/备用时删除按钮并清属性。
    function syncSubActions(col, counts) {
        if (!col || !col.querySelector) return;
        var box = col.querySelector('.site-card-box');
        var a = col.querySelector('a.site-card');
        if (!box || !a) return;
        var c = countLinks(col, counts);
        var btn = box.querySelector(':scope > .site-sub-btn');
        if (!c.subs && !c.alts) {
            if (btn) btn.remove();
            a.removeAttribute('data-has-sub');
            a.removeAttribute('data-main-url');
            a.removeAttribute('data-name');
            return;
        }
        a.setAttribute('data-has-sub', '1');
        if (!a.getAttribute('data-main-url')) a.setAttribute('data-main-url', a.getAttribute('href') || '');
        if (!a.getAttribute('data-name')) {
            var nameEl = a.querySelector('.site-title');
            a.setAttribute('data-name', col.getAttribute('data-name') || (nameEl ? nameEl.textContent : '') || '');
        }
        if (!btn) {
            btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'site-sub-btn';
            btn.setAttribute('data-subpages', '1');
            var star = box.querySelector(':scope > .site-star');
            if (star && star.parentNode === box) box.insertBefore(btn, star);
            else box.appendChild(btn);
        }
        var tip = subTitle();
        var text = subLabel(c.subs, c.alts);
        if (btn.getAttribute('title') !== tip) btn.setAttribute('title', tip);
        if (btn.getAttribute('aria-label') !== tip) btn.setAttribute('aria-label', tip);
        var span = btn.querySelector('span');
        var ic = btn.querySelector('i');
        if (!ic || !span) {
            btn.innerHTML = '<i class="fas fa-layer-group" aria-hidden="true"></i><span></span>';
            span = btn.querySelector('span');
        }
        if (span.textContent !== text) span.textContent = text;
    }

    // 重建 .site-subs / .site-alts（直接挂在 [data-site-item] 下，与 SSR 模板一致）。
    function renderSubLinks(col, children, alternates) {
        if (!col) return;
        var oldSubs = col.querySelector('.site-subs'); if (oldSubs) oldSubs.remove();
        var oldAlts = col.querySelector('.site-alts'); if (oldAlts) oldAlts.remove();
        function build(cls, itemCls, list) {
            if (!list || !list.length) return;
            var wrap = document.createElement('div');
            wrap.className = cls + ' d-none';
            list.forEach(function (item) {
                var a = document.createElement('a');
                a.className = itemCls;
                a.href = item.url || '';
                a.setAttribute('data-name', item.name || item.url || '');
                a.setAttribute('data-tag', item.tag || '');
                wrap.appendChild(a);
            });
            col.appendChild(wrap);
        }
        build('site-subs', 'site-sub', children);
        build('site-alts', 'site-alt', alternates);
        syncSubActions(col, { subs: (children || []).length, alts: (alternates || []).length });
    }

    // 重建卡片标签行：子页/备用胶囊 + 标签 chip（与 SSR .site-tags 结构一致）。
    function rebuildTags(col, tags, counts) {
        if (!col) return;
        var old = col.querySelector('.site-tags');
        if (old) old.remove();
        var c = countLinks(col, counts);
        tags = tags || [];
        if (!tags.length && !c.subs && !c.alts) {
            syncSubActions(col, c);
            return;
        }
        var row = document.createElement('div');
        row.className = 'site-tags';
        function pill(n, kind) {
            var el = document.createElement('span');
            el.className = 'badge site-tag site-tag--link';
            el.setAttribute('data-subpages', '1');
            el.setAttribute('role', 'button');
            el.tabIndex = 0;
            el.title = subTitle();
            el.textContent = subLabel(kind === 'sub' ? n : 0, kind === 'alt' ? n : 0);
            row.appendChild(el);
        }
        if (c.subs) pill(c.subs, 'sub');
        if (c.alts) pill(c.alts, 'alt');
        tags.forEach(function (t) {
            var chip = document.createElement('span');
            chip.className = 'site-tagchip';
            chip.setAttribute('data-tag', t);
            chip.title = '点击按此标签筛选';
            chip.textContent = t;
            row.appendChild(chip);
        });
        var urlEl = col.querySelector('a.site-card .site-url');
        if (urlEl && urlEl.parentNode) urlEl.parentNode.insertBefore(row, urlEl);
        else col.appendChild(row);
        syncSubActions(col, c);
    }

    // 访客本机书签卡：按同一份 DOM 契约构建，操作按钮保留访客专用的 .ng-actions / .ng-pin。
    function buildGuestCard(it, archivedView, ctx) {
        ctx = ctx || {};
        var childN = (it.children || []).length;
        var altN = (it.alternates || []).length;
        var col = document.createElement('div');
        col.className = 'col-md-4 col-lg-3' + (archivedView ? ' site-archived' : '');
        col.setAttribute('data-site-item', '');
        col.setAttribute('data-url', it.url);
        col.setAttribute('data-name', it.name || '');
        col.setAttribute('data-cat', it.category || '');
        col.setAttribute('data-tags', JSON.stringify(it.tags || []));
        col.setAttribute('data-search', [it.name, it.url, it.category, it.subcat, it.description, (it.tags || []).join(' ')].join(' ').toLowerCase());
        var box = document.createElement('div');
        box.className = 'site-card-box';

        if (!archivedView && ctx.bulkMode) {
            var ck = document.createElement('input');
            ck.type = 'checkbox';
            ck.className = 'ng-check';
            ck.setAttribute('data-url', it.url);
            box.appendChild(ck);
        }
        var a = document.createElement('a');
        a.className = 'site-card';
        a.href = it.url;
        a.target = (window.navOpenMode && window.navOpenMode() === 'self') ? '_self' : '_blank';
        if (a.target === '_blank') a.rel = 'noopener noreferrer';
        if (childN || altN) {
            a.setAttribute('data-has-sub', '1');
            a.setAttribute('data-main-url', it.url);
            a.setAttribute('data-name', it.name || it.url);
        }
        a.addEventListener('click', function () { if (ctx.onOpen) ctx.onOpen(); });

        var nameRow = document.createElement('div');
        nameRow.className = 'site-name';
        var favwrap = document.createElement('span');
        favwrap.className = 'site-favwrap';
        function letterFav() {
            var f = document.createElement('span');
            var text = String(it.iconText || (it.name || it.url).replace(/^https?:\/\//, '').charAt(0)).toUpperCase().slice(0, 2);
            f.className = 'site-fav fav-letter' + (letterIsCjk(text) ? ' is-cjk' : '');
            f.style.background = it.iconColor || letterColor(it.name || it.url || text);
            f.style.setProperty('--fav-fs', (it.iconSize || 10) + 'px');
            f.textContent = text;
            return f;
        }
        // 多源兜底链：本机缓存 → 书签 favicon → favicon.im → Google s2 → 字母块。
        (function renderFav() {
            var host = '';
            try { host = new URL(it.url).hostname; } catch (e) { host = ''; }
            var cache = ctx.favCache || {};
            var sources = [];
            if (it.favicon && /^data:/i.test(it.favicon)) {
                sources.push(it.favicon);
            } else {
                if (host && cache[host]) sources.push(cache[host]);
                if (it.favicon) sources.push(it.favicon);
                if (host) {
                    sources.push('https://favicon.im/' + host);
                    sources.push('https://www.google.com/s2/favicons?domain=' + encodeURIComponent(host) + '&sz=32');
                }
            }
            var idx = 0;
            function mount() {
                var img = document.createElement('img');
                img.className = 'site-fav ng-meta-fav-img';
                img.alt = '';
                img.loading = 'lazy';
                img.decoding = 'async';
                img.addEventListener('error', advance);
                img.src = sources[idx];
                favwrap.appendChild(img);
            }
            function advance() {
                idx += 1;
                if (idx < sources.length) { mount(); return; }
                var l = letterFav();
                if (favwrap.firstChild) favwrap.replaceChild(l, favwrap.firstChild);
                else favwrap.appendChild(l);
            }
            if (!sources.length) favwrap.appendChild(letterFav());
            else mount();
        })();
        var text = document.createElement('span');
        text.className = 'site-text';
        var title = document.createElement('span');
        title.className = 'site-title';
        title.textContent = it.name || it.url;
        var meta = document.createElement('span');
        meta.className = 'site-meta';
        meta.textContent = it.description || (ctx.hostOf ? ctx.hostOf(it.url) : it.url);
        text.appendChild(title);
        text.appendChild(meta);
        nameRow.appendChild(favwrap);
        nameRow.appendChild(text);
        a.appendChild(nameRow);
        var urlEl = document.createElement('div');
        urlEl.className = 'site-url';
        urlEl.textContent = it.url;
        a.appendChild(urlEl);
        box.appendChild(a);

        var star = document.createElement('button');
        star.type = 'button';
        star.className = 'site-star';
        star.setAttribute('data-url', it.url);
        star.setAttribute('aria-label', '加入常用收藏');
        var starIcon = document.createElement('i');
        starIcon.className = 'far fa-star';
        star.appendChild(starIcon);
        box.appendChild(star);

        var actions = document.createElement('div');
        actions.className = 'ng-actions';
        function actBtn(cls, titleText, iconCls, handler) {
            var b = document.createElement('button');
            b.type = 'button';
            b.className = cls;
            b.title = titleText;
            b.innerHTML = '<i class="' + iconCls + '"></i>';
            b.addEventListener('click', handler);
            actions.appendChild(b);
            return b;
        }
        if (archivedView) {
            actBtn('ng-edit', '恢复到主列表', 'fas fa-rotate-left', function () { if (ctx.onRestore) ctx.onRestore(); });
            actBtn('ng-del', '彻底删除', 'fas fa-times', function () { if (ctx.onDelete) ctx.onDelete(); });
        } else {
            var pinCls = 'ng-pin' + (it.pinned ? ' on' : '');
            actBtn(pinCls, it.pinned ? '取消置顶' : '置顶', 'fas fa-arrow-up-long', function () { if (ctx.onTogglePin) ctx.onTogglePin(); });
            actBtn('ng-edit', '编辑', 'fas fa-pen', function () { if (ctx.onEdit) ctx.onEdit(); });
            actBtn('ng-del', '删除', 'fas fa-times', function () { if (ctx.onDelete) ctx.onDelete(); });
        }
        box.appendChild(actions);
        col.appendChild(box);

        renderSubLinks(col, it.children || [], it.alternates || []);
        rebuildTags(col, it.tags || [], { subs: childN, alts: altN });
        return col;
    }

    window.NavCardRender = {
        letterColor: letterColor,
        letterIsCjk: letterIsCjk,
        isEn: isEn,
        subTitle: subTitle,
        subLabel: subLabel,
        syncSubActions: syncSubActions,
        renderSubLinks: renderSubLinks,
        rebuildTags: rebuildTags,
        buildGuestCard: buildGuestCard
    };
})();
