import { buildErrorSnapshot } from './office-data.mjs'
import { collectSnapshot } from './collector.mjs'
import { createOpenOfficeCommand } from './orca-ui-cli.mjs'

function createAbortError(message = '采集已取消') {
  const error = new Error(message)
  error.name = 'AbortError'
  error.code = 'ABORT_ERR'
  return error
}

function firstDefined(...values) {
  for (const value of values) {
    if (value !== undefined && value !== null) return value
  }
  return undefined
}

function resolveMode(input) {
  return input && input.mode === 'sample' ? 'sample' : 'auto'
}

function resolveEnvironment(input, context, defaults) {
  const value = firstDefined(
    input?.environment,
    input?.env,
    context?.environment,
    context?.env,
    defaults.environment
  )
  if (value !== undefined) return String(value).trim()
  return String(process.env.ORCA_BOT_OFFICE_ENVIRONMENT ?? '').trim()
}

function resolveScopeKey(input, context, defaults) {
  // The collector only scopes reads by environment; target/targetId cannot select another host.
  const environment = resolveEnvironment(input, context, defaults)
  return environment ? `env:${environment}` : 'local'
}

function resolveSignal(input, context) {
  for (const candidate of [context?.signal, input?.signal, context?.abortSignal]) {
    if (
      candidate &&
      typeof candidate === 'object' &&
      typeof candidate.aborted === 'boolean' &&
      typeof candidate.addEventListener === 'function'
    ) {
      return candidate
    }
  }
  return null
}

function resolveCollectOptions(input, context, defaults) {
  const options = { mode: resolveMode(input) }
  const rawEnvironment = firstDefined(
    input?.environment,
    input?.env,
    context?.environment,
    context?.env,
    defaults.environment
  )
  if (rawEnvironment !== undefined) options.environment = String(rawEnvironment).trim()
  return options
}

function formatLogError(error) {
  const name =
    error && typeof error === 'object' && error.name ? String(error.name).trim() : ''
  const rawMessage =
    typeof error === 'string'
      ? error
      : error && typeof error === 'object' && error.message
        ? String(error.message)
        : '未知错误'
  const message = rawMessage.split(/\r?\n/)[0].trim().slice(0, 240)
  if (name && !message.startsWith(`${name}:`)) return `${name}: ${message}`.trim()
  return message || name || '未知错误'
}

export function createOfficeSnapshotHandler({
  collect = collectSnapshot,
  now = () => Date.now(),
  log,
  environment
} = {}) {
  const inFlight = new Map()
  const defaults = { environment }
  return async function handle(input, context = {}) {
    const mode = resolveMode(input)
    const callerSignal = resolveSignal(input, context)
    if (callerSignal?.aborted) throw createAbortError()
    const key = `${mode}|${resolveScopeKey(input, context, defaults)}`
    let entry = inFlight.get(key)
    if (!entry || entry.settled || entry.controller.signal.aborted) {
      const controller = new AbortController()
      const collectOptions = resolveCollectOptions(input, context, defaults)
      const created = {
        key,
        controller,
        subscribers: new Set(),
        settled: false,
        task: null
      }
      inFlight.set(key, created)
      created.task = (async () => {
        try {
          return await collect({ ...collectOptions, mode, signal: controller.signal })
        } catch (error) {
          const message = String(error?.message || error || '未知错误')
          if (!controller.signal.aborted && typeof log === 'function') {
            log(`bot-office snapshot failed: ${formatLogError(error)}`)
          }
          return buildErrorSnapshot({
            now: now(),
            mode: mode === 'sample' ? 'sample' : 'live',
            message
          })
        } finally {
          created.settled = true
          if (inFlight.get(key) === created) inFlight.delete(key)
        }
      })()
      entry = created
    }

    return new Promise((resolve, reject) => {
      const subscriber = { canceled: false, cleanup: null }
      entry.subscribers.add(subscriber)
      if (callerSignal) {
        const onAbort = () => {
          if (subscriber.canceled) return
          subscriber.canceled = true
          entry.subscribers.delete(subscriber)
          if (typeof subscriber.cleanup === 'function') subscriber.cleanup()
          if (entry.subscribers.size === 0 && !entry.settled) {
            try {
              entry.controller.abort(createAbortError())
            } catch {
              // Aborting an already aborted controller is harmless.
            }
          }
          reject(createAbortError())
        }
        callerSignal.addEventListener('abort', onAbort, { once: true })
        subscriber.cleanup = () => callerSignal.removeEventListener('abort', onAbort)
      }
      entry.task.then(
        (snapshot) => {
          if (subscriber.canceled) return
          subscriber.canceled = true
          if (typeof subscriber.cleanup === 'function') subscriber.cleanup()
          entry.subscribers.delete(subscriber)
          resolve(snapshot)
        },
        (error) => {
          if (subscriber.canceled) return
          subscriber.canceled = true
          if (typeof subscriber.cleanup === 'function') subscriber.cleanup()
          entry.subscribers.delete(subscriber)
          reject(error)
        }
      )
    })
  }
}

export default function activate(orca, options = {}) {
  const log = typeof orca?.log === 'function' ? (message) => orca.log(message) : undefined
  const handler = createOfficeSnapshotHandler({ log })
  orca.panels.handle('office.snapshot', handler)

  const reportLog = (message) => {
    if (!log) return
    try {
      log(message)
    } catch {
      // Logging must never prevent worker activation.
    }
  }

  if (!orca || !orca.commands || typeof orca.commands.register !== 'function') {
    reportLog('openOffice command skipped: host has no commands API')
    return
  }
  try {
    orca.commands.register('openOffice', createOpenOfficeCommand({ ...options, orca }))
  } catch {
    reportLog('openOffice command registration failed')
  }
}
