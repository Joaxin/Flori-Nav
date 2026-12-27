/* 桌宠入口：等所有核心/模块脚本加载完成后再启动（脚本顺序见 nav_sites.html 懒加载链）。
   核心 window.NavPetBoot 定义在 pet-core.js；天气底座在 pet-wxchip.js（随链加载），天气卡片与 AI 模块按需加载后经 window.NavPetModules 注册。 */
jQuery(function ($) {
    'use strict';
    if (typeof window.NavPetBoot === 'function') window.NavPetBoot($);
});
