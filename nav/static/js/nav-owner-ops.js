/* 主人后台维护：游客页公开范围 / 访客准入保存。接口地址读 #navOwnerUrls。 */
(function () {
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
            say('保存中…');
            window.navFetchTimeout(NAV_OWNER_URLS.guestScope, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-CSRFToken': csrf() },
                body: JSON.stringify({ scope: sel.value })
            }, 20000).then(function (r) {
                return r.json().catch(function () { return {}; }).then(function (d) {
                    if (!r.ok || !d || d.status !== 'ok') {
                        throw new Error((d && d.message) || ('保存失败（' + r.status + '）'));
                    }
                    return d;
                });
            }).then(function (d) {
                btn.disabled = false;
                say('已生效：' + (d.scope === 'builtin' ? '仅内置站点' : '公开全部站点')
                    + '（' + d.sites + ' 个站点 / ' + d.categories + ' 个分类）');
                if (window.navToast) window.navToast('游客页范围已更新');
            }).catch(function (err) {
                btn.disabled = false;
                say(err && err.message === 'timeout' ? '保存失败：请求超时，请检查网络后重试' : (err && err.message ? err.message : '保存失败'), true);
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
            say('保存中…');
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
                        throw new Error((d && d.message) || ('保存失败（' + r.status + '）'));
                    }
                    return d;
                });
            }).then(function (d) {
                save.disabled = false;
                if (d.enabled) say('已生效：访客要先答对题目才能进站');
                else if (enabled.checked) say('已保存，但题目或答案没填全，准入还没生效', true);
                else say('已关闭：访客可以直接浏览');
                if (window.navToast) window.navToast(d.enabled ? '访客准入已开启' : '访客准入已关闭');
            }).catch(function (err) {
                save.disabled = false;
                say(err && err.message === 'timeout' ? '保存失败：请求超时，请检查网络后重试' : (err && err.message ? err.message : '保存失败'), true);
            });
        });
    })();
})();
