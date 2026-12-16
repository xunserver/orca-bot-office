# 事项 42 · P0/P1 采集侧实现与实测报告

日期：2026-12-16。分支：`feat/perf-collect`（基于 `main` `564937a`）。范围：`src/collector.mjs`、`src/worker.mjs`、`src/office-data.test.ts` 与 `docs/perf` 基准/证据。未修改 `main`、面板/场景文件、`orca-plugin.json` 权限或既有契约。

## 0. 结论先行

1. **P0 宿主能力**：本机 Linux Orca `1.4.301` 与配对 Windows `1.4.308` 的公开 CLI 均没有合规的批量只读接口。`worker-list` 每页最多 100 条且必须以不透明游标串行翻页，`bot chats` 每次只查一个 bot，`worktree ps` 无游标/全量语义，`run-show` 只返回单个 Run。详见 [host-batch-gap.md](host-batch-gap.md) 与脱敏证据 [host-capability.json](host-capability.json)。
2. **5 倍验收未达**：同机成对 21 轮 auto 实测，M1 P50/P95 从基线 `2049.56/2217.53 ms` 降到候选 `1608.61/1970.00 ms`（均为基线 78.5%/88.8%，约 1.27x/1.13x）；M2 从 `2076.60/2246.10 ms` 降到 `1642.40/1997.90 ms`（79.1%/88.9%）。仍有 `worker-list` 6 页串行链这一固定关键路径（基线 P50 span 1343.58 ms，调度理论上限约 1.53x）；要达到 ≤20% 必须由宿主提供公开批量只读接口，不能靠插件侧缓存/猜游标/过滤历史换取。
3. **插件侧已交付可独立实施的兼容优化**：4 并发有界优先队列、显式环境 bot 并发、目标 bot 确认即取 chats、宿主集合与分页就绪即补 worker-show、10s/7s/5s 预算且排队计入、超时停止发新请求并回收子进程树、同目标同模式合流与最后订阅退出才取消、迟到结果不覆盖新代次。115/115 本地等价测试通过，`orca plugin validate . --json` 与 `orca plugin check . --json` 均退出 0。

## 1. 环境与复现

- Linux 宿主：Orca serve/CLI `1.4.301`，Node `v24.21.0`，Linux `6.8.0-151-generic` x86_64，Ryzen 7 5700G 虚拟机 8 vCPU、约 15.1 GiB RAM。
- 配对 Windows：Orca Desktop `1.4.308`（只读探测，经 `--environment windows`，未改状态）。
- 浏览器：Playwright `1.66.0`（`/home/xun/.npm/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs`）、Chromium Headless Shell `160.0.8195.19`。页面 900×720、DPR 1、深色；仅用本地 HTML/CSS/JS 与函数桥接真实 handler/CLI。
- 数据规模：本轮 7 bot、5 间经理室、`worker-list` 517 条（6 页，100×5+17），每轮 17 次 CLI。
- 基线副本：`git archive 564937a | tar -x -C /tmp/orca-bot-office-baseline-564937a`。

```sh
cd /home/xun/orca/workspaces/orca-bot-office/perf-collect
export ORCA_CLI_COMMAND=/home/xun/.config/orca/cli/bin/orca
export PW=/home/xun/.npm/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs
export CHROME_PATH=/home/xun/.cache/ms-playwright/chromium_headless_shell-1259/chrome-headless-shell-linux64/chrome-headless-shell

# 宿主能力只读探测（结果见 docs/perf/host-capability.json）
node docs/perf/host-capability.mjs

# 候选 M1/M2（21 轮 auto，含首轮）
node docs/perf/probe.mjs auto 21 > docs/perf/candidate-auto.jsonl
# 基线 564937a 在 /tmp 副本内同命令：
#   node docs/perf/probe.mjs auto 21 > docs/perf/baseline-564937a-auto.jsonl

# 对比与分位
python3 docs/perf/compare.py docs/perf/baseline-564937a-auto.jsonl docs/perf/candidate-auto.jsonl

# 并发档位对照（当前 collect 无页面模式，各 21 轮）
ORCA_COLLECT_CONCURRENCY=3 node docs/perf/probe.mjs collect 21 > docs/perf/concurrency-3.jsonl
ORCA_COLLECT_CONCURRENCY=4 node docs/perf/probe.mjs collect 21 > docs/perf/concurrency-4.jsonl
ORCA_COLLECT_CONCURRENCY=5 node docs/perf/probe.mjs collect 21 > docs/perf/concurrency-5.jsonl
```

原始脱敏数据（仅聚合耗时、调用命令组/子命令/起止时间/数组长度、CPU、RSS，不含参数值、聊天或 ID）：[baseline-564937a-auto.jsonl](baseline-564937a-auto.jsonl)、[candidate-auto.jsonl](candidate-auto.jsonl)、[concurrency-3.jsonl](concurrency-3.jsonl)、[concurrency-4.jsonl](concurrency-4.jsonl)、[concurrency-5.jsonl](concurrency-5.jsonl)。

## 2. P0 能力结论与证据

| 检查 | 结果 |
| --- | --- |
| `orca agent-context --json` | schema v1，433 条公开命令；目标相关命令无批量快照/全量分页参数 |
| 批量关键词命中 | 仅 `computer get-app-state`、`diagnostics memory`、`snapshot`（浏览器无障碍），均与 bot/project/agent/worktree/chat 无关 |
| `orchestration worker-list` | `--limit` 1–100（0/101 均退出 1 `invalid_argument`）；517 条返回 6 页、`hasMore=true`、`hasNextCursor=true`；`--include-remote` 仍 100 条分页 |
| `bot chats` | 仅 `--bot <name>` 单 bot 查询 |
| `worktree ps` / `agent list` | 无游标分页，只有 `truncated`/`totalCount`/`hostScope` |
| `orchestration run-show --full` | 单个 Run + `removedWork` 计数，不是全量组织/派发/聊天快照 |
| capabilities | 存在内部名 `orchestration.federation-fleet-snapshot.v1` 等，但无公开 CLI/参数/插件权限路径，不可合规调用 |

详细契约建议、现有路径成本、推动渠道与限制见 [host-batch-gap.md](host-batch-gap.md)。

## 3. 改动摘要

- `src/collector.mjs`
  - 新增有界任务队列（默认 `COLLECT_CONCURRENCY=4`，可由 `options.concurrency` 对照 3/5），支持优先级与分页保留槽位：分页请求始终优先且保留 1 个槽，避免被 chats 挤占；正常任务最多使用其余槽位。
  - 无显式环境时仍先探测 `bot list` 判定目标环境；显式环境（`options.environment` / `ORCA_BOT_OFFICE_ENVIRONMENT`）下 `bot list` 与 project/agent/worktree/分页并发启动。
  - 目标 bot 确认后立即把各 bot chats 入队；不等 project/agent/worktree/分页完成。
  - 分页与宿主集合（agent/worktree）就绪后立即补缺会话标识的 `worker-show`（优先于排队 chats），不等 chats 完成。
  - 队列排队时间计入 10s 总预算与 7s/5s 分项上限；预算/外部取消时拒绝未启动任务、停止新请求；迟到结果由 settled 标记忽略。
  - `runOrcaJson` 支持 AbortSignal、自有超时与进程树回收（POSIX 递归后代/进程组 SIGKILL，Windows `taskkill /T /F`），并在退出路径清理监听与定时器。
  - 保留游标校验、20 页/50 bot/20 详情上限、派发去重、可预测排序与按源顺序合并错误；部分失败与计数不可核定口径不变。
- `src/worker.mjs`
  - `createOfficeSnapshotHandler` 按「目标身份 + 模式」合流在途请求；显式支持 `input.signal` / `context.signal`；单个订阅退出只拒绝该订阅，仅在最后一个订阅退出时取消底层采集；迟到的旧任务不会删除或覆盖新代次、完成后不持久化缓存。
- `src/office-data.test.ts`
  - 新增 13 项覆盖：0/1/7 bot、1/6/20 页游标顺序、6 页末页在途 worker 归属、缺会话详情 20/21 边界、显式环境并发与 chats/pagination 重叠、预算停止新请求与迟到结果、排队等待计入预算、跨环境并发隔离、规范化快照与直接 `buildSnapshot` 等价、handler 目标合流/订阅取消/迟到结果不覆盖、失败恢复与无持久化缓存、失败源/页/聊天不重试、超时回收孙进程。
- `docs/perf/`：新增 `host-capability.mjs`、`compare.py`、`host-batch-gap.md`、`perf-collect-report.md` 与原始数据；`probe.mjs` 支持可选 `ORCA_COLLECT_CONCURRENCY`。

## 4. M1/M2 成对实测

同机先后运行候选 21 轮与基线 564937a 21 轮（`auto`，首轮保留；21/21 `source=live`，每轮 17 次 CLI，峰值并发 4）。

| 指标 | 基线 n | 候选 n | 基线 P50 | 候选 P50 | 比值 P50 | 基线 P95 | 候选 P95 | 比值 P95 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| M1 collectSnapshot（ms） | 21 | 21 | 2049.56 | 1608.61 | 0.785 | 2217.53 | 1970.00 | 0.888 |
| M2 面板请求→live 双 rAF（ms） | 21 | 21 | 2076.60 | 1642.40 | 0.791 | 2246.10 | 1997.90 | 0.889 |
| 每轮 CLI 次数 | 21 | 21 | 17 | 17 | 1.000 | 17 | 17 | 1.000 |
| 峰值并发 | 21 | 21 | 4 | 4 | 1.000 | 4 | 4 | 1.000 |
| `worker-list` 全段 span（ms） | 21 | 21 | 1343.58 | 1393.32 | 1.037 | 1417.18 | 1713.32 | 1.209 |
| 每轮 CLI 时长和（ms） | 21 | 21 | 3960.54 | 4077.14 | 1.029 | 4353.27 | 4923.71 | 1.131 |
| Node CPU（ms/轮） | 21 | 21 | 52.07 | 60.49 | 1.162 | 111.94 | 112.45 | 1.005 |
| Node RSS（MiB） | 21 | 21 | 168.69 | 163.83 | 0.971 | 175.86 | 184.65 | 1.050 |
| 导航→首份 live 双 rAF（ms） | 1 | 1 | 2070.70 | 1757.40 | 0.849 | — | — | — |

说明：

- 加速倍数约 **1.27x（P50）/1.13x（P95）**，M2 约 **1.26x/1.12x**，均远未达到 5 倍（要求 ≤20%）。候选 P50 已接近「bot 探测 + 6 页串行分页」下限；不改变宿主按页返回就不能继续显著降低。
- 与 [architecture-perf.md](../architecture-perf.md) 早期 efd1f7f 样本（M1 P50/P95 2655.73/3080.09 ms）相比，本轮同机基线本身较低（2049.56/2217.53 ms，宿主负载/数据规模 517 条与历史不同）；验收必须使用本轮同机成对数据。
- 3/4/5 并发对照（`collect` 无页面，各 21 轮，21/21 live、17 调用）：3 并发 M1 P50/P95 `1621.6/1699.9 ms`、4 并发 `1655.2/1790.5 ms`、5 并发 `1648.2/1733.2 ms`。分页串行主导使三档差异落在波动内，默认保留 4（与规划一致）；5 并未带来稳定收益。

## 5. 测试与校验

| 检查 | 命令 | 结果 |
| --- | --- | --- |
| 本地等价测试 | `node /home/xun/Project/orca-bot-office/.orca/tools/x/y/z/cli/index.js plugin test . --json` | 退出 0；115/115 通过（`office-data.test.ts` 63 + `orca-ui-cli.test.ts` 29 + `panel.test.ts` 23），0 失败 |
| 插件清单校验 | `orca plugin validate . --json` | 退出 0；`ok:true`、`result.valid:true`、`errors:[]`，`capabilities: []`、`execution: trusted-worker` |
| 插件检查 | `orca plugin check . --json` | 退出 0；`ok:true`、`result.valid:true`、`errors:[]` |
| 官方插件测试 | `orca plugin test . --json` | 退出 1：本机缺 `/home/xun/.local/opt/resources/plugins/declarative/orca-test-register.mjs`（与既有 README 记录的 headless 资源阻塞一致，非插件断言失败） |

回归覆盖保持：schemaVersion 2 快照契约、浅深主题、900×720、状态栏入口、安全/脱敏/降级、归属反例（直接归属、同项目多经理、远程/跨宿主、总经理直属、助理、间接与冲突、终态但终端活跃史）均通过既有测试。

## 6. 遗留风险与待决定项

1. **5 倍目标需宿主批量接口**：插件侧无法合规消除 6 页串行 CLI 启动；请项目经理决定是否按 [host-batch-gap.md](host-batch-gap.md) 的契约向宿主反馈（仓内/本地无上报渠道，本次未对外发布）。
2. **资源门禁风险**：本轮为 Node 进程 CPU/RSS 统计，未测完整进程树 CPU/分钟、Windows 峰值工作集与 10 分钟稳态。候选 Node CPU P50 比基线高约 16%，`worker-list` span P95 与 CLI 时长和 P95 因并发竞争分别高约 21%/13%；若额外门禁按进程树 CPU/分钟两分位 ≤110% 严格执行，需要 P3/P5 实测确认并考虑与面板轮询节奏（D2 范围）共同评估，采集变快后 4s 固定间隔会使单位时间轮询次数略增。
3. **Windows 实测缺口**：本轮只在配对 Windows 上做只读 CLI 能力/结构探测，未在 Windows 跑 M1/M2、桌面真实刷新、录屏或进程树资源；需按 architecture-perf 第 5 节由 P3/P5 补齐。
4. **未改动范围**：`src/office-data.mjs`、`panel.js`、`scene*.js`、`orca-plugin.json` 未改；M2 的进一步优化和轮询/绘制资源门禁由 D2/P3 继续。无宿主批量接口时，任何插件侧实现均不应被报告为 5 倍达成。
