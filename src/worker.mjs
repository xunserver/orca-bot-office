import { buildErrorSnapshot } from './office-data.mjs'
import { collectSnapshot } from './collector.mjs'

export function createOfficeSnapshotHandler({ collect = collectSnapshot, now = () => Date.now(), log } = {}) {
  const inFlight = new Map()
  return async function handle(input) {
    const mode = input && input.mode === 'sample' ? 'sample' : 'auto'
    const key = mode === 'sample' ? 'sample' : 'auto'
    if (inFlight.has(key)) return inFlight.get(key)
    const task = (async () => {
      try {
        return await collect({ mode })
      } catch (error) {
        const message = String(error?.message || error || '未知错误')
        if (typeof log === 'function') {
          log(`bot-office snapshot failed: ${error?.stack || error}`)
        }
        return buildErrorSnapshot({
          now: now(),
          mode: mode === 'sample' ? 'sample' : 'live',
          message
        })
      }
    })()
    inFlight.set(key, task)
    try {
      return await task
    } finally {
      if (inFlight.get(key) === task) inFlight.delete(key)
    }
  }
}

export default function activate(orca) {
  const handler = createOfficeSnapshotHandler({
    log: typeof orca.log === 'function' ? (message) => orca.log(message) : undefined
  })
  orca.panels.handle('office.snapshot', handler)
}
