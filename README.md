<div align="center">

# 🌮 塔可三件套 · Taco Suite

本项目基于G佬gggateway源码开发，项目链接：https://github.com/GoldenglowMeow/GGGateway

workbuddy反代源自(https://github.com/ithtelab/workbuddy-manager)

**多账号 AI Studio / WorkBuddy API 分饭网关 + 零依赖盲盒抽奖站 + 实时同步直播开奖厅**

[![Node.js](https://img.shields.io/badge/Node.js-22%2B-339933?logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.x-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![SQLite](https://img.shields.io/badge/SQLite-node%3Asqlite%20Zero--Dep-003B57?logo=sqlite&logoColor=white)](https://nodejs.org/api/sqlite.html)
[![Tests](https://img.shields.io/badge/Tests-73%20Passing-22c55e)](#-运行自动化测试)
[![License: AGPL-3.0](https://img.shields.io/badge/License-AGPL--3.0-blue.svg)](./LICENSE)

[📖 完整部署与 Cloudflare 分发教程](./使用教程-本地部署与Cloudflare分发.md) · [🍲 01-塔可小锅饭](./01-塔可小锅饭/README.md) · [🎁 02-盲盒抽奖站](./02-塔可盲盒抽奖站/README.md) · [🎬 03-直播开奖站](./03-塔可直播开奖站/README.md)

</div>

---

## ✨ 项目简介

**塔可三件套（Taco Suite）** 是一套专为个人 / 社群自建打造的全链路 API 分发与互动抽奖工具集。所有服务均可运行在你的本机 Windows（或任意 Node 22+ 主机）上，通过 **Cloudflare Zero Trust Tunnel** 免端口映射安全暴露 HTTPS 服务。三套项目彼此 **零跨目录耦合**，既可单独部署，也可一键联动发奖：

| 子项目 | 技术栈 | 核心定位 | 自动化测试 |
| --- | --- | --- | :---: |
| [**01-塔可小锅饭**](./01-塔可小锅饭) | TypeScript + React 19 + Electron / Node Lite | Google AI Studio + WorkBuddy 多账号 OpenAI / Gemini 双协议网关、单模型一键停发与白名单、自定义模型名称映射、抗截断与假流式变体、常驻/临时人员饭票管理、503 自动冷却切号与一键推奖 | **59 passed** (Vitest) |
| [**02-塔可盲盒抽奖站**](./02-塔可盲盒抽奖站) | 原生 Node.js + 内置 `node:sqlite`（**零依赖**） | 「抽奖抽邀请码」→「凭码领 Key」双独立站点 + 本机隔离管理后台，SQLite 原子锁库不超发，支持 Discord 账龄与服务器校验、周期限次、补发次数与超时自动回收 | **5 passed** (`node --test`) |
| [**03-塔可直播开奖站**](./03-塔可直播开奖站) | 原生 Node.js + 内置 `node:sqlite`（**零依赖**） | 6 大内置模型/常驻专场房间（4C/4N/4He/4H/WB/常驻）及自定义房间、免 Bot 的 Discord 单组/复合身份组门槛、分房周期中奖次数上限、SSE 实时弹幕与三套同步开奖动画（老虎机 / 聚光灯 / 炸金花） | **9 passed** (`node --test`) |

> **开源纯净声明**：本仓库已完成全量脱敏与纯净整理，**不含任何个人数据库、管理密码、Cookie、Cloudflare Tunnel Token、Discord 密钥或个人域名**；全套源码**不收集、不存储客户端网络地址或任何软硬件环境标识**，开箱即可放心部署或二次开发。

---

## 🏗️ 整体部署架构与安全隔离

```text
[用户浏览器 / SillyTavern / CherryStudio / OpenAI & Gemini 客户端]
                          │ HTTPS (Cloudflare 免费证书与 CDN)
                          ▼
             [Cloudflare Zero Trust Tunnel]
         ┌────────────────┼────────────────┬────────────────┐
         ▼                ▼                ▼                ▼
  api.example.com draw.example.com claim.example.com live.example.com
         │                │                │                │
   127.0.0.1:18090  127.0.0.1:3101   127.0.0.1:3102   127.0.0.1:3801
   (小锅饭 API/查余量) (盲盒抽奖前台)    (凭码领Key站)     (直播开奖大厅)
         ▲                                 ▲                ▲
         └────────── 仅本机 127.0.0.1 访问 ──┴────────────────┘
                • 小锅饭管理控制台：http://127.0.0.1:18099（严禁挂公网）
                • 盲盒管理后台：   http://127.0.0.1:3103（严禁挂公网）
                • 直播房主控场台： http://127.0.0.1:3801/host（强密码保护）
```

### 服务端口一览

| 服务 | 默认端口 | 默认监听 | 功能说明 | 是否建议公网暴露 |
| --- | :---: | --- | --- | :---: |
| 塔可小锅饭 · API 网关 | `18090` | `127.0.0.1` / LAN | OpenAI `/v1` + Gemini 原生 + `/q?k=...` 查余量页 | **是**（Tunnel） |
| 塔可小锅饭 · 管理控制台 | `18099` | `127.0.0.1` | 账号池、模型总闸/别名、分饭 Key、隧道与日志管理 | **否（仅本机）** |
| 盲盒抽奖站 · 抽奖前台 | `3101` | `0.0.0.0` | Discord OAuth2 登录抽盲盒获邀请码 | **是**（Tunnel） |
| 盲盒抽奖站 · 兑 Key 站 | `3102` | `0.0.0.0` | 凭邀请码原子核销领取专属 API Key | **是**（Tunnel） |
| 盲盒抽奖站 · 管理后台 | `3103` | `127.0.0.1` | 奖池管理、库存导入、小锅饭直推接收、用户管理 | **否（仅本机）** |
| 直播开奖站 · 大厅 & `/host` | `3801` | `0.0.0.0` | 多房间奖池大厅 + 同步开奖动画（`/host` 需强密码） | **是**（Tunnel） |

---

## 🧩 核心特性

### 🍲 01 · 塔可小锅饭（Taco Pot）
- **双协议 + 多模型 + 自定义别名**：同时提供 OpenAI `/v1` 与 Gemini 原生接口，支持 `pg-gemini-4-carbon`（4C）、`pg-gemini-4-neon`（4N）、`pg-gemini-helium`（4He）、`pg-gemini-4-hydrogen`（4H）及思考深度后缀，支持 WorkBuddy 反代合流，并支持管理者自定义对外展示的模型名称（`modelAliases`）。
- **抗截断模型与假流式模型**：内置全模型 `-抗截断`（哨兵协议 + 断尾自动续写重叠去重）与 `-假流式`（上游非流式完整生成 + 下游 SSE 保活流式输出）变体，变体调用消耗自动合并扣减对应基础正常模型余额。
- **单模型总闸、人员分类与高可用切号**：支持单模型一键关停 + 白名单饭票放行、报错计次（取消错退对齐真实额度）、区分「长期常驻人员 / 临时抽奖人员」筛选管理；遇上游 `HTTP 503` 自动冷却该号对应模型 10 分钟并立即切号接管。
- **内置公网穿透与一键推奖**：集成 `cloudflared`（Quick Tunnel / Fixed Named Tunnel），配套 `/q?k=...` 访客自助查余量页，支持一键批量生成饭票 Key 并直推到盲盒抽奖站或直播开奖站。

### 🎁 02 · 塔可盲盒抽奖站
- **零外部依赖**：纯 Node.js 22+ 原生模块 + 内置 `node:sqlite` WAL 事务，双击即用。
- **双站点安全解耦**：抽奖拿邀请码与凭码核销领 Key 拆分为独立端口，中奖瞬间原子锁定对应 Key，防止超发与并发抢兑；支持超时未兑自动回收库存。
- **Discord 门槛与周期管理**：支持 Discord OAuth2 登录、最小注册账龄校验、指定 Discord 服务器成员校验、每日 16:00 BJT 周期去重、补发额外抽奖次数与手动封禁管理。

### 🎬 03 · 塔可直播开奖站
- **6 大专场房间 + 自定义扩展**：内置 `4C` / `4N` / `4He` / `4H` / `WorkBuddy` / `👑 常驻人员专场` 六大房间，支持 `/host` 自由新建/编辑/独立开关房间，支持按房间独立配置每周期可中奖次数上限（`max_wins_per_cycle`）。
- **免 Bot 的 Discord 身份组精确校验**：基于 OAuth2 `guilds.members.read` 无需机器人进群即可校验用户在指定服务器内的身份组，支持「满足任一身份组（OR）」、「必须集齐全部身份组（AND）」及「集齐 A+B+C 或 拥有 D/E/F 任一」的复合规则。
- **三套同步开奖动画 + 防剧透私密发奖**：内置霓虹多列老虎机（`SLOT`）、多光束追光聚光灯（`SPOTLIGHT`）、单副 52 张标准比牌炸金花（`ZHAJINHUA`），动画播完前严防提前剧透，专属 Key 仅中奖者本人私密可见。

---

## 📂 模块化源码结构

`01` 按网关核心、Lite 服务端、Electron 主进程与模块化 React 组件清晰分层；`02` 与 `03` 严格采用对称的纯净四层架构（`core/` · `db/` · `routes/` · `views/`）：

```text
.
├── README.md                              # 项目主页说明
├── 使用教程-本地部署与Cloudflare分发.md       # 从零部署到 Cloudflare 分发完整教程
├── LICENSE                                # AGPL-3.0 开源协议
├── .gitignore                             # 统一排除 node_modules/、data/、.env、*.db 与构建产物
│
├── 01-塔可小锅饭/
│   ├── src/
│   │   ├── gateway/                       # 18 个协议与代理核心模块（转换、抗截断、假流式、WAA、保活、限额）
│   │   ├── lite/                          # Lite 服务端（server 组合根 / persistence / cycleStats / apiRouter 等）
│   │   ├── main/                          # Electron 桌面主进程（窗口、托盘、预加载、签名池）
│   │   ├── renderer/                      # React 控制台（App / utils / components / tabs/* / share/*）
│   │   └── shared/                        # 前后端共享类型定义
│   ├── scripts/build-taco.ps1             # 一键打包 Windows 便携版 .exe
│   ├── tests/                             # 59 项 Vitest 单元测试
│   └── 启动小锅饭.bat
│
├── 02-塔可盲盒抽奖站/
│   ├── src/
│   │   ├── config.js & server.js          # 配置加载与三站隔离监听组合根
│   │   ├── core/                          # 纯净 HTTP/Cookie 工具与 Discord OAuth2
│   │   ├── db/                            # SQLite 建表迁移、奖池/Key 仓储、原子抽奖核销引擎
│   │   ├── routes/                        # 抽奖站 / 兑 Key 站 / 管理后台三套路由
│   │   └── views/                         # 前台 SSR + 管理后台拆层（styles / markup / clientScript）
│   ├── tests/                             # 5 项端到端与核心业务测试（node --test）
│   └── 启动抽奖站.bat
│
└── 03-塔可直播开奖站/
    ├── src/
    │   ├── config.js & server.js          # 配置加载、防剧透揭晓调度与组合根
    │   ├── core/                          # 纯净 HTTP 工具、Discord OAuth2（含身份组拉取）、SSE 中心、炸金花引擎
    │   ├── db/                            # SQLite 建表迁移、多房间/身份组仓储、奖池仓储、轮次与礼盒仓储
    │   ├── routes/                        # 观众直播大厅路由 / 房主控场台 (/host) 路由
    │   └── views/                         # 大厅拆层（独立三套动画引擎 animations.js）+ 控场台拆层
    ├── tests/                             # 9 项端到端与核心业务测试（node --test）
    └── 启动直播开奖站.bat
```

---

## 🚀 快速开始

### 环境要求
- **Node.js >= 22.5**（推荐 [Node.js 22 LTS](https://nodejs.org/)，内置 `node:sqlite`）
- Windows 本机已安装 **Microsoft Edge** 或 **Google Chrome**（仅 `01-塔可小锅饭` 网页登录与签名需要）

### 一键启动

```powershell
# 1) 启动塔可小锅饭（或直接双击 01-塔可小锅饭\启动小锅饭.bat）
cd 01-塔可小锅饭
npm.cmd install
npm.cmd run build:taco
$env:GG_EDITION = "TACO_POT"
node app/lite/server.js

# 2) 启动盲盒抽奖站（零依赖，或直接双击 02-塔可盲盒抽奖站\启动抽奖站.bat）
cd ..\02-塔可盲盒抽奖站
node src/server.js

# 3) 启动直播开奖站（零依赖，或直接双击 03-塔可直播开奖站\启动直播开奖站.bat）
cd ..\03-塔可直播开奖站
node src/server.js
```

> 详细的账号导入保活、Cloudflare Zero Trust 固定域名隧道配置、免 Bot 的 Discord 服务器与身份组配置、三站一键推奖联动与常见报错排查，请阅读完整教程：
> 👉 **[使用教程-本地部署与Cloudflare分发.md](./使用教程-本地部署与Cloudflare分发.md)**

---

## 🧪 运行自动化测试

```powershell
# 01-塔可小锅饭（59 tests + 双 tsconfig 严格类型检查）
cd 01-塔可小锅饭
npx.cmd tsc --noEmit
npx.cmd tsc -p tsconfig.main.json --noEmit
npm.cmd test

# 02-塔可盲盒抽奖站（5 tests）
cd ..\02-塔可盲盒抽奖站
node --test tests/lottery.test.js

# 03-塔可直播开奖站（9 tests）
cd ..\03-塔可直播开奖站
node --test tests/live.test.js
```

---

## 📄 开源协议与说明

- 本项目基于 **[GNU Affero General Public License v3.0 (AGPL-3.0)](./LICENSE)** 开源发布。
- 本项目仅供个人自建学习与社群内部额度共享体验，请遵守所用上游平台服务条款，切勿将管理后台端口（`18099` / `3103`）暴露至公网，也勿将运行生成的 `data/` 与 `.env` 提交到公开仓库。
