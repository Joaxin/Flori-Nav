/* 桌宠入口：等所有核心/模块脚本加载完成后再启动（脚本顺序见 nav_sites.html 懒加载链）。
   核心 window.NavPetBoot 定义在 pet-core.js；天气与 AI 通过 window.NavPetModules 注册。 */
jQuery(function ($) {
    'use strict';
    if (typeof window.NavPetBoot === 'function') window.NavPetBoot($);
});
