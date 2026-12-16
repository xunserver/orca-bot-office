# 事项 42 · P2 面板与绘制性能报告

基线 `main 564937a`（业务代码与 `efd1f7f` 相同），候选 `feat/perf-panel` HEAD。仅修改面板刷新与场景绘制，未改 `collector.mjs`、`office-data.mjs`、`worker.mjs`、`orca-ui-cli.mjs` 与清单契约。

## 1. 环境与复现

- Linux 6.8.0-151-generic x86_64，Node v24.21.0，Orca CLI 1.4.301。
- Playwright 1.65.1 / Chrome Headless Shell 160.0.8195.19（1259），禁 GPU，视口 900 × 720，DPR 1，深色；真实 worker handler 与 CLI，桥接方式同 `docs/perf/probe.mjs`。
- 基线与候选同机顺序执行；原始样本为脱敏聚合计时、计数与尺寸，不含 CLI 参数、消息或 ID。

```sh
mkdir -p /tmp/orca-bot-office-base-564937a
git archive 564937a | tar -x -C /tmp/orca-bot-office-base-564937a

export ORCA_CLI_COMMAND=/home/xun/.config/orca/cli/bin/orca
export PW=/home/xun/.npm/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs
export CHROME_PATH=/home/xun/.cache/ms-playwright/chromium_headless_shell-1259/chrome-headless-shell-linux64/chrome-headless-shell

node scripts/perf/panel-bench.mjs --root /tmp/orca-bot-office-base-564937a \
  --out docs/perf --label p2-base-564937a --rounds 21 --modes auto,open
node scripts/perf/panel-bench.mjs --root "$PWD" \
  --out docs/perf --label p2-candidate --rounds 21 --modes auto,open
node scripts/perf/visual-parity.mjs --baseline /tmp/orca-bot-office-base-564937a \
  --candidate "$PWD" --out docs/perf/p2-visual-parity.json
```

数据文件：`docs/perf/p2-base-564937a-{auto,open}.jsonl`、`docs/perf/p2-candidate-{auto,open}.jsonl`、对应 `*-summary.json`、`p2-visual-parity.json`。未覆盖原有基线文件。

## 2. 结果（21 轮，单位 ms，除注明外）

| 指标 | 基线 P50 | 基线 P95 | 候选 P50 | 候选 P95 | 候选/基线 P50 / P95 |
| --- | ---: | ---: | ---: | ---: | ---: |
| M2 请求→双 rAF（auto，n=21） | 2018.10 | 2202.10 | 1998.40 | 2179.00 | 0.990 / 0.990 |
| 首开 请求→就绪（open，n=21） | 2045.40 | 2823.20 | 2005.20 | 2042.00 | 0.980 / 0.723 |
| 首开 导航→双 rAF（open，n=21） | 2114.40 | 2861.20 | 2062.90 | 2099.20 | 0.976 / 0.734 |
| 绘制 drawScene 同步耗时（auto，n=1226/1230） | 1.70 | 2.20 | 1.00 | 1.40 | 0.588 / 0.636 |
| 相邻绘制间隔（auto） | 100.00 | 100.10 | 100.00 | 100.20 | 1.000 / 1.001 |
| 快照采集 ms（auto，n=21） | 1990.91 | 2172.87 | 1969.73 | 2143.08 | 0.989 / 0.986 |
| 快照轮询间隔（auto，n=20） | 5996.70 | 6181.40 | 5974.00 | 6147.20 | 0.996 / 0.994 |
| Node CPU ms/轮（auto） | 49.55 | 100.14 | 49.68 | 96.23 | 1.003 / 0.961 |
| Node RSS MiB（auto） | 164.46 | 205.46 | 165.77 | 185.75 | 1.008 / 0.904 |
| CLI 调用数/轮（auto） | 17 | 17 | 17 | 17 | 1.000 |

- auto 与 open 均 21/21 live，5 间项目经理室；M2 无轮询等待。
- 绘制同步耗时 P50 提升约 1.70 倍、P95 约 1.57 倍；首帧建静态层最坏 14.30 ms（基线 8.70 ms），仅发生在布局/主题/DPR/字体或可见字段变化时。open 每导航仅约 2 次绘制，候选 n=42 的 draw P50/P95 为 1.70/13.10 ms，包含每轮首帧建层，不代表稳态动画帧。
- **M2 未达到 5 倍**：本分支只优化面板与绘制，请求→就绪仍由 17 次 CLI 采集（约 1.97 s，占 M2 约 98%）主导；需 P1 的批量/受限调度路径再集成评估。

## 3. 视觉与内存验证

- 固定动画时间（`performance.now=500`、`Date` 固定）下，候选 vs 基线真实 Chromium 画布像素对照：900 宽 862×766 画布 6/660292 像素、1400 宽 1362×1210 画布 12/1648020 像素存在差异，最大通道差 1（均位于房间外溢出木纹的半透明合成舍入），浅/深主题一致；无结构性或遮挡差异。
- 单元测试 110 项（原 102 + 新增 8）全部通过，覆盖：假时钟 4 s 边界、手动刷新重置、暂停/恢复；后台可见性继续轮询与到期恢复立即补查；摘要内容变更才更新 DOM 与时间/错误独立刷新；固定动画时间缓存层与直接绘制像素对照及帧动画；按房间稳定 ID 的成员/状态/溢出失效与主题、DPR、字体、布局失效；rAF 约 10 Hz、同帧合并、隐藏停画、恢复立即重绘、无 rAF 回退；16 MiB 预算上限、超限逐层回退直接绘制、连续帧内存稳定、`pagehide`/`stop` 释放像素缓存。

## 4. 遗留风险

- 整体 5 倍 M2 依赖 P1 采集/宿主批量路径；P2 不降低 5 倍目标，也不能单独宣称达成。
- 每轮首帧建静态层约 10–16 ms，较基线首帧慢；若首屏门槛收紧，可考虑预热或更细粒度拆分，但当前未牺牲单帧完整性。
- 真实 Windows 桌面渲染、GPU 合成、物理点击与录屏验收未在本环境实测；高 DPR 下超过 16 MiB 预算的层会逐层退回直接绘制（输出不变，CPU 高于全缓存）。
- 缓存按层 bounding box 的 RGBA 字节计，不包含浏览器 OffscreenCanvas 对象与 GPU 纹理开销；像素上限与回退已有单测和默认预算测试约束。
