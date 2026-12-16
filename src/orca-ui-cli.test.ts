// @ts-nocheck -- the runtime modules are plain ESM; these tests run through `orca plugin test`.
import path from 'node:path'
import { assert, test } from 'orca/testing'
import {
  buildPluginKeyCandidates,
  classifyOpenOfficeError,
  createOpenOfficeCommand,
  openOfficePanel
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
