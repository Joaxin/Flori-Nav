# -*- coding: utf-8 -*-
"""品牌标识(2026-11-14；2026-12-21 换新版枝梢五瓣花图标)：寻花集 —— 砖红印章上折枝与三朵五瓣花。

同一个图形要出现在三处(顶栏 mark、favicon / PWA 图标、manifest 名称)，
放在一个常量里才不会只改一半。大尺寸用 512 版；顶栏与 favicon 用小尺寸版
(三朵花缩到 20px 会糊成白团，见 BRAND_MARK_SMALL_SVG)。
"""

from django.utils.safestring import mark_safe

BRAND_NAME = '寻花集'
BRAND_TAGLINE = '网址导航'
BRAND_ZHU = '#B23A2B'

# 512×512 版：砖红圆角底 + 白色微弧枝干 + 一大两小五瓣花与花苞。
# 顶栏与 /nav/icon.svg 共用；PWA PNG（pwa-192 / pwa-512 / pwa-maskable-512）由它导出：
#   python3 scripts/build_pwa_icons.py   （2026-12-22 起；别手工导，满幅砖红不透明方底）
BRAND_MARK_SVG = mark_safe("""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512" role="img" aria-label="寻花集">
  <defs>
    <!-- 统一的标准五瓣小花（圆润花瓣 + 砖红花心） -->
    <g id="flower">
      <circle cx="0" cy="-24" r="18" fill="#FFFFFF"/>
      <circle cx="22.8" cy="-7.4" r="18" fill="#FFFFFF"/>
      <circle cx="14.1" cy="19.4" r="18" fill="#FFFFFF"/>
      <circle cx="-14.1" cy="19.4" r="18" fill="#FFFFFF"/>
      <circle cx="-22.8" cy="-7.4" r="18" fill="#FFFFFF"/>
      <!-- 中心填充，确保花瓣衔接无空隙 -->
      <circle cx="0" cy="0" r="16" fill="#FFFFFF"/>
      <!-- 花心 -->
      <circle cx="0" cy="0" r="9.5" fill="#B23A2B"/>
    </g>
  </defs>

  <!-- 砖红印章圆角底 -->
  <rect width="512" height="512" rx="112" fill="#B23A2B"/>

  <!-- 主枝干（下粗上细，带自然微弯弧度） -->
  <path d="M 192 430
           C 210 345, 250 255, 326 126
           L 336 130
           C 270 262, 236 350, 218 430
           Z"
        fill="#FFFFFF"/>

  <!-- 底部圆润收口 -->
  <circle cx="205" cy="430" r="13" fill="#FFFFFF"/>

  <!-- 左侧分枝 -->
  <path d="M 244 308
           C 214 294, 184 276, 152 254"
        fill="none" stroke="#FFFFFF" stroke-width="11" stroke-linecap="round"/>

  <!-- 右侧分枝 -->
  <path d="M 278 242
           C 306 232, 334 226, 362 222"
        fill="none" stroke="#FFFFFF" stroke-width="10" stroke-linecap="round"/>

  <!-- 右下角小花苞枝 -->
  <path d="M 232 356
           C 256 346, 276 342, 294 338"
        fill="none" stroke="#FFFFFF" stroke-width="8" stroke-linecap="round"/>
  <ellipse cx="300" cy="336" rx="11" ry="8" transform="rotate(-14 300 336)" fill="#FFFFFF"/>

  <!-- 三朵错落有致的五瓣花（一大两小） -->
  <!-- 顶部主花 -->
  <use href="#flower" transform="translate(332 126) rotate(-12) scale(1.18)"/>
  <!-- 左侧中花 -->
  <use href="#flower" transform="translate(150 252) rotate(22) scale(0.88)"/>
  <!-- 右侧小花 -->
  <use href="#flower" transform="translate(364 220) rotate(35) scale(0.76)"/>
</svg>""")

# 小尺寸版(顶栏 20px / favicon 16px)：三朵五瓣花在 20px 下糊成白团，只留一朵大花 + 一个花苞 + 加粗枝干。
# 与 512 版同一枚印章底与同一根枝干走向，缩到 16px 仍能认出「砖红底上一枝花」。
BRAND_MARK_SMALL_SVG = mark_safe("""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512" role="img" aria-label="寻花集">
  <rect width="512" height="512" rx="112" fill="#B23A2B"/>

  <!-- 加粗主枝干 -->
  <path d="M 180 430 C 200 340, 250 250, 322 160"
        fill="none" stroke="#FFFFFF" stroke-width="40" stroke-linecap="round"/>

  <!-- 左侧花苞枝 -->
  <path d="M 240 292 C 214 280, 196 268, 176 254"
        fill="none" stroke="#FFFFFF" stroke-width="26" stroke-linecap="round"/>
  <circle cx="166" cy="248" r="34" fill="#FFFFFF"/>

  <!-- 单朵大五瓣花 -->
  <g fill="#FFFFFF">
    <circle cx="330" cy="92" r="54"/>
    <circle cx="385.2" cy="132.1" r="54"/>
    <circle cx="364.1" cy="196.9" r="54"/>
    <circle cx="295.9" cy="196.9" r="54"/>
    <circle cx="274.8" cy="132.1" r="54"/>
    <circle cx="330" cy="150" r="48"/>
  </g>
  <circle cx="330" cy="150" r="30" fill="#B23A2B"/>
</svg>""")
