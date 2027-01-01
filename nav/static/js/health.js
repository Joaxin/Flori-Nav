/* 死链篮 + 保养总览 + 点击热力（边界约定见 pet.js 文件头）。
   死链篮收 linktest 结果存 localStorage(navDeadBasket)；保养总览只扫卡片 data-*，分档纯函数 navMaintenanceBuckets；
   休眠走 POST api/nav/archive，状态落 NavSite.archived_at；点击热力按 data-clicks 调卡片底色；URL 读 #navHealthUrls。
   对外：navBasketFromResults/navBasketOpen/navBasketRefreshBadge/navApplyClickHeat/navMaintenanceBuckets。 */
jQuery(function ($) {
    'use strict';
    const csrf = window.navCsrf, showToast = window.navToast;
    function navTr(key, zhDefault, vars) {
        try {
            if (window.NavI18n && window.NavI18n.t) {
                var v = window.NavI18n.t(key, vars);
                if (v && v !== key) return v;
            }
        } catch (e) {}
        var s = zhDefault || key;
        if (vars) s = s.replace(/\{(\w+)\}/g, function (m, k) { return vars[k] != null ? vars[k] : m; });
        return s;
    }
    const HEALTH_URLS = (() => {
        try { return JSON.parse(document.getElementById('navHealthUrls').textContent) || {}; } catch (e) { return {}; }
    })();
    const LT_CHECK_URL = (() => {
        try { return JSON.parse(document.getElementById('navLtUrls').textContent).check || ''; } catch (e) { return ''; }
    })();   // 复用测活端点试备用
    // 带超时的 JSON 请求:服务端不回/网络假死时到点 abort,按钮和状态不会永久卡在中间态(2026-12-26)
    function hJson(url, opts, ms) {
        opts = Object.assign({}, opts || {});
        const ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
        let timer = 0;
        if (ctrl) {
            opts.signal = ctrl.signal;
            timer = setTimeout(function () { try { ctrl.abort(); } catch (e) {} }, ms || 15000);
        }
        const done = function () { if (timer) { clearTimeout(timer); timer = 0; } };
        return fetch(url, opts).then(function (r) { return r.json(); })
            .then(function (d) { done(); return d; }, function (err) { done(); throw err; });
    }
    const BASKET_KEY = 'navDeadBasket';
    const BASKET_MAX = 80;
    const STALE_DAYS = 30;

    function basketGet() {
        try { const v = JSON.parse(window.navStorageGet(BASKET_KEY)); return Array.isArray(v) ? v : []; }
        catch (e) { return []; }
    }
    function basketSet(list) { try { localStorage.setItem(BASKET_KEY, JSON.stringify(list.slice(0, BASKET_MAX))); } catch (e) {} }

    function navBasketRefreshBadge() {
        const n = basketGet().length;
        // 桌面顶栏 + 手机「更多」菜单各有一枚角标，统一按 data 钩子同步
        document.querySelectorAll('[data-nav-basket-count]').forEach(function (badge) {
            badge.textContent = n > 99 ? '99+' : n;
            badge.classList.toggle('d-none', n === 0);
        });
        const mi = document.getElementById('navPetBasketItem');
        if (mi) mi.textContent = n ? navTr('hs.basket-n', '死链篮（{n}）', {n: n}) : navTr('hs.basket-empty', '死链篮（空）');
        return n;
    }

    // linktest.js 每轮体检完成时回调:叼走这批打不开的
    window.navBasketFromResults = function (deadList) {
        if (!deadList || !deadList.length) return 0;
        const list = basketGet();
        const known = {};
        list.forEach(function (it) { known[it.url] = 1; });
        let added = 0;
        deadList.forEach(function (d) {
            if (known[d.url]) return;
            known[d.url] = 1;
            const info = (window.siteMap || {})[d.url] || {};
            list.unshift({url: d.url, name: info.name || d.url, error: String(d.error || '').slice(0, 120), ts: Date.now()});
            added++;
        });
        basketSet(list);
        navBasketRefreshBadge();
        if (added && window.navPetState) {
            window.navPetState('fail');
            window.navPetSay(navTr('hs.pet-basket', '我把 {n} 个打不开的叼回篮子了,记得处理~', {n: added}), 4200);
        }
        return added;
    };

    function esc(s) {
        return $('<div>').text(s == null ? '' : String(s)).html().replace(/"/g, '&quot;');
    }

    /* 后端异常类名 → 人话：标签只给结论，原始异常放 Tooltip */
    const ERR_LABELS = [
        [/ProxyError/i, 'hs.err-proxy', '代理连接失败'],
        [/SSLError|CERTIFICATE_VERIFY/i, 'hs.err-ssl', 'SSL 异常'],
        [/Timeout/i, 'hs.err-timeout', '连接超时'],
        [/NameResolution|DNS|getaddrinfo/i, 'hs.err-dns', '域名解析失败'],
        [/ConnectionError|ConnectionReset|NewConnection/i, 'hs.err-conn', '无法访问'],
        [/HTTPError|status code/i, 'hs.err-http', '页面异常'],
    ];
    function basketErrLabel(raw) {
        const s = String(raw || '');
        if (!s) return '';
        for (let i = 0; i < ERR_LABELS.length; i++) {
            if (ERR_LABELS[i][0].test(s)) return navTr(ERR_LABELS[i][1], ERR_LABELS[i][2]);
        }
        return navTr('hs.err-unknown', '检测失败');
    }
    function basketHost(url) {
        return String(url || '').replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
    }

    function renderBasket() {
        const list = basketGet();
        const $box = $('#navBasketList').empty();
        if (!list.length) {
            $box.html('<div class="small text-muted p-2">' + navTr('hs.basket-empty-hint', '篮子是空的。体检发现打不开的站会自动被小鲸鱼叼到这里。') + '</div>');
            return;
        }

        // 顶部快捷操作:代理没通时一整片都是 ProxyError,逐条点"忽略"要点几十次
        const counts = {};
        list.forEach(function (it) {
            const label = basketErrLabel(it.error);
            if (label) counts[label] = (counts[label] || 0) + 1;
        });
        const $bar = $('<div class="bsk-bar">');
        $('<button type="button" class="bsk-act">').text(navTr('hs.recheck-all', '重测全部'))
            .attr({ 'data-bsk': 'recheck', 'data-tip': navTr('hs.recheck-all-tip', '重新测活篮子里的 {n} 个地址\n通了的会自动移出篮子', {n: list.length}) })
            .appendTo($bar);
        Object.keys(counts).forEach(function (label) {
            $('<button type="button" class="bsk-act">')
                .text(navTr('hs.ignore-label', '一键忽略 {label} ({n})', {label: label, n: counts[label]}))
                .attr({ 'data-bsk': 'ignore', 'data-label': label, 'data-tip': navTr('hs.ignore-label-tip', '把这一类的 {n} 条从篮子里移除,不动站点', {n: counts[label]}) })
                .appendTo($bar);
        });
        $bar.appendTo($box);

        list.forEach(function (it, idx) {
            const $row = $('<div class="basket-row">').attr('data-url', it.url);
            const name = (it.name && it.name !== it.url) ? it.name : it.url;

            // 第一行:站点名(左) + 幽灵操作(右)
            const $head = $('<div class="bsk-head">');
            $('<b class="bsk-name">').text(name).attr('title', name + '\n' + it.url).appendTo($head);
            const $ops = $('<span class="bsk-ops">');
            $('<button type="button" class="bsk-act">').text(navTr('hs.edit', '修改'))
                .attr({ 'data-tip': navTr('hs.edit-tip', '打开这张卡片的编辑弹窗,改完保存即可'), 'aria-label': navTr('hs.edit-aria', '修改地址') })
                .on('click', function () { basketFix(it); }).appendTo($ops);
            if ((window.siteMap || {})[it.url] && (window.siteMap || {})[it.url].id) {
                $('<button type="button" class="bsk-act bsk-alt">').text(navTr('hs.try-alt', '试备用'))
                    .attr({ 'data-tip': navTr('hs.try-alt-tip', '自动试这张卡的备用地址,通了可一键设为主站'), 'aria-label': navTr('hs.try-alt-aria', '试备用地址') })
                    .on('click', function () { basketTryAlts(it, $ops); }).appendTo($ops);
                if (!window.NAV_GUEST_MODE) {
                    $('<button type="button" class="bsk-act bsk-replace">').text(navTr('hs.find-replace', '找替身'))
                        .attr({ 'data-tip': navTr('hs.find-replace-tip', '让 AI 根据站名和旧网址猜可能的新地址/替代站，逐个测活后可选为主站\n只发送站名、网址、分类、简介，不发送私用备注'), 'aria-label': navTr('hs.find-replace-aria', 'AI 找替身') })
                        .on('click', function () { basketFindReplace(it, $ops); }).appendTo($ops);
                }
            }
            $('<button type="button" class="bsk-act">').text(navTr('hs.ignore', '忽略'))
                .attr({ 'data-tip': navTr('hs.ignore-tip', '只是从篮子里拿掉,不动站点'), 'aria-label': navTr('hs.ignore', '忽略') })
                .on('click', function () { basketIgnore(it); }).appendTo($ops);
            $('<button type="button" class="bsk-act bsk-del">')
                .html('<i class="fas fa-trash-can" aria-hidden="true"></i>')
                .attr({ 'data-tip': navTr('hs.delete-tip', '删除这个站点(可在提示条里撤销)'), 'aria-label': navTr('hs.delete-aria', '删除站点') })
                .on('click', function () { basketDelete(it); }).appendTo($ops);
            $ops.appendTo($head);
            $head.appendTo($row);

            // 第二行:浅灰域名 + 柔和错误标签(原文在 Tooltip)
            const $sub = $('<div class="bsk-sub">');
            $('<span class="bsk-host">').text(basketHost(it.url)).appendTo($sub);
            const label = basketErrLabel(it.error);
            if (label) {
                $('<span class="bsk-tag">').text(label)
                    .attr('data-tip', label + '\n' + it.error)
                    .appendTo($sub);
            }
            $sub.appendTo($row);
            $row.appendTo($box);
        });
    }

    // 重测全部:通的移出篮子,没通的更新错误信息
    function basketRecheckAll() {
        const list = basketGet();
        if (!list.length) return;
        $('#navBasketList .bsk-act').prop('disabled', true);
        $.ajax({
            url: LT_CHECK_URL, type: 'POST', contentType: 'application/json', timeout: 60000,
            data: JSON.stringify({ urls: list.map(i => i.url), timeout: 8, total_timeout: 45 }),
            beforeSend: xhr => xhr.setRequestHeader('X-CSRFToken', csrf()),
            success: function (res) {
                const byUrl = {};
                (res.results || []).forEach(r => { byUrl[r.url] = r; });
                const keep = [];
                let alive = 0;
                list.forEach(function (it) {
                    const r = byUrl[it.url];
                    if (r && r.ok && !r.skipped) { alive += 1; return; }
                    if (r && r.error) it.error = r.error;
                    keep.push(it);
                });
                basketSet(keep);
                navBasketRefreshBadge();
                renderBasket();
                showToast(alive ? navTr('hs.recovered-n', '{n} 个已恢复,移出篮子', {n: alive})
                                : navTr('hs.still-dead', '还是没有通的,内容保持原样'));
            },
            error: function () {
                $('#navBasketList .bsk-act').prop('disabled', false);
                showToast(navTr('hs.recheck-failed', '重测失败,稍后再试'));
            }
        });
    }

    function basketIgnoreByLabel(label) {
        const before = basketGet();
        const keep = before.filter(it => basketErrLabel(it.error) !== label);
        basketSet(keep);
        navBasketRefreshBadge();
        renderBasket();
        showToast(navTr('hs.ignored-n', '已忽略 {n} 条「{label}」', {n: before.length - keep.length, label: label}));
    }

    $('#navBasketList').on('click', '[data-bsk]', function () {
        const act = $(this).attr('data-bsk');
        if (act === 'recheck') basketRecheckAll();
        else if (act === 'ignore') basketIgnoreByLabel($(this).attr('data-label'));
    });

    function basketFindCard(url) {
        let card = null;
        $('.nav-hub [data-site-item][data-url]').each(function () {
            if (String(this.getAttribute('data-url')) === url) { card = this; return false; }
        });
        return card;
    }

    function basketFix(it) {
        const card = basketFindCard(it.url);
        const $edit = card ? $(card).find('.site-edit') : $();
        if (!$edit.length) { showToast(navTr('hs.card-not-found', '页面上没找到这张卡片(可能已改名),去分类里找找吧')); return; }
        $edit.trigger('click');   // 复用既有编辑弹窗(数据都在按钮 data 属性上)
        window.navBasketClose && window.navBasketClose();
    }

    function basketDelete(it) {
        const info = (window.siteMap || {})[it.url] || {};
        if (!info.id) { showToast(navTr('hs.no-id', '没找到这条站点的 id,先去页面确认一下吧')); return; }
        $.ajax({
            url: HEALTH_URLS.delete, type: 'POST', contentType: 'application/json', timeout: 20000,
            data: JSON.stringify({id: info.id}),
            beforeSend: xhr => xhr.setRequestHeader('X-CSRFToken', csrf()),
            success: function (data) {
                const deletedRow = data.site;   // nav_delete 返回整行,撤销时原样还给它
                const list = basketGet();
                // 按 URL 找当前下标:删/忽略列表在请求飞行期间可能已被并发改动(2026-12-26)
                const cur = list.findIndex(x => x && x.url === it.url);
                if (cur >= 0) list.splice(cur, 1);
                basketSet(list);
                navBasketRefreshBadge();
                renderBasket();
                const card = basketFindCard(it.url);
                if (card) card.remove();
                showToast(navTr('hs.deleted', '已删除「{name}」', {name: it.name || it.url}), {
                    label: navTr('tidy.undo', '撤销'),
                    fn: function () {
                        $.ajax({
                            url: HEALTH_URLS.restore, type: 'POST', contentType: 'application/json', timeout: 20000,
                            data: JSON.stringify({site: deletedRow}),
                            beforeSend: xhr => xhr.setRequestHeader('X-CSRFToken', csrf()),
                            success: function () { showToast(navTr('hs.restored', '已恢复,刷新看看')); setTimeout(() => location.reload(), 800); },
                            error: () => showToast(navTr('hs.restore-failed', '恢复失败:该网址可能已重新添加'))
                        });
                    }
                });
            },
            error: function (xhr) { showToast((xhr.responseJSON && xhr.responseJSON.message) || navTr('hs.delete-failed', '删除失败')); }
        });
    }

    function basketIgnore(it) {
        const list = basketGet();
        const cur = list.findIndex(x => x && x.url === it.url);
        if (cur >= 0) list.splice(cur, 1);
        basketSet(list);
        navBasketRefreshBadge();
        renderBasket();
    }

    // 试备用(2026-07 点单落地):查该站 alternates → 批量测活 → 通的给「设为主站」
    // 注意:$ops 在 renderBasket 重建后会失效,所以结果直接渲染进相邻的结果容器,不依赖 $ops 存活
    function basketTryAlts(it, $ops) {
        const info = (window.siteMap || {})[it.url] || {};
        if (!info.id) return;
        const $btn = $ops.find('.bsk-alt').prop('disabled', true).text(navTr('hs.try-alt-busy', '试备用中…'));
        hJson(HEALTH_URLS.swap + '?id=' + info.id, null, 10000).then(function (d) {
            const alts = (d.alternates || []).filter(a => a.url && a.url !== it.url);
            if (!alts.length) {
                showToast(navTr('hs.no-alts', '这条没登记备用地址,只能修或删'));
                $btn.prop('disabled', false).text(navTr('hs.try-alt', '试备用'));
                return;
            }
            $.ajax({
                url: LT_CHECK_URL, type: 'POST', contentType: 'application/json', timeout: 45000,
                data: JSON.stringify({urls: alts.map(a => a.url), timeout: 8, total_timeout: 30}),
                beforeSend: xhr => xhr.setRequestHeader('X-CSRFToken', csrf()),
                success: function (res) {
                    const okUrls = {};
                    (res.results || []).forEach(r => { if (r.ok && !r.skipped) okUrls[r.url] = (r.status || 200); });
                    basketRenderAltResult(it, alts, okUrls);
                    const alive = Object.keys(okUrls).length;
                    if (alive && window.navPetState) {
                        window.navPetState('happy');
                        window.navPetSay(navTr('hs.pet-alt-alive', '{n} 个备用还活着,挑一个设为主站吧!', {n: alive}), 3600);
                    } else if (window.navPetState) {
                        window.navPetState('fail');
                        window.navPetSay(navTr('hs.pet-alt-dead', '备用的也全挂了…只能修或删了'), 3200);
                    }
                },
                error: function () {
                    showToast(navTr('hs.alt-check-failed', '备用地址检测失败'));
                    $btn.prop('disabled', false).text(navTr('hs.try-alt', '试备用'));
                }
            });
        }).catch(function () {
            showToast(navTr('hs.alts-load-failed', '读取备用列表失败'));
            $btn.prop('disabled', false).text(navTr('hs.try-alt', '试备用'));
        });
    }
    function basketRenderAltResult(it, alts, okUrls) {
        // 找到该篮条目所在行,把结果挂在行下方(重建列表后行会刷新,结果自然消失)
        const $rows = $('#navBasketList .basket-row');
        $rows.each(function () {
            if (!$(this).find('.basket-alt-result').length && $(this).attr('data-url') === it.url) {
                const $res = $('<div class="basket-alt-result mt-1 w-100">');
                alts.forEach(function (a) {
                    const ok = okUrls[a.url];
                    const $line = $('<div class="d-flex align-items-center gap-2 py-1">');
                    $('<span class="small text-truncate" style="flex:1 1 auto">').text(a.url)
                        .attr('title', a.url).appendTo($line);
                    if (ok) {
                        $('<span class="badge text-bg-success" style="flex:0 0 auto">').text(navTr('hs.badge-ok', '通 {n}', {n: ok})).appendTo($line);
                        $('<button class="btn btn-sm btn-success py-0 px-2" style="flex:0 0 auto">').text(navTr('hs.set-primary', '设为主站'))
                            .on('click', function () { basketSwap(it, a.url); }).appendTo($line);
                    } else {
                        $('<span class="badge text-bg-secondary" style="flex:0 0 auto">').text(navTr('hs.badge-dead', '不通')).appendTo($line);
                    }
                    $line.appendTo($res);
                });
                $res.appendTo($(this));
            }
        });
    }
    // 死链替身搜索(2026-12-31):AI 只给候选，逐个测活后才允许设为主站；不发私用备注
    function basketFindReplace(it, $ops) {
        const info = (window.siteMap || {})[it.url] || {};
        if (!info.id) return;
        if (!HEALTH_URLS.replace) { showToast(navTr('hs.replace-unconfigured', '替身搜索接口未配置')); return; }
        const $btn = $ops.find('.bsk-replace').prop('disabled', true).text(navTr('hs.replace-busy', '找替身中…'));
        const reset = function () { $btn.prop('disabled', false).text(navTr('hs.find-replace', '找替身')); };
        hJson(HEALTH_URLS.replace, {
            method: 'POST', headers: {'Content-Type': 'application/json', 'X-CSRFToken': csrf()},
            body: JSON.stringify({
                site_id: info.id, url: it.url, name: info.name || it.name,
                category: info.category || '', subcat: info.subcat || '',
                description: info.description || ''
            })
        }, 30000).then(function (d) {
            if (!d || d.status !== 'ok') {
                showToast((d && d.message) || navTr('hs.replace-failed', '替身搜索失败'));
                reset();
                return;
            }
            const cands = (d.candidates || []).filter(c => c && c.url && c.url !== it.url);
            if (!cands.length) {
                showToast(navTr('hs.replace-none', 'AI 没找到像样的替身，可以手动改地址'));
                reset();
                return;
            }
            reset();
            basketRenderReplaceResult(it, cands, null, true);
            $.ajax({
                url: LT_CHECK_URL, type: 'POST', contentType: 'application/json', timeout: 45000,
                data: JSON.stringify({urls: cands.map(c => c.url), timeout: 8, total_timeout: 30}),
                beforeSend: xhr => xhr.setRequestHeader('X-CSRFToken', csrf()),
                success: function (res) {
                    const okUrls = {};
                    (res.results || []).forEach(function (r) {
                        if (r.ok && !r.skipped) okUrls[r.url] = (r.status || 200);
                    });
                    basketRenderReplaceResult(it, cands, okUrls, false);
                    const alive = Object.keys(okUrls).length;
                    if (alive && window.navPetState) {
                        window.navPetState('happy');
                        window.navPetSay(navTr('hs.pet-replace-alive', '找到 {n} 个还活着的替身，挑一个设为主站吧!', {n: alive}), 3600);
                    } else if (window.navPetState) {
                        window.navPetState('fail');
                        window.navPetSay(navTr('hs.pet-replace-dead', '替身候选都没测通，只能修或删了'), 3200);
                    }
                },
                error: function () {
                    basketRenderReplaceResult(it, cands, {}, false);
                    showToast(navTr('hs.replace-check-failed', '替身候选测活失败'));
                }
            });
        }).catch(function (err) {
            reset();
            showToast(navTr('hs.replace-failed-msg', '替身搜索失败: {msg}', {msg: err && err.message ? err.message : '网络异常'}));
        });
    }
    function basketRenderReplaceResult(it, cands, okUrls, testing) {
        $('#navBasketList .basket-row').each(function () {
            if ($(this).attr('data-url') !== it.url) return;
            $(this).find('.basket-replace-result').remove();
            const $res = $('<div class="basket-alt-result basket-replace-result mt-1 w-100">');
            cands.forEach(function (a) {
                const $line = $('<div class="d-flex align-items-center gap-2 py-1">');
                const $txt = $('<span class="small text-truncate" style="flex:1 1 auto">').attr('title', a.url + (a.reason ? '\n' + a.reason : ''));
                $('<span class="font-monospace">').text(a.url).appendTo($txt);
                if (a.name) $('<span class="ms-1">').text(navTr('hs.reason-name', '· {name}', {name: a.name})).appendTo($txt);
                if (a.reason) $('<span class="ms-1 text-muted">').text(navTr('hs.reason-paren', '({reason})', {reason: a.reason})).appendTo($txt);
                $txt.appendTo($line);
                if (testing) {
                    $('<span class="badge text-bg-secondary" style="flex:0 0 auto">').text(navTr('hs.checking', '检测中…')).appendTo($line);
                } else if (okUrls && okUrls[a.url]) {
                    $('<span class="badge text-bg-success" style="flex:0 0 auto">').text(navTr('hs.badge-ok', '通 {n}', {n: okUrls[a.url]})).appendTo($line);
                    $('<button class="btn btn-sm btn-success py-0 px-2" style="flex:0 0 auto">').text(navTr('hs.set-primary', '设为主站'))
                        .on('click', function () { basketSwap(it, a.url); }).appendTo($line);
                } else {
                    $('<span class="badge text-bg-secondary" style="flex:0 0 auto">').text(navTr('hs.badge-dead', '不通')).appendTo($line);
                }
                $line.appendTo($res);
            });
            $res.appendTo($(this));
        });
    }
    function basketSwap(it, newUrl) {
        const info = (window.siteMap || {})[it.url] || {};
        $.ajax({
            url: HEALTH_URLS.swap, type: 'POST', contentType: 'application/json', timeout: 20000,
            data: JSON.stringify({id: info.id, new_url: newUrl}),
            beforeSend: xhr => xhr.setRequestHeader('X-CSRFToken', csrf()),
            success: function (d) {
                const list = basketGet().filter(x => x.url !== it.url);   // 死链已修,出篮
                basketSet(list);
                navBasketRefreshBadge();
                if (window.navPetState) {
                    window.navPetState('happy');
                    window.navPetSay(navTr('hs.swapped', '主站已换成「{url}」,这条出篮了!', {url: newUrl}), 3600);
                }
                showToast(navTr('hs.swapped-toast', '主站已换成 {url},刷新生效', {url: newUrl}));
                setTimeout(() => location.reload(), 900);
            },
            error: function (xhr) { showToast((xhr.responseJSON && xhr.responseJSON.message) || navTr('hs.swap-failed', '换主站失败')); }
        });
    }

    window.navBasketClose = function () {
        const el = document.getElementById('navBasketDrawer');
        if (el && window.bootstrap && bootstrap.Offcanvas) {
            const inst = bootstrap.Offcanvas.getInstance(el);
            if (inst) inst.hide();
        }
    };

    // ===== 保养总览：体检 + 使用两轴，纯前端扫卡片 =====
    // 仅存最近 40 条打开记录，查不到的归「判断不了」；很早以前点过的站可能显示 0，不猜结论。
    const SLEEP_DAYS = 90;         // 超过这么久没打开 = 沉睡
    const NEW_DAYS = 30;           // 收录不足这么久且没点过 = 先留着,别急着清
    const CHECK_STALE_DAYS = STALE_DAYS;   // 体检超过 30 天(与死链篮同口径)

    // 纯函数:入参全是普通对象(不带 DOM),便于用 Node 探针单独验分档。
    // 坏站只进 broken 一档,不重复出现在使用档;其余每站恰好落一个使用档 + 一个体检档。
    function navMaintenanceBuckets(entries, opts) {
        opts = opts || {};
        const now = opts.now || (Date.now() / 1000);
        const recentTs = {};
        (opts.recents || []).forEach(function (x) {
            if (x && x.url) recentTs[x.url] = Number(x.ts) || 0;
        });
        const basket = opts.basket || {};
        const out = {broken: [], sleeping: [], neverOld: [], neverNew: [], unknown: [],
                     neverChecked: [], staleCheck: [], freshCheck: [], active: 0};
        (entries || []).forEach(function (e) {
            if (basket[e.url] || e.bad) { out.broken.push(e); return; }
            const last = (recentTs[e.url] || 0) / 1000;
            if (last) {
                if (now - last > SLEEP_DAYS * 86400) { e.lastOpened = last; out.sleeping.push(e); }
                else out.active++;
            } else if (e.clicks > 0) {
                out.unknown.push(e);
            } else if (e.created && now - e.created > NEW_DAYS * 86400) {
                out.neverOld.push(e);
            } else {
                out.neverNew.push(e);
            }
            if (!e.checkAt) out.neverChecked.push(e);
            else if (now - e.checkAt > CHECK_STALE_DAYS * 86400) out.staleCheck.push(e);
            else out.freshCheck.push(e);
        });
        out.sleeping.sort(function (a, b) { return a.lastOpened - b.lastOpened; });
        const byCreated = function (a, b) { return (a.created || 0) - (b.created || 0); };
        out.neverOld.sort(byCreated);
        out.unknown.sort(byCreated);
        out.neverNew.sort(byCreated);
        out.neverChecked.sort(byCreated);
        out.staleCheck.sort(function (a, b) { return (a.checkAt || 0) - (b.checkAt || 0); });
        return out;
    }
    window.navMaintenanceBuckets = navMaintenanceBuckets;

    function mpEntries() {
        const list = [];
        $('.nav-hub [data-site-item][data-url]').each(function () {
            list.push({
                id: parseInt(this.getAttribute('data-id'), 10) || 0,
                name: this.getAttribute('data-name') || this.getAttribute('data-url'),
                url: this.getAttribute('data-url'),
                cat: this.getAttribute('data-cat') || '',
                clicks: parseInt(this.getAttribute('data-clicks'), 10) || 0,
                created: parseFloat(this.getAttribute('data-created')) || 0,
                checkAt: parseFloat(this.getAttribute('data-check-at')) || 0,
                ms: parseFloat(this.getAttribute('data-check-ms')) || 0,
                bad: $(this).find('.site-check-bad').length > 0,
                el: this
            });
        });
        return list;
    }

    function mpDate(sec) {
        const d = new Date(sec * 1000);
        if (isNaN(d.getTime())) return '';
        const p = function (n) { return n < 10 ? '0' + n : '' + n; };
        return d.getFullYear() + '-' + p(d.getMonth() + 1);
    }

    function mpJump(en) {
        window.navBasketClose && window.navBasketClose();
        if (!en.el) { showToast(navTr('hs.card-not-found-2', '页面上没找到这张卡片')); return; }
        en.el.scrollIntoView({behavior: 'smooth', block: 'center'});
        en.el.classList.add('flash-target');
        setTimeout(function () { en.el.classList.remove('flash-target'); }, 2400);
    }

    function mpOpen(en) {
        if (!en.url) return;
        window.open(en.url, '_blank', 'noopener');
        if (window.navTouchRecent) window.navTouchRecent(en.url);   // 记进最近使用,下次就不算沉睡
    }

    function mpFix(en) {
        const $edit = en.el ? $(en.el).find('.site-edit') : $();
        if (!$edit.length) { showToast(navTr('hs.no-edit-btn', '没找到编辑按钮')); return; }
        window.navBasketClose && window.navBasketClose();
        $edit.trigger('click');   // 复用卡片编辑弹窗(数据都挂在按钮属性上)
    }

    function mpStarred(url) {
        const arr = (window.navLsGet ? window.navLsGet('navStars') : []) || [];
        return arr.indexOf(url) >= 0;
    }

    function mpStarBtn(en) {
        // 星标也换成图标按钮:实心/线框通过 fa-solid / fa-regular 切换(2026-11-14)
        const paint = function ($btn) {
            const on = mpStarred(en.url);
            $btn.html('<i class="' + (on ? 'fas' : 'far') + ' fa-star" aria-hidden="true"></i>')
                .attr({
                    title: on ? navTr('tip.unstar', '取消星标') : navTr('hs.star-on', '加星标'),
                    'data-tip': on ? navTr('tip.unstar', '取消星标') : navTr('hs.star-on-tip', '加星标\n置顶显示在常用区'),
                    'aria-label': on ? navTr('tip.unstar', '取消星标') : navTr('hs.star-on', '加星标')
                });
        };
        const $btn = $('<button type="button" class="btn btn-sm btn-outline-secondary mp-star mp-op">');
        paint($btn);
        $btn.on('click', function (e) {
            e.stopPropagation();
            const $cardStar = $(en.el).find('.site-star');
            if ($cardStar.length) $cardStar.trigger('click');   // 走既有星标处理器,同步置顶区
            paint($btn);
        });
        return $btn;
    }

    function mpRow(en, kind) {
        const $row = $('<div class="basket-row mp-row">');
        const $main = $('<div class="mp-main">');
        $('<button type="button" class="mp-name">').text(en.name)
            .attr('title', navTr('hs.card-title', '{url}\n点击定位到卡片', {url: en.url}))
            .on('click', function () { mpJump(en); }).appendTo($main);
        const meta = [];
        if (en.cat) meta.push(en.cat);
        if (kind === 'sleep' && en.lastOpened) meta.push(navTr('hs.meta-last-open', '上次打开 {date}', {date: mpDate(en.lastOpened)}));
        meta.push(en.clicks ? navTr('hs.meta-clicks-n', '点过 {n} 次', {n: en.clicks}) : navTr('hs.meta-never-clicked', '从没点过'));
        if (en.created) meta.push(navTr('hs.meta-created', '收录 {date}', {date: mpDate(en.created)}));
        $('<div class="mp-meta text-truncate">').text(meta.join(' · ')).appendTo($main);
        $main.appendTo($row);
        if (kind !== 'check') {
            const $ops = $('<div class="mp-ops">');
            // 统一成同尺寸的图标按钮(2026-11-14):原来「修」被压成一个字的小圆,
            // 「↗」「💤」是字符,三者大小/基线都不一致。
            if (kind === 'broken') {
                $('<button type="button" class="btn btn-sm btn-outline-primary mp-op">')
                    .html('<i class="fas fa-pen" aria-hidden="true"></i>')
                    .attr({ title: navTr('hs.action-edit', '改地址'), 'data-tip': navTr('hs.action-edit-tip', '改地址\n打开这张卡片的编辑弹窗改 URL'), 'aria-label': navTr('hs.action-edit', '改地址') })
                    .on('click', function (e) { e.stopPropagation(); mpFix(en); }).appendTo($ops);
            } else {
                $('<button type="button" class="btn btn-sm btn-outline-secondary mp-op">')
                    .html('<i class="fas fa-arrow-up-right-from-square" aria-hidden="true"></i>')
                    .attr({ title: navTr('hs.action-open', '打开一次'), 'data-tip': navTr('hs.action-open-tip', '打开一次\n会记入最近使用,下次就不算沉睡'), 'aria-label': navTr('hs.action-open', '打开一次') })
                    .on('click', function (e) { e.stopPropagation(); mpOpen(en); }).appendTo($ops);
                $ops.append(mpStarBtn(en));
            }
            // 休眠:删之前先收起来。只写 archived_at,数据一条不动,保养页下方可唤醒
            $('<button type="button" class="btn btn-sm btn-outline-secondary mp-arch mp-op">')
                .html('<i class="fas fa-moon" aria-hidden="true"></i>')
                .attr({
                    title: navTr('hs.action-tuck', '先收起来(不是删除)'),
                    'data-tip': navTr('hs.action-tuck-tip', '先收起来(不是删除)\n不再出现在分类里,名称/网址/子页/星标/体检记录全留着\n保养页下方「休眠中」可随时唤醒'),
                    'aria-label': navTr('hs.action-tuck-aria', '先收起来')
                })
                .on('click', function (e) { e.stopPropagation(); mpArchive(en, $(this)); }).appendTo($ops);
            $ops.appendTo($row);
        }
        return $row;
    }

    /* 分组小图标(2026-11-14):原来靠 emoji 当图标,不同系统字形宽度不一,
       🩺 这类还是双码点组合,和标题挤在一起会叠字。改成 14px 线框 SVG,尺寸恒定。 */
    const MP_ICONS = {
        broken: '<path d="M12 4 2.5 20h19L12 4z"/><path d="M12 10v4"/><circle cx="12" cy="17" r=".6"/>',
        sleep: '<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/>',
        never: '<circle cx="12" cy="12" r="8"/><path d="M8 12h8"/>',
        unknown: '<circle cx="12" cy="12" r="8"/><path d="M9.5 9.5 14.5 14.5M14.5 9.5 9.5 14.5"/>',
        check: '<path d="M20 6 9 17l-5-5"/>',
        stale: '<path d="M12 3v3M12 18v3M4.2 7.5l2.6 1.5M17.2 15l2.6 1.5M4.2 16.5l2.6-1.5M17.2 9l2.6-1.5"/><circle cx="12" cy="12" r="3"/>'
    };

    function mpIconSvg(kind) {
        const path = MP_ICONS[kind] || MP_ICONS.never;
        return '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">' + path + '</svg>';
    }

    function mpSection($box, title, list, cls, tip, kind, limit) {
        if (!list.length) return;
        const $sec = $('<div class="mp-sec mb-3">');
        // 标题里的 emoji 不再当图标用,统一换成左边的 SVG
        const label = String(title).replace(/^\S+\s*/, '') + '(' + list.length + ')';
        $('<div class="mp-h small fw-bold ' + cls + '">')
            .html(mpIconSvg(kind))
            .append($('<span>').text(label))
            .appendTo($sec);
        if (tip) $('<div class="small text-muted mb-1">').text(tip).appendTo($sec);
        limit = limit || 15;
        const add = function (en) { $sec.append(mpRow(en, kind)); };
        list.slice(0, limit).forEach(add);
        if (list.length > limit) {
            $('<button type="button" class="btn btn-sm btn-outline-secondary w-100 mt-1">')
                .text(navTr('hs.show-all', '显示全部 {n} 条', {n: list.length}))
                .on('click', function () {
                    $(this).remove();
                    list.slice(limit).forEach(add);
                }).appendTo($sec);
        }
        $box.append($sec);
    }

    function renderHealth() {
        const entries = mpEntries();
        const recents = (window.navLsGet ? window.navLsGet('navRecent') : []) || [];
        const basketUrls = {};
        basketGet().forEach(function (it) { basketUrls[it.url] = 1; });
        const b = navMaintenanceBuckets(entries, {
            now: Date.now() / 1000, recents: recents, basket: basketUrls
        });
        const $box = $('#navHealthList').empty();
        const issueCount = b.broken.length + b.sleeping.length + b.neverOld.length + b.unknown.length
            + b.neverChecked.length + b.staleCheck.length;
        $('#navHealthSum').text(issueCount
            ? navTr('hs.issues-n', '{n} 项', {n: issueCount})
            : navTr('settings.all-clear', '无异常'));
        // 健康比例条：bad=打不开；没体检=checkAt 空；响应慢=ms>1500；其余正常（与 .site-dot 四色同口径）
        if (entries.length) {
            let nBad = 0, nSlow = 0, nUnchecked = 0, nOk = 0;
            entries.forEach(function (e) {
                if (e.bad) nBad++;
                else if (!e.checkAt) nUnchecked++;
                else if (e.ms > 1500) nSlow++;
                else nOk++;
            });
            const pct = function (n) { return Math.round(n * 100 / entries.length) + '%'; };
            const $bar = $('<div class="d-flex rounded overflow-hidden mb-2" style="height:8px" role="img" aria-label="' + navTr('hs.health-aria', '站点健康比例') + '">');
            [
                { n: nOk, c: '#22c55e', t: navTr('hs.health-ok', '正常') },
                { n: nSlow, c: '#f59e0b', t: navTr('hs.health-slow', '响应慢(>1.5s)') },
                { n: nBad, c: '#ef4444', t: navTr('menu.unreachable', '打不开') },
                { n: nUnchecked, c: '#adb5bd', t: navTr('hs.health-unchecked', '没体检') },
            ].forEach(function (seg) {
                if (!seg.n) return;
                $('<div style="background:' + seg.c + '">').css('width', pct(seg.n))
                    .attr('title', navTr('hs.health-title', '{label} {n} 站({pct})', {label: seg.t, n: seg.n, pct: pct(seg.n)}))
                    .appendTo($bar);
            });
            $bar.appendTo($box);
        }
        // 统计只列"非 0"的项:原来满屏都是 0,读起来像日志(2026-11-14)
        const chips = [navTr('hs.chips-n', '{n} 站', {n: entries.length})];
        if (b.broken.length) chips.push(navTr('hs.chips-bad', '打不开 {n}', {n: b.broken.length}));
        if (b.sleeping.length) chips.push(navTr('hs.chips-sleep', '{days} 天没开 {n}', {days: SLEEP_DAYS, n: b.sleeping.length}));
        if (b.neverOld.length) chips.push(navTr('hs.chips-never', '从没点过 {n}', {n: b.neverOld.length}));
        if (b.unknown.length) chips.push(navTr('hs.chips-unknown', '判断不了 {n}', {n: b.unknown.length}));
        if (b.neverChecked.length) chips.push(navTr('hs.chips-unchecked', '没体检 {n}', {n: b.neverChecked.length}));
        $('<div class="mp-sum small text-muted mb-1">').text(chips.join(' · ')).appendTo($box);
        // 说明只写行内真实存在的两个按钮(原来写的 ↗ / ☆ / 💤 在行内根本没有,越看越困惑)
        $('<div class="small text-muted mb-2">').text(
            navTr('hs.health-help', '点名字定位到卡片;行末「修」改地址,「篮」先收起来(不是删)。')
        ).appendTo($box);
        mpSection($box, navTr('hs.sec-broken-title', '🚨 打不开'), b.broken, 'text-danger',
            navTr('hs.sec-broken-tip', '体检记录说它打不开;点「修」改地址,或去「死链篮」页签删除/试备用。'), 'broken');
        mpSection($box, navTr('hs.sec-sleep-title', '💤 超过 {days} 天没打开', {days: SLEEP_DAYS}), b.sleeping, 'text-warning-emphasis',
            navTr('hs.sec-sleep-tip', '上次打开时间来自浏览器本地记录(只留最近 40 条)。不想看见就点行末「篮」收起来,下方「休眠中」随时唤醒。'), 'sleep');
        mpSection($box, navTr('hs.sec-never-old-title', '🫥 收录超 {days} 天,从没记录到点击', {days: NEW_DAYS}), b.neverOld, 'text-body',
            navTr('hs.sec-never-old-tip', '点击统计是后来才加的,很早以前点过的站也可能落在这里;点一次「↗」就能把它移出去。'), 'never');
        mpSection($box, navTr('hs.sec-unknown-title', '🕳 点过,但最近记录里已经没有它'), b.unknown, 'text-secondary',
            navTr('hs.sec-unknown-tip', '浏览器只留 40 条最近记录,掉出去的站没法判断多久没打开,只能算「不知道」。'), 'unknown');
        mpSection($box, navTr('hs.sec-never-check-title', '🩺 从没体检'), b.neverChecked, 'text-body',
            navTr('hs.sec-never-check-tip', '点「链接测活 → 全部填入并检测」跑一轮,这里就会空。'), 'check');
        mpSection($box, navTr('hs.sec-stale-title', '🍂 体检超过 {days} 天', {days: CHECK_STALE_DAYS}), b.staleCheck, 'text-warning-emphasis',
            navTr('hs.sec-stale-tip', '体检结论在慢慢变旧;重跑一次测活会刷新。'), 'check');
        const quiet = [];
        if (b.neverNew.length) quiet.push(navTr('hs.quiet-new', '新收录不到 {days} 天、还没点过 {n} 个(先留着)', {days: NEW_DAYS, n: b.neverNew.length}));
        if (b.active) quiet.push(navTr('hs.quiet-active', '近 {days} 天打开过 {n} 个', {days: SLEEP_DAYS, n: b.active}));
        if (b.freshCheck.length) quiet.push(navTr('hs.quiet-fresh', '近 {days} 天体检过 {n} 个', {days: CHECK_STALE_DAYS, n: b.freshCheck.length}));
        if (quiet.length) $('<div class="small text-muted mt-1">').text(quiet.join(' · ')).appendTo($box);
        if (!b.broken.length && !b.sleeping.length && !b.neverOld.length && !b.unknown.length &&
            !b.neverChecked.length && !b.staleCheck.length) {
            $('<div class="small text-success-emphasis mt-2">')
                .text(navTr('care.nothing-needs-attentio', '没有需要保养的站点。')).appendTo($box);
        }
        // 链接检测 / AI 提示词面板入口(2026-11-20):按钮点击由 link-ai.js 委托打开 #navAiLinkModal;
        // 这里只挂按钮,不触碰既有死链篮 / 体检 / URL 卫生逻辑。
        $('<button type="button" class="btn btn-sm btn-outline-primary mt-2" id="navHealthLinkEntry">')
            .html('<i class="fas fa-link me-1"></i>' + navTr('menu.link-check-ai-prompt', '链接检测 / AI 提示词'))
            .appendTo($box);
    }

    // ===== 休眠：状态落服务端 archived_at；不进分类但计入总数，其余字段原样保留 =====
    function archiveReq(id, on, done) {
        $.ajax({
            url: HEALTH_URLS.archive, type: 'POST', contentType: 'application/json', timeout: 20000,
            data: JSON.stringify({id: id, on: on}),
            beforeSend: xhr => xhr.setRequestHeader('X-CSRFToken', csrf()),
            success: function (d) { done(null, d); },
            error: function (xhr) { done((xhr.responseJSON && xhr.responseJSON.message) || navTr('ie.operation-failed', '操作失败')); }
        });
    }

    function archRows() { return $('#navArchiveList .arch-row'); }

    // 休眠列表自带小过滤:只影响显示,不动数据(与主搜索框互不相干——休眠站本来就不在主列表里)
    function archiveFilterApply() {
        const q = ($('#navArchiveQ').val() || '').toLowerCase().trim();
        archRows().each(function () {
            const hay = (this.getAttribute('data-arch-search') || '').toLowerCase();
            this.style.display = (!q || hay.indexOf(q) !== -1) ? '' : 'none';
        });
    }

    function archiveCountPaint() {
        const n = archRows().length;
        $('#navArchiveTitle').text(navTr('hs.archive-title', '休眠中({n})', {n: n}));
        $('#navArchiveSum').text(n ? navTr('hs.archive-count', '{n} 条', {n: n}) : navTr('settings.empty', '空'));
        careAuto('archive', n === 0);
        if (n) $('#navArchiveList .arch-empty').remove();
        else if (!$('#navArchiveList .arch-empty').length) {
            $('#navArchiveList').append('<div class="small text-muted py-1 arch-empty">'
                + navTr('care.no-dormant-sites-yet-u', '还没有休眠的站。在上方保养列表里点「休眠」就能把不想看见的站先收起来，不用删。')
                + '</div>');
        }
        archiveFilterApply();
    }

    function archiveAddRow(en) {
        const $row = $('<div class="basket-row mp-row arch-row">')
            .attr({
                'data-arch-search': (en.name + ' ' + en.url + ' ' + (en.cat || '')).toLowerCase(),
                'data-id': en.id,
                'data-url': en.url,
                'data-name': en.name,
                'data-cat': en.cat || ''
            });
        const $main = $('<div class="mp-main">');
        $('<div class="small fw-bold text-truncate">').text(en.name).attr('title', en.url).appendTo($main);
        const meta = [];
        if (en.cat) meta.push(en.cat);
        meta.push(navTr('hs.meta-dormant-today', '休眠于 今天'));
        if (en.clicks) meta.push(navTr('hs.meta-clicks-n', '点过 {n} 次', {n: en.clicks}));
        $('<div class="mp-meta text-truncate">').text(meta.join(' · ')).appendTo($main);
        $main.appendTo($row);
        const $ops = $('<div class="mp-ops">');
        $('<a class="btn btn-sm btn-outline-secondary">').attr({href: en.url, target: '_blank', rel: 'noopener noreferrer', title: navTr('card.open-to-check-whether-', '直接打开看看它还在不在')}).text('↗').appendTo($ops);
        $('<button type="button" class="btn btn-sm btn-outline-primary arch-wake">')
            .attr({'data-id': en.id, title: navTr('hs.archive-wake-title', '取消休眠,放回原来的分类')}).text(navTr('tip.wake', '唤醒')).appendTo($ops);
        $ops.appendTo($row);
        $row.prependTo('#navArchiveList');
    }

    function archiveRemoveRow(id) {
        const want = String(id || '');
        if (!want) return;
        $('#navArchiveList .arch-row').filter(function () {
            return String($(this).attr('data-id') || '') === want;
        }).remove();
        archiveCountPaint();
    }

    // 单张隐藏/恢复后同步「休眠中」列表:卡片菜单可能在 health.js 懒加载前就点了,先排队
    function archiveUiSync(mode, en) {
        if (!en) return;
        if (mode === 'add') {
            const id = String(en.id || '');
            const exists = $('#navArchiveList .arch-row').filter(function () {
                return String($(this).attr('data-id') || '') === id;
            }).length > 0;
            if (!exists) archiveAddRow(en);
            archiveCountPaint();
        } else if (mode === 'remove') {
            archiveRemoveRow(en.id);
        }
    }
    window.navArchiveUiSync = archiveUiSync;
    if (Array.isArray(window.navArchiveUiQueue) && window.navArchiveUiQueue.length) {
        const queued = window.navArchiveUiQueue.slice();
        window.navArchiveUiQueue = [];
        queued.forEach(function (op) {
            try { archiveUiSync(op[0], op[1]); } catch (e) {}
        });
    }

    function mpArchive(en, $btn) {
        if (!en.id) { showToast(navTr('hs.no-id-2', '页面上没拿到这条的 id,刷新一下再试')); return; }
        $btn.prop('disabled', true);
        archiveReq(en.id, true, function (err) {
            if (err) { $btn.prop('disabled', false); showToast(err); return; }
            let rec = null;
            if (en.el) {
                if (typeof window.navBumpCatCount === 'function') window.navBumpCatCount(en.cat, -1);
                if (typeof window.navCardTake === 'function') rec = window.navCardTake(en.el);
                else en.el.remove();            // 卡片当场收起,不等刷新
            }
            $btn.closest('.basket-row').remove();
            archiveAddRow(en);
            archiveCountPaint();
            try { window.navApplyFilter && window.navApplyFilter(); } catch (e) {}
            showToast(navTr('hs.dormant-n', '「{name}」已休眠,不再出现在分类里', {name: en.name}), {
                label: navTr('tidy.undo', '撤销'),
                fn: function () {
                    archiveReq(en.id, false, function (e2) {
                        if (e2) { showToast(e2); return; }
                        let ok = false;
                        if (rec && typeof window.navCardPutBack === 'function') ok = window.navCardPutBack(rec, en.id);
                        if (!ok) {
                            showToast(navTr('hs.wake-restoring', '已唤醒,正在把它放回分类'));
                            setTimeout(() => location.reload(), 700);
                            return;
                        }
                        if (typeof window.navBumpCatCount === 'function') window.navBumpCatCount(en.cat, 1);
                        archiveRemoveRow(en.id);
                        try { window.navApplyFilter && window.navApplyFilter(); } catch (e) {}
                        showToast(navTr('hs.restored-name', '已恢复「{name}」', {name: en.name}));
                    });
                }
            });
        });
    }

    // 唤醒优先就地插回卡片(复用站点卡片接口,不整页刷新);分类不在页面上才退回刷新
    $(document).on('click', '.arch-wake', function () {
        const $btn = $(this);
        const id = parseInt($btn.attr('data-id'), 10);
        if (!id) return;
        const $row = $btn.closest('.arch-row');
        const name = String($row.attr('data-name') || '');
        const catName = String($row.attr('data-cat') || '');
        $btn.prop('disabled', true);
        archiveReq(id, false, function (err) {
            if (err) { $btn.prop('disabled', false); showToast(err); return; }
            $row.remove();
            archiveCountPaint();
            const catOnPage = catName && $('.nav-cat').filter(function () {
                return String($(this).attr('data-collapse-id') || '') === catName;
            }).length > 0;
            if (catOnPage && typeof window.navRefreshCard === 'function') {
                const xhr = window.navRefreshCard(id, {noReloadFallback: true});
                if (xhr && typeof xhr.done === 'function') {
                    xhr.done(function (res) {
                        if (!res || res.status !== 'ok' || !res.html) { location.reload(); return; }
                        setTimeout(function () {
                            const exists = $('[data-site-item]').filter(function () {
                                return String($(this).attr('data-id') || '') === String(id);
                            }).length > 0;
                            if (exists) showToast(navTr('hs.woke-name', '已唤醒「{name}」,回到原来的分类', {name: name || ''}));
                            else location.reload();
                        }, 0);
                    }).fail(function () { location.reload(); });
                    return;
                }
            }
            showToast(navTr('hs.woke-toast', '已唤醒,刷新生效'));
            setTimeout(() => location.reload(), 800);
        });
    });
    $(document).on('input', '#navArchiveQ', archiveFilterApply);

    window.navBasketOpen = function (tab) {
        const el = document.getElementById('navBasketDrawer');
        if (el && window.bootstrap && bootstrap.Offcanvas) bootstrap.Offcanvas.getOrCreateInstance(el).show();
        navSwitchTab(tab || 'basket');
    };

    let navBasketCurTab = 'basket';
    let hygieneLoaded = false;
    $(document).on('show.bs.offcanvas', '#navBasketDrawer', function () {
        navSwitchTab(navBasketCurTab);   // 顶栏按钮直接开抽屉(不经 navBasketOpen)也要渲染
    });
    // 保养三段(重复站点 / 体检健康 / 休眠中)可点标题折叠;空段默认收起成一行轻提示(2026-12-18)
    const CARE_WRAPS = {dup: '#navDupWrap', health: '#navHealthWrap', archive: '#navArchiveWrap'};
    const CARE_LS = 'navBasketCareCollapsed';
    function careRead() {
        try {
            const o = JSON.parse(window.navStorageGet(CARE_LS) || '{}');
            return (o && typeof o === 'object') ? o : {};
        } catch (e) { return {}; }
    }
    function carePaint(key, on) {
        const sel = CARE_WRAPS[key];
        if (!sel) return;
        const $w = $(sel);
        $w.toggleClass('is-collapsed', !!on);
        $w.find('.nav-care-head').first().attr('aria-expanded', on ? 'false' : 'true');
    }
    function carePersist(key, on) {
        try {
            const st = careRead();
            st[key] = on ? 1 : 0;
            try { localStorage.setItem(CARE_LS, JSON.stringify(st)); } catch (e) {}
        } catch (e) {}
    }
    function careAuto(key, empty) {
        const st = careRead();
        if (Object.prototype.hasOwnProperty.call(st, key)) return;
        carePaint(key, !!empty);
    }
    $(document).on('click', '#navBasketDrawer .nav-care-head', function() {
        const key = String($(this).attr('data-care-sec') || '');
        const sel = CARE_WRAPS[key];
        if (!sel) return;
        const on = !$(sel).hasClass('is-collapsed');
        carePaint(key, on);
        carePersist(key, on);
    });
    function navSwitchTab(tab) {
        navBasketCurTab = tab;
        const map = {basket: '#navBasketTabBtn', health: '#navHealthTabBtn', hygiene: '#navHygieneTabBtn'};
        Object.keys(map).forEach(function (k) {
            $(map[k]).toggleClass('btn-primary', k === tab).toggleClass('btn-outline-secondary', k !== tab);
        });
        $('#navBasketList').toggleClass('d-none', tab !== 'basket');
        $('#navDupWrap').toggleClass('d-none', tab !== 'health');
        $('#navHealthWrap').toggleClass('d-none', tab !== 'health');
        // 休眠区跟着「🩺 保养」一起显示(不新开第四个页签)
        $('#navArchiveWrap').toggleClass('d-none', tab !== 'health');
        $('#navHygieneList').toggleClass('d-none', tab !== 'hygiene');
        if (tab === 'basket') renderBasket();
        else if (tab === 'health') { renderHealth(); archiveCountPaint(); dupLoad(); }
        else hygieneLoad();
    }

    // 重复站点：只认归一化后完全相同的网址，同域名不同页面不算；合并=其余条目打 archived_at 休眠，不删数据。
    let dupLoaded = false;
    function dupLoad() {
        const $box = $('#navDupBody');
        if (dupLoaded) return;
        dupLoaded = true;
        $box.html('<div class="small text-muted p-2">' + navTr('care.checking-duplicates', '检查重复…') + '</div>');
        hJson(HEALTH_URLS.duplicates, null, 12000).then(function (d) {
            dupRender(d.groups || []);
        }).catch(function () {
            $box.html('<div class="small text-danger-emphasis p-2">'
                + navTr('care.duplicate-check-failed', '重复检查失败，稍后再试。') + '</div>');
            dupLoaded = false;
        });
    }
    function dupRender(groups) {
        const $box = $('#navDupBody').empty();
        $('#navDupTitle').text(navTr('care.duplicates', '重复站点'));
        $('#navDupSum').text(navTr('hs.dup-groups', '{n} 组', {n: groups.length}));
        if (!groups.length) {
            careAuto('dup', true);
            $box.html('<div class="small text-muted p-2">'
                + navTr('care.no-duplicate-sites-eve', '没有重复站点：全库每条网址的写法都不一样。') + '</div>');
            return;
        }
        careAuto('dup', false);
        $box.append($('<div class="small text-muted mb-1">')
            .text(navTr('care.different-spellings-or', '同一条网址的不同写法或重复收藏。点「保留这条」，同组其余的收进休眠（不删除，可在下方唤醒）。')));
        // 独立滚动容器:十几组重复也不把下面的「体检健康」「休眠中」顶出屏幕
        const $list = $('<div id="navDupList">').appendTo($box);
        groups.forEach(function (g) {
            const $g = $('<div class="nav-dup-group mb-2">');
            $g.append($('<div class="small text-muted text-truncate ps-1">').attr('title', g.key).text(g.key));
            g.sites.forEach(function (s, i) {
                const $row = $('<div class="basket-row mp-row nav-dup-row">').attr('data-id', s.id);
                const $main = $('<div class="mp-main">');
                $('<div class="small fw-bold text-truncate">').attr('title', s.url)
                    .text((i === 0 ? '⭐ ' : '') + s.name).appendTo($main);
                $('<div class="mp-meta text-truncate">').text(
                    (s.category || navTr('order.uncategorized', '未分类')) + (s.subcat ? ' / ' + s.subcat : '')
                    + ' · ' + navTr('hs.meta-clicks-n', '点过 {n} 次', {n: s.clicks || 0}) + ' · ' + s.url)
                    .appendTo($main);
                const $ops = $('<div class="mp-ops">');
                $('<a class="btn btn-sm btn-outline-secondary" target="_blank" rel="noopener noreferrer">')
                    .attr('href', s.url).attr('title', navTr('care.open', '打开看看')).text('↗').appendTo($ops);
                $('<button type="button" class="btn btn-sm btn-outline-primary nav-dup-keep">')
                    .attr('data-keep', s.id)
                    .attr('data-drop', g.sites.filter(function (x) { return x.id !== s.id; })
                        .map(function (x) { return x.id; }).join(','))
                    .attr('title', navTr('hs.dup-keep-title', '保留这条，把同组其余 {n} 条收进休眠', {n: g.sites.length - 1}))
                    .text(i === 0 ? navTr('care.keep-this', '保留这条') : navTr('care.keep-instead', '改留这条'))
                    .appendTo($ops);
                $row.append($main).append($ops).appendTo($g);
            });
            $list.append($g);
        });
    }
    $(document).on('click', '.nav-dup-keep', function () {
        const $btn = $(this);
        const keep = parseInt($btn.attr('data-keep'), 10);
        const drop = String($btn.attr('data-drop') || '').split(',')
            .filter(Boolean).map(function (x) { return parseInt(x, 10); }).filter(Boolean);
        if (!keep || !drop.length) return;
        const msg = navTr('hs.dup-confirm', '保留这条，把同组其余 {n} 条收进休眠？不删除任何数据，随时能在「休眠中」唤醒。', {n: drop.length});
        // 站内确认遮罩(项目禁用原生 confirm)
        const ask = window.navConfirm
            ? window.navConfirm({
                title: navTr('care.merge-duplicate-sites', '合并重复站点'),
                body: msg,
                confirmLabel: navTr('care.merge', '合并'),
                danger: true
            })
            : Promise.resolve(true);
        ask.then(function (ok) {
            if (!ok) return;
            $btn.prop('disabled', true).text(navTr('care.merging', '合并中…'));
            hJson(HEALTH_URLS.duplicates, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-CSRFToken': csrf() },
                body: JSON.stringify({ keep: keep, drop: drop })
            }, 15000).then(function (d) {
                if (d.status !== 'ok') {
                    showToast(d.message || navTr('care.merge-failed', '合并失败'));
                    $btn.prop('disabled', false).text(navTr('care.retry', '重试'));
                    return;
                }
                $btn.closest('.nav-dup-group').remove();
                const left = $('#navDupBody .nav-dup-group').length;
                $('#navDupSum').text(navTr('hs.dup-groups', '{n} 组', {n: left}));
                showToast(navTr('hs.dup-archived-n', '已收进休眠 {n} 条', {n: (d.archived || []).length}));
                if (!left) {
                    $('#navDupBody').html('<div class="small text-muted p-2">'
                        + navTr('care.all-duplicates-cleared', '重复已清完。休眠的站在「保养」最下方，可随时唤醒。')
                        + '</div>');
                    careAuto('dup', true);
                }
            }).catch(function () {
                showToast(navTr('care.merge-failed-try-again', '合并失败，稍后再试'));
                $btn.prop('disabled', false).text(navTr('care.retry', '重试'));
            });
        });
    });

    // URL 卫生(2026-10-26 点单 2):扫描跟踪参数/尾斜杠/大写 host,确认后批量规范化
    function hygieneLoad() {
        const $box = $('#navHygieneList');
        if (hygieneLoaded) return;
        hygieneLoaded = true;
        $box.html('<div class="small text-muted p-2">' + navTr('hs.hygiene-scanning', '扫描中…') + '</div>');
        hJson(HEALTH_URLS.hygieneScan, null, 15000).then(function (d) {
            const items = (d.items || []).filter(x => !x.conflict);
            const conflicts = (d.items || []).length - items.length;
            if (!items.length) {
                $box.html('<div class="small text-muted p-2">'
                    + navTr('care.no-urls-need-cleanup-t', '全库没有可清理的 URL(跟踪参数/尾斜杠/大写域名)。')
                    + (conflicts ? navTr('hs.hygiene-conflicts', '(另有 {n} 条因清理后会和其他站重复,已跳过)', {n: conflicts}) : '') + '</div>');
                return;
            }
            $box.empty();
            items.forEach(function (it) {
                const $row = $('<div class="py-1 border-bottom d-flex gap-2 align-items-start">');
                $('<input type="checkbox" class="form-check-input mt-1 hygiene-ck" checked>').attr('data-id', it.id).attr('data-from', it.old).appendTo($row);
                const $txt = $('<div style="min-width:0;flex:1 1 auto">');
                $('<div class="small fw-bold text-truncate">').text(it.name).appendTo($txt);
                $('<div class="text-danger small text-truncate" style="direction:rtl;text-align:left">').text(it.old).appendTo($txt);
                $('<div class="text-success small text-truncate" style="direction:rtl;text-align:left">').text(it.new).appendTo($txt);
                $txt.appendTo($row);
                $row.appendTo($box);
            });
            $('<button class="btn btn-sm btn-primary w-100 mt-2" id="navHygieneGo">').text(navTr('hs.hygiene-apply', '清理选中的 {n} 条', {n: items.length}))
                .on('click', function () {
                    const picks = [];
                    $box.find('.hygiene-ck:checked').each(function () {
                        picks.push({id: parseInt(this.getAttribute('data-id'), 10), from: this.getAttribute('data-from')});
                    });
                    if (!picks.length) { showToast(navTr('hs.hygiene-pick-first', '先勾选要清理的条目')); return; }
                    $.ajax({
                        url: HEALTH_URLS.hygieneApply, type: 'POST', contentType: 'application/json', timeout: 30000,
                        data: JSON.stringify({items: picks}),
                        beforeSend: xhr => xhr.setRequestHeader('X-CSRFToken', csrf()),
                        success: function (r) {
                            if (window.navPetState) {
                                window.navPetState('happy');
                                window.navPetSay(navTr('hs.pet-hygiene', '清理了 {n} 条 URL', {n: r.applied}), 3400);
                            }
                            showToast(navTr('hs.hygiene-done', '已清理 {n} 条', {n: r.applied}));
                            setTimeout(() => location.reload(), 900);
                        },
                        error: function (xhr) { showToast((xhr.responseJSON && xhr.responseJSON.message) || navTr('hs.hygiene-failed', '清理失败')); }
                    });
                }).appendTo($box);
            if (conflicts) $box.append('<div class="small text-muted mt-1">' + navTr('hs.hygiene-conflicts-line', '另有 {n} 条清理后会和其他站重复,已跳过', {n: conflicts}) + '</div>');
        }).catch(function () {
            hygieneLoaded = false;   // 失败后复位,重试(或切回本页签)能重新发起
            $box.html('<div class="small text-danger p-2">' + navTr('hs.hygiene-scan-failed', '扫描失败，') + '<button type="button" class="btn btn-link btn-sm p-0 align-baseline" id="navHygieneRetry">' + navTr('care.retry', '重试') + '</button></div>');
        });
    }
    $(document).on('click', '#navHygieneRetry', function () { hygieneLoad(); });
    $(document).on('click', '#navHygieneTabBtn', function () { navSwitchTab('hygiene'); });

    // 点击热力：按 data-clicks 给卡片底色染主题色（封顶 12%）；大图标布局不铺底色，避免破坏留白。
    // 2026-12-19:原来染在外层 [data-site-item] 栅格列上,极简/分栏等透明卡片会把整列实底色块露出来
    // (壁纸态更明显:有的行白条、有的行透明)。改成把色值挂到列上的 --nav-click-heat,由 CSS 只染卡片自身。
    window.navApplyClickHeat = function () {
        const iconLayout = $('.nav-hub').hasClass('lyr-icon');
        $('.nav-hub [data-site-item]').each(function () {
            this.style.backgroundColor = '';
            const clicks = parseInt(this.getAttribute('data-clicks'), 10) || 0;
            if (iconLayout || !(clicks > 0)) {
                this.classList.remove('has-click-heat');
                this.style.removeProperty('--nav-click-heat');
                return;
            }
            const pct = Math.min(12, clicks * 2);
            this.style.setProperty('--nav-click-heat',
                'color-mix(in srgb, var(--accent) ' + pct + '%, var(--bs-body-bg))');
            this.classList.add('has-click-heat');
        });
    };

    $(document).on('click', '#navBasketTabBtn', function () { navSwitchTab('basket'); });
    $(document).on('click', '#navHealthTabBtn', function () { navSwitchTab('health'); });

    navBasketRefreshBadge();
    navApplyClickHeat();
});
