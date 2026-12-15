import { buildSampleSnapshot } from './office-data.mjs'
import { collectSnapshot } from './collector.mjs'

export default function activate(orca) {
  orca.panels.handle('office.snapshot', async (input) => {
    const mode = input && input.mode === 'sample' ? 'sample' : 'auto'
    try {
      return await collectSnapshot({ mode })
    } catch (error) {
      if (typeof orca.log === 'function') {
        orca.log(`bot-office snapshot failed: ${error?.stack || error}`)
      }
      const sample = buildSampleSnapshot(Date.now())
      sample.notes = [`实时数据采集失败，已回退示例数据：${String(error?.message || error).slice(0, 120)}`]
      return sample
    }
  })
}
