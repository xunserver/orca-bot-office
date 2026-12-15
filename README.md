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

当前 Linux 开发宿主是 headless 的 `orca serve`（无桌面窗口）：`orca plugin dev load` 返回 `Plugin service is not available on this runtime`，`orca plugin shot` 返回 `Showing plugin panels is only available in the Orca desktop app`。桌面加载、授权与四张实图已通过配对的 Windows Orca Desktop（`--environment windows`）完成，见下方验证结果与 `shots/office-*.png`；官方 `orca plugin test` 仍需在含完整 declarative 测试资源的宿主复测。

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
node scripts/preview-shot.mjs --mode live --theme dark --width 1400 --out /tmp/office-live-dark-1400.png
node scripts/preview-shot.mjs --mode live --theme light --width 1400 --out /tmp/office-live-light-1400.png
node scripts/preview-shot.mjs --mode live --theme dark --width 900 --height 720 --out /tmp/office-live-dark-900x720.png
node scripts/preview-shot.mjs --mode live --theme light --width 900 --height 720 --out /tmp/office-live-light-900x720.png
```

`shots/office-all-light.png`、`shots/office-all-dark.png`（1400 宽浅/深全景）与 `shots/office-narrow-light.png`、`shots/office-narrow-dark.png`（900 宽浅/深）由配对的 Windows Orca Desktop 通过 `orca plugin shot xunserver.bot-office --environment windows --panel office` 在最小化窗口下生成（2026-12-15，候选提交 `1e89243`，`themeApplied: true`、`settled: true`、`errors: []`）。`orca plugin shot` 的 HTML 面板不支持 `--height`，900 宽实图实际高度为 1292 CSS px（纵向可滚动覆盖末排）。`shots/bot-office-*.png` 为早期实现（`193ab2d`）的历史预览，仅作参考。

## 验证结果（候选 main `1e89243`）

环境：Linux 开发宿主 headless `orca serve`（`orca 1.4.301`，Node `v24.21.0`）+ 配对的 Windows Orca Desktop（`--environment windows`，已安装插件 `xunserver.bot-office` 跟随 main 分支）。执行时间 2026-12-15。

| 检查 | 命令 | 结果 |
| --- | --- | --- |
| 清单校验 | `orca plugin validate . --json` | 退出 0；`ok: true`、`valid: true`、`errors: []`、`execution: trusted-worker` |
| 插件检查 | `orca plugin check . --json` | 退出 0；`ok: true`、`valid: true`、`errors: []` |
| 官方插件测试 | `orca plugin test . --json` | Linux 宿主退出 1：缺 `/home/xun/.local/opt/resources/plugins/declarative/orca-test-register.mjs`（非插件断言失败），需补齐资源的宿主复测 |
| 本地等价测试 | `node .orca/tools/x/y/z/cli/index.js plugin test . --json` | 退出 0；73 / 73 通过（`office-data.test.ts` 50 项 + `panel.test.ts` 23 项），0 失败 |
| 数据层只读冒烟 | Linux 实时 `collectSnapshot` | 通过：`source: live`、`notes: []`，5 间经理室、3 名在途 worker、`unattributed: 0` |
| Windows 实机加载 | `orca plugin install xunserver/orca-bot-office@main --environment windows`（owner 已安装运行），`orca plugin open ... --panel office` | 通过：approval kept，面板打开并显示「实时数据」、总经理 1、项目经理 5、worker 3；本项目 worker 正确归属各经理房间，总经理办公室无本项目 worker |
| Windows 实机截图 | `orca plugin shot xunserver.bot-office --environment windows --panel office --theme {light,dark} --width 1400/900`（最小化窗口） | 4 张通过：`themeApplied: true`、`settled: true`、`errors: []`，存于 `shots/office-*.png`；1400 宽含总经理室 + 5 间经理室（xui、xunserver、研发平台、像素办公室、yui），900 宽可纵向浏览，双主题文字无截断 |
| Windows 配对远端数据 | 自动加 `--environment 10.0.0.42` 查询全部 CLI | 通过：bot/project/agent/worktree/worker-list/chat 数据一致，面板为实时数据无 partial 误报 |

主题口径：浅色主题切换面板外壳，Canvas 像素场景保持深色；已验收口径不要求场景换肤。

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
  office-data.test.ts      50 项数据层测试
  panel.test.ts            23 项面板与布局测试
assets/                    Ark Pixel 字体子集与 OFL 许可证
scripts/preview-shot.mjs   无头 Chromium 预览截图脚本（开发自检）
shots/                     验收实图（office-*.png）与历史预览（bot-office-*.png）
```
