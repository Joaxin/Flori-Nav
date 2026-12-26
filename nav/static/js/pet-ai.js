/* 桌宠 AI 模块（拆分自 pet.js，2026-12-19）：配置 / 聊天输入气泡 / 会话历史 / AI 碎碎念 / 余额 / 吃白饭演出。 */
(function () {
    'use strict';
    window.NavPetModules = window.NavPetModules || [];
    window.NavPetModules.push(function (B) {
        const csrf = B.csrf, showToast = B.showToast;
        const PET_AI_URLS = B.PET_AI_URLS, PET_BUBBLE_PRIO = B.PET_BUBBLE_PRIO, PET_POOL = B.PET_POOL;
        const petBeep = B.petBeep, petCommand = B.petCommand, petMeme = B.petMeme;
        const petPlayByName = B.petPlayByName, petSay = B.petSay, petScoreAdd = B.petScoreAdd, petSetModal = B.petSetModal;
        const petDragHold = B.petDragHold, petDragRelease = B.petDragRelease;
        // 所有桌宠 AI 请求都带超时:上游/网关挂起时让 Promise 正常 reject,避免忙碌锁永久卡死。
        function petBodyTimeout(r, ms, ctrl) {
            if (!r) return r;
            ['json', 'text'].forEach(function (method) {
                const orig = r[method];
                if (typeof orig !== 'function') return;
                try {
                    r[method] = function () {
                        return new Promise(function (resolve, reject) {
                            let settled = false;
                            const t = setTimeout(function () {
                                if (settled) return;
                                settled = true;
                                try { if (ctrl) ctrl.abort(); } catch (e) {}
                                reject(new Error('请求超时'));
                            }, ms);
                            orig.apply(r, arguments).then(function (v) {
                                if (settled) return;
                                settled = true; clearTimeout(t); resolve(v);
                            }, function (err) {
                                if (settled) return;
                                settled = true; clearTimeout(t); reject(err);
                            });
                        });
                    };
                } catch (e) {}
            });
            return r;
        }
        function petAiFetch(url, opts, timeoutMs) {
            const ms = timeoutMs || 45000;
            const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
            const options = Object.assign({}, opts || {});
            let timer = 0;
            if (ctrl) {
                options.signal = ctrl.signal;
                timer = setTimeout(function () { ctrl.abort(); }, ms);
            }
            function clear() { if (timer) { clearTimeout(timer); timer = 0; } }
            return fetch(url, options).then(function (r) {
                clear();
                return petBodyTimeout(r, ms, ctrl);
            }, function (err) {
                clear();
                if (err && err.name === 'AbortError') throw new Error('请求超时');
                throw err;
            });
        }
    // ===== 桌宠 AI(移植 dsh-pet):配置 / 聊天输入气泡 / AI 碎碎念 / 余额 =====
    // 未接 API 一切照旧:聊天入口会提示去配置,碎碎念静默回落本地语录。
    let petAiReady = null;          // null=未探测;true/false=接口是否已配置
    // 访客态不探测主人 AI 配置:只看本机自带 Key 的配置(模块加载后广播事件)。
    if (window.NAV_GUEST_MODE) {
        // 本机 AI 模块先于 pet.js 加载时,配置广播可能已经播完:先同步读一次当前配置
        petAiReady = !!(window.navGuestAi && window.navGuestAi.configured());
        window.addEventListener('nav-guest-ai-config', function() {
            petAiReady = !!(window.navGuestAi && window.navGuestAi.configured());
        });
    } else {
        petAiFetch(PET_AI_URLS.config, null, 15000).then(r => r.json()).then(function(d) {
            petAiReady = !!d.configured;
        }).catch(function() {});
    }
    let petAiBusy = false;          // 聊天/碎碎念请求进行中(防重入)
    function petAiPost(url, data) {
        return petAiFetch(url, {method: 'POST', headers: {'Content-Type': 'application/json', 'X-CSRFToken': csrf()},
                           body: JSON.stringify(data || {})}, 45000).then(function(r) {
            // 2026-11-19:非 JSON 响应(500 的 HTML 页 / CSRF 403)以前会在 .json() 里抛一个
            // 没头没尾的错误,前端只能显示「请求失败」。这里把状态码翻成人话。
            return r.text().then(function(txt) {
                let d = null;
                try { d = JSON.parse(txt); } catch (e) { d = null; }
                if (d) return d;
                if (r.status === 403) throw new Error('登录/校验已过期（403），刷新页面后重试');
                throw new Error('服务器返回 ' + r.status + '（不是 JSON）');
            });
        });
    }
    // 余额只对 DeepSeek 官方接口有意义:本地网关/本地 Ollama 没有 /user/balance,
    // 按钮露出来只会让人点出一个 404(2026-11-19:接口放宽到 Key 可空之后更明显)
    function petAiBalanceApplicable(base) {
        return /^https:\/\/api\.deepseek\.com/i.test(String(base || '').trim());
    }
    function petAiMarkStatus(configured, model, base) {
        petAiReady = !!configured;
        if (configured) {
            const b = String(base || petAiBaseNow() || '').trim().replace(/\/+$/, '');
            if (b) petAiSavedBase = b;
        }
        // 主人端同步 AI 入口状态(2026-12-18):配置保存后无需刷新,
        // 菜单徽章立即消失,搜索 AI 找站/单站 AI 推荐恢复可用
        if (!window.NAV_GUEST_MODE) {
            try {
                if (typeof NAV_SITE_URLS !== 'undefined') NAV_SITE_URLS.aiConfigured = !!configured;
                document.querySelectorAll('[data-ai-badge]').forEach(function (el) {
                    el.textContent = configured ? '' : '未配置';
                    el.classList.remove('is-warn');
                });
            } catch (e) {}
        }
        const badge = document.getElementById('petAiStatus');
        if (badge) {
            badge.textContent = configured ? ('已配置：' + (model || '')) : '接口未配置 · 不影响桌宠其他玩法';
            badge.className = 'badge ' + (configured ? 'bg-success' : 'bg-secondary') + ' ms-1';
        }
        const bb = document.getElementById('petAiBalanceBtn');
        if (bb) {
            bb.style.display = (configured && petAiBalanceApplicable(base || petAiBaseNow())) ? '' : 'none';
        }
    }
    // 最近一次探活结果(存在服务端):关掉弹窗再打开也能看到上次为什么不可用
    function petAiRenderDiag(d) {
        const el = document.getElementById('petAiDiag');
        if (!el) return;
        if (!d || typeof d.last_check_at === 'undefined') return;   // 端点没带诊断字段时别误清
        if (!d.last_check_at) {
            el.className = 'small text-muted mt-1';
            el.textContent = '还没有测活记录：点「测当前模型」会记下时间、模型和失败原因。';
            return;
        }
        const ok = d.last_check_ok === true;
        const at = petAiFmtAt(new Date(d.last_check_at).getTime());
        let text = ok ? '上次可用' : '上次不可用';
        if (at) text += '（' + at + '）';
        if (d.last_check_model) text += '：' + d.last_check_model;
        if (d.last_check_ms != null) text += ' · ' + d.last_check_ms + 'ms';
        if (!ok && d.last_check_message) text += ' · ' + d.last_check_message;
        el.textContent = text;
        el.className = 'small mt-1 ' + (ok ? 'text-success' : 'text-warning');
    }
    function petAiRefreshStatus() {
        petAiFetch(PET_AI_URLS.config, null, 15000).then(r => r.json()).then(function(d) {
            petAiRenderDiag(d);
            petAiMarkStatus(d.configured, d.model, d.base_url);
        }).catch(function() {});
    }
    // 最近调用:任务 → 人话。格式修复单列出来,别和原始任务混成一条
    const PET_AI_TASK_LABELS = {site: '找网站', classify: '分类', pet: '桌宠聊天',
                                whisper: '碎碎念', chat: '对话', repair: '格式修复'};
    function petAiTaskLabel(task) {
        const raw = String(task || 'chat');
        const fixed = /_fix$/.test(raw);
        const key = raw.replace(/_fix$/, '');
        return (PET_AI_TASK_LABELS[key] || key) + (fixed ? ' · 修复' : '');
    }
    function petAiRenderLogs(logs) {
        const box = document.getElementById('petAiLogList');
        if (!box) return;
        box.textContent = '';
        if (!logs || !logs.length) {
            box.className = 'nav-ai-log-list mt-2 small text-muted';
            box.textContent = '还没有调用记录。用过找网站 / 分类 / 桌宠聊天之后，这里会留下最近 20 条。';
            return;
        }
        box.className = 'nav-ai-log-list mt-2';
        logs.forEach(function(it) {
            const row = document.createElement('div');
            row.className = 'nav-ai-log-row';
            const mark = document.createElement('span');
            mark.className = it.ok ? 'ok' : 'bad';
            mark.textContent = it.ok ? '✓' : '✗';
            const task = document.createElement('span');
            task.className = 'task';
            task.textContent = petAiTaskLabel(it.task);
            const msg = document.createElement('span');
            msg.className = 'msg';
            const parts = [];
            if (it.model) parts.push(it.model);
            if (it.elapsed_ms != null) parts.push(it.elapsed_ms + 'ms');
            if (it.http_status) parts.push('HTTP ' + it.http_status);
            if (!it.ok && it.message) parts.push(it.message);
            const text = parts.join(' · ');
            msg.textContent = text;
            msg.title = text;
            const at = document.createElement('span');
            at.className = 'ms-auto text-muted';
            at.textContent = petAiFmtAt(new Date(it.at).getTime());
            row.appendChild(mark); row.appendChild(task); row.appendChild(msg); row.appendChild(at);
            box.appendChild(row);
        });
    }
    function petAiLoadLogs() {
        if (!PET_AI_URLS.logs) return;
        petAiFetch(PET_AI_URLS.logs, null, 15000).then(r => r.json()).then(function(d) {
            petAiRenderLogs((d && d.logs) || []);
        }).catch(function() {
            const box = document.getElementById('petAiLogList');
            if (box) {
                box.className = 'nav-ai-log-list mt-2 small text-muted';
                box.textContent = '调用记录取不到';
            }
        });
    }
    // 接口地址一改就自动探测模型(服务端代取,浏览器直连本机网关会被 CORS/混合内容拦)
    const petAiModelsSeen = {};      // 已成功探测过的 base_url,避免每次失焦都再打一次
    let petAiModelList = [];         // 最近一次检测到的模型
    let petAiModelListBase = '';     // 这批模型属于哪个接口地址,防止换地址后拿旧列表去测
    let petAiSavedBase = '';         // 已落库的接口地址;只有地址变了才自动替换旧模型名
    const petAiModelStatus = {};     // model id → {pending|ok|message|ms}
    let petAiOnlyUsable = false;     // 测试完成后只看 ✅ 的模型(用户要求"下拉已替换为可用模型")
    const PET_AI_TEST_LS = 'navPetAiModelTestV1';   // 最近一次「测试全部」的结果,按接口地址 + Key 指纹缓存
    const PET_AI_TEST_TTL = 60 * 60 * 1000;         // 免费池状态变化快:测试缓存 1 小时后过期,需重新确认
    const PET_AI_PASS_TTL = 5 * 60 * 1000;          // 刚测通过的模型,5 分钟内保存不再复测
    const petAiPassed = Object.create(null);        // base + model + key → 最近一次通过时间(只存内存)
    function petAiPassSig(base, model, key) {
        return String(base || '').trim().replace(/\/+$/, '') + '\n'
            + String(model || '').trim() + '\n' + String(key || '');
    }
    function petAiMarkPassed(base, model, key) {
        petAiPassed[petAiPassSig(base, model, key)] = Date.now();
    }
    function petAiPassedRecently(base, model, key) {
        const at = petAiPassed[petAiPassSig(base, model, key)];
        return !!at && (Date.now() - at) < PET_AI_PASS_TTL;
    }
    function petAiBaseNow() {
        const el = document.getElementById('petAiBase');
        return ((el && el.value) || '').trim().replace(/\/+$/, '');
    }
    // ===== 已保存的接口档案：选择接口地址/Key/模型；Key 只在服务端存档，前端只显示末四位 =====
    let petAiEndpoints = [];
    let petAiEndpointId = 0;
    let petAiCfgKeyHint = '';
    let petAiDelArm = null;
    function petAiEndpointHost(ep) {
        const raw = String((ep && ep.base_url) || '');
        try { return new URL(raw).host || raw; } catch (e) { return raw; }
    }
    function petAiEndpointWhen(iso) {
        if (!iso) return '';
        const t = new Date(iso).getTime();
        return isFinite(t) ? petAiFmtTime(t) : '';
    }
    function petAiFindEndpoint(base) {
        const b = String(base || '').trim().replace(/\/+$/, '');
        return petAiEndpoints.filter(function(x) { return x.base_url === b; })[0] || null;
    }
    function petAiKeyHintFor(base) {
        const ep = petAiFindEndpoint(base);
        if (ep && ep.api_key_hint) return ep.api_key_hint;
        if (String(base || '').trim().replace(/\/+$/, '') === petAiSavedBase) return petAiCfgKeyHint;
        return '';
    }
    function petAiSetKeyHint(hint) {
        const keyEl = document.getElementById('petAiKey');
        if (!keyEl) return;
        keyEl.placeholder = hint ? ('已保存（' + hint + '），留空沿用') : '留空 = 保持不变';
    }
    function petAiSetBaseHint(text, cls) {
        const el = document.getElementById('petAiBaseHint');
        if (!el) return;
        el.textContent = text;
        el.className = 'small mt-1 ' + (cls || 'text-muted');
    }
    function petAiRenderEndpointMenu() {
        const menu = document.getElementById('petAiBaseMenu');
        if (!menu) return;
        menu.textContent = '';
        if (!petAiEndpoints.length) {
            const empty = document.createElement('span');
            empty.className = 'dropdown-item small text-muted disabled';
            empty.textContent = '还没有保存过的接口：填好点「保存」就会记下来';
            menu.appendChild(empty);
            return;
        }
        petAiEndpoints.forEach(function(ep) {
            const item = document.createElement('div');
            item.className = 'dropdown-item small d-flex align-items-start gap-2';
            item.setAttribute('role', 'button');
            item.setAttribute('tabindex', '0');
            item.dataset.ep = String(ep.id);
            const body = document.createElement('span');
            body.style.cssText = 'min-width:0;flex:1 1 auto';
            const name = document.createElement('b');
            name.style.cssText = 'display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis';
            name.textContent = petAiEndpointHost(ep);
            const sub = document.createElement('span');
            sub.className = 'text-muted';
            sub.style.cssText = 'display:block;font-size:.72rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis';
            sub.textContent = (ep.model || '未存模型')
                + (ep.api_key_hint ? (' · ' + ep.api_key_hint) : ' · 无 Key');
            body.appendChild(name);
            body.appendChild(sub);
            item.appendChild(body);
            const when = document.createElement('span');
            when.className = 'text-muted';
            when.style.cssText = 'font-size:.68rem;white-space:nowrap;padding-top:.15rem';
            when.textContent = petAiEndpointWhen(ep.last_ok_at);
            item.appendChild(when);
            const del = document.createElement('button');
            del.type = 'button';
            del.className = 'btn btn-sm btn-link text-danger p-0';
            del.dataset.epDel = String(ep.id);
            del.title = '删除这条接口档案';
            del.textContent = '✕';
            item.appendChild(del);
            menu.appendChild(item);
        });
    }
    function petAiBindEndpointMenu() {
        const menu = document.getElementById('petAiBaseMenu');
        if (!menu || menu.dataset.bound) return;
        menu.dataset.bound = '1';
        menu.addEventListener('click', function(ev) {
            const del = ev.target.closest ? ev.target.closest('[data-ep-del]') : null;
            if (del) {
                ev.preventDefault();
                ev.stopPropagation();
                petAiDeleteEndpoint(parseInt(del.dataset.epDel, 10) || 0, del);
                return;
            }
            const item = ev.target.closest ? ev.target.closest('[data-ep]') : null;
            if (item) petAiApplyEndpoint(parseInt(item.dataset.ep, 10) || 0);
        });
        menu.addEventListener('keydown', function(ev) {
            if (ev.key !== 'Enter' && ev.key !== ' ') return;
            const item = ev.target.closest ? ev.target.closest('[data-ep]') : null;
            if (!item) return;
            ev.preventDefault();
            petAiApplyEndpoint(parseInt(item.dataset.ep, 10) || 0);
        });
    }
    function petAiDeleteEndpoint(id, btn) {
        if (!id || !PET_AI_URLS.endpointDelete) return;
        if (petAiDelArm && petAiDelArm.id === id) {
            clearTimeout(petAiDelArm.timer);
            petAiDelArm = null;
            petAiPost(PET_AI_URLS.endpointDelete, {id: id}).then(function(d) {
                if (!d || d.status !== 'ok') throw new Error((d && d.message) || '删除失败');
                petAiEndpoints = d.endpoints || [];
                petAiRenderEndpointMenu();
                if (petAiEndpointId === id) {
                    petAiEndpointId = 0;
                    petAiSyncEndpointSelection();
                }
                if (window.showToast) showToast('已删除这条接口档案');
            }).catch(function(err) {
                if (btn) btn.textContent = '✕';
                if (window.showToast) showToast('删除失败：' + ((err && err.message) || '网络错误'));
            });
            return;
        }
        if (petAiDelArm) clearTimeout(petAiDelArm.timer);
        petAiDelArm = {id: id, timer: setTimeout(function() {
            petAiDelArm = null;
            if (btn) btn.textContent = '✕';
        }, 4000)};
        if (btn) btn.textContent = '确认?';
        if (window.showToast) showToast('再点一次「确认?」才删除');
    }
    function petAiApplyEndpoint(id) {
        const ep = petAiEndpoints.filter(function(x) { return x.id === id; })[0];
        if (!ep) return;
        const baseEl = document.getElementById('petAiBase');
        const modelEl = document.getElementById('petAiModel');
        const keyEl = document.getElementById('petAiKey');
        if (baseEl) baseEl.value = ep.base_url || '';
        if (modelEl) modelEl.value = ep.model || '';
        if (keyEl) keyEl.value = '';
        petAiEndpointId = ep.id;
        petAiSetKeyHint(ep.api_key_hint);
        petAiSetBaseHint('已选存档：' + (ep.base_url || '') + (ep.model ? (' · ' + ep.model) : '')
            + '；Key 留空沿用存档，点「保存」生效。', 'text-success');
        if (window.bootstrap && bootstrap.Dropdown) {
            const btn = document.getElementById('petAiBaseBtn');
            if (btn) bootstrap.Dropdown.getOrCreateInstance(btn).hide();
        }
        petAiDetectModels(true);
    }
    function petAiSyncEndpointSelection() {
        const base = petAiBaseNow();
        const ep = petAiFindEndpoint(base);
        const modelEl = document.getElementById('petAiModel');
        if (ep) {
            petAiEndpointId = ep.id;
            if (modelEl && !modelEl.value.trim() && ep.model) modelEl.value = ep.model;
            petAiSetKeyHint(ep.api_key_hint);
            petAiSetBaseHint('这个接口有存档：' + (ep.api_key_hint ? ('Key ' + ep.api_key_hint) : '无 Key')
                + '，留空沿用；点「保存」生效。', 'text-success');
            return;
        }
        petAiEndpointId = 0;
        const hint = petAiKeyHintFor(base);
        petAiSetKeyHint(hint);
        petAiSetBaseHint(base
            ? (hint ? '这个地址存过 Key（' + hint + '），留空沿用；换地址请填新 Key。'
                    : '新接口：填好地址、Key 和模型，保存成功后才会记入下拉。')
            : '成功保存过的接口会记在这里，下次点 ▾ 直接选。', 'text-muted');
    }
    function petAiSetEndpoints(list, activeHint, activeBase) {
        petAiEndpoints = Array.isArray(list) ? list : [];
        petAiCfgKeyHint = activeHint || '';
        const base = String(activeBase || petAiBaseNow() || '').trim().replace(/\/+$/, '');
        const ep = petAiFindEndpoint(base);
        petAiEndpointId = ep ? ep.id : 0;
        petAiRenderEndpointMenu();
        petAiBindEndpointMenu();
        petAiSetKeyHint(petAiKeyHintFor(base));
    }
    function petAiRefreshEndpoints() {
        // 档案列表只挂在全站配置接口(api/nav/ai/config)上;pet-ai/config 只有当前值。
        return petAiFetch(PET_AI_URLS.aiConfig, {headers: {'Accept': 'application/json'}}, 15000)
            .then(function(r) { return r.json(); })
            .then(function(d) {
                if (d && d.status === 'ok') petAiSetEndpoints(d.endpoints || [], d.api_key_hint || '', d.base_url || '');
                return d;
            }).catch(function() { return null; });
    }
    function petAiFmtTime(ts) {
        const d = new Date(ts || Date.now());
        const p = function(n) { return n < 10 ? '0' + n : String(n); };
        return (d.getMonth() + 1) + '-' + d.getDate() + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
    }
    // 诊断时间格式化：解不出来返回空串，不显示 NaN（曾因未定义抛 ReferenceError 导致保存误报失败）。
    function petAiFmtAt(ts) {
        return (typeof ts === 'number' && isFinite(ts)) ? petAiFmtTime(ts) : '';
    }
    function petAiTestLsKey(base) { return PET_AI_TEST_LS + '|' + base; }
    // 只把 Key 做成短指纹放进缓存键,不在 localStorage 里留明文;换 Key 后旧结果自动失效
    function petAiTestKeySig(base, key) {
        const s = String(base || '').trim().replace(/\/+$/, '') + '\n' + String(key || '');
        let h = 5381;
        for (let i = 0; i < s.length; i += 1) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
        return h.toString(36);
    }
    function petAiSavedKeySigLsKey(base) {
        return 'navPetAiSavedKeySig|' + String(base || '').trim().replace(/\/+$/, '');
    }
    // 保存成功后记下「Key 指纹」（不是 Key 明文），这样弹窗清空输入框后仍能命中刚测出的缓存。
    function petAiRememberSavedKeySig(base, key) {
        try {
            const b = String(base || '').trim().replace(/\/+$/, '');
            if (b && key) try { localStorage.setItem(petAiSavedKeySigLsKey(b), petAiTestKeySig(b, String(key))); } catch (e) {}
        } catch (e) { /* localStorage 不可用不影响保存 */ }
    }
    function petAiTestKeySigNow(base) {
        const typed = (document.getElementById('petAiKey') || {}).value || '';
        if (typed) return petAiTestKeySig(base, typed);
        try {
            const saved = window.navStorageGet(petAiSavedKeySigLsKey(base));
            if (saved) return saved;
        } catch (e) { /* 忽略 */ }
        return petAiTestKeySig(base, 'saved:' + (petAiKeyHintFor(base) || ''));
    }
    function petAiReadTestCache(base) {
        try {
            const raw = window.navStorageGet(petAiTestLsKey(base));
            if (!raw) return null;
            const o = JSON.parse(raw);
            if (!o || o.base !== base || !o.results || typeof o.results !== 'object') return null;
            if (!o.at || (Date.now() - o.at) > PET_AI_TEST_TTL) return null;
            if (o.keySig !== petAiTestKeySigNow(base)) return null;
            return o;
        } catch (e) { return null; }
    }
    function petAiWriteTestCache(complete) {
        try {
            const base = petAiModelListBase || petAiBaseNow();
            if (!base) return;
            const results = {};
            let ok = 0, done = 0;
            petAiModelList.forEach(function(m) {
                const st = petAiModelStatus[m.id];
                if (st && !st.pending) {
                    results[m.id] = {ok: !!st.ok, message: st.message || '', ms: st.ms || 0};
                    done += 1;
                    if (st.ok) ok += 1;
                }
            });
            try { localStorage.setItem(petAiTestLsKey(base), JSON.stringify({
                base: base, at: Date.now(), complete: !!complete, total: petAiModelList.length,
                tested: done, ok: ok, filtered: petAiOnlyUsable, results: results,
                keySig: petAiTestKeySigNow(base)
            })); } catch (e) {}
        } catch (e) { /* localStorage 满了/被禁用也不影响测试本身 */ }
    }
    function petAiModelsHint(text, cls) {
        const el = document.getElementById('petAiModelsHint');
        if (!el) return;
        el.textContent = text;
        el.className = 'small ' + (cls || 'text-muted');
    }
    function petAiBadgeSet(ok, total, testing) {
        const b = document.getElementById('petAiTestBadge');
        if (!b) return;
        b.classList.remove('d-none', 'bg-success', 'bg-danger', 'bg-secondary');
        if (testing) { b.textContent = '测试中…'; b.classList.add('bg-secondary'); return; }
        b.textContent = '可用 ' + ok + '/' + total;
        b.classList.add(ok > 0 ? 'bg-success' : 'bg-danger');
    }
    // 模型选择采用「输入框 + ▾ 下拉」，默认项只留「默认（跟随主模型）」，剔除 default/默认 条目，仍可手打自定义模型名。
    function petAiIsDefaultModelId(id) {
        return /^(default|默认)$/i.test(String(id || '').trim());
    }
    function petAiCleanModelList(models) {
        const seen = Object.create(null);
        return (models || []).filter(function(m) {
            if (!m || !m.id) return false;
            const id = String(m.id).trim();
            if (!id || petAiIsDefaultModelId(id) || seen[id]) return false;
            seen[id] = 1;
            return true;
        });
    }
    function petAiTaskModelRows() {
        return [
            {input: 'petAiModelClassify', btn: 'petAiClassifyModelBtn', menu: 'petAiClassifyModelMenu'},
            {input: 'petAiModelPet', btn: 'petAiModelPetBtn', menu: 'petAiModelPetMenu'}
        ];
    }
    function petAiRenderTaskModelMenus() {
        petAiTaskModelRows().forEach(function(row) {
            const input = document.getElementById(row.input);
            const menu = document.getElementById(row.menu);
            const btn = document.getElementById(row.btn);
            if (!input || !menu) return;
            if (btn && !btn.dataset.modelMenuBound) {
                btn.dataset.modelMenuBound = '1';
                btn.addEventListener('click', function() { petAiRenderTaskModelMenus(); });
            }
            if (!menu.dataset.modelMenuBound) {
                menu.dataset.modelMenuBound = '1';
                menu.addEventListener('click', function(ev) {
                    const item = ev.target && ev.target.closest ? ev.target.closest('[data-model]') : null;
                    if (!item || item.disabled) return;
                    input.value = item.getAttribute('data-model') || '';
                    // 让「使用处」的保存逻辑接住:AI 接口弹窗里的分类模型选择即保存
                    input.dispatchEvent(new Event('change', {bubbles: true}));
                    if (window.bootstrap && bootstrap.Dropdown && btn) {
                        bootstrap.Dropdown.getOrCreateInstance(btn).hide();
                    }
                });
            }
            const cur = (input.value || '').trim();
            menu.textContent = '';
            function addItem(value, label, selected, mark, title) {
                const item = document.createElement('button');
                item.type = 'button';
                item.className = 'dropdown-item small d-flex align-items-center gap-2';
                item.setAttribute('data-model', value);
                const name = document.createElement('span');
                name.textContent = label;
                name.style.cssText = 'min-width:0;flex:1 1 auto;white-space:nowrap;overflow:hidden;text-overflow:ellipsis';
                item.title = title || label;
                item.appendChild(name);
                const tail = document.createElement('span');
                tail.className = 'ms-auto small';
                tail.textContent = selected ? '✓' : (mark || '');
                item.appendChild(tail);
                menu.appendChild(item);
                return item;
            }
            addItem('', '默认（跟随主模型）', !cur, '', '留空 = 跟随上面的默认模型');
            if (!petAiModelList.length) {
                const hint = document.createElement('button');
                hint.type = 'button';
                hint.className = 'dropdown-item small text-muted';
                hint.disabled = true;
                hint.textContent = '（还没有检测到模型，可直接输入模型名）';
                menu.appendChild(hint);
                return;
            }
            petAiModelList.forEach(function(m) {
                const st = petAiModelStatus[m.id];
                const label = m.id + ((m.name && m.name !== m.id) ? (' — ' + m.name) : '');
                const mark = st ? (st.pending ? '⏳' : (st.ok ? '✅' : '❌')) : '';
                const title = st && st.message ? (label + ' · ' + st.message + (st.ms ? (' · ' + st.ms + 'ms') : '')) : label;
                addItem(m.id, label, m.id === cur, mark, title);
            });
        });
    }
    // 使用处(AI 接口 / 宠物设置)刷新模型下拉:先重绘菜单,再按已存地址补模型列表
    window.petAiTaskModelRefresh = function(base) {
        petAiRenderTaskModelMenus();
        petAiPrefetchModels(base);
    };
    function petAiPrefetchModels(base) {
        const b = String(base || '').trim().replace(/\/+$/, '');
        if (!b) { petAiRenderTaskModelMenus(); return; }
        if (petAiModelsSeen[b]) { petAiRenderTaskModelMenus(); return; }
        petAiModelsSeen[b] = true;
        petAiPost(PET_AI_URLS.models, {base_url: b}).then(function(d) {
            if (!d || d.status !== 'ok') {
                petAiModelsSeen[b] = false;
                petAiRenderTaskModelMenus();
                return;
            }
            petAiFillModels(d.models || [], b);
        }).catch(function() {
            petAiModelsSeen[b] = false;
            petAiRenderTaskModelMenus();
        });
    }
    function petAiRenderModels() {
        const menu = document.getElementById('petAiModelMenu');
        if (!menu) return;
        menu.textContent = '';
        const shown = petAiOnlyUsable
            ? petAiModelList.filter(function(m) { return petAiModelStatus[m.id] && petAiModelStatus[m.id].ok; })
            : petAiModelList;
        if (!shown.length) {
            const empty = document.createElement('button');
            empty.type = 'button';
            empty.className = 'dropdown-item small text-muted';
            empty.disabled = true;
            empty.textContent = petAiOnlyUsable
                ? '（这次没有可用模型，点「检测模型」恢复全部）'
                : '（没有检测到模型，先点「检测模型」）';
            menu.appendChild(empty);
            return;
        }
        shown.forEach(function(m) {
            const item = document.createElement('button');
            item.type = 'button';
            item.className = 'dropdown-item small d-flex align-items-center gap-2';
            item.dataset.model = m.id;
            const name = document.createElement('span');
            name.textContent = m.id + ((m.name && m.name !== m.id) ? (' — ' + m.name) : '');
            name.style.cssText = 'min-width:0;flex:1 1 auto;white-space:nowrap;overflow:hidden;text-overflow:ellipsis';
            item.title = m.id;   // 名字被省略号截断时,悬停仍能看到完整模型名
            const mark = document.createElement('span');
            mark.className = 'ms-auto small';
            const st = petAiModelStatus[m.id];
            mark.textContent = st ? (st.pending ? '⏳' : (st.ok ? '✅' : '❌')) : '';
            if (st && st.message) mark.title = st.message + (st.ms ? (' · ' + st.ms + 'ms') : '');
            item.appendChild(name);
            item.appendChild(mark);
            menu.appendChild(item);
        });
        if (petAiOnlyUsable) {   // 别把没能用的模型永久藏死:留一个恢复入口
            const all = document.createElement('button');
            all.type = 'button';
            all.className = 'dropdown-item small text-muted';
            all.dataset.action = 'all';
            all.textContent = '显示全部 ' + petAiModelList.length + ' 个';
            menu.appendChild(all);
        }
    }
    function petAiFillModels(models, base) {
        const cacheBase = String(base || petAiBaseNow() || '').trim().replace(/\/+$/, '');
        petAiModelList = petAiCleanModelList(models);
        petAiModelListBase = cacheBase;
        Object.keys(petAiModelStatus).forEach(function(k) { delete petAiModelStatus[k]; });
        const tb = document.getElementById('petAiTestModelsBtn');
        let ok = 0, done = 0;
        const cache = petAiReadTestCache(cacheBase);
        if (cache) {
            petAiModelList.forEach(function(m) {
                const st = cache.results[m.id];
                if (st) {
                    petAiModelStatus[m.id] = {ok: !!st.ok, message: st.message || '', ms: st.ms || 0};
                    done += 1;
                    if (st.ok) ok += 1;
                }
            });
        }
        const total = petAiModelList.length;
        const full = !!cache && total > 0 && done === total;
        petAiOnlyUsable = !!(full && cache.filtered && ok > 0);
        if (tb) {
            tb.classList.remove('btn-success');
            tb.classList.add('btn-outline-secondary');
            if (full) {
                tb.textContent = '重测全部';
                tb.title = '上次测试于 ' + petAiFmtTime(cache.at) + '，点一下可重测';
                petAiBadgeSet(ok, total, false);
            } else {
                tb.textContent = '测试全部';
                tb.title = '逐个真发一次最小请求，标出哪些模型能用';
                const badge = document.getElementById('petAiTestBadge');
                if (badge) badge.classList.add('d-none');
            }
        }
        petAiRenderModels();
        petAiRenderTaskModelMenus();
        if (full) {
            let msg = '上次测试于 ' + petAiFmtTime(cache.at) + '，结果已存本机，无需重测';
            if (petAiOnlyUsable) msg += '；下拉只显示可用模型';
            petAiModelsHint(msg, ok ? 'text-success' : 'text-danger');
        } else if (cache && done) {
            petAiModelsHint('上次测试可用 ' + ok + '/' + total + '（另有 ' + (total - done) + ' 个模型未测）',
                'text-muted');
        }
        return full ? cache : null;
    }
    // 保存前必须先探活(2026-11-18 用户要求):不可用就禁止落库,别让「已保存」变成假绿。
    // 2026-11-30:刚测通过的接口/模型/Key 组合在 5 分钟内保存直接复用结果,不再复测。
    let petAiSaveSeq = 0;
    function petAiSaveConfig(payload, opts, seq, tested) {
        return petAiPost(opts.url || PET_AI_URLS.config, payload).then(function(d) {
            if (seq !== petAiSaveSeq) return null;
            const hint = document.getElementById('petAiSaveHint');
            const skipped = !!(tested && tested.skipped);
            if (hint) {
                hint.textContent = skipped
                    ? '✓ 已保存（5 分钟内已通过测试，本次未复测）'
                    : '✓ 已保存并通过测试（' + ((tested && tested.latency_ms) || 0) + 'ms）';
                hint.className = 'small mt-1 text-success';
            }
            petAiMarkStatus(d.configured, payload.model, payload.base_url);
            if (payload && payload.api_key && payload.base_url) {
                petAiRememberSavedKeySig(d.base_url || payload.base_url, payload.api_key);
            }
            petAiRenderDiag(d);
            petAiLoadLogs();
            if (petAiModelStatus[payload.model] !== undefined) {
                petAiModelStatus[payload.model] = {
                    ok: true,
                    ms: (tested && tested.latency_ms) || 0,
                    message: skipped ? '保存时跳过复测（5 分钟内已通过）' : '保存时测试通过'
                };
                petAiRenderModels();
            }
            if (opts.onSaved) opts.onSaved(d, tested || {});
            return d;
        }).catch(function(err) {
            if (seq !== petAiSaveSeq) return null;
            const why = (err && err.message) ? err.message : '网络或服务器错误';
            const hint = document.getElementById('petAiSaveHint');
            if (hint) {
                hint.textContent = '✗ 请求失败，未保存：' + why;
                hint.className = 'small mt-1 text-danger';
            }
            petAiModelsHint('保存请求失败，未保存：' + payload.model, 'text-warning');
            if (opts.onFail) opts.onFail();
            return null;
        });
    }
    function petAiTestThenSave(payload, opts) {
        opts = opts || {};
        const seq = ++petAiSaveSeq;
        const hint = document.getElementById('petAiSaveHint');
        function show(text, cls) {
            if (hint) { hint.textContent = text; hint.className = 'small mt-1 ' + (cls || 'text-muted'); }
        }
        // 刚测过且没改地址/模型/Key:直接落库,5 分钟内不重复打同一个接口。
        if (petAiPassedRecently(payload.base_url, payload.model, payload.api_key)) {
            show('✓ 5 分钟内已通过测试，跳过复测，直接保存…', 'text-success');
            petAiModelsHint('5 分钟内已测过当前模型，跳过复测：' + payload.model, 'text-success');
            if (opts.onPass) opts.onPass();
            return petAiSaveConfig(payload, opts, seq, {ok: true, latency_ms: 0, skipped: true});
        }
        // 批量测模型还在跑时不许保存(2026-11-19):31 个模型是串行探活,同一个接口会排队,
        // 这时候当场复测几乎必然超时 —— 用户看到的就是「明明可用,点保存却失败」。
        if (petAiTesting) {
            show('✗ 正在批量测试模型，等它跑完再点保存（同一个接口会排队）', 'text-warning');
            petAiModelsHint('批量测试还没结束，先别保存', 'text-warning');
            return Promise.resolve(null);
        }
        show(opts.testingText || '正在测试接口，通过后才保存…', 'text-muted');
        petAiModelsHint('正在当场复测当前模型：' + payload.model, 'text-muted');
        return petAiPost(PET_AI_URLS.modelTest, {
            base_url: payload.base_url, api_key: payload.api_key, model: payload.model
        }).then(function(t) {
            if (seq !== petAiSaveSeq) return null;   // 又点了别的模型/保存,这次结果作废
            if (!t || t.status !== 'ok' || !t.ok) {
                show('✗ 当场复测没通过，未保存：' + ((t && t.message) || '测试失败'), 'text-danger');
                petAiModelsHint('当前模型复测失败：' + payload.model +
                    '（上面「可用 N/M」是上次批量测试的旧结果，可点「重测全部」刷新）', 'text-warning');
                if (opts.onFail) opts.onFail();
                return null;
            }
            petAiMarkPassed(payload.base_url, payload.model, payload.api_key);
            if (opts.onPass) opts.onPass();
            return petAiSaveConfig(payload, opts, seq, {ok: true, latency_ms: t.latency_ms});
        }).catch(function(err) {
            if (seq !== petAiSaveSeq) return;
            const why = (err && err.message) ? err.message : '网络或服务器错误';
            show('✗ 请求失败，未保存：' + why, 'text-danger');
            petAiModelsHint('当场复测没通过（上面「可用 N/M」是上次批量测试的旧结果）：' + payload.model,
                'text-warning');
            if (opts.onFail) opts.onFail();
        });
    }
    // 换了模型只改输入框、不落库,后端还会拿旧模型去跑「找网站/分类」。
    // 选中即「先测后存」:测不通就不保存,旧配置保持可用。
    function petAiPersistCore() {
        const baseEl = document.getElementById('petAiBase');
        const keyEl = document.getElementById('petAiKey');
        const modelEl = document.getElementById('petAiModel');
        const base = ((baseEl && baseEl.value) || '').trim();
        const model = ((modelEl && modelEl.value) || '').trim();
        if (!base || !model) return;
        petAiTestThenSave({
            base_url: base,
            api_key: (keyEl && keyEl.value) || '',
            model: model,
            endpoint_id: petAiEndpointId || 0
        }, {
            url: PET_AI_URLS.aiConfig,
            testingText: '正在测试所选模型，通过后自动保存…'
        });
    }
    let petAiTesting = false;
    function petAiTestAll() {
        const btn = document.getElementById('petAiTestModelsBtn');
        const baseEl = document.getElementById('petAiBase');
        const base = ((baseEl && baseEl.value) || '').trim().replace(/\/+$/, '');
        if (!/^https?:\/\//i.test(base)) {
            petAiModelsHint('先填接口地址（http:// 或 https://）', 'text-danger');
            return;
        }
        if (!petAiModelList.length) {
            petAiModelsHint('先点「检测模型」拿到模型列表', 'text-danger');
            return;
        }
        // 地址已经换过但列表还是旧接口的:先重测前先拉新列表,别拿旧模型去发请求。
        if (petAiModelListBase && base !== petAiModelListBase) {
            petAiModelsHint('接口地址已改变，正在重新检测模型…', 'text-muted');
            petAiDetectModels(true);
            return;
        }
        if (petAiTesting) return;
        petAiTesting = true;
        if (btn) { btn.disabled = true; btn.textContent = '测试中…'; }
        petAiBadgeSet(0, 0, true);
        petAiOnlyUsable = false;   // 测试过程中先显示全量,边测边看
        Object.keys(petAiModelStatus).forEach(function(k) { delete petAiModelStatus[k]; });
        petAiRenderModels();
        let i = 0, okCount = 0, stoppedMsg = '';
        const key = (document.getElementById('petAiKey') || {}).value || '';
        function next() {
            if (i >= petAiModelList.length || stoppedMsg) {
                petAiTesting = false;
                const total = petAiModelList.length;
                const complete = !stoppedMsg && i >= total;
                petAiOnlyUsable = complete && okCount > 0;   // 被限流中途停止时不藏起未测模型
                if (btn) {
                    btn.disabled = false;
                    btn.textContent = complete ? '重测全部' : '测试全部';
                }
                petAiBadgeSet(okCount, total, false);
                petAiRenderModels();
                petAiWriteTestCache(complete);   // 存 localStorage:下次打开直接恢复,不用重测
                const cur = (document.getElementById('petAiModel') || {}).value || '';
                const curSt = petAiModelStatus[cur];
                if (stoppedMsg) {
                    const stopMsg = '已停止后续测试：' + stoppedMsg + '（已测 ' + i + '/' + total
                        + '，可用 ' + okCount + '）';
                    petAiModelsHint(stopMsg, 'text-warning');
                    if (typeof showToast === 'function') {
                        showToast('检测到限流/冷却，已停止后续测试');
                    }
                    return;
                }
                let msg = '测试完成：可用 ' + okCount + '/' + total + '（结果已存本机，下次无需重测）';
                if (petAiOnlyUsable) msg += '，下拉已只显示可用模型（点「检测模型」恢复全部）';
                if (curSt && curSt.ok === false) msg += '；当前填的 ' + cur + ' 不可用，请从下拉改选';
                petAiModelsHint(msg, (curSt && curSt.ok === false) ? 'text-warning' : (okCount ? 'text-success' : 'text-danger'));
                if (typeof showToast === 'function') {
                    showToast(petAiOnlyUsable
                        ? ('测试完成：可用 ' + okCount + '/' + total + '，下拉已替换为可用模型')
                        : ('测试完成：可用 ' + okCount + '/' + total + '，没有可用模型'));
                }
                return;
            }
            const m = petAiModelList[i];
            i += 1;
            petAiModelStatus[m.id] = {pending: true};
            petAiRenderModels();
            petAiModelsHint('测试中 ' + i + '/' + petAiModelList.length + '：' + m.id, 'text-muted');
            petAiPost(PET_AI_URLS.modelTest, {base_url: base, api_key: key, model: m.id})
                .then(function(d) {
                    if (d && d.status === 'ok' && d.ok) {
                        petAiModelStatus[m.id] = {ok: true, ms: d.latency_ms, message: d.message || '可用'};
                        petAiMarkPassed(base, m.id, key);
                        okCount += 1;
                    } else {
                        petAiModelStatus[m.id] = {ok: false, ms: d && d.latency_ms,
                                                  message: (d && d.message) || '不可用'};
                        if (d && d.stop_batch) stoppedMsg = (d.message || '触发限流冷却');
                    }
                }).catch(function() {
                    petAiModelStatus[m.id] = {ok: false, message: '请求失败'};
                }).then(function() {
                    petAiWriteTestCache(false);   // 每测完一个就落盘,中途关页面也不白测
                    next();
                });
        }
        next();
    }
    function petAiDetectModels(force) {
        const baseEl = document.getElementById('petAiBase');
        const modelEl = document.getElementById('petAiModel');
        const btn = document.getElementById('petAiModelsBtn');
        if (!baseEl || !modelEl || !PET_AI_URLS.models) return;
        const base = (baseEl.value || '').trim().replace(/\/+$/, '');
        if (!/^https?:\/\//i.test(base)) {
            petAiModelsHint('接口地址要以 http:// 或 https:// 开头', 'text-danger');
            return;
        }
        if (!force && petAiModelsSeen[base]) return;
        petAiModelsSeen[base] = true;
        petAiModelsHint('检测中…', 'text-muted');
        if (btn) btn.disabled = true;
        petAiPost(PET_AI_URLS.models, {
            base_url: base,
            api_key: (document.getElementById('petAiKey') || {}).value || ''
        }).then(function(d) {
            if (btn) btn.disabled = false;
            if (!d || d.status !== 'ok') {
                petAiModelsSeen[base] = false;          // 失败允许下次重试
                petAiModelsHint((d && d.message) || '检测失败', 'text-danger');
                return;
            }
            const models = d.models || [];
            const prevListBase = petAiModelListBase;
            const restored = petAiFillModels(models, base);
            const curModel = (modelEl.value || '').trim();
            const modelIds = models.map(function(m) { return String(m.id || '').trim(); });
            const switchedList = !!prevListBase && prevListBase !== base;
            let autoMsg = '';
            if (models.length && (!curModel || ((switchedList || base !== petAiSavedBase)
                    && modelIds.indexOf(curModel) < 0))) {
                const auto = models.filter(function(m) { return /^auto\//.test(m.id); })[0];
                const nextModel = (auto || models[0]).id;
                if (nextModel && nextModel !== curModel) {
                    modelEl.value = nextModel;   // 换接口后旧模型名不再是有效项,自动落到新接口的可用模型
                    autoMsg = curModel
                        ? ('接口已切换，旧模型 ' + curModel + ' 不在新列表，已改为 ' + nextModel + '（点「保存」生效）')
                        : ('已自动选择模型 ' + nextModel + '（点「保存」生效）');
                }
            }
            if (!restored) {
                petAiModelsHint(models.length
                    ? ('检测到 ' + models.length + ' 个模型，点 ▾ 可看全部' + (autoMsg ? '；' + autoMsg : ''))
                    : '接口没返回模型，手动填模型名即可', models.length ? 'text-success' : 'text-muted');
            } else if (autoMsg) {
                petAiModelsHint(autoMsg, 'text-success');
            }
        }).catch(function() {
            if (btn) btn.disabled = false;
            petAiModelsSeen[base] = false;
            petAiModelsHint('检测失败，检查接口是否在运行', 'text-danger');
        });
    }
    function petAiIsEn() {
        try { return !!(window.NavI18n && window.NavI18n.getLang && window.NavI18n.getLang() === 'en'); }
        catch (e) { return false; }
    }
    function petAiT(zh, en) { return petAiIsEn() ? en : zh; }
    function petAiClassifySay(text, cls) {
        const el = document.getElementById('navAiClassifyHint');
        if (!el) return;
        el.textContent = text;
        el.className = 'small ' + (cls || 'text-muted');
    }
    function petAiClassifyHintPaint(model) {
        const v = String(model || '').trim();
        petAiClassifySay(v
            ? petAiT('当前：分类用 ' + v, 'Current: classify with ' + v)
            : petAiT('只影响 AI 分类与单站推荐，留空 = 跟随默认模型；建议选低温、稳定的模型。',
                     'Only affects AI classification and single-site suggestions; blank = follow the default model. A stable low-temperature model works best.'));
    }
    (function bindPetAiClassifyModel() {
        const mc = document.getElementById('petAiModelClassify');
        if (!mc || mc.dataset.classifyBound) return;
        mc.dataset.classifyBound = '1';
        mc.addEventListener('change', function () {
            const input = this;
            const value = String(input.value || '').trim();
            petAiClassifySay(petAiT('正在保存分类模型…', 'Saving classification model…'));
            petAiPost(PET_AI_URLS.config, {model_classify: value}).then(function(d) {
                if (!d || d.status !== 'ok') throw new Error((d && d.message) || petAiT('保存失败', 'Save failed'));
                petAiClassifySay(value
                    ? petAiT('✓ 已保存：分类用 ' + value, '✓ Saved: classify with ' + value)
                    : petAiT('✓ 已保存：分类跟随默认模型', '✓ Saved: classify follows the default model'), 'text-success');
                if (showToast) showToast(value
                    ? petAiT('分类模型已保存：' + value, 'Classification model saved: ' + value)
                    : petAiT('分类模型已恢复为默认', 'Classification model reset to default'));
            }).catch(function(err) {
                petAiClassifySay(petAiT('✗ 分类模型没保存：', '✗ Failed to save classification model: ')
                    + ((err && err.message) || petAiT('网络错误', 'Network error')), 'text-danger');
            });
        });
    })();
    window.petAiOpen = function() {
        const m = document.getElementById('petAiModal');
        bootstrap.Modal.getOrCreateInstance(m).show();
        petAiFetch(PET_AI_URLS.config, null, 15000).then(r => r.json()).then(function(d) {
            petAiMarkStatus(d.configured, d.model, d.base_url);
            document.getElementById('petAiBase').value = d.base_url || '';
            document.getElementById('petAiModel').value = d.model || '';
            const keyEl = document.getElementById('petAiKey');
            if (keyEl) keyEl.value = '';
            const mc = document.getElementById('petAiModelClassify');
            if (mc) mc.value = d.model_classify || '';
            petAiClassifyHintPaint(d.model_classify);
            const mp = document.getElementById('petAiModelPet');
            if (mp) mp.value = d.model_pet || '';
            petAiRenderTaskModelMenus();
            document.getElementById('petAiPersona').value = d.persona || '';
            document.getElementById('petAiRounds').value = (d.memory_rounds == null ? 5 : d.memory_rounds);
            document.getElementById('petAiWhisperOn').checked = window.navStorageGet('navPetAiWhisper') === '1';
            petAiRenderDiag(d);
            petAiLoadLogs();
            petAiRefreshEndpoints();   // 档案列表从 aiConfig 取(pet 配置接口不带 endpoints)
            if (d.base_url) petAiDetectModels(false);   // 打开就把列表备好,点 ▾ 立刻能选
        });
    };
    (function() {
        const saveBtn = document.getElementById('petAiSaveBtn');
        if (!saveBtn) return;
        saveBtn.addEventListener('click', function() {
            const oldText = saveBtn.textContent;
            const hint = document.getElementById('petAiSaveHint');
            const baseEl = document.getElementById('petAiBase');
            const keyEl = document.getElementById('petAiKey');
            const modelEl = document.getElementById('petAiModel');
            const base = ((baseEl && baseEl.value) || '').trim();
            const model = ((modelEl && modelEl.value) || '').trim();
            function resetBtn() { saveBtn.disabled = false; saveBtn.textContent = oldText || '保存'; }
            function showHint(text, cls) {
                if (hint) { hint.textContent = text; hint.className = 'small mt-1 ' + (cls || 'text-muted'); }
            }
            if (!/^https?:\/\//i.test(base)) {
                showHint('✗ 先填正确的接口地址（http:// 或 https://）', 'text-danger');
                return;
            }
            if (!model) {
                showHint('✗ 先填模型名（可从模型框右侧 ▾ 选）', 'text-danger');
                return;
            }
            saveBtn.disabled = true;
            saveBtn.textContent = '测试中…';
            petAiTestThenSave({
                base_url: base,
                api_key: (keyEl && keyEl.value) || '',
                model: model,
                endpoint_id: petAiEndpointId || 0
            }, {
                url: PET_AI_URLS.config,
                testingText: '正在测试接口，通过后才保存…',
                onPass: function() { saveBtn.textContent = '保存中…'; },
                onFail: resetBtn,
                onSaved: function(d, t) {
                    resetBtn();
                    if (keyEl) keyEl.value = '';
                    if (d && d.status === 'ok') {
                        petAiSetEndpoints(d.endpoints || [], d.api_key_hint || '', d.base_url || '');
                    }
                    if (window.showToast) showToast('AI 接口已接上（测试通过），找网站和桌宠都能用了');
                }
            });
        });
        const testCurBtn = document.getElementById('petAiTestCurrentBtn');
        if (testCurBtn) testCurBtn.addEventListener('click', function() {
            const base = ((document.getElementById('petAiBase') || {}).value || '').trim();
            const model = ((document.getElementById('petAiModel') || {}).value || '').trim();
            const key = ((document.getElementById('petAiKey') || {}).value || '');
            if (!/^https?:\/\//i.test(base) || !model) {
                petAiModelsHint('先填接口地址和模型名再测', 'text-warning');
                return;
            }
            const old = testCurBtn.textContent;
            testCurBtn.disabled = true;
            testCurBtn.textContent = '测试中…';
            petAiModelsHint('正在测试当前模型：' + model, 'text-muted');
            petAiPost(PET_AI_URLS.modelTest, {base_url: base, api_key: key, model: model}).then(function(d) {
                testCurBtn.disabled = false;
                testCurBtn.textContent = old || '测当前模型';
                if (d && d.status === 'ok' && d.ok) {
                    petAiMarkPassed(base, model, key);
                    petAiModelsHint('✓ 当前模型可用（' + (d.latency_ms || 0) + 'ms）：' + model, 'text-success');
                } else {
                    petAiModelsHint('✗ 当前模型不可用：' + ((d && d.message) || '测试失败'), 'text-warning');
                }
                petAiRefreshStatus();   // 探活结果已落库,顺手把「上次可用/不可用」那行刷新
                petAiLoadLogs();
            }).catch(function() {
                testCurBtn.disabled = false;
                testCurBtn.textContent = old || '测当前模型';
                petAiModelsHint('✗ 当前模型测试请求失败', 'text-warning');
            });
        });
        document.getElementById('petAiWhisperOn').addEventListener('change', function() {
            try { localStorage.setItem('navPetAiWhisper', this.checked ? '1' : '0'); } catch (e) {}
        });
        document.getElementById('petAiBalanceBtn').addEventListener('click', function() { petAiBalance(); });
        const logBtn = document.getElementById('petAiLogBtn');
        if (logBtn) logBtn.addEventListener('click', petAiLoadLogs);
        const baseEl = document.getElementById('petAiBase');
        if (baseEl) baseEl.addEventListener('change', function() {
            petAiSyncEndpointSelection();
            petAiDetectModels(true);
        });
        const modelsBtn = document.getElementById('petAiModelsBtn');
        if (modelsBtn) modelsBtn.addEventListener('click', function() { petAiDetectModels(true); });
        const testModelsBtn = document.getElementById('petAiTestModelsBtn');
        if (testModelsBtn) testModelsBtn.addEventListener('click', function() {
            if (petAiTesting) return;
            if (!petAiModelList.length) { petAiTestAll(); return; }
            const n = petAiModelList.length;
            const ask = (typeof navConfirm === 'function')
                ? navConfirm({
                    title: '测试全部 ' + n + ' 个模型？',
                    body: '会逐个向接口发一次最小请求；若有免费池冷却，遇到限流会自动停止后续测试。',
                    confirmLabel: '开始测试'
                })
                : Promise.resolve(true);
            ask.then(function(ok) { if (ok) petAiTestAll(); });
        });
        const modelMenu = document.getElementById('petAiModelMenu');
        if (modelMenu) modelMenu.addEventListener('click', function(ev) {
            const item = ev.target.closest('.dropdown-item');
            if (!item) return;
            if (item.dataset.action === 'all') {
                petAiOnlyUsable = false;
                petAiRenderModels();
                // 用户主动「显示全部」= 下次打开也别再只显示可用项
                const full = petAiModelList.length && petAiModelList.every(function(m) {
                    const st = petAiModelStatus[m.id];
                    return st && !st.pending;
                });
                petAiWriteTestCache(full);
                return;
            }
            if (!item.dataset.model) return;
            document.getElementById('petAiModel').value = item.dataset.model;
            petAiPersistCore();   // 选中即落库,别让「找网站/分类」还在用旧模型
        });
        const modelEl = document.getElementById('petAiModel');
        if (modelEl) modelEl.addEventListener('change', function() { petAiPersistCore(); });
    })();
    // 聊天输入气泡(dsh-pet shared/chat 思路:单行输入贴着宠物,Enter 发送,Esc/点外关闭)
    function petAiQuickOpen() {
        if (window.NAV_GUEST_MODE && !(window.navGuestAi && window.navGuestAi.configured())) {
            petSay('先填本机接口和模型,我才能聊天~ 点「AI 接口」', 3600);
            if (window.openGuestLocalAiPanel) window.openGuestLocalAiPanel();
            return;
        }
        if (!window.NAV_GUEST_MODE && petAiReady === false) {
            petSay('我的大脑还没接上呢,点顶栏「AI 接口」配置一下~', 3400);
            petBeep('pick');
            return;
        }
        let box = document.getElementById('navPetChatBox');
        const pet = document.getElementById('navPet');
        if (!box) {
            box = document.createElement('div');
            box.id = 'navPetChatBox';
            box.style.cssText = 'position:fixed;z-index:1040;display:none;gap:6px;align-items:center;' +
                'background:var(--bs-body-bg);border:1px solid var(--bs-border-color);border-radius:12px;' +
                'padding:6px 8px;box-shadow:0 6px 24px rgba(0,0,0,.18);max-width:380px';
            const input = document.createElement('input');
            input.id = 'navPetChatInput';
            input.maxLength = 2000;
            input.placeholder = '立即回复：跟小鲸鱼说点什么…（Enter 发送）';
            input.className = 'form-control form-control-sm';
            input.style.border = 'none';
            input.style.boxShadow = 'none';
            input.style.background = 'transparent';
            input.style.color = 'var(--bs-body-color)';
            const send = document.createElement('button');
            send.type = 'button';
            send.textContent = '发送';
            send.className = 'btn btn-sm btn-success';
            const expand = document.createElement('button');
            expand.type = 'button';
            expand.id = 'navPetChatExpand';
            expand.textContent = '聊天窗口';
            expand.title = '打开微信式聊天窗口';
            expand.className = 'btn btn-sm btn-outline-secondary';
            input.style.flex = '1 1 100px';
            input.style.minWidth = '0';
            box.appendChild(input); box.appendChild(send); box.appendChild(expand);
            document.body.appendChild(box);
            box.addEventListener('keydown', function(ev) {
                if (ev.isComposing || ev.keyCode === 229) return;   // 输入法选字回车别抢发送
                if (ev.key === 'Enter') { ev.preventDefault(); petAiChatSend(); }
                else if (ev.key === 'Escape') { petAiChatClose(); }
            });
            box.addEventListener('click', function(ev) { ev.stopPropagation(); });
            send.addEventListener('click', petAiChatSend);
            expand.addEventListener('click', function(ev) {
                ev.stopPropagation();
                petAiChatClose();
                petChatWindowOpen();
            });
        }
        const pr = pet ? pet.getBoundingClientRect() : {left: 40, top: window.innerHeight * .6, width: 100, height: 80};
        box.style.display = 'flex';
        box.style.left = Math.max(8, Math.min(pr.left - 60, window.innerWidth - 400)) + 'px';
        box.style.top = Math.max(56, pr.top - 52) + 'px';
        const inp = document.getElementById('navPetChatInput');
        inp.value = '';
        setTimeout(function() { inp.focus(); }, 50);
    }
    window.petAiQuickOpen = petAiQuickOpen;
    window.petAiChatClose = function() {
        const box = document.getElementById('navPetChatBox');
        if (box) box.style.display = 'none';
    };
    document.addEventListener('click', function(ev) {
        const box = document.getElementById('navPetChatBox');
        if (box && box.style.display !== 'none' && !box.contains(ev.target)) petAiChatClose();
    });
    function petAiChatSend() {
        const inp = document.getElementById('navPetChatInput');
        const text = (inp && inp.value || '').trim();
        if (!text || petAiBusy) return;
        // 命令表情:以 / 开头的指令直接触发动作,不发网络请求(蒸馏 dsh-pet command-faces)
        if (text.charAt(0) === '/' && petCommand(text)) {
            inp.value = '';
            petAiChatClose();
            return;
        }
        petAiBusy = true;
        inp.value = '';
        petAiChatClose();
        petPlayByName(PET_POOL.work[0]);       // 思考冒泡
        petSay('让我想想…', 8000);
        const quickChatReq = (window.NAV_GUEST_MODE && window.navGuestAi)
            ? window.navGuestAi.chat(text, petChatHistory)
            : petAiPost(PET_AI_URLS.chat, {text: text});
        quickChatReq.then(function(d) {
            petAiBusy = false;
            if (d.status === 'ok') {
                petAiReady = true;
                window.navPetState('happy');
                petSay(d.reply, Math.max(4000, Math.min(12000, d.reply.length * 120)));
                if (d.meme) petMeme(d.meme);
                petBeep('greet');
            } else {
                if (d.configured === false) petAiReady = false;
                petSay(d.message || '我走神了,再说一遍好不好', 4200);
            }
        }).catch(function() {
            petAiBusy = false;
            petSay('网络好像不太顺,等下再聊', 3200);
        });
    }
    // ===== 微信式聊天窗口(2026-11-18):和快捷气泡并存 =====
    const PET_CHAT_LS = 'navPetChatHistoryV1', PET_CHAT_MODE_LS = 'navPetChatMode';
    const PET_CHAT_POS_LS = 'navPetChatPosV2', PET_CHAT_QUICK_DEF = [
        ['random', '🎲 随机站'], ['search', '🔎 搜站'], ['stats', '📊 站点统计'],
        ['ai-find', '🤖 AI 找站'], ['ai-classify', '🏷 AI 分类']
    ];
    let petChatHistory = (function() {
        try {
            const a = JSON.parse(window.navStorageGet(PET_CHAT_LS) || '[]');
            return Array.isArray(a) ? a.slice(-40) : [];
        } catch (e) { return []; }
    })();
    let petChatPendingAction = '', petChatWinBusy = false;
    function petChatSaveHistory() {
        try { localStorage.setItem(PET_CHAT_LS, JSON.stringify(petChatHistory.slice(-40))); } catch (e) {}
    }
    function petChatScroll() {
        const box = document.getElementById('navPetChatMsgs');
        if (box) box.scrollTop = box.scrollHeight;
    }
    function petChatTyping(show) {
        const box = document.getElementById('navPetChatMsgs');
        if (!box) return;
        const old = document.getElementById('navPetChatTyping');
        if (old) old.remove();
        if (show) {
            const t = document.createElement('div');
            t.id = 'navPetChatTyping';
            t.className = 'nav-pet-msg system';
            t.textContent = '小鲸鱼正在输入…';
            box.appendChild(t);
            petChatScroll();
        }
    }
    function petChatRender() {
        const box = document.getElementById('navPetChatMsgs');
        if (!box) return;
        box.textContent = '';
        if (!petChatHistory.length) {
            const empty = document.createElement('div');
            empty.className = 'nav-pet-msg system';
            empty.textContent = '点下面的快捷操作，或直接问我在找什么站。';
            box.appendChild(empty);
            return;
        }
        // 两个显示开关在宠物设置「💬 聊天」页签里,默认:思考显示、复制按钮不显示(2026-11-19)
        const showReasoning = window.navStorageGet('navPetChatReasoning') !== '0';
        const showCopy = window.navStorageGet('navPetChatCopy') === '1';
        petChatHistory.forEach(function(m) {
            const div = document.createElement('div');
            div.className = 'nav-pet-msg ' + (m.role === 'user' ? 'user' : (m.role === 'system' ? 'system' : 'pet'));
            div.textContent = m.text || '';
            if (m.links && m.links.length) {
                const wrap = document.createElement('div');
                wrap.className = 'nav-pet-msg-links';
                m.links.forEach(function(l) {
                    if (!/^https?:\/\//i.test(l.url || '')) return;
                    const a = document.createElement('a');
                    a.href = l.url;
                    a.target = '_blank';
                    a.rel = 'noopener noreferrer';
                    a.textContent = '↗ ' + (l.name || l.url);
                    wrap.appendChild(a);
                });
                if (wrap.children.length) div.appendChild(wrap);
            }
            if (showReasoning) {
                const think = petChatThinkBlock(m.reasoning);
                if (think) div.appendChild(think);
            }
            const metaLine = petChatMetaLine(m);
            if (metaLine) div.appendChild(metaLine);
            if (m.role === 'pet' && showCopy) {
                const actions = document.createElement('div');
                actions.className = 'nav-pet-msg-actions';
                if (m.text) {
                    const copyReply = document.createElement('button');
                    copyReply.type = 'button';
                    copyReply.className = 'nav-pet-msg-copy';
                    copyReply.textContent = '复制回复';
                    copyReply.addEventListener('click', function() {
                        petCopyText(m.text).then(function(ok) {
                            copyReply.textContent = ok ? '已复制' : '复制失败';
                            setTimeout(() => copyReply.textContent = '复制回复', 1400);
                        });
                    });
                    actions.appendChild(copyReply);
                }
                if (m.reasoning && showReasoning) {
                    const copyThink = document.createElement('button');
                    copyThink.type = 'button';
                    copyThink.className = 'nav-pet-msg-copy';
                    copyThink.textContent = '复制思考';
                    copyThink.addEventListener('click', function() {
                        petCopyText(m.reasoning).then(function(ok) {
                            copyThink.textContent = ok ? '已复制' : '复制失败';
                            setTimeout(() => copyThink.textContent = '复制思考', 1400);
                        });
                    });
                    actions.appendChild(copyThink);
                }
                if (actions.children.length) div.appendChild(actions);
            }
            box.appendChild(div);
        });
        petChatScroll();
    }
    function petChatMetaLine(m) {
        const meta = m.meta || {};
        const parts = [];
        if (meta.model) parts.push(String(meta.model));
        if (typeof meta.elapsed_ms === 'number' && isFinite(meta.elapsed_ms)) {
            parts.push(meta.elapsed_ms >= 1000 ? (meta.elapsed_ms / 1000).toFixed(1) + 's' : meta.elapsed_ms + 'ms');
        }
        if (meta.source) parts.push(String(meta.source));
        if (meta.degraded) parts.push('兜底语料');
        if (!parts.length) return null;
        const line = document.createElement('div');
        line.className = 'nav-pet-msg-meta';
        line.textContent = parts.join(' · ');
        return line;
    }
    function petChatThinkBlock(reasoning) {
        reasoning = String(reasoning || '').trim();
        if (!reasoning) return null;
        const wrap = document.createElement('div');
        wrap.className = 'nav-pet-think';
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'nav-pet-think-toggle';
        btn.setAttribute('aria-expanded', 'false');
        const label = document.createElement('span');
        label.textContent = '思考详情';
        const chev = document.createElement('span');
        chev.className = 'nav-pet-think-chev';
        chev.textContent = '›';
        btn.appendChild(label);
        btn.appendChild(chev);
        const detail = document.createElement('div');
        detail.className = 'nav-pet-think-detail';
        detail.hidden = true;
        detail.textContent = reasoning;
        btn.addEventListener('click', function() {
            const open = wrap.classList.toggle('open');
            btn.classList.toggle('open', open);
            btn.setAttribute('aria-expanded', String(open));
            detail.hidden = !open;
        });
        wrap.appendChild(btn);
        wrap.appendChild(detail);
        return wrap;
    }
    function petChatAppend(role, text, links, save, reasoning, meta) {
        petChatHistory.push({role: role, text: String(text || ''), links: links || [],
                             reasoning: String(reasoning || ''), meta: meta || {}});
        if (save !== false) petChatSaveHistory();
        petChatRender();
    }
    function petCopyText(text) {
        text = String(text || '');
        if (!text) return Promise.resolve(false);
        if (navigator.clipboard && navigator.clipboard.writeText) {
            return navigator.clipboard.writeText(text).then(() => true).catch(() => petCopyFallback(text));
        }
        return Promise.resolve(petCopyFallback(text));
    }
    function petCopyFallback(text) {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed'; ta.style.opacity = '0';
        document.body.appendChild(ta); ta.select();
        let ok = false;
        try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
        ta.remove();
        return ok;
    }
    function petChatModePaint() {
        const win = document.getElementById('navPetChatWin');
        if (!win) return;
        const m = window.navStorageGet(PET_CHAT_MODE_LS) || 'quick';
        win.querySelectorAll('[data-chat-mode]').forEach(function(b) {
            b.classList.toggle('active', b.dataset.chatMode === m);
        });
    }
    let petChatDragAbort = null;   // 关闭/让位时也能收掉进行中的标题栏拖拽(2026-12-26)
    let petChatGripAbort = null;   // 同上:右下角缩放
    function petChatBuild() {
        if (document.getElementById('navPetChatWin')) return;
        const win = document.createElement('div');
        win.id = 'navPetChatWin';
        win.innerHTML =
            '<div class="nav-pet-chat-head" id="navPetChatDrag">' +
            '<span class="nav-pet-chat-avatar" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none">'
            + '<path d="M2.6 13.4c0-2.9 2.3-5.2 5.2-5.2h6.4c2.9 0 5.2 2 5.7 4.6l.4 2.1-2.1-.6c-.7-.2-1.5 0-2 .5l-1 1c-.5.5-1.2.8-1.9.8H7.8c-2.9 0-5.2-2.3-5.2-5.2z" fill="#38bdf8" stroke="#0f172a" stroke-width="1.5" stroke-linejoin="round"/>'
            + '<circle cx="8.2" cy="12" r=".95" fill="#0f172a"/>'
            + '<path d="M12.2 11.2c1 .3 1.7 1 2 2" stroke="#0284c7" stroke-width="1" stroke-linecap="round"/>'
            + '<path d="M16.6 8.6c.6-1.2 1.8-1.7 3-1.3" stroke="#0f172a" stroke-width="1.2" stroke-linecap="round"/>'
            + '</svg></span>' +
            '<div><div class="nav-pet-chat-title">小鲸鱼</div>' +
            '<div class="nav-pet-chat-sub" id="navPetChatSub">AI 桌宠</div></div>' +
            '<div class="nav-pet-chat-headbtns">' +
            '<button type="button" id="navPetChatGear" title="聊天设置"><i class="fas fa-gear"></i></button>' +
            '<button type="button" id="navPetChatClose" title="关闭"><i class="fas fa-xmark"></i></button></div></div>' +
            '<div id="navPetChatSetPop">' +
            '<div class="nav-pet-set-row"><b>点桌宠默认打开</b></div>' +
            '<div class="nav-pet-set-row"><button type="button" data-chat-mode="quick">快捷气泡</button>' +
            '<button type="button" data-chat-mode="window">聊天窗口</button></div>' +
            '<div class="nav-pet-set-sep"></div>' +
            '<div class="nav-pet-set-row"><button type="button" id="navPetChatClear">清空聊天记录</button>' +
            '<button type="button" id="navPetChatOpenSet">宠物设置…</button>' +
            '<button type="button" id="navPetChatOpenAi">AI 接口…</button></div></div>' +
            '<div id="navPetChatMsgs"></div><div id="navPetChatQuick"></div>' +
            '<div id="navPetChatCompose"><textarea id="navPetChatText" rows="1" maxlength="2000" ' +
            'placeholder="跟小鲸鱼聊聊，或点上面的快捷操作…"></textarea>' +
            '<button type="button" id="navPetChatWinSend">发送</button></div>' +
            '<div class="nav-pet-resize-grip" id="navPetChatGrip" title="拖动调整聊天窗口大小"></div>';
        document.body.appendChild(win);
        const quick = document.getElementById('navPetChatQuick');
        PET_CHAT_QUICK_DEF.forEach(function(item) {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'nav-pet-qbtn';
            b.dataset.quick = item[0];
            b.textContent = item[1];
            quick.appendChild(b);
        });
        function modeActive() {
            petChatModePaint();
        }
        modeActive();
        document.getElementById('navPetChatGear').addEventListener('click', function(ev) {
            ev.stopPropagation();
            document.getElementById('navPetChatSetPop').classList.toggle('show');
        });
        document.getElementById('navPetChatClose').addEventListener('click', petChatWindowClose);
        document.getElementById('navPetChatOpenSet').addEventListener('click', function() {
            // 让位 + 返场:设置弹窗自己会触发 show.bs.modal → 聊天窗临时收起,
            // 关掉设置后由 hidden.bs.modal 放回来(2026-11-19 修「两窗叠在一起」)。
            document.getElementById('navPetChatSetPop').classList.remove('show');
            bootstrap.Modal.getOrCreateInstance(petSetModal).show();
        });
        document.getElementById('navPetChatOpenAi').addEventListener('click', function() {
            // 同样让位而不是永久关:关掉 AI 接口弹窗后聊天窗自己回来(2026-11-19)
            document.getElementById('navPetChatSetPop').classList.remove('show');
            petChatSuspendForModal();
            if (window.NAV_GUEST_MODE && window.openGuestLocalAiPanel) window.openGuestLocalAiPanel();
            else if (window.petAiOpen) window.petAiOpen();
            else { petChatSuspended = false; petChatWindowOpen(); }
        });
        document.getElementById('navPetChatClear').addEventListener('click', function() {
            petChatHistory = [];
            petChatSaveHistory();
            petChatRender();
            petChatAppend('system', '聊天记录已清空', [], true);
            document.getElementById('navPetChatSetPop').classList.remove('show');
        });
        win.querySelectorAll('[data-chat-mode]').forEach(function(b) {
            b.addEventListener('click', function() {
                try { localStorage.setItem(PET_CHAT_MODE_LS, b.dataset.chatMode); } catch (e) {}
                modeActive();
            });
        });
        quick.addEventListener('click', function(ev) {
            const b = ev.target.closest('[data-quick]');
            if (!b) return;
            const id = b.dataset.quick;
            const chatInp = document.getElementById('navPetChatText');
            if (id === 'search') {
                petChatPendingAction = 'search';
                chatInp.placeholder = '输入要搜的站点关键词，回车搜索…';
                chatInp.focus();
                return;
            }
            petChatPendingAction = '';   // 点别的快捷项要离开「搜站输入」态,别让下一句被当关键词搜掉
            chatInp.placeholder = '跟小鲸鱼聊聊，或点上面的快捷操作…';
            if (id === 'ai-find') {
                petChatAppend('system', '已打开「AI 找网站」', [], true);
                petChatWindowClose();
                if (window.NAV_GUEST_MODE && window.navGuestAi) window.navGuestAi.openFind();
                else if (window.navAiOpen) window.navAiOpen();
                return;
            }
            if (id === 'ai-classify') {
                petChatAppend('system', '已打开「AI 分类」', [], true);
                petChatWindowClose();
                if (window.NAV_GUEST_MODE && window.navGuestAi) window.navGuestAi.openClassify();
                else if (window.navAiClassifyOpen) window.navAiClassifyOpen();
                return;
            }
            petChatQuickSend(id, '');
        });
        const send = document.getElementById('navPetChatWinSend');
        const inp = document.getElementById('navPetChatText');
        send.addEventListener('click', petChatWindowSend);
        inp.addEventListener('keydown', function(ev) {
            if (ev.isComposing || ev.keyCode === 229) return;   // 中文输入法选字回车不要提前发送
            if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); petChatWindowSend(); }
        });
        // 标题栏拖动
        const head = document.getElementById('navPetChatDrag');
        let drag = null;
        function holdChatDragCursor() {
            if (typeof petDragHold === 'function') petDragHold();
            else document.body.classList.add('nav-pet-dragging');
        }
        function releaseChatDragCursor() {
            if (typeof petDragRelease === 'function') petDragRelease();
            else document.body.classList.remove('nav-pet-dragging');
        }
        function onChatDragMove(ev) {
            if (!drag || ev.pointerId !== drag.id) return;
            win.style.left = Math.max(8, Math.min(window.innerWidth - win.offsetWidth - 8,
                drag.l + ev.clientX - drag.x)) + 'px';
            win.style.top = Math.max(48, Math.min(window.innerHeight - 40,
                drag.t + ev.clientY - drag.y)) + 'px';
        }
        function onChatDragLoss() {
            if (drag) onChatDragEnd();
        }
        function onChatDragVisibility() {
            if (document.hidden && drag) onChatDragEnd();
        }
        function onChatDragEnd(ev) {
            if (!drag || (ev && ev.pointerId !== undefined && ev.pointerId !== drag.id)) return;
            document.removeEventListener('pointermove', onChatDragMove);
            document.removeEventListener('pointerup', onChatDragEnd);
            document.removeEventListener('pointercancel', onChatDragEnd);
            window.removeEventListener('blur', onChatDragLoss);
            document.removeEventListener('visibilitychange', onChatDragVisibility);
            releaseChatDragCursor();
            drag = null;
            petChatSavePos();
        }
        petChatDragAbort = function () { if (drag) onChatDragEnd(); };
        head.addEventListener('lostpointercapture', function () { if (drag) onChatDragEnd(); });
        head.addEventListener('pointerdown', function(ev) {
            if (ev.target.closest('button')) return;
            if (drag) return;
            drag = {id: ev.pointerId, x: ev.clientX, y: ev.clientY, l: win.offsetLeft, t: win.offsetTop};
            win.style.right = 'auto'; win.style.bottom = 'auto';
            document.addEventListener('pointermove', onChatDragMove);
            document.addEventListener('pointerup', onChatDragEnd);
            document.addEventListener('pointercancel', onChatDragEnd);
            window.addEventListener('blur', onChatDragLoss);
            document.addEventListener('visibilitychange', onChatDragVisibility);
            holdChatDragCursor();
            if (head.setPointerCapture) {
                try { head.setPointerCapture(ev.pointerId); } catch (err) {}
            }
            ev.preventDefault();
        });
        // 右下角缩放
        const grip = document.getElementById('navPetChatGrip');
        grip.addEventListener('pointerdown', function(ev) {
            if (ev.pointerType === 'mouse' && ev.button !== 0) return;
            ev.preventDefault();
            ev.stopPropagation();
            const pid = ev.pointerId;
            const sx = ev.clientX, sy = ev.clientY, r = win.getBoundingClientRect();
            let done = false;
            function move(e) {
                if (done || (pid != null && e.pointerId !== pid)) return;
                win.style.width = Math.max(280, r.width + e.clientX - sx) + 'px';
                win.style.height = Math.max(300, r.height + e.clientY - sy) + 'px';
            }
            function cleanup() {
                if (done) return;
                done = true;
                if (petChatGripAbort === cleanup) petChatGripAbort = null;
                document.removeEventListener('pointermove', move);
                document.removeEventListener('pointerup', up);
                document.removeEventListener('pointercancel', up);
                window.removeEventListener('blur', cleanup);
                document.removeEventListener('visibilitychange', onVisibility);
                petChatSavePos();
            }
            function up(e) {
                if (e && pid != null && e.pointerId !== undefined && e.pointerId !== pid) return;
                cleanup();
            }
            function onVisibility() { if (document.hidden) cleanup(); }
            petChatGripAbort = cleanup;
            document.addEventListener('pointermove', move);
            document.addEventListener('pointerup', up);
            document.addEventListener('pointercancel', up);
            grip.addEventListener('lostpointercapture', up);
            window.addEventListener('blur', cleanup);
            document.addEventListener('visibilitychange', onVisibility);
            if (grip.setPointerCapture) {
                try { grip.setPointerCapture(pid); } catch (err) {}
            }
        });
    }
    function petChatSavePos() {
        const win = document.getElementById('navPetChatWin');
        if (!win) return;
        try {
            try { localStorage.setItem(PET_CHAT_POS_LS, JSON.stringify({
                left: win.offsetLeft, top: win.offsetTop,
                width: win.offsetWidth, height: win.offsetHeight
            })); } catch (e) {}
        } catch (e) {}
    }
    function petChatWindowOpen(skipFocus) {
        petChatBuild();
        const win = document.getElementById('navPetChatWin');
        if (!win) return;
        win.classList.add('show');
        petChatModePaint();
        let pos = null;
        try { pos = JSON.parse(window.navStorageGet(PET_CHAT_POS_LS) || 'null'); } catch (e) {}
        if (pos && pos.width && pos.height) {
            win.style.width = Math.min(Math.max(280, pos.width), Math.max(280, window.innerWidth - 16)) + 'px';
            win.style.height = Math.min(Math.max(300, pos.height), Math.max(300, window.innerHeight - 80)) + 'px';
        }
        if (pos && isFinite(pos.left) && isFinite(pos.top)) {
            win.style.right = 'auto'; win.style.bottom = 'auto';
            win.style.left = Math.min(Math.max(8, pos.left), Math.max(8, window.innerWidth - win.offsetWidth - 8)) + 'px';
            win.style.top = Math.min(Math.max(48, pos.top), Math.max(48, window.innerHeight - 40)) + 'px';
        } else {
            const pet = document.getElementById('navPet');
            const pr = pet ? pet.getBoundingClientRect() : {left: 40, right: 140, bottom: window.innerHeight - 40};
            let left = pr.left - win.offsetWidth - 12;
            if (left < 8) left = pr.right + 12;
            if (left + win.offsetWidth > window.innerWidth - 8) left = window.innerWidth - win.offsetWidth - 8;
            let top = pr.bottom - win.offsetHeight;
            top = Math.max(56, Math.min(top, window.innerHeight - win.offsetHeight - 8));
            win.style.right = 'auto'; win.style.bottom = 'auto';
            win.style.left = Math.max(8, left) + 'px';
            win.style.top = top + 'px';
        }
        const sub = document.getElementById('navPetChatSub');
        if (sub) sub.textContent = window.NAV_GUEST_MODE
            ? (window.navGuestAi && window.navGuestAi.configured() ? '自带 Key · 仅本机' : '未配置 · 点 ⚙️ 填接口')
            : ((petAiReady === false) ? 'AI 未配置 · 快捷操作可用' : 'AI 桌宠');
        petChatRender();
        const inp = document.getElementById('navPetChatText');
        if (inp && !skipFocus) setTimeout(function() { inp.focus(); }, 50);
    }
    function petChatWindowClose() {
        if (petChatDragAbort) petChatDragAbort();   // 先收拖拽(还要用 offset 存位置),再藏窗
        if (petChatGripAbort) petChatGripAbort();
        const win = document.getElementById('navPetChatWin');
        if (win) win.classList.remove('show');
        const pop = document.getElementById('navPetChatSetPop');
        if (pop) pop.classList.remove('show');
        petChatPendingAction = '';   // 关闭时丢掉「搜站」待输入态,重开不沿用旧占位文案
        const inp = document.getElementById('navPetChatText');
        if (inp) inp.placeholder = '跟小鲸鱼聊聊，或点上面的快捷操作…';
    }
    // 弹窗让位:只把聊天窗暂时收起,记一笔;等弹窗全关掉再自己回来。
    // 2026-11-19 用户反馈「点其他设置返回,聊天窗就自动隐藏」——之前是永久 close,收不回来。
    let petChatSuspended = false;
    function petChatSuspendForModal() {
        const win = document.getElementById('navPetChatWin');
        if (!win) return;
        if (petChatDragAbort) petChatDragAbort();
        if (petChatGripAbort) petChatGripAbort();
        if (win.classList.contains('show')) {
            win.classList.remove('show');
            petChatSuspended = true;
        }
        const pop = document.getElementById('navPetChatSetPop');
        if (pop) pop.classList.remove('show');
    }
    function petChatQuickSend(action, query) {
        if (petChatWinBusy) return;   // 上一条还在路上:别叠请求/把输入态弄乱
        const labels = {random: '随机来一个站点', stats: '看看站点统计'};
        if (action !== 'search') petChatAppend('user', labels[action] || action);
        petChatWinBusy = true;
        petChatTyping(true);
        const quickReq = (window.NAV_GUEST_MODE && window.navGuestAi)
            ? window.navGuestAi.quick(action, query || '')
            : petAiPost(PET_AI_URLS.quick, {action: action, query: query || ''});
        quickReq.then(function(d) {
            petChatWinBusy = false;
            petChatTyping(false);
            if (d && d.status === 'ok') {
                petChatAppend('pet', d.reply || '', d.links || [], true, d.reasoning || '',
                              {model: d.model || '', elapsed_ms: d.elapsed_ms, source: d.source || '', degraded: !!d.degraded});
                petBeep('ding');
            } else {
                petChatAppend('pet', (d && d.message) || '这个操作没成功，再试一次？', [], true);
            }
        }).catch(function() {
            petChatWinBusy = false;
            petChatTyping(false);
            petChatAppend('pet', '网络好像不太顺，等下再试', [], true);
        });
    }
    function petChatWindowSend() {
        const inp = document.getElementById('navPetChatText');
        const text = ((inp && inp.value) || '').trim();
        if (!text || petChatWinBusy) return;
        inp.value = '';
        const pending = petChatPendingAction;
        petChatPendingAction = '';
        if (pending === 'search') {
            inp.placeholder = '跟小鲸鱼聊聊，或点上面的快捷操作…';
            petChatQuickSend('search', text);
            return;
        }
        if (text.charAt(0) === '/' && petCommand(text)) {
            petChatAppend('system', '已执行动作指令：' + text, [], true);
            return;
        }
        petChatAppend('user', text);
        petChatWinBusy = true;
        petChatTyping(true);
        petPlayByName(PET_POOL.work[0]);
        const chatReq = (window.NAV_GUEST_MODE && window.navGuestAi)
            ? window.navGuestAi.chat(text, petChatHistory)
            : petAiPost(PET_AI_URLS.chat, {text: text});
        chatReq.then(function(d) {
            petChatWinBusy = false;
            petChatTyping(false);
            if (d && d.status === 'ok') {
                petAiReady = true;
                petChatAppend('pet', d.reply || '', [], true, d.reasoning || '',
                              {model: d.model || '', elapsed_ms: d.elapsed_ms, source: d.source || '', degraded: !!d.degraded});
                if (d.meme) petMeme(d.meme);
                window.navPetState('happy');
                petBeep('greet');
            } else {
                if (d && d.configured === false) petAiReady = false;
                petChatAppend('pet', (d && d.message) || '我走神了，再说一遍好不好', [], true);
            }
        }).catch(function() {
            petChatWinBusy = false;
            petChatTyping(false);
            petChatAppend('pet', '网络好像不太顺，等下再聊', [], true);
        });
    }
    window.petAiChatOpen = function(mode) {
        const m = mode || window.navStorageGet(PET_CHAT_MODE_LS) || 'quick';
        if (m === 'quick') { petAiQuickOpen(); return; }
        petChatWindowOpen();
    };
    // 任何 Bootstrap 弹窗打开时,把浮在页面上的聊天窗/快捷气泡收起:
    // 聊天窗 z-index 再高也不能盖住 AI 分类/AI 接口/设置这些模态窗(2026-11-18 截图实测)。
    document.addEventListener('show.bs.modal', function() {
        // 任何弹窗(含宠物设置)都让聊天窗暂时让位——两个窗口并排/叠着会互相压住
        // (2026-11-19 用户截图:设置窗把聊天窗左半边遮掉一半);关完由 hidden 还原。
        petChatSuspendForModal();
        if (window.petAiChatClose) window.petAiChatClose();
    });
    // 最后一个弹窗关掉时把让位的聊天窗放回来(用户自己关的、快捷动作主动收的不受影响)
    document.addEventListener('hidden.bs.modal', function() {
        if (!petChatSuspended) return;
        if (document.querySelector('.modal.show') || document.body.classList.contains('modal-open')) return;
        petChatSuspended = false;
        petChatWindowOpen(true);   // 还原时不抢焦点
    });
    // 点聊天设置外面关掉设置浮层(聊天窗口本身不因点外面而关闭,和微信一致)
    document.addEventListener('click', function(ev) {
        const pop = document.getElementById('navPetChatSetPop');
        if (pop && pop.classList.contains('show') &&
            !pop.contains(ev.target) && !ev.target.closest('#navPetChatGear')) pop.classList.remove('show');
    });
    // AI 碎碎念:失败静默回落本地语录(不伪造 AI 文案,不打断任何玩法)
    function petAiWhisper() {
        if (petAiBusy) { petSay(); return; }
        if (window.NAV_GUEST_MODE) {
            if (!window.navGuestAi || !window.navGuestAi.configured()) { petSay(); return; }
            petAiBusy = true;
            window.navGuestAi.whisper().then(function(d) {
                petAiBusy = false;
                if (d && d.status === 'ok') petSay(d.text, 5200);
                else petSay();
            }).catch(function() { petAiBusy = false; petSay(); });
            return;
        }
        if (petAiReady === false) { petSay(); return; }
        petAiBusy = true;
        petAiPost(PET_AI_URLS.whisper).then(function(d) {
            petAiBusy = false;
            if (d.status === 'ok') {
                petAiReady = true;
                petSay(d.text, 5200);
                if (d.meme) petMeme(d.meme);
            } else {
                if (d.configured === false) petAiReady = false;
                petSay();
            }
        }).catch(function() { petAiBusy = false; petSay(); });
    }
    // DeepSeek 余额:按已用百分比分档播「余额-」动画(池子早就搬好了,今天终于接上)
    window.petAiBalance = function() {
        if (petAiReady === false) {
            petSay(window.NAV_GUEST_MODE ? '还没填本机接口,查不了余额~ 点「AI 接口」配置'
                : '还没接 AI 接口,查不了余额~ 点顶栏「AI 接口」配置', 3600);
            return;
        }
        petSay('我看看钱包…', 4000);
        const balReq = (window.NAV_GUEST_MODE && window.navGuestAi)
            ? window.navGuestAi.balance()
            : petAiFetch(PET_AI_URLS.balance, null, 15000).then(r => r.json());
        balReq.then(function(d) {
            if (d.status !== 'ok') { petSay(d.message || '查不到余额', 3600); return; }
            petAiReady = true;
            const bal = parseFloat(d.total_balance);
            if (isNaN(bal)) { petSay('钱包好像被谁藏起来了…', 3200); return; }
            const pct = Math.max(0, Math.min(100, bal));   // 余额绝对值当满格百分比的近似(dsh-pet 同款分档)
            const idx = pct <= 0 ? 0 : Math.min(5, Math.floor(pct / 20) + 1);
            petPlayByName(PET_POOL.balance[Math.min(idx, PET_POOL.balance.length - 1)]);
            petSay(d.is_available ? '💰 余额还有 ' + d.total_balance + ' ' + d.currency : '⚠️ 账户已不可用,余额 ' + d.total_balance + ' ' + d.currency, 6000, PET_BUBBLE_PRIO.balance);
             petBeep('ding');
         }).catch(function() { petSay('余额查询失败了,网络可能不太好', 3200); });
     };

    // ===== 吃白饭：五相位机（walk → expect → chase → eat → 收场）按动画播完推进，网页版用本地忙标志和 rAF 插值 =====
    const BAIFAN = {
        travelMs: 2600, spawnMs: 2200, maxRice: 2, eatPx: 44,
        bowlRatio: 0.38, ballRatio: 0.22, budgetMs: 30000,
        gravity: 1900, footRatio: 0.894, chaseSpeed: 300
    };
    const BAIFAN_LINES = {
        down: ['饭来了饭来了!', '闻着味儿就来了~', '开饭开饭!'],
        expect: ['坐好等饭~', '碗呢?碗呢?', '快点快点!'],
        bowl: ['一整碗!', '这碗归我~', '先吃这碗'],
        ball: ['饭团也不错~', '一口一个', '香!'],
        full: ['吃饱啦!', '这顿值了~'],
        busy: ['还没吃完呢,排队~']
    };
    let bfHold = false;   // 演出期间由玩法自己推进动画,中央 ended 处理别抢
    let bfRun = null;     // 当前这一场(非 null = 忙)
    let bfGen = 0;        // 场次代号:打断后旧异步尾巴别再跑进新一场

    function bfSleep(ms) { return new Promise(function(res) { setTimeout(res, ms); }); }
    function bfPick(pool) { return pool[Math.floor(Math.random() * pool.length)]; }
    function bfLayer() {
        let layer = document.getElementById('navBaifanLayer');
        if (!layer) {
            layer = document.createElement('div');
            layer.id = 'navBaifanLayer';
            const toast = document.createElement('div');
            toast.className = 'bf-toast';
            layer.appendChild(toast);
            document.body.appendChild(layer);
        }
        return layer;
    }
    function bfToast(text) {
        const t = bfLayer().querySelector('.bf-toast');
        if (!t) return;
        t.textContent = text;
        t.classList.add('show');
        clearTimeout(t._t);
        t._t = setTimeout(function() { t.classList.remove('show'); }, 1800);
    }
    function bfMetrics() {
        const pet = document.getElementById('navPet');
        const v = pet && pet.querySelector('.nav-pet-video');
        const w = (v && v.getBoundingClientRect().width) || 128;
        return {
            pet: pet, video: v, w: w, h: w * 0.5625,
            x: parseFloat(pet && pet.style.left) || 0,
            y: parseFloat(pet && pet.style.top) || 0
        };
    }
    // 走到指定像素(rAF 插值;演出期间关掉 CSS 过渡,收场恢复)
    function bfGlideTo(x, y, ms, gen) {
        return new Promise(function(resolve) {
            const pet = document.getElementById('navPet');
            if (!pet) { resolve(); return; }
            const x0 = parseFloat(pet.style.left) || 0;
            const y0 = parseFloat(pet.style.top) || 0;
            const prev = pet.style.transition;
            pet.style.transition = 'none';
            const t0 = performance.now();
            (function step() {
                if (gen != null && bfGen !== gen) { pet.style.transition = prev; resolve(); return; }
                const k = Math.min(1, (performance.now() - t0) / Math.max(1, ms));
                const e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
                pet.style.left = Math.round(x0 + (x - x0) * e) + 'px';
                pet.style.top = Math.round(y0 + (y - y0) * e) + 'px';
                if (k < 1) requestAnimationFrame(step);
                else { pet.style.transition = prev; resolve(); }
            })();
        });
    }
    // 播一段动画并等它播完(代替上游的 playback 回执;超时兜底,免得某条素材缺帧卡死整场)
    function bfAnimOnce(name, timeoutMs) {
        return new Promise(function(resolve) {
            const pet = document.getElementById('navPet');
            if (!pet) { resolve(); return; }
            let v = null, done = false, timer = null;
            const gen = bfGen;
            const finish = function() {
                if (done) return;
                done = true;
                if (v) v.removeEventListener('ended', finish);
                clearTimeout(timer);
                if (bfGen === gen) bfHold = false;
                resolve();
            };
            bfHold = true;
            petPlayByName(name);   // 换源会生成新的 active video,监听必须挂在新元素上
            v = pet.querySelector('.nav-pet-video');
            if (v) v.addEventListener('ended', finish);
            timer = setTimeout(finish, timeoutMs || 9000);
        });
    }
    // 掉一份饭:碗或饭团,自由落体 + 自转,落地停住(只在有东西还在天上时才跑 rAF)
    function bfSpawnRice(type, groundY) {
        const m = bfMetrics();
        const w = Math.max(22, m.w * (type === 'bowl' ? BAIFAN.bowlRatio : BAIFAN.ballRatio));
        const img = document.createElement('img');
        img.className = 'bf-rice';
        img.alt = '';
        img.src = '/static/pet/baifan/' + (type === 'bowl' ? 'bowl-full.png' : 'rice-ball.png');
        img.style.width = Math.round(w) + 'px';
        const item = {
            el: img, type: type, w: w, h: w, groundY: groundY,
            x: Math.round(60 + Math.random() * Math.max(40, window.innerWidth - 120)),
            y: -w, vy: 0, rot: Math.random() * 60 - 30,
            spin: (Math.random() < 0.5 ? -1 : 1) * (60 + Math.random() * 140),
            state: 'falling'
        };
        img.style.left = Math.round(item.x - w / 2) + 'px';
        img.style.top = Math.round(item.y) + 'px';
        bfLayer().appendChild(img);
        bfRun.items.push(item);
        bfRunAnim();
        return item;
    }
    function bfRunAnim() {
        if (!bfRun || bfRun.raf) return;
        let last = performance.now();
        const step = function(ts) {
            if (!bfRun) return;
            const dt = Math.min(0.05, (ts - last) / 1000); last = ts;
            let flying = false;
            bfRun.items.forEach(function(it) {
                if (it.state !== 'falling') return;
                it.vy += BAIFAN.gravity * dt;
                it.y += it.vy * dt;
                it.rot += it.spin * dt;
                if (it.y + it.h >= it.groundY) { it.y = it.groundY - it.h; it.state = 'ground'; }
                else flying = true;
                it.el.style.top = Math.round(it.y) + 'px';
                it.el.style.transform = 'rotate(' + Math.round(it.rot) + 'deg)';
            });
            bfRun.raf = flying ? requestAnimationFrame(step) : 0;
        };
        bfRun.raf = requestAnimationFrame(step);
    }
    async function bfEat(item, gen) {
        if (!bfRun || bfGen !== gen) return;
        item.el.remove();
        bfRun.items = bfRun.items.filter(function(x) { return x !== item; });
        bfRun.eaten += 1;
        const isBowl = item.type === 'bowl';
        await bfAnimOnce(isBowl ? '吃饭·碗饭' : '吃饭团');
        if (!bfRun || bfGen !== gen) return;
        const sc = document.createElement('div');
        sc.className = 'bf-score';
        sc.textContent = '+' + (isBowl ? 3 : 1);
        sc.style.left = Math.round(item.x) + 'px';
        sc.style.top = Math.round(item.y - 10) + 'px';
        bfLayer().appendChild(sc);
        setTimeout(function() { sc.remove(); }, 1000);
        petScoreAdd(isBowl ? 3 : 1);
        petSay(bfPick(isBowl ? BAIFAN_LINES.bowl : BAIFAN_LINES.ball), 1600);
        petBeep('pop');
        // 碗吃完变空碗(留在场上 600ms 再收走,视觉上「吃干净了」);饭团吃完不该凭空多出碗
        if (isBowl) {
            const empty = document.createElement('img');
            empty.className = 'bf-rice';
            empty.alt = '';
            empty.src = '/static/pet/baifan/bowl-empty.png';
            empty.style.width = Math.round(item.w) + 'px';
            empty.style.left = Math.round(item.x - item.w / 2) + 'px';
            empty.style.top = Math.round(item.y) + 'px';
            bfLayer().appendChild(empty);
            setTimeout(function() { empty.remove(); }, 600);
        }
    }
    async function bfChase(deadline, gen) {
        let nextSpawn = performance.now() + 500;
        while (bfRun && bfGen === gen && performance.now() < deadline) {
            const items = bfRun.items;
            if (items.length < BAIFAN.maxRice && performance.now() >= nextSpawn) {
                bfSpawnRice(Math.random() < 0.6 ? 'bowl' : 'ball', bfRun.groundY);
                nextSpawn = performance.now() + BAIFAN.spawnMs;
            }
            const grounded = items.filter(function(i) { return i.state === 'ground'; });
            if (!grounded.length) { await bfSleep(120); continue; }
            let target = grounded[0];
            grounded.forEach(function(i) {
                if (Math.abs(i.x - bfRun.petX) < Math.abs(target.x - bfRun.petX)) target = i;
            });
            const dx = target.x - bfRun.petX;
            if (Math.abs(dx) <= BAIFAN.eatPx) { await bfEat(target, gen); continue; }
            const pet = document.getElementById('navPet');
            if (!pet) return;
            const stepPx = Math.min(Math.abs(dx), Math.max(6, BAIFAN.chaseSpeed * 0.08));
            bfRun.petX += dx > 0 ? stepPx : -stepPx;
            const left = Math.max(4, Math.min(window.innerWidth - bfRun.petW - 4, bfRun.petX - bfRun.petW / 2));
            pet.style.left = Math.round(left) + 'px';
            const v = pet.querySelector('.nav-pet-video');
            if (v) v.style.transform = dx > 0 ? '' : 'scaleX(-1)';
            await bfSleep(80);
        }
    }
    async function petBaifanEnd() {
        const pet = document.getElementById('navPet');
        bfGen += 1;
        if (bfRun) {
            bfRun.items.forEach(function(i) { i.el.remove(); });
            if (bfRun.raf) cancelAnimationFrame(bfRun.raf);
            bfRun = null;
        }
        bfHold = false;
        window.petBaifanBusy = false;
        const v = pet && pet.querySelector('.nav-pet-video');
        if (v) { v.style.transform = ''; v.loop = true; }
        const bfLayerEnd = document.getElementById('navBaifanLayer');
        if (bfLayerEnd) bfLayerEnd.querySelectorAll('.bf-rice, .bf-score').forEach(function(el) { el.remove(); });
        petSay(bfPick(BAIFAN_LINES.full), 2400);
        petBeep('ding');
        if (pet && pet._petPlay) pet._petPlay('idle');
    }
    // 用户抓走/中途打断:立刻收场,不报错(对应上游 Halted)
    function petBaifanHalt() {
        if (!bfRun) return;
        bfGen += 1;
        bfRun.items.forEach(function(i) { i.el.remove(); });
        if (bfRun.raf) cancelAnimationFrame(bfRun.raf);
        bfRun = null;
        bfHold = false;
        window.petBaifanBusy = false;
        const pet = document.getElementById('navPet');
        const v = pet && pet.querySelector('.nav-pet-video');
        if (v) { v.style.transform = ''; v.loop = true; }
        const bfLayerHalt = document.getElementById('navBaifanLayer');
        if (bfLayerHalt) bfLayerHalt.querySelectorAll('.bf-rice, .bf-score').forEach(function(el) { el.remove(); });
    }
    async function petBaifanStart() {
        const pet = document.getElementById('navPet');
        if (!pet || !pet._petPlayName) return;
        if (bfRun) { petSay(bfPick(BAIFAN_LINES.busy), 1600); return; }
        delete pet.dataset.sleeping;
        delete pet.dataset.manualSleep;
        delete pet.dataset.sleepPhase;
        const m = bfMetrics();
        bfRun = {
            items: [], raf: 0, eaten: 0,
            petW: m.w, petX: m.x + m.w / 2, petY: m.y,
            groundY: m.y + m.h * BAIFAN.footRatio,
            deadline: performance.now() + BAIFAN.budgetMs
        };
        const gen = ++bfGen;
        window.petBaifanBusy = true;
        bfLayer();
        bfToast('吃白饭开始~');
        petSay(bfPick(BAIFAN_LINES.down), 2000);
        petBeep('greet');
        // 1) 跑到饭点
        pet._petPlayName('开心小跑');
        let v = pet.querySelector('.nav-pet-video');
        if (v) { v.loop = true; v.style.transform = ''; }
        const targetX = Math.round(window.innerWidth * (Math.random() < 0.5 ? 0.32 : 0.62));
        await bfGlideTo(Math.max(8, targetX - m.w / 2), bfRun.petY, BAIFAN.travelMs, gen);
        if (!bfRun || bfGen !== gen) return;
        bfRun.petX = Math.max(m.w / 2, Math.min(window.innerWidth - m.w / 2, targetX));
        // 2) 期待开饭
        petSay(bfPick(BAIFAN_LINES.expect), 2000);
        await bfAnimOnce('期待开饭', 8000);
        if (!bfRun || bfGen !== gen) return;
        // 3) 追着吃
        pet._petPlayName('开心小跑');
        v = pet.querySelector('.nav-pet-video');
        if (v) { v.loop = true; v.style.transform = ''; }
        await bfChase(bfRun.deadline, gen);
        if (!bfRun || bfGen !== gen) return;
        // 4) 收场
        await petBaifanEnd();
    }
    window.petBaifanStart = petBaifanStart;
    window.petBaifanHalt = petBaifanHalt;

        window.NavPetAi = {
            petAiPost: petAiPost,
            petAiPrefetchModels: petAiPrefetchModels,
            petAiRenderTaskModelMenus: petAiRenderTaskModelMenus,
            petAiWhisper: petAiWhisper,
            petBaifanStart: petBaifanStart,
            petBaifanHalt: petBaifanHalt,
            petChatRender: petChatRender,
            isReady: function () { return petAiReady === true; },
            isBaifanHold: function () { return !!bfHold; },
            clearChat: function () {
                petChatHistory = [];
                petChatSaveHistory();
                if (document.getElementById('navPetChatMsgs')) petChatRender();
            }
        };
    });
})();
