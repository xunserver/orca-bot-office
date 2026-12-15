const MAX_STORED_WORKERS = 12

const STATE_PRIORITY = { working: 0, blocked: 1, waiting: 2, idle: 3, done: 4 }

const ROLE_PATTERNS = [
  ['review', /评审|review|验收/i],
  ['test', /测试|test|qa|回归/i],
  ['plan', /规划|架构|设计|plan|architect/i],
  ['dev', /开发|worker|实现|代码|dev|code/i]
]

export function clip(value, max = 120) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim()
  if (text.length <= max) return text
  return `${text.slice(0, Math.max(0, max - 1))}…`
}

export function detectRole(title) {
  const text = String(title ?? '')
  for (const [role, pattern] of ROLE_PATTERNS) {
    if (pattern.test(text)) return role
  }
  return 'worker'
}

export function normalizeAgentState(state) {
  if (state === 'working' || state === 'blocked' || state === 'waiting') return state
  if (state === 'done') return 'done'
  return 'idle'
}

export function mapDispatchState(worker) {
  if (!worker || typeof worker !== 'object') return 'idle'
  if (worker.state === 'failed') return 'blocked'
  if (worker.state === 'succeeded') return 'done'
  const inProgress = worker.outcome === 'in_progress' || worker.state === 'ready'
  if (inProgress && (worker.liveness === 'live' || worker.terminalState === 'active')) return 'working'
  if (worker.state === 'ready' && inProgress) return 'idle'
  return 'idle'
}

export function summarizeChats(result) {
  const chats = Array.isArray(result?.chats) ? result.chats.filter((c) => c && typeof c === 'object') : []
  let lastActivityAt = null
  let latestTitle = null
  let open = 0
  for (const chat of chats) {
    if (!chat.closed) open += 1
    const at = Number(chat.lastActivityAt)
    if (Number.isFinite(at) && at > 0 && (lastActivityAt === null || at > lastActivityAt)) {
      lastActivityAt = at
      latestTitle = clip(chat.title || '', 80) || null
    }
  }
  return { total: chats.length, open, lastActivityAt, latestTitle }
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function extractAliases(name, specialty = '') {
  const aliases = new Set()
  const add = (value) => {
    const cleaned = String(value ?? '').trim().toLowerCase()
    if (cleaned.length >= 2 && cleaned.length <= 48) aliases.add(cleaned)
  }

  const base = String(name ?? '').replace(/项目经理/g, '').replace(/\bbot\b/gi, '').trim()
  add(base)
  add(base.replace(/\s+/g, '-'))
  add(base.replace(/\s+/g, ''))

  const text = String(specialty ?? '')
  for (const match of text.matchAll(/github(?:\.com)?[:/]([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)/gi)) {
    add(match[2].replace(/[.,;:，。；：]+$/, ''))
  }
  for (const match of text.matchAll(/(?:项目名|项目标识|仓库|repo)[：:\s]+([A-Za-z0-9][A-Za-z0-9_.-]*)/gi)) {
    add(match[1])
  }
  for (const token of base.match(/[A-Za-z][A-Za-z0-9_-]{1,}/g) ?? []) add(token)
  return [...aliases]
}

export function matchProject(text, projects) {
  const haystack = String(text ?? '').toLowerCase()
  if (!haystack) return null
  const candidates = []
  for (const project of projects) {
    for (const alias of project.aliases ?? []) {
      const a = String(alias).toLowerCase()
      if (!a) continue
      let ok = false
      if (/^[\x00-\x7f]+$/.test(a)) {
        ok = new RegExp(`(^|[^a-z0-9])${escapeRegExp(a)}($|[^a-z0-9])`).test(haystack)
      } else {
        ok = haystack.includes(a)
      }
      if (ok) candidates.push({ project, length: a.length })
    }
  }
  if (candidates.length === 0) return null
  candidates.sort((a, b) => b.length - a.length)
  return candidates[0].project
}

export function classifyBots(bots = []) {
  const list = Array.isArray(bots) ? bots : []
  let gm = null
  const managers = []
  const others = []
  for (const bot of list) {
    if (!bot || typeof bot !== 'object') continue
    const name = String(bot.name ?? '').trim()
    if (!name) continue
    const specialty = String(bot.specialty ?? '')
    if (!gm && (name === '总经理' || name.includes('总经理') || (/统筹/.test(specialty) && name.includes('经理')))) {
      gm = bot
      continue
    }
    if (name.includes('项目经理')) {
      const projectName = name.replace(/项目经理/g, '').trim() || name
      managers.push({
        bot,
        managerName: name,
        projectName,
        aliases: extractAliases(projectName, specialty)
      })
      continue
    }
    others.push(bot)
  }
  return { gm, managers, others }
}

function stateFromSessions(sessions) {
  if (sessions.some((a) => normalizeAgentState(a.state) === 'working')) return 'working'
  if (sessions.some((a) => normalizeAgentState(a.state) === 'blocked')) return 'blocked'
  if (sessions.some((a) => normalizeAgentState(a.state) === 'waiting')) return 'waiting'
  return 'idle'
}

function latestTimestamp(values) {
  let latest = null
  for (const value of values) {
    const n = Number(value)
    if (Number.isFinite(n) && n > 0 && (latest === null || n > latest)) latest = n
  }
  return latest
}

function countStates(workers) {
  const counts = { working: 0, blocked: 0, waiting: 0, idle: 0, done: 0, total: workers.length }
  for (const worker of workers) {
    if (worker.state in counts) counts[worker.state] += 1
    else counts.idle += 1
  }
  return counts
}

function sessionName(agent) {
  return agent?.workspace || agent?.title || ''
}

function buildPerson({ name, raw, agents, chats, notes }) {
  const sessions = agents.filter((a) => sessionName(a) === name || a?.title === name)
  const chat = chats ?? { total: 0, open: Number(raw?.chats?.count) || 0, lastActivityAt: null, latestTitle: null }
  const lastActivityAt = latestTimestamp([...sessions.map((a) => a.updatedAt), chat.lastActivityAt])
  return {
    name,
    state: stateFromSessions(sessions),
    agent: raw?.agent ? String(raw.agent) : null,
    paused: Boolean(raw?.paused),
    chats: Number(chat.open) || 0,
    totalChats: Number(chat.total) || 0,
    lastActivityAt,
    specialty: clip(raw?.specialty || '', 160),
    sample: false
  }
}

export function buildSnapshot(raw = {}) {
  const now = Number(raw.now) || Date.now()
  const bots = Array.isArray(raw.bots) ? raw.bots : []
  const agents = Array.isArray(raw.agents) ? raw.agents.filter((a) => a && typeof a === 'object') : []
  const dispatches = Array.isArray(raw.dispatches) ? raw.dispatches.filter((w) => w && typeof w === 'object') : []
  const chatsByBot = raw.chatsByBot && typeof raw.chatsByBot === 'object' ? raw.chatsByBot : {}
  const notes = Array.isArray(raw.notes) ? raw.notes.filter(Boolean).map((n) => String(n)) : []

  const { gm, managers, others } = classifyBots(bots)
  if (!gm) notes.push('未发现总经理 bot，显示占位总经理')

  const botNames = new Set()
  if (gm?.name) botNames.add(String(gm.name))
  for (const manager of managers) botNames.add(manager.managerName)
  for (const other of others) if (other?.name) botNames.add(String(other.name))

  const isBotSession = (agent) => {
    const workspace = agent?.workspace
    const title = agent?.title
    return Boolean((workspace && botNames.has(workspace)) || (title && botNames.has(title)))
  }

  const projectDefs = managers.map((manager, index) => ({
    ...manager,
    index,
    id: `project-${index + 1}`,
    specialty: String(manager.bot.specialty ?? ''),
    aliases: manager.aliases
  }))

  const projectForText = (text) => matchProject(text, projectDefs)
  const agentProject = new Map()
  for (const agent of agents) {
    if (isBotSession(agent)) continue
    const text = [agent.repo, agent.workspace, agent.worktreeId].filter(Boolean).join(' ')
    const project = projectForText(text)
    if (project) agentProject.set(agent, project.id)
  }

  const dispatchSeen = new Set()
  const dispatchRows = []
  for (const worker of dispatches) {
    const id = String(worker.dispatchId || worker.taskId || '')
    if (id && dispatchSeen.has(id)) continue
    if (id) dispatchSeen.add(id)
    const workspace = String(worker.workspace || '')
    const sep = workspace.indexOf('::')
    const path = sep >= 0 ? workspace.slice(sep + 2) : workspace
    const project = projectForText([workspace, path].join(' '))
    if (!project) continue
    const base = path.split('/').filter(Boolean).pop() || 'worker'
    const rawAgent = String(worker.agent || '')
    dispatchRows.push({
      projectId: project.id,
      entry: {
        id: `dispatch:${id || base}`,
        title: clip(base, 70),
        role: detectRole(base),
        state: mapDispatchState(worker),
        agent: rawAgent ? rawAgent.split('/')[0] : null,
        liveness: worker.liveness ? String(worker.liveness) : null,
        updatedAt: null,
        kind: 'dispatch'
      }
    })
  }

  if (dispatches.length >= 100) notes.push('worker 历史列表仅取最近 100 条 dispatch')

  const projects = projectDefs.map((def) => {
    const managerChats = chatsByBot[def.managerName]
      ? summarizeChats(chatsByBot[def.managerName])
      : undefined
    const manager = buildPerson({
      name: def.managerName,
      raw: def.bot,
      agents,
      chats: managerChats,
      notes
    })

    const agentEntries = []
    for (const agent of agents) {
      if (isBotSession(agent)) continue
      if (agentProject.get(agent) !== def.id) continue
      const title = clip(agent.title || agent.task?.title || 'worker', 70)
      agentEntries.push({
        id: `agent:${agent.orcaSessionId || agent.paneKey || title}`,
        title,
        role: detectRole(title),
        state: normalizeAgentState(agent.state),
        agent: agent.agent ? String(agent.agent) : null,
        liveness: 'live',
        updatedAt: Number(agent.updatedAt) || null,
        kind: 'agent'
      })
    }

    const projectDispatches = dispatchRows.filter((row) => row.projectId === def.id).map((row) => row.entry)
    const workingAgentCount = agentEntries.filter((w) => w.state === 'working').length
    const workingDispatchCount = projectDispatches.filter((w) => w.state === 'working').length
    let extraWorkingToAdd = Math.max(0, workingDispatchCount - workingAgentCount)

    const merged = [...agentEntries]
    for (const entry of projectDispatches) {
      if (entry.state === 'working') {
        if (extraWorkingToAdd <= 0) continue
        extraWorkingToAdd -= 1
      }
      merged.push(entry)
    }
    merged.sort((a, b) => (STATE_PRIORITY[a.state] ?? 9) - (STATE_PRIORITY[b.state] ?? 9))

    const counts = countStates(merged)
    const stored = merged.slice(0, MAX_STORED_WORKERS)
    return {
      id: def.id,
      name: def.projectName,
      managerName: def.managerName,
      aliases: def.aliases,
      manager,
      workers: stored,
      totalWorkers: counts.total,
      overflow: Math.max(0, counts.total - stored.length),
      counts,
      sample: false
    }
  })

  const gmChats = gm?.name && chatsByBot[gm.name] ? summarizeChats(chatsByBot[gm.name]) : undefined
  const generalManager = buildPerson({
    name: gm?.name ? String(gm.name) : '总经理',
    raw: gm,
    agents,
    chats: gmChats,
    notes
  })
  if (!gm) {
    generalManager.state = 'idle'
    generalManager.sample = true
  }

  const extras = others.map((bot) => {
    const name = String(bot.name)
    const chats = chatsByBot[name] ? summarizeChats(chatsByBot[name]) : undefined
    return buildPerson({ name, raw: bot, agents, chats, notes })
  })

  const helpers = []
  for (const agent of agents) {
    if (isBotSession(agent)) continue
    if (agentProject.has(agent)) continue
    const title = clip(agent.title || agent.task?.title || 'worker', 70)
    helpers.push({
      id: `helper:${agent.orcaSessionId || agent.paneKey || title}`,
      title,
      role: detectRole(title),
      state: normalizeAgentState(agent.state),
      agent: agent.agent ? String(agent.agent) : null,
      liveness: 'live',
      updatedAt: Number(agent.updatedAt) || null,
      kind: 'agent'
    })
  }
  helpers.sort((a, b) => (STATE_PRIORITY[a.state] ?? 9) - (STATE_PRIORITY[b.state] ?? 9))

  const totals = {
    projects: projects.length,
    managers: projects.length,
    workers: projects.reduce((sum, p) => sum + p.totalWorkers, 0),
    working: projects.reduce((sum, p) => sum + p.counts.working, 0),
    blocked: projects.reduce((sum, p) => sum + p.counts.blocked, 0),
    waiting: projects.reduce((sum, p) => sum + p.counts.waiting, 0),
    idle: projects.reduce((sum, p) => sum + p.counts.idle, 0),
    done: projects.reduce((sum, p) => sum + p.counts.done, 0),
    helpers: helpers.length,
    extras: extras.length
  }

  return {
    generatedAt: now,
    source: raw.source === 'partial' ? 'partial' : 'live',
    mode: raw.mode || 'live',
    notes,
    generalManager,
    helpers,
    extras,
    projects,
    totals
  }
}

function sampleWorker(id, title, state, agent = 'claude') {
  return {
    id: `sample:${id}`,
    title,
    role: detectRole(title),
    state,
    agent,
    liveness: state === 'working' ? 'live' : 'exited',
    updatedAt: null,
    kind: 'sample'
  }
}

function sampleProject(index, projectName, managerState, managerLastActivityAt, workers, now) {
  const managerName = `${projectName} 项目经理`
  const counts = countStates(workers)
  return {
    id: `project-${index + 1}`,
    name: projectName,
    managerName,
    aliases: extractAliases(projectName, ''),
    manager: {
      name: managerName,
      state: managerState,
      agent: 'claude',
      paused: false,
      chats: index === 2 ? 3 : index === 0 ? 2 : 1,
      totalChats: index === 2 ? 4 : 1,
      lastActivityAt: managerLastActivityAt,
      specialty: '示例数据：项目交付管理',
      sample: true
    },
    workers,
    totalWorkers: counts.total,
    overflow: 0,
    counts,
    sample: true
  }
}

export function buildSampleSnapshot(now = Date.now()) {
  const projects = [
    sampleProject(
      0,
      '研发平台',
      'working',
      now - 45_000,
      [
        sampleWorker('rd-1', '开发 worker · 控制面 / 数据与集成', 'working'),
        sampleWorker('rd-2', '开发 worker · 运行时 / 部署 / 安全', 'working'),
        sampleWorker('rd-3', '开发 worker · 材料 / Git 与质量', 'working'),
        sampleWorker('rd-4', '评审 worker · 架构评审', 'waiting'),
        sampleWorker('rd-5', '测试 worker · 回归测试', 'idle'),
        sampleWorker('rd-6', '开发 worker · 文档与脚本', 'done')
      ],
      now
    ),
    sampleProject(
      1,
      'xunserver',
      'idle',
      now - 2_400_000,
      [
        sampleWorker('xs-1', '开发 worker · API 同构', 'working'),
        sampleWorker('xs-2', '评审 worker · 集成评审', 'idle'),
        sampleWorker('xs-3', '测试 worker · 冒烟测试', 'idle'),
        sampleWorker('xs-4', 'ops-merge-151', 'done'),
        sampleWorker('xs-5', 'review-followup-13', 'done')
      ],
      now
    ),
    sampleProject(
      2,
      'xui',
      'working',
      now - 30_000,
      [
        sampleWorker('xui-1', '评审 worker · P4 UI 与交付', 'working'),
        sampleWorker('xui-2', '评审 worker · P4 需求验收', 'working'),
        sampleWorker('xui-3', '测试 worker · 视觉回归', 'waiting'),
        sampleWorker('xui-4', '开发 worker · DataGrid', 'idle'),
        sampleWorker('xui-5', 'xui-p3-desktop', 'done'),
        sampleWorker('xui-6', 'xui-p2-code-review', 'done')
      ],
      now
    )
  ]

  const totals = {
    projects: projects.length,
    managers: projects.length,
    workers: projects.reduce((sum, p) => sum + p.totalWorkers, 0),
    working: projects.reduce((sum, p) => sum + p.counts.working, 0),
    blocked: 0,
    waiting: projects.reduce((sum, p) => sum + p.counts.waiting, 0),
    idle: projects.reduce((sum, p) => sum + p.counts.idle, 0),
    done: projects.reduce((sum, p) => sum + p.counts.done, 0),
    helpers: 1,
    extras: 1
  }

  return {
    generatedAt: now,
    source: 'sample',
    mode: 'sample',
    notes: ['示例数据：未使用 Orca 实时状态'],
    generalManager: {
      name: '总经理',
      state: 'working',
      agent: 'claude',
      paused: false,
      chats: 1,
      totalChats: 2,
      lastActivityAt: now - 20_000,
      specialty: '统筹主人的所有项目，在立项时提议创建专属项目经理 bot',
      sample: true
    },
    helpers: [
      sampleWorker('helper-1', '专项 worker · 像素办公室插件', 'working')
    ],
    extras: [
      {
        name: '个人助理',
        state: 'idle',
        agent: 'claude',
        paused: false,
        chats: 1,
        totalChats: 1,
        lastActivityAt: now - 600_000,
        specialty: '帮忙做杂七杂八的查询、整理和信息汇总',
        sample: true
      }
    ],
    projects,
    totals
  }
}
