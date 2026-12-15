// @ts-nocheck -- the runtime modules are plain ESM; these tests run through `orca plugin test`.
import { assert, test } from 'orca/testing'
import {
  buildSampleSnapshot,
  buildSnapshot,
  classifyBots,
  extractAliases,
  mapDispatchState,
  matchProject,
  summarizeChats
} from './office-data.mjs'
import { collectSnapshot, parseCliJson, resolveOrcaCli } from './collector.mjs'

const botsFixture = [
  {
    id: 'gm',
    name: '总经理',
    agent: 'claude',
    paused: false,
    specialty: '我统筹主人的所有项目，在立项时提议创建专属项目经理 bot。',
    chats: { count: 1 }
  },
  {
    id: 'rd',
    name: '研发平台 项目经理',
    agent: 'claude',
    paused: false,
    specialty: '负责 AI 原生统一研发平台（项目名：研发平台；项目标识：github:xunserver/ai-rd-platform）从需求到上线的交付。',
    chats: { count: 1 }
  },
  {
    id: 'xui',
    name: 'xui 项目经理',
    agent: 'claude',
    paused: false,
    specialty: '负责 xui 从需求登记到上线验证的项目交付。',
    chats: { count: 3 }
  },
  {
    id: 'assistant',
    name: '个人助理',
    agent: 'claude',
    paused: false,
    specialty: '帮忙做各种杂七杂八的查询、整理和信息汇总。',
    chats: { count: 1 }
  }
]

test('classifies the general manager, project managers and extra bots', () => {
  const { gm, managers, others } = classifyBots(botsFixture)
  assert.equal(gm?.name, '总经理')
  assert.deepEqual(
    managers.map((m) => m.projectName),
    ['研发平台', 'xui']
  )
  assert.ok(managers[0].aliases.includes('ai-rd-platform'))
  assert.ok(managers[0].aliases.includes('研发平台'))
  assert.deepEqual(others.map((b) => b.name), ['个人助理'])
})

test('extracts aliases from specialty and matches project paths', () => {
  const aliases = extractAliases('研发平台', '项目标识：github:xunserver/ai-rd-platform，待初始化')
  assert.ok(aliases.includes('ai-rd-platform'))
  const projects = [
    { id: 'rd', aliases: ['研发平台', 'ai-rd-platform'] },
    { id: 'xui', aliases: ['xui'] }
  ]
  assert.equal(matchProject('/home/xun/orca/workspaces/ai-rd-platform/req-1-v1-t04', projects)?.id, 'rd')
  assert.equal(matchProject('/home/xun/orca/workspaces/xui/xui-p4-grid-terminal', projects)?.id, 'xui')
  assert.equal(matchProject('/home/xun/orca/workspaces/xunserver/review-151', projects), null)
})

test('summarizes bot chats', () => {
  const summary = summarizeChats({
    chats: [
      { title: 'Home', lastActivityAt: 700, closed: false },
      { title: 'P4', lastActivityAt: 900, closed: true },
      { title: 'P4 review', lastActivityAt: 800, closed: false }
    ]
  })
  assert.equal(summary.total, 3)
  assert.equal(summary.open, 2)
  assert.equal(summary.lastActivityAt, 900)
  assert.equal(summary.latestTitle, 'P4')
})

test('maps orchestration dispatch states', () => {
  assert.equal(mapDispatchState({ state: 'ready', outcome: 'in_progress', liveness: 'live' }), 'working')
  assert.equal(mapDispatchState({ state: 'succeeded', liveness: 'exited' }), 'done')
  assert.equal(mapDispatchState({ state: 'stopped', liveness: 'exited' }), 'idle')
  assert.equal(mapDispatchState({ state: 'failed' }), 'blocked')
  assert.equal(
    mapDispatchState({ state: 'ready', outcome: 'in_progress', liveness: 'live', terminalState: 'active' }),
    'working'
  )
})

test('builds a snapshot from live bots, agents, dispatches and chats', () => {
  const snapshot = buildSnapshot({
    now: 10_000,
    bots: botsFixture,
    agents: [
      {
        orcaSessionId: 's-gm',
        agent: 'claude',
        state: 'done',
        workspace: '总经理',
        title: '总经理',
        updatedAt: 100
      },
      {
        orcaSessionId: 's-xui-mgr',
        agent: 'claude',
        state: 'working',
        workspace: 'xui 项目经理',
        title: 'xui 项目经理',
        updatedAt: 300
      },
      {
        orcaSessionId: 's-rd-worker',
        agent: 'claude',
        state: 'working',
        repo: 'ai-rd-platform',
        workspace: 'req-1-v1',
        worktreeId: '31215f6d::/home/xun/orca/workspaces/ai-rd-platform/req-1-v1',
        title: '角色：开发 worker（会话 A）',
        updatedAt: 400
      },
      {
        orcaSessionId: 's-xui-worker',
        agent: 'claude',
        state: 'working',
        repo: 'xui',
        workspace: 'xui-p4-grid-terminal',
        worktreeId: 'c0ace401::/home/xun/orca/workspaces/xui/xui-p4-grid-terminal',
        title: 'P4 独立评审 需求验收',
        updatedAt: 500
      },
      {
        orcaSessionId: 's-office-worker',
        agent: 'claude',
        state: 'working',
        repo: 'orca-bot-office',
        workspace: 'orca-bot-office',
        title: '开发 Orca 像素办公室插件',
        updatedAt: 600
      },
      {
        orcaSessionId: 's-assistant',
        agent: 'claude',
        state: 'done',
        workspace: '个人助理',
        title: '个人助理',
        updatedAt: 650
      }
    ],
    dispatches: [
      {
        dispatchId: 'd-xui-live',
        state: 'ready',
        outcome: 'in_progress',
        liveness: 'live',
        terminalState: 'active',
        workspace: 'c0ace401::/home/xun/orca/workspaces/xui/xui-p4-grid-terminal'
      },
      {
        dispatchId: 'd-xui-done',
        state: 'succeeded',
        liveness: 'exited',
        workspace: 'c0ace401::/home/xun/orca/workspaces/xui/xui-p2-code-review'
      },
      {
        dispatchId: 'd-rd-done',
        state: 'succeeded',
        liveness: 'exited',
        workspace: '31215f6d::/home/xun/orca/workspaces/ai-rd-platform/req-1-v1'
      },
      {
        dispatchId: 'd-office',
        state: 'ready',
        outcome: 'in_progress',
        liveness: 'live',
        workspace: '4cd25073::/home/xun/Project/orca-bot-office'
      }
    ],
    chatsByBot: {
      总经理: { chats: [{ title: 'Home', closed: false, lastActivityAt: 700 }] },
      'xui 项目经理': {
        chats: [
          { title: 'Home', closed: false, lastActivityAt: 800 },
          { title: 'P4', closed: true, lastActivityAt: 900 },
          { title: 'P4 review', closed: false, lastActivityAt: 850 }
        ]
      },
      '研发平台 项目经理': { chats: [{ title: 'Home', closed: false, lastActivityAt: 500 }] }
    }
  })

  assert.equal(snapshot.source, 'live')
  assert.equal(snapshot.projects.length, 2)

  const rd = snapshot.projects.find((p) => p.name === '研发平台')
  assert.ok(rd)
  assert.equal(rd.managerName, '研发平台 项目经理')
  assert.equal(rd.manager.state, 'idle')
  assert.equal(rd.counts.working, 1)
  assert.equal(rd.counts.done, 1)
  assert.equal(rd.totalWorkers, 2)

  const xui = snapshot.projects.find((p) => p.name === 'xui')
  assert.ok(xui)
  assert.equal(xui.manager.state, 'working')
  assert.equal(xui.manager.chats, 2)
  assert.equal(xui.manager.totalChats, 3)
  assert.equal(xui.manager.lastActivityAt, 900)
  assert.equal(xui.counts.working, 1, 'live dispatch must not double-count the live worker agent')
  assert.equal(xui.counts.done, 1)
  assert.equal(xui.totalWorkers, 2)

  assert.equal(snapshot.generalManager.name, '总经理')
  assert.equal(snapshot.generalManager.state, 'idle')
  assert.equal(snapshot.generalManager.chats, 1)
  assert.equal(snapshot.extras.length, 1)
  assert.equal(snapshot.extras[0].name, '个人助理')
  assert.equal(snapshot.helpers.length, 1)
  assert.match(snapshot.helpers[0].title, /像素办公室/)
  assert.equal(snapshot.totals.workers, 4)
  assert.equal(snapshot.totals.working, 2)
})

test('sample snapshot always contains the GM and populated project offices', () => {
  const sample = buildSampleSnapshot(123_456)
  assert.equal(sample.source, 'sample')
  assert.equal(sample.generalManager.name, '总经理')
  assert.ok(sample.projects.length >= 3)
  assert.ok(sample.projects.every((p) => p.manager.name.endsWith('项目经理')))
  assert.ok(sample.projects.every((p) => p.workers.length >= 4))
  const states = new Set(sample.projects.flatMap((p) => p.workers.map((w) => w.state)))
  for (const state of ['working', 'waiting', 'idle', 'done']) assert.ok(states.has(state), `missing ${state}`)
})

test('collectSnapshot skips CLI calls in sample mode', async () => {
  let calls = 0
  const snapshot = await collectSnapshot({
    mode: 'sample',
    now: () => 500,
    run: async () => {
      calls += 1
      return {}
    }
  })
  assert.equal(calls, 0)
  assert.equal(snapshot.source, 'sample')
  assert.equal(snapshot.generatedAt, 500)
  assert.match(snapshot.notes[0], /示例数据/)
})

test('collectSnapshot falls back to sample data when CLI calls fail', async () => {
  const snapshot = await collectSnapshot({
    mode: 'auto',
    now: () => 500,
    run: async () => {
      throw new Error('orca CLI unavailable')
    }
  })
  assert.equal(snapshot.source, 'sample')
  assert.ok(snapshot.notes.some((note) => note.includes('实时数据不可用')))
  assert.ok(snapshot.projects.length >= 3)
})

test('collectSnapshot assembles live data from the orca CLI', async () => {
  const calls = []
  const run = async (args) => {
    calls.push(args.join(' '))
    const key = args.join(' ')
    if (key === 'bot list --json') return { bots: botsFixture }
    if (key === 'agent list --json') {
      return {
        agents: [
          {
            orcaSessionId: 's1',
            agent: 'claude',
            state: 'working',
            repo: 'xui',
            workspace: 'xui-p4-grid-terminal',
            title: '开发 worker · DataGrid',
            updatedAt: 1000
          }
        ]
      }
    }
    if (key === 'orchestration worker-list --json') {
      return {
        workers: [
          {
            dispatchId: 'd1',
            state: 'succeeded',
            liveness: 'exited',
            workspace: 'c0::/home/xun/orca/workspaces/xui/xui-p3-desktop'
          }
        ]
      }
    }
    if (args[0] === 'bot' && args[1] === 'chats') {
      const name = args[args.indexOf('--bot') + 1]
      return { bot: name, chats: [{ title: 'Home', closed: false, lastActivityAt: 2000 }] }
    }
    throw new Error(`unexpected orca args: ${key}`)
  }

  const snapshot = await collectSnapshot({ mode: 'auto', now: () => 3000, run })
  assert.equal(snapshot.source, 'live')
  assert.equal(snapshot.mode, 'live')
  assert.equal(snapshot.projects.length, 2)
  const xui = snapshot.projects.find((p) => p.name === 'xui')
  assert.equal(xui.counts.working, 1)
  assert.equal(xui.counts.done, 1)
  assert.ok(calls.includes('bot chats --bot xui 项目经理 --all --json'))
  assert.ok(calls.includes('bot chats --bot 总经理 --all --json'))
})

test('collectSnapshot marks partial metadata when one source fails', async () => {
  const run = async (args) => {
    const key = args.join(' ')
    if (key === 'bot list --json') return { bots: botsFixture }
    if (key === 'agent list --json') throw new Error('agent list failed')
    if (key === 'orchestration worker-list --json') return { workers: [] }
    if (args[0] === 'bot' && args[1] === 'chats') return { chats: [] }
    throw new Error(`unexpected orca args: ${key}`)
  }
  const snapshot = await collectSnapshot({ mode: 'auto', now: () => 3000, run })
  assert.equal(snapshot.source, 'partial')
  assert.ok(snapshot.notes.some((note) => note.includes('agent list 获取失败')))
  assert.equal(snapshot.projects.length, 2)
})

test('CLI helpers parse JSON and resolve a custom command', () => {
  assert.deepEqual(parseCliJson('noise\n{"ok":true,"result":{"a":1}}\ntrailer'), {
    ok: true,
    result: { a: 1 }
  })
  assert.equal(resolveOrcaCli({ ORCA_CLI_COMMAND: process.execPath, HOME: '/tmp' }), process.execPath)
})
