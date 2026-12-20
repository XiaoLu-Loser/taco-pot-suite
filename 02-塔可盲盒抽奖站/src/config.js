/**
 * 模块职责：环境变量解析（支持根目录 .env）与盲盒抽奖站三端口全局配置加载。
 * 依赖关系：仅依赖 Node.js 内置 fs / path 模块。
 * 核心导出：loadConfig
 */
'use strict';

const path = require('node:path');
const fs = require('node:fs');

// ---------------- 环境变量读取辅助 ----------------

/**
 * 解析并加载根目录 `.env` 文件（已存在于 process.env 中的变量优先，不覆盖）。
 */
function loadEnvFile(filePath) {
  try {
    if (!fs.existsSync(filePath)) return;
    const text = fs.readFileSync(filePath, 'utf8');
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq <= 0) continue;
      const key = line.slice(0, eq).trim();
      let val = line.slice(eq + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      if (!(key in process.env)) {
        process.env[key] = val;
      }
    }
  } catch {
    // 忽略格式异常的 .env 文件
  }
}

/**
 * 读取非负整数环境变量，非法或缺失时回退默认值。
 */
function intEnv(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
}

// ---------------- 全局配置装配 ----------------

/**
 * 加载三站点（抽奖站 / 兑 Key 站 / 管理后台）运行配置，并确保数据目录存在。
 * @param {object} [overrides] - 供测试或嵌入调用覆盖配置项
 */
function loadConfig(overrides = {}) {
  const rootDir = overrides.rootDir || path.resolve(__dirname, '..');
  loadEnvFile(path.join(rootDir, '.env'));

  // 数据与 SQLite 存储路径
  const dataDir = overrides.dataDir || process.env.DATA_DIR || path.join(rootDir, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const dbPath = overrides.dbPath || process.env.DB_PATH || path.join(dataDir, 'lottery.db');

  return {
    rootDir,
    dataDir,
    dbPath,

    // 三独立服务监听地址与端口
    drawHost: overrides.drawHost ?? process.env.DRAW_HOST ?? '0.0.0.0',
    drawPort: overrides.drawPort ?? intEnv('DRAW_PORT', 3101),
    claimHost: overrides.claimHost ?? process.env.CLAIM_HOST ?? '0.0.0.0',
    claimPort: overrides.claimPort ?? intEnv('CLAIM_PORT', 3102),
    adminHost: overrides.adminHost ?? process.env.ADMIN_HOST ?? '127.0.0.1',
    adminPort: overrides.adminPort ?? intEnv('ADMIN_PORT', 3103),

    // 可选 Host 分流域名（当两个子域名反代到同一端口时按 Host 自动分发）
    drawDomainHost: (overrides.drawDomainHost ?? process.env.DRAW_DOMAIN_HOST ?? '').trim().toLowerCase(),
    claimDomainHost: (overrides.claimDomainHost ?? process.env.CLAIM_DOMAIN_HOST ?? '').trim().toLowerCase(),

    // 首次初始化凭据（留空时由数据库层自动随机生成）
    initialAdminPassword: overrides.initialAdminPassword ?? process.env.ADMIN_PASSWORD ?? '',
    initialAdminToken: overrides.initialAdminToken ?? process.env.ADMIN_API_TOKEN ?? '',

    // 反向代理协议信任开关（仅用于识别 HTTPS 以设置 Secure Cookie 及构造 OAuth2 回调地址）
    trustProxy: (overrides.trustProxy ?? process.env.TRUST_PROXY ?? 'true') !== 'false',
  };
}

module.exports = { loadConfig };
