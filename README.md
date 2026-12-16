# 像素 Bot 办公室（orca-bot-office）

以像素动画风格展示 Orca 当前 bot 组织架构的 Orca 插件：总经理在独立办公室，每个项目经理 bot 各有一间带项目招牌与经理名牌的项目办公室，办公室内的像素小人物代表该项目的 worker。数据来自当前 Orca 宿主的实时状态。

需求与已确认口径见 [docs/requirements.md](docs/requirements.md)，架构、直接归属契约、任务与验收映射见 [docs/architecture.md](docs/architecture.md)。
本轮性能规划、实测基线与 5 倍验收口径见 [docs/architecture-perf.md](docs/architecture-perf.md)。

## 画面与交互

- **总经理办公室**：招牌「总经理办公室」，总经理像素人物坐在带大屏看板的办公桌后（待机呼吸 / 打字 / 看板气泡），配全景城市窗户、窗帘、书架、绿植、地毯、霓虹 ORCA 标识；右侧为个人助理等其他 bot 工位。总经理专项工位只画可证实的直属人员，无法确认归属的 worker 不进入任何房间或专项工位。
- **项目经理办公室**（每位项目经理一间，自动随项目经理 bot 增减）：
  - 门牌招牌显示「项目名 项目经理」、经理状态与 worker 统计。
  - 经理桌正面的经理名牌显示「项目名 经理」，经理人物坐在电脑前，带独立配色、门牌图标、白板、挂钟、窗户、绿植、咖啡角。
  - 多组工位 + 开放走动区：工作中 worker 在工位打字并冒出代码气泡；等待/需关注 worker 在走道徘徊并冒「!」警示气泡；空闲 worker 走动/喝咖啡；已完成 worker 慢走、休息或咖啡角打盹（`z` 气泡）；未知状态单独标注，不回落为空闲。
  - 可见人物数由实际工位决定，超出部分显示「另有 N 位 worker」，可见人数 + 未展开人数 = 实际人数；确认无 worker 时显示「暂无 worker」，人数无法核定时显示未知而非 0。
- **公共走廊**：电梯、天花板灯、地毯、提示牌与一只来回走动的像素猫。
- **顶部状态栏 / 控制**：实时 / 部分实时 / 示例 / 错误来源徽标、最近更新时间、刷新按钮、自动刷新开关、示例数据手动切换；摘要条展示总经理、项目经理、worker 总数及各状态数量。数据每 4 秒轮询、12 秒请求超时并重试；采集端设 10 秒整体时间预算，同一模式请求单飞复用，避免超时重试叠加，正常读取变化在 30 秒内反映。
- **状态提示**：读取失败时显示原因；保留旧画面会标明过期与上次实时成功时间；示例数据只能手动切换，全程醒目标识（含切换后的加载阶段），不混入真实统计。
- **主题与宽度**：面板外壳使用 Orca 注入的 CSS 变量适配浅色/深色主题（带独立 fallback 配色）；浅色主题为外壳换肤，Canvas 像素办公室场景维持深色（已验收口径不要求场景换肤）。画布随容器宽度自适应，已验证 1400px 宽全景与 900×720 窄屏；画布每 100ms 重绘，动画无需交互即可播放。

## 安装 / 开发加载 / 打开面板

插件执行级别为 `trusted-worker`（`main: src/worker.mjs`，在独立 Node 进程中调用本机 `orca` CLI 读取实时状态；不额外申请任何 capabilities），首次加载需要主人授权。

```sh
# 若尚未开启插件：Settings → Plugins → Turn on plugins，或
orca plugin system on

# 1. 首次加载：会返回 approval_required 并给出确切授权范围与指纹命令
orca plugin dev load .

# 2. 主人确认授权后，按 Orca 返回的指纹执行（不要跳过授权）
orca plugin dev load . --approve <fingerprint>

# 3. 打开面板
orca plugin open local.bot-office --panel office

# 4. 在桌面 Orca 中截取面板实图
orca plugin shot local.bot-office --panel office --theme dark --width 1400 --out shots/office-all-dark.png
orca plugin shot local.bot-office --panel office --theme light --width 1400 --out shots/office-all-light.png

# 5. 开发完成后卸载开发目录
orca plugin dev unload .
```

当前 Linux 开发宿主是 headless 的 `orca serve`（无桌面窗口）：`orca plugin dev load` 返回 `Plugin service is not available on this runtime`，`orca plugin shot` 返回 `Showing plugin panels is only available in the Orca desktop app`。桌面加载、授权与四张实图已通过配对的 Windows Orca Desktop（`--environment windows`）完成，见下方验证结果与 `shots/office-*.png`；官方 `orca plugin test` 仍需在含完整 declarative 测试资源的宿主复测。

## 全局底部状态栏入口

`orca-plugin.json` 声明 `contributes.statusBarItems`（id `office`、文字「办公室」、机器人图标、中性色、hover 提示）与 `contributes.commands` 命令 `openOffice`。插件运行期间，每个 Orca 窗口的底部状态栏都显示「办公室」入口，切换会话/工作区后依然可用；`engines.orca` 最低 `>=1.4.248`，`capabilities` 仍为 `[]`。

单击入口时，worker 命令解析已安装插件键（`xunserver.bot-office` / `local.bot-office`），调用本机 Orca CLI `orca plugin open <key> --panel office` 直达右侧栏并选中「Bot 办公室」。CLI 调用沿用 Windows 内置 CLI 解析与环境清洗，单次点击设 8 秒总预算、重复点击合流、失败给出明确脱敏提示与手动打开右侧栏机器人图标的兜底指引。Windows 桌面 1.4.308 实测：右栏显示其他面板（如主页）时单击底部「办公室」，右栏切换展开并选中「Bot 办公室」、显示实时数据，插件日志记录 `open-office ok`。

独立常驻大画面（本地页面/浏览器标签）经核实 Orca 内置浏览器标签按工作区隔离，无法跨工作区常驻；主人已决定本期只做状态栏入口 + 右侧栏，独立视图等 Orca 支持后另开迭代，详见 [docs/requirements-display.md](docs/requirements-display.md) 与 [docs/architecture-display.md](docs/architecture-display.md)。

## 数据来源与统计口径

worker 进程并行调用 Orca CLI（优先 `ORCA_CLI_COMMAND` / `ORCA_CLI_BIN_DIR` / `~/.config/orca/cli/bin/orca` / PATH 中的 `orca`）。Windows 上若没有独立 CLI，会使用 Orca Desktop 安装目录内置的 `resources/orcad-template/out/cli/index.js`（以 `ELECTRON_RUN_AS_NODE=1` 运行，并清洗 `NODE_OPTIONS` 等子进程环境变量）。当宿主通过配对 Orca Server 连接（`bot list` 的 bot 带 `.server`）时，后续查询自动加 `--environment <server>` 跟随该环境；也可用 `ORCA_BOT_OFFICE_ENVIRONMENT` 显式指定：

| 命令 | 用途 |
| --- | --- |
| `orca bot list --json` | 识别总经理、项目经理与其他 bot |
| `orca project list --json` | 项目 ID、显示名与仓库身份，核对项目归属且不随索引变化 |
| `orca agent list --json` | agent 会话状态、worktree 与活动信息 |
| `orca worktree ps --json` | 工作区与 `agents[].parentPaneKey`，用于直接归属 |
| `orca orchestration worker-list --full --json` | 当前宿主与分页的派发状态、workspace、resource 信息 |
| `orca bot chats --bot <name> --all --json` | 各 bot 会话，用于把 `parentPaneKey` 解析到启动经理的 chat id |

统计与归属规则：

- 默认只统计当前目标宿主（有配对远端时自动跟随该远端环境）；跨宿主、总经理直属、助理与已结束派发不计入项目经理团队人数。
- 直接归属链：worker 资源 → `worktree ps` 的 `agents[].parentPaneKey` → `orca bot chats` 的 chat id；不靠项目别名或路径文本猜测。无法确认归属的 worker 进入 `unattributed`，不分配给任何房间或总经理专项工位。
- worker 在同一项目中先按派发身份去重，再按已核实身份合并；状态未知但在岗确认的人员仍计人数并标 `unknown`。
- 来源分为 `live` / `partial` / `sample` / `error`：真实空数据保持空态；部分读取失败只展示可确认信息并标出未知；关键数据读取失败显示错误与原因，不自动回退示例。

限制：

- 画面不展示单个 worker 的完整标题文本（仅以状态、动画和气泡区分）；项目经理/总经理会展示名称与工位名牌。
- 内置字体为方舟像素字体 12px 简体中文子集，覆盖常用汉字；极生僻字可能依赖宿主系统字体回退。

## 示例数据

- 面板首屏只显示加载状态，不自动展示示例。
- 点击「示例数据」按钮手动切换实时与示例；徽标显示「示例数据 · 手动」，示例人物和人数不混入真实统计。
- 从示例切回实时后整份替换并清除旧提示，迟到响应按请求代次丢弃。

## 离线与字体

- 所有画面由 Canvas 像素绘制与 CSS 完成，不请求任何外部网络资源。
- 内置 `assets/ark-pixel-latin.woff2` 与 `assets/ark-pixel-zh_hans.woff2`（方舟像素字体 Ark Pixel Font 12px，SIL Open Font License 1.1，许可证见 `assets/ARK-PIXEL-OFL.txt`）。

## 预览截图

`scripts/preview-shot.mjs` 使用无头 Chromium 渲染真实 `src/panel.html` 与全部脚本，注入实时采集快照或示例快照，并按真实布局计算高度；它绕过桌面宿主授权，**仅作开发预览，不能替代 `orca plugin shot` 的 T5 验收实图**。

```sh
node scripts/preview-shot.mjs --mode live --theme dark --width 1400 --out preview-out/office-live-dark-1400.png
node scripts/preview-shot.mjs --mode live --theme light --width 1400 --out preview-out/office-live-light-1400.png
node scripts/preview-shot.mjs --mode live --theme dark --width 900 --height 720 --out preview-out/office-live-dark-900x720.png
node scripts/preview-shot.mjs --mode live --theme light --width 900 --height 720 --out preview-out/office-live-light-900x720.png
```

`shots/office-all-light.png`、`shots/office-all-dark.png`（1400 宽浅/深全景）与 `shots/office-narrow-light.png`、`shots/office-narrow-dark.png`（900 宽浅/深）由配对的 Windows Orca Desktop 通过 `orca plugin shot xunserver.bot-office --environment windows --panel office` 在最小化窗口下生成（2026-12-15，候选提交 `1e89243`，`themeApplied: true`、`settled: true`、`errors: []`）。`orca plugin shot` 的 HTML 面板不支持 `--height`，900 宽实图实际高度为 1292 CSS px（纵向可滚动覆盖末排）。`shots/bot-office-*.png` 为早期实现（`193ab2d`）的历史预览，仅作参考。

本期状态栏入口候选 `a7a24ec` 的实机证据：`shots/c42-panel-{all,narrow}-{light,dark}.png`（面板四图）、`shots/c42-statusbar-{light,dark}.png`（底部状态栏浅/深条带）。

当前候选 `366aafe`（功能等同 `fab5558`）的 Windows 配对桌面证据：`shots/p5-candidate-all-{light,dark}.png`（1400 宽浅/深）、`shots/p5-candidate-narrow-{light,dark}.png`（900×1292 窄屏）、`shots/p5-candidate-statusbar-{light,dark}.png`（状态栏条带）、`shots/p5-candidate-anim-frame{1,2}.png`（两帧动画像素差）；详细字段、交互限制与 10 分钟稳态资源对照见 [docs/perf/p5-windows-verification.md](docs/perf/p5-windows-verification.md)。

## 验证结果（历史记录，候选 main `a7a24ec`）

环境：Linux 开发宿主 headless `orca serve`（`orca 1.4.301`，Node `v24.21.0`）+ 配对的 Windows Orca Desktop（`--environment windows`，1.4.308；插件 `xunserver.bot-office` 运行于 main 候选 `a7a24ec`）。执行时间 2026-12-16。

| 检查 | 命令 | 结果 |
| --- | --- | --- |
| 清单校验 | `orca plugin validate . --json` | 退出 0；`ok: true`、`valid: true`、`errors: []`、`execution: trusted-worker`、`capabilities: []`；grants 含面板、命令 `openOffice`、状态栏项 `office` |
| 插件检查 | `orca plugin check . --json` | 退出 0；`ok: true`、`valid: true`、`errors: []` |
| 官方插件测试 | `orca plugin test . --json` | Linux 宿主退出 1：缺 `<orca-resources>/plugins/declarative/orca-test-register.mjs`（非插件断言失败），需补齐资源的宿主复测 |
| 本地等价测试 | `node .orca/tools/x/y/z/cli/index.js plugin test . --json` | 退出 0；102 / 102 通过（`office-data.test.ts` 50 + `orca-ui-cli.test.ts` 29 + `panel.test.ts` 23），0 失败 |
| Windows 更新与审批 | `orca plugin install xunserver/orca-bot-office@main --environment windows --approve <主人确认的指纹>` | 主人批准新增命令/状态栏项后更新成功：`status: running`、`commands: [openOffice]`、`statusBarItems: [office]`、提交 `a7a24ec` |
| 状态栏入口显示 | `orca plugin shot xunserver.bot-office --environment windows --status-bar --theme {light,dark}`（最小化窗口） | 通过：2560×24 状态栏条带在右端显示机器人图标 +「办公室」；`shots/c42-statusbar-{light,dark}.png` |
| 实际鼠标单击直达 | Windows 真实单击状态栏「办公室」（右栏原显示「主页」其他面板） | 通过：插件日志 `open-office ok`，整窗截图显示右侧栏切换为「Bot 办公室」并加载实时数据（总经理 1、项目经理 5、worker 5）；重复单击仍保持选中 |
| 面板四图 | `orca plugin shot xunserver.bot-office --environment windows --panel office --theme {light,dark} --width 1400/900`（最小化窗口） | 4 张通过：`themeApplied: true`、`settled: true`、`errors: []`，存于 `shots/c42-panel-*.png`；1400 宽含总经理室 + 5 间经理室（xui、xunserver、研发平台、像素办公室、yui），双主题文字无截断 |
| Windows 配对远端数据 | 自动加 `--environment <paired-environment>` 查询全部 CLI | 通过：bot/project/agent/worktree/worker-list/chat 数据一致，面板为实时数据无 partial 误报 |
| 评审与复验 | 需求验收、UI 与交付、代码与回归、独立测试；D3 修复 #10 后原会话复验 | 第 #10 问题单的 6 类修复全部复验通过（超时预算、状态过滤、错误分类/回退、日志脱敏、环境隔离、测试补充）；本地 102/102、validate/check 通过 |
| 待补实机项 | C1/C2/C3/C13 余项（悬停 tooltip、第二窗口、切换会话/工作区、右栏收起状态点击、办公室已选中重复点击已部分验证、900×720 实际滚动、A/B 全量回归） | 已记录待补；不将未验证项记为通过 |

主题口径：浅色主题切换面板外壳，Canvas 像素场景保持深色；已验收口径不要求场景换肤。

## 性能集成复验（P1 + P2 合并后 main，P3 历史记录）

2026-12-16 将 `feat/perf-collect` 与 `feat/perf-panel` 按序合并到 `main`（合并提交 `418fc60`、`fb2ff4f`，无冲突），完整报告与同机成对基准见 [docs/perf/p3-integration-report.md](docs/perf/p3-integration-report.md)、[P1 报告](docs/perf/perf-collect-report.md)、[P2 报告](docs/perf/p2-panel-report.md)。

- 本地等价测试 `123/123` 通过（`office-data.test.ts` 63 + `orca-ui-cli.test.ts` 29 + `panel.test.ts` 31）；`orca plugin validate . --json` 与 `orca plugin check . --json` 退出 0；官方 `orca plugin test . --json` 仍因缺 `<orca-resources>/plugins/declarative/orca-test-register.mjs` 退出 1。
- 同机成对 21 轮 auto（首轮保留、21/21 live、5 间经理室、每轮 17 次 CLI）：相对基线 `564937a`，M1 P50/P95 为 `0.798/0.822`（1563.30/1675.48 对 1959.72/2037.49 ms），M2 P50/P95 为 `0.803/0.821`（1596.80/1702.80 对 1989.50/2073.70 ms），约提升 1.25x，**未达到 5 倍验收**。
- 未达 5 倍的主因是 `worker-list` 6 页串行分页固定链；公开 CLI 暂无合规批量只读接口，缺口与契约建议见 [docs/perf/host-batch-gap.md](docs/perf/host-batch-gap.md)（Issue #11）。另有 Node CPU/分钟与 RSS 尾部分位、首帧绘制峰值等资源门禁风险，详见集成报告。

## 当前候选验证记录（`main` `366aafe` / 功能 `fab5558`，P4-R2 + P5）

日期：2026-12-16。当前候选功能代码为 `fab5558`（合并 `fix/perf-r2`，基于 `36bbe77` 的 P4-R1；P4-R2 提交 `af20edd`（失败测试）、`4bd13ea`（F4 残留）、`12ef4cb`（bfcache 恢复）、`c0dfb37`（文档/夹具脱敏）、`f3bddee`（报告与数据））；其后 `main` 仅文档提交 `144c8cd`、`366aafe`，功能代码等同 `fab5558`。完整说明见 [docs/perf/p4-fix-report.md](docs/perf/p4-fix-report.md)（第 0–5 节为 P4-R1 历史记录，第 6 节为 P4-R2 最终记录）与 [docs/perf/p5-windows-verification.md](docs/perf/p5-windows-verification.md)。

- 本地等价测试 `135/135` 通过（`office-data.test.ts` 69 + `orca-ui-cli.test.ts` 29 + `panel.test.ts` 37），0 失败/0 跳过；`orca plugin validate . --json` 与 `orca plugin check . --json` 退出 0；官方 `orca plugin test . --json` 仍因缺 `<orca-resources>/plugins/declarative/orca-test-register.mjs` 退出 1（环境资源阻塞，非断言失败）。
- 同机成对 21 轮 auto sanity（P4-R2，基线 `564937a`：首轮保留、21/21 live、5 间经理室、每轮 17 次 CLI、峰值并发 4）：M1 P50/P95 `1956.00/2055.14 → 1870.40/2065.84 ms`（比值 `0.956/1.005`），M2 P50/P95 `1983.10/2090.50 → 1902.30/2095.20 ms`（比值 `0.959/1.002`），无退化迹象；过程数据 Node CPU ms/轮 P50/P95 `49.67/65.44 → 68.03/97.25`、RSS MiB P95 `182.10 → 212.27`、请求开始间隔 P50 `5962.60 → 5872.10 ms`；数据与对比见 `docs/perf/p4r2-base-564937a-*`、`docs/perf/p4r2-fix-*`、`docs/perf/p4r2-compare.txt`。P4-R1 同机成对基准（`0.583/0.939`、`0.588/0.940`）与 P3 集成数据（`0.798/0.822`、`0.803/0.821`）为历史记录。**5 倍目标仍未达**，仍依赖宿主批量只读接口（Issue #11）。
- 修复覆盖：P4-R1 的 F1–F7、T-03 与低风险基准脚本拦截；P4-R2 的 F4 内部 Promise 创建即挂接拒绝兜底、bfcache/可见性恢复轮询重启、历史文档与测试夹具脱敏及全仓扫描无残留。
- **待验项（不记为通过）**：P5 已补当前候选 `366aafe` 的 Windows 四张实机图、状态栏两图、状态栏/右栏原生控件触发与 Linux 10 分钟稳态/开关内存测量；仍待已连接交互桌面补物理点击/悬停 tooltip/切换会话与工作区/第二窗口/桌面 900×720 滚动/桌面示例手动切换、≥60 fps 录屏、桌面自然自动轮询节拍、F2 面板取消信号在桌面宿主的真实透传与 bfcache/可见性实机时序；官方 `orca plugin test` 需完整资源宿主复测；5 倍目标仍未达（M1/M2 比值约 `0.70/0.82`），且 Linux 分钟 CPU 门禁为 `1.164 > 1.10`（宿主非隔离负载），需专用宿主复测。

### P5 Windows 实机与稳态资源验证（2026-12-16）

- **Windows 更新**：`orca plugin update xunserver.bot-office --environment windows --json` 从 `a7a24ec` 更新到 `366aafe`，两次均 `approval: kept`（未触发新指纹审批）；最终 `status: running`、`commands: [openOffice]`、`statusBarItems: [office]`、`capabilities: []`，日志 `open-office ok` 无失败。
- **当前候选实机图**：4 张面板图、2 张状态栏条带、2 帧动画图均通过宿主返回校验（面板 `themeApplied: true`、`settled: true`、`errors: []`，900 宽 `--height` 被宿主拒绝，实高 1292）；实时数据可见总经理 1、项目经理 5（含像素办公室）、worker 6–7 且仅归属 xui/研发平台/像素办公室，总经理办公室无项目 worker；上游状态栏入口可见，UIA 原生 Invoke 触发日志 `open-office ok` 并展开右栏选中 Bot 办公室。
- **Windows 阻塞**：会话 2 为 `Disc` 断开会话且配对客户端无 `desktop-control`（`orca computer` 被拒），物理鼠标/键盘输入失败，HTML 面板按钮 UIA Toggle 不触发 DOM、`shot --act` 拒绝 HTML 面板；故物理点击、悬停 tooltip、第二窗口、切换会话/工作区、桌面示例切换、桌面 900×720 滚动、F2 透传、bfcache 实机与 ≥60 fps 录屏均未验证，不记为通过。
- **Linux 10 分钟稳态对照**（基线 `564937a` vs 候选 `366aafe`，真实面板 900×720 DPR1 深色，86/98 轮全部 live、每轮 17 CLI）：M1 P50/P95 `2937.79/4094.95 → 2062.78/3357.95 ms`（`0.702/0.820`），M2 P50/P95 `2984.70/4131.10 → 2095.60/3387.60 ms`（`0.702/0.820`，约 1.42x/1.22x，**未达 5 倍 ≤0.20**）；进程树 CPU/分钟 `43.57 → 50.72`（`1.164`，**超过 1.10 门禁**；轮询频率 `8.59 → 9.74 次/分钟`，每轮 CPU `1.027`）；峰值树 RSS `1202.57 → 1186.00 MiB`（`0.986`）、峰值单进程 RSS `261.27 → 240.11`（`0.919`）、进程数均 11。宿主非隔离（基线 load1 `1.01→11.21`、候选 `6.32→4.20`），需专用宿主复测。
- **开关/重启内存趋势**：Linux 10 次真实面板开关两端 10/10 live，关闭后树 RSS 均前 8 轮上升、9–10 轮趋稳（基线 `447.4→500.0`、候选 `444.6→492.2 MiB`，候选峰值更低）；Windows 10 次 worker restart 后 renderer `798→804 MiB`、活跃 worker `140.8–142.9 MiB`，无持续增长。数据见 `docs/perf/p5-base-564937a-*`、`docs/perf/p5-candidate-366aafe-*`、`docs/perf/p5-compare.txt`、`docs/perf/p5-windows-summary.json`。
- **Windows 10 分钟驱动采样**：断开会话下面板自动计时器停滞，改以宿主 `orca plugin shot --panel --width 900` 每约 7 s 驱动共 91 轮（全部 `ok/settled`、0 错误），WMI 1 s 采样 572 点：工作集合计 P50/P95/峰值 `2404.6/2953.1/3122.4 MiB`，窗口期观测 CPU `234.04 s`（`23.39 秒/分钟`，含 plugin/renderer/main/gpu；1 s 采样漏计短命 CLI，仅作下限参考，不用于门禁判定）。
- **结论**：5 倍验收未达且 CPU/分钟门禁未闭合，仍依赖宿主批量只读接口（Issue #11）；未在 Windows 桌面重装旧基线做自然自动对照。建议主人决定是否推动宿主接口，并安排已连接桌面会话补剩余实机项；本轮未改产品代码、未写事项 42。

## 目录结构

```text
orca-plugin.json           清单（trusted-worker，面板 office，entry src/panel.html）
docs/requirements.md       已确认需求与验收条件
docs/architecture.md       架构、直接归属契约、任务与验收映射
docs/architecture-perf.md  性能基线、优化方案与验收计划
docs/perf/                 采样数据（原始 JSONL 脱敏；汇总/报告用相对路径或占位符）、探针/统计脚本、宿主能力证据与 P1-P5（含 P4-R2、P5 Windows/稳态资源）报告
scripts/perf/              panel-bench.mjs、visual-parity.mjs 性能与视觉对照脚本；steady-bench.mjs、steady_measure.py 10 分钟稳态与开关内存采样
src/
  panel.html / panel.css / panel.js   面板外壳、控件、主题、轮询、状态与降级逻辑
  scene-shared.js / scene-parts.js / scene-chars.js / scene-layout.js / scene-draw.js / scene.js  像素场景绘制与布局
  worker.mjs               worker 入口，注册 office.snapshot 请求
  collector.mjs            按契约采集当前宿主数据
  office-data.mjs          数据归一化、直接归属、去重统计、示例数据
  office-data.test.ts      69 项数据层与采集契约测试
  panel.test.ts            37 项面板刷新、布局与场景缓存测试
  orca-ui-cli.mjs          状态栏 openOffice 命令：插件键解析、CLI 直达面板、超时/失败提示/脱敏
  orca-ui-cli.test.ts      29 项状态栏入口测试
assets/                    Ark Pixel 字体子集与 OFL 许可证
scripts/preview-shot.mjs   无头 Chromium 预览截图脚本（开发自检）
shots/                     验收实图（office-*.png、c42-*.png、p5-candidate-*.png）与历史预览（bot-office-*.png）
```
