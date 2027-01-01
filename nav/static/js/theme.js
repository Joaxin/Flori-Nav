/* 主题皮肤 + 自定义背景 + 壁纸（取色/图源/遮罩模糊）+ 图标本地化 + 时钟问候/日历/倒计时。
   共享工具与主色系统从 window 取用；URL 读 #navThemeUrls；
   对外：navApplyTheme/navApplyBgSource/navExtractAndStore/navExtractPalette/navApplyWallTweaks/navTickClock/navRenderCal/navRenderCountdowns/navRenderCdManager。 */
jQuery(function ($) {
    'use strict';
    const csrf = window.navCsrf, showToast = window.navToast;
    const navAccentKey = window.navAccentKey, applyNavAccent = window.applyNavAccent;   // 主闭包的主题色系统
    const THEME_URLS = (() => { try { return JSON.parse(document.getElementById('navThemeUrls').textContent) || {}; } catch (e) { return {}; } })();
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

    // 自定义背景图是大对象(base64 dataURL),存 IndexedDB(navStore),不占 localStorage 配额;
    // 本次会话留一份内存副本,免得 IDB 异步回填前背景闪空。旧 localStorage 镜像作为读取兜底。
    var memCustomBg = null;
    function customBgNow() { return memCustomBg || window.navStorageGet('navCustomBg') || null; }
    function clearCustomBg() {
        memCustomBg = null;
        if (window.navStore) window.navStore.remove('navCustomBg').catch(function () {});
        try { localStorage.removeItem('navCustomBg'); } catch (e) {}
    }

    // 浏览器原生 alert 已全站下线(2026-10-30)。提示经 window 现取 + 判存(闭包里的 showToast
    // 是加载期快照,别拿它当"存在性证明");同时写进壁纸 tab 已有那行提示 #navBgSourceHint——
    // 设置面板本身是个下拉菜单,光靠页面底部的 toast 用户容易看不出是对刚才那张图说的。
    function wallSay(msg) {
        const $hint = $('#navBgSourceHint');
        if ($hint.length) $hint.text(msg);
        if (window.navToast) { window.navToast(msg); }
        else if (window.console) { console.warn('[nav] ' + msg); }   // 兜底也不恢复原生弹窗
    }
    // 偏好写盘后回推跨端同步（防抖/访客早退/失败静默均在 NavSync 内部；挂钩未装上时由这里兜底）。
    function navSyncPref() { try { if (window.NavSync) window.NavSync.push(); } catch (e) {} }

    // ===== 壁纸取色(壁纸主题色):canvas 量化出 5 个主色,喂进主题色系统 =====
    // 可取色源:本机上传(dataURL)/picsum(带 CORS)/必应(走同源代理端点);跨域无 CORS 的图会 onerror 静默跳过
    const WALL_PALETTE_KEY = 'navWallPalette';
    // 主题切换/首屏应用期间临时禁用颜色过渡,避免 250ms 过渡把整页主题变化放大成渐变闪烁。
    var themeFreezeTimer = 0;
    function navFreezeThemeTransitions() {
        if (typeof window.navFreezeThemeTransitions === 'function') {
            window.navFreezeThemeTransitions();
            return;
        }
        var root = document.documentElement;
        root.classList.add('nav-theme-freeze');
        clearTimeout(themeFreezeTimer);
        themeFreezeTimer = setTimeout(function () { root.classList.remove('nav-theme-freeze'); }, 90);
    }
    function navWallSrc() {
        const last = window.navStorageGet('navBgLast');
        if (last === 'custom') return customBgNow();
        return last;
    }
    // 必应原图代理是固定端点，在图址查询串挂指纹让缓存键/取色按图唯一（后端忽略查询串）。
    function navBgFingerprint(s) {
        let h = 0;
        for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
        return (h >>> 0).toString(36);
    }
    function navHexRgbLocal(hex) {
        const m = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.exec(String(hex || ''));
        if (!m) return null;
        let h = m[1];
        if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
        const n = parseInt(h, 16);
        return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    }
    function navRgbContrastWhite(rgb) {
        const f = function(c) { c /= 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
        const lum = 0.2126 * f(rgb[0]) + 0.7152 * f(rgb[1]) + 0.0722 * f(rgb[2]);
        return 1.05 / (lum + 0.05);   // 白字压在它上面 / 它当文字压在白底上,同一个比值
    }
    // 壁纸取色：按频次取第一个与白色对比度 ≥4.5 的颜色；都不达标则把最靠前色相压暗到达标。
    function navPickAccent(hexes) {
        const rgbs = [];
        hexes.forEach(function(hex) {
            const rgb = navHexRgbLocal(hex);
            if (rgb) rgbs.push(rgb);
        });
        if (!rgbs.length) return hexes[0] || '';
        for (let i = 0; i < rgbs.length; i++) {
            if (navRgbContrastWhite(rgbs[i]) >= 4.5) {
                return '#' + rgbs[i].map(function(x) { return ('0' + x.toString(16)).slice(-2); }).join('');
            }
        }
        let out = rgbs[0];
        for (let k = 0; k < 18 && navRgbContrastWhite(out) < 4.5; k++) {
            out = out.map(function(c) { return Math.round(c * 0.86); });
        }
        return '#' + out.map(function(x) { return ('0' + x.toString(16)).slice(-2); }).join('');
    }
    function navExtractPalette(src, cb) {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = function() {
            try {
                const N = 72;
                const cv = document.createElement('canvas');
                cv.width = N; cv.height = N;
                const cx = cv.getContext('2d', { willReadFrequently: true });
                cx.drawImage(img, 0, 0, N, N);
                const data = cx.getImageData(0, 0, N, N).data;
                const buckets = {};
                for (let i = 0; i < data.length; i += 4) {
                    if (data[i + 3] < 128) continue;
                    const r = data[i], g = data[i + 1], b = data[i + 2];
                    const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
                    const bk = buckets[key] || (buckets[key] = { n: 0, r: 0, g: 0, b: 0 });
                    bk.n++; bk.r += r; bk.g += g; bk.b += b;
                }
                const list = Object.values(buckets).sort(function(a, b) { return b.n - a.n; });
                const colors = [];
                list.forEach(function(bk) {
                    if (colors.length >= 5) return;
                    const r = Math.round(bk.r / bk.n), g = Math.round(bk.g / bk.n), b = Math.round(bk.b / bk.n);
                    if (Math.max(r, g, b) > 250 && Math.min(r, g, b) > 235) return;   // 跳过纯白噪点
                    if (Math.max(r, g, b) < 18) return;                               // 跳过纯黑
                    if (colors.some(function(c) {
                        return Math.abs(c[0] - r) + Math.abs(c[1] - g) + Math.abs(c[2] - b) < 90;
                    })) return;                                                       // 与已选色太近的跳过
                    colors.push([r, g, b]);
                });
                cb(colors.map(function(c) {
                    return '#' + c.map(function(x) { return ('0' + x.toString(16)).slice(-2); }).join('');
                }));
            } catch (e) { cb([]); }   // canvas 被跨域污染等:静默放弃
        };
        img.onerror = function() { cb([]); };
        img.src = src;
    }
    function navRenderWallSwatches(hexes) {
        const $box = $('#navWallSwatches').empty();
        hexes.forEach(function(hex, i) {
            $('<button type="button" class="nav-swatch" title="' + T('theme.wall-color-n', { n: i + 1 }, '壁纸色 {n}') + '">')
                .attr('data-accent', hex).css('background', hex).appendTo($box);
        });
        $box.css('display', hexes.length ? 'inline-flex' : 'none');
    }
    // 取色是异步的(img.onload 里才画 canvas):每次发起取色自增序号,过期回调直接丢弃,
    // 免得慢图回来把新壁纸的色板/主题色盖回旧值(2026-12-27)
    var wallExtractSeq = 0;
    function navExtractAndStore(force) {
        const src = navWallSrc();
        if (!src) {
            wallExtractSeq += 1;
            navRenderWallSwatches([]);
            if (force && typeof window.navToast === 'function') window.navToast(T('theme.no-wallpaper', null, '还没有壁纸，先设置壁纸再取色'));
            return;
        }
        const key = src.length + ':' + src.slice(-48);
        let saved = null;
        try { saved = JSON.parse(window.navStorageGet(WALL_PALETTE_KEY) || 'null'); } catch (e) { saved = null; }
        if (!force && saved && saved.key === key && saved.colors && saved.colors.length) {
            wallExtractSeq += 1;
            navRenderWallSwatches(saved.colors);
            return;
        }
        const seq = wallExtractSeq += 1;
        const accentBefore = window.navStorageGet(navAccentKey) || '';
        navExtractPalette(src, function(hexes) {
            if (seq !== wallExtractSeq || navWallSrc() !== src) return;   // 已有更新的取色请求/壁纸已经换掉
            if (!hexes.length) {
                navRenderWallSwatches([]);
                if (force && typeof window.navToast === 'function') window.navToast(T('theme.wall-no-color', null, '这张壁纸取不到颜色，换一张试试'));
                return;
            }
            try { localStorage.setItem(WALL_PALETTE_KEY, JSON.stringify({ key: key, colors: hexes })); } catch (e) {}
            navRenderWallSwatches(hexes);
            // 取色期间用户手选过主题色:以手选为准,自动跟随不覆盖
            if (window.navStorageGet('navWallAccentAuto') === '1'
                && (window.navStorageGet(navAccentKey) || '') === accentBefore) {
                const picked = navPickAccent(hexes);   // 自动跟随时挑能读清的一枚(对比度兜底)
                try { localStorage.setItem(navAccentKey, picked); } catch (e) {}
                navSyncPref();
                navFreezeThemeTransitions();
                applyNavAccent(picked);   // 自动跟随:壁纸换色主题色跟着换
            }
        });
    }
    // 遮罩浓度/模糊度/壁纸预览同步(壁纸 tab;蒸馏 Edge 壁纸设置)
    function navApplyWallTweaks() {
        // 默认遮罩 20%：未手动设置过时保证浅色主题压深色壁纸也能读清；用户显式拖到 0 仍尊重用户
        const rawMask = window.navStorageGet('navWallMask');
        const maskParsed = rawMask === null ? 20 : parseInt(rawMask, 10);
        const mask = Math.min(90, Math.max(0, isNaN(maskParsed) ? 20 : maskParsed));
        const rawBlur = window.navStorageGet('navWallBlur');
        const blurParsed = rawBlur === null ? 0 : parseInt(rawBlur, 10);
        const blur = Math.min(30, Math.max(0, isNaN(blurParsed) ? 0 : blurParsed));
        document.documentElement.style.setProperty('--nav-wall-mask', String(mask / 100));
        document.documentElement.style.setProperty('--nav-wall-blur', blur + 'px');
        const src = navWallSrc();
        if (src) {
            $('#navWallPreview').attr('src', src).css('display', 'block');
            $('#navWallPreviewEmpty').css('display', 'none');
            $('#navWallDownload').attr('href', src).css('display', '');
        } else {
            $('#navWallPreview').css('display', 'none');
            $('#navWallPreviewEmpty').css('display', 'block');
            $('#navWallDownload').css('display', 'none');
        }
        $('#navWallMaskR').val(mask); $('#navWallMaskV').text(mask + '%');
        $('#navWallBlurR').val(blur); $('#navWallBlurV').text(blur + 'px');
    }
    // 壁纸模式只锁背景特效；明暗/皮肤仍可切换（data-nav-wall=1 时生效）。
    function navApplyWallLocks() {
        const locked = !!(document.body && document.body.dataset.navWall === '1');
        const $groups = $('#navColorModeGroup, #navThemeMenu, #navThemeGroup');
        $groups.toggleClass('nav-wall-locked', false)
            .find('.btn').prop('disabled', false)
            .attr('aria-disabled', 'false');
        $('#navFxToggle').prop('disabled', locked).toggleClass('nav-wall-locked', locked)
            .attr('aria-disabled', locked ? 'true' : 'false');
        $('#setNavFx').prop('disabled', locked)
            .attr('aria-disabled', locked ? 'true' : 'false')
            .closest('.form-check').toggleClass('nav-wall-locked', locked);
        $('#navFxStrengthR').prop('disabled', locked)
            .attr('aria-disabled', locked ? 'true' : 'false')
            .closest('.nav-fx-strength-box').toggleClass('nav-wall-locked', locked);
        $('#navWallLockHintQuick, #navWallLockHintFull').toggleClass('d-none', !locked);
    }
    // ===== 自定义皮肤(2026-11-25):主色/页面底/卡片底/文字色/圆角 + 一段自定义 CSS =====
    // 全部本机:颜色写到 :root 的 --nav-custom-* 变量,自定义 CSS 注入 <style id="navCustomSkinCss">;
    // 切到别的皮肤时把注入的 CSS 清空(变量留着也无害:CSS 只在 body[data-nav-theme=custom] 下引用)。
    var CUSTOM_SKIN_KEY = 'navCustomSkin';
    var CUSTOM_SKIN_DEFAULTS = {accent: '#B23A2B', bg: '#f4f6fb', card: '#ffffff', text: '#23272f', radius: 14};
    var CUSTOM_SKIN_COLORS = ['accent', 'bg', 'card', 'text'];
    function skinSay(msg) {
        if (window.navToast) window.navToast(msg);
        else if (window.console) console.warn('[nav] ' + msg);
    }
    function skinColor(v) {
        if (typeof v !== 'string') return null;
        var s = v.trim();
        if (/^#[0-9a-f]{3}$/i.test(s)) s = '#' + s[1] + s[1] + s[2] + s[2] + s[3] + s[3];
        return /^#[0-9a-f]{6}$/i.test(s) ? s.toLowerCase() : null;
    }
    function skinRadius(v, fallback) {
        if (v == null || v === '') return fallback;
        var n = Number(v);
        if (!isFinite(n)) return fallback;
        return Math.min(30, Math.max(0, Math.round(n)));
    }
    function sanitizeSkinCss(raw) {
        var css = String(raw || '');
        // 仅做分享导入时的基础止血:去掉 @import / url() / expression(),不假装完整 CSS 消毒器
        css = css.replace(/@import\b[\s\S]*?(?:;|$)/gi, '');
        css = css.replace(/url\s*\(\s*(?:"[^"]*"|'[^']*'|[^)]*)\s*\)/gi, 'none');
        css = css.replace(/expression\s*\([^)]*\)/gi, '');
        return css;
    }
    function customSkinData() {
        var d = null;
        try { d = JSON.parse(window.navStorageGet(CUSTOM_SKIN_KEY) || 'null'); } catch (e) { d = null; }
        return (d && typeof d === 'object' && !Array.isArray(d)) ? d : {};
    }
    function customSkinPayload() {
        var d = customSkinData(), out = {format: 'pinsflora-skin', version: 1};
        CUSTOM_SKIN_COLORS.forEach(function(k) {
            out[k] = skinColor(d[k]) || CUSTOM_SKIN_DEFAULTS[k];
        });
        out.radius = skinRadius(d.radius, CUSTOM_SKIN_DEFAULTS.radius);
        out.css = String(d.css || '');
        return out;
    }
    function parseCustomSkin(raw) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {error: T('tip.could-not-parse-skin-j', null, '皮肤 JSON 解析失败')};
        if (raw.format != null && raw.format !== 'pinsflora-skin') return {error: T('tip.not-a-flori-nav-skin-j', null, '不是 Flori-Nav 皮肤 JSON')};
        var hasAny = false, out = {}, i, k, c, n;
        for (i = 0; i < CUSTOM_SKIN_COLORS.length; i++) {
            k = CUSTOM_SKIN_COLORS[i];
            if (raw[k] !== undefined) hasAny = true;
            if (raw[k] == null || raw[k] === '') { out[k] = CUSTOM_SKIN_DEFAULTS[k]; continue; }
            c = skinColor(raw[k]);
            if (!c) return {error: T('tip.invalid-color-in-skin-', null, '皮肤 JSON 里的颜色格式不对')};
            out[k] = c;
        }
        if (raw.radius !== undefined) hasAny = true;
        if (raw.radius == null || raw.radius === '') {
            out.radius = CUSTOM_SKIN_DEFAULTS.radius;
        } else {
            n = Number(raw.radius);
            if (!isFinite(n)) return {error: T('tip.invalid-radius-in-skin', null, '皮肤 JSON 里的圆角格式不对')};
            out.radius = skinRadius(n, CUSTOM_SKIN_DEFAULTS.radius);
        }
        if (raw.css !== undefined) hasAny = true;
        var css = raw.css == null ? '' : raw.css;
        if (typeof css !== 'string') return {error: T('tip.could-not-parse-skin-j', null, '皮肤 JSON 解析失败')};
        if (css.length > 20000) return {error: T('tip.skin-css-is-too-long-2', null, '皮肤 CSS 太长(上限 20000 字符)')};
        out.css = sanitizeSkinCss(css);
        if (!hasAny) return {error: T('tip.skin-json-has-no-impor', null, '皮肤 JSON 里没有可导入的字段')};
        return {data: out, stripped: out.css !== css};
    }
    function customSkinFillForm(d) {
        $('#navCustomSkinBox [data-skin-field]').each(function() {
            var k = this.getAttribute('data-skin-field');
            var v = d[k];
            if (v == null || v === '') v = (k === 'css') ? '' : CUSTOM_SKIN_DEFAULTS[k];
            this.value = String(v == null ? '' : v);
        });
    }
    function navApplyCustomSkin(d) {
        d = d || customSkinData();
        var r = document.documentElement.style;
        r.setProperty('--nav-custom-accent', skinColor(d.accent) || CUSTOM_SKIN_DEFAULTS.accent);
        r.setProperty('--nav-custom-page', skinColor(d.bg) || CUSTOM_SKIN_DEFAULTS.bg);
        r.setProperty('--nav-custom-card', skinColor(d.card) || CUSTOM_SKIN_DEFAULTS.card);
        r.setProperty('--nav-custom-text', skinColor(d.text) || CUSTOM_SKIN_DEFAULTS.text);
        r.setProperty('--nav-custom-radius', String(skinRadius(d.radius, CUSTOM_SKIN_DEFAULTS.radius)) + 'px');
        var el = document.getElementById('navCustomSkinCss');
        var css = String(d.css || '');
        if (!css) { if (el) el.textContent = ''; return; }
        if (!el) { el = document.createElement('style'); el.id = 'navCustomSkinCss'; document.head.appendChild(el); }
        el.textContent = css;
    }
    function applyCustomSkinText(text) {
        var raw;
        try { raw = JSON.parse(String(text || '').trim()); } catch (e) { skinSay(T('tip.could-not-parse-skin-j', null, '皮肤 JSON 解析失败')); return false; }
        var parsed = parseCustomSkin(raw);
        if (parsed.error) { skinSay(parsed.error); return false; }
        try {
            try { localStorage.setItem(CUSTOM_SKIN_KEY, JSON.stringify(parsed.data)); } catch (e) {}
            try { localStorage.setItem('navTheme', 'custom'); } catch (e) {}
            navSyncPref();
        } catch (e) { skinSay(T('tip.save-failed-check-brow', null, '保存失败,请检查浏览器存储')); return false; }
        navApplyTheme('custom');
        skinSay(parsed.stripped ? T('tip.skin-imported-import-u', null, '已导入皮肤(已去掉 @import / url())') : T('tip.skin-imported', null, '已导入皮肤'));
        return true;
    }
    function skinCopyText(text) {
        function legacyCopy() {
            var ta = document.createElement('textarea');
            ta.value = text;
            ta.setAttribute('readonly', '');
            ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
            document.body.appendChild(ta);
            var ok = false;
            try { ta.select(); ok = document.execCommand('copy'); } catch (e) { ok = false; }
            document.body.removeChild(ta);
            return ok;
        }
        if (navigator.clipboard && navigator.clipboard.writeText) {
            return navigator.clipboard.writeText(text).then(function() { return true; }).catch(legacyCopy);
        }
        return Promise.resolve(legacyCopy());
    }
    function showSkinPaste(text) {
        $('#navCustomSkinPasteBox').removeClass('d-none');
        var $ta = $('#navCustomSkinJsonInput').val(String(text || ''));
        if ($ta.length) {
            $ta.trigger('focus');
            try { $ta[0].select(); } catch (e) {}
        }
    }
    function hideSkinPaste() {
        $('#navCustomSkinPasteBox').addClass('d-none');
        $('#navCustomSkinJsonInput').val('');
    }
    // 极光皮肤只做深色：明暗三档按钮置灰 + 显示提示，切到别的皮肤恢复
    function navApplyAuroraLock(t) {
        const locked = (t || 'default') === 'aurora';
        $('#navColorModeGroup [data-nav-color-mode]').each(function() {
            if (!this.dataset.navModeTitle) this.dataset.navModeTitle = this.title || '';
            $(this).prop('disabled', locked)
                   .attr('aria-disabled', locked ? 'true' : 'false')
                   .attr('title', locked ? T('tip.aurora-is-dark-only-li', null, '极光皮肤仅提供深色，暂不支持切换明暗') : this.dataset.navModeTitle);
        });
        $('#navColorModeGroup').toggleClass('nav-mode-locked', locked);
        $('#navColorModeHint').toggleClass('d-none', !locked);
        if (typeof window.navPaintColorMode === 'function') window.navPaintColorMode();
    }
    function navApplyTheme(t) {
        navFreezeThemeTransitions();
        if (t && t !== 'default') document.body.dataset.navTheme = t;
        else delete document.body.dataset.navTheme;
        // 极光是暗色系:在 body 上声明 data-bs-theme 让 Bootstrap 变量整体转暗;其余皮肤跟随站点明暗
        if (t === 'aurora') document.body.dataset.bsTheme = 'dark';
        else delete document.body.dataset.bsTheme;
        // 根节点 data-bs-theme 也由当前皮肤/明暗统一接管,切离极光时才能把 head 预置的 dark 复位
        if (typeof window.navSyncRootTheme === 'function') window.navSyncRootTheme();
        // 背景画布:自定义上传 > 背景图源(随机/必应) > 主题默认;全部 !important 内联压过主题声明
        let custom = null, bgSource = null;
        let lastWall = '';
        try {
            custom = customBgNow();
            bgSource = JSON.parse(window.navStorageGet('navBgSource') || 'null');
            lastWall = window.navStorageGet('navBgLast') || '';
        } catch (e) {}
        // 自定义背景存在 IndexedDB 里,首次应用时可能还没回填完;此时保留壁纸态和预铺底色,别把标记清掉。
        const pendingCustom = !custom && lastWall === 'custom' && !!window.navStore;
        const bootRandom = window.__navBootWallSrc;
        const randomUrl = (bootRandom && /^https:\/\/picsum\.photos\//.test(bootRandom))
            ? bootRandom : 'https://picsum.photos/seed/' + Date.now() + '/1920/1080';
        const bgExtract = custom ? 'custom'
            : (bgSource && bgSource.type === 'random') ? randomUrl
            : (bgSource && bgSource.type === 'bing' && bgSource.url)
                ? THEME_URLS.bingRaw + '?v=' + navBgFingerprint(bgSource.url) : '';
        const bgUrl = custom ? 'url("' + custom + '")'
            : (bgSource && bgSource.type === 'random') ? 'url("' + bgExtract + '")'
            : (bgSource && bgSource.type === 'bing' && bgSource.url) ? 'url("' + bgSource.url + '")' : '';
        window.__navBootWallSrc = null;
        ['background-image', 'background-size', 'background-position', 'background-attachment'].forEach(function(prop) {
            document.body.style.removeProperty(prop);
        });
        if (bgUrl) {
            document.body.style.setProperty('background-image', bgUrl, 'important');
            document.body.style.setProperty('background-size', 'cover', 'important');
            document.body.style.setProperty('background-position', 'center', 'important');
            document.body.style.setProperty('background-attachment', 'fixed', 'important');
            document.body.dataset.navWall = '1';   // 壁纸激活:CSS 据此给目录/时钟加可读性处理
            document.documentElement.style.removeProperty('background-color');
            try { localStorage.setItem('navBgLast', bgExtract); } catch (e) {}
        } else if (pendingCustom) {
            // 先保留首屏预铺的底色/壁纸态,等 IDB 回填后本函数会再次执行并铺上图片
            document.body.dataset.navWall = '1';
            try {
                const pal = JSON.parse(window.navStorageGet(WALL_PALETTE_KEY) || 'null');
                const c = pal && pal.colors && pal.colors[0];
                if (c && /^#[0-9a-fA-F]{3,8}$/.test(c)) document.body.style.backgroundColor = c;
            } catch (e) {}
        } else {
            delete document.body.dataset.navWall;
            document.body.style.removeProperty('background-color');
            document.documentElement.style.removeProperty('background-color');
            try { localStorage.removeItem('navBgLast'); } catch (e) {}
        }
        const $wallLayer = $('#navWallLayer').css('background-image', bgUrl || 'none');
        if (bgUrl) {
            $wallLayer.toggle(true);
            if (!document.body.classList.contains('nav-wall-loaded')) {
                void $wallLayer[0].offsetWidth;   // 先让 opacity:0 的层参与一次布局,自定义背景回填后才能淡入
                document.body.classList.add('nav-wall-loaded');
            }
        } else {
            document.body.classList.remove('nav-wall-loaded');
            $wallLayer.toggle(false);
        }
        if (!pendingCustom) document.documentElement.style.removeProperty('color-scheme');
        navApplyWallTweaks();   // 遮罩浓度/模糊度/预览同步(蒸馏 Edge 壁纸设置)
        $('#navThemeGroup .btn').each(function() {
            const on = String($(this).data('nav-theme')) === (t || 'default');
            $(this).toggleClass('btn-secondary', on).toggleClass('btn-outline-secondary', !on);
        });
        // 快捷设置「外观」里的皮肤按钮与设置面板同步(2026-11-19:皮肤入口并入齿轮)
        $('#navThemeMenu [data-nav-theme]').each(function() {
            const on = String(this.dataset.navTheme) === (t || 'default');
            $(this).toggleClass('btn-secondary', on).toggleClass('btn-outline-secondary', !on)
                   .attr('aria-pressed', on ? 'true' : 'false');
        });
        // 自定义皮肤:选中才点亮面板并应用颜色/CSS;换到别的皮肤就把注入的 CSS 清空
        const isCustom = (t || 'default') === 'custom';
        $('#navCustomSkinBox').toggleClass('d-none', !isCustom);
        if (isCustom) { const d = customSkinData(); customSkinFillForm(d); navApplyCustomSkin(d); }
        else { const sEl = document.getElementById('navCustomSkinCss'); if (sEl) sEl.textContent = ''; }
        navApplyWallLocks();   // 壁纸模式:明暗/皮肤/特效置灰并禁用
        navApplyAuroraLock(t);   // 极光只提供深色:明暗三档置灰并提示
        navExtractAndStore(false);   // 壁纸变了就重取色(同壁纸命中缓存不重复算)
    }
    // 2026-11-18 主题收敛 11→7:退役主题一次性迁移(本机存过退役名的,加载时改名)
    // 2026-11-25:日落/简白下线(candy/glass 原先并到日落),老档统一迁到极光/默认
    const THEME_RETIRED = { ocean: 'aurora', candy: 'aurora', glass: 'aurora', editorial: 'paper', sunset: 'default', plain: 'default' };
    const storedTheme = window.navStorageGet('navTheme');
    if (storedTheme && THEME_RETIRED[storedTheme]) {
        try { localStorage.setItem('navTheme', THEME_RETIRED[storedTheme]); } catch (e) {}
        navSyncPref();
    }
    navApplyTheme(window.navStorageGet('navTheme') || 'default');
    // IDB 里的自定义背景异步回填:旧 localStorage 镜像没有时,拿到后再应用一次,避免刷新后首屏缺背景。
    if (window.navStore) {
        window.navStore.get('navCustomBg', null).then(function (v) {
            if (v && !memCustomBg) { memCustomBg = v; navApplyTheme(window.navStorageGet('navTheme') || 'default'); }
        });
    }
    $('#navThemeGroup').on('click', '.btn', function() {
        const t = String($(this).data('nav-theme'));
        try { localStorage.setItem('navTheme', t); } catch (e) {}
        navSyncPref();
        navApplyTheme(t);
    });
    // 快捷设置「外观」里的皮肤按钮:与设置面板共用 navApplyTheme(按钮不是 .dropdown-item,点了菜单不收起)
    $('#navThemeMenu').on('click', '[data-nav-theme]', function() {
        const t = String(this.dataset.navTheme);
        if (!t || t === 'undefined') return;
        try { localStorage.setItem('navTheme', t); } catch (e) {}
        navSyncPref();
        navApplyTheme(t);
    });
    // 自定义皮肤表单:改一下存一下,当场预览(颜色/圆角/CSS 三处同一个口)
    $('#navCustomSkinBox').on('input change', '[data-skin-field]', function() {
        var k = this.getAttribute('data-skin-field');
        var d = customSkinData();
        d[k] = this.value;
        try { localStorage.setItem(CUSTOM_SKIN_KEY, JSON.stringify(d)); } catch (e) {}
        navSyncPref();
        if ((window.navStorageGet('navTheme') || 'default') === 'custom') {
            navApplyCustomSkin(d);
            // 自定义皮肤按页面底亮度推导明暗：改底色时同步根主题与明暗双档主题色
            if (k === 'bg') {
                if (typeof window.navSyncRootTheme === 'function') window.navSyncRootTheme();
                if (typeof applyNavAccent === 'function') applyNavAccent(window.navStorageGet('navAccent') || '');
                if (typeof window.navPaintColorMode === 'function') window.navPaintColorMode();
            }
        }
    });
    // 自定义皮肤 JSON 复制 / 粘贴导入(2026-12-18):单段 JSON 即可在浏览器/朋友间搬运
    $('#navCustomSkinCopy').on('click', function() {
        var text = JSON.stringify(customSkinPayload());
        skinCopyText(text).then(function(ok) {
            if (ok) { skinSay(T('tip.skin-json-copied', null, '已复制皮肤 JSON')); return; }
            skinSay(T('tip.copy-failed-copy-manua', null, '复制失败,请手动复制'));
            showSkinPaste(text);
        });
    });
    $('#navCustomSkinPaste').on('click', function() {
        function manual() {
            skinSay(T('tip.clipboard-access-denie', null, '浏览器不让读剪贴板，请手动粘贴到下方'));
            showSkinPaste('');
        }
        if (navigator.clipboard && navigator.clipboard.readText) {
            navigator.clipboard.readText().then(function(text) {
                var s = String(text || '').trim();
                if (!s) { skinSay(T('tip.paste-skin-json-first', null, '请先粘贴皮肤 JSON')); showSkinPaste(''); return; }
                if (applyCustomSkinText(s)) hideSkinPaste();
                else showSkinPaste(s);
            }).catch(manual);
        } else {
            manual();
        }
    });
    $('#navCustomSkinImportBtn').on('click', function() {
        var text = String($('#navCustomSkinJsonInput').val() || '').trim();
        if (!text) { skinSay(T('tip.paste-skin-json-first', null, '请先粘贴皮肤 JSON')); return; }
        if (applyCustomSkinText(text)) hideSkinPaste();
    });
    $('#navCustomSkinPasteCancel').on('click', hideSkinPaste);
    // 一句话生成东方皮肤(2026-12-31):POST api/nav/ai/skin/ → 后端强制 WCAG AA 校正 → 走同一套本地导入链路
    function skinCsrf() {
        var m = document.cookie.split('; ').find(function (r) { return r.indexOf('csrftoken=') === 0; });
        return m ? m.split('=')[1] : '';
    }
    $('#navCustomSkinAi').on('click', function() {
        var $btn = $(this);
        var prompt = String($('#navCustomSkinAiPrompt').val() || '').trim();
        var $status = $('#navCustomSkinAiStatus');
        if (!prompt) { skinSay(T('theme.ai-skin-prompt-empty', null, '先写一句皮肤描述，例如：烟雨青瓷')); return; }
        var urls = {};
        try { urls = JSON.parse($('#navThemeUrls').text() || '{}'); } catch (e) {}
        if (!urls.skin) { skinSay(T('theme.ai-skin-no-endpoint', null, '皮肤生成接口地址缺失')); return; }
        if ($btn.prop('disabled')) return;
        $btn.prop('disabled', true);
        $status.removeClass('text-danger').text(T('theme.ai-skin-generating', { prompt: prompt }, '正在生成：{prompt}…'));
        fetch(urls.skin, {
            method: 'POST', credentials: 'same-origin',
            headers: {'Content-Type': 'application/json', 'X-CSRFToken': skinCsrf()},
            body: JSON.stringify({prompt: prompt})
        }).then(function(r) {
            return r.json().then(function(d) { return {ok: r.ok, data: d}; },
                function() { return {ok: false, data: {message: T('rag.http_error', { status: r.status }, '服务器返回异常（HTTP {status}）')}}; });
        }).then(function(res) {
            $btn.prop('disabled', false);
            var d = res.data || {};
            if (!res.ok || d.status !== 'ok' || !d.skin) {
                $status.addClass('text-danger').text(d.message || T('theme.ai-skin-failed-later', null, '生成失败，稍后再试'));
                return;
            }
            if (!applyCustomSkinText(JSON.stringify(d.skin))) {
                $status.addClass('text-danger').text(T('theme.skin-import-failed', null, '皮肤导入失败'));
                return;
            }
            var m = d.metrics || {};
            var txt = T('theme.skin-applied', { name: d.skin.name || prompt }, '已应用「{name}」');
            if (m.text_bg != null) txt += T('theme.skin-contrast', { t: m.text_bg, a: m.accent_bg }, ' · 正文/页面 {t}:1，主色/页面 {a}:1');
            if (d.adjusted) txt += T('theme.skin-wcag-aa', null, '（已自动校正到 WCAG AA）');
            $status.removeClass('text-danger').text(txt);
        }).catch(function(err) {
            $btn.prop('disabled', false);
            $status.addClass('text-danger').text(T('theme.ai-skin-gen-error', { msg: (err && err.message) || T('rag.network_error', null, '网络异常') }, '生成失败：{msg}'));
        });
    });

    // 背景特效开关(2026-11-10):一层 .nav-fx 的显隐,跟主题解耦,换肤不影响开关
    function navApplyFx(on) {
        document.body.classList.toggle('nav-fx-off', !on);
        try { localStorage.setItem('navFx', on ? '1' : '0'); } catch (e) {}
        navSyncPref();
        $('#setNavFx').prop('checked', on);
        $('#navFxToggle').find('i').toggleClass('d-none', !on);
        $('#navFxToggle').attr('aria-pressed', on ? 'true' : 'false');
    }
    navApplyFx(window.navStorageGet('navFx') !== '0');
    $('#setNavFx').on('change', function() { navApplyFx(this.checked); });
    $('#navFxToggle').on('click', function() {
        navApplyFx(document.body.classList.contains('nav-fx-off'));
    });
    // 背景强度(2026-11-20 P2):背景特效层只有开/关,想要"淡一点"只能整层关掉。
    // 这里给 .nav-fx 加 opacity(0~100%),只影响下层光斑/纹理,文字与卡片不受影响。
    function navApplyFxStrength(pct) {
        var v = Math.min(100, Math.max(0, parseInt(pct, 10)));
        if (isNaN(v)) v = 100;
        document.documentElement.style.setProperty('--nav-fx-strength', String(v / 100));
        try { localStorage.setItem('navFxStrength', String(v)); } catch (e) {}
        navSyncPref();
        $('#navFxStrengthR').val(v);
        $('#navFxStrengthV').text(v + '%');
    }
    navApplyFxStrength(window.navStorageGet('navFxStrength') || '100');
    $('#navFxStrengthR').on('input', function() { navApplyFxStrength(this.value); });
    // 点击波纹(2026-11-20 P2):纯外观层,默认关;开了以后每次点击在落点画一圈扩散。
    // 只画不拦事件(pointer-events:none),系统"减少动态"时自动跳过。
    var rippleBound = false;
    function navSpawnRipple(x, y) {
        if (document.body.classList.contains('nav-ripple-off')) return;
        if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
        var el = document.createElement('span');
        el.className = 'nav-ripple';
        el.style.left = x + 'px';
        el.style.top = y + 'px';
        document.body.appendChild(el);
        setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 620);
    }
    function navApplyRipple(on) {
        document.body.classList.toggle('nav-ripple-on', !!on);
        try { localStorage.setItem('navRipple', on ? '1' : '0'); } catch (e) {}
        navSyncPref();
        $('#setNavRipple').prop('checked', !!on);
        if (on && !rippleBound) {
            rippleBound = true;
            document.addEventListener('click', function (ev) {
                if (!document.body.classList.contains('nav-ripple-on')) return;
                navSpawnRipple(ev.clientX, ev.clientY);
            }, true);
        }
    }
    navApplyRipple(window.navStorageGet('navRipple') === '1');
    $('#setNavRipple').on('change', function() { navApplyRipple(this.checked); });
    // 供命令面板 / 其它模块调用(不直接把内部函数挂得到处都是)。
    // D4:wall 子组只提供只读状态 API ——「不可用背景/特效折叠」需要知道壁纸是否激活、
    // 明暗/皮肤/特效是否被锁住;折叠动作本身不改弹层几何,由样式流按状态类收口。
    window.navAppearance = {
        fx: function (on) { navApplyFx(!!on); },
        toggleFx: function () { navApplyFx(document.body.classList.contains('nav-fx-off')); },
        strength: function (v) { navApplyFxStrength(v); },
        ripple: function (on) { navApplyRipple(!!on); },
        toggleRipple: function () { navApplyRipple(!document.body.classList.contains('nav-ripple-on')); },
        wall: {
            active: function () { return !!(document.body && document.body.dataset.navWall === '1'); },
            locked: function () { return !!(document.body && document.body.dataset.navWall === '1'); }
        }
    };
    // D4:壁纸收口入口(清除 + 状态查询),与 #navBgClear 同一套逻辑,不绕开锁态恢复流程。
    window.navWallpaper = {
        clear: navClearWallpaper,
        isActive: function () { return !!(document.body && document.body.dataset.navWall === '1'); },
        isLocked: function () { return !!(document.body && document.body.dataset.navWall === '1'); }
    };
    $('#navBgUpload').on('change', function() {
        const file = this.files && this.files[0];
        if (!file) return;
        if (file.size > 3 * 1024 * 1024) { wallSay(T('theme.img-too-big-3mb', null, '图片请小于 3MB(只存本机浏览器)')); this.value = ''; return; }
        const reader = new FileReader();
        reader.onload = () => {
            memCustomBg = reader.result;
            navApplyTheme(window.navStorageGet('navTheme') || 'default');
            function persistLocalBg() {
                try { localStorage.setItem('navCustomBg', reader.result); }
                catch (e) { wallSay(T('theme.img-storage-full', null, '图片太大,本机存不下,请换小图')); }
            }
            if (window.navStore) {
                window.navStore.set('navCustomBg', reader.result).then(function (ok) {
                    if (!ok) persistLocalBg();
                }).catch(function () { persistLocalBg(); });
            } else {
                persistLocalBg();
            }
            showToast(T('theme.bg-applied', null, '背景已应用'));
        };
        reader.readAsDataURL(file);
        this.value = '';
    });
    // D4：清除所有壁纸来源（自定义/随机/必应），并重跑 navApplyWallLocks 恢复按钮禁用态；对外 window.navClearWallpaper。
    function navClearWallpaper() {
        clearCustomBg();
        try { localStorage.removeItem('navBgSource'); } catch (e) {}
        navSyncPref();
        navApplyTheme(window.navStorageGet('navTheme') || 'default');
        $('#navBgSourceHint').text(T('theme.default-bg-restored', null, '已恢复主题默认背景'));
        showToast(T('theme.default-bg-restored', null, '已恢复主题默认背景'));
    }
    $('#navBgClear').on('click', navClearWallpaper);
    window.navClearWallpaper = navClearWallpaper;

    // ===== 背景图源:随机图片 / 必应今日 / 无背景 =====
    function navApplyBgSource(type, url, copyright) {
        try { localStorage.setItem('navBgSource', JSON.stringify({type: type, url: url || '', copyright: copyright || ''})); } catch (e) {}
        navSyncPref();
        navApplyTheme(window.navStorageGet('navTheme') || 'default');
        const hint = $('#navBgSourceHint');
        if (type === 'bing') hint.text(T('theme.bing-applied', { copyright: copyright ? ' · ' + copyright : '' }, '已应用必应今日壁纸{copyright}'));
        else if (type === 'random') hint.text(T('theme.random-applied', null, '已应用随机图片(每次刷新换一张)'));
        else hint.text(T('theme.default-bg-restored', null, '已恢复主题默认背景'));
    }
    $('#navBgRandom').on('click', function() { navApplyBgSource('random'); });
    $('#navBgBing').on('click', function() {
        const $btn = $(this).prop('disabled', true);
        $('#navBgSourceHint').text(T('theme.bing-loading', null, '获取必应壁纸中…'));
        const ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
        let timer = 0;
        if (ctrl) timer = setTimeout(() => { try { ctrl.abort(); } catch (e) {} }, 15000);
        fetch(THEME_URLS.bing, ctrl ? {signal: ctrl.signal} : undefined).then(r => r.json()).then(d => {
            if (timer) clearTimeout(timer);
            $btn.prop('disabled', false);
            if (d.status !== 'ok') { $('#navBgSourceHint').text((d && d.message) || T('theme.bing-failed-later', null, '获取失败,请稍后再试')); return; }
            navApplyBgSource('bing', d.url, d.copyright);
        }).catch(() => { if (timer) clearTimeout(timer); $btn.prop('disabled', false); $('#navBgSourceHint').text(T('theme.bing-failed-network', null, '获取失败,请检查网络')); });
    });
    $('#navBgNone').on('click', navClearWallpaper);

    // ===== 图标本地化(默认不本地化;点击批量下载热链图标到本机)=====
    $('#navFavLocalBtn').on('click', function() {
        const $btn = $(this).prop('disabled', true);
        $('#navFavLocalResult').text(T('theme.fav-localizing', null, '下载中…(每张 6 秒超时,请稍候)'));
        $.ajax({
            url: THEME_URLS.faviconLocalize, method: 'POST', contentType: 'application/json', timeout: 120000,
            headers: { 'X-CSRFToken': csrf() },
            // 代理与链接测活共用一份本机配置:被墙站的图标直连抓不到
            data: JSON.stringify({proxy: window.navStorageGet('navTestProxy') || ''}),
            success: function(d) {
                $btn.prop('disabled', false);
                $('#navFavLocalResult').text(T('theme.fav-localized', {
                    done: d.done,
                    failed: d.failed ? T('theme.fav-localized-failed', { n: d.failed }, ',失败 {n} 个(保持热链)') : '',
                    remaining: d.remaining ? T('theme.fav-localized-more', { n: d.remaining }, '，还有 {n} 个，可再点一次继续') : ''
                }, '✓ 已本地化 {done} 个{failed}{remaining}'));
                if (d.done) setTimeout(() => location.reload(), 1200);
            },
            error: function() { $btn.prop('disabled', false); $('#navFavLocalResult').text(T('card.request-failed', null, '请求失败')); }
        });
    });
    // 时钟问候：大号时间主视觉 + 小号日期/第几天/距下班；三个子项全关时整块隐藏，避免剩空胶囊。
    function navSyncGreet() {
        const box = document.querySelector('.nav-greet');
        if (!box) return;
        const parts = ['navGreetHi', 'navClockLine', 'navClockExtra'].map(function (id) { return document.getElementById(id); });
        const any = parts.some(function (s) { return s && !s.classList.contains('d-none') && s.textContent.trim(); });
        box.classList.toggle('d-none', !any);
    }
    function navTickClock() {
        const el = document.getElementById('navClockLine');
        if (!el || el.classList.contains('d-none')) { navSyncGreet(); return; }
        const now = new Date();
        const h = now.getHours();
        // 2026-11-23 多语言：问候语随 nav_lang 走，英文模式下不再出现中文时段词
        const greetKey = h < 6 ? 'theme.greet-late' : h < 11 ? 'theme.greet-morning' : h < 14 ? 'theme.greet-noon' : h < 18 ? 'theme.greet-afternoon' : 'theme.greet-evening';
        const greetZh = h < 6 ? '夜深了' : h < 11 ? '早上好' : h < 14 ? '中午好' : h < 18 ? '下午好' : '晚上好';
        const greet = T(greetKey, null, greetZh);
        const hi = document.getElementById('navGreetHi');
        if (hi) hi.textContent = greet;
        el.textContent = String(h).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0');
        navRenderCal();
        navRenderCountdowns();
        navSyncGreet();
    }
    // 辅助信息行(本地时间,不用 toISOString——UTC 坑):
    // 11月13日 星期五 · 今年第 317 天 · 距下班 3 小时 11 分钟(仅工作日 9~18 点)
    function navRenderCal() {
        const el = document.getElementById('navCalBox');
        if (!el) return;
        const now = new Date();
        const week = '日一二三四五六'.charAt(now.getDay());
        const dayOfYear = Math.floor((now - new Date(now.getFullYear(), 0, 0)) / 86400000);
        // 2026-11-23 多语言：英文用 "Nov 23, Monday · Day 327 of 2026"，不机翻中文日期串
        const MONTHS_EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
        const DAYS_EN = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
        let line = T('theme.date-line', {
            m: now.getMonth() + 1, d: now.getDate(), week: week, day: dayOfYear, year: now.getFullYear(),
            mon: MONTHS_EN[now.getMonth()], dow: DAYS_EN[now.getDay()].slice(0, 3)
        }, '{m}月{d}日 周{week} · 今年第{day}天');
        const h = now.getHours();
        // 下班倒计时(off-work 思路):工作日 9~18 点显示距 18:00 的剩余时间
        if (h >= 9 && h < 18 && now.getDay() >= 1 && now.getDay() <= 5) {
            const mins = (18 - h) * 60 - now.getMinutes();
            line += T('theme.off-work', { h: Math.floor(mins / 60), m: mins % 60 }, ' · 距下班 {h}h {m}m');
        }
        el.textContent = line;
    }
    // 自定义倒计时(localStorage navCountdowns:[{id,title,date:'YYYY-MM-DD'}])
    const navCdKey = 'navCountdowns';
    function navCdLoad() { try { return JSON.parse(window.navStorageGet(navCdKey)) || []; } catch (e) { return []; } }
    function navCdSave(list) {
        try { localStorage.setItem(navCdKey, JSON.stringify(list)); return true; }
        catch (e) {
            if (typeof showToast === 'function') showToast(T('theme.save-failed-storage-full', null, '保存失败：本机存储空间不足或不可用'));
            else if (window.navToast) window.navToast(T('theme.save-failed-storage-full', null, '保存失败：本机存储空间不足或不可用'));
            return false;
        }
    }
    function navRenderCountdowns() {
        const box = document.getElementById('navCdBox');
        if (!box) return;
        const list = navCdLoad().filter(c => c && c.date);
        if (!list.length) { box.textContent = ''; box.classList.add('d-none'); return; }
        const today = new Date(); today.setHours(0, 0, 0, 0);
        box.classList.remove('d-none');
        box.innerHTML = '';
        list.forEach(function(c) {
            const t = new Date(c.date + 'T00:00:00');
            if (isNaN(t.getTime())) return;
            const diff = Math.round((t - today) / 86400000);
            const label = diff > 0 ? T('theme.cd-until', { title: c.title, n: diff }, '距{title} {n} 天')
                : diff === 0 ? T('theme.cd-today', { title: c.title }, '{title} 就是今天')
                    : T('theme.cd-due', { title: c.title, n: -diff }, '{title} 已到期 {n} 天');
            $('<span class="nav-cd-item">').text(label).appendTo(box);
        });
    }
    // 倒计时管理(设置 → 显示 tab,挂时钟开关)
    function navRenderCdManager() {
        const $l = $('#navCdList').empty();
        const list = navCdLoad();
        if (!list.length) { $l.append('<span class="text-muted">' + T('tip.no-countdowns-yet', null, '还没有倒计时') + '</span>'); return; }
        list.forEach(function(c) {
            const $row = $('<div class="d-flex justify-content-between align-items-center gap-2 mb-1">');
            $('<span class="text-truncate">').text(c.title + ' · ' + c.date).appendTo($row);
            $('<button type="button" class="btn btn-sm btn-outline-danger py-0 px-1" title="' + T('card.delete', null, '删除') + '"><i class="fas fa-times"></i>')
                .on('click', function() { if (!navCdSave(navCdLoad().filter(x => x.id !== c.id))) return; navRenderCdManager(); navRenderCountdowns(); })
                .appendTo($row);
            $row.appendTo($l);
        });
    }
    $('#navCdAdd').on('click', function() {
        const title = $('#navCdTitle').val().trim();
        const date = $('#navCdDate').val();
        if (!title || !date) { showToast(T('theme.cd-name-date-required', null, '名称和目标日期都要填')); return; }
        const list = navCdLoad();
        if (list.length >= 8) { showToast(T('theme.cd-max-8', null, '最多 8 个倒计时')); return; }
        if (list.some(c => c.date === date)) { showToast(T('theme.cd-duplicate-date', null, '该日期已有倒计时')); return; }
        list.push({id: Date.now(), title: title.slice(0, 20), date: date});
        if (!navCdSave(list)) return;
        $('#navCdTitle').val('');
        navRenderCdManager();
        navRenderCountdowns();
    });
    navRenderCdManager();
    navRenderCountdowns();
    const showClockOn = window.navStorageGet('navShowClock') !== '0';
    $('#setShowClock').prop('checked', showClockOn);
    $('#navClockLine').toggleClass('d-none', !showClockOn);
    $('#navClockExtra').toggleClass('d-none', !showClockOn);
    $('#navGreetHi').toggleClass('d-none', !showClockOn);
    $('#setShowClock').on('change', function() {
        $('#navClockLine').toggleClass('d-none', !this.checked);
        $('#navClockExtra').toggleClass('d-none', !this.checked);
        $('#navGreetHi').toggleClass('d-none', !this.checked);
        try { localStorage.setItem('navShowClock', this.checked ? '1' : '0'); } catch (e) {}
        navSyncPref();
        navSyncGreet();
        navTickClock();
    });
    navTickClock();
    // 紧凑头部：把时钟问候与日期/倒计时压成一行，给首屏卡片让空间（只记在本机）
    const compactHeaderOn = window.navStorageGet('navCompactHeader') === '1';
    $('#setCompactHeader').prop('checked', compactHeaderOn);
    document.body.classList.toggle('nav-compact-head', compactHeaderOn);
    $('#setCompactHeader').on('change', function() {
        document.body.classList.toggle('nav-compact-head', this.checked);
        try { localStorage.setItem('navCompactHeader', this.checked ? '1' : '0'); } catch (e) {}
        navSyncPref();
    });
    const clockTimer = setInterval(navTickClock, 30000);
    window.addEventListener('pagehide', function (ev) { if (!ev.persisted) clearInterval(clockTimer); });

    // 多标签同步(2026-12-27):别的标签换了主题/主题色/紧凑头部,这边跟着刷新显示
    window.addEventListener('storage', function (e) {
        if (e.key === 'navTheme') navApplyTheme(e.newValue || 'default');
        else if (e.key === 'navAccent') applyNavAccent(e.newValue || '');
        else if (e.key === 'navCompactHeader') {
            const on = e.newValue === '1';
            $('#setCompactHeader').prop('checked', on);
            document.body.classList.toggle('nav-compact-head', on);
        }
    });

    // 对外暴露(主脚本调用点:时钟开关 apply/UI 模式/壁纸滑杆/取色按钮——见文件头)
    window.navApplyTheme = navApplyTheme;
    window.navApplyBgSource = navApplyBgSource;
    window.navExtractAndStore = navExtractAndStore;
    window.navExtractPalette = navExtractPalette;
    window.navApplyWallTweaks = navApplyWallTweaks;
    window.navTickClock = navTickClock;
    window.navRenderCal = navRenderCal;
    window.navRenderCountdowns = navRenderCountdowns;
    window.navRenderCdManager = navRenderCdManager;
});
