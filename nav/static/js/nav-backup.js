/* 整包备份 / 恢复：导出本机全部 nav* localStorage 键 + IndexedDB（pinsflora-nav / kv），不含服务端库。
   备份剔除 apiKey/key/token；恢复时入站缺 Key 保留本机 Key。恢复按备份里有的键逐项写回(同名覆盖,备份外的新键保留):先确认、逐项落盘、最后刷新，失败项汇总提示。
   格式：{format:'pinsflora-nav-local', version:1, created_at, mode, entries:{key:{type:'ls'|'idb', value}}}；旧导出 {sites:[...]} 交原导入管道。 */
(function () {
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

    var FORMAT = 'pinsflora-nav-local';
    var VERSION = 1;
    var BIG_KEYS = {'navCustomBg': 1};   // 大对象必须走 IDB,不能塞回 localStorage
    // WebDAV 配置带密码,不能进整包备份(游客端 WebDAV 备份也不该把凭据传到远端)
    var SKIP_KEYS = {'navGuestWebdavV1': 1};
    // AI 配置键:采集时擦除 Key 类字段;恢复时缺 Key 保本机当前值。
    var AI_CFG_KEY = 'navGuestAiCfgV1';
    // 接口档案同样逐项存 apiKey,必须一起脱敏/恢复
    var AI_EP_KEY = 'navGuestAiEndpointsV1';
    var SENSITIVE_FIELDS = ['apiKey', 'key', 'token'];

    function lsKeys() {
        var out = [];
        try {
            for (var i = 0; i < localStorage.length; i++) {
                var k = localStorage.key(i);
                if (k && k.indexOf('nav') === 0 && !SKIP_KEYS[k]) out.push(k);
            }
        } catch (e) { /* 隐私模式读不到:当作没有 */ }
        return out;
    }
    function modeOf() { return (window.NAV_GUEST_MODE ? 'guest' : 'owner'); }
    function stamp(d) {
        d = d || new Date();
        function p(n) { return n < 10 ? '0' + n : String(n); }
        return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '_' + p(d.getHours()) + p(d.getMinutes());
    }
    function download(filename, text) {
        var blob = new Blob([text], {type: 'application/json'});
        var url = URL.createObjectURL(blob);
        var a = document.createElement('a');
        a.href = url; a.download = filename;
        document.body.appendChild(a); a.click();
        setTimeout(function () { URL.revokeObjectURL(url); if (a.parentNode) a.parentNode.removeChild(a); }, 0);
    }
    function toast(msg) { if (window.navToast) window.navToast(msg); }
    // created_at 存的是 ISO(UTC);给用户看的确认框统一换成本机时区,
    // 否则和文件夹列表里的文件修改时间会差时区,看着像对不上。
    function localTime(iso) {
        if (!iso) return '';
        var d = new Date(iso);
        if (!d || isNaN(d.getTime())) return String(iso).replace('T', ' ').slice(0, 16);
        function p(n) { return n < 10 ? '0' + n : String(n); }
        return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate())
            + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
    }

    // 递归脱敏：数组/嵌套对象里的 apiKey/key/token 都剔除
    function scrubSensitiveValue(value) {
        if (Array.isArray(value)) return value.map(scrubSensitiveValue);
        if (value && typeof value === 'object') {
            var copy = Object.assign({}, value);
            SENSITIVE_FIELDS.forEach(function (f) { delete copy[f]; });
            Object.keys(copy).forEach(function (k) { copy[k] = scrubSensitiveValue(copy[k]); });
            return copy;
        }
        return value;
    }
    // 采集端脱敏：剔除 apiKey/key/token，保留其余配置；LS 字符串/IDB 对象擦除后必须保持原类型。
    function scrubAiCfgEntry(entry) {
        if (!entry) return entry;
        var raw = entry.value;
        if (typeof raw === 'string') {
            var parsed = null;
            try { parsed = JSON.parse(raw); } catch (e) { return entry; }
            if (!parsed || typeof parsed !== 'object') return entry;
            SENSITIVE_FIELDS.forEach(function (f) { delete parsed[f]; });
            if (!Array.isArray(parsed)) {
                Object.keys(parsed).forEach(function (k) { parsed[k] = scrubSensitiveValue(parsed[k]); });
            } else {
                for (var i = 0; i < parsed.length; i++) parsed[i] = scrubSensitiveValue(parsed[i]);
            }
            return {type: entry.type, value: JSON.stringify(parsed)};
        }
        if (raw && typeof raw === 'object') {
            return {type: entry.type, value: scrubSensitiveValue(raw)};
        }
        return entry;
    }

    // ---------- 采集 ----------
    function collect() {
        var entries = {};
        lsKeys().forEach(function (k) {
            try {
                var v = window.navStorageGet(k);
                entries[k] = {type: BIG_KEYS[k] ? 'idb' : 'ls', value: v};
            } catch (e) { /* 单键读失败就跳过 */ }
        });
        var chain = Promise.resolve();
        if (window.navStore && window.navStore.keys) {
            chain = window.navStore.keys().then(function (keys) {
                return Promise.all((keys || []).map(function (k) {
                    return window.navStore.get(k, null).then(function (v) {
                        if (v === null || v === undefined) return null;
                        return {k: k, v: v};
                    }).catch(function () { return null; });
                }));
            }).then(function (rows) {
                (rows || []).forEach(function (row) {
                    if (row) entries[row.k] = {type: 'idb', value: row.v};
                });
            });
        }
        return chain.then(function () {
            if (entries[AI_CFG_KEY]) entries[AI_CFG_KEY] = scrubAiCfgEntry(entries[AI_CFG_KEY]);
            if (entries[AI_EP_KEY]) entries[AI_EP_KEY] = scrubAiCfgEntry(entries[AI_EP_KEY]);
            return {format: FORMAT, version: VERSION, created_at: new Date().toISOString(),
                    mode: modeOf(), entries: entries};
        });
    }

    function exportPack() {
        return collect().then(function (pack) {
            var n = Object.keys(pack.entries).length;
            if (!n) { toast(navTr('bk.no-local-data', '本机还没有可备份的数据')); return pack; }
            download('nav_backup_' + stamp() + '.json', JSON.stringify(pack));
            toast(navTr('bk.downloaded-n', '整包备份已下载:{n} 项本机数据', { n: n }));
            return pack;
        }).catch(function () { toast(navTr('bk.export-failed', '备份失败:本机存储读取异常')); });
    }

    // ---------- 恢复 ----------
    var fileInput = null;
    function pickFile() {
        if (!fileInput) {
            fileInput = document.createElement('input');
            fileInput.type = 'file';
            fileInput.accept = '.json,application/json';
            fileInput.className = 'd-none';
            fileInput.id = 'navBackupFile';
            document.body.appendChild(fileInput);
            fileInput.addEventListener('change', function () {
                var f = fileInput.files && fileInput.files[0];
                fileInput.value = '';
                if (f) restoreFile(f);
            });
        }
        fileInput.value = '';
        fileInput.click();
    }

    // 文本 → 整包对象。格式不对 / 解析失败一律 null,调用侧统一给提示。
    function parsePack(text) {
        var raw = String(text == null ? '' : text).replace(/^\uFEFF/, '');
        var pack;
        try { pack = JSON.parse(raw); } catch (e) { pack = null; }
        if (!pack || pack.format !== FORMAT || !pack.entries || typeof pack.entries !== 'object') return null;
        return pack;
    }

    // 整包对象 → 确认 → 覆盖落盘 → 刷新。文件夹恢复与文件恢复共用这一条,
    // 免得两套入口对"覆盖式 / 失败项 / 刷新"的处理慢慢走偏。
    function restorePackObject(pack, opts) {
        opts = opts || {};
        if (!pack || pack.format !== FORMAT || !pack.entries || typeof pack.entries !== 'object') {
            toast(navTr('bk.not-full-pack', '不是整包备份文件(整包备份的 format 是 {format})', { format: FORMAT }));
            return Promise.resolve(false);
        }
        var keys = Object.keys(pack.entries);
        if (!keys.length) { toast(navTr('bk.empty-pack', '备份文件里没有内容')); return Promise.resolve(false); }
        var created = localTime(pack.created_at);
        var source = String(opts.source || '');
        var where = source ? navTr('bk.backup-from-source', '「{source}」里的备份', { source: source }) : navTr('bk.backup-word', '备份');
        return new Promise(function (resolve) {
            function ask(ok) {
                if (ok) applyPack(pack, keys);
                resolve(!!ok);
            }
            if (window.navConfirm) {
                window.navConfirm({
                    title: navTr('bk.restore-title', '恢复整包备份'),
                    body: navTr('bk.restore-body', '将用 {where} 写回 {n} 项本机数据{time}，备份里有的项会覆盖当前的本地书签、设置和足迹；备份里没有的本机数据保持不动。服务端站点库不受影响。',
                        { where: where, n: keys.length, time: created ? navTr('bk.restore-body-time', '（备份时间 {time}）', { time: created }) : '' }),
                    confirmLabel: navTr('bk.confirm-overwrite', '覆盖恢复'), danger: true
                }).then(ask);
            } else {
                ask(true);
            }
        });
    }

    function restoreFile(file) {
        var reader = new FileReader();
        reader.onload = function () {
            var pack = parsePack(reader.result);
            if (!pack) {
                toast(navTr('bk.not-full-pack', '不是整包备份文件(整包备份的 format 是 {format})', { format: FORMAT }));
                return;
            }
            restorePackObject(pack);
        };
        reader.onerror = function () { toast(navTr('bk.read-failed', '备份文件读取失败')); };
        reader.readAsText(file, 'utf-8');
    }

    function parseCfgLike(v) {
        if (v == null) return null;
        if (typeof v === 'object') return v;
        if (typeof v === 'string') { try { return JSON.parse(v); } catch (e) { return null; } }
        return null;
    }
    function readLocalEntry(key) {
        var fromLs = null;
        try { fromLs = parseCfgLike(window.navStorageGet(key)); } catch (e) { fromLs = null; }
        if (window.navStore && window.navStore.get) {
            return window.navStore.get(key, null).then(function (v) {
                return v == null ? fromLs : parseCfgLike(v);
            }).catch(function () { return fromLs; });
        }
        return Promise.resolve(fromLs);
    }
    function readLocalAiCfg() { return readLocalEntry(AI_CFG_KEY); }
    // 恢复防呆：入站缺 apiKey 而本机有 Key 时保留本机 Key；读取失败不阻断其它键恢复。
    function keepLocalAiKey(rec) {
        var inbound = parseCfgLike(rec.value);
        if (!inbound || typeof inbound !== 'object') return Promise.resolve(rec.value);
        var hasInboundKey = SENSITIVE_FIELDS.some(function (f) {
            return !!String(inbound[f] || '').trim();
        });
        if (hasInboundKey) return Promise.resolve(rec.value);
        return readLocalAiCfg().then(function (local) {
            if (local && typeof local === 'object' && local.apiKey) inbound.apiKey = local.apiKey;
            return typeof rec.value === 'string' ? JSON.stringify(inbound) : inbound;
        }).catch(function () { return rec.value; });
    }

    // 接口档案按 baseUrl 保留本机 Key，避免覆盖恢复后所有接口都要重填 Key。
    function keepLocalAiEndpointKeys(rec) {
        var inbound = parseCfgLike(rec.value);
        if (!Array.isArray(inbound)) return Promise.resolve(rec.value);
        return readLocalEntry(AI_EP_KEY).then(function (local) {
            if (!Array.isArray(local)) return rec.value;
            var keyByBase = {};
            local.forEach(function (ep) {
                if (ep && typeof ep === 'object' && ep.baseUrl) {
                    var k = String(ep.apiKey || '').trim();
                    if (k) keyByBase[String(ep.baseUrl).trim()] = ep.apiKey;
                }
            });
            inbound.forEach(function (ep) {
                if (!ep || typeof ep !== 'object') return;
                if (String(ep.apiKey || '').trim()) return;
                var base = String(ep.baseUrl || '').trim();
                if (base && keyByBase[base]) ep.apiKey = keyByBase[base];
            });
            return typeof rec.value === 'string' ? JSON.stringify(inbound) : inbound;
        }).catch(function () { return rec.value; });
    }

    function writeRecord(k, rec) {
        var val = rec.value;
        if (rec.type === 'idb' || BIG_KEYS[k]) {
            if (!window.navStore) throw new Error('no store');
            return window.navStore.set(k, val);
        }
        try { localStorage.setItem(k, String(val)); } catch (e) { throw e; }
    }

    function applyPack(pack, keys) {
        var chain = Promise.resolve();
        var failed = 0;
        keys.forEach(function (k) {
            var rec = pack.entries[k] || {};
            chain = chain.then(function () {
                if (k === AI_CFG_KEY) {
                    // 缺 Key 的 AI 配置先合并本机当前 Key,再按原类型落盘;单项失败不影响其它键。
                    return keepLocalAiKey(rec).then(function (merged) {
                        rec.value = merged;
                        return writeRecord(k, rec);
                    });
                }
                if (k === AI_EP_KEY) {
                    return keepLocalAiEndpointKeys(rec).then(function (merged) {
                        rec.value = merged;
                        return writeRecord(k, rec);
                    });
                }
                return writeRecord(k, rec);
            }).catch(function () { failed++; });
        });
        chain.then(function () {
            if (failed) toast(navTr('bk.partial-failed', '恢复完成,{n} 项写入失败(多半是存储空间不足)', { n: failed }));
            else toast(navTr('bk.done-refreshing', '整包恢复完成,正在刷新…'));
            setTimeout(function () { location.reload(); }, 900);
        });
    }

    // 入口统一用 data 属性委托:访客导出菜单与主人「更多」菜单各有一份按钮,
    // 两套 DOM 可能同时渲染(访客 CSS 只是隐藏),不能靠 id 绑定。
    document.addEventListener('click', function (e) {
        if (!e.target || !e.target.closest) return;
        if (e.target.closest('[data-nav-backup]')) { exportPack(); return; }
        if (e.target.closest('[data-nav-restore]')) { pickFile(); }
    });

    window.navBackup = {collect: collect, exportPack: exportPack, restorePack: pickFile,
                        parse: parsePack, restoreObject: restorePackObject,
                        _apply: applyPack};
})();
