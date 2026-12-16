#!/usr/bin/env node
// Fixed-duration steady-state probe for a checkout root. Used with steady_measure.py.
// Emits JSONL: per-snapshot resource rows, final page row (requests/ready/frames/draw),
// and toggle-cycle memory rows. Only aggregate timings/counts go to stdout.
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`)
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback
}

const root = path.resolve(arg('root', '.'))
const mode = arg('mode', 'auto')
const durationSec = Math.max(1, Number(arg('duration', '600')))
const cycles = Math.max(1, Number(arg('cycles', '10')))
const label = arg('label', 'candidate')
const clock = () => performance.now()
const round = n => +n.toFixed(2)
const emit = row => console.log(JSON.stringify(row, (_, n) => (typeof n === 'number' ? round(n) : n)))

const { collectSnapshot, runOrcaJson, resolveOrcaCli } = await import(
  pathToFileURL(path.join(root, 'src/collector.mjs')).href
)
const { createOfficeSnapshotHandler } = await import(
  pathToFileURL(path.join(root, 'src/worker.mjs')).href
)
const cli = resolveOrcaCli()
if (!process.env.ORCA_CLI_COMMAND || cli !== process.env.ORCA_CLI_COMMAND) {
  throw Error('Set ORCA_CLI_COMMAND to the Orca IDE CLI path')
}

const pageUrl = pathToFileURL(path.join(root, 'src/panel.html')).href

function readTree(rootPid) {
  const procs = new Map()
  let names = []
  try {
    names = fs.readdirSync('/proc')
  } catch {
    return { rssMiB: 0, processes: 0, maxProcessMiB: 0, byName: {} }
  }
  for (const name of names) {
    if (!/^\d+$/.test(name)) continue
    let stat
    try {
      stat = fs.readFileSync(`/proc/${name}/stat`, 'utf8')
    } catch {
      continue
    }
    const open = stat.indexOf('(')
    const close = stat.lastIndexOf(')')
    if (open < 0 || close < 0) continue
    const comm = stat.slice(open + 1, close)
    const rest = stat.slice(close + 2).split(' ')
    const ppid = Number(rest[1])
    const rssPages = Number(rest[21])
    if (!Number.isFinite(ppid) || !Number.isFinite(rssPages)) continue
    procs.set(Number(name), { ppid, rssBytes: rssPages * 4096, comm })
  }
  const children = new Map()
  for (const [pid, info] of procs) {
    if (!children.has(info.ppid)) children.set(info.ppid, [])
    children.get(info.ppid).push(pid)
  }
  const stack = [rootPid]
  const seen = new Set()
  let rssBytes = 0
  let maxBytes = 0
  const byName = {}
  while (stack.length) {
    const pid = stack.pop()
    if (seen.has(pid) || !procs.has(pid)) continue
    seen.add(pid)
    const info = procs.get(pid)
    rssBytes += info.rssBytes
    maxBytes = Math.max(maxBytes, info.rssBytes)
    byName[info.comm] = (byName[info.comm] || 0) + 1
    for (const child of children.get(pid) || []) stack.push(child)
  }
  return {
    rssMiB: rssBytes / 2 ** 20,
    processes: seen.size,
    maxProcessMiB: maxBytes / 2 ** 20,
    byName
  }
}

const handle = createOfficeSnapshotHandler({
  collect: async options => {
    const calls = []
    const cpu = process.cpuUsage()
    const start = clock()
    const snapshot = await collectSnapshot({
      ...options,
      ...(process.env.ORCA_COLLECT_CONCURRENCY
        ? { concurrency: Number(process.env.ORCA_COLLECT_CONCURRENCY) }
        : {}),
      cli,
      run: async (args, opts) => {
        const offset = args[0] === '--environment' ? 2 : 0
        const row = [args[offset], args[offset + 1], clock() - start]
        calls.push(row)
        try {
          const data = await runOrcaJson(args, { cli, ...opts })
          row.push(clock() - start, Object.values(data).find(Array.isArray)?.length ?? null)
          return data
        } catch (e) {
          row.push(clock() - start, -1)
          throw e
        }
      }
    })
    const ms = clock() - start
    const used = process.cpuUsage(cpu)
    const tree = readTree(process.pid)
    emit({
      kind: 'snapshot',
      label,
      ms,
      cpu: (used.user + used.system) / 1000,
      rss: process.memoryUsage().rss / 2 ** 20,
      treeRss: tree.rssMiB,
      treeProcesses: tree.processes,
      source: snapshot.source,
      rooms: snapshot.projects.length,
      counts: snapshot.projects.map(p => p.totalWorkers),
      calls,
      at: Date.now()
    })
    return snapshot
  }
})

const { chromium } = await import(process.env.PW || 'playwright')

async function instrumentPage(page) {
  await page.exposeFunction('snapshotProbe', () => handle({ mode: 'auto' }))
  await page.addInitScript(() => {
    window.stats = { requests: [], ready: [], frames: [], draw: [] }
    window.orca = {
      plugin: {
        request: async () => {
          const start = performance.now()
          if (!stats.requests.length) {
            const original = BotOffice.drawScene
            BotOffice.drawScene = (...args) => {
              const t = performance.now()
              original(...args)
              if (args[3].source === 'live') {
                stats.frames.push(t)
                stats.draw.push(performance.now() - t)
              }
            }
          }
          stats.requests.push(start)
          const s = await window.snapshotProbe()
          requestAnimationFrame(() =>
            requestAnimationFrame(() => {
              stats.ready.push([performance.now(), BotOfficePanel.getState().snapshot?.source])
            })
          )
          return s
        }
      }
    }
  })
}

async function pageStats(page) {
  return page.evaluate(() => ({
    ...window.stats,
    panelState: (() => {
      const state = BotOfficePanel.getState()
      return {
        source: state.snapshot?.source,
        mode: state.mode,
        auto: state.auto,
        loading: state.loading,
        error: state.error,
        stale: state.stale
      }
    })(),
    heapMiB: performance.memory ? performance.memory.usedJSHeapSize / 2 ** 20 : null
  }))
}

const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH,
  args: ['--disable-gpu']
})

try {
  emit({ kind: 'browser', label, mode, browser: browser.version() })
  if (mode === 'auto') {
    const page = await browser.newPage({ viewport: { width: 900, height: 720 }, colorScheme: 'dark' })
    await instrumentPage(page)
    const navStart = Date.now()
    await page.goto(pageUrl)
    await page.waitForFunction(() => window.stats && stats.ready.length >= 1, null, {
      timeout: 20000
    })
    const deadline = navStart + durationSec * 1000
    for (;;) {
      await new Promise(resolve => setTimeout(resolve, 1000))
      if (Date.now() < deadline) continue
      const counts = await page.evaluate(() => ({
        requests: window.stats.requests.length,
        ready: window.stats.ready.length
      }))
      if (counts.requests > counts.ready && Date.now() < deadline + 15000) continue
      break
    }
    const stats = await pageStats(page)
    emit({ kind: 'page', label, mode, durationMs: Date.now() - navStart, ...stats })
    await page.close()
  } else if (mode === 'toggle') {
    const context = await browser.newContext({ viewport: { width: 900, height: 720 }, colorScheme: 'dark' })
    await new Promise(resolve => setTimeout(resolve, 500))
    for (let i = 1; i <= cycles; i += 1) {
      const before = readTree(process.pid)
      const openedAt = Date.now()
      const page = await context.newPage()
      await instrumentPage(page)
      await page.goto(pageUrl)
      await page.waitForFunction(() => window.stats && stats.ready.length >= 1, null, {
        timeout: 20000
      })
      const stats = await pageStats(page)
      const afterReady = readTree(process.pid)
      emit({
        kind: 'toggle',
        label,
        cycle: i,
        phase: 'ready',
        ms: Date.now() - openedAt,
        source: stats.panelState.source,
        requests: stats.requests.length,
        nodeRssMiB: process.memoryUsage().rss / 2 ** 20,
        treeRssMiB: afterReady.rssMiB,
        processes: afterReady.processes,
        heapMiB: stats.heapMiB,
        beforeTreeRssMiB: before.rssMiB
      })
      await page.close()
      await new Promise(resolve => setTimeout(resolve, 400))
      const afterClose = readTree(process.pid)
      emit({
        kind: 'toggle',
        label,
        cycle: i,
        phase: 'closed',
        nodeRssMiB: process.memoryUsage().rss / 2 ** 20,
        treeRssMiB: afterClose.rssMiB,
        processes: afterClose.processes
      })
    }
    await context.close()
  } else {
    throw Error(`Unknown mode: ${mode}`)
  }
  emit({ kind: 'done', label, mode, at: Date.now() })
} finally {
  await browser.close()
}
