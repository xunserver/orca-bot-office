(function (global) {
  'use strict'

  const SH = global.BotOffice
  const {
    W,
    M,
    GAP,
    GM_H,
    CORR_H,
    ROOM_H,
    PROJECT_PALETTES,
    GM_PALETTE,
    hash,
    workerPalette,
    managerPalette,
    gmPalette,
    clipText,
    normalizeState
  } = SH

  const HELPER_SEAT_COUNT = 2

  function isObject(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
  }

  function asText(value) {
    return typeof value === 'string' ? value.trim() : ''
  }

  function workerKey(worker, index) {
    return (
      asText(worker && worker.id) ||
      asText(worker && worker.dispatchId) ||
      asText(worker && worker.title) ||
      `worker-${index}`
    )
  }

  function normalizeCounts(raw) {
    if (!isObject(raw)) return null
    const keys = ['working', 'blocked', 'waiting', 'idle', 'done', 'unknown', 'total']
    const counts = {}
    let stateSum = 0
    for (const key of keys) {
      const value = raw[key]
      if (value === undefined && key !== 'total') {
        counts[key] = 0
        continue
      }
      if (value === undefined && key === 'total') {
        counts.total = null
        continue
      }
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null
      counts[key] = Math.floor(value)
      if (key !== 'total') stateSum += counts[key]
    }
    if (counts.total === null) counts.total = stateSum
    return counts
  }

  function resolveTotalWorkers(project) {
    const value = project.totalWorkers
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null
    return Math.floor(value)
  }

  function projectPalette(project, index) {
    const key = `${project.name || ''} ${project.managerName || ''} ${(project.aliases || []).join(' ')}`.toLowerCase()
    if (/研发|ai-rd|platform/.test(key)) return { ...PROJECT_PALETTES[0], icon: 'chip' }
    if (/xunserver/.test(key)) return { ...PROJECT_PALETTES[1], icon: 'server' }
    if (/xui/.test(key)) return { ...PROJECT_PALETTES[2], icon: 'window' }
    const base = PROJECT_PALETTES[index % PROJECT_PALETTES.length]
    return { ...base, icon: ['chip', 'server', 'window', 'rocket', 'bolt'][index % 5] }
  }

  function buildProjectRoom(project, rect, index) {
    const pal = projectPalette(project, index)
    const { x, y, w, h } = rect
    const wallH = 52
    const managerDesk = { x: x + 8, y: y + 60, w: 68, label: '项目经理' }
    const topPod = { x: x + 82, y: y + 60, w: Math.max(24, Math.min(w - 90, 190)) }
    const bottomPod = { x: x + 10, y: y + 108, w: Math.max(40, Math.min(w - 58, 240)) }

    const topCount = Math.max(1, Math.min(3, Math.floor(w / 42)))
    const bottomCount = Math.max(1, Math.min(4, Math.floor((w - 30) / 34)))

    const seats = []
    for (let i = 0; i < topCount; i += 1) {
      const cx = topPod.x + (topPod.w * (i + 0.5)) / topCount
      seats.push({ x: Math.round(cx), deskY: topPod.y, pod: 'top', index: seats.length })
    }
    for (let i = 0; i < bottomCount; i += 1) {
      const cx = bottomPod.x + (bottomPod.w * (i + 0.5)) / bottomCount
      seats.push({ x: Math.round(cx), deskY: bottomPod.y, pod: 'bottom', index: seats.length })
    }
    const capacity = seats.length

    const managerSeat = {
      x: managerDesk.x + 28,
      deskY: managerDesk.y,
      desk: managerDesk
    }

    const lanes = [
      { y: y + 84, x1: x + 18, x2: x + w - 28, speed: 0.62 },
      { y: y + 90, x1: x + w - 28, x2: x + 18, speed: 0.4 },
      { y: y + 96, x1: x + 26, x2: x + w - 34, speed: 0.24 },
      { y: y + 102, x1: x + w - 30, x2: x + 22, speed: 0.34 }
    ]

    const coffeeSpot = { x: x + w - 44, y: y + 142 }
    const coffeeMachine = { x: x + w - 38, y: y + 112, w: 32, h: 32 }
    const roomPlant = { x: x + 16, y: y + 146, size: 'sm', seed: index + 1 }

    const rawWorkers = Array.isArray(project.workers) ? project.workers.filter(isObject) : []
    const totalWorkers = resolveTotalWorkers(project)
    const counts = normalizeCounts(project.counts)
    const limit =
      totalWorkers === null
        ? capacity
        : Math.max(0, Math.min(capacity, totalWorkers, rawWorkers.length))
    const visibleWorkers = rawWorkers.slice(0, limit)
    const freeSeats = [...seats]
    const instances = []
    const floorPool = []

    visibleWorkers.forEach((worker, workerIndex) => {
      const state = normalizeState(worker.state)
      const key = workerKey(worker, workerIndex)
      if (state === 'working' && freeSeats.length > 0) {
        instances.push({
          type: 'desk',
          worker,
          workerId: key,
          state,
          seat: freeSeats.shift(),
          palette: workerPalette(key, pal.accent),
          phase: ((hash(key) % 1000) / 1000) * Math.PI * 2
        })
      } else {
        floorPool.push({ worker, workerIndex, state, key })
      }
    })

    let coffeeUsed = false
    let laneCursor = 0
    floorPool.forEach(({ worker, workerIndex, state, key }, i) => {
      const palette = workerPalette(key, pal.accent)
      let template
      if (state === 'blocked' || state === 'waiting') {
        template = { kind: 'walk', lane: 0, speed: 1.05, alert: true }
      } else if (state === 'working') {
        template = { kind: 'walk', lane: laneCursor % lanes.length, speed: 0.5, work: true }
      } else if (state === 'done') {
        if (!coffeeUsed && i % 2 === 0) {
          coffeeUsed = true
          template = { kind: 'coffee', done: true }
        } else {
          template = { kind: 'walk', lane: 2, speed: 0.26, rest: true }
        }
      } else if (state === 'idle') {
        if (!coffeeUsed && i % 2 === 1) {
          coffeeUsed = true
          template = { kind: 'coffee' }
        } else {
          template = { kind: 'walk', lane: 1, speed: 0.42 }
        }
      } else {
        template = { kind: 'walk', lane: laneCursor % lanes.length, speed: 0.3, unknown: true }
      }
      const lane = template.lane !== undefined ? lanes[template.lane] : null
      instances.push({
        type: 'floor',
        worker,
        workerId: key,
        state,
        palette,
        kind: template.kind,
        lane,
        speed: template.speed || 0.4,
        phase: ((hash(key) % 1000) / 1000) * Math.PI * 2,
        laneOffset: (laneCursor + workerIndex) * 0.61,
        coffee: template.kind === 'coffee' ? coffeeSpot : null,
        alert: Boolean(template.alert),
        rest: Boolean(template.rest),
        work: Boolean(template.work),
        done: Boolean(template.done),
        unknown: Boolean(template.unknown)
      })
      laneCursor += 1
    })

    const manager = isObject(project.manager) ? project.manager : null
    const managerName =
      asText(project.managerName) ||
      asText(manager && manager.name) ||
      asText(project.name) ||
      '项目经理'
    const projectName = asText(project.name) || managerName
    const managerState = manager ? normalizeState(manager.state) : 'unknown'
    const managerInstance = manager
      ? {
          person: manager,
          state: managerState,
          palette: managerPalette(managerName, pal),
          seat: managerSeat,
          phase: ((hash(managerName) % 1000) / 1000) * Math.PI * 2
        }
      : null

    const hiddenCount =
      totalWorkers === null ? null : Math.max(0, totalWorkers - instances.length)

    const windowRect = { x: x + w - 50, y: y + 31, w: 42, h: 17 }
    const whiteboard = { x: x + 24, y: y + 32, w: 46, h: 17 }
    const clockGap = Math.max(10, windowRect.x - (x + 70))
    const clock = { cx: Math.round(x + 70 + clockGap / 2), cy: y + 41, r: 5 }
    const doorRect = { x: x + 4, y: y + 2, w: 14, h: 24 }
    const signRect = { x: x + 22, y: y + 3, w: w - 28, h: 27 }

    return {
      rect,
      project,
      projectId: asText(project.id) || `project-${index}`,
      projectName,
      managerName,
      index,
      pal,
      wallH,
      managerDesk,
      managerSeat,
      topPod,
      bottomPod,
      seats,
      capacity,
      lanes,
      coffeeSpot,
      coffeeMachine,
      roomPlant,
      windowRect,
      whiteboard,
      clock,
      doorRect,
      signRect,
      instances,
      managerInstance,
      managerState,
      counts,
      totalWorkers,
      hiddenCount,
      visibleWorkers: instances.length
    }
  }

  function loadingTextFor(snapshot) {
    if (!snapshot || !snapshot.loading) return null
    return snapshot.mode === 'sample' ? '正在读取示例数据…' : '正在读取 Orca 实时状态…'
  }

  function buildGMLayout(snapshot, rect) {
    const { x, y, w, h } = rect
    const wallH = 64
    const generalManager = isObject(snapshot.generalManager) ? snapshot.generalManager : null
    const extras = Array.isArray(snapshot.extras) ? snapshot.extras.filter(isObject) : []
    const helpers = Array.isArray(snapshot.helpers) ? snapshot.helpers.filter(isObject) : []

    const mainDesk = { x: x + 154, y: y + 72, w: 168 }
    const gmSeat = { x: x + 222, deskY: mainDesk.y, desk: mainDesk }

    const rightX = x + 322
    const zoneW = Math.max(90, x + w - 12 - rightX)
    let extraDesk = null
    let extraSeat = null
    let helperDesk = null
    const helperSeats = []
    let lounge = null

    if (extras.length > 0) {
      const extraName = asText(extras[0].name) || '其他 bot'
      extraDesk = {
        x: rightX,
        y: y + 74,
        w: 76,
        label: clipText(extraName, 8)
      }
      extraSeat = {
        x: extraDesk.x + 36,
        deskY: extraDesk.y,
        person: extras[0],
        state: normalizeState(extras[0].state),
        palette: workerPalette(extraName, '#e6b56b'),
        phase: ((hash(extraName) % 1000) / 1000) * Math.PI * 2
      }
      if (helpers.length > 0) {
        helperDesk = {
          x: rightX + 82,
          y: y + 74,
          w: Math.max(56, zoneW - 82),
          label: '专项 worker'
        }
      }
    } else if (helpers.length > 0) {
      helperDesk = {
        x: rightX + 22,
        y: y + 74,
        w: Math.min(116, zoneW - 22),
        label: '专项 worker'
      }
    } else {
      lounge = { x: rightX + 6, y: y + 72, w: 92, h: 22 }
    }

    let helperHidden = 0
    if (helperDesk) {
      const shown = Math.min(HELPER_SEAT_COUNT, helpers.length)
      helperHidden = Math.max(0, helpers.length - shown)
      for (let i = 0; i < shown; i += 1) {
        const cx = helperDesk.x + (helperDesk.w * (i + 1)) / (shown + 1)
        const key = workerKey(helpers[i], i)
        helperSeats.push({
          x: Math.round(cx),
          deskY: helperDesk.y,
          worker: helpers[i],
          workerId: key,
          state: normalizeState(helpers[i].state),
          palette: workerPalette(key, '#e6b56b'),
          phase: ((hash(key) % 1000) / 1000) * Math.PI * 2
        })
      }
    }

    const gmWindow = { x: x + 116, y: y + 26, w: 176, h: 34 }
    const gmSign = {
      x: x + Math.round((w - 178) / 2),
      y: y + 4,
      w: 178,
      h: 22
    }
    const bookshelf = { x: x + 10, y: y + 24, w: 44, h: 40 }
    const framedArt = { x: x + 62, y: y + 30, w: 40, h: 26 }
    const clock = { cx: x + 308, cy: y + 40, r: 6 }
    const neon = { x: x + 344, y: y + 27 }
    const rug = { x: x + 144, y: y + 84, w: 190, h: 20 }
    const leftPlant = { x: x + 76, y: y + 106, size: 'lg', seed: 3 }
    const rightPlant = { x: x + w - 18, y: y + 106, size: 'sm', seed: 5 }

    return {
      rect,
      pal: GM_PALETTE,
      wallH,
      generalManager,
      hasGeneralManager: Boolean(generalManager),
      loading: Boolean(snapshot.loading),
      loadingText: loadingTextFor(snapshot),
      mode: snapshot.mode === 'sample' ? 'sample' : null,
      state: generalManager ? normalizeState(generalManager.state) : 'unknown',
      palette: gmPalette(),
      gmSeat,
      mainDesk,
      gmWindow,
      gmSign,
      bookshelf,
      framedArt,
      clock,
      neon,
      rug,
      leftPlant,
      rightPlant,
      extraDesk,
      extraSeat,
      helperDesk,
      helperSeats,
      helperHidden,
      lounge,
      extras,
      helpers
    }
  }

  function computeLayout(snapshot) {
    const safeSnapshot = isObject(snapshot) ? snapshot : {}
    const projects = Array.isArray(safeSnapshot.projects)
      ? safeSnapshot.projects.filter(isObject)
      : []
    const loading = Boolean(safeSnapshot.loading)
    const loadingText = loadingTextFor(safeSnapshot)
    const gmRect = { x: M, y: M, w: W - M * 2, h: GM_H }
    const corridor = { x: M, y: gmRect.y + gmRect.h + 2, w: W - M * 2, h: CORR_H }
    const cols =
      projects.length <= 1 ? 1 : projects.length === 2 ? 2 : projects.length === 3 ? 3 : projects.length === 4 ? 2 : 3
    const rows = projects.length === 0 ? 0 : Math.ceil(projects.length / cols)
    const innerW = gmRect.w
    const roomW = Math.floor((innerW - GAP * (cols - 1)) / cols)
    const usedW = cols * roomW + (cols - 1) * GAP
    const offsetX = gmRect.x + Math.floor((innerW - usedW) / 2)
    const gridY = corridor.y + corridor.h + 6
    const emptyAreaH = projects.length === 0 ? 52 : 0
    const H = gridY + rows * ROOM_H + Math.max(0, rows - 1) * GAP + emptyAreaH + M

    const rooms = projects.map((project, index) => {
      const col = index % cols
      const row = Math.floor(index / cols)
      const x = offsetX + col * (roomW + GAP)
      const y = gridY + row * (ROOM_H + GAP)
      return buildProjectRoom(project, { x, y, w: roomW, h: ROOM_H }, index)
    })

    const gm = buildGMLayout(safeSnapshot, gmRect)
    return {
      W,
      H,
      gmRect,
      corridor,
      rooms,
      cols,
      rows,
      gridY,
      emptyAreaH,
      gm,
      source: typeof safeSnapshot.source === 'string' ? safeSnapshot.source : null,
      mode: safeSnapshot.mode === 'sample' ? 'sample' : null,
      loading,
      loadingText
    }
  }

  global.BotOffice.computeLayout = computeLayout
})(window)
