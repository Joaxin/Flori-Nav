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
#   collectstatic 失败 → 直接中断(否则线上会缺静态文件)。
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

echo "── collectstatic ──"
# Vercel 上 python 就是装了依赖的那个;本地验证时可用 PYTHON=.venv/bin/python
"${PYTHON:-python}" manage.py collectstatic --noinput
