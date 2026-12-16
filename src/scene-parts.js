(function (global) {
  'use strict'

  const SH = global.BotOffice
  const { FONT, SKIES, BOOK_COLORS, hash } = SH

  const TEXT_LAYOUT_CACHE_LIMIT = 4096
  const textLayoutCache = new Map()
  let measureHits = 0
  let measureMisses = 0

  function clearMeasureCache() {
    textLayoutCache.clear()
    measureHits = 0
    measureMisses = 0
  }

  function getMeasureCacheStats() {
    return { size: textLayoutCache.size, hits: measureHits, misses: measureMisses }
  }

  function layoutText(ctx, s, fontEpoch, text, size, weight, maxWidth, minSize) {
    const key = `${fontEpoch}|${s}|${weight}|${size}|${maxWidth}|${minSize}|${text}`
    const cached = textLayoutCache.get(key)
    if (cached) {
      measureHits += 1
      return cached
    }
    measureMisses += 1
    const fontFor = (px) => `${weight} ${px}px ${FONT}`
    let content = text
    let px = Math.max(5, Math.round(size * s))
    const minPx = Math.max(5, Math.round(minSize * s))
    ctx.font = fontFor(px)
    if (maxWidth > 0) {
      const maxPx = maxWidth * s
      while (px > minPx && ctx.measureText(content).width > maxPx) {
        px -= 1
        ctx.font = fontFor(px)
      }
      if (ctx.measureText(content).width > maxPx) {
        const chars = [...content]
        const build = (keep) => {
          if (keep >= chars.length) return content
          const head = Math.max(1, Math.ceil(keep * 0.55))
          const tail = Math.max(0, keep - head - 1)
          return `${chars.slice(0, head).join('')}…${tail > 0 ? chars.slice(-tail).join('') : ''}`
        }
        let keep = chars.length - 1
        while (keep > 1 && ctx.measureText(build(keep)).width > maxPx) keep -= 1
        content = build(keep)
      }
    }
    const result = { content, px }
    if (textLayoutCache.size >= TEXT_LAYOUT_CACHE_LIMIT) textLayoutCache.clear()
    textLayoutCache.set(key, result)
    return result
  }

  function makePainter(ctx, canvas, theme, view) {
    const s = view && view.s !== undefined ? view.s : canvas.width / SH.W
    const offsetX = view && view.ox ? view.ox : 0
    const offsetY = view && view.oy ? view.oy : 0
    const fontEpoch = view && view.fontEpoch !== undefined ? view.fontEpoch : 0
    const PX = (v) => Math.round(v * s) - offsetX
    const PY = (v) => Math.round(v * s) - offsetY

    function R(x, y, w, h, color) {
      const x0 = PX(x)
      const y0 = PY(y)
      const x1 = PX(x + w)
      const y1 = PY(y + h)
      if (x1 <= x0 || y1 <= y0) return
      ctx.fillStyle = color
      ctx.fillRect(x0, y0, x1 - x0, y1 - y0)
    }

    function T(text, x, y, opts) {
      const o = opts || {}
      const size = o.size === undefined ? 8 : o.size
      const weight = o.weight === undefined ? 600 : o.weight
      const color = o.color || '#ffffff'
      const align = o.align || 'center'
      const baseline = o.baseline || 'middle'
      const maxWidth = o.maxWidth || 0
      const minSize = o.minSize === undefined ? 4.5 : o.minSize
      const alpha = o.alpha === undefined ? 1 : o.alpha
      const rawContent = String(text)
      const layout = layoutText(ctx, s, fontEpoch, rawContent, size, weight, maxWidth, minSize)
      ctx.save()
      ctx.globalAlpha = alpha
      ctx.fillStyle = color
      ctx.textAlign = align
      ctx.textBaseline = baseline
      ctx.font = `${weight} ${layout.px}px ${FONT}`
      ctx.fillText(layout.content, PX(x), PY(y))
      ctx.restore()
    }

    function clipRect(x, y, w, h, fn) {
      ctx.save()
      ctx.beginPath()
      ctx.rect(PX(x), PY(y), PX(x + w) - PX(x), PY(y + h) - PY(y))
      ctx.clip()
      fn()
      ctx.restore()
    }

    return { ctx, s, P: PX, R, T, clipRect, theme }
  }

  function drawRoomShell(g, rect, opts) {
    const { R } = g
    const { x, y, w, h } = rect
    const wallH = opts.wallH === undefined ? 52 : opts.wallH
    R(x + 4, y + 4, w, h, 'rgba(3, 7, 14, 0.45)')
    R(x - 1, y - 1, w + 2, h + 2, '#070c15')
    R(x, y, w, wallH, opts.wall)
    for (let sx = x + 10; sx < x + w - 4; sx += 16) {
      R(sx, y + 2, 2, wallH - 6, opts.wallStripe)
    }
    R(x, y, w, 2, 'rgba(255, 255, 255, 0.07)')
    R(x, y + wallH - 11, w, 9, opts.wainscot)
    for (let sx = x + 14; sx < x + w - 8; sx += 28) {
      R(sx, y + wallH - 9, 1, 6, 'rgba(255, 255, 255, 0.06)')
    }
    R(x, y + wallH - 2, w, 2, opts.trim)
    R(x, y + wallH, w, 1, '#141d2c')
    R(x, y + wallH, w, h - wallH, opts.floor)

    if (opts.floorStyle === 'wood') {
      let row = 0
      for (let fy = y + wallH + 1; fy < y + h; fy += 6) {
        const ph = Math.min(6, y + h - fy)
        if (row % 2 === 1) R(x, fy, w, ph, opts.floorAlt || '#855b3c')
        R(x, fy + ph - 1, w, 1, 'rgba(38, 22, 12, 0.35)')
        const offset = row % 2 === 0 ? 0 : 14
        for (let sx = x + 18 + offset; sx < x + w - 2; sx += 30) {
          R(sx, fy, 1, ph - 1, 'rgba(38, 22, 12, 0.22)')
        }
        for (let sx = x + 8; sx < x + w - 6; sx += 23) {
          const grain = (hash(`${sx}-${fy}`) % 4) * 7
          if (grain % 2 === 0) R(sx + grain, fy + 2, 4, 1, 'rgba(255, 226, 180, 0.07)')
        }
        row += 1
      }
    } else if (opts.floorStyle === 'carpet') {
      for (let ty = y + wallH + 4; ty < y + h - 2; ty += 10) {
        for (let tx = x + 10; tx < x + w - 4; tx += 14) {
          const alt = ((tx - x) / 14 + (ty - y) / 10) % 2 === 0
          if (alt) R(tx, ty, 4, 4, opts.floorPattern || 'rgba(255,255,255,0.06)')
        }
      }
    }

    R(x, y + wallH, 3, h - wallH, 'rgba(0, 0, 0, 0.18)')
    R(x + w - 2, y + wallH, 2, h - wallH, 'rgba(255, 255, 255, 0.04)')
  }

  function drawWindow(g, rect, variant, t, opts) {
    const { R, clipRect } = g
    const o = opts || {}
    const { x, y, w, h } = rect
    const frame = o.frame || '#e2b76c'
    const frameDark = o.frameDark || '#8a6a34'
    const sky = o.sky || SKIES[variant % SKIES.length]
    const seed = o.seed || Math.round(x + y)

    R(x - 2, y - 2, w + 4, h + 4, frameDark)
    R(x - 1, y - 1, w + 2, h + 2, frame)

    clipRect(x, y, w, h, () => {
      const bandH = h / sky.length
      for (let i = 0; i < sky.length; i += 1) {
        R(x, y + i * bandH, w, bandH + 1, sky[i])
      }

      if (o.skyline) {
        R(x + Math.round(w * 0.7), y + Math.round(h * 0.38), 7, 7, '#ffd27a')
        R(x + Math.round(w * 0.7) + 1, y + Math.round(h * 0.38) - 1, 5, 1, '#ffe6a8')
        R(x + Math.round(w * 0.7) - 1, y + Math.round(h * 0.38) + 1, 1, 5, '#ffe6a8')
      } else {
        R(x + w - 12, y + 4, 4, 4, '#fff0bf')
        R(x + w - 11, y + 3, 2, 1, '#fff7d9')
      }

      const clouds = o.clouds === undefined ? 2 : o.clouds
      for (let i = 0; i < clouds; i += 1) {
        const span = w + 30
        const speed = 2.4 + i * 1.3
        const cx = x - 16 + (((t * speed + i * 29 + (hash(`${seed}-${i}`) % 23)) % span) + span) % span
        const cy = y + 3 + i * 4
        R(cx, cy + 1, 11, 2, 'rgba(255, 244, 232, 0.55)')
        R(cx + 2, cy, 6, 1, 'rgba(255, 244, 232, 0.55)')
        R(cx + 7, cy + 2, 4, 1, 'rgba(255, 244, 232, 0.45)')
      }

      if (o.skyline) {
        const count = 11
        for (let i = 0; i < count; i += 1) {
          const bw = Math.max(7, Math.round(w / count) + (hash(`b${seed}-${i}`) % 4))
          const bx = x - 2 + Math.round((i * (w + 4)) / count)
          const bh = 6 + (hash(`h${seed}-${i}`) % Math.max(4, Math.round(h * 0.48)))
          const by = y + h - bh
          R(bx, by, bw, bh, i % 2 === 0 ? '#171e34' : '#1d2640')
          if (i % 3 === 0) R(bx + 2, by - 2, 1, 2, '#171e34')
          for (let wy = by + 2; wy < y + h - 1; wy += 3) {
            for (let wx = bx + 2; wx < bx + bw - 1; wx += 3) {
              const lit = (hash(`w${seed}-${i}-${wx}-${wy}`) % 5) < 2
              if (lit) {
                const flicker = Math.sin(t * 1.8 + wx + wy) > -0.7
                R(wx, wy, 1, 1, flicker ? (hash(`c${i}-${wx}`) % 2 ? '#ffd27a' : '#ffe9b0') : '#2b3552')
              }
            }
          }
        }
      } else {
        for (let i = 0; i < 5; i += 1) {
          const bw = 6 + (hash(`p${seed}-${i}`) % 5)
          const bx = x + Math.round((i * w) / 5)
          const bh = 3 + (hash(`q${seed}-${i}`) % 5)
          R(bx, y + h - bh, bw, bh, 'rgba(26, 36, 58, 0.65)')
        }
      }

      R(x + 3, y + 2, 1, h - 4, 'rgba(255, 255, 255, 0.10)')
      R(x + 5, y + 3, 1, h - 7, 'rgba(255, 255, 255, 0.06)')
    })

    R(x, y, 2, h, frame)
    R(x + w - 2, y, 2, h, frame)
    R(x - 2, y + h, w + 4, 2, frameDark)
    if (o.skyline) {
      R(x + Math.round(w / 2) - 1, y, 2, h, frame)
      R(x, y + Math.round(h / 2) - 1, w, 2, frame)
    } else {
      R(x + Math.round(w / 2), y, 1, h, frame)
      R(x, y + Math.round(h / 2), w, 1, frame)
    }
    R(x + 2, y, w - 4, 2, 'rgba(10, 14, 24, 0.3)')
  }

  function drawCurtain(g, rect, t) {
    const { R } = g
    const { x, y, w, h } = rect
    R(x - 11, y - 4, w + 22, 2, '#c99a4f')
    R(x - 12, y - 5, 3, 4, '#e2b76c')
    R(x + w + 9, y - 5, 3, 4, '#e2b76c')
    const sway = Math.round(Math.sin(t * 0.8) * 0.5)
    R(x - 8 + sway, y - 2, 8, h + 4, '#7a2e42')
    R(x - 6 + sway, y - 2, 2, h + 4, '#963a51')
    R(x - 2, y - 2, 2, h + 4, '#632435')
    R(x - 9, y + Math.round(h * 0.66), 10, 2, '#e2b76c')
    R(x + w - sway, y - 2, 8, h + 4, '#7a2e42')
    R(x + w + 2 - sway, y - 2, 2, h + 4, '#963a51')
    R(x + w - 2, y - 2, 2, h + 4, '#632435')
    R(x + w - 1, y + Math.round(h * 0.66), 10, 2, '#e2b76c')
  }

  function drawBookshelf(g, rect) {
    const { R } = g
    const { x, y, w, h } = rect
    R(x + 2, y + 2, w, h, 'rgba(0, 0, 0, 0.25)')
    R(x - 1, y - 1, w + 2, h + 2, '#231710')
    R(x, y, w, h, '#4a3223')
    R(x + 1, y + 1, w - 2, h - 2, '#2e2018')
    const rows = 3
    const rowH = Math.floor((h - 2) / rows)
    for (let row = 0; row < rows; row += 1) {
      const shelfY = y + 1 + row * rowH
      R(x + 2, shelfY + rowH - 2, w - 4, 2, '#6d4b31')
      R(x + 2, shelfY + rowH - 2, w - 4, 1, '#8c6445')
      let bx = x + 4
      let col = 0
      while (bx < x + w - 4) {
        const bw = 2 + (hash(`book-${row}-${col}`) % 2)
        const bh = Math.max(4, rowH - 5 - (hash(`bh-${row}-${col}`) % 3))
        if (bx + bw > x + w - 3) break
        const color = BOOK_COLORS[hash(`bc-${row}-${col}`) % BOOK_COLORS.length]
        R(bx, shelfY + rowH - 2 - bh, bw, bh, color)
        if (hash(`bd-${row}-${col}`) % 3 === 0) R(bx, shelfY + rowH - 2 - bh + 2, bw, 1, 'rgba(255,255,255,0.35)')
        bx += bw + (hash(`bg-${row}-${col}`) % 2)
        col += 1
      }
    }
    R(x, y, 2, h, '#5d402c')
    R(x + w - 2, y, 2, h, '#36261b')
    R(x - 2, y - 2, w + 4, 3, '#6d4b31')
    R(x - 2, y - 2, w + 4, 1, '#8c6445')
  }

  function drawWhiteboard(g, rect, pal) {
    const { R } = g
    const { x, y, w, h } = rect
    R(x - 1, y - 1, w + 2, h + 2, '#172233')
    R(x, y, w, h, '#e8eef1')
    R(x, y, w, 2, '#f8fbfc')
    R(x, y + h - 2, w, 1, 'rgba(40, 55, 75, 0.14)')
    R(x + 3, y + h + 1, w - 6, 1, '#93a1b3')
    R(x + 4, y + 3, 15, 2, pal.accent)
    R(x + 21, y + 3, 9, 2, '#93a2b5')
    for (let i = 0; i < 3; i += 1) {
      const lw = 12 + ((hash(`${x}-${i}`) % 11))
      R(x + 4, y + 7 + i * 2, lw, 1, i === 1 ? '#7c8ca1' : '#a3b0c0')
    }
    R(x + w - 12, y + 3, 4, 4, '#ffe07a')
    R(x + w - 17, y + 8, 4, 4, '#ffb3c7')
    R(x + w - 10, y + 10, 4, 4, '#9fe0ff')
    R(x + 4, y + h - 5, 3, 4, pal.accent)
    R(x + 8, y + h - 6, 3, 5, pal.accentDark)
    R(x + 12, y + h - 4, 3, 3, '#91a0b4')
  }

  function drawFramedArt(g, rect, accent) {
    const { R } = g
    const { x, y, w, h } = rect
    R(x - 2, y - 2, w + 4, h + 4, '#231a12')
    R(x - 1, y - 1, w + 2, h + 2, '#d8ae65')
    R(x + 1, y + 1, w - 2, h - 2, '#1c2b44')
    R(x + 3, y + h - 8, w - 6, 6, '#24476b')
    R(x + 4, y + h - 11, 5, 4, '#3b6f94')
    R(x + 10, y + h - 14, 6, 7, '#4f88ad')
    R(x + 17, y + h - 10, 5, 3, '#2f5a7d')
    R(x + w - 11, y + 4, 4, 4, '#ffe2a0')
    R(x + 5, y + 5, 2, 2, accent)
    R(x + 9, y + 6, 2, 2, '#9fb4d4')
  }

  function drawClockFace(g, clock) {
    const { R } = g
    const { cx, cy, r } = clock
    for (let dy = -r; dy <= r; dy += 1) {
      const half = Math.round(Math.sqrt(Math.max(0, r * r - dy * dy)))
      R(cx - half, cy + dy, half * 2 + 1, 1, '#d8ae65')
    }
    const ri = r - 1
    for (let dy = -ri; dy <= ri; dy += 1) {
      const half = Math.round(Math.sqrt(Math.max(0, ri * ri - dy * dy)))
      R(cx - half, cy + dy, half * 2 + 1, 1, '#f5ecd6')
    }
    for (const [dx, dy] of [
      [0, -ri],
      [ri, 0],
      [0, ri],
      [-ri, 0]
    ]) {
      R(cx + dx, cy + dy, 1, 1, '#6d5a3e')
    }
    R(cx, cy, 1, 1, '#d8ae65')
  }

  function drawClockHands(g, clock) {
    const { R } = g
    const { cx, cy, r } = clock
    const ri = r - 1
    const now = new Date()
    const minutes = now.getMinutes() + now.getSeconds() / 60
    const hours = (now.getHours() % 12) + minutes / 60
    const hand = (angle, length, color) => {
      const dx = Math.cos(angle - Math.PI / 2)
      const dy = Math.sin(angle - Math.PI / 2)
      for (let i = 1; i <= length; i += 1) {
        R(Math.round(cx + dx * i), Math.round(cy + dy * i), 1, 1, color)
      }
    }
    hand((hours / 12) * Math.PI * 2, Math.max(1, r - 3), '#2b2b38')
    hand((minutes / 60) * Math.PI * 2, Math.max(2, r - 2), '#b5473f')
  }

  function drawClock(g, clock) {
    drawClockFace(g, clock)
    drawClockHands(g, clock)
  }

  function drawDoor(g, rect, pal) {
    const { R } = g
    const { x, y, w, h } = rect
    R(x - 1, y - 1, w + 2, h + 1, '#141d2c')
    R(x, y, w, h, '#2a3548')
    R(x + 1, y + 1, w - 2, h - 2, pal.accentDark)
    R(x + 2, y + 2, w - 4, h - 4, pal.accent)
    R(x + 4, y + 4, w - 8, 5, '#17283b')
    R(x + 5, y + 5, w - 10, 3, 'rgba(255, 226, 160, 0.55)')
    R(x + 4, y + h - 8, w - 8, 1, 'rgba(0, 0, 0, 0.22)')
    R(x + w - 4, y + Math.round(h * 0.56), 2, 2, '#ffe2a0')
    R(x - 1, y + h, w + 2, 1, '#1b2537')
  }

  function drawProjectIcon(g, kind, x, y, accent, accentDark, accentSoft) {
    const { R } = g
    R(x, y, 11, 11, '#0a1322')
    R(x, y, 11, 1, 'rgba(255,255,255,0.08)')
    if (kind === 'chip') {
      R(x + 3, y + 3, 5, 5, accent)
      R(x + 5, y + 5, 2, 2, '#0a1322')
      for (const [px, py] of [
        [4, 2],
        [6, 2],
        [4, 9],
        [6, 9],
        [2, 4],
        [2, 6],
        [9, 4],
        [9, 6]
      ]) {
        R(x + px, y + py, 1, 1, accentSoft || accent)
      }
    } else if (kind === 'server') {
      R(x + 2, y + 2, 7, 3, accent)
      R(x + 2, y + 6, 7, 3, accentDark)
      R(x + 7, y + 3, 1, 1, '#f6fbff')
      R(x + 7, y + 7, 1, 1, '#ffe07a')
      R(x + 3, y + 3, 3, 1, 'rgba(0,0,0,0.25)')
      R(x + 3, y + 7, 3, 1, 'rgba(0,0,0,0.25)')
    } else if (kind === 'window') {
      R(x + 2, y + 2, 7, 7, accent)
      R(x + 3, y + 4, 5, 4, '#102338')
      R(x + 3, y + 2, 1, 1, '#fff')
      R(x + 5, y + 2, 1, 1, accentSoft || accent)
      R(x + 4, y + 5, 3, 1, accentSoft || accent)
      R(x + 4, y + 6, 2, 1, '#7fd6ff')
    } else if (kind === 'rocket') {
      R(x + 5, y + 1, 2, 1, accentSoft || accent)
      R(x + 5, y + 2, 2, 5, accent)
      R(x + 4, y + 3, 1, 3, accentSoft || accent)
      R(x + 3, y + 5, 2, 2, accentDark)
      R(x + 7, y + 5, 2, 2, accentDark)
      R(x + 5, y + 8, 2, 2, '#ffd27a')
    } else if (kind === 'bolt') {
      R(x + 6, y + 1, 2, 3, accent)
      R(x + 4, y + 4, 3, 2, accentSoft || accent)
      R(x + 3, y + 5, 2, 1, accent)
      R(x + 5, y + 6, 2, 4, accent)
      R(x + 4, y + 8, 1, 2, accentDark)
    } else if (kind === 'gm') {
      R(x + 2, y + 5, 7, 4, accent)
      R(x + 2, y + 4, 1, 1, accent)
      R(x + 5, y + 3, 1, 2, accent)
      R(x + 8, y + 4, 1, 1, accent)
      R(x + 4, y + 6, 1, 2, '#fff0c2')
      R(x + 6, y + 6, 1, 2, '#fff0c2')
    }
  }

  function drawSign(g, spec) {
    const { R, T } = g
    const { x, y, w, h } = spec
    const accent = spec.accent || '#e2b76c'
    R(x + 1.5, y + 2, w, h, 'rgba(0, 0, 0, 0.35)')
    R(x, y, w, h, '#101a2b')
    R(x, y, w, 2, accent)
    R(x, y + h - 2, w, 2, accent)
    R(x, y, 2, h, accent)
    R(x + w - 2, y, 2, h, accent)
    R(x + 2, y + 2, w - 4, 1, 'rgba(255, 255, 255, 0.12)')
    R(x + 3, y + 3, 1, 1, '#ffe9b5')
    R(x + w - 4, y + 3, 1, 1, '#ffe9b5')
    R(x + 3, y + h - 4, 1, 1, '#ffe9b5')
    R(x + w - 4, y + h - 4, 1, 1, '#ffe9b5')
    drawProjectIcon(g, spec.icon || 'chip', x + 8, y + Math.round((h - 11) / 2), accent, spec.accentDark || '#1a2a40', spec.accentSoft)
    const textX = x + 23
    const textW = w - 31
    const detailLines = Array.isArray(spec.detailLines)
      ? spec.detailLines.filter(Boolean)
      : spec.detail
        ? [spec.detail]
        : []
    if (detailLines.length > 0) {
      T(spec.title, textX, y + 8.4, {
        size: spec.titleSize || 8.3,
        weight: 700,
        color: spec.titleColor || '#fff3d4',
        align: 'left',
        maxWidth: textW,
        minSize: 6
      })
      const dotColor = SH.stateColor(spec.state)
      R(textX, y + 13.6, 3, 3, dotColor)
      R(textX, y + 13.6, 3, 1, 'rgba(255,255,255,0.35)')
      T(spec.subtitle, textX + 5, y + 15.2, {
        size: 5.2,
        weight: 600,
        color: spec.subtitleColor || '#c6d4e6',
        align: 'left',
        maxWidth: Math.max(30, textW - 5),
        minSize: 4
      })
      const lineYs = detailLines.length > 1 ? [21, 26.2] : [22.6]
      detailLines.forEach((line, index) => {
        const lineY = lineYs[Math.min(index, lineYs.length - 1)]
        T(line, textX, y + lineY, {
          size: spec.detailSize || 4.8,
          weight: 600,
          color: spec.detailColor || '#9fb4d4',
          align: 'left',
          maxWidth: textW,
          minSize: spec.detailMinSize || 4
        })
      })
      return
    }
    T(spec.title, textX, y + 8, {
      size: spec.titleSize || 8.3,
      weight: 700,
      color: spec.titleColor || '#fff3d4',
      align: 'left',
      maxWidth: textW,
      minSize: 6
    })
    const dotColor = SH.stateColor(spec.state)
    R(textX, y + 14.5, 3, 3, dotColor)
    R(textX, y + 14.5, 3, 1, 'rgba(255,255,255,0.35)')
    T(spec.subtitle, textX + 5, y + 16.5, {
      size: 5.3,
      weight: 600,
      color: spec.subtitleColor || '#b9c8dc',
      align: 'left',
      maxWidth: Math.max(30, w - 36),
      minSize: 4
    })
  }

  function drawPlant(g, spec, t) {
    const { R } = g
    const { x, y, size, seed } = spec
    const big = size === 'lg'
    const sway = Math.round(Math.sin(t * 1.3 + (seed || 0)) * (big ? 1 : 0.5))
    R(x - (big ? 7 : 4), y - 1, big ? 14 : 8, 2, 'rgba(0, 0, 0, 0.25)')
    if (big) {
      R(x - 6, y - 8, 12, 8, '#b65f42')
      R(x - 7, y - 9, 14, 3, '#d17a57')
      R(x - 5, y - 7, 10, 2, '#8f4831')
      R(x - 1, y - 22, 2, 14, '#3f8f4f')
      const leaves = [
        [-6, -21, 5, 2, '#2f7a44'],
        [2, -20, 5, 2, '#4fae5c'],
        [-7, -17, 6, 2, '#4fae5c'],
        [3, -16, 6, 2, '#2f7a44'],
        [-6, -13, 5, 2, '#79cf74'],
        [2, -12, 6, 2, '#4fae5c']
      ]
      for (const [dx, dy, lw, lh, color] of leaves) {
        R(x + dx + (dx < 0 ? sway : -sway), y + dy, lw, lh, color)
      }
    } else {
      R(x - 4, y - 5, 8, 5, '#b65f42')
      R(x - 5, y - 6, 10, 2, '#d17a57')
      R(x - 3, y - 4, 6, 1, '#8f4831')
      R(x - 1, y - 13, 1, 8, '#3f8f4f')
      R(x - 4 + sway, y - 13, 4, 2, '#4fae5c')
      R(x + 1 - sway, y - 11, 4, 2, '#2f7a44')
      R(x - 3 + sway, y - 9, 3, 2, '#79cf74')
      R(x + 1 - sway, y - 8, 3, 2, '#4fae5c')
    }
  }

  function drawSteam(g, x, y, t, phase) {
    const { R } = g
    for (let i = 0; i < 3; i += 1) {
      const cycle = (t * 4.2 + (phase || 0) + i * 1.9) % 3.2
      const yy = y - cycle * 3
      const alpha = Math.max(0, 0.55 - cycle * 0.13)
      R(x + (i % 2 === 0 ? 0 : 1), yy, 1, 2, `rgba(255, 255, 255, ${alpha.toFixed(2)})`)
    }
  }

  function drawCodeScreen(g, x, y, w, h, seed, t, accent) {
    const { R } = g
    R(x, y, w, h, '#0d1a29')
    R(x, y, w, 2, '#17293d')
    R(x, y, 1, h, 'rgba(255, 255, 255, 0.05)')
    const colors = [accent, '#7fd6ff', '#f2c14e', '#8f9bb3', '#ff9ab8', '#8ed36b']
    const scroll = Math.floor(t * 1.2 + seed * 0.7)
    for (let row = 0; row < 3; row += 1) {
      const maxW = Math.max(3, w - 4)
      const lineW = 3 + ((seed * 7 + row * 5 + scroll) % maxW)
      const color = colors[(seed + row + scroll) % colors.length]
      R(x + 2, y + 3 + row * 2, Math.min(lineW, maxW), 1, color)
    }
    if (Math.floor(t * 2 + seed) % 3 === 0) {
      R(x + w - 3, y + 3 + (scroll % 3) * 2, 2, 1, '#e6f4ff')
    }
  }

  function drawDeskPodBase(g, pod, seats, pal) {
    const { R } = g
    const { x, y, w } = pod
    R(x + 2, y + 14, w, 3, 'rgba(0, 0, 0, 0.28)')
    R(x + 3, y + 12, 3, 4, '#33241a')
    R(x + w - 6, y + 12, 3, 4, '#33241a')
    R(x, y, w, 4, '#c0854d')
    R(x, y, w, 1, '#dba368')
    R(x, y + 3, w, 1, '#8a5a32')
    R(x, y + 4, w, 10, '#6a4529')
    R(x, y + 4, w, 1, '#4b2f1a')
    R(x, y + 13, w, 1, 'rgba(0, 0, 0, 0.25)')
    R(x + 6, y + 8, w - 12, 1, pal.accentDark)
    for (let dx = x + 8; dx < x + w - 8; dx += 28) {
      R(dx, y + 10, 8, 2, '#55361f')
      R(dx + 3, y + 10, 2, 1, '#c99a5a')
    }
    for (const seat of seats) {
      const mx = seat.x + 4
      const my = y - 8
      R(mx - 2, my - 1, 16, 11, 'rgba(120, 220, 255, 0.07)')
      R(mx - 1, my - 2, 14, 11, '#0d121b')
      R(mx, my - 1, 12, 8, '#0f1c2a')
    }
  }

  function drawDeskPodScreens(g, pod, seats, pal, t) {
    const { R } = g
    const { y } = pod
    for (const seat of seats) {
      const mx = seat.x + 4
      const my = y - 8
      drawCodeScreen(g, mx, my - 1, 12, 8, seat.index, t, pal.accent)
      R(mx + 5, y - 1, 2, 2, '#2a3242')
      R(seat.x - 5, y + 1, 12, 2, '#2b3242')
      R(seat.x - 4, y + 1, 10, 1, '#4a556c')
      if (seat.index % 2 === 0) {
        R(seat.x + 8, y, 3, 2, '#efe6d4')
        R(seat.x + 8, y, 1, 2, '#c9b89e')
      } else {
        R(seat.x - 8, y, 3, 2, seat.index % 3 === 0 ? '#ffe07a' : '#ffb3c7')
      }
    }
  }

  function drawDeskPod(g, pod, seats, pal, t) {
    drawDeskPodBase(g, pod, seats, pal)
    drawDeskPodScreens(g, pod, seats, pal, t)
  }

  function drawManagerDeskBase(g, desk, pal, label) {
    const { R, T } = g
    const { x, y, w } = desk
    R(x + 2, y + 14, w, 3, 'rgba(0, 0, 0, 0.28)')
    R(x + 3, y + 12, 3, 4, '#33241a')
    R(x + w - 6, y + 12, 3, 4, '#33241a')
    R(x, y, w, 4, '#b47a46')
    R(x, y, w, 1, '#d49a61')
    R(x, y + 3, w, 1, '#7e5230')
    R(x, y + 4, w, 10, '#5f3d25')
    R(x, y + 4, w, 1, '#432a18')
    R(x + 3, y + 6, 9, 4, '#4c301c')
    R(x + w - 12, y + 6, 9, 4, '#4c301c')
    R(x + 4, y + 7, 2, 1, '#c99a5a')
    R(x + w - 11, y + 7, 2, 1, '#c99a5a')
    R(x + 4, y + 12, w - 8, 1, pal.accentDark)

    const mx = x + w - 24
    const my = y - 12
    R(mx - 2, my - 1, 22, 15, 'rgba(120, 220, 255, 0.08)')
    R(mx - 1, my - 2, 20, 14, '#0d121b')
    R(mx, my - 1, 18, 11, '#0f1c2a')
    R(mx, my - 1, 18, 2, '#17293d')
    R(mx + 8, y - 1, 3, 2, '#2a3242')

    R(x + 22, y + 1, 18, 2, '#2b3242')
    R(x + 23, y + 1, 16, 1, '#4a556c')
    R(x + 12, y - 1, 3, 3, '#efe6d4')
    R(x + 12, y - 1, 1, 3, '#c9b89e')
    R(x + 14, y + 1, 7, 2, '#e8e1d0')
    R(x + 16, y + 1, 4, 1, '#c9bfa8')
    R(x + 4, y - 4, 2, 4, '#c99a4f')
    R(x + 2, y - 9, 6, 5, '#e8bd63')
    R(x + 3, y - 8, 4, 3, '#ffe7a3')
    R(x + 1, y - 10, 8, 1, '#c99a4f')

    const plateW = Math.min(w - 24, 46)
    const px = x + Math.round(w / 2 - plateW / 2)
    R(px, y + 7, plateW, 6, '#182133')
    R(px, y + 7, plateW, 1, pal.accent)
    R(px, y + 12, plateW, 1, pal.accentDark)
    T(SH.clipText(label, 12), px + plateW / 2, y + 10.2, {
      size: 4.6,
      weight: 700,
      color: '#fff1cf',
      maxWidth: plateW - 4,
      minSize: 3.2
    })
  }

  function drawManagerDeskAnimated(g, desk, pal, t) {
    const { x, y, w } = desk
    const mx = x + w - 24
    const my = y - 12
    const bars = [4, 7, 5, 8, 6]
    for (let i = 0; i < bars.length; i += 1) {
      const bh = bars[i] + Math.round(Math.sin(t * 2 + i) * 1)
      g.R(mx + 2 + i * 3, my + 8 - bh, 2, bh, i % 2 === 0 ? pal.accent : pal.accentSoft)
    }
    g.R(mx + 2, my + 2, 6, 1, '#7fd6ff')
    g.R(mx + 11, my + 2, 2, 1, '#63e39b')
    drawSteam(g, x + 14, y - 2, t, 0.4)
  }

  function drawManagerDesk(g, desk, pal, label, t) {
    drawManagerDeskBase(g, desk, pal, label)
    drawManagerDeskAnimated(g, desk, pal, t)
  }

  function drawGMDeskBase(g, desk) {
    const { R, T } = g
    const { x, y, w } = desk
    R(x + 3, y + 14, w, 4, 'rgba(0, 0, 0, 0.32)')
    R(x + 4, y + 12, 4, 5, '#3a2a1c')
    R(x + w - 8, y + 12, 4, 5, '#3a2a1c')
    R(x, y, w, 4, '#a66a3b')
    R(x, y, w, 1, '#d09a62')
    R(x, y + 3, w, 1, '#744a29')
    R(x, y + 4, w, 10, '#5c3820')
    R(x, y + 4, w, 1, '#3f2614')
    R(x, y + 13, w, 1, '#e2b76c')
    R(x + 6, y + 6, 22, 5, '#4a2d19')
    R(x + 7, y + 7, 20, 1, '#6b4528')
    R(x + w - 30, y + 6, 22, 5, '#4a2d19')
    R(x + 15, y + 8, 3, 2, '#e2b76c')
    R(x + w - 20, y + 8, 3, 2, '#e2b76c')

    const mx = x + 94
    const my = y - 14
    R(mx - 3, my - 2, 42, 18, 'rgba(120, 220, 255, 0.09)')
    R(mx - 1, my - 2, 36, 16, '#0d121b')
    R(mx, my - 1, 32, 13, '#0c1a2b')
    R(mx, my - 1, 32, 2, '#17293d')
    R(mx + 3, my + 2, 9, 1, '#7fd6ff')
    R(mx + 14, my + 2, 5, 1, '#63e39b')
    R(mx + 26, my + 2, 3, 1, '#ffc857')
    R(mx + 15, y - 2, 4, 2, '#2a3242')

    R(x + 56, y + 1, 28, 2, '#2b3242')
    R(x + 57, y + 1, 26, 1, '#4a556c')
    R(x + 88, y + 1, 4, 2, '#2b3242')
    R(x + 138, y - 1, 4, 3, '#efe6d4')
    R(x + 138, y - 1, 1, 3, '#c9b89e')
    R(x + 10, y, 14, 3, '#e8e1d0')
    R(x + 12, y, 8, 1, '#c9bfa8')
    R(x + 22, y + 1, 10, 2, '#f0e8d8')
    R(x + 7, y - 5, 2, 5, '#c99a4f')
    R(x + 3, y - 12, 10, 7, '#e8bd63')
    R(x + 4, y - 11, 8, 4, '#ffe7a3')
    R(x + 2, y - 13, 12, 1, '#c99a4f')
    R(x + 5, y - 14, 6, 1, '#f5d68b')

    const plateW = 46
    const px = x + Math.round(w / 2 - plateW / 2) - 8
    R(px, y + 7, plateW, 6, '#182133')
    R(px, y + 7, plateW, 1, '#e2b76c')
    R(px, y + 12, plateW, 1, '#a67f3f')
    T('总经理', px + plateW / 2, y + 10.2, {
      size: 5.8,
      weight: 700,
      color: '#ffe9b5',
      maxWidth: plateW - 4,
      minSize: 4.2
    })
  }

  function drawGMDeskAnimated(g, desk, t) {
    const { R } = g
    const { x, y } = desk
    const mx = x + 94
    const my = y - 14
    for (let i = 0; i < 6; i += 1) {
      const bh = 4 + Math.round(2 + Math.sin(t * 1.8 + i * 0.9) * 2)
      R(mx + 3 + i * 4, my + 11 - bh, 2, bh, i % 2 === 0 ? '#5fd3c0' : '#f2b84b')
    }
    for (let i = 0; i < 10; i += 1) {
      const yy = my + 9 - Math.round(2 + Math.sin(t * 1.3 + i * 0.7) * 2)
      R(mx + 3 + i * 2.4, yy, 2, 1, '#ff9ab8')
    }
    drawSteam(g, x + 140, y - 2, t, 0.9)
  }

  function drawGMDesk(g, desk, t) {
    drawGMDeskBase(g, desk)
    drawGMDeskAnimated(g, desk, t)
  }

  function drawCoffeeStationBase(g, room) {
    const { R } = g
    const { x, y, w } = room.rect
    const bx = x + w - 38
    R(bx + 4, y + 114, 20, 18, '#252c3c')
    R(bx + 3, y + 112, 22, 3, '#323b50')
    R(bx + 3, y + 112, 22, 1, '#465168')
    R(bx + 6, y + 117, 12, 6, '#141b29')
    R(bx + 7, y + 118, 5, 1, '#5fd3c0')
    R(bx + 7, y + 120, 3, 1, '#9fb4d4')
    R(bx + 19, y + 120, 2, 2, '#ffc857')
    R(bx + 10, y + 124, 6, 5, '#0f1622')
    R(bx + 11, y + 127, 4, 3, '#f3ead9')
    R(bx + 11, y + 127, 4, 1, '#d8cbb3')
    R(bx + 9, y + 130, 8, 2, '#c9d2e1')
    R(bx - 2, y + 136, 30, 8, '#3a2a20')
    R(bx - 3, y + 134, 32, 3, '#6a4a32')
    R(bx - 3, y + 134, 32, 1, '#8a6547')
    R(bx + 24, y + 131, 3, 3, '#d9c7a7')
    R(bx + 23, y + 130, 1, 4, '#efe6d4')
  }

  function drawCoffeeStationAnimated(g, room, t) {
    const { R } = g
    const { x, y, w } = room.rect
    const bx = x + w - 38
    R(bx + 19, y + 117, 2, 2, Math.floor(t * 2) % 2 === 0 ? '#63e39b' : '#2f6a48')
    drawSteam(g, bx + 13, y + 125, t, 0.3)
  }

  function drawCoffeeStation(g, room, t) {
    drawCoffeeStationBase(g, room)
    drawCoffeeStationAnimated(g, room, t)
  }

  function drawSofaBase(g, lounge) {
    const { R } = g
    const { x, y, w } = lounge
    R(x + 2, y + 21, w, 3, 'rgba(0, 0, 0, 0.3)')
    R(x, y, w, 11, '#6f334c')
    R(x + 2, y + 2, w - 4, 7, '#8a4562')
    R(x + 4, y + 4, w - 8, 1, 'rgba(255, 255, 255, 0.09)')
    R(x + 2, y + 10, Math.round(w / 2) - 4, 8, '#a65876')
    R(x + Math.round(w / 2) + 2, y + 10, Math.round(w / 2) - 4, 8, '#a65876')
    R(x + 2, y + 10, Math.round(w / 2) - 4, 1, '#c1738f')
    R(x + Math.round(w / 2) + 2, y + 10, Math.round(w / 2) - 4, 1, '#c1738f')
    R(x - 2, y + 5, 5, 14, '#5b2940')
    R(x + w - 3, y + 5, 5, 14, '#5b2940')
    R(x - 2, y + 5, 5, 1, '#7c3b58')
    R(x + w - 3, y + 5, 5, 1, '#7c3b58')
    R(x + 4, y + 18, 3, 3, '#33241a')
    R(x + w - 7, y + 18, 3, 3, '#33241a')
    R(x + 7, y + 4, 8, 6, '#f2b84b')
    R(x + 9, y + 5, 2, 4, '#d99a2d')
    R(x + w - 17, y + 5, 8, 5, '#5fd3c0')
    R(x + w - 15, y + 6, 2, 3, '#3aa79a')
    R(x + Math.round(w / 2) - 5, y + 7, 12, 5, '#e8dfd0')
    R(x + Math.round(w / 2) - 3, y + 6, 6, 2, '#e8dfd0')
    R(x + Math.round(w / 2) - 2, y + 6, 1, 1, '#2a1c19')
    R(x + Math.round(w / 2) + 1, y + 6, 1, 1, '#2a1c19')
    R(x + Math.round(w / 2) - 5, y + 8, 2, 1, '#c98d63')
    R(x + Math.round(w / 2) + 5, y + 7, 2, 2, '#c98d63')
  }

  function drawSofaZ(g, lounge, t) {
    const { T } = g
    const { x, y, w } = lounge
    if ((t % 6) < 3) {
      T('z', x + Math.round(w / 2) + 3, y + 1, { size: 5, weight: 700, color: '#cfe0f5', alpha: 0.75 })
    }
  }

  function drawSofa(g, lounge, t) {
    drawSofaBase(g, lounge)
    drawSofaZ(g, lounge, t)
  }

  const GLYPHS = {
    O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
    R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
    C: ['01110', '10001', '10000', '10000', '10000', '10001', '01110'],
    A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001']
  }

  function drawNeonOrcaBase(g, pos) {
    const { R, T } = g
    const { x, y } = pos
    const scale = 2
    const colors = ['#5fd3c0', '#f2b84b', '#d386ff', '#ff9a7a']
    const letters = ['O', 'R', 'C', 'A']
    const wordW = letters.length * (5 * scale + 3) - 3
    R(x - 6, y - 4, wordW + 12, 7 * scale + 10, 'rgba(10, 20, 36, 0.55)')
    R(x - 5, y - 3, wordW + 10, 1, 'rgba(120, 220, 220, 0.18)')
    letters.forEach((letter, li) => {
      const glyph = GLYPHS[letter]
      const gx = x + li * (5 * scale + 3)
      for (let row = 0; row < 7; row += 1) {
        for (let col = 0; col < 5; col += 1) {
          if (glyph[row][col] === '1') {
            R(gx + col * scale, y + row * scale, scale, scale, colors[li])
          }
        }
      }
    })
    R(x, y + 7 * scale + 3, wordW, 1, 'rgba(95, 211, 192, 0.5)')
    T('BOT OFFICE', x + wordW / 2, y + 7 * scale + 7, {
      size: 4.6,
      weight: 700,
      color: '#8fb5d8',
      maxWidth: wordW,
      minSize: 3.6
    })
  }

  function drawNeonOrcaOverlay(g, pos, t) {
    const { R } = g
    const { x, y } = pos
    const scale = 2
    const letters = ['O', 'R', 'C', 'A']
    letters.forEach((letter, li) => {
      const glyph = GLYPHS[letter]
      const gx = x + li * (5 * scale + 3)
      const pr = Math.sin(t * 2.2 + li * 0.8) * 0.5 + 0.5
      if (pr <= 0.75) return
      for (let row = 0; row < 7; row += 1) {
        for (let col = 0; col < 5; col += 1) {
          if (glyph[row][col] === '1') {
            R(gx + col * scale, y + row * scale, scale, 1, 'rgba(255,255,255,0.35)')
          }
        }
      }
    })
  }

  function drawNeonOrca(g, pos, t) {
    drawNeonOrcaBase(g, pos)
    drawNeonOrcaOverlay(g, pos, t)
  }

  global.BotOffice.parts = {
    makePainter,
    clearMeasureCache,
    getMeasureCacheStats,
    drawRoomShell,
    drawWindow,
    drawCurtain,
    drawBookshelf,
    drawWhiteboard,
    drawFramedArt,
    drawClock,
    drawClockFace,
    drawClockHands,
    drawDoor,
    drawProjectIcon,
    drawSign,
    drawPlant,
    drawSteam,
    drawCodeScreen,
    drawDeskPod,
    drawDeskPodBase,
    drawDeskPodScreens,
    drawManagerDesk,
    drawManagerDeskBase,
    drawManagerDeskAnimated,
    drawGMDesk,
    drawGMDeskBase,
    drawGMDeskAnimated,
    drawCoffeeStation,
    drawCoffeeStationBase,
    drawCoffeeStationAnimated,
    drawSofa,
    drawSofaBase,
    drawSofaZ,
    drawNeonOrca,
    drawNeonOrcaBase,
    drawNeonOrcaOverlay
  }
})(window)
