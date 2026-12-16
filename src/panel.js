(function () {
  'use strict'

  // 30 秒更新时限：4 秒间隔 + 12 秒请求上限，超时后 1 秒重试。
  const AUTO_POLL_GAP_MS = 4000
  const REQUEST_TIMEOUT_MS = 12000
  const TIMEOUT_RETRY_MS = 1000
  const VALID_SOURCES = new Set(['live', 'partial', 'sample', 'error'])
  const DATA_SOURCE_NOTE =
    '数据源：orca bot list · project list · agent list · worktree ps · orchestration worker-list · bot chats'

  const canvas = document.getElementById('office-canvas')
  const scene = window.BotOfficeScene.create(canvas)

  const badgeEl = document.getElementById('source-badge')
  const updatedEl = document.getElementById('updated-at')
  const refreshBtn = document.getElementById('refresh-btn')
  const autoBtn = document.getElementById('auto-btn')
  const sampleBtn = document.getElementById('sample-btn')
  const summaryEl = document.getElementById('summary')
  const notesEl = document.getElementById('data-notes')
  const loadingEl = document.getElementById('loading-note')
  const noticesEl = document.getElementById('notices')
  const sampleNoticeEl = document.getElementById('sample-notice')
  const staleNoticeEl = document.getElementById('stale-notice')
  const errorNoticeEl = document.getElementById('error-notice')
  const partialNoticeEl = document.getElementById('partial-notice')

  const state = {
    snapshot: null,
    lastLiveSnapshot: null,
    mode: 'auto',
    auto: true,
    loading: false,
    error: null,
    stale: false,
    lastLiveSuccessAt: null,
    requestSeq: 0,
    activeRequest: null,
    pollTimer: null,
    pollDueAt: null
  }

  const domCache = {
    summarySig: null,
    notesText: null,
    loadingHidden: null,
    loadingText: null,
    refreshDisabled: null,
    refreshText: null,
    autoPressed: null,
    autoText: null,
    samplePressed: null,
    sampleText: null,
    noticesHidden: null
  }

  function isObject(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
  }

  function setTextIfChanged(el, value) {
    if (!el) return
    const next = String(value)
    if (el.textContent !== next) el.textContent = next
  }

  function setAttrIfChanged(el, name, value) {
    if (!el) return
    const next = String(value)
    if (el.getAttribute(name) !== next) el.setAttribute(name, next)
  }

  function setHiddenIfChanged(el, hidden) {
    if (!el) return
    if (el.classList.contains('hidden') !== hidden) el.classList.toggle('hidden', hidden)
  }

  function makeErrorSnapshot(message, mode, notes) {
    const detail = String(message || 'Orca 数据读取失败').slice(0, 200)
    const finalNotes = []
    for (const note of Array.isArray(notes) ? notes : []) {
      if (note && !finalNotes.includes(String(note))) finalNotes.push(String(note))
    }
    const errorNote = `读取失败：${detail.slice(0, 160)}`
    if (!finalNotes.includes(errorNote)) finalNotes.push(errorNote)
    return {
      schemaVersion: 2,
      generatedAt: Date.now(),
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

  function computeTotals(snapshot) {
    const safe = isObject(snapshot) ? snapshot : null
    const projects =
      safe && Array.isArray(safe.projects) ? safe.projects.filter(isObject) : []
    const fieldTotals = safe && isObject(safe.totals) ? safe.totals : null
    const helpers = safe && Array.isArray(safe.helpers) ? safe.helpers.length : 0
    const extras = safe && Array.isArray(safe.extras) ? safe.extras.length : 0
    const unattributed =
      safe && Array.isArray(safe.unattributed) ? safe.unattributed.length : 0
    const result = {
      projects: projects.length,
      managers: projects.length,
      workers: null,
      working: null,
      blocked: null,
      waiting: null,
      idle: null,
      done: null,
      unknown: null,
      helpers,
      extras,
      unattributed
    }

    const forcedUnknown =
      !safe ||
      safe.source === 'error' ||
      (fieldTotals && fieldTotals.workers === null)
    if (forcedUnknown) return result

    let workersKnown = true
    let workerSum = 0
    for (const project of projects) {
      if (
        typeof project.totalWorkers !== 'number' ||
        !Number.isFinite(project.totalWorkers) ||
        project.totalWorkers < 0
      ) {
        workersKnown = false
        break
      }
      workerSum += project.totalWorkers
    }
    if (workersKnown) result.workers = workerSum

    const keys = ['working', 'blocked', 'waiting', 'idle', 'done', 'unknown']
    let statesKnown = true
    const sums = { working: 0, blocked: 0, waiting: 0, idle: 0, done: 0, unknown: 0 }
    for (const project of projects) {
      const counts = isObject(project.counts) ? project.counts : null
      if (!counts) {
        statesKnown = false
        break
      }
      for (const key of keys) {
        const value = counts[key]
        if (value === undefined) continue
        if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
          statesKnown = false
          break
        }
        sums[key] += value
      }
      if (!statesKnown) break
    }
    if (statesKnown) {
      for (const key of keys) {
        const fieldValue = fieldTotals ? fieldTotals[key] : undefined
        result[key] = fieldValue === null ? null : sums[key]
      }
    }
    return result
  }

  function formatTime(value) {
    if (!value) return '--:--:--'
    const date = new Date(value)
    if (Number.isNaN(date.getTime())) return '--:--:--'
    const pad = (n) => String(n).padStart(2, '0')
    return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  }

  function formatCount(value) {
    return typeof value === 'number' && Number.isFinite(value) ? value : '未知'
  }

  function chip(label, value, extraClass) {
    const el = document.createElement('span')
    el.className = `chip${extraClass ? ` ${extraClass}` : ''}`
    if (label) {
      const text = document.createElement('span')
      text.textContent = label
      el.appendChild(text)
    }
    if (value !== undefined) {
      const strong = document.createElement('strong')
      strong.textContent = String(value)
      if (value === '未知' || value === '缺少') strong.className = 'unknown-value'
      el.appendChild(strong)
    }
    return el
  }

  function dotChip(color, label, value, extraClass) {
    const el = document.createElement('span')
    el.className = `chip${extraClass ? ` ${extraClass}` : ''}`
    const dot = document.createElement('i')
    dot.className = `dot ${color}`
    el.appendChild(dot)
    const text = document.createElement('span')
    text.textContent = label
    el.appendChild(text)
    const strong = document.createElement('strong')
    strong.textContent = String(value)
    if (value === '未知') strong.className = 'unknown-value'
    el.appendChild(strong)
    return el
  }

  function summaryLoading() {
    const el = document.createElement('span')
    el.className = 'chip muted'
    el.textContent =
      state.mode === 'sample' ? '正在读取示例数据…' : '正在读取 Orca 实时状态…'
    return el
  }

  function renderSummary() {
    const snapshot = state.snapshot
    if (!snapshot) {
      const sig = `loading|${state.mode}`
      if (domCache.summarySig === sig) return
      domCache.summarySig = sig
      summaryEl.replaceChildren(summaryLoading())
      return
    }
    const totals = computeTotals(snapshot)
    const gmPresent = Boolean(snapshot.generalManager)
    const sig = [
      snapshot.source,
      state.mode === 'sample' ? 1 : 0,
      gmPresent ? 1 : 0,
      totals.projects,
      totals.managers,
      totals.workers,
      totals.working,
      totals.blocked,
      totals.waiting,
      totals.idle,
      totals.done,
      totals.unknown,
      totals.helpers,
      totals.extras,
      totals.unattributed
    ].join('|')
    if (domCache.summarySig === sig) return
    domCache.summarySig = sig
    const nodes = [
      chip('总经理', gmPresent ? 1 : '缺少', gmPresent ? '' : 'warn'),
      chip('项目经理', totals.projects),
      chip('worker', formatCount(totals.workers), totals.workers === null ? 'warn' : ''),
      dotChip('working', '工作中', formatCount(totals.working)),
      dotChip('blocked', '等待处理', formatCount(totals.blocked)),
      dotChip('waiting', '等待中', formatCount(totals.waiting)),
      dotChip('idle', '空闲', formatCount(totals.idle)),
      dotChip('unknown', '未知状态', formatCount(totals.unknown)),
      dotChip('done', '已完成', formatCount(totals.done))
    ]
    if (totals.helpers > 0) nodes.push(chip('专项 worker', totals.helpers, 'muted'))
    if (totals.extras > 0) nodes.push(chip('其他 bot', totals.extras, 'muted'))
    if (totals.unattributed > 0) {
      nodes.push(chip('未归属 worker', totals.unattributed, 'warn'))
    }
    if (snapshot.source === 'sample' || state.mode === 'sample') {
      nodes.push(chip('示例数据', '手动', 'sample'))
    }
    summaryEl.replaceChildren(...nodes)
  }

  function sourceInfo() {
    const snapshot = state.snapshot
    if (!snapshot) {
      if (state.loading && state.mode === 'sample') {
        return { label: '示例数据 · 加载中', tone: 'sample' }
      }
      return { label: '加载中…', tone: 'loading' }
    }
    const source = snapshot.source
    if (state.mode === 'sample' || source === 'sample') {
      if (state.error || source === 'error') return { label: '示例数据 · 读取失败', tone: 'sample' }
      if (source === 'sample') return { label: '示例数据 · 手动', tone: 'sample' }
      if (source === 'partial') return { label: '示例数据 · 部分实时', tone: 'sample' }
      return { label: '示例数据 · 未使用实时状态', tone: 'sample' }
    }
    if (state.stale || source === 'error') {
      return {
        label: state.lastLiveSuccessAt ? '实时读取失败 · 画面已过期' : '读取失败',
        tone: 'error'
      }
    }
    if (source === 'live') return { label: '实时数据', tone: 'live' }
    if (source === 'partial') return { label: '部分实时', tone: 'warn' }
    return { label: '来源未知', tone: 'warn' }
  }

  function updatedText() {
    const snapshot = state.snapshot
    if (!snapshot) {
      if (state.loading && state.mode === 'sample') return '正在读取示例数据…'
      return state.loading ? '正在连接 Orca…' : '尚无实时成功'
    }
    const source = snapshot.source
    if (state.mode === 'sample' || source === 'sample') {
      if (state.error || source === 'error') return '示例数据 · 读取失败'
      if (source === 'partial') return '示例数据 · 部分实时'
      return '示例数据 · 未使用实时状态'
    }
    if (state.stale || source === 'error') {
      return state.lastLiveSuccessAt
        ? `上次实时成功 ${formatTime(state.lastLiveSuccessAt)}`
        : '尚无实时成功'
    }
    if (source === 'partial') {
      return state.lastLiveSuccessAt
        ? `部分实时 · 上次完整实时 ${formatTime(state.lastLiveSuccessAt)}`
        : '部分实时 · 尚无完整实时成功'
    }
    if (state.lastLiveSuccessAt) return `更新于 ${formatTime(state.lastLiveSuccessAt)}`
    return '实时数据已更新'
  }

  function renderUpdated() {
    setTextIfChanged(updatedEl, updatedText())
  }

  function toggleNotice(el, visible, text) {
    if (!el) return false
    setHiddenIfChanged(el, !visible)
    if (visible && text !== undefined) setTextIfChanged(el, text)
    return visible
  }

  function renderNotices() {
    const snapshot = state.snapshot
    const source = snapshot && snapshot.source
    const sampleMode = state.mode === 'sample' || source === 'sample'
    const loadingSample = !snapshot && state.loading && state.mode === 'sample'
    const sampleFailed = sampleMode && (state.error || source === 'error')
    const sampleOn = toggleNotice(
      sampleNoticeEl,
      sampleMode || loadingSample,
      loadingSample
        ? '示例数据 · 手动：正在读取示例数据…（示例人数与状态不混入实时统计）'
        : sampleFailed
          ? '示例数据 · 手动：示例数据读取失败，未使用实时状态（示例人数与状态不混入实时统计）'
          : '示例数据 · 非实时画面 · 仅由手动切换进入（示例人数与状态不混入实时统计）'
    )
    const staleOn = toggleNotice(
      staleNoticeEl,
      Boolean(state.stale && state.error && state.mode !== 'sample'),
      `画面已过期：当前保留上次画面，未反映最新 Orca 状态。上次实时成功：${
        state.lastLiveSuccessAt ? formatTime(state.lastLiveSuccessAt) : '暂无'
      }`
    )
    const errorDetail =
      state.error ||
      (snapshot && snapshot.error) ||
      (snapshot && Array.isArray(snapshot.notes) && snapshot.notes[0]) ||
      ''
    const errorPrefix =
      state.mode === 'sample' ? '示例数据读取失败' : state.stale ? '实时读取失败' : '读取失败'
    const errorOn = toggleNotice(
      errorNoticeEl,
      Boolean(state.error || source === 'error'),
      errorDetail ? `${errorPrefix}：${errorDetail}` : errorPrefix
    )
    const partialNotes =
      snapshot && Array.isArray(snapshot.notes) ? snapshot.notes.filter(Boolean) : []
    const partialOn = toggleNotice(
      partialNoticeEl,
      Boolean(source === 'partial' && !state.error),
      partialNotes.length
        ? `部分实时：${partialNotes.join('；')}`
        : '部分实时：部分数据源不可用，仅展示已确认信息'
    )
    if (noticesEl && domCache.noticesHidden !== !(sampleOn || staleOn || errorOn || partialOn)) {
      domCache.noticesHidden = !(sampleOn || staleOn || errorOn || partialOn)
      noticesEl.classList.toggle('hidden', domCache.noticesHidden)
    }
  }

  function collectNotes() {
    const notes = []
    const push = (value) => {
      const text = String(value || '').trim()
      if (text && !notes.includes(text)) notes.push(text)
    }
    const snapshot = state.snapshot
    if (snapshot && Array.isArray(snapshot.notes)) {
      for (const note of snapshot.notes) push(note)
    }
    if (state.error && !notes.some((note) => note.includes(state.error))) {
      push(`${state.mode === 'sample' ? '示例数据读取失败原因' : '读取失败原因'}：${state.error}`)
    }
    if (snapshot && Array.isArray(snapshot.projects)) {
      for (const project of snapshot.projects) {
        if (isObject(project) && project.countsError) {
          const name = project.managerName || project.name || project.id || '项目经理'
          const text = `${name} 人数不可核定：${project.countsError}`
          if (!notes.some((note) => note.includes(String(project.countsError)))) push(text)
        }
      }
    }
    const totals = computeTotals(snapshot)
    if (
      totals.unattributed > 0 &&
      !notes.some((note) => note.includes('无法确认直接归属') || note.includes('未计入'))
    ) {
      push(`有 ${totals.unattributed} 位在途 worker 无法确认直接归属，未计入任何办公室或总经办专项位`)
    }
    push(DATA_SOURCE_NOTE)
    return notes
  }

  function renderChrome() {
    const snapshot = state.snapshot
    const info = sourceInfo()
    setTextIfChanged(badgeEl, info.label)
    if (badgeEl.dataset.tone !== info.tone) badgeEl.dataset.tone = info.tone
    const tooltipNotes = snapshot && Array.isArray(snapshot.notes) ? snapshot.notes.join('；') : ''
    const title = tooltipNotes || info.label
    if (badgeEl.title !== title) badgeEl.title = title
    renderUpdated()
    renderSummary()
    renderNotices()
    if (notesEl) {
      const notesText = collectNotes().join(' · ')
      if (domCache.notesText !== notesText) {
        domCache.notesText = notesText
        notesEl.textContent = notesText
      }
    }
    if (loadingEl) {
      const loadingHidden = !state.loading
      if (domCache.loadingHidden !== loadingHidden) {
        domCache.loadingHidden = loadingHidden
        loadingEl.classList.toggle('hidden', loadingHidden)
      }
      if (state.loading) {
        const text = state.mode === 'sample' ? '正在读取示例数据…' : '正在读取 Orca 实时状态…'
        if (domCache.loadingText !== text) {
          domCache.loadingText = text
          loadingEl.textContent = text
        }
      }
    }
    if (domCache.refreshDisabled !== state.loading) {
      domCache.refreshDisabled = state.loading
      refreshBtn.disabled = state.loading
    }
    const refreshText = state.loading ? '刷新中…' : '刷新'
    if (domCache.refreshText !== refreshText) {
      domCache.refreshText = refreshText
      refreshBtn.textContent = refreshText
    }
    const autoPressed = String(state.auto)
    if (domCache.autoPressed !== autoPressed) {
      domCache.autoPressed = autoPressed
      autoBtn.setAttribute('aria-pressed', autoPressed)
    }
    const autoText = state.auto ? '自动刷新 · 开' : '自动刷新 · 关'
    if (domCache.autoText !== autoText) {
      domCache.autoText = autoText
      autoBtn.textContent = autoText
    }
    const samplePressed = String(state.mode === 'sample')
    if (domCache.samplePressed !== samplePressed) {
      domCache.samplePressed = samplePressed
      sampleBtn.setAttribute('aria-pressed', samplePressed)
    }
    const sampleText = state.mode === 'sample' ? '示例数据 · 开' : '示例数据'
    if (domCache.sampleText !== sampleText) {
      domCache.sampleText = sampleText
      sampleBtn.textContent = sampleText
    }
  }

  function loadingSceneSnapshot() {
    return {
      schemaVersion: 2,
      source: null,
      mode: state.mode === 'sample' ? 'sample' : 'live',
      loading: true,
      error: null,
      notes: [],
      generalManager: null,
      projects: [],
      helpers: [],
      extras: [],
      unattributed: []
    }
  }

  function applySnapshot(next) {
    state.snapshot = next
    scene.setSnapshot(next || loadingSceneSnapshot())
  }

  function abortRequestController(req) {
    if (!req || !req.controller) return
    try {
      if (!req.controller.signal.aborted) req.controller.abort()
    } catch {
      // Aborting an already aborted controller is harmless.
    }
  }

  function invalidateActiveRequest() {
    const previous = state.activeRequest
    if (previous && !previous.done) {
      previous.done = true
      if (previous.timerId) window.clearTimeout(previous.timerId)
      abortRequestController(previous)
    }
    state.activeRequest = null
    state.loading = false
  }

  function clearPollTimer() {
    if (state.pollTimer) window.clearTimeout(state.pollTimer)
    state.pollTimer = null
    state.pollDueAt = null
  }

  function schedulePoll(delay) {
    clearPollTimer()
    if (!state.auto || state.mode !== 'auto') return
    state.pollDueAt = Date.now() + delay
    state.pollTimer = window.setTimeout(() => {
      state.pollTimer = null
      if (!state.auto || state.mode !== 'auto') {
        state.pollDueAt = null
        return
      }
      if (state.activeRequest && !state.activeRequest.done) {
        schedulePoll(TIMEOUT_RETRY_MS)
        return
      }
      state.pollDueAt = null
      requestSnapshot()
    }, delay)
  }

  function resumePolling() {
    if (!state.auto || state.mode !== 'auto') return
    if (state.activeRequest && !state.activeRequest.done) return
    if (state.pollDueAt === null) {
      requestSnapshot()
      return
    }
    if (Date.now() < state.pollDueAt) return
    clearPollTimer()
    requestSnapshot()
  }

  function handleVisibilityChange() {
    const doc = typeof document === 'undefined' ? null : document
    if (doc && doc.visibilityState === 'hidden') return
    resumePolling()
  }

  function handlePageShow(event) {
    if (!event || event.persisted !== true) return
    const doc = typeof document === 'undefined' ? null : document
    if (doc && doc.visibilityState === 'hidden') return
    if (!state.auto || state.mode !== 'auto') return
    if (state.activeRequest && !state.activeRequest.done) return
    clearPollTimer()
    requestSnapshot()
  }

  function errorMessage(error) {
    if (!error) return 'Orca 数据读取失败'
    if (typeof error === 'string') return error
    if (error.message) return String(error.message)
    return String(error)
  }

  function handleFailure(req, message, notes, options) {
    const opts = options || {}
    const detail = String(message || 'Orca 数据读取失败').slice(0, 240)
    state.error = detail
    const isSampleRequest = req.mode === 'sample'
    if (!isSampleRequest && state.lastLiveSnapshot) {
      state.stale = true
      applySnapshot(state.lastLiveSnapshot)
    } else {
      state.stale = false
      applySnapshot(makeErrorSnapshot(detail, isSampleRequest ? 'sample' : 'live', notes))
    }
    state.loading = false
    renderChrome()
    const delay = opts.timeout ? TIMEOUT_RETRY_MS : AUTO_POLL_GAP_MS
    if (opts.scheduleRetry !== false) schedulePoll(delay)
  }

  function handleOutcome(req, outcome) {
    if (!outcome.ok) {
      const timeout = outcome.error && outcome.error.code === 'timeout'
      handleFailure(req, errorMessage(outcome.error), null, {
        timeout,
        scheduleRetry: req.mode !== 'sample'
      })
      return
    }
    const next = outcome.snapshot
    if (!next || typeof next !== 'object' || !Array.isArray(next.projects)) {
      handleFailure(req, 'worker 返回的数据格式无效', null, {
        scheduleRetry: req.mode !== 'sample'
      })
      return
    }
    const source = next.source
    if (!VALID_SOURCES.has(source)) {
      handleFailure(req, 'worker 返回的来源标记无效', null, {
        scheduleRetry: req.mode !== 'sample'
      })
      return
    }
    if (source === 'error') {
      const detail =
        next.error ||
        (Array.isArray(next.notes) && next.notes.find(Boolean)) ||
        'Orca 数据读取失败'
      handleFailure(req, detail, next.notes, {
        scheduleRetry: req.mode !== 'sample'
      })
      return
    }
    if (req.mode === 'sample' && source !== 'sample') {
      handleFailure(req, '示例模式未返回示例数据', next.notes, { scheduleRetry: false })
      return
    }
    if (req.mode !== 'sample' && source === 'sample') {
      handleFailure(req, '实时请求返回了示例数据，已拒绝自动切换到示例', next.notes, {
        scheduleRetry: true
      })
      return
    }

    state.error = null
    state.stale = false
    state.loading = false
    if (source === 'sample') {
      applySnapshot(next)
    } else {
      if (source === 'live') {
        state.lastLiveSnapshot = next
        state.lastLiveSuccessAt = Date.now()
      }
      applySnapshot(next)
    }
    renderChrome()
    if (req.mode !== 'sample') schedulePoll(AUTO_POLL_GAP_MS)
  }

  function settleRequest(req, outcome) {
    if (!req || req.done) return
    req.done = true
    if (req.timerId) {
      window.clearTimeout(req.timerId)
      req.timerId = null
    }
    if (req.id !== state.requestSeq || req.mode !== state.mode) return
    if (state.activeRequest === req) {
      state.activeRequest = null
      state.loading = false
    }
    handleOutcome(req, outcome)
  }

  function requestSnapshot() {
    invalidateActiveRequest()
    clearPollTimer()
    const reqMode = state.mode
    let controller = null
    try {
      if (typeof AbortController === 'function') controller = new AbortController()
    } catch {
      controller = null
    }
    const req = {
      id: ++state.requestSeq,
      mode: reqMode,
      done: false,
      timerId: null,
      controller
    }
    state.activeRequest = req
    state.loading = true
    renderChrome()

    let requestPromise
    try {
      const orca = window.orca
      if (!orca || !orca.plugin || typeof orca.plugin.request !== 'function') {
        throw new Error('当前环境没有可用的 Orca 插件通道')
      }
      const requestOptions = { timeoutMs: REQUEST_TIMEOUT_MS }
      if (controller) requestOptions.signal = controller.signal
      requestPromise = Promise.resolve(
        orca.plugin.request(
          'office.snapshot',
          { mode: reqMode === 'sample' ? 'sample' : 'auto' },
          requestOptions
        )
      )
    } catch (error) {
      requestPromise = Promise.reject(error)
    }

    let timeoutId = null
    const timeoutPromise = new Promise((_, reject) => {
      timeoutId = window.setTimeout(() => {
        const error = new Error(`读取超时（超过 ${Math.round(REQUEST_TIMEOUT_MS / 1000)} 秒）`)
        error.code = 'timeout'
        reject(error)
        abortRequestController(req)
      }, REQUEST_TIMEOUT_MS)
    })
    req.timerId = timeoutId

    Promise.race([requestPromise, timeoutPromise]).then(
      (snapshot) => settleRequest(req, { ok: true, snapshot }),
      (error) => settleRequest(req, { ok: false, error })
    )
  }

  function setMode(nextMode) {
    const value = nextMode === 'sample' ? 'sample' : 'auto'
    if (value === state.mode) return
    state.mode = value
    state.error = null
    state.stale = false
    clearPollTimer()
    invalidateActiveRequest()
    applySnapshot(null)
    requestSnapshot()
  }

  function stopAuto() {
    clearPollTimer()
  }

  function startAuto() {
    clearPollTimer()
    if (!state.auto || state.mode !== 'auto') return
    if (state.activeRequest && !state.activeRequest.done) return
    requestSnapshot()
  }

  function initTheme() {
    let subscribed = false
    try {
      const orca = window.orca
      if (orca && typeof orca.on === 'function') {
        const fromEnv = orca.env && orca.env.theme ? orca.env.theme.colorScheme : null
        applyTheme(fromEnv || inferTheme())
        const disposable = orca.on('theme', (payload) => {
          if (payload && payload.colorScheme) applyTheme(payload.colorScheme)
        })
        subscribed = Boolean(disposable)
      }
    } catch (_error) {
      subscribed = false
    }
    if (!subscribed) applyTheme(inferTheme())
  }

  function inferTheme() {
    try {
      if (window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches) {
        return 'light'
      }
    } catch (_error) {
      // ignore
    }
    return 'dark'
  }

  function applyTheme(scheme) {
    const value = scheme === 'light' ? 'light' : 'dark'
    document.documentElement.dataset.theme = value
    scene.setTheme(value)
  }

  function bindControls() {
    refreshBtn.addEventListener('click', () => {
      requestSnapshot()
    })

    autoBtn.addEventListener('click', () => {
      state.auto = !state.auto
      if (state.auto) startAuto()
      else stopAuto()
      renderChrome()
    })

    sampleBtn.addEventListener('click', () => {
      setMode(state.mode === 'sample' ? 'auto' : 'sample')
    })
  }

  function refreshFonts() {
    if (typeof scene.invalidateFonts === 'function') scene.invalidateFonts()
    else scene.render()
  }

  function handlePageHide() {
    clearPollTimer()
    invalidateActiveRequest()
  }

  function init() {
    scene.setSnapshot(null)
    scene.start()
    initTheme()
    bindControls()
    if (document && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', handleVisibilityChange)
    }
    if (typeof window.addEventListener === 'function') {
      window.addEventListener('pagehide', handlePageHide)
      window.addEventListener('beforeunload', handlePageHide)
      window.addEventListener('pageshow', handlePageShow)
    }
    renderChrome()
    requestSnapshot()
    if (document && document.fonts) {
      if (typeof document.fonts.addEventListener === 'function') {
        document.fonts.addEventListener('loadingdone', refreshFonts)
      }
      if (typeof document.fonts.load === 'function') {
        Promise.all([
          document.fonts.load('600 16px "Ark Pixel"'),
          document.fonts.load('700 16px "Ark Pixel"')
        ])
          .then(refreshFonts)
          .catch(() => undefined)
      }
    }
  }

  window.BotOfficePanel = {
    refresh: () => requestSnapshot(),
    setMode,
    getState: () => ({
      snapshot: state.snapshot,
      lastLiveSnapshot: state.lastLiveSnapshot,
      mode: state.mode,
      auto: state.auto,
      loading: state.loading,
      error: state.error,
      stale: state.stale,
      lastLiveSuccessAt: state.lastLiveSuccessAt,
      requestSeq: state.requestSeq
    }),
    getScene: () => scene,
    computeTotals,
    constants: { AUTO_POLL_GAP_MS, REQUEST_TIMEOUT_MS, TIMEOUT_RETRY_MS }
  }

  init()
})()
