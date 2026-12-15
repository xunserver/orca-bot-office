#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildSampleSnapshot } from '../src/office-data.mjs'
import { collectSnapshot } from '../src/collector.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)

function arg(name, fallback) {
  const index = args.indexOf(`--${name}`)
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback
}

const mode = arg('mode', 'live')
const theme = arg('theme', 'dark') === 'light' ? 'light' : 'dark'
const tokens = arg('tokens', 'orca')
const width = Number(arg('width', '1100'))
const out = path.resolve(arg('out', path.join(ROOT, '.orca/shots/preview.png')))
const heightArg = arg('height', '')

function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    path.join(os.homedir(), '.cache/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell'),
    path.join(os.homedir(), '.cache/ms-playwright/chromium_headless_shell-1187/chrome-headless-shell-linux64/chrome-headless-shell'),
    '/usr/bin/chromium-headless-shell',
    '/usr/bin/chromium'
  ].filter(Boolean)
  for (const candidate of candidates) {
    try {
      fs.accessSync(candidate, fs.constants.X_OK)
      return candidate
    } catch {
      // keep looking
    }
  }
  throw new Error('No Chromium headless shell found; set CHROME_PATH')
}

async function main() {
  const snapshot = mode === 'sample' ? buildSampleSnapshot(Date.now()) : await collectSnapshot({ mode: 'auto' })
  const previewDir = path.join(ROOT, '.orca/preview')
  fs.mkdirSync(previewDir, { recursive: true })
  fs.mkdirSync(path.dirname(out), { recursive: true })

  for (const file of [
    'panel.css',
    'scene-shared.js',
    'scene-parts.js',
    'scene-chars.js',
    'scene-layout.js',
    'scene-draw.js',
    'scene.js',
    'panel.js'
  ]) {
    fs.copyFileSync(path.join(ROOT, 'src', file), path.join(previewDir, file))
  }
  const assetsOut = path.join(previewDir, '..', 'assets')
  fs.mkdirSync(assetsOut, { recursive: true })
  for (const file of fs.readdirSync(path.join(ROOT, 'assets'))) {
    fs.copyFileSync(path.join(ROOT, 'assets', file), path.join(assetsOut, file))
  }

  const tokensCss =
    tokens === 'orca'
      ? `<style id="orca-tokens">
:root[data-theme="dark"] { --orca-background: #12151d; --orca-foreground: #e7ecf5; --orca-muted-foreground: #93a0b4; --orca-secondary: #1a2030; --orca-card: #1e2536; --orca-border: #2f3a4e; --orca-primary: #7aa2ff; }
:root[data-theme="light"] { --orca-background: #f6f7f9; --orca-foreground: #1f2937; --orca-muted-foreground: #5b6778; --orca-secondary: #ffffff; --orca-card: #ffffff; --orca-border: #d4dae3; --orca-primary: #2563eb; }
</style>`
      : ''

  const snapshotJson = JSON.stringify(snapshot).replace(/</g, '\\u003c')
  const mockScript = `<script>
window.orca = {
  env: { theme: { colorScheme: ${JSON.stringify(theme)} } },
  on(event, handler) {
    window.__themeHandler = handler
    return { dispose() {} }
  },
  host: { call: () => Promise.reject(new Error('mock host')) },
  plugin: {
    request: () => Promise.resolve(${snapshotJson})
  }
};
</script>`

  let html = fs.readFileSync(path.join(ROOT, 'src/panel.html'), 'utf8')
  html = html.replace('</head>', `${tokensCss}</head>`)
  html = html.replace('<script src="panel.js"></script>', `${mockScript}\n    <script src="panel.js"></script>`)
  const previewHtml = path.join(previewDir, 'preview.html')
  fs.writeFileSync(previewHtml, html)
  fs.writeFileSync(path.join(previewDir, 'snapshot.json'), JSON.stringify(snapshot, null, 2))

  const projectCount = snapshot.projects?.length || 0
  const cols = projectCount <= 1 ? 1 : projectCount === 2 ? 2 : projectCount === 3 ? 3 : projectCount === 4 ? 2 : 3
  const rows = Math.max(1, Math.ceil(projectCount / cols))
  const logicalH = 144 + rows * 150 + (rows - 1) * 8 + 8
  const canvasWidth = width - 32 - 6
  const canvasHeight = Math.round((canvasWidth * logicalH) / 520)
  const height = heightArg ? Number(heightArg) : 14 + 46 + 10 + 34 + 10 + canvasHeight + 6 + 10 + 52 + 18 + 24

  const chrome = findChrome()
  execFileSync(
    chrome,
    [
      '--no-sandbox',
      '--disable-gpu',
      '--disable-dev-shm-usage',
      '--hide-scrollbars',
      '--force-device-scale-factor=1',
      '--virtual-time-budget=2500',
      `--window-size=${width},${height}`,
      `--screenshot=${out}`,
      `file://${previewHtml}`
    ],
    { stdio: 'pipe', timeout: 30000 }
  )
  console.log(
    JSON.stringify(
      { ok: true, out, width, height, theme, tokens, mode: snapshot.source, projects: projectCount, logicalH },
      null,
      2
    )
  )
}

main().catch((error) => {
  console.error(error?.stack || error)
  process.exit(1)
})
