(function (global) {
  'use strict'

  const SH = global.BotOffice
  const P = SH.parts
  const C = SH.chars

  function stateColor(state) {
    return SH.stateColor(state)
  }

  function stateLabel(state) {
    return SH.stateLabel(state)
  }

  function drawBackdrop(g, layout) {
    const { R } = g
    R(0, 0, SH.W, layout.H, '#0a101c')
    for (let y = 4; y < layout.H; y += 16) {
      for (let x = 4; x < SH.W; x += 16) {
        R(x + 6, y + 6, 1, 1, 'rgba(255, 255, 255, 0.035)')
      }
    }
  }

  function drawTypingHands(g, x, deskY, t, phase, palette) {
    const { R } = g
    const frame = Math.floor(t * 9 + phase * 3) % 2
    const px = Math.round(x)
    R(px - 5, deskY + 1 + frame, 2, 1, palette.skin)
    R(px + 3, deskY + 1 + (1 - frame), 2, 1, palette.skin)
  }

  function drawDeskPlate(g, desk, label, accent) {
    const { R, T } = g
    const text = SH.clipText(label, 10)
    const pw = Math.min(desk.w - 8, Math.max(28, text.length * 5.4 + 10))
    const px = desk.x + Math.round((desk.w - pw) / 2)
    R(px, desk.y + 7, pw, 6, '#182133')
    R(px, desk.y + 7, pw, 1, accent)
    T(text, px + pw / 2, desk.y + 10.2, {
      size: 4.6,
      weight: 700,
      color: '#fff1cf',
      maxWidth: pw - 4,
      minSize: 3.4
    })
  }

  function managerBubbleFor(state, t, phase, accent) {
    const normalized = SH.normalizeState(state)
    if (normalized === 'unknown') {
      return { kind: 'unknown', color: stateColor(normalized) }
    }
    if (normalized === 'blocked' || normalized === 'waiting') {
      return { kind: 'alert', color: stateColor(normalized) }
    }
    if (normalized === 'working') {
      const cycle = ((t * 0.16 + phase * 0.3) % 1 + 1) % 1
      if (cycle < 0.62) return { kind: 'chart', color: accent }
    }
    return null
  }

  function workerBubbleFor(state, t, phase, rate) {
    const normalized = SH.normalizeState(state)
    if (normalized === 'unknown') {
      return { kind: 'unknown', color: stateColor(normalized) }
    }
    if (normalized === 'blocked' || normalized === 'waiting') {
      return { kind: 'alert', color: stateColor(normalized) }
    }
    if (normalized === 'working') {
      const cycle = ((t * rate + phase * 0.25) % 1 + 1) % 1
      if (cycle < 0.58) return { kind: 'dots', color: '#63e39b' }
    }
    return null
  }

  // ---- GM office ----

  function gmSignSpec(gm) {
    const manager = gm.generalManager
    const subtitleParts = []
    if (gm.loading) {
      subtitleParts.push(gm.loadingText || '正在读取 Orca 实时状态…')
    } else if (!manager) {
      subtitleParts.push('缺少总经理 bot')
    } else {
      subtitleParts.push(stateLabel(gm.state))
      const chats = typeof manager.chats === 'number' && Number.isFinite(manager.chats) ? manager.chats : 0
      subtitleParts.push(`会话 ${chats}`)
    }
    if (gm.extras.length > 0) subtitleParts.push(`助理 ${gm.extras.length}`)
    if (gm.helpers.length > 0) subtitleParts.push(`专项 ${gm.helpers.length}`)
    return {
      x: gm.gmSign.x,
      y: gm.gmSign.y,
      w: gm.gmSign.w,
      h: gm.gmSign.h,
      title: '总经理办公室',
      subtitle: subtitleParts.join(' · '),
      accent: '#e2b76c',
      accentDark: '#8a6a34',
      accentSoft: '#ffe9b5',
      icon: 'gm',
      state: gm.state,
      titleSize: 9.6
    }
  }

  function drawGMBgStatic(g, gm) {
    const { R } = g
    const { rect, pal, wallH } = gm
    P.drawRoomShell(g, rect, {
      wallH,
      wall: pal.wall,
      wallStripe: pal.wallStripe,
      wainscot: pal.wainscot,
      trim: pal.trim,
      floor: pal.floor,
      floorAlt: pal.floorAlt,
      floorPattern: pal.floorPattern,
      floorStyle: 'carpet'
    })
    P.drawBookshelf(g, gm.bookshelf)
    P.drawFramedArt(g, gm.framedArt, '#5fd3c0')
    P.drawClockFace(g, gm.clock)
    P.drawNeonOrcaBase(g, gm.neon)
    const rug = gm.rug
    R(rug.x + 1, rug.y + 1, rug.w, rug.h, 'rgba(0, 0, 0, 0.25)')
    R(rug.x, rug.y, rug.w, rug.h, '#7b2f45')
    R(rug.x + 3, rug.y + 3, rug.w - 6, rug.h - 6, '#8f3a52')
    for (let dx = rug.x + 10; dx < rug.x + rug.w - 8; dx += 18) {
      R(dx, rug.y + Math.round(rug.h / 2) - 1, 8, 2, '#d9a85a')
    }
    R(rug.x, rug.y, rug.w, 1, '#e2b76c')
    R(rug.x, rug.y + rug.h - 1, rug.w, 1, '#e2b76c')
    if (gm.lounge) P.drawSofaBase(g, gm.lounge)
  }

  function drawGMBgDynamic(g, gm, t, bubbles) {
    P.drawClockHands(g, gm.clock)
    P.drawNeonOrcaOverlay(g, gm.neon, t)
    P.drawWindow(g, gm.gmWindow, 0, t, {
      frame: '#e2b76c',
      frameDark: '#8a6a34',
      sky: ['#2b2f6b', '#454596', '#8a5596', '#de7472', '#f2a36b'],
      skyline: true,
      clouds: 2,
      seed: 17
    })
    P.drawCurtain(g, gm.gmWindow, t)
    P.drawPlant(g, gm.leftPlant, t)
    P.drawPlant(g, gm.rightPlant, t)
    if (gm.lounge) P.drawSofaZ(g, gm.lounge, t)

    const manager = gm.generalManager
    if (manager) {
      const seat = gm.gmSeat
      const gmBob = Math.sin(t * 2.1) > 0.5 ? -1 : 0
      const gmTyping = gm.state === 'working'
      const raised = gmTyping && (t * 0.9) % 5 > 3.6
      C.drawManagerSprite(g, seat.x, seat.deskY + 5, {
        palette: gm.palette,
        state: gm.state,
        bob: gmBob,
        blink: C.blinkAt('gm-session', t),
        raisedHand: raised
      })
      const gmBubble = managerBubbleFor(gm.state, t, 0.3, '#5fd3c0')
      if (gmBubble) bubbles.push({ cx: seat.x, bottom: seat.deskY - 13, ...gmBubble, phase: 0.4 })
      if (gmTyping) drawTypingHands(g, seat.x, seat.deskY, t, 0.3, gm.palette)
    }

    if (gm.extraSeat) {
      const es = gm.extraSeat
      const bob = Math.sin(t * 2.0 + es.phase) > 0.55 ? -1 : 0
      C.drawWorkerSprite(g, es.x, es.deskY + 5, {
        palette: es.palette,
        state: es.state,
        bob,
        blink: C.blinkAt((es.person && es.person.name) || 'extra', t)
      })
      const bub = workerBubbleFor(es.state, t, es.phase, 0.26)
      if (bub) bubbles.push({ cx: es.x, bottom: es.deskY - 11, ...bub, phase: es.phase })
    }

    for (const hs of gm.helperSeats) {
      const bob = Math.sin(t * 2.2 + hs.phase) > 0.55 ? -1 : 0
      C.drawWorkerSprite(g, hs.x, hs.deskY + 5, {
        palette: hs.palette,
        state: hs.state,
        bob,
        blink: C.blinkAt(hs.workerId || (hs.worker && hs.worker.title) || 'helper', t)
      })
      const bub = workerBubbleFor(hs.state, t, hs.phase, 0.24)
      if (bub) bubbles.push({ cx: hs.x, bottom: hs.deskY - 11, ...bub, phase: hs.phase })
    }
  }

  function drawGMFgStatic(g, gm) {
    const { R, T } = g
    P.drawSign(g, gmSignSpec(gm))
    P.drawGMDeskBase(g, gm.mainDesk)
    if (gm.extraDesk && gm.extraSeat) {
      const pod = { x: gm.extraDesk.x, y: gm.extraDesk.y, w: gm.extraDesk.w }
      P.drawDeskPodBase(
        g,
        pod,
        [{ x: gm.extraSeat.x, deskY: gm.extraDesk.y, index: 20 }],
        { accent: '#e6b56b', accentDark: '#a87a34' }
      )
      drawDeskPlate(g, gm.extraDesk, gm.extraDesk.label, '#e6b56b')
    }
    if (gm.helperDesk) {
      const pod = { x: gm.helperDesk.x, y: gm.helperDesk.y, w: gm.helperDesk.w }
      const seats = gm.helperSeats.map((s, i) => ({ x: s.x, deskY: gm.helperDesk.y, index: 30 + i }))
      P.drawDeskPodBase(g, pod, seats, { accent: '#e6b56b', accentDark: '#a87a34' })
      drawDeskPlate(g, gm.helperDesk, gm.helperDesk.label, '#e6b56b')
      if (gm.helperHidden > 0) {
        const lw = Math.min(Math.max(72, gm.helperDesk.w - 8), 120)
        const lx = gm.helperDesk.x + Math.round((gm.helperDesk.w - lw) / 2)
        const ly = gm.helperDesk.y + 20
        R(lx, ly, lw, 9, 'rgba(9, 15, 27, 0.82)')
        R(lx, ly, lw, 1, '#a67f3f')
        R(lx, ly + 8, lw, 1, 'rgba(0, 0, 0, 0.35)')
        T(`另有 ${gm.helperHidden} 位专项 worker`, lx + lw / 2, ly + 5, {
          size: 4.6,
          weight: 600,
          color: '#c8d6e8',
          maxWidth: lw - 4,
          minSize: 3.2
        })
      }
    }
  }

  function drawGMFgDynamic(g, gm, t, bubbles) {
    P.drawGMDeskAnimated(g, gm.mainDesk, t)
    if (gm.extraDesk && gm.extraSeat) {
      const pod = { x: gm.extraDesk.x, y: gm.extraDesk.y, w: gm.extraDesk.w }
      P.drawDeskPodScreens(
        g,
        pod,
        [{ x: gm.extraSeat.x, deskY: gm.extraDesk.y, index: 20 }],
        { accent: '#e6b56b', accentDark: '#a87a34' },
        t
      )
      if (gm.extraSeat.state === 'working') {
        drawTypingHands(g, gm.extraSeat.x, gm.extraDesk.y, t, gm.extraSeat.phase, gm.extraSeat.palette)
      }
    }
    if (gm.helperDesk) {
      const pod = { x: gm.helperDesk.x, y: gm.helperDesk.y, w: gm.helperDesk.w }
      const seats = gm.helperSeats.map((s, i) => ({ x: s.x, deskY: gm.helperDesk.y, index: 30 + i }))
      P.drawDeskPodScreens(g, pod, seats, { accent: '#e6b56b', accentDark: '#a87a34' }, t)
      for (const hs of gm.helperSeats) {
        if (hs.state === 'working') drawTypingHands(g, hs.x, gm.helperDesk.y, t, hs.phase, hs.palette)
      }
    }
    for (const b of bubbles) C.drawBubble(g, b.cx, b.bottom, b.kind, b.color, t, b.phase)
  }

  // ---- Corridor ----

  function drawCorridorBgStatic(g, corridor) {
    const { R, T } = g
    const { x, y, w, h } = corridor
    R(x + 3, y + 2, w, h, 'rgba(3, 7, 14, 0.4)')
    R(x - 1, y - 1, w + 2, h + 2, '#070c15')
    R(x, y, w, 7, '#1b2a40')
    R(x, y, w, 1, 'rgba(255, 255, 255, 0.08)')
    R(x, y + 6, w, 1, '#c99a4f')
    R(x, y + 7, w, h - 7, '#3a4d68')
    for (let tx = x + 8; tx < x + w; tx += 16) R(tx, y + 7, 1, h - 7, 'rgba(15, 24, 38, 0.35)')
    for (let ty = y + 13; ty < y + h; ty += 6) R(x, ty, w, 1, 'rgba(15, 24, 38, 0.22)')

    R(x + 30, y + 11, w - 82, 6, '#9b3f4c')
    R(x + 30, y + 11, w - 82, 1, '#e2b76c')
    R(x + 30, y + 16, w - 82, 1, '#7a2c38')
    for (let dx = x + 44; dx < x + w - 78; dx += 24) {
      R(dx, y + 13, 10, 2, 'rgba(255, 220, 160, 0.25)')
    }

    for (let lx = x + 48; lx < x + w - 90; lx += 100) {
      R(lx, y + 1, 14, 2, '#ffe0a0')
      R(lx + 2, y + 3, 10, 2, 'rgba(255, 224, 160, 0.16)')
    }

    const cx = x + Math.round(w / 2)
    R(cx - 48, y + 1, 96, 6, '#101a2b')
    R(cx - 48, y + 1, 96, 1, 'rgba(226, 183, 108, 0.65)')
    T('ORCA · BOT 办公区', cx, y + 4.2, {
      size: 4.4,
      weight: 700,
      color: '#ffe0a0',
      maxWidth: 90,
      minSize: 3.4
    })

    const ex = x + w - 40
    R(ex - 2, y + 2, 34, 18, '#101826')
    R(ex, y + 3, 30, 16, '#8d99ae')
    R(ex + 1, y + 4, 13, 14, '#aeb9cb')
    R(ex + 16, y + 4, 13, 14, '#aeb9cb')
    R(ex + 15, y + 4, 1, 14, '#556075')
    R(ex + 25, y + 6, 2, 3, '#ffc857')
  }

  function drawCorridorBgDynamic(g, corridor, layout, t) {
    const { R } = g
    const { x, y, w } = corridor
    const ex = x + w - 40
    R(ex + 3, y + 6, 2, 2, Math.floor(t * 1.5) % 2 === 0 ? '#63e39b' : '#2f6a48')
    P.drawPlant(g, { x: x + 14, y: y + 19, size: 'sm', seed: 9 }, t)
    const span = w - 160
    const phase = t * 0.17 + 1.2
    const wave = 0.5 - 0.5 * Math.cos(phase)
    const catX = x + 52 + span * wave
    const dir = Math.sin(phase) >= 0 ? 1 : -1
    C.drawCat(g, catX, y + 18.5, dir, t, 0.5)
  }

  // ---- Project office ----

  function projectCountsLines(room) {
    if (room.totalWorkers === null) return ['人数未知']
    if (room.counts === null) return [`共 ${room.totalWorkers} · 状态未知`]
    if (room.totalWorkers === 0) return ['暂无 worker']
    const counts = room.counts
    return [
      `${stateLabel(room.managerState)} · 工作${counts.working || 0} · 等待处理${counts.blocked || 0} · 等待中${counts.waiting || 0}`,
      `空闲${counts.idle || 0} · 已完成${counts.done || 0} · 未知${counts.unknown || 0} · 共${room.totalWorkers}`
    ]
  }

  function projectSignSpec(room) {
    const pal = room.pal
    return {
      x: room.signRect.x,
      y: room.signRect.y,
      w: room.signRect.w,
      h: room.signRect.h,
      title: room.projectName,
      subtitle: room.managerName,
      detailLines: projectCountsLines(room),
      accent: pal.accent,
      accentDark: pal.accentDark,
      accentSoft: pal.accentSoft,
      icon: pal.icon,
      state: room.managerState,
      titleSize: 8.4
    }
  }

  function drawProjectBgStatic(g, room) {
    const pal = room.pal
    P.drawRoomShell(g, room.rect, {
      wallH: room.wallH,
      wall: pal.wall,
      wallStripe: pal.wallStripe,
      wainscot: pal.wainscot,
      trim: pal.trim,
      floor: '#7a5237',
      floorAlt: '#855b3c',
      floorStyle: 'wood'
    })
    P.drawDoor(g, room.doorRect, pal)
    P.drawWhiteboard(g, room.whiteboard, pal)
    P.drawClockFace(g, room.clock)
    P.drawCoffeeStationBase(g, room)
  }

  function drawProjectBgDynamic(g, room, t, bubbles) {
    const pal = room.pal
    P.drawClockHands(g, room.clock)
    P.drawWindow(g, room.windowRect, room.index, t, {
      frame: '#ecd3a0',
      frameDark: '#8d7749',
      clouds: 1,
      seed: 31 + room.index * 7
    })
    P.drawPlant(g, room.roomPlant, t)
    P.drawCoffeeStationAnimated(g, room, t)

    const mgr = room.managerInstance
    if (mgr) {
      const mgrBob = Math.sin(t * 2.0 + mgr.phase) > 0.5 ? -1 : 0
      const mgrTyping = mgr.state === 'working'
      C.drawManagerSprite(g, mgr.seat.x, mgr.seat.deskY + 5, {
        palette: mgr.palette,
        state: mgr.state,
        bob: mgrBob,
        blink: C.blinkAt(room.managerName || 'manager', t),
        raisedHand: mgrTyping && (t * 0.8 + mgr.phase) % 6 > 4.6
      })
      const mb = managerBubbleFor(mgr.state, t, mgr.phase, pal.accent)
      if (mb) bubbles.push({ cx: mgr.seat.x, bottom: mgr.seat.deskY - 13, ...mb, phase: mgr.phase })
      if (mgrTyping) drawTypingHands(g, mgr.seat.x, mgr.seat.deskY, t, mgr.phase, mgr.palette)
    }

    for (const inst of room.instances) {
      if (inst.type === 'desk') {
        const bob = Math.sin(t * 2.3 + inst.phase) > 0.55 ? -1 : 0
        C.drawWorkerSprite(g, inst.seat.x, inst.seat.deskY + 5, {
          palette: inst.palette,
          state: inst.state,
          bob,
          blink: C.blinkAt(inst.workerId || inst.worker.title, t)
        })
        const bub = workerBubbleFor(inst.state, t, inst.phase, 0.22)
        if (bub) bubbles.push({ cx: inst.seat.x, bottom: inst.seat.deskY - 11, ...bub, phase: inst.phase })
      } else {
        const pose = C.drawFloorCharacter(g, inst, t)
        let bub = null
        if (inst.unknown || inst.state === 'unknown') {
          bub = { kind: 'unknown', color: stateColor('unknown') }
        } else if (inst.alert) {
          bub = { kind: 'alert', color: stateColor(inst.state) }
        } else if (inst.state === 'working' || inst.work) {
          const cycle = ((t * 0.24 + inst.phase * 0.25) % 1 + 1) % 1
          if (cycle < 0.5) bub = { kind: 'dots', color: '#63e39b' }
        } else if (inst.rest) {
          const cycle = ((t * 0.14 + inst.phase * 0.2) % 1 + 1) % 1
          if (cycle < 0.35) bub = { kind: 'z', color: '#9fb4d4' }
        } else if (inst.kind === 'coffee' && inst.done) {
          const cycle = ((t * 0.12 + inst.phase * 0.2) % 1 + 1) % 1
          if (cycle < 0.3) bub = { kind: 'z', color: '#9fb4d4' }
        }
        if (bub) bubbles.push({ cx: pose.x, bottom: pose.feet - 16, ...bub, phase: inst.phase })
      }
    }
  }

  function drawProjectFgStatic(g, room) {
    P.drawSign(g, projectSignSpec(room))
    const pal = room.pal
    P.drawManagerDeskBase(g, room.managerDesk, pal, `${room.projectName} 经理`.trim() || '项目经理')
    const topSeats = room.seats.filter((s) => s.pod === 'top')
    const bottomSeats = room.seats.filter((s) => s.pod === 'bottom')
    P.drawDeskPodBase(g, room.topPod, topSeats, pal)
    P.drawDeskPodBase(g, room.bottomPod, bottomSeats, pal)
  }

  function drawProjectFgDynamic(g, room, t, bubbles) {
    const { R, T } = g
    const pal = room.pal
    const { x, y, w } = room.rect
    P.drawManagerDeskAnimated(g, room.managerDesk, pal, t)
    const topSeats = room.seats.filter((s) => s.pod === 'top')
    const bottomSeats = room.seats.filter((s) => s.pod === 'bottom')
    P.drawDeskPodScreens(g, room.topPod, topSeats, pal, t)
    P.drawDeskPodScreens(g, room.bottomPod, bottomSeats, pal, t)
    for (const inst of room.instances) {
      if (inst.type === 'desk') {
        drawTypingHands(g, inst.seat.x, inst.seat.deskY, t, inst.phase, inst.palette)
      }
    }
    for (const b of bubbles) C.drawBubble(g, b.cx, b.bottom, b.kind, b.color, t, b.phase)

    let badge = null
    if (room.totalWorkers === null) {
      badge = { text: '人数未知', color: '#ffc857' }
    } else if (room.totalWorkers === 0) {
      badge = { text: '暂无 worker', color: '#9fb0c7' }
    } else if (room.hiddenCount > 0) {
      badge = { text: `另有 ${room.hiddenCount} 位 worker`, color: '#c8d6e8' }
    }
    if (badge) {
      const cw = Math.min(Math.max(0, w - 94), 110)
      if (cw > 44) {
        R(x + 34, y + 135, cw, 10, 'rgba(9, 15, 27, 0.82)')
        R(x + 34, y + 135, cw, 1, pal.accentDark)
        R(x + 34, y + 144, cw, 1, 'rgba(0, 0, 0, 0.35)')
        T(badge.text, x + 34 + cw / 2, y + 140.2, {
          size: 4.7,
          weight: 600,
          color: badge.color,
          maxWidth: cw - 4,
          minSize: 3.2
        })
      }
    }
  }

  // ---- Layer cache ----

  function createLayerCache(options) {
    const opts = options || {}
    const rawMaxBytes = opts.maxBytes !== undefined ? opts.maxBytes : opts.maxCacheBytes
    const maxBytes =
      typeof rawMaxBytes === 'number' && rawMaxBytes >= 0
        ? Math.floor(rawMaxBytes)
        : SH.RENDER_CACHE_BUDGET_BYTES
    let enabled = opts.enabled !== false
    const entries = new Map()
    let usedBytes = 0
    const stats = {
      hits: 0,
      misses: 0,
      builds: 0,
      blits: 0,
      fallbacks: 0,
      overBudget: 0,
      evictions: 0,
      invalidations: 0
    }

    function createCanvas(width, height) {
      try {
        if (typeof global.OffscreenCanvas === 'function') {
          return new global.OffscreenCanvas(width, height)
        }
      } catch (_error) {
        // try DOM canvas below
      }
      try {
        if (global.document && typeof global.document.createElement === 'function') {
          const canvas = global.document.createElement('canvas')
          canvas.width = width
          canvas.height = height
          if (canvas && typeof canvas.getContext === 'function') return canvas
        }
      } catch (_error) {
        // no layer backend
      }
      return null
    }

    function releaseCanvas(canvas) {
      if (!canvas) return
      try {
        canvas.width = 0
        canvas.height = 0
      } catch (_error) {
        // ignore release failure
      }
    }

    function releaseEntry(entry) {
      if (!entry) return
      releaseCanvas(entry.canvas)
      usedBytes -= entry.bytes
      if (usedBytes < 0) usedBytes = 0
    }

    function prune(activeIds) {
      if (!entries.size) return
      const keep = new Set(activeIds)
      for (const [id, entry] of entries) {
        if (keep.has(id)) continue
        releaseEntry(entry)
        entries.delete(id)
        stats.evictions += 1
      }
    }

    function draw(gMain, view, id, sig, bounds, drawFn) {
      if (!enabled) {
        stats.fallbacks += 1
        drawFn(gMain)
        return
      }
      const s = view.s
      const ox = Math.max(0, Math.round(bounds.x * s))
      const oy = Math.max(0, Math.round(bounds.y * s))
      const ox2 = Math.min(view.canvasWidth, Math.round((bounds.x + bounds.w) * s))
      const oy2 = Math.min(view.canvasHeight, Math.round((bounds.y + bounds.h) * s))
      const width = ox2 - ox
      const height = oy2 - oy
      if (width <= 0 || height <= 0) {
        stats.fallbacks += 1
        drawFn(gMain)
        return
      }
      const existing = entries.get(id)
      if (
        existing &&
        existing.sig === sig &&
        existing.ox === ox &&
        existing.oy === oy &&
        existing.width === width &&
        existing.height === height
      ) {
        try {
          gMain.ctx.drawImage(existing.canvas, ox, oy)
          stats.hits += 1
          stats.blits += 1
          return
        } catch (_error) {
          releaseEntry(existing)
          entries.delete(id)
          stats.invalidations += 1
        }
      }
      if (existing) {
        releaseEntry(existing)
        entries.delete(id)
        stats.invalidations += 1
      }
      const bytes = width * height * 4
      if (usedBytes + bytes > maxBytes) {
        stats.overBudget += 1
        stats.fallbacks += 1
        drawFn(gMain)
        return
      }
      const canvas = createCanvas(width, height)
      if (!canvas) {
        stats.misses += 1
        stats.fallbacks += 1
        drawFn(gMain)
        return
      }
      let layerCtx = null
      try {
        layerCtx = canvas.getContext('2d')
      } catch (_error) {
        layerCtx = null
      }
      if (!layerCtx) {
        releaseCanvas(canvas)
        stats.misses += 1
        stats.fallbacks += 1
        drawFn(gMain)
        return
      }
      stats.misses += 1
      try {
        const layerG = P.makePainter(layerCtx, canvas, view.theme, {
          s,
          ox,
          oy,
          fontEpoch: view.fontEpoch
        })
        drawFn(layerG)
      } catch (_error) {
        releaseCanvas(canvas)
        stats.fallbacks += 1
        drawFn(gMain)
        return
      }
      usedBytes += bytes
      stats.builds += 1
      const entry = { sig, ox, oy, width, height, bytes, canvas }
      entries.set(id, entry)
      try {
        gMain.ctx.drawImage(canvas, ox, oy)
        stats.blits += 1
      } catch (_error) {
        releaseEntry(entry)
        entries.delete(id)
        stats.fallbacks += 1
        drawFn(gMain)
      }
    }

    function releaseAll() {
      for (const entry of entries.values()) releaseEntry(entry)
      entries.clear()
    }

    function getStats() {
      return {
        enabled,
        budgetBytes: maxBytes,
        bytes: usedBytes,
        layers: entries.size,
        hits: stats.hits,
        misses: stats.misses,
        builds: stats.builds,
        blits: stats.blits,
        fallbacks: stats.fallbacks,
        overBudget: stats.overBudget,
        evictions: stats.evictions,
        invalidations: stats.invalidations
      }
    }

    return {
      draw,
      prune,
      releaseAll,
      getStats,
      setEnabled(value) {
        enabled = Boolean(value)
        if (!enabled) releaseAll()
      }
    }
  }

  function globalSignature(view) {
    return `${view.theme}|${view.canvasWidth}x${view.canvasHeight}|${SH.FONT}|${view.fontEpoch}`
  }

  function roomVisibleSignature(room) {
    const p = room.pal
    const c = room.counts
    const instances = room.instances
      .map((inst) =>
        [
          inst.type,
          inst.kind || '',
          inst.workerId,
          inst.state,
          (inst.worker && inst.worker.title) || '',
          inst.seat ? `${inst.seat.x},${inst.seat.deskY}` : '',
          inst.lane ? `${inst.lane.y},${inst.lane.x1},${inst.lane.x2}` : '',
          inst.alert ? 1 : 0,
          inst.rest ? 1 : 0,
          inst.work ? 1 : 0,
          inst.done ? 1 : 0,
          inst.unknown ? 1 : 0
        ].join(':')
      )
      .join(';')
    return [
      room.projectId,
      room.index,
      room.projectName,
      room.managerName,
      room.managerState,
      room.totalWorkers,
      room.hiddenCount,
      room.visibleWorkers,
      room.rect.x,
      room.rect.y,
      room.rect.w,
      room.rect.h,
      c
        ? `${c.working},${c.blocked},${c.waiting},${c.idle},${c.done},${c.unknown},${c.total}`
        : 'null',
      p.accent,
      p.accentDark,
      p.accentSoft,
      p.icon,
      p.wall,
      p.wallStripe,
      p.wainscot,
      p.trim,
      room.managerInstance ? `${room.managerInstance.state}:${room.managerInstance.phase}` : '',
      instances,
      room.project && room.project.overflow !== undefined ? room.project.overflow : ''
    ].join('|')
  }

  function gmVisibleSignature(gm) {
    const manager = gm.generalManager
    return [
      gm.rect.x,
      gm.rect.y,
      gm.rect.w,
      gm.rect.h,
      gm.loading ? 1 : 0,
      gm.loadingText || '',
      gm.mode || '',
      gm.state,
      gm.hasGeneralManager ? 1 : 0,
      manager ? `${manager.name || ''}:${manager.state || ''}:${manager.chats === undefined ? '' : manager.chats}` : '',
      gm.extras.map((e) => `${(e && e.name) || ''}:${(e && e.state) || ''}`).join(','),
      gm.helpers.map((h) => `${(h && (h.id || h.name || h.title)) || ''}:${(h && h.state) || ''}`).join(','),
      gm.extraSeat ? `${gm.extraSeat.state}:${gm.extraSeat.phase}` : '',
      gm.helperSeats.map((s) => `${s.workerId}:${s.state}:${s.phase}`).join(','),
      gm.helperHidden,
      gm.lounge ? 1 : 0,
      gm.extraDesk ? 1 : 0,
      gm.helperDesk ? 1 : 0
    ].join('|')
  }

  function corridorSignature(corridor) {
    return `${corridor.x},${corridor.y},${corridor.w},${corridor.h}`
  }

  function roomLayerIds(rooms) {
    const seen = new Map()
    return rooms.map((room) => {
      const base = String(room.projectId || 'room')
      const count = seen.get(base) || 0
      seen.set(base, count + 1)
      return count === 0 ? `room:${base}` : `room:${base}#${count}`
    })
  }

  function drawScene(ctx, canvas, layout, snapshot, theme, t, options) {
    const opts = options || {}
    const cache = opts.cache || null
    const fontEpoch = opts.fontEpoch === undefined ? 0 : opts.fontEpoch
    const s = canvas.width / SH.W
    const view = {
      s,
      theme,
      fontEpoch,
      canvasWidth: canvas.width,
      canvasHeight: canvas.height
    }
    const g = P.makePainter(ctx, canvas, theme, { s, ox: 0, oy: 0, fontEpoch })
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    drawBackdrop(g, layout)

    const ids = roomLayerIds(layout.rooms)
    if (cache) {
      const active = ['gm:bg', 'gm:fg', 'corridor:bg']
      for (const id of ids) {
        active.push(`${id}:bg`, `${id}:fg`)
      }
      cache.prune(active)
    }
    const baseSig = globalSignature(view)
    const drawLayer = (id, sig, bounds, drawFn) => {
      if (cache) cache.draw(g, view, id, sig, bounds, drawFn)
      else drawFn(g)
    }

    const gm = layout.gm
    const gmSig = `${baseSig}|gm|${gmVisibleSignature(gm)}`
    const gmBounds = {
      x: 0,
      y: 0,
      w: SH.W,
      h: Math.min(layout.H, gm.rect.y + gm.rect.h + 8)
    }
    drawLayer('gm:bg', `${gmSig}|bg`, gmBounds, (layer) => drawGMBgStatic(layer, gm))
    const gmBubbles = []
    drawGMBgDynamic(g, gm, t, gmBubbles)
    drawLayer('gm:fg', `${gmSig}|fg`, gmBounds, (layer) => drawGMFgStatic(layer, gm))
    drawGMFgDynamic(g, gm, t, gmBubbles)

    const corridor = layout.corridor
    const corridorBounds = {
      x: 0,
      y: Math.max(0, corridor.y - 2),
      w: SH.W,
      h: Math.min(layout.H, corridor.y - Math.max(0, corridor.y - 2) + corridor.h + 6)
    }
    drawLayer(
      'corridor:bg',
      `${baseSig}|corridor|${corridorSignature(corridor)}`,
      corridorBounds,
      (layer) => drawCorridorBgStatic(layer, corridor)
    )
    drawCorridorBgDynamic(g, corridor, layout, t)

    for (let index = 0; index < layout.rooms.length; index += 1) {
      const room = layout.rooms[index]
      const id = ids[index]
      const sig = `${baseSig}|${roomVisibleSignature(room)}`
      const bounds = {
        x: room.rect.x - 3,
        y: room.rect.y - 3,
        w: room.rect.w + 23,
        h: room.rect.h + 10
      }
      drawLayer(`${id}:bg`, `${sig}|bg`, bounds, (layer) => drawProjectBgStatic(layer, room))
      const bubbles = []
      drawProjectBgDynamic(g, room, t, bubbles)
      drawLayer(`${id}:fg`, `${sig}|fg`, bounds, (layer) => drawProjectFgStatic(layer, room))
      drawProjectFgDynamic(g, room, t, bubbles)
    }

    if (layout.rooms.length === 0) {
      let message = '暂无项目经理 bot'
      if (layout.loading) message = layout.loadingText || '正在读取 Orca 实时状态…'
      else if (layout.source === 'error') {
        message = layout.mode === 'sample' ? '示例数据读取失败' : '实时数据读取失败'
      }
      g.T(message, SH.W / 2, layout.gridY + 26, {
        size: 11,
        weight: 700,
        color: layout.source === 'error' ? '#ffc857' : '#cfe0f5',
        maxWidth: SH.W - 60,
        minSize: 7
      })
    }
  }

  SH.createLayerCache = createLayerCache
  SH.drawScene = drawScene
  SH.managerBubbleFor = managerBubbleFor
  SH.workerBubbleFor = workerBubbleFor
})(window)
