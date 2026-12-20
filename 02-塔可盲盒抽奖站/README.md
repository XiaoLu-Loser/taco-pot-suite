# 🌮 塔可模型盲盒抽奖站（双独立站点 + Discord 验证 + SQLite 锁库）

将冗余的模型额度通过 **「抽奖抽邀请码」→「凭邀请码领 Key」** 的双站点机制安全分发，支持 **Discord OAuth2 登录、最小账龄与指定服务器成员校验、每日 16:00 BJT 周期限次、SQLite 原子锁库防超发、过期自动回收库存以及塔可小锅饭直推批量入库**。完全基于 Node.js 原生内置模块（含 `node:sqlite`），**零外部依赖**，本机 Windows 与任意 Linux/Windows VPS 均可开箱即用。

## 源码分层架构

```text
src/
├── config.js               # 环境变量解析与三端口全局配置
├── server.js               # 组合根：装配 DB、三站点路由、定时回收任务与优雅退出
├── db.js                   # 兼容外观重导出 -> ./db/index
├── core/                   # 基础设施层
│   ├── httpUtils.js        # HTTP 读写、Cookie、HTTPS 识别与密码学哈希工具
│   └── discord.js          # Discord OAuth2、Snowflake 账龄解码与服务器成员校验
├── db/                     # SQLite 持久化与事务层
│   ├── index.js            # LotteryDatabase 外观类：连接池、事务边界与子模块委托
│   ├── schema.js           # 建表 DDL、默认配置与每日 16:00 BJT 周期窗口计算
│   ├── inventoryRepo.js    # 奖池、API Key 库存、手动邀请码、会话与用户仓储
│   └── drawEngine.js       # 抽奖资格判定、原子加权锁库抽奖、邀请码预检与原子核销
├── routes/                 # HTTP 路由控制层（三站隔离）
│   ├── drawRoutes.js       # 站点 1：盲盒抽奖前台与 Discord OAuth2 回调
│   ├── claimRoutes.js      # 站点 2：独立凭码兑 Key 站
│   └── adminRoutes.js      # 站点 3：管理员后台 CRUD、用户管理与小锅饭直推入库
└── views/                  # 服务端渲染视图层
    ├── drawPage.js         # 抽奖前台页 SSR
    ├── claimPage.js        # 兑 Key 页 SSR
    ├── adminPage.js        # 兼容外观重导出 -> ./admin/index
    └── admin/              # 管理后台拆层（index / styles / markup / clientScript）
```

## 三个独立服务端口

| 站点 | 默认地址 | 作用 | 公网建议 |
| --- | --- | --- | --- |
| **站点 1 · 抽奖站** | `http://0.0.0.0:3101` | Discord 登录验证后抽取邀请码、查看个人中奖记录 | 挂 `draw.your-domain.com` |
| **站点 2 · 兑 Key 站** | `http://0.0.0.0:3102` | 输入邀请码核销并领取对应模型的专属 API Key 与查余量链接 | 挂 `claim.your-domain.com` |
| **站点 3 · 管理员后台** | `http://127.0.0.1:3103` | 管理模型奖池、批量上传 Key、查看/作废邀请码、用户次数与封禁管理 | **保持仅本机访问** |

## 核心特性

- **Discord 账号资格门槛**：内置 Discord OAuth2 授权登录，支持设置最小账号注册天数（基于 Snowflake 自动解码）与指定 Discord 服务器成员校验。
- **每日 16:00 BJT 周期限次**：支持按北京时间刷新周期（默认每日 16:00）限制每账号抽奖次数、总抽奖次数与最大中奖次数，支持管理员手动补发额外次数（`bonus_draws`）及封禁/解封账号。
- **SQLite 原子锁库不超发**：采用 `BEGIN IMMEDIATE` 事务加权抽奖并立即锁定库存中的 1 把 `AVAILABLE` Key，抽空不扣用户次数；未核销邀请码到期或管理员作废后自动释放库存。
- **凭码独立兑换 & 幂等找回**：兑 Key 站独立运行，支持一键复制专属 Key 与接入文案，同一邀请码重复输入可随时找回已领 Key，并可选开启「仅限中奖 Discord 账号领取」。
- **塔可小锅饭直推联动**：管理后台提供 `Bearer Token` / `X-Admin-Token` 批量导入接口（`POST /api/admin/keys/import`），支持直接新建奖池并批量写入 Key、自动去重。

## 快速启动

1. 双击 **`启动抽奖站.bat`**，或在终端运行（要求 **Node.js >= 22.5**）：
   ```bash
   node src/server.js
   ```
2. 首次启动会在 `data/admin-credentials.txt` 生成随机**管理员密码**与**塔可小锅饭直推 Token**。
3. 浏览器打开 `http://127.0.0.1:3103` 登录管理后台。

## 配置 Discord OAuth2 登录（3 步完成）

1. 打开 [Discord Developer Portal](https://discord.com/developers/applications) → 新建 Application。
2. 进入左侧 **OAuth2**，复制 **Client ID** 和 **Client Secret**，填入本后台的「🛡️ Discord 验证与用户」。
3. 在 Discord 的 **Redirects** 中添加后台自动生成的回调地址（例如 `https://draw.your-domain.com/auth/discord/callback`），点保存。
4. 如在国内电脑运行，请在后台填入本机代理（如 `http://127.0.0.1:7897`），点击「测试连接 Discord API」验证连通。

## 与「塔可小锅饭」联动一键发 Key

1. 在「塔可小锅饭」桌面端进入 **小锅饭分饭** → 点击顶部 **「🎰 批量生成 / 推送抽奖站」**。
2. 设置要生成的数量、模型权限与每日额度，点击一键批量生成饭票 Key。
3. 填入抽奖站后台地址（默认 `http://127.0.0.1:3103`）与直推 Token → 拉取奖池（或直接新建奖池）→ **一键上传到抽奖站**！

## 运行测试

```bash
node --test tests/lottery.test.js
```

## 环境变量（可选，支持根目录 `.env`）

```env
DRAW_PORT=3101
CLAIM_PORT=3102
ADMIN_PORT=3103
ADMIN_HOST=127.0.0.1
```
