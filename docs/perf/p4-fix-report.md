# 事项 42 评审问题修复报告（P4 · `fix/perf-r1`）

日期：2026-12-16。修复基线：`main` `53ec388`（集成 P1/P2 与 P3 文档）。修复分支：`fix/perf-r1`。全部修复仅改本分支，未触碰 `perf-*` 工作区，未直接写事项 42。

> 状态说明：本文件第 0–5 节为 P4-R1（`fix/perf-r1`，合入 `main` `36bbe77`）首次修复的历史记录；当前最终候选为 `main` `fab5558`（P4-R2，`fix/perf-r2`），最终测试、校验、性能 sanity 与遗留项以第 6 节及 README「当前候选验证记录」为准。

## 0. 结论摘要

1. 评审问题单 #12 的 F1–F7、T-03 与低风险基准脚本/文档问题共 10 项已逐项修复并补充回归测试；先提交失败测试（`af7c962`），再按组提交修复。
2. 本地等价测试 `133/133` 通过（原 123 + 新增 10），0 失败/0 跳过；`orca plugin validate . --json`、`orca plugin check . --json` 退出 0；官方 `orca plugin test . --json` 仍因本机缺 declarative 测试资源退出 1（环境阻塞，非断言失败）。
3. 同机成对 21 轮 `auto` 复测：相对基线 `564937a`，M1 P50/P95 `2769.52/3255.17 ms → 1614.87/3055.13 ms`（比值 `0.583/0.939`），M2 P50/P95 `2801.90/3295.40 ms → 1647.00/3098.10 ms`（比值 `0.588/0.940`），M1/M2 均未退化；21/21 `live`、5 间经理室、每轮 17 次 CLI、峰值并发 4 一致。**5 倍目标仍未达成**（仍由宿主 6 页串行 `worker-list` 与无合规批量只读接口决定，Issue #11），本次未做违规优化，也不宣称达成。
4. 仍需复验：Windows 配对桌面真实刷新/录屏/状态栏物理点击与四张实机图、真实高 DPR/GPU 合成、官方 `orca plugin test` 完整资源宿主、10 分钟稳态进程树 CPU/分钟与峰值内存（本轮观察到按分钟折算 Node CPU 约 1.17x、RSS P95 1.184x，门禁风险未闭合）。

## 1. 提交记录

| 提交 | 内容 |
| --- | --- |
| `af7c962` | `test: 补充 P4 修复项的失败回归用例 (F1-F7/T-03)` |
| `951fe98` | `fix: 统一合流键与采集环境解析并脱敏运行日志 (F1/F7)` |
| `a415ffa` | `fix: 回收多层 detached 后代并清理采集异常路径 (F3/F4)` |
| `631cb41` | `fix: 面板请求接线 AbortSignal 并保留示例失败语义 (F2/T-03)` |
| `ce6d66e` | `fix: 监听 DPR 变化并在帧异常后继续排帧 (F5/F6)` |
| 文档提交（本文件所在提交） | 基准脚本拦截、文档脱敏、P2/P3 报告更正、README 当前候选证据与 P4 复测数据 |

## 2. 逐项修复

### F1（中）worker 合流键与采集参数解析不一致

- 根因：`resolveTargetKey` 把 `context.env` 与 `target/targetId` 纳入合流键，但 `resolveCollectOptions` 漏掉 `context.env`；`collectSnapshot` 只消费 `environment`（公开 CLI 仅有 `--environment`），`target/targetId` 不参与实际采集，导致仅按 `targetId` 区分的请求被拆成多次采集却都读本机/同一环境。
- 修复：统一为 `resolveEnvironment`/`resolveScopeKey`/`resolveCollectOptions` 共享解析：`input.environment/input.env/context.environment/context.env/defaults.environment` 与 `ORCA_BOT_OFFICE_ENVIRONMENT` 回退语义和 collector 一致；合流键改为 `mode|local` 或 `mode|env:<environment>`，不再按不受支持的 `target/targetId` 分组；移除向 collector 传递未消费的 `target/targetId`。
- 提交：`951fe98`。
- 测试：新增 `office.snapshot forwards context.env to collection and coalesces by resolved environment only`（含 `context.env` 转发、同环境合流、不同环境隔离、`targetId/target` only 合并不拆键）与 `office.snapshot honors context.signal cancellation for subscribers`；既有 `input.signal` 合流测试继续通过。
- 剩余风险：若后续宿主提供按 `targetId` 选目标的公开 CLI，需要同时扩展 collector 消费逻辑与合流键，并补对应多目标隔离测试。

### F2（中）面板丢弃旧请求未取消宿主/worker 请求

- 根因：`panel.js` 的 `invalidateActiveRequest` 仅清 timer/标记 done，`requestSnapshot` 只传 `{ timeoutMs }`，未创建/传递 `AbortSignal`；P1 的“最后订阅退出才取消”无法从面板触发。经查宿主公开类型说明 `PluginRequestOptions = { signal?: AbortSignal; timeoutMs?: number }`（CLI 包内 `type` 文档），支持 signal。
- 修复：每次请求创建 `AbortController` 并把 `signal` 传入 `orca.plugin.request`（环境无 `AbortController` 时安全降级不传）；在刷新/新请求接管、模式切换、本地 12 s 超时（先 reject timeout 错误再 abort，保证走 1 s 重试语义）、`pagehide`/`beforeunload` 卸载时 abort；面板无独立 stop hook，卸载路径由 pagehide/beforeunload 承担。
- 提交：`631cb41`。
- 测试：新增 `panel passes AbortSignal and aborts on refresh, mode switch, timeout and pagehide` 与 `panel AbortSignal cancels shared worker collection through the real handler`（以真实 `createOfficeSnapshotHandler` 桥接 `options.signal` 作为 `context.signal`，验证面板切换示例时旧订阅取消传到 collector `signal.aborted=true`，剩余订阅不误取消）。
- 剩余风险：真实宿主桥接是否始终把 `request(..., {signal})` 的取消映射为 worker `context.signal` 需在 Orca Desktop 实机复验；未验证的宿主若只本地拒绝而不转发取消，worker 仍会在采集预算内自行收敛。

### F3（低）多层 detached 后代在中间进程退出后无法回收

- 根因：仅按顶层 PID 进程组与 `/proc/<pid>/task/*/children` 递归扫描；中间 detached 进程退出后孙进程被重新挂到 init，脱离进程组与祖先链。
- 修复：每次 `runOrcaJson` 为子进程环境注入唯一 `ORCA_BOT_OFFICE_REAP_TOKEN`；POSIX 超时/取消时组合“进程组 SIGKILL + 祖先递归后代 + Linux `/proc/*/environ` 标记扫描”重复 3 轮，并在 15 ms/80 ms 后再做延迟清扫（timer `unref`），覆盖处理窗口内新派生的后代；Windows 保持 `taskkill /T /F`。
- 提交：`a415ffa`。
- 测试：新增 `runOrcaJson reaps detached descendants after an intermediate process exits`（顶层派生 detached 中间进程，中间进程派生 detached 孙进程后立即退出，顶层保持到超时；断言孙进程被回收）。
- 剩余风险：环境标记扫描仅 Linux `/proc` 可用，macOS 等非 Linux POSIX 仍退回进程组+递归后代；显式清空继承环境的后代或跨用户进程无法保证回收，文档不再宣称任何场景绝对回收整树。

### F4（低）collectSnapshot 异常路径未 abort/未拒绝 queued

- 根因：`collectSnapshot` 的 `finally` 只清预算 timer、移除监听并 `queue.dispose()`；`dispose()` 未拒绝排队项，controller 未 abort，且 `showsPromise` 等内部 Promise 在提前抛错时可能产生未处理拒绝。
- 修复：跟踪创建的内部 Promise，`finally` 中先挂接拒绝兜底；若 controller 未 abort 则 `controller.abort(createAbortError('采集结束'))`；`queue.dispose` 标记停止、以错误结果拒绝所有 queued 项并移除 abort 监听。
- 提交：`a415ffa`。
- 测试：新增 `collectSnapshot aborts in-flight work and stops queued tasks when processing throws`（处理阶段 Proxy getter 抛错时，验证在途请求 signal 被 abort、排队 chats 不再启动且无未处理拒绝）。
- 剩余风险：外部 `run` 实现若忽略传入 signal，仍无法强制中止其自定义 promise；真实 CLI 路径由 `runOrcaJson` signal/超时保证。

### F5（低）DPR 变化缺少自动监听

- 根因：`scene.js` 仅在显式 `resize()`/ResizeObserver（content-box）/快照更新时重算；DPR 变化但 CSS 尺寸不变时缓存与画布背衬不更新。
- 修复：`start()` 注册 `matchMedia('(resolution: <dppx>dppx)')` 的 `change` 监听并在变化后按新 DPR 重新注册；额外监听 `window resize` 作为 DPR 变化兜底；DPR 实际变化时重算画布背衬并 `requestDraw(true)`（全局签名含画布尺寸，触发层缓存重建）；`stop()` 移除监听。
- 提交：`ce6d66e`。
- 测试：新增 `scene listens for devicePixelRatio changes and invalidates caches automatically`（模拟 matchMedia 变化事件：DPR 1→2→1 画布尺寸与全部层重建正确，`stop()` 后监听数归零）；原有手动 `resize()+render()` DPR 失效测试保留。
- 剩余风险：浏览器对 `resolution` 媒体查询 `change` 事件的支持差异；真实多显示器/高 DPR/GPU 合成仍需 Windows 实机复验。

### F6（低）rAF 帧回调无 try/finally，单次绘制异常停动画

- 根因：`onFrame` 在 `drawNow()` 之后才重新 `requestAnimationFrame`，绘制抛错导致循环中断。
- 修复：`onFrame` 使用 `try/catch/finally`，异常计入 `frameErrors` 并始终在 `finally` 中满足条件时重新排帧；无 rAF 回退 `onFallbackTick` 同样捕获异常；`getRenderStats` 暴露 `frameErrors`。
- 提交：`ce6d66e`。
- 测试：新增 `rAF frame callback keeps scheduling after a draw exception`（首帧抛错后仍保持 pending rAF，后续帧正常绘制）。
- 剩余风险：异常被捕获而不打印，便于动画持续但依赖 `frameErrors` 诊断；若每帧持续抛错会按 10 Hz 重试，不会无限同一帧递归。

### F7（低）运行日志堆栈与文档/汇总本机信息

- 根因：`worker.mjs` 失败日志记录 `error.stack`；`docs/perf` 报告、汇总 JSON、视觉对照 JSON 与 README 含本机用户目录绝对路径与内网环境地址；P3 报告脱敏表述与汇总含 `root` 路径不符。
- 修复：worker 日志改为单行“错误类别 + 消息（截断 240 字符）”，不输出堆栈/路径行；`panel-bench.mjs` 与 `visual-parity.mjs` 输出相对路径，已有汇总 JSON 的 `root`/`baseline`/`candidate` 改为 `.`/占位符；README 与 `docs/perf` 报告中的本机绝对路径改为相对路径或 `<tmp>`/`<orca-cli-path>`/`<playwright-index.mjs>`/`<chromium-headless-shell-path>`/`<orca-resources>/<paired-environment>` 占位符；修正 P3 报告脱敏表述。
- 提交：`951fe98`（日志）与本文件所在文档提交。
- 测试：新增 `worker failure log keeps error category and sanitized message without stack frames`；文末记录文档与汇总扫描结果。
- 剩余风险：错误 `message` 本身由采集/CLI 层清洗并截断，若未来自定义错误消息携带敏感路径需在来源继续脱敏。

### T-03（低）示例模式失败误报实时失败/过期

- 根因：`panel.js` 的 `sourceInfo`/`updatedText`/`renderNotices` 只按快照 `source==='error'` 分支，未区分当前 `state.mode==='sample'`；此前存在 `lastLiveSuccessAt` 时误显示“实时读取失败 · 画面已过期”“上次实时成功 HH:MM:SS”，并隐藏示例提示。
- 修复：示例模式（含失败与 `source:'error'` 快照）保持 `tone: 'sample'`，徽标为“示例数据 · 读取失败”，时间文案“示例数据 · 读取失败”，错误提示前缀“示例数据读取失败”，示例提示保持可见，不显示过期提示/不误报实时失败；摘要保留“示例数据 手动”标记；画布空态示例失败显示“示例数据读取失败”而非实时失败。实时模式失败/过期行为保持。
- 提交：`631cb41`。
- 测试：新增 `sample failure after live success keeps sample identity and never reports live staleness`（覆盖请求拒绝与 `source:'error', mode:'sample'` 两种快照，前置已有 live 成功；校验徽标/摘要/提示/画布文案均不出现实时失败或过期）。
- 剩余风险：示例失败仍沿用此前语义展示错误快照（不混入实时统计）；未改变示例源真实失败产生方式。

### 低风险：基准脚本拦截非法样本与报告数据更正

- 修复：
  - `docs/perf/compare.py`：拒绝非 `live` 的 M1 行（失败/示例）、缺失数值或非法调用记录；M2 要求 `requests`/`ready` 等长且非空、每条 `ready` 为 `live`；拒绝基线/候选轮次不一致、单边缺 M2、M1 行数与 M2 配对轮次不一致；去掉 `min(len(requests), len(ready))` 静默截断。
  - `scripts/perf/panel-bench.mjs`：按模式校验样本完整性（collect/auto/open 的 resource/browser 行数、`requests` 与 `ready` 配对等长、全部 `live`、资源行 `source==='live'`、auto 单汇总页配对轮次等于 rounds、open 轮次等于 rounds）；不合法输出打印原因并退出 2；汇总 `root` 写相对路径。
  - `docs/perf/p3-integration-report.md`：修正“29 项原面板/场景测试”为原 23 项（合并后 31 = 23 + 8），修正脱敏表述并替换路径；`docs/perf/p2-panel-report.md`：像素差异位置更正为总经理（GM）办公桌阴影半透明合成位置（非溢出木纹）。
- 测试/验证（负向样本临时文件，不写入仓库）：
  - `compare.py` 对 `sample` 来源返回退出 1：`M2 row 1 ready 1 source='sample' is not live`；对未配对返回退出 1：`2 requests but 1 ready samples (unpaired)`；轮次不一致返回退出 1：`collect round mismatch...`；坏 JSON 返回退出 1。
  - `panel-bench.mjs` 用临时 probe 输出验证：非法页来源/未配对/资源 `error`/轮次不足均退出 2 并给出对应行错误；合法样本退出 0 且汇总 `root` 为相对路径。
  - 既有 P1/P2/P3 JSONL 重新通过 `compare.py`，P3 对比输出与已提交 `docs/perf/p3-compare.txt` 逐字一致。
- 剩余风险：未来若扩展 probe 行结构需同步更新脚本白名单/校验；脚本拦截不会自动修复已存在的坏数据，需要重新采样。

## 3. 校验结果

| 检查 | 命令 | 退出码 | 结果 |
| --- | --- | ---: | --- |
| 本地等价测试 | `node .orca/tools/x/y/z/cli/index.js plugin test . --json` | 0 | `133/133` 通过（`office-data.test.ts` 68 + `orca-ui-cli.test.ts` 29 + `panel.test.ts` 36），0 失败/0 跳过 |
| 清单校验 | `orca plugin validate . --json` | 0 | `ok:true`、`valid:true`、`errors:[]`、`capabilities:[]` |
| 插件检查 | `orca plugin check . --json` | 0 | `ok:true`、`valid:true`、`errors:[]` |
| 官方插件测试 | `orca plugin test . --json` | 1 | 环境阻塞：缺 `<orca-resources>/plugins/declarative/orca-test-register.mjs`（`ERR_MODULE_NOT_FOUND`，3 个测试文件未加载；非断言失败） |
| 基准脚本语法 | `node --check scripts/perf/panel-bench.mjs`、`node --check scripts/perf/visual-parity.mjs`、`python3 -m py_compile docs/perf/compare.py` | 0 | 通过（临时 `__pycache__` 已清理） |

## 4. 同机成对性能复测（21 轮 auto）

环境：Linux `6.8.0-151-generic` x86_64，Node `v24.21.0`，Orca CLI `1.4.301`，Playwright 1.65.1 + Chromium Headless Shell 160.0.8195.19，900×720、DPR 1、深色、禁 GPU；真实 worker handler 与 CLI。

```sh
git archive 564937a | tar -x -C <tmp>/d3-base-564937a
export ORCA_CLI_COMMAND=<orca-cli-path>
export PW=<playwright-index.mjs>
export CHROME_PATH=<chromium-headless-shell-path>
node scripts/perf/panel-bench.mjs --root <tmp>/d3-base-564937a \
  --out docs/perf --label p4-base-564937a --rounds 21 --modes auto
node scripts/perf/panel-bench.mjs --root . \
  --out docs/perf --label p4-fix-r1 --rounds 21 --modes auto
python3 docs/perf/compare.py docs/perf/p4-base-564937a-auto.jsonl docs/perf/p4-fix-r1-auto.jsonl
```

| 指标（ms） | 基线 P50 | 候选 P50 | 比值 P50 | 基线 P95 | 候选 P95 | 比值 P95 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| M1 `collectSnapshot` | 2769.52 | 1614.87 | 0.583 | 3255.17 | 3055.13 | 0.939 |
| M2 请求→live 双 rAF | 2801.90 | 1647.00 | 0.588 | 3295.40 | 3098.10 | 0.940 |
| 导航→首份 live（n=1） | 2895.80 | 2404.40 | 0.830 | — | — | — |
| Node CPU ms/轮 | 63.06 | 61.24 | 0.971 | 114.51 | 110.86 | 0.968 |
| Node RSS MiB | 164.01 | 169.43 | 1.033 | 178.54 | 211.35 | 1.184 |
| 绘制 `drawScene` 同步 | 1.80 | 1.10 | 0.611 | 3.10 | 2.50 | 0.806 |
| 相邻请求开始间隔 | 6780.30 | 5605.90 | 0.827 | 7266.20 | 7074.70 | 0.974 |

- 不变量核对：两端均 21/21 `live`、5 间经理室、每轮 17 次 CLI（`bot list` 1 + `project list` 1 + `agent list` 1 + `worktree ps` 1 + `worker-list` 6 页 + `bot chats` 7）、峰值并发 4；基线实时计数出现 `(1,0,0,1,0)`×15 与 `(1,0,3,1,0)`×6，候选为 `(1,0,3,1,0)`×21（真实数据自然变化，房间数不变）；M2 配对 21/21 无缺配。
- 结论：修复候选 M1/M2 的 P50/P95 均低于同机基线，无性能回归；**5 倍验收仍未达**（比值远高于 0.200 门槛），主因仍是宿主 6 页串行不透明游标分页且无公开合规批量只读接口（Issue #11），不重复展开 P3 已确认结论。
- 资源观察：本轮请求间隔缩短约 17%，按分钟折算 Node CPU 约 1.17x（轮内 CPU 基本持平）；RSS P95 高于基线但波动较大；稳态 10 分钟进程树 CPU/分钟与内存仍需 P5 专项实测。

## 5. 遗留与复验清单

1. **宿主接口阻塞**：5 倍目标需宿主按 `docs/perf/host-batch-gap.md` 提供合规批量只读接口（Issue #11），本轮不宣称性能验收通过。
2. **官方测试资源阻塞**：`orca plugin test . --json` 需在含 declarative 测试资源的宿主重新运行。
3. **实机与资源待验**：Windows 配对桌面真实插件刷新、录屏、状态栏物理点击与四张实机图（当前候选必须重测，不能沿用旧候选 `a7a24ec` 证据）、真实高 DPR/GPU、Window/Linux 10 分钟稳态进程树 CPU/分钟与峰值内存；F2 的真实宿主取消透传需在桌面桥接复验。
4. **原评审/独立测试复验建议**：F1/F2/F3/F4/F5/F6/F7、T-03 与低风险脚本拦截项均建议按原复现步骤复验；F3 非 Linux POSIX 与清空环境变量的极端后代已如实收窄承诺，F2 剩余风险为宿主取消透传。
5. **产物**：`docs/perf/p4-base-564937a-{auto.jsonl,summary.json}`、`docs/perf/p4-fix-r1-{auto.jsonl,summary.json}`、`docs/perf/p4-compare.txt`。README 已补充当前候选验证记录与历史 Windows 证据区分。

## 6. 二次复验修复记录（P4-R2 · `fix/perf-r2`）

日期：2026-12-16。基线：`main` `36bbe77`。分支：`fix/perf-r2`（先失败测试再修复）。提交：`af20edd`（失败测试）、`4bd13ea`（F4 残留）、`12ef4cb`（bfcache 恢复）、`c0dfb37`（文档/夹具脱敏）、本文件所在文档提交。

### 6.1 F4 残留：内部 Promise 拒绝兜底仅在 finally 挂接

- 根因：`collectSnapshot` 的 `trackPromise` 只把 Promise 记入列表，`catch` 直到 `finally` 才挂接；当 `showsPromise`/`workerPromise` 提前 rejection 而 `bot list` 等慢源仍 pending、主流程停在 `await botsResultPromise` 时，未处理拒绝触发 `unhandledRejection` 导致 Node 退出 1。
- 修复：`trackPromise` 创建时立即 `Promise.resolve(promise).catch(() => {})` 处理拒绝，同时返回原始 Promise，等待方仍能收到真实错误；`finally` 中原延迟挂接逻辑移除。
- 测试：新增 `collectSnapshot attaches internal rejection handling immediately while a slow source is pending`，覆盖 worker Promise 提前拒绝与 `showsPromise` 过滤提前拒绝两种时序（`bot list` 延迟 250 ms），断言捕获到真实错误且无 `unhandledRejection`。
- 复现脚本实测：`node <tmp>/review_f4_unhandled_nolistener.mjs` 输出 `CAUGHT worker getter boom` / `DONE`，退出 0；`node <tmp>/p4-f4-early-nolistener.mjs` 输出 `{"error":"Error: worker getter late boom","unhandled":[],"rejections":[]}`，退出 0。
- 剩余风险：后续新增内部 Promise 必须继续经 `trackPromise` 创建或自行挂接拒绝处理；外部注入的自定义 `run` 若忽略 signal 仍由原有预算/超时收敛。

### 6.2 bfcache 恢复无轮询重启

- 根因：`pagehide` 会清轮询定时器并取消在途请求，但缺少 `pageshow` 监听；恢复后 `pollDueAt` 为 null，`visibilitychange` 旧逻辑直接返回，自动轮询不再启动。
- 修复：新增 `resumePolling` 供可见性恢复使用（auto 且 `mode==='auto'`、无在途请求；`pollDueAt===null` 立即补查，到期则清旧定时器后补查，未到期保持原计时）；新增 `pageshow` 监听，仅处理 `event.persisted===true`，隐藏时等待可见性恢复，自动关闭/示例模式不请求，并用活动请求判断避免与 `visibilitychange`/重复事件造成双重请求。
- 测试：新增 `bfcache pageshow and visibility restore resume polling without duplicates`，覆盖非 persisted pageshow 忽略、pagehide 清计时、persisted 恢复立即请求、恢复后不重复请求且重新按 4 s 周期轮询、隐藏态 bfcache 恢复等待可见后只请求一次。
- 剩余风险：测试为模拟事件，真实浏览器 bfcache 恢复时序与 Windows 桌面端行为仍需实机复验。

### 6.3 历史文档/测试夹具残留本机路径与内网地址

- 修复：`docs/requirements.md` 仓库路径改为 `<repo>`；`docs/architecture.md` 的 CLI 路径改为 `<orca-cli-path>`、缺失测试资源路径改为 `<orca-resources>/plugins/declarative/orca-test-register.mjs`；`docs/architecture-display.md` 同资源占位符；`src/office-data.test.ts` 夹具中的用户目录路径统一改为 `/workspace/...`，内网地址改为 `remote-host-a`/`remote-host-b`，断言同步更新且语义不变。
- 扫描：对 `docs/`、`README.md`、`src/`、`scripts/`、`assets/`、`orca-plugin.json` 全量检索本机用户目录路径、临时目录绝对路径前缀与内网地址均无残留；运行时程序代码无本机路径默认值需要保留。
- 提交：`c0dfb37`。

### 6.4 校验与性能 sanity

| 检查 | 命令 | 退出码 | 结果 |
| --- | --- | ---: | --- |
| 本地等价测试 | `node .orca/tools/x/y/z/cli/index.js plugin test . --json` | 0 | `135/135` 通过（`office-data.test.ts` 69 + `orca-ui-cli.test.ts` 29 + `panel.test.ts` 37），0 失败/0 跳过 |
| 清单校验 | `orca plugin validate . --json` | 0 | `ok:true`、`valid:true`、`errors:[]`、`capabilities:[]` |
| 插件检查 | `orca plugin check . --json` | 0 | `ok:true`、`valid:true`、`errors:[]` |
| 官方插件测试 | `orca plugin test . --json` | 1 | 环境阻塞：缺 `<orca-resources>/plugins/declarative/orca-test-register.mjs`（`ERR_MODULE_NOT_FOUND`，非断言失败） |

同机成对 21 轮 `auto` sanity（基线 `564937a` vs `fix/perf-r2`，环境同 P4）：

| 指标（ms） | 基线 P50 | 候选 P50 | 比值 P50 | 基线 P95 | 候选 P95 | 比值 P95 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| M1 `collectSnapshot` | 1956.00 | 1870.40 | 0.956 | 2055.14 | 2065.84 | 1.005 |
| M2 请求→live 双 rAF | 1983.10 | 1902.30 | 0.959 | 2090.50 | 2095.20 | 1.002 |
| Node CPU ms/轮 | 49.67 | 68.03 | 1.370 | 65.44 | 97.25 | 1.486 |
| Node RSS MiB | 166.05 | 168.44 | 1.014 | 182.10 | 212.27 | 1.166 |
| 请求开始间隔 | 5962.60 | 5872.10 | 0.985 | 6061.00 | 6071.70 | 1.002 |

- 不变量：两端 21/21 `live`、5 间经理室、每轮 17 次 CLI、峰值并发 4，逐房计数均 `(1,0,3,1,0)`×21，M2 配对 21/21 无缺配；数据保存在 `docs/perf/p4r2-base-564937a-auto.jsonl`、`docs/perf/p4r2-fix-auto.jsonl` 与对应汇总、`docs/perf/p4r2-compare.txt`。
- 结论：M1/M2 P50 约降 4%，P95 与基线相差 ≤0.5%，F4 与 bfcache 修复未见性能退化迹象；CPU/RSS 本批波动较大（候选折算分钟 CPU 仍偏高），10 分钟稳态资源门禁风险保持待验；5 倍目标仍未达，口径未变（宿主 Issue #11）。
- 遗留：官方测试需完整资源宿主；Windows 配对桌面真实刷新/录屏/状态栏点击/四张实机图、真实高 DPR/GPU、10 分钟稳态进程树 CPU/分钟与内存待验；建议原评审/独立测试复验 F4 两个复现脚本、bfcache 恢复与文档/夹具残留扫描。
