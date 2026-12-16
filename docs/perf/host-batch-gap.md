# 宿主批量只读接口缺口与建议契约（事项 42 / P0）

日期：2026-12-16。核实范围：已授权本机 Linux Orca serve/CLI `1.4.301` 与配对 Windows Orca Desktop `1.4.308` 的公开 CLI。所有探测只读，未改动宿主状态、未读取宿主数据库、未使用私有 RPC/内部模块。

## 1. 结论

**当前公开受支持的 CLI/接口没有合规的「一次请求返回同一目标完整快照」的批量只读能力。** 采集仍必须逐命令、逐页发起，且 `orchestration worker-list` 必须以不透明游标串行翻页。在实测规模（7 bot、5 间经理室、517 条派发 = 6 页）下，插件侧即使把所有其他调用完全重叠，也受 6 页串行链约束，无法达到同机基线 P50/P95 ≤ 20% 的 5 倍目标；需要宿主提供批量接口，同时插件侧已交付可独立实施的兼容优化。

可复核原始证据：[host-capability.json](host-capability.json)（脱敏，仅含耗时、数量与公开错误码）与脚本 [host-capability.mjs](host-capability.mjs)。

## 2. 公开能力核实记录

复现命令（仅读取）：

```sh
export ORCA_CLI_COMMAND=/home/xun/.config/orca/cli/bin/orca
"$ORCA_CLI_COMMAND" --version
"$ORCA_CLI_COMMAND" agent-context --json
"$ORCA_CLI_COMMAND" host list --json
node docs/perf/host-capability.mjs
```

核实结果：

| 项 | Linux local | 配对 Windows |
| --- | --- | --- |
| `orca status --json` 版本 | `1.4.301` | `1.4.308`（经 `--environment windows`） |
| 公开命令模式 `agent-context` | schema v1，433 条命令 | 同一 CLI 1.4.301 的 433 条命令模式 |
| 相关命令 | `bot list`、`bot chats`、`project list`、`agent list`、`worktree ps`、`orchestration worker-list/worker-show/run-list/run-show` | 同上 |
| 目标相关批量命令 | 无。批量关键词命中的仅有 `computer get-app-state`、`diagnostics memory`、`snapshot`（浏览器无障碍快照），均不返回 bot/project/agent/worktree/chat 组织与在途派发数据 | 同左 |
| `orchestration worker-list` | `--limit` 限 `1-100`（`--limit 0`、`--limit 101` 均退出 1，`invalid_argument`）；`--cursor` 只能原样回传上一页 `nextCursor`；`--include-remote` 仍是同一 100 条分页结构 | 同左；当前 0 条、`hasMore:false`；每页结构一致 |
| `bot chats` | 每次只能 `--bot <name>` 查询一个 bot，无多 bot/全量参数 | 同左 |
| `worktree ps` | 返回 `worktrees[]`、`truncated`、`totalCount`、`hostScope`，无游标、无「一次取全」语义 | 同左；当前 1 条，`truncated:false`，并有 `omittedHostIds` 提示范围 |
| `agent list` | `{agents, truncated, hostScope}`，无分页参数 | 同左；当前 0 条，并提示 `omittedHostIds` |
| `orchestration run-show --full` | 只返回单个 Run 及其 `removedWork` 计数，不返回全量组织/聊天/派发快照 | — |
| 运行时 capabilities | 447 项，含内部名 `orchestration.federation-fleet-snapshot.v1` 等 | 484 项，含同名 capability |

说明：运行时 capability 列表中的 `orchestration.federation-fleet-snapshot.v1`、`session-tabs.authoritative-inventory.v1` 没有对应的公开 CLI 命令/参数、`agent-context` 模式或 `orca-plugin.json` 权限声明，不能由插件或公开 CLI 合规调用。该能力名属于配对运行时内部能力命名，不构成公开批量只读接口。

### 实测耗时与完整形状（同次探测，非隔离跑分）

- 所有探测命令退出 0；每项约 195–367 ms，开销包含 CLI 进程启动、宿主查询、传输与 JSON 解析。
- `worker-list --full --json` 返回 100 条/页，`total=517`、`hasMore=true`、`hasNextCursor=true`，必须翻 6 页才能得到完整集合。
- `--include-remote` 未改变分页条数上限；Windows 当前无 bot/worker 时也遵循同一命令契约与错误语义。
- 错误语义：`invalid_argument`（参数越界/未知环境/未知 bot），退出码 1；未知 `--environment` 返回 `invalid_argument` 及已知环境摘要，不泄漏权限外数据。

## 3. 为什么插件侧并发优化无法单独达到 5 倍

1. **现有路径**：单轮刷新 17 次 CLI（1 次 bot 探测/目标清单 + project/agent/worktree 各 1 次 + worker-list 6 页 + 7 个 bot chats）。每次调用都需启动 CLI 子进程、查询宿主、传输并解析 JSON。
2. **分页串行下限**：本次实测每页约 200–300 ms，6 页串行约 1.2–1.7 s；`nextCursor` 是不透明令牌，禁止猜测游标、只读首页、按状态过滤历史或用缓存冒充完整。因此分页链本身构成 M1 的固定关键路径。
3. **调度上限**：规划文档按 efd1f7f 样本计算，即使其他调用完美重叠，P50/P95 加速上限也只有 `2655.73 / 1711.46 ≈ 1.55x`、`3080.09 / 1998.59 ≈ 1.54x`。已实现的 4 并发优先队列把其余调用重叠后，实测 M1 收益见 [architecture-perf.md](../architecture-perf.md) 与 `candidate`/`baseline` 原始 JSONL；仍显著低于 5 倍验收线。
4. **合规边界**：不能用 TTL 缓存、持久化聊天/参数/凭据、后台预取、降低历史覆盖、改变权限或私有 RPC 换取数字；这些均被任务与验收口径禁止。唯一能消除按页/按命令启动成本的是宿主提供的公开批量只读接口。

## 4. 建议宿主提供的接口契约

建议新增一个公开、受支持的只读命令（或受支持的插件只读宿主接口），命名可由宿主决定；要求一次请求返回同一目标（当前宿主或 `--environment` 指定的配对宿主）的完整组织与派发快照。

### 请求

- 目标：沿用现有 `--environment <selector>` / 本地目标语义；响应必须回传目标身份（如 `targetId`、`hostScope`、可选 `revision`），不得跨环境混合。
- 数据范围：`bots`、`projects`、`agents`、`worktrees`（含 `agents[].parentPaneKey` 与 `worktree.bot`）、`dispatches`（完整历史与在途，至少包含现有 `worker-list --full` 字段）、`chats`（按 bot 名归属的全部 chat 元数据，至少包含现有 `bot chats --all` 字段），以及按需的 `workerShows`（缺少会话标识的在途派发的必要详情）。
- 一致性：同一次响应应基于同一宿主一致性视图/水位（如 `revision` 或 `capturedAt`），不得出现分页之间新写入导致 `total` 与内容不一致却被静默截断。
- 完整性：每个来源返回 `complete: boolean`、`truncated` 或 `warnings`，给出总数与返回数；若因上限无法全量，应返回结构化错误或明确的 `partial` 标记，不得省略后仍声称完整。
- 权限与安全：沿用当前 CLI 的用户权限与配对授权，不新增插件 capabilities，不暴露其他用户/宿主数据；脱敏规则与现有命令一致，不返回凭据或聊天正文以外的敏感内容。
- 错误语义：沿用 `{ok:false,error:{code,message,data?}}` 退出 1 的结构化错误；至少区分 `invalid_argument`、`permission_denied`、`host_unavailable`、`timeout`、`truncated`/`partial`，插件据此走既有的 partial/error 与原规则回退，不跨环境补洞、不换凭据重试。
- 截止时间/取消：允许调用方传入超时或中断信号，宿主应在超时后停止查询并回收内部工作，避免半成品。
- 能力发现：在 `agent-context`/帮助/版本说明中声明该命令及字段版本，使插件可按能力开关启用，无能力时完整回退到现有逐页 CLI 链。

### 验收证据要求（宿主侧）

1. 规模对照：在本次规模（7 bot、5 经理、6 页派发、全部 chats）与更大规模下，一次请求返回与逐命令/逐页结果逐字段等价的数据（ID、数量、状态、直接归属键、分页完整性）。
2. 时延：同机同环境的 M1（发出请求到完整快照可用）P50/P95 均 ≤ 当前基线 20%，且保留完整数据；不能用少返回、截断或缓存换时延。
3. 错误与边界：0/1/7/50/51 bot、0/多页、截断/部分失败、无权限、目标环境不可达、超时取消均有明确 `complete`/错误语义，并与现有 CLI 的归属校验、去重和计数口径一致。
4. 公开性：命令出现在 `agent-context` 与帮助中，插件无需私有 RPC、读数据库或新增 capabilities 即可调用。

## 5. 推动渠道

仓内文档与本地环境未记录宿主接口需求的上报/排期渠道；本次不擅自对外发布。已将本文、探测脚本与脱敏证据提交在 `feat/perf-collect`，由项目经理决定是否在 [主 Issue #1](https://github.com/xunserver/orca-bot-office/issues/1) 或既有宿主导入渠道反馈宿主团队。
