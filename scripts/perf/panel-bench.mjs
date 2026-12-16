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

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

function validateResourceRow(row, label) {
  if (!Array.isArray(row.calls) || row.calls.length === 0) {
    throw new Error(`${label}: missing CLI call records`)
  }
  if (row.source !== 'live') {
    throw new Error(`${label}: source=${JSON.stringify(row.source)} is not live`)
  }
  for (const key of ['ms', 'cpu', 'rss']) {
    if (!isFiniteNumber(row[key])) throw new Error(`${label}: missing numeric ${key}`)
  }
}

function validateBrowserRow(row, label) {
  if (!Array.isArray(row.requests) || !Array.isArray(row.ready)) {
    throw new Error(`${label}: requests and ready must be arrays`)
  }
  if (row.requests.length === 0) throw new Error(`${label}: no page requests`)
  if (row.requests.length !== row.ready.length) {
    throw new Error(
      `${label}: ${row.requests.length} requests but ${row.ready.length} ready samples (unpaired)`
    )
  }
  if (!Array.isArray(row.frames) || !Array.isArray(row.draw)) {
    throw new Error(`${label}: missing frames or draw timings`)
  }
  for (let index = 0; index < row.requests.length; index += 1) {
    const requestTime = row.requests[index]
    const readyEntry = row.ready[index]
    if (!isFiniteNumber(requestTime)) throw new Error(`${label}: request ${index + 1} time is invalid`)
    if (!Array.isArray(readyEntry) || readyEntry.length < 2) {
      throw new Error(`${label}: ready ${index + 1} entry is malformed`)
    }
    if (!isFiniteNumber(readyEntry[0])) throw new Error(`${label}: ready ${index + 1} time is invalid`)
    if (readyEntry[1] !== 'live') {
      throw new Error(`${label}: ready ${index + 1} source=${JSON.stringify(readyEntry[1])} is not live`)
    }
  }
}

function summarizeFile(file, mode) {
  const rows = fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line, index) => {
      try {
        return JSON.parse(line)
      } catch (error) {
        throw new Error(`line ${index + 1} is not valid JSON: ${error.message}`)
      }
    })
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]
    if (!row || typeof row !== 'object' || Array.isArray(row)) {
      throw new Error(`line ${index + 1} is not a JSON object`)
    }
    const hasBrowser = Array.isArray(row.requests) || Array.isArray(row.ready)
    const hasResource = Array.isArray(row.calls)
    if (!hasBrowser && !hasResource && typeof row.browser !== 'string') {
      throw new Error(`line ${index + 1} is an unknown sample row without calls or ready`)
    }
  }
  const browserRows = rows.filter((row) => Array.isArray(row.requests) && Array.isArray(row.ready))
  const resourceRows = rows.filter((row) => Array.isArray(row.calls))
  if (mode === 'collect') {
    if (browserRows.length) throw new Error('collect output contains browser page samples')
    if (resourceRows.length !== rounds) {
      throw new Error(`expected ${rounds} collect rounds, got ${resourceRows.length}`)
    }
    resourceRows.forEach((row, index) => validateResourceRow(row, `collect row ${index + 1}`))
  } else {
    if (resourceRows.length !== rounds) {
      throw new Error(`expected ${rounds} resource rounds, got ${resourceRows.length}`)
    }
    resourceRows.forEach((row, index) => validateResourceRow(row, `resource row ${index + 1}`))
    if (mode === 'auto') {
      if (browserRows.length !== 1) {
        throw new Error(`auto output must have 1 aggregated page row, got ${browserRows.length}`)
      }
    } else if (browserRows.length !== rounds) {
      throw new Error(`expected ${rounds} open page rounds, got ${browserRows.length}`)
    }
    browserRows.forEach((row, index) => validateBrowserRow(row, `page row ${index + 1}`))
    const pairedRounds = browserRows.reduce((sum, row) => sum + row.ready.length, 0)
    if (pairedRounds !== rounds) {
      throw new Error(`expected ${rounds} paired page rounds, got ${pairedRounds}`)
    }
  }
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
    for (let i = 0; i < row.requests.length; i += 1) {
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
    m2Ms: summarize(mode === 'open' || mode === 'collect' ? [] : m2),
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
  let summary
  try {
    summary = summarizeFile(outFile, mode)
  } catch (error) {
    console.error(`Invalid benchmark output ${outFile}: ${error.message}`)
    process.exit(2)
  }
  summary.file = path.relative(process.cwd(), outFile) || outFile
  summaries.push(summary)
  console.log(JSON.stringify(summary))
}
fs.writeFileSync(
  path.join(outDir, `${label}-summary.json`),
  `${JSON.stringify(
    { root: path.relative(process.cwd(), root) || '.', rounds, summaries },
    null,
    2
  )}\n`
)
