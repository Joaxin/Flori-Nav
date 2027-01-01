/* nav-webdav.js — 游客端 WebDAV 前端直连备份。只读游客页；配置存本机 localStorage(navGuestWebdavV1)，不经服务器。
   备份/恢复复用 navBackup 同一格式；需服务端允许 PROPFIND/PUT/GET 与 Authorization/Depth/Content-Type 的 CORS 预检。 */
(function () {
    'use strict';

    var KEY = 'navGuestWebdavV1';
    var modal = null;
    var $ = function (id) { return document.getElementById(id); };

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
    function toast(msg) {
        if (window.navToast) window.navToast(msg);
        else if (window.showToast) window.showToast(msg);
    }
    function readCfg() {
        try {
            var raw = window.navStorageGet(KEY);
            var obj = raw ? JSON.parse(raw) : null;
            return obj && typeof obj === 'object' ? obj : {};
        } catch (e) { return {}; }
    }
    function saveCfg(cfg) {
        try { localStorage.setItem(KEY, JSON.stringify(cfg)); return true; }
        catch (e) { toast(T('card.local-storage-is-full-', null, '本机存储空间不足，WebDAV 配置未保存')); return false; }
    }
    function formCfg() {
        return {
            url: String(($('navDavUrl') || {}).value || '').trim(),
            user: String(($('navDavUser') || {}).value || '').trim(),
            pass: String(($('navDavPass') || {}).value || '')
        };
    }
    function baseOf(url) {
        return String(url || '').replace(/\/+$/, '') + '/';
    }
    function fileUrl(name) {
        return baseOf(formCfg().url) + encodeURIComponent(name);
    }
    function b64utf8(text) {
        var bytes;
        try { bytes = new TextEncoder().encode(text); }
        catch (e) {
            bytes = [];
            for (var i = 0; i < text.length; i++) bytes.push(text.charCodeAt(i));
        }
        var bin = '';
        for (var j = 0; j < bytes.length; j++) bin += String.fromCharCode(bytes[j]);
        return btoa(bin);
    }
    function headers(extra) {
        var cfg = formCfg();
        var out = Object.assign({'Accept': 'application/json, application/xml, text/xml, */*'}, extra || {});
        if (cfg.user || cfg.pass) out.Authorization = 'Basic ' + b64utf8(cfg.user + ':' + cfg.pass);
        return out;
    }
    function status(msg, kind) {
        var el = $('navDavStatus');
        if (!el) return;
        el.textContent = String(msg || '');
        el.className = 'small mt-2 ' + (kind === 'ok' ? 'text-success' : kind === 'err' ? 'text-danger' : 'text-muted');
    }
    function busy(btn, on) {
        if (!btn) return;
        btn.disabled = !!on;
    }
    function httpError(r) {
        if (r.status === 401) return T('card.authentication-failed-', null, '认证失败：检查用户名 / 密码');
        if (r.status === 403) return T('card.permission-denied-chec', null, '没有权限：检查账号对目录的读写权限');
        if (r.status === 404) return T('card.folder-not-found-creat', null, '目录不存在：先在 WebDAV 里建好这个目录');
        if (r.status === 405) return T('card.the-server-does-not-al', null, '服务器不允许该方法（PROPFIND / PUT）');
        return T('wbd.http-status', { status: r.status }, '服务器返回 HTTP {status}');
    }
    // 带超时的 fetch:服务器/网络假死时到点 abort,不让按钮永久禁用、状态停在「正在…」(2026-12-26)
    function fetchTimeout(url, opts, ms) {
        opts = Object.assign({}, opts || {});
        var ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
        var timer = 0, timedOut = false;
        if (ctrl) {
            opts.signal = ctrl.signal;
            timer = setTimeout(function () { timedOut = true; try { ctrl.abort(); } catch (e) {} }, ms || 20000);
        }
        function done() { if (timer) { clearTimeout(timer); timer = 0; } }
        return fetch(url, opts).then(function (r) { done(); return r; }, function (err) {
            done();
            if (timedOut) throw new Error(T('wbd.timeout', null, '请求超时：检查网络或 WebDAV 地址'));
            throw err;
        });
    }
    function netError(err) {
        var text = String((err && err.message) || err || '');
        if (/Failed to fetch|NetworkError|Load failed/i.test(text)) {
            return T('card.cannot-connect-check-t', null, '连不上：可能是地址 / 证书 / CORS。浏览器直连要求 WebDAV 允许跨域（含 PROPFIND、PUT、Authorization）');
        }
        return text || T('card.request-failed', null, '请求失败');
    }
    function propfind(url, depth) {
        var body = '<?xml version="1.0" encoding="utf-8"?>'
            + '<d:propfind xmlns:d="DAV:"><d:prop>'
            + '<d:displayname/><d:getcontentlength/><d:getlastmodified/><d:resourcetype/>'
            + '</d:prop></d:propfind>';
        return fetchTimeout(url, {
            method: 'PROPFIND',
            mode: 'cors',
            credentials: 'omit',
            cache: 'no-store',
            headers: headers({'Depth': String(depth || 0), 'Content-Type': 'application/xml; charset=utf-8'}),
            body: body
        }, 20000);
    }
    function saveFromForm() {
        var cfg = formCfg();
        if (!cfg.url) { status(T('card.enter-the-webdav-folde', null, '先填 WebDAV 目录 URL'), 'err'); return null; }
        if (!/^https?:\/\//i.test(cfg.url)) { status(T('card.the-url-must-start-wit', null, '地址要以 http:// 或 https:// 开头'), 'err'); return null; }
        saveCfg(cfg);
        return cfg;
    }

    function testConnection() {
        var cfg = saveFromForm();
        if (!cfg) return;
        var btn = $('navDavTest');
        busy(btn, true);
        status(T('card.connecting', null, '正在连接…'));
        propfind(baseOf(cfg.url), 0).then(function (r) {
            if (r.ok || r.status === 207) {
                status(T('card.connected-the-folder-i', null, '连接成功，目录可读'), 'ok');
            } else {
                status(httpError(r), 'err');
            }
        }).catch(function (err) { status(netError(err), 'err'); })
          .then(function () { busy(btn, false); });
    }

    function stamp() {
        var d = new Date();
        function p(n) { return n < 10 ? '0' + n : String(n); }
        return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate())
            + '_' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
    }

    function backupNow() {
        var cfg = saveFromForm();
        if (!cfg) return;
        if (!window.navBackup || !window.navBackup.collect) { status(T('card.backup-module-is-not-l', null, '备份模块未加载'), 'err'); return; }
        var btn = $('navDavBackup');
        busy(btn, true);
        status(T('card.packing-local-data', null, '正在打包本机数据…'));
        window.navBackup.collect().then(function (pack) {
            var name = 'nav_backup_' + stamp() + '.json';
            var text = JSON.stringify(pack);
            var n = Object.keys(pack.entries || {}).length;
            status(T('wbd.uploading-n', { n: n }, '正在上传 {n} 项…'));
            return fetchTimeout(fileUrl(name), {
                method: 'PUT',
                mode: 'cors',
                credentials: 'omit',
                cache: 'no-store',
                headers: headers({'Content-Type': 'application/json'}),
                body: text
            }, 60000).then(function (r) {
                if (r.ok || r.status === 201 || r.status === 204) {
                    status(T('wbd.backup-to', { name: name }, '已备份到 WebDAV：{name}'), 'ok');
                    toast(T('card.webdav-backup-complete', null, 'WebDAV 备份完成'));
                } else {
                    status(httpError(r), 'err');
                }
            });
        }).catch(function (err) { status(netError(err), 'err'); })
          .then(function () { busy(btn, false); });
    }

    function parseList(xmlText) {
        var doc = new DOMParser().parseFromString(xmlText, 'application/xml');
        if (!doc || doc.getElementsByTagName('parsererror').length) throw new Error(T('card.the-server-did-not-ret', null, '服务器返回的不是合法 WebDAV XML'));
        var res = Array.prototype.slice.call(doc.getElementsByTagName('*')).filter(function (el) {
            return el.localName === 'response';
        });
        var out = [];
        res.forEach(function (resp) {
            var href = '', size = 0, modified = '';
            Array.prototype.slice.call(resp.getElementsByTagName('*')).forEach(function (el) {
                if (el.localName === 'href' && !href) href = String(el.textContent || '').trim();
                else if (el.localName === 'getcontentlength' && !size) size = Number(el.textContent || 0) || 0;
                else if (el.localName === 'getlastmodified' && !modified) modified = String(el.textContent || '').trim();
            });
            if (!href) return;
            var decoded = href;
            try { decoded = decodeURIComponent(href.split('?')[0]); } catch (e) {}
            var name = decoded.replace(/\/+$/, '').split('/').pop() || '';
            if (!name || !/\.json$/i.test(name)) return;
            if (!/^nav_backup/i.test(name)) return;
            var abs = href;
            try { abs = new URL(href, baseOf(formCfg().url)).href; } catch (e2) {}
            out.push({name: name, url: abs, size: size, modified: modified});
        });
        out.sort(function (a, b) {
            return String(b.name).localeCompare(String(a.name), 'zh-Hans-CN', {numeric: true});
        });
        return out;
    }

    function loadList(announce) {
        var cfg = saveFromForm();
        if (!cfg) return Promise.resolve([]);
        var btn = $('navDavList');
        busy(btn, true);
        status(T('card.reading-backup-list', null, '正在读取备份列表…'));
        return propfind(baseOf(cfg.url), 1).then(function (r) {
            if (!(r.ok || r.status === 207)) throw new Error(httpError(r));
            return r.text();
        }).then(function (text) {
            var rows = parseList(text);
            var sel = $('navDavFiles');
            if (!sel) return rows;
            sel.innerHTML = '';
            if (!rows.length) {
                var empty = document.createElement('option');
                empty.value = '';
                empty.textContent = T('card.no-nav-backup-json-in-', null, '目录里没有 nav_backup*.json');
                sel.appendChild(empty);
                if (announce) status(T('card.no-backup-files-in-thi', null, '目录里没有备份文件'), 'err');
            } else {
                rows.forEach(function (row) {
                    var opt = document.createElement('option');
                    opt.value = row.url;
                    opt.textContent = row.name + (row.size ? ' · ' + Math.round(row.size / 1024) + ' KB' : '');
                    sel.appendChild(opt);
                });
                if (announce) status(T('wbd.found-n', { n: rows.length }, '找到 {n} 个备份，选择后点「恢复所选」'), 'ok');
            }
            $('navDavRestore').disabled = !rows.length;
            return rows;
        }).catch(function (err) {
            status(netError(err), 'err');
            return [];
        }).then(function (rows) { busy(btn, false); return rows; });
    }

    function restoreSelected() {
        var sel = $('navDavFiles');
        var url = sel ? String(sel.value || '') : '';
        if (!url) { status(T('card.list-backups-and-selec', null, '先读取列表并选择一个备份'), 'err'); return; }
        var cfg = formCfg();
        if (!cfg.url) { status(T('card.enter-the-webdav-folde', null, '先填 WebDAV 目录 URL'), 'err'); return; }
        var btn = $('navDavRestore');
        busy(btn, true);
        status(T('card.downloading-backup', null, '正在下载备份…'));
        fetchTimeout(url, {
            method: 'GET', mode: 'cors', credentials: 'omit', cache: 'no-store',
            headers: headers({'Accept': 'application/json'})
        }, 60000).then(function (r) {
            if (!r.ok) throw new Error(httpError(r));
            return r.text();
        }).then(function (text) {
            var pack = window.navBackup && window.navBackup.parse ? window.navBackup.parse(text) : null;
            if (!pack) { status(T('card.not-a-recognized-full-', null, '不是可识别的整包备份'), 'err'); return; }
            status(T('card.backup-downloaded-wait', null, '备份已下载，等待确认覆盖…'), 'ok');
            if (window.navBackup && window.navBackup.restoreObject) {
                window.navBackup.restoreObject(pack, {source: (sel.options[sel.selectedIndex] || {}).text || 'WebDAV'});
            }
        }).catch(function (err) { status(netError(err), 'err'); })
          .then(function () { busy(btn, false); });
    }

    function forget() {
        try { localStorage.removeItem(KEY); } catch (e) {}
        ['navDavUrl', 'navDavUser', 'navDavPass'].forEach(function (id) {
            var el = $(id); if (el) el.value = '';
        });
        var sel = $('navDavFiles'); if (sel) sel.innerHTML = '';
        var rb = $('navDavRestore'); if (rb) rb.disabled = true;
        status(T('card.webdav-config-cleared-', null, '已清除这台浏览器里的 WebDAV 配置'), 'ok');
    }

    function openModal() {
        if (!modal) {
            var el = $('navWebdavModal');
            if (!el || !window.bootstrap) { toast(T('card.webdav-dialog-is-not-l', null, 'WebDAV 弹窗未加载')); return; }
            modal = window.bootstrap.Modal.getOrCreateInstance(el);
        }
        var cfg = readCfg();
        if ($('navDavUrl')) $('navDavUrl').value = cfg.url || '';
        if ($('navDavUser')) $('navDavUser').value = cfg.user || '';
        if ($('navDavPass')) $('navDavPass').value = cfg.pass || '';
        status(T('card.credentials-stay-in-th-2', null, '凭据只存在这台浏览器，不随整包备份导出'), '');
        modal.show();
        setTimeout(function () { if ($('navDavUrl')) $('navDavUrl').focus(); }, 300);
    }

    document.addEventListener('click', function (e) {
        if (!e.target || !e.target.closest) return;
        if (e.target.closest('[data-nav-webdav]')) { e.preventDefault(); openModal(); }
    });
    document.addEventListener('DOMContentLoaded', function () {
        var t = $('navDavTest'), b = $('navDavBackup'), l = $('navDavList'), r = $('navDavRestore'), f = $('navDavForget');
        if (t) t.addEventListener('click', testConnection);
        if (b) b.addEventListener('click', backupNow);
        if (l) l.addEventListener('click', function () { loadList(true); });
        if (r) r.addEventListener('click', restoreSelected);
        if (f) f.addEventListener('click', forget);
        ['navDavUrl', 'navDavUser', 'navDavPass'].forEach(function (id) {
            var el = $(id);
            if (el) el.addEventListener('change', function () { saveCfg(formCfg()); });
        });
    });

    window.navWebdav = {open: openModal, test: testConnection, backup: backupNow,
                        list: loadList, restore: restoreSelected, forget: forget};
})();
