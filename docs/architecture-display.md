# 事项 42 · 状态栏入口与右侧栏架构与任务规划

对应已确认需求 [requirements-display.md](requirements-display.md)、原需求 [requirements.md](requirements.md)、既有架构 [architecture.md](architecture.md)。基线 `a399e82`（`main`），承接 `1ab300b` 的可行性核实。**本期范围已按主人决定收窄：只交付全局底部状态栏入口 + 现有右侧栏面板；独立常驻大画面（原独立视图及 C4–C12）延期，不列入本期开发或验收。** 本文只改规划文档，不改业务代码。所有视图只读，统计口径与直接归属契约沿用既有文档。

**本期结论摘要：**

- 本期可行：`trusted-worker` 清单可声明 `contributes.statusBarItems`（上限 8 项）与 `contributes.commands`，`engines.orca` 最低 `>=1.4.248`；状态栏项按 Orca 窗口全局显示。底部入口优先用 worker 命令执行本机 CLI `orca plugin open <plugin-key> --panel office` 尝试直达右侧栏面板；若 T1 在 Windows 实机无法证实可靠直达，则切换为声明式 `action: "sidebar.right.toggle"` 的明确兜底（tooltip 指导手选机器人图标），验收不记直达。
- 面板业务代码预计无需改动：现有 `src/panel.html/css/js`、场景、采集、快照契约全部保留；四张实图回归按原命令重拍新候选版本。
- 无新增 `capabilities`（仍为 `[]`）；但新增 `statusBarItems`、`commands` 贡献及 worker 代码/清单变化会改变插件内容与审批范围，Windows 更新/安装时可能返回 `approval_required`，需主人按宿主指纹命令重新批准；以 T1/T3 实机记录为准，不绕过授权。
- 内置浏览器标签和本地页面服务的设计与“按工作区隔离、跨工作区无法常驻”的证据保留在文末[延期设计/后续参考](#7-延期设计后续参考不列入本期任务)，不作为本期任务或验收。

---

## 1. 本期范围与延期边界

### 1.1 本期交付

1. **全局底部状态栏入口**：插件启用且桌面状态栏可见时，每个 Orca 窗口底部显示机器人图标 + 短文字「办公室」；空间受限时宿主可只留图标。悬停提示含「像素 Bot 办公室」、实际点击效果与下一步，与面板内实时数据徽标区分。切换会话、工作区后仍可找到同一入口，无需逐工作区配置。
2. **右侧栏 Bot 办公室面板**：保留现有全部功能（实时/部分实时/示例/错误、浅深主题、1400/900 宽度、动画、手动示例、错误/过期、30 秒更新等）与原有从右侧栏机器人图标打开的路径。
3. **单击行为**：优先直达——展开当前工作区右侧栏并选中「Bot 办公室」，已选中时保持可见；无法直达时接受**明确兜底**：切换右侧栏显隐并提示展开后手选机器人图标，或清晰提示手动打开；每次点击必须有可见结果或明确提示，不得静默无效。验收必须实际单击并注明「直达」或「兜底」，兜底不能记为直达。
4. **本期验收**：C1、C2、C3、C13（C13 仅覆盖状态栏入口与右侧栏）+ 原 A1–A6、B1–B7 回归 + Windows 实机四图及入口证据。

### 1.2 明确不做（延期）

- 不做面板「独立打开」按钮，不做本地 HTTP 页面服务、认证/一次性 code、独立页 shell、共享适配层，不调用 `orca tab *` 打开/切换/复用内置标签页，不改系统浏览器（原 C4–C12 全部延期，不作为本期验收，也不得擅自实现或判通过）。
- 不新增 `workspace:read`、`workspace:write`、`storage:own`、`settings:own`、`secrets:own` 等权限；不增加设置页、不新增状态栏更新脚本。
- 不改动采集逻辑、快照 schemaVersion 2 契约、面板/场景渲染与统计口径；若实现中发现必须改动这些文件，先报告协调者评审，不在本任务内擅改。
- 不要求跨工作区常驻；右侧栏面板仍按工作区打开，数据范围仍指当前目标宿主（Windows 配对 Linux Server 时跟随配对数据环境），不合并多台机器。

---

## 2. 现状与本期目标架构

### 2.1 现状（基线 `a399e82` / 代码承自 `096498c`）

| 层 | 现状 |
| --- | --- |
| 清单 | `orca-plugin.json`：`trusted-worker`、`engines.orca >=1.4.246`、仅 `panels: [office]`、`main: src/worker.mjs`；无 commands/statusBarItems/capabilities。 |
| worker | `src/worker.mjs` 的 `activate(orca)` 只调用 `orca.panels.handle('office.snapshot', handler)`；按 `auto`/`sample` 单飞，异常转 `error` 快照，不回退示例。 |
| 采集 | `src/collector.mjs`：`resolveOrcaCli` 支持 Linux `orca` 与 Windows（PATH、Orca Desktop 内置 `resources/orcad-template/out/cli/index.js` + `ELECTRON_RUN_AS_NODE=1`、清洗子进程环境）；`runOrcaJson` 已导出，支持 `cli`/`timeoutMs`/`env`/`platform` 注入并走 `sanitizeChildEnv`；数据查询遇 `.server` 自动加 `--environment <server>`。 |
| 面板/场景 | `src/panel.html/css/js` + `scene-*.js`：`orca.plugin.request('office.snapshot')`、4 秒轮询、12 秒超时、主题事件、浅深主题与 1400/900 布局均已实现；本次无需改动。 |
| 测试/预览 | `office-data.test.ts`（50 项）+ `panel.test.ts`（23 项）；本地等价命令 `.orca/tools/x/y/z/cli/index.js plugin test . --json` 历史 73/73 通过；官方 `orca plugin test` 在本机 headless 缺 `orca-test-register.mjs`（记录阻塞，T3 在资源完整环境复测）。 |
| 桌面事实 | Linux CLI `orca --version` = `1.4.301`；配对 Windows Desktop `orca status --environment windows` 报告 `1.4.308`（前次记录）；已安装 `xunserver.bot-office`；`orca plugin validate` 在 `engines >=1.4.248` 时接受 `trusted-worker` 声明 `statusBarItems` + `commands`（已用临时副本验证）。 |

### 2.2 本期目标架构

```
Orca 桌面（每窗口一个状态栏）
  └─ statusBarItem「办公室」(icon bot, text 办公室, tooltip 与实测一致)
       └─ command：openOffice（contributes.commands）
            ├─ 首选直达：worker 命令（无 action）
            │    └─ orca.commands.register('openOffice', handler)
            │         └─ 本机 CLI：orca plugin open <plugin-key> --panel office --json
            │              └─ 展开当前工作区右侧栏并选中 Bot 办公室
            └─ 备用兜底：声明式 action = sidebar.right.toggle（不经 worker）
                 └─ 切换右栏显隐；tooltip 明确提示展开后点击机器人图标选择 Bot 办公室
右侧栏 office 面板（完全不改）
  └─ 原 office.snapshot IPC → collectSnapshot → scene 渲染
```

设计约束：

1. **UI CLI 与数据环境分离**：worker 调用 `orca plugin open` 只作用于本机桌面显示宿主，不传数据环境的 `--environment`；数据采集的 `--environment <server>` 跟随逻辑保持不变。
2. **单一入口、无重复逻辑**：只有 manifest 声明状态栏/命令；worker 只新增命令处理器与 CLI 辅助模块；不碰面板渲染与数据。
3. **失败可见**：直达路径任何异常都返回可读中文结果或错误提示；不静默失败、不自动打开系统浏览器、不影响面板继续工作。

---

## 3. 状态栏入口与直达/兜底设计

### 3.1 manifest 具体修改（`orca-plugin.json`）

```json
{
  "$schema": "https://raw.githubusercontent.com/stablyai/orca/main/docs/schemas/plugins/orca-plugin.v2.schema.json",
  "manifestVersion": 2,
  "execution": "trusted-worker",
  "id": "bot-office",
  "name": "像素 Bot 办公室",
  "version": "0.1.0",
  "description": "以像素动画展示 Orca 中总经理、项目经理与 worker 的实时办公室画面。",
  "engines": { "orca": ">=1.4.248" },
  "pluginApi": 1,
  "main": "src/worker.mjs",
  "contributes": {
    "panels": [
      {
        "id": "office",
        "title": "Bot 办公室",
        "icon": "bot",
        "entry": "src/panel.html"
      }
    ],
    "commands": [
      {
        "id": "openOffice",
        "title": "像素 Bot 办公室：打开 Bot 办公室"
      }
    ],
    "statusBarItems": [
      {
        "id": "office",
        "text": "办公室",
        "icon": "bot",
        "tone": "neutral",
        "tooltip": "像素 Bot 办公室 · 点击展开右侧栏并选中 Bot 办公室",
        "command": "openOffice"
      }
    ]
  }
}
```

说明与校验依据：

- `engines.orca` 必须提升到 `>=1.4.248`；临时清单用本机 `orca plugin validate` 验证过：低于该版本报 `contributes.statusBarItems needs Orca 1.4.248`，提升后 `valid:true`、`errors:[]`。`pluginApi` 保持 `1`，`capabilities` 不新增（可省略或保持空数组），面板条目不变。
- `statusBarItems` 最多 8 项；字段仅 `id`、`text`（≤64）、`icon`（面板图标集，`bot` 已随面板使用）、`tone`、`tooltip`（≤256）、`command`。`command` 必须引用本插件 `contributes.commands` 内 id（宿主会校验未知贡献命令）。
- 上方是**直达方案**的 tooltip 初稿；若 T1 切换为兜底方案，manifest 必须同步改为：
  - `commands[0]` 增加 `"action": "sidebar.right.toggle"`（声明式命令，不启动 worker 执行该命令）；
  - `tooltip` 改为 `"像素 Bot 办公室 · 点击切换右侧栏，展开后点击机器人图标选择 Bot 办公室"`（若空间/文案需更短，须保留「切换右侧栏」与实际下一步）。
- 状态栏为宿主全局按窗口渲染；插件启用且状态栏可见时每窗一个，切换会话/工作区后仍存在；不提供逐工作区配置。不实现点击后的实时数据徽标更新（tooltip 仅说明入口，与面板内实时来源徽标区分）。

### 3.2 直达实现：worker 命令 + 本机 CLI

**worker 注册**（`src/worker.mjs` 的 `activate(orca)` 内）：

```js
import { createOpenOfficeCommand } from './orca-ui-cli.mjs'

export default function activate(orca) {
  // ...既有 orca.panels.handle('office.snapshot', handler) 不变
  if (orca.commands && typeof orca.commands.register === 'function') {
    orca.commands.register('openOffice', createOpenOfficeCommand({ orca }))
  }
}
```

- 命令 id 必须与 manifest 的 `openOffice` 一致；`orca.commands.register(commandId, handler)` 的字符串返回值会原样显示在 Orca（可用于成功/失败提示；返回对象则显示 JSON，避免向用户输出 JSON）。
- 无 `action` 的命令需要 `main`（本插件已有 trusted-worker main）。宿主文档说明“带 `main` 且声明了状态栏项的插件在启用期间会保持 worker 运行”，因此点击时 worker 应已就绪；若 worker 尚在启动/重启，需由 T1 实测宿主行为并记录。若运行时常无 `orca.commands`（旧宿主），命令应安全跳过并记录一次日志；manifest 的 `engines` 下限已避免旧宿主加载。

**CLI 辅助模块**（建议新增 `src/orca-ui-cli.mjs`）：

- 复用 `src/collector.mjs` 已导出的 `resolveOrcaCli`、`runOrcaJson`、`sanitizeChildEnv`（如 `runOrcaJson` 足够则直接调用，不再复制 CLI 解析逻辑）；Windows 无独立 CLI 时自动落到 Orca Desktop 内置 `resources/orcad-template/out/cli/index.js`（`ELECTRON_RUN_AS_NODE=1`）并清洗 `NODE_OPTIONS` 等子进程环境。
- CLI 调用参数：`['plugin', 'open', pluginKey, '--panel', 'office', '--json']`；**不加** `--environment`（数据环境选择只属于采集查询）。`timeoutMs` 建议 8000（可通过注入 options 覆盖用于测试）；使用 `runOrcaJson` 统一非零退出/坏 JSON/超时错误处理。
- **插件键解析**（开发键 `local.bot-office` vs 安装键 `xunserver.bot-office`）：
  1. 调用 `orca plugin list --json`，取 `result.plugins` 中带 `office` 面板且 `pluginKey` 以 `.bot-office` 结尾的键；
  2. 候选排序：`local.bot-office`、`xunserver.bot-office`，其余匹配项按列表顺序；`plugin list` 不可用/失败/为空时仍依次尝试这两个已知键；
  3. 逐个执行 `plugin open <key> --panel office --json`，遇到 `ok:true` 即成功并停止；遇到“未知插件/未加载/无该面板”继续下一个候选；遇到无桌面、无工作区、未授权、超时等终态错误则停止并返回对应提示，避免无意义重试；
  4. 不打开其他插件面板：始终带 `--panel office`，且只尝试 key 以 `.bot-office` 结尾的候选（或两个已知键）。若多个候选均失败，返回清晰提示，不执行其他操作。
- **返回值与提示**（每次点击都有可见结果或明确提示）：
  - 成功：返回 `已在右侧栏打开 Bot 办公室`（或宿主能显示的简短成功文本）；记录脱敏日志 `open-office ok`。
  - 无工作区：返回 `当前没有已打开的工作区；请先打开一个工作区，再点击底部「办公室」`。
  - 无桌面/headless：返回 `只有 Orca 桌面窗口可以打开右侧栏面板`（不尝试打开浏览器或其他窗口）。
  - CLI 缺失/超时/坏 JSON/非零退出/插件未批准/其他错误：返回 `未能自动打开 Bot 办公室：<脱敏原因>。请点击右侧栏机器人图标手动打开。`（具体文案 T1 对齐实际现象）。
  - 日志仅记录阶段与错误码/脱敏摘要（如 `open-office failed: cli_timeout`、`plugin_not_approved`），不打印完整命令行参数、用户路径、环境变量或任何凭据；错误消息中的命令输出先截断并移除控制字符。
- **并发与重复点击**：处理器可加简单 in-flight 合流或防抖（重复点击不叠加多个 CLI 进程）；不需要跨进程状态。处理器不得修改面板/数据，也不得关闭右侧栏或触发其他 UI 动作。

### 3.3 面板是否需要改动

**预计不需要修改面板业务代码。** 理由：

- 入口提示与文案全部在 `orca-plugin.json` 的 `statusBarItems[].tooltip` 和命令返回值，位于宿主状态栏/命令反馈，不在面板 HTML 内；面板的 `src/panel.html`、`src/panel.css`、`src/panel.js`、场景脚本与快照契约保持原样。
- 状态栏项是宿主底部状态栏的一部分，不占用面板顶部控件区，不挤掉来源徽标、刷新、自动刷新、示例数据等按钮，也不遮挡画布（C3）。
- 面板原有从右侧栏机器人图标打开的路径完全保留；右键/命令面板均可触发 `openOffice` 命令，但本期验收 C2 必须实际单击底部入口。
- 若 T1 发现必须在面板增加"打开办公室"提示或说明，仅可做非功能性文案/无障碍补充，且需先与协调者确认并补面板测试；当前规划不包含面板改动。若为直达方案需要在面板读取工作区上下文或显示状态，也属于不必要复杂度，本期不做（`plugin open` 由宿主作用于当前工作区）。

### 3.4 直达的 T1 Windows 实机验证门禁与失败备用方案

**验证环境**：Windows Orca Desktop（配对 Linux Server，已安装候选版本插件，数据为实时来源），从 Linux 用 `--environment windows` 操作/以主人桌面实际交互为准。T1 在合并前必须至少完成一次实机门禁并记录结果（版本、时间、输出、截图/录屏）。

**直达通过条件（全部满足才可保留首选的 worker 命令方案并记 C2「直达」）：**

1. 状态栏底部入口可见、悬停 tooltip 与实际效果一致；浅/深主题下文字与提示可读（C1）。
2. 在 Windows 桌面实际鼠标单击底部入口，在以下状态均能展开/保持右侧栏并选中「Bot 办公室」：
   - 右侧栏已收起；
   - 办公室面板已打开且已选中；
   - 右侧栏当前显示其他面板（替换/切换到 Bot 办公室，而非收起后无结果）；
   - 连续重复点击（不出现 silent no-op、不叠加、不破坏面板）。
3. 切换两个会话、两个工作区后点击仍作用于当前工作区右侧栏；存在第二个 Orca 窗口时，每窗入口可点击且不在错误窗口打开或至少不产生不可用结果（记录实际窗口行为）。
4. worker 在 Windows 上能通过内置 CLI 完成插件键解析与 `plugin open`；成功结果有可见反馈，失败路径（无工作区/无桌面/CLI 不可用/未批准）能给出清晰提示且不静默；面板功能与数据不受影响。
5. 无新增 capability 或只读权限需求；审批/安装流程按宿主实际要求完成。

**备用方案与切换条件：**

- **方案 A（推荐兜底，确定性优先）**：把 `commands[0]` 改为 `{ "id": "openOffice", "title": "...", "action": "sidebar.right.toggle" }`，状态栏 tooltip 改为明确指导手选，如 `像素 Bot 办公室 · 点击切换右侧栏，展开后点击机器人图标选择 Bot 办公室`。该方案不依赖 CLI/worker/插件键，点击确定地切换右栏显隐；若当前其他面板打开，第一次可能收起，再次展开后按提示手选。C2 记录为「切换右栏再手选」兜底，不能记直达。worker 可保留 `openOffice` 命令处理器或删除（若 commands 声明使用 action，宿主不会调用 worker 执行该命令；建议保留实现与单测仅用于诊断，或按最小变更删除，由 T1 决定并保持代码/清单一致）。
- **方案 B（保留 worker 命令但返回清晰提示）**：仅当 `plugin open` 无法直达但可以保证每次点击都返回明确的可见提示（例如“请点击右侧栏机器人图标打开 Bot 办公室”），且不会静默失败时可采用；tooltip 与实际效果必须一致，C2 同样记兜底。若 worker 可能不运行、超时或异常无提示，则不采用方案 B，改用方案 A。
- **切换条件（满足任一即切换，并在验收记录注明）**：
  - Windows worker 内调用 `orca plugin open` 持续失败/超时/被宿主拒绝，且无法在 T1 内稳定修复；
  - 插件键无法可靠解析或存在误开其他插件风险；
  - 多窗口/当前工作区行为无法满足 C2 或会产生静默无效；
  - 需要新增超出只读范围的 capability 才能实现直达，而主人/协调者未批准；
  - 宿主 `orca plugin validate/check` 或审批流程对 worker 命令方案产生无法解决的阻塞。
- 切换后在 T2/T3 之前完成 manifest tooltip 与验收口径同步；不得在未实机验证的情况下把兜底记直达。

---

## 4. 本期任务拆分与文件范围

开发 worker 上限 3 名：本期只需 **1 名实现开发（D1）+ 1 名专职修复（D3）**，协调者负责规划/联调/验收归档，主人负责授权与 Windows 实机证据；无需 3 名同时开发。

| 任务 | 负责 | 文件范围 | 内容与交付 | 依赖 | 验收方法 |
| --- | --- | --- | --- | --- | --- |
| **T0 范围收窄与规划** | 协调者 | 文档：`docs/architecture-display.md`、`docs/architecture.md` 引用（本提交）；不改 src | 收窄本期范围与延期边界；冻结 manifest/命令/CLI 接口与直达门禁 | 需求已确认（`a399e82`） | 本文提交并推送；与 requirements-display 一致 |
| **T1 状态栏入口实现与 Windows 实机门禁** | D1（实现+单测+本地检查）；主人/协调者提供 Windows 实机操作结果 | `orca-plugin.json`；`src/worker.mjs`；新增 `src/orca-ui-cli.mjs`；新增测试文件（建议 `src/orca-ui-cli.test.ts`/`src/worker.test.ts`，按现有 `orca/testing` 方式）；不修改面板/场景/采集/数据文件（如确需复用未导出函数，先报告协调者） | manifest 具体 JSON（engines ≥1.4.248、commands `openOffice`、statusBarItems `office`）；worker 注册命令；CLI 插件键解析、Windows 内置 CLI 复用、超时、脱敏日志、失败提示、in-flight 防重；按 3.4 实机门禁决定保留直达或切换方案 A/B 并同步 tooltip 与测试 | T0；与 T2 并行无文件冲突 | 见第 5 节测试计划；Windows C2 三态实际单击；validate/check；若失败按 3.4 切换并留记录 |
| **T2 联调、回归与测试归档** | 协调者（D1 支持） | `README.md`（若需补充状态栏/安装验证记录）；`docs/architecture-display.md` 实机/验证记录；证据 `shots/c42-*`（只增不改历史 `office-*`）；必要时测试补丁 | 合并 T1；跑官方三项与本地等价测试；核对面板零改动或影响；按需求命令重拍 4 张面板实图；整理入口 hover/点击证据与 C13 追溯记录；记录审批过程 | T1 候选提交完成 | validate/check/官方 test（headless 缺资源时单列阻塞并本地等价）；73+ 新测试 0 失败；四图核对 themeApplied/settled/errors/宽高/末排；C1/C2/C3/C13 映射齐全 |
| **T3 Windows 实机验收** | 主人（授权/真实点击与截图录屏）+ 协调者（核对/归档） | 证据 `shots/`、验收记录文档；不改业务代码 | 同一候选 SHA/版本/目标环境/时间；执行 C1、C2、C3、C13 完整步骤；状态栏入口可见/悬停/三态点击/重复点击/多会话多工作区/第二窗口/浅深主题；面板 A1–A6、B1–B7 回归；记录直达或兜底；归档截图/录屏与脱敏命令输出 | T2 完成且已知代码问题经 T4 关闭 | C1/C2/C3/C13 逐项通过证据；不拍独立页；系统浏览器截图不替代；无敏感凭据入证据 |
| **T4 专职修复** | D3 | 仅修复所涉模块与对应测试（若属 manifest/worker 则同 T1 范围；若涉及面板需协调者批准） | 对 T1/T2/T3 发现缺陷先留失败用例，再最小修复；每批合回 T2 重跑测试与检查；无缺陷记录“无需修复” | T1/T2/T3 发现缺陷时 | 缺陷用例复测通过，回归 0 失败，保留证据 |

**接口/约定冻结：**

- manifest 命令 id `openOffice`；状态栏 id `office`；文本与 tooltip 以最终交付（直达或兜底）为准，必须在 C2 验收前定格。
- `src/orca-ui-cli.mjs` 对 worker 暴露 `createOpenOfficeCommand({ orca, run?, resolveCli?, env?, platform? })`（名称可微调，但需便于注入测试）；内部 `openOfficePanel({ ... })` 返回结果对象/字符串；不得向日志/用户输出原始 CLI 参数中的敏感内容。
- 命令处理器不读取/不修改采集状态；不引入全局状态。

**新增 capabilities / 权限与重新授权：**

- **capabilities 不变（仍为 `[]`）**：本期不使用任何新的宿主 capability；`plugin open` 由本机 CLI 在 worker 子进程中执行，沿用现有 trusted-worker 运行权限与 CLI 解析（与现有 `bot list` 等查询同一执行模型）。不申请 `workspace:read`/`workspace:write`/`storage:own` 等。
- **新增 contributions 与代码变更会进入审批范围**：`orca plugin validate`/`inspect` 会把新增 `commands`、`statusBarItems` 列入插件 grants；`needsApproval` 当前即为 `true`，且插件代码/清单内容变化会改变内容哈希/审批指纹。已有文档记录：Orca 在“asks for nothing new”时保留既有批准，但新增状态栏项与命令属于新增交互/贡献，Windows 安装/更新可能返回 `approval_required` 并给出指纹命令。T1/T2 必须在 `--environment windows` 实际执行一次 `orca plugin update`（或 `install/update main` / dev load），记录宿主是否要求重新授权；若返回 `approval_required`，由主人审阅新增贡献（底部入口/命令）并按返回的 `--approve <fingerprint>` 或 Settings 提示批准后重试，**不得跳过或自行伪造批准**；批准后确认 `orca plugin list --environment windows --json` 显示 `statusBarItems`/`commands`，且版本/提交与候选一致。
- 若 T1 最终采用方案 A（声明式 action），同样因新增 `statusBarItems`/`commands` 贡献与清单变化触发重新审批，不能假定免批准。

---

## 5. 测试计划

### 5.1 官方与本地检查（T1/T2/T3）

```sh
git rev-parse HEAD
orca --version
orca plugin validate . --json
orca plugin check . --json
orca plugin test . --json
```

- `validate`：正常退出、`valid:true`、`errors:[]`；核对 `engines.orca` 为 `>=1.4.248`、`contributes.commands` 含 `openOffice`、`contributions` 含 statusBarItems、`capabilities` 无新增。
- `check`：正常退出、无错误；HTML 面板可渲染（不依赖状态栏入口点击验证界面；界面通过性由实机证据判断）。
- `test`：Linux headless 若仍缺 `/home/xun/.local/opt/resources/plugins/declarative/orca-test-register.mjs`，记录阻塞并在资源完整环境/Windows 复测；本地等价运行 `node .orca/tools/x/y/z/cli/index.js plugin test . --json`，要求实际执行、原有 73 项 + 新增测试全部通过且零失败。
- 确认面板文件在 git diff 中无改动（或仅有经批准的非功能文案变更）；预览四图可继续用 `scripts/preview-shot.mjs` 做本地自检（不替代 Windows 实机图）。

### 5.2 CLI 命令处理器单测（注入 `runCli`/`pluginList`/`now`/`log`）

覆盖至少：

1. **插件键解析**：`plugin list` 只有 `local.bot-office`、只有 `xunserver.bot-office`、两者都有（开发键优先/顺序）、多个 `.bot-office` 候选、无匹配候选、列表含无关插件且不越权尝试、`plugin list` 失败/坏 JSON/超时后回退尝试已知键、候选成功即停止、某候选失败但另一候选成功。
2. **CLI 参数与环境**：调用参数严格为 `plugin open <pluginKey> --panel office --json`，**不带**数据 `--environment`；`resolveOrcaCli` 的 Windows 内置 CLI 规格（`orca.exe` + `argsPrefix: [resources/orcad-template/out/cli/index.js]` + `ELECTRON_RUN_AS_NODE=1`）被透传；子进程环境清洗 `NODE_OPTIONS` 等。
3. **失败与提示**：无工作区（`no_workspace`）、无桌面/headless、CLI 不存在、超时、非零退出、`ok:false`、坏 JSON、未批准/禁用（`approval_required`/plugin pending 类错误）、所有候选失败；每次返回非空中文提示且不抛未捕获异常；不自动打开系统浏览器；面板 `office.snapshot` 不受影响。
4. **超时与并发**：超时参数生效（注入可验证）；重复点击/并发调用的 in-flight 合流或不叠加语义；不留下未清理定时器/子进程。
5. **日志与脱敏**：日志只记录阶段/错误码，不包含完整命令参数、用户目录、环境变量、任何 token/凭据；错误消息截断控制字符；成功/失败均可观察。
6. **worker 注册**：`activate(orca)` 仍注册 `office.snapshot`，并注册 `openOffice`；宿主缺少 `commands.register` 时不崩溃（安全降级）；命令返回字符串。
7. **兜底方案测试**（若切换）：manifest 命令含 `action: "sidebar.right.toggle"`、无 worker 依赖；tooltip 与切换说明一致；可加静态清单断言（validate 已覆盖 schema）。

### 5.3 面板无回归

- 继续通过现有 `panel.test.ts` 全部 23 项与 `office-data.test.ts` 50 项；如未改面板则不新增面板测试，仅在 T2 用官方/本地测试结果证明。
- 预览脚本四尺寸/双主题自检通过；核对状态栏改动未进入面板 DOM/样式，来源、刷新、自动刷新、示例控件未被挤掉。

---

## 6. 验收映射与 Windows 实机验证步骤

### 6.1 映射表（仅本期 C1/C2/C3/C13）

| 编号 | 任务/负责 | 测试方法与通过证据 | 依赖 |
| --- | --- | --- | --- |
| C1 | T1（D1 清单）+ T3（主人/协调者 Windows 实机） | `validate/inspect` 确认 `statusBarItems` 为全局每窗条目；Windows 桌面恢复窗口后：悬停底部入口，核对 tooltip 含「像素 Bot 办公室」、实际效果与下一步；切换两个会话、两个工作区后入口仍可辨认可点击；打开第二个 Orca 窗口核对每窗各一个入口；浅/深主题下截取含完整底栏与右栏的窗口图/录屏；核对无需先打开面板 | T1 候选已安装并批准；C4 延期不阻塞 C1 |
| C2 | T1（D1 直达/兜底实现）+ T3（Windows 实际单击） | Windows 桌面**实际鼠标单击**底部入口（不得用 `orca plugin open` 命令代替验收点击）。依次验证：右栏收起、办公室已打开并选中、其他面板已打开、连续重复点击。直达通过：每次展开/保持右栏并选中「Bot 办公室」，录制点击前后完整窗口。若采用兜底：核对每次点击切换显隐并有清晰提示/手选提示，记录「切换右栏再手选」（或清晰提示兜底），保留展开后手选机器人图标看到面板的截图/录屏；兜底不能记直达。tooltip 必须与实际一致 | T1 门禁结果决定直达或兜底；审批完成 |
| C3 | T2/T3（协调者回归 + 主人实机） | 从原右侧栏机器人图标进入（及 `orca plugin open xunserver.bot-office --environment windows --panel office --json` 打开面板），按原 A1–A6、B1–B7 回归：功能和来源/刷新/示例控件未被状态栏改动影响；运行下面四条 `orca plugin shot` 生成新候选实图并逐张检查 `themeApplied`、`settled`、`errors`、实际宽高、实时来源与末排；900×720 另补 Windows 实际内容区截图与滚动检查 | T1/T2 候选；面板不变仍需重拍验证 |
| C13 | T2/T3（协调者/主人归档） | 同一候选 SHA、Linux CLI/Windows Desktop 版本、目标环境（Windows 配对 Linux Server）、时间；归档底部入口点击路径（直达或明确兜底提示）、右栏面板与 A/B 回归证据；证据可追溯到候选版本和目标环境，且**只覆盖状态栏入口与右侧栏，不拍独立页**；命令输出与截图脱敏、无凭据 | C1/C2/C3 证据齐全；C4–C12 明确延期未验 |

### 6.2 Windows 实机验证步骤（T1 门禁 + T3 验收）

**准备**

1. 在候选提交执行 `git rev-parse HEAD`、`orca --version`，记录 Linux host 版本、Windows Orca Desktop 版本（实机 `orca status --environment windows --json` 或 Windows 关于页）、目标数据环境、时间。
2. 执行三项官方命令（以及 headless 缺资源说明），再在 Windows 安装/更新候选：
   - 已安装源：`orca plugin update xunserver.bot-office --environment windows --json`（或按仓库最新方式更新到候选提交，确保 `orca plugin list --environment windows --json` 的版本/提交一致）；若返回 `approval_required`，由主人审阅新增状态栏/命令贡献后使用宿主给出的 `--approve <fingerprint>` 重试（dev 加载则 `orca plugin dev load . --approve <fingerprint>`，并记录使用的键 `local.bot-office`）。
   - 记录审批结果与最终 `plugin list` 中 `statusBarItems`/`commands` 条目。
3. 保留历史原图；新证据使用新文件名（不覆盖 `shots/office-*.png`）。

**面板四图回归（C3）**（命令取自 requirements-display，窗口按需最小化）：

```sh
orca plugin open xunserver.bot-office --environment windows --panel office --json
orca plugin shot xunserver.bot-office --environment windows --panel office --theme light --width 1400 --out shots/c42-panel-all-light.png --json
orca plugin shot xunserver.bot-office --environment windows --panel office --theme dark --width 1400 --out shots/c42-panel-all-dark.png --json
orca plugin shot xunserver.bot-office --environment windows --panel office --theme light --width 900 --out shots/c42-panel-narrow-light.png --json
orca plugin shot xunserver.bot-office --environment windows --panel office --theme dark --width 900 --out shots/c42-panel-narrow-dark.png --json
```

逐张打开原图核对：宽 1400 含总经理室与全部经理室及末排；900 宽可纵向滚到最后房间、项目名/人数/状态无横向截断；来源为实时数据、无错误/示例遮挡；核对返回的实际宽高、`themeApplied:true`、`settled:true`、`errors:[]`。`orca plugin shot` 不支持高度，900×720 需在 Windows 桌面实际面板内容区另查并留截图/记录滚动。

**底部入口（C1/C2/C13）**

1. 恢复 Windows Orca 桌面窗口（不要最小化），确认底部状态栏可见、当前窗口底部有机器人图标 +「办公室」；悬停并截取 tooltip 含完整文案的完整窗口图/录屏；核对 tooltip 与最终直达/兜底行为一致，且与面板内实时来源徽标可区分。
2. 实际鼠标点击（不要用 CLI 命令代替点击）：
   - 收起右侧栏 → 点击 → 观察并截图/录屏（直达：右栏展开且选中「Bot 办公室」；兜底：右栏展开并显示提示/需按提示手选机器人图标后出现面板）。
   - 办公室已打开且选中 → 点击 → 保持可见（或按兜底语义切换显隐并记录）。
   - 右侧栏显示其他面板 → 点击 → 记录是直接切换到 Bot 办公室还是先收起；必要时再次点击并用手选步骤看到办公室；截图含底栏/右栏选中项。
   - 连续重复点击多次 → 每次都有可见结果或清晰提示，不静默、不破坏面板、不产生多余窗口。
3. 切换两个会话、两个工作区，重复观察入口仍存在且可点击、点击作用于当前工作区右侧栏；打开第二个 Orca 窗口，确认两个窗口各有一个入口并可点击、互不缺失；分别在浅色、深色主题重复截取底栏与提示可读性（完整窗口）。
4. 记录 `直达` 或 `兜底` 标识；若兜底，保留“展开后手选机器人图标”的步骤截图/录屏及提示文案截图；不能把兜底写为直达。若 T1 门禁失败切换方案，记得先更新 manifest tooltip/实际代码再验收。
5. 面板 A1–A6、B1–B7 按原需求在原数据宿主核对（同批清单、变化与显示时间、增删/空值/错误/示例等；详见 requirements.md 与 README）。所有证据/命令结果脱敏，不出现凭据或敏感路径。

**归档命名建议（T2/T3 最终确认）**：面板四图 `shots/c42-panel-{all,narrow}-{light,dark}.png`；底部入口完整窗口图/录屏 `shots/c42-statusbar-*.png|mp4`（含悬停、点击前后、切换会话/工作区、第二窗口、浅深主题）；逻辑与脱敏命令输出写入验收记录/README；不新增独立页截图。

---

## 7. 延期设计/后续参考（不列入本期任务）

> 以下为 `1ab300b` 原独立视图规划的保留内容与宿主核实证据，仅供 Orca 后续支持跨工作区常驻标签/全局视图时另开迭代参考；**本期不实现、不验收 C4–C12，不改系统浏览器，不得将延期项判为通过。**

### 7.1 内置标签按工作区隔离的核实证据（2026-12-16）

环境：Linux CLI/server `orca 1.4.301`，配对 Windows Orca Desktop（`orca status --environment windows` 报 `1.4.308`）。

1. CLI 帮助：`orca tab create --help` 说明“Create a new browser tab in the current worktree”；“The tab opens behind the visible one; `--focus` shows it in its worktree without switching worktrees.” `orca tab list` 默认列当前工作区，`--worktree all` 才跨工作区列出且带 `worktreeId`。
2. 服务端数据模型（`orcad-server.js` 1.4.301）：持久化字段 `browserTabsByWorktree` 按 worktree 键控，`activeBrowserTabIdByWorktree`、`clientHostedBrowserPagesByWorktree` 同属按工作区布局；`browserTabSwitch`/`browserTabShow` 校验 `resolveBrowserWorkspace(worktree)` 与页面 `workspaceId`，不匹配返回 `browser_tab_not_found`。
3. Windows 可清理实测（创建后关闭并核对恢复；期间未改用户数据）：
   - 初始 `orca tab list --worktree all --environment windows --json`：3 个标签（1 个 `worktreeId: global-floating-terminal`、2 个 `worktreeId: null`）。
   - `orca tab create --url 'data:text/html,<title>office-t0</title><p>t0</p>' --worktree '<Windows 工作区选择器>' --environment windows --json` 成功返回 `browserPageId`。
   - `orca tab list --worktree '<该工作区>' --environment windows --json` 只返回刚创建的标签（`worktreeId` 等于该工作区、`active:true`），不包含前述全局/浮动标签；证明列表和标签栏按工作区隔离。
   - `orca tab close --page <browserPageId> --environment windows --json` 返回 `{closed:true}`，`tab list --all` 恢复为原 3 个标签。
4. 未能独立完成项：Windows 配对客户端 `orca computer list-windows --environment windows` 返回 `forbidden`（未授予 `desktop-control`），无法直接录制“切工作区后标签隐藏/关闭原会话后标签是否仍存在”；Windows 仅 1 个工作区且为避免改用户数据未新建第二个工作区。现有 CLI 帮助、服务端模型与按工作区标签列表已足以判定跨工作区常驻不可行。

**结论**：Orca 1.4.301/1.4.308 内置浏览器标签页随所属工作区显示/隐藏，切换到其他工作区后原标签不可见，不满足原 C4「切换工作区后同一标签页仍可见并更新」；C5、C9 等依赖同一常驻假设的场景同样受影响。主人已据此决定本期只做状态栏入口+右侧栏，独立视图待 Orca 支持跨工作区常驻标签或全局视图后另开迭代。原独立视图测试步骤（切换工作区/多窗口验证、清理临时标签与工作区）一并保留供后续使用。

### 7.2 原延期设计要点（后续参考）

- 原方案拟由显示标签页的桌面侧 trusted-worker 启动 `127.0.0.1` 随机端口 HTTP 服务：静态白名单提供 `panel.html/css/js/scene*.js/assets`；一次性 bootstrap code（≥256-bit、60 秒 TTL、单次使用、URL fragment 传递、POST `/api/session` 换 `HttpOnly; SameSite=Strict` Cookie、立即 `history.replaceState` 清除片段）；`POST /api/snapshot` 与 `office.snapshot` 共用单飞 handler；`GET /api/info` 返回数据来源标签；Host/Origin/Sec-Fetch-Site 校验防 DNS rebinding/CSRF；CSP、`no-store`、`nosniff`、无 CORS、仅绑定回环；端口冲突回退随机端口且不结束占用者、不向占用者发数据；日志与证据脱敏。
- 原方案拟新增 `src/standalone-bridge.js` 作为普通浏览器页适配层，复用同一 `panel.html/panel.js/scene`，主题跟随 `prefers-color-scheme` 并允许手选，监听 `visibilitychange` 恢复刷新；通过 `orca tab list/switch/goto/create` 打开/复用内置标签并支持失败提示与旧会话失效引导；面板增加「独立打开」按钮且失败不影响面板。
- 上述设计在实施前须重新评审宿主能力，并解决原 C4 跨工作区常驻限制（例如宿主提供全局标签/左侧面板 API，或主人另行批准变更载体）；本期不引入任何相关文件和接口。

### 7.3 原延期验收项

原 C4–C12 已从 requirements-display 的本期验收范围移入其“延期验收项”表，保留原文供后续迭代；本期不实现、不测试、不归档相应证据（不得用系统浏览器截图替代）。

---

## 8. 风险、待确认问题与阻塞

| 项目 | 状态 | 说明/需要谁决定 |
| --- | --- | --- |
| **直达方案 T1 Windows 门禁** | 待 T1 实机 | 需确认 Windows worker 能否通过内置/打包 CLI 调用 `orca plugin open`、插件键候选解析（`local.bot-office` vs `xunserver.bot-office`）、三态点击与第二窗口行为；不满足则按 3.4 切换方案 A（声明式 `sidebar.right.toggle` + tooltip 手选提示）并记兜底，不能静默失败或记直达。 |
| **新增贡献的重新授权** | 待 T1/T2 实测确认 | capabilities 仍为空，但新增 `statusBarItems`/`commands` 及代码/清单变化改变内容与审批指纹；Windows 更新可能返回 `approval_required`，须主人审阅并按宿主指纹批准；记录实际返回与最终版本。 |
| **tooltip 最终文案与行为一致** | 随直达/兜底决定 | 直达与兜底 tooltip 不同；必须在最终候选验收前定格；C2/C13 证据按实际标注直达或兜底。 |
| **插件键歧义** | T1 需测试 | 同机若同时存在 dev `local.bot-office` 与已安装 `xunserver.bot-office`，候选顺序与行为需明确并与 Windows 实机一致；不得误开其他插件面板。 |
| **Windows 桌面版本差异** | 记录 | 本机 Linux CLI 1.4.301，Windows Desktop 前次记录 1.4.308；T3 记录同一候选下的实际版本与环境（requirements 要求记录桌面及 CLI 版本）。 |
| **官方 `orca plugin test` 资源** | 环境阻塞（既有） | Linux headless 缺 `orca-test-register.mjs`；本地等价测试可跑，T2/T3 需在资源完整环境或 Windows 复测官方命令。 |
| **面板是否需要改动** | 当前结论：不需要 | 若实现中出现必须改面板的情形，先报告协调者评审并补面板测试；不擅改面板/场景/采集。 |
| **延期项边界** | 已确认 | 本期不实现本地服务/独立页/标签打开；不得擅自以系统浏览器填补独立视图；待后续迭代另开需求与验收。 |
