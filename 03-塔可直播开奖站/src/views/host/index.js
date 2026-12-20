'use strict';

/**
 * 模块职责：组装主播控场台 (/host) 完整 HTML 页面（CSS + 页面骨架 + 前端交互脚本）。
 * 依赖关系：依赖 ./styles、./markup、./clientScript。
 * 核心导出：{ renderHostPage }
 */

const { HOST_STYLES } = require('./styles');
const { renderHostMarkup } = require('./markup');
const { renderHostClientScript } = require('./clientScript');

function renderHostPage() {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>🎛 塔可直播开奖站 · 房主控场台</title>
  <style>
${HOST_STYLES}
  </style>
</head>
<body>
${renderHostMarkup()}

  <script>
${renderHostClientScript()}
  </script>
</body>
</html>`;
}

module.exports = { renderHostPage };
