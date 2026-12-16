import { resolveOrcaCli, runOrcaJson } from './collector.mjs'

export const DEFAULT_TIMEOUT_MS = 8000
export const KNOWN_PLUGIN_KEYS = ['local.bot-office', 'xunserver.bot-office']
const PANEL_ID = 'office'
const PLUGIN_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/

const MESSAGES = {
  ok: '已在右侧栏打开 Bot 办公室',
  noWorkspace: '当前没有已打开的工作区；请先打开一个工作区，再点击底部「办公室」',
  noDesktop: '只有 Orca 桌面窗口可以打开右侧栏面板',
  noPlugin: '未能自动打开 Bot 办公室：未找到已安装或已启用的 Bot 办公室插件。请点击右侧栏机器人图标手动打开。',
  fallbackPrefix: '未能自动打开 Bot 办公室：',
  fallbackSuffix: '。请点击右侧栏机器人图标手动打开。'
}

function safeLog(log, line) {
  if (typeof log !== 'function') return
  try {
    log(line)
  } catch {
    // Logging must never break a command result.
  }
}

function sanitizeCode(value, fallback = 'cli_failed') {
  const text = String(value ?? '').trim()
  if (/^[A-Za-z][A-Za-z0-9_.:-]{1,59}$/.test(text)) return text.toLowerCase()
  return fallback
}

function extractErrorCode(error) {
  if (error && typeof error === 'object' && error.code) {
    const code = sanitizeCode(error.code, '')
    if (code) return code
  }
  const message = String(error?.message ?? error ?? '')
  const match = message.match(/^([A-Za-z][A-Za-z0-9_]{2,40})(?::|\s|$)/)
  return match ? sanitizeCode(match[1], '') : ''
}

function errorText(error) {
  return String(error?.message ?? error ?? '')
}

export function classifyOpenOfficeError(error) {
  const code = extractErrorCode(error)
  const text = errorText(error)

  if (code === 'timeout' || /timed?\s*out|ETIMEDOUT|超时/i.test(text)) {
    return { code: 'cli_timeout', retryCandidate: false, kind: 'generic', reason: '调用本机 Orca CLI 超时' }
  }
  if (/no_workspace|no workspace|没有已打开的工作区|无工作区/.test(text) || code === 'no_workspace') {
    return { code: 'no_workspace', retryCandidate: false, kind: 'no_workspace' }
  }
  if (
    /no_desktop|no desktop|headless|desktop app only|desktop only|no window|only .*desktop|只有.*桌面|桌面窗口/i.test(text) ||
    code === 'no_desktop'
  ) {
    return { code: 'no_desktop', retryCandidate: false, kind: 'no_desktop' }
  }
  if (
    /approval_required|approval_stale|plugin_not_approved|not_approved|not approved|pending approval|pending|disabled|未批准|待批准|审批|停用/i.test(
      text
    ) ||
    /approval_required|plugin_not_approved|plugin_pending|plugin_disabled/.test(code)
  ) {
    return {
      code: /approval/.test(code) ? code : 'plugin_not_approved',
      retryCandidate: false,
      kind: 'generic',
      reason: '插件尚未批准或已停用，请在 Orca 中批准并启用后重试'
    }
  }
  if (
    code === 'enoent' ||
    code === 'eacces' ||
    code === 'cli_missing' ||
    /ENOENT|EACCES|未找到.*CLI|未找到可用的 Orca CLI|cli.*not found|spawn .*not found|缺少内置 CLI/i.test(text)
  ) {
    return { code: 'cli_missing', retryCandidate: false, kind: 'generic', reason: '未找到本机 Orca CLI' }
  }
  if (/JSON|parse|输出为空|语法错误|SyntaxError/i.test(text) || code === 'bad_json') {
    return { code: 'bad_json', retryCandidate: false, kind: 'generic', reason: '本机 CLI 返回了无法解析的结果' }
  }
  if (
    /plugin_not_found|unknown_plugin|plugin_not_loaded|not_loaded|plugin_missing|panel_not_found|unknown panel|no such panel|no plugin|not installed|未找到.*插件|插件未加载|没有该面板|unknown_method/i.test(
      text
    ) ||
    /plugin_not_found|plugin_not_loaded|unknown_plugin|panel_not_found/.test(code)
  ) {
    return { code: 'plugin_not_found', retryCandidate: true, kind: 'candidate' }
  }
  return {
    code: code || 'cli_failed',
    retryCandidate: false,
    kind: 'generic',
    reason: '本机 CLI 调用失败'
  }
}

function messageForFailure(info) {
  if (info.kind === 'no_workspace') return MESSAGES.noWorkspace
  if (info.kind === 'no_desktop') return MESSAGES.noDesktop
  return `${MESSAGES.fallbackPrefix}${info.reason || '本机 CLI 调用失败'}${MESSAGES.fallbackSuffix}`
}

function runWithTimeout(exec, args, timeoutMs) {
  return new Promise((resolve, reject) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      const error = new Error('orca CLI 调用超时')
      error.code = 'timeout'
      reject(error)
    }, timeoutMs)
    Promise.resolve()
      .then(() => exec(args, { timeoutMs }))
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

function isValidPluginKey(key) {
  return typeof key === 'string' && PLUGIN_KEY_PATTERN.test(key) && key.endsWith('.bot-office')
}

function entryHasOfficePanel(entry) {
  const panels = Array.isArray(entry?.contributes?.panels)
    ? entry.contributes.panels
    : Array.isArray(entry?.contributions?.panels)
      ? entry.contributions.panels
      : Array.isArray(entry?.panels)
        ? entry.panels
        : null
  if (!panels) return true
  return panels.some((panel) =>
    typeof panel === 'string' ? panel === PANEL_ID : panel && String(panel.id ?? '') === PANEL_ID
  )
}

export function buildPluginKeyCandidates(pluginListResult) {
  const entries = Array.isArray(pluginListResult?.plugins)
    ? pluginListResult.plugins
    : Array.isArray(pluginListResult)
      ? pluginListResult
      : []
  const discovered = []
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') continue
    const key = String(entry.pluginKey ?? '').trim()
    if (!isValidPluginKey(key)) continue
    if (!entryHasOfficePanel(entry)) continue
    if (!discovered.includes(key)) discovered.push(key)
  }
  if (discovered.length === 0) return [...KNOWN_PLUGIN_KEYS]
  const prioritized = []
  for (const known of KNOWN_PLUGIN_KEYS) {
    if (discovered.includes(known) && !prioritized.includes(known)) prioritized.push(known)
  }
  for (const key of discovered) {
    if (!prioritized.includes(key)) prioritized.push(key)
  }
  return prioritized
}

export async function openOfficePanel(options = {}) {
  const env = options.env && typeof options.env === 'object' ? options.env : process.env
  const platform = options.platform || process.platform
  const timeoutMs =
    Number.isFinite(Number(options.timeoutMs)) && Number(options.timeoutMs) > 0
      ? Number(options.timeoutMs)
      : DEFAULT_TIMEOUT_MS
  const log = options.log
  const resolveCli = typeof options.resolveCli === 'function' ? options.resolveCli : resolveOrcaCli

  let exec = typeof options.run === 'function' ? options.run : null
  if (!exec) {
    let cli
    try {
      cli = options.cli ?? resolveCli(env, { platform })
    } catch (error) {
      const info = classifyOpenOfficeError(error)
      safeLog(log, `open-office failed: ${info.code}`)
      return messageForFailure({ ...info, kind: info.kind === 'candidate' ? 'generic' : info.kind })
    }
    exec = (args, runOptions) =>
      runOrcaJson(args, {
        cli,
        env,
        platform,
        timeoutMs,
        ...(options.execFileImpl ? { execFileImpl: options.execFileImpl } : {}),
        ...runOptions
      })
  }

  const call = (args) => runWithTimeout(exec, args, timeoutMs)

  let listResult = null
  try {
    listResult = await call(['plugin', 'list', '--json'])
  } catch (error) {
    const info = classifyOpenOfficeError(error)
    safeLog(log, `open-office list failed: ${info.code}`)
    listResult = null
  }
  const candidates = buildPluginKeyCandidates(listResult)

  for (const pluginKey of candidates) {
    let failure = null
    try {
      const result = await call(['plugin', 'open', pluginKey, '--panel', PANEL_ID, '--json'])
      if (result && typeof result === 'object' && result.ok === false) {
        failure = classifyOpenOfficeError(result.error || result)
      } else {
        safeLog(log, 'open-office ok')
        return MESSAGES.ok
      }
    } catch (error) {
      failure = classifyOpenOfficeError(error)
    }
    if (!failure) failure = { code: 'cli_failed', retryCandidate: false, kind: 'generic', reason: '本机 CLI 调用失败' }
    if (failure.retryCandidate) {
      safeLog(log, `open-office failed: ${failure.code}`)
      continue
    }
    safeLog(log, `open-office failed: ${failure.code}`)
    return messageForFailure(failure)
  }

  safeLog(log, 'open-office failed: plugin_not_found')
  return MESSAGES.noPlugin
}

export function createOpenOfficeCommand(options = {}) {
  const orca = options.orca
  const log =
    typeof options.log === 'function'
      ? options.log
      : typeof orca?.log === 'function'
        ? (line) => orca.log(line)
        : undefined
  let inFlight = null

  return function handleOpenOffice() {
    if (inFlight) return inFlight
    const task = openOfficePanel({ ...options, log }).catch((error) => {
      const info = classifyOpenOfficeError(error)
      safeLog(log, `open-office failed: ${info.code}`)
      return messageForFailure(info.kind === 'candidate' ? { ...info, kind: 'generic', reason: '未找到可用的 Bot 办公室插件' } : info)
    })
    inFlight = task
    task.finally(() => {
      if (inFlight === task) inFlight = null
    })
    return task
  }
}
