# 事项 42 · P5 Windows 实机与稳态资源验证

日期：2026-12-16（UTC）。候选：`main` `366aafe`（功能代码等同 `fab5558` / P4-R2；`144c8cd`、`366aafe` 仅文档提交）。本文件只记录验证、取证与数据，不修改产品代码，不涉及事项 42。

## 0. 结论摘要

- **Windows 插件更新成功**：`xunserver.bot-office` 从旧候选 `a7a24ec` 更新到 `366aafe`（`resolvedCommit: 366aafefbc79867380f9f4ca60b8149764986ff1`，`contentHash: 7ec601b66a9692d3c51d75e70cb827c13452f8c6310aa9dbd5586b1d1d6d9661`）；宿主返回 `approval: kept`（沿用既有授权，未触发 `approval_required`，未绕过审批）。更新后 `status: running`、`commands: [openOffice]`、`statusBarItems: [office]`、`capabilities: []`，更新后日志只有 `open-office ok`，无快照失败。
- **当前候选 Windows 实机图通过（渲染/内容）**：4 张面板图（1400/900 宽、浅/深主题）、2 张状态栏条带、2 帧动画图均生成成功；面板图与条带均 `themeApplied: true`、`errors: []`，面板图 `settled: true`。实图可见总经理 1、项目经理 5（含像素办公室）、worker 6–7（归属到 xui / 研发平台 / 像素办公室），总经理办公室只有总经理与个人助理、没有项目 worker。900 宽实图高度为 1292 CSS px（宿主拒绝 `--height`）。
- **Windows 实机交互部分完成、部分被会话/权限阻塞**：状态栏入口可见，通过 UI Automation 原生 Invoke 成功触发展开右侧栏并选中 Bot 办公室，日志出现 `open-office ok`，整窗截图为实时数据；右侧栏收起/展开也已触发验证。但 Windows 当前处于断开的会话 2（`Disc`），`SetCursorPos/mouse_event/SendKeys` 失败，且配对客户端缺少 `desktop-control` 权限（`orca computer listApps/listWindows/getAppState` 被拒），因此**物理鼠标点击、悬停 tooltip、第二窗口、切换会话/工作区、60 fps 录屏、桌面面板内 HTML 按钮点击、桌面自动轮询节拍、F2 取消信号透传与 bfcache/可见性实机时序均未验证**，不记为通过。
- **Linux 10 分钟稳态对照（同机，基线 `564937a` 对候选 `366aafe`）**：M1 P50/P95 `2937.79/4094.95 → 2062.78/3357.95 ms`（比值 `0.702/0.820`），M2 P50/P95 `2984.70/4131.10 → 2095.60/3387.60 ms`（比值 `0.702/0.820`），约 1.42x（P50）/1.22x（P95），**远未达到 5 倍验收（要求 ≤0.20）**。
- **资源门禁风险**：Linux 10 分钟进程树 CPU 为 `43.57 → 50.72 CPU 秒/分钟`（比值 `1.164`，超过额外门禁 `≤1.10`）。原因是采集变快导致轮询频率由 `8.59 → 9.74 次/分钟`（`1.134`），单轮 CPU 基本持平（每轮 `5.08 → 5.22 s`，`1.027`）；RSS/进程数均未超 1.10（峰值进程 RSS `0.919`、峰值树 RSS `0.986`、Node RSS P95 `0.944`、进程数 `1.000`）。本轮宿主非隔离（基线运行期间同机有其它项目并发任务，load1 `1.01→11.21`；候选 `6.32→4.20`），比值只作证据，不能替代专用夜间成对验收。
- **反复开关/重启内存趋势**：Linux 真实面板 10 次开关（两端均 10/10 live）Node RSS 升至第 9–10 次后趋稳，候选最终关闭后树 RSS `492.2 MiB` 对基线 `500.0 MiB`、候选最终 Node RSS `175.9` 对基线 `185.0 MiB`，未持续增长且候选低于基线；Windows 10 次 worker restart 后进程树工作集稳定（renderer `798.0→804.0 MiB`，活跃 worker `140.8–142.9 MiB`），无持续增长。10 次内不能证明长期无泄漏。
- **Windows 10 分钟采样**：由于会话断开导致面板自动计时器停滞，采用宿主 `orca plugin shot --panel` 每约 7 秒驱动一轮（共 91 轮，全部 `ok/settled`、`errors: []`）并同时以 WMI 1 秒采样 Orca 进程树；工作集合计 P50/P95/峰值 `2404.6/2953.1/3122.4 MiB`，窗口期观测 CPU 合计 `234.04 s`（`23.39 CPU 秒/分钟`：plugin `18.64 s`、renderer `37.91 s`、main `70.59 s`、gpu `35.52 s`）。此为驱动式测量且 1 秒采样会漏计短命 CLI，不用于与基线直接判门禁。
- **待主人/项目经理决定**：是否继续等宿主按 Issue #11 提供批量只读接口；未达 5 倍与 CPU/分钟超 110% 前不建议发布；剩余实机项需已连接桌面的会话与 `desktop-control` 权限，或由主人现场操作补证；官方 `orca plugin test` 仍需完整 declarative 资源宿主。

## 1. 环境与验证方式

| 项目 | 值 |
| --- | --- |
| Linux 开发宿主 | Linux `6.8.0-151-generic` x86_64，8 vCPU，Node `v24.21.0`，Orca CLI `1.4.301`，Playwright `1.65.1`，Chromium Headless Shell `160.0.8195.19`（1259），900×720、DPR 1、深色、禁 GPU |
| Windows 配对宿主 | `orca environment list` 中环境 `windows`；Orca Desktop Windows，`resources/bin/orca.exe --version` 为 `1.4.308`；部署提交 `366aafe` |
| Windows 会话状态 | `query session` 显示本终端与 Orca 均在会话 2，状态 `Disc`（console 会话 3 为 `Conn`）；`orca computer capabilities` 返回 `orca-computer-use-windows`，但配对客户端未获 `desktop-control`（`listApps/listWindows/getAppState` 返回 `forbidden`） |
| 主机负载 | Linux 非隔离，基线 10 分钟窗口 load1 `1.01→11.21`（其它项目测试并发），候选窗口 `6.32→4.20`；数据仅供证据参考 |
| 新增报告脚本 | `scripts/perf/steady-bench.mjs`（固定时长面板探针/开关循环）、`scripts/perf/steady_measure.py`（`RUSAGE_CHILDREN` + `/proc` 进程树采样汇总） |

Linux 稳态命令（基线副本由 `git archive 564937a` 解包到临时目录）：

```sh
export ORCA_CLI_COMMAND=<orca-cli-path>
export PW=<playwright-index.mjs>
export CHROME_PATH=<chromium-headless-shell-path>
python3 scripts/perf/steady_measure.py --root <baseline-564937a> --mode auto --duration 600 \
  --label p5-base-564937a --out docs/perf/p5-base-564937a-auto.jsonl \
  --summary docs/perf/p5-base-564937a-summary.json
python3 scripts/perf/steady_measure.py --root . --mode auto --duration 600 \
  --label p5-candidate-366aafe --out docs/perf/p5-candidate-366aafe-auto.jsonl \
  --summary docs/perf/p5-candidate-366aafe-summary.json
python3 scripts/perf/steady_measure.py --root <baseline-564937a> --mode toggle --cycles 10 \
  --label p5-base-564937a-toggle --out docs/perf/p5-base-564937a-toggle.jsonl \
  --summary docs/perf/p5-base-564937a-toggle-summary.json
python3 scripts/perf/steady_measure.py --root . --mode toggle --cycles 10 \
  --label p5-candidate-366aafe-toggle --out docs/perf/p5-candidate-366aafe-toggle.jsonl \
  --summary docs/perf/p5-candidate-366aafe-toggle-summary.json
```

## 2. Windows 插件更新

先查询 `orca plugin list --environment windows --json`：插件旧提交为 `a7a24ece129b99d1c1331065330f55c77a902f2f`、状态 running。随后执行宿主支持的更新：

```sh
orca plugin update xunserver.bot-office --environment windows --json
```

- 第一次更新到 `144c8cd9d73a2e95b877724fc324451c754ef442`，宿主返回 `approval: kept`；文档提交推送到 `366aafe` 后再次执行更新，解析到 `366aafefbc79867380f9f4ca60b8149764986ff1`，同样 `approval: kept`，没有出现需要主人重新批准的指纹命令。
- 最终 `orca plugin list --environment windows --json`：`status: running`、`needsReconsent: false`、`execution: trusted-worker`、`capabilities: []`、`commands: [openOffice]`、`statusBarItems: [office]`、`hasWorker: true`。`consentFingerprint` 为当前内容绑定的新指纹，宿主沿用授权；未伪造或绕过批准。
- 更新后插件日志按时间过滤，只有 `open-office ok`（`2026-12-16T16:40:03.899Z`、`16:55:08.866Z`、`17:02:59.808Z` 等），没有快照失败、worker 启动失败或授权错误。旧日志中的 `a7a24ec` 时期失败记录未作为当前候选证据。

## 3. Windows 配对桌面实机验证

### 3.1 实机图与内容核对

| 文件 | 类型/尺寸 | 主题/返回 | 核对结果 |
| --- | --- | --- | --- |
| `shots/p5-candidate-all-light.png` | 面板 1400×1292 | light，`themeApplied: true`，`settled: true`，`errors: []` | 首次截图恰好命中自动刷新中（出现“刷新中…/正在读取”覆盖层），随后重拍为干净实时帧；总经理 1、项目经理 5、worker 6，包含 5 间经理室，无裁切 |
| `shots/p5-candidate-all-dark.png` | 面板 1400×1292 | dark，`themeApplied: true`，`settled: true`，`errors: []` | 实时数据，worker 7（xui 4、研发平台 2、像素办公室 1），5 间经理室齐全，文字无截断 |
| `shots/p5-candidate-narrow-light.png` | 面板 900×1292 | light，`themeApplied: true`，`settled: true`，`errors: []` | 900 宽实图（宿主拒绝 `--height 720`：`--height and --in-place are for an editor shot (--editor)`）；内容完整无横向截断 |
| `shots/p5-candidate-narrow-dark.png` | 面板 900×1292 | dark，`themeApplied: true`，`settled: true`，`errors: []` | 同上，实时数据与双主题外壳正常 |
| `shots/p5-candidate-statusbar-light.png` | 状态栏 2560×24 | light，`themeApplied: true`，`errors: []` | 右侧可见机器人图标 +「办公室」入口（裁剪放大核对） |
| `shots/p5-candidate-statusbar-dark.png` | 状态栏 2560×24 | dark，`themeApplied: true`，`errors: []` | 同上，深色条带配色正常 |
| `shots/p5-candidate-anim-frame1.png` / `frame2.png` | 面板 900×1292 | dark，`themeApplied: true`，`settled: true`，`errors: []` | 两帧相隔约 0.35 s 采集，场景区域（y=110–1280）像素差 `22081 / 1053000`（2.10%），差异框覆盖 x 26–859、y 175–881，证实人物/场景动画在运行 |

内容核对：

- **实时数据**：四张面板图顶栏均为「实时数据」，摘要与房间标题、数据源说明均来自实时快照；抓拍期间 worker 总数在 6–7 间自然变化，经理室数量始终为 5。
- **角色与归属**：总经理办公室只有总经理（已完成、会话 1）和个人助理（助理 1），没有本项目 worker；项目经理为 xui、xunserver、研发平台、像素办公室、yui 共 5 间；worker 只出现在 xui（4）、研发平台（1–2）、像素办公室（1），合计与顶栏 worker 数一致，xunserver/yui 等无 worker 的房间正确显示「暂无 worker」。
- **主题与窄屏**：浅色外壳为浅色面板 chrome、深色外壳为深色 chrome，Canvas 场景均按既定口径保持深色；1400 宽无文字截断，900 宽无横向裁切。900 宽实图高度 1292 CSS px，纵向覆盖末排。
- 图像说明：在断开会话下，`orca plugin shot --window` 整窗截图的 Canvas 合成层可能呈空白色块，但 `--panel` 面板实图完整；验收四图均为 `--panel` 实机图。动画证据为宿主两帧截图像素差，不是 60 fps 录屏。

### 3.2 桌面与面板交互

| 项目 | 执行方式 | 实测结果 | 限制/未验证 |
| --- | --- | --- | --- |
| 状态栏入口可见 | `--status-bar` 实图 + UIA 查询 | 右端机器人图标 +「办公室」，UIA Name 为 `办公室, 像素 Bot 办公室 · 点击展开右侧栏并选中 Bot 办公室`，BoundingRectangle `3385,2056,88,28`（物理像素） | 悬停 tooltip 仅能从 UIA Name/清单 tooltip 文本确认，真实 hover 视觉未验证 |
| 底部状态栏点击直达/展开右栏 | 通过 UIA InvokePattern 调用原生状态栏按钮（非物理鼠标） | 触发后插件日志出现 `open-office ok`（`16:40:03.899Z` 等）；整窗截图显示右侧栏展开并选中「Bot 办公室」；重拍/后续截图显示「实时数据」与实时计数 | 会话 2 已断开，`SetCursorPos/mouse_event` 和 `SendKeys` 均失败；`orca computer` 被 `desktop-control` 权限拒绝，物理指针点击与连击未验证 |
| 右侧栏收起/展开状态点击 | 通过 UIA InvokePattern 调用原生「切换右侧边栏」按钮，再用状态栏入口重新展开 | 收起后面板 Document 从 UIA 树移除，整窗截图确认右栏收起；再次触发状态栏入口后右栏恢复、选中 Bot 办公室并显示实时数据（`statusbar-second-click` 截图顶栏显示「实时数据」） | 同上，均为原生控件 Invoke，不是物理鼠标；连接断开时面板 HTML 计时器/输入出现停滞 |
| 切换会话 / 工作区 | 未执行 | — | 断开会话下无法可靠派发真实输入；UIA 可读取左侧会话/工作区树，但未对当前候选完成实际切换与状态栏入口保持性复核，均记为未验证 |
| 第二窗口 | 未执行 | — | 当前无可用鼠标/快捷键/`orca computer` 窗口控制权限，未验证第二窗口入口与状态栏入口 |
| 手动示例数据切换 | 桌面 HTML 面板按钮未成功触发；改用本地 Playwright 对真实 `src/panel.html` 点击 `#sample-btn` 验证 | 本地真实面板：`实时数据` → `示例数据 · 手动`（示例摘要含「示例数据 手动」与专项 worker，人数与实时不混入）→ 再点击回到 `实时数据`；截图位于临时路径 `<tmp>/p5-shots/local-sample-900x720.png`（未提交） | 宿主拒绝 `orca plugin shot --act`（`shot --act drives components panels only; this panel is html`）；UIA `TogglePattern` 只翻转 provider 状态，未改变 DOM；桌面面板点击未验证 |
| 900×720 实际滚动 | 本地 Playwright 真实面板 900×720 DPR1 深色打开实时快照，执行鼠标滚轮 | `clientHeight 720`、`scrollHeight 968`、最大 `scrollY 248`；滚轮到 `248` 后底部图例可见，`scrollWidth == clientWidth == 900` 无横向溢出，Canvas `862×766` | Windows 桌面当前布局 900 CSS 宽、1292 CSS 高，面板无需纵向滚动（UIA ScrollPattern `VerticallyScrollable: false`）；桌面 900×720 视口滚动未验证 |
| 自动刷新 / 手动刷新 / 示例等 HTML 控件 | UIA/宿主动作探测 | 桌面 UIA 能读到「自动刷新 · 开」「示例数据」「刷新」等控件；但断开会话下面板时间戳停滞超过 2 分钟、按钮一直「刷新中…」，多次观测后确认 HTML 页计时器/IPC 被后台冻结或节流；宿主 `--panel` 截图重新打开/请求后仍可得到 `settled: true` 的实时画面 | 桌面真实自动轮询 4 s 周期、手动刷新、示例切换均不能按真实可见桌面验收；不得据停滞现象断言产品轮询逻辑失败或通过 |
| F2 取消信号透传 / bfcache 与可见性恢复实机行为 | 未执行 | — | 断开会话无法触发可靠页面取消/恢复与观测宿主日志；本地 P4 单测通过仍只覆盖模拟时序，桌面宿主 `signal` 透传与真实 bfcache 时序未验证 |
| 刷新链路 | 日志、面板图、驱动循环与 WMI 观测 | 状态栏日志 `open-office`；`--panel` 图与驱动截图均为实时数据；正常每轮预期 17 次 CLI（1 bot + 1 project + 1 agent + 1 worktree + 6 页 worker-list + 7 chats）；Windows 1 秒 WMI 采样在 91 轮中观测到 392 个不同 CLI PID（短命进程被漏采，不能当作总数） | 未获得 Windows 端逐次 CLI 完整耗时清单；无 60 fps 录屏 |

**物理输入与会话阻塞证据**：`query session` 输出会话 2 `<windows-user> ... Disc`、console 会话 3 `Conn`；PowerShell `SetForegroundWindow/SetCursorPos` 返回失败，`mouse_event` 无效果，`[System.Windows.Forms.SendKeys]::SendWait(' ')` 抛 `Access is denied`。尝试用 UIA 原生 Invoke 可操作 Orca 外壳（右栏开关、状态栏入口），但 HTML 面板控件（示例按钮/自动刷新等）的 UIA 模式不触发 DOM；`orca computer capabilities` 虽报告 Windows provider 的能力，但 paired client 未授予 `desktop-control`，因此无法用 computer-use 补齐。以上如实记录，不将未验证项记为通过。

## 4. Linux 10 分钟稳态资源对照（基线 `564937a` vs 候选 `366aafe`）

方法：`scripts/perf/steady_measure.py` 启动 `steady-bench.mjs`，在真实 `src/panel.html` + 真实 worker handler 与本地 Orca CLI 上以 900×720、DPR 1、深色、禁 GPU 连续自动刷新 600 s；外层用 `RUSAGE_CHILDREN` 统计探针、Chromium 与 CLI 后代总 CPU，`/proc` 每 0.5 s 采样后代 RSS 与进程数；快照内 M1/M2、CLI 次数与耗时按脱敏 JSONL 记录。两份数据各持续 601.8 s / 604.8 s，基线 86 轮、候选 98 轮全部 `live`，每轮 17 次 CLI，5 间经理室，无样例/错误混入。

| 指标 | 基线 `564937a` | 候选 `366aafe` | 候选/基线 | 门禁判断 |
| --- | ---: | ---: | ---: | --- |
| M1 采集 P50 / P95（ms） | 2937.79 / 4094.95 | 2062.78 / 3357.95 | 0.702 / 0.820 | 未达 5 倍（须 ≤0.20） |
| M2 请求→live 双 rAF P50 / P95（ms） | 2984.70 / 4131.10 | 2095.60 / 3387.60 | 0.702 / 0.820 | 未达 5 倍（须 ≤0.20） |
| Node CPU ms/轮 P50 / P95 | 67.85 / 115.61 | 71.16 / 118.04 | 1.049 / 1.021 | ≤1.10 通过 |
| Node RSS MiB P50 / P95 | 230.11 / 252.47 | 230.89 / 238.45 | 1.003 / 0.944 | ≤1.10 通过 |
| 进程树 RSS MiB P50 / P95（快照时） | 793.80 / 815.60 | 774.96 / 801.23 | 0.976 / 0.982 | ≤1.10 通过 |
| 峰值进程树 RSS（MiB） | 1202.57 | 1186.00 | 0.986 | ≤1.10 通过 |
| 峰值单进程 RSS（MiB） | 261.27 | 240.11 | 0.919 | ≤1.10 通过 |
| 最大进程数 | 11 | 11 | 1.000 | ≤1.10 通过 |
| 进程树 CPU（秒/分钟） | 43.57 | 50.72 | **1.164** | **>1.10，超出门禁** |
| 进程树 CPU 总量（秒） | 436.99 | 511.30 | 1.170 | — |
| 每轮摊算 CPU（总 CPU / 轮数，秒） | 5.08 | 5.22 | 1.027 | 单轮基本持平 |
| 轮询频率（次/分钟） | 8.59 | 9.74 | 1.134 | 采集变快导致更频繁轮询 |
| 请求开始间隔 P50 / P95（ms） | 6959.90 / 8111.70 | 6071.20 / 7367.30 | 0.872 / 0.908 | — |
| drawScene 同步耗时 P50 / P95（ms） | 2.00 / 4.10 | 1.10 / 2.10 | 0.550 / 0.512 | 绘制改善 |
| 相邻绘制间隔 P50 / P95（ms） | 100.00 / 100.30 | 100.00 / 100.70 | 1.000 / 1.004 | 动画节奏保持 |
| 快照轮数（live/总） | 86 / 86 | 98 / 98 | 1.140 | 无缺轮 |

分析与判断：

- 候选相对基线 M1/M2 的 P50/P95 约为 `0.70/0.82`，约 1.42x/1.22x 提升；**5 倍目标（≤0.20）未达**，主因仍是宿主每轮 17 次 CLI 中 6 页 `worker-list` 串行分页链，公开 CLI 无合规批量只读接口（Issue #11）。
- 额外资源门禁按“分钟观察负载”计算时，**进程树 CPU/分钟比值为 1.164，超过 110% 门禁**；即使单轮 CPU 基本持平（1.027），采集周期缩短使每分钟轮询从 8.59 增至 9.74 次（1.134）。这与 `docs/architecture-perf.md` 第 5 节的分钟资源门禁风险一致，不能以单轮耗时下降掩盖。
- 内存相关 P50/P95、峰值 RSS、进程数均未超 1.10；内存数据受 GC/共享页统计与宿主负载波动影响。
- 本轮基线运行窗口内同机有其它项目并发测试（load1 升至 11.21），且两份采集顺序执行而非交替 AB/BA；绝对毫秒受负载影响，以上比值只作为当前非隔离证据，不替代第 5.2 节要求的专用宿主、成对交替、每批 ≥30 轮的发布门禁复测。

## 5. 反复打开/关闭与 start/stop 内存趋势

### 5.1 Linux 真实面板 10 次打开/关闭

`steady_measure.py --mode toggle --cycles 10`：每个周期新建页面加载真实 `panel.html`，等待首次 live 后关闭页面，同浏览器进程复用；两端均 10/10 `live`。

| 指标 | 基线 `564937a` | 候选 `366aafe` |
| --- | ---: | ---: |
| 周期数 / 全部 live | 10 / true | 10 / true |
| 打开后进程树 RSS 首→末（峰值，MiB） | 618.7 → 676.0（676.0） | 622.2 → 673.5（675.1） |
| 打开后 Node RSS 首→末（MiB） | 131.6 → 185.0 | 129.3 → 175.9 |
| 关闭后进程树 RSS 首→末（峰值，MiB） | 447.4 → 500.0（502.8） | 444.6 → 492.2（495.7） |
| 页面 JS heap（MiB） | 恒定 9.54 | 恒定 9.54 |
| 全程峰值进程树 RSS（MiB） | 1035.32 | 1011.12 |
| 全程峰值单进程 RSS（MiB） | 186.6 | 179.79 |
| 总墙钟（s） | 30.9 | 23.3 |

- 两端关闭后 RSS 均随周期上升后在第 9–10 轮趋稳（基线 9→10 轮 499.9→500.0；候选 9→10 轮 495.7→492.2），10 次内未呈无界增长；候选最终值与峰值均低于基线。
- 该实验为本地 Playwright 复用浏览器页面的开关，Node RSS 包含探针/协议缓存；10 次观测不足以证明长期无泄漏，也未覆盖 Windows 桌面真实面板挂载/卸载开销。

### 5.2 Windows 插件 worker 10 次重启（start/stop）

在 Windows 端通过内置 CLI `resources/bin/orca.exe plugin restart xunserver.bot-office` 连续重启 10 次，WMI 采样重启前后 Orca 进程树工作集：

| 采样点 | 进程数 | Orca 树总工作集（MiB） | worker 工作集/CPU | renderer 工作集（MiB） | main 工作集（MiB） |
| --- | ---: | ---: | --- | ---: | ---: |
| 第 1 次重启前 | 11 | 1681.4 | 151.0 MiB | 798.0 | 374.2 |
| 第 1 次重启后 | 10 | 1527.7 | 未启动（延迟启动） | 798.4 | 371.1 |
| 第 4 次重启后 | 15 | 2236.2 | PID 13968，140.8 MiB，CPU 0.297 s | 801.1 | 374.3 |
| 第 7 次重启后 | 15 | 2216.0 | PID 20164，142.9 MiB，CPU 0.5 s | 803.5 | 384.0 |
| 第 10 次重启后 | 15 | 2066.4 | PID 29784，141.1 MiB，CPU 0.234 s | 804.0 | 763.1 |

- worker 重启后采用懒启动，部分 1.5 s 采样点尚未出现 worker 进程（plugin 计数 0），出现时工作集稳定在 140.8–142.9 MiB；renderer 从 798.0 到 804.0 MiB（+6 MiB/10 次），main 大多 371–387 MiB（第 10 次瞬态 763.1），无持续增长趋势；未做每次重启后立即触发快照的强制启动对照，也未测物理面板开关。

## 6. Windows 10 分钟稳态采样（断开会话下的宿主驱动）

由于桌面会话 2 断开，右侧栏 HTML 面板的自动计时器停滞（UIA 显示「自动刷新 · 开」但时间戳可超过 2 分钟不变，手动 UI 控件也无法通过真实输入操作），无法在真实可见桌面直接观测 4 s 自动轮询。为取得当前候选在 Windows 主机上的真实插件快照 + 面板渲染负载，使用 Linux 侧循环调用宿主 `orca plugin shot --environment windows --panel office --width 900` 每约 7 s 驱动一轮，同时 Windows 侧 PowerShell 以 1 s 周期通过 WMI `Win32_Process` 采样 Orca.exe 进程树：

- 驱动阶段 600.2 s，共 91 轮；全部 `ok: true`、`settled: true`、`errors: []`，截图尺寸均 900×1292；单轮漂移耗时 P50/P95 `0.88/1.23 s`，启动间隔 P50/P95 `6.99/7.25 s`，实际轮询力度约 9.1 次/分钟。
- WMI 共 572 个采样点（600.3 s）：Orca 进程树存活进程数峰值 15；当前存活进程工作集合计 min/P50/P95/峰值 = `1905.0 / 2404.6 / 2953.1 / 3122.4 MiB`；单进程峰值工作集 `1081 MiB`（gpu）。
- 窗口期观测 CPU 增量合计 `234.04 s`（约 `23.39 CPU 秒/分钟`）：plugin `18.64 s`、renderer `37.91 s`、main `70.59 s`、gpu `35.52 s`，其余为 other/短命 CLI 观测值。1 s WMI 采样对 91×17 次短命 CLI 进程只能捕获部分（观测到 392 个不同 CLI PID），因此总 CPU 是下限估计，不能当作完整进程树 CPU。
- 该结果用于证明当前候选在 Windows 端可连续 10 分钟完成实时快照与面板渲染且无错误；因驱动方式额外包含截图捕获、且自动轮询在原会话被节流，**不与 Linux 基线/候选比值混用，不据此判 5 倍或资源门禁通过**。真正的 Windows 自然自动轮询 10 分钟对照需要在已连接可见桌面重测；本轮未重新安装旧基线插件到桌面，以免扰动已授权的 `xunserver.bot-office` 安装，基线仅用 Linux 同机对照。

## 7. 产物、阻挡与下一步

### 7.1 本轮新增产物

- 新实机图：`shots/p5-candidate-all-{light,dark}.png`、`shots/p5-candidate-narrow-{light,dark}.png`、`shots/p5-candidate-statusbar-{light,dark}.png`、`shots/p5-candidate-anim-frame{1,2}.png`（均为当前候选 `366aafe` 的 Windows 配对宿主证据；未覆盖旧 `office-*`、`c42-*` 历史证据）。
- 数据与报告：`docs/perf/p5-base-564937a-{auto.jsonl,summary.json}`、`docs/perf/p5-base-564937a-toggle.{jsonl,summary.json}`、`docs/perf/p5-candidate-366aafe-{auto.jsonl,summary.json}`、`docs/perf/p5-candidate-366aafe-toggle.{jsonl,summary.json}`、`docs/perf/p5-compare.txt`、`docs/perf/p5-windows-summary.json`、本文件；报告脚本 `scripts/perf/steady-bench.mjs`、`scripts/perf/steady_measure.py`。
- 临时证据（未提交）：Windows 整窗截图/本地 900×720 滚动与示例切换截图位于 `<tmp>/p5-shots/`；Windows 采样 CSV 位于 Windows 临时目录 `p5win_cand366-steady.csv`、`p5win_cand366-toggle.csv`。

### 7.2 未覆盖/阻塞清单（均不记为通过）

1. Windows 物理鼠标真实点击（状态栏、右栏收起/展开、重复点击）、悬停 tooltip 视觉、切换会话/工作区、第二窗口、桌面 900×720 实际滚动、桌面示例手动切换与手动刷新：会话 2 断开导致输入注入失败，`orca computer` 无 `desktop-control` 权限，需已连接桌面会话或主人现场操作补证。
2. Windows 桌面真实 4 s 自动刷新节拍、F2 面板取消信号在桌面宿主的真实透传、bfcache/可见性恢复实机时序、真实高 DPR/GPU 合成：断开会话下自动计时器停滞，未测得可信实机行为；本地单测通过不能替代实机。
3. Windows 自然自动 10 分钟稳态与基线桌面重装对照：本轮采用宿主驱动式 10 分钟采样；基线未在 Windows 桌面重装，无法做同桌面绝对对照。
4. 官方 `orca plugin test . --json` 仍缺 `<orca-resources>/plugins/declarative/orca-test-register.mjs`（环境资源阻塞，非插件断言失败）；需要具备完整 declarative 测试资源的宿主复测。
5. 5 倍验收与发布：M1/M2 未达 5 倍，Linux 进程树 CPU/分钟额外门禁为 `1.164 > 1.10`；需先决定 Issue #11 宿主批量只读接口，并在专用夜间宿主执行架构文档第 5.2 节的交替 AB/BA、≥30 轮/批复测，再评估发布。

### 7.3 建议下一步

1. 项目经理向主人汇报：当前候选 `366aafe` 已在 Windows 更新并通过四图/实时数据渲染验证，但 5 倍仍受宿主批量接口阻塞，且分钟 CPU 资源门禁未通过；不直接发布，先由主人决定是否推动 Issue #11 及是否接受兼容优化分阶段交付。
2. 若继续实机验收：安排已连接且授予 `desktop-control` 的 Windows 桌面会话，补物理点击/悬停/切换会话与工作区/第二窗口/900×720 滚动/录制 ≥60 fps 及 F2、bfcache、自然自动轮询 10 分钟对照；同时按需在桌面重装同 SHA 基线做同法对照。
3. 在专用、隔离且同负载的 Linux 宿主上重跑本报告的 10 分钟稳态与开关内存流程（含交替基线/候选批次），闭合非隔离负载导致的比值不确定性；资源脚本与数据格式可直接复用 `scripts/perf/steady_*`。
