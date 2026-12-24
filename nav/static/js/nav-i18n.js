/* nav-i18n.js — 中英双语词条表。语言状态唯一来源为 cookie nav_lang，Django LocaleMiddleware 读同一 cookie。
   仅 en 时遍历文本节点，只替换整段完全匹配的文本及 data-tip/title/placeholder/aria-label；用户内容不翻。
   不发请求、不写库；新节点由 MutationObserver 按帧合并补翻。 */
(function () {
    'use strict';

    var COOKIE = 'nav_lang';
    var COOKIE_AGE = 365 * 24 * 3600;
    var SKIP_SELECTOR = [
        '.site-name', '.site-title', '.site-desc', '.site-url', '.site-meta',
        '.toc-num', '.tagcloud', 'pre', 'code', 'textarea',
        '[data-i18n-skip]'
    ].join(',');
    var ATTRS = ['data-tip', 'title', 'placeholder', 'aria-label'];

    /* ---------- 词条表（中文 → English） ---------- */
    var DICT = {
        /* 顶栏与快捷设置 */
        '更多工具与设置': 'More tools & settings',
        '更多': 'More',
        '快捷设置': 'Quick settings',
        '全部设置': 'All settings',
        '外观': 'Appearance',
        '排列': 'Layout',
        '显隐': 'Show / hide',
        '明暗': 'Light / dark',
        '自动': 'Auto',
        '浅色': 'Light',
        '深色': 'Dark',
        '皮肤': 'Theme',
        '背景特效': 'Background effects',
        '默认': 'Default',
        '极光': 'Aurora',
        '纸质': 'Paper',
        '日落': 'Sunset',
        '水墨': 'Ink',
        '简白': 'Plain',
        '书房': 'Study',
        '布局预设': 'Layout presets',
        '经典目录': 'Classic',
        '紧凑效率': 'Compact',
        '门户密度': 'Portal',
        '橱窗展示': 'Gallery',
        '移动优先': 'Mobile-first',
        '卡片': 'Cards',
        '大图标': 'Big icons',
        '媒体行': 'Media rows',
        '杂志': 'Magazine',
        '极简': 'Minimal',
        '分栏': 'Columns',
        '卡片布局': 'Card layout',
        '卡片密度': 'Card density',
        '紧凑': 'Compact',
        '舒适': 'Comfortable',
        '宽松': 'Relaxed',
        '简介行数': 'Description lines',
        '一行': 'One line',
        '两行': 'Two lines',
        '三行': 'Three lines',
        '卡片排序': 'Card order',
        '排序方式': 'Sort by',
        '默认顺序': 'Default order',
        '按常用度': 'Most used',
        '按名称': 'Name',
        '最近添加': 'Recently added',
        /* 2026-12-22:把常用度顺序写入默认顺序(写库前二次确认) */
        '把常用度顺序写入默认顺序': 'Write most-used order as default',
        '写入数据库给所有设备共用，会覆盖现有手工顺序': 'Saves to the database for all devices; overwrites your manual order',
        '把常用度顺序写入默认顺序？': 'Write most-used order as the default?',
        '写入并覆盖': 'Write & overwrite',
        '写入失败，请重试': 'Save failed, please retry',
        '显示内容': 'Visible content',
        '界面模式': 'Interface mode',
        '浏览': 'Browse',
        '专注': 'Focus',
        '逐项微调': 'Fine-tune',
        '左侧目录': 'Sidebar',
        '目录与页面': 'Sidebar & page',
        '页面宽度': 'Page width',
        '默认 1400px': 'Default 1400px',
        '铺满 100%': 'Full width 100%',
        '设置按钮': 'Settings button',
        '顶栏': 'Top bar',
        '左下角': 'Bottom left',
        '右下角': 'Bottom right',
        '回到顶部': 'Back to top',
        '全部收起分类': 'Collapse all categories',
        '全部展开分类': 'Expand all categories',
        '专注模式': 'Focus mode',
        '退出专注模式': 'Exit focus mode',
        '回到底部': 'Go to bottom',
        '上一分类': 'Previous category',
        '下一分类': 'Next category',
        '至少保留一个工具条动作': 'Keep at least one toolbar action',
        '当前没有分类可跳': 'No categories to jump to',
        '专注模式还没准备好': 'Focus mode is not ready yet',
        '顶部': 'Top',
        '横排贴右上，放在顶栏下方': 'Row at top-right, below the top bar',
        '竖排贴左下角（默认）': 'Column at bottom-left (default)',
        '竖排贴右下角，抬高避开回顶钮': 'Column at bottom-right, above the back-to-top button',
        '管的是左下那组圆按钮（回顶 / 皮肤 / 明暗 / 收起）；顶栏齿轮固定不动。':
            'Controls the round button group (top / theme / light-dark / collapse); the top-bar gear stays fixed.',
        '交互': 'Interaction',
        '背景': 'Background',
        '全部分类': 'All categories',
        '未分类': 'Uncategorized',
        '筛选': 'Filter',
        '筛名称 / 网址': 'Filter name / URL',
        '只看勾选': 'Selected only',
        '语言': 'Language',
        '中文': 'Chinese',
        '英文': 'English',
        '跟随系统': 'Follow system',
        '界面语言': 'Interface language',
        '切换后整页刷新，只影响这台设备': 'Reloads the page; affects this device only',

        /* 整理模式（2026-12-13 主区视图条「整理」） */
        '整理': 'Tidy',
        '撤销': 'Undo',
        '展开目录': 'Show sidebar',
        '完成': 'Done',
        '整理模式': 'Tidy mode',
        '整理站点顺序': 'Tidy site order',
        '退出整理模式': 'Exit tidy mode',
        '页面上的卡片直接拖拽换位，松手自动保存': 'Drag cards to reorder; drop to save',
        '拖到左侧目录条目可直接换分类；Esc 或再点一次退出':
            'Drop on a sidebar entry to move category; Esc or click again to exit',
        '整理模式 · ': 'Tidy mode · ',
        '拖拽卡片换位，松手自动保存；拖到左侧目录条目可直接换分类':
            'Drag to reorder, drop to save; drop on a sidebar entry to move category',
        '拖拽卡片换位，松手自动保存；目录已收起，展开左侧目录或右键卡片「换分类」再换组':
            'Drag to reorder, drop to save; the sidebar is hidden — open it or use “Move category” on the card',
        '保存中…': 'Saving…',
        '已保存': 'Saved',
        '排序已保存': 'Order saved',
        '移动中…': 'Moving…',
        '正在加载分类…': 'Loading categories…',

        /* 设置面板 tab 与小节 */
        '布局': 'Layout',
        '效果': 'Effects',
        '维护': 'Maintenance',
        '排序': 'Sort',
        '配色': 'Colors',
        '主题皮肤': 'Theme skins',
        '跟随系统明暗': 'Follow system theme',
        '关掉就固定浅色；想要深色请选「极光」皮肤':
            'Off = always light; pick the Aurora skin for dark.',
        '壁纸': 'Wallpaper',
        '页面效果': 'Page effects',
        '游客页内容': 'Guest page',
        '图标资产': 'Icon assets',
        '内置站点': 'Built-in sites',

        /* 设置面板：快捷键(2026-12-16) */
        '快捷键': 'Shortcuts',
        '启用键盘快捷键': 'Enable keyboard shortcuts',
        '关掉后下面这些快捷键全部停用，鼠标操作不受影响。':
            'When off, all shortcuts below stop working; mouse actions are unaffected.',
        '开关与改键只存这台浏览器，随整包备份一起走。改键时按 Esc 取消。':
            'Switches and rebinds are stored in this browser only and travel with full backups. Press Esc to cancel a rebind.',
        '恢复默认快捷键': 'Reset shortcuts',
        '固定按键': 'Fixed keys',
        '面板内的通用按键，不提供开关。': 'General keys inside panels; not configurable.',
        '命令面板': 'Command palette',
        '任意位置唤起：直接搜站点或跑常用命令': 'Open from anywhere to search sites or run common commands',
        '聚焦搜索框': 'Focus search box',
        '光标不在输入框时，一按跳到顶部搜索框': 'When not typing in a field, jump to the top search box',
        '搜索框一键三开': 'Open top 3 engines',
        '在搜索框里按：前三个引擎各开一页横向比较': 'Inside the search box: open the first three engines side by side',
        '最近使用直达': 'Recent sites 1–9',
        '打开「最近使用」里第 N 个站；Firefox 也认 Ctrl+1…9': 'Open the Nth site in Recently used (Ctrl+1–9 also works in Firefox)',
        '数字跳分类': 'Jump to category 1–9',
        '跳到目录第 N 个大类，接着可按字母选卡': 'Jump to the Nth category in the sidebar, then pick a card by letter',
        '字母选卡': 'Pick a card by letter',
        '选中当前大类第 N 张卡，回车打开': 'Highlight the Nth card in that category; press Enter to open',
        '上下移动': 'Move up / down',
        '打开选中项': 'Open selection',
        '打开选中的站点、命令或搜索结果': 'Open the highlighted site, command or search result',
        '关闭 / 退出': 'Close / exit',
        '关闭面板、清空搜索、退出专注或整理模式、取消多选': 'Close panels, clear search, leave focus or tidy mode, cancel multi-select',
        '搜索结果、右键菜单、命令面板里选择条目': 'Move through search results, context menus and the command palette',
        '点击改键': 'Click to rebind',
        '按 Esc 取消': 'Press Esc to cancel',
        '按下新快捷键…': 'Press new shortcut…',
        '已改键：{key}': 'Shortcut changed: {key}',
        '已恢复默认快捷键': 'Shortcuts reset to defaults',
        '单键只能配符号键；字母和数字请加上 Ctrl / Alt / Shift':
            'A bare key must be a symbol; add Ctrl / Alt / Shift for letters and digits',
        '和「{name}」冲突，换一个吧': 'Conflicts with “{name}”; try another',
        '这个按键不能用': 'That key cannot be used',

        /* 目录 */
        '目录': 'Contents',
        '形态': 'Mode',
        '常驻侧栏': 'Docked sidebar',
        '抽屉': 'Drawer',
        '展开全部': 'Expand all',
        '折叠全部': 'Collapse all',
        '列表样式': 'List style',
        '时间轴': 'Timeline',
        '胶囊': 'Pills',
        '柔光': 'Soft glow',
        '缎带': 'Ribbon',
        '显示数量': 'Show counts',
        '显示二级分类': 'Show subcategories',
        '显示三级分类': 'Show third level',
        '显示左侧目录': 'Show sidebar',
        '目录宽度': 'Sidebar width',
        '自适应': 'Auto',
        '窄栏': 'Narrow',
        '白卡': 'Card',
        '分类与目录管理': 'Categories & sidebar',
        '更多目录设置': 'More sidebar settings',

        /* 卡片与站点操作 */
        '添加站点': 'Add site',
        '编辑站点': 'Edit site',
        '新建站点': 'New site',
        '编辑': 'Edit',
        '删除': 'Delete',
        '置顶': 'Pin',
        '上移': 'Move up',
        '下移': 'Move down',
        '换分类': 'Change category',
        '关闭': 'Close',
        '取消': 'Cancel',
        '确定': 'OK',
        '保存': 'Save',
        '保存排序': 'Save order',
        '恢复默认': 'Restore defaults',
        '还没有站点': 'No sites yet',
        '导入': 'Import',
        '导出': 'Export',
        '导入书签': 'Import bookmarks',
        '导出书签': 'Export bookmarks',
        '导入（JSON / 书签）': 'Import (JSON / bookmarks)',
        '整包备份': 'Full backup',
        'WebDAV 备份': 'WebDAV backup',
        '浏览器直连 WebDAV，上传 / 恢复整包备份': 'Browser connects to WebDAV directly to upload / restore a full backup',
        '凭据只存这台浏览器，不经过服务器；需要 WebDAV 允许 CORS': 'Credentials stay in this browser and never touch the server; the WebDAV server must allow CORS',
        '目录 URL': 'Folder URL',
        '用户名': 'Username',
        '密码': 'Password',
        '浏览器直连 WebDAV：服务器必须允许跨域（PROPFIND / PUT / GET 与 Authorization 头）。不支持时会提示 CORS，不会回落到服务端代理。': 'Browser connects to WebDAV directly: the server must allow cross-origin PROPFIND / PUT / GET and the Authorization header. Without CORS support you will see an error; there is no server-side proxy fallback.',
        '目录要先在 WebDAV 里建好；凭据只存这台浏览器，整包备份不会带密码。': 'Create the folder in WebDAV first. Credentials stay in this browser; full backups never include the password.',
        '测试连接': 'Test connection',
        '立即备份': 'Back up now',
        '读取备份列表': 'List backups',
        '远程备份': 'Remote backups',
        '只列出 nav_backup*.json。恢复会覆盖这台浏览器的本机数据，服务端站点库不受影响。': 'Lists only nav_backup*.json. Restoring overwrites local data in this browser; the server-side site library is untouched.',
        '清除本机配置': 'Clear local config',
        '恢复所选': 'Restore selected',
        '认证失败：检查用户名 / 密码': 'Authentication failed: check the username / password',
        '没有权限：检查账号对目录的读写权限': 'Permission denied: check this account\'s read/write access to the folder',
        '目录不存在：先在 WebDAV 里建好这个目录': 'Folder not found: create it in WebDAV first',
        '服务器不允许该方法（PROPFIND / PUT）': 'The server does not allow this method (PROPFIND / PUT)',
        '连不上：可能是地址 / 证书 / CORS。浏览器直连要求 WebDAV 允许跨域（含 PROPFIND、PUT、Authorization）': 'Cannot connect: check the URL / certificate / CORS. Direct browser access requires WebDAV to allow cross-origin PROPFIND, PUT and Authorization',
        '请求失败': 'Request failed',
        '先填 WebDAV 目录 URL': 'Enter the WebDAV folder URL first',
        '地址要以 http:// 或 https:// 开头': 'The URL must start with http:// or https://',
        '正在连接…': 'Connecting…',
        '连接成功，目录可读': 'Connected; the folder is readable',
        '本机存储空间不足，WebDAV 配置未保存': 'Local storage is full; WebDAV config was not saved',
        '备份模块未加载': 'Backup module is not loaded',
        '正在打包本机数据…': 'Packing local data…',
        'WebDAV 备份完成': 'WebDAV backup complete',
        '服务器返回的不是合法 WebDAV XML': 'The server did not return valid WebDAV XML',
        '正在读取备份列表…': 'Reading backup list…',
        '目录里没有 nav_backup*.json': 'No nav_backup*.json in this folder',
        '目录里没有备份文件': 'No backup files in this folder',
        '先读取列表并选择一个备份': 'List backups and select one first',
        '正在下载备份…': 'Downloading backup…',
        '不是可识别的整包备份': 'Not a recognized full backup',
        '备份已下载，等待确认覆盖…': 'Backup downloaded; waiting for overwrite confirmation…',
        '已清除这台浏览器里的 WebDAV 配置': 'WebDAV config cleared from this browser',
        '凭据只存在这台浏览器，不随整包备份导出': 'Credentials stay in this browser and are not included in full backups',
        'WebDAV 弹窗未加载': 'WebDAV dialog is not loaded',
        '整包恢复': 'Full restore',
        '备份到文件夹': 'Back up to folder',
        '从文件夹恢复': 'Restore from folder',
        '上传工具': 'Upload tool',
        '链接测活': 'Check links',
        '本机统计': 'Local stats',
        '足迹热力图': 'Activity heatmap',
        '本地化全部图标': 'Cache all icons',

        /* 常见提示与空态 */
        '没有匹配的站点': 'No matching sites',
        '清除筛选': 'Clear filters',
        '加载中…': 'Loading…',
        '加载中...': 'Loading…',
        '请稍候': 'Please wait',
        '搜索': 'Search',
        '搜索站点或网址': 'Search sites or URLs',
        '最近使用': 'Recent',

        /* 设置面板：外观段 */
        '以下项目全部只存本机浏览器，不影响其他设备、不进导出文件。': 'These settings live in this browser only — they do not affect other devices and are not included in exports.',
        '本机偏好只存这台浏览器；管理员系统维护仅主人可用': 'Local preferences stay in this browser; system maintenance is owner-only.',
        '访客模式（本机暂存）：书签与外观只存这台浏览器；严格只读，不写服务器': 'Guest mode (local): bookmarks and appearance stay in this browser; strictly read-only, nothing is written to the server.',
        '主题色': 'Accent color',
        '从壁纸取色': 'Pick from wallpaper',
        '壁纸换色 → 主题色自动跟随': 'Wallpaper change → accent follows',
        '跟随主题（默认）': 'Follow theme (default)',
        '靛蓝': 'Indigo', '天蓝': 'Sky', '翠绿': 'Emerald', '琥珀': 'Amber', '赤红': 'Red', '紫罗兰': 'Violet',
        '自定义主题色': 'Custom accent',
        '分栏细节（选了「分栏」才生效）': 'Column details (active when Columns is selected)',
        '分几栏': 'Number of columns',
        '2 栏': '2 columns', '3 栏(默认)': '3 columns (default)', '4 栏': '4 columns',
        '每栏几列': 'Columns per group',
        '跟着宽度走（默认）': 'Follow width (default)',
        '一列': 'One', '两列': 'Two',
        '每个分类对齐顶部': 'Align each category to the top',
        '分栏里每条只有「图标 + 站名」一行，简介、标签、网址都不显示。': 'In Columns view each entry is a single icon + name line; description, tags and URL are hidden.',
        '布局细节(对「大图标」布局生效)': 'Icon layout details (applies to Big icons)',
        '每行最多': 'Max per row',
        '自动（随宽度）': 'Auto (by width)',
        '4 个': '4', '6 个': '6', '8 个': '8', '10 个': '10', '12 个': '12',
        '对齐方式': 'Alignment',
        '左对齐（铺满）': 'Left (fill)',
        '居中分段': 'Centered groups',
        '两端对齐（中间等距）': 'Justified',
        '等距分布': 'Space evenly',
        '图标大小': 'Icon size',
        '小 28': 'Small 28', '标准 34': 'Standard 34', '大 44': 'Large 44', '特大 56': 'XL 56',
        '图标间距': 'Icon spacing',
        '整页外观，差异明显': 'Whole-page looks, clearly different',
        '壁纸模式：背景特效暂不可调（会和壁纸叠在一起）；明暗与皮肤照常可切。': 'Wallpaper mode: background effects are off (they would stack over the wallpaper); light/dark and theme still work.',
        '壁纸模式：明暗 / 皮肤 / 特效暂不可调；清除壁纸后恢复。': 'With a wallpaper on, light/dark, theme and effects are locked; clear it to change them.',
        '未设置壁纸': 'No wallpaper',
        '更换壁纸': 'Change wallpaper',
        '清除壁纸': 'Clear wallpaper',
        '无背景': 'No background',
        '遮罩浓度': 'Overlay opacity',
        '往主题底色方向压一层，提高壁纸上文字的可读性': 'Adds a theme-colored layer so text stays readable on the wallpaper',
        '模糊度': 'Blur',
        '高斯模糊壁纸本身；顶栏 / 卡片不受影响': 'Gaussian blur on the wallpaper only; top bar and cards stay sharp',
        '背景强度': 'Effect strength',
        '只调背景特效层的浓度，文字、卡片、目录不受影响': 'Adjusts the effect layer only; text, cards and sidebar are unaffected',
        '点击波纹': 'Click ripple',
        '桌宠物（小鲸鱼）': 'Desktop pet (whale)',
        '页面上一只小鲸鱼：点击说话、拖拽挪窝。': 'A little whale on the page — click to talk, drag to move.',
        '显示时钟问候': 'Clock & greeting',
        '自定义倒计时': 'Custom countdown',
        '字号': 'Font size',
        '（只放大文字，不改卡片列数）': '(Text only; card columns stay the same)',
        '(9 项)': '(9 items)',
        '小': 'Small', '大': 'Large', '特大': 'XL',
        '显示顶部搜索框': 'Show top search bar',
        '拼音首字母搜索': 'Pinyin initials search',
        '显示「最近使用」行': 'Show the Recent row',
        '显示「我的 HTML 工具」': 'Show My HTML tools',
        '卡片显示详细网址': 'Show full URL on cards',
        '网址显示': 'URL display',
        '单行截断（默认）': 'Single line (default)',
        '完整换行': 'Wrap fully',
        '卡片显示编辑 ✎ / 删除 × 按钮': 'Show edit / delete buttons on cards',
        '常显卡片操作按钮': 'Always show card actions',
        '显示站点标签': 'Show site tags',
        '显示「内置网站」分类': 'Show the “Built-in sites” category',
        '「内置网站」分类已隐藏，站点还在库里。': 'The “Built-in sites” category is hidden; its sites are still saved.',
        '重新显示': 'Show again',
        '显示体检状态': 'Show link status',
        '选左下或右下后，顶栏那个齿轮会变成页面角落的圆按钮，点开还是同一套设置。': 'Choosing bottom left / right turns the top-bar gear into a round corner button that opens the same settings.',
        '卡片操作：右键(触屏长按)打开菜单，可编辑 / 置顶 / 上移下移 / 换分类 / 删除': 'Card actions: right-click (or long-press) opens a menu to edit / pin / move / recategorize / delete',

        /* 顶栏菜单与维护工具 */
        'AI 找网站': 'AI site finder',
        'AI 分类': 'AI categorize',
        'AI 接口': 'AI API',
        '标签筛选': 'Tag filter',
        '本机数据': 'Local data',
        '整包恢复（本机）': 'Full restore (local)',
        '导出书签（HTML）': 'Export bookmarks (HTML)',
        '链接检测 / AI 提示词': 'Link check / AI prompt',
        '本机工具': 'Local tools',
        '保养维护(本机)': 'Maintenance (local)',
        '访客书签 JSON': 'Guest bookmarks JSON',
        '主人态': 'Owner mode',
        '访客态': 'Guest mode',
        '主人登录': 'Owner sign-in',
        '退出主人态': 'Exit owner mode',
        '游客页（只读）': 'Guest page (read-only)',
        '查看访客端': 'View guest page',
        '关闭目录': 'Close sidebar',
        '打开只读访客端，查看别人眼中的页面': 'Open the read-only guest page to see what visitors see',
        '分类': 'Categories',
        '视图': 'View',
        '多选': 'Select',
        '清空': 'Clear',
        '星标': 'Starred',
        '添加搜索引擎': 'Add search engine',
        '全部展开': 'Expand all',
        '全部折叠': 'Collapse all',
        '正在查看:': 'Viewing:',
        '返回全部': 'Back to all',
        '在此分类新建站点': 'New site in this category',
        '重命名分类': 'Rename category',
        '隐藏这个分类': 'Hide this category',
        '显示这些站点': 'Show these sites',
        '无匹配结果，换个关键词试试': 'No matches — try another keyword',
        '纯色图标': 'Solid color',
        '在线获取': 'Fetch online',
        '本地图标': 'Local icon',
        '图标文字': 'Icon letter',
        '字体大小': 'Font size',
        '颜色': 'Color',
        '站点网址': 'Site URL',
        '点选一个候选作为图标': 'Click a candidate to use as the icon',
        '选择大类…': 'Pick a category…',
        '填入该大类网址': 'Fill in that category URL',
        '全部填入并检测': 'Fill all and check',
        '最旧 50 条': 'Oldest 50',
        '继续上次体检': 'Resume last check',
        '含子网页': 'Include subpages',
        '测试结果': 'Results',
        '只看打不开': 'Broken only',
        '停止': 'Stop',
        '本机复测': 'Recheck locally',
        '开始检测': 'Start check',
        '链接检测': 'Link check',
        'AI 提示词': 'AI prompt',
        '粘贴导入': 'Paste to import',
        '检测全部': 'Check all',
        '只重测勾选': 'Recheck selected',
        '含休眠站': 'Include dormant',
        '全部': 'All',
        '失败': 'Failed',
        '未测': 'Untested',
        '打不开': 'Unreachable',
        '可连': 'Reachable',
        '休眠': 'Dormant',
        '找替代网址': 'Find a replacement URL',
        '规范化网址': 'Normalize URLs',
        '补全分类标签': 'Fill category tags',
        '复制提示词与清单': 'Copy prompt and list',
        '解析预览': 'Parse preview',
        '仅补空字段': 'Fill empty fields only',
        '覆盖已有': 'Overwrite existing',
        '应用勾选条目': 'Apply selected items',
        '导入浏览器书签': 'Import browser bookmarks',
        '导入方式': 'Import mode',
        '合并（保留现有）': 'Merge (keep existing)',
        '覆盖（先清空现有站点）': 'Replace (clear existing sites)',
        '覆盖会删除当前全部站点(含内置与休眠),只保留这次导入的内容':
            'Replace deletes all current sites (built-in and dormant included); only this import remains.',
        '全选可见': 'Select all shown',
        '取消全选': 'Clear selection',
        '选择书签文件（.html）': 'Choose a bookmark file (.html)',
        '合并为一个站点': 'Merge into one site',
        '分别导入': 'Import separately',
        '上传本机 HTML 小工具': 'Upload a local HTML tool',
        '+ 上传本机 HTML 小工具': '+ Upload a local HTML tool',
        '每 5 分钟': 'Every 5 minutes',
        '每 10 分钟': 'Every 10 minutes',
        '待机': 'Idle', '吃饭': 'Eat', '玩耍': 'Play', '节日': 'Holiday', '表演': 'Perform',
        '网格': 'Grid',
        '壁纸模式：明暗 / 皮肤 / 特效暂不可调，清除壁纸后恢复。': 'With a wallpaper on, light/dark, theme and effects are locked; clear it to change them.',
        '跟随明暗调整深浅': 'Adjusts shade with light/dark',
        '导出 JSON': 'Export JSON',
        '工具名称': 'Tool name',
        '简介': 'Description',
        '备注': 'Note',
        '标准': 'Standard',
        '大类': 'Category',
        '条数': 'Items',
        '展开 / 收起': 'Expand / collapse',
        '用自带 Key，候选只存本机': 'Bring your own key; candidates stay local',
        '重判本机书签，补齐标签': 'Re-tag local bookmarks',
        'AI 接口与对话': 'AI API & chat',
        '接口/Key/模型只存本机；对话在桌宠': 'Endpoint / key / model stay on this device; chat lives in the pet settings.',
        '接口/Key/模型只存本机': 'Endpoint / key / model stay local',
        '按分类推荐，测活去重后导入': 'Recommend by category; check and dedupe before import',
        '重判分类，补齐标签，逐条采纳': 'Re-judge categories, fill tags, accept one by one',
        '添加本机站点': 'Add local site',
        '添加本机': 'Add local',
        '服务端数据': 'Server data',
        'HTML 工具': 'HTML tools',
        '内置网站': 'Built-in sites',
        '我的 HTML 工具': 'My HTML tools',
        '本地托管': 'Local hosting',
        '（最大 2MB，仅存本地）': '(max 2 MB, stored locally)',
        '一次批量检测，不用逐个点': 'Batch check — no site-by-site clicking',
        '第 1 步：生成提示词并复制': 'Step 1: generate the prompt and copy it',
        '必应今日': 'Bing today',

        /* ---------- 2026-11-23 补:添加/编辑站点弹窗(表单字段、占位符、按钮) ---------- */
        '名称': 'Name',
        '网址': 'URL',
        '二级分类': 'Subcategory',
        '（可选）': '(optional)',
        '三级': 'Level 3',
        '标签': 'Tags',
        '（可选，逗号分隔，最多 8 个；点卡片上的标签可按标签筛选）': '(optional, comma-separated, up to 8; click a card tag to filter)',
        '抓取': 'Fetch',
        '识别标题/图标': 'Detect title/icon',
        '选择图标': 'Choose icon',
        '抓取对方首页的 <title>、favicon 和 description': "Fetch the site's <title>, favicon and description",
        '选择图标:纯色文字 / 在线获取 / 本地上传': 'Choose icon: color letter / online / upload',
        '按网址抓取对方网站的 meta description': "Fetch the site's meta description",
        '高级选项（子网页 / 备用网址）': 'Advanced (sub-pages / alternate URLs)',
        '子网页 / 子站点': 'Sub-pages / sub-sites',
        '自定义': 'Custom',
        '(可选,点卡片底部的「子页/备用」胶囊选择)': '(optional, pick via the sub-page/alternate pill)',
        '添加子页': 'Add sub-page',
        '备用网址 / 镜像': 'Alternate URLs / mirrors',
        '(可选,同一站点资源站/备份/新域名等,点胶囊选择)': '(optional: mirror, backup domain, etc.)',
        '添加备用网址': 'Add alternate URL',
        '保存后继续添加': 'Keep adding after save',
        '关闭此表单': 'Close this form',
        '再加一个站点表单（批量添加，最多 20 个）': 'Add another site form (batch add, max 20)',
        '例如：DHL Express': 'e.g. DHL Express',
        '（可选，逗号分隔，最多 8 个）': '(optional, comma-separated, up to 8)',
        '（仅自己可见）': '(visible only to you)',
        '如：3 个号，主号 Plus 到 12/20': 'e.g. 3 accounts, main Plus until 12/20',
        'dhl.com（自动加 https://）': 'dhl.com (https:// added automatically)',
        '输入新名称即新建': 'Type a new name to create one',
        '如：视频': 'e.g. Video',
        '如：图生视频': 'e.g. Image-to-video',
        '一句话说明用途': 'One line on what it is for',
        '如：免费，常用，推理': 'e.g. free, common, reasoning',
        '站点': 'Site',
        '个表单': 'forms',
        '最多': 'Up to',
        '先填写网址': 'Fill in the URL first',
        '抓取失败，可手动填写': 'Fetch failed — fill it in manually',
        '已填入简介': 'Description filled',

        /* ---------- 2026-11-23 补:设置面板(维护 / 排序 / 内容) ---------- */
        '本机排序': 'Local order',
        '本机偏好 · 分类排序': 'Local preferences · Category order',
        '调顺序 / 显隐后点“保存排序”生效；隐藏的分类不在页面显示': 'Reorder or hide, then click “Save order”; hidden categories stay off the page.',
        '只调整这台浏览器上的分组顺序与显隐，不写主人库；保存后刷新保持。不含管理员开关。': 'Reorders and hides groups on this browser only; nothing is written to the library. It does not touch admin switches.',
        '显示范围': 'Visibility scope',
        '公开：全部未隐藏站点': 'Public: all visible sites',
        '仅内置站点': 'Built-in sites only',
        '保存并刷新访客页': 'Save and refresh the guest page',
        '只影响访客页公开快照；主人页始终显示全部站点。切换「仅内置站点」后，快照只包含内置清单里的站点。': 'Affects the guest snapshot only; the owner page always shows every site. With “Built-in sites only”, the snapshot contains just the built-in list.',
        '图标本地化': 'Icon localization',
        '一键本地化': 'Localize all',
        '把内置清单里新增的站点补进数据库，不影响你自定义的条目。': 'Adds new built-in sites to the database; your own entries are untouched.',
        '恢复内置站点': 'Restore built-in sites',
        '管理员系统维护': 'Admin maintenance',
        '显示卡片编辑 / 删除小按钮': 'Show card edit / delete buttons',
        '左侧目录的显隐、样式和层级，都在本页「目录与页面」里设置；快捷设置的「显隐」里也有一个开关。': 'Sidebar visibility, style and depth live in “Sidebar & page”; the quick Show / hide panel has a switch too.',
        '也可以到 ⚙ 设置 →「分类排序」里点眼睛图标恢复。': 'You can also restore it in ⚙ Settings → Category order with the eye icon.',
        '还没有站点，点右上角“添加站点”，或在 ⚙ 设置里“恢复内置站点”。': 'No sites yet. Click “Add site” at the top right, or “Restore built-in sites” in ⚙ Settings.',
        '选择图片（≤300KB，存本机服务）': 'Choose an image (≤300 KB, stored locally)',
        '（跟随「显示时钟问候」开关，只存这台浏览器）': '(follows the clock greeting switch; this browser only)',
        '上传': 'Upload',
        '添加': 'Add',
        '复制': 'Copy',
        '模型': 'Model',
        '自定义搜索引擎': 'Custom search engine',
        '搜索网址模板': 'Search URL template',
        '已添加的自定义引擎(换浏览器/清缓存后需重加):': 'Engines you added (clearing storage removes them):',
        '上传 HTML 单文件工具': 'Upload a single-file HTML tool',
        'HTML 文件': 'HTML file',
        '编辑工具': 'Edit tool',

        /* ---------- 2026-11-23 补:链接检测 / 导入 / AI 弹窗 ---------- */
        '网址列表（可粘贴整段文本，自动提取网址；超 32 条自动分批，可中断续测）': 'URL list (paste a whole paragraph; URLs are extracted; batches of 32, resumable)',
        '批量测活 · 复制提示词 · 粘贴回复预览后写库': 'Batch check · copy prompt · paste reply, preview, save',
        '把清单发给任意 AI，再把整段回复粘回「粘贴导入」页签；提示词可直接在上方文本框里改。': 'Send the list to any AI, paste the whole reply into “Paste to import”; edit the prompt in the box above.',
        '解析收藏夹 HTML，预览后入库': 'Parse a bookmark HTML, preview, then import',
        '文件夹 → 大类 / 小分类；没有文件夹的书签进「未分类」；与导航里已有的网址相同会走更新不新建': 'Folders → category/subcategory; loose bookmarks go to “Uncategorized”; existing URLs are updated, not duplicated',
        '合并后分类以第一次出现的那条为准，其余网址作为它的子网页；库里已经单独存在的同类站点不会自动删除': 'After merging, the first occurrence becomes the parent; other URLs become sub-pages; separate existing sites are kept',
        '导入时抓取网站简介（meta description）': 'Fetch descriptions (meta description) when importing',
        '逐条访问每个网址读简介，条数多时要等几分钟；有些站会拒抓（403）或超时，失败就保留书签原有简介': 'Visits each URL for its description; many URLs take minutes; 403s and timeouts keep the bookmark description',
        '全站共用：找网站 · 桌宠': 'Shared: site finder · pet',
        '填一份 OpenAI 兼容接口（DeepSeek 只是最常见的例子）。「AI 找网站」和桌宠的聊天、AI 碎碎念、查余额都用这一份。': 'One OpenAI-compatible endpoint (DeepSeek is just the usual example) powers “AI site finder”, pet chat, musings and balance checks.',
        '不接也完全不影响': 'Optional — nothing breaks',
        '——找网站有手动模式，桌宠本地碎碎念、动画、互动一切照旧。': '— the site finder has a manual mode; the pet still muses, animates and interacts locally.',
        '接口状态': 'Endpoint status',
        '检测中': 'Checking',
        '接口地址（Base URL）': 'Endpoint (Base URL)',
        '检测模型': 'Detect models',
        '可用 0/0': 'Available 0/0',
        '测试全部': 'Test all',
        '填好接口地址后自动检测（如 Magpie：http://127.0.0.1:3425/v1）': 'Detected automatically once the endpoint is set (e.g. Magpie: http://127.0.0.1:3425/v1)',
        '高级：按任务分配模型（可选，空 = 跟随默认模型）': 'Advanced: model per task (optional; empty = default)',
        '分类模型': 'Categorization model',
        '清除记忆（不可恢复）': 'Clear memory (cannot be undone)',
        '测当前模型': 'Test current model',
        '最近 AI 调用（排查用，只留摘要）': 'Recent AI calls (debugging, summaries only)',
        '刷新记录': 'Refresh log',
        '接口挂了 / 模型拒答 / 解析失败，这里能看出是哪一步': 'Endpoint down / refusal / parse failure — see which step failed here.',
        '小分类（可选）': 'Subcategory (optional)',
        '（不指定，大类直属）': '(none — directly under the category)',
        '代理（可选）': 'Proxy (optional)',
        '补充要求（类似网站 / 额外限制，可不填）': 'Extra requirements (similar sites / limits, optional)',
        '生成候选网站': 'Generate candidates',
        '无 API 手动模式': 'No-API manual mode',
        '— 没配接口也能用：提示词复制到任意 AI，回复粘贴回来': '— works without an endpoint: copy the prompt to any AI, paste the reply back',
        '第 3 步：解析并预览（预览后照常测活并导入）': 'Step 3: parse and preview (then check and import)',
        '生成候选后在这里测活并导入': 'Check and import after generating',
        '测活并导入所选': 'Check and import selected',
        '只列建议调整的条目，逐条决定是否采纳': 'Only suggested changes; accept one by one',
        '范围': 'Scope',
        '全部站点': 'All sites',
        '未分类（含「自定义」）': 'Uncategorized (incl. custom)',
        '指定大类…': 'Pick a category…',
        '开始分类': 'Start categorizing',
        '条数是一次处理总量；超过 40 条会自动分批（每批 40 条），不会截断。': 'Count is the total per run; over 40 is split into batches of 40, never truncated.',
        '没配 AI 接口?': 'No AI endpoint?',
        '复制提示词去任意 AI 跑，回复整段粘回来': 'Copy the prompt to any AI and paste the whole reply back',
        '第 3 步：解析并对比': 'Step 3: parse and compare',
        'AI 分类 + 标签': 'AI categories + tags',

        /* ---------- 2026-11-23 补:按钮 tooltip / aria(多行说明按行匹配,见 translateMultiLine) ---------- */
        '打开目录': 'Open sidebar',
        'AI 工具': 'AI tools',
        'AI 找网站 / 重新分类 / 配置接口': 'AI site finder / re-categorize / endpoint settings',
        '手动添加一条本机书签': 'Add a local bookmark',
        '只存这台浏览器，不写服务器': 'Stored in this browser only',
        '网址 + 名称 + 分类，批量最多 20 个': 'URL + name + category; up to 20 at a time',
        '体检篮（本机）': 'Health basket (local)',
        '待清理 / 待测活的站点': 'Sites to clean up / to check',
        '体检发现打不开的站会叼到这里，逐个修 URL 或删除': 'Sites that fail the check land here — fix the URL or delete them',
        '上传 HTML 工具 / 链接测活 / 数据导入导出': 'Upload HTML tools / link check / import & export',
        '本机数据 / 本机工具 / 导入导出': 'Local data / local tools / import & export',
        '标签管理': 'Tag manager',
        '多选 = 同时满足，可与搜索框叠加过滤': 'Multiple tags = AND; stacks with the search box',
        '多选模式': 'Multi-select',
        '勾选卡片后可批量打开、收藏、分类或删除': 'Tick cards to open, star, categorize or delete in bulk',
        '批量选择': 'Multi-select',
        '导入浏览器书签（HTML）或 JSON': 'Import bookmarks (HTML) or JSON',
        '书签 / 工具 / 分组 / 外观 / 桌宠 / 足迹': 'Bookmarks / tools / groups / appearance / pet / history',
        '打包成一个文件': 'packed into one file',
        '不含 API Key，换机需重填': 'API keys excluded; re-enter on a new device',
        '用浏览器 File System 选一个本地文件夹': 'Pick a local folder with the File System API',
        '整包备份直接写进去；不经过服务器': 'Backups are written straight in; no server involved',
        '列出指定文件夹里的整包备份，确认后覆盖恢复': 'List backups in that folder and restore over this browser',
        '需要 Chrome / Edge 等 Chromium 浏览器': 'Requires Chrome / Edge (Chromium)',
        '从整包备份文件恢复这台浏览器的本机数据（覆盖式）': 'Restore this browser from a backup file (overwrites)',
        '浏览器收藏夹格式 HTML': 'Browser bookmark HTML',
        '书签全字段 / 工具元数据 / 分组顺序与隐藏 / 本机偏好': 'All bookmark fields / tool metadata / group order & hidden / local prefs',
        '打包成 JSON': 'packed as JSON',
        'AI Key 默认不导出明文；工具 HTML 一并纳入，文件可能偏大': 'API keys stay masked by default; tool HTML is included, so files can be large',
        '本机书签的使用与点击统计': 'Usage and click stats for local bookmarks',
        '只读写这台浏览器，不发请求': 'Reads and writes this browser only',
        '本机足迹的点击热力图': 'Click heatmap of local history',
        '本机书签保养分组 / 体检记录 / 网址规整，只读写这台浏览器': 'Local bookmark maintenance groups / health log / URL cleanup, all local',
        '把书签图标抓回本机 IDB 缓存': 'Cache bookmark icons in local IDB',
        '受浏览器跨域限制，不能保证全部成功；不做任何服务端下载；缓存随整包备份一起走': 'Cross-origin limits apply; nothing downloads server-side; the cache travels with backups',
        '上传 HTML 工具': 'Upload HTML tool',
        '支持 .html / .htm，单个最大 2MB；数据仅存本机': 'Supports .html / .htm up to 2 MB; data stays local',
        '批量检测网址是否还能打开': 'Batch-check whether URLs still work',
        '批量检测链接、复制 AI 提示词、粘贴回复预览后写库': 'Batch link check, copy the AI prompt, paste and preview the reply',
        '只导出你自定义的站点与工具，不含内置站点': 'Exports only your own sites and tools, not built-in ones',
        '导入 JSON / 浏览器书签，只新增或更新': 'Import JSON / bookmarks; add or update only',
        '大类 / 小分类变成文件夹，浏览器「导入收藏夹」可读回': 'Categories become folders readable by browser bookmark import',
        '站点范围与 JSON 导出一致': 'Same site set as the JSON export',
        '本机设置 / 外观 / 桌宠 / 足迹': 'Local settings / appearance / pet / history',
        '打包成一个文件（不含服务端站点库）': 'packed into one file (server site library excluded)',
        '只读访客页：默认站点来自公开快照，导入只存对方浏览器': 'Guest view: sites come from the public snapshot; imports stay in that browser',
        '跟随系统的明暗设置': 'Follow the system light/dark setting',
        '始终浅色，不跟系统': 'Always light, ignore the system',
        '始终深色，不跟系统': 'Always dark, ignore the system',
        '红色': 'Red', '橙色': 'Orange', '黄色': 'Yellow', '绿色': 'Green',
        '青色': 'Cyan', '蓝色': 'Blue', '紫色': 'Purple', '粉色': 'Pink',
        '自定义颜色': 'Custom color',
        '复制皮肤 JSON': 'Copy skin JSON',
        '粘贴 JSON 导入': 'Import pasted JSON',
        '把皮肤 JSON 粘贴到这里': 'Paste skin JSON here',
        '换浏览器或分享给朋友：复制 JSON 发过去，对方点「粘贴 JSON 导入」；导入时会去掉 @import 和 url()': 'Moving browsers or sharing with a friend: send the copied JSON and use “Import pasted JSON”; @import and url() are stripped on import.',
        '已复制皮肤 JSON': 'Skin JSON copied',
        '浏览器不让读剪贴板，请手动粘贴到下方': 'Clipboard access denied; paste it below manually',
        '请先粘贴皮肤 JSON': 'Paste skin JSON first',
        '皮肤 JSON 解析失败': 'Could not parse skin JSON',
        '不是 Flori-Nav 皮肤 JSON': 'Not a Flori-Nav skin JSON',
        '皮肤 JSON 里的颜色格式不对': 'Invalid color in skin JSON',
        '皮肤 JSON 里的圆角格式不对': 'Invalid radius in skin JSON',
        '皮肤 CSS 太长(上限 20000 字符)': 'Skin CSS is too long (20,000 chars max)',
        '皮肤 JSON 里没有可导入的字段': 'Skin JSON has no importable fields',
        '保存失败,请检查浏览器存储': 'Save failed; check browser storage',
        '已导入皮肤(已去掉 @import / url())': 'Skin imported (@import / url() stripped)',
        '已导入皮肤': 'Skin imported',
        '默认蓝灰': 'Default blue-grey',
        '冷色渐变、轻发光': 'Cool gradient with a soft glow',
        '米白纸感、柔边框': 'Paper white with soft borders',
        '暖橙紫、低饱和': 'Warm orange-purple, low saturation',
        '黑白墨色、强对比': 'Ink black and white, high contrast',
        '纯白极简、去装饰': 'Pure white, minimal',
        '深木色、暖黄光': 'Dark wood with warm light',
        '页面分类': 'Page categories',
        'DeepSeek 等兼容接口，全站共用': 'OpenAI-compatible endpoint, shared site-wide',
        '同时满足才显示，可叠加搜索过滤': 'All selected tags must match; stacks with search',
        '体检篮': 'Health basket',
        '死链篮': 'Dead links',
        '保养': 'Maintenance',
        'URL 卫生': 'URL hygiene',
        '唤醒': 'Wake',
        '收起来的站不在分类里，但数据一条没动；点「唤醒」就回到原来的分类。': 'Dormant sites leave the categories but keep all data; “Wake” puts them back.',
        '还没有休眠的站。在上方保养列表里点 💤 就能把不想看见的站先收起来，不用删。': 'No dormant sites. Click 💤 in the maintenance list to tuck a site away without deleting it.',
        '支持 .html / .htm 单文件，最大 2MB；工具自己存在 localStorage 的数据按': 'Supports single .html / .htm files up to 2 MB; tool localStorage data is keyed by',
        '本站域名': "this site's domain",
        '共享（不是按文件隔离），重命名工具不会丢它的数据。名称 / 简介 / 图标留空时自动从文件里的 <title>、meta description、favicon 提取。': "shared (not per file), so renaming keeps its data. Empty name/description/icon are read from the file's <title>, meta description and favicon.",
        '只改这几项：托管地址与文件本身不动，工具存在本机的数据照常保留。': 'Only these fields change; the hosted URL and file stay put, and local tool data is kept.',
        '语法：把搜索词所在的位置写成': 'Syntax: put the placeholder where the query goes',
        '，搜索时自动替换成关键词。例:': ', replaced with the keyword at search time. e.g.',
        '找网站固定用上面的默认模型；这里只覆盖分类，建议选低温、稳定的模型。桌宠模型在「宠物设置 → 💬 聊天」里改。': 'Site finding always uses the default model; this only overrides categorization — a low-temperature, stable model works best. The pet model lives in Pet settings → 💬 Chat.',
        '生成候选 → 自动测活 → 去重导入': 'Generate → auto-check → dedupe and import',
        '背景皮肤': 'Background theme',
        '无': 'None',
        '还没有倒计时': 'No countdowns yet',
        '↑↓ 选择 · Enter 执行 · Esc 关闭': '↑↓ select · Enter run · Esc close',
        '🎲 随机来一个': '🎲 Surprise me',
        '🎬 动作点播…': '🎬 Request an action…',
        '🍚 喂食': '🍚 Feed',
        '❤️ 状态': '❤️ Status',
        '🎭 演出与声音': '🎭 Perform & sound',
        '🖼 来张表情包': '🖼 Send a sticker',
        '🌊 海浪声': '🌊 Waves',
        '🌧 雨声': '🌧 Rain',
        '🔔 通知测试': '🔔 Test notification',
        '⌨️ 指令列表': '⌨️ Command list',
        '已选 {n} 项': '{n} selected',
        '加标签': 'Add tags',
        '打开': 'Open',
        '收藏': 'Star',
        '退出': 'Exit',
        '复制链接': 'Copy link',
        '全选当前可见': 'Select all visible',
        '换分类到…': 'Move to category…',
        '(清空小分类)': '(Clear subcategory)',
        '追加标签,逗号分隔': 'Tags, comma separated',
        '先选目标大类': 'Pick a target category first',
        '先填标签': 'Enter tags first',
        '先选择站点': 'Select a site first',
        '全部撤销': 'Undo all',
        '页面脚本没加载完,请刷新后重试': 'Page scripts not loaded; refresh and retry',
        '批量操作失败': 'Batch action failed',
        '已打开 {n} 个站点': 'Opened {n} sites',
        '已收藏 {n} 个站点': 'Starred {n} sites',
        '已复制 {n} 条链接': 'Copied {n} links',
        '已移动到 {cat}': 'Moved to {cat}',
        '已删除 {n} 个站点': 'Deleted {n} sites',
        '已恢复 {n} 个站点': 'Restored {n} sites',
        '已换分类 {n} 个': 'Moved {n} sites',
        '已加标签 {n} 个': 'Tagged {n} sites',
        '已批量恢复,刷新看看': 'Restored; refresh to see changes',
        '已休眠 {n} 个站点': 'Dormant {n} sites',
        '打开链接': 'Open link',
        '置底': 'Pin to bottom',
        '删除本机书签': 'Delete local bookmark',
        '已复制链接': 'Link copied',
        '复制失败,请手动复制': 'Copy failed; copy manually',
        '其余批量动作:复制链接 / 全选 / 换分类 / 加标签 / 休眠': 'More batch actions: copy links / select all / move category / add tags / dormant',
        '收起来,不进分类;数据一条不动,体检篮 → 保养 页下方可唤醒': 'Hide from categories; data untouched; restore under Maintenance',
        '选择站点': 'Select site',
        '退出多选模式': 'Exit multi-select',
        '已休眠 {n} 个站点(名称/网址/星标/体检记录都没动,体检篮 → 保养 页下方可唤醒)': 'Dormant {n} sites (name/URL/star/health untouched; restore under Maintenance)',
        '先勾选要操作的书签': 'Select bookmarks first',
        '保存失败:本机存储空间不足,改动已回滚': 'Save failed: local storage is full; changes rolled back',
        '保存失败:本机存储空间不足': 'Save failed: local storage is full',
        '已批量星标': 'Starred in bulk',
        '已批量取消星标': 'Unstarred in bulk',
        '已批量归档': 'Archived in bulk',
        '已批量唤醒': 'Woke in bulk',
        '已批量删除': 'Deleted in bulk',
        '批量删除本机书签': 'Delete local bookmarks in bulk',
        '恢复默认分组顺序': 'Restore default group order',
        '本机当前的分组上下顺序与隐藏设置都会还原为默认,书签本身不动。': 'Local group order and visibility will reset to defaults; bookmarks themselves are untouched.',
        '已恢复默认分组顺序与显隐': 'Default group order and visibility restored',
        '移动到分组': 'Move to group',
        '大类(可选已有,也可直接新建)': 'Category (pick existing or type a new one)',
        '我的导入': 'My imports',
        '小分类(可留空,二级 / 三级)': 'Subcategory (optional, level 2 / 3)',
        '二级 / 三级': 'Level 2 / 3',
        '移动到本机分组': 'Move to local group',
        '更换分类': 'Change category',
        '大类不能为空': 'Category cannot be empty',
        '本机存储空间不足,未保存': 'Local storage is full; not saved',
        '已更换分类': 'Category changed',
        '操作失败,请重试': 'Action failed; please retry',
        '批量标签': 'Bulk tags',
        '标签(逗号分隔,最多 8 个)': 'Tags (comma separated, max 8)',
        '免费, 开源, 需代理': 'free, open source, proxy needed',
        '应用到本机书签': 'Apply to local bookmarks',
        '批量加标签': 'Add tags in bulk',
        '批量删标签': 'Remove tags in bulk',
        '请输入至少一个标签': 'Enter at least one tag',
        '已批量加标签': 'Tags added in bulk',
        '已批量删标签': 'Tags removed in bulk',
        '隐藏的分组': 'Hidden groups',
        '当前没有隐藏的分组。': 'No hidden groups.',
        '恢复显示': 'Show again',
        '隐藏分组': 'Hide group',
        '分组置顶': 'Move group to top',
        '分组置底': 'Move group to bottom',
        '列出并恢复已隐藏的分组': 'List and restore hidden groups',
        '还原分组上下顺序与显隐': 'Reset group order and visibility',
        '全选': 'Select all',
        '勾选 / 取消勾选全部本机书签(含归档区)': 'Select / deselect all local bookmarks (including archived)',
        '批量星标选中': 'Star selected in bulk',
        '取消星标': 'Unstar',
        '批量取消星标': 'Unstar selected in bulk',
        '归档': 'Archive',
        '批量归档选中': 'Archive selected in bulk',
        '批量恢复到主列表': 'Restore selected to main list',
        '移动…': 'Move…',
        '批量移动到其他大类 / 小分类': 'Move selected to another category / subcategory',
        '加标签…': 'Add tags…',
        '批量给选中书签加标签': 'Add tags to selected bookmarks',
        '删标签…': 'Remove tags…',
        '批量给选中书签删标签': 'Remove tags from selected bookmarks',
        '批量删除选中书签(仅本机)': 'Delete selected bookmarks in bulk (local only)',
        '退出多选': 'Exit multi-select',
        '打开选中': 'Open selected',
        '先勾选要打开的书签': 'Select bookmarks to open first',
        '先勾选要复制的书签': 'Select bookmarks to copy first',
        '复制失败': 'Copy failed',
        '当前环境不支持复制': 'Copy not supported in this environment',
        '只删除这台浏览器里勾选的 {n} 个书签,主人分享的站点不受影响;此操作不可恢复。': 'Delete the {n} selected bookmarks in this browser only; shared sites are untouched. This cannot be undone.',
        '移动 {n} 个书签': 'Move {n} bookmarks',
        '已移动 {n} 个书签': 'Moved {n} bookmarks',
        '{n} 个书签': '{n} bookmarks',
        '已恢复显示分组「{name}」': 'Group “{name}” is visible again',
        '已隐藏分组「{name}」,可从「隐藏分组」入口恢复': 'Group “{name}” hidden; restore it from “Hidden groups”',
        '{label}:更新 {n} 条': '{label}: updated {n}',
        ',跳过 {n} 条': ', skipped {n}',
        '已打开 {n} 个': 'Opened {n}',
        '浏览器拦截了弹窗，请允许本站弹出窗口后重试': 'Pop-up blocked; allow pop-ups for this site and try again',
        '另有 {m} 个被浏览器拦截': '{m} more blocked by the browser',
        '已复制 {n} 个链接': 'Copied {n} links',
        '已选 0 项': '0 selected',
        '打开所选': 'Open selected',
        '隐藏所选': 'Hide selected',
        '只作用于这台浏览器；主人库不变': 'Affects this browser only; owner library unchanged',
        '取消全选当前可见': 'Deselect all visible',
        '（{n} 项）': ' ({n})',
        '一次选中 {n} 个站点？': 'Select {n} sites at once?',
        '当前可见结果共 {n} 个站点，全选后可以批量打开或隐藏。': 'There are {n} visible sites; select all to open or hide them in bulk.',
        '批量隐藏站点': 'Hide sites in bulk',
        '把这 {n} 个站点从这台浏览器的访客页移除；主人库不受影响。': 'Remove these {n} sites from this browser’s guest page; owner library unchanged.',
        '已隐藏 {n} 个站点（只影响这台浏览器）': 'Hid {n} sites (this browser only)',
        '隐藏该站': 'Hide this site',
        '隐藏失败': 'Hide failed',
        '恢复失败': 'Restore failed',
        '这个站点没有可隐藏的 id': 'This site has no id available to hide',
        '隐藏': 'Hide',
        /* 2026-12-18 补:维护页一键收藏 + 体检篮重复站点合并(英文模式不再中英混杂) */
        '一键收藏': 'One-click bookmark',
        '把这颗按钮拖到浏览器书签栏。以后在任意网页点它，会带着网址、标题、简介回到这里，选好分类保存就行。': 'Drag this button to your browser bookmarks bar. Click it on any page and come back here with the URL, title and description, then pick a category and save.',
        '拖不动就右键书签栏 → 添加网页，把下面这段粘进地址栏。': 'If dragging does not work, right-click the bookmarks bar → Add page and paste the code below into the URL field.',
        '收藏书签代码': 'Bookmarklet code',
        '检查重复…': 'Checking duplicates…',
        '重复检查失败，稍后再试。': 'Duplicate check failed — try again later.',
        '没有重复站点：全库每条网址的写法都不一样。': 'No duplicate sites: every URL is unique.',
        '没有需要保养的站点。': 'Nothing needs attention.',
        '还没有休眠的站。在上方保养列表里点「休眠」就能把不想看见的站先收起来，不用删。': 'No dormant sites yet. Use “Dormant” above to tuck away sites you do not need right now — nothing is deleted.',
        '重复已清完。休眠的站在「保养」最下方，可随时唤醒。': 'All duplicates cleared. Archived sites are at the bottom of Care and can be restored anytime.',
        '全库没有可清理的 URL(跟踪参数/尾斜杠/大写域名)。': 'No URLs need cleanup (tracking params / trailing slash / uppercase host).',
        '同一条网址的不同写法或重复收藏。点「保留这条」，同组其余的收进休眠（不删除，可在下方唤醒）。': 'Different spellings or duplicate saves of the same URL. Pick “Keep this” to archive the rest (nothing is deleted; wake them below).',
        '打开看看': 'Open',
        '保留这条': 'Keep this',
        '改留这条': 'Keep instead',
        '合并重复站点': 'Merge duplicate sites',
        '合并': 'Merge',
        '合并中…': 'Merging…',
        '合并失败': 'Merge failed',
        '合并失败，稍后再试': 'Merge failed — try again later',
        '重试': 'Retry',
        '重复站点': 'Duplicates',
        '保留这条，把同组其余': 'Keep this one and archive the others',
        /* 2026-12-18 设置抽屉精简 / 快捷下拉瘦身 / 体检篮分区折叠 / 宠物设置统一 */
        '动效与桌宠': 'Motion & pet',
        '元素显隐': 'Show / hide elements',
        '顺序整理': 'Order',
        '分类顺序': 'Categories',
        '站点顺序': 'Sites',
        '顺序整理类型': 'Order type',
        '更多微调': 'More options',
        '（卡片与搜索细节）': '(cards & search details)',
        '展开卡片与搜索的细节开关': 'Expand detail switches for cards and search',
        '宠物设置…': 'Pet settings…',
        '宠物设置': 'Pet settings',
        '打开宠物设置：大小、透明度、互动、聊天与提醒': 'Open pet settings: size, opacity, interactions, chat and reminders',
        '全站共用：找网站 · 分类 · 桌宠': 'Shared: site finder · classify · pet',
        '填一份 OpenAI 兼容接口（DeepSeek 只是最常见的例子）。「AI 找网站」「AI 分类」和桌宠的聊天、AI 碎碎念、查余额都用这一份。不接也完全不影响——找网站有手动模式、分类有提示词模式，桌宠本地碎碎念、动画、互动一切照旧。': 'One OpenAI-compatible endpoint (DeepSeek is the usual example) powers AI site finder, AI classify, pet chat, musings and balance checks. Leaving it unset changes nothing — site finder has a manual mode, classify has a prompt mode, and local pet musings, animations and interactions keep working.',
        '查余额': 'Balance',
        '分场景模型（可选）': 'Per-task models (optional)',
        '分类模型（AI 分类 / 单站推荐）': 'Classification model (AI classify / site suggestion)',
        '默认（跟随主模型）': 'Default (follow main model)',
        '从检测到的模型里选': 'Pick from detected models',
        '只影响 AI 分类与单站推荐，留空 = 跟随默认模型；建议选低温、稳定的模型。': 'Only affects AI classification and single-site suggestions; blank = follow the default model. A stable low-temperature model works best.',
        '体检健康': 'Health check',
        '休眠中': 'Dormant',
        '无异常': 'All clear',
        '空': 'empty',
        /* 快捷设置里的主题/布局按钮 title 与帮助文案(此前漏翻) */
        '自定义颜色 / CSS（到 ⚙ 设置 → 外观 里调）': 'Custom color / CSS (adjust in ⚙ Settings → Appearance)',
        '三列卡片 + 简介（默认）': '3-column cards + description (default)',
        '无边框大图标，悬停浮起（类 Flame）': 'Borderless large icons, lift on hover (Flame-like)',
        '左图标 + 站名 / 简介两行（类音乐播放器列表）': 'Icon + name / description rows (music-player list style)',
        '两列宽卡，大图标 + 完整简介（杂志风）': 'Two-column wide cards, large icon + full description (magazine style)',
        '纯文字一行一项，超紧凑': 'Text-only single-line rows, ultra compact',
        '分类成列，条目单行图标 + 名称（类 booky）': 'Categories in columns, single-line icon + name (booky-like)',
        '时钟 / 目录 / 搜索框 / 最近使用全露出，卡片网址与操作按钮收起': 'Clock, sidebar, search and recent shown; card URLs and action buttons hidden',
        '只留卡片本身': 'Cards only',
        '和设置里的「显示左侧目录」是同一个开关；关掉目录后，这个入口也会一起隐藏。': 'Same switch as “Show sidebar” in settings; turning the sidebar off hides this entry too.',
        '说明': 'Info',
        '主题色、图标布局细节、壁纸、页面宽度、元素显隐、顺序整理、内置站点维护': 'Accent color, icon layout details, wallpaper, page width, show / hide elements, order, built-in site maintenance',
        /* 2026-12-18 顶栏精简 / 身份徽章 / NEW 角标 / 随机壁纸按钮 */
        '站点工具': 'Site tools',
        '最近 7 天新增': 'New in the last 7 days',
        '随机': 'Random',
        '当前为访客态': 'Guest mode',
        '当前为主人态\n可打开游客页或退出主人态': 'Owner mode\nOpen the guest page or exit owner mode',
        '身份与访问': 'Identity and access',
        '随机图片（picsum 公开图库，免 Key，每次刷新换一张）': 'Random image (picsum public library, no key, changes on refresh)',
        /* 合并卡片内的说明 / 提示与顺序整理、体检篮、AI 接口新增文案 */
        '每个主题都带一点轻微动态，比如光斑漂移、极光扫过、网格纹理；关掉不影响任何内容，只是页面不再动。': 'Each theme has subtle motion such as drifting light, sweeping aurora or grid texture; turning it off hides no content, it just stops the motion.',
        '每次点击都会在落点画一圈波纹，只是装饰，不会挡住点击；系统开启「减少动态效果」时会自动关掉。': 'Draws a ripple where you click; purely decorative and never blocks clicks. Automatically disabled when the system “Reduce motion” is on.',
        '时钟 / 目录 / 搜索框 / 最近使用都露出，卡片网址与操作按钮藏起来（和刚装好时一样）': 'Clock, sidebar, search and recent shown; card URLs and action buttons hidden (same as a fresh install)',
        '只留卡片本身：时钟、目录、顶部搜索框、最近使用全部收起': 'Cards only: clock, sidebar, top search and recent all hidden',
        '内置站点那一组（ChatGPT、Claude 等）。关掉后首页、左侧目录、分类条都不再出现；站点本身仍在库里，随时可以再打开。': 'The built-in group (ChatGPT, Claude, etc.). Turning it off hides it from the home page, sidebar and category bar; the sites stay in your library and can be shown again anytime.',
        '在顶部搜索框上方显示问候语、日期和时间。': 'Show the greeting, date and time above the top search box.',
        '顶部的搜索框，默认居中显示；不需要时可以关掉。': 'The top search box, centered by default; turn it off if you do not need it.',
        '点过的卡片会按时间记在这台浏览器里，顶部随之出现一排快捷入口。': 'Clicked cards are remembered in this browser by time, adding a row of quick links at the top.',
        '关掉后，「我的 HTML 工具」区块和左侧目录里的入口会一起隐藏；工具本身不会删除，随时可以重新打开。': 'Turning it off hides the “My HTML tools” section and its sidebar entry; the tools themselves are kept and can be shown again anytime.',
        '在每张卡片的简介下方显示完整网址。': 'Show the full URL below each card description.',
        '关掉后，卡片右上角的编辑和删除按钮就完全不显示，鼠标移到卡片上或手机上都不会出现；仍可通过右键（手机上长按）菜单编辑或删除。': 'Turning it off hides the edit and delete buttons in the card corner on hover and on mobile; you can still edit or delete from the right-click (long-press) menu.',
        '要先打开上一项。默认只有鼠标移到卡片右上角时才显示 ✎ / ×；打开后，编辑和删除按钮会一直显示。': 'Requires the previous option. By default ✎ / × only appear on hover; when enabled, the edit and delete buttons stay visible.',
        '卡片底部那排站点标签（国产、免费、编程…）；关掉后卡片更清爽，标签筛选和已经打好的标签都不受影响。': 'The tag row at the bottom of cards (Chinese, free, coding…); turning it off keeps cards cleaner without affecting tag filters or saved tags.',
        '图标角上的绿 / 黄状态点和「打不开」标记；关掉只是不再显示，链接检测结果仍会照常记录。': 'The green/yellow status dot and “unreachable” mark on icons; turning it off only hides them, link checks still run as usual.',
        '输入至少 3 个字母，才会按中文站名的拼音首字母来匹配；关掉后，只按名称、网址和简介里的原文搜索。': 'With 3+ letters, match by pinyin initials of Chinese site names; when off, search uses the original name, URL and description text only.',
        '名称，如 考试倒计时': 'Name, e.g. Exam countdown',
        '倒计时名称': 'Countdown name',
        '倒计时日期': 'Countdown date',
        '添加倒计时': 'Add countdown',
        '只调整这台浏览器上的分组顺序与显隐，不写主人库；保存后刷新保持。': 'Changes category order and visibility in this browser only; not saved to the owner library. Persists after refresh once saved.',
        '按「分类 → 二级分组 → 三级分组」逐级选择，只重排当前分组；保存只影响这台浏览器。': 'Pick category → group → subgroup; only the current group is reordered, and saving affects this browser only.',
        '主页点分类标题旁的拖拽按钮，只解锁这个分类（其他区域锁定），直接拖拽换位即可；这里按「一级分类 → 二级分组 → 三级分组」逐级选，保留给隐藏分类或懒加载分类兜底。': 'On the home page, use the drag handle beside a category title to unlock only that category and drag to reorder. Use this category → group → subgroup selector as a fallback for hidden or lazy-loaded categories.',
        '-- 选择分类以排列站点 --': '-- Select a category to order sites --',
        '（已隐藏）': ' (hidden)',
        '二级分组': 'Group',
        '三级分组': 'Subgroup',
        '-- 先选分类 --': '-- Select a category first --',
        '-- 先选一级分类 --': '-- Select a top-level category first --',
        '-- 无三级分组 --': '-- No subgroup --',
        '该分类当前被隐藏：排序会保存，恢复显示后生效。': 'This category is hidden: the order will be saved and take effect when shown again.',
        '选择分组后显示站点': 'Select a group to show sites',
        '请先在上方选择分类': 'Select a category above first',
        '保存本机排序': 'Save local order',
        '保存本组排序': 'Save group order',
        '填一份 OpenAI 兼容接口（DeepSeek 只是最常见的例子）。「AI 找网站」「AI 分类」和桌宠的聊天、AI 碎碎念、查余额都用这一份。': 'One OpenAI-compatible endpoint (DeepSeek is the usual example) powers AI site finder, AI classify, pet chat, musings and balance checks.',
        '——找网站有手动模式、分类有提示词模式，桌宠本地碎碎念、动画、互动一切照旧。': ' — site finder has a manual mode, classify has a prompt mode, and local pet musings, animations and interactions keep working.',
        'AI 接口地址': 'AI API URL',
        '在休眠里搜名称 / 网址 / 分类…': 'Search dormant sites by name / URL / category…',
        '搜索休眠站点': 'Search dormant sites',
        '直接打开看看它还在不在': 'Open to check whether it is still online',
        '取消休眠，放回原来的分类': 'Wake up and return to the original category',
        '体检 + 使用情况：哪些站打不开、多久没打开、收录很久却从没点过；页面下方是休眠中的站，可唤醒': 'Health + usage: which sites are unreachable, unopened for a long time or never clicked; dormant sites can be woken at the bottom.',
        '扫描全库可清理的 URL:跟踪参数（utm_*）/尾斜杠 / 大写域名，确认后批量规范化': 'Scan the library for cleanable URLs: tracking params (utm_*), trailing slashes, uppercase domains; confirm to normalize in bulk.'
    };

    var DICT_KEYS_BY_LEN = Object.keys(DICT).sort(function (a, b) { return b.length - a.length; });

    /* ---------- 语言读写 ---------- */
    function readLang() {
        var m = document.cookie.match(new RegExp('(?:^|; )' + COOKIE + '=([^;]*)'));
        var v = m ? decodeURIComponent(m[1]) : '';
        if (!v) {
            try { v = localStorage.getItem('navLang') || ''; } catch (e) {}
        }
        if (!v) {
            var attr = document.documentElement.getAttribute('data-nav-lang') || '';
            v = attr;
        }
        return v.indexOf('en') === 0 ? 'en' : 'zh';
    }

    function writeLang(lang) {
        lang = lang === 'en' ? 'en' : 'zh';
        try {
            document.cookie = COOKIE + '=' + lang + '; path=/; max-age=' + COOKIE_AGE + '; SameSite=Lax';
        } catch (e) {}
        try { localStorage.setItem('navLang', lang); } catch (e) {}
        return lang;
    }

    /* ---------- 文本替换 ---------- */
    function lookup(text) {
        if (!text) return null;
        if (Object.prototype.hasOwnProperty.call(DICT, text)) return DICT[text];
        return null;
    }

    function translateMultiLine(raw) {
        // data-tip 的多行说明用 \n 拼；逐行翻，任何一行没词条就保留原行
        var parts = String(raw).split('\n');
        var out = parts.map(function (line) {
            var t = line.trim();
            if (!t) return line;
            var hit = lookup(t);
            return hit ? line.replace(t, hit) : line;
        });
        return out.join('\n');
    }

    function translateNode(node) {
        var raw = node.nodeValue;
        if (!raw) return;
        var lead = raw.match(/^\s*/)[0];
        var tail = raw.match(/\s*$/)[0];
        var core = raw.trim();
        if (!core) return;
        var hit = lookup(core);
        if (hit) {
            node.nodeValue = lead + hit + tail;
            return;
        }
        // 长句里夹着可译短语时不做替换：避免把用户自己写的中文段落拆坏
    }

    function insideSkipped(el) {
        if (!el || !el.closest) return false;
        return !!el.closest(SKIP_SELECTOR);
    }

    function walk(root) {
        if (!root) return;
        var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
            acceptNode: function (n) {
                var p = n.parentElement;
                if (!p) return NodeFilter.FILTER_REJECT;
                var tag = p.tagName;
                if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT') return NodeFilter.FILTER_REJECT;
                if (insideSkipped(p)) return NodeFilter.FILTER_REJECT;
                return NodeFilter.FILTER_ACCEPT;
            }
        });
        var n;
        while ((n = walker.nextNode())) translateNode(n);
    }

    function translateAttrs(root) {
        if (!root || !root.querySelectorAll) return;
        ATTRS.forEach(function (attr) {
            if (root.hasAttribute && root.hasAttribute(attr) && !insideSkipped(root)) {
                var v0 = root.getAttribute(attr);
                var t0 = translateMultiLine(v0);
                if (t0 !== v0) root.setAttribute(attr, t0);
            }
            root.querySelectorAll('[' + attr + ']').forEach(function (el) {
                if (insideSkipped(el)) return;
                var v = el.getAttribute(attr);
                var t = translateMultiLine(v);
                if (t !== v) el.setAttribute(attr, t);
            });
        });
    }

    function translateAll() {
        walk(document.body);
        translateAttrs(document.body);
        paintLangButtons();
    }

    /* ---------- 动态节点 ---------- */
    var observer = null;
    var pending = [];
    var rafId = 0;

    function flush() {
        rafId = 0;
        var list = pending; pending = [];
        list.forEach(function (node) {
            if (!node || !node.isConnected) return;
            if (node.nodeType === 1) {
                walk(node);
                translateAttrs(node);
            } else if (node.nodeType === 3) {
                if (node.parentElement) translateNode(node);
            }
        });
    }

    function schedule(node) {
        if (!node) return;
        pending.push(node);
        if (pending.length > 60) { flush(); return; }
        if (!rafId) rafId = requestAnimationFrame(flush);
    }

    function observe() {
        if (observer || !window.MutationObserver) return;
        observer = new MutationObserver(function (records) {
            records.forEach(function (r) {
                if (r.type === 'childList') {
                    r.addedNodes.forEach(function (n) { schedule(n); });
                } else if (r.type === 'attributes' && ATTRS.indexOf(r.attributeName) >= 0) {
                    schedule(r.target);
                }
            });
        });
        observer.observe(document.body, {
            childList: true, subtree: true,
            attributes: true, attributeFilter: ATTRS
        });
    }

    /* ---------- 语言按钮 ---------- */
    function paintLangButtons() {
        var group = document.getElementById('navLangGroup');
        if (!group) return;
        var lang = readLang();
        group.querySelectorAll('.btn').forEach(function (btn) {
            var on = String(btn.getAttribute('data-nav-lang')) === lang;
            btn.classList.toggle('btn-secondary', on);
            btn.classList.toggle('btn-outline-secondary', !on);
        });
    }

    function setLang(lang) {
        writeLang(lang);
        // 后端 LocaleMiddleware 与模板 gettext 都靠这个 cookie，重载后整页一致。
        // 若当前 URL 带着 ?lang= 预览参数，必须先去掉它再跳转——否则 query 会盖住 cookie，
        // 点了「English」看起来没反应。
        try {
            var url = new URL(window.location.href);
            if (url.searchParams.has('lang')) {
                url.searchParams.delete('lang');
                window.location.replace(url.toString());
                return;
            }
        } catch (e) {}
        window.location.reload();
    }

    function bindLangGroup() {
        var group = document.getElementById('navLangGroup');
        if (!group) return;
        if (group.dataset.navI18nBound === '1') return;
        group.dataset.navI18nBound = '1';
        group.addEventListener('click', function (e) {
            var btn = e.target.closest('.btn');
            if (!btn) return;
            var v = btn.getAttribute('data-nav-lang');
            if (!v) return;
            setLang(v);
        });
        paintLangButtons();
    }

    /* ---------- 启动 ---------- */
    function boot() {
        bindLangGroup();
        if (readLang() !== 'en') return;
        translateAll();
        observe();
    }

    window.NavI18n = {
        getLang: readLang,
        setLang: setLang,
        translate: translateAll,
        // 动态文案用：navT('保存') → 'Save'；没有词条原样返回
        t: function (zh) { return readLang() === 'en' ? (DICT[zh] || zh) : zh; },
        dict: DICT
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', boot);
    } else {
        boot();
    }
})();
