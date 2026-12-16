#!/usr/bin/env node
// Fixed-time browser canvas parity check between two checkout roots.
// Uses a synthetic, sanitized snapshot and freezes performance.now/Date so both
// versions render identical animation frames. Requires PW and CHROME_PATH.
import { pathToFileURL } from 'node:url'
import path from 'node:path'
import fs from 'node:fs'

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`)
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback
}
const baseline = path.resolve(arg('baseline', ''))
const candidate = path.resolve(arg('candidate', ''))
const outFile = arg('out', '')
const widths = arg('widths', '900,1400').split(',').map(Number).filter(Boolean)
const themes = arg('themes', 'dark,light').split(',').filter(Boolean)
if (!baseline || !candidate || !process.env.PW || !process.env.CHROME_PATH) {
  console.error('Usage: PW=... CHROME_PATH=... node scripts/perf/visual-parity.mjs --baseline <root> --candidate <root> [--out file]')
  process.exit(2)
}
const { chromium } = await import(process.env.PW)

function person(name, state = 'working') {
  return { name, state, agent: 'claude', paused: false, chats: 2, totalChats: 4, lastActivityAt: null, specialty: '', sample: false }
}
function worker(id, title, state = 'working') {
  return {
    id: `worker:${id}`, dispatchId: `ctx_${id}`, dispatchIds: [`ctx_${id}`], sessionId: id,
    parentSessionId: null, parentPaneKey: null, title, role: 'worker', state, agent: 'claude',
    liveness: 'live', updatedAt: null, kind: 'dispatch', sample: false
  }
}
function counts(workers) {
  const result = { working: 0, blocked: 0, waiting: 0, idle: 0, done: 0, unknown: 0, total: workers.length }
  for (const item of workers) result[item.state] = (result[item.state] || 0) + 1
  return result
}
function project(index, name, workers, managerState = 'working') {
  const c = counts(workers)
  return {
    id: `bot:${name}`, botId: `bot-${name}`, name, managerName: `${name} 项目经理`,
    projectId: `repo:${name}`, projectName: name, repo: name, aliases: [name.toLowerCase()],
    manager: person(`${name} 项目经理`, managerState), workers, totalWorkers: c.total,
    overflow: 0, counts: c, countsError: null, sample: false
  }
}
const states = ['working', 'blocked', 'waiting', 'idle', 'done', 'unknown']
const snapshot = {
  schemaVersion: 2,
  generatedAt: 1765800000000,
  source: 'live',
  mode: 'live',
  error: null,
  notes: [],
  generalManager: person('总经理', 'working'),
  projects: [
    project(0, '研发平台', states.map((state, i) => worker(`a-${i}`, `开发 worker A${i}`, state)), 'working'),
    project(1, 'xunserver', [worker('b-1', '开发 worker B1', 'working'), worker('b-2', '评审 worker B2', 'waiting')], 'waiting'),
    project(2, 'xui', [worker('c1', '开发 worker C1', 'idle')], 'idle'),
    project(3, '像素办公室', [], 'unknown'),
    project(4, 'yui', [worker('e1', '开发 worker E1', 'done'), worker('e2', '开发 worker E2', 'blocked')], 'blocked')
  ],
  helpers: [worker('h1', '专项 worker', 'working')],
  extras: [person('助理', 'idle')],
  unattributed: [],
  totals: { projects: 5, managers: 5, workers: 11, working: 5, blocked: 2, waiting: 2, idle: 2, done: 2, unknown: 2, helpers: 1, extras: 1, unattributed: 0 }
}

async function capture(root, width, theme) {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, args: ['--disable-gpu'] })
  try {
    const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: theme, deviceScaleFactor: 1 })
    await page.addInitScript(({ snap, scheme }) => {
      const fixedNow = 500
      const fixedEpoch = 1765800000000
      Object.defineProperty(performance, 'now', { value: () => fixedNow, configurable: true })
      const RealDate = Date
      class FixedDate extends RealDate {
        constructor(...args) {
          if (args.length) super(...args)
          else super(fixedEpoch)
        }
        static now() {
          return fixedEpoch
        }
      }
      window.Date = FixedDate
      window.orca = {
        env: { theme: { colorScheme: scheme } },
        on: () => ({ dispose() {} }),
        plugin: { request: async () => snap }
      }
      window.matchMedia = () => ({ matches: scheme === 'light', addEventListener() {}, removeEventListener() {} })
    }, { snap: snapshot, scheme: theme })
    await page.goto(pathToFileURL(path.join(root, 'src/panel.html')).href)
    await page.waitForFunction(() => Boolean(window.BotOfficePanel && window.BotOfficePanel.getState().snapshot), { timeout: 15000 })
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve)))))
    await page.waitForTimeout(200)
    return await page.evaluate(() => {
      const canvas = document.getElementById('office-canvas')
      const img = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data
      return { width: canvas.width, height: canvas.height, data: Array.from(img) }
    })
  } finally {
    await browser.close()
  }
}

function diffPixels(a, b, width) {
  let maxDiff = 0
  let diffPixels = 0
  let diffChannels = 0
  const samples = []
  for (let i = 0; i < a.length; i += 4) {
    let differs = false
    for (let c = 0; c < 4; c += 1) {
      const delta = Math.abs(a[i + c] - b[i + c])
      if (!delta) continue
      differs = true
      diffChannels += 1
      if (delta > maxDiff) maxDiff = delta
      if (samples.length < 8) {
        const pixel = i / 4
        samples.push({ x: pixel % width, y: Math.floor(pixel / width), channel: c, baseline: a[i + c], candidate: b[i + c] })
      }
    }
    if (differs) diffPixels += 1
  }
  return { maxDiff, diffPixels, diffChannels, samples, totalPixels: a.length / 4 }
}

const results = []
for (const width of widths) {
  for (const theme of themes) {
    const base = await capture(baseline, width, theme)
    const cand = await capture(candidate, width, theme)
    const sizeMatches = base.width === cand.width && base.height === cand.height
    const diff = sizeMatches
      ? diffPixels(base.data, cand.data, base.width)
      : { sizeMismatch: [base.width, base.height, cand.width, cand.height] }
    const row = { width, theme, canvas: [base.width, base.height], diff }
    results.push(row)
    console.log(JSON.stringify(row))
  }
}
if (outFile) {
  const shown = (value) => path.relative(process.cwd(), value) || '.'
  fs.writeFileSync(
    outFile,
    `${JSON.stringify({ baseline: shown(baseline), candidate: shown(candidate), results }, null, 2)}\n`
  )
}
