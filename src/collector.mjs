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
const MAX_SHOW_CONCURRENCY = 4
const MAX_CHAT_CONCURRENCY = 4
export const COLLECT_BUDGET_MS = 10000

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
  if (!Number.isFinite(ms) || ms <= 0) return '超时'
  return ms < 1000 ? `${Math.round(ms)} 毫秒` : `${Math.round(ms / 1000)} 秒`
}

function callWithTimeout(run, args, timeoutMs) {
  if (!(timeoutMs > 0)) {
    const error = new Error('采集时间预算耗尽')
    error.code = 'timeout'
    return Promise.reject(error)
  }
  return new Promise((resolve, reject) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      const error = new Error(`orca CLI 调用超时（超过 ${timeoutLabel(timeoutMs)}）`)
      error.code = 'timeout'
      reject(error)
    }, timeoutMs)
    Promise.resolve()
      .then(() => run(args, { timeoutMs }))
      .then(
        (value) => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          resolve(value)
        },
        (error) => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          reject(error)
        }
      )
  })
}

export function runOrcaJson(
  args,
  {
    cli = resolveOrcaCli(),
    timeoutMs = 8000,
    env = process.env,
    platform = process.platform,
    execFileImpl = execFile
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
  const invocation = buildCliInvocation(cli, args, { platform, env: childEnv })
  return new Promise((resolve, reject) => {
    execFileImpl(
      invocation.command,
      invocation.args,
      {
        timeout: timeoutMs,
        maxBuffer: 16 * 1024 * 1024,
        encoding: 'utf8',
        windowsHide: true,
        env: childEnv,
        ...invocation.options
      },
      (error, stdout, stderr) => {
        if (error) {
          if (error.killed === true || error.code === 'ETIMEDOUT') {
            const timeoutError = new Error(`orca CLI 调用超时（超过 ${timeoutLabel(timeoutMs)}）`)
            timeoutError.code = 'timeout'
            reject(timeoutError)
            return
          }
          const stdoutDetail = parseStdoutCliError(stdout)
          if (stdoutDetail) {
            reject(new Error(stdoutDetail))
            return
          }
          const stderrDetail = sanitizeCliError(stderr, spec.command)
          if (stderrDetail) {
            reject(new Error(stderrDetail))
            return
          }
          const messageDetail = sanitizeCliError(error.message, spec.command)
          if (messageDetail) {
            reject(new Error(messageDetail))
            return
          }
          const exitCode = error.code === undefined || error.code === null ? '未知' : error.code
          reject(new Error(`orca CLI 调用失败（退出码 ${exitCode}）`))
          return
        }
        let parsed
        try {
          parsed = parseCliJson(stdout)
        } catch (parseError) {
          reject(parseError)
          return
        }
        if (parsed && parsed.ok === false) {
          reject(new Error(formatCliErrorPayload(parsed.error) || 'orca CLI 调用失败'))
          return
        }
        resolve(parsed && typeof parsed === 'object' && 'result' in parsed ? parsed.result : parsed)
      }
    )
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

async function fetchWorkerPages(run, notes, timeoutFor = (ms) => ms) {
  const collected = []
  const warnings = []
  const scopeSources = new Set()
  let reportedTotal = null
  let cursor = null
  let pages = 0
  let incomplete = false
  let error = null
  while (true) {
    const args = ['orchestration', 'worker-list', '--full', '--json']
    if (cursor) args.push('--cursor', cursor)
    let result
    const allowed = timeoutFor(7000)
    if (allowed <= 0) {
      incomplete = true
      error = new Error('采集时间预算耗尽')
      notes.push(
        pages === 0
          ? 'worker-list 获取失败：采集时间预算耗尽'
          : `worker-list 第 ${pages + 1} 页获取失败：采集时间预算耗尽`
      )
      break
    }
    try {
      result = await callWithTimeout(run, args, allowed)
    } catch (runError) {
      incomplete = true
      error = runError
      notes.push(
        pages === 0
          ? `worker-list 获取失败：${clip(runError?.message || runError, 70)}`
          : `worker-list 第 ${pages + 1} 页获取失败：${clip(runError?.message || runError, 70)}`
      )
      break
    }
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
  const remainingMs = () => deadlineAt - Date.now()
  const phaseTimeout = (maxMs) => Math.max(0, Math.min(maxMs, remainingMs()))
  const envSource =
    options.env && typeof options.env === 'object' ? options.env : process.env
  const explicitEnvironment =
    options.environment !== undefined && options.environment !== null
      ? String(options.environment).trim()
      : String(envSource?.ORCA_BOT_OFFICE_ENVIRONMENT ?? '').trim()
  let environmentSelector = explicitEnvironment || null
  const argsForEnvironment = (selector, args) =>
    selector ? ['--environment', selector, ...args] : args
  const callInEnvironment = (selector, args, timeoutMs) =>
    callWithTimeout(
      (childArgs, opts) => run(argsForEnvironment(selector, childArgs), opts),
      args,
      timeoutMs
    )
  const settleWith = async (selector, args, label, timeoutMs = 7000) => {
    const allowed = phaseTimeout(timeoutMs)
    if (allowed <= 0) {
      const error = new Error('采集时间预算耗尽')
      error.code = 'timeout'
      notes.push(`${label} 获取失败：采集时间预算耗尽`)
      return { ok: false, error }
    }
    try {
      return { ok: true, value: await callInEnvironment(selector, args, allowed) }
    } catch (error) {
      notes.push(`${label} 获取失败：${clip(error?.message || error, 70)}`)
      return { ok: false, error }
    }
  }

  let botsCall
  let botsScoped = false
  if (environmentSelector) {
    botsCall = await settleWith(environmentSelector, ['bot', 'list', '--json'], 'bot list')
    botsScoped = true
  } else {
    botsCall = await settleWith(null, ['bot', 'list', '--json'], 'bot list')
    if (!botsCall.ok) {
      return buildErrorSnapshot({
        now: now(),
        mode: 'live',
        message: botsCall.error?.message || 'bot list 获取失败',
        notes
      })
    }
    const probe = botsCall.value
    if (!probe || typeof probe !== 'object' || !Array.isArray(probe.bots)) {
      notes.push('bot list 返回结构无效')
      return buildErrorSnapshot({ now: now(), mode: 'live', message: 'bot list 返回结构无效', notes })
    }
    const probeBots = probe.bots.filter((bot) => bot && typeof bot === 'object')
    const discovered = extractBotServerSelector(probeBots)
    if (discovered) environmentSelector = discovered
  }

  const runWithEnvironment = (childArgs, opts) =>
    run(argsForEnvironment(environmentSelector, childArgs), opts)

  let projectsCall
  let agentsCall
  let worktreesCall
  let workerResult
  if (environmentSelector) {
    const scopedProject = settleWith(environmentSelector, ['project', 'list', '--json'], 'project list')
    const scopedAgents = settleWith(environmentSelector, ['agent', 'list', '--json'], 'agent list')
    const scopedWorktrees = settleWith(environmentSelector, ['worktree', 'ps', '--json'], 'worktree ps')
    const scopedWorkerPages = fetchWorkerPages(runWithEnvironment, notes, phaseTimeout)
    if (botsScoped) {
      ;[projectsCall, agentsCall, worktreesCall, workerResult] = await Promise.all([
        scopedProject,
        scopedAgents,
        scopedWorktrees,
        scopedWorkerPages
      ])
    } else {
      ;[botsCall, projectsCall, agentsCall, worktreesCall, workerResult] = await Promise.all([
        settleWith(environmentSelector, ['bot', 'list', '--json'], 'bot list'),
        scopedProject,
        scopedAgents,
        scopedWorktrees,
        scopedWorkerPages
      ])
    }
  } else {
    ;[projectsCall, agentsCall, worktreesCall, workerResult] = await Promise.all([
      settleWith(null, ['project', 'list', '--json'], 'project list'),
      settleWith(null, ['agent', 'list', '--json'], 'agent list'),
      settleWith(null, ['worktree', 'ps', '--json'], 'worktree ps'),
      fetchWorkerPages(runWithEnvironment, notes, phaseTimeout)
    ])
  }

  if (!botsCall.ok) {
    return buildErrorSnapshot({
      now: now(),
      mode: 'live',
      message: botsCall.error?.message || 'bot list 获取失败',
      notes
    })
  }
  const botsRes = botsCall.value
  if (!botsRes || typeof botsRes !== 'object' || !Array.isArray(botsRes.bots)) {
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

  let projectList = []
  let projectListFailed = false
  if (!projectsCall.ok) {
    projectListFailed = true
  } else if (projectsCall.value && typeof projectsCall.value === 'object' && Array.isArray(projectsCall.value.projects)) {
    projectList = projectsCall.value.projects
  } else {
    projectListFailed = true
    notes.push('project list 返回结构无效')
  }

  let agents = []
  let agentsFailed = false
  let agentsTruncated = false
  let agentsOmitted = false
  if (!agentsCall.ok) {
    agentsFailed = true
  } else if (agentsCall.value && typeof agentsCall.value === 'object' && Array.isArray(agentsCall.value.agents)) {
    agents = agentsCall.value.agents
    if (agentsCall.value.truncated === true) {
      agentsTruncated = true
      notes.push('agent list 结果被截断，部分角色状态可能缺失')
    }
    const omittedHostIds = Array.isArray(agentsCall.value.hostScope?.omittedHostIds)
      ? agentsCall.value.hostScope.omittedHostIds.map(String).filter(Boolean)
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
  if (!worktreesCall.ok) {
    worktreesIncomplete = true
  } else if (worktreesCall.value && typeof worktreesCall.value === 'object' && Array.isArray(worktreesCall.value.worktrees)) {
    worktrees = worktreesCall.value.worktrees
    const worktreeResult = worktreesCall.value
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

  const hostIds = extractHostIds(
    agentsCall.ok ? agentsCall.value : null,
    worktreesCall.ok ? worktreesCall.value : null
  )

  const botNames = []
  for (const bot of bots) {
    const name = String(bot.name ?? '').trim()
    if (name && !botNames.includes(name)) botNames.push(name)
  }
  let chatTargets = botNames
  let chatsTruncated = false
  if (botNames.length > MAX_CHAT_BOTS) {
    chatTargets = botNames.slice(0, MAX_CHAT_BOTS)
    chatsTruncated = true
    notes.push(`bot 数量超过 ${MAX_CHAT_BOTS}，仅查询前 ${MAX_CHAT_BOTS} 个 bot 的 chats`)
  }

  const chatsByBot = {}
  const failedChatBots = []
  let chatCursor = 0
  let chatFailureCount = 0
  const chatWorker = async () => {
    while (true) {
      const index = chatCursor
      chatCursor += 1
      if (index >= chatTargets.length) return
      const name = chatTargets[index]
      const allowed = phaseTimeout(5000)
      if (allowed <= 0) {
        const rest = chatTargets.slice(index)
        for (const restName of rest) {
          failedChatBots.push(restName)
          chatFailureCount += 1
        }
        notes.push(`采集时间预算耗尽，未查询 ${rest.length} 个 bot 的 chats`)
        chatCursor = chatTargets.length
        return
      }
      try {
        const result = await callWithTimeout(
          runWithEnvironment,
          ['bot', 'chats', '--bot', name, '--all', '--json'],
          allowed
        )
        if (result && typeof result === 'object' && Array.isArray(result.chats)) {
          chatsByBot[name] = result
        } else {
          failedChatBots.push(name)
          chatFailureCount += 1
          notes.push(`${name} 的 chats 返回结构无效`)
        }
      } catch (error) {
        failedChatBots.push(name)
        chatFailureCount += 1
        notes.push(`${name} 的 chats 获取失败：${clip(error?.message || error, 60)}`)
      }
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(MAX_CHAT_CONCURRENCY, chatTargets.length) }, () => chatWorker())
  )

  const hostSet = new Set(hostIds.map((id) => String(id).toLowerCase()))
  const missingSessionWorkers = workerResult.workers.filter((worker) => {
    if (!isInFlightDispatch(worker)) return false
    if (classifyDispatchHost(worker, hostSet) !== 'local') return false
    if (worker.projection?.parent) return false
    if (extractDispatchSessionId(worker, {})) return false
    return Boolean(worker.dispatchId || worker.taskId)
  })
  const workerShows = {}
  let showFailures = 0
  let showInvalid = 0
  let showsTruncated = false
  if (missingSessionWorkers.length > 0) {
    let targets = missingSessionWorkers
    if (targets.length > MAX_WORKER_SHOWS) {
      targets = targets.slice(0, MAX_WORKER_SHOWS)
      showsTruncated = true
      notes.push(`在途 worker 超过 ${MAX_WORKER_SHOWS} 个缺少会话标识，仅查询前 ${MAX_WORKER_SHOWS} 个详情`)
    }
    let showCursor = 0
    let showBudgetNoted = false
    const showWorker = async () => {
      while (true) {
        const index = showCursor
        showCursor += 1
        if (index >= targets.length) return
        const dispatchId = String(targets[index].dispatchId || targets[index].taskId || '').trim()
        if (!dispatchId) continue
        const allowed = phaseTimeout(5000)
        if (allowed <= 0) {
          const restCount = targets
            .slice(index)
            .filter((target) => String(target.dispatchId || target.taskId || '').trim()).length
          showFailures += restCount
          if (!showBudgetNoted) {
            showBudgetNoted = true
            notes.push(`采集时间预算耗尽，${restCount} 个在途 worker 详情未查询`)
          }
          showCursor = targets.length
          return
        }
        try {
          const result = await callWithTimeout(
            runWithEnvironment,
            ['orchestration', 'worker-show', '--dispatch', dispatchId, '--full', '--json'],
            allowed
          )
          if (isValidWorkerShow(result)) {
            workerShows[dispatchId] = result
          } else {
            showFailures += 1
            showInvalid += 1
          }
        } catch {
          showFailures += 1
        }
      }
    }
    await Promise.all(
      Array.from({ length: Math.min(MAX_SHOW_CONCURRENCY, targets.length) }, () => showWorker())
    )
    if (showInvalid > 0) notes.push(`${showInvalid} 个在途 worker 详情返回结构无效`)
    if (showFailures > 0) notes.push(`${showFailures} 个在途 worker 详情获取失败`)
  }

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
    partial: chatsTruncated || showFailures > 0 || showsTruncated || botsIncomplete || agentsOmitted,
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
    workerShows,
    showFailures,
    showsTruncated,
    chatsByBot,
    failedChatBots,
    notes
  })
}
