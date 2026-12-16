// Read-only probe of the Orca CLI's public command surface for batch snapshot capabilities.
// Only aggregate structures, timings and public error codes are printed; no bot names, IDs, chats or paths.
import { execFileSync } from 'node:child_process'

const cli = process.env.ORCA_CLI_COMMAND || 'orca'
const timeout = 8000

function run(args) {
  const startedAt = performance.now()
  try {
    const stdout = execFileSync(cli, args, {
      encoding: 'utf8',
      timeout,
      windowsHide: true,
      maxBuffer: 16 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe']
    })
    const elapsedMs = +(performance.now() - startedAt).toFixed(1)
    let data = null
    try {
      data = JSON.parse(stdout)
    } catch {
      data = null
    }
    return { exitCode: 0, elapsedMs, data }
  } catch (error) {
    const elapsedMs = +(performance.now() - startedAt).toFixed(1)
    let data = null
    if (error && typeof error.stdout === 'string') {
      try {
        data = JSON.parse(error.stdout)
      } catch {
        data = null
      }
    }
    return {
      exitCode: typeof error?.status === 'number' ? error.status : 1,
      elapsedMs,
      data,
      errorCode: data?.error?.code || null,
      errorMessage: data?.error?.message || null
    }
  }
}

function summarizeCommand(name, result) {
  const row = { name, exitCode: result.exitCode, elapsedMs: result.elapsedMs, ok: Boolean(result.data?.ok) }
  if (result.errorCode) row.errorCode = result.errorCode
  if (result.errorMessage) row.errorMessage = String(result.errorMessage).slice(0, 180)
  const value = result.data && typeof result.data === 'object' && 'result' in result.data ? result.data.result : result.data
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const shape = {}
    for (const key of ['bots', 'unreachable', 'clients', 'projects', 'agents', 'worktrees', 'workers']) {
      if (Array.isArray(value[key])) shape[key] = value[key].length
    }
    if (value.page && typeof value.page === 'object') {
      shape.page = {
        limit: value.page.limit ?? null,
        total: value.page.total ?? null,
        hasMore: Boolean(value.page.hasMore),
        hasNextCursor: Boolean(value.page.nextCursor)
      }
    }
    if (value.scope && typeof value.scope === 'object') shape.scope = { source: value.scope.source ?? null }
    if (value.hostScope && typeof value.hostScope === 'object') {
      shape.hostScope = {
        hostIds: Array.isArray(value.hostScope.hostIds) ? value.hostScope.hostIds.length : 0,
        omittedHostIds: Array.isArray(value.hostScope.omittedHostIds) ? value.hostScope.omittedHostIds.length : 0,
        omittedHostSelectors: Array.isArray(value.hostScope.omittedHostSelectors)
          ? value.hostScope.omittedHostSelectors.length
          : 0
      }
    }
    if (typeof value.truncated === 'boolean') shape.truncated = value.truncated
    if (typeof value.totalCount === 'number') shape.totalCount = value.totalCount
    if (Array.isArray(value.warnings)) shape.warnings = value.warnings.length
    row.shape = shape
  }
  return row
}

let cliVersion = ''
try {
  cliVersion = execFileSync(cli, ['--version'], { encoding: 'utf8', timeout: 3000, windowsHide: true }).trim()
} catch {
  cliVersion = ''
}

const contextResult = run(['agent-context', '--json'])
const context = contextResult.data
const commands = Array.isArray(context?.commands) ? context.commands : []
const targetCommands = new Set([
  'bot list',
  'bot chats',
  'project list',
  'agent list',
  'worktree ps',
  'orchestration worker-list',
  'orchestration worker-show',
  'orchestration run-show'
])
const batchPattern = /batch|snapshot|overview|fleet|bulk|inventory/i
const capabilityIndex = commands
  .filter((entry) => batchPattern.test(String(entry.summary || '')) || targetCommands.has(entry.command))
  .map((entry) => ({
    command: entry.command,
    summary: entry.summary,
    usage: entry.usage,
    flags: entry.flags
  }))
const targetFlags = {}
for (const entry of commands) {
  if (targetCommands.has(entry.command)) {
    targetFlags[entry.command] = { usage: entry.usage, flags: entry.flags }
  }
}

const hostList = run(['host', 'list', '--json'])
const hosts = hostList.data?.result?.hosts || []
const environments = [{ label: 'local', selector: null }]
for (const host of hosts) {
  if (host && host.kind === 'environment' && host.name) {
    environments.push({ label: String(host.name), selector: String(host.name) })
  }
}

const usedEnvironment = (selector, args) => (selector ? ['--environment', selector, ...args] : args)
const envProbeCommands = [
  ['bot', 'list', '--json'],
  ['project', 'list', '--json'],
  ['agent', 'list', '--json'],
  ['worktree', 'ps', '--json'],
  ['orchestration', 'worker-list', '--full', '--json'],
  ['orchestration', 'worker-list', '--full', '--include-remote', '--json']
]

const environmentReports = []
for (const environment of environments) {
  const statusResult = run(usedEnvironment(environment.selector, ['status', '--json']))
  const statusRuntime = statusResult.data?.result?.runtime || null
  const capabilities = Array.isArray(statusRuntime?.capabilities) ? statusRuntime.capabilities : []
  const commandsReport = []
  for (const args of envProbeCommands) {
    const result = run(usedEnvironment(environment.selector, args))
    commandsReport.push(summarizeCommand(args.slice(0, 2).join(' ') + (args.includes('--include-remote') ? ' --include-remote' : ''), result))
  }
  environmentReports.push({
    environment: environment.label,
    appVersion: statusRuntime?.appVersion || null,
    capabilityCount: capabilities.length,
    batchLikeCapabilities: capabilities.filter((name) => batchPattern.test(String(name))),
    commands: commandsReport
  })
}

const limitProbes = [
  ['orchestration', 'worker-list', '--limit', '0', '--json'],
  ['orchestration', 'worker-list', '--limit', '101', '--json']
].map((args) => {
  const result = run(args)
  return {
    args,
    exitCode: result.exitCode,
    errorCode: result.errorCode,
    errorMessage: result.errorMessage ? String(result.errorMessage).slice(0, 180) : null
  }
})

const report = {
  schemaVersion: 1,
  probe: 'orca-public-cli-readonly',
  cliVersion,
  commandSchemaVersion: context?.schemaVersion ?? null,
  commandCount: context?.commandCount ?? commands.length,
  batchRelatedCommands: capabilityIndex.filter((entry) => !targetCommands.has(entry.command)),
  targetCommandFlags: targetFlags,
  limitProbes,
  environments: environmentReports
}
console.log(JSON.stringify(report, null, 2))
