#!/usr/bin/env node
// Run from any directory. Executes docs/perf/probe.mjs inside a checkout root,
// saves sanitized JSONL and prints P50/P95 summaries for M2, first open, draw
// and resource rows. Requires ORCA_CLI_COMMAND, PW and CHROME_PATH in the env.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`)
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback
}

const root = path.resolve(arg('root', '.'))
const outDir = path.resolve(arg('out', root))
const rounds = Math.max(1, Number(arg('rounds', '21')))
const modes = arg('modes', 'auto,open').split(',').map((item) => item.trim()).filter(Boolean)
const label = arg('label', 'candidate')

function quantile(values, p) {
  if (!values.length) return null
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)]
}

function summarize(values) {
  if (!values.length) return { n: 0, p50: null, p95: null, max: null }
  return {
    n: values.length,
    p50: +quantile(values, 0.5).toFixed(2),
    p95: +quantile(values, 0.95).toFixed(2),
    max: +Math.max(...values).toFixed(2)
  }
}

function summarizeFile(file, mode) {
  const rows = fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))
  const browserRows = rows.filter((row) => Array.isArray(row.requests) && Array.isArray(row.ready))
  const resourceRows = rows.filter((row) => Array.isArray(row.calls))
  const m2 = []
  const firstOpen = []
  const navigation = []
  const frameDeltas = []
  const requestIntervals = []
  const draw = []
  let liveRows = 0
  for (const row of browserRows) {
    const live = row.ready.every((pair) => pair[1] === 'live')
    if (live) liveRows += 1
    const pairs = []
    for (let i = 0; i < Math.min(row.requests.length, row.ready.length); i += 1) {
      pairs.push(row.ready[i][0] - row.requests[i])
    }
    if (pairs.length) {
      if (mode === 'open') firstOpen.push(pairs[0])
      else m2.push(...pairs)
    }
    if (row.ready.length && Array.isArray(row.ready[0]) && typeof row.ready[0][0] === 'number') {
      navigation.push(row.ready[0][0])
    }
    for (let i = 1; i < row.frames.length; i += 1) frameDeltas.push(row.frames[i] - row.frames[i - 1])
    for (let i = 1; i < row.requests.length; i += 1) {
      requestIntervals.push(row.requests[i] - row.requests[i - 1])
    }
    for (const value of row.draw || []) draw.push(value)
  }
  const sourceCounts = {}
  for (const row of resourceRows) {
    sourceCounts[row.source] = (sourceCounts[row.source] || 0) + 1
  }
  return {
    label,
    mode,
    rounds,
    browserRows: browserRows.length,
    liveRows,
    resourceRows: resourceRows.length,
    sources: sourceCounts,
    m2Ms: summarize(mode === 'open' ? [] : m2),
    firstOpenMs: summarize(firstOpen),
    navigationMs: summarize(navigation),
    drawMs: summarize(draw),
    frameDeltaMs: summarize(frameDeltas),
    requestIntervalMs: summarize(requestIntervals),
    resources:
      mode === 'open'
        ? null
        : {
            snapshotMs: summarize(resourceRows.map((row) => row.ms)),
            cpuMs: summarize(resourceRows.map((row) => row.cpu)),
            rssMiB: summarize(resourceRows.map((row) => row.rss)),
            calls: summarize(resourceRows.map((row) => row.calls.length))
          }
  }
}

if (!fs.existsSync(path.join(root, 'docs/perf/probe.mjs'))) {
  console.error(`Missing docs/perf/probe.mjs under ${root}`)
  process.exit(2)
}
for (const name of ['ORCA_CLI_COMMAND', 'PW', 'CHROME_PATH']) {
  if (!process.env[name]) {
    console.error(`Set ${name} in the environment before running`)
    process.exit(2)
  }
}
fs.mkdirSync(outDir, { recursive: true })
const summaries = []
for (const mode of modes) {
  if (!['auto', 'open', 'collect'].includes(mode)) {
    console.error(`Unknown mode: ${mode}`)
    process.exit(2)
  }
  const outFile = path.join(outDir, `${label}-${mode}.jsonl`)
  const result = spawnSync(process.execPath, ['docs/perf/probe.mjs', mode, String(rounds)], {
    cwd: root,
    env: process.env,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024
  })
  if (result.status !== 0) {
    console.error(result.stderr || result.stdout || `probe exited ${result.status}`)
    process.exit(result.status || 1)
  }
  fs.writeFileSync(outFile, result.stdout)
  const summary = summarizeFile(outFile, mode)
  summary.file = path.relative(process.cwd(), outFile) || outFile
  summaries.push(summary)
  console.log(JSON.stringify(summary))
}
fs.writeFileSync(
  path.join(outDir, `${label}-summary.json`),
  `${JSON.stringify({ root, rounds, summaries }, null, 2)}\n`
)
