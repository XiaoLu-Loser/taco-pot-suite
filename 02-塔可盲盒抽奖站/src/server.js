/**
 * 模块职责：应用组合根——加载全局配置、初始化 SQLite 数据库外观、装配三站点 HTTP 服务
 *          （抽奖站 / 兑 Key 站 / 管理后台），并管理后台定时清理任务与优雅关闭。
 * 依赖关系：依赖 Node.js 内置 node:http，装配 ./config、./db 与
 *          ./routes/{drawRoutes,claimRoutes,adminRoutes}。
 * 核心导出：createLotteryServers
 */
'use strict';

const http = require('node:http');
const { loadConfig } = require('./config');
const { LotteryDatabase } = require('./db');
const { createDrawHandler } = require('./routes/drawRoutes');
const { createClaimHandler } = require('./routes/claimRoutes');
const { createAdminHandler } = require('./routes/adminRoutes');

function listenServer(server, port, host) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.removeListener('error', reject);
      const addr = server.address();
      resolve({ host, port: typeof addr === 'object' && addr ? addr.port : port });
    });
  });
}

async function createLotteryServers(overrides = {}, hooks = {}) {
  const config = loadConfig(overrides);
  const db = new LotteryDatabase(config);

  const drawHandler = createDrawHandler(db, config, hooks);
  const claimHandler = createClaimHandler(db, config, hooks);
  const adminHandler = createAdminHandler(db, config);

  // 支持双子域名复用同一端口时按 Host 自动分流
  const drawServer = http.createServer((req, res) => {
    const reqHost = String(req.headers.host || '').split(':')[0].trim().toLowerCase();
    if (config.claimDomainHost && reqHost === config.claimDomainHost) {
      return void claimHandler(req, res);
    }
    return void drawHandler(req, res);
  });

  const claimServer = http.createServer((req, res) => {
    const reqHost = String(req.headers.host || '').split(':')[0].trim().toLowerCase();
    if (config.drawDomainHost && reqHost === config.drawDomainHost) {
      return void drawHandler(req, res);
    }
    return void claimHandler(req, res);
  });

  const adminServer = http.createServer((req, res) => {
    return void adminHandler(req, res);
  });

  const [drawAddr, claimAddr, adminAddr] = await Promise.all([
    listenServer(drawServer, config.drawPort, config.drawHost),
    listenServer(claimServer, config.claimPort, config.claimHost),
    listenServer(adminServer, config.adminPort, config.adminHost),
  ]);

  const cleanupTimer = setInterval(() => {
    try {
      db.cleanupExpiredSessions();
      db.releaseExpiredInvites();
    } catch {
      // 忽略定时清理异常
    }
  }, 5 * 60_000);
  cleanupTimer.unref();

  async function closeAll() {
    clearInterval(cleanupTimer);
    await Promise.all([
      new Promise((r) => drawServer.close(() => r())),
      new Promise((r) => claimServer.close(() => r())),
      new Promise((r) => adminServer.close(() => r())),
    ]);
    db.close();
  }

  return {
    config,
    db,
    drawServer,
    claimServer,
    adminServer,
    ports: {
      drawPort: drawAddr.port,
      claimPort: claimAddr.port,
      adminPort: adminAddr.port,
    },
    closeAll,
  };
}

if (require.main === module) {
  createLotteryServers()
    .then((app) => {
      console.log('');
      console.log('==============================================================');
      console.log('  🌮 塔可模型抽奖站 · 双独立站点服务已启动');
      console.log('==============================================================');
      console.log(`  [站点 1 · 抽奖抽邀请码]  http://127.0.0.1:${app.ports.drawPort}`);
      console.log(`  [站点 2 · 凭码领 Key ]   http://127.0.0.1:${app.ports.claimPort}`);
      console.log(`  [站点 3 · 管理员后台 ]   http://${app.config.adminHost}:${app.ports.adminPort}`);
      console.log(`  [SQLite 数据库路径  ]   ${app.config.dbPath}`);
      if (app.db.initialCredentialsCreated) {
        console.log('--------------------------------------------------------------');
        console.log('  🔐 首次启动已生成管理员凭据（已备份至 data/admin-credentials.txt）');
        if (app.db.initialCredentialsCreated.adminPassword) {
          console.log(`  管理员密码:          ${app.db.initialCredentialsCreated.adminPassword}`);
        }
        console.log(`  小锅饭直推 Token:    ${app.db.initialCredentialsCreated.adminApiToken}`);
      }
      console.log('==============================================================');
      console.log('');

      const shutdown = async () => {
        console.log('\n正在关闭抽奖站服务...');
        await app.closeAll();
        process.exit(0);
      };
      process.on('SIGINT', shutdown);
      process.on('SIGTERM', shutdown);
    })
    .catch((err) => {
      console.error('启动失败：', err);
      process.exit(1);
    });
}

module.exports = { createLotteryServers };
