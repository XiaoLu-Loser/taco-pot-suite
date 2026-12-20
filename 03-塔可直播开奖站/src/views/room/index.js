'use strict';

/**
 * 模块职责：组装观众直播开奖大厅完整 HTML 页面（CSS + 页面骨架 + 三套开奖动画引擎 + 状态机脚本）。
 * 依赖关系：依赖 ../../core/httpUtils、./styles、./markup、./animations、./clientScript。
 * 核心导出：{ renderRoomPage }
 */

const { escapeHtml } = require('../../core/httpUtils');
const { ROOM_STYLES } = require('./styles');
const { renderRoomMarkup } = require('./markup');
const { renderRoomAnimationsScript } = require('./animations');
const { renderRoomClientScript } = require('./clientScript');

function renderRoomPage({ roomTitle = '🌮 塔可现场直播开奖厅', initialRoom = '' } = {}) {
  const animationsScript = renderRoomAnimationsScript();
  const clientScript = renderRoomClientScript({ animationsScript, initialRoom });

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(roomTitle)}</title>
  <style>
${ROOM_STYLES}
  </style>
</head>
<body>
${renderRoomMarkup({ roomTitle })}

  <script>
${clientScript}
  </script>
</body>
</html>`;
}

module.exports = { renderRoomPage };
