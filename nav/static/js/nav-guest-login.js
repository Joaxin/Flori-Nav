/* 访客态主人登录：POST 令牌写 cookie 后刷新。接口地址读 #navGuestUrls。 */
/* 访客态「主人登录」:同一个地址,POST 令牌写 cookie 后刷新即变完整自用版。
   CSRF 走 Django 的标准 cookie→header 流程;失败只提示,不改页面。 */
(function () {
    // 2026-11-25:顶栏按钮已移除,不再引用 navGuestLoginBtn(留死变量只会让人以为还有按钮)
    function setBusy(v) {}
    var NAV_GUEST_URLS = {};
    try { NAV_GUEST_URLS = JSON.parse((document.getElementById('navGuestUrls') || {}).textContent || '{}') || {}; } catch (e) {}
    function csrfToken() {
        var m = document.cookie.match(/(?:^|;\s*)csrftoken=([^;]+)/);
        return m ? decodeURIComponent(m[1]) : '';
    }
    function openLogin() {
        if (!window.navPrompt) return;
        window.navPrompt({
            title: '主人登录',
            placeholder: '粘贴访问令牌；快捷键 Ctrl/Cmd+Shift+L',
            confirmLabel: '登录'
        }).then(function (token) {
            if (!token) return;
            setBusy(true);
            window.navFetchTimeout(NAV_GUEST_URLS.login, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-CSRFToken': csrfToken() },
                body: JSON.stringify({ token: token })
            }, 20000).then(function (r) {
                return r.json().catch(function () { return {}; }).then(function (d) {
                    if (r.ok && d && d.status === 'ok') {
                        location.reload();
                        return;
                    }
                    throw new Error((d && d.message) || ('登录失败（' + r.status + '）'));
                });
            }).catch(function (err) {
                setBusy(false);
                if (window.navToast) window.navToast(err && err.message === 'timeout' ? '登录请求超时，请检查网络后重试' : (err && err.message ? err.message : '登录请求失败'));
            });
        });
        // 2026-11-25:顶栏按钮已删,「也可用快捷键…」这句提示一并去掉;
        // 快捷键说明留在输入框 placeholder 里,不再额外插一行。
    }
    // 2026-11-25:按钮已删,不再挂点击监听;唯一入口是下方快捷键
    // 快捷键:Ctrl/Cmd+Shift+L 唤起主人登录(顶栏按钮为唯一常驻入口;菜单项已按拍板删除)。
    document.addEventListener('keydown', function (e) {
        if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === 'l' || e.key === 'L')) {
            e.preventDefault();
            openLogin();
        }
    });
})();
