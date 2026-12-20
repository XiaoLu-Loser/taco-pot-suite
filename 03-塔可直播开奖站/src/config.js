'use strict';

/**
 * 模块职责：环境变量加载与站点全局运行配置解析（端口、监听地址、数据目录、代理信任等）。
 * 依赖关系：仅依赖 Node.js 内置 fs、path 模块。
 * 核心导出：{ loadConfig }
 */

const fs = require('node:fs');
const path = require('node:path');

// ---- 环境变量文件读取 ----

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
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (!(key in process.env)) process.env[key] = val;
    }
  } catch {
    // 忽略格式异常的 .env 文件
  }
}

function intEnv(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
}

// ---- 全局配置装配 ----

function loadConfig(overrides = {}) {
  const rootDir = overrides.rootDir || path.resolve(__dirname, '..');
  loadEnvFile(path.join(rootDir, '.env'));

  const dataDir = overrides.dataDir || process.env.DATA_DIR || path.join(rootDir, 'data');
  fs.mkdirSync(dataDir, { recursive: true });

  return {
    rootDir,
    dataDir,
    dbPath: overrides.dbPath || process.env.DB_PATH || path.join(dataDir, 'live-lottery.db'),
    host: overrides.host ?? process.env.HOST ?? '0.0.0.0',
    port: overrides.port ?? intEnv('PORT', 3801),
    initialHostPassword: overrides.initialHostPassword ?? process.env.HOST_PASSWORD ?? 'change-me-please',
    trustProxy: (overrides.trustProxy ?? process.env.TRUST_PROXY ?? 'true') !== 'false',
  };
}

module.exports = { loadConfig };
