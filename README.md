<div align="center">

# Flori-Nav

**寻花集 · 一个可自托管的个人书签导航站**

主人维护线上书签库，访客读取公开快照；访客也能在自己的浏览器里添加本机书签和小工具。桌面与手机共用一套页面。

[![Python](https://img.shields.io/badge/Python-3.12%2B-3776AB?logo=python&logoColor=white)](https://www.python.org/)
[![Django](https://img.shields.io/badge/Django-6.1-092E20?logo=django&logoColor=white)](https://www.djangoproject.com/)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-ready-4169E1?logo=postgresql&logoColor=white)](https://www.postgresql.org/)
[![Vercel](https://img.shields.io/badge/Deploy-Vercel-000000?logo=vercel&logoColor=white)](https://vercel.com/)
[![License](https://img.shields.io/badge/License-MIT-2ea44f.svg)](LICENSE)

[界面](#界面) · [特性](#核心特性) · [快速开始](#快速开始) · [主人模式](#2-主人模式--访客模式) · [配置](#常用环境变量) · [部署](#部署) · [开发](#开发)

</div>

## 界面

<p align="center">
  <img src="assets/readme/desktop.png" width="72%" alt="Flori-Nav 桌面端：经典目录布局、分类卡片、天气胶囊与桌宠">
  <img src="assets/readme/mobile.png" width="24%" alt="Flori-Nav 手机端：四个主操作的精简顶栏与两列站点卡片">
</p>

<p align="center"><sub>桌面端（经典目录） · 手机端（两列卡片）</sub></p>

截图使用演示数据（24 个站点、4 个分类）展示多级目录与卡片密度；默认内置 10 个常用 AI 入口，平铺在「内置网站」分类下，导入自己的浏览器书签后这里就是你的分类和站点。

### 桌宠、天气与移动端界面

<p align="center">
  <img src="assets/readme/mobile-pet-menu.png" width="22%" alt="手机端桌宠菜单：导航帮手子菜单在菜单内展开，露出问问天气等入口">
  <img src="assets/readme/mobile-weather.png" width="22%" alt="手机端天气卡片：实况、空气指标与七日预报">
  <img src="assets/readme/mobile-weather-sun.png" width="22%" alt="手机端天气卡片日出日落页：夜间暮色弧线与昼夜条月光点">
  <img src="assets/readme/mobile-add-site.png" width="22%" alt="手机端添加站点弹窗：网址、名称、简介、分类与标签">
</p>

<p align="center"><sub>桌宠菜单（触屏子菜单直接展开） · 天气卡片 · 日出日落 · 添加站点</sub></p>

<p align="center">
  <img src="assets/readme/desktop-pet-settings.png" width="62%" alt="桌面端宠物设置弹窗：外观与互动、聊天与声音、提醒与天气三组页签">
</p>

<p align="center"><sub>桌面端宠物设置：三组页签、去图标分组标题与右对齐底部操作</sub></p>

> 天气卡片截图使用演示天气数据；桌宠在手机端默认关闭，可在设置中手动开启。

## 简介

Flori-Nav（中文名「寻花集」）是一个可自托管的个人网址导航 / 书签管理站。它不是只收 AI 站点的固定导航：内置站点只是开箱默认，你可以导入自己的浏览器书签，按「大类 → 二级 → 三级」整理，并用主人 / 访客双态控制哪些内容对外可见。

支持最多三级分类；默认的 10 个内置站点平铺在单个「内置网站」分类里，避免导入书签时和内置分类撞名。访客端读取服务端公开快照（主存数据库，不查站点/分类表）；访客在本机做的增删改和偏好只存在浏览器里。

## 核心特性

- **书签管理**：页面内新增、编辑、删除、分类与标签筛选、多选、星标、最近使用、休眠站点、站内搜索与全网搜索切换；站点可挂子页 / 备用入口，也可选装本机 HTML 小工具。设置 → 顺序整理里的「分类管理」可新建、改名、删除一至三级空分类（分类下仍有站点时会拦截并提示数量）。
- **主人 / 访客双态**：同一个 `/nav/` 地址，主人看到完整编辑入口，访客读取公开快照；访客也能在本机导入、新增自己的书签和小工具，改动不上传服务器。
- **手机端优先**：顶栏收敛为目录 / 添加 / 更多 / 设置四个主操作，标签筛选 / 多选 / 整理 / 专注收进可展开的「筛选/整理」条；壁纸模式顶栏常驻毛玻璃保障可读性，桌宠在手机默认关闭且气泡会避让顶栏与搜索框，低噪标签与两行长站名让卡片更易扫读。
- **六种排列 + 五套预设**：卡片 / 大图标 / 媒体行 / 杂志 / 极简 / 分栏六种排列，配合经典目录、紧凑效率、门户密度、橱窗展示、移动优先五套预设，一键切换密度与显隐。大图标可调每行数量、对齐、图标大小和间距；分栏可调列数与是否齐列。
- **目录与快捷设置**：左侧目录随滚动高亮，支持大类 → 二级 → 三级分类、目录内折叠、二级胶囊和分组快速定位；顶栏齿轮提供外观 / 排列 / 显隐的快捷设置，可切换浏览与专注模式；还可开启「自动收起冷门分类」「手风琴模式」，搜索命中多个分类时自动折叠次要命中。设置 → 显示里的「紧凑头部」会把时钟问候压成一行，给首屏书签让空间。
- **整理模式**：主页一键进入整理，卡片可直接拖拽换位，也可以把卡片拖到左侧目录条目换分类，松手即保存；维护页保留分类排序、站点排序、图标与数据维护。设置里的「排序方式 → 按常用度」按衰减后的点击热度（14 天半衰期，常点的站更靠前、久未点会自然下沉）从高到低展示（只改本机视图，不写库）；旁边的「把常用度顺序写入默认顺序」会在二次确认后把当前名次写进数据库，所有设备与访客页默认按它显示（会覆盖现有手工顺序）。
- **外观与主题**：默认 / 极光 / 纸质 / 水墨 / 书房 / 自定义六套皮肤，独立明暗模式与主题色（预设色板含与品牌印章同色的「朱砂红」）；支持本机上传、随机、必应今日壁纸，可调遮罩与模糊并从壁纸取色；另有背景特效、大号时钟、最多 8 个自定义倒计时和搜索框右侧天气胶囊，时间/温度/百分比统一等宽数字不抖动。
- **数据可带走**：JSON v11 和浏览器书签 HTML 双向导入导出；本机整包备份 / 恢复覆盖书签、工具、分组、外观、桌宠偏好和足迹，不包含服务端站点库和 API Key。
- **链接测活与体检篮**：批量检测站点是否可访问，按批执行并显示健康状态；异常站点可进入体检篮待清理或复测，内网地址默认拒绝。
- **可选 AI**：配置 OpenAI 兼容接口后，可让模型给站点重判分类、补标签、推荐新站点；新增站点抓取标题后会自动给出分类和一句浓缩简介（只填空字段，不覆盖手填；访客端用本机 AI 接口时同样生效）；站内搜索无结果时还能让 AI 从自己的库里按用途捞站。另支持桌宠聊天与碎碎念；不配接口也能复制提示词手动完成。
- **桌宠与天气**：一只会看天气、换装、能聊天、喂食和散步的桌面小鲸鱼（DSH 小鲸鱼女仆），可开关、拖拽并记住位置和大小；手机端轻点菜单分组即可在菜单内展开（不误触列表项），天气卡片支持七日预报、未来 24 小时、日出日落和气象预警，夜间日出日落弧线带暮色渐变与昼夜条月光点，新预警会主动冒泡提醒。
- **PWA 与品牌**：独立运行 `nav/base.html` 时支持安装为 PWA；启动页与状态栏统一为品牌砖红 `#B23A2B`，五瓣花品牌 SVG 同时用于顶栏、favicon、192/512 与 maskable 图标，避免启动白底白图标。

## 快速开始

### 1. 本地运行

```bash
git clone https://github.com/Joaxin/Flori-Nav.git
cd Flori-Nav
cp .env.example .env          # Windows PowerShell: Copy-Item .env.example .env
python -m venv .venv
source .venv/bin/activate     # Windows: .venv\Scripts\activate
pip install -r requirements.txt
python manage.py migrate
python manage.py runserver
```

打开 `http://127.0.0.1:8000/nav/`。Windows 也可以直接双击 `run.bat`，它会自动装依赖、迁移，并在 `http://127.0.0.1:8010/nav/` 起服务。

跑测试：

```bash
python manage.py test nav
```

### 2. 主人模式 / 访客模式

本地不设置 `NAV_WRITE_TOKEN` 时默认是主人模式，所有编辑入口可用。

公网部署请先生成并写入一个长随机令牌：

```bash
python -c "import secrets; print(secrets.token_urlsafe(32))"
```

把输出写进 `.env` 或平台环境变量：

```bash
NAV_WRITE_TOKEN=<刚生成的令牌>
```

然后访问一次：

```text
https://你的域名/?nav_token=你的令牌
```

服务端会写入 30 天 HttpOnly cookie，这台浏览器之后就是主人态。没带或带错令牌的访问是访客只读态，网址不变（访客在浏览器本机添加的书签、工具与偏好只存本机，不写服务器）。

访客页读取公开快照：站点/分类/公开范围变更后会自动刷新进数据库（本地同时镜像到 `nav/static/guest/nav-public.json`，只读部署可忽略镜像失败）。首次升级或需要手动回填时可执行：

```bash
python manage.py export_nav_public
```

## 常用环境变量

复制 `.env.example` 为 `.env`，按需填写：

| 变量 | 默认 | 说明 |
|---|---|---|
| `DJANGO_SECRET_KEY` | 开发用临时值 | 生产必须显式提供 |
| `DJANGO_DEBUG` | `True` | 公网设为 `False` |
| `DATABASE_URL` | 空（SQLite） | 线上建议 Postgres，支持 Neon / Supabase 连接串 |
| `DJANGO_ALLOWED_HOSTS` | 本地常用主机 | 公网填自己的域名 |
| `DJANGO_CSRF_TRUSTED_ORIGINS` | 空 | 自定义域名时填写 `https://你的域名` |
| `NAV_WRITE_TOKEN` | 空 | 主人写接口和页面身份令牌；**公网部署必配** |
| `NAV_ALLOW_PRIVATE_NET` | 空 | 本机自测内网站点时设 `1`；公网不要开 |
| `NAV_LINK_TOTAL_TIMEOUT` | 60 秒 | 全库测活总预算，Serverless 下调小 |
| `NAV_PAGE_CACHE` | `1` | 整页 HTML 缓存开关；设为 `0` 关闭，仅排障或开发时使用 |
| `SFLORA_LOG_LEVEL` | `INFO` | 服务端日志级别 |

> **公网安全底线**：不设 `NAV_WRITE_TOKEN` 时，`/api/nav/` 下的新增、编辑、删除、导入、重置和工具上传全部对匿名请求开放；AI 模型探测接口还允许请求内网地址，存在 SSRF 风险。公网部署务必设置令牌，完整说明见 [DEPLOY.md](DEPLOY.md)。

## 部署

最短路径：

1. 推到 GitHub，在 Vercel 导入仓库。
2. 配环境变量：`DJANGO_SECRET_KEY`、`DJANGO_DEBUG=False`、`DATABASE_URL`、**`NAV_WRITE_TOKEN`（公网必配）**。
3. 首次部署后执行 `python manage.py migrate`。

数据库连接池、Neon / Supabase 的坑、Serverless 只读文件系统和完整 SSRF 说明，见 [DEPLOY.md](DEPLOY.md)。

## 书签工具

`Bookmark_Tools/` 提供零第三方依赖的书签转换和格式检查 CLI，适合在导入前做去重、补标题、体检。用法和参数见 [Bookmark_Tools/README.md](Bookmark_Tools/README.md)。

## 开发

项目结构、pnpm 样式构建、测试约定和内部约束见 [项目框架.md](项目框架.md)。日常运行和 Vercel 部署都不需要 Node；只有改样式才需要 pnpm。功能变更记录见 [CHANGELOG.md](CHANGELOG.md)。

## 安全提示

- 不要把 `.env`、`db.sqlite3`、`nav/.cache/` 提交到仓库。
- 公网部署必须设置 `NAV_WRITE_TOKEN`；更稳妥的做法是再叠一层 Django 登录、Vercel Deployment Protection 或反向代理 Basic Auth。
- `NAV_ALLOW_PRIVATE_NET` 只用于本机自测；公网保持关闭。
- 桌宠天气与兜底语料请求均走 HTTPS（中国气象局、ipwho.is、思知、金山词霸）；青云客因没有可用的 HTTPS 接口已移除，避免聊天内容走明文。
- AI 接口探测（`/api/nav/ai/models`、`/api/nav/ai/model-test`）允许请求本机 / 内网地址，是为了兼容 Ollama、One-API 等本地网关；公网必须配合令牌或登录校验，不要暴露给匿名访客。
- 完整安全、SSRF 防护和部署细节见 [DEPLOY.md](DEPLOY.md)。

## License

[MIT](LICENSE) © 2026 Flori-Nav contributors
