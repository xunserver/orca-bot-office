const MAX_STORED_WORKERS = 12

const WORKER_STATE_KEYS = ['working', 'blocked', 'waiting', 'idle', 'done', 'unknown']
const KNOWN_WORKER_STATES = new Set(WORKER_STATE_KEYS)
const STATE_PRIORITY = { working: 0, blocked: 1, waiting: 2, idle: 3, done: 4, unknown: 5 }

const TERMINAL_WORKER_STATES = new Set([
  'succeeded',
  'stopped',
  'failed',
  'cancelled',
  'canceled',
  'completed',
  'done',
  'error'
])
const TERMINAL_DISPATCH_STATUSES = new Set(['completed', 'failed', 'cancelled', 'canceled', 'done'])
const TERMINAL_OUTCOMES = new Set(['succeeded', 'stopped', 'failed', 'cancelled', 'canceled', 'completed', 'done'])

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
  if (state === 'working' || state === 'blocked' || state === 'waiting' || state === 'idle' || state === 'done') {
    return state
  }
  return 'unknown'
}

export function parseSessionUuid(value) {
  const text = String(value ?? '').trim().toLowerCase()
  if (!text) return null
  const match = text.match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/)
  if (!match) return null
  if (/^[0-9a-f-]{36}$/.test(text)) return match[1]
  if (/^structured:/.test(text)) return match[1]
  if (/^structured-agent-session-/.test(text)) return match[1]
  return null
}

export function isInFlightDispatch(worker) {
  if (!worker || typeof worker !== 'object') return false
  const projection = worker.projection && typeof worker.projection === 'object' ? worker.projection : null
  const terminal =
    TERMINAL_WORKER_STATES.has(worker.workerState) ||
    TERMINAL_WORKER_STATES.has(worker.state) ||
    TERMINAL_DISPATCH_STATUSES.has(worker.dispatchStatus) ||
    TERMINAL_OUTCOMES.has(worker.outcome) ||
    (projection &&
      (TERMINAL_OUTCOMES.has(projection.outcome) ||
        TERMINAL_WORKER_STATES.has(projection.stage?.worker) ||
        TERMINAL_DISPATCH_STATUSES.has(projection.stage?.dispatch)))
  if (terminal) return false
  return (
    worker.workerState === 'ready' ||
    worker.workerState === 'running' ||
    worker.state === 'ready' ||
    worker.state === 'running' ||
    worker.dispatchStatus === 'dispatched' ||
    worker.outcome === 'in_progress' ||
    (projection && projection.outcome === 'in_progress')
  )
}

export function mapDispatchState(worker) {
  if (!worker || typeof worker !== 'object') return 'unknown'
  if (worker.state === 'failed') return 'blocked'
  if (worker.state === 'succeeded') return 'done'
  const projection = worker.projection && typeof worker.projection === 'object' ? worker.projection : null
  if (projection) {
    const activity = projection.stage?.activity
    if (activity === 'working' || activity === 'blocked' || activity === 'waiting' || activity === 'idle') {
      return activity
    }
    if (projection.outcome === 'succeeded') return 'done'
    if (projection.outcome === 'failed') return 'blocked'
    if (projection.outcome === 'stopped') return 'idle'
    return 'unknown'
  }
  const inProgress =
    worker.outcome === 'in_progress' ||
    worker.workerState === 'ready' ||
    worker.state === 'ready' ||
    worker.state === 'running' ||
    worker.dispatchStatus === 'dispatched'
  if (worker.workerState && !inProgress) {
    const normalized = normalizeAgentState(worker.workerState)
    return normalized === 'unknown' ? 'unknown' : normalized
  }
  if (inProgress) {
    if (worker.liveness === 'live') return 'working'
    return 'unknown'
  }
  if (worker.state === 'stopped') return 'idle'
  if (worker.state === 'done') return 'done'
  return 'unknown'
}

export function isValidWorkerShow(show) {
  if (!show || typeof show !== 'object' || Array.isArray(show)) return false
  const dispatch = show.dispatch
  const worker = show.worker
  if (dispatch && typeof dispatch === 'object' && !Array.isArray(dispatch)) {
    if (
      'processIncarnation' in dispatch ||
      'assigneePaneKey' in dispatch ||
      'creatorDispatchId' in dispatch ||
      'depth' in dispatch
    ) {
      return true
    }
  }
  if (worker && typeof worker === 'object' && !Array.isArray(worker)) {
    if ('processIncarnation' in worker || Array.isArray(worker.effects) || 'dispatchId' in worker) {
      return true
    }
  }
  return false
}

export function extractDispatchSessionId(dispatch, workerShows = {}) {
  if (!dispatch || typeof dispatch !== 'object') return null
  const direct = dispatch._sessionId || dispatch.sessionId
  if (direct) {
    const parsed = parseSessionUuid(direct)
    if (parsed) return parsed
  }
  const endpoint = dispatch.resource?.endpointIncarnation || dispatch.projection?.resource?.endpointIncarnation
  if (endpoint) {
    const parsed = parseSessionUuid(endpoint)
    if (parsed) return parsed
  }
  if (dispatch.assigneePaneKey) {
    const parsed = parseSessionUuid(dispatch.assigneePaneKey)
    if (parsed) return parsed
  }
  const show = dispatch.dispatchId ? workerShows[dispatch.dispatchId] : null
  if (show && typeof show === 'object') {
    const fromShow =
      parseSessionUuid(show.dispatch?.processIncarnation) ||
      parseSessionUuid(show.dispatch?.assigneePaneKey) ||
      parseSessionUuid(show.worker?.processIncarnation) ||
      parseSessionUuid(show.worker?.effects?.find?.((effect) => effect && effect.kind === 'terminal' && effect.sessionId)?.sessionId)
    if (fromShow) return fromShow
  }
  return null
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
  const seenIds = new Set()
  for (const bot of list) {
    if (!bot || typeof bot !== 'object') continue
    const id = String(bot.id ?? '').trim()
    if (id) {
      if (seenIds.has(id)) continue
      seenIds.add(id)
    }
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
        botId: id || null,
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

function projectTokens(project) {
  const tokens = new Set()
  const add = (value) => {
    const text = String(value ?? '').trim().toLowerCase()
    if (text.length >= 2) tokens.add(text)
  }
  if (!project || typeof project !== 'object') return []
  add(project.id)
  add(project.displayName)
  add(project.name)
  add(project.repo)
  const provider = project.providerIdentity
  if (provider && typeof provider === 'object') {
    const providerName = String(provider.provider ?? '').toLowerCase()
    const owner = String(provider.owner ?? '').toLowerCase()
    const repo = String(provider.repo ?? '').toLowerCase()
    if (repo) add(repo)
    if (owner && repo) {
      add(`${owner}/${repo}`)
      if (providerName) add(`${providerName}:${owner}/${repo}`)
      add(`github.com/${owner}/${repo}`)
    }
  }
  const remote = project.gitRemoteIdentity
  if (remote && typeof remote === 'object') {
    add(remote.canonicalKey)
    add(remote.remoteUrl)
  }
  return [...tokens]
}

function tokenMatches(haystack, token) {
  if (!token) return false
  if (!/^[\x00-\x7f]+$/.test(token)) return haystack.includes(token)
  const pattern = new RegExp(`(^|[^a-z0-9_-])${escapeRegExp(token)}($|[^a-z0-9_/-])`)
  return pattern.test(haystack)
}

function projectIdentity(project) {
  const id = normalizeId(project?.id)
  if (id) return `id:${id}`
  const provider = project?.providerIdentity
  const owner = normalizeId(provider?.owner)
  const repo = normalizeId(provider?.repo)
  if (owner && repo) return `repo:${owner}/${repo}`
  const canonical = normalizeId(project?.gitRemoteIdentity?.canonicalKey)
  if (canonical) return `git:${canonical}`
  const display = normalizeId(project?.displayName || project?.name)
  return display ? `name:${display}` : ''
}

export function matchManagerProject(manager, projects = []) {
  if (!manager || !Array.isArray(projects) || projects.length === 0) return { project: null, ambiguous: false }
  const haystack = `${manager.managerName || ''} ${manager.bot?.name || ''} ${manager.bot?.specialty || ''}`.toLowerCase()
  const matches = new Map()
  for (let index = 0; index < projects.length; index += 1) {
    const project = projects[index]
    if (!project || typeof project !== 'object') continue
    let best = 0
    for (const token of projectTokens(project)) {
      if (token.length > best && tokenMatches(haystack, token)) best = token.length
    }
    if (best <= 0) continue
    const identity = projectIdentity(project) || `index:${index}`
    const existing = matches.get(identity)
    if (!existing || best > existing.best) matches.set(identity, { project, best })
  }
  const results = [...matches.values()]
  if (results.length === 0) return { project: null, ambiguous: false }
  if (results.length > 1) return { project: null, ambiguous: true }
  return { project: results[0].project, ambiguous: false }
}

function stateFromSessions(sessions) {
  if (!sessions.length) return 'unknown'
  const states = sessions.map((agent) => normalizeAgentState(agent?.state))
  if (states.includes('working')) return 'working'
  if (states.includes('blocked')) return 'blocked'
  if (states.includes('waiting')) return 'waiting'
  if (states.includes('done')) return 'done'
  if (states.includes('idle')) return 'idle'
  return 'unknown'
}

function latestTimestamp(values) {
  let latest = null
  for (const value of values) {
    const n = Number(value)
    if (Number.isFinite(n) && n > 0 && (latest === null || n > latest)) latest = n
  }
  return latest
}

function emptyCounts() {
  return { working: 0, blocked: 0, waiting: 0, idle: 0, done: 0, unknown: 0, total: 0 }
}

function countStates(workers) {
  const counts = emptyCounts()
  for (const worker of workers) {
    const state = KNOWN_WORKER_STATES.has(worker?.state) ? worker.state : 'unknown'
    counts[state] += 1
  }
  counts.total = workers.length
  return counts
}

function sessionName(agent) {
  return agent?.workspace || agent?.title || ''
}

function buildPerson({ name, raw, sessions, chats }) {
  const chat = chats ?? {
    total: Number(raw?.chats?.count) || 0,
    open: Number(raw?.chats?.count) || 0,
    lastActivityAt: null,
    latestTitle: null
  }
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

function asArray(value) {
  return Array.isArray(value) ? value : []
}

function normalizeId(value) {
  return String(value ?? '').trim().toLowerCase()
}

function formatReasonSummary(reasons) {
  const counts = new Map()
  for (const reason of reasons) counts.set(reason, (counts.get(reason) || 0) + 1)
  return [...counts.entries()].map(([reason, count]) => `${reason}×${count}`).join('、')
}

function makeWorker({ dispatch, dispatchId, sessionId, parentSessionId, parentPaneKey, title, state, agent, liveness, updatedAt }) {
  return {
    id: `worker:${sessionId || dispatchId}`,
    dispatchId,
    dispatchIds: [dispatchId],
    sessionId: sessionId || null,
    parentSessionId: parentSessionId || null,
    parentPaneKey: parentPaneKey || null,
    title,
    role: detectRole(title),
    state: KNOWN_WORKER_STATES.has(state) ? state : 'unknown',
    agent: agent || null,
    liveness: liveness || null,
    updatedAt: Number.isFinite(updatedAt) && updatedAt > 0 ? updatedAt : null,
    kind: 'dispatch',
    sample: false
  }
}

function sortWorkers(workers) {
  return [...workers].sort((a, b) => {
    const diff = (STATE_PRIORITY[a.state] ?? 9) - (STATE_PRIORITY[b.state] ?? 9)
    if (diff !== 0) return diff
    return String(a.title || '').localeCompare(String(b.title || ''))
  })
}

export function classifyDispatchHost(dispatch, hostIds = ['local']) {
  const hostSet =
    hostIds instanceof Set
      ? hostIds
      : new Set((Array.isArray(hostIds) ? hostIds : ['local']).map((id) => String(id).toLowerCase()))
  const projection = dispatch?.projection && typeof dispatch.projection === 'object' ? dispatch.projection : null
  const host = projection?.host ?? dispatch?.host
  if (host === undefined || host === null || host === '') return 'missing'
  if (typeof host === 'object') {
    const kind = host.kind === undefined || host.kind === null ? '' : String(host.kind).trim().toLowerCase()
    const id = host.id === undefined || host.id === null ? '' : String(host.id).trim().toLowerCase()
    if (!kind && !id) return 'missing'
    if (kind && kind !== 'local') return 'remote'
    if (id && !hostSet.has(id)) return 'remote'
    return 'local'
  }
  if (typeof host === 'string') {
    const value = host.trim().toLowerCase()
    if (!value) return 'missing'
    return value === 'local' || hostSet.has(value) ? 'local' : 'remote'
  }
  return 'missing'
}

export function buildErrorSnapshot({ now = Date.now(), mode = 'live', message, notes = [] } = {}) {
  const detail = clip(message || 'Orca 数据读取失败', 200)
  const finalNotes = [...new Set([...asArray(notes).filter(Boolean).map(String), `读取失败：${clip(detail, 160)}`])]
  return {
    schemaVersion: 2,
    generatedAt: Number(now) || Date.now(),
    source: 'error',
    mode: mode === 'sample' ? 'sample' : 'live',
    error: detail,
    notes: finalNotes,
    generalManager: null,
    projects: [],
    helpers: [],
    extras: [],
    unattributed: [],
    totals: {
      projects: 0,
      managers: 0,
      workers: null,
      working: null,
      blocked: null,
      waiting: null,
      idle: null,
      done: null,
      unknown: null,
      helpers: 0,
      extras: 0,
      unattributed: 0
    }
  }
}

export function buildSnapshot(raw = {}) {
  const now = Number(raw.now) || Date.now()
  if (raw.botListFailed) {
    return buildErrorSnapshot({
      now,
      mode: raw.mode,
      message: raw.botListError || 'bot list 不可用',
      notes: raw.notes
    })
  }

  const notes = asArray(raw.notes).filter(Boolean).map(String)
  const bots = asArray(raw.bots).filter((b) => b && typeof b === 'object')
  const projectList = asArray(raw.projectList).filter((p) => p && typeof p === 'object')
  const agents = asArray(raw.agents).filter((a) => a && typeof a === 'object')
  const dispatches = asArray(raw.dispatches).filter((w) => w && typeof w === 'object')
  const chatsByBot = raw.chatsByBot && typeof raw.chatsByBot === 'object' ? raw.chatsByBot : {}
  const failedChatBots = new Set(asArray(raw.failedChatBots).map(String))
  const projectListFailed = Boolean(raw.projectListFailed)
  const botsIncomplete = Boolean(raw.botsIncomplete)
  const agentsFailed = Boolean(raw.agentsFailed)
  const agentsTruncated = Boolean(raw.agentsTruncated)
  const agentsOmitted = Boolean(raw.agentsOmitted)
  const worktrees = asArray(raw.worktrees).filter((w) => w && typeof w === 'object')
  const worktreesAvailable = Array.isArray(raw.worktrees)
  const worktreesUsable =
    worktreesAvailable && !raw.worktreesIncomplete && !raw.worktreesTruncated
  const workersIncomplete = Boolean(raw.workersIncomplete)
  const rawWorkerShows =
    raw.workerShows && typeof raw.workerShows === 'object' && !Array.isArray(raw.workerShows)
      ? raw.workerShows
      : {}
  const workerShows = {}
  let invalidShowEntries = 0
  for (const [dispatchId, show] of Object.entries(rawWorkerShows)) {
    if (isValidWorkerShow(show)) workerShows[dispatchId] = show
    else invalidShowEntries += 1
  }
  const showFailures = Math.max(0, Number(raw.showFailures) || 0) + invalidShowEntries
  const showsTruncated = Boolean(raw.showsTruncated)
  const showIncomplete = showFailures > 0 || showsTruncated
  const hostIds = new Set((asArray(raw.hostIds).length ? raw.hostIds : ['local']).map((id) => String(id).toLowerCase()))

  let partial =
    Boolean(raw.partial) ||
    raw.source === 'partial' ||
    botsIncomplete ||
    projectListFailed ||
    agentsFailed ||
    agentsTruncated ||
    agentsOmitted ||
    !worktreesUsable ||
    workersIncomplete ||
    showIncomplete ||
    failedChatBots.size > 0

  const pushNote = (text) => {
    const cleaned = String(text ?? '').trim()
    if (cleaned && !notes.includes(cleaned)) notes.push(cleaned)
  }
  const hasNoteFragment = (fragment) => notes.some((note) => note.includes(fragment))

  if (bots.length === 0) pushNote('bot 列表为空')
  if (botsIncomplete && !hasNoteFragment('不可达')) pushNote('bot list 存在不可达来源，数据范围不完整')
  if (projectListFailed) pushNote('project list 不可用，无法匹配项目信息')
  if (projectList.length === 0 && !projectListFailed) pushNote('项目列表为空')
  if (agentsFailed) pushNote('agent list 不可用，角色状态标为 unknown')
  if (agentsTruncated) pushNote('agent list 结果被截断，部分角色状态可能缺失')
  if (agentsOmitted && !hasNoteFragment('省略了宿主')) pushNote('agent list 省略了部分宿主，部分角色状态可能缺失')
  if (!worktreesUsable && !hasNoteFragment('worktree ps')) {
    pushNote('worktree ps 不可用或被截断，无法确认 worker 直接归属')
  }
  if (workersIncomplete && !hasNoteFragment('worker-list')) {
    pushNote('worker-list 结果不完整，人数不可核定')
  }
  if (showIncomplete && !hasNoteFragment('详情')) {
    pushNote(
      showsTruncated
        ? '在途 worker 详情查询被截断，人数不可核定'
        : `${showFailures} 个在途 worker 详情获取失败，人数不可核定`
    )
  }

  const { gm, managers, others } = classifyBots(bots)
  const nameCounts = new Map()
  for (const bot of bots) {
    const name = String(bot.name ?? '').trim()
    if (name) nameCounts.set(name, (nameCounts.get(name) || 0) + 1)
  }
  const duplicateNames = new Set([...nameCounts.entries()].filter(([, count]) => count > 1).map(([name]) => name))
  if (duplicateNames.size > 0) pushNote(`存在重名 bot：${[...duplicateNames].join('、')}，相关归属不明`)

  if (!gm && bots.length > 0) pushNote('未发现总经理 bot')
  if (managers.length === 0 && bots.length > 0) pushNote('未发现项目经理 bot')

  const allBotNames = [...new Set(bots.map((bot) => String(bot.name ?? '').trim()).filter(Boolean))]
  const chatIdsByBot = new Map()
  const botChatsKnown = new Map()
  for (const name of allBotNames) {
    const result = Object.prototype.hasOwnProperty.call(chatsByBot, name) ? chatsByBot[name] : null
    const failed = failedChatBots.has(name)
    if (!failed && result && typeof result === 'object' && Array.isArray(result.chats)) {
      botChatsKnown.set(name, true)
      const ids = result.chats
        .filter((chat) => chat && typeof chat === 'object')
        .map((chat) => normalizeId(chat.id))
        .filter(Boolean)
      chatIdsByBot.set(name, new Set(ids))
    } else {
      botChatsKnown.set(name, false)
      chatIdsByBot.set(name, new Set())
      if (!failed) {
        pushNote(`${name} 的 chats 不可用`)
        partial = true
      }
    }
  }

  const managerNameSet = new Set(managers.map((m) => m.managerName))
  const chatOwner = new Map()
  for (const name of allBotNames) {
    const kind = gm && String(gm.name ?? '').trim() === name ? 'gm' : managerNameSet.has(name) ? 'manager' : 'other'
    const bot = kind === 'gm' ? gm : managers.find((m) => m.managerName === name)?.bot
    for (const chatId of chatIdsByBot.get(name) || []) {
      if (chatOwner.has(chatId)) {
        chatOwner.get(chatId).ambiguous = true
        pushNote(`chat ${chatId.slice(0, 8)} 同时属于多个 bot，归属不明`)
        partial = true
      } else {
        chatOwner.set(chatId, { kind, name, bot, ambiguous: duplicateNames.has(name) })
      }
    }
  }

  let localAgents = []
  let excludedRemoteAgents = 0
  for (const agent of agents) {
    if (agent.hostId && !hostIds.has(String(agent.hostId).toLowerCase())) {
      excludedRemoteAgents += 1
      continue
    }
    localAgents.push(agent)
  }
  if (excludedRemoteAgents > 0) pushNote(`已排除 ${excludedRemoteAgents} 条非当前宿主 agent 记录`)

  const agentsBySession = new Map()
  for (const agent of localAgents) {
    const sid = normalizeId(agent.orcaSessionId)
    if (sid && !agentsBySession.has(sid)) agentsBySession.set(sid, agent)
  }

  const localWorktrees = []
  let excludedRemoteWorktrees = 0
  for (const worktree of worktrees) {
    if (worktree.hostId && !hostIds.has(String(worktree.hostId).toLowerCase())) {
      excludedRemoteWorktrees += 1
      continue
    }
    localWorktrees.push(worktree)
  }
  if (excludedRemoteWorktrees > 0) pushNote(`已排除 ${excludedRemoteWorktrees} 条非当前宿主工作区记录`)

  const worktreeAgents = new Map()
  if (worktreesUsable) {
    for (const worktree of localWorktrees) {
      const worktreeBot = worktree.bot ? String(worktree.bot) : null
      for (const agent of asArray(worktree.agents)) {
        if (!agent || typeof agent !== 'object') continue
        const sid = normalizeId(agent.orcaSessionId) || parseSessionUuid(agent.paneKey)
        if (!sid) continue
        const entry = {
          agent,
          parentPaneKey: agent.parentPaneKey ? String(agent.parentPaneKey) : null,
          parentSessionId: parseSessionUuid(agent.parentPaneKey),
          worktreeBot,
          worktreeId: worktree.worktreeId || null,
          state: agent.state || null,
          taskTitle: agent.taskTitle || null,
          updatedAt: Number(agent.updatedAt) || null,
          conflict: false
        }
        if (worktreeAgents.has(sid)) {
          worktreeAgents.get(sid).conflict = true
          pushNote(`会话 ${sid.slice(0, 8)} 出现在多个工作区，归属不明`)
          partial = true
        } else {
          worktreeAgents.set(sid, entry)
        }
      }
    }
  }

  const localDispatches = []
  const missingHostDispatches = new Set()
  let excludedRemoteDispatches = 0
  let missingHostCount = 0
  for (const dispatch of dispatches) {
    const hostStatus = classifyDispatchHost(dispatch, hostIds)
    if (hostStatus === 'remote') {
      excludedRemoteDispatches += 1
      continue
    }
    if (!isInFlightDispatch(dispatch)) continue
    if (hostStatus === 'missing') {
      missingHostCount += 1
      missingHostDispatches.add(dispatch)
    }
    localDispatches.push(dispatch)
  }
  if (excludedRemoteDispatches > 0) pushNote(`已排除 ${excludedRemoteDispatches} 条非当前宿主 worker 记录`)
  if (missingHostCount > 0) {
    partial = true
    pushNote(`有 ${missingHostCount} 条在途 worker 缺少宿主信息，未按当前宿主归属`)
  }

  const dispatchSessions = new Map()
  const workerSessionSet = new Set()
  for (const dispatch of localDispatches) {
    const sessionId = extractDispatchSessionId(dispatch, workerShows)
    dispatchSessions.set(dispatch, sessionId)
    if (sessionId) workerSessionSet.add(sessionId)
  }

  const resolveAttribution = (dispatch, sessionId, dispatchId) => {
    const show = dispatchId ? workerShows[dispatchId] : null
    if (missingHostDispatches.has(dispatch)) return { kind: 'unattributed', reason: 'missing host' }
    if (dispatch.projection?.parent) return { kind: 'unattributed', reason: 'indirect dispatch' }
    if (show?.dispatch?.creatorDispatchId) return { kind: 'unattributed', reason: 'indirect dispatch' }
    if (Number(show?.dispatch?.depth) > 1) return { kind: 'unattributed', reason: 'indirect dispatch' }
    if (!worktreesUsable) return { kind: 'unattributed', reason: 'worktree ps unavailable' }
    if (!sessionId) return { kind: 'unattributed', reason: 'missing session id' }
    const entry = worktreeAgents.get(sessionId)
    if (!entry) return { kind: 'unattributed', reason: 'session not found in worktree ps' }
    if (entry.conflict) return { kind: 'unattributed', reason: 'attribution conflict' }
    if (!entry.parentSessionId) return { kind: 'unattributed', reason: 'no parent session' }
    const owner = chatOwner.get(entry.parentSessionId)
    if (!owner) {
      if (workerSessionSet.has(entry.parentSessionId)) {
        return { kind: 'unattributed', reason: 'indirect parent worker' }
      }
      return { kind: 'unattributed', reason: 'unknown parent session' }
    }
    if (owner.ambiguous) return { kind: 'unattributed', reason: 'ambiguous parent chat' }
    if (owner.kind === 'manager') {
      if (entry.worktreeBot && entry.worktreeBot !== owner.name) {
        return { kind: 'unattributed', reason: 'worktree bot conflict' }
      }
      if (!managerNameSet.has(owner.name)) return { kind: 'unattributed', reason: 'attribution conflict' }
      return { kind: 'manager', managerName: owner.name }
    }
    if (owner.kind === 'gm') {
      if (!gm) return { kind: 'unattributed', reason: 'attribution conflict' }
      if (entry.worktreeBot && entry.worktreeBot !== owner.name) {
        return { kind: 'unattributed', reason: 'worktree bot conflict' }
      }
      return { kind: 'helper', name: owner.name }
    }
    return { kind: 'unattributed', reason: 'other bot parent' }
  }

  const people = new Map()
  for (const dispatch of localDispatches) {
    const dispatchId = String(dispatch.dispatchId || dispatch.taskId || '').trim()
    const sessionId = dispatchSessions.get(dispatch) || null
    const entry = sessionId && worktreesUsable ? worktreeAgents.get(sessionId) : null
    const agentRecord = sessionId ? agentsBySession.get(sessionId) : null
    const projection = dispatch.projection && typeof dispatch.projection === 'object' ? dispatch.projection : null
    let state = mapDispatchState(dispatch)
    if (state === 'unknown') {
      const candidates = [agentRecord?.state, entry?.state].map((value) => normalizeAgentState(value))
      const found = candidates.find((value) => value === 'working' || value === 'blocked' || value === 'waiting' || value === 'idle')
      if (found) state = found
    }
    const workspacePath = String(
      projection?.workspace?.id || dispatch.resource?.worktreeId || dispatch.workspace || ''
    )
    const pathBase = workspacePath.split('::').pop().split('/').filter(Boolean).pop() || ''
    const rawTitle =
      entry?.taskTitle ||
      entry?.agent?.taskTitle ||
      agentRecord?.title ||
      pathBase ||
      (dispatchId ? `worker ${dispatchId.slice(-4)}` : 'worker')
    const title = clip(rawTitle, 70)
    const providerId =
      (projection?.provider && typeof projection.provider === 'object' ? projection.provider.id : projection?.provider) ||
      dispatch.provider ||
      entry?.agent?.agentType ||
      agentRecord?.agent ||
      (typeof dispatch.agent === 'string' ? dispatch.agent.split('/')[0] : null) ||
      null
    const liveness =
      projection?.liveness?.verdict ||
      dispatch.liveness ||
      (entry?.state === 'working' || agentRecord?.state === 'working' ? 'live' : null)
    const updatedAt =
      entry?.updatedAt ||
      Number(agentRecord?.updatedAt) ||
      Number(projection?.evidence?.lastObservedAt) ||
      Number(projection?.liveness?.observedAt) ||
      null
    const worker = makeWorker({
      dispatch,
      dispatchId: dispatchId || `anonymous-${people.size + 1}`,
      sessionId,
      parentSessionId: entry?.parentSessionId || null,
      parentPaneKey: entry?.parentPaneKey || null,
      title,
      state,
      agent: providerId ? String(providerId) : null,
      liveness: liveness ? String(liveness) : null,
      updatedAt
    })
    const attribution = resolveAttribution(dispatch, sessionId, worker.dispatchId)
    const personKey = sessionId ? `session:${sessionId}` : `dispatch:${worker.dispatchId}`
    if (!people.has(personKey)) {
      people.set(personKey, { worker, attribution, dispatchIds: [worker.dispatchId] })
      continue
    }
    const existing = people.get(personKey)
    if (!existing.dispatchIds.includes(worker.dispatchId)) existing.dispatchIds.push(worker.dispatchId)
    existing.worker.dispatchIds = existing.dispatchIds
    if (
      existing.worker.state === 'unknown' &&
      worker.state !== 'unknown'
    ) {
      existing.worker.state = worker.state
    } else if (
      state !== 'unknown' &&
      (STATE_PRIORITY[worker.state] ?? 9) < (STATE_PRIORITY[existing.worker.state] ?? 9)
    ) {
      existing.worker.state = worker.state
    }
    if (!existing.worker.title || existing.worker.title === `worker ${worker.dispatchId.slice(-4)}`) {
      existing.worker.title = worker.title
      existing.worker.role = worker.role
    }
    if (!existing.worker.parentSessionId && worker.parentSessionId) {
      existing.worker.parentSessionId = worker.parentSessionId
      existing.worker.parentPaneKey = worker.parentPaneKey
    }
    if (!existing.worker.agent && worker.agent) existing.worker.agent = worker.agent
    if (!existing.worker.liveness && worker.liveness) existing.worker.liveness = worker.liveness
    if (!existing.worker.updatedAt || (worker.updatedAt && worker.updatedAt > existing.worker.updatedAt)) {
      existing.worker.updatedAt = worker.updatedAt
    }
    const targetKey = (value) =>
      value.kind === 'manager'
        ? `manager:${value.managerName}`
        : value.kind === 'helper'
          ? `helper:${value.name}`
          : `unattributed:${value.reason}`
    if (
      existing.attribution.kind !== 'unattributed' &&
      attribution.kind !== 'unattributed' &&
      targetKey(existing.attribution) !== targetKey(attribution)
    ) {
      existing.attribution = { kind: 'unattributed', reason: 'attribution conflict' }
    } else if (existing.attribution.kind === 'unattributed' && attribution.kind !== 'unattributed') {
      existing.attribution = attribution
    }
  }

  const mergedCount = [...people.values()].reduce((sum, person) => sum + Math.max(0, person.dispatchIds.length - 1), 0)
  if (mergedCount > 0) pushNote(`已合并 ${mergedCount} 条同一会话的在途派发`)

  const managerWorkers = new Map(managers.map((manager) => [manager.managerName, []]))
  const helperWorkers = []
  const unattributedWorkers = []
  for (const person of people.values()) {
    const worker = { ...person.worker, dispatchIds: [...person.dispatchIds] }
    if (person.attribution.kind === 'manager') {
      const list = managerWorkers.get(person.attribution.managerName)
      if (list) list.push(worker)
      else unattributedWorkers.push({ ...worker, reason: 'attribution conflict' })
    } else if (person.attribution.kind === 'helper') {
      helperWorkers.push(worker)
    } else {
      unattributedWorkers.push({ ...worker, reason: person.attribution.reason })
    }
  }
  if (unattributedWorkers.length > 0) {
    pushNote(
      `有 ${unattributedWorkers.length} 位在途 worker 无法确认直接归属，未计入各办公室（${formatReasonSummary(
        unattributedWorkers.map((worker) => worker.reason || 'unknown')
      )}）`
    )
  }

  const matchByManager = new Map()
  if (!projectListFailed) {
    for (const manager of managers) {
      matchByManager.set(manager.managerName, matchManagerProject(manager, projectList))
    }
    for (const manager of managers) {
      const result = matchByManager.get(manager.managerName)
      if (result?.ambiguous) {
        pushNote(`${manager.managerName} 匹配到多个项目，项目归属不明`)
      } else if (result && !result.project && projectList.length > 0) {
        pushNote(`${manager.managerName} 未匹配到项目元数据（project list 无对应项）`)
      }
    }
  }

  const collectSessions = (name) => {
    const chatIds = chatIdsByBot.get(name) || new Set()
    return localAgents.filter((agent) => {
      const sid = normalizeId(agent.orcaSessionId)
      if (sid && chatIds.has(sid)) return true
      return sessionName(agent) === name || agent.title === name
    })
  }

  const projects = managers.map((manager, index) => {
    const name = manager.managerName
    const botId = manager.botId || String(manager.bot?.id ?? '').trim() || null
    const matched = matchByManager.get(name) || { project: null, ambiguous: false }
    const project = matched.project || null
    const chatsResult = chatsByBot[name]
    const chats =
      botChatsKnown.get(name) && chatsResult && typeof chatsResult === 'object'
        ? summarizeChats(chatsResult)
        : undefined
    const managerPerson = buildPerson({
      name,
      raw: manager.bot,
      sessions: collectSessions(name),
      chats
    })
    const aliases = new Set(manager.aliases)
    if (project) {
      for (const value of [project.id, project.displayName, project.providerIdentity?.repo]) {
        const cleaned = String(value ?? '').trim().toLowerCase()
        if (cleaned.length >= 2 && cleaned.length <= 48) aliases.add(cleaned)
      }
    }
    let countUnknownReason = null
    if (botsIncomplete) countUnknownReason = 'bot list 存在不可达来源'
    else if (workersIncomplete) countUnknownReason = 'worker-list 结果不完整'
    else if (!worktreesUsable) countUnknownReason = 'worktree ps 不可用或被截断'
    else if (showIncomplete) countUnknownReason = 'worker-show 详情获取失败或截断，归属不完整'
    else if (missingHostCount > 0) countUnknownReason = '存在缺少宿主信息的在途 worker'
    else if (failedChatBots.has(name) || !botChatsKnown.get(name)) countUnknownReason = 'chats 不可用'
    else if (duplicateNames.has(name)) countUnknownReason = 'bot 重名，归属不明'
    if (countUnknownReason) {
      partial = true
      pushNote(`${name} 的 worker 人数不可核定：${countUnknownReason}`)
    }
    const allWorkers = sortWorkers(managerWorkers.get(name) || [])
    const counts = countStates(allWorkers)
    const stored = allWorkers.slice(0, MAX_STORED_WORKERS)
    const known = !countUnknownReason
    return {
      id: botId ? `bot:${botId}` : `manager:${name}`,
      botId,
      name: manager.projectName,
      managerName: name,
      projectId: project ? String(project.id) : null,
      projectName: project ? String(project.displayName || project.name || project.id) : null,
      repo: project
        ? String(
            project.providerIdentity?.repo ||
              (project.kind === 'folder' ? project.displayName : project.displayName) ||
              ''
          ) || null
        : null,
      aliases: [...aliases],
      manager: managerPerson,
      workers: stored,
      totalWorkers: known ? counts.total : null,
      overflow: known ? Math.max(0, counts.total - stored.length) : null,
      counts: known ? counts : null,
      countsError: known ? null : countUnknownReason,
      sample: false
    }
  })

  let generalManager = null
  if (gm) {
    const gmName = String(gm.name ?? '').trim()
    const gmChatsResult = chatsByBot[gmName]
    const gmChats =
      botChatsKnown.get(gmName) && gmChatsResult && typeof gmChatsResult === 'object'
        ? summarizeChats(gmChatsResult)
        : undefined
    generalManager = buildPerson({
      name: gmName,
      raw: gm,
      sessions: collectSessions(gmName),
      chats: gmChats
    })
  }

  const extras = others.map((bot) => {
    const name = String(bot.name ?? '').trim()
    const chatsResult = chatsByBot[name]
    const chats =
      botChatsKnown.get(name) && chatsResult && typeof chatsResult === 'object'
        ? summarizeChats(chatsResult)
        : undefined
    return buildPerson({ name, raw: bot, sessions: collectSessions(name), chats })
  })

  const helpers = sortWorkers(helperWorkers)
  const unattributed = sortWorkers(unattributedWorkers)

  const allCountsKnown = projects.every((project) => project.counts !== null)
  const totals = {
    projects: projects.length,
    managers: projects.length,
    workers: null,
    working: null,
    blocked: null,
    waiting: null,
    idle: null,
    done: null,
    unknown: null,
    helpers: helpers.length,
    extras: extras.length,
    unattributed: unattributed.length
  }
  if (allCountsKnown) {
    totals.workers = projects.reduce((sum, project) => sum + project.totalWorkers, 0)
    for (const key of WORKER_STATE_KEYS) {
      totals[key] = projects.reduce((sum, project) => sum + (project.counts[key] || 0), 0)
    }
  }

  const finalNotes = [...new Set(notes.filter(Boolean).map(String))]
  return {
    schemaVersion: 2,
    generatedAt: now,
    source: partial ? 'partial' : 'live',
    mode: raw.mode === 'sample' ? 'sample' : 'live',
    error: raw.error ? String(raw.error) : null,
    notes: finalNotes,
    generalManager,
    projects,
    helpers,
    extras,
    unattributed,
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

function sampleProject(index, projectName, managerState, managerLastActivityAt, workers) {
  const managerName = `${projectName} 项目经理`
  const counts = countStates(workers)
  return {
    id: `project-${index + 1}`,
    botId: null,
    name: projectName,
    managerName,
    projectId: null,
    projectName,
    repo: null,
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
    countsError: null,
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
      ]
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
      ]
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
      ]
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
    unknown: 0,
    helpers: 1,
    extras: 1,
    unattributed: 0
  }

  return {
    schemaVersion: 2,
    generatedAt: now,
    source: 'sample',
    mode: 'sample',
    error: null,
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
    unattributed: [],
    totals
  }
}
