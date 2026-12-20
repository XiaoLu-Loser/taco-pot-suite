/**
 * 模块职责：数据库模块兼容外观，重导出 `./db/index` 以保持原有外部引用路径不变。
 * 依赖关系：依赖 ./db/index。
 * 核心导出：LotteryDatabase, generateInviteCode, getCurrentCycleKey,
 *          getNextResetTimestamp, parseRawKeysInput
 */
'use strict';

module.exports = require('./db/index');
