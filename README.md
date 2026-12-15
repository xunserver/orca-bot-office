# 像素 Bot 办公室（orca-bot-office）

以像素动画风格展示 Orca 当前 bot 组织架构的 Orca 插件：总经理在独立办公室，每个项目经理 bot 各有一间带项目招牌与经理名牌的项目办公室，办公室内的像素小人物代表该项目的 worker。数据来自当前 Orca 宿主的实时状态。

需求与已确认口径见 [docs/requirements.md](docs/requirements.md)，架构、直接归属契约、任务与验收映射见 [docs/architecture.md](docs/architecture.md)。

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
orca plugin dev load /home/xun/Project/orca-bot-office

# 2. 主人确认授权后，按 Orca 返回的指纹执行（不要跳过授权）
orca plugin dev load /home/xun/Project/orca-bot-office --approve <fingerprint>

# 3. 打开面板
orca plugin open local.bot-office --panel office

# 4. 在桌面 Orca 中截取面板实图
orca plugin shot local.bot-office --panel office --theme dark --width 1400 --out shots/office-all-dark.png
orca plugin shot local.bot-office --panel office --theme light --width 1400 --out shots/office-all-light.png

# 5. 开发完成后卸载开发目录
orca plugin dev unload /home/xun/Project/orca-bot-office
```

当前开发宿主是 headless 的 `orca serve`（无桌面窗口）：`orca plugin dev load` 返回 `Plugin service is not available on this runtime`，`orca plugin shot` 返回 `Showing plugin panels is only available in the Orca desktop app`。桌面加载、授权与四张实图验收由主人本机桌面 Orca 完成（见 [docs/architecture.md](docs/architecture.md) T5）。

## 数据来源与统计口径

worker 进程并行调用本机 Orca CLI（优先 `ORCA_CLI_COMMAND` / `~/.config/orca/cli/bin/orca`，否则回退 `PATH` 中的 `orca`）：

| 命令 | 用途 |
| --- | --- |
| `orca bot list --json` | 识别总经理、项目经理与其他 bot |
| `orca project list --json` | 项目 ID、显示名与仓库身份，核对项目归属且不随索引变化 |
| `orca agent list --json` | agent 会话状态、worktree 与活动信息 |
| `orca worktree ps --json` | 工作区与 `agents[].parentPaneKey`，用于直接归属 |
| `orca orchestration worker-list --full --json` | 当前宿主与分页的派发状态、workspace、resource 信息 |
| `orca bot chats --bot <name> --all --json` | 各 bot 会话，用于把 `parentPaneKey` 解析到启动经理的 chat id |

统计与归属规则：

- 只统计**当前宿主、直接归属项目经理、在途**的 worker；跨宿主、总经理直属、助理与已结束派发不计入项目经理团队人数。
- 直接归属链：worker 资源 → `worktree ps` 的 `agents[].parentPaneKey` → `orca bot chats` 的 chat id；不靠项目别名或路径文本猜测。无法确认归属的 worker 进入 `unattributed`，不分配给任何房间或总经理专项工位。
- worker 在同一项目中先按派发身份去重，再按已核实身份合并；状态未知但在岗确认的人员仍计人数并标 `unknown`。
- 来源分为 `live` / `partial` / `sample` / `error`：真实空数据保持空态；部分读取失败只展示可确认信息并标出未知；关键数据读取失败显示错误与原因，不自动回退示例。

限制：

- 数据仅限当前这台 Orca 宿主；远端 paired host 不在画面内。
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
node scripts/preview-shot.mjs --mode live --theme dark --width 1400 --out /tmp/office-live-dark-1400.png
node scripts/preview-shot.mjs --mode live --theme light --width 1400 --out /tmp/office-live-light-1400.png
node scripts/preview-shot.mjs --mode live --theme dark --width 900 --height 720 --out /tmp/office-live-dark-900x720.png
node scripts/preview-shot.mjs --mode live --theme light --width 900 --height 720 --out /tmp/office-live-light-900x720.png
```

`shots/` 中现有 `bot-office-*.png` 为早期实现（`193ab2d`）的预览图，仅作历史参考；最终验收实图（`shots/office-all-{light,dark}.png` 与 `shots/office-narrow-{light,dark}.png`）待在主人本机桌面 Orca 按 T5 步骤生成。T5 桌面阻塞：当前 headless 宿主无法执行桌面加载/打开/截图，官方 `orca plugin test` 也因缺 declarative 测试资源待本机补齐后复测。

## 验证结果（修复候选 `fix/review-r2`，基线 `e07cdde`）

验证对象：分支 `fix/review-r2`，代码提交 `aa50b7f`（修复 UI 复验的示例加载摘要与门牌状态截断，以及 worker-show 结构异常计数与 README `worker-list --full` 命令；本 README 验证记录随后的文档提交仅更新文档，不改变代码）。环境：Linux 本机 headless `orca serve`，`orca --version` = `1.4.301`，`node --version` = `v24.21.0`，执行时间 2026-12-15 10:46 UTC。

| 检查 | 命令 | 结果 |
| --- | --- | --- |
| 清单校验 | `orca plugin validate . --json` | 退出 0；`ok: true`、`valid: true`、`errors: []`、`pluginKey: local.bot-office`、`execution: trusted-worker`、`capabilities: []` |
| 插件检查 | `orca plugin check . --json` | 退出 0；`ok: true`、`valid: true`、`errors: []`、`panels: []`、`editors: []` |
| 官方插件测试 | `orca plugin test . --json` | 退出 1（`plugin_tests_failed`）：headless 宿主缺 `/home/xun/.local/opt/resources/plugins/declarative/orca-test-register.mjs`（`ERR_MODULE_NOT_FOUND`，非插件断言失败），待 T5 本机补齐资源后复测 |
| 本地等价测试 | `node .orca/tools/x/y/z/cli/index.js plugin test . --json` | 退出 0；`ok: true`，66 / 66 通过（`office-data.test.ts` 43 项 + `panel.test.ts` 23 项），0 失败 |
| 数据层只读冒烟 | 实时 `collectSnapshot({mode:'auto'})` 对比同期 Orca 清单 | 通过：来源 `live`、`notes: []`，5 间经理室（xui 1、xunserver 0、研发平台 1、像素办公室 1、yui 0），共 3 名在途 worker；5 间均匹配到 project list 项目 ID，`helpers: 0`、`unattributed: 0`（数据随宿主状态变化） |
| 预览渲染 | `scripts/preview-shot.mjs` 实时/示例 × 浅/深 × 1400/900×720 | 通过：输出至 `.orca/preview/r2-{live,sample}-{light,dark}-{1400,900x720}.png`；实时 1400×1414 含 5 房，示例 1400×1044 含 3 房，900×720 可纵向到达末排；核对示例加载摘要/徽标/画布文案一致、门牌两行分列等待处理/等待中/空闲/已完成/未知/总数且 6 状态与 7 房长名测试无省略截断（预览非最终桌面实图） |
| 桌面实机 | `orca plugin dev load/open/shot` | **T5 待办/阻塞**：headless 宿主返回 `Plugin service is not available on this runtime` 与 `Showing plugin panels is only available in the Orca desktop app`；需主人本机桌面 Orca 执行加载、授权、打开并生成 `shots/office-all-{light,dark}.png` 与 `shots/office-narrow-{light,dark}.png` 四张验收实图 |

主题口径：浅色主题只切换面板外壳，Canvas 像素场景保持深色；已验收口径不要求场景换肤。`shots/` 中现有 PNG 仍为早期实现的历史预览，不能替代 T5 桌面实图。

## 目录结构

```text
orca-plugin.json           清单（trusted-worker，面板 office，entry src/panel.html）
docs/requirements.md       已确认需求与验收条件
docs/architecture.md       架构、直接归属契约、任务与验收映射
src/
  panel.html / panel.css / panel.js   面板外壳、控件、主题、轮询、状态与降级逻辑
  scene-shared.js / scene-parts.js / scene-chars.js / scene-layout.js / scene-draw.js / scene.js  像素场景绘制与布局
  worker.mjs               worker 入口，注册 office.snapshot 请求
  collector.mjs            按契约采集当前宿主数据
  office-data.mjs          数据归一化、直接归属、去重统计、示例数据
  office-data.test.ts      43 项数据层测试
  panel.test.ts            23 项面板与布局测试
assets/                    Ark Pixel 字体子集与 OFL 许可证
scripts/preview-shot.mjs   无头 Chromium 预览截图脚本（开发自检）
shots/                     历史预览截图（最终验收实图待在桌面 Orca 生成）
```
