'use strict';

/**
 * 模块职责：兼容外观重导出，保持既有 require('./views/roomPage') 调用签名 100% 向后兼容。
 * 依赖关系：委托给 ./room/index。
 * 核心导出：{ renderRoomPage }
 */

module.exports = require('./room/index');
