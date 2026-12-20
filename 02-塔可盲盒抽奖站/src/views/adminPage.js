/**
 * 模块职责：管理后台视图兼容外观，重导出 `./admin/index` 以保持原有外部引用路径不变。
 * 依赖关系：依赖 ./admin/index。
 * 核心导出：renderAdminPage
 */
'use strict';

module.exports = require('./admin/index');
