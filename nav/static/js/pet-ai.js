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
                                reject(new Error(T('petai.timeout', {}, '请求超时')));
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
                if (err && err.name === 'AbortError') throw new Error(T('petai.timeout', {}, '请求超时'));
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
                if (r.status === 403) throw new Error(T('petai.expired_403', {}, '登录/校验已过期（403），刷新页面后重试'));
                throw new Error(T('petai.not_json', { status: r.status }, '服务器返回 {status}（不是 JSON）'));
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
                    el.textContent = configured ? '' : T('menu.ai_unconfigured', {}, '未配置');
                    el.classList.remove('is-warn');
                });
            } catch (e) {}
        }
        const badge = document.getElementById('petAiStatus');
        if (badge) {
            badge.textContent = configured ? T('petai.status_on', { model: model || '' }, '已配置：{model}') : T('petai.status_off', {}, '接口未配置 · 不影响桌宠其他玩法');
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
            el.textContent = T('petai.diag_empty', {}, '还没有测活记录：点「测当前模型」会记下时间、模型和失败原因。');
            return;
        }
        const ok = d.last_check_ok === true;
        const at = petAiFmtAt(new Date(d.last_check_at).getTime());
        let text = ok ? T('petai.diag_ok', {}, '上次可用') : T('petai.diag_fail', {}, '上次不可用');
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
    const PET_AI_TASK_KEYS = {site: 'petai.task_site', classify: 'menu.categories', pet: 'petai.task_pet',
                              whisper: 'petai.task_whisper', chat: 'petai.task_chat', repair: 'petai.task_repair'};
    const PET_AI_TASK_ZH = {site: '找网站', classify: '分类', pet: '桌宠聊天',
                            whisper: '碎碎念', chat: '对话', repair: '格式修复'};
    function petAiTaskLabel(task) {
        const raw = String(task || 'chat');
        const fixed = /_fix$/.test(raw);
        const key = raw.replace(/_fix$/, '');
        var label = PET_AI_TASK_KEYS[key] ? T(PET_AI_TASK_KEYS[key], {}, PET_AI_TASK_ZH[key]) : key;
        return label + (fixed ? T('petai.task_repair_suffix', {}, ' · 修复') : '');
    }
    function petAiRenderLogs(logs) {
        const box = document.getElementById('petAiLogList');
        if (!box) return;
        box.textContent = '';
        if (!logs || !logs.length) {
            box.className = 'nav-ai-log-list mt-2 small text-muted';
            box.textContent = T('petai.logs_empty', {}, '还没有调用记录。用过找网站 / 分类 / 桌宠聊天之后，这里会留下最近 20 条。');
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
                box.textContent = T('petai.logs_unavailable', {}, '调用记录取不到');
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
        keyEl.placeholder = hint ? T('petai.key_hint_saved', { hint: hint }, '已保存（{hint}），留空沿用') : T('ga.keep-empty-unchanged', {}, '留空 = 保持不变');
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
            empty.textContent = T('ga.ep_empty', {}, '还没有保存过的接口：填好点「保存」就会记下来');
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
            sub.textContent = (ep.model || T('ga.no_model', {}, '未存模型'))
                + (ep.api_key_hint ? (' · ' + ep.api_key_hint) : ' · ' + T('ga.key_none2', {}, '无 Key'));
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
            del.title = T('ga.del_ep_title', {}, '删除这条接口档案');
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
                if (!d || d.status !== 'ok') throw new Error((d && d.message) || T('hs.delete-failed', {}, '删除失败'));
                petAiEndpoints = d.endpoints || [];
                petAiRenderEndpointMenu();
                if (petAiEndpointId === id) {
                    petAiEndpointId = 0;
                    petAiSyncEndpointSelection();
                }
                if (window.showToast) showToast(T('ga.ep_deleted', {}, '已删除这条接口档案'));
            }).catch(function(err) {
                if (btn) btn.textContent = '✕';
                if (window.showToast) showToast(T('petai.delete_failed_msg', { msg: (err && err.message) || T('petai.net_error', {}, '网络错误') }, '删除失败：{msg}'));
            });
            return;
        }
        if (petAiDelArm) clearTimeout(petAiDelArm.timer);
        petAiDelArm = {id: id, timer: setTimeout(function() {
            petAiDelArm = null;
            if (btn) btn.textContent = '✕';
        }, 4000)};
        if (btn) btn.textContent = T('ga.confirm_q', {}, '确认?');
        if (window.showToast) showToast(T('ga.confirm_again', {}, '再点一次「确认?」才删除'));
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
        petAiSetBaseHint(T('petai.selected_hint', { base: ep.base_url || '', model: ep.model ? ' · ' + ep.model : '' }, '已选存档：{base}{model}；Key 留空沿用存档，点「保存」生效。'), 'text-success');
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
            petAiSetBaseHint(T('petai.saved_hint', { key: ep.api_key_hint ? ('Key ' + ep.api_key_hint) : T('ga.key_none2', {}, '无 Key') }, '这个接口有存档：{key}，留空沿用；点「保存」生效。'), 'text-success');
            return;
        }
        petAiEndpointId = 0;
        const hint = petAiKeyHintFor(base);
        petAiSetKeyHint(hint);
        petAiSetBaseHint(base
            ? (hint ? T('petai.base_hint_oldkey', { hint: hint }, '这个地址存过 Key（{hint}），留空沿用；换地址请填新 Key。')
                    : T('petai.base_hint_new', {}, '新接口：填好地址、Key 和模型，保存成功后才会记入下拉。'))
            : T('ga.base_hint', {}, '成功保存过的接口会记在这里，下次点 ▾ 直接选。'), 'text-muted');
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
        if (testing) { b.textContent = T('petai.badge_testing', {}, '测试中…'); b.classList.add('bg-secondary'); return; }
        b.textContent = T('ga.available_n', { ok: ok, total: total }, '可用 {ok}/{total}');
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
            addItem('', T('settings.default-follow-main-mo', {}, '默认（跟随主模型）'), !cur, '', T('petai.default_model_hint', {}, '留空 = 跟随上面的默认模型'));
            if (!petAiModelList.length) {
                const hint = document.createElement('button');
                hint.type = 'button';
                hint.className = 'dropdown-item small text-muted';
                hint.disabled = true;
                hint.textContent = T('petai.no_models_hint', {}, '（还没有检测到模型，可直接输入模型名）');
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
                ? T('petai.no_usable_hint', {}, '（这次没有可用模型，点「检测模型」恢复全部）')
                : T('petai.no_models_yet', {}, '（没有检测到模型，先点「检测模型」）');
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
            all.textContent = T('petai.show_all', { n: petAiModelList.length }, '显示全部 {n} 个');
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
                tb.textContent = T('hs.recheck-all', {}, '重测全部');
                tb.title = T('petai.retest_title', { time: petAiFmtTime(cache.at) }, '上次测试于 {time}，点一下可重测');
                petAiBadgeSet(ok, total, false);
            } else {
                tb.textContent = T('tool.test-all', {}, '测试全部');
                tb.title = T('settings.test-all-models-tip', {}, '逐个真发一次最小请求，标出哪些模型能用');
                const badge = document.getElementById('petAiTestBadge');
                if (badge) badge.classList.add('d-none');
            }
        }
        petAiRenderModels();
        petAiRenderTaskModelMenus();
        if (full) {
            let msg = T('petai.last_test_cached', { time: petAiFmtTime(cache.at) }, '上次测试于 {time}，结果已存本机，无需重测');
            if (petAiOnlyUsable) msg += T('petai.last_test_cached_filter', {}, '；下拉只显示可用模型');
            petAiModelsHint(msg, ok ? 'text-success' : 'text-danger');
        } else if (cache && done) {
            petAiModelsHint(T('petai.last_test_partial', { ok: ok, total: total, n: total - done }, '上次测试可用 {ok}/{total}（另有 {n} 个模型未测）'),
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
                    ? T('petai.saved_skip', {}, '✓ 已保存（5 分钟内已通过测试，本次未复测）')
                    : T('petai.saved_tested', { ms: ((tested && tested.latency_ms) || 0) }, '✓ 已保存并通过测试（{ms}ms）');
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
                    message: skipped ? T('petai.skip_reason', {}, '保存时跳过复测（5 分钟内已通过）') : T('petai.pass_reason', {}, '保存时测试通过')
                };
                petAiRenderModels();
            }
            if (opts.onSaved) opts.onSaved(d, tested || {});
            return d;
        }).catch(function(err) {
            if (seq !== petAiSaveSeq) return null;
            const why = (err && err.message) ? err.message : T('petai.net_server_error', {}, '网络或服务器错误');
            const hint = document.getElementById('petAiSaveHint');
            if (hint) {
                hint.textContent = T('petai.save_failed', { msg: why }, '✗ 请求失败，未保存：{msg}');
                hint.className = 'small mt-1 text-danger';
            }
            petAiModelsHint(T('petai.save_failed_model', { model: payload.model }, '保存请求失败，未保存：{model}'), 'text-warning');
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
            show(T('petai.skip_save_hint', {}, '✓ 5 分钟内已通过测试，跳过复测，直接保存…'), 'text-success');
            petAiModelsHint(T('petai.skip_save_hint2', { model: payload.model }, '5 分钟内已测过当前模型，跳过复测：{model}'), 'text-success');
            if (opts.onPass) opts.onPass();
            return petAiSaveConfig(payload, opts, seq, {ok: true, latency_ms: 0, skipped: true});
        }
        // 批量测模型还在跑时不许保存(2026-11-19):31 个模型是串行探活,同一个接口会排队,
        // 这时候当场复测几乎必然超时 —— 用户看到的就是「明明可用,点保存却失败」。
        if (petAiTesting) {
            show(T('petai.busy_testing', {}, '✗ 正在批量测试模型，等它跑完再点保存（同一个接口会排队）'), 'text-warning');
            petAiModelsHint(T('petai.busy_testing_hint', {}, '批量测试还没结束，先别保存'), 'text-warning');
            return Promise.resolve(null);
        }
        show(opts.testingText || T('petai.testing_then_save', {}, '正在测试接口，通过后才保存…'), 'text-muted');
        petAiModelsHint(T('petai.retest_current', { model: payload.model }, '正在当场复测当前模型：{model}'), 'text-muted');
        return petAiPost(PET_AI_URLS.modelTest, {
            base_url: payload.base_url, api_key: payload.api_key, model: payload.model
        }).then(function(t) {
            if (seq !== petAiSaveSeq) return null;   // 又点了别的模型/保存,这次结果作废
            if (!t || t.status !== 'ok' || !t.ok) {
                show(T('petai.retest_failed', { msg: (t && t.message) || T('petai.test_failed', {}, '测试失败') }, '✗ 当场复测没通过，未保存：{msg}'), 'text-danger');
                petAiModelsHint(T('petai.retest_failed_hint', { model: payload.model }, '当前模型复测失败：{model}（上面「可用 N/M」是上次批量测试的旧结果，可点「重测全部」刷新）'), 'text-warning');
                if (opts.onFail) opts.onFail();
                return null;
            }
            petAiMarkPassed(payload.base_url, payload.model, payload.api_key);
            if (opts.onPass) opts.onPass();
            return petAiSaveConfig(payload, opts, seq, {ok: true, latency_ms: t.latency_ms});
        }).catch(function(err) {
            if (seq !== petAiSaveSeq) return;
            const why = (err && err.message) ? err.message : T('petai.net_server_error', {}, '网络或服务器错误');
            show(T('petai.save_failed', { msg: why }, '✗ 请求失败，未保存：{msg}'), 'text-danger');
            petAiModelsHint(T('petai.retest_failed_net', { model: payload.model }, '当场复测没通过（上面「可用 N/M」是上次批量测试的旧结果）：{model}'),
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
            testingText: T('petai.testing_selected', {}, '正在测试所选模型，通过后自动保存…')
        });
    }
    let petAiTesting = false;
    function petAiTestAll() {
        const btn = document.getElementById('petAiTestModelsBtn');
        const baseEl = document.getElementById('petAiBase');
        const base = ((baseEl && baseEl.value) || '').trim().replace(/\/+$/, '');
        if (!/^https?:\/\//i.test(base)) {
            petAiModelsHint(T('petai.fill_base', {}, '先填接口地址（http:// 或 https://）'), 'text-danger');
            return;
        }
        if (!petAiModelList.length) {
            petAiModelsHint(T('petai.fill_models_first', {}, '先点「检测模型」拿到模型列表'), 'text-danger');
            return;
        }
        // 地址已经换过但列表还是旧接口的:先重测前先拉新列表,别拿旧模型去发请求。
        if (petAiModelListBase && base !== petAiModelListBase) {
            petAiModelsHint(T('petai.base_changed', {}, '接口地址已改变，正在重新检测模型…'), 'text-muted');
            petAiDetectModels(true);
            return;
        }
        if (petAiTesting) return;
        petAiTesting = true;
        if (btn) { btn.disabled = true; btn.textContent = T('petai.badge_testing', {}, '测试中…'); }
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
                    btn.textContent = complete ? T('hs.recheck-all', {}, '重测全部') : T('tool.test-all', {}, '测试全部');
                }
                petAiBadgeSet(okCount, total, false);
                petAiRenderModels();
                petAiWriteTestCache(complete);   // 存 localStorage:下次打开直接恢复,不用重测
                const cur = (document.getElementById('petAiModel') || {}).value || '';
                const curSt = petAiModelStatus[cur];
                if (stoppedMsg) {
                    const stopMsg = T('petai.stopped_msg', { msg: stoppedMsg, i: i, total: total, ok: okCount }, '已停止后续测试：{msg}（已测 {i}/{total}，可用 {ok}）');
                    petAiModelsHint(stopMsg, 'text-warning');
                    if (typeof showToast === 'function') {
                        showToast(T('petai.stopped_toast', {}, '检测到限流/冷却，已停止后续测试'));
                    }
                    return;
                }
                let msg = T('petai.done_msg', { ok: okCount, total: total }, '测试完成：可用 {ok}/{total}（结果已存本机，下次无需重测）');
                if (petAiOnlyUsable) msg += T('petai.done_filtered', {}, '，下拉已只显示可用模型（点「检测模型」恢复全部）');
                if (curSt && curSt.ok === false) msg += T('petai.current_unavailable', { model: cur }, '；当前填的 {model} 不可用，请从下拉改选');
                petAiModelsHint(msg, (curSt && curSt.ok === false) ? 'text-warning' : (okCount ? 'text-success' : 'text-danger'));
                if (typeof showToast === 'function') {
                    showToast(petAiOnlyUsable
                        ? T('petai.done_toast_filtered', { ok: okCount, total: total }, '测试完成：可用 {ok}/{total}，下拉已替换为可用模型')
                        : T('petai.done_toast_none', { ok: okCount, total: total }, '测试完成：可用 {ok}/{total}，没有可用模型'));
                }
                return;
            }
            const m = petAiModelList[i];
            i += 1;
            petAiModelStatus[m.id] = {pending: true};
            petAiRenderModels();
            petAiModelsHint(T('petai.testing_n', { i: i, total: petAiModelList.length, model: m.id }, '测试中 {i}/{total}：{model}'), 'text-muted');
            petAiPost(PET_AI_URLS.modelTest, {base_url: base, api_key: key, model: m.id})
                .then(function(d) {
                    if (d && d.status === 'ok' && d.ok) {
                        petAiModelStatus[m.id] = {ok: true, ms: d.latency_ms, message: d.message || T('petai.model_ok', {}, '可用')};
                        petAiMarkPassed(base, m.id, key);
                        okCount += 1;
                    } else {
                        petAiModelStatus[m.id] = {ok: false, ms: d && d.latency_ms,
                                                  message: (d && d.message) || T('petai.model_fail', {}, '不可用')};
                        if (d && d.stop_batch) stoppedMsg = (d.message || T('petai.rate_cooldown', {}, '触发限流冷却'));
                    }
                }).catch(function() {
                    petAiModelStatus[m.id] = {ok: false, message: T('card.request-failed', {}, '请求失败')};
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
            petAiModelsHint(T('petai.base_prefix', {}, '接口地址要以 http:// 或 https:// 开头'), 'text-danger');
            return;
        }
        if (!force && petAiModelsSeen[base]) return;
        petAiModelsSeen[base] = true;
        petAiModelsHint(T('hs.checking', {}, '检测中…'), 'text-muted');
        if (btn) btn.disabled = true;
        petAiPost(PET_AI_URLS.models, {
            base_url: base,
            api_key: (document.getElementById('petAiKey') || {}).value || ''
        }).then(function(d) {
            if (btn) btn.disabled = false;
            if (!d || d.status !== 'ok') {
                petAiModelsSeen[base] = false;          // 失败允许下次重试
                petAiModelsHint((d && d.message) || T('hs.err-unknown', {}, '检测失败'), 'text-danger');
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
                        ? T('petai.switched_old', { old: curModel, next: nextModel }, '接口已切换，旧模型 {old} 不在新列表，已改为 {next}（点「保存」生效）')
                        : T('petai.auto_picked', { next: nextModel }, '已自动选择模型 {next}（点「保存」生效）');
                }
            }
            if (!restored) {
                petAiModelsHint(models.length
                    ? T('petai.detected_n', { n: models.length, suffix: autoMsg ? '；' + autoMsg : '' }, '检测到 {n} 个模型，点 ▾ 可看全部{suffix}')
                    : T('petai.no_model_returned', {}, '接口没返回模型，手动填模型名即可'), models.length ? 'text-success' : 'text-muted');
            } else if (autoMsg) {
                petAiModelsHint(autoMsg, 'text-success');
            }
        }).catch(function() {
            if (btn) btn.disabled = false;
            petAiModelsSeen[base] = false;
            petAiModelsHint(T('petai.detect_failed_run', {}, '检测失败，检查接口是否在运行'), 'text-danger');
        });
    }
    function petAiClassifySay(text, cls) {
        const el = document.getElementById('navAiClassifyHint');
        if (!el) return;
        el.textContent = text;
        el.className = 'small ' + (cls || 'text-muted');
    }
    function petAiClassifyHintPaint(model) {
        const v = String(model || '').trim();
        petAiClassifySay(v
            ? T('ga.current_classify_model', { model: v }, '当前：分类用 {model}')
            : T('settings.only-affects-ai-classi', {}, '只影响 AI 分类与单站推荐，留空 = 跟随默认模型；建议选低温、稳定的模型。'));
    }
    (function bindPetAiClassifyModel() {
        const mc = document.getElementById('petAiModelClassify');
        if (!mc || mc.dataset.classifyBound) return;
        mc.dataset.classifyBound = '1';
        mc.addEventListener('change', function () {
            const input = this;
            const value = String(input.value || '').trim();
            petAiClassifySay(T('ga.saving_classify_model', {}, '正在保存分类模型…'));
            petAiPost(PET_AI_URLS.config, {model_classify: value}).then(function(d) {
                if (!d || d.status !== 'ok') throw new Error((d && d.message) || T('nail.save-failed', {}, '保存失败'));
                petAiClassifySay(value
                    ? T('ga.classify_model_saved', { model: value }, '✓ 已保存：分类用 {model}')
                    : T('ga.classify_model_default', {}, '✓ 已保存：分类跟随默认模型'), 'text-success');
                if (showToast) showToast(value
                    ? T('petai.classify_toast_saved', { model: value }, '分类模型已保存：{model}')
                    : T('petai.classify_toast_default', {}, '分类模型已恢复为默认'));
            }).catch(function(err) {
                petAiClassifySay(T('petai.classify_fail', { msg: (err && err.message) || T('petai.net_error', {}, '网络错误') }, '✗ 分类模型没保存：{msg}'), 'text-danger');
            });
        });
    })();
    function petAiVal(id) {
        const el = document.getElementById(id);
        return el ? String(el.value || '').trim() : '';
    }
    function petAiExtraModelPayload(includeKey) {
        // 分场景可选模型：只提交存在的字段，留空 = 跟随主模型
        const out = {model_fast: petAiVal('petAiModelFast'),
                     model_embed: petAiVal('petAiModelEmbed'),
                     embed_base_url: petAiVal('petAiEmbedBase')};
        if (includeKey) {
            const ek = petAiVal('petAiEmbedKey');
            if (ek) out.embed_api_key = ek;
        }
        return out;
    }
    function petAiEmbedPaint(d) {
        const el = document.getElementById('petAiEmbedStatus');
        if (!el) return;
        if (!d) { el.textContent = T('petai.embed_unknown', {}, '向量索引：状态未知'); return; }
        if (!d.configured) {
            el.textContent = T('petai.embed_off', {}, '向量索引：未配置 Embedding 模型（站内找站仍可用关键词+拼音）');
            el.className = 'small text-muted';
            return;
        }
        const indexed = d.indexed || 0, total = d.total || 0;
        let text = T('petai.embed_indexed', { indexed: indexed, total: total }, '向量索引：{indexed}/{total} 已建立');
        if (d.stale) text += T('petai.embed_stale', { n: d.stale }, '，{n} 条待更新');
        if (d.model) text += ' · ' + d.model + (d.dim ? T('petai.embed_dim', { dim: d.dim }, ' · {dim} 维') : '');
        el.textContent = text;
        el.className = 'small ' + (total && indexed >= total && !d.stale ? 'text-success' : 'text-muted');
    }
    function petAiEmbedRefresh() {
        if (!PET_AI_URLS.embed) return Promise.resolve(null);
        return petAiFetch(PET_AI_URLS.embed, null, 15000).then(r => r.json()).then(function(d) {
            petAiEmbedPaint(d);
            return d;
        }).catch(function() { return null; });
    }
    function petAiSaveExtraModels() {
        const payload = petAiExtraModelPayload(true);
        return petAiPost(PET_AI_URLS.aiConfig, payload).then(function(d) {
            const ek = document.getElementById('petAiEmbedKey');
            if (ek) ek.value = '';
            if (d && d.embedding) petAiEmbedPaint(d.embedding);
            return d;
        });
    }
    (function bindPetAiExtraModels() {
        ['petAiModelFast', 'petAiModelEmbed', 'petAiEmbedBase', 'petAiEmbedKey'].forEach(function(id) {
            const el = document.getElementById(id);
            if (!el || el.dataset.extraModelBound) return;
            el.dataset.extraModelBound = '1';
            el.addEventListener('change', function() {
                petAiSaveExtraModels().catch(function(err) {
                    const hint = document.getElementById('petAiSaveHint');
                    if (hint) {
                        hint.textContent = T('petai.extra_fail', { msg: (err && err.message) || T('petai.net_error', {}, '网络错误') }, '✗ 分场景模型没保存：{msg}');
                        hint.className = 'small mt-1 text-danger';
                    }
                });
            });
        });
        const btn = document.getElementById('petAiEmbedBtn');
        if (btn && !btn.dataset.embedBound) {
            btn.dataset.embedBound = '1';
            btn.addEventListener('click', function() {
                const el = document.getElementById('petAiEmbedStatus');
                const old = btn.textContent;
                if (!petAiVal('petAiModelEmbed')) {
                    if (el) { el.textContent = T('petai.embed_model_ph', {}, '先填 Embedding 模型名（如 text-embedding-3-small / bge-m3）'); el.className = 'small text-warning'; }
                    return;
                }
                btn.disabled = true;
                petAiSaveExtraModels().then(function(d) {
                    if (!d || d.status !== 'ok') throw new Error((d && d.message) || T('nail.save-failed', {}, '保存失败'));
                    const cov = d.embedding || {};
                    if (!cov.configured) throw new Error(T('petai.embed_missing', {}, 'Embedding 接口未配置或缺少模型名'));
                    let batches = 0, totalIndexed = 0;
                    function next() {
                        if (batches >= 12) {
                            btn.disabled = false; btn.textContent = old || T('settings.build-embed-index', {}, '构建向量索引');
                            petAiEmbedRefresh();
                            return;
                        }
                        batches += 1;
                        btn.textContent = T('petai.embed_indexing', {}, '构建中…');
                        if (el) { el.textContent = T('petai.embed_batch', { batches: batches, done: totalIndexed }, '正在向量化第 {batches} 批（已处理 {done} 条）…'); el.className = 'small text-muted'; }
                        return petAiPost(PET_AI_URLS.embed, {action: 'index', limit: 64}).then(function(r) {
                            totalIndexed += (r && (r.processed != null ? r.processed : r.indexed)) || 0;
                            if (r && r.remaining > 0) return next();
                            btn.disabled = false; btn.textContent = old || T('settings.build-embed-index', {}, '构建向量索引');
                            petAiEmbedPaint(r);
                            if (window.showToast) showToast(T('petai.embed_updated', { n: totalIndexed }, '向量索引已更新：本次处理 {n} 条'));
                        });
                    }
                    return next();
                }).catch(function(err) {
                    btn.disabled = false; btn.textContent = old || T('settings.build-embed-index', {}, '构建向量索引');
                    if (el) { el.textContent = T('petai.embed_fail', {}, '✗ 构建失败：') + ((err && err.message) || T('petai.net_error', {}, '网络错误')); el.className = 'small text-danger'; }
                });
            });
        }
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
            const mf = document.getElementById('petAiModelFast');
            if (mf) mf.value = d.model_fast || '';
            const me = document.getElementById('petAiModelEmbed');
            if (me) me.value = d.model_embed || '';
            const eb = document.getElementById('petAiEmbedBase');
            if (eb) eb.value = d.embed_base_url || '';
            const ek = document.getElementById('petAiEmbedKey');
            if (ek) ek.value = '';
            petAiEmbedRefresh();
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
            function resetBtn() { saveBtn.disabled = false; saveBtn.textContent = oldText || T('card.save', {}, '保存'); }
            function showHint(text, cls) {
                if (hint) { hint.textContent = text; hint.className = 'small mt-1 ' + (cls || 'text-muted'); }
            }
            if (!/^https?:\/\//i.test(base)) {
                showHint(T('petai.fill_base_correct', {}, '✗ 先填正确的接口地址（http:// 或 https://）'), 'text-danger');
                return;
            }
            if (!model) {
                showHint(T('petai.fill_model', {}, '✗ 先填模型名（可从模型框右侧 ▾ 选）'), 'text-danger');
                return;
            }
            saveBtn.disabled = true;
            saveBtn.textContent = T('petai.badge_testing', {}, '测试中…');
            petAiTestThenSave(Object.assign({
                base_url: base,
                api_key: (keyEl && keyEl.value) || '',
                model: model,
                endpoint_id: petAiEndpointId || 0
            }, petAiExtraModelPayload(true)), {
                url: PET_AI_URLS.config,
                testingText: T('petai.testing_then_save', {}, '正在测试接口，通过后才保存…'),
                onPass: function() { saveBtn.textContent = T('tidy.saving', {}, '保存中…'); },
                onFail: resetBtn,
                onSaved: function(d, t) {
                    resetBtn();
                    if (keyEl) keyEl.value = '';
                    if (d && d.status === 'ok') {
                        petAiSetEndpoints(d.endpoints || [], d.api_key_hint || '', d.base_url || '');
                    }
                    if (window.showToast) showToast(T('petai.on_saved_toast', {}, 'AI 接口已接上（测试通过），找网站和桌宠都能用了'));
                }
            });
        });
        const testCurBtn = document.getElementById('petAiTestCurrentBtn');
        if (testCurBtn) testCurBtn.addEventListener('click', function() {
            const base = ((document.getElementById('petAiBase') || {}).value || '').trim();
            const model = ((document.getElementById('petAiModel') || {}).value || '').trim();
            const key = ((document.getElementById('petAiKey') || {}).value || '');
            if (!/^https?:\/\//i.test(base) || !model) {
                petAiModelsHint(T('petai.fill_base_model', {}, '先填接口地址和模型名再测'), 'text-warning');
                return;
            }
            const old = testCurBtn.textContent;
            testCurBtn.disabled = true;
            testCurBtn.textContent = T('petai.badge_testing', {}, '测试中…');
            petAiModelsHint(T('ga.testing_current', null, '正在测试当前模型…'), 'text-muted');
            petAiPost(PET_AI_URLS.modelTest, {base_url: base, api_key: key, model: model}).then(function(d) {
                testCurBtn.disabled = false;
                testCurBtn.textContent = old || T('tool.test-current-model', {}, '测当前模型');
                if (d && d.status === 'ok' && d.ok) {
                    petAiMarkPassed(base, model, key);
                    petAiModelsHint(T('petai.current_ok', { ms: (d.latency_ms || 0), model: model }, '✓ 当前模型可用（{ms}ms）：{model}'), 'text-success');
                } else {
                    petAiModelsHint(T('petai.current_fail', { msg: (d && d.message) || T('petai.test_failed', {}, '测试失败') }, '✗ 当前模型不可用：{msg}'), 'text-warning');
                }
                petAiRefreshStatus();   // 探活结果已落库,顺手把「上次可用/不可用」那行刷新
                petAiLoadLogs();
            }).catch(function() {
                testCurBtn.disabled = false;
                testCurBtn.textContent = old || T('tool.test-current-model', {}, '测当前模型');
                petAiModelsHint(T('petai.current_req_failed', {}, '✗ 当前模型测试请求失败'), 'text-warning');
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
                    title: T('ga.test_all_title', { n: n }, '测试全部 {n} 个模型？'),
                    body: T('ga.test_all_body', {}, '会逐个向接口发一次最小请求；若有免费池冷却，遇到限流会自动停止后续测试。'),
                    confirmLabel: T('ga.start_test', {}, '开始测试')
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
            petSay(T('petai.quick_no_key', {}, '先填本机接口和模型,我才能聊天~ 点「AI 接口」'), 3600);
            if (window.openGuestLocalAiPanel) window.openGuestLocalAiPanel();
            return;
        }
        if (!window.NAV_GUEST_MODE && petAiReady === false) {
            petSay(T('petai.quick_not_ready', {}, '我的大脑还没接上呢,点顶栏「AI 接口」配置一下~'), 3400);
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
            input.placeholder = T('petai.input_ph', {}, '立即回复：跟小鲸鱼说点什么…（Enter 发送）');
            input.className = 'form-control form-control-sm';
            input.style.border = 'none';
            input.style.boxShadow = 'none';
            input.style.background = 'transparent';
            input.style.color = 'var(--bs-body-color)';
            const send = document.createElement('button');
            send.type = 'button';
            send.textContent = T('petai.send', {}, '发送');
            send.className = 'btn btn-sm btn-success';
            const expand = document.createElement('button');
            expand.type = 'button';
            expand.id = 'navPetChatExpand';
            expand.textContent = T('petai.chat_window', {}, '聊天窗口');
            expand.title = T('petai.chat_window_title', {}, '打开微信式聊天窗口');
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
        petSay(T('petai.thinking', {}, '让我想想…'), 8000);
        const quickChatReq = (window.NAV_GUEST_MODE && window.navGuestAi)
            ? window.navGuestAi.chat(text, petChatHistory)
            : petAiPost(PET_AI_URLS.chat, {text: text});
        quickChatReq.then(function(d) {
            petAiBusy = false;
            if (d.status === 'ok') {
                petAiReady = true;
                window.navPetState('happy');
                if (d.actions && d.actions.length) {
                    petChatAppend('pet', d.reply || '', [], true, d.reasoning || '',
                                  {model: d.model || '', elapsed_ms: d.elapsed_ms}, d.actions);
                    petSay((d.reply || '') + T('petai.action_confirm_hint', {}, '（有个操作等你确认，打开聊天窗口看看）'),
                           Math.max(4000, Math.min(12000, (d.reply || '').length * 120)));
                } else {
                    petSay(d.reply, Math.max(4000, Math.min(12000, d.reply.length * 120)));
                }
                if (d.meme) petMeme(d.meme);
                petBeep('greet');
            } else {
                if (d.configured === false) petAiReady = false;
                petSay(d.message || T('petai.reply_lost', {}, '我走神了，再说一遍好不好'), 4200);
            }
        }).catch(function() {
            petAiBusy = false;
            petSay(T('petai.network_busy', {}, '网络好像不太顺，等下再聊'), 3200);
        });
    }
    // ===== 微信式聊天窗口(2026-11-18):和快捷气泡并存 =====
    const PET_CHAT_LS = 'navPetChatHistoryV1', PET_CHAT_MODE_LS = 'navPetChatMode';
    const PET_CHAT_QUICK_KEYS = { random: 'petai.quick_random', search: 'petai.quick_search', stats: 'petai.quick_stats',
        'ai-find': 'petai.quick_aifind', 'ai-classify': 'petai.quick_aiclassify' };
    const PET_CHAT_QUICK_ZH = { random: '🎲 随机站', search: '🔎 搜站', stats: '📊 站点统计',
        'ai-find': '🤖 AI 找站', 'ai-classify': '🏷 AI 分类' };
    let petChatHistory = (function() {
        try {
            const a = JSON.parse(window.navStorageGet(PET_CHAT_LS) || '[]');
            return Array.isArray(a) ? a.slice(-40).map(function(m) { if (m && m.streaming) m.streaming = false; return m; }) : [];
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
            t.textContent = T('petai.typing', {}, '小鲸鱼正在输入…');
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
            empty.textContent = T('petai.chat_empty', {}, '点下面的快捷操作，或直接问我在找什么站。');
            box.appendChild(empty);
            return;
        }
        // 两个显示开关在宠物设置「💬 聊天」页签里,默认:思考显示、复制按钮不显示(2026-11-19)
        const showReasoning = window.navStorageGet('navPetChatReasoning') !== '0';
        const showCopy = window.navStorageGet('navPetChatCopy') === '1';
        petChatHistory.forEach(function(m) {
            const div = document.createElement('div');
            div.className = 'nav-pet-msg ' + (m.role === 'user' ? 'user' : (m.role === 'system' ? 'system' : 'pet')) + (m.streaming ? ' is-streaming' : '');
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
            if (m.actions && m.actions.length) {
                const actWrap = document.createElement('div');
                actWrap.className = 'nav-pet-actions';
                m.actions.forEach(function(act) {
                    actWrap.appendChild(petChatActionCard(act, m));
                });
                div.appendChild(actWrap);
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
                    copyReply.textContent = T('petai.copy_reply', {}, '复制回复');
                    copyReply.addEventListener('click', function() {
                        petCopyText(m.text).then(function(ok) {
                            copyReply.textContent = ok ? T('petai.copied', {}, '已复制') : T('tip.copy-failed', {}, '复制失败');
                            setTimeout(() => copyReply.textContent = T('petai.copy_reply', {}, '复制回复'), 1400);
                        });
                    });
                    actions.appendChild(copyReply);
                }
                if (m.reasoning && showReasoning) {
                    const copyThink = document.createElement('button');
                    copyThink.type = 'button';
                    copyThink.className = 'nav-pet-msg-copy';
                    copyThink.textContent = T('petai.copy_think', {}, '复制思考');
                    copyThink.addEventListener('click', function() {
                        petCopyText(m.reasoning).then(function(ok) {
                            copyThink.textContent = ok ? T('petai.copied', {}, '已复制') : T('tip.copy-failed', {}, '复制失败');
                            setTimeout(() => copyThink.textContent = T('petai.copy_think', {}, '复制思考'), 1400);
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
        if (meta.degraded) parts.push(T('petai.degraded', {}, '兜底语料'));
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
        label.textContent = T('petai.think_detail', {}, '思考详情');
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
    function petChatAppend(role, text, links, save, reasoning, meta, actions) {
        petChatHistory.push({role: role, text: String(text || ''), links: links || [],
                             reasoning: String(reasoning || ''), meta: meta || {},
                             actions: Array.isArray(actions) ? actions : []});
        if (save !== false) petChatSaveHistory();
        petChatRender();
        return petChatHistory[petChatHistory.length - 1];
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
            '<div><div class="nav-pet-chat-title">' + T('petai.chat_title', {}, '小鲸鱼') + '</div>' +
            '<div class="nav-pet-chat-sub" id="navPetChatSub">' + T('petai.chat_sub', {}, 'AI 桌宠') + '</div></div>' +
            '<div class="nav-pet-chat-headbtns">' +
            '<button type="button" id="navPetChatGear" title="' + T('petai.gear_title', {}, '聊天设置') + '"><i class="fas fa-gear"></i></button>' +
            '<button type="button" id="navPetChatClose" title="' + T('card.close', {}, '关闭') + '"><i class="fas fa-xmark"></i></button></div></div>' +
            '<div id="navPetChatSetPop">' +
            '<div class="nav-pet-set-row"><b>' + T('petai.mode_label', {}, '点桌宠默认打开') + '</b></div>' +
            '<div class="nav-pet-set-row"><button type="button" data-chat-mode="quick">' + T('petai.mode_quick', {}, '快捷气泡') + '</button>' +
            '<button type="button" data-chat-mode="window">' + T('petai.chat_window', {}, '聊天窗口') + '</button></div>' +
            '<div class="nav-pet-set-sep"></div>' +
            '<div class="nav-pet-set-row"><button type="button" id="navPetChatClear">' + T('petai.clear_history', {}, '清空聊天记录') + '</button>' +
            '<button type="button" id="navPetChatOpenSet">' + T('settings.pet-settings', {}, '宠物设置…') + '</button>' +
            '<button type="button" id="navPetChatOpenAi">' + T('petai.open_ai', {}, 'AI 接口…') + '</button></div></div>' +
            '<div id="navPetChatMsgs"></div><div id="navPetChatQuick"></div>' +
            '<div id="navPetChatCompose"><textarea id="navPetChatText" rows="1" maxlength="2000" ' +
            'placeholder="' + T('petai.input_ph2', {}, '跟小鲸鱼聊聊，或点上面的快捷操作…') + '"></textarea>' +
            '<button type="button" id="navPetChatWinSend">' + T('petai.send', {}, '发送') + '</button></div>' +
            '<div class="nav-pet-resize-grip" id="navPetChatGrip" title="' + T('petai.grip_title', {}, '拖动调整聊天窗口大小') + '"></div>';
        document.body.appendChild(win);
        const quick = document.getElementById('navPetChatQuick');
        PET_CHAT_QUICK_DEF.forEach(function(item) {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'nav-pet-qbtn';
            b.dataset.quick = item[0];
            b.textContent = T(PET_CHAT_QUICK_KEYS[item[0]], {}, PET_CHAT_QUICK_ZH[item[0]]);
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
            petChatAppend('system', T('petai.history_cleared', {}, '聊天记录已清空'), [], true);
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
                chatInp.placeholder = T('petai.search_ph', {}, '输入要搜的站点关键词，回车搜索…');
                chatInp.focus();
                return;
            }
            petChatPendingAction = '';   // 点别的快捷项要离开「搜站输入」态,别让下一句被当关键词搜掉
            chatInp.placeholder = T('petai.input_ph2', {}, '跟小鲸鱼聊聊，或点上面的快捷操作…');
            if (id === 'ai-find') {
                petChatAppend('system', T('petai.opened_find', {}, '已打开「AI 找网站」'), [], true);
                petChatWindowClose();
                if (window.NAV_GUEST_MODE && window.navGuestAi) window.navGuestAi.openFind();
                else if (window.navAiOpen) window.navAiOpen();
                return;
            }
            if (id === 'ai-classify') {
                petChatAppend('system', T('petai.opened_classify', {}, '已打开「AI 分类」'), [], true);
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
            ? (window.navGuestAi && window.navGuestAi.configured() ? T('petai.sub_key_local', {}, '自带 Key · 仅本机') : T('petai.sub_key_off', {}, '未配置 · 点 ⚙️ 填接口'))
            : ((petAiReady === false) ? T('petai.sub_not_ready', {}, 'AI 未配置 · 快捷操作可用') : T('petai.chat_sub', {}, 'AI 桌宠'));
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
        if (inp) inp.placeholder = T('petai.input_ph2', {}, '跟小鲸鱼聊聊，或点上面的快捷操作…');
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
        const labels = {random: 'petai.quick_random_name', stats: 'petai.quick_stats_name'};
        const zhLabels = {random: '随机来一个站点', stats: '看看站点统计'};
        if (action !== 'search') petChatAppend('user', labels[action] ? T(labels[action], {}, zhLabels[action]) : action);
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
                petChatAppend('pet', (d && d.message) || T('petai.action_failed', {}, '这个操作没成功，再试一次？'), [], true);
            }
        }).catch(function() {
            petChatWinBusy = false;
            petChatTyping(false);
            petChatAppend('pet', T('petai.network_retry', {}, '网络好像不太顺，等下再试'), [], true);
        });
    }
    // ===== 受控 Tool Calling 确认卡片(2026-12-31):写操作必须用户点确认才生效 =====
    function petChatActionsPaint(m) {
        petChatSaveHistory();
        petChatRender();
    }
    function petChatActionCard(act, msg) {
        const card = document.createElement('div');
        card.className = 'nav-pet-action' + (act.status && act.status !== 'pending' ? ' is-' + act.status : '');
        const title = document.createElement('div');
        title.className = 'nav-pet-action-title';
        title.textContent = (act.type === 'create_bookmark' ? '📑 ' : '🎨 ') + (act.title || T('petai.action_pending', {}, '待确认操作'));
        card.appendChild(title);
        const sum = document.createElement('div');
        sum.className = 'nav-pet-action-summary';
        if (act.type === 'create_bookmark' && act.draft) {
            sum.textContent = T('petai.action_add', { name: act.draft.name, url: act.draft.url, category: act.draft.category, subcat: act.draft.subcat ? ' / ' + act.draft.subcat : '' }, '将添加：{name} → {url}（{category}{subcat}）');
        } else {
            sum.textContent = act.summary || '';
        }
        card.appendChild(sum);
        if (act.draft && act.draft.reason) {
            const why = document.createElement('div');
            why.className = 'nav-pet-action-reason';
            why.textContent = T('petai.action_reason', { reason: act.draft.reason }, '理由：{reason}');
            card.appendChild(why);
        }
        if (act.status === 'pending') {
            const row = document.createElement('div');
            row.className = 'nav-pet-action-btns';
            const ok = document.createElement('button');
            ok.type = 'button';
            ok.className = 'btn btn-sm btn-primary nav-pet-action-ok';
            ok.textContent = act.type === 'create_bookmark' ? T('petai.action_ok_add', {}, '确认添加') : T('petai.action_ok_switch', {}, '确认切换');
            const cancel = document.createElement('button');
            cancel.type = 'button';
            cancel.className = 'btn btn-sm btn-outline-secondary nav-pet-action-cancel';
            cancel.textContent = T('common.cancel', {}, '取消');
            ok.addEventListener('click', function() {
                ok.disabled = true; cancel.disabled = true;
                act.status = 'applying';
                petChatActionsPaint(msg);
                petChatApplyAction(act, msg);
            });
            cancel.addEventListener('click', function() {
                act.status = 'cancelled';
                petChatActionsPaint(msg);
            });
            row.appendChild(ok); row.appendChild(cancel);
            card.appendChild(row);
        } else {
            const state = document.createElement('div');
            state.className = 'nav-pet-action-state';
            state.textContent = {applying: T('petai.state_applying', {}, '正在处理…'), done: T('petai.state_done', {}, '✓ 已确认生效'), cancelled: T('fs.cancelled', {}, '已取消'), error: T('petai.state_error', { error: act.error || T('ie.operation-failed', {}, '操作失败') }, '✗ {error}')}[act.status] || '';
            card.appendChild(state);
        }
        return card;
    }
    function petChatApplyAction(act, msg) {
        if (act.type === 'toggle_theme') {
            try {
                if (act.theme && typeof window.navApplyTheme === 'function') window.navApplyTheme(act.theme);
                if (act.mode && typeof window.navSetColorMode === 'function') window.navSetColorMode(act.mode);
                act.status = 'done';
                if (window.showToast) showToast(T('petai.theme_ok', {}, '主题已切换'));
            } catch (e) { act.status = 'error'; act.error = T('petai.theme_fail', {}, '主题切换失败'); }
            petChatActionsPaint(msg);
            return;
        }
        if (act.type === 'create_bookmark') {
            if (!PET_AI_URLS.toolApply) { act.status = 'error'; act.error = T('petai.endpoint_missing', {}, '接口地址缺失'); petChatActionsPaint(msg); return; }
            petAiPost(PET_AI_URLS.toolApply, {action: 'create_bookmark', draft: act.draft || {}}).then(function(d) {
                if (d && d.status === 'ok') {
                    act.status = 'done';
                    if (window.showToast) showToast(T('petai.added_bookmark', { name: (d.site && d.site.name) || '' }, '已添加书签：{name}'));
                    try { window.dispatchEvent(new CustomEvent('nav:site-added')); } catch (e) {}
                } else {
                    act.status = 'error';
                    act.error = (d && d.message) || T('nail.save-failed', {}, '保存失败');
                }
                petChatActionsPaint(msg);
            }).catch(function(err) {
                act.status = 'error';
                act.error = (err && err.message) || T('petai.net_error', {}, '网络错误');
                petChatActionsPaint(msg);
            });
            return;
        }
        act.status = 'done';
        petChatActionsPaint(msg);
    }
    // ===== SSE 流式聊天(2026-12-31):逐字上屏 + 工具进度;不可用时回退普通 POST =====
    function petChatStreamSupported() {
        return !!(window.fetch && window.ReadableStream && window.TextDecoder
            && PET_AI_URLS.chatStream && !(window.NAV_GUEST_MODE && window.navGuestAi));
    }
    function petChatStreamSend(text, live, onEvent) {
        return fetch(PET_AI_URLS.chatStream, {
            method: 'POST',
            headers: {'Content-Type': 'application/json', 'X-CSRFToken': csrf(), 'Accept': 'text/event-stream'},
            body: JSON.stringify({text: text})
        }).then(function(resp) {
            const ct = (resp.headers.get('content-type') || '').toLowerCase();
            if (!resp.ok || ct.indexOf('text/event-stream') === -1 || !resp.body || !resp.body.getReader) {
                let body = Promise.resolve(null);
                try { body = resp.json(); } catch (e) { body = Promise.resolve(null); }
                return body.catch(function() { return null; }).then(function(d) {
                    const err = new Error('stream_unavailable');
                    err.payload = d;
                    throw err;
                });
            }
            const reader = resp.body.getReader();
            const decoder = new TextDecoder('utf-8');
            let buf = '';
            function handleBlock(block) {
                let dataLine = '';
                block.split(/\r?\n/).forEach(function(line) {
                    if (line.indexOf('data:') === 0) dataLine += line.slice(5).trim();
                });
                if (!dataLine) return;
                let ev;
                try { ev = JSON.parse(dataLine); } catch (e) { return; }
                if (ev && ev.type) onEvent(ev);
            }
            function pump() {
                return reader.read().then(function(r) {
                    if (r.done) {
                        if (buf.trim()) handleBlock(buf);
                        return true;
                    }
                    buf += decoder.decode(r.value, {stream: true});
                    let idx;
                    while ((idx = buf.indexOf('\n\n')) >= 0) {
                        const block = buf.slice(0, idx);
                        buf = buf.slice(idx + 2);
                        handleBlock(block);
                    }
                    return pump();
                });
            }
            return pump();
        });
    }
    function petChatWindowSendStream(text) {
        const live = petChatAppend('pet', '', [], false, '', {}, []);
        live.streaming = true;
        let paintTimer = null;
        function paintLive() {
            if (paintTimer) return;
            paintTimer = setTimeout(function() {
                paintTimer = null;
                live.streaming = false;
                petChatRender();
                live.streaming = true;
            }, 50);
        }
        function finishLive() {
            if (paintTimer) { clearTimeout(paintTimer); paintTimer = null; }
            live.streaming = false;
            petChatSaveHistory();
            petChatRender();
        }
        let gotDone = false;
        let streamError = null;
        const streamReq = petChatStreamSend(text, live, function(ev) {
            if (ev.type === 'delta') {
                live.text = (live.text || '') + (ev.text || '');
                petChatTyping(false);
                paintLive();
            } else if (ev.type === 'reasoning') {
                live.reasoning = (live.reasoning || '') + (ev.text || '');
                paintLive();
            } else if (ev.type === 'round') {
                live.text = '';
                live.reasoning = '';
                paintLive();
            } else if (ev.type === 'tool') {
                petChatTyping(false);
                const t = document.createElement('div');
                t.id = 'navPetChatTyping';
                t.className = 'nav-pet-msg system';
                const toolKeys = {search_bookmarks: 'petai.tool_search', find_unused_sites: 'petai.tool_unused',
                    suggest_reorganization: 'petai.tool_reorg', check_dead_links: 'petai.tool_deadlinks',
                    create_bookmark_draft: 'petai.tool_draft', toggle_theme: 'petai.tool_theme'};
                const toolZh = {search_bookmarks: '翻找书签', find_unused_sites: '排查闲置站点',
                    suggest_reorganization: '分析分类结构', check_dead_links: '抽检链接死活',
                    create_bookmark_draft: '准备书签草稿', toggle_theme: '准备切换主题'};
                const toolName = toolKeys[ev.name] ? T(toolKeys[ev.name], {}, toolZh[ev.name]) : ev.name;
                t.textContent = ev.state === 'running'
                    ? T('petai.tool_running', { name: toolName }, '🔧 小鲸鱼正在{name}…')
                    : (ev.ok === false ? T('petai.tool_failed_summary', { name: toolName, summary: ev.summary || T('petai.tool_failed', {}, '没成功') }, '✓ {name}（{summary}）')
                    : T('petai.tool_done', { name: toolName }, '✓ {name} 完成'));
                const box = document.getElementById('navPetChatMsgs');
                if (box) { const old = document.getElementById('navPetChatTyping'); if (old) old.remove(); box.appendChild(t); petChatScroll(); }
            } else if (ev.type === 'done') {
                gotDone = true;
                live.streaming = false;
                live.text = ev.reply || '';
                live.reasoning = ev.reasoning || '';
                live.meta = {model: ev.model || '', elapsed_ms: ev.elapsed_ms};
                live.actions = Array.isArray(ev.actions) ? ev.actions : [];
                finishLive();
                if (ev.meme) petMeme(ev.meme);
                window.navPetState('happy');
                petBeep('greet');
            } else if (ev.type === 'error') {
                streamError = ev.message || T('petai.ai_unavailable', {}, 'AI 接口暂时不可用');
            }
        });
        return streamReq.then(function() {
            if (paintTimer) { clearTimeout(paintTimer); paintTimer = null; }
            live.streaming = false;
            if (gotDone) { petChatWinBusy = false; petChatTyping(false); return; }
            // 流意外中断且没有正文:移除占位,回退普通 POST
            if (!live.text) {
                const i = petChatHistory.indexOf(live);
                if (i >= 0) petChatHistory.splice(i, 1);
                petChatRender();
                throw new Error('empty_stream');
            }
            finishLive();
            petChatWinBusy = false;
            petChatTyping(false);
        }).catch(function(err) {
            if (paintTimer) { clearTimeout(paintTimer); paintTimer = null; }
            live.streaming = false;
            if (gotDone) { petChatWinBusy = false; petChatTyping(false); return; }
            const i = petChatHistory.indexOf(live);
            if (i >= 0 && !live.text) { petChatHistory.splice(i, 1); petChatRender(); }
            return petChatWindowSendFallback(text, live, streamError || (err && err.payload && err.payload.message));
        });
    }
    function petChatWindowSendFallback(text, liveMsg, streamErrMsg) {
        const chatReq = (window.NAV_GUEST_MODE && window.navGuestAi)
            ? window.navGuestAi.chat(text, petChatHistory)
            : petAiPost(PET_AI_URLS.chat, {text: text});
        return chatReq.then(function(d) {
            petChatWinBusy = false;
            petChatTyping(false);
            if (d && d.status === 'ok') {
                petAiReady = true;
                const meta = {model: d.model || '', elapsed_ms: d.elapsed_ms, source: d.source || '', degraded: !!d.degraded};
                if (liveMsg && petChatHistory.indexOf(liveMsg) >= 0) {
                    liveMsg.text = d.reply || '';
                    liveMsg.reasoning = d.reasoning || '';
                    liveMsg.meta = meta;
                    liveMsg.actions = Array.isArray(d.actions) ? d.actions : [];
                    petChatSaveHistory();
                    petChatRender();
                } else {
                    petChatAppend('pet', d.reply || '', [], true, d.reasoning || '', meta, d.actions || []);
                }
                if (d.meme) petMeme(d.meme);
                window.navPetState('happy');
                petBeep('greet');
            } else {
                if (d && d.configured === false) petAiReady = false;
                const msg = (d && d.message) || streamErrMsg || T('petai.reply_lost', {}, '我走神了，再说一遍好不好');
                if (liveMsg && petChatHistory.indexOf(liveMsg) >= 0) {
                    liveMsg.text = msg; liveMsg.streaming = false;
                    petChatSaveHistory(); petChatRender();
                } else {
                    petChatAppend('pet', msg, [], true);
                }
            }
        }).catch(function() {
            petChatWinBusy = false;
            petChatTyping(false);
            const msg = streamErrMsg || T('petai.network_busy', {}, '网络好像不太顺，等下再聊');
            if (liveMsg && petChatHistory.indexOf(liveMsg) >= 0 && !liveMsg.text) {
                liveMsg.text = msg; liveMsg.streaming = false;
                petChatSaveHistory(); petChatRender();
            } else {
                petChatAppend('pet', msg, [], true);
            }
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
            inp.placeholder = T('petai.input_ph2', {}, '跟小鲸鱼聊聊，或点上面的快捷操作…');
            petChatQuickSend('search', text);
            return;
        }
        if (text.charAt(0) === '/' && petCommand(text)) {
            petChatAppend('system', T('petai.cmd_executed', { text: text }, '已执行动作指令：{text}'), [], true);
            return;
        }
        petChatAppend('user', text);
        petChatWinBusy = true;
        petChatTyping(true);
        petPlayByName(PET_POOL.work[0]);
        if (petChatStreamSupported()) {
            petChatWindowSendStream(text);
            return;
        }
        petChatWindowSendFallback(text, null, '');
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
            petSay(window.NAV_GUEST_MODE ? T('petai.balance_no_key', {}, '还没填本机接口,查不了余额~ 点「AI 接口」配置')
                : T('petai.balance_no_ready', {}, '还没接 AI 接口,查不了余额~ 点顶栏「AI 接口」配置'), 3600);
            return;
        }
        petSay(T('petai.balance_looking', {}, '我看看钱包…'), 4000);
        const balReq = (window.NAV_GUEST_MODE && window.navGuestAi)
            ? window.navGuestAi.balance()
            : petAiFetch(PET_AI_URLS.balance, null, 15000).then(r => r.json());
        balReq.then(function(d) {
            if (d.status !== 'ok') { petSay(d.message || T('petai.balance_none', {}, '查不到余额'), 3600); return; }
            petAiReady = true;
            const bal = parseFloat(d.total_balance);
            if (isNaN(bal)) { petSay(T('petai.balance_missing', {}, '钱包好像被谁藏起来了…'), 3200); return; }
            const pct = Math.max(0, Math.min(100, bal));   // 余额绝对值当满格百分比的近似(dsh-pet 同款分档)
            const idx = pct <= 0 ? 0 : Math.min(5, Math.floor(pct / 20) + 1);
            petPlayByName(PET_POOL.balance[Math.min(idx, PET_POOL.balance.length - 1)]);
            petSay(d.is_available ? T('petai.balance_ok', { balance: d.total_balance, currency: d.currency }, '💰 余额还有 {balance} {currency}') : T('petai.balance_dead', { balance: d.total_balance, currency: d.currency }, '⚠️ 账户已不可用,余额 {balance} {currency}'), 6000, PET_BUBBLE_PRIO.balance);
             petBeep('ding');
         }).catch(function() { petSay(T('petai.balance_fail', {}, '余额查询失败了,网络可能不太好'), 3200); });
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
