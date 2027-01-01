/* 链接测活（单条 + 分批体检队列）。
   共享工具与站点数据从 window 取用，URL 读 #navLtUrls；对外无接口，仅事件绑定。 */
jQuery(function ($) {
    'use strict';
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
    const csrf = window.navCsrf, showToast = window.navToast;
    const siteMap = window.siteMap;
    const LT_URLS = (() => {
        try { return JSON.parse(document.getElementById('navLtUrls').textContent) || {}; } catch (e) { return {}; }
    })();
    const ltProxyKey = 'navTestProxy';
    $('#ltProxy').val(window.navStorageGet(ltProxyKey) || '');
    $('#ltProxy').on('change', function() { try { localStorage.setItem(ltProxyKey, this.value.trim()); } catch (e) {} });
    const ltTimeoutKey = 'navLinkTimeout', ltTotalKey = 'navLinkTotal';
    $('#ltTimeout').val(window.navStorageGet(ltTimeoutKey) || '');
    $('#ltTotalTimeout').val(window.navStorageGet(ltTotalKey) || '');
    $('#ltTimeout').on('change', function() { try { localStorage.setItem(ltTimeoutKey, this.value.trim()); } catch (e) {} });
    $('#ltTotalTimeout').on('change', function() { try { localStorage.setItem(ltTotalKey, this.value.trim()); } catch (e) {} });
    function ltFill(cat) {
        // 默认只测主站;勾"含子网页"才把子页 URL 一并填入
        let urls = cat ? (catUrls[cat] || []) : Object.values(catUrls).flat();
        if ($('#ltIncludeSub').prop('checked')) {
            urls = urls.concat(cat ? (catChildUrls[cat] || []) : Object.values(catChildUrls).flat());
        }
        $('#ltUrls').val(urls.join('\n'));
        showToast(urls.length ? navTr('lt.filled-n', '已填入 {n} 条网址', {n: urls.length})
                              : navTr('lt.none-fillable', '没有可填入的网址'));
    }
    // 首页不再内联三份测活数据(2026-12-11),开弹窗/点填入时按需拉;拉回的是同一对象,原地填充。
    function ltEnsureIndex() {
        return window.navEnsureLinkIndex ? window.navEnsureLinkIndex() : Promise.resolve();
    }
    $('#linkTestModal').on('show.bs.modal', function() { ltEnsureIndex().catch(function() {}); });
    $('#ltFillCat').on('click', function() {
        const c = $('#ltCategory').val();
        if (!c) { showToast(navTr('lt.pick-category', '先选择一个大类')); return; }
        ltEnsureIndex().then(function() { ltFill(c); })
            .catch(function() { showToast(navTr('lt.index-load-failed', '站点索引加载失败,请刷新重试')); });
    });
    // 「全部填入并检测」:填入全库(尊重「含子网页」勾选)→ 分批检测(2026-09-30 合并三按钮,2026-10-16 起分批)
    $('#ltFillAllRun').on('click', function() {
        ltEnsureIndex().then(function() {
            ltFill('');
            const urls = ltExtractUrls($('#ltUrls').val() || '');
            if (!urls.length) { showToast(navTr('lt.no-urls', '导航里没有可检测的网址')); return; }
            ltRunQueued(urls);
        }).catch(function() { showToast(navTr('lt.index-load-failed', '站点索引加载失败,请刷新重试')); });
    });
    // 「最旧 50 条」(2026-10-26 点单 3):增量体检——从未体检/超 90 天没测的优先,预算紧张也能让老站先被查到
    $('#ltOldest').on('click', function() {
        const cards = [];
        $('.nav-hub [data-site-item][data-url]').each(function() {
            cards.push({url: String(this.getAttribute('data-url') || ''),
                        at: Number(this.getAttribute('data-check-at') || 0)});
        });
        cards.sort(function(a, b) { return a.at - b.at; });   // 从未体检(0)排最前,其后按最旧
        const urls = [];
        const seen = new Set();
        cards.forEach(function(c) {
            if (!c.url || seen.has(c.url) || urls.length >= 50) return;
            seen.add(c.url);
            urls.push(c.url);
        });
        if (!urls.length) { showToast(navTr('lt.no-urls', '导航里没有可检测的网址')); return; }
        $('#ltUrls').val(urls.join('\n'));
        ltRunQueued(urls);
    });
    // 结果行拼 HTML 串:分批体检时一次插一整批,比逐行 append jQuery 对象快一个量级
    function ltEsc(s) {
        return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
            .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }
    function ltRowHtml(url, badgeText, badgeCls, msg, extra, attrs) {
        const href = /^https?:\/\//i.test(url) ? ' href="' + ltEsc(url) + '"' : '';
        const okAttr = badgeCls === 'text-bg-success' ? ' data-lt-ok="1"' : '';
        // data-url 给「本机复测」用:行里只有渲染后的链接文本,不方便再解析
        let h = '<div class="lt-row" data-url="' + ltEsc(url) + '"' + okAttr + (attrs || '') + '><a target="_blank" rel="noopener noreferrer"' + href + '>' + ltEsc(url) + '</a>';
        if (badgeText) h += '<span class="badge ' + ltEsc(badgeCls) + '">' + ltEsc(badgeText) + '</span>';
        if (msg) h += '<span class="lt-msg">' + ltEsc(msg) + '</span>';
        return h + (extra || '') + '</div>';
    }
    // 单条结果的可信度:HTTP 200=100;404/410=95;403/429/5xx=45~60(疑似);
    // 网络层失败=15~55;整批代理/断网异常会进一步压到 15 并标 verdict=suspect
    function ltConfidenceBadge(r) {
        if (r.confidence == null || typeof r.confidence !== 'number') return '';
        const v = Math.max(0, Math.min(100, Math.round(r.confidence)));
        const suspect = r.verdict === 'suspect';
        return '<span class="lt-conf badge ' + (suspect ? 'text-bg-warning' : 'text-bg-light border') + ' ms-1"'
            + ' title="' + navTr('lt.accuracy-title', '准确率按状态码、错误类型与整批网络状况估算；')
            + (suspect ? navTr('lt.accuracy-suspect', '当前为疑似结果,未写入体检记录') : navTr('lt.accuracy-reliable', '结论较可靠'))
            + '">' + navTr('lt.accuracy', '准确率 ') + v + '%</span>';
    }
    // 迁移新地址候选:展示来源 + 已知主站可一键"加入备用"(点击委托在 #ltResults 上,插 HTML 后照样可点)
    const ltReasonLabel = function (reason) {
        const map = {
            canonical: navTr('lt.reason-canonical', 'canonical 指向'),
            'og:url': navTr('lt.reason-og', 'og:url 指向'),
            redirect: navTr('lt.reason-redirect', '页面声明跳转'),
            hint: navTr('lt.reason-hint', '迁移提示文字'),
            link: navTr('lt.reason-link', '页面高频外链')
        };
        return map[reason] || reason;
    };
    function ltMovedHtml(r) {
        const moved = r.moved || [];
        if (!moved.length) return '';
        const site = siteMap[r.url];
        let h = '<div class="lt-moved small ms-3 w-100"><div class="fw-semibold text-warning-emphasis">'
            + ltEsc(moved.length > 1 ? navTr('lt.moved-multi', '发现 {n} 个可能的新地址,请逐个确认:', {n: moved.length})
                                     : navTr('lt.moved-one', '页面内容指向新地址:'))
            + '</div>';
        moved.forEach(function(c) {
            h += '<div class="d-flex align-items-center gap-2 flex-wrap">'
                + '<a target="_blank" rel="noopener noreferrer" href="' + ltEsc(c.url) + '">' + ltEsc(c.url) + '</a>'
                + '<span class="text-muted">' + ltEsc(ltReasonLabel(c.reason)) + '</span>';
            if (site) {
                h += '<button class="btn btn-sm btn-outline-primary py-0 px-1 lt-adopt" type="button"'
                    + ' data-id="' + ltEsc(site.id) + '" data-site="' + ltEsc(site.name) + '"'
                    + ' data-url="' + ltEsc(c.url) + '">' + navTr('lt.add-alt', '加入备用') + '</button>';
            }
            h += '</div>';
        });
        return h + '</div>';
    }
    $('#ltFailOnly').on('change', function() {
        $('#ltResults .lt-row[data-lt-ok="1"]').toggle(!this.checked);
    });
    $('#ltResults').on('click', '.lt-adopt', function() {
        const $b = $(this).prop('disabled', true);
        $.ajax({
            url: LT_URLS.adopt, type: 'POST', contentType: 'application/json', timeout: 20000,
            data: JSON.stringify({id: Number($b.data('id')), url: String($b.data('url') || '')}),
            beforeSend: xhr => xhr.setRequestHeader('X-CSRFToken', csrf()),
            success: function() {
                $b.text(navTr('lt.added', '已加入'));
                showToast(navTr('lt.added-alt', '已加入「{site}」的备用网址,刷新页面后生效', {site: $b.data('site')}));
            },
            error: function(xhr) {
                $b.prop('disabled', false);
                showToast((xhr.responseJSON && xhr.responseJSON.message) || navTr('lt.add-failed', '加入失败'));
            }
        });
    });
    // 从任意文本提取网址:http(s) 完整链接 + 裸域名(带路径),去重保序
    function ltExtractUrls(text) {
        const re = /https?:\/\/[^\s"'<>，。；、）)】\]《》]+|[a-zA-Z0-9_][a-zA-Z0-9_-]*(?:\.[a-zA-Z0-9_-]+)*\.[a-zA-Z]{2,}(?:\/[a-zA-Z0-9\/?=&%#:;@.,\-~_]*)?/g;
        const out = [], seen = new Set();
        let m;
        while ((m = re.exec(text)) !== null) {
            let u = m[0].replace(/[.,;:!?，。；、：！？]+$/, '');
            if (/^https?:\/\//i.test(u)) {
                // 结尾右括号多于左括号说明是正文标点,去掉多余的
                while (u.endsWith(')') && (u.match(/\(/g) || []).length < (u.match(/\)/g) || []).length) u = u.slice(0, -1);
            } else if (/^[\d.]+$/.test(u)) {
                continue; // 1.2.3 之类版本号不是域名
            }
            const key = u.toLowerCase();
            if (seen.has(key)) continue;
            seen.add(key);
            out.push(u);
        }
        return out;
    }
    // ===== 分批体检队列(2000 站量级):32 条一批顺序跑,逐批落库、进度实时、可中断可续测 =====
    const LT_BATCH = 32;                             // 8 并发 × 4 轮,最坏 4×单条超时,稳稳落在默认总预算内
    const LT_RESUME_KEY = 'navLinkCheckStartedAt';   // 上次体检开始时间(ms),续测靠它跳过已测
    const LT_RESUME_WINDOW = 3600 * 1000;            // 续测只认 1 小时内启动的那次,更旧的当"新体检"
    let ltRunToken = 0;                              // 每次运行自增:旧运行的迟到回调一律作废(防交叉写 DOM)
    let ltCurXhr = null;                             // 在飞的那批请求:「停止」时直接 abort,不留挂起连接
    function ltSetRunning(on) {
        $('#ltRun, #ltFillAllRun').prop('disabled', on);
        $('#ltStop').toggleClass('d-none', !on);
    }
    // 收集全库主站网址:onlyFresh=true 时只留"上次体检开始后还没测过的"(判据是卡片 data-check-at)。
    // 子页没有时间戳,续测只覆盖主站——这与"全库体检"的语义一致。
    function ltCollectedUrls(onlyFresh) {
        let startedAt = 0;
        try { startedAt = Number(window.navStorageGet(LT_RESUME_KEY) || 0); } catch (e) {}
        const out = [], seen = new Set();
        $('.nav-hub [data-site-item][data-url]').each(function() {
            const u = String(this.getAttribute('data-url') || '');
            if (!u || seen.has(u)) return;
            if (onlyFresh && Number(this.getAttribute('data-check-at') || 0) * 1000 >= startedAt) return;
            seen.add(u);
            out.push(u);
        });
        return out;
    }
    // 续测按钮:只有存在 1 小时内的未完成体检才亮,并显示还剩多少条
    function ltRefreshResume() {
        let startedAt = 0;
        try { startedAt = Number(window.navStorageGet(LT_RESUME_KEY) || 0); } catch (e) {}
        const fresh = startedAt && (Date.now() - startedAt) < LT_RESUME_WINDOW;
        const left = fresh ? ltCollectedUrls(true).length : 0;
        $('#ltResumeHint').text(left ? navTr('lt.resume-left', '(剩 {n} 条)', {n: left}) : '');
        $('#ltResume').toggleClass('d-none', !left);
    }
    function ltRunQueued(urls) {
        if (!urls.length) { showToast(navTr('lt.none-to-check', '没有要检测的网址')); return; }
        const token = ++ltRunToken;
        ltSetRunning(true);
        try { localStorage.setItem(LT_RESUME_KEY, String(Date.now())); } catch (e) {}
        const total = urls.length, chunkCount = Math.ceil(total / LT_BATCH);
        const $res = $('#ltResults');
        // 一次拼好全部占位行(每批一个 chunk 容器,批完成只换这一块 innerHTML,不做逐行更新)
        let html = '';
        for (let k = 0; k < chunkCount; k++) {
            html += '<div class="lt-chunk" data-chunk="' + k + '">';
            for (let i = k * LT_BATCH; i < Math.min(total, (k + 1) * LT_BATCH); i++) {
                html += ltRowHtml(urls[i], '…', 'text-bg-secondary', '');
            }
            html += '</div>';
        }
        $res.html(html);
        $('#ltProgressWrap').removeClass('d-none');
        let ok = 0, fail = 0, suspect = 0, skipped = 0, moved = 0, done = 0;
        let confSum = 0, confCount = 0, envSuspect = false;
        const deadFound = [];   // 体检篮:本轮打不开的(体检篮功能接驳点)
        $('#ltAccuracyHint').addClass('d-none').text('');
        function tick() {
            const pct = total ? Math.round(done * 100 / total) : 100;
            $('#ltProgressBar').css('width', pct + '%').attr('aria-valuenow', pct);
            $('#ltSummary').text(navTr('lt.checking', '检测中 {done}/{total} (通 {ok} · 挂 {fail}',
                {done: done, total: total, ok: ok, fail: fail})
                + (suspect ? navTr('lt.checking-suspect', ' · 疑似 {n}', {n: suspect}) : '')
                + (skipped ? navTr('lt.checking-untested', ' · 未测 {n}', {n: skipped}) : '') + ')');
        }
        tick();
        if (window.navPetState) { navPetState('work'); navPetSay(navTr('lt.pet-checking', '我去检查 {n} 条链接,分批来~', {n: total}), 2600); }
        function finish() {
            ltSetRunning(false);
            $('#ltProgressBar').css('width', '100%').attr('aria-valuenow', 100);
            $('#ltSummary').text(navTr('lt.done', '✔ {ok} / 共 {total}', {ok: ok, total: total})
                + (suspect ? navTr('lt.done-suspect', ',疑似 {n}', {n: suspect}) : '')
                + (skipped ? navTr('lt.done-untested', ',未测 {n}(预算不足)', {n: skipped}) : '')
                + (moved ? navTr('lt.done-moved', ',{n} 条内容里发现新地址', {n: moved}) : ''));
            const $acc = $('#ltAccuracyHint');
            if (confCount) {
                const acc = Math.round(confSum / confCount);
                $acc.removeClass('d-none').toggleClass('text-danger', envSuspect || acc < 60).text(
                    navTr('lt.accuracy-round', '本轮准确率 {n}%（按状态码 / 错误类型 / 整批网络状况估算）', {n: acc})
                    + (envSuspect ? navTr('lt.accuracy-env-suspect', ' · ⚠ 疑似代理未开或网络异常：失败项标「疑似」，不写体检记录也不进体检篮') : ''));
            } else {
                $acc.addClass('d-none').text('');
            }
            if (window.navPetState) {
                navPetState(fail === 0 ? 'happy' : 'fail');
                navPetSay(navTr('lt.pet-done', '测活完毕:通 {ok} / 挂 {fail}', {ok: ok, fail: fail}), 3200);
                petNotify(navTr('lt.pet-done', '测活完毕:通 {ok} / 挂 {fail}', {ok: ok, fail: fail}));
            }
            if (deadFound.length && window.navBasketFromResults) window.navBasketFromResults(deadFound.splice(0));   // 叼进体检篮
            ltRefreshResume();
        }
        (function step(k) {
            if (token !== ltRunToken) return;          // 被停止/新运行作废
            if (k >= chunkCount) { finish(); return; }
            const batch = urls.slice(k * LT_BATCH, (k + 1) * LT_BATCH);
            const budgetSec = Math.max(10, Math.min(300, Number($('#ltTotalTimeout').val()) || 60));
            const req = $.ajax({
                url: LT_URLS.check, type: 'POST', contentType: 'application/json', timeout: (budgetSec + 20) * 1000,
                data: JSON.stringify({urls: batch, proxy: $('#ltProxy').val().trim(),
                                      timeout: $('#ltTimeout').val(), total_timeout: $('#ltTotalTimeout').val()}),
                beforeSend: xhr => xhr.setRequestHeader('X-CSRFToken', csrf()),
                success: function(data) {
                    if (ltCurXhr === req) ltCurXhr = null;
                    if (token !== ltRunToken) return;
                    let h = '';
                    if (data.environment_suspect) envSuspect = true;
                    (data.results || []).forEach(function(r) {
                        const extra = ltMovedHtml(r);
                        const verdict = r.verdict || (r.ok ? 'alive' : 'dead');
                        // 本机复测只探两类:服务器判通(查本机是否被墙),或无 HTTP 状态的网络失败(查是否机房/代理问题);
                        // HTTP 404/5xx 已有明确响应,浏览器 no-cors 连 404 也会 resolve,不能拿来"翻案"
                        const canLocalProbe = !r.skipped && !r.blocked && (r.ok || r.status == null);
                        const attrs = (!r.skipped && !r.blocked)
                            ? ' data-lt-server="' + (r.ok ? 'ok' : 'fail') + '" data-lt-verdict="' + ltEsc(verdict) + '"'
                              + (canLocalProbe ? ' data-lt-local-probe="1"' : '')
                            : '';
                        if (typeof r.confidence === 'number' && !r.skipped && !r.blocked) {
                            confSum += r.confidence; confCount++;
                        }
                        // skipped = 预算不足没跑到,不是"打不开":单独黄色标注,也不落库(后端已保证)
                        if (r.skipped) { skipped++; h += ltRowHtml(r.url, navTr('menu.untested', '未测'), 'text-bg-warning', navTr('lt.skipped-reason', '预算不足,这轮没跑到'), extra); }
                        else if (r.blocked) { suspect++; h += ltRowHtml(r.url, navTr('lt.blocked', '已拦截'), 'text-bg-warning', r.error || '', extra); }
                        else if (r.ok) {
                            ok++;
                            h += ltRowHtml(r.url, String(r.status || 200), 'text-bg-success', '', extra + ltConfidenceBadge(r), attrs);
                        } else if (verdict === 'suspect') {
                            // 网络错误/5xx/403/429 等低可信失败:只提示「疑似」,不判死、不进体检篮
                            suspect++;
                            h += ltRowHtml(r.url, navTr('lt.suspect', '疑似'), 'text-bg-warning',
                                (r.error || '') + (r.env_suspect ? navTr('lt.env-suspect', ' · 检测环境疑似异常') : ''),
                                extra + ltConfidenceBadge(r), attrs);
                        } else {
                            fail++;
                            deadFound.push({url: r.url, error: r.error || '', confidence: r.confidence || 0});
                            h += ltRowHtml(r.url, navTr('menu.unreachable', '打不开'), 'text-bg-danger', r.error || '', extra + ltConfidenceBadge(r), attrs);
                        }
                        if ((r.moved || []).length) moved++;
                    });
                    $res.find('.lt-chunk[data-chunk="' + k + '"]').html(h);
                    done += (data.results || []).length;
                    tick();
                    step(k + 1);
                },
                error: function(xhr) {
                    if (ltCurXhr === req) ltCurXhr = null;
                    if (token !== ltRunToken) return;
                    ltSetRunning(false);
                    $('#ltSummary').text(navTr('lt.batch-failed', '第 {batch} 批失败,已测 {done}/{total} —— 可点「继续上次体检」接着跑',
                        {batch: k + 1, done: done, total: total}));
                    if (window.navPetState) { navPetState('fail'); navPetSay(navTr('lt.pet-interrupted', '测活中断了,已测的都在'), 2600); }
                    showToast((xhr.responseJSON && xhr.responseJSON.message) || navTr('lt.interrupted', '检测中断'));
                    ltRefreshResume();
                }
            });
            ltCurXhr = req;
        })(0);
    }
    $('#ltRun').on('click', function() {
        const urls = ltExtractUrls($('#ltUrls').val() || '');
        if (!urls.length) { showToast(navTr('lt.no-urls-paste', '没找到网址,粘贴内容或点"填入该大类网址"')); return; }
        ltRunQueued(urls);
    });
    // 续测:跳过上次体检开始后已测过的,只补剩下的(中断/关页面后接着跑)
    $('#ltResume').on('click', function() {
        const urls = ltCollectedUrls(true);
        if (!urls.length) { showToast(navTr('lt.resume-done', '上次体检已跑完,没有要续的')); ltRefreshResume(); return; }
        $('#ltUrls').val(urls.join('\n'));
        showToast(navTr('lt.resume-n', '续测 {n} 条(已跳过刚测过的)', {n: urls.length}));
        ltRunQueued(urls);
    });
    $('#ltStop').on('click', function() {
        ltRunToken++;              // 作废当前运行:迟到回调全忽略,已测的都已落库
        if (ltCurXhr) { try { ltCurXhr.abort(); } catch (e) {} ltCurXhr = null; }
        ltSetRunning(false);
        $('#ltSummary').append(navTr('lt.stopped', ' —— 已停止,可点「继续上次体检」接着跑'));
        ltRefreshResume();
    });
    // ===== 本机复测：no-cors fetch 只判断请求能否到达（DNS/TCP/TLS），用于发现「服务器 OK / 本机不通」差异，不替代服务端结论 =====
    const LT_LOCAL_TIMEOUT = 6000;
    const LT_LOCAL_CONC = 4;
    let ltLocalToken = 0;
    function ltLocalOne(url) {
        // HTTPS 页面里 fetch http:// 会被浏览器按混合内容直接拦掉,那不是"站点不通"
        if (location.protocol === 'https:' && /^http:\/\//i.test(url)) return Promise.resolve('mixed');
        return new Promise(function(resolve) {
            const ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
            const timer = setTimeout(function() {
                if (ctrl) ctrl.abort();
                resolve('timeout');
            }, LT_LOCAL_TIMEOUT);
            fetch(url, {mode: 'no-cors', cache: 'no-store', credentials: 'omit',
                        signal: ctrl ? ctrl.signal : undefined})
                .then(function() { clearTimeout(timer); resolve('ok'); })
                .catch(function() { clearTimeout(timer); resolve('fail'); });
        });
    }
    function ltLocalMarkRow(row, url, res, serverOk) {
        const $row = $(row);
        const $card = $('.nav-hub [data-site-item][data-url]').filter(function () {
            return String($(this).attr('data-url') || '') === String(url);
        });
        $row.removeClass('lt-local-bad lt-local-good').find('.lt-local').remove();
        if (res === 'mixed') {
            $row.append('<span class="lt-local badge text-bg-secondary ms-1">' + navTr('lt.mixed', '混合内容,无法本机测') + '</span>');
            return 'mixed';
        }
        const localOk = res === 'ok';
        if (serverOk && !localOk) {
            $row.addClass('lt-local-bad').append('<span class="lt-local badge text-bg-warning ms-1">' + navTr('lt.local-bad', '本机不通') + '</span>');
            $card.addClass('site-local-bad').removeClass('site-local-ok')
                .attr('title', navTr('lt.local-bad-title', '服务器可访问,但本机复测连不上(可能是网络/地区限制)'));
            return 'bad';
        }
        if (!serverOk && localOk) {
            $row.addClass('lt-local-good').append('<span class="lt-local badge text-bg-success ms-1">' + navTr('lt.local-good', '本机可连 · 服务器疑似误判') + '</span>');
            $card.removeClass('site-local-bad').addClass('site-local-ok')
                .attr('title', navTr('lt.local-good-title', '服务器检测不可达,但本机复测能连上(可能是服务器网络/代理限制)'));
            return 'rescued';
        }
        if (!serverOk && !localOk) {
            $row.addClass('lt-local-bad').append('<span class="lt-local badge text-bg-danger ms-1">' + navTr('lt.both-dead', '双端均不通') + '</span>');
            return 'both';
        }
        return 'ok';
    }
    function ltLocalProbe() {
        // 不再只探服务器判通的行:无 HTTP 状态的网络失败也探一次,才能发现"机房不通但本机能开"的误判
        const rows = $('#ltResults .lt-row[data-lt-local-probe="1"]').toArray();
        if (!rows.length) { showToast(navTr('lt.local-first', '先跑一轮服务端检测,再点本机复测')); return; }
        const token = ++ltLocalToken;
        const $btn = $('#ltLocalRun').prop('disabled', true);
        $('#ltLocalHint').removeClass('text-danger').text('0/' + rows.length);
        let next = 0, done = 0, bad = 0, rescued = 0, both = 0;
        function worker() {
            if (token !== ltLocalToken) return Promise.resolve();
            if (next >= rows.length) return Promise.resolve();
            const row = rows[next++];
            const url = String($(row).attr('data-url') || '');
            const serverOk = $(row).attr('data-lt-server') === 'ok';
            return ltLocalOne(url).then(function(res) {
                if (token !== ltLocalToken) return;
                done++;
                const kind = ltLocalMarkRow(row, url, res, serverOk);
                if (kind === 'bad') bad++;
                else if (kind === 'rescued') rescued++;
                else if (kind === 'both') both++;
                $('#ltLocalHint').text(done + '/' + rows.length
                    + (bad ? navTr('lt.local-bad-n', ' · 本机不通 {n}', {n: bad}) : '')
                    + (rescued ? navTr('lt.local-good-n', ' · 本机可连 {n}', {n: rescued}) : '')
                    + (both ? navTr('lt.both-dead-n', ' · 双端不通 {n}', {n: both}) : ''));
                return worker();
            });
        }
        const pool = [];
        for (let i = 0; i < LT_LOCAL_CONC; i++) pool.push(worker());
        Promise.all(pool).then(function() {
            if (token !== ltLocalToken) return;
            $btn.prop('disabled', false);
            $('#ltLocalHint').toggleClass('text-danger', bad > 0 || both > 0);
            const parts = [];
            if (bad) parts.push(navTr('lt.only-server', '{n} 条仅服务器可连', {n: bad}));
            if (rescued) parts.push(navTr('lt.only-local', '{n} 条仅本机能连(服务器可能受限)', {n: rescued}));
            if (both) parts.push(navTr('lt.both', '{n} 条双端均不通', {n: both}));
            showToast(parts.length
                ? navTr('lt.local-done', '本机复测完成:{parts}', {parts: parts.join(', ')})
                : navTr('lt.local-all-ok', '本机复测完成:全部可连'));
            if (window.navPetSay && (bad || rescued)) navPetSay(navTr('lt.pet-local', '本机复测:只有本机能开 {rescued} 条,只有机房能开 {bad} 条', {rescued: rescued, bad: bad}), 3200);
        });
    }
    $('#ltLocalRun').on('click', ltLocalProbe);

    $('#linkTestModal').on('show.bs.modal', ltRefreshResume);
    ltRefreshResume();
});
