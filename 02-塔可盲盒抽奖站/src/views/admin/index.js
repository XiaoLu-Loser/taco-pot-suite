/**
 * 模块职责：管理后台页面 SSR 组装入口，将样式表、HTML 骨架与前端交互脚本拼装为完整文档。
 * 依赖关系：依赖 ./styles、./markup 与 ./clientScript。
 * 核心导出：renderAdminPage
 */
'use strict';

const { ADMIN_STYLES } = require('./styles');
const { renderAdminMarkup } = require('./markup');
const { renderAdminClientScript } = require('./clientScript');

function renderAdminPage({ drawPort = 3101, claimPort = 3102, adminPort = 3103 } = {}) {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>🌮 塔可抽奖站 · 管理员后台</title>
<style>${ADMIN_STYLES}</style>
</head>
<body>
${renderAdminMarkup({ drawPort, claimPort, adminPort })}
<script>
${renderAdminClientScript({ drawPort, claimPort })}
</script>
</body>
</html>`;
}

module.exports = { renderAdminPage };
