# 像素 Bot 办公室架构与验收计划

> 事项 42（本期：全局底部状态栏入口 + 右侧栏面板，C1/C2/C3/C13；独立常驻大画面及 C4–C12 已延期）的架构、任务拆分与 Windows 验证计划见 [architecture-display.md](architecture-display.md)；文末保留 Orca 内置浏览器标签按工作区隔离、跨工作区无法常驻的核实证据与后续参考设计。

对应 [Issue #1](https://github.com/xunserver/orca-bot-office/issues/1) 和[已确认需求](requirements.md)。现状依据 `f606ad7` 中的实现（业务代码始于 `193ab2d`）及 README 的历史记录。下文区分已有能力、拟改接口和待取证项。当前尚未通过桌面验收。

## 入口与调用关系

| 层 | 现有入口、调用方与输出 |
| --- | --- |
| 宿主 | `orca-plugin.json` 声明 v2、`trusted-worker`、插件 ID `bot-office`、主入口 `src/worker.mjs` 和面板 `office` → `src/panel.html`。开发加载键为 `local.bot-office`。 |
| 请求 | `src/panel.js` 的 `requestSnapshot()` 通过 `window.orca.plugin.request('office.snapshot', { mode }, { timeoutMs: 20000 })` 调用 `worker.mjs` 的 `activate(orca)` 所注册的 `orca.panels.handle`。默认 `auto`，另有 `sample`。入口捕获异常后返回示例。 |
| 采集 | `src/collector.mjs` 的 `collectSnapshot({mode, cli, run, now})` 供 worker、测试和预览调用。`resolveOrcaCli` 选程序，`runOrcaJson` 用 `execFile` 执行并经 `parseCliJson` 解包。先并发查 bot、agent、worker-list（各 7 秒），后查最多 10 个 bot 的 chats（各 5 秒）。缺 project list。 |
| 归一化 | `src/office-data.mjs` 的 `classifyBots` 识别角色，`extractAliases/matchProject` 匹配文本，`buildSnapshot` 合并会话、派发、聊天并产出 `generalManager/projects/helpers/extras/totals/notes` 等。独立的 `buildSampleSnapshot` 由采集、入口、测试、预览使用。 |
| 面板 | `src/panel.html` 定义控件、来源、摘要、画布和图例，`panel.css` 提供主题变量、字号、缩放与换行。`panel.js` 初始化内置示例，绑定刷新、模式及主题事件，经 `renderChrome/renderSummary` 更新文字，`applySnapshot` 调用场景的 `setSnapshot`。 |
| 画布 | HTML 按顺序加载 `src/scene-shared.js`（尺寸、状态、配色）、`scene-parts.js`（房间、家具、门牌）、`scene-chars.js`（人物与动作）、`scene-layout.js`（`computeLayout`、工位与人物实例）、`scene-draw.js`（`drawScene`、逐室合成）。`src/scene.js` 经 `BotOfficeScene.create(canvas)` 暴露 `setSnapshot/setTheme/start/getLayout` 等接口，监听尺寸变化，每 100 ms 重绘。 |
| 自检 | `src/office-data.test.ts` 经 `orca/testing` 注册 11 项测试，可注入 `run/now`。`scripts/preview-shot.mjs` 复制面板、脚本和资产，注入固定快照的模拟通道和主题，在 Chromium 中截图。它绕过 worker，且独立估算行数和高度。 |

## 先核实归属，再约定快照

以下为 T0 要核对的实现方案。保持请求名、模式和单份快照返回形式，便于数据与面板两个分支独立开发。

1. **限定数据范围。** 在目标插件进程下核实 CLI 当前宿主、列表范围与分页。此次只读抽查中，`bot list` 同时有 `bots/clients`，`agent list` 有 `hostScope/truncated`，`orchestration worker-list` 有 `scope/nextCursor/warnings`。只用当前宿主数据，排除远端，按游标补页。若只读到绑定 Run、截断或缺页，标出影响范围，不能据此判定无人。
2. **核实直接关系。** 将本地 bot ID 作为房间稳定键，以 `project list` 的项目 ID、显示名和仓库身份核对项目，项目改名不改变经理身份。按经理而非项目数建房。worker 简表没有可靠的经理外键，本次抽查的 `worker-list --full` 中 `coordinatedFrom`、`projection.parent` 可为空，`run-list --full` 的 `coordinator_handle` 也可为空。用已知归属的受控派发，逐项验证派发者、经理会话（`bot chats --bot <name> --all --json`）和 worker 身份的关联。检查 `worker-show --dispatch <id> --full` 的 `creatorDispatchId` 等字段，排除间接下属。记录可复现的连接键及反例。若宿主无法提供直接关系，报告数据接口缺口，相关人数标未知，A1/A3/B6 保留待核；不得用同名、路径或工作数量差补齐。
3. **先筛选再合并。** 仅当前宿主、直属项目经理、在途三者同时成立才计数。排除总经理直属、助理、跨宿主与已结束派发，终端仍活跃不能推翻任务终态。用派发 ID 去重记录，再用已核实的 worker 会话或资源身份合并同一人，agent 补状态，不能独立按项目路径加人。身份冲突或证据不足时在 `notes` 说明。状态未知但在岗可确认的人仍计人数，标 `unknown`。
4. **区分空、部分与失败。** 建议保留 `source` 的 `live`、`partial`、`sample` 三个值，新增 `error`，`notes` 写明失败来源与原因。校验每个结果结构，成功空数组才表示空。缺总经理用 `generalManager: null`。关键 bot 读取失败时返回错误，面板可保留过期房间；其余来源失败时保留已证实的经理和项目，用 `totalWorkers: null`、`counts: null` 表示人数不可核定，摘要同步显示未知。真实零人用 0 和空数组。区分项目列表为空与经理列表为空。
5. **统一统计和呈现。** 以去重后的完整集合计算 `counts/totalWorkers/totals`，再裁剪 `workers`。现行存储上限 12、绘制上限 10，而工位最多 7。由布局按可用工位确定可辨认的人物数，走动人物也各占一个名额。未展开数为 `totalWorkers - instances.length`，不再叠加存储层 `overflow`。人数未知时不计算差额。
6. **保持来源可信。** 实时首屏只显示加载状态。失败时先显示原因，保留旧图须显著标过期和上次完整实时成功时间。部分、失败、示例均不得推进此时间。手动示例与实时快照隔离，切换时按请求代次丢弃迟到响应，恢复后整份替换并清除旧提示。以正常读取下「最长发起间隔 + 采集和绘制耗时 ≤ 30 秒」设计轮询，超时及时结束并重试。现有 15 秒轮询会跳过忙碌周期，20 秒请求超时本身不能保证时限。

实现时由 D1 在 `collectSnapshot` 中将项目清单与各源可用性传给 `buildSnapshot`，修改 `normalizeAgentState/mapDispatchState` 和统计函数。D2 同步修改 `requestSnapshot/sourceInfo/computeTotals`、`scene.js` 的空快照处理、`buildGMLayout/buildProjectRoom` 与 `drawGMOffice/drawProjectOffice`。空值必须在构造人物、读取计数和绘制前处理，避免出现虚构总经理、未知转零或画布异常。

## T0 实测补充与 D1/D2 冻结契约

> 本节为 2026-12-15 在共同基线 `dff1818` 上对当前宿主 Orca CLI 的实测结果，以及 T1 已落地、供 D2/T3/T5 共同使用的契约。它覆盖前文「先核实归属，再约定快照」中的待核项。

### 实测环境与命令

- 环境：linux 本机，`orca` 位于 `/home/xun/.config/orca/cli/bin/orca`，`orca --version` = `1.4.301`；`orca host list --json` 返回本机 `host.kind=local`、`host.id=local`。插件 trusted-worker 进程内 `ORCA_CLI_COMMAND`、`ORCA_CLI_BIN_DIR` 已设置。
- 只读执行并核对：`orca bot list --json`、`orca project list --json`、`orca agent list --json`、`orca orchestration worker-list --full --json`、`orca orchestration worker-list --full --json --cursor <nextCursor>`、`orca orchestration worker-show --dispatch <id> --full --json`、`orca bot chats --bot <name> --all --json`、`orca worktree ps --json`（含 `--limit 200`）、`orca host list --json`，以上均退出 0。另用不存在的 bot/dispatch/环境参数确认失败结构（退出 1）。
- 脱敏约定：下文用 `<home>` 代替用户主目录，长 UUID 用前缀 `…` 缩写；真实会话与派发 ID 仅用于本机对照，不写入外部请求。

### 数据范围、分页与字段实测

| 命令 | 顶层结构与范围 | 字段、分页、可空项 |
| --- | --- | --- |
| `bot list --json` | `{bots, unreachable, clients}`；当前 6 个本地 bot，`unreachable:[]`，`clients` 为远端连接器列表（当前 1 个远端 client，其 `bots:[]`）。无分页。 | 每项 `id/name/agent/paused/linked/specialty/chats`。`specialty` 会被宿主截断并以 `…` 结尾（实测长度 40/23/120/84/31/75）。`chats` 为 `{count, home}`。当前宿主统计只使用顶层 `bots`，忽略 `clients[].bots`。 |
| `project list --json` | `{projects}`；当前 10 个项目，无分页、无 host 字段。 | 每项 `id/displayName/badgeColor/repoIcon/kind/providerIdentity/gitRemoteIdentity/sourceRepoIds/createdAt/updatedAt`。9 个 `kind:git` 有 `providerIdentity`/`gitRemoteIdentity`；文件夹项目 `repo:4cd25073-…`（`displayName:orca-bot-office`, `kind:folder`）没有这两个字段。 |
| `agent list --json` | `{agents, truncated, hostScope}`；`hostScope={hostIds:["local"], omittedHostIds:[]}`；当前 13 条均 `hostId:local`，`truncated:false`。 | 每项 `orcaSessionId/kind/agent/state/worktreeId/workspace/hostId/paneKey/title/lastAssistantMessage/updatedAt/repo`。**没有 `parentPaneKey`**。当前 state 仅见 `working`/`done`。空结果成功时返回 `{agents:[], truncated:false, hostScope:{...}}`，不报错。 |
| `orchestration worker-list --full --json` | `{workers, counts, page, warnings, scope}`；默认 100 条/页、最新在前；`page={limit:100,total:305,hasMore:true,nextCursor:"…"}`；带 `--cursor` 第 2 页 100 条与第 1 页无交集；`counts={active:3,reclaimable:2,released:253}`；`scope={source:"all"}`。 | 每项 `dispatchId/taskId/runId/workerState/dispatchStatus/agentTerminalHandle/terminalState/coordinatedFrom/resource/projection`。抽样两页 200 条：`workerState` = ready 3 / succeeded 182 / stopped 12 / failed 3；`projection.outcome` in_progress 3 / succeeded 182 / stopped 12 / failed 3；`projection.stage.activity` working 3 / unknown 197；`projection.liveness.verdict` live 3 / exited 185 / unverifiable 12；`terminalState` active 3 / released 164 / null 32 / reclaimable 1；`projection.parent` 全 null、`coordinatedFrom` 全 null、`projection.provider` 多数 null、`resource` 32 条缺失。 |
| `orchestration worker-show --dispatch <id> --full --json` | `{dispatch, worker, projection, …}`；在途 worker 必有。 | `dispatch.assigneePaneKey` 形如 `structured-agent-session-<sessionUuid>:<paneId>`；`processIncarnation` 形如 `structured:<sessionUuid>`；`creatorDispatchId`/`retryOfDispatchId` 实测 null，`followUpOf` 可非 null（终端复用），`depth:1`，`hostScope={kind:"local",hostId:"local"}`。`worker.effects[]` 中 terminal 项带 `sessionId`；`worker.worktreeId` 为当前工作区。 |
| `worktree ps --json` | `{worktrees, hostScope, totalCount, truncated, installationId}`；当前 25 个，`truncated:false`，`--limit 200` 相同；**没有游标**。 | 每项 `worktreeId/hostId/repo/path/bot/botHome/agents[]` 等。`worktree.bot` 在 bot home 与经理创建的工作区（xui、ai-rd-platform）有值，但 `orca-bot-office` 主工作区**没有 `bot` 字段**。agent 项含 `orcaSessionId/paneKey/parentPaneKey/state/agentType/taskTitle/updatedAt/...`；根会话 `parentPaneKey:null`，子 worker 会话的 `parentPaneKey` 指向经理 chat 会话。 |
| `bot chats --bot <name> --all --json` | `{bot, chats}`；`--all` 包含历史 closed chat。 | chat 项 `id/title/lastActivityAt/lastAsked/lastSaid/home/homeOf/self/closed/reason`。Home chat 的 `id` 同时等于经理 bot home worktree 中 agent 的 `orcaSessionId`，也是 worker `parentPaneKey` 的目标。 |

### 可复现的直接归属连接键

1. **本地 bot 与经理房间**：`bot list.result.bots[]` 的 `id` 是房间稳定键（新契约 `project.id = "bot:<bot.id>"`）；`name` 用于分类和查询 chats。
2. **经理 chat 集合**：对每个本地 bot 名执行 `orca bot chats --bot <name> --all --json`，取所有 chat 的 `id`。Home chat id 与经理 bot home 的 `orcaSessionId` 相互验证。
3. **在途 worker 集合**：用 `worker-list --full` 的 `page.nextCursor` 逐页取完；仅保留当前宿主（`projection.host.kind=local` 且 id 在 `hostScope.hostIds`）且任务/派发仍在途（`workerState` 为 ready/running 或 `dispatchStatus=dispatched` 或 `projection.outcome=in_progress`）的记录。**终态优先**：`workerState` 为 succeeded/stopped/failed、`dispatchStatus` 为 completed/failed 或 `projection.outcome` 已结束时，即使 `terminalState=active` 也排除；`terminalState` 仅为进程资源状态，不能推翻任务终态。
4. **派发 → worker 会话**：`resource.endpointIncarnation` = `structured:<sessionUuid>`。缺失时调用 `worker-show --dispatch <id> --full --json`，依次读取 `dispatch.processIncarnation`、`dispatch.assigneePaneKey`、`worker.effects[kind=terminal].sessionId`。
5. **worker 会话 → 直接上级 chat**：在 `worktree ps` 的 agent 项中按 `orcaSessionId`（或 `paneKey`）匹配，取 `parentPaneKey`（格式 `structured-agent-session-<parentUuid>:<paneId>`，提取 `<parentUuid>`）。该 uuid 必须命中第 2 步的经理/GM/其他 bot chat id 集合。
6. **一致性校验**：若该工作区有 `bot` 字段，必须与 parent chat 所属 bot 名一致；不一致标冲突、不归属。若 parent uuid 是另一个 worker 会话 → 视为间接下属；若 parentPaneKey 空、目标不在 chat 集合或会话不在 worktree ps → 无法确认归属。若 `worker-show` 的 `creatorDispatchId` 非空、`depth>1` 或 `projection.parent` 非空，也按间接派发排除。
7. **状态**：优先 `projection.stage.activity`（working/blocked/waiting/idle），缺失时用 `agent list` / worktree agent 的同 `orcaSessionId` state 补充；仍不能确定则 `unknown`，不得回落 `idle`。已结束派发即使 agent 仍在 working 也不计入在岗。
8. **项目元数据**：用经理 bot 名与 `specialty` 中的项目标识（如 `github:xunserver/ai-rd-platform`、`orca-bot-office`）与 `project list` 的 `id`、`displayName`、`providerIdentity.repo`、`owner/repo`、`gitRemoteIdentity` 等字段匹配；同分/多项目命中视为归属不明，`projectId:null` + note。同一项目可关联多位经理，房间仍按各自 bot id 分开、worker 按 parent chat 分别归属。
9. **去重与合并**：以 `session:<sessionUuid>` 为人员键（无会话标识时用 `dispatch:<dispatchId>`）；同一会话的多条在途派发合并并只计一次，`agent list` 仅按会话 id 补状态，不按项目路径或同名加人。

### 实测样本与反例（脱敏）

**直属样本 A（像素办公室，追加 bug 回归）**
- `bot list`：`{id:"bot-a5b8…", name:"像素办公室 项目经理", specialty:"负责像素办公室插件项目 orca-bot-office（本地目录 <home>/Project/orca-bot-office，Orca 项目…"}`；`project list`：`{id:"repo:4cd25073-…", displayName:"orca-bot-office", kind:"folder"}`。
- `bot chats --all`：`{id:"90f51bc5-41d1-4114-8712-d5949dfd489a", title:"Home", home:true, closed:false}`。
- `worker-list --full`：`{dispatchId:"ctx_911f82719a91", workerState:"ready", dispatchStatus:"dispatched", terminalState:"active", coordinatedFrom:null, resource:{endpointIncarnation:"structured:9370c70d-7f7e-42eb-9c02-d381d102013a", worktreeId:"4cd25073-…::<home>/Project/orca-bot-office"}, projection:{parent:null, host:{kind:"local",id:"local"}, stage:{activity:"working"}, outcome:"in_progress", liveness:{verdict:"live"}}}`。
- `worktree ps`：`orca-bot-office` 工作区 `bot` 字段缺失；agent `{orcaSessionId:"9370c70d-…", parentPaneKey:"structured-agent-session-90f51bc5-…:<pane>", state:"working", taskTitle:"开发 T0+T1：数据采集与统计"}`。bot home 工作区 `folder:…` 的 `bot:"像素办公室 项目经理"`、agent session `90f51bc5-…`。
- 结论：`endpointIncarnation` → session `9370c70d…` → `parentPaneKey` → chat `90f51bc5…` → **像素办公室 项目经理房间**，不是总经理 `helpers`。旧实现 `193ab2d` 只用文本别名匹配，`extractAliases` 未得到 `orca-bot-office`，导致该 worker 落入 helpers；T1 已用同场景夹具回归覆盖。

**直属样本 B（xui，非 Home chat）**
- `ctx_824d684684c9`：`endpointIncarnation=structured:0203860a-…`；所属工作区 `bot:"xui 项目经理"`；worktree agent `parentPaneKey=structured-agent-session-b018c532-…`；`b018c532…` 出现在 `bot chats --bot "xui 项目经理" --all` 中（非 Home，标题含 P4）。两路证据一致 → xui 项目经理。

**直属样本 C（研发平台，不同 Run）**
- `ctx_ee408558a9cb`：`endpointIncarnation=structured:2200fc05-…`；`parentPaneKey` 指向 `24362231…`（研发平台 项目经理 Home chat）；worktree `bot:"研发平台 项目经理"` 一致。其 Run 与经理所在 Run 不同，说明归属键是 parent chat，不是 Run 绑定。

**应排除记录**
- 历史结束：`ctx_64159505087f`（`workerState:succeeded`, `dispatchStatus:completed`, `terminalState:released`）与 `ctx_7d3ef9682a87`（succeeded，`terminalState:null`/`liveness:unverifiable`）即使 parent 指向经理也不计入在岗；测试另覆盖 succeeded/stopped 但 `terminalState:active` 的反例。
- 总经理直属：总经理 Home chat `86e4f571…` 与像素办公室 Home `90f51bc5…` 不同；只有 parent chat 命中总经理 chat id 的 worker 进入 `helpers`（总经办专项位），当前实测无此类 worker（`helpers:[]`）。
- 助理：个人助理 Home chat `c6bc8b22…`；其直属 worker 归 `unattributed`（reason `other bot parent`），不计入项目或专项位。
- 间接下属/无证据：parent 指向另一 worker 会话、缺失 worktree 记录、缺失会话标识、unknown parent、worktree `bot` 与 parent 冲突均进入 `unattributed` 并写入 notes，不分配到任何房间。
- 跨宿主：当前样本均为 local；合成 `projection.host.kind=remote`、`hostId` 不在 `hostScope` 的记录被排除并提示；`bot list.clients[].bots` 不纳入当前宿主统计。
- 同名冲突：重复 bot 名/chat id 同属多 bot/worktree.bot 与 parent 不一致时，不归属并在 notes 说明。
- T1 实测当前快照（2026-12-15 只读冒烟）：`source:live`，4 间经理室（xui 1、研发平台 3、像素办公室 1、xunserver 0）、共 5 名在途 worker、`helpers:0`、`unattributed:0`，总经理 `working`；像素办公室 worker 标题「开发 T0+T1：数据采集与统计」。

### 空值与失败结构

- CLI 失败统一为退出 1 的 JSON：`{id, ok:false, error:{code,message,data?}, _meta}`。实测：`bot chats --bot <不存在>` → `invalid_argument: No bot named …`；`worker-show --dispatch <不存在>` → `dispatch_not_found: Worker Dispatch … was not found.`；未知子命令/未知 `--environment` → `invalid_argument`。
- `runOrcaJson` 将非零退出、`ok:false`、空输出、无法解析 JSON 统一转为 `Error`；退出但结构缺字段由 collector 按源校验为失败（如 `bot list` 缺 `bots` 数组、`worker-list` 缺 `workers` 数组）。
- 成功空结果：`agent list` 为 `{agents:[],truncated:false,hostScope:{hostIds:["local"],omittedHostIds:[]}}`；`worker-list --full --terminal-state retained` 为 `{workers:[],counts:{active:3,reclaimable:2,released:253},page:{limit:100,total:0,hasMore:false,nextCursor:null},scope:{source:"all"}}`。`bot list`/`project list` 的空数组形态未在不改动宿主的情况下实测，实现按 `{bots:[],unreachable:[],clients:[]}` / `{projects:[]}` 视为成功空，不视为失败。

### T0 阻塞与待核项

- `worktree ps` 无游标，只有 `truncated`/`totalCount`；截断或多宿主遗漏时无法证明完整。实现按完整性不足处理（受影响项目 `totalWorkers/counts:null` + note）。当前 25 条 `truncated:false`，更大规模待 T5 复核。
- `parentPaneKey` 仅对 structured chat-session worker 实测有效；terminal agent 或宿主未上报的会话可能无 `parentPaneKey`/不在 worktree ps。此类 worker 按无法确认排除并标 `unattributed`，需 T5 在桌面环境用终端型 worker 复核。
- `worker-list.projection.parent` 与 `coordinatedFrom` 实测全 null，直接归属必须依赖 `worktree ps + bot chats`；`worker-show.creatorDispatchId` 仅在缺少会话标识时按需查询，若宿主对间接派发不填该字段，间接判断覆盖范围有限（需 T5 受控派发复核）。
- `bot list.clients[].bots` 当前为空且 `unreachable:[]`；无法不改动宿主验证远端 bot 形态。实现只取顶层 `bots` 并忽略 clients，若未来顶层混入远端 bot 需重新核验。
- `project list` 文件夹项目无 provider/git 身份；bot `specialty` 被截断时可能无法匹配→`projectId:null` + note，不影响直属归属与人数。
- 只读限制：不能新建/删除 bot 或触发跨宿主 worker；这些场景由 T1 受控夹具覆盖，真实增删留待 T5。

### D1/D2 冻结快照契约（schemaVersion 2）

请求保持 `office.snapshot`，入参 `{mode: "auto" | "sample"}`（其他值按 auto），返回单份快照；`projects` 始终为数组。

顶层字段：

```
{
  schemaVersion: 2,
  generatedAt: number,
  source: "live" | "partial" | "sample" | "error",
  mode: "live" | "sample",
  error: string | null,
  notes: string[],
  generalManager: Person | null,
  projects: Project[],
  helpers: Worker[],        // 仅可证实的总经理直属/专项在途 worker
  extras: Person[],         // 其他 bot（助理等），永不计入 worker 人数
  unattributed: Worker[],   // 无法确认直接归属的在途 worker，带 reason
  totals: Totals
}
```

- `source`：`live` 所有关键源成功且归属数据完整；`partial` 任一源失败/截断/分页不完整/经理 chats 缺失/辅助详情失败（个别 `unattributed` 属策略排除，不单独把 live 变为 partial，但会写 note）；`error` `bot list` 关键失败或入口异常，返回错误快照而不是示例；`sample` 仅手动 `mode=sample`。
- `generalManager`：缺少总经理 bot 时为 `null`，禁止虚构占位，禁止自动回退示例。
- `helpers`：只放 parent chat 可证实的总经理直属在途 worker；`unattributed` 不得进入 helpers 或任何房间。`extras` 只放其他 bot。
- `unattributed` 项包含 Worker 字段与 `reason`，可选值：`other bot parent`、`indirect parent worker`、`indirect dispatch`、`unknown parent session`、`no parent session`、`session not found in worktree ps`、`worktree bot conflict`、`ambiguous parent chat`、`worktree ps unavailable`、`missing session id`、`missing host`、`attribution conflict`。不参与 `totals` 人数汇总。

`Project`：

```
{
  id: "bot:<botId>" | "manager:<name>",   // 本地 bot id 稳定键；不随索引/改名变化
  botId: string | null,
  name: string,                // 经理 bot 推导的项目显示名
  managerName: string,
  projectId: string | null,    // 匹配 project list 的 id；歧义/缺失为 null
  projectName: string | null,  // project list displayName
  repo: string | null,
  aliases: string[],
  manager: Person,
  workers: Worker[],           // 最多存 12 条，按状态优先级排序
  totalWorkers: number | null, // 不可核定时为 null，禁止写 0
  overflow: number | null,     // 存储溢出；totalWorkers 为 null 时为 null
  counts: Counts | null,       // 不可核定时整体为 null
  countsError: string | null,
  sample: false
}
```

- `Counts = { working, blocked, waiting, idle, done, unknown, total }`，全部为数字；live 只统计在途且直属经理的 worker，历史 done 不计入（`done` 保留字段恒为 0）。状态未知但在岗可确认者计入 `unknown`。
- 计数不可核定的条件：`worker-list` 不完整、`worktree ps` 不可用/截断、该经理 chats 不可用或 bot 重名；此时 `totalWorkers/counts/overflow` 全为 `null`，`countsError` 写原因，`workers` 仅保留已确认归属的观察值（可能为空）。
- 真实零人（源完整、无在途 worker）为 `totalWorkers:0`、`counts` 全 0、`workers:[]`。
- 未展开数由 D2 按实际可见人物计算：`totalWorkers - visibleInstances.length`；`totalWorkers` 为 `null` 时不计算差额、不显示为 0。

`Worker`：

```
{
  id: "worker:<sessionUuid>" | "worker:<dispatchId>",
  dispatchId: string,
  dispatchIds: string[],       // 同一会话合并的在途派发
  sessionId: string | null,
  parentSessionId: string | null,
  parentPaneKey: string | null,
  title: string,
  role: "dev" | "review" | "test" | "plan" | "worker",
  state: "working" | "blocked" | "waiting" | "idle" | "done" | "unknown",
  agent: string | null,
  liveness: string | null,
  updatedAt: number | null,
  kind: "dispatch",
  sample: false
}
```

`Person`：

```
{
  name, state: "working" | "blocked" | "waiting" | "idle" | "done" | "unknown",
  agent: string | null, paused: boolean,
  chats: number, totalChats: number, lastActivityAt: number | null,
  specialty: string, sample: boolean
}
```

- 经理/GM/其他 bot 无会话或状态无法识别时 state 为 `unknown`，不得推断为 `idle`。

`Totals`：

```
{
  projects: number, managers: number,
  workers: number | null,
  working: number | null, blocked: number | null, waiting: number | null,
  idle: number | null, done: number | null, unknown: number | null,
  helpers: number, extras: number, unattributed: number
}
```

- 所有项目 `counts` 可核定时，worker 与各状态字段为数字之和；任一项目为 `null` 时这些字段统一为 `null`；`projects/managers/helpers/extras/unattributed` 始终为数字。

`error` 快照：`source:"error"`、`mode` 保留请求值、`error` 为错误摘要、`notes` 含原因、`generalManager:null`、`projects/helpers/extras/unattributed` 为空数组、worker 相关 totals 为 `null`。不得包含 `sample:true` 内容。

`sample` 快照：同 schemaVersion，`source/mode:"sample"`、`generalManager` 非空、项目 `sample:true`、notes 醒目标注；仅由手动 `mode=sample` 返回，实时失败绝不自动切入。

**D2 消费约束**：`generalManager:null` 时不画虚构总经理；`totalWorkers/counts:null` 显示未知而非 0/空房；`unattributed` 不在任何房间或总经办专项位绘制；`helpers` 仅绘制可证实 GM 直属人员；`unknown` 状态使用独立标签，不落空闲；`source` 四态与 `error/notes` 驱动来源徽标和过期提示；示例与实时隔离、迟到响应按代次丢弃、30 秒自动更新。

### T1 实现与验证记录

- 实现提交：`3782ecd`（分支 `feat/data-t1`，基线 `dff1818`），修改 `src/worker.mjs`、`src/collector.mjs`、`src/office-data.mjs`、`src/office-data.test.ts`；未改动面板/场景文件与 `shots/`。
- 采集：并行查 `bot list`、`project list`、`agent list`、`worktree ps`、分页 `worker-list --full`；按 bot 查询 `bot chats --all`（并发 4，超过 50 个 bot 标 partial）；缺少会话标识的在途 worker 按需 `worker-show --full`。超时保持单源 7 秒、chats/worker-show 5 秒；失败不抛给面板而是产出 `partial/error` 快照。
- 验证（2026-12-15，分支提交后）：
  - `node .orca/tools/x/y/z/cli/index.js plugin test . --json`：原 11 项测试替换为 28 项，28/28 通过（覆盖 T0 归属链、像素办公室回归、分页、>10 经理、多经理同项目、空/部分/失败/示例、入口异常）。
  - `orca plugin validate . --json`：退出 0，`valid:true`，`errors:[]`。
  - `orca plugin check . --json`：退出 0，`valid:true`，`errors:[]`。
  - `orca plugin test . --json`：仍退出 1，`ERR_MODULE_NOT_FOUND` 缺少 `/home/xun/.local/opt/resources/plugins/declarative/orca-test-register.mjs`（headless 环境阻塞，与文档前文一致；本地资源副本测试已通过）。
  - 真实只读冒烟：`collectSnapshot({mode:'auto'})` 返回 `source:live`，4 间经理室、5 名在途 worker，像素办公室 worker 正确归属。

## 任务与合入顺序

建议复用协调会话做规划确认、集成和验收记录。开发会话共三名，包含专职修复。以下文件范围均为后续任务。

| 任务与负责会话 | 前置与集成方式 | 修改范围、交付与验证 |
| --- | --- | --- |
| T0 接口核实 · 协调者与数据开发 D1 | 先串行，在共同基线冻结契约 | 对照以上字段及目标宿主脱敏样本，在 `docs/architecture.md` 补实测关系、空值与快照样例。至少核对一条直属和一条排除记录，无法证明的字段列为阻塞。D2 用相同样例开发。 |
| T1 采集与统计 · D1 | T0 后独立数据分支，与 T2 并行 | `src/worker.mjs`、`collector.mjs`、`office-data.mjs`、`office-data.test.ts`。实现范围、分页、项目映射、状态、去重和错误契约。改掉旧测试对失败回退示例和历史 done 计数的断言。注入时钟和 CLI，补入口捕获异常测试。 |
| T2 面板与场景 · D2 | T0 后独立界面分支，与 T1 并行 | `src/panel.{html,css,js}`、`src/scene.js`、`src/scene-*.js`、`scripts/preview-shot.mjs` 及新增面板测试。实现加载、模式隔离、计时、未知态、可见人数与主题布局。模拟连续响应、延迟及拒绝，断言 DOM、布局和人物帧；预览高度随真实布局调整。 |
| T3 联调与回归 · 协调者 | 先合 T1，再合 T2 到集成分支，两者齐备后出候选 | 更新 `README.md` 旧口径和验证记录，检查清单入口与资源路径。跑下表全部可执行项，真实采集接面板，对比同批清单、两档双主题预览与自动刷新。记录失败用例、日志和候选 SHA。 |
| T4 专职修复 · D3 | T3 或 T5 发现缺陷时，从集成提交串行修复 | 仅改复现所需的上述模块及对应测试，清单仅在入口确有缺陷时调整。先保留失败用例，再按数据误报、加载与刷新、视觉问题修复。每批合回 T3 重跑，宿主缺资源单列。无缺陷时记录无需修复。 |
| T5 本机验收 · 主人，协调者归档 | T3 完成且已知代码问题经 T4 关闭后串行验收 | 同一候选运行官方三项、桌面加载和截图，归档 `shots/` 实图及 Issue 验收记录。发现代码问题回 T4，新候选重新核验。环境阻塞或证据缺失时保持待验。 |

## 验收追踪表

| 编号 | 现有覆盖与缺口 | 任务、测试与通过证据 |
| --- | --- | --- |
| A1 | 已有总经理和项目网格。角色按名称和简介推断，项目 ID 随索引变，门牌优先显示经理名。 | T0/T1 校验角色、项目关系和乱序输入；T2 门牌区分项目与经理；T5 对同期清单点验独立总经理室及 N 间对应经理室，大、小人物可辨，无漏、重、串房。 |
| A2 | 已有桌前与走动人物及定时重绘。历史整画布哈希变化也可能来自家具。 | T2/T3 用两人以上同室样例断言独立实例和人物区域帧差；T5 不点击，留同一人物两个时刻的画面或短录屏，证明多人同屏且人物动作改变。 |
| A3 | 有刷新和状态标签，缺真实项目查询，未知状态回落为空闲。 | T1 连续输入项目改名、改归属、经理和 worker 状态及数量变化；T2 在归一化、图例、门牌和摘要贯通未知态；T3/T5 记录变化与显示时间，逐项 ≤30 秒、无旧归属残留。 |
| A4 | 每次快照重算房间，但无增删回归，最后一间移除会触发示例。 | T1/T2 回放增删、重排及删至零；T5 由主人在受控环境增删项目经理，保持面板打开，不重载、不手刷，每步 ≤30 秒，记录 N→N+1→N 与其余团队不变。 |
| A5 | 已订阅主题、监听尺寸并缩放画布，门牌会缩字；旧预览尺寸不齐。 | T2/T3 同批数据验证两种主题、两档尺寸及实时切换；T5 按下方四图核对名称、状态、角色、人数、对比度、遮挡与末排。 |
| A6 | 已有清单与测试，历史 validate/check 成功，官方 test 和桌面验收仍受阻。 | T3/T5 对同一 SHA 执行下方命令，三项均成功、测试实际执行，桌面加载并打开无错误遮挡。 |
| B1 | 无 bot 或无经理时采集自动回退，数据层和场景还会补空闲总经理。 | T1/T2 分别测空 bot、空项目、缺总经理、仅总经理。断言来源、提示、摘要、人物和房间均符合已知事实，保留其余内容。 |
| B2 | 已有「暂无 worker」，缺可信零人前提。 | T1/T2 用完整空团队与读取失败做对照，确认前者保留经理、零人、无示例人物，后者走 B4。 |
| B3 | CLI 有超时与解析错误，入口吞错返回示例，面板旧图仍可标实时。 | T1 注入无程序、超时、拒绝、坏 JSON 和坏结构；T2/T3 测首次失败、成功后失败、恢复。加载结束、原因可见，旧图过期且时间不变，恢复后更新并清错。 |
| B4 | 已有 partial 与备注，失败数组常被当作空，旧测试只查提示和房数。 | T1/T2 逐源失败、缺页、超过 10 位经理、先成功后 bot 失败。核对可确认信息、受影响项和未知人数，禁止误删或把未知汇总为零。 |
| B5 | 有示例按钮及跳过 CLI 测试，但首屏、空数据、异常均可自动进入示例。 | T1/T2/T3 覆盖手动进入、快速切换、迟到响应、退出失败再恢复。逐帧和截图检查醒目标识、无混算，退出后完整替换。 |
| B6 | 现按别名最长匹配及工作中人数差合并，等长可误选，历史任务也入账。 | T0/T1 测同人跨源、同数不同人、同名项目、多经理、跨宿主、非直属、助理、已结束但终端活跃；T3 核对每人最多一次，歧义有提示且不乱分。 |
| B7 | 已有多行布局和「另有 N 位 worker」，上限与工位不一致，长名可能难以区分。 | T1/T2/T3 测 0、2、满座、超一位、10、12、13 人，长同前缀名及 1/2/3/4/7 间办公室。按实际可见人物复算每间及总数，T5 核对无重叠、全景完整、窄屏末间可达。 |

## 验证入口与证据

以下从候选仓库根目录执行。按[需求文档中的完整命令](requirements.md#验收环境与命令)操作。每条记录 SHA、宿主与 CLI 版本、时间、退出码和脱敏 JSON，逐项写明通过、失败、阻塞或未覆盖。

| 官方入口 | 历史记录与本次通过依据 |
| --- | --- |
| `orca plugin validate . --json` | 旧版通过。T3/T5 检查正常退出、成功、清单有效、插件键和受信入口符合预期。 |
| `orca plugin check . --json` | 旧版通过。T3/T5 检查正常退出、成功且无检查错误。HTML 的空组件树不能证明界面可用。 |
| `orca plugin test . --json` | 当前 headless 缺 `/home/xun/.local/opt/resources/plugins/declarative/orca-test-register.mjs`，报 `ERR_MODULE_NOT_FOUND`。保留失败记录，T5 本机补齐匹配资源后重跑，须正常退出、成功、发现并执行预期用例且零失败。 |

**Headless 自检边界。** README 记录开发加载报 `Plugin service is not available on this runtime`，截图报 `Showing plugin panels is only available in the Orca desktop app`。当前无法完成桌面加载、打开、实图验证。有本地资源副本时可运行 `node .orca/tools/x/y/z/cli/index.js plugin test . --json`，历史 11/11 只覆盖旧断言。可用以下命令预检布局，分别替换为 light 和 dark。核对输出来源与末排，模拟通道无法证明宿主权限、真实主题事件、持续刷新或官方测试通过。

```sh
node scripts/preview-shot.mjs --mode live --theme light --width 1400 --out .orca/preview-wide-light.png
node scripts/preview-shot.mjs --mode live --theme dark --width 900 --height 720 --out .orca/preview-narrow-dark.png
```

**主人本机桌面步骤**

1. 核对 `git rev-parse HEAD`，补齐资源，重跑上表三项。执行 `orca plugin dev load . --json`，遇 `approval_required` 由主人审阅权限并按宿主指纹命令重试。执行 `orca plugin open local.bot-office --panel office --json`，记录加载、打开结果和错误。
2. 保存同宿主同期的 bot、project、agent、worker-list 对照清单及必要的直接归属证据，注明范围、分页、时间。选择含总经理、至少两位项目经理、至少一室有两位在岗 worker 的场景。等待实时标识，依次执行 A1–A4，留变更前后清单、时间及人物帧。实际缺少的场景明确列为未覆盖，受控样例另列。
3. 同批实时数据下调整面板，按需求文档运行四条 `orca plugin shot` 命令。依宿主要求隐藏或最小化窗口以切换主题。宽度参数不能保证高度，需核实实际面板和 PNG 尺寸。若数据中途变化，重新对照并补拍。

| 证据文件（各两张） | T5 检查 |
| --- | --- |
| `shots/office-all-light.png`、`shots/office-all-dark.png` | 宽 1400 CSS px，高度覆盖全部房间，逐张见实时来源、总经理及所有经理、团队和末排。裁切则调整后重拍，不用拼接、示例、局部或浏览器图替代。 |
| `shots/office-narrow-light.png`、`shots/office-narrow-dark.png` | 900 × 720 CSS px，浅深各一张。实际纵向滚至最后一间，记录末间可达，文字无横向截断。 |

逐张打开原图并附命令结果，核对实际主题、宽高、`themeApplied`、`settled`、`errors`；若未应用主题，查 `themeReason` 后重拍。排除加载、示例、部分或过期画面。按编号关联原图、动画、日志和缺陷复测结果，官方测试与桌面证据补齐前保持待验。
