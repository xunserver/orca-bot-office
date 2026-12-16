# 事项 42 展示形态变更 · 架构与任务规划

对应已确认需求 [requirements-display.md](requirements-display.md)、原需求 [requirements.md](requirements.md) 与既有架构 [architecture.md](architecture.md)。基线 `096498c`（`main`）。本文只做架构设计、可行性核实与任务拆分，不修改业务代码。所有视图只读，统计口径与直接归属契约沿用既有文档。

**结论摘要（2026-12-16 核实）：**

- 底部全局入口可行：`trusted-worker` 清单可以声明 `contributes.statusBarItems`（上限 8 项）与 `contributes.commands`，`engines.orca` 最低 `>=1.4.248`；命令可声明内置动作 `sidebar.right.toggle`，也可不带 `action` 由 worker 注册处理器并通过本机 Orca CLI 调用 `orca plugin open <plugin-key> --panel office` 尝试直达面板。
- 本地页面服务可行：worker 在**显示标签页的桌面宿主**（Windows 配对 Linux Server 时为 Windows 侧）的 trusted-worker 进程内启动 `127.0.0.1` 随机端口 HTTP 服务，数据采集继续使用现有“跟随配对远端环境”的逻辑，二者不混用环境。
- **关键风险已确认：Orca 1.4.301/1.4.308 的内置浏览器标签页按工作区隔离。** CLI 帮助、服务端数据模型（`browserTabsByWorktree[worktreeId]`、`activeBrowserTabIdByWorktree`）与 Windows 配对环境的可清理实测均表明：标签属于创建它的工作区，切换工作区会切换到该工作区的标签栏，原标签不可见；**无法满足 C4「切换工作区后同一标签页仍可见并更新，无需返回原工作区」**。按需求要求，已记录证据并标注**需要主人重新决策**；不得擅自改用系统浏览器，也不得将 C4/C5/C9/C13 判为通过。
- 因此建议先用 T1 落地底部入口与直达/兜底，并冻结 `office.openView` 接口；T2 的本地页面服务、认证、共享渲染、失败降级可并行实现，但内置标签页跨工作区常驻的验收门禁保持阻塞，等待主人决定载体。

---

## 1. 现状与目标架构

### 1.1 现状（基线 `096498c`）

| 层 | 现状 |
| --- | --- |
| 清单 | `orca-plugin.json`：`trusted-worker`，`engines.orca >=1.4.246`，仅声明 `panels: [office]`，`main: src/worker.mjs`，无 `capabilities`、`commands`、`statusBarItems`。 |
| worker | `src/worker.mjs` 的 `activate(orca)` 只注册 `orca.panels.handle('office.snapshot', handler)`；按模式（`auto`/`sample`）用内存 `inFlight` 做单飞，异常转为 `error` 快照，不自动回退示例。 |
| 采集 | `src/collector.mjs`：`resolveOrcaCli` 支持 Linux `orca`、Windows PATH、以及 Windows Orca Desktop 内置 `resources/orcad-template/out/cli/index.js`（`ELECTRON_RUN_AS_NODE=1`、清洗子进程环境）；检测 `.server` 后自动给数据查询加 `--environment <server>`；单次整体预算 10 秒。 |
| 数据 | `src/office-data.mjs`：`buildSnapshot` 产出 schemaVersion 2；来源 `live/partial/sample/error`；空值/未知/归属契约已冻结。 |
| 面板 | `src/panel.html`、`panel.css`、`panel.js`：通过 `window.orca.plugin.request('office.snapshot', …)` 取数；4 秒轮询、12 秒请求超时；主题来自 `window.orca.env.theme` 与 `theme` 事件；HTML 按序加载 6 个场景脚本；CSS 用 `--orca-*` 变量并带 fallback。 |
| 场景 | `scene-shared/parts/chars/layout/draw.js` + `scene.js`，`BotOfficeScene.create(canvas)`；100 ms 重绘，`ResizeObserver`，Canvas 场景固定深色。 |
| 测试/预览 | `office-data.test.ts`（50 项）、`panel.test.ts`（23 项）；`scripts/preview-shot.mjs` 用无头 Chromium 渲染 panel.html 并注入 `window.orca` mock 与主题变量。 |
| 桌面事实 | 本机 Linux headless `orca 1.4.301`（缺 `orca-test-register.mjs`，可用 `.orca/tools/.../cli/index.js plugin test .` 本地等价）；配对 Windows Orca Desktop 本次 `orca status --environment windows` 报告 `1.4.308`，已安装 `xunserver.bot-office`（源提交 `1e89243`）。 |

### 1.2 目标架构总览

```
Orca 桌面窗口（每窗一个状态栏）
  └─ statusBarItem 「办公室」 ──点击──► command
                                        ├─ 方案 A（兜底/保守）：action = sidebar.right.toggle
                                        └─ 方案 B（目标/优先直达）：worker 命令
                                             └─ CLI `orca plugin open <plugin-key> --panel office`
                                                  └─ 右侧栏选中 office 面板
右侧栏 office 面板（HTML frame）
  ├─ office.snapshot ─(IPC)─┐
  └─ 「独立打开」── office.openView ─(IPC)─┐
                                          ▼
trusted-worker（桌面宿主 Node 进程；启用后常驻）
  ├─ 共享 snapshot handler（单飞）── collectSnapshot（跟随配对远端数据环境）
  ├─ 本地 HTTP 服务 127.0.0.1:<随机端口>
  │    ├─ 静态页 panel.html + panel.css/panel.js/scene*.js/assets/*（白名单）
  │    ├─ POST /api/session       一次性 code → HttpOnly Cookie
  │    ├─ POST /api/snapshot      需 Cookie，返回同一份 snapshot
  │    └─ GET  /api/info          需 Cookie，返回数据来源标签
  └─ Orca UI CLI 适配（本机桌面，不带数据 --environment）
       ├─ orca tab list --worktree <ws> --json
       ├─ orca tab switch / goto --page <id> …
       └─ orca tab create --url http://127.0.0.1:<port>/bot-office/#code=… --worktree <ws> --focus
Orca 内置浏览器标签页（普通浏览器上下文，无 frame API）
  └─ panel.html + standalone-bridge.js（HTTP 适配 shim）─► 同一 panel.js / scene 渲染与状态机
```

关键原则：

1. **数据与 UI 操作分环境**：数据查询沿用 collector 的目标环境（Windows 配对 Linux Server 时带 `--environment <server>`）；UI 操作（`plugin open`、`tab create/list/switch/goto`）目标是**本机桌面显示宿主**，不得带数据环境参数，否则会把面板/标签开到数据服务器。
2. **单一渲染与状态机**：面板与独立页共用 `panel.html`、`panel.js`、`scene*.js`、`panel.css`；独立页只注入很小的 HTTP 适配层，避免复制分叉导致 C7/C8 行为不一致。
3. **单一数据源**：面板 IPC 与独立页 HTTP 调用同一个 snapshot handler 单飞结果；同一宿主的所有视图看到同一份数据，不串宿主。
4. **最小权限**：除可能新增只读 `workspace:read`（用于取当前聚焦工作区与标签打开定位）外，不申请 `workspace:write`、`storage:own`、`settings:own`、`secrets:own` 等；不调用 `shell.openExternal` 打开系统浏览器（遵守 C10）。

---

## 2. 全局底部状态栏入口

### 2.1 清单贡献（已用 `orca plugin validate` 验证）

在 `orca-plugin.json` 增加：

```json
{
  "engines": { "orca": ">=1.4.248" },
  "contributes": {
    "panels": [{ "id": "office", "title": "Bot 办公室", "icon": "bot", "entry": "src/panel.html" }],
    "commands": [
      { "id": "openOffice", "title": "像素 Bot 办公室：打开 Bot 办公室" }
    ],
    "statusBarItems": [
      {
        "id": "office",
        "text": "办公室",
        "icon": "bot",
        "tone": "neutral",
        "tooltip": "像素 Bot 办公室 · 点击直达右侧栏 Bot 办公室；若未打开请点击右侧栏机器人图标",
        "command": "openOffice"
      }
    ]
  }
}
```

约束与核实结果：

- `statusBarItems` 上限 8 项；字段仅 `id`/`text`(≤64)/`icon`(面板图标集，`bot` 可用)/`tone`/`tooltip`(≤256)/`command`；`text` + `tooltip` 均可裁剪。已在 `/tmp` 复制清单用本机 `orca plugin validate` 验证：`engines` 低于 `1.4.248` 时报错 `contributes.statusBarItems needs Orca 1.4.248`；改为 `>=1.4.248` 后 `valid:true`、`errors:[]`、`needsApproval:true`，即使是 `trusted-worker` 也可声明；无 `action` 的 worker 命令同样通过校验。
- 状态栏由宿主按**每个 Orca 窗口**渲染，不随工作区配置；用户隐藏状态栏或紧凑模式时由宿主决定显示（空间受限可只留图标），满足 C1 的“每窗一个入口、切换会话/工作区仍可辨认”。悬停提示文案必须与最终实测点击效果一致，且与面板内实时来源徽标区分。
- 注意宿主文档：`contributes.statusBarItems` 说明其数据执行级别为 declarative，而 `trusted-worker` 也可声明并通过 `statusBar.update`（插件私有、无需额外 capability）更新；且“带 `main` 与状态栏项启用的插件，其 worker 会在插件启用期间保持运行”。这正是本地 HTTP 服务与一次性 code 生命周期的承载方式，也让插件停用/更新时 worker 停止、端口释放、旧凭据失效成为自然结果。
- 版本：`engines.orca` 最低 `>=1.4.248` 以通过状态栏校验；两个月台（Linux CLI 1.4.301、Windows Desktop 1.4.308）纳入验证记录。若后续依赖 1.4.301 专属 CLI 参数，应在文档与验收记录注明，不在清单中虚高最低版本。T1/T3 检查 `orca plugin validate/check/inspect`。

### 2.2 命令方案评估与选择

| 维度 | 方案 A：声明式 `action: "sidebar.right.toggle"` | 方案 B：worker 命令（无 `action`）+ CLI `orca plugin open` |
| --- | --- | --- |
| 行为 | 单击仅切换右侧栏显隐；展开后需手选机器人图标 | worker 注册 `orca.commands.register('openOffice', handler)`；处理器解析本机 CLI 执行 `orca plugin open <plugin-key> --panel office --json`，展开右栏并选中/激活面板（宿主行为见 `orca plugin open --help`） |
| 权限/依赖 | 零新增 capability；不依赖 CLI 可执行；不启动 worker 执行该命令 | manifest 无需新 capability（无 `action` 即需要 `main`）；但依赖本机 CLI、桌面 App、当前存在工作区、插件键解析；`orca plugin open` 本身是 `host-admin` RPC，需 T1 验证从 Windows worker 子进程调用可用 |
| 插件键 | 无 | 开发键 `local.bot-office` vs 安装键 `xunserver.bot-office`；可通过 `orca plugin list --json` 过滤 key 以 `.bot-office` 结尾的候选，依次以 `--panel office` 尝试打开，成功即止；或由宿主上下文/路径辅助确认。禁止对错误插件盲开其他面板 |
| 失败兜底 | 无直达能力，但每次点击都有确定结果 | 失败时返回明确字符串/错误提示，面板与状态栏响应仍可用；**不自动**调用 `sidebar.right.toggle`（那需要 `workspace:write` 的 `commands.run`，且行为易混淆）；提示用户点击右侧栏机器人图标 |
| C2 判定 | 必须记录为“切换右栏再手选”兜底，不能记直达 | 若 Windows 实机单击能展开并选中 office，可记直达；否则降级并记录兜底 |
| 多窗口风险 | 宿主内置动作在点击所在窗口生效 | `orca plugin open` 不接收窗口选择器，文档称“Never brings the window forward”；多窗口下可能作用于焦点/主窗口，需 T5 实测 |

**选择：目标采用方案 B（worker 命令直达），并设 T1 实测门禁。**

理由：需求明确“单击底部入口优先展开当前工作区右侧栏并选中 Bot 办公室”，方案 A 无法选中指定面板；方案 B 在文档语义上正是打开/选择插件面板；无新增 capability，且插件已经有 trusted-worker CLI 经验与 Windows 内置 CLI 解析逻辑；代价可控（失败只显示原因与手动图标提示）。门禁：T1 必须在 Windows 配对桌面实际验证 worker 内调用 `orca plugin open` 成功、插件键可见/可解析、多窗口与无工作区失败可解释；若验证失败或宿主不允许多窗口正确直达，则**切换到方案 A**，状态栏 tooltip 与文档改为「点击切换右侧栏，展开后选择机器人图标」，C2 按兜底记录。不得在未验证前把 C2 记为直达。

实现要点：

- 插件键解析封装在 `src/orca-ui-cli.mjs`（暂名）：读取 `orca plugin list --json`，筛选 `pluginKey` 以 `.bot-office` 结尾且包含 `office` 面板的条目；按 `local.bot-office`（开发加载）与 `xunserver.bot-office`（已安装源）优先，再尝试其余候选；每个候选调用 `orca plugin open <key> --panel office --json`，解析 `{ok:true,result:{...}}`。若列表不可读，最后尝试 `local.bot-office`、`xunserver.bot-office`。失败信息映射为可读原因（无桌面、无工作区、未授权/未启用、CLI 不可用、超时），不泄露内部路径。
- 沿用 `resolveOrcaCli` 的 Windows 内置 CLI 解析、`sanitizeChildEnv`、`execFile` 超时（建议 8 秒）与 JSON 解析；UI CLI 调用**不传数据环境的 `--environment`**。
- 命令处理器必须幂等、快速返回字符串结果（Orca 会把字符串结果原样显示）；worker 未运行/重启中时宿主是否自动拉起命令需 T1 实测，必要时用插件 `main` + 状态栏项常驻特性保证 worker 已在运行。
- worker 日志只记录脱敏后的错误码与阶段（例如 `open-panel failed: cli_timeout`），不打印完整 CLI 参数（避免将来 URL 片段进入日志）。

### 2.3 验证方法（T1）

- `orca plugin validate/check/inspect`：确认 `engines`、`statusBarItems`、`commands` 校验通过，引擎最低版本正确。
- 单测（`orca/testing` 或独立夹具，注入 CLI runner）：插件键候选顺序（local/xunserver/多候选/不存在）、`plugin open` 成功/非零退出/超时/坏 JSON、无桌面错误、无工作区错误、结果字符串与日志脱敏。
- Windows 实机：`orca plugin dev`/`update` 安装候选后，`orca plugin list --environment windows --json` 确认状态栏项；实际鼠标点击状态栏项（C2 三态：右栏收起、办公室已打开、其他面板已打开，重复点击）；记录直达成功或切换兜底。C1 多会话/工作区/第二窗口悬停与浅深主题由 T5 截图/录屏。

---

## 3. 独立视图：本地页面服务与 Orca 内置标签承载

### 3.1 运行位置与数据一致性

- 服务由**已启用插件的 trusted-worker 进程**提供。Windows Desktop 配对 Linux Server 的验收配置下，插件安装在 Windows 桌面侧（`orca plugin install/update … --environment windows`），因此 worker 与 HTTP 服务都在 Windows 本机；浏览器标签页访问 `http://127.0.0.1:<port>` 无需访问 Linux 端口、无需局域网暴露、无需手工转发。数据采集仍由同一 worker 的 collector 按 `.server` 自动跟随配对 Linux Server，保证面板与标签页指向同一数据宿主。
- Linux 开发服务器若只运行 headless `orca serve`，没有桌面浏览器；此时 `openView` 应返回“当前 Orca 无桌面窗口/请从配对 Windows 桌面使用”的明确错误（C10），不尝试把本地服务绑定到对外地址，也不擅自跨机转发。
- `/api/info`（需会话）返回当前数据目标标签（如 `本机` / `配对服务器 <name|id>`）、宿主平台与服务版本，供独立页标题/来源条显示；来源标签必须与面板一致，且不包含凭据、完整主机名或敏感路径。若现有 collector 未暴露解析后的环境标签，D1 只新增只读的上下文返回值，不改变快照 schemaVersion 2 字段与统计。

### 3.2 本地 HTTP 服务（建议新文件 `src/view-server.mjs`）

**绑定与生命周期**

- 首次调用 `office.openView` 时惰性启动（`net.Server` 绑定 `127.0.0.1`、端口 `0` 由系统分配；禁止 `0.0.0.0`/`::`）；记录实际端口。若监听失败（权限、回环不可用、环境异常），返回结构化错误 `local_server_unavailable` + 原因 + 可重试说明；不尝试对外绑定。
- 若测试或排障用固定端口环境变量（如 `ORCA_BOT_OFFICE_VIEW_PORT`），遇到 `EADDRINUSE` 时回退到端口 `0`，绝不结束占用进程、绝不向占用者发送业务/凭据，也不把已有占用者地址当成自己的服务；回退仍失败则报告“端口被占用/本机页面服务不可用”及重试步骤。
- 插件停用、更新、worker 退出或 Orca 退出时，进程生命周期结束（监听关闭、内存会话/一次性码丢失）；显式处理 `SIGTERM`/`SIGINT`/`beforeExit` 调用 `server.close()` 并使会话失效。Windows 上 worker 被宿主终止时端口随进程释放，无需用户手工释放端口。
- 同一 worker 内服务单例；重复 `openView` 复用同端口与同数据源，生成新的一次性 bootstrap code 给新标签或复用已有标签。

**路由与静态资源**

| 方法与路径 | 认证 | 行为 |
| --- | --- | --- |
| `GET /bot-office/`（或 `/bot-office/index.html`） | 无（只返回外壳 HTML，不含任何组织数据） | 读取 `src/panel.html` 返回；加安全响应头。URL 可带 `#code=…` 片段，片段不会发送到服务器。 |
| `GET /bot-office/panel.css`、`panel.js`、`standalone-bridge.js`、`scene-*.js`、`assets/*` | 无（静态白名单） | 仅按固定白名单映射到 `src/`、`assets/` 中的现有文件；拒绝 `..`、URL 编码绕过、目录、`.map`/未知路径；`Content-Type` 明确；`Cache-Control: no-store`（便于更新后无需旧缓存）。字体与绘图全本地，无外链。 |
| `POST /api/session` | 一次性 code（JSON body `{code}`） | 校验 code 存在、未使用、未过期、常量时间比较；标记已用；创建随机会话 ID，`Set-Cookie: bot_office_session=<id>; HttpOnly; SameSite=Strict; Path=/bot-office`；返回 `204`/`{ok:true}`。要求 `Origin` 为 `http://127.0.0.1:<port>` 或 `Sec-Fetch-Site: same-origin`；不返回任何 token/snapshot。失败统一 401 `{ok:false,code:"unauthorized"}`，不区分原因。 |
| `POST /api/snapshot` | 会话 Cookie | 读取 JSON `{mode:"auto"|"sample"}`（其他值按 `auto`）；调用与 `office.snapshot` 相同的 `createOfficeSnapshotHandler`（单飞、无缓存丢弃旧结果语义仍由客户端代次控制）；`Cache-Control: no-store`；返回 schemaVersion 2 快照。无 Cookie/无效 Cookie → 401。 |
| `GET /api/info` | 会话 Cookie | 返回 `{target:{kind,label}, windowLabel?, version}`，供独立页标明来源。 |
| 其他 `/api/*`、非允许方法 | — | 404/405；不泄露内部路径与堆栈。 |

**认证、凭据与防泄露**

- 启动/生成：`crypto.randomBytes(32).toString('base64url')` 生成一次性 bootstrap code（TTL 60 秒、单次使用、启动/打开标签时清理过期项）与 256-bit 会话 ID。仅存内存；不写磁盘、不写入 Orca storage/settings、不放入环境变量。
- 传递：`openView` 构造的标签 URL 为 `http://127.0.0.1:<port>/bot-office/#code=<bootstrap>`（fragment 不进入 HTTP 请求行/访问日志/Referer）。页面 `standalone-bridge.js` 读取 `location.hash`，`POST /api/session` 换取 Cookie 后立即 `history.replaceState(null, '', location.pathname + location.search)` 去片段；之后地址栏/截图只显示无凭据的 `/bot-office/`。首次打开瞬间的地址栏可能短暂含片段，验收截图应在页面完成加载后拍摄，且日志/命令回显不记录 URL。
- 轮换与失效：worker 重启、插件停用/更新或 Orca 重启后内存会话全部失效；旧页面拿到 401/网络错误，保留旧画面并标注过期与上次成功时间（沿用面板逻辑），同时显示明确提示“与办公室本地页面的连接已失效，请从右侧栏面板重新点击「独立打开」”，不提供自动静默续期。面板重新打开会生成新 code、新端口（如 worker 重启换了端口）与新 Cookie；旧 code 永不再用。
- 仅本机可达：绑定 `127.0.0.1`；校验 `Host` 仅允许 `127.0.0.1:<实际端口>`（若地址也支持 `localhost`，需显式白名单并固定使用一种），否则 403/421，防 DNS rebinding；不返回 CORS 头，不允许跨源读取；校验 `Origin`/`Sec-Fetch-Site` 防跨站表单/脚本；`SameSite=Strict` + `HttpOnly` 防脚本读取与跨站携带；`Referrer-Policy: no-referrer`；`Cross-Origin-Resource-Policy: same-origin`。
- 安全响应头：`Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`；`X-Content-Type-Options: nosniff`；`X-Frame-Options: DENY`；`Cache-Control: no-store`（API 与 HTML）；禁止内联脚本/样式（现有页面无内联脚本，若新增注意 CSP）。所有页面与资源本地提供，不向第三方发送任何请求或组织数据。
- 日志脱敏：服务日志只记录无参数的阶段事件（`server.listen`, `session.issued`, `snapshot.ok/error`, 错误码），不记录 URL、fragment、cookie、code、header、CLI 原始参数或快照内容；`openView` 失败消息与面板提示不回显 URL/code；CLI stderr 在写入日志或返回前剥离 `#...` 与 `code=`/`token=` 模式；验收命令输出与截图不得含动态 code（可用命令后在页面加载完成再截图；若有命令行回显，证据中遮蔽或使用不含 `--url` 的截图）。
- 不向占用端口进程发送数据：只有本服务成功 `listen` 后才会签发 code 与打开标签；`listen` 失败立即中止，不向该端口发起任何请求；不结束占用进程。

### 3.3 HTML 页面复用现有面板与场景

不复制渲染逻辑；沿用 `src/panel.html`、`src/panel.js`、`src/panel.css` 与全部 `scene*.js`：

- 新增 `src/standalone-bridge.js`（由 `panel.html` 在 `panel.js` 之前加载）：仅当 `window.orca?.plugin?.request` 不存在（即普通浏览器上下文）时激活：
  1. 读取 `location.hash` 中 `code`，`POST /api/session`；成功后 `history.replaceState` 去除片段；失败则在面板原有错误展示中显示“授权链接无效或已过期，请从面板重新点击「独立打开」”。
  2. 安装最小 `window.orca` 适配：`env.theme` 与 `on('theme', cb)` 由 `matchMedia('(prefers-color-scheme: light)')` 驱动（并在手动切换时触发回调）；`plugin.request(name, input, options)` 对 `office.snapshot` 返回 `fetch('/api/snapshot', {method:'POST', credentials:'same-origin', headers:{'Content-Type':'application/json'}, body: JSON.stringify({mode}), signal})` 解析的 JSON；对 `office.openView` 拒绝并提示“已在独立页中”。网络错误/401 转为带 `code` 的 Error，使 `panel.js` 原有的 `handleFailure`、过时/错误提示与重试机制照常生效（C7/C8）。
  3. 将 `document.body.dataset.shell = 'standalone'`，调用 `/api/info` 填充来源标签（如“独立视图 · 数据来源：配对服务器 …”）；隐藏仅属于 Orca 面板的「独立打开」按钮（或改为说明文字），并启用独立页主题手选控件（浅/深/跟随系统；默认跟随系统，localStorage 记住手选；Canvas 场景保持深色）。
  4. 监听 `visibilitychange`：标签页从休眠/隐藏恢复可见时立即触发一次刷新（复用面板现有刷新逻辑），成功前显示“正在更新/可能过期”状态，避免把休眠期旧画面当作刚更新（C8/C12）。
- `src/panel.js` 最小改动：
  - 顶部控件区新增「独立打开」按钮（始终显示；窄屏换行；加载中/报错时也可点击；不替换来源、刷新、自动刷新、示例控件；C3）。点击时通过 `orca.plugin.request('office.openView', { workspaceId, workspaceLabel }, { timeoutMs })` 请求 worker；按钮显示进行中状态；失败在非阻塞提示/提示条显示原因与重试步骤，不影响面板继续轮询与渲染；成功后不改变面板状态。
  - 若声明 `workspace:read`，通过 `orca.host.call('workspace.readContext')` 获取聚焦工作区的 `workspaceId`（失效或未授权时传 undefined，由 worker 尝试当前桌面聚焦工作区/返回 no_workspace 错误）。不要在面板 DOM 或日志显示 token/URL。
  - `openStandaloneView` 封装为可注入测试的函数；保持 `BotOfficePanel` 暴露的测试入口与现有行为不变。加载中/错误时按钮可用，不因 openView 失败阻断面板。
  - 可选：两处都提供主题/尺寸/动画；Orca 面板保持跟随 Orca 主题；独立页按上文主题策略。面板与独立页均提供刷新、自动刷新开关、手动示例、更新时间、来源徽标、过期/错误提示——这些全部来自共享 `panel.js`。
- 需要避免的分叉：禁止另写 `view.html` 复制控件/轮询/来源判断，或另写一套快照处理；独立页任何新行为（如可见性刷新、独立主题）都在共享面板代码或适配层内实现，并用同一组面板测试覆盖两种 shell。
- 预览脚本：扩展 `scripts/preview-shot.mjs` 支持 `--shell standalone`（用本地静态+API mock 或直接 `file://` 注入与独立适配相同的 mock）仅作开发自检；明确不能替代实机 C4–C13 证据。

### 3.4 通过 Orca CLI 打开、复用与降级

`office.openView`（worker，由面板调用）流程：

1. 校验参数与能力：取面板传来的 `workspaceId`；若没有，尝试 CLI `orca tab create/list` 的 `--worktree active` 或直接不带 `--worktree`（T1 实测宿主解析规则；若不可靠则要求 `workspace:read` 并在面板先读上下文）。若当前无工作区，返回 `no_workspace` 与“请先打开一个工作区后再试”。
2. 确保本地服务已启动；生成一次性 code 与新标签 URL（不在返回值/日志中回传给面板 URL）。
3. 复用检测：执行 `orca tab list --worktree <selector> --json`，在当前工作区标签中查找 `url` 以 `http://127.0.0.1:` 开头且路径以 `/bot-office/` 开头的标签（或由当前服务记录已知页面 id）；找到时：
   - 若其 origin 等于当前服务端口：调用 `orca tab switch --page <browserPageId> --worktree <selector> --json`（是否需要 `--focus` 按帮助与实测，目标是在当前工作区激活该标签；不跨工作区切换）。
   - 若其仍在旧端口（worker 重启后）：先 `orca tab create` 之外用 `orca goto --page <browserPageId> --url <newUrl> --worktree <selector> --json` 导航到新授权 URL，再 `tab switch`；若 `goto` 失败（标签已关闭/宿主拒绝），再创建新标签（单次点击至多新开一页）。
4. 未找到时创建：`orca tab create --url <newUrl> --worktree <selector> --focus --json`（帮助：“The tab opens behind the visible one; --focus shows it in its worktree without switching worktrees”；`--focus` 失败如宿主不支持 focus 错误，可按 Open Artifacts 的做法重试不带 `--focus`，但若仍失败返回错误）。解析返回的 `browserPageId`；面板只收到 `{ok:true,reused:boolean}`。
5. 失败降级：任何 CLI 错误（找不到 CLI、桌面不可用、`no_workspace`、插件未批准、超时、命令不支持、权限拒绝）映射为结构化 `{ok:false, code, message, retryable}`；面板提示原因与“确认 Orca 桌面已打开并登录、当前有工作区、插件已授权，然后重试”。**不自动打开系统浏览器**（C10），不隐藏失败，不把面板带入错误态。重复点击在标签已存在时走复用；关闭标签后不自动弹回（worker 不监视标签，无自动重开逻辑）。
6. 多窗口与多标签：每个标签独立 Cookie/会话，关闭一个不影响其他标签或面板（C9）。优先复用范围需以宿主 `tab list` 的工作区可见范围为准；若另一 Orca 窗口共享/不共享 worker 与标签列表未明，需 T5 实测并在文档记录。当前宿主模型下标签按工作区存放，因此“从另一窗口/工作区打开”很可能在目标工作区新建一页，这与 C4/C9 的跨区复用期望一起等待主人裁决。

### 3.5 关键可行性风险：内置标签跨工作区常驻（C4）

**核实时间 2026-12-16；环境：Linux CLI/server `orca 1.4.301`，配对 Windows Orca Desktop（`orca status --environment windows` 报 `1.4.308`）。**

已取得的证据：

1. **CLI 帮助**（`orca tab create --help` / `orca tab list --help`）：
   - `Create a new browser tab in the current worktree`；`--worktree <selector>` 指定工作区；说明原文：“The tab opens behind the visible one; `--focus` shows it in its worktree without switching worktrees. On a Linux server, WSL or SSH host, the tab opens on the Orca desktop that shows that host's tabs, and the command fails when none can.”
   - `tab list` 默认列出当前工作区；`--worktree all` 才跨工作区列出，每条带 `worktreeId`。这直接表明标签归属于工作区，且 `--focus` 只在所属工作区内显示，不切换工作区。
2. **宿主数据模型**（`orcad-server.js` 1.4.301 可读片段，仅供内部核实）：
   - 工作区会话持久化字段为 `browserTabsByWorktree`（按 worktree 键控）、`activeBrowserTabIdByWorktree`、`clientHostedBrowserPagesByWorktree`，与 `tabsByWorktree`/`unifiedTabs`/`openFilesByWorktree` 同属按工作区布局；运行期 `browserTabSwitch`/`browserTabShow` 校验 `resolveBrowserWorkspace(worktree)` 与页面 `workspaceId`，不匹配返回 `browser_tab_not_found`（“was not found in this worktree”）。
   - 桌面浏览器引擎按工作区列出/新建标签，切换工作区即切换该工作区的标签栏，因此原工作区标签不会出现在其他工作区视图中。
   - 现有 `orca tab list --worktree all` 中出现少量 `worktreeId: null` 或 `global-floating-terminal` 的标签；实测 `--worktree <具体工作区>` 的列表不包含它们，它们属于 Home/浮动终端等非项目标签栏，且 `orca tab create` 没有创建“全局/Home 标签”的参数；不能作为跨工作区常驻载体。
3. **Windows 配对环境的可清理实测**（未打开敏感页面、未改用户数据；创建后立即关闭并核对恢复）：
   - 初始 `orca tab list --worktree all --environment windows --json`：3 个标签（1 个 `worktreeId: global-floating-terminal`，2 个 `worktreeId: null`）。
   - 使用 Windows 现有工作区 `id:526483a7-…::C:\Users\<user>\AppData\Local\Programs\orca` 执行：
     `orca tab create --url 'data:text/html,<title>office-t0</title><p>t0</p>' --worktree '<上述选择器>' --environment windows --json`
     返回成功，`browserPageId: 98dae14e-…`。
   - `orca tab list --worktree '<上述选择器>' --environment windows --json` **只**返回该新标签，且 `worktreeId` 等于该工作区、`active:true`；前述三个全局/浮动标签均不在该工作区标签列表中，证明列表和可见标签栏按工作区隔离。
   - `orca tab close --page 98dae14e-… --environment windows --json` 返回 `{closed:true}`；再次 `tab list --all` 恢复为原 3 个标签。临时目录 `/tmp/manifest-test` 仅用于清单校验，非用户数据。
4. **未能独立完成的验证**：Windows 配对客户端 `orca computer list-windows --environment windows` 返回 `forbidden`（配对时未授予 `desktop-control`），当前 worker 无法直接给 Windows GUI 截图/点击来录制“切工作区后标签隐藏/关闭原会话后标签存在”；切换工作区还会改变用户当前桌面视图且 Windows 仅有 1 个工作区，为避免修改用户工作区数据未创建第二个工作区。按现有 CLI 帮助 + 服务端模型 + 工作区级标签列表实测，已足以判定**跨工作区常驻不可行**。

**结论与必须上报主人的决策项：**

- 按 Orca 1.4.301（及实测桌面 1.4.308）宿主边界，**Orca 内置浏览器标签页随所属工作区显示/隐藏**。切换工作区后原标签被隐藏（仍在原工作区列表中，未必销毁；关闭原终端/聊天会话通常也不会删除工作区标签栏里的浏览器标签，但后者未 GUI 实测），不满足 C4 “切换工作区后同一标签页仍可见并更新，无需返回原工作区”。同时 C5“完成 C4 切换和关闭后仅保留原内置标签观察”与 C9“另一窗口/跨区复用”也受同一宿主限制影响。
- 依需求规定：**记录复现步骤与证据，报告主人重新决策；不得擅自改为系统浏览器，不得将独立展示/C4 判为通过。** 本规划不改变该门禁；T2 可先完成与载体无关的本地服务、认证、共享页、入口按钮与失败降级，内置标签创建/复用按本文接口实现并单列验证，但 C4/C5/C9/C13 在主人重新决策前保持“阻塞/未通过”。
- 供主人决策的备选（均需明确批准，不在本轮擅自实施）：
  1. **等待/要求 Orca 宿主提供跨工作区常驻浏览器标签或全局/左侧面板 API**，本期独立视图暂缓；保留右侧栏与底部入口。风险：宿主排期不可控。
  2. **批准改用系统浏览器窗口承载**（明确修改需求中“首选 Orca 内置标签且不得自动改用系统浏览器”的口径）：本地 `127.0.0.1` 页面 + 一次性 code 认证仍适用，跨工作区可见性由系统浏览器窗口保证，但失去 Orca 内置浏览器集成，C13 证据类型需改写。注意当前 trusted-worker 若要拉起系统浏览器需自行启动进程或经面板手势调用 `shell.openExternal`；仍不得无手势自动弹系统浏览器。
  3. **调整 C4/C5/C9/C13 为“标签保留在所属工作区，切回即更新；另允许每个工作区各开一页”**：可实现性最高，但违背已确认的“跨工作区常驻可见”核心诉求，需主人明确接受并重写验收通过条件。
  4. 维持现状仅右侧栏面板，独立视图延期。

**T0 剩余实测步骤（供主人或获准 GUI 的验证者在 Windows 配对桌面执行；测量后清理）：**

1. 记录候选提交、`orca --version`（Linux 1.4.301）、Windows Orca 版本、`orca tab list --worktree all --environment windows --json` 基线。
2. 从已安装面板点击「独立打开」，确认标签出现在当前工作区标签栏（或观察方案 A/B 兜底与失败原因）。
3. 依次切换会话、切换工作区（可先创建一个临时/空工作区用于验证，结束后 `orca worktree rm` 清理；不打开用户敏感页面），观察同一标签是否仍可见；记录被隐藏时的画面、原工作区标签仍存在及其 URL/更新时间。
4. 关闭原聊天/终端会话，切回原工作区确认标签是否仍在并更新；重启 Orca 观察标签与页面过期提示；停用/启用插件观察旧页失效。
5. 关闭测试标签、删除临时工作区、核对 `tab list` 与工作区列表恢复；归档脱敏截图/录屏（隐藏任何凭据/片段，不拍敏感标签内容）。

---

## 4. 验收映射表（C1–C13）

说明：角色为复用/指定的开发 worker（D1 数据与宿主后端、D2 前端与独立页、D3 专职修复）与协调者/主人。并行边界：T1（D1）与 T2-前端（D2）在契约冻结后可并行；T2-后端（D1）在 T1 后串行（同一 worker 文件）；T3 在 T1/T2 合并后串行；T4 缺陷时串行修复并回归；T5 在 T3 与已知缺陷关闭后串行。**C4 阻塞门禁适用于依赖它的 C4/C5/C9/C13。**

| 编号 | 任务与负责角色 | 测试方法/证据 | 依赖与状态 |
| --- | --- | --- | --- |
| C1 | T1（D1）清单/状态栏 + T5（协调者/主人）桌面验证 | `validate/inspect` 确认每窗全局状态栏项；Windows 实际窗口悬停提示、切换两个会话/两个工作区、开第二个 Orca 窗口、浅深主题截图/录屏；核对提示文案与实际点击一致 | 依赖 T1 安装；状态栏本身可行；不依赖标签载体。 |
| C2 | T1（D1 worker 命令/CLI 适配；若降级则 D2 仅文案） + T5 桌面实测 | Windows 桌面实际单击底部入口（不能用命令打开面板代替）：右栏收起、办公室已打开、其他面板已打开、重复点击；若直达成功记录直达；若降级 `sidebar.right.toggle` 则记录“切换右栏再手选机器人图标”、保留手选步骤。核对 tooltip | 依赖 T1 与 `orca plugin open`/worker 命令实测门禁；与 C4 独立。 |
| C3 | T2（D2 面板按钮/样式/测试）+ T3（协调者回归）+ T5 | 原 A1–A6、B1–B7 全套回归（数据与场景测试、预览、Windows 四图）；新增面板测试：加载/窄屏/报错时「独立打开」可见、不挤掉来源/刷新/自动刷新/示例控件；模拟 `openView` 失败不影响面板轮询与可用性 | 依赖 T2 面板改动；不依赖 C4 载体结论。 |
| C4 | T0（已核实+待主人决策）+ T2（D1 本地服务/tab CLI、D2 按钮） + T5 | Windows 配对桌面：面板点击独立打开→放大查看→收右栏→切会话→切工作区→关闭原会话；每步观察同一标签可见且更新。**现有证据：切工作区后标签随工作区隐藏，不满足**；记录复现证据并上报主人重新决策；不得判通过 | **阻塞**：依赖主人重新决策载体；未决前 C4 不通过。 |
| C5 | T1（共享 snapshot 单飞/数据目标） + T2（D1 API、D2 轮询/可见性刷新） + T3/T5 | Linux 端记录真实经理/worker 变化时间；右栏与标签页均 30 秒内更新（注入时钟测试 + 真机时序）；核对房间/归属/人数/清单一致；完成 C4 操作序列后保留标签观察；切回项目不改变目标环境 | 30 秒更新与数据一致可测；**“完成 C4 切换后仅保留原标签”依赖 C4，阻塞**。 |
| C6 | T2（D2 主题/尺寸/共享场景/独立页控件） + T3/T5 | 预览与面板测试；Windows 内置标签页浅/深各留 1400 宽全景与 900×720 实图（允许滚动到末间、无横向截字）；连续两帧或录屏证明多人动作；独立页主题跟随系统与手选；面板仍跟随 Orca 主题 | 依赖 T2；独立页可在 C4 载体未决前通过本机/临时页测试部分验证，正式实机图依赖载体可用。 |
| C7 | T1（数据契约/错误分类已有） + T2（D1 API 透传同一错误、D2 standalone 适配） + T3/T5 | 复用/扩展 office-data 与 panel 测试：仅拒 worker 清单、配对断开/拒插件读取、恢复；两处核对部分未知、过期+上次成功时间不前移、不切示例/不换宿主；Windows 真机受控故障与恢复 | 依赖 T2 共享 handler；可测。 |
| C8 | T2（D2 共享状态机/示例/可见性刷新、D1 API 模式） + T3/T5 | 伪造时钟/延迟响应测试；面板与独立页分别手动示例→恢复实时，不混入另一实时视图；暂停/恢复自动刷新；标签页隐藏/系统休眠恢复后确认刷新与旧值提示；迟到数据不覆盖新结果 | 依赖 T2；可测。 |
| C9 | T2（D1 openView 复用/goto/新建上限、D2 按钮状态）+ T5 | Windows 实测重复点击、另一 Orca 窗口打开、关闭标签后重开、关闭一个不影响其他标签/面板；核对至多新开一页、不自动弹回、重开取最新数据；记录跨窗口/跨工作区范围限制 | **受宿主按工作区标签模型影响，跨窗口/跨区复用语义待主人与 T5 明确；阻塞部分依赖 C4 决策**。 |
| C10 | T1（CLI 失败消息）+ T2（D1 服务绑定/端口/权限错误、D2 提示重试）+ T3/T5 | 注入：CLI 不存在/桌面不可用/无工作区/拒绝 tab、回环监听失败、固定端口被占；确认不结束占用进程、不向占用者发数据、不跳无关服务、不自动系统浏览器；解除限制后重试成功；Windows 真机受控场景 | 依赖 T1/T2；可测。 |
| C11 | T2（D1 认证/Host/Origin/脱敏、D2 页面不展示凭据）+ T3 安全审计 + T5 | 用 `curl`/浏览器：无 Cookie 401、无效/过期 code 401、错误 Host 403/421、跨源 POST 拒绝、局域网地址不可连接（绑定 `127.0.0.1` 核验监听地址）、停用插件后旧链接失败；检查日志/命令输出/截图/提示无 token/code/cookie；确认无外链请求（DevTools/网络/代码审查） | 依赖 T2；可测。 |
| C12 | T2（D1 worker 生命周期/新端口/会话失效、D2 过期与重开提示）+ T5 | Windows 实测：打开标签后重启 Orca、更新插件、停用再启用；观察标签失联/过期/上次成功时间、恢复提示、从面板重开取最新；核对每窗仅一个入口、无需手工释放端口；旧链接/旧 Cookie 失效 | 依赖 T2；可测（标签重开仍受 C4 载体限制影响其跨区可见性）。 |
| C13 | T3/T5（协调者/主人整理） | 同一候选版本与目标环境：底部入口路径、右栏、Orca 内置标签及其常驻/更新过程、版本/时间/脱敏结果；系统浏览器截图不能代替。官方三条命令结果（headless 缺资源须记录并在完整环境复测）、本地等价测试 | 依赖 C1–C12；**因 C4 阻塞，本项当前无法通过/不完整**。 |

原始 A1–A6、B1–B7 的既有映射继续见 [architecture.md](architecture.md)，本表 C3/C5/C7/C8 覆盖其在两处视图的回归；C6 覆盖 A5/A2 的独立页部分。

---

## 5. 任务清单与分工（开发 worker ≤3）

角色复用：**D1** 数据/宿主后端；**D2** 前端/独立页；**D3** 专职修复；协调者负责 T0 结论/契约冻结、T3、合并；主人负责授权、C4 载体决策与 T5 实机验收。

| 任务 | 负责 | 修改文件范围（后续实现） | 接口/交付 | 依赖 | 验收方法 |
| --- | --- | --- | --- | --- | --- |
| **T0 可行性核实与契约** | 协调者（本文）+ D1 数据只读核对；主人 GUI 余项 | 仅 `docs/architecture-display.md`、`docs/architecture.md`、`docs/requirements-display.md` 引用；不改 src | 本文；冻结 `office.openView` 契约、HTTP 路由/认证/响应头、`/api/info`、standalone 壳约定、状态栏方案与门禁；输出 C4 证据与主人决策项 | 已完成主要核实；剩余 GUI 工作区切换录像待主人/授权环境 | 可复现命令、版本、脱敏输出、清单校验记录；Windows 临时标签已关闭核对 |
| **T1 状态栏入口与直达/兜底** | D1（后端/清单/CLI 适配/测试）；文案与面板入口协作 D2 | `orca-plugin.json`；`src/worker.mjs`；新增 `src/orca-ui-cli.mjs`（CLI `plugin open`/后续 tab 命令封装）与对应测试（如 `src/worker.test.ts` 或 `src/orca-ui-cli.test.ts`）；不改采集/场景 | `engines` 提升到 ≥1.4.248；`commands: openOffice`（无 action worker 命令，注册 `orca.commands.register`）；`statusBarItems.office`（icon bot/text 办公室/工具提示）；`orca plugin open` 插件键候选发现与失败映射；若门禁失败降级为 `action: sidebar.right.toggle` 并同步文案 | 无前置；与 T2-前端可并行（契约已冻结） | `orca plugin validate/check/inspect`；注入 CLI 单测；Windows 实机 C2 单击三态、C1 悬停；确认直达或记录兜底 |
| **T2 本地页面服务与内置标签承载** | D1（后端 `view-server`/`openView`/生命周期/安全/测试）；D2（面板按钮、standalone-bridge、主题/来源/可见性刷新、预览、面板测试）；并行前先由 T0 冻结接口 | D1：`src/worker.mjs`、新增 `src/view-server.mjs`、`src/standalone-context.mjs`（可选）、`src/collector.mjs`（仅暴露解析目标标签，不改快照统计）、`src/orca-ui-cli.mjs`（tab list/switch/goto/create）、新增服务/安全测试文件；D2：`src/panel.html`、`src/panel.css`、`src/panel.js`、新增 `src/standalone-bridge.js`、`scripts/preview-shot.mjs`、`src/panel.test.ts`（或新增 standalone 测试） | 接口：`office.snapshot` 不变；`office.openView` 入参 `{workspaceId?, workspaceLabel?}`，返回 `{ok, code?, message?, reused?}`（不含 URL/token）；HTTP `/bot-office/` 静态、`POST /api/session`、`POST /api/snapshot`、`GET /api/info`；CSP/认证/Host/Origin/no-store/日志脱敏；标签复用/失败降级；独立页复用 panel.js 与 scene；「独立打开」按钮始终可见、失败不影响面板；主题跟随系统+手选；来源标签；visible 恢复刷新 | D1 后端依赖 T1（同属 worker/manifest 相邻文件，串行合入）；D2 可在契约冻结后与 T1 并行，联调在 T2 后端合入后；C4 载体结论阻塞正式验收 | 单测：服务鉴权/路由/头/一次性 code/过期/401/端口失败/日志脱敏/openView 复用与失败映射/独立 shell 适配/按钮可见/主题/visible 刷新；`orca plugin validate/check/test`（资源缺失时本地等价）；Windows 实机 C4–C12（受 T5 与主人决策约束） |
| **T3 集成、安全、回归与预览** | 协调者（D1/D2 支持） | 集成分支、`README.md`（架构/运行/安全/验证记录更新）、`shots/` 仅归档证据；必要时局部测试补丁 | 合并 T1/T2，冻结候选提交；执行安全审计（监听、认证、日志/截图脱敏、CSP、无外链）、全量回归（A1–A6/B1–B7 + 面板/独立页模拟）、预览四尺寸/双主题、本地服务集成测试；记录失败与阻塞 | T1、T2 合入；C4 决策若未到，记录阻塞但不擅改通过口径 | 全部本地测试 0 失败；官方 `orca plugin validate/check` 成功；`test` 按环境条件记录；预览与集成脚本结果；安全测试报告 |
| **T4 专职修复** | D3 | 仅修复所涉模块及测试；不扩大范围 | 先留失败用例，按数据误报→认证/安全→加载刷新→视觉顺序修复；每批合回 T3 重跑 | T3/T5 发现缺陷时；无缺陷记录无需修复 | 缺陷复测通过、回归零失败、保留用例 |
| **T5 Windows 实机验收（T3 验收阶段）** | 主人（授权/桌面证据）+ 协调者（归档/核对） | 证据 `shots/`（新图命名如 `shots/c42-*` 不覆盖历史原图）、文档验收记录；不改业务代码 | 同一候选 SHA、Linux CLI 1.4.301 与 Windows Desktop 版本、目标环境、时间；官方三命令；面板四图、底部入口截图/录屏、内置标签页浅深 1400 全景与 900×720、完整切换/关闭/恢复录屏、安全/失效证据；逐项标记通过/失败/阻塞/未覆盖 | T3 完成且已知缺陷关闭；C4 需主人先决策并接受重写后的口径（若变更） | 逐条 C1–C13 + A/B 回归 + 脱敏核对；系统浏览器截图不得替代；C4 当前载体下不通过 |

**需新增的 capabilities / 权限与重新授权点：**

- **不新增权限即可完成**：状态栏项、声明式命令或 worker 命令注册、worker 常驻、本地 HTTP 服务、`orca plugin open`/`orca tab *` CLI 调用（沿用 trusted-worker 的进程能力与现有 CLI 解析，不需要 `storage:own`/`settings:own`/`secrets:own`/`workspace:write`）。
- **可能新增 `workspace:read`（只读）**：若 T1/联调确认 worker 无法可靠解析当前聚焦工作区，需在面板调用 `workspace.readContext`（及可选 `workspace.changed` 事件）以传递 `workspaceId` 并在独立页显示来源标签。该项属于新 capability，会改变审批范围；主人会在 `orca plugin update`/`dev load` 收到 `approval_required` 与指纹命令，须明确批准后生效，不得绕过。若宿主 `tab create` 无选择器即可作用于当前聚焦工作区且来源标签可由 collector 提供，可避免申请该 capability，优先选择不新增权限的实现。
- **重新授权点（无论是否新增 capability）**：修改清单贡献（`statusBarItems`/`commands`）与 worker 代码会改变插件内容哈希/贡献声明；`orca plugin validate` 显示 `needsApproval:true`，安装/更新时可能需要 `orca plugin update … --approve <fingerprint>`（Windows 配对环境）或 `orca plugin dev reload/load --approve`；Orca 提示 `approval_required` 时由主人审阅新范围（新状态栏项、新命令、是否 `workspace:read`）并执行宿主给出的指纹命令。重新授权完成前不展示新的受限数据。
- 不申请也不使用：`workspace:write`（不自动 `commands.run` 兜底）、`shell.openExternal`（不打开系统浏览器）、`notifications:show`、`automation:*`、`terminal:*`、`agent:*`。

---

## 6. 安全与异常设计要点

1. **访问边界**：仅 `127.0.0.1` 随机端口；`Host` 白名单防 DNS rebinding；无 CORS；`Origin`/`Sec-Fetch-Site` 校验；`SameSite=Strict` + `HttpOnly` Cookie；静态资源白名单、拒绝路径穿越；错误请求不泄露内部路径/堆栈。
2. **凭据不泄露**：一次性 code ≥256-bit、60 秒 TTL、单次使用；fragment 传递 + POST 换 Cookie + `history.replaceState` 清址；仅内存存储；日志、提示、面板返回值、验收截图与命令输出均不出现 code/token/cookie；CLI 错误消息先剥离片段/查询再记录或展示。
3. **轮换与失联**：worker 每次启动/重开生成新端口（随机）与新凭据；重启/停用/更新/Orca 退出后旧 Cookie 与旧链接失效（C11/C12）；旧页面显示失联/过期及上次成功时间，并明确引导从面板重开；重新授权前不返回受限数据；不自动使用缓存/旧数据冒充实时。
4. **端口与监听异常**：固定端口冲突时回退随机端口或报错重试，绝不结束占用者、不向占用者发数据、不跳转到无关服务；监听失败不清空面板、不影响右侧栏。
5. **打开标签异常**：CLI 缺失/超时、无桌面、无工作区、插件未批准、宿主拒绝、`--focus` 不支持等均转为用户可读原因与重试步骤；面板按钮始终可用；不自动改用系统浏览器；不把失败判为已打开。
6. **数据与宿主隔离**：数据查询跟随配对数据环境；UI 命令只发本机桌面；快照由单一 handler 产生，面板/标签同一宿主一致、不同宿主不混用；示例只手动、不因失败自动切入；迟到响应按请求代次丢弃；复用现有 30 秒更新设计。
7. **休眠/可见性**：独立页隐藏/休眠恢复可见时立即刷新并在成功前标明正在更新/可能过期；自动刷新关闭或示例模式下不静默拉取实时；暂停期间旧时间戳不前移；切到示例再退出后整份替换。
8. **脱敏证据**：所有日志仅结构化无参数事件；验收截图/DOM 读取不拍地址栏初始片段，不在证据中写入真实 token、cookie、查询串；发现的临时测试标签/端口/工作区必须清理并核对恢复。

---

## 7. 已知阻塞与待决问题

| 项目 | 状态 | 说明/所需决定 |
| --- | --- | --- |
| **C4 内置标签跨工作区常驻** | **阻塞，需主人重新决策** | 证据表明 Orca 1.4.301/1.4.308 标签按工作区隔离，切工作区隐藏；不得擅自改系统浏览器或判通过。需主人在第 3.5 节四个选项中决定（等待宿主 API、批准系统浏览器、改写 C4 口径、暂缓独立视图）。 |
| C9 多窗口复用范围 | 待 T5 | `orca plugin open`/`tab list`/CLI 对多 Orca 窗口的作用范围与 worker 是否共享未实测；按工作区模型，跨区/跨窗口“至多新开一页”可能不可达，需与 C4 决策一并明确。 |
| 状态栏直达（方案 B）在 Windows worker 内可行性 | T1 门禁 | 需验证 worker 子进程调用本机打包 CLI `orca plugin open`、插件键候选解析、多窗口/无工作区失败与提示；失败则降级方案 A 并在 C2 记录兜底。 |
| 新增 `workspace:read` 与重新授权 | 待确认/实现 | 用于取当前工作区与来源标签；若需要新增 capability，须主人批准新指纹；更新安装插件时同样可能触发 `approval_required`。 |
| Windows 桌面版本差异 | 需记录 | 本机 Linux CLI/server `1.4.301`，Windows Desktop 实测 `1.4.308`；T5 需在同一候选记录两端版本和目标环境，避免“按 1.4.301 验收”表述与实机不符。 |
| 官方 `orca plugin test` 资源 | 环境阻塞（既有） | Linux headless 缺 `/home/xun/.local/opt/resources/plugins/declarative/orca-test-register.mjs`；本地等价 `.orca/tools/.../cli/index.js plugin test` 可运行，最终 T5 仍需在资源完整环境执行官方命令。 |
| 本 worker 无 Windows GUI 控制权 | 验证受限 | `orca computer … --environment windows` 返回 `forbidden`（未授予 `desktop-control`），本轮无法截图/点击/切换工作区做视觉录像；T0 的全量 GUI 步骤由主人或获准环境执行。临时标签实测已清理。 |
| 独立页触发标签打开时的初始 URL 片段可见性 | 设计约束 | 首次加载瞬间标签 URL 含 `#code=…`；需在文档/验收说明避免在完成交换前截地址栏，日志/错误不含 URL；若宿主把创建 URL 写入自身日志不可控，可缩短 TTL 并单次使用降低风险（不改变“仅本机”边界）。 |
| Orca 重启后标签恢复 | 不要求 | 需求不要求重启自动还原标签；若宿主恢复旧标签，新 worker 换端口/会话后旧页只显示失联与重开引导，需 T5 记录实际表现。 |
| 独立视图主题跟随 Orca | 不支持（按需求允许） | 普通浏览器页无 Orca frame API，只能跟随系统 `prefers-color-scheme` + 手选；面板外壳继续跟随 Orca 主题，Canvas 均保持深色。 |
