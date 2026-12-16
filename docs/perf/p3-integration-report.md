# 事项 42 · P3 集成与复测报告

日期：2026-12-16。分支：`main`。集成基线：`564937a`。合并提交：`418fc60c94752f768ba7a6ae6e861f5eee8e9a9b`（P1 `feat/perf-collect`，`a29174b`）、`fb2ff4fb63d225ec3274fe291c9f9b3d7cbc3af7`（P2 `feat/perf-panel`，`ceeee56`）。本报告与 README 更新随后续文档提交进入 `main`。

## 0. 结论

1. **集成无冲突**：按 `origin/feat/perf-collect` → `origin/feat/perf-panel` 顺序以 `--no-ff` 合并，历史保留，未 rebase/强推；两个 worker 工作区未改动。
2. **校验通过（除宿主资源缺口）**：本地等价测试 `123/123` 退出 0（`office-data.test.ts` 63 + `orca-ui-cli.test.ts` 29 + `panel.test.ts` 31）；`orca plugin validate . --json` 与 `orca plugin check . --json` 均退出 0；官方 `orca plugin test . --json` 因本机缺 declarative 测试资源退出 1。
3. **5 倍目标未达**：同机成对 21 轮 auto，集成后 main 相对基线 `564937a`：M1 P50/P95 `1563.30/1675.48 ms` 对 `1959.72/2037.49 ms`（比值 `0.798/0.822`，约 `1.25x/1.22x`）；M2 P50/P95 `1596.80/1702.80 ms` 对 `1989.50/2073.70 ms`（比值 `0.803/0.821`，约 `1.25x/1.22x`）。远未达到 ≤20% 基线；主因仍是 6 页串行 `worker-list` 关键路径，需宿主公开批量只读接口（Issue #11）。
4. **存在资源门禁风险**：Node CPU/轮 P50/P95 比值 `1.127/1.149`；因采集变快后 4 s 轮询周期缩短约 6.6%，按分钟折算 Node CPU 约 `1.21x/1.22x`。RSS P50 下降但 P95 比值 `1.094`；首帧静态层构建最大 draw 升至 `13.8 ms`（基线 `7.3 ms`）。

## 1. 集成与冲突处理

```sh
git merge --no-ff origin/feat/perf-collect -m "merge: 集成 P1 采集并发调度与合流 (feat/perf-collect)"
git merge --no-ff origin/feat/perf-panel   -m "merge: 集成 P2 面板刷新与分层绘制优化 (feat/perf-panel)"
```

- P1 合并提交：`418fc60`（14 文件：`src/collector.mjs`、`src/worker.mjs`、`src/office-data.test.ts`、`docs/perf/*`）。
- P2 合并提交：`fb2ff4f`（16 文件：`src/panel.js`、`src/scene*.js`、`src/panel.test.ts`、`scripts/perf/*`、`docs/perf/*`）。
- 两次合并均 `ort` 策略自动完成，**无冲突**，无需人工取舍；两分支改动文件集合仅共享 `docs/perf/` 目录但文件名互不重叠。
- 未提交 `.orca/tools`、临时文件或未脱敏响应；`docs/perf/p3-*` 仅含聚合耗时、计数、尺寸与命令组/子命令。

## 2. 集成后契约一致性核对

| 契约 | 核对结果 |
| --- | --- |
| 快照 `schemaVersion: 2` | 单测与实时快照核对均为 2；字段结构未变，错误/示例快照同版 |
| worker handler 接口 | `src/worker.mjs` 仍注册 `office.snapshot` 与 `openOffice` 命令；`createOfficeSnapshotHandler` 按「模式 + 目标/环境」合流，支持 `input.signal`/`context.signal`，仅最后一个订阅退出才中止底层采集，失败不持久化缓存 |
| 采集并发与合流 | P1 `collector.mjs` 4 并发有界队列、分页优先槽位、chats/详情提前启动、10 s 总预算与 7/5 s 分项、子进程树回收、迟到结果忽略；P2 未改 `collector.mjs` |
| 面板请求代次与轮询协同 | `src/panel.js` 保留 `requestSeq` 与 `mode` 校验丢弃迟到响应、模式切换失效在途请求、请求 12 s 超时、完成后 4 s 轮询、暂停/恢复与可见性补查；P1 worker 合流与之叠加未冲突 |
| 清单权限与入口 | `orca-plugin.json` 未改：`capabilities: []`、`execution: trusted-worker`、面板 `office`、命令 `openOffice`、状态栏项 `office` 均在 |
| 状态栏 UI CLI | `src/orca-ui-cli.mjs` 与 `src/orca-ui-cli.test.ts` 相对 `564937a` 未改动，29 项测试通过 |
| 归属规则 | `src/office-data.mjs` 未改；实时快照核对：`source=live`、5 间经理室、总经理存在、3 位 worker 全部直接归属、`unattributed=0`、`notes=0` |
| 面板/场景模块 | P2 改动限 `panel.js`、`scene*.js`，工具函数与现有调用方兼容，29 项原面板/场景测试全部通过 |

## 3. 本地校验结果

| 检查 | 命令 | 退出码 | 结果 |
| --- | --- | ---: | --- |
| 本地等价测试 | `node /home/xun/Project/orca-bot-office/.orca/tools/x/y/z/cli/index.js plugin test . --json` | 0 | `123/123` 通过，0 失败（`office-data.test.ts` 63、`orca-ui-cli.test.ts` 29、`panel.test.ts` 31） |
| 清单校验 | `orca plugin validate . --json` | 0 | `ok:true`、`valid:true`、`errors:[]`、`capabilities:[]`、`grants` 含面板/命令/状态栏项 |
| 插件检查 | `orca plugin check . --json` | 0 | `ok:true`、`valid:true`、`errors:[]` |
| 官方插件测试 | `orca plugin test . --json` | 1 | 阻塞：缺 `/home/xun/.local/opt/resources/plugins/declarative/orca-test-register.mjs`（`ERR_MODULE_NOT_FOUND`，3 个测试文件均无法加载；非插件断言失败，与既有记录一致） |

## 4. 同机成对基准

### 4.1 环境与复现

- Linux `6.8.0-151-generic` x86_64，8 vCPU，约 17 GiB RAM；Node `v24.21.0`；Orca CLI `1.4.301`；Playwright `1.65.1`，Chrome Headless Shell `160.0.8195.19`，禁 GPU、900×720、DPR 1、深色；真实 worker handler 与 CLI，仅用本地 HTML/CSS/JS 与函数桥接。
- 基线为 `564937a` 干净归档 `/tmp/orca-bot-office-baseline-564937a`；集成后为 `main`（`fb2ff4f` 文档提交前业务树）。两者顺序同环境运行，各 21 轮 `auto`（含首轮），原始数据只保存聚合值。

```sh
export ORCA_CLI_COMMAND=/home/xun/.config/orca/cli/bin/orca
export PW=/home/xun/.npm/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs
export CHROME_PATH=/home/xun/.cache/ms-playwright/chromium_headless_shell-1259/chrome-headless-shell-linux64/chrome-headless-shell

node scripts/perf/panel-bench.mjs --root /tmp/orca-bot-office-baseline-564937a \
  --out docs/perf --label p3-base-564937a --rounds 21 --modes auto
node scripts/perf/panel-bench.mjs --root /home/xun/Project/orca-bot-office \
  --out docs/perf --label p3-main --rounds 21 --modes auto
python3 docs/perf/compare.py docs/perf/p3-base-564937a-auto.jsonl docs/perf/p3-main-auto.jsonl

# 进程树 CPU 抽测（各 20 轮 collect）
(cd /tmp/orca-bot-office-baseline-564937a && python3 docs/perf/cost.py) > docs/perf/p3-base-564937a-cost.jsonl
(cd /home/xun/Project/orca-bot-office && python3 docs/perf/cost.py) > docs/perf/p3-main-cost.jsonl
```

### 4.2 M1/M2 与资源对比（21 轮 auto，ms 除注明外）

| 指标 | 基线 n | 集成 n | 基线 P50 | 集成 P50 | 比值 P50 | 基线 P95 | 集成 P95 | 比值 P95 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| M1 完整采集 | 21 | 21 | 1959.72 | 1563.30 | 0.798 | 2037.49 | 1675.48 | 0.822 |
| M2 请求→live 双 rAF | 21 | 21 | 1989.50 | 1596.80 | 0.803 | 2073.70 | 1702.80 | 0.821 |
| 导航→首份 live 双 rAF（n=1） | 1 | 1 | 2145.90 | 1661.70 | 0.774 | — | — | — |
| 每轮 CLI 次数 | 21 | 21 | 17 | 17 | 1.000 | 17 | 17 | 1.000 |
| 每轮峰值并发 | 21 | 21 | 4 | 4 | 1.000 | 4 | 4 | 1.000 |
| 每轮 CLI 时长和 | 21 | 21 | 3793.56 | 3897.70 | 1.027 | 4088.15 | 4190.97 | 1.025 |
| `worker-list` 全段 span | 21 | 21 | 1272.32 | 1339.77 | 1.053 | 1347.46 | 1442.27 | 1.070 |
| `bot chats` 全段 span | 21 | 21 | 449.31 | 692.24 | 1.541 | 499.33 | 746.59 | 1.495 |
| Node CPU ms/轮 | 21 | 21 | 51.27 | 57.77 | 1.127 | 99.37 | 114.20 | 1.149 |
| Node RSS MiB | 21 | 21 | 166.11 | 151.75 | 0.914 | 171.78 | 188.01 | 1.094 |
| `drawScene` 同步 ms | 1227 | 1128 | 1.70 | 1.00 | 0.588 | 2.30 | 1.40 | 0.609 |
| `drawScene` 最大 ms | — | — | 7.30 | 13.80 | — | — | — | — |
| 相邻请求开始间隔 | 20 | 20 | 5965.80 | 5567.80 | 0.933 | 6047.00 | 5679.50 | 0.939 |

- 21/21 轮 `source=live`；5 间经理室；逐房计数均为 `[1,0,1,1,0]`（另 1 个 extra）；CLI 调用结构一致（17 次 = bot list 1 + project 1 + agent 1 + worktree 1 + worker-list 6 + chats 7）。
- 面板绘制 P50/P95 明显改善；但首帧构建静态层 `drawScene` 最大 13.8 ms（基线 7.3 ms），为缓存首次建立的预期代价。
- `bot chats` 全段 span 变长来自 chats 在分页尚在途时提前启动并与并发分页竞争 CLI；总 CLI 时长和仅增 2.5%，M1 仍净降约 20%。
- 请求间隔缩短 6.6%（完成后固定 4 s + 更快采集），意味着单位时间轮询次数约增 7%；按稳态折算 Node CPU/时间约 `1.21x`（P50）/`1.22x`（P95），若严格套用 110% 资源门禁存在超限风险，需 P5 按分钟/进程树实测确认。

### 4.3 进程树 CPU 抽测（各 20 轮 `collect`，独立新进程）

| 指标 | 基线 P50 | 集成 P50 | 比值 P50 | 基线 P95 | 集成 P95 | 比值 P95 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 子进程树 CPU ms/轮（`childCPU`） | 4716.22 | 4005.54 | 0.849 | 4983.16 | 4626.53 | 0.928 |
| 独立进程墙钟 ms/轮（`processMS`） | 2686.59 | 1615.59 | 0.601 | 2962.33 | 1814.12 | 0.612 |

`childCPU` 包含 Node 及其等待的 CLI 后代 user+system 累计，本轮 collect 抽测未上升；但未在 4 s 稳态 auto 下直接测进程树 CPU/分钟，也未覆盖配对 Windows 与整树峰值工作集。

### 4.4 5 倍目标差距与宿主接口依赖

- 验收口径：M1 与 M2 的 P50、P95 均须 ≤ 同机基线 20%。本轮门槛对应：M1 P50 ≤ `391.94 ms`、P95 ≤ `407.50 ms`；M2 P50 ≤ `397.90 ms`、P95 ≤ `414.74 ms`。实际比值约 `80%/82%`，**未达成 5 倍**。
- 关键路径仍是 `orca orchestration worker-list` 的 6 页串行分页（约 1.27–1.34 s 中位 span），单轮 17 次 CLI 至少含 1 次 bot 探测 + 6 页分页；插件侧并发调度已把其余调用重叠，但无法消除宿主按不透明游标逐页返回的固定链。
- 公开 CLI 1.4.301 无合规批量只读接口（详见 [host-batch-gap.md](host-batch-gap.md)，缺口已建 Issue #11）。在宿主提供批量接口前，任何插件侧缓存、猜游标、减页或提前截断均不符合契约，也不能宣称 5 倍达成。

## 5. 遗留风险

1. **5 倍验收依赖宿主**：当前公开 CLI 无法消除串行分页链，本轮及任何插件侧优化都不能达到 ≤20%；需按 Issue #11 向宿主推动批量只读接口，并另行评审接口契约。
2. **Node CPU/分钟门禁风险**：Node CPU/轮 P50 `+12.7%`、P95 `+14.9%`；轮询周期缩短后按分钟折算约 `+21%/+22%`。虽进程树 CPU/collect 抽测下降，但稳态 auto 的进程树 CPU/分钟、10 分钟增长、Windows 峰值工作集未测；若额外门禁严格执行，需要 P5 专项测量或评估轮询节奏。
3. **RSS 尾部分位上升**：P95 由 `171.78` 升至 `188.01 MiB`（`+9.4%`），最大 `189.12` 对基线 `172.96`；未发现泄漏（测试覆盖释放与 16 MiB 像素预算），但需连续稳态观测。
4. **首帧绘制峰值**：首帧建静态层最大 `13.8 ms`（基线 `7.3 ms`），稳态 P50/P95 已下降；高 DPR/GPU 合成/真实桌面下的首屏与缓存回退成本未在本机覆盖。
5. **并发竞争尾部**：`worker-list` span P50/P95 增约 `5%/7%`，`chats` span 增约 `54%/50%`（更早启动但与分页竞争），总 CLI 时长和 `+2.5%`；重载宿主下需观察尾部放大。
6. **验证缺口**：官方 `orca plugin test` 仍缺 declarative 资源；Windows 桌面真实刷新、录屏、高 DPR、GPU 与整树资源未在本轮实测。

## 6. 产物

- 原始脱敏数据与汇总：[p3-base-564937a-auto.jsonl](p3-base-564937a-auto.jsonl)、[p3-base-564937a-summary.json](p3-base-564937a-summary.json)、[p3-main-auto.jsonl](p3-main-auto.jsonl)、[p3-main-summary.json](p3-main-summary.json)、[p3-compare.txt](p3-compare.txt)。
- 进程树 CPU 抽测：[p3-base-564937a-cost.jsonl](p3-base-564937a-cost.jsonl)、[p3-main-cost.jsonl](p3-main-cost.jsonl)、[p3-cost-compare.txt](p3-cost-compare.txt)。
- 前置报告：[perf-collect-report.md](perf-collect-report.md)、[p2-panel-report.md](p2-panel-report.md)、[host-batch-gap.md](host-batch-gap.md)。
