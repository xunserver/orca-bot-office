#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import { buildErrorSnapshot, buildSampleSnapshot } from '../src/office-data.mjs'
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
const out = path.resolve(arg('out', path.join(ROOT, '.orca/preview/preview.png')))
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

function computeLayout(snapshot) {
  const sandbox = {}
  sandbox.window = sandbox
  vm.createContext(sandbox)
  for (const file of ['scene-shared.js', 'scene-layout.js']) {
    const code = fs.readFileSync(path.join(ROOT, 'src', file), 'utf8')
    vm.runInContext(code, sandbox, { filename: file })
  }
  return sandbox.BotOffice.computeLayout(snapshot)
}

async function resolveSnapshot() {
  if (mode === 'sample') return buildSampleSnapshot(Date.now())
  if (mode === 'error' || mode === 'fail') {
    return buildErrorSnapshot({
      now: Date.now(),
      mode: 'live',
      message: '预览：模拟实时读取失败'
    })
  }
  return collectSnapshot({ mode: 'auto' })
}

function measureHeight(chrome, previewHtml) {
  try {
    const html = execFileSync(
      chrome,
      [
        '--no-sandbox',
        '--disable-gpu',
        '--disable-dev-shm-usage',
        '--hide-scrollbars',
        '--force-device-scale-factor=1',
        '--virtual-time-budget=2200',
        `--window-size=${width},200`,
        '--dump-dom',
        `file://${previewHtml}`
      ],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 30000, maxBuffer: 16 * 1024 * 1024 }
    )
    const match = html.match(/ORCA_HEIGHT:(\d+)/)
    if (match) return Number(match[1])
  } catch {
    // fall through to the estimated height
  }
  return null
}

async function main() {
  const snapshot = await resolveSnapshot()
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
(function () {
  var previewMode = ${JSON.stringify(mode === 'sample' ? 'sample' : 'live')};
  window.orca = {
    env: { theme: { colorScheme: ${JSON.stringify(theme)} } },
    on(event, handler) {
      window.__themeHandler = handler
      return { dispose() {} }
    },
    host: { call: () => Promise.reject(new Error('mock host')) },
    plugin: {
      request: function (name, input) {
        if (previewMode === 'sample' && (!input || input.mode !== 'sample')) {
          return new Promise(function () {});
        }
        return Promise.resolve(${snapshotJson});
      }
    }
  };
})();
</script>`

  let html = fs.readFileSync(path.join(ROOT, 'src/panel.html'), 'utf8')
  html = html.replace('</head>', `${tokensCss}</head>`)
  html = html.replace(
    '<script src="panel.js"></script>',
    `${mockScript}\n    <script src="panel.js"></script>`
  )
  html = html.replace(
    '</body>',
    `<script>
${
  mode === 'sample'
    ? "setTimeout(function () { var btn = document.getElementById('sample-btn'); if (btn) btn.click(); }, 40);"
    : ''
}
window.addEventListener('load', function () {
  setTimeout(function () {
    var app = document.querySelector('.app');
    var bottom = app ? app.getBoundingClientRect().bottom : document.body.scrollHeight;
    document.title = 'ORCA_HEIGHT:' + Math.ceil(bottom + 1);
  }, 160);
});
</script>
  </body>`
  )
  const previewHtml = path.join(previewDir, 'preview.html')
  fs.writeFileSync(previewHtml, html)
  fs.writeFileSync(path.join(previewDir, 'snapshot.json'), JSON.stringify(snapshot, null, 2))

  const layout = computeLayout(snapshot)
  const canvasWidth = width - 32 - 6
  const canvasHeight = Math.round((canvasWidth * layout.H) / 520)
  let height = heightArg ? Number(heightArg) : null
  const chrome = findChrome()
  if (!height) {
    const measured = measureHeight(chrome, previewHtml)
    height =
      measured ||
      14 + 46 + 10 + 34 + 10 + 34 + canvasHeight + 6 + 10 + 52 + 18 + 24
  }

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
      {
        ok: true,
        out,
        width,
        height,
        theme,
        tokens,
        mode: snapshot.source,
        source: snapshot.source,
        projects: layout.rooms.length,
        logicalH: layout.H,
        canvasHeight,
        rooms: layout.rooms.length,
        cols: layout.cols,
        rows: layout.rows
      },
      null,
      2
    )
  )
}

main().catch((error) => {
  console.error(error?.stack || error)
  process.exit(1)
})
