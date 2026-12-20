# 🌮 塔可小锅饭（Taco Pot）源码

基于 Google AI Studio + WorkBuddy 的多账号 OpenAI / Gemini 双协议本地网关，内置成员饭票 Key 分发（每日/总次数、Token、并发、RPM、按模型限额、长期常驻/临时抽奖分类、单模型总闸与白名单、孙 Key）、全模型流式抗截断（`-抗截断`）与假流式（`-假流式`）、自定义对外模型名称映射（`modelAliases`）、上游 HTTP 503 冷却 10 分钟自动切号、访客实时查余量页、Cloudflare Tunnel 一键穿透以及盲盒/直播抽奖站一键推 Key 功能。

> 本源码目录已完全脱敏，不含任何个人 `data/` 数据、Cookie、Tunnel Token、密码或域名。

## 核心功能特性

- **全模型流式抗截断与假流式**：自动暴露 `-抗截断`（断流或中途截断自动无感续写与重叠去重，支持自定义最大续写轮数）与 `-假流式`（上游完整生成后再分段推 SSE 流防超时）变体，衍生模型额度自动归属对应基础正常模型计次。
- **自定义对外模型名称映射**：在分饭台可为任意 Gemini / WorkBuddy 模型自定义对外展示与调用 ID，保存后即时生效于 `/v1/models`、`/v1beta/models`、访客查余量页与接入文案，并自动兼容思考等级后缀及原名调用。
- **单模型发放总闸与成员分类管理**：支持按模型一键关停/恢复发放并配置放行白名单；支持区分「长期常驻」与「临时抽奖」成员，提供筛选标签、快捷切换以及响应式横向滚动总表与吸附操作列。
- **上游 HTTP 503 自动冷却切号**：上游返回 HTTP 503 时跳过同号重试，立即将该账号对应模型冷却 10 分钟并切换至池内其他可用账号。

## 源码分层架构

```text
src/
├── shared/
│   └── types.ts                   # 前后端共享类型定义（含模型别名、抗截断/假流式、成员分类类型）
├── gateway/                       # 协议与代理核心层（18 个单一职责模块，59 项单测覆盖）
│   ├── localGateway.ts            # 本地 OpenAI / Gemini HTTP 服务、分饭鉴权、模型别名与抗截断/假流式路由
│   ├── antiTruncation.ts          # 流式抗截断哨兵注入、流式过滤、首尾重叠去重与续写判定
│   ├── playgroundClient.ts        # AI Studio 上游调度、账号轮询、503 冷却 10 分钟切号与额度记账
│   ├── catalog.ts                 # 模型目录、别名解析、抗截断/假流式修饰符剥离与等级限制
│   ├── requestConversion.ts       # OpenAI ↔ Gemini 请求格式转换
│   ├── responseConversion.ts      # Gemini ↔ OpenAI 流式/非流式响应转换
│   ├── wireEncoder.ts / Decoder   # 上游协议编解码
│   ├── waaProtocol.ts             # WAA 签名协议处理
│   ├── cookieKeepAlive.ts         # 账号 Cookie 轮换与保活
│   ├── shareStore.ts & stores.ts  # 饭票 Key、成员分类、配额、日志与状态存储
│   └── ...                        # auth / errors / grounding / outputContinuation / toolSchema / upstreamHttp
├── lite/                          # Lite 独立 Node 服务端（由 esbuild 打包为单文件）
│   ├── server.ts                  # 组合根：装配持久化、Gateway、隧道、SSE 与优雅退出
│   ├── persistence.ts             # 原子 JSON 读写、自定义背景、同级配置导入与系统代理探测
│   ├── cycleStats.ts              # 每日 16:00 BJT 小锅饭周期消耗统计
│   ├── apiRouter.ts               # 控制台 /api/* REST 路由（6 大业务域）与静态托管
│   ├── tunnelManager.ts           # Cloudflare Tunnel 进程管理
│   ├── uiAuth.ts                  # 本机控制台密码鉴权与单实例防爆破限频
│   ├── guestPortal.ts             # 访客自助查余量页 (/q?k=...)，支持模型别名及抗截断/假流式展示
│   ├── edgeCdpSignerPool.ts       # 本机 Edge/Chrome CDP 签名池
│   └── workbuddyManager.ts        # WorkBuddy 反代桥接引擎
├── main/                          # Electron 桌面主进程（index / preload / storage / tray / electronSignerPool）
└── renderer/                      # React 18 + Vite 管理控制台
    ├── App.tsx                    # 顶层壳组件：侧边栏导航、主题/背景同步、SSE 订阅与 Tab 分发
    ├── TacoShareTab.tsx           # 小锅饭分饭编排页
    ├── WorkBuddyTab.tsx           # WorkBuddy 反代管理页
    ├── utils/formatters.ts        # 纯格式化与模型排序工具
    ├── components/ToggleSwitch.tsx# 通用开关组件
    ├── tabs/                      # 6 大业务标签页（Dashboard / Accounts / Models / Invocations / Logs / Settings）
    └── share/                     # 分饭子模块（shareHelpers / ModelMiniCell / ModelGateBar / ModelAliasPanel / TunnelCard / ShareKeyCard / QuickGenModal / EditKeyModal / BatchPushModal）
```

## 环境要求

- **Node.js >= 20**（推荐 Node.js 22 LTS）
- 本机已安装 **Microsoft Edge** 或 **Google Chrome**（用于网页登录与 WAA 签名）
- 如在国内网络环境使用，请先开启可访问 Google 的本机代理

## 快速启动

### 方式 A：一键脚本编译并运行（推荐）

双击运行 `启动小锅饭.bat`，或命令行执行：

```bash
npm install
npm run build:taco
set GG_EDITION=TACO_POT
node app/lite/server.js
```

启动后打开浏览器访问本机管理控制台：

- 控制台：`http://127.0.0.1:18099`（仅限本机访问，切勿暴露到公网）
- API 网关：`http://127.0.0.1:18090`（OpenAI `/v1` 与 Gemini 原生协议）

### 方式 B：打包 Windows 便携版 `.exe`

```powershell
powershell -ExecutionPolicy Bypass -File scripts\build-taco.ps1
```

产物输出在 `release-portable\塔可小锅饭\`，双击 `塔可小锅饭.exe` 即可运行。

## 运行测试与类型检查

```bash
npx tsc --noEmit
npx tsc -p tsconfig.main.json --noEmit
npm test
```

## 详细部署与 Cloudflare 分发教程

请查看上级目录的 [使用教程-本地部署与Cloudflare分发.md](../使用教程-本地部署与Cloudflare分发.md)。
