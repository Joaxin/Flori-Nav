#!/usr/bin/env bash
# Vercel 构建入口:vercel.json 的 buildCommand 指向本文件。
#
# 为什么要有这一步:nav/static/css/tailwind.gen.css 是预编译产物、随仓库提交,
# 但改了模板或 JS 却忘了跑 `pnpm run build:css` 时,新用到的原子类(比如 col-8、
# gap-0)在页面上就是没有样式的 —— 不报错,只是那处间距/栅格差一点。
# 把编译放进构建阶段,产物就永远跟模板同步。
#
# 失败策略:
#   Tailwind 编译失败 → 只告警,沿用仓库里已提交的产物(不该因此让整次部署挂掉);
#   collectstatic 失败 → 直接中断(否则线上会缺静态文件);
#   缺 DATABASE_URL 或 migrate 失败 → 直接中断(否则线上落临时 SQLite/缺新表,写接口 500)。
#
# 顺序不能反:先重编译再 collectstatic,collectstatic 才会把新产物收进
# staticfiles_build。反过来会复制旧文件。

set -uo pipefail

run_pm() {
  if command -v pnpm >/dev/null 2>&1; then
    pnpm "$@"
  else
    # Node 自带的 corepack 会按 package.json 的 packageManager 字段准备 pnpm
    corepack pnpm "$@"
  fi
}

echo "── Tailwind 预编译 ──"
if (
  set -e
  run_pm install --frozen-lockfile
  run_pm run build:css
); then
  echo "OK  tailwind.gen.css 已按当前模板重编译"
else
  echo "WARN Tailwind 编译失败,沿用仓库里已提交的产物"
fi

echo "── JS 压缩 ──"
# 产物写到 nav/static_min(不进仓库);settings 在 NAV_MINIFIED_JS=1 时优先收集它,
# 模板里的 js/xxx.js 文件名不变。压缩失败就回退源码,不阻塞部署。
if run_pm run build:js && run_pm run build:css:min; then
  export NAV_MINIFIED_JS=1
  echo "OK  本地 JS/CSS 已压缩到 nav/static_min"
  # 图标子集是可选优化:失败就删掉,collectstatic 会回退完整 FA CSS
  if "${PYTHON:-python}" scripts/build_fa_subset.py; then :; else
    rm -f nav/static_min/vendor/css/all.min.css
    rm -rf nav/static_min/vendor/webfonts
    echo "WARN FA 子集失败,回退完整图标库"
  fi
else
  rm -rf nav/static_min
  echo "WARN JS/CSS 压缩失败,collectstatic 回退源码"
fi

echo "── collectstatic ──"
# Vercel 上 python 就是装了依赖的那个;本地验证时可用 PYTHON=.venv/bin/python
"${PYTHON:-python}" manage.py collectstatic --noinput || exit 1

if [ -z "${DATABASE_URL:-}" ]; then
  echo "ERROR 未配置 DATABASE_URL:Vercel 无持久化数据库会落临时 SQLite,数据会丢" >&2
  exit 1
fi

echo "── migrate ──"
"${PYTHON:-python}" manage.py migrate --noinput
