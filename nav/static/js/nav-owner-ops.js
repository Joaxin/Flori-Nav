/* 主人后台维护：游客页公开范围 / 访客准入保存。接口地址读 #navOwnerUrls。 */
(function () {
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

    var NAV_OWNER_URLS = {};
    try { NAV_OWNER_URLS = JSON.parse((document.getElementById('navOwnerUrls') || {}).textContent || '{}') || {}; } catch (e) {}

    // 主人后台：切换游客页公开范围，保存后立即重建 nav-public.json。
    (function () {
        var sel = document.getElementById('navGuestScope');
        var btn = document.getElementById('navGuestScopeSave');
        var msg = document.getElementById('navGuestScopeMsg');
        if (!sel || !btn) return;
        function csrf() {
            var m = document.cookie.match(/(?:^|;\s*)csrftoken=([^;]+)/);
            return m ? decodeURIComponent(m[1]) : '';
        }
        function say(text, bad) {
            if (!msg) return;
            msg.textContent = text || '';
            msg.className = 'form-text small' + (bad ? ' text-danger' : ' text-success');
        }
        btn.addEventListener('click', function () {
            btn.disabled = true;
            say(navTr('tidy.saving', '保存中…'));
            window.navFetchTimeout(NAV_OWNER_URLS.guestScope, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-CSRFToken': csrf() },
                body: JSON.stringify({ scope: sel.value })
            }, 20000).then(function (r) {
                return r.json().catch(function () { return {}; }).then(function (d) {
                    if (!r.ok || !d || d.status !== 'ok') {
                        throw new Error((d && d.message) || navTr('own.save-failed-status', '保存失败（{status}）', { status: r.status }));
                    }
                    return d;
                });
            }).then(function (d) {
                btn.disabled = false;
                var scope = d.scope === 'builtin'
                    ? navTr('settings.built-in-sites-only', '仅内置站点')
                    : navTr('own.scope-public', '公开全部站点');
                say(navTr('own.scope-effective', '已生效：{scope}（{sites} 个站点 / {cats} 个分类）',
                    { scope: scope, sites: d.sites, cats: d.categories }));
                if (window.navToast) window.navToast(navTr('own.scope-toast', '游客页范围已更新'));
            }).catch(function (err) {
                btn.disabled = false;
                say(err && err.message === 'timeout' ? navTr('own.save-timeout', '保存失败：请求超时，请检查网络后重试')
                    : (err && err.message ? err.message : navTr('nail.save-failed', '保存失败')), true);
            });
        });
    })();

    // 2026-11-25 访客准入(答题):保存即重写公开快照,访客下次刷新就生效
    (function () {
        var save = document.getElementById('navQuizSave');
        if (!save) return;
        var enabled = document.getElementById('navQuizEnabled');
        var question = document.getElementById('navQuizQuestion');
        var answers = document.getElementById('navQuizAnswers');
        var hint = document.getElementById('navQuizHint');
        var msg = document.getElementById('navQuizMsg');
        function csrf() {
            var m = document.cookie.match(/(?:^|;\s*)csrftoken=([^;]+)/);
            return m ? decodeURIComponent(m[1]) : '';
        }
        function say(text, bad) {
            if (!msg) return;
            msg.textContent = text || '';
            msg.className = 'form-text small' + (bad ? ' text-danger' : ' text-success');
        }
        save.addEventListener('click', function () {
            save.disabled = true;
            say(navTr('tidy.saving', '保存中…'));
            window.navFetchTimeout(NAV_OWNER_URLS.quizConfig, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-CSRFToken': csrf() },
                body: JSON.stringify({
                    enabled: enabled.checked,
                    question: question.value,
                    answers: answers.value,
                    hint: hint.value
                })
            }, 20000).then(function (r) {
                return r.json().catch(function () { return {}; }).then(function (d) {
                    if (!r.ok || !d || d.status !== 'ok') {
                        throw new Error((d && d.message) || navTr('own.save-failed-status', '保存失败（{status}）', { status: r.status }));
                    }
                    return d;
                });
            }).then(function (d) {
                save.disabled = false;
                if (d.enabled) say(navTr('own.quiz-on', '已生效：访客要先答对题目才能进站'));
                else if (enabled.checked) say(navTr('own.quiz-incomplete', '已保存，但题目或答案没填全，准入还没生效'), true);
                else say(navTr('own.quiz-off', '已关闭：访客可以直接浏览'));
                if (window.navToast) window.navToast(d.enabled ? navTr('own.quiz-on-toast', '访客准入已开启') : navTr('own.quiz-off-toast', '访客准入已关闭'));
            }).catch(function (err) {
                save.disabled = false;
                say(err && err.message === 'timeout' ? navTr('own.save-timeout', '保存失败：请求超时，请检查网络后重试')
                    : (err && err.message ? err.message : navTr('nail.save-failed', '保存失败')), true);
            });
        });
    })();
})();
