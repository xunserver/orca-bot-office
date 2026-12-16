// @ts-nocheck -- the runtime modules are plain ESM; these tests run through `orca plugin test`.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { assert, test } from 'orca/testing'
import {
  buildErrorSnapshot,
  buildSampleSnapshot,
  buildSnapshot,
  classifyBots,
  extractAliases,
  isInFlightDispatch,
  mapDispatchState,
  matchManagerProject,
  matchProject,
  normalizeAgentState,
  summarizeChats
} from './office-data.mjs'
import {
  buildCliInvocation,
  collectSnapshot,
  extractBotServerSelector,
  parseCliJson,
  resolveOrcaCli,
  runOrcaJson,
  sanitizeChildEnv
} from './collector.mjs'
import { createOfficeSnapshotHandler, default as activate } from './worker.mjs'

const IDS = {
  gm: '44444444-4444-4444-8444-444444444444',
  xuiHome: '22222222-2222-4222-8222-222222222222',
  xuiP4: '22222222-2222-4222-8222-222222222223',
  xuiOld: '22222222-2222-4222-8222-222222222229',
  rdHome: '33333333-3333-4333-8333-333333333333',
  pixelHome: '11111111-1111-4111-8111-111111111111',
  assistantHome: '55555555-5555-4555-8555-555555555555',
  pixelWorker: 'a1111111-1111-4111-8111-111111111111',
  xuiWorker: 'a2222222-2222-4222-8222-222222222222',
  rdWorker: 'a3333333-3333-4333-8333-333333333333',
  rdUnknown: 'a3333334-3333-4333-8333-333333333334',
  gmWorker: 'a4444444-4444-4444-8444-444444444444',
  assistantWorker: 'a5555555-5555-4555-8555-555555555555',
  indirectWorker: 'a6666666-6666-4666-8666-666666666666',
  orphanWorker: 'a7777777-7777-4777-8777-777777777777',
  conflictWorker: 'a8888888-8888-4888-8888-888888888888',
  histWorker: 'a9999999-9999-4999-8999-999999999999',
  indirectDispatchWorker: 'a1212121-1212-4121-8121-121212121212',
  remoteWorker: 'a0000000-0000-4000-8000-000000000000',
  unknownParent: 'b7777777-7777-4777-8777-777777777777'
}

const botsFixture = [
  {
    id: 'bot-gm',
    name: '总经理',
    agent: 'claude',
    paused: false,
    specialty: '我统筹主人的所有项目，在立项时提议创建专属项目经理 bot。',
    chats: { count: 1 }
  },
  {
    id: 'bot-xui',
    name: 'xui 项目经理',
    agent: 'claude',
    paused: false,
    specialty: '负责 xui 从需求登记到上线验证的项目交付。',
    chats: { count: 3 }
  },
  {
    id: 'bot-rd',
    name: '研发平台 项目经理',
    agent: 'claude',
    paused: false,
    specialty:
      '负责 AI 原生统一研发平台（项目名：研发平台；项目标识：github:xunserver/ai-rd-platform）从需求到上线的交付。',
    chats: { count: 1 }
  },
  {
    id: 'bot-pixel',
    name: '像素办公室 项目经理',
    agent: 'claude',
    paused: false,
    specialty: '负责像素办公室插件项目 orca-bot-office（本地目录 /workspace/Project/orca-bot-office，Orca 项目…',
    chats: { count: 1 }
  },
  {
    id: 'bot-assistant',
    name: '个人助理',
    agent: 'claude',
    paused: false,
    specialty: '帮忙做各种杂七杂八的查询、整理和信息汇总。',
    chats: { count: 1 }
  }
]

const projectsFixture = [
  {
    id: 'github:xunserver/xui',
    displayName: 'xui',
    kind: 'git',
    providerIdentity: { provider: 'github', owner: 'xunserver', repo: 'xui' },
    gitRemoteIdentity: { canonicalKey: 'github.com/xunserver/xui' }
  },
  {
    id: 'github:xunserver/ai-rd-platform',
    displayName: 'ai-rd-platform',
    kind: 'git',
    providerIdentity: { provider: 'github', owner: 'xunserver', repo: 'ai-rd-platform' },
    gitRemoteIdentity: { canonicalKey: 'github.com/xunserver/ai-rd-platform' }
  },
  {
    id: 'repo:4cd25073-1255-47fe-9c43-d98b8884585d',
    displayName: 'orca-bot-office',
    kind: 'folder',
    sourceRepoIds: ['4cd25073-1255-47fe-9c43-d98b8884585d']
  }
]

const chatsFixture = {
  总经理: {
    bot: '总经理',
    chats: [{ id: IDS.gm, title: 'Home', closed: false, lastActivityAt: 700 }]
  },
  'xui 项目经理': {
    bot: 'xui 项目经理',
    chats: [
      { id: IDS.xuiHome, title: 'Home', closed: false, lastActivityAt: 800 },
      { id: IDS.xuiP4, title: 'P4', closed: false, lastActivityAt: 1000 },
      { id: IDS.xuiOld, title: '旧会话', closed: true, lastActivityAt: 100 }
    ]
  },
  '研发平台 项目经理': {
    bot: '研发平台 项目经理',
    chats: [{ id: IDS.rdHome, title: 'Home', closed: false, lastActivityAt: 500 }]
  },
  '像素办公室 项目经理': {
    bot: '像素办公室 项目经理',
    chats: [{ id: IDS.pixelHome, title: 'Home', closed: false, lastActivityAt: 900 }]
  },
  个人助理: {
    bot: '个人助理',
    chats: [{ id: IDS.assistantHome, title: 'Home', closed: false, lastActivityAt: 600 }]
  }
}

const agentsFixture = [
  {
    orcaSessionId: IDS.pixelHome,
    hostId: 'local',
    agent: 'claude',
    state: 'done',
    workspace: '像素办公室 项目经理',
    title: '像素办公室 项目经理',
    updatedAt: 1100
  },
  {
    orcaSessionId: IDS.xuiHome,
    hostId: 'local',
    agent: 'claude',
    state: 'working',
    workspace: 'xui 项目经理',
    title: 'xui 项目经理',
    updatedAt: 1200
  },
  {
    orcaSessionId: IDS.rdHome,
    hostId: 'local',
    agent: 'claude',
    state: 'done',
    workspace: '研发平台 项目经理',
    title: '研发平台 项目经理',
    updatedAt: 1300
  },
  {
    orcaSessionId: IDS.gm,
    hostId: 'local',
    agent: 'claude',
    state: 'working',
    workspace: '总经理',
    title: '总经理',
    updatedAt: 1400
  },
  {
    orcaSessionId: IDS.assistantHome,
    hostId: 'local',
    agent: 'claude',
    state: 'done',
    workspace: '个人助理',
    title: '个人助理',
    updatedAt: 1500
  },
  {
    orcaSessionId: IDS.xuiWorker,
    hostId: 'local',
    agent: 'claude',
    state: 'working',
    repo: 'xui',
    workspace: 'xui-p4-grid-terminal',
    title: 'P4 统一修复',
    updatedAt: 2000
  },
  {
    orcaSessionId: IDS.rdWorker,
    hostId: 'local',
    agent: 'claude',
    state: 'working',
    repo: 'ai-rd-platform',
    workspace: 'req-1-v1-t04',
    title: 'T10 提交库',
    updatedAt: 2100
  }
]

function wtAgent(sessionId, parentSessionId, { state = 'working', taskTitle = 'worker', updatedAt = 1000 } = {}) {
  return {
    orcaSessionId: sessionId,
    paneKey: `structured-agent-session-${sessionId}:pane`,
    parentPaneKey: parentSessionId ? `structured-agent-session-${parentSessionId}:parentpane` : null,
    state,
    taskTitle,
    updatedAt
  }
}

function worktree(worktreeId, repo, bot, agents, hostId = 'local') {
  return { worktreeId, hostId, repo, bot, agents }
}

function worktreesFixture() {
  return [
    worktree('4cd25073::/workspace/Project/orca-bot-office', 'orca-bot-office', undefined, [
      wtAgent(IDS.pixelWorker, IDS.pixelHome, { taskTitle: '开发 T0+T1：数据采集与统计' }),
      wtAgent(IDS.gmWorker, IDS.gm, { taskTitle: '专项 worker · 像素办公室' }),
      wtAgent(IDS.assistantWorker, IDS.assistantHome, { taskTitle: '助理 worker' }),
      wtAgent(IDS.indirectWorker, IDS.pixelWorker, { taskTitle: '间接 worker' }),
      wtAgent(IDS.orphanWorker, IDS.unknownParent, { taskTitle: '孤儿 worker' }),
      wtAgent(IDS.histWorker, IDS.pixelHome, { state: 'done', taskTitle: '历史完成 worker' }),
      wtAgent(IDS.indirectDispatchWorker, IDS.pixelHome, { taskTitle: '间接派发 worker' })
    ]),
    worktree('c0ace401::/workspace/orca/workspaces/xui/xui-p4-grid-terminal', 'xui', 'xui 项目经理', [
      wtAgent(IDS.xuiWorker, IDS.xuiP4, { taskTitle: 'P4 统一修复' })
    ]),
    worktree('31215f6d::/workspace/orca/workspaces/ai-rd-platform/req-1-v1-t04', 'ai-rd-platform', '研发平台 项目经理', [
      wtAgent(IDS.rdWorker, IDS.rdHome, { taskTitle: 'T10 提交库' }),
      wtAgent(IDS.rdUnknown, IDS.rdHome, { state: 'done', taskTitle: '未知状态 worker' })
    ]),
    worktree('31215f6d::/workspace/Project/ai-rd-platform', 'ai-rd-platform', '研发平台 项目经理', [
      wtAgent(IDS.conflictWorker, IDS.xuiHome, { taskTitle: '冲突 worker' })
    ])
  ]
}

function activeDispatch(id, sessionId, overrides = {}) {
  const {
    activity = 'working',
    parent = null,
    host = { kind: 'local', id: 'local' },
    worktreeId = '4cd25073::/workspace/Project/orca-bot-office',
    extra = {}
  } = overrides
  return {
    dispatchId: id,
    taskId: `task-${id}`,
    runId: 'run-test',
    workerState: 'ready',
    dispatchStatus: 'dispatched',
    terminalState: 'active',
    coordinatedFrom: null,
    resource: {
      endpointIncarnation: `structured:${sessionId}`,
      worktreeId
    },
    projection: {
      role: 'worker',
      parent,
      provider: { id: 'claude' },
      host,
      workspace: { id: worktreeId },
      stage: { worker: 'ready', dispatch: 'dispatched', detail: 'input_accepted', activity },
      outcome: 'in_progress',
      liveness: { verdict: 'live' }
    },
    ...extra
  }
}

function dispatchesFixture() {
  return [
    activeDispatch('ctx-pixel', IDS.pixelWorker),
    activeDispatch('ctx-xui', IDS.xuiWorker, {
      worktreeId: 'c0ace401::/workspace/orca/workspaces/xui/xui-p4-grid-terminal'
    }),
    activeDispatch('ctx-rd', IDS.rdWorker, {
      activity: 'unknown',
      worktreeId: '31215f6d::/workspace/orca/workspaces/ai-rd-platform/req-1-v1-t04'
    }),
    activeDispatch('ctx-rd-unknown', IDS.rdUnknown, {
      activity: 'unknown',
      worktreeId: '31215f6d::/workspace/orca/workspaces/ai-rd-platform/req-1-v1-t04'
    }),
    activeDispatch('ctx-gm-helper', IDS.gmWorker),
    activeDispatch('ctx-assistant', IDS.assistantWorker),
    activeDispatch('ctx-indirect', IDS.indirectWorker),
    activeDispatch('ctx-orphan', IDS.orphanWorker),
    activeDispatch('ctx-conflict', IDS.conflictWorker, {
      worktreeId: '31215f6d::/workspace/Project/ai-rd-platform'
    }),
    activeDispatch('ctx-parented', IDS.indirectDispatchWorker, { parent: 'ctx-parent-dispatch' }),
    activeDispatch('ctx-remote', IDS.remoteWorker, {
      host: { kind: 'remote', id: 'remote-1' },
      worktreeId: 'remote::/remote/work'
    }),
    {
      dispatchId: 'ctx-hist-done',
      taskId: 'task-hist',
      workerState: 'succeeded',
      dispatchStatus: 'completed',
      terminalState: 'active',
      resource: { endpointIncarnation: `structured:${IDS.histWorker}` },
      projection: {
        parent: null,
        host: { kind: 'local', id: 'local' },
        stage: { worker: 'succeeded', dispatch: 'completed', activity: 'working' },
        outcome: 'succeeded',
        liveness: { verdict: 'live' }
      }
    },
    {
      dispatchId: 'ctx-stopped',
      taskId: 'task-stopped',
      workerState: 'stopped',
      dispatchStatus: 'failed',
      terminalState: 'active',
      projection: {
        parent: null,
        host: { kind: 'local', id: 'local' },
        stage: { worker: 'stopped', dispatch: 'failed', activity: 'unknown' },
        outcome: 'stopped',
        liveness: { verdict: 'live' }
      }
    }
  ]
}

function rawFixture(overrides = {}) {
  return {
    now: 10_000,
    bots: botsFixture,
    projectList: projectsFixture,
    agents: agentsFixture,
    dispatches: dispatchesFixture(),
    worktrees: worktreesFixture(),
    chatsByBot: chatsFixture,
    hostIds: ['local'],
    ...overrides
  }
}

test('classifies the general manager, project managers and extra bots', () => {
  const { gm, managers, others } = classifyBots(botsFixture)
  assert.equal(gm?.name, '总经理')
  assert.deepEqual(
    managers.map((m) => m.projectName),
    ['xui', '研发平台', '像素办公室']
  )
  assert.equal(managers[0].botId, 'bot-xui')
  assert.ok(managers[1].aliases.includes('ai-rd-platform'))
  assert.deepEqual(others.map((b) => b.name), ['个人助理'])
})

test('extracts aliases from specialty and matches project paths', () => {
  const aliases = extractAliases('研发平台', '项目标识：github:xunserver/ai-rd-platform，待初始化')
  assert.ok(aliases.includes('ai-rd-platform'))
  const projects = [
    { id: 'rd', aliases: ['研发平台', 'ai-rd-platform'] },
    { id: 'xui', aliases: ['xui'] }
  ]
  assert.equal(matchProject('/workspace/orca/workspaces/ai-rd-platform/req-1-v1-t04', projects)?.id, 'rd')
  assert.equal(matchProject('/workspace/orca/workspaces/xui/xui-p4-grid-terminal', projects)?.id, 'xui')
  assert.equal(matchProject('/workspace/orca/workspaces/xunserver/review-151', projects), null)
})

test('matches managers to project list entries and reports ambiguous matches', () => {
  const pixel = { managerName: '像素办公室 项目经理', bot: botsFixture[3] }
  assert.equal(matchManagerProject(pixel, projectsFixture).project?.id, 'repo:4cd25073-1255-47fe-9c43-d98b8884585d')
  assert.equal(matchManagerProject(pixel, projectsFixture).project?.displayName, 'orca-bot-office')
  const xui = { managerName: 'xui 项目经理', bot: botsFixture[1] }
  assert.equal(matchManagerProject(xui, projectsFixture).project?.id, 'github:xunserver/xui')
  const rd = { managerName: '研发平台 项目经理', bot: botsFixture[2] }
  assert.equal(matchManagerProject(rd, projectsFixture).project?.id, 'github:xunserver/ai-rd-platform')
  const duplicateProjects = [
    { id: 'a', displayName: '同名项目', kind: 'git' },
    { id: 'b', displayName: '同名项目', kind: 'git' }
  ]
  const ambiguous = matchManagerProject({ managerName: '同名项目 项目经理', bot: { specialty: '同名项目' } }, duplicateProjects)
  assert.equal(ambiguous.project, null)
  assert.equal(ambiguous.ambiguous, true)
  const differentLength = matchManagerProject(
    {
      managerName: '混合 项目经理',
      bot: { specialty: '同时负责 xui 与 ai-rd-platform 的交付' }
    },
    projectsFixture
  )
  assert.equal(differentLength.project, null)
  assert.equal(differentLength.ambiguous, true)
  const sameProjectAliases = matchManagerProject(
    {
      managerName: 'xui 项目经理',
      bot: { specialty: '负责 xui、xunserver/xui 与 github:xunserver/xui 的交付' }
    },
    projectsFixture
  )
  assert.equal(sameProjectAliases.project?.id, 'github:xunserver/xui')
  assert.equal(sameProjectAliases.ambiguous, false)
  const duplicateSameId = matchManagerProject(
    { managerName: 'xui 项目经理', bot: { specialty: '负责 xui 交付' } },
    [
      { id: 'same-id', displayName: 'xui', kind: 'git' },
      { id: 'same-id', displayName: 'xui', kind: 'git' }
    ]
  )
  assert.equal(duplicateSameId.project?.id, 'same-id')
  assert.equal(duplicateSameId.ambiguous, false)
})

test('does not treat another repo owner segment as a competing project match', () => {
  const realLikeProjects = [
    {
      id: 'github:xunserver/xunserver',
      displayName: 'xunserver',
      kind: 'git',
      providerIdentity: { provider: 'github', owner: 'xunserver', repo: 'xunserver' },
      gitRemoteIdentity: { canonicalKey: 'github.com/xunserver/xunserver' }
    },
    ...projectsFixture,
    {
      id: 'github:xunserver/yui',
      displayName: 'yui',
      kind: 'git',
      providerIdentity: { provider: 'github', owner: 'xunserver', repo: 'yui' },
      gitRemoteIdentity: { canonicalKey: 'github.com/xunserver/yui' }
    }
  ]
  const rd = matchManagerProject(
    {
      managerName: '研发平台 项目经理',
      bot: {
        specialty:
          '负责 AI 原生统一研发平台（项目名：研发平台；项目标识：github:xunserver/ai-rd-platform，待初始化）从需求到上线的交付。'
      }
    },
    realLikeProjects
  )
  assert.equal(rd.project?.id, 'github:xunserver/ai-rd-platform')
  assert.equal(rd.ambiguous, false)
  const yui = matchManagerProject(
    {
      managerName: 'yui 项目经理',
      bot: { specialty: '负责 yui 项目（项目标识 github:xunserver/yui，待初始化）交付。' }
    },
    realLikeProjects
  )
  assert.equal(yui.project?.id, 'github:xunserver/yui')
  assert.equal(yui.ambiguous, false)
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

test('maps dispatch states and treats terminal task states as ended even with active terminals', () => {
  assert.equal(mapDispatchState({ state: 'ready', outcome: 'in_progress', liveness: 'live' }), 'working')
  assert.equal(mapDispatchState({ state: 'ready', outcome: 'in_progress' }), 'unknown')
  assert.equal(mapDispatchState({ state: 'succeeded', liveness: 'exited' }), 'done')
  assert.equal(mapDispatchState({ state: 'stopped', liveness: 'exited' }), 'idle')
  assert.equal(mapDispatchState({ state: 'failed' }), 'blocked')
  assert.equal(
    mapDispatchState({ state: 'ready', outcome: 'in_progress', liveness: 'live', terminalState: 'active' }),
    'working'
  )
  assert.equal(
    mapDispatchState({ state: 'ready', outcome: 'in_progress', terminalState: 'active' }),
    'unknown'
  )
  assert.equal(normalizeAgentState('working'), 'working')
  assert.equal(normalizeAgentState('weird'), 'unknown')
  assert.equal(isInFlightDispatch({ workerState: 'ready', dispatchStatus: 'dispatched' }), true)
  assert.equal(isInFlightDispatch({ workerState: 'succeeded', dispatchStatus: 'completed', terminalState: 'active' }), false)
  assert.equal(isInFlightDispatch({ workerState: 'stopped', dispatchStatus: 'failed', terminalState: 'active' }), false)
  assert.equal(
    isInFlightDispatch({
      workerState: 'ready',
      dispatchStatus: 'dispatched',
      projection: { outcome: 'succeeded' }
    }),
    false
  )
})

test('builds a live snapshot with direct attribution, exclusions and the pixel office regression', () => {
  const snapshot = buildSnapshot(rawFixture())

  assert.equal(snapshot.schemaVersion, 2)
  assert.equal(snapshot.source, 'live')
  assert.equal(snapshot.mode, 'live')
  assert.equal(snapshot.error, null)
  assert.equal(snapshot.projects.length, 3)
  assert.equal(snapshot.generalManager?.name, '总经理')
  assert.equal(snapshot.generalManager?.state, 'working')
  assert.equal(snapshot.extras.length, 1)
  assert.equal(snapshot.extras[0].name, '个人助理')
  assert.equal(snapshot.extras[0].state, 'done')

  const pixel = snapshot.projects.find((p) => p.name === '像素办公室')
  assert.ok(pixel)
  assert.equal(pixel.id, 'bot:bot-pixel')
  assert.equal(pixel.managerName, '像素办公室 项目经理')
  assert.equal(pixel.projectId, 'repo:4cd25073-1255-47fe-9c43-d98b8884585d')
  assert.equal(pixel.projectName, 'orca-bot-office')
  assert.equal(pixel.manager.state, 'done')
  assert.equal(pixel.totalWorkers, 1)
  assert.equal(pixel.counts.working, 1)
  assert.equal(pixel.workers.length, 1)
  assert.equal(pixel.workers[0].sessionId, IDS.pixelWorker)
  assert.match(pixel.workers[0].title, /T0\+T1/)
  assert.ok(!snapshot.helpers.some((worker) => worker.sessionId === IDS.pixelWorker))

  const xui = snapshot.projects.find((p) => p.name === 'xui')
  assert.ok(xui)
  assert.equal(xui.projectId, 'github:xunserver/xui')
  assert.equal(xui.manager.state, 'working')
  assert.equal(xui.manager.chats, 2)
  assert.equal(xui.manager.totalChats, 3)
  assert.equal(xui.manager.lastActivityAt, 1200)
  assert.equal(xui.totalWorkers, 1)
  assert.equal(xui.counts.working, 1)

  const rd = snapshot.projects.find((p) => p.name === '研发平台')
  assert.ok(rd)
  assert.equal(rd.projectId, 'github:xunserver/ai-rd-platform')
  assert.equal(rd.manager.state, 'done')
  assert.equal(rd.totalWorkers, 2)
  assert.equal(rd.counts.working, 1)
  assert.equal(rd.counts.unknown, 1)
  assert.equal(rd.workers.find((w) => w.sessionId === IDS.rdUnknown)?.state, 'unknown')

  assert.equal(snapshot.helpers.length, 1)
  assert.equal(snapshot.helpers[0].sessionId, IDS.gmWorker)
  assert.equal(snapshot.unattributed.length, 5)
  const reasons = new Set(snapshot.unattributed.map((worker) => worker.reason))
  assert.ok(reasons.has('other bot parent'))
  assert.ok(reasons.has('indirect parent worker'))
  assert.ok(reasons.has('unknown parent session'))
  assert.ok(reasons.has('worktree bot conflict'))
  assert.ok(reasons.has('indirect dispatch'))
  assert.ok(!snapshot.projects.some((p) => p.workers.some((w) => w.sessionId === IDS.conflictWorker)))
  assert.ok(!snapshot.projects.some((p) => p.workers.some((w) => w.sessionId === IDS.assistantWorker)))
  assert.ok(!snapshot.projects.some((p) => p.workers.some((w) => w.sessionId === IDS.histWorker)))
  assert.ok(!snapshot.projects.some((p) => p.workers.some((w) => w.sessionId === IDS.remoteWorker)))

  assert.equal(snapshot.totals.projects, 3)
  assert.equal(snapshot.totals.managers, 3)
  assert.equal(snapshot.totals.workers, 4)
  assert.equal(snapshot.totals.working, 3)
  assert.equal(snapshot.totals.unknown, 1)
  assert.equal(snapshot.totals.helpers, 1)
  assert.equal(snapshot.totals.extras, 1)
  assert.equal(snapshot.totals.unattributed, 5)
  assert.ok(snapshot.notes.some((note) => note.includes('无法确认直接归属')))
  assert.ok(snapshot.notes.some((note) => note.includes('非当前宿主')))
})

test('deduplicates the same session across dispatches and merges agent state', () => {
  const raw = rawFixture({
    dispatches: [
      activeDispatch('ctx-pixel', IDS.pixelWorker, { activity: 'unknown' }),
      activeDispatch('ctx-pixel-retry', IDS.pixelWorker, { activity: 'working' })
    ]
  })
  const snapshot = buildSnapshot(raw)
  const pixel = snapshot.projects.find((p) => p.name === '像素办公室')
  assert.equal(pixel.totalWorkers, 1)
  assert.equal(pixel.counts.working, 1)
  assert.equal(pixel.workers.length, 1)
  assert.deepEqual(pixel.workers[0].dispatchIds.sort(), ['ctx-pixel', 'ctx-pixel-retry'])
  assert.ok(snapshot.notes.some((note) => note.includes('同一会话')))
})

test('supports worker-show enrichment when a dispatch lacks resource endpoint identity', () => {
  const sessionId = 'a3131313-1313-4313-8313-131313131313'
  const raw = rawFixture({
    dispatches: [
      {
        dispatchId: 'ctx-show',
        workerState: 'ready',
        dispatchStatus: 'dispatched',
        terminalState: 'active',
        projection: {
          parent: null,
          host: { kind: 'local', id: 'local' },
          stage: { worker: 'ready', dispatch: 'dispatched', activity: 'working' },
          outcome: 'in_progress',
          liveness: { verdict: 'live' }
        }
      }
    ],
    worktrees: [
      worktree('wt-show', 'orca-bot-office', undefined, [wtAgent(sessionId, IDS.pixelHome, { taskTitle: '补详情 worker' })])
    ],
    workerShows: {
      'ctx-show': {
        dispatch: {
          id: 'ctx-show',
          assigneePaneKey: `structured-agent-session-${sessionId}:pane`,
          processIncarnation: `structured:${sessionId}`,
          creatorDispatchId: null,
          depth: 1
        },
        worker: { effects: [{ kind: 'terminal', role: 'agent', sessionId }] }
      }
    }
  })
  const snapshot = buildSnapshot(raw)
  const pixel = snapshot.projects.find((p) => p.name === '像素办公室')
  assert.equal(pixel.totalWorkers, 1)
  assert.equal(pixel.workers[0].sessionId, sessionId)
  assert.equal(pixel.workers[0].state, 'working')
})

test('matches worktree agents by paneKey when orcaSessionId is absent', () => {
  const snapshot = buildSnapshot(
    rawFixture({
      dispatches: [activeDispatch('ctx-pane-key', IDS.pixelWorker)],
      agents: [],
      worktrees: [
        worktree('wt-pane-key', 'orca-bot-office', undefined, [
          {
            paneKey: `structured-agent-session-${IDS.pixelWorker}:pane`,
            parentPaneKey: `structured-agent-session-${IDS.pixelHome}:parent`,
            state: 'working',
            taskTitle: '仅 paneKey worker',
            updatedAt: 1000
          }
        ])
      ]
    })
  )
  assert.equal(snapshot.source, 'live')
  const pixel = snapshot.projects.find((p) => p.name === '像素办公室')
  assert.equal(pixel.totalWorkers, 1)
  assert.equal(pixel.workers[0].sessionId, IDS.pixelWorker)
  assert.equal(pixel.workers[0].parentSessionId, IDS.pixelHome)
  assert.equal(pixel.workers[0].title, '仅 paneKey worker')
})

test('does not infer working from terminalState active without projection and fills state from sessions', () => {
  const dispatch = {
    dispatchId: 'ctx-no-projection',
    taskId: 'task-no-projection',
    workerState: 'ready',
    dispatchStatus: 'dispatched',
    terminalState: 'active',
    host: { kind: 'local', id: 'local' },
    resource: {
      endpointIncarnation: `structured:${IDS.pixelWorker}`,
      worktreeId: 'wt-no-projection'
    }
  }
  const base = (agents, worktreeAgents) =>
    rawFixture({
      dispatches: [dispatch],
      agents,
      worktrees: [worktree('wt-no-projection', 'orca-bot-office', undefined, worktreeAgents)]
    })
  const waiting = buildSnapshot(
    base(
      [
        {
          orcaSessionId: IDS.pixelWorker,
          hostId: 'local',
          agent: 'claude',
          state: 'waiting',
          workspace: '等待 worker',
          title: '等待 worker',
          updatedAt: 1000
        }
      ],
      [wtAgent(IDS.pixelWorker, IDS.pixelHome, { state: 'working', taskTitle: '等待 worker' })]
    )
  )
  assert.equal(
    waiting.projects.find((p) => p.name === '像素办公室').workers[0].state,
    'waiting'
  )
  const unknown = buildSnapshot(
    base([], [wtAgent(IDS.pixelWorker, IDS.pixelHome, { state: 'unknown', taskTitle: '未知 worker' })])
  )
  assert.equal(
    unknown.projects.find((p) => p.name === '像素办公室').workers[0].state,
    'unknown'
  )
})

test('notes managers that cannot match project metadata and keeps all unattributed reasons in the contract enum', () => {
  const unmatchedBots = botsFixture.map((bot) =>
    bot.name === '像素办公室 项目经理' ? { ...bot, specialty: '负责未登记领域交付。' } : bot
  )
  const unmatched = buildSnapshot(rawFixture({ bots: unmatchedBots, projectList: projectsFixture }))
  const pixel = unmatched.projects.find((p) => p.name === '像素办公室')
  assert.equal(pixel.projectId, null)
  assert.equal(pixel.totalWorkers, 1)
  assert.ok(
    unmatched.notes.some(
      (note) => note.includes('像素办公室 项目经理') && note.includes('未匹配到项目元数据')
    )
  )

  const allowedReasons = new Set([
    'other bot parent',
    'indirect parent worker',
    'indirect dispatch',
    'unknown parent session',
    'no parent session',
    'session not found in worktree ps',
    'worktree bot conflict',
    'ambiguous parent chat',
    'worktree ps unavailable',
    'missing session id',
    'missing host',
    'attribution conflict'
  ])
  const live = buildSnapshot(rawFixture())
  for (const worker of live.unattributed) {
    assert.ok(allowedReasons.has(worker.reason), `unexpected unattributed reason: ${worker.reason}`)
  }

  const conflict = buildSnapshot(
    rawFixture({
      dispatches: [activeDispatch('ctx-worktree-conflict', IDS.pixelWorker)],
      agents: [],
      worktrees: [
        worktree('wt-a', 'orca-bot-office', undefined, [
          wtAgent(IDS.pixelWorker, IDS.pixelHome, { taskTitle: '冲突会话' })
        ]),
        worktree('wt-b', 'orca-bot-office', undefined, [
          wtAgent(IDS.pixelWorker, IDS.pixelHome, { taskTitle: '冲突会话' })
        ])
      ]
    })
  )
  assert.equal(conflict.source, 'partial')
  assert.equal(conflict.unattributed.length, 1)
  assert.equal(conflict.unattributed[0].reason, 'attribution conflict')
  assert.ok(conflict.notes.some((note) => note.includes('出现在多个工作区')))
})

test('keeps rooms with zero workers distinct from unknown counts', () => {
  const snapshot = buildSnapshot(
    rawFixture({
      dispatches: [],
      workersIncomplete: false
    })
  )
  assert.equal(snapshot.source, 'live')
  assert.equal(snapshot.projects.length, 3)
  for (const project of snapshot.projects) {
    assert.equal(project.sample, false)
    assert.equal(project.totalWorkers, 0)
    assert.equal(project.workers.length, 0)
    assert.deepEqual(project.counts, {
      working: 0,
      blocked: 0,
      waiting: 0,
      idle: 0,
      done: 0,
      unknown: 0,
      total: 0
    })
  }
  assert.equal(snapshot.totals.workers, 0)
  assert.equal(snapshot.helpers.length, 0)
})

test('marks counts unknown for affected managers when chats fail, and globally when worker or worktree sources fail', () => {
  const chats = { ...chatsFixture }
  delete chats['xui 项目经理']
  const partialChats = buildSnapshot(
    rawFixture({ chatsByBot: chats, failedChatBots: ['xui 项目经理'], source: 'partial' })
  )
  assert.equal(partialChats.source, 'partial')
  const xui = partialChats.projects.find((p) => p.name === 'xui')
  assert.equal(xui.totalWorkers, null)
  assert.equal(xui.counts, null)
  assert.equal(xui.countsError, 'chats 不可用')
  const rd = partialChats.projects.find((p) => p.name === '研发平台')
  assert.equal(rd.totalWorkers, 2)
  assert.equal(partialChats.totals.workers, null)
  assert.equal(partialChats.totals.working, null)
  assert.ok(partialChats.notes.some((note) => note.includes('xui 项目经理') && note.includes('不可核定')))

  const incompleteWorkers = buildSnapshot(rawFixture({ workersIncomplete: true }))
  assert.equal(incompleteWorkers.source, 'partial')
  assert.ok(incompleteWorkers.projects.every((p) => p.totalWorkers === null && p.counts === null))
  assert.equal(incompleteWorkers.totals.workers, null)

  const incompleteWorktrees = buildSnapshot(rawFixture({ worktreesIncomplete: true }))
  assert.equal(incompleteWorktrees.source, 'partial')
  assert.ok(incompleteWorktrees.projects.every((p) => p.totalWorkers === null && p.counts === null))
  assert.equal(incompleteWorktrees.totals.workers, null)
  assert.equal(incompleteWorktrees.unattributed.length, 10)
})

test('keeps counts numeric when only agent states are unavailable', () => {
  const snapshot = buildSnapshot(rawFixture({ agents: [], agentsFailed: true }))
  assert.equal(snapshot.source, 'partial')
  assert.equal(snapshot.generalManager?.state, 'unknown')
  assert.ok(snapshot.projects.every((p) => p.manager.state === 'unknown'))
  const pixel = snapshot.projects.find((p) => p.name === '像素办公室')
  assert.equal(pixel.totalWorkers, 1)
  assert.equal(pixel.counts.working, 1)
  const rd = snapshot.projects.find((p) => p.name === '研发平台')
  assert.equal(rd.totalWorkers, 2)
  assert.equal(rd.counts.unknown, 1)
  assert.ok(snapshot.notes.some((note) => note.includes('agent list')))
})

test('handles missing general manager, only general manager, empty project list and project list failure', () => {
  const noGmBots = botsFixture.filter((bot) => bot.name !== '总经理')
  const noGmChats = { ...chatsFixture }
  delete noGmChats['总经理']
  const noGm = buildSnapshot(rawFixture({ bots: noGmBots, chatsByBot: noGmChats }))
  assert.equal(noGm.generalManager, null)
  assert.equal(noGm.projects.length, 3)
  assert.ok(noGm.notes.some((note) => note.includes('未发现总经理')))
  assert.equal(noGm.helpers.length, 0)
  assert.ok(noGm.unattributed.some((worker) => worker.sessionId === IDS.gmWorker))

  const onlyGm = buildSnapshot(
    rawFixture({
      bots: [botsFixture[0]],
      chatsByBot: { 总经理: chatsFixture['总经理'] },
      projectList: [],
      dispatches: [],
      worktrees: [],
      agents: agentsFixture.filter((agent) => agent.orcaSessionId === IDS.gm)
    })
  )
  assert.equal(onlyGm.source, 'live')
  assert.equal(onlyGm.generalManager?.name, '总经理')
  assert.equal(onlyGm.projects.length, 0)
  assert.equal(onlyGm.totals.workers, 0)
  assert.ok(onlyGm.notes.some((note) => note.includes('未发现项目经理')))

  const emptyProjects = buildSnapshot(rawFixture({ projectList: [] }))
  assert.equal(emptyProjects.source, 'live')
  assert.equal(emptyProjects.projects.length, 3)
  assert.ok(emptyProjects.projects.every((p) => p.projectId === null))
  assert.ok(emptyProjects.notes.some((note) => note.includes('项目列表为空')))
  assert.equal(emptyProjects.projects.find((p) => p.name === '像素办公室').totalWorkers, 1)

  const failedProjects = buildSnapshot(rawFixture({ projectList: [], projectListFailed: true }))
  assert.equal(failedProjects.source, 'partial')
  assert.ok(failedProjects.projects.every((p) => p.projectId === null))
  assert.equal(failedProjects.projects.find((p) => p.name === '像素办公室').totalWorkers, 1)
  assert.ok(failedProjects.notes.some((note) => note.includes('project list')))
})

test('flags ambiguous project names and duplicate bot names', () => {
  const duplicateProjects = [
    { id: 'dup-1', displayName: 'xui', kind: 'git' },
    { id: 'dup-2', displayName: 'xui', kind: 'git' }
  ]
  const snapshot = buildSnapshot(rawFixture({ projectList: duplicateProjects }))
  const xui = snapshot.projects.find((p) => p.name === 'xui')
  assert.equal(xui.projectId, null)
  assert.ok(snapshot.notes.some((note) => note.includes('项目归属不明')))
  assert.equal(xui.totalWorkers, 1)

  const duplicateBots = [...botsFixture, { ...botsFixture[1], id: 'bot-xui-2' }]
  const dupSnapshot = buildSnapshot(
    rawFixture({ bots: duplicateBots, projectList: projectsFixture })
  )
  assert.ok(dupSnapshot.notes.some((note) => note.includes('重名 bot')))
  assert.ok(dupSnapshot.projects.filter((p) => p.name === 'xui').every((p) => p.counts === null))

  const multiProjectBots = botsFixture.map((bot) =>
    bot.name === 'xui 项目经理'
      ? { ...bot, specialty: '同时负责 xui 与 ai-rd-platform 的交付。' }
      : bot
  )
  const multiSnapshot = buildSnapshot(rawFixture({ bots: multiProjectBots, projectList: projectsFixture }))
  const multiXui = multiSnapshot.projects.find((p) => p.name === 'xui')
  assert.equal(multiXui.projectId, null)
  assert.equal(multiXui.projectName, null)
  assert.ok(multiSnapshot.notes.some((note) => note.includes('xui 项目经理') && note.includes('项目归属不明')))
})

test('treats in-flight dispatches without host information as unattributed instead of local', () => {
  const snapshot = buildSnapshot(
    rawFixture({
      dispatches: [activeDispatch('ctx-no-host', IDS.pixelWorker, { host: null })]
    })
  )
  assert.equal(snapshot.source, 'partial')
  assert.ok(snapshot.projects.every((project) => project.totalWorkers === null && project.counts === null))
  assert.equal(snapshot.totals.workers, null)
  assert.equal(snapshot.projects.find((p) => p.name === '像素办公室').workers.length, 0)
  assert.equal(snapshot.unattributed.length, 1)
  assert.equal(snapshot.unattributed[0].sessionId, IDS.pixelWorker)
  assert.equal(snapshot.unattributed[0].reason, 'missing host')
  assert.ok(snapshot.notes.some((note) => note.includes('缺少宿主信息')))
})

test('caps stored workers at 12 while keeping the full count and overflow', () => {
  const workers = []
  const agents = [...agentsFixture]
  const dispatches = []
  const worktreeAgents = []
  for (let index = 0; index < 13; index += 1) {
    const sessionId = `c0000000-0000-4000-8000-${String(index).padStart(12, '0')}`
    worktreeAgents.push(wtAgent(sessionId, IDS.pixelHome, { taskTitle: `开发 worker ${index}` }))
    dispatches.push(activeDispatch(`ctx-many-${index}`, sessionId))
    agents.push({ orcaSessionId: sessionId, hostId: 'local', agent: 'claude', state: 'working', title: `开发 worker ${index}` })
  }
  const snapshot = buildSnapshot(
    rawFixture({
      dispatches,
      agents,
      worktrees: [worktree('wt-many', 'orca-bot-office', undefined, worktreeAgents)]
    })
  )
  const pixel = snapshot.projects.find((p) => p.name === '像素办公室')
  assert.equal(pixel.totalWorkers, 13)
  assert.equal(pixel.counts.total, 13)
  assert.equal(pixel.workers.length, 12)
  assert.equal(pixel.overflow, 1)
  assert.equal(snapshot.totals.workers, 13)
})

test('sample snapshot always contains the GM, populated project offices and schema fields', () => {
  const sample = buildSampleSnapshot(123_456)
  assert.equal(sample.source, 'sample')
  assert.equal(sample.schemaVersion, 2)
  assert.equal(sample.mode, 'sample')
  assert.equal(sample.error, null)
  assert.equal(sample.generalManager.name, '总经理')
  assert.ok(sample.projects.length >= 3)
  assert.ok(sample.projects.every((p) => p.manager.name.endsWith('项目经理')))
  assert.ok(sample.projects.every((p) => p.workers.length >= 4))
  assert.deepEqual(sample.unattributed, [])
  for (const project of sample.projects) {
    assert.equal(project.counts.unknown, 0)
    assert.equal(project.countsError, null)
  }
  const states = new Set(sample.projects.flatMap((p) => p.workers.map((w) => w.state)))
  for (const state of ['working', 'waiting', 'idle', 'done']) assert.ok(states.has(state), `missing ${state}`)
})

test('error snapshot represents a failed read without sample fallback', () => {
  const snapshot = buildErrorSnapshot({ now: 500, message: 'orca CLI unavailable' })
  assert.equal(snapshot.source, 'error')
  assert.equal(snapshot.generatedAt, 500)
  assert.equal(snapshot.generalManager, null)
  assert.deepEqual(snapshot.projects, [])
  assert.deepEqual(snapshot.helpers, [])
  assert.deepEqual(snapshot.unattributed, [])
  assert.equal(snapshot.totals.workers, null)
  assert.equal(snapshot.totals.working, null)
  assert.ok(snapshot.notes.some((note) => note.includes('orca CLI unavailable')))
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

test('collectSnapshot returns an error snapshot when bot list fails or is malformed', async () => {
  let logArgs = null
  for (const mode of ['throw', 'malformed']) {
    const snapshot = await collectSnapshot({
      mode: 'auto',
      now: () => 500,
      run: async (args) => {
        const key = args.join(' ')
        if (key === 'bot list --json') {
          if (mode === 'throw') throw new Error('orca CLI unavailable')
          return { unexpected: true }
        }
        if (key === 'project list --json') return { projects: [] }
        if (key === 'agent list --json') return { agents: [], hostScope: { hostIds: ['local'], omittedHostIds: [] } }
        if (key === 'worktree ps --json') return { worktrees: [], hostScope: { hostIds: ['local'], omittedHostIds: [] } }
        if (key.startsWith('orchestration worker-list')) {
          return { workers: [], page: { hasMore: false, nextCursor: null } }
        }
        if (args[0] === 'bot' && args[1] === 'chats') return { chats: [] }
        throw new Error(`unexpected orca args: ${key}`)
      }
    })
    logArgs = snapshot
    assert.equal(snapshot.source, 'error')
    assert.equal(snapshot.generalManager, null)
    assert.deepEqual(snapshot.projects, [])
    assert.equal(snapshot.totals.workers, null)
    assert.ok(snapshot.notes.some((note) => note.includes('读取失败')))
    assert.ok(!snapshot.projects.some((project) => project.sample))
  }
  assert.ok(logArgs)
})

test('collectSnapshot treats empty bot list as successful empty data', async () => {
  const run = async (args) => {
    const key = args.join(' ')
    if (key === 'bot list --json') return { bots: [], unreachable: [], clients: [] }
    if (key === 'project list --json') return { projects: [] }
    if (key === 'agent list --json') return { agents: [], truncated: false, hostScope: { hostIds: ['local'], omittedHostIds: [] } }
    if (key === 'worktree ps --json') return { worktrees: [], truncated: false, hostScope: { hostIds: ['local'], omittedHostIds: [] } }
    if (key.startsWith('orchestration worker-list')) {
      return { workers: [], page: { hasMore: false, nextCursor: null } }
    }
    throw new Error(`unexpected orca args: ${key}`)
  }
  const snapshot = await collectSnapshot({ mode: 'auto', now: () => 1000, run })
  assert.equal(snapshot.source, 'live')
  assert.equal(snapshot.generalManager, null)
  assert.deepEqual(snapshot.projects, [])
  assert.equal(snapshot.totals.workers, 0)
  assert.ok(snapshot.notes.includes('bot 列表为空'))
})

test('collectSnapshot assembles live data with project list, worktree ps and paginated worker list', async () => {
  const calls = []
  const run = async (args) => {
    calls.push(args.join(' '))
    const key = args.join(' ')
    if (key === 'bot list --json') return { bots: botsFixture }
    if (key === 'project list --json') return { projects: projectsFixture }
    if (key === 'agent list --json') return { agents: agentsFixture, truncated: false, hostScope: { hostIds: ['local'], omittedHostIds: [] } }
    if (key === 'worktree ps --json') return { worktrees: worktreesFixture(), truncated: false, hostScope: { hostIds: ['local'], omittedHostIds: [] } }
    if (key === 'orchestration worker-list --full --json') {
      const all = dispatchesFixture()
      return {
        workers: all.slice(0, 6),
        page: { limit: 6, total: all.length, hasMore: true, nextCursor: 'cursor-2' },
        counts: { active: 11, reclaimable: 0, released: 2 },
        scope: { source: 'all' }
      }
    }
    if (key === 'orchestration worker-list --full --json --cursor cursor-2') {
      const all = dispatchesFixture()
      return {
        workers: all.slice(6),
        page: { limit: 6, total: all.length, hasMore: false, nextCursor: null },
        counts: { active: 11, reclaimable: 0, released: 2 },
        scope: { source: 'all' }
      }
    }
    if (args[0] === 'bot' && args[1] === 'chats') {
      const name = args[args.indexOf('--bot') + 1]
      return chatsFixture[name] || { bot: name, chats: [] }
    }
    throw new Error(`unexpected orca args: ${key}`)
  }

  const snapshot = await collectSnapshot({ mode: 'auto', now: () => 3000, run })
  assert.equal(snapshot.source, 'live')
  assert.equal(snapshot.mode, 'live')
  assert.equal(snapshot.projects.length, 3)
  const pixel = snapshot.projects.find((p) => p.name === '像素办公室')
  assert.equal(pixel.totalWorkers, 1)
  assert.equal(pixel.workers[0].sessionId, IDS.pixelWorker)
  const rd = snapshot.projects.find((p) => p.name === '研发平台')
  assert.equal(rd.totalWorkers, 2)
  assert.equal(rd.counts.unknown, 1)
  assert.equal(snapshot.helpers.length, 1)
  assert.equal(snapshot.unattributed.length, 5)
  assert.ok(calls.includes('project list --json'))
  assert.ok(calls.includes('worktree ps --json'))
  assert.ok(calls.includes('orchestration worker-list --full --json'))
  assert.ok(calls.includes('orchestration worker-list --full --json --cursor cursor-2'))
  for (const bot of botsFixture) assert.ok(calls.includes(`bot chats --bot ${bot.name} --all --json`))
})

test('collectSnapshot marks partial metadata and unknown counts when sources fail differently', async () => {
  const baseRun = (overrides = {}) => async (args) => {
    const key = args.join(' ')
    if (overrides[key]) return overrides[key](args)
    if (key === 'bot list --json') return { bots: botsFixture }
    if (key === 'project list --json') return { projects: projectsFixture }
    if (key === 'agent list --json') return { agents: agentsFixture, truncated: false, hostScope: { hostIds: ['local'], omittedHostIds: [] } }
    if (key === 'worktree ps --json') return { worktrees: worktreesFixture(), truncated: false, hostScope: { hostIds: ['local'], omittedHostIds: [] } }
    if (key === 'orchestration worker-list --full --json') {
      const all = dispatchesFixture()
      return { workers: all, page: { hasMore: false, nextCursor: null } }
    }
    if (args[0] === 'bot' && args[1] === 'chats') {
      const name = args[args.indexOf('--bot') + 1]
      return chatsFixture[name] || { bot: name, chats: [] }
    }
    throw new Error(`unexpected orca args: ${key}`)
  }

  const agentsFail = await collectSnapshot({
    mode: 'auto',
    now: () => 3000,
    run: baseRun({ 'agent list --json': () => { throw new Error('agent list failed') } })
  })
  assert.equal(agentsFail.source, 'partial')
  assert.ok(agentsFail.notes.some((note) => note.includes('agent list 获取失败')))
  assert.equal(agentsFail.projects.find((p) => p.name === '像素办公室').totalWorkers, 1)
  assert.equal(agentsFail.projects.find((p) => p.name === 'xui').manager.state, 'unknown')

  const chatsFail = await collectSnapshot({
    mode: 'auto',
    now: () => 3000,
    run: baseRun({
      'bot chats --bot xui 项目经理 --all --json': () => {
        throw new Error('chats denied')
      }
    })
  })
  assert.equal(chatsFail.source, 'partial')
  assert.equal(chatsFail.projects.find((p) => p.name === 'xui').totalWorkers, null)
  assert.equal(chatsFail.projects.find((p) => p.name === '像素办公室').totalWorkers, 1)
  assert.equal(chatsFail.totals.workers, null)
  assert.ok(chatsFail.notes.some((note) => note.includes('xui 项目经理 的 chats 获取失败')))

  const pageFail = await collectSnapshot({
    mode: 'auto',
    now: () => 3000,
    run: baseRun({
      'orchestration worker-list --full --json': () => ({
        workers: dispatchesFixture().slice(0, 2),
        page: { hasMore: true, nextCursor: 'cursor-2' }
      }),
      'orchestration worker-list --full --json --cursor cursor-2': () => {
        throw new Error('network timeout')
      }
    })
  })
  assert.equal(pageFail.source, 'partial')
  assert.ok(pageFail.projects.every((p) => p.totalWorkers === null && p.counts === null))
  assert.equal(pageFail.totals.workers, null)
  assert.ok(pageFail.notes.some((note) => note.includes('worker-list 第 2 页获取失败')))
})

test('collectSnapshot uses worker-show when a dispatch lacks a session identity', async () => {
  const sessionId = 'a3131313-1313-4313-8313-131313131313'
  const calls = []
  const dispatch = {
    dispatchId: 'ctx-show',
    workerState: 'ready',
    dispatchStatus: 'dispatched',
    terminalState: 'active',
    projection: {
      parent: null,
      host: { kind: 'local', id: 'local' },
      stage: { worker: 'ready', dispatch: 'dispatched', activity: 'working' },
      outcome: 'in_progress',
      liveness: { verdict: 'live' }
    }
  }
  const run = async (args) => {
    calls.push(args.join(' '))
    const key = args.join(' ')
    if (key === 'bot list --json') return { bots: botsFixture }
    if (key === 'project list --json') return { projects: projectsFixture }
    if (key === 'agent list --json') return { agents: agentsFixture, truncated: false, hostScope: { hostIds: ['local'], omittedHostIds: [] } }
    if (key === 'worktree ps --json') {
      return {
        worktrees: [worktree('wt-show', 'orca-bot-office', undefined, [wtAgent(sessionId, IDS.pixelHome, { taskTitle: '补详情 worker' })])],
        truncated: false,
        hostScope: { hostIds: ['local'], omittedHostIds: [] }
      }
    }
    if (key === 'orchestration worker-list --full --json') {
      return { workers: [dispatch], page: { hasMore: false, nextCursor: null } }
    }
    if (key === `orchestration worker-show --dispatch ctx-show --full --json`) {
      return {
        dispatch: {
          id: 'ctx-show',
          assigneePaneKey: `structured-agent-session-${sessionId}:pane`,
          processIncarnation: `structured:${sessionId}`,
          creatorDispatchId: null,
          depth: 1
        },
        worker: { effects: [{ kind: 'terminal', role: 'agent', sessionId }] }
      }
    }
    if (args[0] === 'bot' && args[1] === 'chats') {
      const name = args[args.indexOf('--bot') + 1]
      return chatsFixture[name] || { bot: name, chats: [] }
    }
    throw new Error(`unexpected orca args: ${key}`)
  }
  const snapshot = await collectSnapshot({ mode: 'auto', now: () => 3000, run })
  assert.equal(snapshot.source, 'live')
  const pixel = snapshot.projects.find((p) => p.name === '像素办公室')
  assert.equal(pixel.totalWorkers, 1)
  assert.equal(pixel.workers[0].sessionId, sessionId)
  assert.ok(calls.includes('orchestration worker-show --dispatch ctx-show --full --json'))
})

test('collectSnapshot marks counts unknown when worker-show fails or is truncated', async () => {
  const makeRun = (dispatches, showHandler) => async (args) => {
    const key = args.join(' ')
    if (key === 'bot list --json') return { bots: botsFixture, unreachable: [] }
    if (key === 'project list --json') return { projects: projectsFixture }
    if (key === 'agent list --json') return { agents: agentsFixture, truncated: false, hostScope: { hostIds: ['local'], omittedHostIds: [] } }
    if (key === 'worktree ps --json') return { worktrees: [], truncated: false, totalCount: 0, hostScope: { hostIds: ['local'], omittedHostIds: [] } }
    if (key === 'orchestration worker-list --full --json') {
      return { workers: dispatches, scope: { source: 'all' }, page: { total: dispatches.length, hasMore: false, nextCursor: null } }
    }
    if (key.startsWith('orchestration worker-show --dispatch ')) {
      return showHandler(args[args.indexOf('--dispatch') + 1])
    }
    if (args[0] === 'bot' && args[1] === 'chats') {
      const name = args[args.indexOf('--bot') + 1]
      return chatsFixture[name] || { bot: name, chats: [] }
    }
    throw new Error(`unexpected orca args: ${key}`)
  }
  const missingSessionDispatch = (id) => ({
    dispatchId: id,
    taskId: `task-${id}`,
    workerState: 'ready',
    dispatchStatus: 'dispatched',
    terminalState: 'active',
    projection: {
      parent: null,
      host: { kind: 'local', id: 'local' },
      stage: { worker: 'ready', dispatch: 'dispatched', activity: 'working' },
      outcome: 'in_progress',
      liveness: { verdict: 'live' }
    }
  })

  const failed = await collectSnapshot({
    mode: 'auto',
    now: () => 3000,
    run: makeRun([missingSessionDispatch('ctx-denied')], () => {
      throw new Error('show denied')
    })
  })
  assert.equal(failed.source, 'partial')
  assert.ok(failed.projects.every((project) => project.totalWorkers === null && project.counts === null))
  assert.ok(failed.projects.every((project) => project.countsError?.includes('worker-show')))
  assert.equal(failed.totals.workers, null)
  assert.equal(failed.totals.working, null)
  assert.ok(failed.notes.some((note) => note.includes('详情获取失败')))
  assert.equal(failed.unattributed.length, 1)
  assert.equal(failed.unattributed[0].reason, 'missing session id')

  const showCalls = []
  const manyDispatches = Array.from({ length: 21 }, (_, index) => missingSessionDispatch(`ctx-many-${index}`))
  const truncated = await collectSnapshot({
    mode: 'auto',
    now: () => 3000,
    run: makeRun(manyDispatches, (dispatchId) => {
      showCalls.push(dispatchId)
      return { dispatch: { id: dispatchId, depth: 1, creatorDispatchId: null } }
    })
  })
  assert.equal(showCalls.length, 20)
  assert.equal(truncated.source, 'partial')
  assert.ok(truncated.projects.every((project) => project.totalWorkers === null && project.counts === null))
  assert.ok(truncated.projects.every((project) => project.countsError?.includes('worker-show')))
  assert.equal(truncated.totals.workers, null)
  assert.ok(truncated.notes.some((note) => note.includes('超过 20 个缺少会话标识')))
})


test('treats malformed worker-show responses as show failures with unknown counts', async () => {
  const dispatch = {
    dispatchId: 'ctx-malformed-show',
    taskId: 'task-malformed-show',
    workerState: 'ready',
    dispatchStatus: 'dispatched',
    terminalState: 'active',
    projection: {
      parent: null,
      host: { kind: 'local', id: 'local' },
      stage: { worker: 'ready', dispatch: 'dispatched', activity: 'working' },
      outcome: 'in_progress',
      liveness: { verdict: 'live' }
    }
  }
  const malformedResponses = [
    { unexpected: true },
    [],
    null,
    { dispatch: null, worker: null },
    { dispatch: { id: 'ctx-malformed-show' }, worker: {} }
  ]
  for (const malformed of malformedResponses) {
    const run = async (args) => {
      const key = args.join(' ')
      if (key === 'bot list --json') return { bots: botsFixture, unreachable: [] }
      if (key === 'project list --json') return { projects: projectsFixture }
      if (key === 'agent list --json') return { agents: agentsFixture, truncated: false, hostScope: { hostIds: ['local'], omittedHostIds: [] } }
      if (key === 'worktree ps --json') return { worktrees: [], truncated: false, totalCount: 0, hostScope: { hostIds: ['local'], omittedHostIds: [] } }
      if (key === 'orchestration worker-list --full --json') {
        return { workers: [dispatch], scope: { source: 'all' }, page: { total: 1, hasMore: false, nextCursor: null } }
      }
      if (key.startsWith('orchestration worker-show ')) return malformed
      if (args[0] === 'bot' && args[1] === 'chats') {
        const name = args[args.indexOf('--bot') + 1]
        return chatsFixture[name] || { bot: name, chats: [] }
      }
      throw new Error(`unexpected orca args: ${key}`)
    }
    const snapshot = await collectSnapshot({ mode: 'auto', now: () => 3000, run })
    assert.equal(snapshot.source, 'partial')
    assert.equal(snapshot.totals.workers, null)
    assert.ok(snapshot.projects.every((project) => project.totalWorkers === null && project.counts === null))
    assert.ok(snapshot.projects.every((project) => project.countsError?.includes('worker-show')))
    assert.ok(snapshot.notes.some((note) => note.includes('详情返回结构无效')))
  }

  const invalidShowDispatch = {
    ...dispatch,
    resource: { endpointIncarnation: null, worktreeId: 'wt-none' }
  }
  const direct = buildSnapshot(
    rawFixture({
      dispatches: [invalidShowDispatch],
      workerShows: { 'ctx-malformed-show': { unexpected: true } }
    })
  )
  assert.equal(direct.source, 'partial')
  assert.equal(direct.totals.workers, null)
  assert.ok(direct.projects.every((project) => project.totalWorkers === null && project.counts === null))
  assert.ok(direct.notes.some((note) => note.includes('详情获取失败')))
})

test('office.snapshot handler catches exceptions and returns an error snapshot instead of sample data', async () => {
  const logs = []
  const handler = createOfficeSnapshotHandler({
    collect: async () => {
      throw new Error('collector exploded')
    },
    now: () => 777,
    log: (message) => logs.push(message)
  })
  const snapshot = await handler({ mode: 'auto' })
  assert.equal(snapshot.source, 'error')
  assert.equal(snapshot.generatedAt, 777)
  assert.equal(snapshot.mode, 'live')
  assert.equal(snapshot.generalManager, null)
  assert.deepEqual(snapshot.projects, [])
  assert.equal(snapshot.totals.workers, null)
  assert.ok(snapshot.notes.some((note) => note.includes('collector exploded')))
  assert.equal(logs.length, 1)
  assert.match(logs[0], /collector exploded/)

  const seen = []
  const sampleHandler = createOfficeSnapshotHandler({
    collect: async (options) => {
      seen.push(options.mode)
      return buildSampleSnapshot(1)
    }
  })
  const sample = await sampleHandler({ mode: 'sample' })
  assert.equal(sample.source, 'sample')
  assert.deepEqual(seen, ['sample'])
})

test('office.snapshot handler coalesces concurrent live requests into one collect', async () => {
  let calls = 0
  let release = null
  const gate = new Promise((resolve) => {
    release = resolve
  })
  const handler = createOfficeSnapshotHandler({
    collect: async ({ mode }) => {
      calls += 1
      await gate
      return { source: mode === 'sample' ? 'sample' : 'live', projects: [] }
    },
    now: () => 1
  })
  const first = handler({ mode: 'auto' })
  const second = handler({ mode: 'auto' })
  const third = handler({ mode: 'auto' })
  assert.equal(calls, 1, 'concurrent requests must share one collect')
  release()
  const [a, b, c] = await Promise.all([first, second, third])
  assert.equal(a, b)
  assert.equal(b, c)
  assert.equal(a.source, 'live')
  assert.equal(calls, 1)
  const next = await handler({ mode: 'auto' })
  assert.equal(next.source, 'live')
  assert.equal(calls, 2)
})

test('collectSnapshot enforces an overall budget on delayed CLI calls', async () => {
  const started = Date.now()
  let activeChats = 0
  let maxActiveChats = 0
  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  const run = async (args) => {
    const key = args.join(' ')
    if (key === 'bot list --json') return { bots: botsFixture, unreachable: [] }
    if (key === 'project list --json') return { projects: projectsFixture }
    if (key === 'agent list --json') return { agents: agentsFixture, truncated: false, hostScope: { hostIds: ['local'], omittedHostIds: [] } }
    if (key === 'worktree ps --json') {
      return { worktrees: worktreesFixture(), truncated: false, totalCount: worktreesFixture().length, hostScope: { hostIds: ['local'], omittedHostIds: [] } }
    }
    if (key === 'orchestration worker-list --full --json') {
      return {
        workers: dispatchesFixture(),
        scope: { source: 'all' },
        page: { total: dispatchesFixture().length, hasMore: false, nextCursor: null }
      }
    }
    if (args[0] === 'bot' && args[1] === 'chats') {
      activeChats += 1
      maxActiveChats = Math.max(maxActiveChats, activeChats)
      await delay(500)
      activeChats -= 1
      const name = args[args.indexOf('--bot') + 1]
      return chatsFixture[name] || { bot: name, chats: [] }
    }
    throw new Error(`unexpected orca args: ${key}`)
  }
  const snapshot = await collectSnapshot({ mode: 'auto', now: () => 3000, budgetMs: 70, run })
  const elapsed = Date.now() - started
  assert.ok(elapsed < 400, `collection should stop near its budget, took ${elapsed}ms`)
  assert.ok(maxActiveChats <= 4, `chat concurrency should stay bounded, got ${maxActiveChats}`)
  assert.equal(snapshot.source, 'partial')
  assert.ok(snapshot.projects.every((project) => project.totalWorkers === null && project.counts === null))
  assert.equal(snapshot.totals.workers, null)
  assert.ok(snapshot.notes.some((note) => note.includes('超时') || note.includes('预算')))
})

test('collectSnapshot budget also bounds delayed worker-show lookups', async () => {
  const started = Date.now()
  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  const dispatch = {
    dispatchId: 'ctx-slow-show',
    taskId: 'task-slow-show',
    workerState: 'ready',
    dispatchStatus: 'dispatched',
    terminalState: 'active',
    projection: {
      parent: null,
      host: { kind: 'local', id: 'local' },
      stage: { worker: 'ready', dispatch: 'dispatched', activity: 'working' },
      outcome: 'in_progress',
      liveness: { verdict: 'live' }
    }
  }
  const run = async (args) => {
    const key = args.join(' ')
    if (key === 'bot list --json') return { bots: botsFixture, unreachable: [] }
    if (key === 'project list --json') return { projects: projectsFixture }
    if (key === 'agent list --json') return { agents: agentsFixture, truncated: false, hostScope: { hostIds: ['local'], omittedHostIds: [] } }
    if (key === 'worktree ps --json') return { worktrees: [], truncated: false, totalCount: 0, hostScope: { hostIds: ['local'], omittedHostIds: [] } }
    if (key === 'orchestration worker-list --full --json') {
      return { workers: [dispatch], scope: { source: 'all' }, page: { total: 1, hasMore: false, nextCursor: null } }
    }
    if (key.startsWith('orchestration worker-show ')) {
      await delay(500)
      return {}
    }
    if (args[0] === 'bot' && args[1] === 'chats') {
      const name = args[args.indexOf('--bot') + 1]
      return chatsFixture[name] || { bot: name, chats: [] }
    }
    throw new Error(`unexpected orca args: ${key}`)
  }
  const snapshot = await collectSnapshot({ mode: 'auto', now: () => 3000, budgetMs: 70, run })
  const elapsed = Date.now() - started
  assert.ok(elapsed < 400, `worker-show budget should bound collection, took ${elapsed}ms`)
  assert.equal(snapshot.source, 'partial')
  assert.ok(snapshot.projects.every((project) => project.totalWorkers === null && project.counts === null))
  assert.ok(snapshot.projects.every((project) => project.countsError?.includes('worker-show')))
  assert.ok(snapshot.notes.some((note) => note.includes('详情获取失败') || note.includes('预算')))
})

test('activate registers the office.snapshot panel handler', () => {
  let registeredId = null
  let registeredHandler = null
  activate({
    panels: {
      handle(id, handler) {
        registeredId = id
        registeredHandler = handler
      }
    },
    log() {}
  })
  assert.equal(registeredId, 'office.snapshot')
  assert.equal(typeof registeredHandler, 'function')
})

test('handles more than ten project managers without dropping chats', async () => {
  const bots = []
  const projects = []
  const chatsByBot = {}
  const managerNames = []
  for (let index = 0; index < 11; index += 1) {
    const name = `p${index} 项目经理`
    managerNames.push(name)
    const chatId = `d0000000-0000-4000-8000-${String(index).padStart(12, '0')}`
    bots.push({
      id: `bot-p${index}`,
      name,
      agent: 'claude',
      paused: false,
      specialty: `负责 project-${index} 的项目交付。`
    })
    projects.push({
      id: `github:xun/project-${index}`,
      displayName: `project-${index}`,
      kind: 'git',
      providerIdentity: { provider: 'github', owner: 'xun', repo: `project-${index}` }
    })
    chatsByBot[name] = { bot: name, chats: [{ id: chatId, title: 'Home', closed: false, lastActivityAt: 100 }] }
  }
  const chatCalls = []
  const run = async (args) => {
    const key = args.join(' ')
    if (key === 'bot list --json') return { bots }
    if (key === 'project list --json') return { projects }
    if (key === 'agent list --json') return { agents: [], truncated: false, hostScope: { hostIds: ['local'], omittedHostIds: [] } }
    if (key === 'worktree ps --json') return { worktrees: [], truncated: false, hostScope: { hostIds: ['local'], omittedHostIds: [] } }
    if (key.startsWith('orchestration worker-list')) return { workers: [], page: { hasMore: false, nextCursor: null } }
    if (args[0] === 'bot' && args[1] === 'chats') {
      const name = args[args.indexOf('--bot') + 1]
      chatCalls.push(name)
      return chatsByBot[name]
    }
    throw new Error(`unexpected orca args: ${key}`)
  }
  const snapshot = await collectSnapshot({ mode: 'auto', now: () => 5000, run })
  assert.equal(snapshot.source, 'live')
  assert.equal(snapshot.projects.length, 11)
  assert.equal(chatCalls.length, 11)
  for (const name of managerNames) assert.ok(chatCalls.includes(name))
  assert.ok(snapshot.projects.every((project) => project.projectId && project.totalWorkers === 0))
})

test('enforces the 50 bot chat limit boundary and marks overflow managers unknown', async () => {
  const makeRun = (botCount) => {
    const chatCalls = []
    const bots = Array.from({ length: botCount }, (_, index) => ({
      id: `bot-${index}`,
      name: `p${index} 项目经理`,
      agent: 'claude',
      paused: false,
      specialty: `负责 project-${index} 的交付。`
    }))
    const run = async (args) => {
      const key = args.join(' ')
      if (key === 'bot list --json') return { bots, unreachable: [] }
      if (key === 'project list --json') return { projects: [] }
      if (key === 'agent list --json') return { agents: [], truncated: false, hostScope: { hostIds: ['local'], omittedHostIds: [] } }
      if (key === 'worktree ps --json') return { worktrees: [], truncated: false, totalCount: 0, hostScope: { hostIds: ['local'], omittedHostIds: [] } }
      if (key === 'orchestration worker-list --full --json') {
        return { workers: [], scope: { source: 'all' }, page: { total: 0, hasMore: false, nextCursor: null } }
      }
      if (args[0] === 'bot' && args[1] === 'chats') {
        const name = args[args.indexOf('--bot') + 1]
        chatCalls.push(name)
        const match = /^p(\d+)/.exec(name)
        const index = match ? Number(match[1]) : 0
        return {
          bot: name,
          chats: [
            {
              id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
              title: 'Home',
              closed: false,
              lastActivityAt: 100
            }
          ]
        }
      }
      throw new Error(`unexpected orca args: ${key}`)
    }
    return { run, chatCalls }
  }

  const atLimit = makeRun(50)
  const live = await collectSnapshot({ mode: 'auto', now: () => 1000, run: atLimit.run })
  assert.equal(live.source, 'live')
  assert.equal(live.projects.length, 50)
  assert.equal(atLimit.chatCalls.length, 50)
  assert.ok(live.projects.every((project) => project.totalWorkers === 0))
  assert.ok(!live.notes.some((note) => note.includes('超过 50')))

  const over = makeRun(51)
  const truncated = await collectSnapshot({ mode: 'auto', now: () => 1000, run: over.run })
  assert.equal(truncated.source, 'partial')
  assert.equal(truncated.projects.length, 51)
  assert.equal(over.chatCalls.length, 50)
  assert.ok(truncated.notes.some((note) => note.includes('超过 50')))
  const last = truncated.projects[50]
  assert.equal(last.totalWorkers, null)
  assert.equal(last.counts, null)
  assert.equal(last.countsError, 'chats 不可用')
  assert.equal(truncated.totals.workers, null)
})

test('stops worker-list pagination at the 20 page limit and marks counts unknown', async () => {
  let workerListCalls = 0
  const run = async (args) => {
    const key = args.join(' ')
    if (key === 'bot list --json') return { bots: botsFixture, unreachable: [] }
    if (key === 'project list --json') return { projects: projectsFixture }
    if (key === 'agent list --json') return { agents: agentsFixture, truncated: false, hostScope: { hostIds: ['local'], omittedHostIds: [] } }
    if (key === 'worktree ps --json') return { worktrees: worktreesFixture(), truncated: false, totalCount: worktreesFixture().length, hostScope: { hostIds: ['local'], omittedHostIds: [] } }
    if (key.startsWith('orchestration worker-list --full --json')) {
      workerListCalls += 1
      return {
        workers: [],
        scope: { source: 'all' },
        page: { total: 0, hasMore: true, nextCursor: `cursor-${workerListCalls}` }
      }
    }
    if (args[0] === 'bot' && args[1] === 'chats') {
      const name = args[args.indexOf('--bot') + 1]
      return chatsFixture[name] || { bot: name, chats: [] }
    }
    throw new Error(`unexpected orca args: ${key}`)
  }
  const snapshot = await collectSnapshot({ mode: 'auto', now: () => 1000, run })
  assert.equal(workerListCalls, 20)
  assert.equal(snapshot.source, 'partial')
  assert.ok(snapshot.projects.every((project) => project.totalWorkers === null && project.counts === null))
  assert.equal(snapshot.totals.workers, null)
  assert.ok(snapshot.notes.some((note) => note.includes('超过 20 页上限')))
})

test('keeps separate rooms for multiple managers mapped to the same project', () => {
  const chatA = 'e1111111-1111-4111-8111-111111111111'
  const chatB = 'e2222222-2222-4222-8222-222222222222'
  const sessionA = 'e1111111-1111-4111-8111-111111111112'
  const sessionB = 'e2222222-2222-4222-8222-222222222223'
  const bots = [
    { id: 'bot-xui-a', name: 'xui 项目经理', agent: 'claude', specialty: '负责 xui 交付。' },
    { id: 'bot-xui-b', name: 'xui 二期 项目经理', agent: 'claude', specialty: '负责 xui 二期交付。' }
  ]
  const snapshot = buildSnapshot({
    now: 1000,
    bots,
    projectList: projectsFixture,
    agents: [],
    chatsByBot: {
      'xui 项目经理': { chats: [{ id: chatA, title: 'Home', closed: false, lastActivityAt: 200 }] },
      'xui 二期 项目经理': { chats: [{ id: chatB, title: 'Home', closed: false, lastActivityAt: 300 }] }
    },
    worktrees: [
      worktree('wt-a', 'xui', 'xui 项目经理', [wtAgent(sessionA, chatA, { taskTitle: '开发 A' })]),
      worktree('wt-b', 'xui', 'xui 二期 项目经理', [wtAgent(sessionB, chatB, { taskTitle: '开发 B' })])
    ],
    dispatches: [
      activeDispatch('ctx-a', sessionA),
      activeDispatch('ctx-b', sessionB)
    ],
    hostIds: ['local']
  })
  assert.equal(snapshot.source, 'live')
  assert.equal(snapshot.projects.length, 2)
  const roomA = snapshot.projects.find((p) => p.id === 'bot:bot-xui-a')
  const roomB = snapshot.projects.find((p) => p.id === 'bot:bot-xui-b')
  assert.ok(roomA && roomB)
  assert.equal(roomA.projectId, 'github:xunserver/xui')
  assert.equal(roomB.projectId, 'github:xunserver/xui')
  assert.equal(roomA.totalWorkers, 1)
  assert.equal(roomB.totalWorkers, 1)
  assert.equal(roomA.workers[0].sessionId, sessionA)
  assert.equal(roomB.workers[0].sessionId, sessionB)
  assert.equal(snapshot.totals.workers, 2)
})

test('collectSnapshot follows a bot server selector across all environment-scoped CLI calls', async () => {
  assert.equal(extractBotServerSelector([{ server: { name: 'fallback', on: 'remote-host-a' } }]), 'remote-host-a')
  assert.equal(extractBotServerSelector([{ server: { name: 'remote-host-b' } }]), 'remote-host-b')
  assert.equal(extractBotServerSelector([{ name: 'local-bot' }]), null)

  const probeBots = [
    ...botsFixture.map((bot) => ({
      ...bot,
      server: { name: 'remote-host-a', on: 'remote-host-a' }
    })),
    {
      id: 'bot-local-probe',
      name: '本地探测 项目经理',
      agent: 'claude',
      paused: false,
      specialty: '仅初始本机探测返回',
      server: { name: 'remote-host-a', on: 'remote-host-a' }
    }
  ]
  const remoteShowSession = 'c1234567-1234-4123-8123-123456789abc'
  const remoteShowDispatch = {
    dispatchId: 'ctx-remote-show',
    taskId: 'task-remote-show',
    workerState: 'ready',
    dispatchStatus: 'dispatched',
    terminalState: 'active',
    projection: {
      parent: null,
      host: { kind: 'local', id: 'local' },
      stage: { worker: 'ready', dispatch: 'dispatched', activity: 'working' },
      outcome: 'in_progress',
      liveness: { verdict: 'live' }
    }
  }
  const remoteWorktrees = [
    ...worktreesFixture(),
    worktree('wt-remote-show', 'orca-bot-office', undefined, [
      wtAgent(remoteShowSession, IDS.pixelHome, { taskTitle: '远端补详情 worker' })
    ])
  ]
  const remoteDispatches = [...dispatchesFixture(), remoteShowDispatch]
  const calls = []
  const run = async (args) => {
    calls.push(args)
    let effectiveArgs = args
    const scoped = args[0] === '--environment'
    if (scoped) {
      effectiveArgs = args.slice(2)
    } else if (args.join(' ') !== 'bot list --json') {
      throw new Error(`unexpected unscoped CLI call: ${args.join(' ')}`)
    }
    const key = effectiveArgs.join(' ')
    if (key === 'bot list --json') {
      return scoped ? { bots: botsFixture, unreachable: [] } : { bots: probeBots, unreachable: [] }
    }
    if (key === 'project list --json') return { projects: projectsFixture }
    if (key === 'agent list --json') {
      return {
        agents: agentsFixture,
        truncated: false,
        hostScope: { hostIds: ['runtime:linux-remote'], omittedHostIds: [] }
      }
    }
    if (key === 'worktree ps --json') {
      return {
        worktrees: remoteWorktrees,
        truncated: false,
        totalCount: remoteWorktrees.length,
        hostScope: { hostIds: ['runtime:linux-remote'], omittedHostIds: [] }
      }
    }
    if (key === 'orchestration worker-list --full --json') {
      return {
        workers: remoteDispatches,
        scope: { source: 'all' },
        page: { total: remoteDispatches.length, hasMore: false, nextCursor: null }
      }
    }
    if (key === 'orchestration worker-show --dispatch ctx-remote-show --full --json') {
      return {
        dispatch: {
          id: 'ctx-remote-show',
          assigneePaneKey: `structured-agent-session-${remoteShowSession}:pane`,
          processIncarnation: `structured:${remoteShowSession}`,
          creatorDispatchId: null,
          depth: 1
        },
        worker: { effects: [{ kind: 'terminal', role: 'agent', sessionId: remoteShowSession }] }
      }
    }
    if (effectiveArgs[0] === 'bot' && effectiveArgs[1] === 'chats') {
      const name = effectiveArgs[effectiveArgs.indexOf('--bot') + 1]
      return chatsFixture[name] || { bot: name, chats: [] }
    }
    throw new Error(`unexpected orca args: ${key}`)
  }
  const snapshot = await collectSnapshot({ mode: 'auto', now: () => 3000, run })
  const joined = calls.map((call) => call.join(' '))
  assert.equal(joined[0], 'bot list --json')
  assert.equal(joined.filter((call) => call === 'bot list --json').length, 1)
  for (const call of calls.slice(1)) {
    assert.equal(call[0], '--environment')
    assert.equal(call[1], 'remote-host-a')
  }
  const scoped = joined.slice(1)
  assert.ok(scoped.includes('--environment remote-host-a bot list --json'))
  assert.ok(scoped.includes('--environment remote-host-a project list --json'))
  assert.ok(scoped.includes('--environment remote-host-a agent list --json'))
  assert.ok(scoped.includes('--environment remote-host-a worktree ps --json'))
  assert.ok(scoped.includes('--environment remote-host-a orchestration worker-list --full --json'))
  assert.ok(
    scoped.includes('--environment remote-host-a orchestration worker-show --dispatch ctx-remote-show --full --json')
  )
  for (const bot of botsFixture) {
    assert.ok(
      scoped.includes(`--environment remote-host-a bot chats --bot ${bot.name} --all --json`),
      `chats for ${bot.name} should use environment`
    )
  }
  assert.equal(snapshot.source, 'live')
  assert.equal(snapshot.projects.length, 3)
  const pixel = snapshot.projects.find((project) => project.name === '像素办公室')
  assert.equal(pixel.totalWorkers, 2)
  assert.equal(pixel.counts.working, 2)
  assert.equal(pixel.workers.some((worker) => worker.sessionId === remoteShowSession), true)
  assert.equal(snapshot.totals.workers, 5)
  assert.equal(snapshot.unattributed.length, 5)
  assert.equal(snapshot.notes.some((note) => note.includes('不可达')), false)
  assert.equal(snapshot.notes.some((note) => note.includes('省略了宿主')), false)
})

test('collectSnapshot keeps local behavior without server fields and honors environment overrides', async () => {
  const makeRun = (calls) => async (args) => {
    calls.push(args)
    let effectiveArgs = args
    if (args[0] === '--environment') effectiveArgs = args.slice(2)
    const key = effectiveArgs.join(' ')
    if (key === 'bot list --json') return { bots: botsFixture, unreachable: [] }
    if (key === 'project list --json') return { projects: projectsFixture }
    if (key === 'agent list --json') return { agents: agentsFixture, truncated: false, hostScope: { hostIds: ['local'], omittedHostIds: [] } }
    if (key === 'worktree ps --json') return { worktrees: worktreesFixture(), truncated: false, totalCount: worktreesFixture().length, hostScope: { hostIds: ['local'], omittedHostIds: [] } }
    if (key === 'orchestration worker-list --full --json') {
      return {
        workers: dispatchesFixture(),
        scope: { source: 'all' },
        page: { total: dispatchesFixture().length, hasMore: false, nextCursor: null }
      }
    }
    if (effectiveArgs[0] === 'bot' && effectiveArgs[1] === 'chats') {
      const name = effectiveArgs[effectiveArgs.indexOf('--bot') + 1]
      return chatsFixture[name] || { bot: name, chats: [] }
    }
    throw new Error(`unexpected orca args: ${key}`)
  }

  const localCalls = []
  const local = await collectSnapshot({ mode: 'auto', now: () => 1000, run: makeRun(localCalls) })
  assert.equal(local.source, 'live')
  assert.equal(local.totals.workers, 4)
  assert.equal(localCalls.length > 0, true)
  for (const call of localCalls) {
    assert.equal(call[0] === '--environment', false, `local call should not use environment: ${call.join(' ')}`)
  }
  assert.equal(localCalls.some((call) => call.join(' ') === 'bot list --json'), true)

  const oldEnv = process.env.ORCA_BOT_OFFICE_ENVIRONMENT
  try {
    process.env.ORCA_BOT_OFFICE_ENVIRONMENT = 'env-var-env'
    const optionCalls = []
    const overridden = await collectSnapshot({
      mode: 'auto',
      now: () => 1000,
      environment: 'explicit-env',
      run: makeRun(optionCalls)
    })
    assert.equal(overridden.source, 'live')
    assert.equal(optionCalls.length > 0, true)
    for (const call of optionCalls) {
      assert.equal(call[0], '--environment')
      assert.equal(call[1], 'explicit-env')
    }
    assert.equal(optionCalls.some((call) => call.join(' ') === 'bot list --json'), false)

    const envCalls = []
    const fromEnvVar = await collectSnapshot({ mode: 'auto', now: () => 1000, run: makeRun(envCalls) })
    assert.equal(fromEnvVar.source, 'live')
    assert.equal(envCalls.length > 0, true)
    for (const call of envCalls) {
      assert.equal(call[0], '--environment')
      assert.equal(call[1], 'env-var-env')
    }
  } finally {
    if (oldEnv === undefined) delete process.env.ORCA_BOT_OFFICE_ENVIRONMENT
    else process.env.ORCA_BOT_OFFICE_ENVIRONMENT = oldEnv
  }
})

test('collectSnapshot treats malformed worker-list output as incomplete', async () => {
  const run = async (args) => {
    const key = args.join(' ')
    if (key === 'bot list --json') return { bots: botsFixture }
    if (key === 'project list --json') return { projects: projectsFixture }
    if (key === 'agent list --json') return { agents: agentsFixture, truncated: false, hostScope: { hostIds: ['local'], omittedHostIds: [] } }
    if (key === 'worktree ps --json') return { worktrees: worktreesFixture(), truncated: false, hostScope: { hostIds: ['local'], omittedHostIds: [] } }
    if (key === 'orchestration worker-list --full --json') return { workers: 'bad-shape' }
    if (args[0] === 'bot' && args[1] === 'chats') {
      const name = args[args.indexOf('--bot') + 1]
      return chatsFixture[name] || { bot: name, chats: [] }
    }
    throw new Error(`unexpected orca args: ${key}`)
  }
  const snapshot = await collectSnapshot({ mode: 'auto', now: () => 5000, run })
  assert.equal(snapshot.source, 'partial')
  assert.ok(snapshot.projects.every((project) => project.totalWorkers === null && project.counts === null))
  assert.equal(snapshot.totals.workers, null)
  assert.ok(snapshot.notes.some((note) => note.includes('worker-list 返回结构无效')))
})

test('collectSnapshot treats worker-list warnings, restricted scope and total mismatch as incomplete range', async () => {
  const makeRun = (workerListResponse, worktreeResponse) => async (args) => {
    const key = args.join(' ')
    if (key === 'bot list --json') return { bots: botsFixture, unreachable: [] }
    if (key === 'project list --json') return { projects: projectsFixture }
    if (key === 'agent list --json') return { agents: agentsFixture, truncated: false, hostScope: { hostIds: ['local'], omittedHostIds: [] } }
    if (key === 'worktree ps --json') {
      return (
        worktreeResponse || {
          worktrees: worktreesFixture(),
          truncated: false,
          totalCount: worktreesFixture().length,
          hostScope: { hostIds: ['local'], omittedHostIds: [] }
        }
      )
    }
    if (key.startsWith('orchestration worker-list')) return workerListResponse
    if (args[0] === 'bot' && args[1] === 'chats') {
      const name = args[args.indexOf('--bot') + 1]
      return chatsFixture[name] || { bot: name, chats: [] }
    }
    throw new Error(`unexpected orca args: ${key}`)
  }

  const scenarios = [
    {
      name: 'warnings',
      response: {
        workers: [],
        warnings: ['scope truncated: only bound runs visible'],
        scope: { source: 'all' },
        page: { total: 0, hasMore: false, nextCursor: null }
      },
      note: 'worker-list 警告'
    },
    {
      name: 'scope',
      response: {
        workers: [],
        warnings: [],
        scope: { source: 'bound-run' },
        page: { total: 0, hasMore: false, nextCursor: null }
      },
      note: 'scope.source=bound-run'
    },
    {
      name: 'total',
      response: {
        workers: dispatchesFixture().slice(0, 2),
        scope: { source: 'all' },
        page: { total: 13, hasMore: false, nextCursor: null }
      },
      note: '声明总数 13 与已收集 2'
    }
  ]
  for (const scenario of scenarios) {
    const snapshot = await collectSnapshot({
      mode: 'auto',
      now: () => 3000,
      run: makeRun(scenario.response)
    })
    assert.equal(snapshot.source, 'partial', `${scenario.name} should be partial`)
    assert.ok(
      snapshot.projects.every((project) => project.totalWorkers === null && project.counts === null),
      `${scenario.name} should make counts unknown`
    )
    assert.equal(snapshot.totals.workers, null)
    assert.equal(snapshot.totals.working, null)
    assert.ok(
      snapshot.notes.some((note) => note.includes(scenario.note)),
      `${scenario.name} should explain: ${scenario.note}`
    )
  }

  const allWorkers = dispatchesFixture()
  const paginatedRun = async (args) => {
    const key = args.join(' ')
    if (key === 'bot list --json') return { bots: botsFixture, unreachable: [] }
    if (key === 'project list --json') return { projects: projectsFixture }
    if (key === 'agent list --json') return { agents: agentsFixture, truncated: false, hostScope: { hostIds: ['local'], omittedHostIds: [] } }
    if (key === 'worktree ps --json') {
      return { worktrees: worktreesFixture(), truncated: false, totalCount: worktreesFixture().length, hostScope: { hostIds: ['local'], omittedHostIds: [] } }
    }
    if (key === 'orchestration worker-list --full --json') {
      return {
        workers: allWorkers.slice(0, 6),
        warnings: [
          'Showing 100 of 327 Dispatches, newest first; more are on later pages. Follow page.nextCursor with --cursor.'
        ],
        scope: { source: 'all' },
        page: { total: allWorkers.length, hasMore: true, nextCursor: 'cursor-2' }
      }
    }
    if (key === 'orchestration worker-list --full --json --cursor cursor-2') {
      return {
        workers: allWorkers.slice(6),
        scope: { source: 'all' },
        page: { total: allWorkers.length, hasMore: false, nextCursor: null }
      }
    }
    if (args[0] === 'bot' && args[1] === 'chats') {
      const name = args[args.indexOf('--bot') + 1]
      return chatsFixture[name] || { bot: name, chats: [] }
    }
    throw new Error(`unexpected orca args: ${key}`)
  }
  const live = await collectSnapshot({ mode: 'auto', now: () => 3000, run: paginatedRun })
  assert.equal(live.source, 'live')
  assert.equal(live.totals.workers, 4)
})

test('collectSnapshot treats bot list unreachable, worktree omissions and totalCount mismatch as incomplete', async () => {
  const makeRun = (overrides = {}) => async (args) => {
    const key = args.join(' ')
    if (overrides[key]) return overrides[key]()
    if (key === 'bot list --json') return { bots: botsFixture, unreachable: [] }
    if (key === 'project list --json') return { projects: projectsFixture }
    if (key === 'agent list --json') return { agents: agentsFixture, truncated: false, hostScope: { hostIds: ['local'], omittedHostIds: [] } }
    if (key === 'worktree ps --json') {
      return { worktrees: worktreesFixture(), truncated: false, totalCount: worktreesFixture().length, hostScope: { hostIds: ['local'], omittedHostIds: [] } }
    }
    if (key === 'orchestration worker-list --full --json') {
      return { workers: dispatchesFixture(), scope: { source: 'all' }, page: { total: dispatchesFixture().length, hasMore: false, nextCursor: null } }
    }
    if (args[0] === 'bot' && args[1] === 'chats') {
      const name = args[args.indexOf('--bot') + 1]
      return chatsFixture[name] || { bot: name, chats: [] }
    }
    throw new Error(`unexpected orca args: ${key}`)
  }

  const unreachable = await collectSnapshot({
    mode: 'auto',
    now: () => 3000,
    run: makeRun({
      'bot list --json': () => ({
        bots: botsFixture,
        unreachable: [{ id: 'bot-remote', name: '远端经理', reason: 'host_offline' }]
      })
    })
  })
  assert.equal(unreachable.source, 'partial')
  assert.ok(unreachable.projects.every((project) => project.totalWorkers === null && project.counts === null))
  assert.ok(unreachable.projects.every((project) => project.countsError?.includes('不可达')))
  assert.ok(unreachable.notes.some((note) => note.includes('不可达') && note.includes('远端经理')))

  const worktreeTotal = await collectSnapshot({
    mode: 'auto',
    now: () => 3000,
    run: makeRun({
      'worktree ps --json': () => ({
        worktrees: worktreesFixture(),
        truncated: false,
        totalCount: 999,
        hostScope: { hostIds: ['local'], omittedHostIds: [] }
      })
    })
  })
  assert.equal(worktreeTotal.source, 'partial')
  assert.ok(worktreeTotal.projects.every((project) => project.totalWorkers === null && project.counts === null))
  assert.ok(worktreeTotal.notes.some((note) => note.includes('声明总数 999')))

  const omitted = await collectSnapshot({
    mode: 'auto',
    now: () => 3000,
    run: makeRun({
      'worktree ps --json': () => ({
        worktrees: worktreesFixture(),
        truncated: false,
        totalCount: worktreesFixture().length,
        hostScope: { hostIds: ['local'], omittedHostIds: ['remote-9'] }
      })
    })
  })
  assert.equal(omitted.source, 'partial')
  assert.ok(omitted.projects.every((project) => project.totalWorkers === null && project.counts === null))
  assert.ok(omitted.notes.some((note) => note.includes('省略了宿主') && note.includes('remote-9')))

  const agentOmitted = await collectSnapshot({
    mode: 'auto',
    now: () => 3000,
    run: makeRun({
      'agent list --json': () => ({
        agents: agentsFixture,
        truncated: false,
        hostScope: { hostIds: ['local'], omittedHostIds: ['remote-9'] }
      })
    })
  })
  assert.equal(agentOmitted.source, 'partial')
  assert.ok(agentOmitted.notes.some((note) => note.includes('agent list 省略了宿主')))
  assert.ok(agentOmitted.projects.every((project) => typeof project.totalWorkers === 'number'))
})


test('CLI helpers parse JSON and resolve a custom command', () => {
  assert.deepEqual(parseCliJson('noise\n{"ok":true,"result":{"a":1}}\ntrailer'), {
    ok: true,
    result: { a: 1 }
  })
  assert.equal(resolveOrcaCli({ ORCA_CLI_COMMAND: process.execPath, HOME: '/tmp' }), process.execPath)
  let emptyError = null
  try {
    parseCliJson('   ')
  } catch (error) {
    emptyError = error
  }
  assert.ok(emptyError && /为空/.test(emptyError.message))
  let badJsonError = null
  try {
    parseCliJson('not-json-at-all')
  } catch (error) {
    badJsonError = error
  }
  assert.ok(badJsonError && /非 JSON/.test(badJsonError.message))
})

test('runOrcaJson surfaces stdout error JSON, fallback stderr and explicit timeouts without exposing the command line', async () => {
  const run = async (script, timeoutMs = 2000) => {
    try {
      await runOrcaJson(['-e', script], { cli: process.execPath, timeoutMs })
      return null
    } catch (error) {
      return error
    }
  }

  const exitJsonError = await run(
    'process.stdout.write(JSON.stringify({ok:false,error:{code:"invalid_argument",message:"No bot named __nope__"}}));process.exit(1)'
  )
  assert.ok(exitJsonError)
  assert.match(exitJsonError.message, /invalid_argument/)
  assert.match(exitJsonError.message, /No bot named __nope__/)
  assert.equal(exitJsonError.message.includes('Command failed'), false)
  assert.equal(exitJsonError.message.includes(process.execPath), false)

  const okFalseError = await run(
    'process.stdout.write(JSON.stringify({ok:false,error:{code:"permission_denied",message:"denied by host"}}))'
  )
  assert.ok(okFalseError)
  assert.match(okFalseError.message, /permission_denied: denied by host/)
  assert.equal(okFalseError.message.includes('Command failed'), false)

  const stderrError = await run('process.stderr.write("permission denied in stderr");process.exit(2)')
  assert.ok(stderrError)
  assert.match(stderrError.message, /permission denied in stderr/)
  assert.equal(stderrError.message.includes('Command failed'), false)
  assert.equal(stderrError.message.includes(process.execPath), false)

  const exitOnlyError = await run('process.exit(3)')
  assert.ok(exitOnlyError)
  assert.equal(exitOnlyError.message.includes('Command failed'), false)
  assert.equal(exitOnlyError.message.includes(process.execPath), false)
  assert.match(exitOnlyError.message, /退出码 3|调用失败/)

  const timeoutError = await run('setTimeout(() => {}, 5000)', 60)
  assert.ok(timeoutError)
  assert.equal(timeoutError.code, 'timeout')
  assert.match(timeoutError.message, /超时/)
  assert.equal(timeoutError.message.includes('Command failed'), false)
  assert.equal(timeoutError.message.includes(process.execPath), false)
})

test('sanitizeChildEnv removes interpreter-altering variables case-insensitively without mutating input', () => {
  const input = {
    PATH: '/usr/bin',
    ELECTRON_RUN_AS_NODE: '1',
    electron_run_as_node: '2',
    NODE_OPTIONS: '--require evil.js',
    Node_Options: '--inspect',
    NODE_REPL_EXTERNAL_MODULE: 'evil',
    BUN_OPTIONS: '--preload evil',
    BUN_INSPECT: 'ws://x',
    BUN_INSPECT_CONNECT_TO: 'ws://y',
    ORCA_KEEP: 'yes'
  }
  const clean = sanitizeChildEnv(input)
  const stripped = [
    'ELECTRON_RUN_AS_NODE',
    'NODE_OPTIONS',
    'NODE_REPL_EXTERNAL_MODULE',
    'BUN_OPTIONS',
    'BUN_INSPECT',
    'BUN_INSPECT_CONNECT_TO'
  ]
  for (const key of Object.keys(clean)) {
    assert.equal(stripped.includes(key.toUpperCase()), false, `should strip ${key}`)
  }
  assert.equal(clean.PATH, '/usr/bin')
  assert.equal(clean.ORCA_KEEP, 'yes')
  assert.equal(input.ELECTRON_RUN_AS_NODE, '1')
  assert.equal(input.NODE_OPTIONS, '--require evil.js')
})

test('resolveOrcaCli selects Windows CLI wrappers, honors common directories, PATH and where.exe', () => {
  const makeFs = (paths) => {
    const allowed = new Set(paths)
    return {
      accessSync(candidate) {
        if (!allowed.has(candidate)) {
          const error = new Error(`ENOENT: ${candidate}`)
          error.code = 'ENOENT'
          throw error
        }
      }
    }
  }
  const winJoin = (...parts) => path.win32.join(...parts)
  const baseEnv = {
    APPDATA: 'C:\\Users\\u\\AppData\\Roaming',
    LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local',
    USERPROFILE: 'C:\\Users\\u'
  }

  const customCommand = 'D:\\Custom Tools\\orca.cmd'
  const otherCommand = winJoin(baseEnv.ORCA_CLI_BIN_DIR || 'C:\\Other', 'orca.cmd')
  assert.equal(
    resolveOrcaCli(
      {
        ...baseEnv,
        ORCA_CLI_COMMAND: `"${customCommand}"`,
        ORCA_CLI_BIN_DIR: 'C:\\Other'
      },
      { platform: 'win32', fs: makeFs([customCommand, otherCommand]) }
    ),
    customCommand
  )

  const binDir = winJoin(baseEnv.APPDATA, 'orca', 'cli', 'bin')
  const binCmd = winJoin(binDir, 'orca.cmd')
  assert.equal(
    resolveOrcaCli(
      { ...baseEnv, ORCA_CLI_BIN_DIR: binDir },
      { platform: 'win32', fs: makeFs([binCmd]) }
    ),
    binCmd
  )

  const appDataCmd = winJoin(baseEnv.APPDATA, 'orca', 'cli', 'bin', 'orca.cmd')
  assert.equal(
    resolveOrcaCli(baseEnv, { platform: 'win32', fs: makeFs([appDataCmd]) }),
    appDataCmd
  )

  const localDataExe = winJoin(baseEnv.LOCALAPPDATA, 'orca', 'cli', 'bin', 'orca.exe')
  assert.equal(
    resolveOrcaCli(baseEnv, { platform: 'win32', fs: makeFs([localDataExe]) }),
    localDataExe
  )

  const localConfigCmd = winJoin(baseEnv.USERPROFILE, '.config', 'orca', 'cli', 'bin', 'orca.cmd')
  assert.equal(
    resolveOrcaCli(
      { USERPROFILE: baseEnv.USERPROFILE, APPDATA: 'C:\\Missing', LOCALAPPDATA: 'C:\\Missing' },
      { platform: 'win32', fs: makeFs([localConfigCmd]) }
    ),
    localConfigCmd
  )

  const desktopExe = winJoin(baseEnv.LOCALAPPDATA, 'Programs', 'orca', 'orca.exe')
  const pathCliCmd = 'C:\\Tools\\orca\\orca.cmd'
  const pathEnv = {
    LOCALAPPDATA: baseEnv.LOCALAPPDATA,
    USERPROFILE: baseEnv.USERPROFILE,
    Path: `${winJoin(baseEnv.LOCALAPPDATA, 'Programs', 'orca')};C:\\Tools\\orca`
  }
  assert.equal(
    resolveOrcaCli(pathEnv, { platform: 'win32', fs: makeFs([desktopExe, pathCliCmd]) }),
    pathCliCmd
  )

  const onlyDesktopEnv = {
    LOCALAPPDATA: baseEnv.LOCALAPPDATA,
    USERPROFILE: baseEnv.USERPROFILE,
    Path: winJoin(baseEnv.LOCALAPPDATA, 'Programs', 'orca')
  }
  let desktopError = null
  try {
    resolveOrcaCli(onlyDesktopEnv, { platform: 'win32', fs: makeFs([desktopExe]) })
  } catch (error) {
    desktopError = error
  }
  assert.ok(desktopError)
  assert.match(desktopError.message, /Electron/)
  assert.match(desktopError.message, /ORCA_CLI_COMMAND/)

  const whereCliCmd = 'C:\\WhereOnly\\orca.cmd'
  const whereCalls = []
  assert.equal(
    resolveOrcaCli(
      { ...baseEnv, APPDATA: 'C:\\None', LOCALAPPDATA: 'C:\\None', USERPROFILE: 'C:\\None' },
      {
        platform: 'win32',
        fs: makeFs([whereCliCmd]),
        whereSync(command) {
          whereCalls.push(command)
          return [whereCliCmd]
        }
      }
    ),
    whereCliCmd
  )
  assert.deepEqual(whereCalls, ['orca'])
})

test('Windows desktop Electron fallback uses bundled Orca CLI script when available', async () => {
  const localAppData = 'C:\\Users\\u\\AppData\\Local'
  const desktopExe = path.win32.join(localAppData, 'Programs', 'orca', 'orca.exe')
  const bundledCli = path.win32.join(
    path.win32.dirname(desktopExe),
    'resources',
    'orcad-template',
    'out',
    'cli',
    'index.js'
  )
  const allowed = new Set([desktopExe, bundledCli])
  const fakeFs = {
    accessSync(candidate) {
      if (!allowed.has(candidate)) {
        const error = new Error(`ENOENT: ${candidate}`)
        error.code = 'ENOENT'
        throw error
      }
    }
  }
  const windowsEnv = {
    LOCALAPPDATA: localAppData,
    USERPROFILE: 'C:\\Users\\u'
  }
  const resolved = resolveOrcaCli(windowsEnv, { platform: 'win32', fs: fakeFs })
  assert.ok(resolved && typeof resolved === 'object')
  assert.equal(resolved.command, desktopExe)
  assert.deepEqual(Array.from(resolved.argsPrefix), [bundledCli])
  assert.deepEqual({ ...resolved.env }, { ELECTRON_RUN_AS_NODE: '1' })

  const invocation = buildCliInvocation(resolved, ['bot', 'list', '--json'], {
    platform: 'win32',
    env: { ComSpec: 'C:\\Windows\\System32\\cmd.exe' }
  })
  assert.equal(invocation.command, desktopExe)
  assert.deepEqual(Array.from(invocation.args), [bundledCli, 'bot', 'list', '--json'])
  assert.deepEqual({ ...invocation.options }, {})

  let captured = null
  const baseEnv = {
    ComSpec: 'C:\\Windows\\System32\\cmd.exe',
    ELECTRON_RUN_AS_NODE: '0',
    NODE_OPTIONS: '--require evil.js',
    NODE_REPL_EXTERNAL_MODULE: 'evil',
    BUN_OPTIONS: '--preload evil',
    ORCA_KEEP: 'yes'
  }
  const fakeExec = (command, args, options, callback) => {
    captured = { command, args, options }
    callback(null, JSON.stringify({ ok: true, result: { ok: true } }), '')
  }
  const result = await runOrcaJson(['bot', 'list', '--json'], {
    cli: resolved,
    platform: 'win32',
    env: baseEnv,
    timeoutMs: 999,
    execFileImpl: fakeExec
  })
  assert.deepEqual(result, { ok: true })
  assert.equal(captured.command, desktopExe)
  assert.deepEqual(Array.from(captured.args), [bundledCli, 'bot', 'list', '--json'])
  assert.equal(captured.options.env.ELECTRON_RUN_AS_NODE, '1')
  assert.equal(captured.options.env.NODE_OPTIONS, undefined)
  assert.equal(captured.options.env.NODE_REPL_EXTERNAL_MODULE, undefined)
  assert.equal(captured.options.env.BUN_OPTIONS, undefined)
  assert.equal(captured.options.env.ORCA_KEEP, 'yes')
  assert.equal(captured.options.windowsVerbatimArguments, undefined)
  assert.equal(captured.options.timeout, 999)
})

test('buildCliInvocation wraps Windows .cmd/.bat through cmd.exe with escaped arguments', () => {
  const cli = 'C:\\Program Files\\orca\\cli\\bin\\orca.cmd'
  const env = { ComSpec: 'C:\\Windows\\System32\\cmd.exe' }
  const invocation = buildCliInvocation(
    cli,
    ['bot', 'chats', '--bot', '像素 办公室 & 项目', '--all', '--json'],
    { platform: 'win32', env }
  )
  assert.equal(invocation.command, env.ComSpec)
  assert.deepEqual(invocation.args.slice(0, 3), ['/d', '/s', '/c'])
  assert.equal(invocation.options.windowsVerbatimArguments, true)
  const commandLine = invocation.args[3]
  assert.equal(commandLine.startsWith('"') && commandLine.endsWith('"'), true)
  assert.equal(commandLine.includes('C:\\Program^ Files\\orca\\cli\\bin\\orca.cmd'), true)
  assert.equal(commandLine.includes('^&'), true)
  assert.equal(commandLine.includes('像素^ 办公室^ ^&^ 项目'), true)
  assert.equal(commandLine.includes('--json'), true)

  const batInvocation = buildCliInvocation('C:\\orca\\orca.bat', [], {
    platform: 'win32',
    env: {}
  })
  assert.equal(batInvocation.command, 'cmd.exe')
  assert.equal(batInvocation.options.windowsVerbatimArguments, true)

  const exeInvocation = buildCliInvocation('C:\\orca\\orca.exe', ['bot', 'list', '--json'], {
    platform: 'win32',
    env
  })
  assert.equal(exeInvocation.command, 'C:\\orca\\orca.exe')
  assert.deepEqual(exeInvocation.args, ['bot', 'list', '--json'])
  assert.deepEqual(exeInvocation.options, {})
})

test('runOrcaJson clears interpreter env for cmd.exe wrappers and direct executables', async () => {
  const forbidden = [
    'ELECTRON_RUN_AS_NODE',
    'NODE_OPTIONS',
    'NODE_REPL_EXTERNAL_MODULE',
    'BUN_OPTIONS'
  ]
  const baseEnv = {
    ComSpec: 'C:\\Windows\\System32\\cmd.exe',
    ELECTRON_RUN_AS_NODE: '1',
    NODE_OPTIONS: '--require evil.js',
    NODE_REPL_EXTERNAL_MODULE: 'evil',
    BUN_OPTIONS: '--preload evil',
    ORCA_KEEP: 'yes',
    Path: 'C:\\Windows'
  }
  let captured = null
  const fakeExec = (command, args, options, callback) => {
    captured = { command, args, options }
    callback(null, JSON.stringify({ ok: true, result: { ok: true } }), '')
  }
  const cmdResult = await runOrcaJson(
    ['bot', 'chats', '--bot', '像素 办公室 & 项目', '--all', '--json'],
    {
      cli: 'C:\\Program Files\\orca\\cli\\bin\\orca.cmd',
      timeoutMs: 1234,
      platform: 'win32',
      env: baseEnv,
      execFileImpl: fakeExec
    }
  )
  assert.deepEqual(cmdResult, { ok: true })
  assert.equal(captured.command, baseEnv.ComSpec)
  assert.deepEqual(captured.args.slice(0, 3), ['/d', '/s', '/c'])
  assert.equal(captured.options.windowsVerbatimArguments, true)
  assert.equal(captured.options.timeout, 1234)
  assert.equal(captured.options.env.ORCA_KEEP, 'yes')
  for (const key of Object.keys(captured.options.env)) {
    assert.equal(forbidden.includes(key.toUpperCase()), false, `child env still has ${key}`)
  }
  assert.equal(captured.args[3].includes('^&'), true)

  captured = null
  const exeCli = 'C:\\Users\\u\\AppData\\Roaming\\orca\\cli\\bin\\orca.exe'
  const exeResult = await runOrcaJson(['bot', 'list', '--json'], {
    cli: exeCli,
    platform: 'win32',
    env: baseEnv,
    execFileImpl: fakeExec
  })
  assert.deepEqual(exeResult, { ok: true })
  assert.equal(captured.command, exeCli)
  assert.deepEqual(captured.args, ['bot', 'list', '--json'])
  assert.equal(captured.options.windowsVerbatimArguments, undefined)
  for (const key of Object.keys(captured.options.env)) {
    assert.equal(forbidden.includes(key.toUpperCase()), false, `child env still has ${key}`)
  }

  const realChild = await runOrcaJson(
    [
      '-e',
      'process.stdout.write(JSON.stringify({e:process.env.ELECTRON_RUN_AS_NODE??null,n:process.env.NODE_OPTIONS??null,r:process.env.NODE_REPL_EXTERNAL_MODULE??null,b:process.env.BUN_OPTIONS??null,k:process.env.ORCA_TEST_KEEP??null}))'
    ],
    {
      cli: process.execPath,
      timeoutMs: 2000,
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '1',
        NODE_OPTIONS: '--no-warnings',
        NODE_REPL_EXTERNAL_MODULE: 'evil',
        BUN_OPTIONS: '--preload evil',
        ORCA_TEST_KEEP: 'keep'
      }
    }
  )
  assert.equal(realChild.e, null)
  assert.equal(realChild.n, null)
  assert.equal(realChild.r, null)
  assert.equal(realChild.b, null)
  assert.equal(realChild.k, 'keep')
})

function makeDeferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

async function waitUntil(predicate, timeoutMs = 2000) {
  const startedAt = Date.now()
  while (!predicate()) {
    if (Date.now() - startedAt > timeoutMs) throw new Error('waitUntil timed out')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

function standardRun(calls, overrides = {}) {
  const workerPages = overrides.workerPages || [
    {
      workers: dispatchesFixture(),
      scope: { source: 'all' },
      page: { total: dispatchesFixture().length, hasMore: false, nextCursor: null }
    }
  ]
  return async (args) => {
    calls.push(args.slice())
    const effective = args[0] === '--environment' ? args.slice(2) : args
    const key = effective.join(' ')
    if (key === 'bot list --json') return overrides.botList || { bots: botsFixture, unreachable: [] }
    if (key === 'project list --json') return { projects: projectsFixture }
    if (key === 'agent list --json') {
      return {
        agents: agentsFixture,
        truncated: false,
        hostScope: { hostIds: ['local'], omittedHostIds: [] }
      }
    }
    if (key === 'worktree ps --json') {
      return {
        worktrees: worktreesFixture(),
        truncated: false,
        totalCount: worktreesFixture().length,
        hostScope: { hostIds: ['local'], omittedHostIds: [] }
      }
    }
    if (key.startsWith('orchestration worker-list')) {
      const cursorIndex = effective.indexOf('--cursor')
      const index = cursorIndex >= 0 ? Number(String(effective[cursorIndex + 1]).replace(/^cursor-/, '')) - 1 : 0
      return workerPages[Math.min(index, workerPages.length - 1)]
    }
    if (effective[0] === 'bot' && effective[1] === 'chats') {
      const name = effective[effective.indexOf('--bot') + 1]
      return chatsFixture[name] || { bot: name, chats: [] }
    }
    throw new Error(`unexpected orca args: ${key}`)
  }
}

test('collectSnapshot handles 0, 1 and 7 bots with bounded chat calls', async () => {
  for (const count of [0, 1, 7]) {
    const bots = []
    if (count > 0) {
      bots.push({
        id: 'bot-gm',
        name: '总经理',
        agent: 'claude',
        paused: false,
        specialty: '统筹所有项目'
      })
    }
    for (let index = 1; index < count; index += 1) {
      bots.push({
        id: `bot-m${index}`,
        name: `项目${index} 项目经理`,
        agent: 'claude',
        paused: false,
        specialty: `负责 project-${index} 的交付。`
      })
    }
    const chatCalls = []
    let maxActive = 0
    let active = 0
    const run = async (args) => {
      const effective = args[0] === '--environment' ? args.slice(2) : args
      const key = effective.join(' ')
      active += 1
      maxActive = Math.max(maxActive, active)
      await Promise.resolve()
      try {
        if (key === 'bot list --json') return { bots, unreachable: [] }
        if (key === 'project list --json') return { projects: [] }
        if (key === 'agent list --json') {
          return { agents: [], truncated: false, hostScope: { hostIds: ['local'], omittedHostIds: [] } }
        }
        if (key === 'worktree ps --json') {
          return {
            worktrees: [],
            truncated: false,
            totalCount: 0,
            hostScope: { hostIds: ['local'], omittedHostIds: [] }
          }
        }
        if (key === 'orchestration worker-list --full --json') {
          return { workers: [], scope: { source: 'all' }, page: { total: 0, hasMore: false, nextCursor: null } }
        }
        if (effective[0] === 'bot' && effective[1] === 'chats') {
          const name = effective[effective.indexOf('--bot') + 1]
          chatCalls.push(name)
          return { bot: name, chats: [] }
        }
        throw new Error(`unexpected orca args: ${key}`)
      } finally {
        active -= 1
      }
    }
    const snapshot = await collectSnapshot({ mode: 'auto', now: () => 1000, run })
    assert.equal(snapshot.source, 'live')
    assert.equal(chatCalls.length, count)
    assert.equal(snapshot.projects.length, Math.max(0, count - 1))
    assert.ok(maxActive <= 4)
    if (count === 0) assert.ok(snapshot.notes.includes('bot 列表为空'))
  }
})

test('collectSnapshot uses explicit environment concurrently and starts chats before pagination finishes', async () => {
  const calls = []
  const gates = new Map()
  const gateFor = (name) => {
    if (!gates.has(name)) gates.set(name, makeDeferred())
    return gates.get(name)
  }
  let active = 0
  let maxActive = 0
  let pageResolved = false
  const run = async (args) => {
    const effective = args[0] === '--environment' ? args.slice(2) : args
    const key = effective.join(' ')
    calls.push({ key, args: args.slice() })
    active += 1
    maxActive = Math.max(maxActive, active)
    try {
      if (key === 'bot list --json') return await gateFor('bot').promise
      if (key === 'project list --json') return await gateFor('project').promise
      if (key === 'agent list --json') return await gateFor('agent').promise
      if (key === 'worktree ps --json') return await gateFor('worktree').promise
      if (key === 'orchestration worker-list --full --json') {
        const value = await gateFor('worker').promise
        pageResolved = true
        return value
      }
      if (effective[0] === 'bot' && effective[1] === 'chats') return { bot: effective[2], chats: [] }
      throw new Error(`unexpected orca args: ${key}`)
    } finally {
      active -= 1
    }
  }
  const promise = collectSnapshot({ mode: 'auto', environment: 'env-fast', now: () => 1, run })
  await waitUntil(() => calls.length >= 4)
  assert.equal(calls.every((call) => call.args[0] === '--environment' && call.args[1] === 'env-fast'), true)
  assert.equal(maxActive, 4)
  assert.ok(calls.some((call) => call.key === 'bot list --json'))
  assert.ok(calls.some((call) => call.key.includes('worker-list')))
  assert.ok(calls.some((call) => call.key === 'project list --json'))
  assert.ok(calls.some((call) => call.key === 'agent list --json'))
  gateFor('bot').resolve({ bots: [{ id: 'bot-gm', name: '总经理', agent: 'claude', specialty: '统筹' }], unreachable: [] })
  gateFor('project').resolve({ projects: [] })
  gateFor('agent').resolve({
    agents: [],
    truncated: false,
    hostScope: { hostIds: ['local'], omittedHostIds: [] }
  })
  await waitUntil(
    () => calls.some((call) => call.key === 'worktree ps --json') && calls.some((call) => call.key.startsWith('bot chats'))
  )
  assert.equal(pageResolved, false, 'chats must start before pagination finishes')
  gateFor('worktree').resolve({
    worktrees: [],
    truncated: false,
    totalCount: 0,
    hostScope: { hostIds: ['local'], omittedHostIds: [] }
  })
  gateFor('worker').resolve({
    workers: [],
    scope: { source: 'all' },
    page: { total: 0, hasMore: false, nextCursor: null }
  })
  const snapshot = await promise
  assert.equal(snapshot.source, 'live')
  assert.ok(maxActive <= 4)
})

test('collectSnapshot completes 1, 6 and 20 worker-list pages in cursor order', async () => {
  for (const pageCount of [1, 6, 20]) {
    const workerCalls = []
    const run = async (args) => {
      const effective = args[0] === '--environment' ? args.slice(2) : args
      const key = effective.join(' ')
      if (key === 'bot list --json') return { bots: botsFixture, unreachable: [] }
      if (key === 'project list --json') return { projects: projectsFixture }
      if (key === 'agent list --json') {
        return { agents: agentsFixture, truncated: false, hostScope: { hostIds: ['local'], omittedHostIds: [] } }
      }
      if (key === 'worktree ps --json') {
        return {
          worktrees: worktreesFixture(),
          truncated: false,
          totalCount: worktreesFixture().length,
          hostScope: { hostIds: ['local'], omittedHostIds: [] }
        }
      }
      if (key.startsWith('orchestration worker-list')) {
        workerCalls.push(effective.slice())
        const cursorIndex = effective.indexOf('--cursor')
        const index = cursorIndex >= 0 ? Number(String(effective[cursorIndex + 1]).replace(/^cursor-/, '')) : 1
        const hasMore = index < pageCount
        return {
          workers: [],
          scope: { source: 'all' },
          page: { total: 0, hasMore, nextCursor: hasMore ? `cursor-${index + 1}` : null }
        }
      }
      if (effective[0] === 'bot' && effective[1] === 'chats') {
        const name = effective[effective.indexOf('--bot') + 1]
        return chatsFixture[name] || { bot: name, chats: [] }
      }
      throw new Error(`unexpected orca args: ${key}`)
    }
    const snapshot = await collectSnapshot({ mode: 'auto', now: () => 123, run })
    assert.equal(workerCalls.length, pageCount)
    assert.equal(workerCalls[0].includes('--cursor'), false)
    for (let index = 1; index < workerCalls.length; index += 1) {
      assert.equal(workerCalls[index].includes('--cursor'), true)
      assert.equal(workerCalls[index][workerCalls[index].indexOf('--cursor') + 1], `cursor-${index + 1}`)
    }
    assert.equal(snapshot.source, 'live')
    assert.equal(snapshot.totals.workers, 0)
  }
})

test('collectSnapshot includes in-flight workers from the last page of six', async () => {
  const pages = []
  for (let pageIndex = 0; pageIndex < 5; pageIndex += 1) {
    pages.push(
      Array.from({ length: 100 }, (_, index) => ({
        dispatchId: `hist-${pageIndex}-${index}`,
        taskId: `hist-task-${pageIndex}-${index}`,
        workerState: 'succeeded',
        dispatchStatus: 'completed',
        terminalState: 'released',
        projection: {
          parent: null,
          host: { kind: 'local', id: 'local' },
          outcome: 'succeeded',
          stage: { activity: 'unknown' }
        }
      }))
    )
  }
  pages.push([activeDispatch('ctx-last-page', IDS.pixelWorker)])
  const calls = []
  const run = standardRun(calls, {
    workerPages: pages.map((workers, index) => ({
      workers,
      scope: { source: 'all' },
      page: {
        limit: 100,
        total: 501,
        hasMore: index < 5,
        nextCursor: index < 5 ? `cursor-${index + 2}` : null
      }
    }))
  })
  const snapshot = await collectSnapshot({ mode: 'auto', now: () => 2000, run })
  const workerCalls = calls.filter((args) => args.join(' ').startsWith('orchestration worker-list'))
  assert.equal(workerCalls.length, 6)
  assert.equal(snapshot.source, 'live')
  const pixel = snapshot.projects.find((project) => project.name === '像素办公室')
  assert.equal(pixel.totalWorkers, 1)
  assert.equal(pixel.workers[0].dispatchId, 'ctx-last-page')
  assert.equal(pixel.workers[0].sessionId, IDS.pixelWorker)
})

test('collectSnapshot queries 20 missing-session details at the boundary and stops at 21', async () => {
  const makeDispatch = (index) => ({
    dispatchId: `ctx-missing-${index}`,
    taskId: `task-missing-${index}`,
    workerState: 'ready',
    dispatchStatus: 'dispatched',
    terminalState: 'active',
    projection: {
      parent: null,
      host: { kind: 'local', id: 'local' },
      stage: { worker: 'ready', dispatch: 'dispatched', activity: 'working' },
      outcome: 'in_progress',
      liveness: { verdict: 'live' }
    }
  })
  for (const count of [20, 21]) {
    const dispatches = Array.from({ length: count }, (_, index) => makeDispatch(index))
    const showCalls = []
    const run = async (args) => {
      const effective = args[0] === '--environment' ? args.slice(2) : args
      const key = effective.join(' ')
      if (key === 'bot list --json') return { bots: botsFixture, unreachable: [] }
      if (key === 'project list --json') return { projects: projectsFixture }
      if (key === 'agent list --json') {
        return { agents: agentsFixture, truncated: false, hostScope: { hostIds: ['local'], omittedHostIds: [] } }
      }
      if (key === 'worktree ps --json') {
        return { worktrees: [], truncated: false, totalCount: 0, hostScope: { hostIds: ['local'], omittedHostIds: [] } }
      }
      if (key === 'orchestration worker-list --full --json') {
        return {
          workers: dispatches,
          scope: { source: 'all' },
          page: { total: dispatches.length, hasMore: false, nextCursor: null }
        }
      }
      if (key.startsWith('orchestration worker-show --dispatch ')) {
        const dispatchId = effective[effective.indexOf('--dispatch') + 1]
        showCalls.push(dispatchId)
        return { dispatch: { id: dispatchId, depth: 1, creatorDispatchId: null }, worker: {} }
      }
      if (effective[0] === 'bot' && effective[1] === 'chats') {
        const name = effective[effective.indexOf('--bot') + 1]
        return chatsFixture[name] || { bot: name, chats: [] }
      }
      throw new Error(`unexpected orca args: ${key}`)
    }
    const snapshot = await collectSnapshot({ mode: 'auto', now: () => 3000, run })
    assert.equal(showCalls.length, 20)
    assert.equal(snapshot.unattributed.length, count)
    if (count === 20) {
      assert.equal(snapshot.source, 'live')
      assert.equal(snapshot.notes.some((note) => note.includes('超过 20')), false)
    } else {
      assert.equal(snapshot.source, 'partial')
      assert.ok(snapshot.notes.some((note) => note.includes('超过 20')))
    }
  }
})

test('collectSnapshot stops queued requests on budget expiry and ignores late results', async () => {
  const calls = []
  const gate = makeDeferred()
  const run = async (args) => {
    const effective = args[0] === '--environment' ? args.slice(2) : args
    const key = effective.join(' ')
    calls.push(key)
    if (key === 'orchestration worker-list --full --json') {
      await gate.promise
      return { workers: [], scope: { source: 'all' }, page: { total: 0, hasMore: false, nextCursor: null } }
    }
    throw new Error(`unexpected late request: ${key}`)
  }
  const startedAt = Date.now()
  const snapshot = await collectSnapshot({
    mode: 'auto',
    environment: 'env-budget',
    budgetMs: 80,
    concurrency: 1,
    now: () => 1,
    run
  })
  const elapsed = Date.now() - startedAt
  assert.ok(elapsed < 500, `budget should bound collection, took ${elapsed}ms`)
  assert.equal(calls.length, 1)
  assert.equal(calls[0], 'orchestration worker-list --full --json')
  assert.equal(snapshot.source, 'error')
  gate.resolve()
  await new Promise((resolve) => setTimeout(resolve, 30))
  assert.equal(calls.length, 1)
})

test('collectSnapshot counts queue wait against the overall budget', async () => {
  const observed = []
  const gate = makeDeferred()
  const run = async (args, opts) => {
    const effective = args[0] === '--environment' ? args.slice(2) : args
    const key = effective.join(' ')
    observed.push({ key, timeoutMs: opts?.timeoutMs })
    if (key === 'orchestration worker-list --full --json') {
      await gate.promise
      return { workers: [], scope: { source: 'all' }, page: { total: 0, hasMore: false, nextCursor: null } }
    }
    if (key === 'bot list --json') {
      return { bots: [{ id: 'bot-gm', name: '总经理', agent: 'claude', specialty: '统筹' }], unreachable: [] }
    }
    if (key === 'project list --json') return { projects: [] }
    if (key === 'agent list --json') {
      return { agents: [], truncated: false, hostScope: { hostIds: ['local'], omittedHostIds: [] } }
    }
    if (key === 'worktree ps --json') {
      return { worktrees: [], truncated: false, totalCount: 0, hostScope: { hostIds: ['local'], omittedHostIds: [] } }
    }
    if (effective[0] === 'bot' && effective[1] === 'chats') return { chats: [] }
    throw new Error(`unexpected orca args: ${key}`)
  }
  const promise = collectSnapshot({
    mode: 'auto',
    environment: 'env-wait',
    budgetMs: 400,
    concurrency: 1,
    now: () => 1,
    run
  })
  await waitUntil(() => observed.length === 1)
  await new Promise((resolve) => setTimeout(resolve, 120))
  gate.resolve()
  const snapshot = await promise
  assert.equal(snapshot.source, 'live')
  const later = observed.filter((item) => item.key !== 'orchestration worker-list --full --json')
  assert.ok(later.length > 0)
  assert.ok(later.every((item) => item.timeoutMs > 0 && item.timeoutMs < 400))
})

test('collectSnapshot keeps concurrent calls for different environments isolated', async () => {
  const callsByEnv = { 'env-x': [], 'env-y': [] }
  const runFor = (environment, botName) => async (args) => {
    const scoped = args[0] === '--environment' ? args.slice(2) : args
    const key = scoped.join(' ')
    if (args[0] === '--environment') callsByEnv[environment].push(scoped.join(' '))
    await new Promise((resolve) => setTimeout(resolve, 10))
    if (key === 'bot list --json') {
      return {
        bots: [{ id: `bot-${environment}`, name: botName, agent: 'claude', specialty: '统筹' }],
        unreachable: []
      }
    }
    if (key === 'project list --json') return { projects: [] }
    if (key === 'agent list --json') {
      return { agents: [], truncated: false, hostScope: { hostIds: ['local'], omittedHostIds: [] } }
    }
    if (key === 'worktree ps --json') {
      return {
        worktrees: [],
        truncated: false,
        totalCount: 0,
        hostScope: { hostIds: ['local'], omittedHostIds: [] }
      }
    }
    if (key === 'orchestration worker-list --full --json') {
      return { workers: [], scope: { source: 'all' }, page: { total: 0, hasMore: false, nextCursor: null } }
    }
    if (scoped[0] === 'bot' && scoped[1] === 'chats') return { chats: [] }
    throw new Error(`unexpected orca args: ${key}`)
  }
  const [x, y] = await Promise.all([
    collectSnapshot({ mode: 'auto', environment: 'env-x', now: () => 1, run: runFor('env-x', '经理 X') }),
    collectSnapshot({ mode: 'auto', environment: 'env-y', now: () => 2, run: runFor('env-y', '经理 Y') })
  ])
  assert.equal(x.generalManager.name, '经理 X')
  assert.equal(y.generalManager.name, '经理 Y')
  assert.ok(callsByEnv['env-x'].length > 0 && callsByEnv['env-y'].length > 0)
  assert.equal(callsByEnv['env-x'].some((call) => call.includes('经理 Y')), false)
  assert.equal(callsByEnv['env-y'].some((call) => call.includes('经理 X')), false)
})

test('collectSnapshot matches direct buildSnapshot for normalized full fixtures', async () => {
  const calls = []
  const allDispatches = dispatchesFixture()
  const run = standardRun(calls, {
    workerPages: [
      {
        workers: allDispatches.slice(0, 6),
        scope: { source: 'all' },
        page: { total: allDispatches.length, hasMore: true, nextCursor: 'cursor-2' }
      },
      {
        workers: allDispatches.slice(6),
        scope: { source: 'all' },
        page: { total: allDispatches.length, hasMore: false, nextCursor: null }
      }
    ]
  })
  const collected = await collectSnapshot({ mode: 'auto', now: () => 4242, run })
  const direct = buildSnapshot(rawFixture({ now: 4242 }))
  const normalize = (snapshot) => {
    const copy = JSON.parse(JSON.stringify(snapshot))
    copy.generatedAt = 0
    copy.notes = [...copy.notes].sort()
    return copy
  }
  assert.deepEqual(normalize(collected), normalize(direct))
})

test('office.snapshot coalesces by target and cancels shared work only after the last subscriber leaves', async () => {
  const starts = []
  const handler = createOfficeSnapshotHandler({
    now: () => 555,
    collect: async (options) => {
      const entry = { options, deferred: makeDeferred() }
      starts.push(entry)
      return await entry.deferred.promise
    }
  })
  const acA = new AbortController()
  const acB = new AbortController()
  const pA = handler({ mode: 'auto', environment: 'env-a', signal: acA.signal })
  const pB = handler({ mode: 'auto', environment: 'env-a', signal: acB.signal })
  const pOther = handler({ mode: 'auto', environment: 'env-b' })
  const pSample = handler({ mode: 'sample', environment: 'env-a' })
  await waitUntil(() => starts.length === 3)
  assert.equal(starts[0].options.environment, 'env-a')
  assert.equal(starts[0].options.mode, 'auto')
  assert.equal(starts[1].options.environment, 'env-b')
  assert.equal(starts[2].options.mode, 'sample')
  acA.abort()
  let abortError = null
  try {
    await pA
  } catch (error) {
    abortError = error
  }
  assert.ok(abortError && abortError.name === 'AbortError')
  assert.equal(starts[0].options.signal.aborted, false)
  const snapB = { source: 'live', projects: [], tag: 'b' }
  starts[0].deferred.resolve(snapB)
  assert.deepEqual(await pB, snapB)
  const snapOther = { source: 'live', projects: [], tag: 'other' }
  const snapSample = { source: 'sample', projects: [], tag: 'sample' }
  starts[1].deferred.resolve(snapOther)
  starts[2].deferred.resolve(snapSample)
  assert.deepEqual(await pOther, snapOther)
  assert.deepEqual(await pSample, snapSample)

  const acC = new AbortController()
  const acD = new AbortController()
  const pC = handler({ mode: 'auto', environment: 'env-a', signal: acC.signal })
  const pD = handler({ mode: 'auto', environment: 'env-a', signal: acD.signal })
  await waitUntil(() => starts.length === 4)
  acC.abort()
  await Promise.allSettled([pC])
  assert.equal(starts[3].options.signal.aborted, false)
  acD.abort()
  await Promise.allSettled([pD])
  assert.equal(starts[3].options.signal.aborted, true)

  const pNew1 = handler({ mode: 'auto', environment: 'env-a' })
  await waitUntil(() => starts.length === 5)
  const pNew2 = handler({ mode: 'auto', environment: 'env-a' })
  assert.equal(starts.length, 5)
  starts[3].deferred.resolve({ source: 'error', projects: [], tag: 'old-late' })
  const newSnapshot = { source: 'live', projects: [], tag: 'new' }
  starts[4].deferred.resolve(newSnapshot)
  assert.deepEqual(await pNew1, newSnapshot)
  assert.deepEqual(await pNew2, newSnapshot)
})

test('runOrcaJson reaps descendant processes when a call times out', async () => {
  const pidFile = path.join(os.tmpdir(), `orca-descendant-${process.pid}-${Date.now()}.pid`)
  const childScript = [
    "const {spawn}=require('child_process')",
    "const fs=require('fs')",
    "const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'})",
    `fs.writeFileSync(${JSON.stringify(pidFile)}, String(child.pid))`,
    'setInterval(()=>{},1000)'
  ].join(';')
  try {
    let timeoutError = null
    try {
      await runOrcaJson(['-e', childScript], { cli: process.execPath, timeoutMs: 180 })
    } catch (error) {
      timeoutError = error
    }
    assert.ok(timeoutError && timeoutError.code === 'timeout')
    await new Promise((resolve) => setTimeout(resolve, 250))
    const descendantPid = Number(fs.readFileSync(pidFile, 'utf8'))
    let alive = true
    try {
      process.kill(descendantPid, 0)
    } catch {
      alive = false
    }
    if (alive) {
      try {
        process.kill(descendantPid, 'SIGKILL')
      } catch {
        // Best-effort cleanup for a failed assertion.
      }
    }
    assert.equal(alive, false, `descendant ${descendantPid} should be reaped after timeout`)
  } finally {
    try {
      fs.unlinkSync(pidFile)
    } catch {
      // The file may not exist if the child failed before writing it.
    }
  }
})

test('collectSnapshot does not retry failed sources, pages or chats beyond the limit', async () => {
  const counts = new Map()
  const bump = (key) => counts.set(key, (counts.get(key) || 0) + 1)
  const run = async (args) => {
    const effective = args[0] === '--environment' ? args.slice(2) : args
    const key = effective.join(' ')
    bump(key)
    if (key === 'bot list --json') {
      return {
        bots: [
          { id: 'bot-gm', name: '总经理', agent: 'claude', specialty: '统筹' },
          { id: 'bot-m', name: '失败项目经理', agent: 'claude', specialty: '负责 project-1 交付。' }
        ],
        unreachable: []
      }
    }
    if (key === 'project list --json') return { projects: [] }
    if (key === 'agent list --json') {
      return { agents: [], truncated: false, hostScope: { hostIds: ['local'], omittedHostIds: [] } }
    }
    if (key === 'worktree ps --json') {
      return { worktrees: [], truncated: false, totalCount: 0, hostScope: { hostIds: ['local'], omittedHostIds: [] } }
    }
    if (key === 'orchestration worker-list --full --json') {
      return {
        workers: [],
        scope: { source: 'all' },
        page: { total: 0, hasMore: true, nextCursor: 'cursor-2' }
      }
    }
    if (key === 'orchestration worker-list --full --json --cursor cursor-2') {
      throw new Error('pagination denied')
    }
    if (effective[0] === 'bot' && effective[1] === 'chats') {
      const name = effective[effective.indexOf('--bot') + 1]
      if (name === '失败项目经理') throw new Error('chats denied')
      return { bot: name, chats: [] }
    }
    throw new Error(`unexpected orca args: ${key}`)
  }
  const snapshot = await collectSnapshot({ mode: 'auto', now: () => 1, run })
  assert.equal(snapshot.source, 'partial')
  assert.equal(counts.get('orchestration worker-list --full --json'), 1)
  assert.equal(counts.get('orchestration worker-list --full --json --cursor cursor-2'), 1)
  assert.equal(counts.get('bot chats --bot 失败项目经理 --all --json'), 1)
  assert.equal(counts.get('bot chats --bot 总经理 --all --json'), 1)
  assert.equal([...counts.values()].every((count) => count === 1), true)
  assert.equal(snapshot.projects.every((project) => project.totalWorkers === null), true)
  assert.ok(snapshot.notes.some((note) => note.includes('pagination denied')))
  assert.ok(snapshot.notes.some((note) => note.includes('失败项目经理')))
})

test('office.snapshot recovers after failure and does not persist completed snapshots', async () => {
  let calls = 0
  const handler = createOfficeSnapshotHandler({
    now: () => 700,
    collect: async () => {
      calls += 1
      if (calls === 1) throw new Error('first collect failed')
      return { source: 'live', projects: [], marker: calls }
    }
  })
  const failed = await handler({ mode: 'auto' })
  assert.equal(failed.source, 'error')
  assert.ok(failed.notes.some((note) => note.includes('first collect failed')))
  const second = await handler({ mode: 'auto' })
  assert.equal(calls, 2)
  assert.equal(second.source, 'live')
  assert.equal(second.marker, 2)
  const third = await handler({ mode: 'auto' })
  assert.equal(calls, 3)
  assert.equal(third.marker, 3)
})

test('office.snapshot forwards context.env to collection and coalesces by resolved environment only', async () => {
  const starts = []
  const handler = createOfficeSnapshotHandler({
    now: () => 1,
    collect: async (options) => {
      const deferred = makeDeferred()
      starts.push({ options, deferred })
      return await deferred.promise
    }
  })
  const pA = handler({ mode: 'auto' }, { env: 'env-context' })
  const pB = handler({ mode: 'auto', environment: 'env-context' })
  const pC = handler({ mode: 'auto' }, { env: 'env-other' })
  await waitUntil(() => starts.length === 2)
  assert.equal(starts.length, 2)
  assert.equal(starts[0].options.environment, 'env-context')
  assert.equal(starts[1].options.environment, 'env-other')

  const pT1 = handler({ mode: 'auto', targetId: 'target-1' })
  const pT2 = handler({ mode: 'auto', target: 'target-2' })
  const pLocal = handler({ mode: 'auto' })
  await waitUntil(() => starts.length === 3)
  await new Promise((resolve) => setTimeout(resolve, 15))
  assert.equal(
    starts.length,
    3,
    'target/targetId-only requests must not split collection because the collector does not scope by target'
  )

  starts[0].deferred.resolve({ source: 'live', projects: [], tag: 'ctx' })
  starts[1].deferred.resolve({ source: 'live', projects: [], tag: 'other' })
  starts[2].deferred.resolve({ source: 'live', projects: [], tag: 'local' })
  const [a, b, c, t1, t2, local] = await Promise.all([pA, pB, pC, pT1, pT2, pLocal])
  assert.equal(a.tag, 'ctx')
  assert.equal(b.tag, 'ctx')
  assert.equal(c.tag, 'other')
  assert.equal(t1.tag, 'local')
  assert.equal(t2.tag, 'local')
  assert.equal(local.tag, 'local')
})

test('office.snapshot honors context.signal cancellation for subscribers', async () => {
  const starts = []
  const handler = createOfficeSnapshotHandler({
    now: () => 1,
    collect: async (options) => {
      const deferred = makeDeferred()
      starts.push({ options, deferred })
      return await deferred.promise
    }
  })
  const acA = new AbortController()
  const acB = new AbortController()
  const pA = handler({ mode: 'auto' }, { signal: acA.signal })
  const pB = handler({ mode: 'auto' }, { signal: acB.signal })
  await waitUntil(() => starts.length === 1)
  assert.equal(starts[0].options.signal.aborted, false)

  acA.abort()
  let abortError = null
  try {
    await pA
  } catch (error) {
    abortError = error
  }
  assert.ok(abortError && abortError.name === 'AbortError')
  assert.equal(starts[0].options.signal.aborted, false, 'shared collection continues for remaining subscriber')

  acB.abort()
  let lastError = null
  try {
    await pB
  } catch (error) {
    lastError = error
  }
  assert.ok(lastError && lastError.name === 'AbortError')
  assert.equal(starts[0].options.signal.aborted, true, 'last context.signal subscriber cancels shared collection')
})

test('runOrcaJson reaps detached descendants after an intermediate process exits', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-reap-multi-'))
  const grandPidFile = path.join(dir, 'grand.pid')
  const middleScript = path.join(dir, 'middle.cjs')
  const topScript = path.join(dir, 'top.cjs')
  fs.writeFileSync(
    middleScript,
    [
      "const {spawn}=require('child_process')",
      "const fs=require('fs')",
      "const grand=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{detached:true,stdio:'ignore'})",
      'grand.unref()',
      `fs.writeFileSync(${JSON.stringify(grandPidFile)}, String(grand.pid))`,
      'process.exit(0)'
    ].join(';')
  )
  fs.writeFileSync(
    topScript,
    [
      "const {spawn}=require('child_process')",
      `const mid=spawn(process.execPath,[${JSON.stringify(middleScript)}],{detached:true,stdio:'ignore'})`,
      'mid.unref()',
      'setInterval(()=>{},1000)'
    ].join(';')
  )
  let grandPid = null
  try {
    let timeoutError = null
    try {
      await runOrcaJson([topScript], { cli: process.execPath, timeoutMs: 1200 })
    } catch (error) {
      timeoutError = error
    }
    assert.ok(timeoutError && timeoutError.code === 'timeout')
    await new Promise((resolve) => setTimeout(resolve, 400))
    assert.equal(fs.existsSync(grandPidFile), true, 'grandchild process should have written its pid')
    grandPid = Number(fs.readFileSync(grandPidFile, 'utf8'))
    let alive = true
    try {
      process.kill(grandPid, 0)
    } catch {
      alive = false
    }
    if (alive) {
      try {
        process.kill(grandPid, 'SIGKILL')
      } catch {
        // Best-effort cleanup for a failed assertion.
      }
    }
    assert.equal(alive, false, `detached grandchild ${grandPid} should be reaped after intermediate exit`)
  } finally {
    if (grandPid) {
      try {
        process.kill(grandPid, 'SIGKILL')
      } catch {
        // Already gone.
      }
    }
    try {
      fs.rmSync(dir, { recursive: true, force: true })
    } catch {
      // Ignore cleanup failure.
    }
  }
})

test('collectSnapshot aborts in-flight work and stops queued tasks when processing throws', async () => {
  const callLog = []
  const chatSignals = []
  const run = (args, opts) => {
    const effective = args[0] === '--environment' ? args.slice(2) : args
    const key = effective.join(' ')
    callLog.push(key)
    if (key === 'orchestration worker-list --full --json') {
      const badWorker = new Proxy(
        {},
        {
          get() {
            throw new Error('worker getter boom')
          }
        }
      )
      return Promise.resolve({
        workers: [badWorker],
        scope: { source: 'all' },
        page: { total: 1, hasMore: false, nextCursor: null }
      })
    }
    if (key === 'bot list --json') {
      return Promise.resolve({
        bots: [
          { id: 'b1', name: '经理1' },
          { id: 'b2', name: '经理2' }
        ]
      })
    }
    if (key === 'project list --json') return Promise.resolve({ projects: [] })
    if (key === 'agent list --json') {
      return Promise.resolve({ agents: [], truncated: false, hostScope: { hostIds: ['local'], omittedHostIds: [] } })
    }
    if (key === 'worktree ps --json') {
      return Promise.resolve({
        worktrees: [],
        truncated: false,
        totalCount: 0,
        hostScope: { hostIds: ['local'], omittedHostIds: [] }
      })
    }
    if (effective[0] === 'bot' && effective[1] === 'chats') {
      return new Promise((resolve, reject) => {
        const signal = opts && opts.signal
        chatSignals.push(signal)
        const onAbort = () => {
          clearTimeout(timer)
          reject(new Error('aborted'))
        }
        const timer = setTimeout(() => resolve({ chats: [] }), 30)
        if (signal) {
          if (signal.aborted) onAbort()
          else signal.addEventListener('abort', onAbort, { once: true })
        }
      })
    }
    return Promise.resolve({})
  }
  let error = null
  try {
    await collectSnapshot({
      mode: 'auto',
      environment: 'env-fail',
      concurrency: 1,
      budgetMs: 5000,
      now: () => 1,
      run
    })
  } catch (caught) {
    error = caught
  }
  assert.ok(error && /worker getter boom/.test(error.message), `expected processing error, got ${error}`)
  await new Promise((resolve) => setTimeout(resolve, 90))
  assert.equal(chatSignals.length, 1, 'queued chats must not start after the collection aborts')
  assert.ok(chatSignals[0] && chatSignals[0].aborted === true, 'in-flight work signal is aborted on cleanup')
})

test('worker failure log keeps error category and sanitized message without stack frames', async () => {
  const logs = []
  const handler = createOfficeSnapshotHandler({
    now: () => 1,
    log: (message) => logs.push(String(message)),
    collect: async () => {
      const error = new Error('CLI 调用失败')
      error.name = 'CollectError'
      error.stack =
        'CollectError: CLI 调用失败\n    at secret (/workspace/secret/path/worker.mjs:1:1)'
      throw error
    }
  })
  const snapshot = await handler({ mode: 'auto' })
  assert.equal(snapshot.source, 'error')
  assert.equal(logs.length, 1)
  assert.match(logs[0], /snapshot failed/)
  assert.match(logs[0], /CollectError/)
  assert.match(logs[0], /CLI 调用失败/)
  assert.equal(logs[0].includes('\n'), false, 'log should be single-line')
  assert.equal(logs[0].includes('worker.mjs:1:1'), false, 'log must not include stack frames')
  assert.equal(logs[0].includes('/workspace/secret'), false, 'log must not include stack paths')
})

test('collectSnapshot attaches internal rejection handling immediately while a slow source is pending', async () => {
  const scenarios = [
    {
      name: 'worker promise rejects early',
      worker: new Proxy(
        {},
        {
          get() {
            throw new Error('worker getter boom')
          }
        }
      )
    },
    {
      name: 'showsPromise rejects early',
      worker: new Proxy(
        {},
        {
          get(_target, prop) {
            if (prop === 'dispatchId' || prop === 'taskId') return 'dispatch-slow'
            if (prop === 'then') return undefined
            if (['workerState', 'state', 'projection', 'resource'].includes(String(prop))) {
              throw new Error('worker getter late boom')
            }
            return undefined
          }
        }
      )
    }
  ]
  for (const scenario of scenarios) {
    const unhandled = []
    const onUnhandled = (reason) => unhandled.push(reason)
    process.on('unhandledRejection', onUnhandled)
    try {
      const run = (args) => {
        const effective = args[0] === '--environment' ? args.slice(2) : args
        const key = effective.join(' ')
        if (key === 'orchestration worker-list --full --json') {
          return Promise.resolve({
            workers: [scenario.worker],
            scope: { source: 'all' },
            page: { total: 1, hasMore: false, nextCursor: null }
          })
        }
        if (key === 'bot list --json') {
          return new Promise((resolve) => setTimeout(() => resolve({ bots: [] }), 250))
        }
        if (key === 'project list --json') return Promise.resolve({ projects: [] })
        if (key === 'agent list --json') {
          return Promise.resolve({
            agents: [],
            truncated: false,
            hostScope: { hostIds: ['local'], omittedHostIds: [] }
          })
        }
        if (key === 'worktree ps --json') {
          return Promise.resolve({
            worktrees: [],
            truncated: false,
            totalCount: 0,
            hostScope: { hostIds: ['local'], omittedHostIds: [] }
          })
        }
        if (effective[0] === 'bot' && effective[1] === 'chats') return Promise.resolve({ chats: [] })
        return Promise.resolve({})
      }
      let error = null
      try {
        await collectSnapshot({
          mode: 'auto',
          environment: `env-slow-${scenario.name.replace(/\s+/g, '-')}`,
          concurrency: 4,
          budgetMs: 5000,
          now: () => 1,
          run
        })
      } catch (caught) {
        error = caught
      }
      assert.ok(error && /worker getter/.test(error.message), `${scenario.name}: ${error}`)
      await new Promise((resolve) => setTimeout(resolve, 350))
      assert.equal(
        unhandled.length,
        0,
        `${scenario.name}: internal rejections must be handled immediately, got ${unhandled.map(String).join('; ')}`
      )
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  }
})
