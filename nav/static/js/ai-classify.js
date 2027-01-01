/* AI 分类 + 标签：只列建议调整项，默认全采纳可逐条忽略；无 AI 配置时走复制提示词模式。
   csrf/post 自带，toast 走 navToast，URL 读 #navAiUrls。 */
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
    const NAC_URLS = (() => {
        try { return JSON.parse(document.getElementById('navAiClassifyUrls').textContent) || {}; } catch (e) { return {}; }
    })();
    const csrf = () => (document.cookie.split('; ').find(r => r.startsWith('csrftoken=')) || '').split('=')[1];
    // 带超时的 POST:请求卡住时到点 abort,调用方 catch 能把按钮复位(2026-12-26)
    const post = (url, data, ms) => {
        const opts = {method: 'POST',
            headers: {'Content-Type': 'application/json', 'X-CSRFToken': csrf()},
            body: JSON.stringify(data || {})};
        let timer = 0;
        if (typeof AbortController !== 'undefined') {
            const ctrl = new AbortController();
            opts.signal = ctrl.signal;
            timer = setTimeout(() => { try { ctrl.abort(); } catch (e) {} }, ms || 15000);
        }
        const done = () => { if (timer) { clearTimeout(timer); timer = 0; } };
        return fetch(url, opts).then(r => r.json()).then(d => { done(); return d; }, err => { done(); throw err; });
    };

    const NAC_BATCH = 40;        // 与后端 NAV_AI_CLASSIFY_BATCH 对齐
    let nacItems = [];           // 本次选中的站点(带 id/原分类/原标签)
    let nacRows = [];            // 需要调整的建议(已过滤掉"本来就对"的)
    let nacAdopt = [];           // 与 nacRows 一一对应:是否采纳

    const tagKey = tags => (tags || []).map(t => String(t).trim()).filter(Boolean).sort().join('|');
    const splitTags = raw => {
        const out = [], seen = new Set();
        String(raw || '').split(/[,，、;；\s]+/).forEach(t => {
            t = t.trim().slice(0, 10);
            if (t && !seen.has(t)) { seen.add(t); out.push(t); }
        });
        return out.slice(0, 8);
    };
    // 分类/小分类/标签任一不同才算"建议调整"
    const isChanged = r => (r.category || '') !== (r.old_category || '')
        || (r.subcat || '') !== (r.old_subcat || '')
        || tagKey(r.tags) !== tagKey(r.old_tags);

    function say(msg, cls) {
        $('#nacSummary').text(msg || '').removeClass('text-muted text-danger text-success')
            .addClass('text-' + (cls || 'muted'));
    }
    function toast(msg) {
        const t = window.navToast;
        if (typeof t === 'function') t(msg); else if (window.console) console.warn('[nac] ' + msg);
    }

    window.navAiClassifyOpen = function () {
        $('#nacScope').val('all');
        $('#nacCatWrap').addClass('d-none');
        $('#nacSummary').empty();
        $('#nacResult').empty();
        $('#nacPrompt, #nacPaste').val('');
        $('#nacStatus').empty();
        $('#nacManual').addClass('d-none');
        nacItems = []; nacRows = []; nacAdopt = [];
        bootstrap.Modal.getOrCreateInstance(document.getElementById('navAiClassifyModal')).show();
    };
    $('#nacScope').on('change', function () {
        $('#nacCatWrap').toggleClass('d-none', this.value !== 'category');
    });

    // 取本次要处理的站点(范围 + 条数)
    function fetchItems() {
        return post(NAC_URLS.items, {scope: $('#nacScope').val(), category: $('#nacCat').val(),
                                     limit: $('#nacLimit').val()}, 15000)
            .then(d => {
                if (d.status !== 'ok') throw new Error(d.message || navTr('nac.fetch-failed', '取站点失败'));
                nacItems = d.items || [];
                return d;
            });
    }

    // 只保留有变化的行 → 渲染
    function applyRows(rows, total, note) {
        nacRows = (rows || []).filter(isChanged);
        nacAdopt = nacRows.map(() => true);
        render(total || (rows || []).length, note);
    }

    function render(total, note) {
        const hidden = Math.max(0, total - nacRows.length);
        $('#nacResult').empty();
        say(navTr('nac.summary', 'AI 返回 {total} 条：其中 {hidden} 条分类和标签本来就对（已隐藏），{rows} 条建议调整。',
            {total: total, hidden: hidden, rows: nacRows.length}));
        // 中途某批失败时,已拿到的建议照样列出来,别让用户白等
        if (note) {
            $('#nacResult').append($('<div class="alert alert-warning py-1 px-2 small mt-2"></div>').text(note));
        }
        if (!nacRows.length) {
            $('#nacResult').append($('<div class="alert alert-success mb-0"></div>')
                .text(navTr('nac.all-ok', '这批站点的分类和标签都没问题，不用改。')));
            return;
        }
        const $tools = $('<div class="nac-toolbar d-flex align-items-center gap-2 mb-1"></div>');
        $('<span class="small text-muted me-auto nac-count"></span>').appendTo($tools);
        $('<button type="button" class="btn btn-sm btn-outline-secondary" data-adopt="all">').text(navTr('tip.select-all', '全选')).appendTo($tools);
        $('<button type="button" class="btn btn-sm btn-outline-secondary" data-adopt="none">').text(navTr('nac.select-none', '全部忽略')).appendTo($tools);
        $('#nacResult').append($tools);

        const $wrap = $('<div class="table-responsive nac-tablewrap"></div>');
        const $t = $('<table class="table table-sm align-middle mb-0 w-100 nac-table"><thead>'
            + '<tr><th style="width:17%">' + navTr('form.site', '站点') + '</th><th style="width:41%">' + navTr('nac.th-current', '现分类 → 建议') + '</th>'
            + '<th style="width:26%">' + navTr('nac.th-tags', '标签（逗号分隔）') + '</th><th class="text-end" style="width:16%">' + navTr('nac.th-adopt', '是否采纳') + '</th>'
            + '</tr></thead><tbody></tbody></table>');
        const $tb = $t.find('tbody');
        nacRows.forEach(function (r, i) {
            const sameCat = (r.category || '') === (r.old_category || '')
                && (r.subcat || '') === (r.old_subcat || '');
            const $tr = $('<tr>').attr('data-i', i).toggleClass('nac-row-off', !nacAdopt[i]);
            $('<td class="nac-site-name">').text(r.name).attr('title', r.url).appendTo($tr);

            // 一行读完:现分类 → [新大类][新小分类];分类没变时整行弱化并标「分类不变」
            const $line = $('<div class="d-flex align-items-center gap-1 nac-catline"></div>')
                .toggleClass('nac-same', sameCat);
            const oldLabel = (r.old_category || navTr('order.uncategorized', '未分类')) + (r.old_subcat ? ' / ' + r.old_subcat : '');
            $('<span class="text-muted small text-truncate nac-old">')
                .text(oldLabel)
                .attr('title', oldLabel)
                .appendTo($line);
            $('<span class="text-muted small nac-arrow">→</span>').appendTo($line);
            $('<input class="form-control form-control-sm nac-cat" aria-label="' + navTr('nac.aria-new-cat', '新大类') + '">')
                .val(r.category).appendTo($line);
            $('<input class="form-control form-control-sm nac-sub" placeholder="' + navTr('nac.placeholder-sub', '小分类(可空)') + '" aria-label="' + navTr('nac.aria-new-sub', '新小分类') + '">')
                .val(r.subcat).appendTo($line);
            if (sameCat) $('<span class="badge nac-same-badge">').text(navTr('nac.badge-same', '分类不变')).appendTo($line);
            const $catTd = $('<td>').append($line);
            if (r.reason) {
                $('<div class="small text-muted nac-reason">').text(r.reason).attr('title', r.reason).appendTo($catTd);
            }
            $catTd.appendTo($tr);

            // 标签 diff:标签有变化时,输入框下方挂一行原标签,Review 时不用凭记忆对
            const $tagsTd = $('<td>');
            $tagsTd.append($('<input class="form-control form-control-sm nac-tags" aria-label="' + navTr('form.tags', '标签') + '">')
                .val((r.tags || []).join(', ')));
            if (tagKey(r.tags) !== tagKey(r.old_tags)) {
                const oldTags = (r.old_tags || []).join(', ') || navTr('nac.old-tags-none', '（无）');
                $tagsTd.append($('<div class="small text-muted text-truncate nac-diff">')
                    .text(navTr('nac.old-tags', '原：{tags}', {tags: oldTags}))
                    .attr('title', navTr('nac.old-tags-title', '原标签：{tags}', {tags: oldTags})));
            }
            $tagsTd.appendTo($tr);

            const $adopt = $('<label class="form-check form-switch nac-adopt-wrap mb-0">');
            $('<input type="checkbox" class="form-check-input nac-adopt" role="switch">')
                .prop('checked', !!nacAdopt[i]).appendTo($adopt);
            $('<span class="nac-adopt-txt"></span>').text(nacAdopt[i] ? navTr('nac.adopt', '已采纳') : navTr('nac.ignore', '已忽略')).appendTo($adopt);
            $('<td class="text-end">').append($adopt).appendTo($tr);
            $tr.appendTo($tb);
        });
        $wrap.append($t).appendTo('#nacResult');

        const $bar = $('<div class="nac-applybar d-flex align-items-center gap-2 mt-2"></div>');
        $('<span class="small text-muted me-auto" id="nacApplyCount"></span>').appendTo($bar);
        $('<button type="button" class="btn btn-sm btn-success nav-modal-primary" id="nacApply"></button>')
            .on('click', applyAdopted).appendTo($bar);
        $bar.appendTo('#nacResult');
        paintApply();
    }

    function paintAdopt() {
        $('#nacResult tbody tr').each(function () {
            const i = +$(this).attr('data-i');
            const on = !!nacAdopt[i];
            $(this).toggleClass('nac-row-off', !on);
            $(this).find('.nac-adopt').prop('checked', on);
            $(this).find('.nac-adopt-txt').text(on ? navTr('nac.adopt', '已采纳') : navTr('nac.ignore', '已忽略'));
        });
        paintApply();
    }

    function paintApply() {
        const n = nacAdopt.filter(Boolean).length;
        const total = nacAdopt.length;
        $('#nacApplyCount').text(navTr('nac.adopt-count', '已采纳 {n} / 共 {total} 条', {n: n, total: total}));
        $('#nacResult .nac-count').text(navTr('nac.count-note', '共 {total} 条建议，默认全采纳', {total: total}));
        $('#nacApply').text(navTr('nac.apply-n', '应用已采纳的 {n} 条', {n: n})).prop('disabled', n === 0);
    }

    $('#nacResult').on('change', '.nac-adopt', function () {
        const i = +$(this).closest('tr').attr('data-i');
        nacAdopt[i] = this.checked;
        $(this).closest('tr').toggleClass('nac-row-off', !this.checked);
        $(this).closest('.nac-adopt-wrap').find('.nac-adopt-txt').text(this.checked ? navTr('nac.adopt', '已采纳') : navTr('nac.ignore', '已忽略'));
        paintApply();
    });
    $('#nacResult').on('click', '[data-adopt]', function () {
        const on = $(this).attr('data-adopt') === 'all';
        nacAdopt = nacAdopt.map(() => on);
        paintAdopt();
    });

    function applyAdopted() {
        const rows = [];
        $('#nacResult tbody tr').each(function () {
            const i = +$(this).attr('data-i');
            if (!nacAdopt[i]) return;
            const cat = String($(this).find('.nac-cat').val() || '').trim();
            if (!cat) return;                       // 空大类跳过:不接受"丢进未分类"
            rows.push({id: nacRows[i].id, category: cat,
                       subcat: String($(this).find('.nac-sub').val() || '').trim(),
                       tags: splitTags($(this).find('.nac-tags').val())});
        });
        if (!rows.length) { toast(navTr('nac.none-selected', '没有勾选任何变更')); return; }
        const $btn = $('#nacApply').prop('disabled', true).text(navTr('nac.applying', '正在应用…'));
        post(NAC_URLS.apply, {rows: rows}, 30000).then(d => {
            if (d.status !== 'ok') {
                $btn.prop('disabled', false).text(navTr('care.retry', '重试'));
                say(d.message || navTr('nac.apply-failed', '应用失败'), 'danger');
                return;
            }
            toast(navTr('nac.updated-n', '已更新 {n} 个站点,正在刷新…', {n: d.updated}));
            setTimeout(() => location.reload(), 900);
        }).catch(() => {
            $btn.prop('disabled', false).text(navTr('care.retry', '重试'));
            say(navTr('nac.request-failed', '请求失败,请重试'), 'danger');
        });
    }

    // ==== 接口模式:分批送模型,只把"有变化"的留下 ====
    window.nacRun = function () {
        const $btn = $('#nacGo').prop('disabled', true);
        $('#nacResult').empty();
        say(navTr('nac.fetching', '正在取站点…'));
        fetchItems().then(function () {
            if (!nacItems.length) { say(navTr('nac.no-sites', '没有符合条件的站点')); $btn.prop('disabled', false); return; }
            const chunks = [];
            for (let i = 0; i < nacItems.length; i += NAC_BATCH) chunks.push(nacItems.slice(i, i + NAC_BATCH));
            const acc = [];
            let done = 0;
            const step = function (k) {
                if (k >= chunks.length) {
                    $btn.prop('disabled', false);
                    applyRows(acc, done);
                    return;
                }
                say(navTr('nac.classifying', 'AI 正在分类:{done}/{total} (第 {batch}/{chunks} 批)…',
                    {done: done, total: nacItems.length, batch: k + 1, chunks: chunks.length}));
                post(NAC_URLS.batch, {items: chunks[k]}, 50000).then(function (d) {
                    if (d.status !== 'ok') {
                        $btn.prop('disabled', false);
                        const note = navTr('nac.batch-failed', '第 {batch}/{chunks} 批失败:',
                            {batch: k + 1, chunks: chunks.length})
                            + (d.message || navTr('nac.unknown-error', '未知错误'));
                        if (d.code === 'ai_not_configured') {
                            // 没配接口不是错误路径:直接把手动模式摊开
                            $('#nacManual').removeClass('d-none');
                            $('#nacStatus').empty().append(
                                $('<span class="text-danger"></span>').text(d.message));
                            say(navTr('nac.ai-not-configured', '未配置 AI 接口 —— 用下面的提示词模式,一样能跑。'));
                        } else if (acc.length) {
                            // 已经跑出来的几批照样摆出来,标注哪一批断的
                            applyRows(acc, acc.length, note + navTr('nac.batch-kept', ';前面的 {n} 条建议已保留', {n: acc.length}));
                        } else {
                            say(d.message || navTr('nac.classify-failed', '分类失败'), 'danger');
                        }
                        return;
                    }
                    (d.rows || []).forEach(r => acc.push(r));
                    done += (d.requested || 0);
                    step(k + 1);
                }).catch(function () {
                    $btn.prop('disabled', false);
                    const note = navTr('nac.batch-request-failed', '第 {batch}/{chunks} 批请求失败(网络/超时)',
                        {batch: k + 1, chunks: chunks.length});
                    if (acc.length) {
                        applyRows(acc, acc.length, note + navTr('nac.batch-kept', ';前面的 {n} 条建议已保留', {n: acc.length}));
                    } else {
                        say(navTr('nac.request-failed', '请求失败,请重试'), 'danger');
                    }
                });
            };
            step(0);
        }).catch(function (e) {
            $btn.prop('disabled', false);
            say(e.message || navTr('nac.fetch-failed', '取站点失败'), 'danger');
        });
    };

    // ==== 无 API 手动模式:提示词复制出去跑,回复粘回来解析 ====
    window.nacPrompt = function () {
        const $btn = $('#nacPromptGo').prop('disabled', true);
        $('#nacStatus').empty().append($('<span class="text-muted"></span>').text(navTr('nac.generating-prompt', '正在生成提示词…')));
        (nacItems.length ? Promise.resolve() : fetchItems())
            .then(function () {
                if (!nacItems.length) throw new Error(navTr('nac.no-sites', '没有符合条件的站点'));
                return post(NAC_URLS.prompt, {items: nacItems}, 30000);
            })
            .then(function (d) {
                $btn.prop('disabled', false);
                if (d.status !== 'ok') throw new Error(d.message || navTr('nac.gen-failed', '生成失败'));
                $('#nacPrompt').val(d.prompt);
                const copy = window.navCopyText ? window.navCopyText(d.prompt) : Promise.reject();
                copy.then(() => {
                    $('#nacStatus').empty().append($('<span class="text-success"></span>')
                        .text(navTr('nac.prompt-copied', '✓ 提示词已复制(共 {n} 个站点)——去任意 AI 粘贴发送,再把回复整段粘回来。', {n: d.count})));
                }).catch(() => {
                    $('#nacStatus').empty().append($('<span class="text-warning"></span>')
                        .text(navTr('nac.prompt-copy-failed', '已生成,但自动复制失败:请手动全选复制上方提示词。')));
                });
            })
            .catch(function (e) {
                $btn.prop('disabled', false);
                $('#nacStatus').empty().append($('<span class="text-danger"></span>').text(e.message || navTr('nac.gen-failed', '生成失败')));
            });
    };

    window.nacParse = function () {
        const text = $('#nacPaste').val();
        if (!text || !text.trim()) {
            $('#nacStatus').empty().append($('<span class="text-danger"></span>').text(navTr('fai.paste-first', '请先粘贴 AI 的回复')));
            return;
        }
        const $btn = $('#nacParseGo').prop('disabled', true);
        (nacItems.length ? Promise.resolve() : fetchItems())
            .then(function () {
                if (!nacItems.length) throw new Error(navTr('nac.no-sites', '没有符合条件的站点'));
                return post(NAC_URLS.parse, {text: text, items: nacItems}, 30000);
            })
            .then(function (d) {
                $btn.prop('disabled', false);
                if (d.status !== 'ok') throw new Error(d.message || navTr('nac.parse-failed', '解析失败'));
                $('#nacStatus').empty().append($('<span class="text-success"></span>')
                    .text(navTr('nac.parse-result', '✓ 解析到 {n} 条结果,下面只列需要调整的。', {n: (d.rows || []).length})));
                applyRows(d.rows || [], nacItems.length);
            })
            .catch(function (e) {
                $btn.prop('disabled', false);
                $('#nacStatus').empty().append($('<span class="text-danger"></span>').text(e.message || navTr('nac.parse-failed', '解析失败')));
            });
    };
});
