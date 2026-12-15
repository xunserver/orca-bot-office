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
    MAX_VISIBLE_WORKERS,
    PROJECT_PALETTES,
    GM_PALETTE,
    hash,
    workerPalette,
    managerPalette,
    gmPalette,
    clipText
  } = SH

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

    const managerSeat = {
      x: managerDesk.x + 28,
      deskY: managerDesk.y,
      desk: managerDesk
    }

    const lanes = [
      { y: y + 88, x1: x + 18, x2: x + w - 28, speed: 0.62 },
      { y: y + 93, x1: x + w - 28, x2: x + 18, speed: 0.4 },
      { y: y + 98, x1: x + 26, x2: x + w - 34, speed: 0.24 }
    ]

    const coffeeSpot = { x: x + w - 44, y: y + 142 }
    const coffeeMachine = { x: x + w - 38, y: y + 112, w: 32, h: 32 }
    const roomPlant = { x: x + 16, y: y + 146, size: 'sm', seed: index + 1 }

    const workers = Array.isArray(project.workers) ? project.workers : []
    const visibleWorkers = workers.slice(0, MAX_VISIBLE_WORKERS)
    const freeSeats = [...seats]
    const instances = []
    const floorPool = []

    for (const worker of visibleWorkers) {
      const state = worker.state || 'idle'
      if (state === 'working' && freeSeats.length > 0) {
        instances.push({
          type: 'desk',
          worker,
          state,
          seat: freeSeats.shift(),
          palette: workerPalette(worker.id, pal.accent),
          phase: ((hash(worker.id) % 1000) / 1000) * Math.PI * 2
        })
      } else {
        floorPool.push(worker)
      }
    }

    let coffeeUsed = false
    let laneCursor = 0
    floorPool.forEach((worker, i) => {
      const state = worker.state || 'idle'
      const palette = workerPalette(worker.id, pal.accent)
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
        template = { kind: 'walk', lane: laneCursor % lanes.length, speed: 0.3 }
      }
      const lane = template.lane !== undefined ? lanes[template.lane] : null
      instances.push({
        type: 'floor',
        worker,
        state,
        palette,
        kind: template.kind,
        lane,
        speed: template.speed || 0.4,
        phase: ((hash(worker.id) % 1000) / 1000) * Math.PI * 2,
        laneOffset: laneCursor * 0.61,
        coffee: template.kind === 'coffee' ? coffeeSpot : null,
        alert: Boolean(template.alert),
        rest: Boolean(template.rest),
        work: Boolean(template.work),
        done: Boolean(template.done)
      })
      laneCursor += 1
    })

    const manager = project.manager || { name: project.managerName, state: 'idle', chats: 0 }
    const managerInstance = {
      person: manager,
      state: manager.state || 'idle',
      palette: managerPalette(project.managerName || manager.name || 'manager', pal),
      seat: managerSeat,
      phase: ((hash(project.managerName || 'manager') % 1000) / 1000) * Math.PI * 2
    }

    const counts = project.counts || {
      working: 0,
      blocked: 0,
      waiting: 0,
      idle: 0,
      done: 0,
      total: workers.length
    }
    const totalWorkers = Number.isFinite(project.totalWorkers) ? project.totalWorkers : counts.total
    const hiddenCount = Math.max(0, totalWorkers - visibleWorkers.length)

    const windowRect = { x: x + w - 50, y: y + 30, w: 42, h: 18 }
    const whiteboard = { x: x + 24, y: y + 31, w: 46, h: 17 }
    const clockGap = Math.max(10, windowRect.x - (x + 70))
    const clock = { cx: Math.round(x + 70 + clockGap / 2), cy: y + 40, r: 5 }
    const doorRect = { x: x + 4, y: y + 2, w: 14, h: 24 }
    const signRect = { x: x + 22, y: y + 4, w: w - 28, h: 23 }

    return {
      rect,
      project,
      index,
      pal,
      wallH,
      managerDesk,
      managerSeat,
      topPod,
      bottomPod,
      seats,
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
      counts,
      totalWorkers,
      hiddenCount,
      visibleWorkers: visibleWorkers.length
    }
  }

  function buildGMLayout(snapshot, rect) {
    const { x, y, w, h } = rect
    const wallH = 64
    const generalManager = snapshot.generalManager || {
      name: '总经理',
      state: 'idle',
      chats: 0,
      sample: true
    }
    const extras = Array.isArray(snapshot.extras) ? snapshot.extras : []
    const helpers = Array.isArray(snapshot.helpers) ? snapshot.helpers : []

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
      extraDesk = {
        x: rightX,
        y: y + 74,
        w: 76,
        label: clipText(extras[0].name || '助理', 8)
      }
      extraSeat = {
        x: extraDesk.x + 36,
        deskY: extraDesk.y,
        person: extras[0],
        state: extras[0].state || 'idle',
        palette: workerPalette(extras[0].name || 'assistant', '#e6b56b'),
        phase: ((hash(extras[0].name || 'assistant') % 1000) / 1000) * Math.PI * 2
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

    if (helperDesk) {
      const shown = Math.min(2, helpers.length)
      for (let i = 0; i < shown; i += 1) {
        const cx = helperDesk.x + (helperDesk.w * (i + 1)) / (shown + 1)
        helperSeats.push({
          x: Math.round(cx),
          deskY: helperDesk.y,
          worker: helpers[i],
          state: helpers[i].state || 'idle',
          palette: workerPalette(helpers[i].id || helpers[i].title || `helper-${i}`, '#e6b56b'),
          phase: ((hash(helpers[i].id || `helper-${i}`) % 1000) / 1000) * Math.PI * 2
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
      state: generalManager.state || 'idle',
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
      lounge,
      extras,
      helpers
    }
  }

  function computeLayout(snapshot) {
    const projects = Array.isArray(snapshot.projects) ? snapshot.projects : []
    const gmRect = { x: M, y: M, w: W - M * 2, h: GM_H }
    const corridor = { x: M, y: gmRect.y + gmRect.h + 2, w: W - M * 2, h: CORR_H }
    const cols =
      projects.length <= 1 ? 1 : projects.length === 2 ? 2 : projects.length === 3 ? 3 : projects.length === 4 ? 2 : 3
    const rows = Math.max(1, Math.ceil(projects.length / cols))
    const innerW = gmRect.w
    const roomW = Math.floor((innerW - GAP * (cols - 1)) / cols)
    const usedW = cols * roomW + (cols - 1) * GAP
    const offsetX = gmRect.x + Math.floor((innerW - usedW) / 2)
    const gridY = corridor.y + corridor.h + 6
    const H = gridY + rows * ROOM_H + (rows - 1) * GAP + M

    const rooms = projects.map((project, index) => {
      const col = index % cols
      const row = Math.floor(index / cols)
      const x = offsetX + col * (roomW + GAP)
      const y = gridY + row * (ROOM_H + GAP)
      return buildProjectRoom(project, { x, y, w: roomW, h: ROOM_H }, index)
    })

    const gm = buildGMLayout(snapshot, gmRect)
    return { W, H, gmRect, corridor, rooms, cols, rows, gridY, gm }
  }

  global.BotOffice.computeLayout = computeLayout
})(window)
