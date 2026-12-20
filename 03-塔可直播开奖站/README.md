# 🌮 塔可直播开奖站 (Taco Live Lottery)

专为群友直播开奖打造的零依赖实时互动开奖站（基于 Node.js 原生内置 `node:sqlite`，无需 `npm install`）：群友使用 Discord 登录后选择对应房间入池，在实时聊天室边聊边等人齐，房主在 `/host` 一键发车，全员画面倒计时 + 动画严格同步揭晓，支持免 Bot Discord 身份组门槛校验、每房间周期可中奖次数上限以及 1 对 1 专属私密奖励派发。

> 本开源版本采用纯净四层架构（`core/` · `db/` · `routes/` · `views/`），不含任何个人数据库、密码或 Discord 凭据，且不做任何客户端设备或网络探测。

## 源码四层架构

```text
src/
├── config.js               # 环境变量解析与全局配置（默认房主密码占位符 change-me-please）
├── server.js               # 组合根：装配 DB、SSE 广播中心、分房开奖防剧透揭晓调度与优雅退出
├── db.js                   # 兼容外观重导出 -> ./db/index
├── core/                   # 基础设施与核心算法层
│   ├── httpUtils.js        # HTTP 读写、Cookie、代理来源解析、密码哈希与 SSE 工具
│   ├── discord.js          # Discord OAuth2 登录、服务器校验与免 Bot 身份组拉取 (guilds.members.read)
│   ├── sseHub.js           # SSE 广播中心：全站/分房在线人数统计、心跳保活与定向推送
│   └── zhajinhua.js        # 炸金花 52 张不重牌发牌与严格比牌引擎
├── db/                     # SQLite 持久化与事务层
│   ├── index.js            # LiveLotteryDB 外观类：连接管理、事务封装与子模块委托
│   ├── schema.js           # 建表 DDL、多房间零丢数据迁移、默认 6 房初始化与 16:00 BJT 周期窗口
│   ├── roomRepo.js         # 多模型奖池房间 CRUD、身份组门槛与每周期可中奖次数上限仓储
│   ├── poolRepo.js         # Discord 观众资料、身份组资格校验、分房入池/退池与手动禁言/黑名单仓储
│   └── roundRepo.js        # 分房聊天弹幕、小锅饭待抽礼盒队列（含常驻自动分房）、原子开奖与台账仓储
├── routes/                 # HTTP 路由控制层
│   ├── roomRoutes.js       # 观众直播大厅路由（大厅、单房、OAuth2、SSE、入池/退池、弹幕、查中奖）
│   └── hostRoutes.js       # 房主控场台 (/host) 路由（多房间管理、礼盒队列、同步开奖、手动禁言/封禁）
└── views/                  # 服务端渲染视图层
    ├── roomPage.js         # 兼容外观重导出 -> ./room/index
    ├── hostPage.js         # 兼容外观重导出 -> ./host/index
    ├── room/               # 观众大厅拆层（index / styles / markup / animations / clientScript）
    └── host/               # 房主控场台拆层（index / styles / markup / clientScript）
```

## 核心功能

- **6 大内置专场 + 自定义房间**：默认内置 `4C`、`4N`、`4He`、`4H`、`WorkBuddy` 以及 `👑 常驻人员专场`（`resident`）共 6 个独立房间，支持在 `/host` 自由新建、编辑、独立开关入池、隐藏或删除任意房间；观众可同时加入多个房间，各房间排队、聊天与每日 16:00 BJT 周期中奖资格完全独立。
- **免 Bot 的 Discord 服务器身份组精确校验**：
  - 开箱默认不限制服务器和身份组；房主可在 `/host` 后台按需填写自己的 `身份组校验服务器 ID (Guild ID)`，并为每个房间独立配置：
    - **满足任一身份组 ID (OR)**（`required_role_ids`）
    - **必须集齐身份组 ID (AND)**（`required_all_role_ids`）
    - **身份组要求展示文案**（`required_role_label`）
  - 同时配置 AND 与 OR 时自动采用复合规则：**「集齐 AND 全部身份组」或「拥有 OR 中任一身份组」** 即可入池，仅通过 OAuth2 `guilds.members.read` 拉取，无需额外搭建 Discord Bot。
- **每房间周期可中奖次数上限（`max_wins_per_cycle`）**：支持在房间编辑弹窗或开奖台账快捷栏中设置每房间每周期（每日 16:00 BJT 刷新）每人最多可中奖 `1..99` 次；未达上限者可继续参与后续轮次，达到上限后开奖自动移出候选池且周期内不可再次入池；调高上限后已达上限成员可重新入池。
- **纯净手动管理**：支持基于 Discord ID 的移出奖池、单人禁言/解禁（`PUT /api/host/users/:id`）以及手动禁止加入黑名单（`/api/host/bans`），参与者列表仅展示纯净的 Discord 昵称、头像、Discord ID 与入池时间。
- **三种全员同步开奖动画（支持 8~15+ 人同屏）**：
  - `SLOT`：**霓虹多列老虎机**（多滚轮同步滚动 + 音效 + 满屏礼花）
  - `SPOTLIGHT`：**多光束聚光灯**（全员头像墙追光锁定中奖人）
  - `ZHAJINHUA`：**炸金花比牌开奖**（单副 52 张不重牌 3 张发牌比牌，严格豹子 > 顺金 > 金花 > 顺子 > 对子 > 单张）
- **防剧透 + 公私双发奖 + 小锅饭直推**：动画结束前绝不提前泄露中奖记录或私密 Key；支持纯公开公告发奖，也支持对接「塔可小锅饭」一键推送待开奖礼盒（自动识别 `常驻` / `resident` / `4C` / `4N` / `4He` / `4H` / `WB` 路由到对应房间），结束后仅中奖本人可在「我的中奖」弹窗查看并复制专属 Key。

## Windows 本地启动

1. 可选：将 `.env.example` 复制为 `.env` 并修改 `HOST_PASSWORD`（默认占位符为 `change-me-please`，部署前务必更换）。
2. 双击 `启动直播开奖站.bat`（或运行 `node src/server.js`，要求 **Node.js >= 22.5**）。
3. 首次启动会将初始房主凭据写入 `data/host-credentials.txt`。
4. 打开以下地址：
   - 直播开奖大厅（多房间选择页）：`http://127.0.0.1:3801/`（单房间直达：`http://127.0.0.1:3801/?room=4c` 或 `/r/resident`）
   - 房主控场台：`http://127.0.0.1:3801/host`
5. 在 `/host` → **Discord OAuth2 登录与身份组配置** 中填入你的 `Discord Client ID`、`Discord Client Secret`（国内本地运行时在代理栏填本机代理如 `http://127.0.0.1:7897` 并点击「测试连接」）。

## 公网暴露（Cloudflare Tunnel）

在 Cloudflare Zero Trust 隧道中新增一条路由：

- **公网主机名**：`live.example.com`
- **服务地址**：`http://127.0.0.1:3801`

在 **Discord Developer Portal → 你的应用 → OAuth2 → Redirects** 中添加回调地址：

```text
https://live.example.com/auth/discord/callback
```

并在 `/host` 控场台的「公网访问地址」填入 `https://live.example.com` 保存即可。

## 运行测试

```bash
node --test tests/live.test.js
```
