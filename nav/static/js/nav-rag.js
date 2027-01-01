/* nav-rag.js — 私有书签库问答（2026-12-31）
   默认只发送站名/网址/分类/标签/简介；私用备注只有每次提问勾选「允许本次发送备注」才会带上。 */
(function () {
    'use strict';

    var urls = {};
    try { urls = JSON.parse(document.getElementById('navRagUrls').textContent || '{}'); } catch (e) {}
    var busy = false;

    function $(id) { return document.getElementById(id); }
    function esc(s) {
        return String(s == null ? '' : s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }
    function csrf() {
        var m = document.cookie.split('; ').find(function (r) { return r.indexOf('csrftoken=') === 0; });
        return m ? m.split('=')[1] : '';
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
    function setStatus(text, isErr) {
        var el = $('navRagStatus');
        if (!el) return;
        el.textContent = text || '';
        el.classList.toggle('text-danger', !!isErr);
    }
    function openModal() {
        var modal = $('navRagModal');
        if (!modal || !window.bootstrap) return;
        window.bootstrap.Modal.getOrCreateInstance(modal).show();
        setTimeout(function () { var q = $('navRagQuery'); if (q) q.focus(); }, 250);
    }
    function renderAnswer(data) {
        var answerEl = $('navRagAnswer');
        var sourcesEl = $('navRagSources');
        if (answerEl) answerEl.textContent = data.answer || '';
        var sources = data.sources || [];
        if (!sourcesEl) return;
        if (!sources.length) { sourcesEl.innerHTML = ''; return; }
        sourcesEl.innerHTML = '<div class="small text-muted mb-1"><i class="fas fa-bookmark me-1"></i>' + T('rag.sources_title', null, '依据的书签') + '</div>'
            + '<div class="nav-rag-sources">' + sources.map(function (s) {
                var meta = [s.category, s.subcat].filter(Boolean).join(' / ');
                if (s.reason) meta += (meta ? ' · ' : '') + s.reason;
                var href = /^https?:\/\//i.test(s.url || '') ? s.url : '#';
                return '<a class="nav-rag-source" href="' + esc(href) + '" target="_blank" rel="noopener noreferrer">'
                    + '<b>[' + esc(s.index) + '] ' + esc(s.name || s.url) + '</b>'
                    + (meta ? '<small>' + esc(meta) + '</small>' : '') + '</a>';
            }).join('') + '</div>';
    }
    function ask() {
        if (busy) return;
        var qEl = $('navRagQuery');
        var query = String(qEl && qEl.value || '').trim();
        if (!query) { setStatus(T('rag.ask_empty', null, '先输入一个问题，例如：之前收藏了哪些抠图工具？'), true); if (qEl) qEl.focus(); return; }
        if (!urls.ask) { setStatus(T('rag.no_endpoint', null, '问答接口地址缺失'), true); return; }
        var noteEl = $('navRagNotes');
        var includeNotes = !!(noteEl && noteEl.checked);
        var btn = $('navRagAsk');
        busy = true;
        if (btn) btn.disabled = true;
        setStatus(T('rag.loading', null, '正在翻你的书签库…'), false);
        var answerEl = $('navRagAnswer');
        if (answerEl) answerEl.textContent = '';
        var sourcesEl = $('navRagSources');
        if (sourcesEl) sourcesEl.innerHTML = '';
        fetch(urls.ask, {
            method: 'POST', credentials: 'same-origin',
            headers: {'Content-Type': 'application/json', 'X-CSRFToken': csrf()},
            body: JSON.stringify({query: query, include_notes: includeNotes})
        }).then(function (r) {
            return r.json().then(function (d) { return {ok: r.ok, data: d}; },
                function () { return {ok: false, data: {message: T('rag.http_error', { status: r.status }, '服务器返回异常（HTTP {status}）')}}; });
        }).then(function (res) {
            busy = false;
            if (btn) btn.disabled = false;
            var d = res.data || {};
            if (!res.ok || d.status !== 'ok') {
                setStatus(d.message || T('rag.failed', null, '问答失败，请稍后再试'), true);
                return;
            }
            renderAnswer(d);
            var parts = [];
            if (d.sources && d.sources.length) parts.push(T('rag.answered_n', { n: d.sources.length }, '已依据 {n} 条书签回答'));
            parts.push(d.include_notes ? T('rag.notes_on', null, '本次已授权附带私用备注') : T('rag.notes_off', null, '备注未发送给 AI'));
            if (d.model) parts.push(T('rag.model', { model: d.model }, '模型 {model}'));
            setStatus(parts.join(' · '), false);
        }).catch(function (err) {
            busy = false;
            if (btn) btn.disabled = false;
            setStatus(T('rag.failed_detail', { message: err && err.message ? err.message : T('rag.network_error', null, '网络异常') }, '问答失败：{message}'), true);
        });
    }

    function bind() {
        var modal = $('navRagModal');
        if (!modal) return;
        var btn = $('navRagAsk');
        if (btn) btn.addEventListener('click', ask);
        var q = $('navRagQuery');
        if (q) q.addEventListener('keydown', function (e) {
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); ask(); }
        });
        modal.addEventListener('shown.bs.modal', function () {
            var qq = $('navRagQuery'); if (qq) qq.focus();
        });
    }

    window.navRagOpen = openModal;
    window.navRagAsk = ask;
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind, { once: true });
    else bind();
    if (window.__navRagPending) { window.__navRagPending = false; openModal(); }
})();
