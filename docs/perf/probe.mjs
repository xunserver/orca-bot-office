// Run from the checkout root. Only aggregate timings and sizes go to stdout.
import { pathToFileURL } from 'node:url'
import { collectSnapshot, runOrcaJson, resolveOrcaCli } from '../../src/collector.mjs'
import { createOfficeSnapshotHandler } from '../../src/worker.mjs'
const clock = () => performance.now()
const round = n => +n.toFixed(2)
const emit = row => console.log(JSON.stringify(row, (_, n) => typeof n === 'number' ? round(n) : n))
const cli = resolveOrcaCli()
if (!process.env.ORCA_CLI_COMMAND || cli !== process.env.ORCA_CLI_COMMAND) throw Error('Set ORCA_CLI_COMMAND to the Orca IDE CLI path')
const handle = createOfficeSnapshotHandler({ collect: async options => {
  const calls = []
  const cpu = process.cpuUsage()
  const start = clock()
  const snapshot = await collectSnapshot({
    ...options,
    ...(process.env.ORCA_COLLECT_CONCURRENCY
      ? { concurrency: Number(process.env.ORCA_COLLECT_CONCURRENCY) }
      : {}),
    cli,
    run: async (args, opts) => {
      const offset = args[0] === '--environment' ? 2 : 0
      const row = [args[offset], args[offset+1], clock()-start]
      calls.push(row)
      try {
        const data = await runOrcaJson(args, {cli, ...opts})
        row.push(clock()-start, Object.values(data).find(Array.isArray)?.length ?? null)
        return data
      } catch (e) {
        row.push(clock()-start, -1)
        throw e
      }
    }
  })
  const ms = clock()-start
  const used = process.cpuUsage(cpu)
  emit({ms, cpu:(used.user+used.system)/1000, rss:process.memoryUsage().rss/2**20,
    source:snapshot.source, rooms:snapshot.projects.length, counts:snapshot.projects.map(p=>p.totalWorkers), calls})
  return snapshot
}})
const mode = process.argv[2]
const count = Number(process.argv[3] || 21)
if (mode === 'collect') {
  for (let i=0;i<count;i++) await handle({mode:'auto'})
} else if (mode === 'auto' || mode === 'open') {
  const { chromium } = await import(process.env.PW || 'playwright')
  const browser = await chromium.launch({executablePath:process.env.CHROME_PATH,args:['--disable-gpu']})
  try {
    emit({browser:browser.version()})
    const page = await browser.newPage({viewport:{width:900,height:720},colorScheme:'dark'})
    await page.exposeFunction('snapshotProbe', () => handle({mode:'auto'}))
    await page.addInitScript(() => {
      window.stats = {requests:[], ready:[], frames:[], draw:[]}
      window.orca = {plugin:{request:async () => {
        const start = performance.now()
        if (!stats.requests.length) {
          const original = BotOffice.drawScene
          BotOffice.drawScene = (...args) => {
            const t = performance.now()
            original(...args)
            if (args[3].source === 'live') {
              stats.frames.push(t)
              stats.draw.push(performance.now()-t)
            }
          }
        }
        stats.requests.push(start)
        const s = await window.snapshotProbe()
        requestAnimationFrame(()=>requestAnimationFrame(()=>{
          stats.ready.push([performance.now(),BotOfficePanel.getState().snapshot?.source])
        }))
        return s
      }}}
    })
    for (let i=0;i<(mode==='open'?count:1);i++) {
      await page.goto(pathToFileURL('src/panel.html').href)
      await page.waitForFunction(n=>stats.ready.length>=n,mode==='open'?1:count,{timeout:count*18000})
      emit(await page.evaluate(()=>stats))
    }
  } finally { await browser.close() }
} else throw Error('Expected auto, open or collect')
