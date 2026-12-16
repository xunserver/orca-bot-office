import { execFile, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  buildErrorSnapshot,
  buildSampleSnapshot,
  buildSnapshot,
  classifyDispatchHost,
  clip,
  extractDispatchSessionId,
  isInFlightDispatch,
  isValidWorkerShow
} from './office-data.mjs'

const MAX_WORKER_PAGES = 20
const MAX_CHAT_BOTS = 50
const MAX_WORKER_SHOWS = 20
export const COLLECT_BUDGET_MS = 10000
export const COLLECT_CONCURRENCY = 4

const STRIPPED_CHILD_ENV_KEYS = new Set([
  'ELECTRON_RUN_AS_NODE',
  'NODE_OPTIONS',
  'NODE_REPL_EXTERNAL_MODULE',
  'BUN_OPTIONS',
  'BUN_INSPECT',
  'BUN_INSPECT_CONNECT_TO'
])

const WINDOWS_CLI_NAMES = ['orca.cmd', 'orca.exe', 'orca.bat', 'orca']
const POSIX_CLI_NAMES = ['orca']
const CMD_META_CHARS = /([()\][%!^"`<>&|;, *?])/g

export function sanitizeChildEnv(env = process.env) {
  const clean = {}
  if (!env || typeof env !== 'object') return clean
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) continue
    if (STRIPPED_CHILD_ENV_KEYS.has(String(key).toUpperCase())) continue
    clean[key] = value
  }
  return clean
}

function stripQuotes(value) {
  const text = String(value ?? '').trim()
  if (text.length >= 2 && text.startsWith('"') && text.endsWith('"')) return text.slice(1, -1)
  return text
}

function getEnvValue(env, name, caseInsensitive = false) {
  if (!env || typeof env !== 'object') return ''
  if (Object.prototype.hasOwnProperty.call(env, name) && env[name] !== undefined && env[name] !== null) {
    return String(env[name])
  }
  if (caseInsensitive) {
    const lower = String(name).toLowerCase()
    for (const key of Object.keys(env)) {
      if (key.toLowerCase() === lower && env[key] !== undefined && env[key] !== null) {
        return String(env[key])
      }
    }
  }
  return ''
}

function escapeCmdCommand(value) {
  return String(value).replace(CMD_META_CHARS, '^$1')
}

function escapeCmdArgument(value) {
  let arg = String(value)
  arg = arg.replace(/(?=(\\+?)?)\1"/g, '$1$1\\"')
  arg = arg.replace(/(?=(\\+?)?)\1$/, '$1$1')
  arg = `"${arg}"`
  arg = arg.replace(CMD_META_CHARS, '^$1')
  return arg
}

function normalizeCliSpec(cli) {
  if (cli && typeof cli === 'object') {
    const command = String(cli.command ?? cli.executable ?? cli.path ?? '')
    const argsPrefix = Array.isArray(cli.argsPrefix) ? cli.argsPrefix.map((arg) => String(arg)) : []
    const env =
      cli.env && typeof cli.env === 'object' && !Array.isArray(cli.env) ? cli.env : {}
    return { command, argsPrefix, env }
  }
  return { command: String(cli ?? ''), argsPrefix: [], env: {} }
}

export function buildCliInvocation(cli, args = [], options = {}) {
  const platform = options.platform || process.platform
  const env = options.env || process.env
  const spec = normalizeCliSpec(cli)
  const list = [
    ...spec.argsPrefix,
    ...(Array.isArray(args) ? args.map((arg) => String(arg)) : [])
  ]
  const command = spec.command
  if (platform === 'win32' && /\.(?:cmd|bat)$/i.test(command)) {
    const normalized = path.win32.normalize(command)
    const commandLine = [escapeCmdCommand(normalized), ...list.map((arg) => escapeCmdArgument(arg))].join(' ')
    const comspec = stripQuotes(getEnvValue(env, 'ComSpec', true)) || 'cmd.exe'
    return {
      command: comspec,
      args: ['/d', '/s', '/c', `"${commandLine}"`],
      options: { windowsVerbatimArguments: true }
    }
  }
  return { command, args: list, options: {} }
}

function pathApiFor(platform) {
  return platform === 'win32' ? path.win32 : path
}

function makeCandidateChecker(options, platform) {
  const fsImpl = options.fs || fs
  if (typeof options.isExecutable === 'function') return options.isExecutable
  if (typeof options.existsSync === 'function') return options.existsSync
  const accessSync =
    fsImpl && typeof fsImpl.accessSync === 'function' ? fsImpl.accessSync.bind(fsImpl) : null
  const constants =
    (fsImpl && fsImpl.constants) || (options.constants) || fs.constants || {}
  if (accessSync) {
    const mode =
      platform === 'win32' ? (constants.F_OK === undefined ? 0 : constants.F_OK) : (constants.X_OK === undefined ? 0 : constants.X_OK)
    return (candidate) => {
      try {
        accessSync(candidate, mode)
        return true
      } catch {
        return false
      }
    }
  }
  if (fsImpl && typeof fsImpl.existsSync === 'function') {
    return (candidate) => Boolean(fsImpl.existsSync(candidate))
  }
  return () => false
}

function isOrcaDesktopExecutable(candidate, env, isWindows, pathImpl) {
  if (!isWindows) return false
  const normalized = pathImpl.normalize(String(candidate)).toLowerCase()
  if (!normalized.endsWith('orca.exe')) return false
  const parent = pathImpl.dirname(normalized)
  const parentName = pathImpl.basename(parent).toLowerCase()
  const grandName = pathImpl.basename(pathImpl.dirname(parent)).toLowerCase()
  if (
    parentName === 'orca' &&
    (grandName === 'programs' ||
      grandName === 'program files' ||
      grandName === 'program files (x86)')
  ) {
    return true
  }
  const localAppData = stripQuotes(getEnvValue(env, 'LOCALAPPDATA', true)).toLowerCase()
  if (localAppData) {
    const desktopRoot = pathImpl.join(localAppData, 'Programs', 'orca').toLowerCase()
    if (parent === pathImpl.normalize(desktopRoot).toLowerCase()) return true
  }
  return false
}

function splitPathList(value, platform) {
  const separator = platform === 'win32' ? ';' : ':'
  return String(value || '')
    .split(separator)
    .map((entry) => stripQuotes(entry))
    .filter(Boolean)
}

function normalizeWhereResult(result) {
  if (Array.isArray(result)) return result.map((line) => String(line ?? '').trim()).filter(Boolean)
  return String(result ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
}

function defaultWhereSync(command) {
  if (process.platform !== 'win32') return []
  try {
    const output = execFileSync('where.exe', [command], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 2000,
      maxBuffer: 1024 * 1024
    })
    return normalizeWhereResult(output)
  } catch {
    return []
  }
}

export function resolveOrcaCli(env = process.env, options = {}) {
  const platform = options.platform || process.platform
  const isWindows = platform === 'win32'
  const pathImpl = pathApiFor(platform)
  const exists = makeCandidateChecker(options, platform)
  const names = isWindows ? WINDOWS_CLI_NAMES : POSIX_CLI_NAMES
  const desktopCandidates = []
  const tryCandidate = (rawCandidate) => {
    const candidate = stripQuotes(rawCandidate)
    if (!candidate) return null
    if (isOrcaDesktopExecutable(candidate, env, isWindows, pathImpl)) {
      if (exists(candidate) && !desktopCandidates.includes(candidate)) desktopCandidates.push(candidate)
      return null
    }
    return exists(candidate) ? candidate : null
  }

  const commandValue = stripQuotes(getEnvValue(env, 'ORCA_CLI_COMMAND', isWindows))
  if (commandValue) {
    const variants =
      isWindows && !pathImpl.extname(commandValue)
        ? [commandValue, `${commandValue}.cmd`, `${commandValue}.exe`, `${commandValue}.bat`]
        : [commandValue]
    for (const variant of variants) {
      const found = tryCandidate(variant)
      if (found) return found
    }
  }

  const directories = []
  const addDirectory = (dir) => {
    const cleaned = stripQuotes(dir)
    if (cleaned && !directories.includes(cleaned)) directories.push(cleaned)
  }
  const binDir = stripQuotes(getEnvValue(env, 'ORCA_CLI_BIN_DIR', isWindows))
  if (binDir) addDirectory(binDir)
  for (const key of ['ORCA_USER_DATA_PATH', 'ORCA_USER_DATA']) {
    const dataDir = stripQuotes(getEnvValue(env, key, isWindows))
    if (dataDir) addDirectory(pathImpl.join(dataDir, 'cli', 'bin'))
  }
  if (isWindows) {
    const appData = stripQuotes(getEnvValue(env, 'APPDATA', true))
    const localAppData = stripQuotes(getEnvValue(env, 'LOCALAPPDATA', true))
    const userProfile =
      stripQuotes(getEnvValue(env, 'USERPROFILE', true)) ||
      stripQuotes(getEnvValue(env, 'HOME', true)) ||
      stripQuotes(options.homedir || '') ||
      os.homedir()
    if (appData) addDirectory(pathImpl.join(appData, 'orca', 'cli', 'bin'))
    if (localAppData) {
      addDirectory(pathImpl.join(localAppData, 'orca', 'cli', 'bin'))
      addDirectory(pathImpl.join(localAppData, 'Programs', 'orca', 'cli', 'bin'))
    }
    if (userProfile) {
      addDirectory(pathImpl.join(userProfile, '.config', 'orca', 'cli', 'bin'))
      addDirectory(pathImpl.join(userProfile, 'AppData', 'Roaming', 'orca', 'cli', 'bin'))
      addDirectory(pathImpl.join(userProfile, 'AppData', 'Local', 'orca', 'cli', 'bin'))
    }
  } else {
    const home =
      stripQuotes(getEnvValue(env, 'HOME')) ||
      stripQuotes(options.homedir || '') ||
      os.homedir()
    if (home) {
      addDirectory(pathImpl.join(home, '.config', 'orca', 'cli', 'bin'))
      addDirectory(pathImpl.join(home, '.local', 'bin'))
    }
  }
  for (const dir of directories) {
    for (const name of names) {
      const found = tryCandidate(pathImpl.join(dir, name))
      if (found) return found
    }
  }

  if (isWindows) {
    const pathValue = getEnvValue(env, 'PATH', true)
    for (const dir of splitPathList(pathValue, platform)) {
      for (const name of names) {
        const found = tryCandidate(pathImpl.join(dir, name))
        if (found) return found
      }
    }
    const whereSync =
      options.whereSync || (process.platform === 'win32' ? defaultWhereSync : null)
    if (typeof whereSync === 'function') {
      let result = []
      try {
        result = whereSync('orca', env || {})
      } catch {
        result = []
      }
      for (const line of normalizeWhereResult(result)) {
        const found = tryCandidate(line)
        if (found) return found
      }
    }
    const localAppData = stripQuotes(getEnvValue(env, 'LOCALAPPDATA', true))
    const knownDesktopExecutables = []
    if (localAppData) {
      knownDesktopExecutables.push(pathImpl.join(localAppData, 'Programs', 'orca', 'orca.exe'))
    }
    for (const programFilesKey of ['ProgramFiles', 'ProgramW6432', 'ProgramFiles(x86)']) {
      const programFiles = stripQuotes(getEnvValue(env, programFilesKey, true))
      if (programFiles) {
        knownDesktopExecutables.push(pathImpl.join(programFiles, 'orca', 'orca.exe'))
      }
    }
    for (const candidate of knownDesktopExecutables) {
      if (
        isOrcaDesktopExecutable(candidate, env, isWindows, pathImpl) &&
        exists(candidate) &&
        !desktopCandidates.includes(candidate)
      ) {
        desktopCandidates.push(candidate)
      }
    }
    for (const exe of desktopCandidates) {
      const bundledCli = pathImpl.join(
        pathImpl.dirname(exe),
        'resources',
        'orcad-template',
        'out',
        'cli',
        'index.js'
      )
      if (exists(bundledCli)) {
        return {
          command: exe,
          argsPrefix: [bundledCli],
          env: { ELECTRON_RUN_AS_NODE: '1' }
        }
      }
    }
    if (desktopCandidates.length > 0) {
      throw new Error(
        `未找到可用的 Orca CLI，检测到 Orca Desktop Electron 程序（${clip(desktopCandidates[0], 120)}）且缺少内置 CLI 脚本，不能直接作为 CLI；请设置 ORCA_CLI_COMMAND 或 ORCA_CLI_BIN_DIR`
      )
    }
  }
  return 'orca'
}

export function parseCliJson(text) {
  const raw = String(text ?? '').trim()
  if (!raw) throw new Error('orca CLI 输出为空')
  try {
    return JSON.parse(raw)
  } catch {
    const start = raw.indexOf('{')
    const end = raw.lastIndexOf('}')
    if (start >= 0 && end > start) {
      return JSON.parse(raw.slice(start, end + 1))
    }
    throw new Error(`orca CLI 返回非 JSON：${clip(raw, 80)}`)
  }
}

function formatCliErrorPayload(payload) {
  if (!payload) return null
  if (typeof payload === 'string') return payload.trim() || null
  if (typeof payload !== 'object') return null
  const code = payload.code ? String(payload.code).trim() : ''
  const message = payload.message ? String(payload.message).trim() : ''
  if (message) return code ? `${code}: ${message}` : message
  if (code) return code
  return null
}

function parseStdoutCliError(stdout) {
  const raw = String(stdout ?? '').trim()
  if (!raw) return null
  try {
    const parsed = parseCliJson(raw)
    if (parsed && parsed.ok === false) {
      return formatCliErrorPayload(parsed.error) || 'orca CLI 调用失败'
    }
  } catch {
    // fall through to stderr/error.message
  }
  return null
}

function sanitizeCliError(text, cli) {
  let value = String(text ?? '').trim()
  if (!value) return ''
  value = value.replace(/Command failed:.*$/im, '').trim()
  if (cli) value = value.split(String(cli)).join('orca')
  return clip(value, 180)
}

function timeoutLabel(timeoutMs) {
  const ms = Number(timeoutMs)
  if (!Number.isFinite(ms) || ms <= 0) return '0 秒'
  return ms < 1000 ? `${Math.round(ms)} 毫秒` : `${Math.round(ms / 1000)} 秒`
}

function createTimeoutError(timeoutMs) {
  const error = new Error(`orca CLI 调用超时（超过 ${timeoutLabel(timeoutMs)}）`)
  error.code = 'timeout'
  return error
}

function createBudgetError() {
  const error = new Error('采集时间预算耗尽')
  error.code = 'timeout'
  return error
}

function createAbortError(message = '采集已取消') {
  const error = new Error(message)
  error.code = 'aborted'
  return error
}

function abortReasonToError(reason, fallbackMessage) {
  if (reason && typeof reason === 'object' && typeof reason.message === 'string') {
    if (reason.code === 'timeout' || reason.code === 'aborted') return reason
    const wrapped = new Error(reason.message)
    wrapped.code = reason.code || 'aborted'
    return wrapped
  }
  if (typeof reason === 'string' && reason.trim()) return createAbortError(reason.trim())
  return createAbortError(fallbackMessage)
}

function isBudgetError(error) {
  return Boolean(error && error.code === 'timeout' && /预算/.test(String(error.message || '')))
}

function listChildProcessIds(pid) {
  const children = []
  const seen = new Set()
  const add = (value) => {
    const id = Number(value)
    if (Number.isInteger(id) && id > 0 && id !== pid && !seen.has(id)) {
      seen.add(id)
      children.push(id)
    }
  }
  try {
    const taskDir = `/proc/${pid}/task`
    for (const tid of fs.readdirSync(taskDir)) {
      try {
        const raw = fs.readFileSync(`/proc/${pid}/task/${tid}/children`, 'utf8').trim()
        for (const part of raw.split(/\s+/)) if (part) add(part)
      } catch {
        // Task may have exited between reads.
      }
    }
  } catch {
    // Non-Linux hosts fall back to ps below.
  }
  if (children.length === 0 && process.platform !== 'win32') {
    try {
      const output = execFileSync('ps', ['-eo', 'pid=,ppid='], {
        encoding: 'utf8',
        timeout: 1000,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore']
      })
      for (const line of output.split(/\r?\n/)) {
        const parts = line.trim().split(/\s+/)
        if (parts.length >= 2 && Number(parts[1]) === pid) add(parts[0])
      }
    } catch {
      // The process table may be unavailable in restricted environments.
    }
  }
  return children
}

function collectDescendantsPostOrder(pid, seen = new Set(), ordered = []) {
  if (!Number.isInteger(pid) || pid <= 0 || seen.has(pid)) return ordered
  seen.add(pid)
  for (const childPid of listChildProcessIds(pid)) {
    collectDescendantsPostOrder(childPid, seen, ordered)
  }
  ordered.push(pid)
  return ordered
}

let reapTokenSeq = 0

function listMarkedProcessIds(token) {
  if (!token || process.platform !== 'linux') return []
  const found = []
  let entries
  try {
    entries = fs.readdirSync('/proc')
  } catch {
    return found
  }
  const marker = `ORCA_BOT_OFFICE_REAP_TOKEN=${token}`
  for (const entry of entries) {
    if (!/^\d+$/.test(entry)) continue
    const pid = Number(entry)
    if (pid === process.pid || pid <= 0) continue
    let environ
    try {
      environ = fs.readFileSync(`/proc/${entry}/environ`, 'utf8')
    } catch {
      continue
    }
    if (environ.split('\0').includes(marker)) found.push(pid)
  }
  return found
}

function scheduleReapSweep(token, delayMs) {
  if (!token || process.platform !== 'linux') return
  try {
    const timer = setTimeout(() => {
      for (const pid of listMarkedProcessIds(token)) {
        try {
          process.kill(pid, 'SIGKILL')
        } catch {
          // Process may have exited already.
        }
      }
    }, delayMs)
    if (timer && typeof timer.unref === 'function') timer.unref()
  } catch {
    // Ignore timer scheduling failures during cleanup.
  }
}

function killChildTree(child, reapToken) {
  if (!child || typeof child !== 'object') return
  const pid = Number(child.pid)
  if (!Number.isInteger(pid) || pid <= 0) return
  if (process.platform === 'win32') {
    try {
      execFileSync('taskkill.exe', ['/pid', String(pid), '/T', '/F'], {
        windowsHide: true,
        timeout: 2000,
        stdio: 'ignore'
      })
    } catch {
      // The child may already have exited.
    }
  } else {
    const killPid = (targetPid) => {
      try {
        process.kill(targetPid, 'SIGKILL')
      } catch {
        // Already exited or not permitted.
      }
    }
    for (let pass = 0; pass < 3; pass += 1) {
      try {
        process.kill(-pid, 'SIGKILL')
      } catch {
        // The child is not a process-group leader (or the group is already gone).
      }
      const descendants = collectDescendantsPostOrder(pid)
      for (let index = 0; index < descendants.length; index += 1) killPid(descendants[index])
      const marked = listMarkedProcessIds(reapToken)
      for (const markedPid of marked) killPid(markedPid)
    }
    scheduleReapSweep(reapToken, 15)
    scheduleReapSweep(reapToken, 80)
  }
  try {
    if (typeof child.kill === 'function' && !child.killed) child.kill('SIGKILL')
  } catch {
    // Ignore cleanup failures after the call has settled.
  }
}

function callWithTimeout(runFn, timeoutMs, parentSignal) {
  return new Promise((resolve, reject) => {
    if (!(timeoutMs > 0)) {
      reject(createTimeoutError(timeoutMs))
      return
    }
    if (parentSignal?.aborted) {
      reject(abortReasonToError(parentSignal.reason))
      return
    }
    const childController = new AbortController()
    let settled = false
    const cleanup = () => {
      clearTimeout(timer)
      if (parentSignal) parentSignal.removeEventListener('abort', onAbort)
    }
    const fail = (error, abortChild = true) => {
      if (settled) return
      settled = true
      cleanup()
      if (abortChild) {
        try {
          childController.abort(error)
        } catch {
          // Aborting an already aborted controller is harmless.
        }
      }
      reject(error)
    }
    const succeed = (value) => {
      if (settled) return
      settled = true
      cleanup()
      resolve(value)
    }
    const timer = setTimeout(() => fail(createTimeoutError(timeoutMs)), timeoutMs)
    const onAbort = () => fail(abortReasonToError(parentSignal.reason))
    if (parentSignal) parentSignal.addEventListener('abort', onAbort, { once: true })
    let pending
    try {
      pending = runFn({ timeoutMs, signal: childController.signal })
    } catch (error) {
      fail(error, false)
      return
    }
    Promise.resolve(pending).then(succeed, (error) => fail(error, false))
  })
}

function createCollectionQueue({ limit = COLLECT_CONCURRENCY, deadlineAt, signal } = {}) {
  const maxConcurrency = Math.max(1, Math.floor(Number(limit) || COLLECT_CONCURRENCY))
  const queued = []
  let running = 0
  let runningHigh = 0
  let reserved = 0
  let stopped = false
  let stopError = null
  let disposed = false

  const skippedResult = (error) => ({
    ok: false,
    error,
    skipped: true,
    reason: isBudgetError(error) || (signal?.aborted && isBudgetError(signal.reason)) ? 'budget' : error?.code === 'aborted' ? 'aborted' : 'timeout'
  })

  const stopAllPending = () => {
    if (stopped) return
    stopped = true
    stopError = abortReasonToError(signal?.reason)
    while (queued.length > 0) {
      const entry = queued.shift()
      entry.resolve(skippedResult(stopError))
    }
  }

  const onAbort = () => stopAllPending()
  if (signal) {
    if (signal.aborted) stopAllPending()
    else signal.addEventListener('abort', onAbort, { once: true })
  }

  const pickNext = () => {
    if (stopped) return -1
    const highIndex = queued.findIndex((entry) => entry.priority === 'high')
    if (highIndex >= 0 && running < maxConcurrency) return highIndex
    const unreservedSlots = Math.max(0, reserved - runningHigh)
    const normalLimit = maxConcurrency - unreservedSlots
    if (running < normalLimit) return queued.findIndex((entry) => entry.priority !== 'high')
    return -1
  }

  const pump = () => {
    if (disposed) return
    while (true) {
      const index = pickNext()
      if (index < 0) return
      const [entry] = queued.splice(index, 1)
      const nowMs = Date.now()
      if (nowMs >= deadlineAt) {
        entry.resolve(skippedResult(createBudgetError()))
        continue
      }
      const remaining = entry.deadlineAt - nowMs
      if (remaining <= 0) {
        const error = nowMs >= deadlineAt ? createBudgetError() : createTimeoutError(entry.timeoutMs)
        entry.resolve(skippedResult(error))
        continue
      }
      running += 1
      const isHigh = entry.priority === 'high'
      if (isHigh) runningHigh += 1
      callWithTimeout(entry.invoke, remaining, signal).then(
        (value) => entry.resolve({ ok: true, value }),
        (error) => entry.resolve({ ok: false, error, skipped: false })
      ).finally(() => {
        running -= 1
        if (isHigh) runningHigh -= 1
        pump()
      })
    }
  }

  return {
    enqueue({ priority = 'normal', timeoutMs, invoke }) {
      if (stopped) return Promise.resolve(skippedResult(stopError || abortReasonToError(signal?.reason)))
      return new Promise((resolve) => {
        queued.push({
          priority,
          timeoutMs,
          invoke,
          resolve,
          deadlineAt: Math.min(deadlineAt, Date.now() + timeoutMs)
        })
        pump()
      })
    },
    setReserved(count) {
      reserved = Math.max(0, Math.min(maxConcurrency, Math.floor(Number(count) || 0)))
      pump()
    },
    isStopped() {
      return stopped
    },
    dispose(reasonError) {
      if (disposed) return
      disposed = true
      stopped = true
      const reason = reasonError || stopError || abortReasonToError(signal?.reason, '采集已结束')
      if (!stopError) stopError = reason
      while (queued.length > 0) {
        const entry = queued.shift()
        entry.resolve(skippedResult(reason))
      }
      if (signal) signal.removeEventListener('abort', onAbort)
    }
  }
}

export function runOrcaJson(
  args,
  {
    cli = resolveOrcaCli(),
    timeoutMs = 8000,
    env = process.env,
    platform = process.platform,
    execFileImpl = execFile,
    signal
  } = {}
) {
  const spec = normalizeCliSpec(cli)
  const childEnv = sanitizeChildEnv(env)
  for (const [key, value] of Object.entries(spec.env)) {
    if (value === undefined) continue
    if (key.toUpperCase() === 'ELECTRON_RUN_AS_NODE') {
      childEnv.ELECTRON_RUN_AS_NODE = value === true ? '1' : value === false ? '0' : String(value)
    } else {
      Object.assign(childEnv, sanitizeChildEnv({ [key]: value }))
    }
  }
  const reapToken = `orca-bot-office-${process.pid}-${++reapTokenSeq}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
  childEnv.ORCA_BOT_OFFICE_REAP_TOKEN = reapToken
  const invocation = buildCliInvocation(cli, args, { platform, env: childEnv })
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortReasonToError(signal.reason, 'orca CLI 调用已取消'))
      return
    }
    let settled = false
    let child = null
    let timer = null
    const cleanup = () => {
      if (timer) clearTimeout(timer)
      if (signal) signal.removeEventListener('abort', onAbort)
    }
    const finishError = (error) => {
      if (settled) return
      settled = true
      cleanup()
      reject(error)
    }
    const finishValue = (value) => {
      if (settled) return
      settled = true
      cleanup()
      resolve(value)
    }
    const onAbort = () => {
      killChildTree(child, reapToken)
      finishError(abortReasonToError(signal.reason, 'orca CLI 调用已取消'))
    }
    if (signal) signal.addEventListener('abort', onAbort, { once: true })
    if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
      timer = setTimeout(() => {
        killChildTree(child, reapToken)
        finishError(createTimeoutError(timeoutMs))
      }, Math.max(0, timeoutMs - 5))
    }
    const execOptions = {
      timeout: timeoutMs,
      maxBuffer: 16 * 1024 * 1024,
      encoding: 'utf8',
      windowsHide: true,
      env: childEnv,
      ...(signal ? { signal } : {}),
      ...(platform === 'win32' ? {} : { detached: true }),
      ...invocation.options
    }
    try {
      child = execFileImpl(
        invocation.command,
        invocation.args,
        execOptions,
        (error, stdout, stderr) => {
          if (error) {
            if (error.killed === true || error.code === 'ETIMEDOUT') {
              killChildTree(child, reapToken)
              finishError(createTimeoutError(timeoutMs))
              return
            }
            if (error.name === 'AbortError' || error.code === 'ABORT_ERR' || signal?.aborted) {
              killChildTree(child, reapToken)
              finishError(abortReasonToError(signal?.reason, 'orca CLI 调用已取消'))
              return
            }
            const stdoutDetail = parseStdoutCliError(stdout)
            if (stdoutDetail) {
              finishError(new Error(stdoutDetail))
              return
            }
            const stderrDetail = sanitizeCliError(stderr, spec.command)
            if (stderrDetail) {
              finishError(new Error(stderrDetail))
              return
            }
            const messageDetail = sanitizeCliError(error.message, spec.command)
            if (messageDetail) {
              finishError(new Error(messageDetail))
              return
            }
            const exitCode = error.code === undefined || error.code === null ? '未知' : error.code
            finishError(new Error(`orca CLI 调用失败（退出码 ${exitCode}）`))
            return
          }
          let parsed
          try {
            parsed = parseCliJson(stdout)
          } catch (parseError) {
            finishError(parseError)
            return
          }
          if (parsed && parsed.ok === false) {
            finishError(new Error(formatCliErrorPayload(parsed.error) || 'orca CLI 调用失败'))
            return
          }
          finishValue(parsed && typeof parsed === 'object' && 'result' in parsed ? parsed.result : parsed)
        }
      )
    } catch (error) {
      finishError(error)
    }
  })
}

function dedupeWorkers(workers) {
  const seen = new Set()
  const result = []
  let duplicateCount = 0
  for (let index = 0; index < workers.length; index += 1) {
    const worker = workers[index]
    if (!worker || typeof worker !== 'object') continue
    const key = String(worker.dispatchId || worker.taskId || '').trim() || `anonymous:${index}`
    if (seen.has(key)) {
      duplicateCount += 1
      continue
    }
    seen.add(key)
    result.push(worker)
  }
  return { workers: result, duplicateCount }
}

function isPaginationNotice(warning) {
  const text = String(warning ?? '')
  return (
    /^Showing \d+ of \d+ Dispatches, newest first;/i.test(text) &&
    /page\.nextCursor|--cursor/i.test(text)
  )
}

async function fetchWorkerPages({ callPage, setReserved, notes, isBudgetExpired }) {
  const collected = []
  const warnings = []
  const scopeSources = new Set()
  let reportedTotal = null
  let cursor = null
  let pages = 0
  let incomplete = false
  let error = null
  setReserved(true)
  try {
    while (true) {
      const args = ['orchestration', 'worker-list', '--full', '--json']
      if (cursor) args.push('--cursor', cursor)
      if (isBudgetExpired()) {
        incomplete = true
        error = createBudgetError()
        notes.push(
          pages === 0
            ? 'worker-list 获取失败：采集时间预算耗尽'
            : `worker-list 第 ${pages + 1} 页获取失败：采集时间预算耗尽`
        )
        break
      }
      const callResult = await callPage(args)
      if (!callResult.ok) {
        incomplete = true
        error = callResult.error
        const detail = clip(callResult.error?.message || callResult.error || '未知错误', 70)
        notes.push(
          pages === 0
            ? `worker-list 获取失败：${detail}`
            : `worker-list 第 ${pages + 1} 页获取失败：${detail}`
        )
        break
      }
      const result = callResult.value
      if (!result || typeof result !== 'object' || !Array.isArray(result.workers)) {
        incomplete = true
        error = new Error('worker-list 返回结构无效')
        notes.push(pages === 0 ? 'worker-list 返回结构无效' : `worker-list 第 ${pages + 1} 页返回结构无效`)
        break
      }
      collected.push(...result.workers)
      if (Array.isArray(result.warnings)) {
        warnings.push(...result.warnings.filter(Boolean).map(String))
      }
      const scope = result.scope && typeof result.scope === 'object' ? result.scope : null
      if (scope && scope.source !== undefined && scope.source !== null) {
        const source = String(scope.source).trim().toLowerCase()
        if (source && source !== 'all') scopeSources.add(source)
      }
      const page = result.page && typeof result.page === 'object' ? result.page : null
      if (page && typeof page.total === 'number' && Number.isFinite(page.total) && page.total >= 0) {
        reportedTotal = page.total
      }
      const nextCursor = String((page && page.nextCursor) || result.nextCursor || '').trim() || null
      const hasMore = page ? Boolean(page.hasMore) : Boolean(nextCursor)
      pages += 1
      if (!hasMore) {
        cursor = null
        break
      }
      if (!nextCursor) {
        incomplete = true
        error = new Error('worker-list 声明还有下一页但缺少 nextCursor')
        notes.push('worker-list 分页缺少 nextCursor，结果可能不完整')
        break
      }
      if (nextCursor === cursor) {
        incomplete = true
        error = new Error('worker-list 分页游标重复')
        notes.push('worker-list 分页游标重复，已停止翻页')
        break
      }
      if (pages >= MAX_WORKER_PAGES) {
        incomplete = true
        error = new Error(`worker-list 超过 ${MAX_WORKER_PAGES} 页上限`)
        notes.push(`worker-list 超过 ${MAX_WORKER_PAGES} 页上限，结果不完整`)
        break
      }
      cursor = nextCursor
    }
  } finally {
    setReserved(false)
  }
  for (const source of scopeSources) {
    incomplete = true
    if (!error) error = new Error(`worker-list 范围受限：${source}`)
    notes.push(`worker-list 范围受限（scope.source=${source}），结果不完整`)
  }
  const notableWarnings = [...new Set(warnings.filter((warning) => !isPaginationNotice(warning)))]
  for (const warning of notableWarnings) {
    incomplete = true
    if (!error) error = new Error(warning)
    notes.push(`worker-list 警告：${clip(warning, 100)}`)
  }
  if (reportedTotal !== null && reportedTotal !== collected.length) {
    incomplete = true
    if (!error) error = new Error('worker-list 总数与已收集数不一致')
    notes.push(`worker-list 声明总数 ${reportedTotal} 与已收集 ${collected.length} 条不一致，结果可能不完整`)
  }
  const deduped = dedupeWorkers(collected)
  if (deduped.duplicateCount > 0) notes.push(`worker-list 去重 ${deduped.duplicateCount} 条重复派发`)
  return { workers: deduped.workers, incomplete, error, warnings, pages }
}

function extractHostIds(agentResult, worktreeResult) {
  let ids = []
  for (const result of [agentResult, worktreeResult]) {
    const hostIds = result?.hostScope?.hostIds
    if (Array.isArray(hostIds) && hostIds.length > 0) {
      ids = hostIds.map(String)
      break
    }
  }
  if (ids.length === 0) ids = ['local']
  if (!ids.some((id) => id.toLowerCase() === 'local')) ids.push('local')
  return ids
}

export function extractBotServerSelector(bots = []) {
  const list = Array.isArray(bots) ? bots : []
  for (const bot of list) {
    if (!bot || typeof bot !== 'object') continue
    const server = bot.server
    if (!server) continue
    if (typeof server === 'string') {
      const value = server.trim()
      if (value) return value
      continue
    }
    if (typeof server === 'object') {
      for (const field of ['on', 'name']) {
        const value = server[field]
        if (typeof value === 'string' && value.trim()) return value.trim()
      }
    }
  }
  return null
}

export async function collectSnapshot(options = {}) {
  const now = typeof options.now === 'function' ? options.now : () => Date.now()
  const mode = options.mode === 'sample' ? 'sample' : 'auto'
  if (mode === 'sample') {
    const sample = buildSampleSnapshot(now())
    sample.notes = ['示例数据：已手动切换到示例模式']
    return sample
  }

  const cli = options.cli || resolveOrcaCli()
  const run = typeof options.run === 'function' ? options.run : (args, opts) => runOrcaJson(args, { cli, ...opts })
  const notes = []
  const requestedBudget = Number(options.budgetMs)
  const budgetMs =
    Number.isFinite(requestedBudget) && requestedBudget > 0 ? requestedBudget : COLLECT_BUDGET_MS
  const deadlineAt = Date.now() + budgetMs
  const envSource =
    options.env && typeof options.env === 'object' ? options.env : process.env
  const explicitEnvironment =
    options.environment !== undefined && options.environment !== null
      ? String(options.environment).trim()
      : String(envSource?.ORCA_BOT_OFFICE_ENVIRONMENT ?? '').trim()
  let environmentSelector = explicitEnvironment || null
  const requestedConcurrency = Number(options.concurrency)
  const concurrency =
    Number.isFinite(requestedConcurrency) && requestedConcurrency >= 1
      ? Math.min(16, Math.floor(requestedConcurrency))
      : COLLECT_CONCURRENCY
  const externalSignal =
    options.signal && typeof options.signal === 'object' && typeof options.signal.aborted === 'boolean'
      ? options.signal
      : null

  const controller = new AbortController()
  let budgetExpired = Date.now() >= deadlineAt
  if (budgetExpired) controller.abort(createBudgetError())
  const budgetTimer =
    budgetExpired || budgetMs <= 0
      ? null
      : setTimeout(() => {
          budgetExpired = true
          controller.abort(createBudgetError())
        }, Math.max(0, deadlineAt - Date.now()))
  const onExternalAbort = () => controller.abort(createAbortError('采集已取消'))
  if (externalSignal) {
    if (externalSignal.aborted) controller.abort(createAbortError('采集已取消'))
    else externalSignal.addEventListener('abort', onExternalAbort, { once: true })
  }
  const queue = createCollectionQueue({ limit: concurrency, deadlineAt, signal: controller.signal })
  const isBudgetExpired = () => budgetExpired || Date.now() >= deadlineAt
  const failureDetail = (error, max = 70) => clip(error?.message || error || '未知错误', max)

  const enqueueCall = (selector, args, { timeoutMs = 7000, priority = 'normal' } = {}) =>
    queue.enqueue({
      priority,
      timeoutMs,
      invoke: (opts) =>
        run(selector ? ['--environment', selector, ...args] : args, opts)
    })

  let chatsStarted = false
  let chatsStatePromise = null
  const startChats = (botResponse) => {
    if (chatsStarted) return chatsStatePromise
    chatsStarted = true
    const selector = environmentSelector
    const bots = Array.isArray(botResponse?.bots)
      ? botResponse.bots.filter((bot) => bot && typeof bot === 'object')
      : []
    const botNames = []
    for (const bot of bots) {
      const name = String(bot.name ?? '').trim()
      if (name && !botNames.includes(name)) botNames.push(name)
    }
    let chatTargets = botNames
    let chatsTruncated = false
    let truncationNote = null
    if (botNames.length > MAX_CHAT_BOTS) {
      chatTargets = botNames.slice(0, MAX_CHAT_BOTS)
      chatsTruncated = true
      truncationNote = `bot 数量超过 ${MAX_CHAT_BOTS}，仅查询前 ${MAX_CHAT_BOTS} 个 bot 的 chats`
    }
    const taskPromises = chatTargets.map((name) =>
      enqueueCall(selector, ['bot', 'chats', '--bot', name, '--all', '--json'], { timeoutMs: 5000 })
    )
    chatsStatePromise = trackPromise((async () => {
      const results = await Promise.all(taskPromises)
      const chatsByBot = {}
      const failedChatBots = []
      const chatNotes = []
      if (truncationNote) chatNotes.push(truncationNote)
      let chatFailureCount = 0
      let budgetSkipped = 0
      let abortSkipped = 0
      for (let index = 0; index < chatTargets.length; index += 1) {
        const name = chatTargets[index]
        const result = results[index]
        if (result.ok) {
          if (result.value && typeof result.value === 'object' && Array.isArray(result.value.chats)) {
            chatsByBot[name] = result.value
          } else {
            failedChatBots.push(name)
            chatFailureCount += 1
            chatNotes.push(`${name} 的 chats 返回结构无效`)
          }
          continue
        }
        failedChatBots.push(name)
        chatFailureCount += 1
        if (result.skipped && (result.reason === 'budget' || isBudgetError(result.error))) {
          budgetSkipped += 1
          continue
        }
        if (result.skipped && result.reason === 'aborted') {
          abortSkipped += 1
          continue
        }
        chatNotes.push(`${name} 的 chats 获取失败：${failureDetail(result.error, 60)}`)
      }
      if (budgetSkipped > 0) {
        chatNotes.push(`采集时间预算耗尽，未查询 ${budgetSkipped} 个 bot 的 chats`)
      } else if (abortSkipped > 0) {
        chatNotes.push(`采集已取消，未查询 ${abortSkipped} 个 bot 的 chats`)
      }
      return { chatsByBot, failedChatBots, chatFailureCount, chatNotes, chatsTruncated }
    })())
    return chatsStatePromise
  }

  const cleanup = () => {
    if (budgetTimer) clearTimeout(budgetTimer)
    if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort)
    queue.dispose()
  }
  const pendingPromises = []
  const trackPromise = (promise) => {
    pendingPromises.push(promise)
    return promise
  }

  try {
    let botsProbeResult = null
    if (!environmentSelector) {
      const probeCall = await enqueueCall(null, ['bot', 'list', '--json'], { timeoutMs: 7000 })
      if (!probeCall.ok) {
        notes.push(`bot list 获取失败：${failureDetail(probeCall.error)}`)
        return buildErrorSnapshot({
          now: now(),
          mode: 'live',
          message: probeCall.error?.message || 'bot list 获取失败',
          notes
        })
      }
      const probe = probeCall.value
      if (!probe || typeof probe !== 'object' || !Array.isArray(probe.bots)) {
        notes.push('bot list 返回结构无效')
        return buildErrorSnapshot({ now: now(), mode: 'live', message: 'bot list 返回结构无效', notes })
      }
      const probeBots = probe.bots.filter((bot) => bot && typeof bot === 'object')
      const discovered = extractBotServerSelector(probeBots)
      if (discovered) {
        environmentSelector = discovered
      } else {
        botsProbeResult = probeCall
      }
    }

    const selector = environmentSelector
    const workerNotes = []
    const workerPromise = trackPromise(fetchWorkerPages({
      callPage: (args) => enqueueCall(selector, args, { timeoutMs: 7000, priority: 'high' }),
      setReserved: (active) => queue.setReserved(active ? 1 : 0),
      notes: workerNotes,
      isBudgetExpired
    }))
    const botsPromise = trackPromise(
      botsProbeResult || enqueueCall(selector, ['bot', 'list', '--json'], { timeoutMs: 7000 })
    )
    const projectPromise = trackPromise(enqueueCall(selector, ['project', 'list', '--json'], { timeoutMs: 7000 }))
    const agentsPromise = trackPromise(enqueueCall(selector, ['agent', 'list', '--json'], { timeoutMs: 7000 }))
    const worktreesPromise = trackPromise(enqueueCall(selector, ['worktree', 'ps', '--json'], { timeoutMs: 7000 }))

    const botsResultPromise = trackPromise(Promise.resolve(botsPromise).then((result) => {
      if (result.ok && result.value && typeof result.value === 'object' && Array.isArray(result.value.bots)) {
        startChats(result.value)
      }
      return result
    }))

    const showsPromise = trackPromise((async () => {
      const [workerResult, agentsResult, worktreesResult] = await Promise.all([
        workerPromise,
        agentsPromise,
        worktreesPromise
      ])
      const hostIds = extractHostIds(
        agentsResult.ok ? agentsResult.value : null,
        worktreesResult.ok ? worktreesResult.value : null
      )
      const showNotes = []
      const workerShows = {}
      let showFailures = 0
      let showInvalid = 0
      let showsTruncated = false
      const hostSet = new Set(hostIds.map((id) => String(id).toLowerCase()))
      const missingSessionWorkers = workerResult.workers.filter((worker) => {
        if (!isInFlightDispatch(worker)) return false
        if (classifyDispatchHost(worker, hostSet) !== 'local') return false
        if (worker.projection?.parent) return false
        if (extractDispatchSessionId(worker, {})) return false
        return Boolean(worker.dispatchId || worker.taskId)
      })
      if (missingSessionWorkers.length > 0) {
        let targets = missingSessionWorkers
        if (targets.length > MAX_WORKER_SHOWS) {
          targets = targets.slice(0, MAX_WORKER_SHOWS)
          showsTruncated = true
          showNotes.push(`在途 worker 超过 ${MAX_WORKER_SHOWS} 个缺少会话标识，仅查询前 ${MAX_WORKER_SHOWS} 个详情`)
        }
        const showPromises = targets.map((target) => {
          const dispatchId = String(target.dispatchId || target.taskId || '').trim()
          if (!dispatchId) return Promise.resolve({ empty: true })
          return enqueueCall(
            selector,
            ['orchestration', 'worker-show', '--dispatch', dispatchId, '--full', '--json'],
            { timeoutMs: 5000, priority: 'high' }
          ).then((result) => ({ ...result, dispatchId }))
        })
        const showResults = await Promise.all(showPromises)
        let budgetSkipped = 0
        let abortSkipped = 0
        for (const result of showResults) {
          if (result.empty) continue
          const dispatchId = result.dispatchId
          if (result.ok) {
            if (isValidWorkerShow(result.value)) workerShows[dispatchId] = result.value
            else {
              showFailures += 1
              showInvalid += 1
            }
            continue
          }
          showFailures += 1
          if (result.skipped && (result.reason === 'budget' || isBudgetError(result.error))) {
            budgetSkipped += 1
          } else if (result.skipped && result.reason === 'aborted') {
            abortSkipped += 1
          }
        }
        if (budgetSkipped > 0) showNotes.push(`采集时间预算耗尽，${budgetSkipped} 个在途 worker 详情未查询`)
        else if (abortSkipped > 0) showNotes.push(`采集已取消，${abortSkipped} 个在途 worker 详情未查询`)
        if (showInvalid > 0) showNotes.push(`${showInvalid} 个在途 worker 详情返回结构无效`)
        if (showFailures > 0) showNotes.push(`${showFailures} 个在途 worker 详情获取失败`)
      }
      return { hostIds, workerShows, showFailures, showInvalid, showsTruncated, showNotes }
    })())

    const botsResult = await botsResultPromise
    const settleRemaining = () =>
      Promise.allSettled([
        projectPromise,
        agentsPromise,
        worktreesPromise,
        workerPromise,
        showsPromise
      ])
    if (!botsResult.ok) {
      controller.abort(createAbortError('采集已停止'))
      await settleRemaining()
      notes.push(`bot list 获取失败：${failureDetail(botsResult.error)}`)
      return buildErrorSnapshot({
        now: now(),
        mode: 'live',
        message: botsResult.error?.message || 'bot list 获取失败',
        notes
      })
    }
    const botsRes = botsResult.value
    if (!botsRes || typeof botsRes !== 'object' || !Array.isArray(botsRes.bots)) {
      controller.abort(createAbortError('采集已停止'))
      await settleRemaining()
      notes.push('bot list 返回结构无效')
      return buildErrorSnapshot({ now: now(), mode: 'live', message: 'bot list 返回结构无效', notes })
    }

    const bots = botsRes.bots.filter((bot) => bot && typeof bot === 'object')
    let botsIncomplete = false
    const unreachable = Array.isArray(botsRes.unreachable) ? botsRes.unreachable.filter(Boolean) : []
    if (unreachable.length > 0) {
      botsIncomplete = true
      const labels = unreachable
        .slice(0, 5)
        .map((item) => {
          if (typeof item === 'string') return item
          if (item && typeof item === 'object') {
            return String(item.name || item.id || item.bot || item.hostId || item.reason || '未知来源')
          }
          return String(item)
        })
      notes.push(`bot list 有 ${unreachable.length} 个不可达来源：${clip(labels.join('、'), 80)}`)
    }

    const [projectResult, agentsResult, worktreesResult] = await Promise.all([
      projectPromise,
      agentsPromise,
      worktreesPromise
    ])
    const workerResult = await workerPromise
    const showsResult = await showsPromise
    const chatsResult = chatsStatePromise
      ? await chatsStatePromise
      : { chatsByBot: {}, failedChatBots: [], chatFailureCount: 0, chatNotes: [], chatsTruncated: false }

    let projectList = []
    let projectListFailed = false
    if (!projectResult.ok) {
      projectListFailed = true
      notes.push(`project list 获取失败：${failureDetail(projectResult.error)}`)
    } else if (
      projectResult.value &&
      typeof projectResult.value === 'object' &&
      Array.isArray(projectResult.value.projects)
    ) {
      projectList = projectResult.value.projects
    } else {
      projectListFailed = true
      notes.push('project list 返回结构无效')
    }

    let agents = []
    let agentsFailed = false
    let agentsTruncated = false
    let agentsOmitted = false
    if (!agentsResult.ok) {
      agentsFailed = true
      notes.push(`agent list 获取失败：${failureDetail(agentsResult.error)}`)
    } else if (
      agentsResult.value &&
      typeof agentsResult.value === 'object' &&
      Array.isArray(agentsResult.value.agents)
    ) {
      agents = agentsResult.value.agents
      if (agentsResult.value.truncated === true) {
        agentsTruncated = true
        notes.push('agent list 结果被截断，部分角色状态可能缺失')
      }
      const omittedHostIds = Array.isArray(agentsResult.value.hostScope?.omittedHostIds)
        ? agentsResult.value.hostScope.omittedHostIds.map(String).filter(Boolean)
        : []
      if (omittedHostIds.length > 0) {
        agentsOmitted = true
        notes.push(`agent list 省略了宿主 ${clip(omittedHostIds.join('、'), 60)}，部分角色状态可能缺失`)
      }
    } else {
      agentsFailed = true
      notes.push('agent list 返回结构无效')
    }

    let worktrees = []
    let worktreesIncomplete = false
    let worktreesTruncated = false
    if (!worktreesResult.ok) {
      worktreesIncomplete = true
      notes.push(`worktree ps 获取失败：${failureDetail(worktreesResult.error)}`)
    } else if (
      worktreesResult.value &&
      typeof worktreesResult.value === 'object' &&
      Array.isArray(worktreesResult.value.worktrees)
    ) {
      worktrees = worktreesResult.value.worktrees
      const worktreeResult = worktreesResult.value
      if (worktreeResult.truncated === true) {
        worktreesIncomplete = true
        worktreesTruncated = true
        notes.push('worktree ps 结果被截断，worker 归属可能不完整')
      }
      const omittedHostIds = Array.isArray(worktreeResult.hostScope?.omittedHostIds)
        ? worktreeResult.hostScope.omittedHostIds.map(String).filter(Boolean)
        : []
      if (omittedHostIds.length > 0) {
        worktreesIncomplete = true
        notes.push(`worktree ps 省略了宿主 ${clip(omittedHostIds.join('、'), 60)}，worker 归属可能不完整`)
      }
      if (
        typeof worktreeResult.totalCount === 'number' &&
        Number.isFinite(worktreeResult.totalCount) &&
        worktreeResult.totalCount !== worktrees.length
      ) {
        worktreesIncomplete = true
        notes.push(
          `worktree ps 声明总数 ${worktreeResult.totalCount} 与返回 ${worktrees.length} 条不一致，worker 归属可能不完整`
        )
      }
    } else {
      worktreesIncomplete = true
      notes.push('worktree ps 返回结构无效')
    }

    notes.push(...workerNotes)
    notes.push(...chatsResult.chatNotes)
    notes.push(...showsResult.showNotes)

    const hostIds = showsResult.hostIds
    const chatFailureCount = chatsResult.chatFailureCount
    const showFailures = showsResult.showFailures
    const showsTruncated = showsResult.showsTruncated

    return buildSnapshot({
      now: now(),
      mode: 'live',
      source:
        chatFailureCount > 0 ||
        showFailures > 0 ||
        showsTruncated ||
        workerResult.incomplete ||
        botsIncomplete ||
        agentsOmitted
          ? 'partial'
          : 'live',
      partial:
        chatsResult.chatsTruncated || showFailures > 0 || showsTruncated || botsIncomplete || agentsOmitted,
      bots,
      botsIncomplete,
      projectList,
      projectListFailed,
      agents,
      agentsFailed,
      agentsTruncated,
      agentsOmitted,
      worktrees,
      worktreesIncomplete,
      worktreesTruncated,
      hostIds,
      dispatches: workerResult.workers,
      workersIncomplete: workerResult.incomplete,
      workerShows: showsResult.workerShows,
      showFailures,
      showsTruncated,
      chatsByBot: chatsResult.chatsByBot,
      failedChatBots: chatsResult.failedChatBots,
      notes
    })
  } finally {
    for (const pending of pendingPromises) {
      try {
        Promise.resolve(pending).catch(() => {})
      } catch {
        // Ignore non-promise cleanup failures.
      }
    }
    if (!controller.signal.aborted) {
      try {
        controller.abort(createAbortError('采集结束'))
      } catch {
        // Aborting an already aborted controller is harmless.
      }
    }
    cleanup()
  }
}
