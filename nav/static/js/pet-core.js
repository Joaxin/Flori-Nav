/* 桌宠（小鲸鱼）核心：动画池/互动/右键菜单/设置弹窗/养成/状态联动（core）。
   拆分：pet-core.js（本文件）/ pet-wxchip.js（天气数据底座 + 搜索框天气胶囊，随链加载）/ pet-weather.js（天气气泡/卡片/预警/命令，按需加载）/ pet-ai.js（AI 聊天/碎碎念/吃白饭，按需加载）；
   入口 pet.js 只负责 jQuery ready 后调用 window.NavPetBoot($)。 */
window.NavPetBoot = function ($) {
    'use strict';
    // 宿主共享工具(见文件头边界约定);navTouchRecent/renderNavStars 保留 undefined 可能,typeof 守卫照常生效
    const csrf = window.navCsrf, showToast = window.navToast;
    const navLsGet = window.navLsGet, navLsSet = window.navLsSet;
    const navCardInfo = window.navCardInfo, navTouchRecent = window.navTouchRecent;
    const renderNavStars = window.renderNavStars, petNotify = window.petNotify;
    const PET_AI_URLS = (() => { try { return JSON.parse(document.getElementById('navPetAiUrls').textContent) || {}; } catch (e) { return {}; } })();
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
    // ===== 实验功能:桌宠物(小鲸鱼)——全部代码仅在 nav 模块内,只随导航页加载 =====
    // 台词只聊导航功能本身(不碰具体业务内容)
    const PET_QUOTES = ['找不到网站?上面大框直接搜', 'Ctrl+K 一秒聚焦搜索框',
        '点卡片角上的 ☆ 就能星标', '双击我看看家底', '拖我挪窝,甩一下也行',
        '🎨 菜单里能换主题皮肤', '链接测活帮你扫死链', '搜索引擎随时可以换',
        '今天收藏新网站了吗?', '设置里能换必应今日壁纸'];
    // ===== 形态进化(2026-10-25 brainstorm 落地):Lv 越高形态越高,体型默认值/说话风格/闲置动作池跟着变 =====
    // 说话台词分档:幼鲸软萌 → 少年鲸精神 → 壮年鲸老练 → 传奇鲸淡定沧桑
    const PET_QUOTES_TEEN = ['这导航被我整理得明明白白', '新的死链?交给我', '分类又变好看了呢', '测活这种小事包在我身上', '今天也一路成长中', '有话快说,我忙着变强'];
    const PET_QUOTES_MATURE = ['导航如水,收放自如', '死链清完,神清气爽', '整理收藏,即是整理心情', '别急,一个一个来', '稳住,我们能赢', '这批站质量不错'];
    const PET_QUOTES_LEGEND = ['海阔凭鲸跃', '万站过尽,云淡风轻', '你只管收藏,烂链有我', '稳了', '百年导航,此刻最静', '传奇也要偶尔摸鱼'];
    const PET_TIERS = [
        {minLv: 1,  name: '幼鲸',   size: 128, pools: ['idle', 'play'],
         quotes: null},   // null = 沿用 PET_QUOTES(软萌原版)
        {minLv: 3,  name: '少年鲸', size: 148, pools: ['idle', 'play', 'eat'],      quotes: PET_QUOTES_TEEN},
        {minLv: 5,  name: '壮年鲸', size: 168, pools: ['idle', 'play', 'eat', 'show'], quotes: PET_QUOTES_MATURE},
        {minLv: 10, name: '传奇鲸', size: 188, pools: ['idle', 'play', 'eat', 'show', 'festival'], quotes: PET_QUOTES_LEGEND}
    ];
    function petTierIdx() {
        const lv = petLevelOf(petSignData().score);
        let idx = 0;
        PET_TIERS.forEach(function(t, i) { if (lv >= t.minLv) idx = i; });
        return idx;
    }
    function petTier() { return PET_TIERS[petTierIdx()]; }
    // ===== 高分辨率/宽屏自适应：按屏幕物理像素宽度开根号缩放字号，允许设置手动覆盖 =====
    function petAutoUiScale() {
        const cssW = window.innerWidth || 1920;
        const w = (((window.screen && screen.width) || cssW)
            * (window.devicePixelRatio || 1));
        const byScreen = Math.sqrt(w / 1920);
        // 宽屏逻辑宽度也参与：1800px 约 1.13，2560px 约 1.37；避免只看物理像素时
        // 2K/4K 缩放比例不高导致桌宠、聊天窗和设置弹窗仍然偏小。
        const byWidth = 1 + Math.max(0, cssW - 1400) / 1400 * 0.45;
        return Math.max(1, Math.min(1.6, Math.max(byScreen, byWidth)));
    }
    function petUiScale() {
        const raw = window.navStorageGet('navPetUiScale') || 'auto';
        if (raw === 'auto') return petAutoUiScale();
        const n = parseFloat(raw);
        return isFinite(n) ? Math.max(0.8, Math.min(2, n)) : 1;
    }
    function petApplyUiScale() {
        const s = petUiScale();
        document.documentElement.style.setProperty('--pet-ui-scale', s.toFixed(3));
        return s;
    }
    function petIdleUnlocked() {   // 当前形态解锁的闲置池(用户勾选会先按解锁过滤)
        return PET_TIERS.slice(0, petTierIdx() + 1).reduce(function(acc, t) { return acc.concat(t.pools); }, []);
    }

    // 动画池(素材来自 dsh-pet,MIT,素材禁商用;全量 106 个 webm 已搬入 nav/static/pet/)
    // 拖拽/走路/失败是功能池(由交互自动触发),其余池在动作点播弹窗与"随机来一个"里轮换
    const PET_POOL = {
        idle: ['待机呼吸休闲', '碎碎念-发呆碎碎念', '碎碎念-对屏碎碎念', '碎碎念-擦桌碎碎念', '深度思考碎碎念', '东张西望', '哈欠连天', '超大伸懒腰', '原地敲击桌面互动', '用鲸鱼尾巴拍打地面', '摇扇纳凉', '晨间刷牙', '照镜子'],
        click: ['被吓一跳', '点击回应-傲娇生气', '点击回应-开心跃动', '点击回应-害羞惊讶', '点击回应-元气挥手', '点击回应-挠痒咯咯笑', '打瞌睡被惊醒'],
        work: ['工作状态-思考冒泡', '工作状态-忙碌点按', '工作状态-清点归档', '工作状态-原地踱步张望', '工作状态-垂头叹气冒汗', '写代码', '轻快记录'],
        happy: ['工作状态-雀跃庆祝'],
        eat: ['涮火锅', '吃Token', '吃冰淇淋融化', '吃午餐', '吃大闸蟹', '吃年糕', '吃早餐', '吃晚餐', '吃汤圆', '吃白饭', '吃粽子', '吃糖葫芦', '吃腊八粥', '吃西瓜', '吃重阳糕', '吃长寿面', '吃青团', '吃饺子', '大口吃零食', '偷吃零食被抓住', '是啊，吃什么'],
        play: ['三球抛接', '下五子棋', '原地专心玩魔方', '原地跳跃抓碎头顶物品', '原地蹲下玩玩具汽车', '原地重力下蹲压缩', '变鸽子', '堆雪人', '扑克魔术', '抽陀螺', '拆礼物', '撸猫', '放风筝', '玩水枪', '玩游戏气急败坏', '荡秋千', '骑木马', '踢毽子'],
        festival: ['中秋赏月吃月饼', '写福字', '插茱萸赏菊', '收红包', '放孔明灯', '放河灯', '放烟花', '穿针乞巧', '舞狮头', '装点圣诞树', '讨糖南瓜灯'],
        show: ['优雅女仆舞', '凭空生花', '动物环绕', '可爱宅舞', '吹气球', '吹笛子', '女仆屈膝礼仪', '小幅度原地360度旋转展示', '小提琴演奏', '悠闲哼歌', '整体换装试色', '轻快摇摆舞', '萌化小幽灵', '蓝鲸现世', '蝴蝶蜜蜂环绕头顶开花', '被落叶淹没', '鲸鱼吐泡泡特效'],
        walk: ['原地左转奔跑', '原地漂浮踏步', '螃蟹走路'],
        sleep: ['原地小憩沉眠'],
        drag: ['被鼠标拖拽悬空反馈'],
        balance: ['余额-分文不剩', '余额-数金皱眉', '余额-袋空如洗', '余额-金袋叮当', '余额-钱袋如常', '余额-钱袋满溢']
    };
    // 睡觉三段(dsh-pet 0.4.7 的睡觉套:睡下 → 循环 → 起来),首尾帧互相对齐,只能按顺序接力播
    const PET_SLEEP = { start: '睡觉-开始', loop: '睡觉-循环', end: '睡觉-起来' };
    // 吃白饭玩法五段(顺序即契约,第 5 段是吃饭,前 4 段是跑过来/期待)
    const PET_BAIFAN = ['开心小跑', '侧身急躁跑', '期待开饭', '吃饭·碗饭', '吃饭团'];
    let petSeq = null;   // 顺序播放队列(吃白饭等多段演出)
    // 表情包(dsh-pet assets/memes,27 张 PNG 已搬入 nav/static/pet/memes/)
    const PET_MEMES = ['Ciallo', 'token给妈妈保管', '假如给我三天多模态', '先养着吧', '厉害了我的鲸', '压力一只大肥鱼', '可爱', '吃白饭的大肥鱼', '吃饱饱摸肚子', '哦鲸鲸', '哪来的电脑病毒', '大师这个区是什么意思', '大烧货', '大的药来了', '大的要来啦', '完蛋了把黄油删了', '就一碗', '就骚了怎么滴吧', '我不更新你们用什么', '死掉了', '深度睡眠', '电死你', '要不直接骂他', '誓死践行开源精神', '除了调情没啥用', '鱼片有资源吗', '黎曼猜想没证明喵'];
    // 动作点播弹窗的分组展示顺序(工作池合并雀跃庆祝;拖拽并入走路行)
    const PET_GROUPS = [
        ['menu.idle', '待机', PET_POOL.idle], ['petcore.group_click', '回应', PET_POOL.click],
        ['petcore.group_work', '工作', PET_POOL.work.concat(PET_POOL.happy)],
        ['menu.eat', '吃饭', PET_POOL.eat], ['menu.play', '玩耍', PET_POOL.play],
        ['menu.holiday', '节日', PET_POOL.festival], ['menu.perform', '表演', PET_POOL.show],
        ['petcore.group_sleep', '睡觉', PET_POOL.sleep], ['petcore.group_walk', '走路 / 拖拽', PET_POOL.walk.concat(PET_POOL.drag)],
        ['petcore.group_balance', '余额', PET_POOL.balance]
    ];
    // 稀有动作组(积分商店购买后出现在点播弹窗;不进随机池)
    const PET_RARE = ['蓝鲸现世', '凭空生花', '扑克魔术', '鲸鱼吐泡泡特效'];
    // "随机来一个"的抽样范围(排除拖拽/走路等功能池)
    const PET_FUN = PET_POOL.idle.concat(PET_POOL.click, PET_POOL.work, PET_POOL.happy,
        PET_POOL.eat, PET_POOL.play, PET_POOL.festival, PET_POOL.show, PET_POOL.sleep);
    // document 级拖拽监听:重挂/卸载时移除旧的一对,否则开关一次积一对(泄漏)
    let petDocMove = null, petDocUp = null, petDocTouchMove = null, petDocTouchEnd = null;
    // body.nav-pet-dragging 改引用计数:桌宠与聊天窗拖拽共用,谁松手都不能误清对方的光标态
    let petDragHolds = 0;
    function petDragHold() {
        petDragHolds += 1;
        if (petDragHolds === 1) document.body.classList.add('nav-pet-dragging');
    }
    function petDragRelease() {
        if (petDragHolds <= 0) return;
        petDragHolds -= 1;
        if (petDragHolds === 0) document.body.classList.remove('nav-pet-dragging');
    }

    // ===== 气泡优先级槽(蒸馏 dsh-pet bubble-slots)=====
    // 碎碎念 1 / 余额 2 / 工作 3 / 待办 4:高优先级气泡在有效期内不被低优先级顶掉。
    const PET_BUBBLE_PRIO = { whisper: 1, balance: 2, work: 3, todo: 4 };
    let petBubblePrio = 0, petBubbleUntil = 0;

    // ===== 加权随机动画链(蒸馏 dsh-pet next-animation)=====
    // 不连着播同一条;最近播过的按远近降权,避免「连着三次伸懒腰」。
    const petAnimHistory = [];
    function petPickAnim(pool) {
        if (!pool || !pool.length) return null;
        if (pool.length === 1) return pool[0];
        const last = petAnimHistory[petAnimHistory.length - 1];
        const recent = petAnimHistory.slice(-3);
        const candidates = pool.filter(function(n) { return n !== last; });
        const list = candidates.length ? candidates : pool.slice();
        const weights = list.map(function(n) {
            const idx = recent.lastIndexOf(n);
            if (idx < 0) return 1;
            return idx === recent.length - 1 ? 0.15 : 0.45;   // 越近权重越低
        });
        let total = 0;
        weights.forEach(function(w) { total += w; });
        let r = Math.random() * total, pick = list[list.length - 1];
        for (let i = 0; i < list.length; i++) { r -= weights[i]; if (r <= 0) { pick = list[i]; break; } }
        petAnimHistory.push(pick);
        if (petAnimHistory.length > 8) petAnimHistory.shift();
        return pick;
    }
    // 播完接 cue(上游 cues.ts 的最小可用版):这几条收尾动作接一个指定的后续动作
    const PET_CUES = {
        '哈欠连天': '待机呼吸休闲',
        '超大伸懒腰': '待机呼吸休闲',
        '晨间刷牙': '照镜子',
        '原地敲击桌面互动': '东张西望',
        '吃白饭': '用鲸鱼尾巴拍打地面',
        '深度思考碎碎念': '照镜子'
    };

    /* 桌宠默认开启；手机/平板端(≤1023.98px)无显式设置时默认关闭，可在设置里手动叫回来。
       显式存过 '0' / '1' 的一律以用户选择为准。 */
    function petWanted() {
        if (typeof window.navPetWanted === 'function') return window.navPetWanted();
        const v = window.navStorageGet('navPetOn');
        if (v === '0') return false;
        if (v === '1') return true;
        return !(window.matchMedia && window.matchMedia('(max-width: 1023.98px)').matches);
    }

    /* 开关必须和真实状态对齐：复选框初始化也要显示勾选，否则像开关坏了。 */
    function navPetSyncToggle() {
        const cb = document.getElementById('setPetOn');
        if (cb) cb.checked = petWanted();
    }

    function navPetMount() {
        const on = petWanted();
        const old = document.getElementById('navPet');
        if (!on) {
            if (window.petBaifanBusy && window.petBaifanHalt) window.petBaifanHalt();   // 收起宠物别让白饭演出留在屏上
            if (petDocMove) { document.removeEventListener('mousemove', petDocMove); petDocMove = null; }
            if (petDocUp) { document.removeEventListener('mouseup', petDocUp); petDocUp = null; }
            if (petDocTouchMove) { document.removeEventListener('touchmove', petDocTouchMove); petDocTouchMove = null; }
            if (petDocTouchEnd) { document.removeEventListener('touchend', petDocTouchEnd); document.removeEventListener('touchcancel', petDocTouchEnd); petDocTouchEnd = null; }
            if (old && old._petCleanup) old._petCleanup();
            if (old) old.remove();
            return;
        }
        if (old) return;
        const pet = document.createElement('div');
        pet.id = 'navPet';
        const bubble = document.createElement('div');
        bubble.className = 'nav-pet-bubble d-none';
        const body = document.createElement('div');
        body.className = 'nav-pet-body';
        body.textContent = '🐳';   // 视频加载失败时的兜底形象
        // 但刷新瞬间视频还没解出第一帧,兜底 emoji 会先露一下再被替换(用户实测的"闪一下 emoji")。
        // 所以先藏起来,只在 error 或 1.2s 看门狗超时时才显示。
        body.style.display = 'none';
        let video = null, petGhost = null, petGhostT = null;
        function petDropGhost() {
            clearTimeout(petGhostT);
            petGhostT = null;
            if (petGhost) { petGhost.remove(); petGhost = null; }
        }
        function petMakeVideo() {
            const v = document.createElement('video');
            v.className = 'nav-pet-video';
            v.autoplay = true; v.muted = true; v.loop = true;
            v.setAttribute('playsinline', '');
            v.style.opacity = '0';   // 首帧出来(playing)再淡入,加载期间由上一帧鬼影/emoji 兜底
            v.addEventListener('canplay', function() {
                v._ok = true;   // 兜底 emoji 等 playing 再收,避免 canplay→playing 之间整只空窗
            });
            v.addEventListener('playing', function() {
                if (v !== video) return;
                v.style.opacity = '';
                body.style.display = 'none';
                if (petGhost) {
                    clearTimeout(petGhostT);
                    petGhostT = setTimeout(petDropGhost, 320);
                }
            });
            v.addEventListener('error', function() {
                if (v !== video) return;
                v.style.display = 'none';
                petDropGhost();
                body.style.display = '';
            });
            v.addEventListener('ended', function() {
                if (v !== video) return;
                if (window.NavPetAi && window.NavPetAi.isBaifanHold && window.NavPetAi.isBaifanHold()) return;   // 吃白饭玩法自己按相位推进,中央处理不插手
                const p = document.getElementById('navPet');
                // 多段演出(吃白饭 5 段):播完紧接着下一段,全部播完才回待机
                if (p && !p.dataset.sleeping && p.dataset.seqPlaying === '1') {
                    if (petSeq && petSeq.names.length) { p._petPlayName(petSeq.names.shift()); return; }
                    delete p.dataset.seqPlaying;
                    const done = petSeq && petSeq.onDone;
                    petSeq = null;
                    if (done) done();
                    p._petPlay('idle');
                    return;
                }
                const phase = p && p.dataset.sleepPhase;
                if (phase === 'entering') {                 // 睡下播完 → 切睡觉循环
                    p.dataset.sleepPhase = 'looping';
                    p._petPlayName(PET_SLEEP.loop);
                    video.loop = true;
                    return;
                }
                if (phase === 'waking') {                   // 起来播完 → 清标记回待机
                    delete p.dataset.sleepPhase;
                    delete p.dataset.sleeping;
                    delete p.dataset.manualSleep;
                    p._petPlay('idle');
                    return;
                }
                if (p && p.dataset.sleeping === '1') {      // 循环阶段被外来动画顶掉:重新点名循环,别停在别的动作里
                    p.dataset.sleepPhase = 'looping';
                    p._petPlayName(PET_SLEEP.loop);
                    video.loop = true;
                    return;
                }
                if (p) delete p.dataset.sleepPhase;   // 普通动画播完:顺手清掉可能残留的睡眠阶段
                // 播完接 cue:几条收尾动作接一个指定后续(上游 cues.ts 的最小版),避免每段都回同一姿势
                const curAnim = p && p._curAnim;
                const cue = curAnim && PET_CUES[curAnim];
                if (cue && !p.dataset.sleeping && !window.petBaifanBusy) {
                    p._petPlayName(cue);
                    return;
                }
                pet._petPlay('idle');
            });
            return v;
        }
        video = petMakeVideo();
        pet.append(bubble, body, video);
        // 稳定触控目标:触屏拖动时换视频源会触发 touchcancel,放在不会重建的透明层上
        const hit = document.createElement('div');
        hit.className = 'nav-pet-hit';
        hit.setAttribute('aria-hidden', 'true');
        pet.appendChild(hit);
        // 点气泡空白处立即收起(卡片里的按钮不受影响);不冒泡到宠物,免得又触发点击回应
        bubble.addEventListener('click', function(ev) {
            ev.stopPropagation();
            if (ev.target.closest('button')) return;
            bubble.classList.add('d-none');
            bubble.classList.remove('nav-pet-bubble-card');
            clearTimeout(petBubbleT);
            clearInterval(petTypeT);
            petTypeT = null;
            petBubblePrio = 0;
            petBubbleUntil = 0;
        });
        // 默认右下角：按真实视频宽高留 8px 边距；回顶钮占最底角时放到其正上方（读实际矩形兼容 safe-area）。
        function petHomeCoords(size, vh) {
            const W = window.innerWidth, H = window.innerHeight;
            let gapBottom = 88;
            const bt = document.getElementById('navBackTop');
            if (bt && bt.getBoundingClientRect) {
                const r = bt.getBoundingClientRect();
                if (r.height > 0 && r.top > H * 0.4) gapBottom = Math.max(88, Math.ceil(H - r.top + 26));
            }
            return {
                left: Math.max(8, W - size - 24),
                top: Math.max(52, H - vh - gapBottom)
            };
        }
        const defSize = parseInt(window.navStorageGet('navPetSize'), 10) || petTier().size;
        const defVh = Math.round(defSize * 0.5625);   // 16:9 素材
        const defHome = petHomeCoords(defSize, defVh);
        const defLeft = defHome.left;
        const defTop = defHome.top;
        let storedX = parseFloat(window.navStorageGet('navPetX'));
        let storedY = parseFloat(window.navStorageGet('navPetY'));
        // 缺值/坏值才回默认。贴边半隐是负坐标、超右是半只在外,都是刻意的吸附姿态,不能清掉
        // (旧代码把「宽屏下 X<200」一律重置,左吸附位存在 -size/2,一刷新就被扔回右下角)。
        if (!isFinite(storedX)) storedX = defLeft;
        if (!isFinite(storedY)) storedY = defTop;
        pet.style.left = storedX + 'px';
        pet.style.top = storedY + 'px';
        document.body.appendChild(pet);
        // 外观:大小/透明度(右键→宠物设置可调,存本机;默认 128,用户实测 96 偏小)
        function petApplyLook() {
            const ui = petApplyUiScale();
            const size = parseInt(window.navStorageGet('navPetSize'), 10) || petTier().size;
            const op = parseFloat(window.navStorageGet('navPetOpacity'));
            video.style.width = size + 'px';
            hit.style.width = size + 'px';
            hit.style.height = Math.round(size * 0.5625) + 'px';
            body.style.fontSize = Math.max(24, Math.round(size * 0.35)) + 'px';
            pet.style.opacity = isNaN(op) ? 1 : op;
            pet.classList.toggle('nav-pet-calm', window.navStorageGet('navPetCalm') === '1');   // 减少动态
            const bs = parseFloat(window.navStorageGet('navPetBubbleScale'));
            bubble.style.fontSize = (0.75 * (isNaN(bs) || bs <= 0 ? 1 : Math.min(1.6, Math.max(0.6, bs))) * ui) + 'rem';   // 气泡缩放 × 界面字号
            petApplyShopLook();   // 金色滤镜 + 帽子(积分商店)
            petClampToView();     // 体型改了也顺手收一次越界(看门狗判据见下)
            petSyncEdgeClass();
        }
        // 贴边半隐时给桌宠挂状态类:气泡在左吸附位默认会飘出屏幕外只剩 23px(看不见「我躲好了」)
        function petSyncEdgeClass() {
            const vw = Math.round(video.getBoundingClientRect().width) || parseInt(video.style.width, 10) || 128;
            const x = parseFloat(pet.style.left) || 0;
            pet.classList.toggle('nav-pet-edge-l', x < 0);
            pet.classList.toggle('nav-pet-edge-r', x + vw > window.innerWidth + 1);
        }
        // 越界回收：只有几乎整只在屏外（换显示器/缩放/改窗口）才回默认右下角；贴边半隐是刻意姿态，不拉回。
        function petClampToView() {
            const size = parseInt(window.navStorageGet('navPetSize'), 10) || petTier().size;
            const vh = Math.round(size * 0.5625);
            const W = window.innerWidth, H = window.innerHeight;
            const curX = parseFloat(pet.style.left) || 0;
            const curY = parseFloat(pet.style.top) || 0;
            const visW = Math.min(W, curX + size) - Math.max(0, curX);
            const visH = Math.min(H, curY + vh) - Math.max(52, curY);
            if (visW >= Math.min(40, size / 2) && visH >= 32) return;   // 最小体型贴边半隐也有 32px,够点到;不动用户摆的位置
            const home = petHomeCoords(size, vh);
            pet.style.left = home.left + 'px';
            pet.style.top = home.top + 'px';
        }
        pet._petClampToView = petClampToView;
        pet._petApplyLook = petApplyLook;
        petApplyLook();
        // 浏览器缩放会改 devicePixelRatio,自动字号要跟着重算(防抖,别在拖窗口时狂跑)
        let petUiScaleT = null;
        const onPetResize = function() {
            clearTimeout(petUiScaleT);
            petUiScaleT = setTimeout(function() {
                const visBubble = pet.querySelector('.nav-pet-bubble:not(.d-none)');
                if (visBubble) petPlaceBubble(visBubble);
                if (pet._petApplyLook) pet._petApplyLook(); else petApplyUiScale();
            }, 160);
        };
        window.addEventListener('resize', onPetResize);
        pet._petPlay = function(kind) {
            const pool = PET_POOL[kind] || PET_POOL.idle;
            pet._petPlayName(petPickAnim(pool) || pool[0]);   // 加权抽取:不连着播同一条
            if (kind === 'idle') video.loop = true; else video.removeAttribute('loop');
        };
        // 按名字点播：idle 池循环，播完回待机；换源前用旧视频当前帧画 canvas 鬼影垫底，新视频 playing 后淡入再撤掉。
        pet._petPlayName = function(name) {
            pet._curAnim = name;   // 播完接 cue 要看上一条是什么
            const prev = video;
            const canSnap = prev && prev.readyState >= 2 && prev.videoWidth > 0
                && prev.style.display !== 'none' && prev.style.opacity !== '0';
            if (canSnap) {
                petDropGhost();
                let cv = null;
                try {
                    cv = document.createElement('canvas');
                    cv.className = 'nav-pet-ghost';
                    cv.width = prev.videoWidth; cv.height = prev.videoHeight;
                    cv.getContext('2d').drawImage(prev, 0, 0, cv.width, cv.height);
                    const r = prev.getBoundingClientRect();
                    cv.style.width = Math.max(1, Math.round(r.width)) + 'px';
                    cv.style.height = Math.max(1, Math.round(r.height)) + 'px';
                    cv.style.transform = prev.style.transform || '';
                    cv.style.filter = getComputedStyle(prev).filter;
                } catch (e) { cv = null; }
                if (cv) { pet.appendChild(cv); petGhost = cv; }
            }
            const next = petMakeVideo();
            next.style.width = prev ? (prev.style.width || (Math.round(prev.getBoundingClientRect().width) || 128) + 'px') : '128px';
            if (prev) {
                next.style.filter = prev.style.filter;
                next.style.transform = prev.style.transform || '';
            }
            next.playbackRate = Math.min(2, Math.max(0.5, parseFloat(window.navStorageGet('navPetSpeed')) || 1));   // 播放速度
            pet.appendChild(next);
            video = next;
            if (prev) { prev.pause(); prev.remove(); }
            next.src = '/static/pet/' + encodeURIComponent(name) + '.webm';
            if (PET_POOL.idle.indexOf(name) >= 0) next.loop = true; else next.removeAttribute('loop');
            const tryPlay = function() { const p = next.play(); if (p && p.catch) p.catch(function() {}); };
            tryPlay();
            // src 切换瞬间的 play() 可能被 AbortError 打断(吞掉后视频停在第 0 帧不动):
            // 半秒后仍未在播就补一次(真浏览器验证发现,ended→idle 快速换源时可复现)
            setTimeout(function() { if (next === video && next.paused && !next.ended) tryPlay(); }, 500);
        };
        pet._petPlay('idle');
        // 点击:说话 + Q 弹挤压 + 回应动画(拖拽超过阈值不算点击)
        function petSquash() {
            const target = video.style.display !== 'none' ? video : body;
            target.classList.remove('nav-pet-squash'); void target.offsetWidth;
            target.classList.add('nav-pet-squash');
            target.addEventListener('animationend', function h() {
                target.classList.remove('nav-pet-squash');
                target.removeEventListener('animationend', h);
            });
        }
        let petClicks = [], longPressT = null, longPressFired = false, hoverT = null, petHoverCd = 0;
        pet.addEventListener('click', function() {
            if (pet.dataset.skipClick === '1') { delete pet.dataset.skipClick; return; }
            if (longPressFired) { longPressFired = false; return; }   // 长按表情包后紧跟的 click 不再说话
            // 吸附状态点击弹出(兑现"点我出来~";吸附位是半隐负坐标/超右坐标)
            const vwNow = video.getBoundingClientRect().width || 128;
            const curL = parseFloat(pet.style.left) || 0;
            const curT = parseFloat(pet.style.top) || 0;
            if (curL < 0 || curL + vwNow > window.innerWidth || curT <= 56) {
                const outX = Math.max(8, Math.round(window.innerWidth / 2 - vwNow / 2));
                const outY = Math.round(window.innerHeight * 0.55);
                pet.style.left = outX + 'px';
                pet.style.top = outY + 'px';
                try { localStorage.setItem('navPetX', outX); } catch (e) {}
                try { localStorage.setItem('navPetY', outY); } catch (e) {}
                petSyncEdgeClass();
                petSay('我出来啦~', 1800);
                petSquash();
                petBeep('pickup');
                return;
            }
            // 睡着时点一下 = 叫醒(播「起来」)。已在起身中就别重播,只补一下 Q 弹
            if (pet.dataset.sleeping === '1') {
                if (pet.dataset.sleepPhase !== 'waking') petWake();
                petSquash();
                return;
            }
            delete pet.dataset.sleeping;
            delete pet.dataset.manualSleep;
            // 连击彩蛋:3 秒内戳满 5 次,傲娇生气
            const now = Date.now();
            petClicks = petClicks.filter(function(t) { return now - t < 3000; });
            petClicks.push(now);
            if (petClicks.length >= 5) {
                petClicks = [];
                pet._petPlayName('点击回应-傲娇生气');
                petSay('别戳了!再戳真生气了!', 2400);
                petSquash();
                petBeep('pop');
                const v5 = petVitals();
                v5.mood = Math.min(100, v5.mood + 4);
                petVitalsSave(v5);
                petScoreAdd(3);
                return;
            }
            // 单击桌宠 = 进入 AI 对话：默认弹快捷输入，聊天窗模式反之；延迟 220ms 给双击判定让路，双击取消本次打开。
            if (pet._aiOpenTimer) clearTimeout(pet._aiOpenTimer);
            pet._aiOpenTimer = setTimeout(function() {
                pet._aiOpenTimer = null;
                // 访客态没配本机 Key:回落本地语录;配了就和主人一样走对话入口
                if (window.NAV_GUEST_MODE && !(window.navGuestAi && window.navGuestAi.configured())) { petSay(); return; }
                navPetAiOpen('petAiChatOpen');
            }, 220);
            const f = petFortuneOfDay();
            if (f.fresh) {   // 每天第一次点:今日运势(在线诗词优先)+ 彩蛋动画
                try {
                    const sf = JSON.parse(window.navStorageGet('navPetFortune') || 'null');
                    if (sf) { sf.fresh = false; try { localStorage.setItem('navPetFortune', JSON.stringify(sf)); } catch (e) {} }
                } catch (e) {}
                petSay('🔮 抽签中…', 1500);
                const showFortune = function(text, tail) {
                    petSay('🔮 ' + text + (tail ? ' —— ' + tail : ''), 6000);
                    if (f.anim) petPlayByName(f.anim);
                    petBeep('greet');
                };
                const localShow = function() {
                    showFortune(f.text, '');
                };
                // 今日诗词(免费免 key):诗句+出处;失败再试一言,再失败回落本地运势
                fetch('https://v1.jinrishici.com/all')
                    .then(function(r) { return r.json(); })
                    .then(function(d) {
                        if (d && d.content) { showFortune(d.content, (d.author || '') + '《' + (d.origin || '') + '》'); return; }
                        throw new Error('empty');
                    })
                    .catch(function() {
                        return fetch('https://international.v1.hitokoto.cn/?c=i&c=k')
                            .then(function(r) { return r.json(); })
                            .then(function(d) {
                                if (d && d.hitokoto) { showFortune(d.hitokoto, (d.from_who || '') + (d.from ? '《' + d.from + '》' : '')); return; }
                                throw new Error('empty');
                            });
                    })
                    .catch(localShow);
                return;
            }
            pet._petPlay('click');
            petSay();
            petSquash();
            petBeep('click');
            const v = petVitals();   // 逗乐:心情小涨
            v.mood = Math.min(100, v.mood + 2);
            petVitalsSave(v);
            petScoreAdd(1);
        });
        // 悬停 1.5 秒:轻量问好(60 秒冷却,不播动画不打扰)
        pet.addEventListener('mouseenter', function() {
            hoverT = setTimeout(function() {
                if (Date.now() - petHoverCd < 60000) return;
                petHoverCd = Date.now();
                petSay('我在哦~ 右键还有菜单', 2200);
            }, 1500);
        });
        pet.addEventListener('mouseleave', function() { clearTimeout(hoverT); });
        // 拖拽:弹簧跟手 + 松手惯性滑行、边界反弹(蒸馏 dsh-pet 手感),位置存本机
        let dragging = false, petDragHeld = false, sx = 0, sy = 0, ox = 0, oy = 0, moved = 0, lastEx = 0, lastEy = 0, vx = 0, vy = 0;
        function holdPetDrag() { if (!petDragHeld) { petDragHeld = true; petDragHold(); } }
        function releasePetDrag() { if (petDragHeld) { petDragHeld = false; petDragRelease(); } }
        // ===== 抛掷 / 弹弓物理(蒸馏 dsh-pet shared/physics:release + throw) =====
        // 甩抛取最近 150ms 轨迹速度（<500px/s 原地放下），重力 1400、反弹 0.78、摩擦 2.5/s；双按 <200ms 进弹弓。
        const PET_PHYS = {
            g: 1400, e: 0.78, friction: 2.5, restN: 40, restT: 15,
            maxDt: 0.05, substepPx: 8, substepMax: 64,
            deadZone: 500, winMs: 150, staleMs: 150, refRatio: 0.6, speedAnchor: 1200
        };
        let petTrail = [], petLastDownAt = 0, petSlingAnchor = null, petTiltG = null;
        function petHaptic(ms) {
            if (window.navStorageGet('navPetHaptic') === '0' || !navigator.vibrate) return;
            try { navigator.vibrate(ms || 10); } catch (e) {}
        }
        // 设备倾斜当重力:手机才有传感器,桌面保持竖直向下。默认关,localStorage navPetTilt=1 打开
        let petTiltHandler = null;
        if (window.navStorageGet('navPetTilt') === '1' && window.DeviceOrientationEvent) {
            petTiltHandler = function(ev) {
                if (ev.gamma == null || ev.beta == null) return;
                const gx = Math.max(-1, Math.min(1, ev.gamma / 45));
                const gy = Math.max(0.2, Math.min(1, (ev.beta - 30) / 60 + 0.5));
                petTiltG = { x: gx * PET_PHYS.g * 0.7, y: gy * PET_PHYS.g };
            };
            window.addEventListener('deviceorientation', petTiltHandler);
        }
        function petGravity() { return petTiltG || { x: 0, y: PET_PHYS.g }; }
        function petSoftClamp(speed) {
            if (speed <= 0) return 0;
            return 3600 * (1 - Math.exp(-speed / 3600));
        }
        // 甩抛初速估算(同上游 estimateReleaseVelocity 的口径,去掉加速度增益那段)
        function petReleaseVelocity(trail, now) {
            if (!trail.length) return null;
            const last = trail[trail.length - 1];
            if (now - last.t > PET_PHYS.staleMs) return null;      // 松手前停顿:温柔放下
            const win = trail.filter(function(s) { return now - s.t <= PET_PHYS.winMs; });
            if (win.length < 2) return null;
            const t0 = win[0].t, x0 = win[0].x, y0 = win[0].y;
            const span = last.t - t0;
            if (span < 20) return null;
            const bvx = (last.x - x0) / span * 1000, bvy = (last.y - y0) / span * 1000;
            const base = Math.hypot(bvx, bvy);
            if (base < 1e-6) return null;
            let peak = base, px = x0, py = y0, pt = t0;
            for (let i = 1; i < win.length; i++) {
                const s = win[i], dt = s.t - pt;
                if (dt >= 8) {
                    peak = Math.max(peak, Math.hypot(s.x - px, s.y - py) / dt * 1000);
                    px = s.x; py = s.y; pt = s.t;
                }
            }
            const speed = petSoftClamp(0.5 * base + 0.5 * peak);
            if (speed < PET_PHYS.deadZone) return null;            // 死区:不抛,原地放下
            return { vx: bvx / base * speed, vy: bvy / base * speed };
        }
        // 弹弓:力度 = 拉距 / (宠物宽 × 0.6),方向 = 拉的反方向,不设上限(拉得远与更远必须能区分)
        function petSlingVelocity(pullX, pullY, size) {
            const dist = Math.hypot(pullX, pullY);
            const ref = size > 0 ? size * PET_PHYS.refRatio : 0;
            if (!(ref > 0) || dist <= 6) return null;
            const power = dist / ref;
            const speed = PET_PHYS.speedAnchor * power;
            const angle = Math.atan2(pullY, -pullX);
            return { vx: Math.cos(angle) * speed, vy: -Math.sin(angle) * speed, power: power };
        }
        // 飞行:重力 + 四面反弹 + 落地摩擦 + 落地 Q 弹/震动,静止后回待机并存位置
        let petFlightToken = 0;
        function petFlight(v0x, v0y) {
            let x = parseFloat(pet.style.left) || 0, y = parseFloat(pet.style.top) || 0;
            let vx = v0x, vy = v0y, lastT = performance.now();
            const flightTk = ++petFlightToken;
            // 尺寸在起飞时定格:落地 Q 弹改的是 transform,逐帧读 rect 会让边界跟着跳,永远判不了静止
            const vw = video.getBoundingClientRect().width || 128, vh = vw * 0.5625;
            const minX = 4, maxX = window.innerWidth - vw - 4;
            const minY = 52, maxY = window.innerHeight - vh - 4;
            const startT = lastT;
            pet.dataset.flying = '1';
            function frame(ts) {
                if (flightTk !== petFlightToken) return;   // 被用户抓走/装卸:旧飞行立即让位
                const dt = Math.min(PET_PHYS.maxDt, Math.max(0, (ts - lastT) / 1000));
                lastT = ts;
                if (dt <= 0) { requestAnimationFrame(frame); return; }
                const sub = Math.max(1, Math.min(PET_PHYS.substepMax,
                    Math.ceil(Math.max(Math.abs(vx), Math.abs(vy)) * dt / PET_PHYS.substepPx)));
                const sdt = dt / sub;
                let hit = false, bounce = false;
                for (let i = 0; i < sub; i++) {
                    const g = petGravity();
                    vx += g.x * sdt; vy += g.y * sdt;
                    x += vx * sdt; y += vy * sdt;
                    if (x < minX) { x = minX; if (Math.abs(vx) > PET_PHYS.restN) { vx = -vx * PET_PHYS.e; hit = true; } else vx = 0; }
                    if (x > maxX) { x = maxX; if (Math.abs(vx) > PET_PHYS.restN) { vx = -vx * PET_PHYS.e; hit = true; } else vx = 0; }
                    if (y < minY) { y = minY; if (Math.abs(vy) > PET_PHYS.restN) { vy = -vy * PET_PHYS.e; hit = true; } else vy = 0; }
                    if (y > maxY) {
                        y = maxY;
                        if (Math.abs(vy) > PET_PHYS.restN) { vy = -vy * PET_PHYS.e; hit = true; bounce = true; }
                        else vy = 0;
                        vx *= Math.exp(-PET_PHYS.friction * sdt);   // 落地摩擦:水平速度按 2.5/s 衰减
                    }
                }
                pet.style.left = Math.round(x) + 'px';
                pet.style.top = Math.round(y) + 'px';
                if (hit) { petHaptic(8); if (bounce) petSquash(); }
                if (bounce) petBeep('land');
                const atRest = (y >= maxY - 2 && Math.abs(vy) < PET_PHYS.restT && Math.abs(vx) < PET_PHYS.restT)
                    || performance.now() - startT > 12000;   // 兜底:别让极端参数把宠物永远挂在飞行里
                if (atRest) {
                    delete pet.dataset.flying;
                    try { localStorage.setItem('navPetX', Math.round(x)); } catch (e) {}
                    try { localStorage.setItem('navPetY', Math.round(y)); } catch (e) {}
                    if (pet._petPlay) pet._petPlay('idle');
                    return;
                }
                requestAnimationFrame(frame);
            }
            requestAnimationFrame(frame);
        }
        pet._petCleanup = function() {
            window.removeEventListener('resize', onPetResize);
            if (petTiltHandler) window.removeEventListener('deviceorientation', petTiltHandler);
            clearTimeout(petUiScaleT);
            clearTimeout(longPressT);
            clearTimeout(petSkipClickT);
            petTouchId = null;
            clearTimeout(hoverT);
            if (pet._aiOpenTimer) clearTimeout(pet._aiOpenTimer);
            clearTimeout(petBubbleT); petBubbleT = null;
            clearInterval(petTypeT); petTypeT = null;
            releasePetDrag();
            window.removeEventListener('blur', petAbortDragOnLoss);
            document.removeEventListener('visibilitychange', onPetDragVisibility);
            petFlightToken += 1;   // 停掉还在飞的 rAF
            clearTimeout(petWalkT);
            petDropGhost();
        };
        let petTouchId = null, petLastTouchAt = 0, petSkipClickT = null;
        function petDragStart(x, y, canLongPress) {
            // 叫醒只在「真拖」或「点击」时发生:这里不叫醒,否则松手会先把睡眠标记清掉、click 就当成普通点击了
            if (window.petBaifanBusy && window.petBaifanHalt) window.petBaifanHalt();   // 抓走 = 打断吃白饭(对应上游 Halted)
            // 抓住还在飞/散步中的宠物:先停旧动画,别和拖拽抢 left/top
            petFlightToken += 1;
            delete pet.dataset.flying;
            clearTimeout(petWalkT);
            dragging = true; moved = 0; vx = vy = 0;
            holdPetDrag();
            // 双按 <200ms = 弹弓:取按下时的宠物中心当锚点,松手时按拉距换算力度
            const nowMs = performance.now();
            const isSling = petLastDownAt > 0 && (nowMs - petLastDownAt) < 200;
            petLastDownAt = nowMs;
            petTrail = [];
            if (isSling) {
                const vw0 = video.getBoundingClientRect().width || 128;
                petSlingAnchor = {
                    x: (parseFloat(pet.style.left) || 0) + vw0 / 2,
                    y: (parseFloat(pet.style.top) || 0) + vw0 * 0.5625 / 2
                };
                petBeep('sling');
                petSay('拉满松手,发射!', 1600);
            } else {
                petSlingAnchor = null;
            }
            delete pet.dataset.dragPlayed;
            pet.style.transition = '';   // 打断散步滑行
            lastEx = x; lastEy = y;
            sx = x; sy = y;
            ox = parseInt(pet.style.left, 10) || Math.max(16, window.innerWidth - 88);
            oy = parseInt(pet.style.top, 10) || Math.max(60, window.innerHeight - 100);
            // 长按 600ms(原地不动):直接来一张表情包(弹弓那一下不触发)
            if (canLongPress && !isSling) {
                longPressT = setTimeout(function() {
                    longPressFired = true;
                    petMeme();
                    petBeep('pop');
                }, 600);
            }
        }
        pet.addEventListener('mousedown', function(e) {
            if (Date.now() - petLastTouchAt < 700) return;   // 触摸后的兼容鼠标事件，避免重复起手
            petDragStart(e.clientX, e.clientY, e.button === 0);
        });
        pet.addEventListener('touchstart', function(e) {
            if (e.touches.length !== 1) return;
            const t = e.touches[0];
            petLastTouchAt = Date.now();
            petTouchId = t.identifier;
            petDragStart(t.clientX, t.clientY, true);
        }, { passive: true });
        const onDragMove = function(e) {
            if (!dragging) return;
            vx = e.clientX - lastEx; vy = e.clientY - lastEy;   // 记最后速度(旧的每事件增量,弹弓/甩抛改看轨迹)
            lastEx = e.clientX; lastEy = e.clientY;
            petTrail.push({ t: performance.now(), x: e.clientX, y: e.clientY });   // 松手估算初速用
            if (petTrail.length > 40) petTrail.shift();
            const vw = video.getBoundingClientRect().width || 128;
            const vh = vw * 0.5625;   // 16:9 素材
            const nx = Math.max(0, Math.min(window.innerWidth - vw, ox + e.clientX - sx));
            const ny = Math.max(52, Math.min(window.innerHeight - vh - 4, oy + e.clientY - sy));
            moved = Math.max(moved, Math.abs(nx - ox), Math.abs(ny - oy));
            if (moved > 8 && !pet.dataset.dragPlayed) {
                clearTimeout(longPressT);   // 拖起来了,长按作废
                pet.dataset.dragPlayed = '1';   // 被抓起来:悬空挣扎动画循环,松手解除(dsh-pet 专属拖拽素材)
                pet._petPlayName(PET_POOL.drag[0]);
                video.loop = true;
                petBeep('pickup');
            }
            pet.style.left = nx + 'px'; pet.style.top = ny + 'px';
            petSyncEdgeClass();
        };
        const onDragUp = function() {
            if (!dragging) return;
            dragging = false;
            releasePetDrag();
            clearTimeout(longPressT);   // 长按作废(拖拽或原地松手都取消)
            if (pet.dataset.dragPlayed) video.removeAttribute('loop');   // 松手:悬空动画播完回待机
            // 只有真拖动才算「抓一下就醒」;原地松手是点击,睡眠标记留给 click 处理(由 petWake 播「起来」)
            if (moved > 8 && pet.dataset.sleepPhase !== 'waking') {
                delete pet.dataset.sleeping;
                delete pet.dataset.manualSleep;
                delete pet.dataset.sleepPhase;
            }
            if (moved > 8) pet.dataset.skipClick = '1';   // 拖过的位移不算点击
            // 松手结算:弹弓(双按)看拉距,否则按最近轨迹估初速;都不满足就原地放下
            if (moved > 8) {
                let rel = null;
                if (petSlingAnchor) {
                    const vw0 = video.getBoundingClientRect().width || 128;
                    const vh0 = vw0 * 0.5625;
                    const cx = (parseFloat(pet.style.left) || 0) + vw0 / 2;
                    const cy = (parseFloat(pet.style.top) || 0) + vh0 / 2;
                    rel = petSlingVelocity(cx - petSlingAnchor.x, cy - petSlingAnchor.y, vw0);
                } else {
                    rel = petReleaseVelocity(petTrail, performance.now());
                }
                petSlingAnchor = null;
                if (rel && (Math.abs(rel.vx) > 0.5 || Math.abs(rel.vy) > 0.5)) {
                    petBeep(rel.power ? 'sling' : 'whoosh');
                    pet.dataset.skipClick = '1';
                    petFlight(rel.vx, rel.vy);
                    return;
                }
            }
            // 拖到左右边缘:半隐探头吸附(dsh-pet 经典交互),点露出的部分弹出
            const vw = video.getBoundingClientRect().width || 128;
            const curX = parseFloat(pet.style.left) || 0;
            const curY = parseFloat(pet.style.top) || 0;
            if (curY <= 80) {                                // 拖到顶栏:挂在上沿晃悠
                pet.style.top = '54px';
                pet.dataset.skipClick = '0';
                petSay('挂在顶栏上啦,点我下来~', 2000);
            } else if (curX < 28) {
                pet.style.left = (-vw / 2) + 'px';           // 恰好藏起一半视频
                pet.dataset.skipClick = '0';                 // 不吃掉下一次点击:点了就弹出
                petSay('我躲好了,点我出来~', 2000);
            } else if (curX + vw > window.innerWidth - 28) {
                pet.style.left = (window.innerWidth - vw / 2) + 'px';
                pet.dataset.skipClick = '0';
                petSay('我躲好了,点我出来~', 2000);
            }
            petSyncEdgeClass();
            // 注意:位置可能恰好是 0(或负的吸附位),不能用 || 默认值
            const px = parseInt(pet.style.left, 10);
            const py = parseInt(pet.style.top, 10);
            if (!isNaN(px)) try { localStorage.setItem('navPetX', px); } catch (e) {}
            if (!isNaN(py)) try { localStorage.setItem('navPetY', py); } catch (e) {}
        };
        // 拖出窗口/切后台丢 mouseup、touchend 时兜底收尾,别让 grabbing 光标和跟屁虫监听卡死
        function petAbortDragOnLoss() {
            if (!dragging) return;
            dragging = false;
            petTouchId = null;
            releasePetDrag();
            clearTimeout(longPressT);
            if (pet.dataset.dragPlayed) { video.removeAttribute('loop'); delete pet.dataset.dragPlayed; }
            petSlingAnchor = null;
            petTrail = [];
            const px = parseInt(pet.style.left, 10);
            const py = parseInt(pet.style.top, 10);
            if (!isNaN(px)) { try { localStorage.setItem('navPetX', px); } catch (e) {} }
            if (!isNaN(py)) { try { localStorage.setItem('navPetY', py); } catch (e) {} }
        }
        function onPetDragVisibility() { if (document.hidden) petAbortDragOnLoss(); }
        window.addEventListener('blur', petAbortDragOnLoss);
        document.addEventListener('visibilitychange', onPetDragVisibility);
        if (petDocMove) document.removeEventListener('mousemove', petDocMove);
        if (petDocUp) document.removeEventListener('mouseup', petDocUp);
        if (petDocTouchMove) document.removeEventListener('touchmove', petDocTouchMove);
        if (petDocTouchEnd) { document.removeEventListener('touchend', petDocTouchEnd); document.removeEventListener('touchcancel', petDocTouchEnd); }
        const onTouchMove = function(e) {
            if (!dragging || petTouchId == null) return;
            let t = null;
            for (let i = 0; i < e.touches.length; i++) if (e.touches[i].identifier === petTouchId) t = e.touches[i];
            if (!t) return;
            if (e.cancelable) e.preventDefault();
            onDragMove(t);
        };
        const onTouchEnd = function(e) {
            if (petTouchId == null) return;
            let ended = false;
            for (let i = 0; i < e.changedTouches.length; i++) if (e.changedTouches[i].identifier === petTouchId) ended = true;
            if (!ended) return;
            petTouchId = null;
            petLastTouchAt = Date.now();
            if (dragging) onDragUp();
            // 触屏拖动后浏览器可能补发 click；短暂保留 skipClick 后清掉，避免下一次轻点被吞
            clearTimeout(petSkipClickT);
            petSkipClickT = setTimeout(function() {
                petSkipClickT = null;
                if (pet.dataset.skipClick === '1') delete pet.dataset.skipClick;
            }, 400);
        };
        petDocMove = onDragMove; petDocUp = onDragUp;
        petDocTouchMove = onTouchMove; petDocTouchEnd = onTouchEnd;
        document.addEventListener('mousemove', onDragMove);
        document.addEventListener('mouseup', onDragUp);
        document.addEventListener('touchmove', onTouchMove, { passive: false });
        document.addEventListener('touchend', onTouchEnd);
        document.addEventListener('touchcancel', onTouchEnd);
    }
    navPetMount();
    // 视口变化(缩窗口/换显示器/改缩放)后,存档坐标可能已经落到屏外 —— 挂载时收一次,这里也收一次。
    // 监听器只挂这一个(不随开关重挂),每次现取 #navPet,免得开关几次就积一堆。
    window.addEventListener('resize', function() {
        const p = document.getElementById('navPet');
        if (p && p._petClampToView) p._petClampToView();
    }, { passive: true });
    // ===== 8bit 音效(Web Audio 方波合成,零素材;桌面宠物的声音反馈) =====
    let petAudioCtx = null, petGestured = false;
    document.addEventListener('pointerdown', function() { petGestured = true; }, { once: true, capture: true });
    function petBeep(kind) {
        if (window.navStorageGet('navPetSound') === '0' || !petGestured) return;   // 浏览器要求手势解锁音频
        try {
            const AC = window.AudioContext || window.webkitAudioContext;
            if (!AC) return;
            if (!petAudioCtx) petAudioCtx = new AC();
            const ctx = petAudioCtx;
            if (ctx.state !== 'running') { ctx.resume(); return; }   // 未解锁不排队,避免迟到爆音
            const vol = Math.min(1, Math.max(0.05, parseFloat(window.navStorageGet('navPetSoundVol')) || 0.3)) * 0.4;
            const tones = {
                click: [[660, 0, .06]],
                pickup: [[440, 0, .05], [660, .05, .05], [880, .1, .07]],
                whoosh: [[880, 0, .16], [220, .04, .18]],
                sling: [[196, 0, .1], [392, .08, .12]],   // 弹弓:低频上挑
                land: [[330, 0, .05], [165, .05, .08]],   // 落地闷响
                sleep: [[523, 0, .12], [392, .14, .18]],
                pop: [[988, 0, .05], [1319, .06, .08]],
                greet: [[523, 0, .09], [659, .1, .09], [784, .2, .14]],
                ding: [[784, 0, .08], [1047, .09, .16]]
            }[kind] || [[660, 0, .06]];
            const t0 = ctx.currentTime;
            const gain = ctx.createGain();
            gain.connect(ctx.destination);
            gain.gain.setValueAtTime(vol, t0);
            let end = 0;
            const moodK = 0.9 + (petVitals().mood / 100) * 0.25;   // 心情越好音调越亮
            tones.forEach(function(tn) {
                const o = ctx.createOscillator();
                o.type = 'square';   // 8bit 芯片音色
                o.frequency.setValueAtTime(Math.round(tn[0] * moodK), t0 + tn[1]);
                o.connect(gain);
                o.start(t0 + tn[1]);
                o.stop(t0 + tn[1] + tn[2] + .02);
                end = Math.max(end, tn[1] + tn[2]);
            });
            gain.gain.setValueAtTime(vol, t0 + end);
            gain.gain.linearRampToValueAtTime(0.0001, t0 + end + .04);
        } catch (e) { /* 音频不可用静默 */ }
    }
    // ===== 说话/统计助手(挂在 IIFE 层:桌宠开关装卸后依然可用,走事件委托) =====
    let petBubbleT = null, petTypeT = null;
    // 开合音效(2026-10-25):弹窗/抽屉/下拉开合时轻微 whoosh;开关 navPetUiSound 默认关
    function petUiSound(kind) {
        if (window.navStorageGet('navPetUiSound') !== '1' || !petGestured) return;
        try {
            const AC = window.AudioContext || window.webkitAudioContext;
            if (!AC) return;
            if (!petAudioCtx) petAudioCtx = new AC();
            const ctx = petAudioCtx;
            if (ctx.state !== 'running') { ctx.resume(); return; }
            const dur = 0.09;
            const buf = ctx.createBuffer(1, ctx.sampleRate * dur, ctx.sampleRate);
            const d = buf.getChannelData(0);
            for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / d.length);
            const s = ctx.createBufferSource(); s.buffer = buf;
            const f = ctx.createBiquadFilter(); f.type = 'bandpass';
            f.frequency.value = kind === 'open' ? 1400 : 900;   // 开=亮一点,关=闷一点
            f.Q.value = 1.1;
            const g = ctx.createGain();
            g.gain.value = Math.min(1, Math.max(0.05, parseFloat(window.navStorageGet('navPetSoundVol')) || 0.3)) * 0.12;
            s.connect(f); f.connect(g); g.connect(ctx.destination);
            s.start();
        } catch (e) {}
    }
    window.petUiSound = petUiSound;
    window.petNoiseIsPlaying = function(kind) { return petNoiseKind === kind; };
    window.petLanternApply = petLanternApply;   // 节日灯笼(测试/调试取用)
    // 语音朗读(Web Speech API,免 key):开关 navPetSpeak,默认关;后台页不读;过滤 emoji 免得读出来怪怪的
    function petSpeak(text) {
        if (window.navStorageGet('navPetSpeak') !== '1' || document.hidden) return;
        if (!('speechSynthesis' in window)) return;
        try {
            window.speechSynthesis.cancel();
            const plain = Array.from(String(text)).filter(function(ch) {
                const cp = ch.codePointAt(0);
                return !(cp >= 0x1F300 && cp <= 0x1FAFF) && !(cp >= 0x2600 && cp <= 0x27BF) && !(cp >= 0xFE00 && cp <= 0xFE0F);
            }).join('').slice(0, 120);
            if (!plain.trim()) return;
            const u = new SpeechSynthesisUtterance(plain);
            u.lang = 'zh-CN';
            u.rate = 1.05;
            window.speechSynthesis.speak(u);
        } catch (e) { /* 朗读失败不打扰 */ }
    }
    // 白噪音陪伴(2026-10-25 brainstorm):海浪=棕噪+慢涌 LFO,雨声=带通白噪;同 petAudioCtx,零素材
    let petNoiseNodes = null, petNoiseKind = '';
    function petNoiseStop() {
        if (!petNoiseNodes) { petNoiseKind = ''; return; }
        try {
            petNoiseNodes.gain.gain.setTargetAtTime(0, petAudioCtx.currentTime, 0.15);
            const n = petNoiseNodes;
            setTimeout(function() {
                try { n.src.stop(); } catch (e) {}
                try { if (n.lfo) n.lfo.stop(); } catch (e) {}   // 海浪 LFO 也要停,否则节点一直跑
            }, 500);
        } catch (e) {}
        petNoiseNodes = null;
        petNoiseKind = '';
    }
    function petNoiseStart(kind) {
        if (window.navStorageGet('navPetSound') === '0') {
            petSay(T('petcore.audio_off', {}, '8bit 音效已关,去宠物设置里打开再听白噪音~'), 3000);
            return false;
        }
        if (!petGestured) {
            petSay(T('petcore.audio_gesture', {}, '先随便点一下页面(浏览器要手势解锁音频),再开~'), 3000);
            return false;
        }
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) { petSay(T('petcore.audio_unsupported', {}, '这个浏览器不支持音频…'), 2400); return false; }
        if (!petAudioCtx) petAudioCtx = new AC();
        const ctx = petAudioCtx;
        if (ctx.state !== 'running') { ctx.resume(); }
        petNoiseStop();
        const len = 2 * ctx.sampleRate;
        const buf = ctx.createBuffer(1, len, ctx.sampleRate);
        const data = buf.getChannelData(0);
        let last = 0;
        for (let i = 0; i < len; i++) {   // 棕噪(更闷更像海浪底色)
            const white = Math.random() * 2 - 1;
            last = (last + 0.02 * white) / 1.02;
            data[i] = last * 3.2;
        }
        const srcN = ctx.createBufferSource();
        srcN.buffer = buf; srcN.loop = true;
        const filt = ctx.createBiquadFilter();
        const gain = ctx.createGain();
        const base = Math.min(1, Math.max(0.05, parseFloat(window.navStorageGet('navPetSoundVol')) || 0.3)) * 0.12;
        if (kind === 'rain') {
            filt.type = 'bandpass'; filt.frequency.value = 2400; filt.Q.value = 0.6;
            gain.gain.value = base;
        } else {   // wave:低通 + 慢涌 LFO(约 9 秒一个浪)
            filt.type = 'lowpass'; filt.frequency.value = 620;
            gain.gain.value = base;
            const lfo = ctx.createOscillator(), lfoGain = ctx.createGain();
            lfo.frequency.value = 0.11; lfoGain.gain.value = base * 0.7;
            lfo.connect(lfoGain); lfoGain.connect(gain.gain);
            lfo.start();
            petNoiseNodes = {src: srcN, gain: gain, lfo: lfo};
        }
        if (!petNoiseNodes) petNoiseNodes = {src: srcN, gain: gain};
        srcN.connect(filt); filt.connect(gain); gain.connect(ctx.destination);
        srcN.start();
        petNoiseKind = kind;
        petBeep('pop');
        return true;
    }
    function petNoiseMenuLabel(kind) {
        return (petNoiseKind === kind ? '⏹ ' : '') + (kind === 'wave' ? T('tip.waves', {}, '🌊 海浪声') : T('tip.rain', {}, '🌧 雨声')) + (petNoiseKind === kind ? T('petcore.noise_on', {}, '(播放中)') : '');
    }
    // 气泡脸色(2026-10-25):精力满=亮金,饿了=发灰,无聊=泛蓝;看颜色就知道它状态
    function petMoodColor() {
        const v = petVitals();
        if (v.energy < 25) return '#8d949e';          // 饿/没电:发灰
        if (v.bored > 65) return '#5aa2ff';           // 无聊:泛蓝
        if (v.mood > 65 && v.energy > 55) return '#f0b429';   // 状态好:亮金
        return '';                                     // 一般:默认边框
    }
    function petMoodApply() {
        const b = document.querySelector('#navPet .nav-pet-bubble');
        if (!b) return;
        const c = petMoodColor();
        b.style.borderColor = c || 'var(--bs-border-color)';
        b.style.boxShadow = c ? '0 6px 18px rgba(0,0,0,.18), 0 0 6px ' + c + '66' : '0 6px 18px rgba(0,0,0,.18)';
    }
    // 气泡避让：默认贴桌宠上方，优先不盖住顶栏与搜索框；顶到顶部就改到桌宠下方，并横向夹在视口内
    function petPlaceBubble(b) {
        const pet = document.getElementById('navPet');
        if (!pet || !b) return;
        const W = window.innerWidth || document.documentElement.clientWidth || 360;
        const H = window.innerHeight || document.documentElement.clientHeight || 640;
        const margin = 8;
        b.style.left = ''; b.style.right = ''; b.style.top = ''; b.style.bottom = ''; b.style.transform = '';
        b.style.maxWidth = '';
        if (!b.classList.contains('nav-pet-bubble-card')) b.style.maxWidth = Math.min(300, W - margin * 2) + 'px';
        const pr = pet.getBoundingClientRect();
        const br = b.getBoundingClientRect();
        if (!br.width || !br.height) return;
        let topLimit = margin;
        const tb = document.querySelector('.nav-topbar');
        if (tb) {
            const tr = tb.getBoundingClientRect();
            if (tr.height) topLimit = Math.max(topLimit, tr.bottom + 4);
        }
        const search = document.querySelector('.nav-search');
        const sr = search ? search.getBoundingClientRect() : null;
        const searchRect = sr && sr.width && sr.height ? sr : null;
        let vpLeft = pr.left + pr.width / 2 - br.width / 2;
        vpLeft = Math.max(margin, Math.min(vpLeft, W - margin - br.width));
        function overlapsSearch(top) {
            if (!searchRect) return false;
            return vpLeft < searchRect.right && (vpLeft + br.width) > searchRect.left
                && top < searchRect.bottom && (top + br.height) > searchRect.top;
        }
        const aboveTop = pr.top - 8 - br.height;
        const belowTop = pr.bottom + 8;
        const candidates = [
            { top: aboveTop, below: false },
            { top: belowTop, below: true }
        ].map(function(c) {
            const top = Math.max(margin, Math.min(c.top, Math.max(margin, H - margin - br.height)));
            return {
                top: top, below: c.below,
                inView: c.top >= margin && c.top + br.height <= H - margin,
                hitsTopbar: top < topLimit,
                hitsSearch: overlapsSearch(top)
            };
        });
        let pick = candidates.find(function(c) { return c.inView && !c.hitsTopbar && !c.hitsSearch; })
            || candidates.find(function(c) { return c.inView && !c.hitsTopbar; })
            || candidates[0];
        if (pick.top < topLimit) {
            // 上下都被顶栏/视口夹住时，宁可贴顶栏下沿也不钻到顶栏下面遮住导航
            const other = candidates[pick.below ? 0 : 1];
            if (other.inView && !other.hitsSearch) pick = other;
        }
        b.style.left = Math.round(vpLeft - pr.left) + 'px';
        b.style.top = Math.round(pick.top - pr.top) + 'px';
        b.style.bottom = 'auto';
        b.style.right = 'auto';
        b.style.transform = 'none';
        b.classList.toggle('nav-pet-bubble-below', !!pick.below);
    }
    function petSay(text, ms, prio) {
        // 气泡槽:高优先级播报在有效期内不被低优先级顶掉(1 碎碎念 / 2 余额 / 3 工作 / 4 待办)
        const p = prio || PET_BUBBLE_PRIO.whisper;
        if (petBubbleUntil > Date.now() && p < petBubblePrio) return false;
        if (!text && petBubbleUntil > Date.now() && petBubblePrio > PET_BUBBLE_PRIO.whisper) return false;   // 随口一句不打断重要播报
        petLastActive = Date.now();   // 说话=活着:任务播报后不被闲置打盹立刻盖掉
        const b = document.querySelector('#navPet .nav-pet-bubble');
        if (!b) return false;
        b.classList.remove('nav-pet-bubble-card');
        const quotes = petTier().quotes || PET_QUOTES;
        const full = text || quotes[Math.floor(Math.random() * quotes.length)];
        petMoodApply();
        petSpeak(full);   // 语音朗读开关(设置里,默认关)
        b.classList.remove('d-none');
        // 先用整句量气泡尺寸并摆位(避免打字过程中逐渐撞到搜索/顶栏),随后再逐字清空显示
        b.textContent = full;
        petPlaceBubble(b);
        clearTimeout(petBubbleT);
        clearInterval(petTypeT);
        petBubblePrio = p;
        petBubbleUntil = Date.now() + (ms || 2600) + Array.from(full).length * 26;
        if (document.hidden) {   // 页面在后台:没人看,整句直出(后台定时器会被浏览器节流成 1 字/秒)
            b.textContent = full;
            petBubbleT = setTimeout(function() { b.classList.add('d-none'); petBubblePrio = 0; petBubbleUntil = 0; }, (ms || 2600) + 200);
        } else {
            const chars = Array.from(full);   // 码点安全,不劈碎 emoji
            let i = 0;
            b.textContent = '';
            petTypeT = setInterval(function() {
                i += 1;
                b.textContent = chars.slice(0, i).join('');
                if (i >= chars.length) clearInterval(petTypeT);
            }, 26);   // 打字机效果
            petBubbleT = setTimeout(function() {
                b.classList.add('d-none');
                petBubblePrio = 0;
                petBubbleUntil = 0;
            }, (ms || 2600) + chars.length * 26);
        }
        return true;
    }
    function petStats() {   // 报家底:收录/星标/最近使用都是现成数据
        const sites = document.querySelectorAll('.nav-hub [data-site-item]').length;
        const stars = navLsGet('navStars').filter(Boolean).length;
        const recents = navLsGet('navRecent').filter(Boolean).length;
        petSay(T('petcore.stats_line', { sites: sites, stars: stars, recents: recents }, '已收录 {sites} 个站点 · 星标 {stars} · 最近使用 {recents} 条'), 3200);
    }
    // 散步(蒸馏 dsh-pet 屏幕漫游的网页版):播走路动画循环 + 滑到可视区随机处停稳存档,拖拽可打断
    let petWalkT = null;
    function petWalk() {
        const pet = document.getElementById('navPet');
        if (!pet) return;
        const size = parseInt(window.navStorageGet('navPetSize'), 10) || petTier().size;
        const nx = Math.round(16 + Math.random() * Math.max(60, window.innerWidth - size - 32));
        const ny = Math.round(52 + Math.random() * Math.max(60, window.innerHeight - size - 110));
        petPlayByName(petPickAnim(PET_POOL.walk));
        const video = pet.querySelector('.nav-pet-video');
        if (video) video.loop = true;   // 走路循环,到站收工回待机
        pet.style.transition = 'left 4.5s ease-in-out, top 4.5s ease-in-out';
        pet.style.left = nx + 'px'; pet.style.top = ny + 'px';
        petSay('我去逛逛~', 2000);
        clearTimeout(petWalkT);
        petWalkT = setTimeout(function() {
            pet.style.transition = '';
            const v = document.querySelector('#navPet .nav-pet-video');
            if (v) v.removeAttribute('loop');
            const px = parseInt(pet.style.left, 10), py = parseInt(pet.style.top, 10);
            if (!isNaN(px)) try { localStorage.setItem('navPetX', px); } catch (e) {}
            if (!isNaN(py)) try { localStorage.setItem('navPetY', py); } catch (e) {}
            petBeep('ding');
        }, 4600);
    }
    // 钓鱼(2026-10-25 brainstorm 落地):走到屏幕底边抛竿,随机渔获;纯本机
    let petFishBusy = false;
    function petFish() {
        const pet = document.getElementById('navPet');
        if (!pet || petFishBusy) { if (petFishBusy) petSay('钓着呢,别催~', 1800); return; }
        petFishBusy = true;
        delete pet.dataset.sleeping; delete pet.dataset.manualSleep;
        const vw = parseFloat(pet.querySelector('.nav-pet-video') ? pet.querySelector('.nav-pet-video').style.width : '') || petTier().size;
        const nx = Math.round(16 + Math.random() * Math.max(60, window.innerWidth - vw - 32));
        const ny = Math.max(52, window.innerHeight - vw * 0.5625 - 8);
        petPlayByName(petPickAnim(PET_POOL.walk));
        const video = pet.querySelector('.nav-pet-video');
        if (video) video.loop = true;
        pet.style.transition = 'left 3.5s ease-in-out, top 3.5s ease-in-out';
        pet.style.left = nx + 'px'; pet.style.top = ny + 'px';
        petSay('🎣 去水边钓一会儿…', 3200);
        setTimeout(function() {
            pet.style.transition = '';
            const v = pet.querySelector('.nav-pet-video');
            if (v) { v.removeAttribute('loop'); }
            petPlayByName('用鲸鱼尾巴拍打地面');   // 甩竿待鱼
            petSay('🎣 抛竿中…嘘,有耐心', 2600);
            setTimeout(function() {
                const roll = Math.random();
                if (roll < 0.42) {
                    petScoreAdd(10);
                    petPlayByName(petPickAnim(PET_POOL.eat));
                    petSay('🐟 钓到一条肥鱼!美餐一顿,+10 分', 3600);
                    petBeep('ding');
                } else if (roll < 0.62) {
                    petPlayByName('东张西望');
                    petSay('🥾 只捞到一只旧靴子…谁扔的!', 3400);
                    petBeep('pop');
                } else if (roll < 0.85) {
                    petPlayByName('拆礼物');
                    petBeep('ding');
                    const gift = Math.random();
                    if (gift < 0.4) {
                        petScoreAdd(30);
                        petSay('🎁 宝箱!里面是 30 分!', 3600);
                    } else if (gift < 0.7) {
                        petMeme();
                        petSay('🎁 宝箱里藏着一张表情包!', 3200);
                    } else {
                        petSay('🎁 宝箱里是一张藏宝图…我看看今天哪站你没逛过~', 3600);
                        setTimeout(function() { petSuggest(); }, 1200);
                    }
                } else {
                    petPlayByName('哈欠连天');
                    petSay('💨 空钩…今天鱼不咬,改天再来', 3200);
                }
                const px = parseInt(pet.style.left, 10), py = parseInt(pet.style.top, 10);
                if (!isNaN(px)) try { localStorage.setItem('navPetX', px); } catch (e) {}
                if (!isNaN(py)) try { localStorage.setItem('navPetY', py); } catch (e) {}
                petFishBusy = false;
            }, 2500 + Math.random() * 2500);
        }, 3600);
    }
    // 打个盹:三段接力(睡下 → 循环 → 起来)。睡着期间点它=叫醒,拖它=顺手叫醒再拖。
    function petSleep(auto) {
        const pet = document.getElementById('navPet');
        if (!pet || !pet._petPlayName) return;
        if (pet.dataset.sleeping === '1') return;          // 已经在睡,不重播睡下
        pet.dataset.sleeping = '1';
        pet.dataset.sleepPhase = 'entering';
        if (!auto) pet.dataset.manualSleep = '1';          // 手动打盹:动鼠标不吵醒,点它才醒
        pet._petPlayName(PET_SLEEP.start);
        const video = pet.querySelector('.nav-pet-video');
        if (video) video.removeAttribute('loop');          // 睡下只播一遍,播完在 ended 里接循环
        petSay(auto ? '没事做,我先睡一觉,动动我就醒' : '嘘…我睡一会儿,点我就醒', 2400);
        petBeep('sleep');
    }
    // 叫醒:播「起来」,播完回待机(入睡过渡中被叫醒不播起来,直接回待机 —— 与上游不变量一致)
    function petWake(quiet) {
        const pet = document.getElementById('navPet');
        if (!pet || pet.dataset.sleeping !== '1') return false;
        delete pet.dataset.manualSleep;
        if (pet.dataset.sleepPhase === 'entering') {       // 还没躺平,别播起身
            delete pet.dataset.sleepPhase;
            delete pet.dataset.sleeping;
            pet._petPlay('idle');
            if (!quiet) petSay('还没睡呢~', 1500);
            return true;
        }
        pet.dataset.sleepPhase = 'waking';
        pet._petPlayName(PET_SLEEP.end);
        const video = pet.querySelector('.nav-pet-video');
        if (video) video.removeAttribute('loop');
        if (!quiet) petSay('唔…醒了醒了', 1600);
        petBeep('greet');
        return true;
    }
    window.petSleep = petSleep;
    window.petWake = petWake;
    // 表情包:宠物身边随机展示一张 dsh-pet memes PNG,3.5 秒自动收起
    let petMemeT = null;
    function petMeme(name) {
        const pet = document.getElementById('navPet');
        if (!pet) return;
        let img = document.getElementById('navPetMeme');
        if (!img) {
            img = document.createElement('img');
            img.id = 'navPetMeme';
            img.alt = '';
            img.className = 'd-none';
            document.body.appendChild(img);
        }
        const meme = (name && PET_MEMES.indexOf(name) !== -1) ? name
            : PET_MEMES[Math.floor(Math.random() * PET_MEMES.length)];
        img.src = '/static/pet/memes/' + encodeURIComponent(meme) + '.png';
        const pr = pet.getBoundingClientRect();
        img.style.left = Math.max(8, Math.min(pr.right + 10, window.innerWidth - 200)) + 'px';
        img.style.top = Math.max(52, pr.top - 50) + 'px';
        img.classList.remove('d-none');
        clearTimeout(petMemeT);
        petMemeT = setTimeout(function() { img.classList.add('d-none'); }, 3500);
        petBeep('pop');
    }
    // ===== 页面状态联动:离开/回归 + 闲置自动打盹 + 拖卡片到宠物=一键星标 =====
    let petHideAt = null, petLastActive = Date.now();
    ['mousemove', 'click', 'keydown', 'scroll', 'touchstart'].forEach(function(t) {
        document.addEventListener(t, function(ev) {
            petLastActive = Date.now();
            const p = document.getElementById('navPet');
            if (!p || !p.dataset.sleeping) return;
            // 手动打盹只有"点它"才醒(动鼠标不算);自动打盹动一下就醒
            if (p.dataset.manualSleep === '1' && t !== 'click') return;
            // 点在宠物身上:交给它自己的 click 处理(会播「起来」三段收尾),这里不能抢先把标记擦掉
            if (t === 'click' && ev && ev.target && ev.target.closest && ev.target.closest('#navPet')) return;
            delete p.dataset.sleeping;
            delete p.dataset.sleepPhase;
            // 唤醒要真醒:只删标记的话视频还锁在睡觉循环里,要等下一分钟心跳才恢复
            if (p._petPlay) p._petPlay('idle');
        }, { passive: true, capture: true });
    });
    document.addEventListener('visibilitychange', function() {
        if (!petWanted()) return;
        if (document.hidden) { petHideAt = Date.now(); return; }
        const away = petHideAt ? Date.now() - petHideAt : 0;
        petHideAt = null;
        petWxAlarmWatch();   // 切回标签页顺手看一眼有没有新预警(P14,20 分钟节流)
        if (away > 60000 && document.getElementById('navPet')) {
            petSay('回来啦!我等了 ' + Math.min(99, Math.round(away / 60000)) + ' 分钟~', 2800);
            window.navPetState('happy');
        }
    });
    // 拖拽站点卡片到宠物 = 一键星标(与拖到目录换分类共用 $dragSrc 体系;委托到 document,桌宠关着不干扰)
    let petDragHover = false;
    document.addEventListener('dragover', function(e) {
        if (!window.navDragSrcEl || !e.target.closest || !e.target.closest('#navPet')) return;
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
        if (!petDragHover) { petDragHover = true; petSay(T('petcore.drag_star_hint', {}, '松手我就帮你星标!'), 1800); }
    });
    document.addEventListener('dragleave', function(e) {
        const to = e.relatedTarget;
        if (to && to.closest && to.closest('#navPet')) return;   // 宠物子节点之间移动不算离开
        if (e.target.closest && e.target.closest('#navPet')) petDragHover = false;
    });
    document.addEventListener('drop', function(e) {
        if (!petDragHover) { if (e.target.closest && e.target.closest('#navPet')) petDragHover = false; return; }
        e.preventDefault(); e.stopPropagation();
        petDragHover = false;
        const $src = $(window.navDragSrcEl);
        const name = String($src.attr('data-name') || T('petcore.fallback_new_site', {}, '新站点'));
        const url = String($src.attr('data-url') || '');
        const stars = new Set(navLsGet('navStars'));
        if (stars.has(url)) {
            petSay(T('petcore.star_already', {}, '它早就在星标里啦~'), 2000);
        } else {
            stars.add(url);
            navLsSet('navStars', Array.from(stars));
            if (typeof renderNavStars === 'function') renderNavStars();
            window.navPetState('happy');
            petSay(T('petcore.star_added', { name: name }, '我帮你星标了 {name}!'), 2400);
            petBeep('ding');
            petScoreAdd(3);
        }
        // 不在此处清拖拽句柄:置空会让随后的 dragend 开头 early-return,
        // .drag-src(半透明)永远留在卡上;改走 navDragMarkMoved 让 dragend 照常清理
        if (window.navDragMarkMoved) window.navDragMarkMoved();
        $('#navToc').removeClass('drag-armed');
    }, true);
    // 闲置(默认 5 分钟,可被 navPetIdleSleepMs 覆盖)自动打盹:任何活动或点它即醒
    function petIdleSleepMs() { return parseInt(window.navStorageGet('navPetIdleSleepMs'), 10) || 300000; }
    // 问候语:按时间段请安
    function petGreetText() {
        const h = new Date().getHours();
        if (h >= 5 && h < 8) return '起这么早,喝口水慢慢逛';
        if (h >= 8 && h < 11) return '早上好!今天想逛点啥';
        if (h >= 11 && h < 13) return '中午好,吃饱了再逛';
        if (h >= 13 && h < 18) return '下午好,提神继续冲';
        if (h >= 18 && h < 23) return '晚上好,夜逛模式开启';
        return '夜深了,逛完早点休息';
    }
    // ===== 养成层：心情/精力/无聊按时间衰减、互动回血；本地日期串用 getFullYear/getMonth/getDate，避免 toISOString 的 UTC 偏移 =====
    function navLocalDateStr(d) {
        d = d || new Date();
        return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2);
    }
    function petVitals() {
        let v = null;
        try { v = JSON.parse(window.navStorageGet('navPetVitals') || 'null'); } catch (e) { v = null; }
        if (!v || typeof v.mood !== 'number') v = { mood: 80, energy: 80, bored: 20, t: Date.now() };
        const mins = Math.min(720, Math.max(0, (Date.now() - (v.t || Date.now())) / 60000));
        const cl = function(x) { return Math.max(0, Math.min(100, x)); };
        v.bored = cl(v.bored + mins * 0.5);    // 挂着不动会无聊
        v.energy = cl(v.energy - mins * 0.2);  // 精力缓慢消耗
        v.mood = cl(v.mood - mins * 0.1);
        v.t = Date.now();
        return v;
    }
    function petVitalsSave(v) { v.t = Date.now(); try { localStorage.setItem('navPetVitals', JSON.stringify(v)); } catch (e) {} }
    function petBar(p) { const f = Math.round(Math.max(0, Math.min(100, p)) / 20); return '▰'.repeat(f) + '▱'.repeat(5 - f); }
    // ===== 签到与等级:互动攒积分,每 50 分升一级,升级庆祝 =====
    function petSignData() {
        let s = null;
        try { s = JSON.parse(window.navStorageGet('navPetSign') || 'null'); } catch (e) { s = null; }
        const today = navLocalDateStr();
        if (!s || typeof s.score !== 'number') s = { last: '', days: 0, score: 0 };
        if (s.last !== today) {
            const yest = navLocalDateStr(new Date(Date.now() - 86400000));
            s.days = (s.last === yest ? (s.days || 0) + 1 : 1);   // 断签归零重计
            s.last = today;
            s.score += 5;   // 每日签到 +5
            try { localStorage.setItem('navPetSign', JSON.stringify(s)); } catch (e) {}
            s.justSigned = true;
        }
        return s;
    }
    function petLevelOf(score) { return Math.floor(score / 50) + 1; }
    function petScoreAdd(delta) {
        const s = petSignData();
        const oldLv = petLevelOf(s.score);
        s.score += delta;
        try { localStorage.setItem('navPetSign', JSON.stringify(s)); } catch (e) {}
        const newLv = petLevelOf(s.score);
        if (newLv > oldLv && document.getElementById('navPet')) {
            const oldTier = PET_TIERS.reduce(function(acc, t, i) { return oldLv >= t.minLv ? i : acc; }, 0);
            const newTier = petTierIdx();
            if (newTier > oldTier) {
                // 跨形态:进化仪式(换装试色 + 播报新形态与解锁内容)
                petPlayByName('整体换装试色');
                const unlocked = PET_TIERS[newTier].pools.filter(function(k) { return PET_TIERS[oldTier].pools.indexOf(k) === -1; });
                const poolKeys = {idle: 'menu.idle', play: 'menu.play', eat: 'menu.eat', show: 'menu.perform', festival: 'menu.holiday'};
                const poolZh = {idle: '待机', play: '玩耍', eat: '吃饭', show: '表演', festival: '节日'};
                const unlockText = unlocked.length ? T('petcore.unlock_text', { names: unlocked.map(function(k) { return poolKeys[k] ? T(poolKeys[k], {}, poolZh[k]) : k; }).join('」「') }, ',解锁了「{names}」闲置动作') : '';
                petSay('✨ 进化!我现在是「' + PET_TIERS[newTier].name + '」啦(Lv.' + newLv + ')' + unlockText, 5200);
                petBeep('ding');
                const el = document.getElementById('navPet');
                if (el && el._petApplyLook) el._petApplyLook();   // 没手动改过体型时立刻长成新形态尺寸
            } else {
                window.navPetState('happy');
                petSay('🎉 升级!我现在是 Lv.' + newLv + ' 啦!', 3200);
                petBeep('ding');
            }
        }
    }
    // ===== 每日一签:每天第一次点宠物抽运势(宜/忌带导航味,附彩蛋动画) =====
    const PET_FORTUNES = [
        ['宜早睡早起,忌熬夜刷屏', '原地小憩沉眠'],
        ['宜出门走走,忌久坐不动', '原地左转奔跑'],
        ['宜多喝热水,忌贪杯冰饮', '吃冰淇淋融化'],
        ['宜整理心情,忌钻牛角尖', '哈欠连天'],
        ['宜当面沟通,忌胡乱猜疑', '东张西望'],
        ['宜把事做完,忌半途而废', '工作状态-清点归档'],
        ['宜虚心请教,忌不懂装懂', '工作状态-思考冒泡'],
        ['宜运动出汗,忌躺平一天', '踢毽子'],
        ['宜读几页书,忌刷短视频', '悠闲哼歌'],
        ['宜早做计划,忌临阵磨枪', '工作状态-原地踱步张望'],
        ['宜奖励自己一顿好的,忌将就', '涮火锅'],
        ['宜给家人打电话,忌忙到忘记', '放烟花'],
        ['宜晒晒太阳,忌闷在屋里', '蝴蝶蜜蜂环绕头顶开花'],
        ['宜穿得舒服,忌将就形象', '照镜子'],
        ['宜动手做点小事,忌只想不做', '原地专心玩魔方'],
        ['宜早点收工,忌无限加班', '超大伸懒腰'],
        ['宜开窗透气,忌空气不流通', '鲸鱼吐泡泡特效'],
        ['宜保持微笑,忌皱眉头', '点击回应-开心跃动'],
        ['宜准时吃饭,忌忙到跳过', '吃早餐'],
        ['宜少说多做,忌夸夸其谈', '撸猫']
    ];
    function petFortuneOfDay() {
        const today = navLocalDateStr();
        let f = null;
        try { f = JSON.parse(window.navStorageGet('navPetFortune') || 'null'); } catch (e) { f = null; }
        if (f && f.date === today) return f;
        const pick = PET_FORTUNES[Math.floor(Math.random() * PET_FORTUNES.length)];
        f = { date: today, text: pick[0], anim: pick[1], fresh: true };
        try { localStorage.setItem('navPetFortune', JSON.stringify(f)); } catch (e) {}
        return f;
    }
    // 喂食:随机吃饭动画 + 精力/心情回升
    function petFeed() {
        const v = petVitals();
        v.energy = Math.min(100, v.energy + 20); v.mood = Math.min(100, v.mood + 10); v.bored = Math.max(0, v.bored - 5);
        petVitalsSave(v);
        petScoreAdd(5);
        // 上游「吃白饭」玩法:跑来 → 急躁 → 期待 → 端碗吃 → 吃饭团,5 段顺序演出
        petPlaySeq(PET_BAIFAN, function() { petSay('啊呜~ 吃饱啦!', 2200); });
        petSay('开饭啦~', 1600);
        petBeep('pop');
    }
    // 状态:三围条形图卡片
    function petStatus() {
        const pet = document.getElementById('navPet');
        const b = pet && pet.querySelector('.nav-pet-bubble');
        if (!b) return;
        const v = petVitals();
        clearInterval(petTypeT); petTypeT = null;
        petBubblePrio = 0; petBubbleUntil = 0;
        clearTimeout(petBubbleT);
        b.textContent = '';
        b.classList.remove('d-none');
        b.classList.add('nav-pet-bubble-card');
        const vitalLabels = { 'petcore.vital_mood': '心情', 'petcore.vital_energy': '精力', 'petcore.vital_bored': '无聊' };
        [['petcore.vital_mood', v.mood], ['petcore.vital_energy', v.energy], ['petcore.vital_bored', v.bored]].forEach(function(pair) {
            const d = document.createElement('div');
            d.textContent = T(pair[0], {}, vitalLabels[pair[0]]) + ' ' + petBar(pair[1]) + ' ' + Math.round(pair[1]);
            b.appendChild(d);
        });
        const sign = petSignData();
        const lv = document.createElement('div');
        lv.textContent = T('petcore.level_line', { lv: petLevelOf(sign.score), tier: petTier().name, score: sign.score, days: sign.days }, '⭐ Lv.{lv} {tier} · 积分 {score} · 连签 {days} 天');
        b.appendChild(lv);
        const tip = document.createElement('div');
        tip.style.fontSize = '.78em';   // 相对气泡字号,跟着界面缩放走
        tip.style.opacity = '.7';
        tip.textContent = T('petcore.status_tip', {}, '点我逗乐,喂食回血,挂着不动会无聊');
        b.appendChild(tip);
        clearTimeout(petBubbleT);
        petPlaceBubble(b);
        petBubbleT = setTimeout(function() { b.classList.add('d-none'); b.classList.remove('nav-pet-bubble-card'); }, 6000);
        petBeep('ding');
    }
    // 节日祝福(公历节日 + 对应动画)
    const PET_FESTIVALS = {
        '01-01': ['元旦快乐!新的一年一起冲', '放烟花'],
        '02-14': ['情人节,鲸鱼也要甜甜的', '可爱宅舞'],
        '03-08': ['妇女节快乐!', '优雅女仆舞'],
        '03-12': ['植树节,种棵树吧', '凭空生花'],
        '04-01': ['愚人节,我今天说的话别全信哦', '变鸽子'],
        '05-01': ['劳动节快乐!放下活儿逛一逛', '工作状态-忙碌点按'],
        '06-01': ['儿童节快乐!永葆童心', '骑木马'],
        '09-10': ['教师节快乐!', '女仆屈膝礼仪'],
        '10-01': ['国庆快乐!放假逛起来', '放烟花'],
        '10-24': ['程序员节(1024),代码无 bug!', '写代码'],
        '10-31': ['万圣夜,要不要扮个小幽灵', '讨糖南瓜灯'],
        '12-22': ['冬至,记得吃饺子', '吃饺子'],
        '12-25': ['圣诞快乐!记得吃顿好的', '装点圣诞树']
    };
    // 农历节日:用 calendar-converter.js(lunarInfo 覆盖 1900-2100)实时换算,永不过期
    // 键 = 农历"月-日"(lMonth-lDay);除夕单独算(明天是正月初一就是今天)
    const PET_FESTIVALS_LUNAR = {
        '1-1': ['春节快乐!新年大吉', '收红包'],
        '1-15': ['元宵节,来碗汤圆', '吃汤圆'],
        '5-5': ['端午安康!', '吃粽子'],
        '7-7': ['七夕,今晚有鹊桥', '荡秋千'],
        '8-15': ['中秋快乐!赏月吃月饼', '中秋赏月吃月饼'],
        '9-9': ['重阳节,记得问候长辈', '插茱萸赏菊'],
        '12-8': ['腊八节,喝腊八粥啦', '吃腊八粥']
    };
    function petLunarFest(now) {
        if (!window.calendar || !calendar.solar2lunar) {
            // 农历库不在主链:缺库时静默触发按需加载,本轮安全降级(公历节日照常)
            if (typeof window.navLoadPetCalendar === 'function') window.navLoadPetCalendar();
            return null;
        }
        const lu = calendar.solar2lunar(now.getFullYear(), now.getMonth() + 1, now.getDate());
        if (!lu || lu === -1) return null;
        if (PET_FESTIVALS_LUNAR[lu.lMonth + '-' + lu.lDay]) return PET_FESTIVALS_LUNAR[lu.lMonth + '-' + lu.lDay];
        const tm = new Date(now.getTime() + 86400000);
        const td = calendar.solar2lunar(tm.getFullYear(), tm.getMonth() + 1, tm.getDate());
        if (td && td !== -1 && td.lMonth === 1 && td.lDay === 1) return ['今晚除夕!明天春节,提前年个吉祥', '放烟花'];
        return null;
    }
    window.petLunarFest = petLunarFest;   // 调试/测试取用
    // 逢节分类标题挂灯笼(只挂一次)
    function petLanternApply() {
        document.querySelectorAll('.nav-hub .nav-cat-title').forEach(function(t) {
            if (!t.dataset.lantern) { t.dataset.lantern = '1'; t.insertAdjacentHTML('afterbegin', '🏮 '); }
        });
    }
    // 加载问候(有"欢迎新成员"标记则优先)+ 节日祝福 + 每日一次家底速报与主动推荐
    if (window.navStorageGet('navPetGreet') !== '0') {
        setTimeout(function() {
            if (!document.getElementById('navPet')) return;
            let welcome = null;
            try { welcome = sessionStorage.getItem('navPetWelcome'); } catch (e) { welcome = null; }
            if (welcome) {
                try { sessionStorage.removeItem('navPetWelcome'); } catch (e) {}
                window.navPetState('happy');
                petSay('欢迎新伙伴 ' + welcome + ' 入住导航!', 3400);
                return;
            }
            const sd = petSignData();
            if ([7, 30, 100, 365].indexOf(sd.days) >= 0) {   // 相识纪念日
                window.navPetState('happy');
                petSay('今天是我们认识第 ' + sd.days + ' 天,纪念日快乐!', 4000);
                return;
            }
            const wd = new Date().getDay();
            if (wd === 0 || wd === 6) {   // 周末变装:播一个表演池动画 + 周末问候
                petPlayByName(petPickAnim(PET_POOL.show));
                petSay(petGreetText() + ' 周末愉快!', 3400);
                return;
            }
            petSay(petGreetText(), 3200);
        }, 1100);
        setTimeout(function() {
            if (!document.getElementById('navPet')) return;
            const now = new Date();
            const key = ('0' + (now.getMonth() + 1)).slice(-2) + '-' + ('0' + now.getDate()).slice(-2);
            const today2 = navLocalDateStr(now);
            const applyFest = function() {
                const fest = PET_FESTIVALS[key] || petLunarFest(now);
                if (fest) petLanternApply();   // 是节日:分类标题挂灯笼(先挂,祝福一天一次)
                if (!fest) return;
                if (window.navStorageGet('navPetFestDay') === today2) return;
                try { localStorage.setItem('navPetFestDay', today2); } catch (e) {}
                petSay('🎉 ' + fest[0], 4000);
                petPlayByName(fest[1]);
                petBeep('greet');
            };
            // 农历换算库按需加载:没就绪时先拉,就绪后再补算节日;拉取失败则本轮跳过,不报错
            if (!window.calendar && typeof window.navLoadPetCalendar === 'function') {
                window.navLoadPetCalendar(applyFest);
            } else {
                applyFest();
            }
        }, 4500);
        setTimeout(function() {
            const today = navLocalDateStr();
            if (!document.getElementById('navPet') || window.navStorageGet('navPetDayDone') === today) return;
            try { localStorage.setItem('navPetDayDone', today); } catch (e) {}
            const sites = document.querySelectorAll('.nav-hub [data-site-item]').length;
            const stars = navLsGet('navStars').filter(Boolean).length;
            const clicks = navLsGet('navRecent').reduce(function(a, x) { return a + (x.n || 0); }, 0);
            const sign = petSignData();
            petSay(T('petcore.daily_report', { sites: sites, stars: stars, clicks: clicks, days: sign.days, signed: sign.justSigned ? T('petcore.signed_today', {}, '(今日已签到)') : '' }, '📊 家底速报:{sites} 个站点 · 星标 {stars} · 累计打开 {clicks} 次 · 连签 {days} 天{signed}'), 4200);
            if (navLsGet('navRecent').filter(Boolean).length) {   // 没有历史不主动推荐
                setTimeout(function() { petSuggest(petGreetText() + '~'); }, 4200);
            }
        }, 7000);
    }
    // 状态联动入口(蒸馏 dsh-pet 的会话状态演出):页面任务可通过
    // navPetState('work'|'happy'|'idle') 驱动宠物换装对应动画
    window.navPetState = function(state) {
        const pet = document.getElementById('navPet');
        if (!pet || !pet._petPlayName) return;
        delete pet.dataset.sleeping;      // 任务演出把打盹的也叫醒
        delete pet.dataset.manualSleep;
        delete pet.dataset.sleepPhase;    // 残留的「睡下/起身」阶段会把下一条动画的 ended 又拐回睡循环
        delete pet.dataset.seqPlaying;
        petSeq = null;
        if (state === 'work') pet._petPlay('work');
        else if (state === 'happy') pet._petPlay('happy');
        else if (state === 'fail') pet._petPlayName('工作状态-垂头叹气冒汗');   // 任务失败演出
        else pet._petPlay('idle');
    };
    window.navPetWork = function() {           // 兼容入口:等同 navPetState('work')
        window.navPetState('work');
    };
    // ===== 命令表情(蒸馏 dsh-pet command-faces)=====
    // 在 AI 输入框里打 /笑 这类指令,直接触发动作或表情,不发网络请求。
    const PET_COMMANDS = {
        '/笑': ['点击回应-挠痒咯咯笑', '嘿嘿~'],
        '/气': ['点击回应-傲娇生气', '哼!'],
        '/惊': ['被吓一跳', '吓我一跳!'],
        '/羞': ['点击回应-害羞惊讶', '哎呀…'],
        '/挥': ['点击回应-元气挥手', '嗨~'],
        '/舞': ['轻快摇摆舞', '看我的!'],
        '/懒': ['超大伸懒腰', '伸个懒腰~'],
        '/照镜': ['照镜子', '今天也很可爱'],
        '/睡': ['@sleep', '睡一会儿'],
        '/吃': ['@feed', '开饭!'],
        '/白饭': ['@baifan', '吃白饭!']
    };
    function petCommand(text) {
        const t = String(text || '').trim();
        if (t === '/help' || t === '/?' || t === '/指令') {
            petSay(T('petcore.cmd_list', { list: Object.keys(PET_COMMANDS).join(' ') }, '指令: {list}(直接打字发送即可)'), 7000, PET_BUBBLE_PRIO.work);
            return true;
        }
        const cmd = PET_COMMANDS[t];
        if (!cmd) return false;
        if (cmd[0] === '@sleep') petSleep(false);
        else if (cmd[0] === '@feed') petFeed();
        else if (cmd[0] === '@baifan') { if (window.petBaifanStart) window.petBaifanStart(); }
        else { petPlayByName(cmd[0]); petSay(cmd[1], 1800, PET_BUBBLE_PRIO.balance); }
        petBeep('pop');
        return true;
    }
    window.petCommand = petCommand;
    window.petBubblePrio = PET_BUBBLE_PRIO;
    window.petSpeak = petSpeak;   // 通知/语音通道共用(nav-sites.js 的 petNotify 会调)
    window.navPetSay = petSay;
    window.petIdlePoolNames = petIdlePoolNames;   // 形态解锁的闲置池(调试/测试取用)                 // 导航任务完成时可冒一句(如测活结束)
    // 双击:报家底(委托到 document,开关重挂后依然有效)
    document.addEventListener('dblclick', function(e) {
        if (e.target.closest('#navPet')) {
            const pet = document.getElementById('navPet');
            if (pet && pet._aiOpenTimer) { clearTimeout(pet._aiOpenTimer); pet._aiOpenTimer = null; }
            petStats();
        }
    });
    // ===== 右键菜单(蒸馏 dsh-pet:动作点播/说话/回初始位/设置)——外观复用 .dropdown-menu 主题 =====
    const petMenu = document.createElement('div');
    petMenu.id = 'navPetMenu';
    petMenu.className = 'dropdown-menu';
    petMenu.style.display = 'none';
    const petMenuItem = (action, label, extra) =>
        '<div class="dropdown-item" data-pet-action="' + action + '"' + (extra ? ' ' + extra : '') + '>' + label + '</div>';
    // 2026-11-07 菜单收口:原来 24 项平铺、高度 800px+,超过一屏。现在顶层只留
    // 4 个高频动作 + 4 个分组子菜单;子菜单悬停/点击展开,右侧越界时向左翻。
    const petSub = (label, items) =>
        '<div class="pet-sub">' +
        '<div class="dropdown-item pet-sub-toggle">' + label + '</div>' +
        '<div class="pet-sub-list">' + items + '</div></div>';
    petMenu.innerHTML =
        petMenuItem('random', T('tip.surprise-me', {}, '🎲 随机来一个')) +
        petMenuItem('actions', T('tip.request-an-action', {}, '🎬 动作点播…')) +
        petMenuItem('feed', T('tip.feed', {}, '🍚 喂食')) +
        petMenuItem('status', T('tip.status', {}, '❤️ 状态')) +
        '<div class="pet-menu-divider"></div>' +
        petSub(T('tip.perform-sound', {}, '🎭 演出与声音'),
            petMenuItem('meme', T('tip.send-a-sticker', {}, '🖼 来张表情包')) +
            petMenuItem('noise-wave', T('tip.waves', {}, '🌊 海浪声'), 'id="navPetNoiseWave"') +
            petMenuItem('noise-rain', T('tip.rain', {}, '🌧 雨声'), 'id="navPetNoiseRain"') +
            petMenuItem('whisper', T('petcore.menu_whisper_on', {}, '🔕 碎碎念：开'), 'id="navPetWhisperItem"') +
            petMenuItem('notifytest', T('tip.test-notification', {}, '🔔 通知测试')) +
            petMenuItem('cmdhelp', T('tip.command-list', {}, '⌨️ 指令列表'))) +
        petSub(T('petcore.sub_interact', {}, '🧸 互动与聊天'),
            petMenuItem('home', T('petcore.menu_home', {}, '🏠 回初始位')) +
            petMenuItem('walk', T('petcore.menu_walk', {}, '🚶 散步一会儿')) +
            petMenuItem('baifan', T('petcore.menu_baifan', {}, '🍱 吃白饭（玩法）')) +
            petMenuItem('sleep', T('petcore.menu_sleep', {}, '😴 打个盹')) +
            petMenuItem('say', T('petcore.menu_say', {}, '💬 说一句')) +
            petMenuItem('aichat', T('petcore.menu_aichat', {}, '💬 快捷问答…')) +
            petMenuItem('chatwin', T('petcore.menu_chatwin', {}, '💬 聊天窗口…')) +
            (window.NAV_GUEST_MODE ? petMenuItem('localai', T('petcore.menu_localai', {}, '🔑 自带 Key 对话')) : '') +
            petMenuItem('fish', T('petcore.menu_fish', {}, '🎣 钓鱼'))) +
        petSub(T('petcore.sub_helper', {}, '🧭 导航帮手'),
            petMenuItem('suggest', T('petcore.menu_suggest', {}, '💡 帮我推荐站点')) +
            petMenuItem('openstar', T('petcore.menu_openstar', {}, '🎲 随机开个星标')) +
            petMenuItem('blindbox', T('petcore.menu_blindbox', {}, '🎁 开个盲盒')) +
            petMenuItem('basket', T('petcore.menu_basket', {}, '🧺 死链篮…'), 'id="navPetBasketItem"') +
            petMenuItem('shop', T('petcore.menu_shop', {}, '🛒 积分商店…')) +
            petMenuItem('weather', T('petcore.menu_weather', {}, '🌤 问问天气')) +
            petMenuItem('dailyen', T('petcore.menu_dailyen', {}, '📖 每日英语')) +
            petMenuItem('balance', T('petcore.menu_balance', {}, '💰 查看余额（AI）'), 'id="navPetBalanceItem"') +
            petMenuItem('stats', T('petcore.menu_stats', {}, '📊 报家底'))) +
        // 2026-11-24 按用户口径:设置不再走二级子菜单 —— 顶层「设置」点一下直接开宠物设置窗;
        // 回初始位/碎碎念/隐藏桌宠原来挤在这个二级里,分别归到互动与聊天、演出与声音、顶层末项。
        petMenuItem('settings', T('petcore.menu_settings', {}, '⚙️ 设置')) +
        petMenuItem('off', T('petcore.menu_off', {}, '👋 再见（隐藏桌宠）'));
    document.body.appendChild(petMenu);
    function petMenuShow(x, y) {
        petMenu.style.display = 'block';
        petMenu.scrollTop = 0;
        petMenu.style.left = '0px'; petMenu.style.top = '0px';   // 先归零再量尺寸,防屏幕边缘量出负溢出
        const r = petMenu.getBoundingClientRect();
        petMenu.style.left = Math.max(4, Math.min(x, window.innerWidth - r.width - 8)) + 'px';
        petMenu.style.top = Math.max(48, Math.min(y, window.innerHeight - r.height - 8)) + 'px';
        const wi = document.getElementById('navPetWhisperItem');
        if (wi) wi.textContent = window.navStorageGet('navPetWhisper') === '0' ? T('petcore.menu_whisper_off', {}, '💬 碎碎念：已关') : T('petcore.menu_whisper_on', {}, '🔕 碎碎念：开');
        const bi = document.getElementById('navPetBalanceItem');
        if (bi) bi.style.display = (window.NavPetAi && window.NavPetAi.isReady && window.NavPetAi.isReady()) ? '' : 'none';   // 未接 AI 直接不显示(用户要求)
        const nw = document.getElementById('navPetNoiseWave'), nr = document.getElementById('navPetNoiseRain');
        if (nw) nw.textContent = petNoiseMenuLabel('wave');
        if (nr) nr.textContent = petNoiseMenuLabel('rain');
    }
    function petMenuHide() {
        petMenu.style.display = 'none';
        petMenu.scrollTop = 0;
        petMenu.querySelectorAll('.pet-sub.open').forEach(el => el.classList.remove('open'));
    }

    // 子菜单:悬停展开(桌面)、点击也能钉住(触控板/笔记本),右侧空间不够就向左翻
    function petSubOpen(sub) {
        petMenu.querySelectorAll('.pet-sub.open').forEach(el => { if (el !== sub) el.classList.remove('open'); });
        sub.classList.remove('flip');
        const list = sub.querySelector('.pet-sub-list');
        if (!list) return;
        // 每次展开先复位,避免上一次的位移/限高残留
        list.style.marginTop = '';
        list.style.maxHeight = '';
        list.style.overflowY = '';
        sub.classList.add('open');

        // 2026-12-21 修复移动端触屏点子菜单误触:手机/触屏下子菜单是菜单内联展开(position:static)。
        // 这里绝不能再做负 margin 上移——列表会盖住手指刚点的父项,浏览器随后的 mousedown/click
        // 按新布局命中到列表里的另一项,实测点「导航帮手」会直接触发「问问天气」。
        // 改为把整个菜单往上挪到视口内、必要时只滚菜单自身,并让新展开的列表滚进可视区。
        if (getComputedStyle(list).position === 'static') {
            const mr = petMenu.getBoundingClientRect();
            if (mr.bottom > window.innerHeight - 8) {
                petMenu.style.top = Math.max(48, window.innerHeight - 8 - mr.height) + 'px';
            }
            const mr2 = petMenu.getBoundingClientRect(), lr = list.getBoundingClientRect();
            if (lr.bottom > mr2.bottom - 4) petMenu.scrollTop += lr.bottom - mr2.bottom + 8;
            return;
        }

        // 横向:右侧空间不够就向左翻
        let r = list.getBoundingClientRect();
        if (r.right > window.innerWidth - 8) {
            sub.classList.add('flip');
            r = list.getBoundingClientRect();
        }
        // 纵向:菜单贴着屏幕底部时(桌宠就住在右下角),子菜单会伸到视口外。
        // 先整体上移;上移到底还不够,再限高 + 内部滚动 —— 保证每一项都点得到。
        const overflow = r.bottom - (window.innerHeight - 8);
        if (overflow > 0) {
            const shift = Math.max(0, Math.min(overflow, r.top - 8));
            if (shift > 0) list.style.marginTop = -shift + 'px';
            const remaining = r.bottom - shift - (window.innerHeight - 8);
            if (remaining > 0) {
                list.style.maxHeight = Math.max(120, r.height - remaining) + 'px';
                list.style.overflowY = 'auto';
            }
        }
    }
    function petMenuShowRefreshNoise() {
        const nw = document.getElementById('navPetNoiseWave'), nr = document.getElementById('navPetNoiseRain');
        if (nw) nw.textContent = petNoiseMenuLabel('wave');
        if (nr) nr.textContent = petNoiseMenuLabel('rain');
    }
    function petPlayByName(name) {
        const pet = document.getElementById('navPet');
        if (pet && pet._petPlayName) {
            delete pet.dataset.sleeping;      // 任何点播都会叫醒
            delete pet.dataset.manualSleep;
            delete pet.dataset.sleepPhase;
            delete pet.dataset.seqPlaying;    // 手动点播打断多段演出
            petSeq = null;
            pet._petPlayName(name);
        }
    }
    // 顺序播放:names 依序播完一段接一段(onDone 在最后一段播完时回调)
    function petPlaySeq(names, onDone) {
        const pet = document.getElementById('navPet');
        if (!pet || !pet._petPlayName || !names || !names.length) return;
        delete pet.dataset.sleeping;
        delete pet.dataset.manualSleep;
        delete pet.dataset.sleepPhase;
        petSeq = { names: names.slice(), onDone: onDone || null };
        pet.dataset.seqPlaying = '1';
        pet._petPlayName(petSeq.names.shift());
    }
    function petMenuRun(action) {
        if (action === 'random') {
            petPlayByName(PET_FUN[Math.floor(Math.random() * PET_FUN.length)]);
        } else if (action === 'actions') {
            bootstrap.Modal.getOrCreateInstance(petActModal).show();
        } else if (action === 'settings') {
            if (window.petOpenSettings) window.petOpenSettings();
        } else if (action === 'walk') {
            petWalk();
        } else if (action === 'sleep') {
            petSleep();
        } else if (action === 'feed') {
            petFeed();
        } else if (action === 'baifan') {
            if (window.petBaifanStart) window.petBaifanStart();
        } else if (action === 'status') {
            petStatus();
        } else if (action === 'meme') {
            petMeme();
        } else if (action === 'suggest') {
            petSuggest();
        } else if (action === 'openstar') {
            const stars = navLsGet('navStars').filter(Boolean);
            if (!stars.length) { petSay(T('petcore.star_empty', {}, '星标还是空的,拖张卡片给我就行~'), 2400); return; }
            const url = stars[Math.floor(Math.random() * stars.length)];
            const info = navCardInfo(url) || { name: url, url: url };
            petOpenUrl(info.url);
            window.navPetState('happy');
            petSay(T('petcore.star_open', { name: info.name }, '翻开星标:「{name}」!'), 2200);
        } else if (action === 'blindbox') {
            const cards = [...document.querySelectorAll('.nav-hub [data-site-item][data-url]')];
            if (!cards.length) { petSay(T('petcore.box_empty', {}, '页面上没有站点卡片可开盲盒~'), 2400); return; }
            const recentUrls = {};
            navLsGet('navRecent').slice(0, 5).forEach(function(x) { recentUrls[x.url] = 1; });
            const pool = cards.filter(function(c) { return !recentUrls[String(c.getAttribute('data-url'))]; });
            const src2 = pool.length ? pool : cards;
            const pick = src2[Math.floor(Math.random() * src2.length)];
            const bname = String(pick.getAttribute('data-name') || T('petcore.fallback_mystery', {}, '神秘站点'));
            petOpenUrl(String(pick.getAttribute('data-url')));
            window.navPetState('happy');
            petSay(T('petcore.box_open', { name: bname }, '🎁 盲盒开出:「{name}」!'), 2400);
        } else if (action === 'basket') {
            if (window.NAV_GUEST_MODE && window.navGuestBasket) window.navGuestBasket.open();
            else if (window.navBasketOpen) window.navBasketOpen('basket');
        } else if (action === 'shop') {
            petShopOpen();
        } else if (action === 'noise-wave' || action === 'noise-rain') {
            const kind = action === 'noise-wave' ? 'wave' : 'rain';
            if (petNoiseKind === kind) { petNoiseStop(); petSay(T('petcore.noise_stop', {}, '白噪音停了,安静会儿'), 2000); }
            else if (petNoiseStart(kind)) { petSay(kind === 'wave' ? T('petcore.noise_on_wave', {}, '🌊 海浪声响起,陪你干活') : T('petcore.noise_on_rain', {}, '🌧 雨声淅沥,陪你干活'), 2600); }
            petMenuShowRefreshNoise();
        } else if (action === 'fish') {
            petFish();
        } else if (action === 'weather') {
            petWeather();
            petWeatherCardOpen();   // 气泡照常说,同时开天气卡片(七日高低温带 / 24 小时 / 日出日落)
        } else if (action === 'dailyen') {
            petDailyEn();
        } else if (action === 'say') {
            petSay();
        } else if (action === 'notifytest') {
            const r = petNotify(T('petai.chat_title', {}, '小鲸鱼'), T('petcore.notify_ok', {}, '通知通道正常,可以在这儿叫我啦'));
            if (r === 'pending') petSay(T('petcore.notify_pending', {}, '浏览器问你要通知权限,点允许就行~'), 4000, PET_BUBBLE_PRIO.work);
            else if (r === 'off') petSay(T('petcore.notify_off', {}, '先去设置勾上「任务完成系统通知」,我才能弹到桌面~'), 4200, PET_BUBBLE_PRIO.work);
            else if (r === 'denied') petSay(T('petcore.notify_denied', {}, '浏览器把通知权限拒了,去地址栏左边改一下~'), 4200, PET_BUBBLE_PRIO.work);
        } else if (action === 'cmdhelp') {
            petCommand('/help');
        } else if (action === 'aichat') {
            setTimeout(function() { navPetAiOpen('petAiQuickOpen'); }, 0);   // 避开本次 click 冒泡:点外关闭监听会把刚开的气泡立刻关掉
        } else if (action === 'chatwin') {
            setTimeout(function() { navPetAiOpen('petAiChatOpen', 'window'); }, 0);
        } else if (action === 'localai') {
            if (window.openGuestLocalAiPanel) window.openGuestLocalAiPanel();
        } else if (action === 'balance') {
            navPetAiOpen('petAiBalance');
        } else if (action === 'stats') {
            if (window.NAV_GUEST_MODE && window.navGuestStatsOpen) window.navGuestStatsOpen();
            else petStats();
        } else if (action === 'home') {
            const pet = document.getElementById('navPet');
            if (pet) {
                const hy = Math.round(window.innerHeight * 0.72);
                pet.style.left = '28px'; pet.style.top = hy + 'px';
                try { localStorage.setItem('navPetX', 28); } catch (e) {} try { localStorage.setItem('navPetY', hy); } catch (e) {}
                petSay(T('petcore.home_ok', {}, '回家咯~'), 1800);
                petBeep('ding');
            }
        } else if (action === 'whisper') {
            const off = window.navStorageGet('navPetWhisper') === '0';
            try { localStorage.setItem('navPetWhisper', off ? '1' : '0'); } catch (e) {}
            petSay(off ? T('petcore.whisper_on_msg', {}, '好耶,我又可以说话啦') : T('petcore.whisper_off_msg', {}, '好吧,我闭嘴'), 2000);
        } else if (action === 'off') {
            const cb = document.getElementById('setPetOn');
            if (cb) { cb.checked = false; cb.dispatchEvent(new Event('change', { bubbles: true })); }
        }
    }
    // ===== 积分商店：纯本机零 AI；navPetShop = {spent, gold, hats, rare}，可用积分 = 累计 score - spent，消费不减等级 =====
    const PET_SHOP_ITEMS = [
        {key: 'gold', kind: 'toggle', nameKey: 'petcore.shop_gold_name', name: '✨ 金色体色', descKey: 'petcore.shop_gold_desc', desc: '给小鲸鱼镀一层金(纯滤镜,不换素材)', price: 300},
        {key: 'hat:🧢', kind: 'hat', nameKey: 'petcore.shop_cap_name', name: '🧢 棒球帽', descKey: 'petcore.shop_cap_desc', desc: '休闲风', price: 150},
        {key: 'hat:🎓', kind: 'hat', nameKey: 'petcore.shop_grad_name', name: '🎓 学士帽', descKey: 'petcore.shop_grad_desc', desc: '学霸风', price: 200},
        {key: 'hat:🎩', kind: 'hat', nameKey: 'petcore.shop_top_name', name: '🎩 礼帽', descKey: 'petcore.shop_top_desc', desc: '绅士风', price: 300},
        {key: 'hat:👑', kind: 'hat', nameKey: 'petcore.shop_crown_name', name: '👑 皇冠', descKey: 'petcore.shop_crown_desc', desc: '传奇鲸标配', price: 500},
        {key: 'rare', kind: 'toggle', nameKey: 'petcore.shop_rare_name', name: '🎬 稀有动作包', descKey: 'petcore.shop_rare_desc', desc: '动作点播弹窗解锁「✨ 稀有」组(蓝鲸现世/凭空生花/扑克魔术/鲸鱼吐泡泡)', price: 800}
    ];
    function petShopData() {
        let s = null;
        try { s = JSON.parse(window.navStorageGet('navPetShop') || 'null'); } catch (e) { s = null; }
        if (!s || typeof s !== 'object') s = {spent: 0, gold: false, hats: [], rare: false};
        if (typeof s.spent !== 'number') s.spent = 0;
        if (!Array.isArray(s.hats)) s.hats = [];
        return s;
    }
    function petShopSave(s) { try { localStorage.setItem('navPetShop', JSON.stringify(s)); } catch (e) {} }
    function petShopAfford() { return Math.max(0, petSignData().score - petShopData().spent); }
    function petShopOwned(s, key) {
        if (key === 'gold') return !!s.gold;
        if (key === 'rare') return !!s.rare;
        return s.hats.indexOf(key.slice(4)) !== -1;   // hat:🧢 → 🧢
    }
    // 应用商店外观:金色滤镜 + 帽子(挂在 #navPet 顶上,随体型缩放)
    function petApplyShopLook() {
        const pet = document.getElementById('navPet');
        if (!pet) return;
        const video = pet.querySelector('.nav-pet-video');
        if (video) video.style.filter = petShopData().gold ? 'sepia(.45) saturate(1.55) hue-rotate(-12deg) brightness(1.06)' : '';
        let hat = pet.querySelector('.nav-pet-hat');
        const emoji = window.navStorageGet('navPetHat') || '';
        if (emoji && !hat) {
            hat = document.createElement('span');
            hat.className = 'nav-pet-hat';
            pet.appendChild(hat);
        }
        if (hat) hat.textContent = emoji;
    }
    let petShopModal = null;
    function petShopRender() {
        if (!petShopModal) return;
        petShopModal.querySelector('#navPetShopPts').textContent = petShopAfford();
        const s = petShopData();
        petShopModal.querySelector('#navPetShopList').innerHTML = PET_SHOP_ITEMS.map(function(it, i) {
            const owned = petShopOwned(s, it.key);
            let op;
            if (it.kind === 'hat') {
                const equipped = (window.navStorageGet('navPetHat') || '') === it.key.slice(4);
                op = owned
                    ? '<button class="btn btn-sm ' + (equipped ? 'btn-success' : 'btn-outline-success') + ' py-0 px-2" data-shop-equip="' + i + '">' + (equipped ? T('petcore.shop_worn', {}, '戴着') : T('petcore.shop_equip', {}, '戴上')) + '</button>'
                    : '<button class="btn btn-sm btn-primary py-0 px-2" data-shop-buy="' + i + '">' + T('petcore.shop_buy', { n: it.price }, '买 {n}') + '</button>';
            } else {
                op = owned
                    ? '<button class="btn btn-sm btn-success py-0 px-2" data-shop-equip="' + i + '">' + (s[it.key] ? T('petcore.shop_on', {}, '已启用(点关)') : T('petcore.shop_owned', {}, '已购(点开)')) + '</button>'
                    : '<button class="btn btn-sm btn-primary py-0 px-2" data-shop-buy="' + i + '">' + T('petcore.shop_buy', { n: it.price }, '买 {n}') + '</button>';
            }
            return '<div class="d-flex align-items-center gap-2 py-1 border-bottom">' +
                '<div class="flex-grow-1 min-w-0"><div class="small fw-bold">' + T(it.nameKey, {}, it.name) + ' <span class="text-muted fw-normal">' + T('petcore.shop_price', { n: it.price }, '{n} 分') + '</span></div>' +
                '<div class="text-muted" style="font-size:.72rem">' + T(it.descKey, {}, it.desc) + '</div></div>' + op + '</div>';
        }).join('');
    }
    function petShopOpen() {
        if (!petShopModal) { petShopBuild(); }
        petShopRender();
        bootstrap.Modal.getOrCreateInstance(petShopModal).show();
    }
    function petShopBuild() {
        petShopModal = document.createElement('div');
        petShopModal.id = 'navPetShopModal';
        petShopModal.className = 'modal';
        petShopModal.tabIndex = -1;
        petShopModal.innerHTML =
            '<div class="modal-dialog modal-sm modal-dialog-centered"><div class="modal-content">' +
            '<div class="modal-header"><h6 class="modal-title">' + T('petcore.shop_title', {}, '🛒 积分商店') + ' <span class="badge bg-success ms-1">' + T('petcore.shop_pts', {}, '可用 <span id="navPetShopPts">0</span> 分') + '</span></h6>' +
            '<button type="button" class="btn-close" data-bs-dismiss="modal"></button></div>' +
            '<div class="modal-body" style="max-height:60vh;overflow-y:auto"><div id="navPetShopList"></div>' +
            '<div class="form-text mt-2">' + T('petcore.shop_source', {}, '积分来源:签到/互动/喂食/开站/星标;消费不减等级,放心花。') + '</div>' +
            '</div></div></div>';
        document.body.appendChild(petShopModal);
        petShopModal.addEventListener('click', function(e) {
            const buy = e.target.closest('[data-shop-buy]');
            const equip = e.target.closest('[data-shop-equip]');
            if (buy) petShopBuy(parseInt(buy.getAttribute('data-shop-buy'), 10));
            else if (equip) petShopEquip(parseInt(equip.getAttribute('data-shop-equip'), 10));
        });
    }
    function petShopBuy(i) {
        const it = PET_SHOP_ITEMS[i];
        const s = petShopData();
        if (petShopOwned(s, it.key)) return;
        if (petShopAfford() < it.price) {
            petSay(T('petcore.shop_not_enough', { n: it.price - petShopAfford() }, '积分还差 {n} 分…多摸摸我攒攒~'), 3200);
            petBeep('pick');
            return;
        }
        s.spent += it.price;
        if (it.key === 'gold') s.gold = true;
        else if (it.key === 'rare') s.rare = true;
        else s.hats.push(it.key.slice(4));
        petShopSave(s);
        petShopEquip(i, true);   // 买完即戴上/启用(不反转开关)
        window.navPetState('happy');
        petSay(T('petcore.shop_bought', { name: T(it.nameKey, {}, it.name), n: it.price }, '🎉 买下「{name}」!花掉 {n} 分'), 3200);
        petBeep('ding');
    }
    function petShopEquip(i, fromBuy) {
        const it = PET_SHOP_ITEMS[i];
        const s = petShopData();
        if (!petShopOwned(s, it.key)) return;
        if (it.kind === 'hat') {
            const emoji = it.key.slice(4);
            try { localStorage.setItem('navPetHat', (window.navStorageGet('navPetHat') || '') === emoji ? '' : emoji); } catch (e) {}
            petApplyShopLook();
            petSay(window.navStorageGet('navPetHat') ? T('petcore.hat_on', {}, '好看吗?这是我新买的帽子~') : T('petcore.hat_off', {}, '帽子摘下来了'), 2200);
        } else {
            s[it.key] = fromBuy ? true : !s[it.key];   // 购买路径:直接启用;点按路径:开关切换
            petShopSave(s);
            petApplyShopLook();
            if (it.key === 'rare') { petActRenderGroups(); petSay(s.rare ? T('petcore.rare_on', {}, '稀有动作已解锁,去动作点播看「✨ 稀有」组!') : T('petcore.rare_off', {}, '稀有动作包已收起'), 3000); }
        }
        petShopRender();
    }
    // ===== 动作点播弹窗(动作类整合进弹窗,菜单只留常用项——用户要求) =====
    function petModalGroup(title, names) {
        return '<div class="pet-menu-group">' + title + '</div>' +
            '<div class="d-flex flex-wrap gap-1 mb-2">' +
            names.map(function(n) {
                return '<button type="button" class="btn btn-outline-secondary btn-sm" data-pet-play="' + n + '">' + n + '</button>';
            }).join('') + '</div>';
    }
    const petActModal = document.createElement('div');
    petActModal.id = 'navPetActionsModal';
    petActModal.className = 'modal';
    petActModal.tabIndex = -1;
    petActModal.innerHTML =
        '<div class="modal-dialog modal-sm modal-dialog-centered"><div class="modal-content">' +
        '<div class="modal-header"><h6 class="modal-title">' + T('petcore.act_title', { n: PET_FUN.length }, '🎬 动作点播({n}+ 个)') + '</h6>' +
        '<button type="button" class="btn-close" data-bs-dismiss="modal" aria-label="' + T('card.close', {}, '关闭') + '"></button></div>' +
        '<div class="modal-body" style="max-height:62vh;overflow-y:auto;"><div id="navPetActGroups"></div>' +
        '</div></div></div>';
    // 分组可重建:稀有动作包买到的当刻就要出现在点播弹窗里(不能只在加载时算一次)
    function petActRenderGroups() {
        petActModal.querySelector('#navPetActGroups').innerHTML =
            PET_GROUPS.map(function(g) { return petModalGroup(T(g[0], {}, g[1]), g[2]); }).join('') +
            (petShopData().rare ? petModalGroup(T('petcore.rare_group', {}, '✨ 稀有(已解锁)'), PET_RARE) : '');
    }
    petActRenderGroups();
    document.body.appendChild(petActModal);
    petActModal.addEventListener('click', function(e) {
        const btn = e.target.closest('[data-pet-play]');
        if (!btn) return;
        petPlayByName(btn.getAttribute('data-pet-play'));
        bootstrap.Modal.getOrCreateInstance(petActModal).hide();
        petSay('好嘞~', 1500);
    });
    // ===== 宠物设置弹窗(蒸馏 desk-llm-pet 可视化设置:大小/透明度实时预览) =====
    const petSetModal = document.createElement('div');
    petSetModal.id = 'navPetSettingsModal';
    petSetModal.className = 'modal';
    petSetModal.tabIndex = -1;
    // 兼容层读到这两个标记后:不释放 max-width,拖拽时整窗留在视口内。
    petSetModal.setAttribute('data-keep-max-width', '1');
    petSetModal.setAttribute('data-keep-in-viewport', '1');
    // 设置窗用自带的 .nav-pet-resize-grip 调宽度；别再让 nav-modal-move 在同一个角叠一个 .nav-resize-corner(2026-12-26)
    petSetModal.setAttribute('data-no-resize', '1');
    petSetModal.innerHTML =
        '<div class="modal-dialog modal-sm modal-dialog-centered"><div class="modal-content">' +
        '<div class="modal-header"><h6 class="modal-title">' + T('settings.pet-settings-2', {}, '宠物设置') + '</h6>' +
        '<button type="button" class="btn-close" data-bs-dismiss="modal" aria-label="' + T('card.close', {}, '关闭') + '"></button></div>' +
        // 设置弹窗按用途分 3 组页签，保留 6 个原子 pane ID；切换走垫片 data-bs-toggle="tab" 委托，
        // 不 new Tab 实例；页签不加 fade（兼容层 .tab-content>.fade 默认 opacity:0，漏 show 会整页空白）。
        '<div class="modal-body">' +
        '<div class="nav-pet-set-tabs" role="tablist">' +
        '<button type="button" class="btn btn-sm btn-outline-secondary active" data-bs-toggle="tab" data-bs-target="#petPaneStyle" role="tab" aria-selected="true"><i class="fas fa-palette me-1"></i>' + T('petcore.tab_style', {}, '外观与互动') + '</button>' +
        '<button type="button" class="btn btn-sm btn-outline-secondary" data-bs-toggle="tab" data-bs-target="#petPaneChatAll" role="tab" aria-selected="false" title="' + T('petcore.tab_chat_title', {}, '💬 聊天与声音') + '"><i class="fas fa-comment-dots me-1"></i>' + T('petcore.tab_chat', {}, '聊天与声音') + '</button>' +
        '<button type="button" class="btn btn-sm btn-outline-secondary" data-bs-toggle="tab" data-bs-target="#petPaneInfo" role="tab" aria-selected="false"><i class="fas fa-bell me-1"></i>' + T('petcore.tab_info', {}, '提醒与天气') + '</button>' +
        '</div>' +
        '<div class="tab-content">' +
        /* ① 外观:体型 / 透明度 / 气泡大小 —— 都是「看起来怎样」 */
        '<div class="tab-pane nav-pet-set-pane active" id="petPaneStyle" role="tabpanel">' +
        '<div class="nav-pet-set-sub">' + T('quick.appearance', {}, '外观') + '</div>' +
        '<div id="petPaneLook">' +
        '<label class="form-label d-flex justify-content-between">' + T('petcore.set_size', {}, '大小') + ' <span id="navPetSizeV"></span></label>' +
        '<input type="range" class="form-range" id="navPetSizeR" min="64" max="448" step="8">' +
        '<label class="form-label d-flex justify-content-between">' + T('petcore.set_opacity', {}, '透明度') + ' <span id="navPetOpacityV"></span></label>' +
        '<input type="range" class="form-range" id="navPetOpacityR" min="40" max="100" step="5">' +
        '<label class="form-label d-flex justify-content-between mt-2">' + T('petcore.set_bubble', {}, '气泡缩放') + ' <span id="navPetBubbleV"></span></label>' +
        '<input type="range" class="form-range" id="navPetBubbleR" min="60" max="160" step="10">' +
        '<label class="form-label d-flex justify-content-between mt-2">' + T('petcore.set_uiscale', {}, '界面字号') + ' <span id="navPetUiScaleV"></span></label>' +
        '<select class="form-select form-select-sm" id="navPetUiScaleSel">' +
        '<option value="auto">' + T('petcore.uiscale_auto', {}, '自动（按屏幕分辨率）') + '</option><option value="1">100%</option>' +
        '<option value="1.15">115%</option><option value="1.3">130%</option><option value="1.5">150%</option></select>' +
        '<label class="form-label d-flex justify-content-between mt-2">' + T('petcore.set_speed', {}, '播放速度') + ' <span id="navPetSpeedV"></span></label>' +
        '<input type="range" class="form-range" id="navPetSpeedR" min="50" max="200" step="10">' +
        '</div>' +
        /* ② 互动:说话频率 / 动作节奏 / 活动范围 —— 都是「它自己会干什么」 */
        '<div class="nav-pet-set-sub">' + T('petcore.sub_interact2', {}, '互动') + '</div>' +
        '<div id="petPaneAct">' +
        '<label class="form-label" for="navPetToneSel">' + T('petcore.set_tone', {}, '语气程度') + '</label>' +
        '<select class="form-select form-select-sm" id="navPetToneSel">' +
        '<option value="quiet">' + T('petcore.tone_quiet', {}, '安静（少说话少动）') + '</option><option value="std">' + T('menu.standard', {}, '标准') + '</option>' +
        '<option value="lively">' + T('petcore.tone_lively', {}, '活泼（话痨 + 爱动）') + '</option></select>' +
        '<label class="form-label mt-2" for="navPetWhisperSel">' + T('petcore.set_whisper_freq', {}, '碎碎念频率') + '</label>' +
        '<select class="form-select form-select-sm" id="navPetWhisperSel">' +
        '<option value="0">' + T('card.close', {}, '关闭') + '</option><option value="5">' + T('menu.every-5-minutes', {}, '每 5 分钟') + '</option>' +
        '<option value="15">' + T('petcore.every_15', {}, '每 15 分钟') + '</option><option value="30">' + T('petcore.every_30', {}, '每 30 分钟') + '</option>' +
        '<option value="60">' + T('petcore.every_60', {}, '每 60 分钟') + '</option></select>' +
        '<label class="form-label mt-2" for="navPetIdleSel">' + T('petcore.set_idle_gap', {}, '闲置动作间隔') + '</label>' +
        '<select class="form-select form-select-sm" id="navPetIdleSel">' +
        '<option value="1">' + T('petcore.every_1', {}, '每 1 分钟') + '</option><option value="3">' + T('petcore.every_3', {}, '每 3 分钟') + '</option>' +
        '<option value="5">' + T('menu.every-5-minutes', {}, '每 5 分钟') + '</option><option value="10">' + T('menu.every-10-minutes', {}, '每 10 分钟') + '</option></select>' +
        '<label class="form-label mt-2">' + T('petcore.set_idle_src', {}, '闲置动作来源') + '</label>' +
        '<div class="d-flex flex-wrap gap-2" style="font-size:.75rem;">' +
        '<div class="form-check"><input class="form-check-input" type="checkbox" id="navPetIpIdle"><label class="form-check-label" for="navPetIpIdle">' + T('menu.idle', {}, '待机') + '</label></div>' +
        '<div class="form-check"><input class="form-check-input" type="checkbox" id="navPetIpPlay"><label class="form-check-label" for="navPetIpPlay">' + T('menu.play', {}, '玩耍') + '</label></div>' +
        '<div class="form-check"><input class="form-check-input" type="checkbox" id="navPetIpEat"><label class="form-check-label" for="navPetIpEat">' + T('menu.eat', {}, '吃饭') + '</label></div>' +
        '<div class="form-check"><input class="form-check-input" type="checkbox" id="navPetIpShow"><label class="form-check-label" for="navPetIpShow">' + T('menu.perform', {}, '表演') + '</label></div>' +
        '<div class="form-check"><input class="form-check-input" type="checkbox" id="navPetIpFest"><label class="form-check-label" for="navPetIpFest">' + T('menu.holiday', {}, '节日') + '</label></div>' +
        '</div>' +
        '<label class="form-label mt-2" for="navPetWalkSel">' + T('petcore.set_walk', {}, '自动散步') + '</label>' +
        '<select class="form-select form-select-sm" id="navPetWalkSel">' +
        '<option value="0">' + T('petcore.walk_off', {}, '不散步（手动点菜单）') + '</option><option value="5">' + T('menu.every-5-minutes', {}, '每 5 分钟') + '</option>' +
        '<option value="10">' + T('menu.every-10-minutes', {}, '每 10 分钟') + '</option><option value="20">' + T('petcore.every_20', {}, '每 20 分钟') + '</option></select>' +
        '<div class="form-check form-switch mt-2">' +
        '<input class="form-check-input" type="checkbox" id="navPetCalmCk">' +
        '<label class="form-check-label" for="navPetCalmCk">' + T('petcore.calm', {}, '减少动态（关掉浮动/挤压动画）') + '</label></div>' +
        '</div>' +
        // ③ 聊天：人设与记忆轮数存服务端（需点保存），碎碎念开关和聊天窗渲染是本机行为、勾选即生效。
        '</div>' +
        '<div class="tab-pane nav-pet-set-pane" id="petPaneChatAll" role="tabpanel">' +
        '<div class="nav-pet-set-sub">' + T('petcore.sub_chat', {}, '聊天') + '</div>' +
        '<div id="petPaneChat">' +
        '<div class="nav-pet-set-sub">' + T('petcore.sub_ai', {}, 'AI 设定（写入服务端）') + '</div>' +
        '<label class="form-label" for="petAiPersona">' + T('petcore.persona_label', {}, '桌宠人设') + '</label>' +
        '<textarea id="petAiPersona" class="form-control form-control-sm" rows="3" maxlength="2000" placeholder="' + T('petcore.persona_ph', {}, '例：你是一个爱吐槽的程序员鲸鱼，说话简短毒舌但心软。') + '"></textarea>' +
        '<div class="form-text">' + T('petcore.persona_desc', {}, '只影响小鲸鱼说话的风格；空 = 默认女仆小鲸鱼。') + '</div>' +
        '<label class="form-label mt-2" for="petAiRounds">' + T('petcore.rounds_label', {}, '记忆轮数') + '</label>' +
        '<input id="petAiRounds" type="number" min="0" max="20" value="5" class="form-control form-control-sm" style="width:92px" aria-label="' + T('petcore.rounds_aria', {}, '记忆对话轮数') + '">' +
        '<div class="form-text">' + T('petcore.rounds_desc', {}, '0 = 只记当前这句，最多 20 轮。') + '</div>' +
        '<label class="form-label mt-2" for="petAiModelPet">' + T('petcore.pet_model_label', {}, '桌宠模型') + '</label>' +
        '<div class="input-group input-group-sm" style="position:relative">' +
        '<input id="petAiModelPet" class="form-control form-control-sm" placeholder="' + T('settings.default-follow-main-mo', {}, '默认（跟随主模型）') + '" autocomplete="off">' +
        '<button class="btn btn-outline-secondary" type="button" id="petAiModelPetBtn" data-bs-toggle="dropdown" aria-expanded="false" title="' + T('settings.pick-from-detected-mod', {}, '从检测到的模型里选') + '">▾</button>' +
        '<div class="dropdown-menu" id="petAiModelPetMenu" style="top:100%;right:0;left:auto;min-width:100%;width:max-content;max-width:min(520px,92vw);max-height:260px;overflow:auto"></div>' +
        '</div>' +
        '<div class="form-text">' + T('petcore.pet_model_desc', {}, '只影响桌宠聊天/碎碎念；留空 = 跟随默认模型。') + '</div>' +
        '<div class="form-check form-switch mt-2">' +
        '<input class="form-check-input" type="checkbox" id="petAiWhisperOn">' +
        '<label class="form-check-label" for="petAiWhisperOn">' + T('petcore.whisper_ai', {}, '碎碎念走 AI（按碎碎念频率触发）') + '</label></div>' +
        '<div class="d-flex align-items-center gap-2 mt-2 flex-wrap">' +
        '<button type="button" class="btn btn-sm btn-outline-secondary" id="navPetPersonaSave">' + T('petcore.btn_save_settings', {}, '保存桌宠设置') + '</button>' +
        '<span class="small text-muted" id="navPetPersonaHint" aria-live="polite"></span></div>' +
        '<div class="nav-pet-set-sub">' + T('petcore.sub_ui', {}, '界面选项（本机即时生效）') + '</div>' +
        '<div class="form-check form-switch">' +
        '<input class="form-check-input" type="checkbox" id="navPetChatReasoningCk">' +
        '<label class="form-check-label" for="navPetChatReasoningCk">' + T('petcore.show_reasoning', {}, '显示「思考详情」') + '</label></div>' +
        '<div class="form-text">' + T('petcore.show_reasoning_desc', {}, '关掉后聊天窗口不再出现思考折叠行，回复本身照常显示。') + '</div>' +
        '<div class="form-check form-switch mt-2">' +
        '<input class="form-check-input" type="checkbox" id="navPetChatCopyCk">' +
        '<label class="form-check-label" for="navPetChatCopyCk">' + T('petcore.show_copy', {}, '回复下方显示「复制」按钮') + '</label></div>' +
        '<div class="form-text">' + T('petcore.show_copy_desc', {}, '默认不显示；打开后每条回复（以及思考块）下方多一个复制按钮。') + '</div>' +
        '<div class="d-flex align-items-center gap-2 mt-2 flex-wrap">' +
        '<button type="button" class="btn btn-sm btn-link text-danger p-0 text-decoration-none" id="navPetChatClearInSet">' + T('petcore.clear_chat', {}, '清空聊天记录（本机）') + '</button>' +
        '<span class="small text-muted" id="navPetChatClearHint" aria-live="polite"></span></div>' +
        '</div>' +
        /* ④ 声音:音效开关/音量/界面 whoosh/朗读 */
        '<div class="nav-pet-set-sub">' + T('petcore.sub_sound', {}, '声音') + '</div>' +
        '<div id="petPaneSnd">' +
        '<div class="form-check form-switch">' +
        '<input class="form-check-input" type="checkbox" id="navPetSoundCk">' +
        '<label class="form-check-label" for="navPetSoundCk">' + T('petcore.sound_fx', {}, '8bit 音效') + '</label></div>' +
        '<label class="form-label d-flex justify-content-between mt-2">' + T('petcore.set_volume', {}, '音量') + ' <span id="navPetVolV"></span></label>' +
        '<input type="range" class="form-range" id="navPetVolR" min="10" max="100" step="5">' +
        '<div class="form-check form-switch mt-2">' +
        '<input class="form-check-input" type="checkbox" id="navPetUiSoundCk">' +
        '<label class="form-check-label" for="navPetUiSoundCk">' + T('petcore.ui_sound', {}, '界面开合音效（弹窗 / 抽屉 / 下拉 whoosh）') + '</label></div>' +
        '<div class="form-check form-switch mt-2">' +
        '<input class="form-check-input" type="checkbox" id="navPetSpeakCk">' +
        '<label class="form-check-label" for="navPetSpeakCk">' + T('petcore.speak', {}, '朗读气泡（浏览器语音，免 Key）') + '</label></div>' +
        '</div>' +
        /* ⑤ 提醒:加载问候 / 整点报时 / 任务完成通知 */
        '</div>' +
        '<div class="tab-pane nav-pet-set-pane" id="petPaneInfo" role="tabpanel">' +
        '<div class="nav-pet-set-sub">' + T('petcore.sub_remind', {}, '提醒') + '</div>' +
        '<div id="petPaneRem">' +
        '<div class="form-check form-switch">' +
        '<input class="form-check-input" type="checkbox" id="navPetGreetCk">' +
        '<label class="form-check-label" for="navPetGreetCk">' + T('petcore.greet', {}, '加载问候 + 每日推荐') + '</label></div>' +
        '<div class="form-check form-switch mt-2">' +
        '<input class="form-check-input" type="checkbox" id="navPetChimeCk">' +
        '<label class="form-check-label" for="navPetChimeCk">' + T('petcore.chime', {}, '整点报时') + '</label></div>' +
        '<div class="form-check form-switch mt-2">' +
        '<input class="form-check-input" type="checkbox" id="navPetNotifyCk">' +
        '<label class="form-check-label" for="navPetNotifyCk">' + T('petcore.notify', {}, '任务完成系统通知') + '</label></div>' +
        '</div>' +
        /* ⑥ 天气:省市两连选 + 手动输入 */
        '<div class="nav-pet-set-sub">' + T('petcore.sub_wx', {}, '天气') + '</div>' +
        '<div id="petPaneWx">' +
        '<label class="form-label">' + T('petcore.wx_city_label', {}, '天气城市（中国城市列表）') + '</label>' +
        '<div class="d-flex gap-1 mb-1">' +
        '<select class="form-select form-select-sm" id="navPetProvSel" title="' + T('petcore.wx_prov_title', {}, '选省') + '"></select>' +
        '<select class="form-select form-select-sm" id="navPetCitySel" title="' + T('petcore.wx_city_title', {}, '选市，选中即生效并记住经纬度') + '"></select>' +
        '</div>' +
        '<label class="form-label" for="navPetCityIn">' + T('petcore.wx_city_manual', {}, '或手动输入（海外/列表外城市，走地名解析）') + '</label>' +
        '<input type="text" class="form-control form-control-sm" id="navPetCityIn" placeholder="' + T('petcore.wx_city_ph', {}, '城市名，如 广州') + '">' +
        '<div class="form-text">' + T('petcore.wx_city_desc', {}, '问天气用；数据来自中国气象局 weather.cma.cn（免 Key，国内实测 0.2 秒），海外城市回落 Open-Meteo。重名 / 区县名会自动消歧，气泡里显示解析到哪（如「朝阳→朝阳区 · 北京市」）') + '</div>' +
        '</div>' +
        '</div>' +
        '</div>' +
        '</div>' +
        '<div class="modal-footer">' +
        '<button type="button" class="btn btn-outline-secondary btn-sm" id="navPetLookReset">' + T('card.restore-defaults', {}, '恢复默认') + '</button>' +
        '<button type="button" class="btn btn-primary btn-sm" data-bs-dismiss="modal">' + T('tidy.done', {}, '完成') + '</button>' +
        '</div></div></div>';
    document.body.appendChild(petSetModal);
    // 弹窗标题栏拖动/缩放统一由 nav-modal-move.js 负责(所有弹窗同一套)，兼容层只负责初始宽度和双击复位。
    (function petSettingsResizable() {
        const dialog = petSetModal.querySelector('.modal-dialog');
        if (!dialog) return;
        const setHeader = petSetModal.querySelector('.modal-header');
        if (setHeader) setHeader.title = T('petcore.drag_title', {}, '按住标题栏拖动窗口');
        dialog.style.resize = 'none';
        // 弹窗自己不再滚动(内容由 .modal-body 滚):overflow:auto 会多出一条系统白滚动条
        dialog.style.overflow = 'hidden';
        dialog.style.pointerEvents = 'auto';
        // 不再把 max-width 置 none:上限由 CSS 的 --pet-set-max-h / max-width 守,
        // 兼容层看到 data-keep-max-width 也不会释放。
        function px(v, fallback) {
            const n = parseFloat(v);
            return isFinite(n) ? n : fallback;
        }
        function dialogCap() {
            const cs = getComputedStyle(dialog);
            return {
                w: Math.max(320, Math.min(window.innerWidth - 16, px(cs.maxWidth, window.innerWidth - 16))),
                h: Math.max(260, Math.min(window.innerHeight - 16, px(cs.maxHeight, window.innerHeight - 16)))
            };
        }
        function clampDialog() {
            const cap = dialogCap();
            const rect = dialog.getBoundingClientRect();
            if (rect.width > cap.w + 0.5) dialog.style.width = cap.w + 'px';
            if (rect.height > cap.h + 0.5) dialog.style.height = cap.h + 'px';
        }
        // 打开/窗口变化时再兜一次,防止旧内联尺寸或浏览器缩放把窗口撑出视口。
        petSetModal.addEventListener('shown.bs.modal', clampDialog);
        window.addEventListener('resize', clampDialog, { passive: true });
        const grip = document.createElement('div');
        grip.className = 'nav-pet-resize-grip';
        grip.title = T('petcore.grip_title', {}, '拖动调整设置窗口宽度');
        grip.setAttribute('aria-label', T('petcore.grip_title', {}, '拖动调整设置窗口宽度'));
        dialog.appendChild(grip);
        let gripCleanup = null;
        petSetModal.addEventListener('hide.bs.modal', function () { if (gripCleanup) gripCleanup(); });
        grip.addEventListener('pointerdown', function(ev) {
            if (ev.pointerType === 'mouse' && ev.button !== 0) return;
            ev.preventDefault();
            ev.stopPropagation();
            const pid = ev.pointerId;
            const sx = ev.clientX;
            const rect = dialog.getBoundingClientRect();
            const cap = dialogCap();
            let done = false;
            function move(e) {
                if (done || (pid != null && e.pointerId !== pid)) return;
                dialog.style.width = Math.min(cap.w, Math.max(320, rect.width + e.clientX - sx)) + 'px';
            }
            function cleanup() {
                if (done) return;
                done = true;
                if (gripCleanup === cleanup) gripCleanup = null;
                document.removeEventListener('pointermove', move);
                document.removeEventListener('pointerup', up);
                document.removeEventListener('pointercancel', up);
                window.removeEventListener('blur', cleanup);
                document.removeEventListener('visibilitychange', onVisibility);
                clampDialog();
            }
            function up(e) {
                if (e && pid != null && e.pointerId !== undefined && e.pointerId !== pid) return;
                cleanup();
            }
            function onVisibility() { if (document.hidden) cleanup(); }
            gripCleanup = cleanup;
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
    })();
    // 页签记忆：恢复到上次所在页；用 dispatch click 走垫片切换逻辑，并补 aria-selected。
    function petSetTabRestore() {
        let want = '';
        try { want = window.navStorageGet('navPetSetTab') || ''; } catch (e) { want = ''; }
        const btn = want ? petSetModal.querySelector('[data-bs-target="' + want + '"]') : null;
        if (btn && !btn.classList.contains('active')) btn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    }
    petSetModal.addEventListener('shown.bs.tab', function(e) {
        const t = e.target.getAttribute && e.target.getAttribute('data-bs-target');
        if (t) { try { localStorage.setItem('navPetSetTab', t); } catch (err) {} }
        petSetModal.querySelectorAll('.nav-pet-set-tabs [data-bs-toggle="tab"]').forEach(function(b) {
            b.setAttribute('aria-selected', b === e.target ? 'true' : 'false');
        });
    });
    // 每次打开都回填一遍:从聊天齿轮/设置抽屉「宠物设置…」进来时也能看到真实的开关状态(2026-11-19)
    // 桌宠 AI 拆出后按需加载：打开宠物设置（含人设/桌宠模型页签）时才拉 pet-ai.js
    petSetModal.addEventListener('show.bs.modal', function() {
        petSettingsSync();
        if (window.NavPetAi || typeof window.navLoadPetAi !== 'function') { petPersonaLoad(); return; }
        window.navLoadPetAi(function() { petPersonaLoad(); });
    });
    // 公开入口:设置抽屉「动效与桌宠 → 宠物设置…」及桌宠菜单共用
    window.petOpenSettings = function() {
        if (!document.body.contains(petSetModal)) document.body.appendChild(petSetModal);
        petSettingsSync();
        petSetTabRestore();   // 回到上次看的页签(2026-11-18)
        bootstrap.Modal.getOrCreateInstance(petSetModal).show();
    };
    const petSizeR = petSetModal.querySelector('#navPetSizeR');
    const petSizeV = petSetModal.querySelector('#navPetSizeV');
    const petOpR = petSetModal.querySelector('#navPetOpacityR');
    const petOpV = petSetModal.querySelector('#navPetOpacityV');
    const petWsSel = petSetModal.querySelector('#navPetWhisperSel');
    const petSoundCk = petSetModal.querySelector('#navPetSoundCk');
    const petVolR = petSetModal.querySelector('#navPetVolR');
    const petVolV = petSetModal.querySelector('#navPetVolV');
    const petGreetCk = petSetModal.querySelector('#navPetGreetCk');
    const petChimeCk = petSetModal.querySelector('#navPetChimeCk');
    const petNotifyCk = petSetModal.querySelector('#navPetNotifyCk');
    const petSpeakCk = petSetModal.querySelector('#navPetSpeakCk');
    const petUiSoundCk = petSetModal.querySelector('#navPetUiSoundCk');
    const petBubbleR = petSetModal.querySelector('#navPetBubbleR');
    const petBubbleV = petSetModal.querySelector('#navPetBubbleV');
    const petUiScaleSel = petSetModal.querySelector('#navPetUiScaleSel');
    const petChatReasoningCk = petSetModal.querySelector('#navPetChatReasoningCk');
    const petChatCopyCk = petSetModal.querySelector('#navPetChatCopyCk');
    const petUiScaleV = petSetModal.querySelector('#navPetUiScaleV');
    function petUiScaleSync() {
        const cur = window.navStorageGet('navPetUiScale') || 'auto';
        petUiScaleSel.value = cur;
        const eff = Math.round(petUiScale() * 100);
        petUiScaleV.textContent = cur === 'auto' ? T('petcore.uiscale_auto_pct', { pct: eff }, '自动 · {pct}%') : (eff + '%');
    }
    petUiScaleSel.addEventListener('change', function() {
        try { localStorage.setItem('navPetUiScale', petUiScaleSel.value); } catch (e) {}
        petUiScaleSync();
        petApplyUiScale();   // 没挂载也要把 CSS 变量对齐(下次挂载直接用)
        const petNow = document.getElementById('navPet');
        if (petNow && petNow._petApplyLook) petNow._petApplyLook();
    });
    petUiScaleSync();
    const petCityIn = petSetModal.querySelector('#navPetCityIn');
    const petProvSel = petSetModal.querySelector('#navPetProvSel');
    const petCitySel = petSetModal.querySelector('#navPetCitySel');
    // 省市两连选(数据来自 china-cities.js):选中即存 城市+经纬度,天气直接连线不查地名
    function petCitySelSync() {
        const provs = window.PET_CN_CITIES || {};
        const curCity = (window.navStorageGet('navPetCity') || '广州').trim() || '广州';
        let curProv = '';
        Object.keys(provs).forEach(function(pname) {
            if (provs[pname].some(function(c) { return c[0] === curCity; })) curProv = pname;
        });
        petProvSel.innerHTML = Object.keys(provs).map(function(pname) {
            return '<option' + (pname === curProv ? ' selected' : '') + '>' + pname + '</option>';
        }).join('') + (curProv ? '' : '<option selected>' + T('petcore.outside_city', {}, '(列表外城市)') + '</option>');
        const cities = provs[curProv] || [];
        petCitySel.innerHTML = cities.map(function(c) {
            return '<option value="' + c[0] + '|' + c[1] + '|' + c[2] + '"' + (c[0] === curCity ? ' selected' : '') + '>' + c[0] + '</option>';
        }).join('') + (curProv ? '' : '<option selected>' + curCity + '</option>');
    }
    // 城市列表不在主链:打开天气面板时按需拉取,就绪后回填下拉;未加载时只留手动输入,不报错
    function petCityEnsureLoaded() {
        if (window.PET_CN_CITIES) { petCitySelSync(); return; }
        if (typeof window.navLoadPetCities === 'function') {
            window.navLoadPetCities(function () { petCitySelSync(); });
        }
    }
    petProvSel.addEventListener('change', function() {
        const cities = (window.PET_CN_CITIES || {})[petProvSel.value] || [];
        petCitySel.innerHTML = cities.map(function(c) {
            return '<option value="' + c[0] + '|' + c[1] + '|' + c[2] + '">' + c[0] + '</option>';
        }).join('');
        if (cities.length) {
            petCitySel.dispatchEvent(new Event('change', {bubbles: true}));
        }
    });
    petCitySel.addEventListener('change', function() {
        const parts = (petCitySel.value || '').split('|');
        if (parts.length < 3) return;   // (列表外城市) 占位,不动
        try { localStorage.setItem('navPetCity', parts[0]); } catch (e) {}
        try { localStorage.setItem('navPetCityLat', parts[1]); } catch (e) {}
        try { localStorage.setItem('navPetCityLon', parts[2]); } catch (e) {}
        try { localStorage.setItem('navPetCitySrc', 'picker'); } catch (e) {}
        try { localStorage.setItem('navPetGeoAt', String(Date.now())); } catch (e) {}
        petCityIn.value = parts[0];
    });
    const petSpeedR = petSetModal.querySelector('#navPetSpeedR');
    const petSpeedV = petSetModal.querySelector('#navPetSpeedV');
    const petToneSel = petSetModal.querySelector('#navPetToneSel');
    const petCalmCk = petSetModal.querySelector('#navPetCalmCk');
    const petWalkSel = petSetModal.querySelector('#navPetWalkSel');
    const petIdleSel = petSetModal.querySelector('#navPetIdleSel');
    const petIpCks = {
        idle: petSetModal.querySelector('#navPetIpIdle'),
        play: petSetModal.querySelector('#navPetIpPlay'),
        eat: petSetModal.querySelector('#navPetIpEat'),
        show: petSetModal.querySelector('#navPetIpShow'),
        festival: petSetModal.querySelector('#navPetIpFest')
    };
    function petRangeFill(el) {
        if (!el) return;
        const min = parseFloat(el.min);
        const max = parseFloat(el.max);
        const val = parseFloat(el.value);
        const pct = (isFinite(min) && isFinite(max) && max > min && isFinite(val))
            ? Math.max(0, Math.min(100, (val - min) / (max - min) * 100))
            : 50;
        el.style.setProperty('--pet-range-pct', pct.toFixed(2) + '%');
    }
    function petRangeFills() {
        petSetModal.querySelectorAll('input[type="range"]').forEach(petRangeFill);
    }
    // 滑杆拖动时不必等 sync:每次 input 立即更新已填充段,视觉跟手。
    petSetModal.addEventListener('input', function(e) {
        if (e.target && e.target.matches && e.target.matches('input[type="range"]')) petRangeFill(e.target);
    });
    function petSettingsSync() {
        const size = parseInt(window.navStorageGet('navPetSize'), 10) || petTier().size;
        const op = parseFloat(window.navStorageGet('navPetOpacity'));
        const opPct = Math.round((isNaN(op) ? 1 : op) * 100);
        const bs = Math.round((parseFloat(window.navStorageGet('navPetBubbleScale')) || 1) * 100);
        petSizeR.value = size; petSizeV.textContent = size + 'px';
        petOpR.value = opPct; petOpV.textContent = opPct + '%';
        petBubbleR.value = bs; petBubbleV.textContent = bs + '%';
        const mins = parseInt(window.navStorageGet('navPetWhisperMin'), 10);
        petWsSel.value = String(isNaN(mins) ? 5 : mins);
        petSoundCk.checked = window.navStorageGet('navPetSound') !== '0';
        const vol = Math.round(Math.min(1, Math.max(0.05, parseFloat(window.navStorageGet('navPetSoundVol')) || 0.3)) * 100);
        petVolR.value = vol; petVolV.textContent = vol + '%';
        petGreetCk.checked = window.navStorageGet('navPetGreet') !== '0';
        petChimeCk.checked = window.navStorageGet('navPetChime') !== '0';
        petNotifyCk.checked = window.navStorageGet('navPetNotify') === '1';
        petSpeakCk.checked = window.navStorageGet('navPetSpeak') === '1';
        petUiSoundCk.checked = window.navStorageGet('navPetUiSound') === '1';
        // 聊天窗口的两个渲染开关:思考详情默认显示,复制按钮默认不显示(2026-11-19)
        petChatReasoningCk.checked = window.navStorageGet('navPetChatReasoning') !== '0';
        petChatCopyCk.checked = window.navStorageGet('navPetChatCopy') === '1';
        // 碎碎念走 AI 是本机开关,跟着 localStorage 回填(2026-11-19 从 AI 接口弹窗搬来)
        const petWhisperOn = petSetModal.querySelector('#petAiWhisperOn');
        if (petWhisperOn) petWhisperOn.checked = window.navStorageGet('navPetAiWhisper') === '1';
        petCityIn.value = window.navStorageGet('navPetCity') || '广州';
        petCityEnsureLoaded();
        petUiScaleSync();
        const spd = Math.round((parseFloat(window.navStorageGet('navPetSpeed')) || 1) * 100);
        petSpeedR.value = spd; petSpeedV.textContent = (spd / 100).toFixed(1) + 'x';
        petToneSel.value = window.navStorageGet('navPetTone') || 'std';
        petCalmCk.checked = window.navStorageGet('navPetCalm') === '1';
        petWalkSel.value = window.navStorageGet('navPetAutoWalk') || '0';
        petIdleSel.value = window.navStorageGet('navPetIdleMin') || '3';
        let ip = null;
        try { ip = JSON.parse(window.navStorageGet('navPetIdlePools') || 'null'); } catch (e) { ip = null; }
        if (!Array.isArray(ip)) ip = ['idle', 'play'];
        Object.keys(petIpCks).forEach(function(k) { petIpCks[k].checked = ip.indexOf(k) >= 0; });
        petRangeFills();
    }
    petSizeR.addEventListener('input', function() {
        petSizeV.textContent = petSizeR.value + 'px';
        try { localStorage.setItem('navPetSize', petSizeR.value); } catch (e) {}
        const pet = document.getElementById('navPet');
        if (pet && pet._petApplyLook) pet._petApplyLook();   // 实时预览
    });
    petOpR.addEventListener('input', function() {
        petOpV.textContent = petOpR.value + '%';
        try { localStorage.setItem('navPetOpacity', String(petOpR.value / 100)); } catch (e) {}
        const pet = document.getElementById('navPet');
        if (pet && pet._petApplyLook) pet._petApplyLook();
    });
    petWsSel.addEventListener('change', function() {
        try { localStorage.setItem('navPetWhisperMin', petWsSel.value); } catch (e) {}
    });
    petSoundCk.addEventListener('change', function() {
        try { localStorage.setItem('navPetSound', this.checked ? '1' : '0'); } catch (e) {}
        if (this.checked) petBeep('click');   // 开启即试听
    });
    petVolR.addEventListener('input', function() {
        petVolV.textContent = petVolR.value + '%';
        try { localStorage.setItem('navPetSoundVol', String(petVolR.value / 100)); } catch (e) {}
    });
    petVolR.addEventListener('change', function() { petBeep('pop'); });   // 松手试听
    petGreetCk.addEventListener('change', function() {
        try { localStorage.setItem('navPetGreet', this.checked ? '1' : '0'); } catch (e) {}
    });
    petChimeCk.addEventListener('change', function() {
        try { localStorage.setItem('navPetChime', this.checked ? '1' : '0'); } catch (e) {}
    });
    petNotifyCk.addEventListener('change', function() {
        try { localStorage.setItem('navPetNotify', this.checked ? '1' : '0'); } catch (e) {}
        if (this.checked && window.Notification && Notification.permission === 'default') Notification.requestPermission();
    });
    petSpeakCk.addEventListener('change', function() {
        try { localStorage.setItem('navPetSpeak', this.checked ? '1' : '0'); } catch (e) {}
        if (!this.checked && 'speechSynthesis' in window) window.speechSynthesis.cancel();
    });
    petUiSoundCk.addEventListener('change', function() {
        try { localStorage.setItem('navPetUiSound', this.checked ? '1' : '0'); } catch (e) {}
    });
    // 聊天窗口:两个开关都是即时生效的,改完重绘一次消息列表(窗口没建时 petChatRender 直接 return)
    petChatReasoningCk.addEventListener('change', function() {
        try { localStorage.setItem('navPetChatReasoning', this.checked ? '1' : '0'); } catch (e) {}
        navPetAiCall('petChatRender');
    });
    petChatCopyCk.addEventListener('change', function() {
        try { localStorage.setItem('navPetChatCopy', this.checked ? '1' : '0'); } catch (e) {}
        navPetAiCall('petChatRender');
    });
    // 人设/记忆/桌宠模型搬到本页签(2026-11-19 用户要求):打开设置时从服务端回填,
    // 保存只提交 persona/memory_rounds/model_pet,不动接口地址与默认模型。
    function petPersonaLoad() {
        const p = petSetModal.querySelector('#petAiPersona');
        const r = petSetModal.querySelector('#petAiRounds');
        const mp = petSetModal.querySelector('#petAiModelPet');
        if (!p || !r) return;
        if (window.NAV_GUEST_MODE) {
            const gc = (window.navGuestAi && window.navGuestAi.config()) || {};
            if (document.activeElement !== p) p.value = gc.persona || '';
            if (document.activeElement !== r) r.value = (gc.memoryRounds == null ? 5 : gc.memoryRounds);
            if (mp && document.activeElement !== mp) mp.value = gc.modelPet || '';
            return;
        }
        window.navFetchTimeout(PET_AI_URLS.config, {headers: {'Accept': 'application/json'}}, 15000)
            .then(function(res) { return res.json(); })
            .then(function(d) {
                if (!d || d.status !== 'ok') return;
                if (document.activeElement !== p) p.value = d.persona || '';
                if (document.activeElement !== r) r.value = (d.memory_rounds == null ? 5 : d.memory_rounds);
                if (mp && document.activeElement !== mp) mp.value = d.model_pet || '';
                navPetAiCall('petAiRenderTaskModelMenus');
                navPetAiCall('petAiPrefetchModels', d.base_url);   // 桌宠设置里没有接口地址框，借已存地址补模型下拉
            }).catch(function() {});
    }
    let petPersonaBusy = false;
    function petPersonaSave() {
        const btn = petSetModal.querySelector('#navPetPersonaSave');
        const p = petSetModal.querySelector('#petAiPersona');
        const r = petSetModal.querySelector('#petAiRounds');
        const mp = petSetModal.querySelector('#petAiModelPet');
        const hint = petSetModal.querySelector('#navPetPersonaHint');
        if (!p || !r || petPersonaBusy) return;
        function say(text, cls) {
            if (hint) { hint.textContent = text; hint.className = 'small ' + (cls || 'text-muted'); }
        }
        let rounds = parseInt(r.value, 10);
        if (isNaN(rounds)) rounds = 0;
        rounds = Math.max(0, Math.min(rounds, 20));
        r.value = rounds;
        if (window.NAV_GUEST_MODE) {
            if (!window.navGuestAi || !window.navGuestAi.savePetConfig) {
                say(T('petcore.panel_ai_off', {}, '✗ 本机 AI 面板还没加载'), 'text-danger');
                return;
            }
            petPersonaBusy = true;
            if (btn) { btn.disabled = true; btn.textContent = T('tidy.saving', {}, '保存中…'); }
            say(T('petcore.saving_local', {}, '正在保存到本机…'), 'text-muted');
            window.navGuestAi.savePetConfig({
                persona: p.value || '',
                memoryRounds: rounds,
                modelPet: mp ? (mp.value || '').trim() : ''
            }).then(function(ok) {
                petPersonaBusy = false;
                if (btn) { btn.disabled = false; btn.textContent = T('petcore.btn_save_settings', {}, '保存桌宠设置'); }
                if (!ok) { say(T('petcore.save_local_fail', {}, '✗ 本机存储失败，设置没有保存'), 'text-danger'); return; }
                say(T('petcore.saved_local', {}, '✓ 已保存到本机，下次对话生效'), 'text-success');
                if (typeof showToast === 'function') showToast(T('petcore.saved_local_toast', {}, '桌宠设置已保存到本机'));
            }).catch(function(err) {
                petPersonaBusy = false;
                if (btn) { btn.disabled = false; btn.textContent = T('petcore.btn_save_settings', {}, '保存桌宠设置'); }
                say(T('petcore.save_fail', { msg: (err && err.message) || T('petcore.save_fail_local_exc', {}, '本机存储异常') }, '✗ 保存失败：{msg}'), 'text-danger');
            });
            return;
        }
        petPersonaBusy = true;
        if (btn) { btn.disabled = true; btn.textContent = T('tidy.saving', {}, '保存中…'); }
        say(T('petcore.saving', {}, '正在保存…'), 'text-muted');
        navPetAiCall('petAiPost', PET_AI_URLS.config, {
            persona: p.value || '',
            memory_rounds: rounds,
            model_pet: mp ? (mp.value || '').trim() : ''
        }).then(function(d) {
            petPersonaBusy = false;
            if (btn) { btn.disabled = false; btn.textContent = T('petcore.btn_save_settings', {}, '保存桌宠设置'); }
            if (!d || d.status !== 'ok') { say(T('petcore.save_fail_server', { msg: (d && d.message) || T('petcore.save_fail_server_exc', {}, '服务端返回异常') }, '✗ 没保存成功：{msg}'), 'text-danger'); return; }
            say(T('petcore.saved_server', {}, '✓ 已保存，下次对话生效'), 'text-success');
            if (typeof showToast === 'function') showToast(T('petcore.saved_toast', {}, '桌宠设置已保存'));
        }).catch(function(err) {
            petPersonaBusy = false;
            if (btn) { btn.disabled = false; btn.textContent = T('petcore.btn_save_settings', {}, '保存桌宠设置'); }
            say(T('petcore.save_fail', { msg: (err && err.message) || T('petai.net_server_error', {}, '网络或服务器错误') }, '✗ 保存失败：{msg}'), 'text-danger');
        });
    }
    petSetModal.querySelector('#navPetPersonaSave').addEventListener('click', petPersonaSave);
    // 清空聊天记录收进设置(2026-11-19 用户要求):只清本机 localStorage,不进后端。
    // 删了不能恢复(没有服务端副本),所以先走 navConfirm;聊天窗开着就顺手重绘成空态。
    function petChatClearAll() {
        navPetAiCall('clearChat');
        const hint = petSetModal.querySelector('#navPetChatClearHint');
        if (hint) { hint.textContent = T('petcore.cleared', {}, '✓ 已清空'); hint.className = 'small text-success'; }
        if (typeof showToast === 'function') showToast(T('petai.history_cleared', {}, '聊天记录已清空'));
    }
    petSetModal.querySelector('#navPetChatClearInSet').addEventListener('click', function() {
        if (typeof window.navConfirm !== 'function') { petChatClearAll(); return; }
        window.navConfirm({
            title: T('petcore.clear_title', {}, '清空聊天记录？'),
            body: T('petcore.clear_body', {}, '本机上和小鲸鱼的聊天记录会被删除，无法恢复。'),
            confirmLabel: T('menu.clear', {}, '清空'),
            danger: true
        }).then(function(ok) { if (ok) petChatClearAll(); });
    });
    petBubbleR.addEventListener('input', function() {
        petBubbleV.textContent = petBubbleR.value + '%';
        try { localStorage.setItem('navPetBubbleScale', String(petBubbleR.value / 100)); } catch (e) {}
        const pet = document.getElementById('navPet');
        if (pet && pet._petApplyLook) pet._petApplyLook();   // 实时预览
    });
    petCityIn.addEventListener('change', function() {
        const v = this.value.trim();
        if (v) try { localStorage.setItem('navPetCity', v); } catch (e) {}
        else { try { localStorage.removeItem('navPetCity'); } catch (e) {} }
        try { localStorage.removeItem('navPetCityLat'); } catch (e) {}   // 手动输入走地名解析,别让旧经纬度抢线
        try { localStorage.removeItem('navPetCityLon'); } catch (e) {}
        try { localStorage.removeItem('navPetCitySrc'); } catch (e) {}
        try { localStorage.removeItem('navPetGeoAt'); } catch (e) {}
    });
    petSpeedR.addEventListener('input', function() {
        petSpeedV.textContent = (petSpeedR.value / 100).toFixed(1) + 'x';
        try { localStorage.setItem('navPetSpeed', String(petSpeedR.value / 100)); } catch (e) {}
        const video = document.querySelector('#navPet .nav-pet-video');   // 当前动画立即生效
        if (video) video.playbackRate = petSpeedR.value / 100;
    });
    petToneSel.addEventListener('change', function() {
        try { localStorage.setItem('navPetTone', petToneSel.value); } catch (e) {}
    });
    petCalmCk.addEventListener('change', function() {
        try { localStorage.setItem('navPetCalm', this.checked ? '1' : '0'); } catch (e) {}
        const pet = document.getElementById('navPet');
        if (pet && pet._petApplyLook) pet._petApplyLook();
    });
    petWalkSel.addEventListener('change', function() {
        try { localStorage.setItem('navPetAutoWalk', petWalkSel.value); } catch (e) {}
    });
    petIdleSel.addEventListener('change', function() {
        try { localStorage.setItem('navPetIdleMin', petIdleSel.value); } catch (e) {}
    });
    Object.keys(petIpCks).forEach(function(k) {
        petIpCks[k].addEventListener('change', function() {
            const keys = Object.keys(petIpCks).filter(function(x) { return petIpCks[x].checked; });
            try { localStorage.setItem('navPetIdlePools', JSON.stringify(keys)); } catch (e) {}
        });
    });
    petSetModal.querySelector('#navPetLookReset').addEventListener('click', function() {
        ['navPetSize', 'navPetOpacity', 'navPetBubbleScale', 'navPetSound', 'navPetSoundVol', 'navPetGreet', 'navPetCity', 'navPetSuggestDay',
         'navPetSpeed', 'navPetTone', 'navPetCalm', 'navPetAutoWalk', 'navPetIdleMin', 'navPetIdlePools', 'navPetVitals', 'navPetFestDay', 'navPetChime', 'navPetNotify', 'navPetSpeak', 'navPetHat', 'navPetShop', 'navPetUiSound', 'navPetCityLat', 'navPetCityLon', 'navPetChatReasoning', 'navPetChatCopy',
         'navPetUiScale', 'navPetWhisper', 'navPetWhisperMin', 'navPetIdleSleepMs', 'navPetHaptic', 'navPetTilt', 'navPetAiWhisper', 'navPetCitySrc', 'navPetGeoAt'].forEach(function(k) {
            try { localStorage.removeItem(k); } catch (e) {}
        });
        petApplyUiScale();
        const pet = document.getElementById('navPet');
        if (pet && pet._petApplyLook) pet._petApplyLook();
        petSettingsSync();
        petSay(T('petcore.body_reset', {}, '恢复默认身材啦'), 1800);
    });
    // 悬停展开只认真鼠标指针:触屏轻点也会先补发 mouseover/pointerover(touch),
    // 若在这里展开,同一次点击的 click 会看到子菜单已 open 又把它收回(点了没反应),
    // 或在列表重排后误触到列表项。触屏统一交给下面的 click 开关。
    const petHoverMq = window.matchMedia ? window.matchMedia('(hover: hover) and (pointer: fine)') : null;
    petMenu.addEventListener('pointerover', function(e) {
        if (e.pointerType !== 'mouse' || (petHoverMq && !petHoverMq.matches)) return;
        const sub = e.target.closest('.pet-sub');
        if (sub && !sub.classList.contains('open')) petSubOpen(sub);
    });

    document.addEventListener('contextmenu', function(e) {
        if (e.target.closest('#navPet')) { e.preventDefault(); petMenuShow(e.clientX, e.clientY); }
        else if (!e.target.closest('#navPetMenu')) petMenuHide();
    });
    document.addEventListener('click', function(e) {
        const item = e.target.closest('#navPetMenu [data-pet-action]');
        const subToggle = e.target.closest('.pet-sub-toggle');
        if (subToggle) {
            const sub = subToggle.closest('.pet-sub');
            if (sub.classList.contains('open')) sub.classList.remove('open');
            else petSubOpen(sub);
            return;
        }
        if (item) { petMenuHide(); petMenuRun(item.getAttribute('data-pet-action'), item); return; }
        if (!e.target.closest('#navPetMenu')) petMenuHide();
    });
    document.addEventListener('keydown', function(e) { if (e.key === 'Escape') petMenuHide(); });
    // 60 秒心跳:闲置换动作(间隔/来源/语气可配)、自动散步、碎碎念、饿了讨食
    let petTickMins = 0, petLastHour = new Date().getHours();
    function petToneMult() {
        const t = window.navStorageGet('navPetTone');
        return t === 'quiet' ? 2 : (t === 'lively' ? 0.5 : 1);
    }
    function petIdlePoolNames() {
        let keys = null;
        try { keys = JSON.parse(window.navStorageGet('navPetIdlePools') || 'null'); } catch (e) { keys = null; }
        if (!Array.isArray(keys) || !keys.length) keys = ['idle', 'play'];
        const unlocked = petIdleUnlocked();
        keys = keys.filter(function(k) { return unlocked.indexOf(k) !== -1; });   // 未进化的池不参与闲置轮换(点播仍可)
        if (!keys.length) keys = [petTier().pools[0]];
        const names = [];
        keys.forEach(function(k) { if (Array.isArray(PET_POOL[k])) names.push.apply(names, PET_POOL[k]); });
        return names.length ? names : PET_POOL.idle;
    }
    const petMainTimer = setInterval(function() {
        if (document.hidden || !petWanted()) return;
        // 睡着就完全安静(上游约定:睡觉拦截碎碎念/余额/工作状态/待办),钟点报时也不打扰
        const petAsleepNow = document.getElementById('navPet');
        if (petAsleepNow && petAsleepNow.dataset.sleeping === '1') return;
        if (window.petBaifanBusy) return;   // 吃白饭演出中:心跳别来点播打断
        petWxAlarmWatch();   // 气象预警主动巡检(内部 20 分钟节流;睡着/关桌宠/后台页自己会跳过)(P14)
        petTickMins += 1;
        // 整点报时(开关控制;语气安静不报)
        const nowH = new Date().getHours();
        if (nowH !== petLastHour) {
            petLastHour = nowH;
            const idlePet0 = document.getElementById('navPet');
            if (window.navStorageGet('navPetChime') !== '0' && window.navStorageGet('navPetTone') !== 'quiet'
                && idlePet0 && !idlePet0.dataset.manualSleep) {
                petSay(T('petcore.chime_hour', { h: nowH }, '⏰ 现在 {h} 点啦'), 2600);
                petBeep('greet');
            }
        }
        const idlePet = document.getElementById('navPet');
        // 闲置自动打盹(5 分钟无操作;任何活动/点它会醒)
        if (idlePet && !idlePet.dataset.sleeping && !idlePet.dataset.manualSleep && Date.now() - petLastActive > petIdleSleepMs()) {
            petSleep(true);   // 自动打盹也走三段(睡下 → 循环),不动手动标记,一动就醒
            return;           // 本分钟到此为止:后面的闲置点播/散步会立刻把它叫醒,打盹白打
        }
        const idleGap = Math.max(1, Math.round((parseInt(window.navStorageGet('navPetIdleMin'), 10) || 3) * petToneMult()));
        if (petTickMins % idleGap === 0) {
            const names = petIdlePoolNames();
            petPlayByName(names[Math.floor(Math.random() * names.length)]);
        }
        const walkGap = parseInt(window.navStorageGet('navPetAutoWalk'), 10) || 0;
        if (walkGap > 0 && petTickMins % walkGap === 0) petWalk();   // 自动散步(允许行走)
        if (window.navStorageGet('navPetWhisper') !== '0') {
            const mins = parseInt(window.navStorageGet('navPetWhisperMin'), 10);
            const v = petVitals();
            if (v.energy < 15 && Math.random() < 0.4) petSay(T('petcore.hungry', {}, '肚子空空…喂喂我吧~'), 2600);   // 饿了讨食
            else if (mins !== 0) {   // 宠物设置里选了「关闭」(0)就彻底不念;旧代码 max(1,0)=1 反而每分钟念
                const freq = Math.max(1, Math.round((isNaN(mins) ? 5 : mins) * petToneMult()));
                if (petTickMins % freq === 0) {
                    if (window.navStorageGet('navPetAiWhisper') === '1') navPetAiCall('petAiWhisper');   // AI 碎碎念(失败静默回落本地)
                    else petSay();
                }
            }
        }
    }, 60000);
    window.addEventListener('pagehide', function(ev) {
        if (!ev.persisted) clearInterval(petMainTimer);
    });
    $('#setPetOn').on('change', function() {
        try { localStorage.setItem('navPetOn', this.checked ? '1' : '0'); } catch (e) {}
        navPetMount();
        navPetSyncToggle();
        showToast(this.checked ? T('petcore.pet_on', {}, '桌宠回来啦') : T('petcore.pet_off', {}, '桌宠已收起(设置里随时叫回来)'));
    });

    // 面板每次打开都重新对齐一次;别的标签页改了开关也同步
    $('#navSettingsMenu').on('show.bs.offcanvas', navPetSyncToggle);
    window.addEventListener('storage', function(e) {
        if (e.key !== 'navPetOn') return;
        navPetMount();
        navPetSyncToggle();
    });
    navPetSyncToggle();

    // ===== 拆分模块委托（pet-weather.js / pet-ai.js 通过 window.NavPetModules 注册；2026-12-19）=====
    // pet-ai.js 改为按需加载（2026-12-26）：调用 AI 入口时先拉脚本，初始化后再执行回调
    function navPetAiCall(name) {
        const m = window.NavPetAi;
        if (!m || typeof m[name] !== 'function') return undefined;
        return m[name].apply(null, Array.prototype.slice.call(arguments, 1));
    }
    function navPetAiOpen(name) {
        const args = Array.prototype.slice.call(arguments, 1);
        const run = function() {
            if (typeof window[name] === 'function') return window[name].apply(null, args);
            return undefined;
        };
        if (typeof window[name] === 'function') return run();
        if (typeof window.navLoadPetAi === 'function') {
            window.navLoadPetAi(function() {
                const m = window.NavPetAi;
                if (m && typeof m[name] === 'function') { m[name].apply(null, args); return; }
                run();
            });
        }
        return undefined;
    }
    window.navPetAiOpen = navPetAiOpen;
    function petExtCall(name) {
        const e = window.NavPetWeather;
        if (!e || typeof e[name] !== 'function') return undefined;
        return e[name].apply(null, Array.prototype.slice.call(arguments, 1));
    }
    // pet-weather.js 按需加载（2026-12-26）：用户点到天气/推荐/每日英语时先拉脚本，模块初始化后再执行回调
    function petExtOpen(name, args) {
        const run = function () { return petExtCall.apply(null, [name].concat(args)); };
        if (window.NavPetWeather) return run();
        if (typeof window.navLoadPetWeather === 'function') window.navLoadPetWeather(run);
        return undefined;
    }
    const petSuggest = function () { return petExtOpen('petSuggest', Array.prototype.slice.call(arguments)); };
    const petOpenUrl = function () { return petExtOpen('petOpenUrl', Array.prototype.slice.call(arguments)); };
    const petWeather = function () { return petExtOpen('petWeather', []); };
    const petWeatherCardOpen = function () { return petExtOpen('petWeatherCardOpen', []); };
    const petDailyEn = function () { return petExtOpen('petDailyEn', []); };
    // 预警巡检挂在心跳/切回标签页上：模块没加载就跳过，不为巡检单独拉脚本（用过天气后自然生效）
    const petWxAlarmWatch = function () { return petExtCall('petWxAlarmWatch'); };

    const petBridge = {
        csrf: csrf, showToast: showToast,
        navLsGet: navLsGet, navLsSet: navLsSet,
        navCardInfo: navCardInfo, navTouchRecent: navTouchRecent, renderNavStars: renderNavStars, petNotify: petNotify,
        PET_AI_URLS: PET_AI_URLS, PET_BUBBLE_PRIO: PET_BUBBLE_PRIO, PET_POOL: PET_POOL,
        petBeep: petBeep, petPlayByName: petPlayByName, petSay: petSay, petScoreAdd: petScoreAdd,
        petCommand: petCommand, petMeme: petMeme, petSetModal: petSetModal,
        petDragHold: petDragHold, petDragRelease: petDragRelease,
        clearTypeTimer: function () { clearInterval(petTypeT); petTypeT = null; },
        bubbleReset: function () { petBubblePrio = 0; petBubbleUntil = 0; },
        bubbleClearTimeout: function () { clearTimeout(petBubbleT); },
        bubbleSetTimeout: function (fn, ms) { petBubbleT = setTimeout(fn, ms); },
        petPlaceBubble: petPlaceBubble
    };
    const petBootedModules = new Set();
    let petWeatherInited = false;
    function navPetBootModules() {
        (window.NavPetModules || []).forEach(function (fn) {
            if (petBootedModules.has(fn)) return;
            petBootedModules.add(fn);
            try { fn(petBridge); } catch (err) { console.error('[pet] module init failed', err); }
        });
        if (!petWeatherInited && window.NavPetWeather && typeof window.NavPetWeather.init === 'function') {
            petWeatherInited = true;
            try { window.NavPetWeather.init(); } catch (err) { console.error('[pet] weather init failed', err); }
        }
    }
    window.navPetBootModules = navPetBootModules;
    navPetBootModules();
    if (typeof window.navPetAiReady === 'function') window.navPetAiReady();
};
