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

function stableKeyValue(value) {
  if (value && typeof value === 'object') {
    try {
      const keys = Object.keys(value).sort()
      const ordered = {}
      for (const key of keys) ordered[key] = value[key]
      return JSON.stringify(ordered)
    } catch {
      return String(value)
    }
  }
  return String(value).trim()
}

function resolveMode(input) {
  return input && input.mode === 'sample' ? 'sample' : 'auto'
}

function resolveTargetKey(input, context, defaults) {
  const target = firstDefined(
    input?.targetId,
    input?.target,
    context?.targetId,
    context?.target,
    defaults.targetId,
    defaults.target
  )
  const environment = firstDefined(
    input?.environment,
    input?.env,
    context?.environment,
    context?.env,
    defaults.environment
  )
  const parts = []
  if (target !== undefined && target !== '') parts.push(`target:${stableKeyValue(target)}`)
  if (environment !== undefined && environment !== '') parts.push(`env:${stableKeyValue(environment)}`)
  if (parts.length === 0) {
    const fallback = String(process.env.ORCA_BOT_OFFICE_ENVIRONMENT ?? '').trim()
    parts.push(fallback ? `env:${fallback}` : 'local')
  }
  return parts.join('|')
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
  const environment = firstDefined(
    input?.environment,
    input?.env,
    context?.environment,
    defaults.environment
  )
  if (environment !== undefined && environment !== '') options.environment = environment
  const target = firstDefined(input?.target, context?.target, defaults.target)
  if (target !== undefined) options.target = target
  const targetId = firstDefined(input?.targetId, context?.targetId, defaults.targetId)
  if (targetId !== undefined) options.targetId = targetId
  return options
}

export function createOfficeSnapshotHandler({
  collect = collectSnapshot,
  now = () => Date.now(),
  log,
  environment,
  target,
  targetId
} = {}) {
  const inFlight = new Map()
  const defaults = { environment, target, targetId }
  return async function handle(input, context = {}) {
    const mode = resolveMode(input)
    const callerSignal = resolveSignal(input, context)
    if (callerSignal?.aborted) throw createAbortError()
    const key = `${mode === 'sample' ? 'sample' : 'auto'}|${resolveTargetKey(input, context, defaults)}`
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
            log(`bot-office snapshot failed: ${error?.stack || error}`)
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
