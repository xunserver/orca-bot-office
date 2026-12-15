# 像素 Bot 办公室（orca-bot-office）

以像素动画风格展示 Orca 当前 bot 组织架构的 Orca 插件：总经理在独立办公室，每个项目经理 bot 各有一间带项目招牌与经理名牌的项目办公室，办公室内的像素小人物代表该项目的 worker，状态与数量来自 Orca 实时数据。

## 画面与交互

- **总经理办公室**：招牌「总经理办公室」，总经理像素人物坐在带大屏看板的办公桌后（待机呼吸 / 打字 / 看板气泡），配全景城市窗户、窗帘、书架、绿植、地毯、霓虹 ORCA 标识；右侧安排个人助理等其他 bot 与 GM 直属专项 worker 工位。
- **项目经理办公室**（每位项目经理一间，自动随 `orca bot list` 增减）：
  - 门牌招牌显示「项目名 项目经理」、经理状态与 worker 统计（如 `工作中 · 3 工作 / 1 等 · 共 6`）。
  - 经理桌正面的经理名牌显示「项目名 经理」，经理人物坐在电脑前，带独立配色、门牌图标、白板、挂钟、窗户、绿植、咖啡角。
  - 多组工位 + 开放走动区：工作中 worker 在工位打字并冒出代码气泡；等待/需关注 worker 在走道徘徊并冒「!」警示气泡；空闲 worker 走动/喝咖啡；已完成 worker 慢走、休息或咖啡角打盹（`z` 气泡）。
  - 每间办公室最多显示 10 位 worker 小人物，超出的部分显示「另有 N 位 worker」；无 worker 的新项目显示「暂无 worker」。
- **公共走廊**：电梯、天花板灯、地毯、提示牌与一只来回走动的像素猫。
- **顶部状态栏 / 控制**：实时/部分实时/示例数据徽标、最近更新时间、刷新按钮、自动刷新开关（15 秒）、示例数据切换；摘要条展示总经理、项目经理、worker 总数及各状态数量。
- **主题与宽度**：使用 Orca 注入的 CSS 变量适配浅色/深色主题（并带独立 fallback 配色）；画布随容器宽度自适应，已验证 900 / 1100 / 1200 / 1400px 宽度；画布每 100ms 重绘，动画无需交互即可播放。

## 安装 / 开发加载 / 打开面板

插件执行级别为 `trusted-worker`（`main: src/worker.mjs`，在独立 Node 进程中调用本机 `orca` CLI 读取实时状态；**不额外申请任何 capabilities**），因此首次加载需要主人授权。

### 在桌面 Orca 中加载

```sh
# 若尚未开启插件：Settings → Plugins → Turn on plugins，或
orca plugin system on

# 1. 首次加载：会返回 approval_required 并给出确切授权范围与指纹命令
orca plugin dev load /home/xun/Project/orca-bot-office

# 2. 主人确认授权后，按 Orca 返回的指纹执行（不要跳过授权；未授权时代码不会运行）
orca plugin dev load /home/xun/Project/orca-bot-office --approve <fingerprint>

# 3. 打开面板
orca plugin open local.bot-office --panel office

# 4. 在桌面 Orca 中截取面板实图
orca plugin shot local.bot-office --panel office --theme dark --width 1400 --out shots/bot-office-orca.png

# 5. 开发完成后卸载开发目录
orca plugin dev unload /home/xun/Project/orca-bot-office
```

也可以在 **Settings → Plugins → Development folders…** 添加 `/home/xun/Project/orca-bot-office`，审阅授权后启用。

### 当前宿主环境说明

当前宿主是 headless 的 `orca serve`（无桌面窗口），因此：

- `orca plugin dev load` 返回 `runtime_error: Plugin service is not available on this runtime`；
- `orca plugin shot` 返回 `Showing plugin panels is only available in the Orca desktop app`；
- 主人需在桌面 Orca 中执行上面的加载/授权/打开/截图命令完成最终实图验收。

## 数据来源与限制

worker 进程并行调用本机 Orca CLI（优先 `ORCA_CLI_COMMAND` / `~/.config/orca/cli/bin/orca`，否则回退 `PATH` 中的 `orca`）：

| 命令 | 用途 |
| --- | --- |
| `orca bot list --json` | 识别总经理、项目经理（名称含「项目经理」）与其他 bot（如个人助理） |
| `orca agent list --json` | 实时 agent 会话状态（`working` / `blocked` / `waiting` / `done`）、标题、所属 repo/worktree |
| `orca orchestration worker-list --json` | 历史与在途 dispatch 状态、liveness、workspace 路径，映射到对应项目 |
| `orca bot chats --bot <name> --all --json` | 每个 bot 的未关闭会话数与最近活跃时间（用于兜底与状态说明） |

映射规则：

- 项目别名来自项目名与 bot 简介中的 `github:owner/repo` / 项目标识（例如 `研发平台` ↔ `ai-rd-platform`、`xui`、`xunserver`）。
- agent/dispatch 的 workspace 路径按项目别名匹配；live dispatch 与 live agent 去重，避免重复计数。
- 经理/总经理状态由同名会话 agent 状态推导（`working` 显示工作中；`done` 显示空闲；`blocked`/`waiting` 显示等待）；不匹配任何项目经理的 agent 归入总经理办公室的「专项 worker」；未识别为项目经理的 bot（如个人助理）显示在总经理办公室助理工位。
- worker 状态：`working` 工作中；`blocked` / `waiting` 等待/需关注；`done` 已完成；`idle` 空闲。

限制：

- `worker-list` 单次最多返回最近 100 条本地 dispatch，更早历史不在画面中；底部会标注该限制。
- 每间办公室场景内最多绘制 10 位 worker，其余以「另有 N 位 worker」汇总（数据中最多保留 12 条明细用于计数）。
- 画面不展示单个 worker 的完整标题文本（仅以状态、动画和气泡区分）；项目经理/总经理会展示完整名称与工位名牌。
- 仅展示当前这台 Orca 宿主的数据（未含远程 paired host 的 bot/worker）。
- 内置字体为方舟像素字体 12px 简体中文子集，覆盖常用汉字；极生僻字可能依赖宿主系统字体回退。

## 示例数据与降级

- 面板打开即渲染示例画面，随后请求 worker 实时数据并替换；加载期间左上角显示「加载中 · 示例画面」。
- 点击「示例数据」按钮可手动在 实时（自动）与示例数据之间切换，徽标会显示「示例数据 · 手动」。
- 当 CLI 不可用或未发现项目经理 bot 时，worker 返回示例快照并在徽标/页脚显示「示例数据 · 实时不可用」与原因；任一数据源失败时标记「部分实时」并列出失败项。

## 离线与字体

- 所有画面由 Canvas 像素绘制与 CSS 完成，不请求任何外部网络资源。
- 内置 `assets/ark-pixel-latin.woff2` 与 `assets/ark-pixel-zh_hans.woff2`（方舟像素字体 Ark Pixel Font 12px，SIL Open Font License 1.1，许可证见 `assets/ARK-PIXEL-OFL.txt`），确保在无系统中文字体的宿主上中文与像素风格一致显示。

## 截图（实际渲染）

截图由 `scripts/preview-shot.mjs` 使用无头 Chromium 直接渲染真实 `src/panel.html` + 全部脚本生成；仅用 mock 的 `window.orca.plugin.request` 注入实时/示例快照（实时快照由 `src/collector.mjs` 从本机 Orca 采集）。插件版本 `0.1.0`，采集/截图日期 2026-12-15；实时快照当时包含 4 位项目经理（xui、xunserver、研发平台、像素办公室）、总经理、个人助理与专项 worker。

| 文件 | 宽度 / 主题 | 数据 | 内容 |
| --- | --- | --- | --- |
| `shots/bot-office-live-dark-1400.png` | 1400px · 深色 | 实时 | 全景：总经理办公室 + 4 间项目经理办公室（2×2）+ 走廊，含全部场景 |
| `shots/bot-office-live-light.png` | 1100px · 浅色 | 实时 | 总经理办公室 + 4 间项目经理办公室，浅色主题检查 |
| `shots/bot-office-live-dark.png` | 1200px · 深色 | 实时 | 总经理办公室 + 4 间项目经理办公室 |
| `shots/bot-office-sample-dark.png` | 1100px · 深色 | 示例 | 总经理办公室 + 3 间示例项目经理办公室（含完整 worker 动画状态） |
| `shots/bot-office-sample-light-900.png` | 900px · 浅色 | 示例 | 窄宽度 + 浅色主题检查 |

重新生成截图：

```sh
node scripts/preview-shot.mjs --mode live --theme dark --width 1400 --out shots/bot-office-live-dark-1400.png
node scripts/preview-shot.mjs --mode sample --theme dark --width 1100 --out shots/bot-office-sample-dark.png
```

## 验证结果

| 检查 | 命令 | 结果 |
| --- | --- | --- |
| 清单与文件校验 | `orca plugin validate . --json` | 通过：`ok: true`、`valid: true`、`pluginKey: local.bot-office`、`needsApproval: true`、`execution: trusted-worker`、`capabilities: []` |
| 插件检查 | `orca plugin check . --json` | 通过：`ok: true`；HTML 面板无 components 渲染树（`panels: []`） |
| 插件测试（官方入口） | `orca plugin test . --json` | 宿主环境失败：`ERR_MODULE_NOT_FOUND /home/xun/.local/opt/resources/plugins/declarative/orca-test-register.mjs`（headless server 安装包缺少 declarative 运行资源；非插件代码错误） |
| 等价本地测试 | `node .orca/tools/x/y/z/cli/index.js plugin test . --json` | 通过：`ok: true`，11 / 11 tests pass（使用官方 `v1.4.301` resources 与宿主 CLI 副本，位于被忽略的 `.orca/tools/`） |
| 等价本地 check | `node .orca/tools/x/y/z/cli/index.js plugin check . --json` | 通过：`ok: true` |
| 开发加载 | `orca plugin dev load . --json` | 当前 headless 宿主不支持：`Plugin service is not available on this runtime`（需桌面 Orca） |
| 面板截图 | `orca plugin shot local.bot-office --panel office --out shots/bot-office-orca.png --json` | 当前 headless 宿主拒绝：`Showing plugin panels is only available in the Orca desktop app`（需桌面 Orca，并需先授权加载） |
| 动画帧校验 | 无头浏览器在 3 个时间点采样 Canvas 像素哈希 | 通过：3 个时间点得到 3 个不同哈希，确认动画持续运行 |

## 目录结构

```text
orca-plugin.json           清单（trusted-worker，面板 office，entry src/panel.html）
src/
  panel.html / panel.css / panel.js   面板外壳、控件、主题、自动刷新、降级逻辑
  scene-shared.js / scene-parts.js / scene-chars.js / scene-layout.js / scene-draw.js / scene.js  像素场景绘制与布局
  worker.mjs               worker 入口，注册 office.snapshot 请求
  collector.mjs            调用 orca CLI 采集/解析实时快照，失败降级
  office-data.mjs          数据归一化、项目映射、示例数据
  office-data.test.ts      11 项单元/集成测试（orca/testing）
assets/                    Ark Pixel 字体子集与 OFL 许可证
scripts/preview-shot.mjs   无头 Chromium 预览截图脚本（开发自检用）
shots/                     实际渲染截图
```

## 待办与后续评审建议

- 在桌面 Orca 中完成首次授权加载、`orca plugin open` 实机打开，并用 `orca plugin shot` 取得 Orca 面板实图复核（当前宿主无桌面窗口）。
- 在桌面宿主补全 declarative 运行资源后重跑 `orca plugin test .`（或直接使用 `.orca/tools` 的等价命令）。
- UI 实图验收建议覆盖：浅/深主题、900/1100/1400px 宽度、刷新/自动刷新/示例数据切换、新项目经理 bot 新增后的布局变化、CLI 不可用时的示例降级提示。
