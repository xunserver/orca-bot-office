(function () {
  'use strict'

  const AUTO_INTERVAL_MS = 15000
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

  const state = {
    snapshot: buildFallbackSnapshot(),
    mode: 'auto',
    auto: true,
    loading: false,
    pending: false,
    settled: false,
    error: null,
    lastSuccessAt: null,
    timer: null
  }

  function makeWorker(id, title, workerState) {
    return {
      id: `fallback:${id}`,
      title,
      role: 'worker',
      state: workerState,
      agent: 'claude',
      liveness: workerState === 'working' ? 'live' : 'exited',
      updatedAt: null,
      kind: 'sample'
    }
  }

  function makeProject(index, name, managerState, workers, countdown) {
    const counts = { working: 0, blocked: 0, waiting: 0, idle: 0, done: 0, total: workers.length }
    for (const worker of workers) counts[worker.state] = (counts[worker.state] || 0) + 1
    const managerName = `${name} 项目经理`
    return {
      id: `fallback-project-${index}`,
      name,
      managerName,
      aliases: [name.toLowerCase()],
      manager: {
        name: managerName,
        state: managerState,
        agent: 'claude',
        paused: false,
        chats: countdown,
        totalChats: countdown,
        lastActivityAt: null,
        specialty: '',
        sample: true
      },
      workers,
      totalWorkers: workers.length,
      overflow: 0,
      counts,
      sample: true
    }
  }

  function buildFallbackSnapshot() {
    const projects = [
      makeProject(
        1,
        '研发平台',
        'working',
        [
          makeWorker('rd-1', '开发 worker · 控制面', 'working'),
          makeWorker('rd-2', '开发 worker · 安全与部署', 'working'),
          makeWorker('rd-3', '评审 worker · 架构评审', 'waiting'),
          makeWorker('rd-4', '测试 worker · 回归测试', 'idle'),
          makeWorker('rd-5', '开发 worker · 文档', 'done')
        ],
        2
      ),
      makeProject(
        2,
        'xunserver',
        'idle',
        [
          makeWorker('xs-1', '开发 worker · API 同构', 'working'),
          makeWorker('xs-2', '评审 worker · 集成评审', 'idle'),
          makeWorker('xs-3', 'ops-merge-151', 'done'),
          makeWorker('xs-4', 'review-followup-13', 'done')
        ],
        1
      ),
      makeProject(
        3,
        'xui',
        'working',
        [
          makeWorker('xui-1', '评审 worker · P4 UI', 'working'),
          makeWorker('xui-2', '评审 worker · 需求验收', 'working'),
          makeWorker('xui-3', '测试 worker · 视觉回归', 'waiting'),
          makeWorker('xui-4', '开发 worker · DataGrid', 'idle'),
          makeWorker('xui-5', 'xui-p3-desktop', 'done')
        ],
        3
      )
    ]
    const totals = {
      projects: projects.length,
      managers: projects.length,
      workers: projects.reduce((sum, p) => sum + p.counts.total, 0),
      working: projects.reduce((sum, p) => sum + p.counts.working, 0),
      blocked: 0,
      waiting: projects.reduce((sum, p) => sum + p.counts.waiting, 0),
      idle: projects.reduce((sum, p) => sum + p.counts.idle, 0),
      done: projects.reduce((sum, p) => sum + p.counts.done, 0),
      helpers: 1,
      extras: 1
    }
    return {
      generatedAt: Date.now(),
      source: 'sample',
      mode: 'sample',
      notes: ['正在读取 Orca 实时状态，当前先显示示例画面'],
      generalManager: {
        name: '总经理',
        state: 'working',
        agent: 'claude',
        paused: false,
        chats: 1,
        totalChats: 1,
        lastActivityAt: null,
        specialty: '',
        sample: true
      },
      helpers: [makeWorker('helper-1', '专项 worker · 像素办公室', 'working')],
      extras: [
        {
          name: '个人助理',
          state: 'idle',
          agent: 'claude',
          paused: false,
          chats: 1,
          totalChats: 1,
          lastActivityAt: null,
          specialty: '',
          sample: true
        }
      ],
      projects,
      totals
    }
  }

  function computeTotals(snapshot) {
    const projects = Array.isArray(snapshot.projects) ? snapshot.projects : []
    const totals = { projects: projects.length, managers: projects.length, workers: 0, working: 0, blocked: 0, waiting: 0, idle: 0, done: 0 }
    for (const project of projects) {
      const counts = project.counts || { total: 0 }
      totals.workers += Number(project.totalWorkers || counts.total || 0)
      totals.working += counts.working || 0
      totals.blocked += counts.blocked || 0
      totals.waiting += counts.waiting || 0
      totals.idle += counts.idle || 0
      totals.done += counts.done || 0
    }
    return totals
  }

  function formatTime(value) {
    if (!value) return '--:--:--'
    const date = new Date(value)
    const pad = (n) => String(n).padStart(2, '0')
    return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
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
      el.appendChild(strong)
    }
    return el
  }

  function dotChip(color, label, value) {
    const el = document.createElement('span')
    el.className = 'chip'
    const dot = document.createElement('i')
    dot.className = `dot ${color}`
    el.appendChild(dot)
    const text = document.createElement('span')
    text.textContent = label
    el.appendChild(text)
    const strong = document.createElement('strong')
    strong.textContent = String(value)
    el.appendChild(strong)
    return el
  }

  function renderSummary() {
    const snapshot = state.snapshot
    const totals = computeTotals(snapshot)
    const waiting = totals.blocked + totals.waiting
    summaryEl.replaceChildren(
      chip('总经理', snapshot.generalManager?.name ? 1 : 0),
      chip('项目经理', totals.projects),
      chip('worker', totals.workers),
      dotChip('working', '工作中', totals.working),
      dotChip('waiting', '等待', waiting),
      dotChip('idle', '空闲', totals.idle),
      dotChip('done', '完成', totals.done)
    )
    if (snapshot.extras?.length) {
      summaryEl.appendChild(chip('其他 bot', snapshot.extras.length, 'muted'))
    }
  }

  function sourceInfo() {
    const snapshot = state.snapshot
    if (state.loading && !state.settled) {
      return { label: '加载中 · 示例画面', tone: 'loading' }
    }
    if (snapshot.source === 'live') return { label: '实时数据', tone: 'live' }
    if (snapshot.source === 'partial') return { label: '部分实时', tone: 'warn' }
    if (state.mode === 'sample') return { label: '示例数据 · 手动', tone: 'warn' }
    if (state.error || (Array.isArray(snapshot.notes) && snapshot.notes.some((note) => /不可用|回退/.test(note)))) {
      return { label: '示例数据 · 实时不可用', tone: 'warn' }
    }
    return { label: '示例数据', tone: 'warn' }
  }

  function renderChrome() {
    const snapshot = state.snapshot
    const info = sourceInfo()
    badgeEl.textContent = info.label
    badgeEl.dataset.tone = info.tone
    const tooltipNotes = Array.isArray(snapshot.notes) ? snapshot.notes.join('；') : ''
    badgeEl.title = tooltipNotes || '数据源状态'

    if (state.lastSuccessAt) {
      updatedEl.textContent = `更新于 ${formatTime(state.lastSuccessAt)}`
    } else if (state.settled) {
      updatedEl.textContent = '暂无实时更新'
    } else {
      updatedEl.textContent = '正在连接 Orca…'
    }

    renderSummary()

    const notes = []
    if (state.error) notes.push(`刷新失败：${String(state.error).slice(0, 160)}`)
    if (Array.isArray(snapshot.notes)) {
      for (const note of snapshot.notes) {
        if (note && !notes.includes(note)) notes.push(String(note))
      }
    }
    notes.push('数据源：orca bot list · agent list · orchestration worker-list · bot chats')
    const noteText = notes.join(' · ')
    notesEl.textContent = noteText.length > 320 ? `${noteText.slice(0, 319)}…` : noteText

    loadingEl.classList.toggle('hidden', state.settled && !state.loading)
    if (state.loading) {
      loadingEl.textContent = state.mode === 'sample' ? '正在读取示例数据…' : '正在读取 Orca 实时状态…'
    }

    refreshBtn.disabled = state.loading
    refreshBtn.textContent = state.loading ? '刷新中…' : '刷新'
    autoBtn.setAttribute('aria-pressed', String(state.auto))
    autoBtn.textContent = state.auto ? '自动刷新 · 开' : '自动刷新 · 关'
    sampleBtn.setAttribute('aria-pressed', String(state.mode === 'sample'))
    sampleBtn.textContent = state.mode === 'sample' ? '示例数据 · 开' : '示例数据'
  }

  function applySnapshot(next) {
    state.snapshot = next
    scene.setSnapshot(next)
  }

  async function requestSnapshot() {
    if (state.loading) {
      state.pending = true
      return
    }
    state.loading = true
    renderChrome()
    const wantSample = state.mode === 'sample'
    try {
      const orca = window.orca
      if (!orca || !orca.plugin || typeof orca.plugin.request !== 'function') {
        throw new Error('当前环境没有可用的 Orca 插件通道')
      }
      const next = await orca.plugin.request(
        'office.snapshot',
        { mode: wantSample ? 'sample' : 'auto' },
        { timeoutMs: 20000 }
      )
      if (!next || !Array.isArray(next.projects)) throw new Error('worker 返回的数据格式无效')
      state.error = null
      state.lastSuccessAt = Date.now()
      applySnapshot(next)
    } catch (error) {
      state.error = error && error.message ? error.message : String(error)
    } finally {
      state.loading = false
      state.settled = true
      renderChrome()
      if (state.pending) {
        state.pending = false
        void requestSnapshot()
      }
    }
  }

  function stopAuto() {
    if (state.timer) window.clearInterval(state.timer)
    state.timer = null
  }

  function startAuto() {
    stopAuto()
    if (!state.auto) return
    state.timer = window.setInterval(() => {
      if (!state.auto || state.loading) return
      void requestSnapshot()
    }, AUTO_INTERVAL_MS)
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
      if (window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches) return 'light'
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
      void requestSnapshot()
    })

    autoBtn.addEventListener('click', () => {
      state.auto = !state.auto
      if (state.auto) startAuto()
      else stopAuto()
      renderChrome()
    })

    sampleBtn.addEventListener('click', () => {
      state.mode = state.mode === 'sample' ? 'auto' : 'sample'
      renderChrome()
      void requestSnapshot()
    })
  }

  function init() {
    scene.setSnapshot(state.snapshot)
    scene.start()
    initTheme()
    bindControls()
    renderChrome()
    startAuto()
    if (document.fonts && typeof document.fonts.load === 'function') {
      Promise.all([document.fonts.load('600 16px "Ark Pixel"'), document.fonts.load('700 16px "Ark Pixel"')])
        .then(() => scene.render())
        .catch(() => undefined)
    }
    void requestSnapshot()
  }

  init()
})()
