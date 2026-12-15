# 像素 Bot 办公室架构与验收计划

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
