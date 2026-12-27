/* 本机持久化薄封装：大对象/长列表走 IndexedDB，小偏好仍用 localStorage；主客共用、不经服务端。
   IDB 不可用时自动回落 localStorage；支持字符串/对象/Blob/File。
   对外：window.navStore.get(key, fallback) / set(key, value) / remove(key) / update(key, fallback, fn)（读为 Promise）。 */
(function () {
    'use strict';

    var DB_NAME = 'pinsflora-nav';
    var DB_VER = 1;
    var STORE = 'kv';
    var dbPromise = null;

    function idbAvailable() {
        return typeof indexedDB !== 'undefined';
    }

    function openDb() {
        if (!idbAvailable()) return Promise.reject(new Error('indexeddb-unavailable'));
        if (dbPromise) return dbPromise;
        dbPromise = new Promise(function (resolve, reject) {
            var req = indexedDB.open(DB_NAME, DB_VER);
            req.onupgradeneeded = function () {
                var db = req.result;
                if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
            };
            req.onsuccess = function () { resolve(req.result); };
            req.onerror = function () { reject(req.error || new Error('idb-open-failed')); };
            req.onblocked = function () { reject(new Error('idb-blocked')); };
        });
        // 打开失败别把 rejected 缓存住,下次还能再试
        dbPromise.catch(function () { dbPromise = null; });
        return dbPromise;
    }

    function withTx(mode, fn) {
        return openDb().then(function (db) {
            return new Promise(function (resolve, reject) {
                var tx = db.transaction(STORE, mode);
                var store = tx.objectStore(STORE);
                var out = fn(store);
                tx.oncomplete = function () { resolve(out); };
                tx.onerror = function () { reject(tx.error || new Error('idb-tx-error')); };
                tx.onabort = function () { reject(tx.error || new Error('idb-tx-abort')); };
            });
        });
    }

    function lsGet(key, fallback) {
        try {
            var v = window.navStorageGet(key);
            if (v === null) return fallback;
            // 旧版 localStorage 存的是 JSON 字符串:还原对象,别把裸字符串交给只认数组的调用方
            try { return JSON.parse(v); } catch (e) { return v; }
        } catch (e) { return fallback; }
    }

    function lsSet(key, value) {
        try {
            try { localStorage.setItem(key, typeof value === 'string' ? value : JSON.stringify(value)); } catch (e) {}
            return true;
        } catch (e) { return false; /* 隐私模式/配额满:交给调用方提示 */ }
    }

    // 异步读:先 IDB;缺失或 IDB 异常时回落 localStorage(旧数据迁移期兼容)。
    function get(key, fallback) {
        if (!idbAvailable()) return Promise.resolve(lsGet(key, fallback));
        return openDb().then(function (db) {
            return new Promise(function (resolve, reject) {
                var tx = db.transaction(STORE, 'readonly');
                var store = tx.objectStore(STORE);
                var req = store.get(key);
                req.onsuccess = function () { resolve(req.result); };
                req.onerror = function () { reject(req.error || new Error('idb-get-error')); };
                tx.onabort = function () { reject(tx.error || new Error('idb-get-abort')); };
            });
        }).then(function (val) {
            return val === undefined || val === null ? lsGet(key, fallback) : val;
        }).catch(function () { return lsGet(key, fallback); });
    }

    // 写:优先 IDB;成功后清掉 localStorage 旧镜像避免占配额。IDB 失败回落 localStorage。
    // 返回 Promise<boolean>:true 写入成功;false 表示 IDB 与 localStorage 都失败(配额满/隐私模式)。
    function set(key, value) {
        if (!idbAvailable()) return Promise.resolve(lsSet(key, value));
        return withTx('readwrite', function (s) { s.put(value, key); }).then(function () {
            try { localStorage.removeItem(key); } catch (e) {}
            return true;
        }).catch(function () { return lsSet(key, value); });
    }

    // 原子读-改-写:同一个 readwrite 事务里读旧值→fn(旧值)→写回。多标签同时写同一键时各自叠加,不互相覆盖。
    // fn 抛错就原样写回;IDB 不可用/失败时退回「先读快照再写」的 localStorage 镜像。
    function update(key, fallback, fn) {
        function lsUpdate() {
            var cur = lsGet(key, fallback);
            var next;
            try { next = fn(cur); } catch (e) { next = cur; }
            lsSet(key, next);
            return next;
        }
        if (!idbAvailable()) return Promise.resolve(lsUpdate());
        return openDb().then(function (db) {
            return new Promise(function (resolve, reject) {
                var tx = db.transaction(STORE, 'readwrite');
                var store = tx.objectStore(STORE);
                var out;
                var req = store.get(key);
                req.onsuccess = function () {
                    var cur = req.result;
                    if (cur === undefined || cur === null) cur = lsGet(key, fallback);
                    try { out = fn(cur); } catch (e) { out = cur; }
                    store.put(out, key);
                };
                tx.oncomplete = function () { resolve(out); };
                tx.onerror = function () { reject(tx.error || new Error('idb-tx-error')); };
                tx.onabort = function () { reject(tx.error || new Error('idb-tx-abort')); };
            });
        }).then(function (val) {
            try { localStorage.removeItem(key); } catch (e) {}
            return val;
        }).catch(function () { return lsUpdate(); });
    }

    // 删:IDB 与 localStorage 镜像一起清。
    function remove(key) {
        function lsClear() { try { localStorage.removeItem(key); } catch (e) {} }
        if (!idbAvailable()) { lsClear(); return Promise.resolve(); }
        return withTx('readwrite', function (s) { s.delete(key); }).catch(function () {}).then(lsClear);
    }

    // 列出 IDB 里所有键(整包备份用)。IDB 不可用/打开失败给空数组,不抛错。
    function keys() {
        if (!idbAvailable()) return Promise.resolve([]);
        return openDb().then(function (db) {
            return new Promise(function (resolve) {
                var out = [];
                var tx = db.transaction(STORE, 'readonly');
                var req = tx.objectStore(STORE).openCursor();
                req.onsuccess = function () {
                    var cur = req.result;
                    if (!cur) return;
                    out.push(cur.key);
                    cur.continue();
                };
                tx.oncomplete = function () { resolve(out); };
                tx.onabort = function () { resolve(out); };
                tx.onerror = function () { resolve(out); };
            });
        }).catch(function () { return []; });
    }

    window.navStore = { get: get, set: set, remove: remove, keys: keys, update: update };
})();
