/* 快捷键设置：总开关、逐项开关、改键（命令面板 / 聚焦搜索框）存本机 navHotkeys，改键即时生效。
   统一入口 window.navHotkeys：match(id,e) / enabled(id) / keys(id) / label(id)；范围键位（1~9 / a~z）只开关不改键。
   访客端复用同一套，两端列表一致。 */
(function () {
    'use strict';

    var LS_KEY = 'navHotkeys';
    var IS_MAC = /Mac|iPhone|iPad/.test((navigator.platform || '') + ' ' + (navigator.userAgent || ''));

    // 默认按键。mod = Ctrl(Windows/Linux) / Command(macOS)
    var DEFAULTS = {
        command: 'mod+k',
        focusSearch: '/',
        searchTriple: 'shift+enter',
        openRecent: 'alt+1-9',
        catJump: '1-9',
        cardPick: 'a-z'
    };
    // 只有「单个固定组合」的项能改键;方案型(1-9 / a-z)只能开关
    var REBINDABLE = { command: 1, focusSearch: 1 };

    // 设置页里的顺序与文案(顺序即展示顺序)
    var ITEMS = [
        { id: 'command', name: 'shortcuts.command-palette', desc: 'shortcuts.open-from-anywhere-to-', nameZh: '命令面板', descZh: '任意位置唤起：直接搜站点或跑常用命令' },
        { id: 'focusSearch', name: 'shortcuts.focus-search-box', desc: 'shortcuts.when-not-typing-in-a-f', nameZh: '聚焦搜索框', descZh: '光标不在输入框时，一按跳到顶部搜索框' },
        { id: 'searchTriple', name: 'shortcuts.open-top-3-engines', desc: 'shortcuts.inside-the-search-box-', nameZh: '搜索框一键三开', descZh: '在搜索框里按：前三个引擎各开一页横向比较' },
        { id: 'openRecent', name: 'shortcuts.recent-sites-1-9', desc: 'shortcuts.open-the-nth-site-in-r', nameZh: '最近使用直达', descZh: '打开「最近使用」里第 N 个站；Firefox 也认 Ctrl+1…9' },
        { id: 'catJump', name: 'shortcuts.jump-to-category-1-9', desc: 'shortcuts.jump-to-the-nth-catego', nameZh: '数字跳分类', descZh: '跳到目录第 N 个大类，接着可按字母选卡' },
        { id: 'cardPick', name: 'shortcuts.pick-a-card-by-letter', desc: 'shortcuts.highlight-the-nth-card', nameZh: '字母选卡', descZh: '选中当前大类第 N 张卡，回车打开' }
    ];
    // 只读速查:不提供开关的通用按键
    var FIXED = [
        { keys: ['↑', '↓'], name: 'shortcuts.move-up-down', desc: 'shortcuts.move-through-search-re', nameZh: '上下移动', descZh: '搜索结果、右键菜单、命令面板里选择条目' },
        { keys: ['Enter'], name: 'shortcuts.open-selection', desc: 'shortcuts.open-the-highlighted-s', nameZh: '打开选中项', descZh: '打开选中的站点、命令或搜索结果' },
        { keys: ['Esc'], name: 'shortcuts.close-exit', desc: 'shortcuts.close-panels-clear-sea', nameZh: '关闭 / 退出', descZh: '关闭面板、清空搜索、退出专注或整理模式、取消多选' }
    ];

    /* ---------- 读写状态 ---------- */
    function read() {
        var s = null;
        try { s = JSON.parse(window.navStorageGet(LS_KEY) || 'null'); } catch (e) { s = null; }
        if (!s || typeof s !== 'object') s = {};
        return {
            master: s.master !== false,
            off: (s.off && typeof s.off === 'object') ? s.off : {},
            keys: (s.keys && typeof s.keys === 'object') ? s.keys : {}
        };
    }
    var state = read();
    function save() {
        try { localStorage.setItem(LS_KEY, JSON.stringify(state)); } catch (e) { /* 隐私模式:当次会话内存里照常生效 */ }
        try { document.dispatchEvent(new CustomEvent('nav:hotkeys-changed')); } catch (e) {}
    }

    /* ---------- 按键规范化 ---------- */
    function normKey(e) {
        var k = e.key || '';
        if (k === ' ' || k === 'Spacebar') return 'space';
        return k.toLowerCase();
    }
    // keydown 事件 → 规范组合串(如 'mod+k' / 'shift+enter' / '/');只按修饰键时返回 null
    function fromEvent(e) {
        var k = e.key || '';
        if (!k || k === 'Control' || k === 'Meta' || k === 'Alt' || k === 'Shift' ||
            k === 'AltGraph' || k === 'CapsLock' || k === 'Dead' || k === 'Process' || k === 'Unidentified') return null;
        var parts = [];
        if (e.ctrlKey || e.metaKey) parts.push('mod');
        if (e.altKey) parts.push('alt');
        if (e.shiftKey) parts.push('shift');
        parts.push(normKey(e));
        return parts.join('+');
    }
    function splitCombo(combo) {
        var arr = String(combo || '').split('+');
        var key = arr.pop() || '';
        return { mod: arr.indexOf('mod') >= 0, alt: arr.indexOf('alt') >= 0, shift: arr.indexOf('shift') >= 0, key: key };
    }
    function matchesCombo(combo, e) {
        var p = splitCombo(combo);
        if (p.mod !== !!(e.ctrlKey || e.metaKey)) return false;
        if (p.alt !== !!e.altKey) return false;
        if (p.shift !== !!e.shiftKey) return false;
        return normKey(e) === p.key;
    }

    /* ---------- 对外 API ---------- */
    function comboOf(id) {
        var k = state.keys[id];
        return (typeof k === 'string' && k) ? k : (DEFAULTS[id] || '');
    }
    function enabled(id) {
        if (!DEFAULTS[id]) return false;
        if (!state.master) return false;
        return !state.off[id];
    }
    function match(id, e) {
        if (!enabled(id)) return false;
        return matchesCombo(comboOf(id), e);
    }
    var NAMED_KEYS = {
        space: 'Space', enter: 'Enter', escape: 'Esc', tab: 'Tab',
        arrowup: '↑', arrowdown: '↓', arrowleft: '←', arrowright: '→',
        backspace: 'Backspace', 'delete': 'Delete', home: 'Home', end: 'End',
        pageup: 'PageUp', pagedown: 'PageDown'
    };
    function displayKey(k) {
        if (k === '1-9') return '1…9';
        if (k === 'a-z') return 'A…Z';
        if (NAMED_KEYS[k]) return NAMED_KEYS[k];
        if (k.length === 1) return k.toUpperCase();
        return k.charAt(0).toUpperCase() + k.slice(1);
    }
    function keys(id) {
        var p = splitCombo(comboOf(id));
        var out = [];
        if (p.mod) out.push(IS_MAC ? '⌘' : 'Ctrl');
        if (p.alt) out.push(IS_MAC ? '⌥' : 'Alt');
        if (p.shift) out.push(IS_MAC ? '⇧' : 'Shift');
        out.push(displayKey(p.key));
        return out;
    }
    function label(id) { return keys(id).join(' + '); }
    function setEnabled(id, on) {
        if (!DEFAULTS[id]) return;
        if (on) delete state.off[id];
        else state.off[id] = 1;
        save();
    }
    function setMaster(on) { state.master = !!on; save(); }

    // 规范组合串能不能给 id 用:返回 {ok:true} 或 {ok:false, err:'bare'|'conflict'|'bad', other:id}
    function checkCombo(id, combo) {
        var p = splitCombo(combo);
        if (!p.key) return { ok: false, err: 'bad' };
        var bare = !p.mod && !p.alt && !p.shift;
        if (bare) {
            // 不带修饰键只允许符号键,避免抢走打字和 1-9 / a-z 键盘流
            if (p.key.length !== 1 || /[a-z0-9]/.test(p.key)) return { ok: false, err: 'bare' };
        }
        for (var i = 0; i < ITEMS.length; i++) {
            var it = ITEMS[i];
            if (it.id === id) continue;
            if (comboOf(it.id) === combo) return { ok: false, err: 'conflict', other: it.id };
        }
        // 方案型(带范围)的默认键位:默认串不相等,但实际按键会撞车
        if (p.alt && !p.mod && /^[0-9]$/.test(p.key)) return { ok: false, err: 'conflict', other: 'openRecent' };
        if (bare && /^[0-9]$/.test(p.key)) return { ok: false, err: 'conflict', other: 'catJump' };
        if (bare && /^[a-z]$/.test(p.key)) return { ok: false, err: 'conflict', other: 'cardPick' };
        if (p.shift && !p.mod && !p.alt && p.key === 'enter') return { ok: false, err: 'conflict', other: 'searchTriple' };
        return { ok: true };
    }
    function setKey(id, combo) {
        if (!REBINDABLE[id]) return { ok: false, err: 'bad' };
        var chk = checkCombo(id, combo);
        if (!chk.ok) return chk;
        if (combo === DEFAULTS[id]) delete state.keys[id];
        else state.keys[id] = combo;
        save();
        return { ok: true };
    }
    function reset() {
        state = { master: true, off: {}, keys: {} };
        save();
    }

    /* ---------- 设置 → 快捷键 页签 ---------- */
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
        } catch (e) {}
        return i18nApply(zh, vars);
    }
    function toast(msg) { if (typeof window.navToast === 'function') window.navToast(msg); }

    function fillKeys(el, list) {
        el.textContent = '';
        list.forEach(function (txt, i) {
            if (i) {
                var plus = document.createElement('span');
                plus.className = 'nav-hk-plus';
                plus.textContent = '+';
                el.appendChild(plus);
            }
            var kb = document.createElement('kbd');
            kb.className = 'nav-hk-kbd';
            kb.textContent = txt;
            el.appendChild(kb);
        });
    }

    var listeningId = null;   // 正在等用户按新键的项

    function errText(res) {
        if (res && res.err === 'bare') return T('shortcuts.a-bare-key-must-be-a-s', null, '单键只能配符号键；字母和数字请加上 Ctrl / Alt / Shift');
        if (res && res.err === 'conflict') {
            var name = res.other || '';
            for (var i = 0; i < ITEMS.length; i++) {
                if (ITEMS[i].id === res.other) { name = T(ITEMS[i].name, null, ITEMS[i].nameZh); break; }
            }
            return T('shortcuts.conflicts-with-name-tr', { name: name }, '和「{name}」冲突，换一个吧');
        }
        return T('shortcuts.that-key-cannot-be-use', null, '这个按键不能用');
    }

    function onRebindKey(e) {
        if (e.isComposing || e.keyCode === 229) return;
        e.preventDefault();
        e.stopPropagation();
        if (e.stopImmediatePropagation) e.stopImmediatePropagation();
        var k = e.key;
        if (k === 'Escape' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
            stopListening();
            renderList();
            return;
        }
        var combo = fromEvent(e);
        if (!combo) return;   // 只按了修饰键:继续等
        var id = listeningId;
        var res = setKey(id, combo);
        stopListening();
        renderList();
        if (res && res.ok) {
            toast(T('shortcuts.shortcut-changed-key', { key: label(id) }, '已改键：{key}'));
        } else {
            toast(errText(res));
        }
    }
    function startListening(id) {
        if (listeningId === id) {
            stopListening();
            renderList();
            return;
        }
        stopListening();
        listeningId = id;
        window.addEventListener('keydown', onRebindKey, true);
        renderList();
    }
    function stopListening() {
        if (!listeningId) return;
        listeningId = null;
        window.removeEventListener('keydown', onRebindKey, true);
    }

    function makeRow(it) {
        var row = document.createElement('div');
        row.className = 'nav-hk-row' + (enabled(it.id) ? '' : ' is-off');
        row.setAttribute('data-hk', it.id);

        var info = document.createElement('div');
        info.className = 'nav-hk-info';
        var nm = document.createElement('div');
        nm.className = 'nav-hk-name';
        nm.textContent = T(it.name, null, it.nameZh);
        var ds = document.createElement('div');
        ds.className = 'nav-hk-desc';
        ds.textContent = T(it.desc, null, it.descZh);
        info.appendChild(nm);
        info.appendChild(ds);

        var ctrl = document.createElement('div');
        ctrl.className = 'nav-hk-ctrl';

        if (REBINDABLE[it.id]) {
            var btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'nav-hk-key nav-hk-key--btn' + (listeningId === it.id ? ' is-listening' : '');
            btn.setAttribute('data-hk-rebind', it.id);
            btn.title = listeningId === it.id ? T('shortcuts.press-esc-to-cancel', null, '按 Esc 取消') : T('shortcuts.click-to-rebind', null, '点击改键');
            if (listeningId === it.id) {
                btn.textContent = T('shortcuts.press-new-shortcut', null, '按下新快捷键…');
            } else {
                fillKeys(btn, keys(it.id));
            }
            btn.addEventListener('click', function () { startListening(it.id); });
            ctrl.appendChild(btn);
        } else {
            var span = document.createElement('span');
            span.className = 'nav-hk-key';
            fillKeys(span, keys(it.id));
            ctrl.appendChild(span);
        }

        var sw = document.createElement('div');
        sw.className = 'form-switch nav-hk-switch';
        var cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.className = 'form-check-input';
        cb.id = 'hkSwitch-' + it.id;
        cb.setAttribute('data-hk-toggle', it.id);
        cb.checked = !state.off[it.id];     // 单项自己的开关;总开关关掉时仍保留勾选状态
        cb.setAttribute('aria-label', T(it.name, null, it.nameZh));
        cb.addEventListener('change', function () {
            setEnabled(it.id, cb.checked);
            row.classList.toggle('is-off', !enabled(it.id));
        });
        sw.appendChild(cb);
        ctrl.appendChild(sw);

        row.appendChild(info);
        row.appendChild(ctrl);
        return row;
    }

    function makeFixedRow(fx) {
        var row = document.createElement('div');
        row.className = 'nav-hk-row nav-hk-row--fixed';
        var info = document.createElement('div');
        info.className = 'nav-hk-info';
        var nm = document.createElement('div');
        nm.className = 'nav-hk-name';
        nm.textContent = T(fx.name, null, fx.nameZh);
        var ds = document.createElement('div');
        ds.className = 'nav-hk-desc';
        ds.textContent = T(fx.desc, null, fx.descZh);
        info.appendChild(nm);
        info.appendChild(ds);
        var ctrl = document.createElement('div');
        ctrl.className = 'nav-hk-ctrl';
        var span = document.createElement('span');
        span.className = 'nav-hk-key';
        fillKeys(span, fx.keys);
        ctrl.appendChild(span);
        row.appendChild(info);
        row.appendChild(ctrl);
        return row;
    }

    function renderList() {
        var box = document.getElementById('navHotkeyList');
        if (box) {
            box.textContent = '';
            box.classList.toggle('is-master-off', !state.master);
            ITEMS.forEach(function (it) { box.appendChild(makeRow(it)); });
        }
        var fixedBox = document.getElementById('navHotkeyFixed');
        if (fixedBox) {
            fixedBox.textContent = '';
            FIXED.forEach(function (fx) { fixedBox.appendChild(makeFixedRow(fx)); });
        }
    }

    function initUI() {
        var master = document.getElementById('navHotkeysMaster');
        if (master) {
            master.checked = state.master;
            master.addEventListener('change', function () {
                setMaster(master.checked);
                renderList();
            });
        }
        var resetBtn = document.getElementById('navHotkeysReset');
        if (resetBtn) {
            resetBtn.addEventListener('click', function () {
                stopListening();
                reset();
                if (master) master.checked = true;
                renderList();
                toast(T('shortcuts.shortcuts-reset-to-def', null, '已恢复默认快捷键'));
            });
        }
        renderList();
    }

    window.navHotkeys = {
        match: match,
        enabled: enabled,
        keys: keys,
        label: label,
        setEnabled: setEnabled,
        setMaster: setMaster,
        setKey: setKey,
        reset: reset
    };

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initUI);
    else initUI();
})();