/* nav-insights.js — 目录架构体检师 + 寻花周报（2026-12-31）
   纯本地统计接口：GET api/nav/insights/audit/ 与 api/nav/insights/weekly/；
   不调用 AI、不上传数据。弹窗由 #navInsightsModal 承载，入口在站点工具菜单与 Ctrl+K。 */
(function () {
    'use strict';

    var urls = {};
    try { urls = JSON.parse(document.getElementById('navInsightsUrls').textContent || '{}'); } catch (e) {}
    var state = { audit: null, weekly: null, tab: 'audit', days: 7, loading: false, error: '' };

    function esc(s) {
        return String(s == null ? '' : s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }
    function i18nApply(tpl, vars) {
        if (!vars || tpl == null) return tpl;
        return String(tpl).replace(/\{(\w+)\}/g, function (_, n) {
            return Object.prototype.hasOwnProperty.call(vars, n) ? vars[n] : _;
        });
    }
    function T(key, vars, zh) {
        try {
            if (window.NavI18n) {
                var K = window.NavI18n.keyToZh;
                if (K && Object.prototype.hasOwnProperty.call(K, key)) {
                    if (window.NavI18n.getLang && window.NavI18n.getLang() === 'en') return window.NavI18n.tKw(key, vars);
                    return i18nApply(K[key], vars);
                }
            }
        } catch (e) { /* 取不到词典就中文回退 */ }
        return i18nApply(zh, vars);
    }

    function modalEl() { return document.getElementById('navInsightsModal'); }
    function showModal() {
        var el = modalEl();
        if (!el) return;
        if (window.bootstrap && bootstrap.Modal) bootstrap.Modal.getOrCreateInstance(el).show();
    }
    function fetchJson(url) {
        return fetch(url, { credentials: 'same-origin', headers: { 'Accept': 'application/json' } })
            .then(function (r) {
                if (!r.ok) throw new Error('HTTP ' + r.status);
                return r.json();
            })
            .then(function (data) {
                if (!data || data.status !== 'ok' || !data.report) throw new Error('bad payload');
                return data.report;
            });
    }

    function siteList(items, emptyText) {
        if (!items || !items.length) return '<div class="ni-empty-line">' + esc(emptyText || T('insights.empty', null, '暂无')) + '</div>';
        return '<div class="ni-sites">' + items.map(function (s) {
            var meta = esc([s.category, s.subcat].filter(Boolean).join(' / '));
            return '<a class="ni-site" href="' + esc(s.url) + '" target="_blank" rel="noopener noreferrer">'
                + '<i class="fas fa-globe" aria-hidden="true"></i>'
                + '<span class="ni-site__txt"><b>' + esc(s.name || s.url) + '</b>'
                + (meta ? '<small>' + meta + '</small>' : '') + '</span></a>';
        }).join('') + '</div>';
    }

    function sevLabel(sev) {
        return sev === 'high' ? T('insights.sev_high', null, '优先处理') : (sev === 'medium' ? T('insights.sev_medium', null, '建议整理') : T('insights.sev_low', null, '可选优化'));
    }
    function renderPairs(pairs) {
        if (!pairs || !pairs.length) return '';
        return '<div class="ni-pairs">' + pairs.map(function (p) {
            var a = esc(p.a) + '（' + (p.count_a || 0) + '）';
            var b = esc(p.b) + '（' + (p.count_b || 0) + '）';
            return '<span class="ni-pair"><b>' + a + '</b> ↔ <b>' + b + '</b>'
                + (p.category ? '<small>' + esc(p.category) + '</small>' : '')
                + (p.reason ? '<em>' + esc(p.reason) + '</em>' : '') + '</span>';
        }).join('') + '</div>';
    }
    function renderGroups(groups) {
        if (!groups || !groups.length) return '';
        return '<div class="ni-pairs">' + groups.map(function (g) {
            if (g.host) return '<span class="ni-pair"><b>' + esc(g.host) + '</b><small>' + T('insights.pair_count', { n: g.count || 0 }, '{n} 条：') + esc((g.names || []).join('、')) + '</small></span>';
            return '<span class="ni-pair"><b>' + esc(g.category || '') + '</b><small>' + esc(g.subcat || '') + '</small></span>';
        }).join('') + '</div>';
    }
    function renderIssue(it) {
        var sev = it.severity || 'low';
        var body = '';
        if (it.detail) body += '<p class="ni-issue__detail">' + esc(it.detail) + '</p>';
        if (it.pairs) body += renderPairs(it.pairs);
        if (it.groups) body += renderGroups(it.groups);
        if (it.names) body += renderGroups(it.names.map(function (n) { return {category: n}; }));
        if (it.items && it.items.length) body += siteList(it.items);
        return '<div class="ni-issue ni-sev-' + esc(sev) + '">'
            + '<div class="ni-issue__head"><span class="ni-badge">' + esc(sevLabel(sev)) + '</span>'
            + '<b>' + esc(it.title) + '</b></div>' + body + '</div>';
    }

    function renderAudit(report) {
        var sum = report.summary || {};
        var summaryEl = document.getElementById('niAuditSummary');
        var counts = T('insights.summary_counts', {
            total: '<b>' + (sum.total || 0) + '</b>',
            cats: '<b>' + (sum.categories || 0) + '</b>',
            subs: '<b>' + (sum.subcategories || 0) + '</b>',
            archived: (sum.archived || 0)
        }, '{total} 个站点 · {cats} 个大类 · {subs} 个子分类 · 休眠 {archived}');
        summaryEl.innerHTML = counts
            + (sum.issues ? ' · <span class="ni-warn">' + T('insights.issues_found', { n: sum.issues }, '发现 {n} 项待整理') + '</span>' : ' · <span class="ni-ok">' + T('insights.no_issues', null, '未发现架构问题') + '</span>');
        var html = '';
        if (!report.issues || !report.issues.length) {
            html += '<div class="ni-healthy"><i class="fas fa-circle-check" aria-hidden="true"></i>'
                + '<div><b>' + T('insights.healthy_title', null, '目录很健康') + '</b><p>' + T('insights.healthy_desc', null, '没有发现过胖大类、单站碎片、近义重复分类或死链。继续保持。') + '</p></div></div>';
        } else {
            html += report.issues.map(renderIssue).join('');
        }
        if (report.categories && report.categories.length) {
            html += '<div class="ni-cat-list"><h6><i class="fas fa-chart-simple me-1"></i>' + T('insights.category_dist', null, '分类分布') + '</h6>'
                + report.categories.slice(0, 10).map(function (c) {
                    var pct = Math.round((c.share || 0) * 100);
                    return '<div class="ni-cat-row"><span class="ni-cat-name">' + esc(c.name) + '</span>'
                        + '<span class="ni-cat-bar"><i style="width:' + Math.max(3, Math.min(100, pct)) + '%"></i></span>'
                        + '<span class="ni-cat-num">' + (c.count || 0) + ' · ' + pct + '%</span></div>';
                }).join('') + '</div>';
        }
        document.getElementById('niAuditBody').innerHTML = html;
    }

    function statCard(num, label, sub) {
        return '<div class="ni-stat"><b>' + esc(num) + '</b><span>' + esc(label) + '</span>'
            + (sub ? '<small>' + esc(sub) + '</small>' : '') + '</div>';
    }
    function renderWeekly(report) {
        var st = report.stats || {};
        var ai = report.ai || {};
        document.getElementById('niWeeklySummary').textContent = T('insights.weekly_range', { start: report.start || '', end: report.end || '', days: report.days }, '统计区间 {start} ～ {end}（近 {days} 天，仅未休眠站点）');
        var html = '<div class="ni-headline"><i class="fas fa-seedling" aria-hidden="true"></i><span>' + esc(report.headline || '') + '</span></div>';
        html += '<div class="ni-stats">'
            + statCard(st.added || 0, T('insights.weekly_added', null, '本周新增站点'))
            + statCard(st.clicked || 0, T('insights.weekly_clicked', null, '本周活跃点击'))
            + statCard(st.checked || 0, T('insights.weekly_checked', null, '本周测活'), T('insights.weekly_checked_sub', { n: st.checked_failed || 0, dead: st.dead_total || 0 }, '异常 {n} · 累计死链 {dead}'))
            + statCard(ai.total || 0, T('insights.weekly_ai', null, '本周 AI 调用'), ai.total ? T('insights.weekly_ai_sub', { pct: Math.round((ai.success_rate || 0) * 100), ms: ai.avg_elapsed_ms || 0 }, '成功率 {pct}% · 平均 {ms} ms') : '')
            + '</div>';
        html += '<div class="ni-week-grid">';
        html += '<section><h6><i class="fas fa-fire me-1"></i>' + T('insights.top_used', null, '常用 Top 5') + '</h6>' + siteList(report.top_used || [], T('insights.top_used_empty', null, '还没有点击记录')) + '</section>';
        html += '<section><h6><i class="fas fa-sparkles me-1"></i>' + T('insights.weekly_added', null, '本周新增站点') + '</h6>' + siteList(report.added || [], T('insights.weekly_added_empty', null, '本周还没有新增站点')) + '</section>';
        html += '<section><h6><i class="fas fa-triangle-exclamation me-1"></i>' + T('insights.failed_recent', { days: report.days }, '近 {days} 天打不开') + '</h6>' + siteList(report.failed_recent || [], T('insights.failed_recent_empty', null, '体检没有发现新的打不开站点')) + '</section>';
        html += '<section><h6><i class="fas fa-moon me-1"></i>' + T('insights.dormant', null, '沉睡站点') + '</h6>' + siteList(report.dormant || [], T('insights.dormant_empty', null, '没有沉睡站点')) + '</section>';
        html += '</div>';
        if (report.categories && report.categories.length) {
            html += '<div class="ni-cat-list"><h6><i class="fas fa-layer-group me-1"></i>' + T('insights.category_share', null, '分类占比') + '</h6>'
                + report.categories.map(function (c) {
                    var pct = Math.round((c.share || 0) * 100);
                    return '<div class="ni-cat-row"><span class="ni-cat-name">' + esc(c.name) + '</span>'
                        + '<span class="ni-cat-bar"><i style="width:' + Math.max(3, Math.min(100, pct)) + '%"></i></span>'
                        + '<span class="ni-cat-num">' + (c.count || 0) + ' · ' + pct + '%</span></div>';
                }).join('') + '</div>';
        }
        document.getElementById('niWeeklyBody').innerHTML = html;
    }

    function renderError(message) {
        var html = '<div class="ni-error"><i class="fas fa-circle-exclamation me-1"></i>' + esc(message)
            + ' <button type="button" class="btn btn-sm btn-outline-secondary ms-2" data-ni-refresh>' + T('care.retry', null, '重试') + '</button></div>';
        if (state.tab === 'audit') {
            document.getElementById('niAuditBody').innerHTML = html;
            document.getElementById('niAuditSummary').textContent = T('insights.read_failed', null, '读取失败');
        } else {
            document.getElementById('niWeeklyBody').innerHTML = html;
            document.getElementById('niWeeklySummary').textContent = T('insights.read_failed', null, '读取失败');
        }
    }

    function load(force) {
        var tab = state.tab;
        var cacheKey = tab === 'weekly' ? 'weekly' : 'audit';
        if (!force && state[cacheKey]) {
            if (tab === 'audit') renderAudit(state.audit); else renderWeekly(state.weekly);
            return;
        }
        state.loading = true;
        var url = tab === 'weekly'
            ? (urls.weekly || '') + '?days=' + encodeURIComponent(state.days)
            : (urls.audit || '');
        if (tab === 'audit') document.getElementById('niAuditBody').innerHTML = '<div class="ni-loading"><i class="fas fa-spinner fa-spin me-1"></i>' + T('insights.loading_audit', null, '正在体检目录…') + '</div>';
        else document.getElementById('niWeeklyBody').innerHTML = '<div class="ni-loading"><i class="fas fa-spinner fa-spin me-1"></i>' + T('insights.loading_weekly', null, '正在生成周报…') + '</div>';
        fetchJson(url).then(function (report) {
            state.loading = false;
            state[cacheKey] = report;
            if (state.tab === 'audit' && cacheKey === 'audit') renderAudit(report);
            if (state.tab === 'weekly' && cacheKey === 'weekly') renderWeekly(report);
        }).catch(function (err) {
            state.loading = false;
            if (state.tab === tab) renderError(T('insights.read_failed_detail', { message: err && err.message ? err.message : T('rag.network_error', null, '网络异常') }, '读取失败（{message}），请稍后重试。'));
        });
    }

    function switchTab(tab) {
        state.tab = tab === 'weekly' ? 'weekly' : 'audit';
        var modal = modalEl();
        if (!modal) return;
        modal.querySelectorAll('[data-ni-tab]').forEach(function (btn) {
            var on = btn.getAttribute('data-ni-tab') === state.tab;
            btn.classList.toggle('is-active', on);
            btn.setAttribute('aria-selected', on ? 'true' : 'false');
        });
        var auditPane = document.getElementById('niAuditPane');
        var weeklyPane = document.getElementById('niWeeklyPane');
        if (auditPane) auditPane.classList.toggle('d-none', state.tab !== 'audit');
        if (weeklyPane) weeklyPane.classList.toggle('d-none', state.tab !== 'weekly');
        load(false);
    }

    function refresh() {
        state.audit = null;
        state.weekly = null;
        load(true);
    }

    function bind() {
        var modal = modalEl();
        if (!modal) return;
        modal.addEventListener('click', function (e) {
            var tabBtn = e.target.closest('[data-ni-tab]');
            if (tabBtn) { switchTab(tabBtn.getAttribute('data-ni-tab')); return; }
            if (e.target.closest('[data-ni-refresh]') || e.target.closest('#niAuditRefresh')) refresh();
            var dayBtn = e.target.closest('[data-ni-days]');
            if (dayBtn) {
                state.days = Number(dayBtn.getAttribute('data-ni-days')) || 7;
                state.weekly = null;
                modal.querySelectorAll('[data-ni-days]').forEach(function (b) {
                    b.classList.toggle('is-active', b === dayBtn);
                });
                load(true);
            }
        });
        modal.addEventListener('shown.bs.modal', function () {
            if (!state.audit && state.tab === 'audit') load(false);
            else if (state.tab === 'audit') renderAudit(state.audit);
            else load(false);
        });
    }

    window.navInsightsOpen = function (tab) {
        showModal();
        switchTab(tab || state.tab || 'audit');
    };
    window.navInsightsRefresh = refresh;
    window.navInsightsState = state;

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind, { once: true });
    else bind();
    if (window.__navInsightsPending) {
        window.__navInsightsPending = false;
        window.navInsightsOpen();
    }
})();
