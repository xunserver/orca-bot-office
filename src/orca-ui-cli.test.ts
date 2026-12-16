// @ts-nocheck -- the runtime modules are plain ESM; these tests run through `orca plugin test`.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { assert, test } from 'orca/testing'
import {
  DEFAULT_TIMEOUT_MS,
  buildPluginKeyCandidates,
  classifyOpenOfficeError,
  createOpenOfficeCommand,
  openOfficePanel,
  sanitizeUiCliEnv
} from './orca-ui-cli.mjs'
import activate from './worker.mjs'

function cliError(code, message = code) {
  const error = new Error(message)
  if (code) error.code = code
  return error
}

function makeRun(handlers = {}) {
  const calls = []
  const run = async (args, options = {}) => {
    calls.push({ args: [...args], options: { ...options } })
    const key = args.slice(0, 2).join(' ')
    const handler = handlers[key] ?? handlers[args[0]]
    if (typeof handler === 'function') return handler(args, options)
    throw new Error(`unexpected CLI call: ${key}`)
  }
  return { calls, run }
}

function openCalls(calls) {
  return calls.filter((call) => call.args[0] === 'plugin' && call.args[1] === 'open')
}

test('plugin key candidates prefer local then installed and only accept bot-office keys', () => {
  assert.deepEqual(
    buildPluginKeyCandidates({
      plugins: [
        { pluginKey: 'acme.other', contributes: { panels: [{ id: 'office' }] } },
        { pluginKey: 'someone.else' },
        { pluginKey: 'acme.bot-office', contributes: { panels: [{ id: 'office' }] } },
        { pluginKey: 'xunserver.bot-office', contributes: { panels: [{ id: 'office' }] } },
        { pluginKey: 'local.bot-office', contributes: { panels: [{ id: 'office' }] } },
        { pluginKey: 'nopanel.bot-office', contributes: { panels: [{ id: 'stats' }] } }
      ]
    }),
    ['local.bot-office', 'xunserver.bot-office', 'acme.bot-office']
  )
  assert.deepEqual(buildPluginKeyCandidates({ plugins: [] }), ['local.bot-office', 'xunserver.bot-office'])
  assert.deepEqual(buildPluginKeyCandidates(null), ['local.bot-office', 'xunserver.bot-office'])
})

test('plugin list resolving only one known key opens that key', async () => {
  for (const key of ['local.bot-office', 'xunserver.bot-office']) {
    const { calls, run } = makeRun({
      'plugin list': () => ({ plugins: [{ pluginKey: key }] }),
      'plugin open': () => ({ kind: 'panel', panelId: 'office' })
    })
    const result = await openOfficePanel({ run, timeoutMs: 200 })
    assert.equal(result, '已在右侧栏打开 Bot 办公室')
    assert.deepEqual(openCalls(calls).map((call) => call.args[2]), [key])
  }
})

test('plugin open uses local before xunserver and stops at first success', async () => {
  const { calls, run } = makeRun({
    'plugin list': () => ({ plugins: [{ pluginKey: 'xunserver.bot-office' }, { pluginKey: 'local.bot-office' }] }),
    'plugin open': () => ({ kind: 'panel', panelId: 'office' })
  })
  const result = await openOfficePanel({ run, timeoutMs: 200 })
  assert.equal(result, '已在右侧栏打开 Bot 办公室')
  assert.deepEqual(openCalls(calls).map((call) => call.args[2]), ['local.bot-office'])
})

test('candidate failure continues to next matching key until success', async () => {
  const { calls, run } = makeRun({
    'plugin list': () => ({
      plugins: [
        { pluginKey: 'alpha.bot-office' },
        { pluginKey: 'local.bot-office' },
        { pluginKey: 'xunserver.bot-office' }
      ]
    }),
    'plugin open': (args) => {
      if (args[2] !== 'xunserver.bot-office') throw cliError('plugin_not_found', 'orca plugin not found')
      return { kind: 'panel', panelId: 'office' }
    }
  })
  const result = await openOfficePanel({ run, timeoutMs: 200 })
  assert.equal(result, '已在右侧栏打开 Bot 办公室')
  assert.deepEqual(openCalls(calls).map((call) => call.args[2]), [
    'local.bot-office',
    'xunserver.bot-office'
  ])
})

test('unknown plugins are never attempted and list failure falls back to known keys', async () => {
  const noMatch = makeRun({
    'plugin list': () => ({ plugins: [{ pluginKey: 'acme.other' }] }),
    'plugin open': () => ({ kind: 'panel' })
  })
  await openOfficePanel({ run: noMatch.run, timeoutMs: 200 })
  assert.deepEqual(
    openCalls(noMatch.calls).map((call) => call.args[2]),
    ['local.bot-office']
  )

  for (const listFailure of [
    () => {
      throw cliError('cli_failed', 'list failed')
    },
    () => {
      throw new Error('bad JSON')
    },
    () => {
      throw cliError('timeout', 'orca CLI 调用超时')
    }
  ]) {
    const fallback = makeRun({
      'plugin list': listFailure,
      'plugin open': (args) => {
        if (args[2] === 'local.bot-office') throw cliError('plugin_not_found', 'plugin not found')
        return { kind: 'panel' }
      }
    })
    const result = await openOfficePanel({ run: fallback.run, timeoutMs: 200 })
    assert.equal(result, '已在右侧栏打开 Bot 办公室')
    assert.deepEqual(openCalls(fallback.calls).map((call) => call.args[2]), [
      'local.bot-office',
      'xunserver.bot-office'
    ])
  }
})

test('CLI arguments keep panel office and never pass a data environment', async () => {
  const { calls, run } = makeRun({
    'plugin list': () => ({ plugins: [{ pluginKey: 'local.bot-office' }] }),
    'plugin open': () => ({ kind: 'panel' })
  })
  await openOfficePanel({ run, timeoutMs: 200, env: { ORCA_BOT_OFFICE_ENVIRONMENT: 'windows' } })
  assert.deepEqual(calls[0].args, ['plugin', 'list', '--json'])
  assert.deepEqual(calls[1].args, ['plugin', 'open', 'local.bot-office', '--panel', 'office', '--json'])
  for (const call of calls) {
    assert.equal(call.args.includes('--environment'), false)
    assert.equal(call.args.includes('windows'), false)
  }
})

test('resolved Windows desktop CLI prefix and cleaned child env are passed through', async () => {
  const desktopExe = 'C:\\Users\\owner\\AppData\\Local\\Programs\\orca\\orca.exe'
  const bundledCli = path.win32.join(path.win32.dirname(desktopExe), 'resources', 'orcad-template', 'out', 'cli', 'index.js')
  const captured = []
  const fakeExec = (command, args, options, callback) => {
    captured.push({ command, args: [...args], options })
    if (args.includes('list')) {
      callback(null, JSON.stringify({ ok: true, result: { plugins: [{ pluginKey: 'xunserver.bot-office' }] } }), '')
      return
    }
    callback(null, JSON.stringify({ ok: true, result: { kind: 'panel', title: 'Bot 办公室' } }), '')
  }
  const env = {
    NODE_OPTIONS: '--require evil.js',
    NODE_REPL_EXTERNAL_MODULE: 'evil',
    BUN_OPTIONS: '--preload evil',
    ORCA_KEEP: 'yes'
  }
  const result = await openOfficePanel({
    resolveCli: () => ({
      command: desktopExe,
      argsPrefix: [bundledCli],
      env: { ELECTRON_RUN_AS_NODE: '1' }
    }),
    env,
    platform: 'win32',
    timeoutMs: 500,
    execFileImpl: fakeExec
  })
  assert.equal(result, '已在右侧栏打开 Bot 办公室')
  assert.equal(captured.length, 2)
  assert.equal(captured[1].command, desktopExe)
  assert.deepEqual(captured[1].args, [bundledCli, 'plugin', 'open', 'xunserver.bot-office', '--panel', 'office', '--json'])
  assert.equal(captured[1].options.env.ELECTRON_RUN_AS_NODE, '1')
  assert.equal(captured[1].options.env.NODE_OPTIONS, undefined)
  assert.equal(captured[1].options.env.NODE_REPL_EXTERNAL_MODULE, undefined)
  assert.equal(captured[1].options.env.BUN_OPTIONS, undefined)
  assert.equal(captured[1].options.env.ORCA_KEEP, 'yes')
})

test('no workspace and headless errors return their explicit messages and stop', async () => {
  const noWorkspace = makeRun({
    'plugin list': () => ({ plugins: [{ pluginKey: 'local.bot-office' }] }),
    'plugin open': () => {
      throw cliError('no_workspace', 'no_workspace: the window has no workspace')
    }
  })
  assert.equal(
    await openOfficePanel({ run: noWorkspace.run, timeoutMs: 200 }),
    '当前没有已打开的工作区；请先打开一个工作区，再点击底部「办公室」'
  )
  assert.equal(openCalls(noWorkspace.calls).length, 1)

  const noDesktop = makeRun({
    'plugin list': () => ({ plugins: [{ pluginKey: 'local.bot-office' }, { pluginKey: 'xunserver.bot-office' }] }),
    'plugin open': () => {
      throw cliError('no_desktop', 'desktop app only: a server with no window refuses it')
    }
  })
  assert.equal(
    await openOfficePanel({ run: noDesktop.run, timeoutMs: 200 }),
    '只有 Orca 桌面窗口可以打开右侧栏面板'
  )
  assert.equal(openCalls(noDesktop.calls).length, 1)
})

test('timeout, missing CLI, bad JSON, stdout error and nonzero exit all return safe readable messages', async () => {
  const never = () => new Promise(() => {})
  const timeoutResult = await openOfficePanel({
    run: never,
    timeoutMs: 20
  })
  assert.match(timeoutResult, /未能自动打开 Bot 办公室：.*超时.*请点击右侧栏机器人图标手动打开/)
  assert.equal(timeoutResult.includes('--panel'), false)

  const missingCli = await openOfficePanel({
    resolveCli: () => {
      throw cliError('cli_missing', '未找到可用的 Orca CLI /home/owner/secret/orca')
    },
    timeoutMs: 200
  })
  assert.match(missingCli, /未能自动打开 Bot 办公室：未找到本机 Orca CLI/)
  assert.equal(missingCli.includes('/home/owner'), false)

  const failures = [
    (args, options) => {
      if (args.includes('list')) return { plugins: [{ pluginKey: 'local.bot-office' }] }
      throw cliError('invalid_argument', 'invalid_argument: unknown panel')
    },
    (args) => {
      if (args.includes('list')) return { plugins: [{ pluginKey: 'local.bot-office' }] }
      throw new Error('orca CLI 返回非 JSON：{bad')
    },
    (args) => {
      if (args.includes('list')) return { plugins: [{ pluginKey: 'local.bot-office' }] }
      throw new Error('permission_denied: denied by host')
    },
    (args) => {
      if (args.includes('list')) return { plugins: [{ pluginKey: 'local.bot-office' }] }
      throw new Error('orca CLI 调用失败（退出码 2）')
    }
  ]
  for (const openFailure of failures) {
    const run = async (args, options) => {
      if (args.includes('list')) return openFailure(args, options)
      return openFailure(args, options)
    }
    const result = await openOfficePanel({ run, timeoutMs: 200 })
    assert.equal(typeof result, 'string')
    assert.ok(result.startsWith('未能自动打开 Bot 办公室：'))
    assert.ok(result.endsWith('。请点击右侧栏机器人图标手动打开。'))
    assert.equal(result.includes('/home/'), false)
  }
})

test('approval and disabled errors map to readable guidance and stop retrying', async () => {
  for (const error of [
    cliError('approval_required', 'approval_required: plugin pending approval'),
    cliError('plugin_pending', 'plugin is pending, approve it first'),
    new Error('plugin_disabled: disabled by the user')
  ]) {
    const { calls, run } = makeRun({
      'plugin list': () => ({ plugins: [{ pluginKey: 'local.bot-office' }, { pluginKey: 'xunserver.bot-office' }] }),
      'plugin open': () => {
        throw error
      }
    })
    const result = await openOfficePanel({ run, timeoutMs: 200 })
    assert.match(result, /未能自动打开 Bot 办公室：插件尚未批准或已停用/)
    assert.equal(openCalls(calls).length, 1)
  }
})

test('all candidates failing returns a clear message after trying known keys', async () => {
  const { calls, run } = makeRun({
    'plugin list': () => ({ plugins: [{ pluginKey: 'xunserver.bot-office' }] }),
    'plugin open': () => {
      throw cliError('plugin_not_found', 'orca has no plugin')
    }
  })
  const result = await openOfficePanel({ run, timeoutMs: 200 })
  assert.equal(
    result,
    '未能自动打开 Bot 办公室：未找到已安装或已启用的 Bot 办公室插件。请点击右侧栏机器人图标手动打开。'
  )
  assert.deepEqual(openCalls(calls).map((call) => call.args[2]), ['xunserver.bot-office'])
})

test('in-flight clicks share one CLI sequence', async () => {
  let release
  const gate = new Promise((resolve) => {
    release = resolve
  })
  let listCount = 0
  let openCount = 0
  const command = createOpenOfficeCommand({
    run: async (args) => {
      if (args.includes('list')) {
        listCount += 1
        await gate
        return { plugins: [{ pluginKey: 'local.bot-office' }] }
      }
      openCount += 1
      await gate
      return { kind: 'panel' }
    },
    timeoutMs: 500
  })
  const first = command()
  const second = command()
  assert.equal(first, second)
  release()
  const [a, b] = await Promise.all([first, second])
  assert.equal(a, '已在右侧栏打开 Bot 办公室')
  assert.equal(b, a)
  assert.equal(listCount, 1)
  assert.equal(openCount, 1)
})

test('logs and returned messages stay redacted from paths, env and control characters', async () => {
  const logs = []
  const command = createOpenOfficeCommand({
    run: async (args) => {
      if (args.includes('list')) return { plugins: [{ pluginKey: 'local.bot-office' }] }
      throw new Error(
        '/home/owner/.config/orca/secret token=abc123 NODE_OPTIONS=--inspect \u0007 --environment windows'
      )
    },
    timeoutMs: 200,
    log: (line) => logs.push(line)
  })
  const result = await command()
  assert.equal(typeof result, 'string')
  assert.ok(logs.length > 0)
  assert.ok(logs.includes('open-office failed: cli_failed'))
  for (const line of logs) {
    assert.equal(line.includes('/home/owner'), false)
    assert.equal(line.includes('secret'), false)
    assert.equal(line.includes('abc123'), false)
    assert.equal(line.includes('--environment'), false)
    assert.equal(line.includes('--panel'), false)
    assert.equal(/[\u0000-\u001f]/.test(line), false)
  }
  assert.equal(result.includes('/home/owner'), false)
  assert.equal(result.includes('abc123'), false)
  assert.equal(/[\u0000-\u001f]/.test(result), false)
})

test('worker registers office.snapshot and openOffice command', async () => {
  const panels = new Map()
  const commands = new Map()
  const logs = []
  activate({
    panels: {
      handle(id, handler) {
        panels.set(id, handler)
      }
    },
    commands: {
      register(id, handler) {
        commands.set(id, handler)
      }
    },
    log(line) {
      logs.push(line)
    }
  })
  assert.equal(typeof panels.get('office.snapshot'), 'function')
  assert.equal(typeof commands.get('openOffice'), 'function')
  assert.equal(logs.length, 0)
})

test('worker safely skips command registration on old hosts and logs once', () => {
  for (const orca of [
    { panels: { handle() {} }, log: undefined },
    { panels: { handle() {} } },
    { panels: { handle() {} }, commands: {}, log() {} },
    {
      panels: { handle() {} },
      commands: {
        register() {
          throw new Error('unsupported')
        }
      },
      log() {}
    }
  ]) {
    const logs = []
    const captured = []
    const host = {
      ...orca,
      log(line) {
        logs.push(line)
        captured.push(line)
      }
    }
    if (!('log' in orca)) delete host.log
    assert.doesNotThrow(() => activate(host))
    if (captured.length > 0) assert.equal(captured.length, 1)
    assert.equal(captured.some((line) => /openOffice/.test(line)), captured.length === 1)
  }
})

test('real CLI invocation helper maps nonzero stdout errors and exec timeouts safely', async () => {
  const logs = []
  const stdoutErrorExec = (command, args, options, callback) => {
    if (args.includes('list')) {
      callback(
        Object.assign(new Error('Command failed'), { code: 1 }),
        JSON.stringify({ ok: false, error: { code: 'runtime_error', message: 'no desktop' } }),
        ''
      )
      return
    }
    callback(
      Object.assign(new Error('Command failed'), { code: 1 }),
      JSON.stringify({
        ok: false,
        error: { code: 'invalid_argument', message: 'No panel office at /home/owner/x token=abc' }
      }),
      ''
    )
  }
  const result = await openOfficePanel({
    resolveCli: () => 'orca',
    platform: 'linux',
    timeoutMs: 300,
    execFileImpl: stdoutErrorExec,
    log: (line) => logs.push(line)
  })
  assert.equal(typeof result, 'string')
  assert.equal(result.includes('/home/owner'), false)
  assert.equal(result.includes('abc'), false)
  assert.ok(logs.every((line) => !line.includes('/home/owner')))
  assert.ok(logs.some((line) => line.startsWith('open-office list failed: ')))

  const timeoutExec = (command, args, options, callback) => {
    if (args.includes('list')) {
      callback(null, JSON.stringify({ ok: true, result: { plugins: [{ pluginKey: 'local.bot-office' }] } }), '')
      return
    }
    callback(Object.assign(new Error('timed out'), { killed: true, code: null }), '', '')
  }
  const timeoutLogs = []
  const timedOut = await openOfficePanel({
    resolveCli: () => 'orca',
    platform: 'linux',
    timeoutMs: 300,
    execFileImpl: timeoutExec,
    log: (line) => timeoutLogs.push(line)
  })
  assert.match(timedOut, /未能自动打开 Bot 办公室：.*超时/)
  assert.ok(timeoutLogs.includes('open-office failed: cli_timeout'))
})

test('error classification distinguishes retryable unknown plugin from terminal errors', () => {
  assert.equal(classifyOpenOfficeError(cliError('plugin_not_found', 'not found')).retryCandidate, true)
  assert.equal(classifyOpenOfficeError(cliError('no_workspace', 'no workspace')).kind, 'no_workspace')
  assert.equal(classifyOpenOfficeError(cliError('no_desktop', 'desktop only')).kind, 'no_desktop')
  assert.equal(classifyOpenOfficeError(cliError('timeout', 'orca CLI 调用超时')).code, 'cli_timeout')
  assert.equal(classifyOpenOfficeError(cliError('approval_required', 'pending')).code, 'approval_required')
})

test('plugin key candidates use real top-level panels/status and exclude unhealthy or panel-less entries', () => {
  const realShapeList = {
    plugins: [
      {
        pluginKey: 'local.bot-office',
        status: 'pending',
        needsReconsent: false,
        panels: [{ id: 'office', title: 'Bot 办公室' }]
      },
      {
        pluginKey: 'xunserver.bot-office',
        status: 'running',
        needsReconsent: false,
        panels: [{ id: 'office', title: 'Bot 办公室' }]
      },
      {
        pluginKey: 'reconsent.bot-office',
        status: 'idle',
        needsReconsent: true,
        panels: [{ id: 'office' }]
      },
      {
        pluginKey: 'stats.bot-office',
        status: 'idle',
        needsReconsent: false,
        panels: [{ id: 'stats' }]
      },
      {
        pluginKey: 'empty.bot-office',
        status: 'idle',
        needsReconsent: false,
        panels: []
      }
    ]
  }
  assert.deepEqual(buildPluginKeyCandidates(realShapeList), ['xunserver.bot-office'])
  assert.deepEqual(
    buildPluginKeyCandidates({
      plugins: [
        { pluginKey: 'xunserver.bot-office', status: 'idle', panels: [{ id: 'office' }] },
        { pluginKey: 'local.bot-office', status: 'running', needsReconsent: false, panels: [{ id: 'office' }] },
        { pluginKey: 'other.bot-office', status: 'idle', needsReconsent: false, panels: [{ id: 'office' }] }
      ]
    }),
    ['local.bot-office', 'xunserver.bot-office', 'other.bot-office']
  )
  assert.deepEqual(
    buildPluginKeyCandidates({
      plugins: [
        { pluginKey: 'local.bot-office', status: 'pending', needsReconsent: true, panels: [{ id: 'office' }] },
        { pluginKey: 'xunserver.bot-office', status: 'disabled', panels: [{ id: 'office' }] }
      ]
    }),
    ['local.bot-office', 'xunserver.bot-office']
  )
  assert.deepEqual(
    buildPluginKeyCandidates({ plugins: [{ pluginKey: 'acme.bot-office' }] }),
    ['acme.bot-office']
  )
})

test('unhealthy pending dev candidate does not block a healthy installed candidate', async () => {
  const { calls, run } = makeRun({
    'plugin list': () => ({
      plugins: [
        {
          pluginKey: 'local.bot-office',
          status: 'pending',
          needsReconsent: false,
          panels: [{ id: 'office' }]
        },
        {
          pluginKey: 'xunserver.bot-office',
          status: 'idle',
          needsReconsent: false,
          panels: [{ id: 'office' }]
        }
      ]
    }),
    'plugin open': () => ({ kind: 'panel', panelId: 'office' })
  })
  const result = await openOfficePanel({ run, timeoutMs: 200 })
  assert.equal(result, '已在右侧栏打开 Bot 办公室')
  assert.deepEqual(
    openCalls(calls).map((call) => call.args[2]),
    ['xunserver.bot-office']
  )

  const onlyUnhealthy = makeRun({
    'plugin list': () => ({
      plugins: [
        {
          pluginKey: 'local.bot-office',
          status: 'pending',
          needsReconsent: true,
          panels: [{ id: 'office' }]
        }
      ]
    }),
    'plugin open': () => {
      throw cliError('approval_required', 'approval_required: plugin pending approval')
    }
  })
  const guidance = await openOfficePanel({ run: onlyUnhealthy.run, timeoutMs: 200 })
  assert.match(guidance, /插件尚未批准或已停用/)
  assert.deepEqual(
    openCalls(onlyUnhealthy.calls).map((call) => call.args[2]),
    ['local.bot-office']
  )
})

test('openOfficePanel shares one overall timeout budget across list and candidates', async () => {
  assert.ok(DEFAULT_TIMEOUT_MS <= 8000)
  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  const calls = []
  const started = Date.now()
  const run = async (args, options = {}) => {
    calls.push({ args: [...args], timeoutMs: options.timeoutMs })
    if (args.includes('list')) {
      await delay(100)
      return {
        plugins: [
          { pluginKey: 'local.bot-office', status: 'idle', panels: [{ id: 'office' }] },
          { pluginKey: 'xunserver.bot-office', status: 'idle', panels: [{ id: 'office' }] }
        ]
      }
    }
    if (args[2] === 'local.bot-office') {
      await delay(50)
      throw cliError('plugin_not_found', 'plugin not found')
    }
    await delay(300)
    return { kind: 'panel' }
  }
  const result = await openOfficePanel({ run, timeoutMs: 200 })
  const elapsed = Date.now() - started
  assert.match(result, /未能自动打开 Bot 办公室：.*超时/)
  assert.ok(elapsed < 340, `overall budget took ${elapsed}ms`)
  assert.ok(calls.length >= 1 && calls.length <= 3)
  assert.deepEqual(
    calls.map((call) => call.args.slice(0, 2)),
    [
      ['plugin', 'list'],
      ['plugin', 'open'],
      ['plugin', 'open']
    ].slice(0, calls.length)
  )
  for (const call of calls) assert.ok(call.timeoutMs <= 200, `call timeout ${call.timeoutMs} exceeded budget`)
  if (calls.length >= 3) assert.ok(calls[2].timeoutMs <= 80, `remaining budget not shared: ${calls[2].timeoutMs}`)
})

test('no workspace is case-insensitive and has no panel errors retry subsequent candidates', async () => {
  const noWorkspace = makeRun({
    'plugin list': () => ({ plugins: [{ pluginKey: 'local.bot-office', status: 'idle', panels: [{ id: 'office' }] }] }),
    'plugin open': () => {
      throw new Error('invalid_argument: No workspace is open in this window')
    }
  })
  assert.equal(
    await openOfficePanel({ run: noWorkspace.run, timeoutMs: 200 }),
    '当前没有已打开的工作区；请先打开一个工作区，再点击底部「办公室」'
  )

  for (const message of [
    'invalid_argument: local.bot-office has no panel office; its panels: stats',
    'plugin_request_failed: plugin has no panel with id office',
    'invalid_argument: No panel office at /secret/path'
  ]) {
    const { calls, run } = makeRun({
      'plugin list': () => ({
        plugins: [
          { pluginKey: 'local.bot-office', status: 'idle', panels: [{ id: 'office' }] },
          { pluginKey: 'xunserver.bot-office', status: 'idle', panels: [{ id: 'office' }] }
        ]
      }),
      'plugin open': (args) => {
        if (args[2] === 'local.bot-office') throw new Error(message)
        return { kind: 'panel' }
      }
    })
    const result = await openOfficePanel({ run, timeoutMs: 200 })
    assert.equal(result, '已在右侧栏打开 Bot 办公室')
    assert.deepEqual(
      openCalls(calls).map((call) => call.args[2]),
      ['local.bot-office', 'xunserver.bot-office']
    )
  }

  const allMissing = makeRun({
    'plugin list': () => ({ plugins: [{ pluginKey: 'local.bot-office', status: 'idle', panels: [{ id: 'office' }] }] }),
    'plugin open': () => {
      throw new Error('invalid_argument: No panel office at /secret/path')
    }
  })
  assert.equal(
    await openOfficePanel({ run: allMissing.run, timeoutMs: 200 }),
    '未能自动打开 Bot 办公室：未找到已安装或已启用的 Bot 办公室插件。请点击右侧栏机器人图标手动打开。'
  )
  assert.equal(allMissing.calls.some((call) => JSON.stringify(call).includes('/secret/path')), false)
})

test('real host error codes map to readable guidance and classify retry/terminal behavior', async () => {
  const cases = [
    {
      error: cliError('plugin_system_disabled', 'Plugins are turned off on this Orca host.'),
      result: /Orca 插件系统已关闭，请在设置中启用插件后重试/,
      log: 'plugin_system_disabled'
    },
    {
      error: new Error('plugin_system_disabled: Plugins are off'),
      result: /Orca 插件系统已关闭，请在设置中启用插件后重试/,
      log: 'plugin_system_disabled'
    },
    {
      error: cliError('plugin_blocked', 'blocked by kill list'),
      result: /插件尚未批准或已停用/,
      log: 'plugin_not_approved'
    },
    {
      error: new Error('plugin_blocked: blocked by kill list'),
      result: /插件尚未批准或已停用/,
      log: 'plugin_not_approved'
    },
    {
      error: new Error('plugin_invalid: invalid plugin manifest'),
      result: /插件尚未批准或已停用/,
      log: 'plugin_not_approved'
    },
    {
      error: new Error('runtime_error: Plugin service is not available on this runtime'),
      result: /本机 Orca 插件服务不可用/,
      log: 'plugin_service_unavailable'
    },
    {
      error: cliError('runtime_error', 'Showing plugin panels is only available in the Orca desktop app'),
      result: /只有 Orca 桌面窗口可以打开右侧栏面板/,
      log: 'no_desktop'
    },
    {
      error: new Error('approval_required: plugin pending approval'),
      result: /插件尚未批准或已停用/,
      log: 'plugin_not_approved'
    }
  ]
  for (const item of cases) {
    const logs = []
    const { run } = makeRun({
      'plugin list': () => ({ plugins: [{ pluginKey: 'local.bot-office', status: 'idle', panels: [{ id: 'office' }] }] }),
      'plugin open': () => {
        throw item.error
      }
    })
    const result = await openOfficePanel({ run, timeoutMs: 200, log: (line) => logs.push(line) })
    assert.match(result, item.result)
    assert.ok(logs.includes(`open-office failed: ${item.log}`), `logs: ${logs.join(' | ')}`)
  }

  assert.equal(
    classifyOpenOfficeError(new Error('invalid_argument: No workspace is open in this window')).kind,
    'no_workspace'
  )
  assert.equal(
    classifyOpenOfficeError(new Error('invalid_argument: local has no panel office')).retryCandidate,
    true
  )
  assert.equal(
    classifyOpenOfficeError(new Error('runtime_error: Plugin service is not available on this runtime')).code,
    'plugin_service_unavailable'
  )
  assert.equal(classifyOpenOfficeError(cliError('plugin_system_disabled', 'Plugins are off')).code, 'plugin_system_disabled')
  assert.equal(classifyOpenOfficeError(cliError('plugin_blocked', 'blocked')).retryCandidate, false)
})

test('run returning {ok:false,error} for list and open is classified and retried', async () => {
  const logs = []
  const { calls, run } = makeRun({
    'plugin list': () => ({
      ok: false,
      error: { code: 'plugin_service_unavailable', message: 'Plugin service is not available on this runtime' }
    }),
    'plugin open': (args) => {
      if (args[2] === 'local.bot-office') {
        return { ok: false, error: { code: 'plugin_not_found', message: 'local.bot-office not found' } }
      }
      return { kind: 'panel', panelId: 'office' }
    }
  })
  const result = await openOfficePanel({ run, timeoutMs: 200, log: (line) => logs.push(line) })
  assert.equal(result, '已在右侧栏打开 Bot 办公室')
  assert.deepEqual(
    openCalls(calls).map((call) => call.args[2]),
    ['local.bot-office', 'xunserver.bot-office']
  )
  assert.ok(logs.includes('open-office list failed: plugin_service_unavailable'))
  assert.ok(logs.includes('open-office failed: plugin_not_found'))
  assert.ok(logs.includes('open-office ok'))
})

test('log codes come only from structured allowlisted codes and never leak sensitive prefixes', async () => {
  const markers = ['xunserver_secret123', 'token_abc_secret']
  for (const marker of markers) {
    const logs = []
    const openLogs = createOpenOfficeCommand({
      run: async (args) => {
        if (args.includes('list')) {
          return { plugins: [{ pluginKey: 'local.bot-office', status: 'idle', panels: [{ id: 'office' }] }] }
        }
        throw new Error(`${marker} failed to load`)
      },
      timeoutMs: 200,
      log: (line) => logs.push(line)
    })
    const openResult = await openLogs()
    assert.equal(openResult.includes(marker), false)
    assert.ok(logs.includes('open-office failed: cli_failed'))
    for (const line of logs) assert.equal(line.includes(marker), false)

    const structuredLogs = []
    const structured = createOpenOfficeCommand({
      run: async (args) => {
        if (args.includes('list')) {
          return { plugins: [{ pluginKey: 'local.bot-office', status: 'idle', panels: [{ id: 'office' }] }] }
        }
        throw cliError(marker, `${marker} failed to load`)
      },
      timeoutMs: 200,
      log: (line) => structuredLogs.push(line)
    })
    const structuredResult = await structured()
    assert.equal(structuredResult.includes(marker), false)
    assert.ok(structuredLogs.includes('open-office failed: cli_failed'))
    for (const line of structuredLogs) assert.equal(line.includes(marker), false)

    const listLogs = []
    const listResult = await openOfficePanel({
      run: async (args) => {
        if (args.includes('list')) throw new Error(`${marker} list failed`)
        return { kind: 'panel' }
      },
      timeoutMs: 200,
      log: (line) => listLogs.push(line)
    })
    assert.equal(listResult, '已在右侧栏打开 Bot 办公室')
    assert.ok(listLogs.includes('open-office list failed: cli_failed'))
    for (const line of listLogs) assert.equal(line.includes(marker), false)
  }

  const allowedLogs = []
  const allowed = createOpenOfficeCommand({
    run: async (args) => {
      if (args.includes('list')) {
        return { plugins: [{ pluginKey: 'local.bot-office', status: 'idle', panels: [{ id: 'office' }] }] }
      }
      throw cliError('plugin_system_disabled', 'Plugins are turned off')
    },
    timeoutMs: 200,
    log: (line) => allowedLogs.push(line)
  })
  const allowedResult = await allowed()
  assert.match(allowedResult, /Orca 插件系统已关闭/)
  assert.ok(allowedLogs.includes('open-office failed: plugin_system_disabled'))
})

test('UI CLI calls strip remote-selecting ORCA env vars and keep unrelated variables', async () => {
  const original = {
    ORCA_ENVIRONMENT: 'windows',
    ORCA_PAIRING_CODE: 'pair-code',
    ORCA_REMOTE_PAIRING: 'remote-pairing',
    ORCA_KEEP: 'yes',
    NODE_OPTIONS: '--require evil.js'
  }
  const sanitized = sanitizeUiCliEnv(original)
  assert.deepEqual(sanitized, { ORCA_KEEP: 'yes', NODE_OPTIONS: '--require evil.js' })
  assert.equal(original.ORCA_ENVIRONMENT, 'windows')

  let resolveEnv = null
  const captured = []
  const fakeExec = (command, args, options, callback) => {
    captured.push({ command, args: [...args], options })
    if (args.includes('list')) {
      callback(
        null,
        JSON.stringify({
          ok: true,
          result: { plugins: [{ pluginKey: 'xunserver.bot-office', status: 'idle', panels: [{ id: 'office' }] }] }
        }),
        ''
      )
      return
    }
    callback(null, JSON.stringify({ ok: true, result: { kind: 'panel' } }), '')
  }
  const result = await openOfficePanel({
    resolveCli: (env) => {
      resolveEnv = env
      return 'orca'
    },
    env: original,
    platform: 'win32',
    timeoutMs: 300,
    execFileImpl: fakeExec
  })
  assert.equal(result, '已在右侧栏打开 Bot 办公室')
  const strippedKeys = ['ORCA_ENVIRONMENT', 'ORCA_PAIRING_CODE', 'ORCA_REMOTE_PAIRING']
  for (const key of strippedKeys) {
    assert.equal(Object.keys(resolveEnv).some((name) => name.toUpperCase() === key), false)
    for (const call of captured) {
      assert.equal(
        Object.keys(call.options.env).some((name) => name.toUpperCase() === key),
        false,
        `child env leaked ${key}`
      )
    }
  }
  assert.equal(resolveEnv.ORCA_KEEP, 'yes')
  assert.equal(captured[0].options.env.ORCA_KEEP, 'yes')
  assert.equal(captured[0].options.env.NODE_OPTIONS, undefined)
  assert.equal(original.ORCA_ENVIRONMENT, 'windows')
})

test('in-flight command guard resets after success and failure', async () => {
  let listCount = 0
  let openCount = 0
  let failOpen = false
  let gate = null
  let release = null
  const command = createOpenOfficeCommand({
    run: async (args) => {
      if (args.includes('list')) {
        listCount += 1
        if (gate) await gate
        return { plugins: [{ pluginKey: 'local.bot-office', status: 'idle', panels: [{ id: 'office' }] }] }
      }
      openCount += 1
      if (gate) await gate
      if (failOpen) throw cliError('no_desktop', 'Showing plugin panels is only available in the Orca desktop app')
      return { kind: 'panel' }
    },
    timeoutMs: 500
  })
  gate = new Promise((resolve) => {
    release = resolve
  })
  const first = command()
  const second = command()
  assert.equal(first, second)
  release()
  assert.equal(await first, '已在右侧栏打开 Bot 办公室')
  assert.equal(await second, '已在右侧栏打开 Bot 办公室')
  assert.equal(listCount, 1)
  assert.equal(openCount, 1)

  gate = null
  assert.equal(await command(), '已在右侧栏打开 Bot 办公室')
  assert.equal(listCount, 2)
  assert.equal(openCount, 2)

  failOpen = true
  gate = new Promise((resolve) => {
    release = resolve
  })
  const third = command()
  const fourth = command()
  assert.equal(third, fourth)
  release()
  assert.equal(await third, '只有 Orca 桌面窗口可以打开右侧栏面板')
  assert.equal(await fourth, '只有 Orca 桌面窗口可以打开右侧栏面板')
  assert.equal(listCount, 3)
  assert.equal(openCount, 3)

  failOpen = false
  gate = null
  assert.equal(await command(), '已在右侧栏打开 Bot 办公室')
  assert.equal(listCount, 4)
  assert.equal(openCount, 4)
})

test('worker registered openOffice command invokes CLI and keeps office.snapshot registration', async () => {
  const panels = new Map()
  const commands = new Map()
  const calls = []
  const logs = []
  activate(
    {
      panels: {
        handle(id, handler) {
          panels.set(id, handler)
        }
      },
      commands: {
        register(id, handler) {
          commands.set(id, handler)
        }
      },
      log(line) {
        logs.push(line)
      }
    },
    {
      run: async (args) => {
        calls.push([...args])
        if (args.includes('list')) {
          return { plugins: [{ pluginKey: 'local.bot-office', status: 'idle', panels: [{ id: 'office' }] }] }
        }
        return { kind: 'panel' }
      },
      timeoutMs: 200
    }
  )
  assert.equal(typeof panels.get('office.snapshot'), 'function')
  const handler = commands.get('openOffice')
  assert.equal(typeof handler, 'function')
  const result = await handler()
  assert.equal(result, '已在右侧栏打开 Bot 办公室')
  assert.deepEqual(calls.map((args) => args.slice(0, 2)), [
    ['plugin', 'list'],
    ['plugin', 'open']
  ])
  assert.equal(calls[1][2], 'local.bot-office')
  assert.ok(logs.includes('open-office ok'))

  let snapshotRegistered = false
  activate({
    panels: {
      handle(id) {
        if (id === 'office.snapshot') snapshotRegistered = true
      }
    }
  })
  assert.equal(snapshotRegistered, true)
})

test('openOfficePanel clears per-call timers after list and open settle', async () => {
  const realSetTimeout = globalThis.setTimeout
  const realClearTimeout = globalThis.clearTimeout
  const active = new Set()
  globalThis.setTimeout = (callback, delay, ...args) => {
    let id = null
    id = realSetTimeout(
      () => {
        active.delete(id)
        callback(...args)
      },
      delay
    )
    active.add(id)
    return id
  }
  globalThis.clearTimeout = (id) => {
    active.delete(id)
    return realClearTimeout(id)
  }
  try {
    const result = await openOfficePanel({
      run: async (args) =>
        args.includes('list')
          ? { plugins: [{ pluginKey: 'local.bot-office', status: 'idle', panels: [{ id: 'office' }] }] }
          : { kind: 'panel' },
      timeoutMs: 200
    })
    assert.equal(result, '已在右侧栏打开 Bot 办公室')
    assert.equal(active.size, 0)
  } finally {
    globalThis.setTimeout = realSetTimeout
    globalThis.clearTimeout = realClearTimeout
  }
})

test('manifest declares consistent status bar entry, engine floor, tooltip and no capabilities', () => {
  const manifestPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'orca-plugin.json')
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  assert.equal(manifest.manifestVersion, 2)
  assert.equal(manifest.execution, 'trusted-worker')
  assert.equal(manifest.pluginApi, 1)
  assert.ok(Array.isArray(manifest.capabilities))
  assert.equal(manifest.capabilities.length, 0)
  const engineMatch = /^>=\s*(\d+)\.(\d+)\.(\d+)$/.exec(String(manifest.engines?.orca ?? ''))
  assert.ok(engineMatch, `unexpected engines.orca: ${manifest.engines?.orca}`)
  const engine = [Number(engineMatch[1]), Number(engineMatch[2]), Number(engineMatch[3])]
  const floor = [1, 4, 248]
  const engineAtLeastFloor =
    engine[0] > floor[0] ||
    (engine[0] === floor[0] &&
      (engine[1] > floor[1] || (engine[1] === floor[1] && engine[2] >= floor[2])))
  assert.equal(engineAtLeastFloor, true, `engines.orca ${manifest.engines?.orca} below 1.4.248`)

  const panels = manifest.contributes?.panels ?? []
  const officePanel = panels.find((panel) => panel.id === 'office')
  assert.ok(officePanel)
  assert.equal(officePanel.entry, 'src/panel.html')
  const commands = manifest.contributes?.commands ?? []
  const statusItems = manifest.contributes?.statusBarItems ?? []
  const openCommand = commands.find((command) => command.id === 'openOffice')
  assert.ok(openCommand)
  const officeItem = statusItems.find((item) => item.id === 'office')
  assert.ok(officeItem)
  assert.equal(officeItem.command, 'openOffice')
  assert.equal(officeItem.text, '办公室')
  assert.equal(officeItem.icon, 'bot')
  assert.equal(typeof officeItem.tooltip, 'string')
  assert.ok(officeItem.tooltip.length <= 256)
  assert.match(officeItem.tooltip, /像素 Bot 办公室/)
  if (openCommand.action === 'sidebar.right.toggle') {
    assert.match(officeItem.tooltip, /切换右侧栏/)
    assert.match(officeItem.tooltip, /展开后.*(机器人图标|手选|选择 Bot 办公室)/)
  } else {
    assert.equal(openCommand.action, undefined)
    assert.match(officeItem.tooltip, /展开右侧栏/)
    assert.match(officeItem.tooltip, /选中 Bot 办公室/)
  }
  assert.ok(statusItems.length <= 8)
  for (const item of statusItems) {
    assert.ok(commands.some((command) => command.id === item.command))
  }
})
