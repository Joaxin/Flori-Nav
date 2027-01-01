/* 访客本机 AI 套件：找站 / 分类 / 对话 / 快捷问答 / 碎碎念 / 余额，直连访客自己的 OpenAI 兼容接口，不经过本站服务端。
   自带 Key 与接口档案只保存在本次会话内存（不落 navStore/localStorage）；对话历史/日志等非敏感项仍走既有持久化。
   上游缺 CORS 明确提示；不调用本站写接口。
   对外：window.navGuestAi / window.openGuestLocalAiPanel / window.navGuestProbeUrl。 */
(function () {
    'use strict';
    if (!window.NAV_GUEST_MODE) return;

    var CFG_KEY = 'navGuestAiCfgV1';
    var EP_KEY = 'navGuestAiEndpointsV1';   // 成功用过的接口档案:多接口切换不用重填
    var HIST_KEY = 'navGuestAiHistoryV1';
    var LOG_KEY = 'navGuestAiLogV1';
    var HIST_MAX = 40;
    var LOG_MAX = 100;
    var DRAFT_MAX = 15;
    var CLASSIFY_BATCH = 40;
    var CLASSIFY_MAX = 200;
    var TAG_SEED = ['免费', '开源', '需代理', '免登录', '需订阅'];
    var MEME_NAMES = ['Ciallo', 'token给妈妈保管', '假如给我三天多模态', '先养着吧', '厉害了我的鲸',
        '压力一只大肥鱼', '可爱', '吃白饭的大肥鱼', '吃饱饱摸肚子', '哦鲸鲸', '哪来的电脑病毒',
        '大师这个区是什么意思', '大烧货', '大的药来了', '大的要来啦', '完蛋了把黄油删了',
        '就一碗', '就骚了怎么滴吧', '我不更新你们用什么', '死掉了', '深度睡眠', '电死你',
        '要不直接骂他', '誓死践行开源精神', '除了调情没啥用', '鱼片有资源吗', '黎曼猜想没证明喵'];

    var PET_DEFAULT_PERSONA =
        '你是主人浏览器里的Q版蓝发小女仆(小鲸鱼),会时不时碎碎念一句。' +
        '说话要自然随意、短短一句(20字以内),温柔乖巧带点俏皮,说人话不啰嗦,' +
        '不要解释你自己,不要提你是AI。';

    // 提示词统一读共享契约 #navAiSpec（nav/static/nav-ai-spec.json，服务端模板 json_script 注入），
    // 避免主人端/访客端两份提示词漂移；拿不到时退到最小可用的短句。
    var NAV_AI_SPEC = (function () {
        try {
            var el = document.getElementById('navAiSpec');
            var obj = el ? JSON.parse(el.textContent || '{}') : {};
            return obj && typeof obj === 'object' ? obj : {};
        } catch (e) { return {}; }
    })();
    function specPrompt(name, fallback) {
        var p = (NAV_AI_SPEC.prompts || {})[name];
        return (typeof p === 'string' && p) ? p : fallback;
    }
    var SITE_SYSTEM_PROMPT = specPrompt('site_system',
        '你是导航站的选站编辑，按分类推荐真实稳定常用的网站，只输出 JSON 数组，不要输出其他文字。');
    var CLASSIFY_SYSTEM_PROMPT = specPrompt('classify_system',
        '你是导航站的分类编辑，只输出 JSON 数组，不要任何解释文字。');
    var SUGGEST_SYSTEM_PROMPT = specPrompt('guest_suggest_system',
        '你是网址导航站的书签归类助手。只输出一个 JSON 数组,数组里只有一个对象,字段: category(大类,必须从给定清单里选), subcat(小分类,可空),description(一句 ≤20 字精炼中文简介), tags(字符串数组,最多 5 个), icon_text(1-2 个字的图标文字)。不要解释,不要代码围栏。');

    var cfgCache = null;
    var cfgReady = null;
    var findDrafts = [];
    var findMeta = {};
    var classifyItems = [];
    var classifyRows = [];
    var classifyAdopt = [];
    var saveTimer = null;
    var guestModels = [];   // 最近一次读到的模型列表,给「分类模型 ▾」用

    function storeGet(key, fallback) {
        if (window.navStore && window.navStore.get) {
            return window.navStore.get(key, null).then(function (v) { return v == null ? fallback() : v; })
                .catch(fallback);
        }
        try { var raw = window.navStorageGet(key); return Promise.resolve(raw ? JSON.parse(raw) : fallback()); }
        catch (e) { return Promise.resolve(fallback()); }
    }
    function storeSet(key, val) {
        if (window.navStore && window.navStore.set) return window.navStore.set(key, val);
        try { localStorage.setItem(key, JSON.stringify(val)); return Promise.resolve(true); }
        catch (e) { return Promise.resolve(false); }
    }
    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
        });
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
    function toast(msg) {
        if (window.navToast) window.navToast(msg);
        else if (window.console) console.warn('[nav-guest-ai] ' + msg);
    }
    function cleanCfg(raw) {
        raw = raw && typeof raw === 'object' ? raw : {};
        return {
            baseUrl: String(raw.baseUrl || '').trim().replace(/\/+$/, ''),
            apiKey: String(raw.apiKey || '').trim(),
            model: String(raw.model || '').trim(),
            modelClassify: String(raw.modelClassify || '').trim(),
            modelPet: String(raw.modelPet || '').trim(),
            modelFast: String(raw.modelFast || '').trim(),
            persona: String(raw.persona || '').slice(0, 2000),
            memoryRounds: Math.max(0, Math.min(20, Number(raw.memoryRounds) || 5))
        };
    }
    function loadCfg() {
        if (cfgReady) return cfgReady;
        // 自带 Key 只保存在本次会话内存:不读 navStore/localStorage,刷新或新标签即清。
        cfgCache = cleanCfg({});
        cfgReady = Promise.resolve(cfgCache);
        return cfgReady;
    }
    function cfg() { return cfgCache || cleanCfg({}); }
    function configured() { var c = cfg(); return !!(c.baseUrl && c.model); }
    function modelFor(task) {
        var c = cfg();
        if (task === 'classify') return c.modelClassify || c.model;
        // 桌宠聊天优先 modelPet;碎碎念/单站归类/站内搜索走快模型(留空回落主模型);批量找站仍走主模型。
        if (task === 'pet') return c.modelPet || c.model;
        if (task === 'whisper' || task === 'suggest' || task === 'search') return c.modelFast || c.model;
        return c.model;
    }
    function saveCfg(next) {
        cfgCache = cleanCfg(next);
        cfgReady = Promise.resolve(cfgCache);
        // Key 不落盘:只留在本次会话内存,刷新页面/新标签后需重新填写。
        window.dispatchEvent(new CustomEvent('nav-guest-ai-config', { detail: cfgCache }));
        return Promise.resolve(true);
    }
    // 桌宠设置页(人设/记忆轮数/桌宠模型)只改这三项,不碰接口地址和 Key
    function savePetConfig(patch) {
        patch = patch && typeof patch === 'object' ? patch : {};
        var current = cfg();
        return saveCfg({
            baseUrl: current.baseUrl,
            apiKey: current.apiKey,
            model: current.model,
            modelClassify: current.modelClassify,
            modelPet: patch.modelPet != null ? patch.modelPet : current.modelPet,
            modelFast: current.modelFast,
            persona: patch.persona != null ? patch.persona : current.persona,
            memoryRounds: patch.memoryRounds != null ? patch.memoryRounds : current.memoryRounds
        });
    }
    // 只改一项时先把其余字段原样带上,避免把没动的配置清空
    function saveCfgPatch(patch) {
        var current = cfg();
        var next = {
            baseUrl: current.baseUrl, apiKey: current.apiKey, model: current.model,
            modelClassify: current.modelClassify, modelPet: current.modelPet,
            modelFast: current.modelFast,
            persona: current.persona, memoryRounds: current.memoryRounds
        };
        Object.keys(patch || {}).forEach(function (k) { next[k] = patch[k]; });
        return saveCfg(next);
    }

    // ===== 已保存的接口档案(2026-12-02):成功保存过的地址/Key/模型留一份,下次直接选 =====
    var epCache = [];
    var epReady = null;
    var epDelArm = null;
    function cleanEp(raw) {
        raw = raw && typeof raw === 'object' ? raw : {};
        return {
            baseUrl: String(raw.baseUrl || '').trim().replace(/\/+$/, ''),
            apiKey: String(raw.apiKey || '').trim(),
            model: String(raw.model || '').trim(),
            lastOkAt: Math.max(0, Number(raw.lastOkAt) || 0)
        };
    }
    function loadEps() {
        if (epReady) return epReady;
        // 接口档案同样只留本次会话内存,不持久化 Key 与地址档案。
        epCache = [];
        epReady = Promise.resolve(epCache);
        return epReady;
    }
    function saveEps() { return Promise.resolve(); }
    function epHost(ep) {
        try { return new URL(ep.baseUrl).host || ep.baseUrl; } catch (e) { return ep.baseUrl; }
    }
    function epTime(ts) {
        if (!ts) return '';
        var d = new Date(ts);
        function p(n) { return n < 10 ? '0' + n : String(n); }
        return (d.getMonth() + 1) + '-' + d.getDate() + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
    }
    function findEp(base) {
        var b = String(base || '').trim().replace(/\/+$/, '');
        for (var i = 0; i < epCache.length; i++) {
            if (epCache[i].baseUrl === b) return epCache[i];
        }
        return null;
    }
    function rememberEp(baseUrl, apiKey, model) {
        var base = String(baseUrl || '').trim().replace(/\/+$/, '');
        if (!base) return Promise.resolve();
        var key = String(apiKey || '').trim(), m = String(model || '').trim();
        var idx = -1;
        for (var i = 0; i < epCache.length; i++) {
            if (epCache[i].baseUrl === base) { idx = i; break; }
        }
        var row = {
            baseUrl: base,
            apiKey: key || (idx >= 0 ? epCache[idx].apiKey : ''),
            model: m || (idx >= 0 ? epCache[idx].model : ''),
            lastOkAt: Date.now()
        };
        if (idx >= 0) epCache[idx] = row; else epCache.push(row);
        epCache.sort(function (a, b) { return (b.lastOkAt || 0) - (a.lastOkAt || 0); });
        if (epCache.length > 20) epCache.length = 20;
        return saveEps();
    }
    function setBaseHint(text, cls) {
        var el = document.getElementById('gaiBaseHint');
        if (!el) return;
        el.textContent = text;
        el.className = 'small mt-1 text-' + (cls || 'muted');
    }
    function renderBaseMenu() {
        var menu = document.getElementById('gaiBaseMenu');
        if (!menu) return;
        menu.innerHTML = '';
        if (!epCache.length) {
            menu.innerHTML = '<span class="dropdown-item small text-muted disabled">' + T('ga.ep_empty', null, '还没有保存过的接口：填好点「保存」就会记下来') + '</span>';
            return;
        }
        epCache.forEach(function (ep) {
            var item = document.createElement('div');
            item.className = 'dropdown-item small d-flex align-items-start gap-2';
            item.setAttribute('role', 'button');
            item.setAttribute('tabindex', '0');
            item.dataset.ep = ep.baseUrl;
            var body = document.createElement('span');
            body.style.cssText = 'min-width:0;flex:1 1 auto';
            var name = document.createElement('b');
            name.style.cssText = 'display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis';
            name.textContent = epHost(ep);
            var sub = document.createElement('span');
            sub.className = 'text-muted';
            sub.style.cssText = 'display:block;font-size:.72rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis';
            sub.textContent = (ep.model || T('ga.no_model', null, '未存模型')) + (ep.apiKey ? T('ga.key_saved', null, ' · 已存 Key') : T('ga.key_none', null, ' · 无 Key'));
            body.appendChild(name); body.appendChild(sub); item.appendChild(body);
            var when = document.createElement('span');
            when.className = 'text-muted';
            when.style.cssText = 'font-size:.68rem;white-space:nowrap;padding-top:.15rem';
            when.textContent = epTime(ep.lastOkAt);
            item.appendChild(when);
            var del = document.createElement('button');
            del.type = 'button';
            del.className = 'btn btn-sm btn-link text-danger p-0';
            del.dataset.epDel = ep.baseUrl;
            del.title = T('ga.del_ep_title', null, '删除这条接口档案');
            del.textContent = '✕';
            item.appendChild(del);
            menu.appendChild(item);
        });
    }
    function applyEp(ep) {
        if (!ep) return;
        setVal('gaiBase', ep.baseUrl);
        setVal('gaiKey', ep.apiKey || '');
        setVal('gaiModel', ep.model || '');
        setBaseHint(T('ga.ep_selected_a', null, '已选存档：') + ep.baseUrl + (ep.model ? (' · ' + ep.model) : '') + T('ga.ep_selected_b', null, '；点「保存」生效。'), 'success');
        if (window.bootstrap && bootstrap.Dropdown) {
            var btn = document.getElementById('gaiBaseBtn');
            if (btn) bootstrap.Dropdown.getOrCreateInstance(btn).hide();
        }
    }
    function deleteEp(base, btn) {
        if (!base) return;
        if (epDelArm && epDelArm.base === base) {
            clearTimeout(epDelArm.timer);
            epDelArm = null;
            epCache = epCache.filter(function (e) { return e.baseUrl !== base; });
            saveEps();
            renderBaseMenu();
            if (valueOf('gaiBase') === base) setBaseHint(T('ga.ep_deleted_hint', null, '接口档案已删除；当前填的地址还在，点保存会重新记下。'), 'muted');
            toast(T('ga.ep_deleted', null, '已删除这条接口档案'));
            return;
        }
        if (epDelArm) clearTimeout(epDelArm.timer);
        epDelArm = { base: base, timer: setTimeout(function () {
            epDelArm = null;
            if (btn) btn.textContent = '✕';
        }, 4000) };
        if (btn) btn.textContent = T('ga.confirm_q', null, '确认?');
        toast(T('ga.confirm_again', null, '再点一次「确认?」才删除'));
    }
    function syncBaseSelection() {
        var base = String(valueOf('gaiBase') || '').trim().replace(/\/+$/, '');
        var ep = findEp(base);
        setBaseHint(ep
            ? (T('ga.ep_record_a', null, '这个地址有本次会话记录：') + (ep.apiKey ? T('ga.key_in_memory', null, 'Key 仅在内存') : T('ga.key_none2', null, '无 Key')) + T('ga.ep_record_b', null, '；刷新后需重填。'))
            : (base ? T('ga.new_ep', null, '新接口：填好地址、Key 和模型，仅本次会话内存生效。')
                    : T('ga.key_memory_note', null, 'Key 仅本次会话内存保存，刷新页面或打开新标签后需重新填写。')),
            ep ? 'success' : 'muted');
    }

    // ===== 本机调用日志(环形缓冲;只记任务/模型/成败/耗时/错误/时间,不存 Key 与报文) =====
    function appendLog(entry) {
        var clean = {
            task: String(entry.task || '').slice(0, 12),
            model: String(entry.model || '').slice(0, 100),
            ok: !!entry.ok,
            elapsed_ms: Math.max(0, Number(entry.elapsed_ms) || 0),
            error: String(entry.error || '').slice(0, 200),
            at: Date.now()
        };
        return storeGet(LOG_KEY, function () { return []; }).then(function (list) {
            if (!Array.isArray(list)) list = [];
            list.push(clean);
            if (list.length > LOG_MAX) list = list.slice(list.length - LOG_MAX);
            return storeSet(LOG_KEY, list);
        }).catch(function () {});
    }
    function readLogs() {
        return storeGet(LOG_KEY, function () { return []; }).then(function (list) {
            return Array.isArray(list) ? list.slice() : [];
        }).catch(function () { return []; });
    }
    function clearLogsStore() {
        if (window.navStore && window.navStore.remove) return window.navStore.remove(LOG_KEY);
        try { localStorage.removeItem(LOG_KEY); } catch (e) {}
        return Promise.resolve();
    }

    // ===== 通用接口调用 =====
    function AiError(message, kind) {
        this.name = 'AiError';
        this.message = message;
        this.kind = kind || '';
    }
    AiError.prototype = Object.create(Error.prototype);

    var GUEST_HARD_QUOTA_RE = /free usage limit|usage limit reached|quota exhausted|insufficient_quota|exceeded your current quota|free model quota|免费额度|额度已用|配额用尽/;
    var GUEST_UNSUPPORTED_RE = /unsupported|not supported|unrecognized|unknown|not allowed|does not support/;

    function parseRetryAfter(resp) {
        var raw = '';
        try {
            raw = resp && resp.headers && resp.headers.get
                ? (resp.headers.get('Retry-After') || resp.headers.get('retry-after') || '') : '';
        } catch (e) { raw = ''; }
        raw = String(raw || '').trim();
        if (!raw) return null;
        var n = Number(raw);
        if (isFinite(n) && n >= 0) return n;
        var t = Date.parse(raw);
        if (!isNaN(t)) return Math.max(0, (t - Date.now()) / 1000);
        return null;
    }

    function fetchChat(messages, opts) {
        opts = opts || {};
        var logTask = opts.task || 'chat';
        var modelTask = opts.modelTask || logTask;
        var started = Date.now();
        var resolvedModel = '';
        return loadCfg().then(function (c) {
            if (!c.baseUrl || !c.model) {
                var cfgErr = new AiError(T('ga.cfg_missing', null, '还没填接口地址和模型:点「AI 接口」填好再试(只存本机)。'), 'config');
                appendLog({ task: logTask, model: modelFor(modelTask), ok: false,
                    elapsed_ms: Date.now() - started, error: cfgErr.message });
                throw cfgErr;
            }
            var url = c.baseUrl + '/chat/completions';
            resolvedModel = opts.model || modelFor(modelTask);
            var body = {
                model: resolvedModel,
                messages: messages,
                temperature: opts.temperature == null ? 0.6 : opts.temperature
            };
            if (opts.maxTokens) body.max_tokens = opts.maxTokens;
            var headers = { 'Content-Type': 'application/json' };
            if (c.apiKey) headers.Authorization = 'Bearer ' + c.apiKey;
            var timeout = opts.timeout || 90;

            function guestRetryDelay(err) {
                if (!err || !err.httpStatus) return -1;
                if ([429, 500, 502, 503, 504].indexOf(err.httpStatus) === -1) return -1;
                if (err.httpStatus === 429) {
                    var low = String(err.retryBody || '');
                    if (GUEST_HARD_QUOTA_RE.test(low)) return -1;
                    if (err.retryAfter != null) {
                        if (err.retryAfter > 2) return -1;   // 长冷却直接失败，不替免费池续期
                        return Math.max(250, Math.round(err.retryAfter * 1000));
                    }
                }
                return 500;
            }
            function once(payload) {
                var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
                var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, timeout * 1000) : null;
                return fetch(url, {
                    method: 'POST', headers: headers, body: JSON.stringify(payload),
                    signal: ctrl ? ctrl.signal : undefined
                }).then(function (resp) {
                    // 超时计时器要盖到响应体读完:之前拿到响应头就清掉,body 卡在半路会永远不超时(2026-12-26)
                    var done = function () { if (timer) { clearTimeout(timer); timer = null; } };
                    if (resp.status === 200) return resp.json().finally(done);
                    return resp.text().finally(done).then(function (txt) {
                        var e = new AiError(T('ga.http_status_a', { status: resp.status }, '接口返回 {status}') + T('ga.http_status_b', { model: payload.model }, '(模型 {model}):')
                            + String(txt || '').slice(0, 180), 'http');
                        e.httpStatus = resp.status;
                        e.retryAfter = parseRetryAfter(resp);
                        e.retryBody = String(txt || '').toLowerCase();
                        throw e;
                    });
                }).catch(function (err) {
                    if (timer) clearTimeout(timer);
                    if (err && err.name === 'AbortError') throw new AiError(T('ga.timeout_s', { t: timeout }, '请求超时({t}s 没响应)'), 'timeout');
                    if (err instanceof AiError) throw err;
                    // TypeError = 浏览器网络层拒绝:最常见的是上游没开 CORS
                    throw new AiError(T('ga.cors_msg', null, '连不上接口:可能是上游没开放跨域(CORS),或地址/网络不通。本机网关(Ollama / one-api)一般可在设置里放行跨域。'), 'cors');
                });
            }
            function request(payload, allowTransient) {
                return once(payload).catch(function (err) {
                    if (err && err.httpStatus === 400) {
                        var low = String(err.retryBody || '');
                        var unsupported = GUEST_UNSUPPORTED_RE.test(low);
                        if (unsupported && low.indexOf('temperature') !== -1
                                && Object.prototype.hasOwnProperty.call(payload, 'temperature')) {
                            delete payload.temperature;
                            return request(payload, allowTransient);
                        }
                        if (unsupported && low.indexOf('max_tokens') !== -1
                                && Object.prototype.hasOwnProperty.call(payload, 'max_tokens')) {
                            payload.max_completion_tokens = payload.max_tokens;
                            delete payload.max_tokens;
                            return request(payload, allowTransient);
                        }
                        if (unsupported && low.indexOf('max_completion_tokens') !== -1
                                && Object.prototype.hasOwnProperty.call(payload, 'max_completion_tokens')) {
                            delete payload.max_completion_tokens;
                            return request(payload, allowTransient);
                        }
                    }
                    if (allowTransient) {
                        var delay = guestRetryDelay(err);
                        if (delay >= 0) {
                            return new Promise(function (res) { setTimeout(res, delay); })
                                .then(function () { return request(payload, false); });
                        }
                    }
                    throw err;
                });
            }
            return request(body, true).then(function (data) {
                var msg = data && data.choices && data.choices[0] && data.choices[0].message;
                var content = msg && (msg.content || msg.reasoning_content || msg.reasoning);
                if (!content) throw new AiError(T('ga.empty_content', null, '接口返回内容为空'));
                appendLog({ task: logTask, model: resolvedModel, ok: true,
                    elapsed_ms: Date.now() - started, error: '' });
                return { content: String(content).trim(), model: resolvedModel, elapsed_ms: Date.now() - started };
            }, function (err) {
                appendLog({ task: logTask, model: resolvedModel, ok: false,
                    elapsed_ms: Date.now() - started, error: err && err.message ? err.message : String(err) });
                throw err;
            });
        });
    }

    function extractJsonArray(text) {
        var raw = String(text || '').replace(/```(?:json)?/g, '').trim();
        var start = raw.indexOf('['), end = raw.lastIndexOf(']');
        if (start === -1 || end === -1 || end <= start) throw new Error(T('ga.no_json_array', null, '回复中没有 JSON 数组'));
        return JSON.parse(raw.slice(start, end + 1));
    }
    function cleanDraft(d) {
        if (!d || typeof d !== 'object') return null;
        var name = String(d.name || '').trim().slice(0, 100);
        var url = String(d.url || '').trim();
        if (!name || !/^https?:\/\//i.test(url)) return null;
        return {
            name: name, url: url.slice(0, 300),
            description: String(d.description || '').trim().slice(0, 200),
            subcat: String(d.subcat || '').trim().slice(0, 50)
        };
    }
    function parseSiteDrafts(text, count) {
        var raw = extractJsonArray(text);
        var out = [];
        for (var i = 0; i < raw.length && out.length < Math.min(count || 8, DRAFT_MAX); i++) {
            var d = cleanDraft(raw[i]);
            if (d) out.push(d);
        }
        if (!out.length) throw new Error(T('ga.candidates_empty', null, 'AI 返回的候选为空或格式不符'));
        return out;
    }
    function parseClassify(text, count) {
        var raw = extractJsonArray(text);
        var out = [];
        for (var i = 0; i < raw.length; i++) {
            var d = raw[i];
            if (!d || typeof d !== 'object') continue;
            var idx = parseInt(d.i, 10);
            if (!idx || idx < 1 || idx > count) continue;
            var cat = String(d.category || '').trim().slice(0, 50);
            if (!cat) continue;
            var tags = [];
            if (Array.isArray(d.tags)) {
                d.tags.slice(0, 4).forEach(function (t) {
                    if (t && typeof t === 'object') t = t.name;
                    t = String(t || '').trim().slice(0, 10);
                    if (t && tags.indexOf(t) < 0) tags.push(t);
                });
            }
            out.push({ i: idx, category: cat, subcat: String(d.subcat || '').trim().slice(0, 50),
                       tags: tags, reason: String(d.reason || '').trim().slice(0, 100) });
        }
        if (!out.length) throw new Error(T('ga.no_classify', null, '回复里没有可用的分类结果'));
        return out;
    }
    function chatJson(system, user, parse, opts) {
        opts = opts || {};
        var messages = [{ role: 'system', content: system }, { role: 'user', content: user }];
        return fetchChat(messages, opts).then(function (meta) {
            try {
                return { value: parse(meta.content, opts.count), meta: { model: meta.model, elapsed_ms: meta.elapsed_ms } };
            } catch (first) {
                var repair = messages.concat([
                    { role: 'assistant', content: String(meta.content).slice(0, 3000) },
                    { role: 'user', content: '上一次回复无法解析:' + String(first.message || first).slice(0, 150)
                        + '。\n请只输出一个 JSON 数组,不要任何解释文字,不要 ```json 代码围栏,'
                        + '字段与类型必须与上面要求完全一致。' }
                ]);
                return fetchChat(repair, { temperature: 0, timeout: 90, task: 'repair',
                    modelTask: opts.modelTask || opts.task, model: opts.model })
                    .then(function (m2) {
                        return { value: parse(m2.content, opts.count),
                                 meta: { model: meta.model, elapsed_ms: meta.elapsed_ms + m2.elapsed_ms, repaired: true } };
                    });
            }
        });
    }

    // ===== AI 推荐分类/标签/图标文字(与主人端 /api/nav/ai/suggest/ 同口径,只是走本机 Key 直连) =====
    function localCatList() {
        var cats = (window.navGuestLocal && window.navGuestLocal.categories()) || [];
        return cats.length ? cats : ['我的导入'];
    }
    function localTagVocab() {
        try {
            return (window.navGuestLocal && window.navGuestLocal.tagVocab()) || [];
        } catch (e) { return []; }
    }
    function parseSuggest(text) {
        var arr = extractJsonArray(text);
        var d = arr && arr[0];
        if (!d || typeof d !== 'object') throw new Error(T('gm.ai_no_suggest', null, 'AI 没给出建议'));
        var cats = localCatList();
        var cat = String(d.category || '').trim().slice(0, 50);
        if (cat && cats.indexOf(cat) < 0) cat = '';       // 只从库里现有大类里挑,不自造
        var tags = [];
        if (Array.isArray(d.tags)) {
            d.tags.slice(0, 5).forEach(function (t) {
                if (t && typeof t === 'object') t = t.name;
                t = String(t || '').trim().slice(0, 10);
                if (t && tags.indexOf(t) < 0) tags.push(t);
            });
        }
        function links(arr, needName) {
            var out = [];
            (Array.isArray(arr) ? arr : []).slice(0, 6).forEach(function (x) {
                if (!x || typeof x !== 'object') return;
                var u = String(x.url || '').trim().slice(0, 300);
                if (!/^https?:\/\//i.test(u)) return;
                var item = { url: u, description: String(x.description || '').trim().slice(0, 200) };
                item.name = String(x.name || '').trim().slice(0, 80);
                var tag = String(x.tag || '').trim().slice(0, 20);
                if (tag) item.tag = tag;
                if (needName && !item.name) item.name = '子页面';
                out.push(item);
            });
            return out;
        }
        return {
            category: cat,
            subcat: String(d.subcat || '').trim().slice(0, 50),
            description: String(d.description || '').replace(/\s+/g, ' ').trim().slice(0, 80),
            tags: tags,
            icon_text: String(d.icon_text || '').trim().slice(0, 2),
            children: links(d.children, true),
            alternates: links(d.alternates, false),
            new_category: !!d.new_category
        };
    }
    function suggestSite(info) {
        info = info || {};
        var name = String(info.name || '').trim().slice(0, 80);
        var url = String(info.url || '').trim().slice(0, 300);
        var desc = String(info.description || '').trim().slice(0, 200);
        if (!name && !url) return Promise.reject(new AiError(T('gm.need_name_url', null, '先填名称或网址'), 'input'));
        var cats = localCatList();
        var vocab = localTagVocab().slice(0, 80);
        var wantLinks = !!info.links;
        var system = SUGGEST_SYSTEM_PROMPT;
        if (wantLinks) {
            system = system.replace('不要解释', ', children(子网页数组,可空), alternates(备用网址数组,可空)。不要解释');
        }
        var user = '现有大类:' + cats.join('、') + '\n'
            + (vocab.length ? '现有标签词表(优先复用):' + vocab.join('、') + '\n' : '')
            + '约束: category 必须是现有大类之一;tags 优先用词表里的词;description 说清它是干什么的,不要抄长段元描述;icon_text 中文取前两字、英文取首字母。\n'
            + '站点: 名称「' + name + '」 网址 ' + url + (desc ? ' 简介「' + desc + '」' : '') + '\n'
            + (wantLinks
                ? 'children/alternates 里每项 {"name":"名称","url":"https://...","description":"一句话","tag":"自定义标签(可空)"};'
                    + '只给该站确定存在、可直接打开的地址,不确定就留空数组,绝不要猜路径。'
                    + '如果同一服务有官方国内版与国外版(或中国大陆站/国际站)两个独立入口,'
                    + '优先在 alternates 里各给一条,name 分别写「国内版」「国外版」(官方有固定地区名时用官方名),'
                    + '并给对应条目 tag 填「国内」「国外」;'
                    + '主站网址若是其中一个版本,另一个版本也要放进 alternates;不要拿第三方镜像冒充官方入口。'
                    + '子页/备用若有明确分组可填简短自定义 tag(如「文档」「工具」),拿不准就留空。'
                : '不要输出 children 或 alternates 字段。');
        return chatJson(system, user, parseSuggest, { task: 'suggest', temperature: 0.2, timeout: wantLinks ? 60 : 45, maxTokens: wantLinks ? 600 : 220 })
            .then(function (r) { return r.value; });
    }

    // ===== 提示词构造(与 nav/ai.py 同构) =====
    function localSites() {
        return window.navGuestLocal ? window.navGuestLocal.list() : [];
    }
    function buildSiteUser(category, sub, scene, count, existing, subOptions) {
        existing = existing || [];
        var rows = existing.slice(0, 50).map(function (s) { return '- ' + (s.name || '') + ' | ' + (s.url || ''); }).join('\n') || '(暂无)';
        var subs = (subOptions || []).filter(Boolean).map(String).join('、') || '(暂无)';
        return '导航大类:' + category + '\n'
            + '小分类:' + (sub || '(未指定)') + '\n'
            + '场景与要求:' + (scene || '(按分类补齐常用站点)') + '\n'
            + '推荐条数:' + count + '(可以少于这个数:不确定的站不要给,宁缺毋滥)\n'
            + '该分类下已有的站点(不要重复推荐,也不要推荐同一域名的不同页面):\n' + rows + '\n'
            + '该分类下已有的小分类命名(subcat 尽量对齐):' + subs + '\n\n'
            + '输出 JSON 数组,每个元素形如:\n'
            + '{"name": "站点通用名", "url": "https://真实首页地址", '
            + '"description": "中文一句话简介", "subcat": "适合的小分类名(≤10字,拿不准就留空)"}';
    }
    function buildSitePrompt(category, sub, scene, count) {
        var sites = localSites();
        var existing = sites.filter(function (s) { return s.category === category; })
            .map(function (s) { return { name: s.name, url: s.url }; });
        var subs = [];
        sites.forEach(function (s) {
            if (s.category === category && s.subcat) {
                s.subcat.split(/\s+[/>]\s+/).forEach(function (x) {
                    x = x.trim();
                    if (x && subs.indexOf(x) < 0) subs.push(x);
                });
            }
        });
        return SITE_SYSTEM_PROMPT + '\n\n---\n\n' + buildSiteUser(category, sub, scene, count, existing, subs);
    }
    function classifyCatalog() {
        var map = {};
        localSites().forEach(function (s) {
            if (s.archived || !s.category) return;
            map[s.category] = map[s.category] || [];
            String(s.subcat || '').split(/\s+[/>]\s+/).forEach(function (x) {
                x = x.trim();
                if (x && map[s.category].indexOf(x) < 0) map[s.category].push(x);
            });
        });
        return map;
    }
    function classifyTags() {
        var vocab = [], seen = {};
        (window.navGuestLocal ? window.navGuestLocal.tagVocab() : []).forEach(function (t) {
            if (!seen[t]) { seen[t] = 1; vocab.push(t); }
        });
        TAG_SEED.forEach(function (t) { if (!seen[t]) { seen[t] = 1; vocab.push(t); } });
        return vocab;
    }
    function buildClassifyUser(items, catalog, tags) {
        var cats = Object.keys(catalog || {});
        var catLine = cats.join(' / ') || '(暂无)';
        var subLines = [];
        cats.slice(0, 40).forEach(function (c) {
            var subs = (catalog[c] || []).slice(0, 8);
            if (subs.length) subLines.push('- ' + c + ':' + subs.join('、'));
        });
        var tagLine = (tags || []).join('、') || '(暂无)';
        var rows = items.map(function (it, i) {
            return (i + 1) + ' | ' + String(it.name || '').slice(0, 60) + ' | ' + String(it.url || '').slice(0, 120)
                + ' | 现分类:' + (String(it.category || '').slice(0, 30) || '(未分类)')
                + ' | 现标签:' + ((it.tags || []).join('、') || '无')
                + ' | 简介:' + (String(it.description || '').slice(0, 80) || '无');
        }).join('\n');
        return '可用的大类(优先复用):' + catLine + '\n'
            + '各大类下已有小分类(命名尽量对齐):\n' + (subLines.join('\n') || '(暂无)') + '\n'
            + '标签词表(封闭,只能从中选,禁止自造词;没有合适的就输出空数组):' + tagLine + '\n\n'
            + '待分类站点(共 ' + items.length + ' 条,序号 | 名称 | 网址 | 现分类 | 现标签 | 简介):\n' + rows
            + '\n\n输出 JSON 数组,每条站一个元素:'
            + '{"i": 序号(整数), "category": "大类", "subcat": "小分类,可为空字符串", '
            + '"tags": ["标签1", "标签2"], "reason": "一句话说明改动原因,分类和标签未变可留空"},'
            + 'tags 可以为空数组。'
            + '必须覆盖全部 ' + items.length + ' 条,不要遗漏,不要输出解释。';
    }
    function buildClassifyPrompt(items) {
        var catalog = classifyCatalog();
        return CLASSIFY_SYSTEM_PROMPT + '\n\n---\n\n' + buildClassifyUser(items, catalog, classifyTags());
    }

    // ===== 站点候选去重 / 测活 =====
    function hostKey(host) {
        host = String(host || '').toLowerCase().replace(/^\.+|\.+$/g, '');
        return host.indexOf('www.') === 0 ? host.slice(4) : host;
    }
    function sameSite(a, b) {
        a = hostKey(a); b = hostKey(b);
        return !!(a && b && (a === b || a.slice(-(b.length + 1)) === '.' + b || b.slice(-(a.length + 1)) === '.' + a));
    }
    function hostOf(url) { try { return new URL(url).hostname; } catch (e) { return ''; } }
    function filterDrafts(drafts) {
        var existingHosts = localSites().map(function (s) { return hostKey(hostOf(s.url)); }).filter(Boolean);
        var kept = [], skipped = [], batchHosts = [];
        drafts.forEach(function (d) {
            var h = hostKey(hostOf(d.url));
            var dup = existingHosts.some(function (x) { return sameSite(h, x); })
                || batchHosts.some(function (x) { return sameSite(h, x); });
            if (dup) { d.skipped_reason = '本机已有同域名站点'; skipped.push(d); return; }
            batchHosts.push(h);
            kept.push(d);
        });
        return { kept: kept, skipped: skipped };
    }
    function probeUrl(url, timeoutMs) {
        var timeout = timeoutMs || 7000;
        function attempt(method) {
            return new Promise(function (resolve, reject) {
                var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
                var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, timeout) : null;
                fetch(url, {
                    method: method, mode: 'no-cors', redirect: 'follow', cache: 'no-store',
                    signal: ctrl ? ctrl.signal : undefined
                }).then(function () {
                    if (timer) clearTimeout(timer);
                    resolve(true);
                }).catch(function (err) {
                    if (timer) clearTimeout(timer);
                    reject(err);
                });
            });
        }
        return attempt('HEAD').catch(function () { return attempt('GET'); })
            .then(function () { return { ok: true, error: '' }; })
            .catch(function (err) {
                var msg = err && err.name === 'AbortError' ? T('ga.probe_timeout', null, '超时') : T('ga.probe_unreachable', null, '连不上(域名/网络/浏览器拦截)');
                return { ok: false, error: msg };
            });
    }
    window.navGuestProbeUrl = probeUrl;

    // ===== 模型列表直连 / 最小探测(纯浏览器直连,不伪装服务端代理) =====
    // 直连请求统一超时:上游卡住时也返回明确错误,避免「测试全部模型」永久停在“正在测试…”。
    function fetchWithTimeout(url, opts, timeoutMs) {
        var ms = timeoutMs || 15000;
        var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
        var timer = 0;
        var options = Object.assign({}, opts || {});
        if (ctrl) options.signal = ctrl.signal;
        function arm() {
            if (timer) clearTimeout(timer);
            timer = setTimeout(function () { if (ctrl) { try { ctrl.abort(); } catch (e) {} } }, ms);
        }
        function clear() { if (timer) { clearTimeout(timer); timer = 0; } }
        function timeoutErr() { return new AiError(T('ga.timeout_check', null, '请求超时，请检查网络或接口地址'), 'timeout'); }
        if (ctrl) arm();
        return fetch(url, options).then(function (r) {
            clear();
            if (!r) return r;
            // 响应头到了不代表响应体读完:继续为 json()/text() 计超时,避免测试全部模型卡死。
            ['json', 'text'].forEach(function (method) {
                var orig = r[method];
                if (typeof orig !== 'function') return;
                try {
                    r[method] = function () {
                        return new Promise(function (resolve, reject) {
                            var settled = false;
                            var t = setTimeout(function () {
                                if (settled) return;
                                settled = true;
                                if (ctrl) { try { ctrl.abort(); } catch (e) {} }
                                reject(timeoutErr());
                            }, ms);
                            orig.apply(r, arguments).then(function (v) {
                                if (settled) return;
                                settled = true; clearTimeout(t); resolve(v);
                            }, function (err) {
                                if (settled) return;
                                settled = true; clearTimeout(t);
                                reject(err && err.name === 'AbortError' ? timeoutErr() : err);
                            });
                        });
                    };
                } catch (e) {}
            });
            return r;
        }, function (err) {
            clear();
            if (err && err.name === 'AbortError') throw timeoutErr();
            throw err;
        });
    }
    function fetchModels() {
        var c = cfg();
        if (!c.baseUrl) return Promise.resolve({ ok: false, models: [], error: T('ga.need_base', null, '还没填接口地址') });
        var headers = {};
        if (c.apiKey) headers.Authorization = 'Bearer ' + c.apiKey;
        var started = Date.now();
        return fetchWithTimeout(c.baseUrl + '/models', { headers: headers, cache: 'no-store' }, 15000)
            .then(function (r) {
                if (!r.ok) throw new AiError(T('ga.models_status', { status: r.status }, '模型列表返回 {status}'), 'http');
                return r.json();
            }).then(function (d) {
                var arr = (d && d.data) || [];
                var models = arr.map(function (m) {
                    return typeof m === 'string' ? m : String((m && m.id) || '');
                }).filter(Boolean);
                guestModels = models;
                return { ok: true, models: models, error: '', elapsed_ms: Date.now() - started };
            }).catch(function (err) {
                var msg = modelsCorsMessage(err, T('ga.models_read_failed', null, '模型列表读取失败'));
                return { ok: false, models: [], error: msg, elapsed_ms: Date.now() - started };
            });
    }
    function modelsCorsMessage(err, fallback) {
        if (err instanceof AiError) return err.message;
        if (err && err.name === 'TypeError') {
            return T('ga.models_cors', null, '连不上:浏览器直连受 CORS 限制,上游未开放跨域时列表/探测都会失败,本站不做服务端代理,也读不到跨域详情。');
        }
        return fallback + ':' + (err && err.message ? err.message : T('nac.unknown-error', null, '未知错误'));
    }
    function testModel(model) {
        var c = cfg();
        var started = Date.now();
        var target = String(model || '').trim() || c.model;
        if (!c.baseUrl) return Promise.resolve({ ok: false, model: target, elapsed_ms: 0, error: T('ga.need_base', null, '还没填接口地址'), stopBatch: false });
        var headers = { 'Content-Type': 'application/json' };
        if (c.apiKey) headers.Authorization = 'Bearer ' + c.apiKey;
        var payload = { model: target, messages: [{ role: 'user', content: 'ping' }], max_tokens: 1, temperature: 0 };
        function attempt() {
            return fetchWithTimeout(c.baseUrl + '/chat/completions', {
                method: 'POST', headers: headers, body: JSON.stringify(payload), cache: 'no-store'
            }, 30000).then(function (r) {
                if (r.ok) return { ok: true, model: target, elapsed_ms: Date.now() - started, error: '', stopBatch: false };
                return r.text().then(function (txt) {
                    var low = String(txt || '').toLowerCase();
                    if (r.status === 400 && GUEST_UNSUPPORTED_RE.test(low)) {
                        if (low.indexOf('temperature') !== -1 && Object.prototype.hasOwnProperty.call(payload, 'temperature')) {
                            delete payload.temperature;
                            return attempt();
                        }
                        if (low.indexOf('max_tokens') !== -1 && Object.prototype.hasOwnProperty.call(payload, 'max_tokens')) {
                            payload.max_completion_tokens = payload.max_tokens;
                            delete payload.max_tokens;
                            return attempt();
                        }
                        if (low.indexOf('max_completion_tokens') !== -1 && Object.prototype.hasOwnProperty.call(payload, 'max_completion_tokens')) {
                            delete payload.max_completion_tokens;
                            return attempt();
                        }
                    }
                    var ra = parseRetryAfter(r);
                    var hard = GUEST_HARD_QUOTA_RE.test(low);
                    var stop = r.status === 429 && (hard || ra == null || ra > 2);
                    var msg = txt;
                    try {
                        var json = JSON.parse(txt || '');
                        var errObj = json && (json.error || json);
                        if (errObj && typeof errObj.message === 'string' && errObj.message) msg = errObj.message;
                    } catch (e) { /* 非 JSON 错误正文原样展示 */ }
                    var err = new AiError(T('ga.http_return', { status: r.status }, '返回 {status}:') + String(msg || '').slice(0, 120), 'http');
                    err.httpStatus = r.status;
                    err.retryAfter = ra;
                    err.stopBatch = stop;
                    throw err;
                });
            });
        }
        return attempt().catch(function (err) {
            return { ok: false, model: target, elapsed_ms: Date.now() - started,
                     error: modelsCorsMessage(err, T('ga.probe_failed', null, '探测失败')), httpStatus: (err && err.httpStatus) || 0,
                     retryAfter: (err && err.retryAfter != null) ? err.retryAfter : null,
                     stopBatch: !!(err && err.stopBatch) };
        });
    }
    function testAllModels() {
        return fetchModels().then(function (list) {
            if (!list.ok) return { ok: false, models: [], total: 0, error: list.error };
            var results = [], stopped = null;
            var chain = list.models.reduce(function (p, m) {
                return p.then(function () {
                    if (stopped) return;
                    return testModel(m).then(function (r) {
                        results.push(r);
                        if (r.stopBatch) stopped = r;
                    }).catch(function (err) {
                        results.push({ ok: false, model: m, elapsed_ms: 0,
                            error: err && err.message ? err.message : T('ga.test_exception', null, '测试异常'), stopBatch: false });
                    });
                });
            }, Promise.resolve());
            return chain.then(function () {
                return { ok: true, models: results, total: list.models.length, error: '',
                         stopped: !!stopped,
                         stopMessage: stopped ? (stopped.model + '：' + stopped.error) : '' };
            });
        }).catch(function (err) {
            return { ok: false, models: [], total: 0, error: err && err.message ? err.message : T('ga.test_all_failed', null, '测试全部模型失败') };
        });
    }

    // ===== 配置 + 对话面板 =====
    var panel = null, msgsBox = null, inputEl = null, busy = false;
    function loadHistory() {
        return storeGet(HIST_KEY, function () { return []; }).then(function (h) { return Array.isArray(h) ? h : []; });
    }
    function saveHistory(h) { return storeSet(HIST_KEY, h.slice(-HIST_MAX)); }
    function renderHistory(history) {
        if (!msgsBox) return;
        msgsBox.textContent = '';
        if (!history.length) {
            var empty = document.createElement('div');
            empty.className = 'nav-pet-msg system';
            empty.textContent = T('ga.hello_note', null, '填好接口地址 / Key / 模型后直接聊；记录与记忆只存本机。');
            msgsBox.appendChild(empty);
            return;
        }
        history.forEach(function (m) {
            var div = document.createElement('div');
            div.className = 'nav-pet-msg ' + (m.role === 'user' ? 'user' : 'pet');
            div.textContent = m.text || '';
            msgsBox.appendChild(div);
        });
        msgsBox.scrollTop = msgsBox.scrollHeight;
    }
    function modelStatusLine(msg, kind) {
        var el = document.getElementById('gaiModelStatus');
        if (!el) return;
        el.className = 'small text-' + (kind || 'muted');
        el.textContent = msg;
    }
    function renderLogs() {
        var box = document.getElementById('gaiLogBox');
        if (!box) return;
        readLogs().then(function (list) {
            box.textContent = '';
            if (!list.length) {
                var empty = document.createElement('div');
                empty.className = 'small text-muted';
                empty.textContent = T('ga.logs_empty', null, '还没有调用记录。');
                box.appendChild(empty);
                return;
            }
            list.slice(-30).reverse().forEach(function (e) {
                var row = document.createElement('div');
                row.className = 'd-flex flex-column gap-0 border-bottom py-1';
                var line1 = document.createElement('div');
                line1.className = 'small d-flex gap-2 align-items-center';
                var task = document.createElement('span'); task.textContent = e.task;
                var model = document.createElement('span');
                model.className = 'text-muted'; model.textContent = e.model || '—';
                var ok = document.createElement('span');
                ok.textContent = e.ok ? T('ga.log_ok', null, '✓ 成功') : T('ga.log_fail', null, '✗ 失败');
                ok.className = e.ok ? 'text-success' : 'text-danger';
                var ms = document.createElement('span');
                ms.className = 'text-muted ms-auto';
                ms.textContent = (e.elapsed_ms / 1000).toFixed(1) + 's';
                var t = document.createElement('span');
                t.className = 'text-muted';
                try { t.textContent = new Date(e.at).toLocaleTimeString('zh-CN', { hour12: false }); }
                catch (err) { t.textContent = ''; }
                line1.appendChild(task); line1.appendChild(model); line1.appendChild(ok);
                line1.appendChild(ms); line1.appendChild(t);
                row.appendChild(line1);
                if (!e.ok && e.error) {
                    var line2 = document.createElement('div');
                    line2.className = 'small text-danger';
                    line2.textContent = e.error;
                    row.appendChild(line2);
                }
                box.appendChild(row);
            });
        });
    }
    function syncPanelSwitches() {
        var map = [
            ['gaiSwWhisper', 'navPetWhisper', function (v) { return v !== '0'; }],
            ['gaiSwReasoning', 'navPetChatReasoning', function (v) { return v !== '0'; }],
            ['gaiSwCopy', 'navPetChatCopy', function (v) { return v === '1'; }]
        ];
        map.forEach(function (s) {
            var ck = document.getElementById(s[0]);
            if (ck) ck.checked = s[2](window.navStorageGet(s[1]));
        });
    }
    function field(ph, type, id) {
        var el = document.createElement('input');
        el.type = type || 'text';
        el.className = 'form-control form-control-sm';
        el.placeholder = ph;
        el.id = id;
        return el;
    }
    // 关闭统一走 Bootstrap(与主人端 .modal 一致);取不到实例时退回原手写显隐
    function hidePanel() {
        var m = (window.bootstrap && bootstrap.Modal) ? bootstrap.Modal.getInstance(panel) : null;
        if (m) m.hide(); else if (panel) panel.classList.remove('show');
    }
    function setVal(id, v) { var el = document.getElementById(id); if (el) el.value = v == null ? '' : v; }
    function openPanel() {
        if (!panel) buildPanel();
        bootstrap.Modal.getOrCreateInstance(panel).show();
        loadCfg().then(function (c) {
            setVal('gaiBase', c.baseUrl);
            setVal('gaiKey', c.apiKey);
            setVal('gaiModel', c.model);
            loadEps().then(function () {
                renderBaseMenu();
                syncBaseSelection();
            });
        });
        renderLogs();
    }
    function panelStatus(text, kind) {
        // 与主人同壳:不再往面板里加诊断行(会把窗撑高),详情挂到状态徽章的 title 上
        var el = document.getElementById('gaiAiStatus');
        if (!el) return;
        el.title = text || '';
        if (kind === 'danger') el.dataset.diag = text || '';
    }
    function panelBadge(text, kind) {
        var el = document.getElementById('gaiAiStatus');
        if (!el) return;
        el.className = 'badge ms-1 bg-' + (kind || 'secondary');
        el.textContent = text;
    }
    function fillModelMenu(menuId, targetId, models) {
        var menu = document.getElementById(menuId);
        if (!menu) return;
        menu.innerHTML = '';
        (models || []).forEach(function (m) {
            var item = document.createElement('button');
            item.type = 'button';
            item.className = 'dropdown-item small';
            item.textContent = m;
            item.addEventListener('click', function () {
                setVal(targetId, m);
                var el = document.getElementById(targetId);
                if (el) el.dispatchEvent(new Event('change', {bubbles: true}));
            });
            menu.appendChild(item);
        });
        if (!menu.children.length) {
            var none = document.createElement('span');
            none.className = 'dropdown-item small text-muted disabled';
            none.textContent = T('ga.no_models', null, '还没检测到模型');
            menu.appendChild(none);
        }
    }
    function detectModels(silent) {
        if (!silent) panelStatus(T('ga.fetching_models', null, '正在拉取模型列表…'), 'muted');
        return fetchModels().then(function (res) {
            if (!res.ok) {
                panelBadge(T('gm.unreachable', null, '连不上'), 'danger');
                panelStatus('✗ ' + res.error, 'danger');
                return;
            }
            var models = res.models || [];
            fillModelMenu('gaiModelMenu', 'gaiModel', models);
            fillModelMenu('gaiFindClassifyMenu', 'gaiFindClassifyModel', models);
            panelBadge(T('ga.connected', null, '已连上'), 'success');
            panelStatus(T('ga.models_read_n', { n: models.length }, '✓ 读到 {n} 个模型（浏览器直连，跨域受限时不保证全量）'), 'success');
        });
    }
    // 接口面板与主人端 #petAiModal 同一套骨架：状态行 → 地址/Key 两列 → 模型 + ▾ → 检测/测试 → 高级 → 保存 → 调用日志
    function buildPanel() {
        panel = document.createElement('div');
        panel.id = 'navGuestAiPanel';
        panel.className = 'modal fade';
        panel.tabIndex = -1;
        panel.setAttribute('data-no-resize', '1');
        panel.innerHTML =
            '<div class="modal-dialog"><div class="modal-content">' +
            '<div class="modal-header"><div class="nav-modal-head">' +
            '<h5 class="modal-title"><i class="fas fa-robot me-2"></i>' + T('menu.ai-api', null, 'AI 接口') + '</h5>' +
            '<span class="nav-modal-tag">' + T('ga.local_tag', null, '仅本机 · Key 不出浏览器') + '</span></div>' +
            '<button type="button" class="btn-close" data-bs-dismiss="modal" aria-label="' + T('card.close', null, '关闭') + '"></button></div>' +
            '<div class="modal-body">' +
            '<div class="small mb-2">' + T('ga.helper', null, '填一份 OpenAI 兼容接口（DeepSeek 只是最常见的例子）。「AI 找网站」和桌宠的聊天、AI 碎碎念、查余额都用这一份。不接也完全不影响——找网站有手动模式，桌宠本地碎碎念、动画、互动一切照旧。') + '</div>' +
            '<div class="mb-2"><span class="small fw-bold">' + T('tool.endpoint-status', null, '接口状态') + '</span> <span id="gaiAiStatus" class="badge bg-secondary ms-1">' + T('ga.untested', null, '未检测') + '</span>' +
            '<button class="btn btn-sm btn-link p-0 text-decoration-none ms-2" id="gaiBalanceBtn" type="button"><i class="fas fa-wallet me-1"></i>' + T('settings.balance', null, '查余额') + '</button>' +
            '</div>' +
            '<div class="d-flex gap-2 flex-wrap nav-ai-config-row">' +
            '<div class="nav-ai-field nav-ai-field-base"><label class="small text-muted mb-1" for="gaiBase">' + T('tool.endpoint-base-url', null, '接口地址（Base URL）') + '</label>' +
            '<div class="input-group input-group-sm" style="position:relative">' +
            '<input id="gaiBase" class="form-control form-control-sm" placeholder="https://api.deepseek.com" autocomplete="off" aria-label="' + T('card.ai-api-url', null, 'AI 接口地址') + '">' +
            '<button class="btn btn-outline-secondary" type="button" id="gaiBaseBtn" data-bs-toggle="dropdown" aria-expanded="false" title="' + T('ga.pick_saved', null, '选择已保存的接口') + '">▾</button>' +
            '<div class="dropdown-menu" id="gaiBaseMenu" style="top:100%;right:0;left:auto;min-width:100%;width:max-content;max-width:min(560px,92vw);max-height:300px;overflow:auto"></div></div></div>' +
            '<div class="nav-ai-field nav-ai-field-key"><label class="small text-muted mb-1" for="gaiKey">API Key</label>' +
            '<input id="gaiKey" type="password" class="form-control form-control-sm" placeholder="' + T('ga.key_memory_ph', null, '仅本次会话内存') + '" autocomplete="off" aria-label="' + T('ga.key_aria', null, 'AI API Key') + '"></div></div>' +
            '<div class="small text-muted mt-1" id="gaiBaseHint">' + T('ga.base_hint', null, '成功保存过的接口会记在这里，下次点 ▾ 直接选。') + '</div>' +
            '<div class="mt-2"><label class="small text-muted mb-1" for="gaiModel">' + T('settings.model', null, '模型') + '</label>' +
            '<div class="input-group input-group-sm" style="position:relative">' +
            '<input id="gaiModel" class="form-control form-control-sm" placeholder="' + T('ga.model_ph', null, '如 deepseek-chat，或点 ▾ 从检测结果里选') + '" aria-label="' + T('ga.model_aria', null, 'AI 模型名') + '">' +
            '<button class="btn btn-outline-secondary" type="button" id="gaiModelBtn" data-bs-toggle="dropdown" aria-expanded="false" title="' + T('settings.pick-from-detected-mod', null, '从检测到的模型里选') + '">▾</button>' +
            '<div class="dropdown-menu" id="gaiModelMenu" style="top:100%;right:0;left:auto;min-width:100%;width:max-content;max-width:min(520px,92vw);max-height:260px;overflow:auto"></div></div></div>' +
            '<div class="d-flex align-items-center gap-2 mt-2 flex-wrap">' +
            '<button type="button" class="btn btn-sm btn-outline-secondary" id="gaiModelsBtn">' + T('tool.detect-models', null, '检测模型') + '</button>' +
            '<span id="gaiTestBadge" class="badge bg-secondary d-none">' + T('tool.available-0-0', null, '可用 0/0') + '</span>' +
            '<button type="button" class="btn btn-sm btn-outline-secondary" id="gaiTestAllBtn" title="' + T('ga.test_all_title', null, '逐个真发一次最小请求，标出哪些模型能用') + '">' + T('tool.test-all', null, '测试全部') + '</button>' +
            '<span id="gaiModelsHint" class="small text-muted">' + T('ga.models_hint', null, '填好接口地址后自动检测（本机网关如 Magpie：http://127.0.0.1:3425/v1）') + '</span></div>' +
            '<details class="nav-ai-adv mt-2"><summary class="small text-muted">' + T('tool.recent-ai-calls-debugg', null, '最近 AI 调用（排查用，只留摘要）') + '</summary>' +
            '<div class="d-flex align-items-center gap-2 mt-2">' +
            '<button class="btn btn-sm btn-outline-secondary" id="gaiLogBtn" type="button">' + T('tool.refresh-log', null, '刷新记录') + '</button>' +
            '<button class="btn btn-sm btn-outline-danger" id="gaiLogClearBtn" type="button">' + T('menu.clear', null, '清空日志') + '</button>' +
            '<span class="small text-muted">' + T('tool.endpoint-down-refusal-', null, '接口挂了 / 模型拒答 / 解析失败，这里能看出是哪一步') + '</span></div>' +
            '<div id="gaiLogBox" class="nav-ai-log-list mt-2"></div></details>' +
            '<div id="gaiSaveBar" class="nav-ai-savebar">' +
            '<div class="d-flex align-items-center gap-2">' +
            '<button class="btn btn-sm btn-outline-secondary ms-auto" id="gaiTestCurrentBtn" type="button">' + T('tool.test-current-model', null, '测当前模型') + '</button>' +
            '<button class="btn btn-sm btn-primary px-4" id="gaiSaveBtn">' + T('card.save', null, '保存') + '</button></div>' +
            '<div class="small mt-1" id="gaiSaveHint" aria-live="polite"></div></div>' +
            '</div></div></div>';
        document.body.appendChild(panel);
        var hint = document.getElementById('gaiSaveHint');
        function say(text, cls) { if (hint) { hint.className = 'small mt-1 text-' + (cls || 'muted'); hint.textContent = text || ''; } }
        document.getElementById('gaiSaveBtn').addEventListener('click', function () {
            var cur = cfg();
            var baseUrl = document.getElementById('gaiBase').value;
            var apiKey = document.getElementById('gaiKey').value;
            var model = document.getElementById('gaiModel').value;
            saveCfg({
                baseUrl: baseUrl,
                apiKey: apiKey,
                model: model,
                modelClassify: cur.modelClassify,
                modelPet: cur.modelPet, modelFast: cur.modelFast,
                memoryRounds: cur.memoryRounds, persona: cur.persona
            }).then(function (ok) {
                say(ok ? T('ga.saved_ok', null, '✓ 已保存本机配置') : T('ga.saved_fail', null, '✗ 本机存储失败，配置没有保存'), ok ? 'success' : 'danger');
                if (ok) {
                    panelBadge(T('tidy.saved', null, '已保存'), 'success');
                    rememberEp(baseUrl, apiKey, model).then(function () {
                        renderBaseMenu();
                        syncBaseSelection();
                    });
                }
            });
        });
        var baseMenu = document.getElementById('gaiBaseMenu');
        if (baseMenu) {
            baseMenu.addEventListener('click', function (ev) {
                var del = ev.target.closest ? ev.target.closest('[data-ep-del]') : null;
                if (del) {
                    ev.preventDefault();
                    ev.stopPropagation();
                    deleteEp(del.getAttribute('data-ep-del'), del);
                    return;
                }
                var item = ev.target.closest ? ev.target.closest('[data-ep]') : null;
                if (item) applyEp(findEp(item.getAttribute('data-ep')));
            });
        }
        document.getElementById('gaiBase').addEventListener('change', syncBaseSelection);
        document.getElementById('gaiModelsBtn').addEventListener('click', function () { detectModels(); });
        document.getElementById('gaiTestAllBtn').addEventListener('click', function () {
            var n = guestModels.length;
            function go() {
                panelStatus(T('ga.testing_all', null, '正在逐个测试模型…'), 'muted');
                var tb = document.getElementById('gaiTestBadge');
                testAllModels().then(function (res) {
                    if (!res.ok) { panelStatus('✗ ' + res.error, 'danger'); return; }
                    var oks = res.models.filter(function (r) { return r.ok; });
                    var fails = res.models.filter(function (r) { return !r.ok; });
                    var total = res.total || res.models.length;
                    if (tb) { tb.classList.remove('d-none'); tb.textContent = T('ga.available_n', { ok: oks.length, total: total }, '可用 {ok}/{total}'); }
                    if (res.stopped) {
                        panelStatus(T('ga.stopped', { msg: res.stopMessage, tested: res.models.length, total: total, ok: oks.length },
                            '⏹ 检测到限流/冷却，已停止后续测试：{msg}（已测 {tested}/{total}，可用 {ok}）'), 'warning');
                        return;
                    }
                    var line = T('ga.ok_n', { n: oks.length }, '✓ {n} 个可用') + (fails.length ? T('ga.fail_n', { n: fails.length }, '；✗ {n} 个失败：') + fails.map(function (r) { return r.model + '(' + r.error + ')'; }).join(';').slice(0, 180) : '');
                    panelStatus(line, fails.length ? 'warning' : 'success');
                }).catch(function (err) {
                    if (tb) tb.classList.add('d-none');
                    panelStatus(T('ga.test_all_failed_msg', { msg: err && err.message ? err.message : T('nac.unknown-error', null, '未知错误') }, '✗ 测试全部模型失败：{msg}'), 'danger');
                });
            }
            if (typeof window.navConfirm === 'function' && n) {
                window.navConfirm({
                    title: T('ga.test_all_title', { n: n }, '测试全部 {n} 个模型？'),
                    body: T('ga.test_all_body', null, '会逐个向接口发一次最小请求；若有免费池冷却，遇到限流会自动停止后续测试。'),
                    confirmLabel: T('ga.start_test', null, '开始测试')
                }).then(function (ok) { if (ok) go(); });
            } else {
                go();
            }
        });
        document.getElementById('gaiTestCurrentBtn').addEventListener('click', function () {
            var model = document.getElementById('gaiModel').value || cfg().model;
            panelStatus(T('ga.testing_current', null, '正在测试当前模型…'), 'muted');
            testModel(model).then(function (r) {
                panelStatus((r.ok ? T('ga.mark_ok', null, '✓ ') : T('ga.mark_fail', null, '✗ ')) + r.model + ' · ' + (r.elapsed_ms / 1000).toFixed(1) + 's' + (r.ok ? '' : ' · ' + r.error), r.ok ? 'success' : 'danger');
            });
        });
        document.getElementById('gaiBalanceBtn').addEventListener('click', function () {
            toast(T('ga.balance_loading', null, '查询余额中…'));
            balance().then(function (r) {
                toast(r.status === 'ok'
                    ? T('ga.balance_ok', { bal: r.total_balance || '—', cur: r.currency || '', unavailable: r.is_available ? '' : T('ga.balance_unavailable', null, '（账号不可用）') }, '余额 {bal} {cur}{unavailable}')
                    : T('ga.balance_fail', { msg: r.message || T('ga.balance_query_failed', null, '查询失败') }, '✗ {msg}'));
                renderLogs();
            });
        });
        document.getElementById('gaiLogBtn').addEventListener('click', renderLogs);
        document.getElementById('gaiLogClearBtn').addEventListener('click', function () {
            function doClear() { clearLogsStore().then(function () { renderLogs(); toast(T('ga.logs_cleared', null, '调用日志已清空')); }); }
            if (window.navConfirm) {
                window.navConfirm({ title: T('ga.clear_logs_title', null, '清空调用日志'), body: T('ga.clear_logs_body', null, '只清这台浏览器里的 AI 调用记录，不动配置与书签。'), danger: true, confirmLabel: T('menu.clear', null, '清空') })
                    .then(function (ok) { if (ok) doClear(); });
            } else { doClear(); }
        });
        panel.addEventListener('shown.bs.modal', function () {
            if (configured()) detectModels(true);
            else panelBadge(T('menu.ai_unconfigured', null, '未配置'), 'secondary');
        });
    }
    window.openGuestLocalAiPanel = openPanel;

    // ===== 对话 / 碎碎念 / 余额 / 快捷问答 =====
    function petTimeContext() {
        var now = new Date();
        var hour = now.getHours();
        var period = hour < 5 ? '深夜' : hour < 9 ? '清晨' : hour < 12 ? '上午' : hour < 14 ? '中午'
            : hour < 18 ? '下午' : hour < 23 ? '晚上' : '深夜';
        var week = '星期' + '日一二三四五六'.charAt(now.getDay());
        return '现在是' + now.getFullYear() + '年' + (now.getMonth() + 1) + '月' + now.getDate() + '日 ' + week + ' ' + period + '。';
    }
    function petSystem() {
        var c = cfg();
        return (String(c.persona || '').trim() || PET_DEFAULT_PERSONA)
            + '\n你的名字是"小鲸鱼"。\n' + petTimeContext();
    }
    function chat(text, history) {
        text = String(text || '').trim().slice(0, 4000);
        if (!text) return Promise.resolve({ status: 'error', message: T('ga.chat_empty', null, '想跟我说点什么?') });
        var c = cfg();
        var messages = [{ role: 'system', content: petSystem() }];
        (history || []).slice(-40).forEach(function (m) {
            if (!m || m.role === 'system') return;
            var role = m.role === 'user' ? 'user' : 'assistant';
            var body = m.text != null ? m.text : m.content;
            if (body) messages.push({ role: role, content: String(body).slice(0, 2000) });
        });
        messages.push({ role: 'user', content: text });
        if (!c.memoryRounds) messages = [messages[0], messages[messages.length - 1]];
        return fetchChat(messages, { task: 'chat', modelTask: 'pet', temperature: 1.0, timeout: 60, maxTokens: 800 })
            .then(function (m) { return { status: 'ok', reply: m.content.slice(0, 2000), model: m.model, elapsed_ms: m.elapsed_ms, source: 'local' }; })
            .catch(function (err) {
                return { status: 'error', configured: err.kind !== 'config', message: err.message || T('ga.chat_failed', null, '对话失败') };
            });
    }
    function whisper() {
        var messages = [
            { role: 'system', content: petSystem() },
            { role: 'user', content: '随便说一句日常碎碎念,一句就好,20字以内。' }
        ];
        return fetchChat(messages, { task: 'whisper', modelTask: 'pet', temperature: 1.0, timeout: 30, maxTokens: 120 })
            .then(function (m) { return { status: 'ok', text: m.content.slice(0, 100) }; })
            .catch(function (err) { return { status: 'error', message: err.message || T('ga.whisper_failed', null, '碎碎念失败') }; });
    }
    function balance() {
        var c = cfg();
        var started = Date.now();
        if (!c.baseUrl) {
            appendLog({ task: 'balance', model: '', ok: false, elapsed_ms: 0, error: T('ga.need_base', null, '还没填接口地址') });
            return Promise.resolve({ status: 'error', message: T('ga.need_base', null, '还没填接口地址') });
        }
        if (!c.apiKey) {
            appendLog({ task: 'balance', model: '', ok: false, elapsed_ms: 0, error: T('ga.balance_need_key', null, '余额查询需要 API Key') });
            return Promise.resolve({ status: 'error', message: T('ga.balance_need_key', null, '余额查询需要 API Key') });
        }
        return fetchWithTimeout(c.baseUrl + '/user/balance', { headers: { Authorization: 'Bearer ' + c.apiKey } }, 15000)
            .then(function (r) {
                if (r.status !== 200) throw new AiError(T('ga.balance_status', { status: r.status }, '余额查询返回 {status}(仅 DeepSeek 官方支持 /user/balance)'));
                return r.json();
            }).then(function (d) {
                var infos = d.balance_infos || [];
                var cny = infos.filter(function (x) { return x.currency === 'CNY'; })[0] || infos[0] || {};
                appendLog({ task: 'balance', model: '', ok: true, elapsed_ms: Date.now() - started, error: '' });
                return { status: 'ok', is_available: !!d.is_available, total_balance: cny.total_balance || '',
                         currency: cny.currency || 'CNY', raw: infos };
            }).catch(function (err) {
                var msg = err && err.message ? err.message : T('ga.balance_query_failed_cors', null, '余额查询失败(可能被跨域拦住)');
                appendLog({ task: 'balance', model: '', ok: false, elapsed_ms: Date.now() - started, error: msg });
                return { status: 'error', message: msg };
            });
    }
    function quickLocal(action, query) {
        var sites = localSites().filter(function (s) { return !s.archived; });
        if (action === 'random') {
            if (!sites.length) return Promise.resolve({ status: 'error', message: T('ga.bookmarks_empty', null, '本机书签还是空的,先导入几个吧') });
            var pick = sites[Math.floor(Math.random() * sites.length)];
            return Promise.resolve({ status: 'ok', reply: T('ga.random_pick', { name: pick.name, cat: pick.category, sub: pick.subcat ? ' / ' + pick.subcat : '', desc: pick.description ? '\n' + pick.description : '' }, '给你翻到一个:{name}({cat}{sub}){desc}'),
                links: [{ name: pick.name, url: pick.url }] });
        }
        if (action === 'stats') {
            var cats = {};
            sites.forEach(function (s) { cats[s.category] = (cats[s.category] || 0) + 1; });
            var top = sites.slice().sort(function (a, b) { return (b.clicks || 0) - (a.clicks || 0); }).slice(0, 3);
            var reply = T('ga.stats_n', { n: sites.length, cats: Object.keys(cats).length }, '本机收了 {n} 个书签,共 {cats} 个大类。');
            if (top.length && top[0].clicks) reply += T('ga.top_click', { names: top.filter(function (s) { return s.clicks; }).map(function (s) { return s.name; }).join('、') }, '\n点得最多的是:{names}。');
            return Promise.resolve({ status: 'ok', reply: reply, links: top.map(function (s) { return { name: s.name, url: s.url }; }) });
        }
        if (action === 'search') {
            var q = String(query || '').trim().toLowerCase().slice(0, 50);
            if (!q) return Promise.resolve({ status: 'error', message: T('ga.search_need_q', null, '要搜什么?给我个关键词') });
            var hits = sites.filter(function (s) {
                return [s.name, s.url, s.description, s.category, s.subcat, (s.tags || []).join(' ')]
                    .join(' ').toLowerCase().indexOf(q) !== -1;
            }).sort(function (a, b) { return (b.clicks || 0) - (a.clicks || 0); }).slice(0, 6);
            if (!hits.length) return Promise.resolve({ status: 'ok', reply: T('ga.search_none', { q: q }, '没找到和「{q}」相关的书签,换个词试试?'), links: [] });
            return Promise.resolve({ status: 'ok', reply: T('ga.search_found', { n: hits.length, q: q }, '找到 {n} 个和「{q}」相关的书签:'),
                                     links: hits.map(function (s) { return { name: s.name, url: s.url }; }) });
        }
        return Promise.resolve({ status: 'error', message: T('ga.unknown_action', null, '不认识的快捷操作') });
    }
    function quick(action, query) {
        var started = Date.now();
        return quickLocal(action, query).then(function (res) {
            appendLog({ task: 'quick', model: cfg().model, ok: !!(res && res.status === 'ok'),
                elapsed_ms: Date.now() - started,
                error: res && res.status === 'ok' ? '' : (res && res.message ? res.message : '') });
            return res;
        });
    }
    function copyText(text) {
        if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(text || '');
        var ta = document.createElement('textarea');
        ta.value = text || '';
        ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
        document.body.appendChild(ta); ta.select();
        var ok = false;
        try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
        document.body.removeChild(ta);
        return ok ? Promise.resolve() : Promise.reject(new Error('copy failed'));
    }

    // ===== AI 找网站 / AI 分类：两个独立 modal，与主人端 #navAiModal / #navAiClassifyModal 同壳 =====
    var findModal = null, classModal = null;
    function ensureFindModal() {
        if (findModal) return findModal;
        findModal = document.createElement('div');
        findModal.className = 'modal fade';
        findModal.id = 'navGuestAiModal';
        findModal.tabIndex = -1;
        findModal.setAttribute('data-no-resize', '1');
        findModal.innerHTML =
            '<div class="modal-dialog modal-lg nav-ai-dialog"><div class="modal-content nav-ai-content">' +
            '<div class="modal-header"><h5 class="modal-title"><i class="fas fa-wand-magic-sparkles me-2"></i>' + T('menu.ai-site-finder', null, 'AI 找网站') + ' '
            '<small class="text-muted fw-normal fs-6">' + T('ga.find_subtitle', null, '生成候选 → 检测能否连上 → 去重导入本机') + '</small></h5>' +
            '<button type="button" class="btn-close" data-bs-dismiss="modal" aria-label="' + T('card.close', null, '关闭') + '"></button></div>' +
            '<div class="modal-body nav-ai-body">' +
            '<div class="nav-ai-form">' +
            '<div class="row g-2 mb-2">' +
            '<div class="col-md-5"><label class="small text-muted mb-0" for="gaiCat">' + T('menu.category', null, '大类') + '</label><select id="gaiCat" class="form-select form-select-sm"></select></div>' +
            '<div class="col-md-4"><label class="small text-muted mb-0" for="gaiSub">' + T('tool.subcategory-optional', null, '小分类（可选）') + '</label><select id="gaiSub" class="form-select form-select-sm"><option value="">' + T('tool.none-directly-under-th', null, '（不指定，大类直属）') + '</option></select></div>' +
            '<div class="col-md-3"><label class="small text-muted mb-0" for="gaiCount">' + T('menu.items', null, '条数') + '</label><input id="gaiCount" type="number" min="1" max="15" value="8" class="form-control form-control-sm"></div>' +
            '</div>' +
            '<div class="row g-2 mb-2 align-items-end">' +
            '<div class="col-md-4"><label class="small text-muted mb-0" for="gaiFindClassifyModel">' + T('ga.classify_model_optional', null, '分类模型（可选）') + '</label>' +
            '<div class="input-group input-group-sm" style="position:relative">' +
            '<input id="gaiFindClassifyModel" class="form-control form-control-sm" placeholder="' + T('settings.default-follow-main-mo', null, '默认（跟随主模型）') + '" autocomplete="off">' +
            '<button class="btn btn-outline-secondary" type="button" id="gaiFindClassifyBtn" data-bs-toggle="dropdown" aria-expanded="false" title="' + T('settings.pick-from-detected-mod', null, '从检测到的模型里选') + '">▾</button>' +
            '<div class="dropdown-menu" id="gaiFindClassifyMenu" style="top:100%;right:0;left:auto;min-width:100%;width:max-content;max-width:min(520px,92vw);max-height:260px;overflow:auto"></div></div></div>' +
            '<div class="col-md-4"><div class="small text-muted" id="gaiFindClassifyHint">' + T('ga.classify_model_hint', null, '只影响分类，留空 = 跟随默认模型；建议选低温、稳定的模型。') + '</div></div>' +
            '</div>' +
            '<label class="small text-muted mb-1" for="gaiScene">' + T('tool.extra-requirements-sim', null, '补充要求（类似网站 / 额外限制，可不填）') + '</label>' +
            '<textarea id="gaiScene" class="form-control mb-2" rows="2" placeholder="' + T('ga.scene_ph', null, '例如：只要免费额度的大模型站、要有中文界面、能本地部署的软件') + '" aria-label="' + T('ga.scene_aria', null, '补充要求') + '"></textarea>' +
            '<div class="d-flex align-items-center gap-2 flex-wrap mb-2">' +
            '<button class="btn btn-primary nav-modal-primary" id="gaiGenerate"><i class="fas fa-wand-magic-sparkles me-1"></i>' + T('tool.generate-candidates', null, '生成候选网站') + '</button>' +
            '<label class="form-check small mb-0 ms-auto"><input class="form-check-input" type="checkbox" id="gaiCheckAlive" checked> ' + T('ga.check_alive', null, '导入前检测能否连上') + '</label></div>' +
            '<div class="border rounded p-2 mt-2">' +
            '<div class="d-flex justify-content-between align-items-center">' +
            '<span class="small fw-bold">' + T('tool.no-api-manual-mode', null, '无 API 手动模式') + ' <span class="text-muted fw-normal">— ' + T('ga.manual_mode_sub', null, '没配接口也能用：提示词复制到任意 AI，回复粘贴回来') + '</span></span>' +
            '<button class="btn btn-sm btn-link p-0 text-decoration-none" data-bs-toggle="collapse" data-bs-target="#gaiManual">' + T('ga.expand_collapse', null, '展开/收起') + '</button></div>' +
            '<div id="gaiManual" class="collapse mt-2">' +
            '<div class="d-flex gap-2">' +
            '<button class="btn btn-sm btn-outline-primary flex-grow-1" id="gaiPrompt"><i class="fas fa-copy me-1"></i>' + T('menu.step-1-generate-the-pr', null, '第 1 步：生成提示词并复制') + '</button>' +
            '<button class="btn btn-sm btn-outline-secondary" id="gaiCopyPrompt" type="button">' + T('settings.copy', null, '复制') + '</button></div>' +
            '<textarea id="gaiPromptText" class="form-control form-control-sm mt-2" rows="7" readonly placeholder="' + T('ga.prompt_ph', null, '点上面按钮生成提示词（自动复制），粘贴到任意 AI 对话框发送') + '" aria-label="' + T('ga.prompt_aria', null, '生成的提示词') + '"></textarea>' +
            '<textarea id="gaiPaste" class="form-control form-control-sm mt-2" rows="8" placeholder="' + T('ga.paste_ph', null, '第 2 步：把 AI 的完整回复粘贴到这里（带 ```json 围栏或前后说明文字都能解析）') + '" aria-label="' + T('ga.paste_aria', null, '粘贴 AI 回复') + '"></textarea>' +
            '<button class="btn btn-sm btn-success nav-modal-primary mt-2" id="gaiParse">' + T('ga.step3_parse', null, '第 3 步：解析并预览（预览后照常检测并导入）') + '</button>' +
            '</div></div></div>' +
            '<div id="gaiPreview" class="nav-ai-preview"></div>' +
            '<div id="gaiStatus" class="small mt-2"></div>' +
            '</div>' +
            '<div class="modal-footer nav-ai-footer">' +
            '<span class="small text-muted me-auto" id="gaiFootHint">' + T('ga.foot_default', null, '生成候选后在这里检测能否连上并导入') + '</span>' +
            '<button type="button" class="btn btn-sm btn-success nav-modal-primary" id="gaiImport" disabled>' + T('ga.import_btn', null, '检测并导入所选') + '</button></div>' +
            '</div></div>';
        document.body.appendChild(findModal);
        document.getElementById('gaiGenerate').addEventListener('click', runFind);
        var fcm = document.getElementById('gaiFindClassifyModel');
        if (fcm) {
            fcm.addEventListener('change', function () {
                var v = String(fcm.value || '').trim();
                var hint = document.getElementById('gaiFindClassifyHint');
                if (hint) hint.textContent = T('ga.saving_classify_model', null, '正在保存分类模型…');
                saveCfgPatch({ modelClassify: v }).then(function (ok) {
                    if (hint) {
                        hint.textContent = ok
                            ? (v ? T('ga.classify_model_saved', { model: v }, '✓ 已保存：分类用 {model}') : T('ga.classify_model_default', null, '✓ 已保存：分类跟随默认模型'))
                            : T('ga.classify_model_save_fail', null, '✗ 本机存储失败，分类模型没保存');
                        hint.className = 'small ' + (ok ? 'text-success' : 'text-danger');
                    }
                });
            });
        }
        document.getElementById('gaiPrompt').addEventListener('click', function () {
            var p = buildSitePrompt(readFindCat(), readFindSub(), valueOf('gaiScene'), readFindCount());
            document.getElementById('gaiPromptText').value = p;
            copyText(p).then(function () { setStatus('find', T('ga.prompt_copied', null, '✓ 提示词已复制，去任意 AI 粘贴发送'), 'success'); })
                .catch(function () { setStatus('find', T('ga.prompt_copy_failed', null, '提示词已生成，自动复制失败，请点「复制」'), 'warning'); });
        });
        document.getElementById('gaiCopyPrompt').addEventListener('click', function () {
            copyText(document.getElementById('gaiPromptText').value)
                .then(function () { setStatus('find', T('ga.copied', null, '✓ 已复制'), 'success'); });
        });
        document.getElementById('gaiParse').addEventListener('click', function () {
            var text = valueOf('gaiPaste');
            if (!text.trim()) { setStatus('find', T('ga.paste_reply', null, '先粘贴 AI 的回复'), 'danger'); return; }
            try {
                var drafts = parseSiteDrafts(text, readFindCount());
                var filtered = filterDrafts(drafts);
                findDrafts = filtered.kept;
                findMeta = { channel: 'manual' };
                renderDrafts(filtered.kept, filtered.skipped);
                setStatus('find', T('ga.parsed_n', { n: drafts.length }, '✓ 解析到 {n} 条，可改字段后导入'), 'success');
            } catch (e) { setStatus('find', e.message || T('nac.parse-failed', null, '解析失败'), 'danger'); }
        });
        document.getElementById('gaiImport').addEventListener('click', importDrafts);
        return findModal;
    }
    function ensureClassModal() {
        if (classModal) return classModal;
        classModal = document.createElement('div');
        classModal.className = 'modal fade';
        classModal.id = 'navGuestAiClassifyModal';
        classModal.tabIndex = -1;
        classModal.setAttribute('data-no-resize', '1');
        classModal.innerHTML =
            '<div class="modal-dialog modal-lg modal-dialog-scrollable nav-ai-classify-dialog"><div class="modal-content">' +
            '<div class="modal-header"><h5 class="modal-title"><i class="fas fa-tags me-2"></i>' + T('tool.ai-categories-tags', null, 'AI 分类 + 标签') + ' '
            '<small class="text-muted fw-normal fs-6">' + T('tool.only-suggested-changes', null, '只列建议调整的条目，逐条决定是否采纳') + '</small></h5>' +
            '<button type="button" class="btn-close" data-bs-dismiss="modal" aria-label="' + T('card.close', null, '关闭') + '"></button></div>' +
            '<div class="modal-body">' +
            '<div class="row g-2 mb-2 align-items-end">' +
            '<div class="col-md-4"><label class="small text-muted mb-0" for="gacScope">' + T('tool.scope', null, '范围') + '</label>' +
            '<select id="gacScope" class="form-select form-select-sm"><option value="all">' + T('ga.scope_all', null, '全部书签') + '</option><option value="uncategorized">' + T('tool.uncategorized-incl-cus', null, '未分类（含「自定义」）') + '</option><option value="category">' + T('tool.pick-a-category', null, '指定大类…') + '</option></select></div>' +
            '<div class="col-md-3 d-none" id="gacCatWrap"><label class="small text-muted mb-0" for="gacCat">' + T('menu.category', null, '大类') + '</label><select id="gacCat" class="form-select form-select-sm"></select></div>' +
            '<div class="col-6 col-md-2"><label class="small text-muted mb-0" for="gacLimit">' + T('menu.items', null, '条数') + '</label><input id="gacLimit" type="number" min="1" max="200" value="60" class="form-control form-control-sm"></div>' +
            '<div class="col-6 col-md-3"><button type="button" class="btn btn-sm btn-primary w-100" id="gacRun"><i class="fas fa-wand-magic-sparkles me-1"></i>' + T('tool.start-categorizing', null, '开始分类') + '</button></div>' +
            '</div>' +
            '<div class="small text-muted mb-2">' + T('tool.count-is-the-total-per', null, '条数是一次处理总量；超过 40 条会自动分批（每批 40 条），不会截断。') + '</div>' +
            '<div class="border rounded p-2 mt-2">' +
            '<div class="d-flex justify-content-between align-items-center">' +
            '<span class="small fw-bold">' + T('tool.no-ai-endpoint', null, '没配 AI 接口?') + ' <span class="text-muted fw-normal">' + T('tool.copy-the-prompt-to-any', null, '复制提示词去任意 AI 跑，回复整段粘回来') + '</span></span>' +
            '<button type="button" class="btn btn-sm btn-link p-0 text-decoration-none" data-bs-toggle="collapse" data-bs-target="#gacManual">' + T('ga.expand_collapse', null, '展开/收起') + '</button></div>' +
            '<div id="gacManual" class="collapse mt-2">' +
            '<button type="button" class="btn btn-sm btn-outline-primary w-100" id="gacPrompt"><i class="fas fa-copy me-1"></i>' + T('menu.step-1-generate-the-pr', null, '第 1 步：生成提示词并复制') + '</button>' +
            '<textarea id="gacPromptText" class="form-control form-control-sm mt-2" rows="6" readonly placeholder="' + T('ga.prompt_ph2', null, '点上面按钮生成提示词（会自动复制），粘到任意 AI 对话框发送') + '" aria-label="' + T('ga.prompt_aria', null, '生成的提示词') + '"></textarea>' +
            '<textarea id="gacPaste" class="form-control form-control-sm mt-2" rows="6" placeholder="' + T('ga.paste_ph2', null, '第 2 步：把 AI 的完整回复粘到这里（带 ```json 围栏或前后说明都能解析）') + '" aria-label="' + T('ga.paste_aria', null, '粘贴 AI 回复') + '"></textarea>' +
            '<button type="button" class="btn btn-sm btn-success nav-modal-primary mt-2" id="gacParse">' + T('tool.step-3-parse-and-compa', null, '第 3 步：解析并对比') + '</button>' +
            '</div></div>' +
            '<div id="gacStatus" class="small mt-3"></div>' +
            '<div id="gacResult"></div>' +
            '</div></div></div>';
        document.body.appendChild(classModal);
        document.getElementById('gacScope').addEventListener('change', function () {
            document.getElementById('gacCatWrap').classList.toggle('d-none', this.value !== 'category');
        });
        document.getElementById('gacRun').addEventListener('click', runClassify);
        document.getElementById('gacPrompt').addEventListener('click', function () {
            collectClassifyItems().then(function (items) {
                if (!items.length) { setStatus('classify', T('ga.no_match_bookmarks', null, '没有符合条件的书签'), 'warning'); return; }
                var p = buildClassifyPrompt(items);
                document.getElementById('gacPromptText').value = p;
                copyText(p).then(function () { setStatus('classify', T('ga.classify_prompt_copied', { n: items.length }, '✓ 提示词已复制({n} 条)'), 'success'); })
                    .catch(function () { setStatus('classify', T('ga.prompt_copy_failed2', null, '提示词已生成，自动复制失败'), 'warning'); });
            });
        });
        document.getElementById('gacParse').addEventListener('click', function () {
            var text = valueOf('gacPaste');
            if (!text.trim()) { setStatus('classify', T('ga.paste_reply', null, '先粘贴 AI 的回复'), 'danger'); return; }
            collectClassifyItems().then(function (items) {
                try {
                    var parsed = parseClassify(text, items.length);
                    classifyItems = items;
                    applyClassifyRows(parsed, true);
                    setStatus('classify', T('ga.parsed_suggest_n', { n: parsed.length }, '✓ 解析到 {n} 条建议'), 'success');
                } catch (e) { setStatus('classify', e.message || T('nac.parse-failed', null, '解析失败'), 'danger'); }
            });
        });
        document.getElementById('gacResult').addEventListener('change', function (ev) {
            var sw = ev.target.closest('.gac-adopt');
            if (!sw) return;
            var i = Number(sw.closest('tr').getAttribute('data-i'));
            classifyAdopt[i] = sw.checked;
            sw.closest('tr').classList.toggle('text-muted', !sw.checked);
            paintApply();
        });
        return classModal;
    }
    function syncCats() {
        var cats = window.navGuestLocal ? window.navGuestLocal.categories() : [];
        ['gaiCat', 'gacCat'].forEach(function (id) {
            var sel = document.getElementById(id);
            if (!sel) return;
            var old = sel.value;
            sel.innerHTML = '';
            (cats.length ? cats : ['我的导入']).forEach(function (c) {
                var o = document.createElement('option'); o.value = c; o.textContent = c; sel.appendChild(o);
            });
            if (old && cats.indexOf(old) !== -1) sel.value = old;
        });
        var catSel = document.getElementById('gaiCat');
        if (catSel && !catSel.dataset.boundSub) {
            catSel.dataset.boundSub = '1';
            catSel.addEventListener('change', function () { syncCats(); });
        }
        var subSel = document.getElementById('gaiSub');
        if (subSel) {
            var cat = (document.getElementById('gaiCat') || {}).value;
            var oldSub = subSel.value;
            var subs = [];
            if (window.navGuestLocal && typeof window.navGuestLocal.subs === 'function') {
                try { subs = (window.navGuestLocal.subs() || {})[cat] || []; } catch (e) { subs = []; }
            }
            subSel.innerHTML = '<option value="">' + T('tool.none-directly-under-th', null, '（不指定，大类直属）') + '</option>';
            subs.forEach(function (t) {
                var o = document.createElement('option'); o.value = t; o.textContent = t; subSel.appendChild(o);
            });
            if (oldSub && subs.indexOf(oldSub) !== -1) subSel.value = oldSub;
        }
    }
    function valueOf(id) { var el = document.getElementById(id); return el ? String(el.value || '') : ''; }
    function setStatus(where, msg, kind) {
        var el = document.getElementById(where === 'find' ? 'gaiStatus' : 'gacStatus');
        if (!el) return;
        el.className = 'small mb-2 text-' + (kind || 'muted');
        el.textContent = msg || '';
    }
    function readFindCat() { return valueOf('gaiCat') || (window.navGuestLocal && window.navGuestLocal.categories()[0]) || '我的导入'; }
    function readFindSub() { return valueOf('gaiSub'); }
    function readFindCount() { return Math.max(1, Math.min(15, parseInt(valueOf('gaiCount'), 10) || 8)); }
    function openFind() {
        ensureFindModal();
        syncCats();
        loadCfg().then(function (c) {
            var el = document.getElementById('gaiFindClassifyModel');
            if (el) el.value = c.modelClassify || '';
            var hint = document.getElementById('gaiFindClassifyHint');
            if (hint) {
                hint.textContent = c.modelClassify
                    ? T('ga.current_classify_model', { model: c.modelClassify }, '当前：分类用 {model}')
                    : T('ga.classify_model_hint', null, '只影响分类，留空 = 跟随默认模型；建议选低温、稳定的模型。');
            }
            fillModelMenu('gaiFindClassifyMenu', 'gaiFindClassifyModel', guestModels);
            if (!guestModels.length && c.baseUrl) {
                fetchModels().then(function (res) {
                    if (res.ok) fillModelMenu('gaiFindClassifyMenu', 'gaiFindClassifyModel', res.models);
                });
            }
        });
        bootstrap.Modal.getOrCreateInstance(findModal).show();
    }
    function openClassify() {
        ensureClassModal();
        syncCats();
        bootstrap.Modal.getOrCreateInstance(classModal).show();
    }
    function runFind() {
        var cat = readFindCat(), sub = readFindSub(), scene = valueOf('gaiScene'), count = readFindCount();
        if (!cat) { setStatus('find', T('ga.need_category', null, '先选一个大类'), 'danger'); return; }
        var btn = document.getElementById('gaiGenerate');
        btn.disabled = true;
        setStatus('find', T('ga.finding_sites', null, 'AI 正在挑选网站,约 10~60 秒…'));
        document.getElementById('gaiPreview').innerHTML = '<div class="text-center text-muted py-3"><div class="spinner-border spinner-border-sm"></div> ' + T('ga.generating', null, '生成中…') + '</div>';
        var meta = {};
        buildSitePrompt(cat, sub, scene, count);
        var sites = localSites();
        var existing = sites.filter(function (s) { return s.category === cat; }).map(function (s) { return { name: s.name, url: s.url }; });
        var subs = [];
        sites.forEach(function (s) {
            if (s.category === cat && s.subcat) s.subcat.split(/\s+[/>]\s+/).forEach(function (x) { x = x.trim(); if (x && subs.indexOf(x) < 0) subs.push(x); });
        });
        chatJson(SITE_SYSTEM_PROMPT, buildSiteUser(cat, sub, scene, count, existing, subs),
                 function (t) { return parseSiteDrafts(t, count); }, { task: 'find', temperature: 0.5, timeout: 120, count: count })
            .then(function (res) {
                btn.disabled = false;
                var filtered = filterDrafts(res.value);
                findDrafts = filtered.kept;
                findMeta = { channel: 'api', cat: cat, sub: sub, model: res.meta.model, elapsed_ms: res.meta.elapsed_ms, repaired: res.meta.repaired };
                renderDrafts(filtered.kept, filtered.skipped, res.meta);
            }).catch(function (err) {
                btn.disabled = false;
                document.getElementById('gaiPreview').innerHTML = '<div class="alert alert-danger mb-0 py-2 small"></div>';
                document.querySelector('#gaiPreview .alert').textContent = err.message || T('nac.gen-failed', null, '生成失败');
                setStatus('find', err.message || T('nac.gen-failed', null, '生成失败'), 'danger');
            });
    }
    function renderDrafts(drafts, skipped, meta) {
        var box = document.getElementById('gaiPreview');
        var html = '';
        if (meta && (meta.model || meta.elapsed_ms != null)) {
            html += '<div class="small text-muted mb-2">' + T('ga.meta_label', null, '本次:') + esc(meta.model || '') + (meta.elapsed_ms != null ? ' · ' + (meta.elapsed_ms / 1000).toFixed(1) + 's' : '') + (meta.repaired ? T('ga.repaired', null, ' · 格式已修复') : '') + '</div>';
        }
        if (skipped && skipped.length) {
            html += '<div class="alert alert-secondary py-1 px-2 small mb-2">' + T('ga.skipped_dup_n', { n: skipped.length }, '已剔除 {n} 条本机已有同域名候选:') + esc(skipped.map(function (s) { return s.name; }).join('、')) + '</div>';
        }
        var foot = document.getElementById('gaiFootHint');
        if (foot) foot.textContent = drafts.length ? T('ga.foot_pick', null, '勾选要导入的候选，点右侧「检测并导入所选」') : T('ga.foot_default', null, '生成候选后在这里检测能否连上并导入');
        if (!drafts.length) {
            html += '<div class="alert alert-warning mb-0 py-2 small">' + T('ga.no_importable', null, '没有可导入的候选（可能全部与本机重复），可调整要求后重试。') + '</div>';
        }
        drafts.forEach(function (d, i) {
            html += '<div class="border rounded p-2 mb-2" data-gai-draft="' + i + '">'
                + '<div class="d-flex align-items-center gap-2 mb-1"><input class="form-check-input gai-check m-0" type="checkbox" checked id="gai-ck-' + i + '">'
                + '<input class="form-control form-control-sm fw-bold gai-name" value="' + esc(d.name) + '" aria-label="' + T('fai.aria-name', null, '网站名称') + '"></div>'
                + '<div class="row g-1"><div class="col-8"><input class="form-control form-control-sm gai-url font-monospace" value="' + esc(d.url) + '" aria-label="' + T('form.url', null, '网址') + '"></div>'
                + '<div class="col-4"><input class="form-control form-control-sm gai-sub" value="' + esc(d.subcat || '') + '" placeholder="' + T('fai.label-sub', null, '小分类') + '" aria-label="' + T('fai.label-sub', null, '小分类') + '"></div></div>'
                + '<textarea class="form-control form-control-sm mt-1 gai-desc" rows="2" placeholder="' + T('ga.one_line_desc', null, '一句话简介') + '">' + esc(d.description) + '</textarea></div>';
        });
        box.innerHTML = html;
        document.getElementById('gaiImport').disabled = !drafts.length;
        document.getElementById('gaiImport').textContent = drafts.length ? T('ga.import_n', { n: drafts.length }, '导入所选（{n}）') : T('ga.import_all', null, '导入所选');
        setStatus('find', drafts.length ? T('ga.generated_n', { n: drafts.length }, '已生成 {n} 个候选,可改字段后导入') : T('ga.no_candidates', null, '没有候选'), drafts.length ? 'success' : 'warning');
    }
    function importDrafts() {
        var picked = [];
        document.querySelectorAll('#gaiPreview [data-gai-draft]').forEach(function (box) {
            if (!box.querySelector('.gai-check').checked) return;
            picked.push({
                name: box.querySelector('.gai-name').value,
                url: box.querySelector('.gai-url').value,
                subcat: box.querySelector('.gai-sub').value,
                description: box.querySelector('.gai-desc').value
            });
        });
        if (!picked.length) { toast(T('ga.none_picked', null, '没有勾选任何候选')); return; }
        var category = (findMeta && findMeta.cat) || readFindCat();
        var defaultSub = (findMeta && findMeta.sub) || readFindSub();
        var checkAlive = document.getElementById('gaiCheckAlive').checked;
        var btn = document.getElementById('gaiImport');
        btn.disabled = true;
        setStatus('find', T('ga.writing', { probe: checkAlive ? T('ga.probe_and', null, '检测并') : '' }, '正在{probe}写入本机书签…'));
        var results = [];
        var chain = checkAlive
            ? picked.reduce(function (p, item) {
                return p.then(function () {
                    return probeUrl(item.url).then(function (r) { results.push({ item: item, ok: r.ok, error: r.error }); });
                });
            }, Promise.resolve())
            : Promise.resolve(picked.forEach(function (item) { results.push({ item: item, ok: true, error: '' }); }));
        chain.then(function () {
            var alive = results.filter(function (r) { return r.ok; }).map(function (r) {
                var it = r.item;
                it.category = category;
                it.subcat = it.subcat || defaultSub;
                return it;
            });
            var dead = results.filter(function (r) { return !r.ok; });
            if (!alive.length) {
                btn.disabled = false;
                setStatus('find', T('ga.all_dead', { n: dead.length }, '全部 {n} 条都连不上,没有写入。可取消「导入前检测」再试。'), 'warning');
                return null;
            }
            return window.navGuestLocal.addSites(alive).then(function (res) {
                btn.disabled = false;
                var msg = T('ga.written_n', { n: res.added.length }, '已写入本机 {n} 条');
                if (dead.length) msg += ';' + T('ga.dead_n', { n: dead.length }, '{n} 条连不上未写入');
                if (res.skipped.length) msg += ';' + T('ga.dup_skip_n', { n: res.skipped.length }, '{n} 条重复跳过');
                toast(msg);
                setStatus('find', msg, res.added.length ? 'success' : 'warning');
                findDrafts = [];
                document.getElementById('gaiPreview').innerHTML = '<div class="alert alert-success py-2 small mb-0">' + esc(msg) + '</div>';
                document.getElementById('gaiImport').disabled = true;
                if (window.navPetState) { window.navPetState('happy'); }
                return null;
            });
        }).catch(function (err) {
            btn.disabled = false;
            setStatus('find', err.message || T('ie.import-failed', null, '导入失败'), 'danger');
        });
    }

    // ===== 分类 =====
    function collectClassifyItems() {
        var scope = valueOf('gacScope');
        var cat = valueOf('gacCat');
        var limit = Math.max(1, Math.min(CLASSIFY_MAX, parseInt(valueOf('gacLimit'), 10) || 60));
        var sites = localSites().filter(function (s) { return !s.archived; });
        if (scope === 'uncategorized') {
            sites = sites.filter(function (s) { return !s.category || s.category === '未分类' || s.category === '自定义'; });
        } else if (scope === 'category' && cat) {
            sites = sites.filter(function (s) { return s.category === cat; });
        }
        return Promise.resolve(sites.slice(0, limit).map(function (s) {
            return { name: s.name, url: s.url, category: s.category, subcat: s.subcat,
                     tags: s.tags || [], description: s.description };
        }));
    }
    function runClassify() {
        var btn = document.getElementById('gacRun');
        btn.disabled = true;
        setStatus('classify', T('ga.fetching_bookmarks', null, '正在取本机书签…'));
        document.getElementById('gacResult').innerHTML = '';
        collectClassifyItems().then(function (items) {
            if (!items.length) { btn.disabled = false; setStatus('classify', T('ga.no_match_bookmarks', null, '没有符合条件的书签'), 'warning'); return; }
            classifyItems = items;
            classifyRows = []; classifyAdopt = [];
            var chunks = [];
            for (var i = 0; i < items.length; i += CLASSIFY_BATCH) chunks.push(items.slice(i, i + CLASSIFY_BATCH));
            var acc = [], done = 0;
            function step(k) {
                if (k >= chunks.length) {
                    btn.disabled = false;
                    applyClassifyRows(acc, false);
                    setStatus('classify', T('ga.suggest_n', { n: acc.length }, 'AI 返回 {n} 条建议,逐条决定是否采纳'), acc.length ? 'success' : 'muted');
                    return;
                }
                setStatus('classify', T('ga.classifying', { done: done, total: items.length, batch: k + 1, batches: chunks.length }, 'AI 正在分类:{done}/{total}(第 {batch}/{batches} 批)…'));
                var catalog = classifyCatalog();
                chatJson(CLASSIFY_SYSTEM_PROMPT, buildClassifyUser(chunks[k], catalog, classifyTags()),
                         function (t) { return parseClassify(t, chunks[k].length); },
                         { task: 'classify', temperature: 0.2, timeout: 150, count: chunks[k].length })
                    .then(function (res) {
                        res.value.forEach(function (r) {
                            var it = chunks[k][r.i - 1];
                            if (!it) return;
                            acc.push({ i: r.i, url: it.url, name: it.name, old_category: it.category, old_subcat: it.subcat,
                                       old_tags: it.tags || [], category: r.category, subcat: r.subcat,
                                       tags: r.tags, reason: r.reason });
                        });
                        done += chunks[k].length;
                        step(k + 1);
                    }).catch(function (err) {
                        btn.disabled = false;
                        if (acc.length) applyClassifyRows(acc, false);
                        setStatus('classify', T('ga.batch_failed', { batch: k + 1, msg: err.message || T('nac.unknown-error', null, '未知错误'), kept: acc.length }, '第 {batch} 批失败:{msg}{kept}'), 'danger');
                    });
            }
            step(0);
        });
    }
    function applyClassifyRows(parsed, manual) {
        var items = classifyItems;
        var rows = parsed.map(function (r) {
            var it = items[r.i - 1];
            if (!it) return null;
            return { url: it.url, name: it.name, old_category: it.category, old_subcat: it.subcat,
                     old_tags: it.tags || [], category: r.category, subcat: r.subcat, tags: r.tags || [], reason: r.reason };
        }).filter(Boolean);
        // 前端也过滤一次"本来就对"的条目,只留建议调整
        rows = rows.filter(function (r) {
            var a = r.tags.slice().sort().join('|'), b = (r.old_tags || []).slice().sort().join('|');
            return r.category !== (r.old_category || '') || r.subcat !== (r.old_subcat || '') || a !== b;
        });
        classifyRows = rows;
        classifyAdopt = rows.map(function () { return true; });
        renderClassify();
    }
    function renderClassify() {
        var box = document.getElementById('gacResult');
        if (!classifyRows.length) {
            box.innerHTML = '<div class="alert alert-success py-2 small mb-0">' + T('ga.all_good', null, '这批书签的分类和标签都没问题，不用改。') + '</div>';
            return;
        }
        var html = '<div class="d-flex align-items-center gap-2 mb-1"><span class="small text-muted me-auto" id="gacCount"></span>'
            + '<button type="button" class="btn btn-sm btn-outline-secondary" data-gac-adopt="all">' + T('tip.select-all', null, '全选') + '</button>'
            + '<button type="button" class="btn btn-sm btn-outline-secondary" data-gac-adopt="none">' + T('nac.select-none', null, '全部忽略') + '</button></div>'
            + '<div class="table-responsive"><table class="table table-sm align-middle mb-0"><thead><tr>'
            + '<th style="width:17%">' + T('form.site', null, '站点') + '</th><th style="width:41%">' + T('nac.th-current', null, '现分类 → 建议') + '</th><th style="width:26%">' + T('form.tags', null, '标签') + '</th><th class="text-end" style="width:16%">' + T('ga.adopt', null, '采纳') + '</th>'
            + '</tr></thead><tbody>';
        classifyRows.forEach(function (r, i) {
            html += '<tr data-i="' + i + '"><td><span class="d-block text-truncate" title="' + esc(r.url) + '">' + esc(r.name) + '</span></td>'
                + '<td><div class="d-flex align-items-center gap-1"><span class="small text-muted text-truncate">' + esc((r.old_category || T('order.uncategorized', null, '未分类')) + (r.old_subcat ? ' / ' + r.old_subcat : '')) + '</span>'
                + '<span class="small text-muted">→</span><input class="form-control form-control-sm gac-cat" value="' + esc(r.category) + '" aria-label="' + T('nac.aria-new-cat', null, '新大类') + '">'
                + '<input class="form-control form-control-sm gac-sub" value="' + esc(r.subcat) + '" placeholder="' + T('fai.label-sub', null, '小分类') + '" aria-label="' + T('nac.aria-new-sub', null, '新小分类') + '"></div>'
                + (r.reason ? '<div class="small text-muted text-truncate">' + esc(r.reason) + '</div>' : '') + '</td>'
                + '<td><input class="form-control form-control-sm gac-tags" value="' + esc((r.tags || []).join(', ')) + '" aria-label="' + T('form.tags', null, '标签') + '"></td>'
                + '<td class="text-end"><label class="form-check form-switch d-inline-block mb-0"><input type="checkbox" class="form-check-input gac-adopt" role="switch" checked></label></td></tr>';
        });
        html += '</tbody></table></div><div class="d-flex align-items-center gap-2 mt-2"><span class="small text-muted me-auto" id="gacApplyCount"></span>'
            + '<button type="button" class="btn btn-sm btn-success nav-modal-primary" id="gacApply">' + T('ga.apply_adopted', null, '应用已采纳') + '</button></div>';
        box.innerHTML = html;
        box.querySelectorAll('[data-gac-adopt]').forEach(function (b) {
            b.addEventListener('click', function () {
                var on = b.getAttribute('data-gac-adopt') === 'all';
                classifyAdopt = classifyRows.map(function () { return on; });
                box.querySelectorAll('tr[data-i]').forEach(function (tr) {
                    var i = Number(tr.getAttribute('data-i'));
                    tr.querySelector('.gac-adopt').checked = classifyAdopt[i];
                    tr.classList.toggle('text-muted', !classifyAdopt[i]);
                });
                paintApply();
            });
        });
        document.getElementById('gacApply').addEventListener('click', applyClassify);
        paintApply();
    }
    function paintApply() {
        var n = classifyAdopt.filter(Boolean).length;
        var c = document.getElementById('gacCount');
        if (c) c.textContent = T('ga.count_suggest', { n: classifyRows.length }, '共 {n} 条建议，默认全采纳');
        var ac = document.getElementById('gacApplyCount');
        if (ac) ac.textContent = T('nac.adopt-count', { n: n, total: classifyRows.length }, '已采纳 {n} / 共 {total} 条');
        var btn = document.getElementById('gacApply');
        if (btn) { btn.disabled = n === 0; btn.textContent = T('nac.apply-n', { n: n }, '应用已采纳的 {n} 条'); }
    }
    function splitTags(raw) {
        var out = [], seen = {};
        String(raw || '').split(/[,，、;；\s]+/).forEach(function (t) {
            t = t.trim().slice(0, 10);
            if (t && !seen[t] && out.length < 8) { seen[t] = 1; out.push(t); }
        });
        return out;
    }
    function applyClassify() {
        var rows = [];
        document.querySelectorAll('#gacResult tr[data-i]').forEach(function (tr) {
            var i = Number(tr.getAttribute('data-i'));
            if (!classifyAdopt[i]) return;
            var cat = String(tr.querySelector('.gac-cat').value || '').trim();
            if (!cat) return;
            rows.push({ url: classifyRows[i].url, category: cat,
                        subcat: String(tr.querySelector('.gac-sub').value || '').trim(),
                        tags: splitTags(tr.querySelector('.gac-tags').value) });
        });
        if (!rows.length) { toast(T('nac.none-selected', null, '没有勾选任何变更')); return; }
        var btn = document.getElementById('gacApply');
        btn.disabled = true;
        var updated = 0;
        var chain = rows.reduce(function (p, r) {
            return p.then(function () {
                return window.navGuestLocal.patch(r.url, { category: r.category, subcat: r.subcat, tags: r.tags })
                    .then(function (res) { if (res.ok) updated += 1; });
            });
        }, Promise.resolve());
        chain.then(function () {
            toast(T('ga.updated_n', { n: updated }, '已更新 {n} 个本机书签'));
            setStatus('classify', T('ga.updated_n', { n: updated }, '已更新 {n} 个本机书签'), 'success');
            classifyRows = []; classifyAdopt = [];
            document.getElementById('gacResult').innerHTML = '';
            if (window.navPetState) window.navPetState('happy');
        }).catch(function (err) {
            btn.disabled = false;
            setStatus('classify', err.message || T('nac.apply-failed', null, '应用失败'), 'danger');
        });
    }

    // ===== 初始化 =====
    window.navGuestAi = {
        open: openPanel,
        savePetConfig: savePetConfig,
        openFind: openFind,
        openClassify: openClassify,
        configured: configured,
        config: cfg,
        modelFor: modelFor,
        chat: chat,
        quick: quick,
        whisper: whisper,
        balance: balance,
        probe: probeUrl,
        logs: readLogs,
        clearLogs: clearLogsStore,
        fetchModels: fetchModels,
        testModel: testModel,
        testAllModels: testAllModels,
        promptSite: buildSitePrompt,
        suggest: suggestSite,
        promptClassify: buildClassifyPrompt,
        parseSite: parseSiteDrafts
    };
    loadCfg().then(function () {
        if (cfgCache.baseUrl && cfgCache.model) {
            window.dispatchEvent(new CustomEvent('nav-guest-ai-config', { detail: cfgCache }));
        }
    });
    document.addEventListener('click', function (ev) {
        var b = ev.target.closest('[data-guest-ai]');
        if (!b) return;
        var act = b.getAttribute('data-guest-ai');
        if (act === 'find') openFind();
        else if (act === 'classify') openClassify();
        else if (act === 'config') openPanel();
    });
})();
