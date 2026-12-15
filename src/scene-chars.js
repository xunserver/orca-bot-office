(function (global) {
  'use strict'

  const SH = global.BotOffice
  const { STATE_COLORS, hash } = SH
  const { drawSteam } = SH.parts

  function blinkAt(seed, t) {
    const offset = ((hash(seed) % 100) / 100) * 4.2
    return (t + offset) % 4.6 < 0.13
  }

  function drawWorkerSprite(g, x, feet, o) {
    const { R } = g
    const p = o.palette
    const px = Math.round(x)
    const fy = Math.round(feet)
    const bob = o.bob || 0
    const walking = Boolean(o.walking)
    const step = o.step || 0
    const pants = p.pants || '#2c3347'

    R(px - 4, fy - 1, 9, 2, 'rgba(5, 8, 16, 0.35)')

    if (walking) {
      if (step === 0) {
        R(px - 3, fy - 4, 2, 3, pants)
        R(px + 1, fy - 4, 2, 3, pants)
        R(px - 4, fy - 1, 3, 1, '#191c28')
        R(px + 1, fy - 1, 3, 1, '#191c28')
      } else {
        R(px - 4, fy - 4, 2, 2, pants)
        R(px + 2, fy - 4, 2, 2, pants)
        R(px - 3, fy - 2, 1, 1, pants)
        R(px + 1, fy - 2, 1, 1, pants)
        R(px - 5, fy - 2, 2, 1, '#191c28')
        R(px + 2, fy - 2, 3, 1, '#191c28')
      }
    } else {
      R(px - 3, fy - 4, 2, 3, pants)
      R(px + 1, fy - 4, 2, 3, pants)
      R(px - 3, fy - 1, 3, 1, '#191c28')
      R(px + 1, fy - 1, 3, 1, '#191c28')
    }

    const torsoY = fy - 8 + bob
    const torsoH = 5 - bob
    R(px - 3, torsoY, 6, torsoH, p.shirt)
    R(px - 3, torsoY + torsoH - 1, 6, 1, 'rgba(0, 0, 0, 0.16)')
    R(px - 1, torsoY, 2, 1, 'rgba(255, 255, 255, 0.5)')
    R(px - 1, torsoY + 1, 2, 1, STATE_COLORS[o.state] || '#9fb4d4')

    if (o.armUp) {
      R(px - 4, torsoY - 1, 1, 2, p.skin)
    } else {
      R(px - 4, torsoY + 1, 1, 3, p.skin)
    }
    R(px + 3, torsoY + 1, 1, 3, p.skin)

    const hy = fy - 14 + bob
    R(px - 3, hy + 2, 6, 4, p.skin)
    R(px - 3, hy, 6, 2, p.hair)
    if (p.hairStyle === 1) {
      R(px - 4, hy + 1, 1, 4, p.hair)
      R(px + 3, hy + 1, 1, 3, p.hair)
    } else if (p.hairStyle === 2) {
      R(px - 2, hy - 1, 4, 1, p.hair)
      R(px - 4, hy + 2, 1, 3, p.hair)
    } else if (p.hairStyle === 3) {
      R(px - 3, hy, 6, 1, p.hair)
      R(px - 4, hy + 1, 1, 1, p.hair)
      R(px + 3, hy + 1, 1, 2, p.hair)
    }

    if (o.blink) {
      R(px - 2, hy + 4, 1, 1, '#7b5c46')
      R(px + 1, hy + 4, 1, 1, '#7b5c46')
    } else {
      R(px - 2, hy + 4, 1, 1, '#1c1a26')
      R(px + 1, hy + 4, 1, 1, '#1c1a26')
    }
    R(px, hy + 5, 1, 1, 'rgba(90, 50, 45, 0.5)')
  }

  function drawManagerSprite(g, x, feet, o) {
    const { R } = g
    const p = o.palette
    const px = Math.round(x)
    const fy = Math.round(feet)
    const bob = o.bob || 0
    const px2 = px - 5
    const pxW = 11

    R(px2, fy - 1, pxW, 2, 'rgba(5, 8, 16, 0.35)')
    R(px - 3, fy - 4, 3, 3, p.pants)
    R(px + 1, fy - 4, 3, 3, p.pants)
    R(px - 3, fy - 1, 4, 1, '#161a26')
    R(px + 1, fy - 1, 4, 1, '#161a26')

    const ty = fy - 10 + bob
    const th = 6 - bob
    R(px - 4, ty, 9, th, p.suit)
    R(px - 4, ty, 9, 1, p.suitHi || p.suit)
    R(px - 4, ty + th - 1, 9, 1, 'rgba(0, 0, 0, 0.18)')
    R(px - 1, ty, 3, Math.min(4, th), '#f4f1e8')
    R(px, ty + 1, 1, Math.min(3, th - 1), p.tie || '#f3c65a')
    R(px - 2, ty, 1, 2, p.suitDark || p.suit)
    R(px + 2, ty, 1, 2, p.suitDark || p.suit)
    R(px - 3, ty + 3, 2, 1, STATE_COLORS[o.state] || '#9fb4d4')

    R(px - 6, ty + 1, 2, 4, p.suit)
    R(px + 5, ty + 1, 2, 4, p.suit)
    if (o.raisedHand) {
      R(px + 5, ty - 1, 2, 2, p.skin)
    } else {
      R(px - 6, ty + 5, 2, 1, p.skin)
      R(px + 5, ty + 5, 2, 1, p.skin)
    }

    const hy = fy - 16 + bob
    R(px - 4, hy + 2, 8, 5, p.skin)
    R(px - 4, hy, 8, 3, p.hair)
    if (p.hairStyle === 1) {
      R(px - 5, hy + 2, 1, 4, p.hair)
      R(px + 4, hy + 2, 1, 3, p.hair)
    } else if (p.hairStyle === 2) {
      R(px - 4, hy - 1, 8, 2, p.hair)
    }

    if (o.blink) {
      R(px - 3, hy + 4, 2, 1, '#7b5c46')
      R(px + 1, hy + 4, 2, 1, '#7b5c46')
    } else {
      R(px - 3, hy + 4, 2, 1, '#1b1924')
      R(px + 1, hy + 4, 2, 1, '#1b1924')
    }
    if (p.glasses) {
      R(px - 4, hy + 3, 4, 1, '#2a2c3a')
      R(px - 4, hy + 3, 1, 3, '#2a2c3a')
      R(px + 1, hy + 3, 4, 1, '#2a2c3a')
      R(px + 3, hy + 3, 1, 3, '#2a2c3a')
      R(px, hy + 4, 1, 1, '#2a2c3a')
    }
    R(px, hy + 6, 1, 1, 'rgba(90, 50, 45, 0.5)')
  }

  function drawBubble(g, cx, bottomY, kind, color, t, phase) {
    const { R, T } = g
    const w = kind === 'chart' ? 17 : kind === 'dots' ? 13 : 11
    const h = kind === 'chart' ? 9 : 7
    const bounce = Math.round(Math.sin(t * 3 + (phase || 0)) * 0.8)
    const x = Math.round(cx - w / 2)
    const y = Math.round(bottomY - h) + bounce
    const ink = '#182033'
    const paper = '#fff8e8'

    R(x + 1.5, y + 2, w, h, 'rgba(0, 0, 0, 0.25)')
    R(x + 1, y, w - 2, h, paper)
    R(x, y + 1, w, h - 2, paper)
    R(x + 2, y - 1, w - 4, 1, ink)
    R(x + 2, y + h, w - 4, 1, ink)
    R(x - 1, y + 2, 1, h - 4, ink)
    R(x + w, y + 2, 1, h - 4, ink)
    R(x, y - 1 + 1, 1, 1, ink)
    R(x + w - 1, y, 1, 1, ink)
    R(x, y + h - 1, 1, 1, ink)
    R(x + w - 1, y + h - 1, 1, 1, ink)

    R(Math.round(cx) - 1, y + h, 2, 1, paper)
    R(Math.round(cx) - 1, y + h + 1, 1, 1, paper)

    if (kind === 'dots') {
      const active = Math.floor(t * 3.5 + (phase || 0)) % 3
      for (let i = 0; i < 3; i += 1) {
        const dx = Math.round(cx - 4 + i * 3.5)
        const dy = y + Math.floor(h / 2) - 1 - (i === active ? 1 : 0)
        R(dx, dy, 2, 2, i === active ? '#1d2a40' : color)
      }
    } else if (kind === 'alert') {
      const bx = Math.round(cx) - 1
      R(bx, y + 1, 2, 3, color)
      R(bx, y + 4, 2, 1, 'rgba(24, 32, 51, 0.18)')
      R(bx, y + 5, 2, 1, color)
    } else if (kind === 'wait') {
      T('?', cx + 0.5, y + h / 2 + 0.3, {
        size: 6,
        weight: 800,
        color
      })
    } else if (kind === 'chart') {
      const colors = ['#5fd3c0', '#f2b84b', '#ff9ab8']
      for (let i = 0; i < 3; i += 1) {
        const bh = 3 + Math.round((Math.sin(t * 3 + i * 1.1 + (phase || 0)) + 1) * 1.6)
        R(x + 3 + i * 4, y + h - 2 - bh, 3, bh, colors[i])
      }
      R(x + 3, y + h - 2, 11, 1, '#c8d2e2')
    } else if (kind === 'z') {
      T('z', cx, y + h / 2 + 0.4, { size: 5.6, weight: 800, color: '#6f87ab' })
    }
  }

  function drawCat(g, x, feet, dir, t, phase) {
    const { R } = g
    const px = Math.round(x)
    const fy = Math.round(feet)
    const step = Math.floor(t * 7 + (phase || 0)) % 2
    const body = '#e8a05a'
    const dark = '#b97136'
    const white = '#f7efe2'
    R(px - 3, fy - 1, 8, 2, 'rgba(0, 0, 0, 0.25)')
    const tailX = dir > 0 ? px - 5 : px + 4
    R(tailX, fy - 5 + (step ? 1 : 0), 2, 1, body)
    R(dir > 0 ? tailX - 1 : tailX + 1, fy - 6 + (step ? 1 : 0), 1, 2, body)
    R(px - 3, fy - 4, 7, 3, body)
    R(px - 2, fy - 4, 4, 1, dark)
    R(px - 1, fy - 2, 2, 1, white)
    if (step === 0) {
      R(px - 3, fy - 2, 1, 2, dark)
      R(px + 2, fy - 2, 1, 2, dark)
    } else {
      R(px - 2, fy - 2, 1, 2, dark)
      R(px + 3, fy - 2, 1, 2, dark)
    }
    const hx = dir > 0 ? px + 3 : px - 6
    R(hx, fy - 5, 4, 4, body)
    R(hx + (dir > 0 ? 0 : 3), fy - 6, 1, 2, body)
    R(hx + (dir > 0 ? 3 : 0), fy - 6, 1, 2, body)
    R(hx + (dir > 0 ? 1 : 0), fy - 4, 1, 1, white)
    R(hx + (dir > 0 ? 3 : 0), fy - 4, 1, 1, '#2a1c19')
  }

  function floorPose(inst, t) {
    if (inst.kind === 'coffee') {
      const breath = Math.sin(t * 2.2 + inst.phase) > 0.55 ? -1 : 0
      return { x: inst.coffee.x, feet: inst.coffee.y, walking: false, step: 0, bob: breath, dir: -1 }
    }
    const lane = inst.lane
    const phase = t * inst.speed + inst.phase + inst.laneOffset
    const wave = 0.5 - 0.5 * Math.cos(phase)
    const x = lane.x1 + (lane.x2 - lane.x1) * wave
    const forward = lane.x2 > lane.x1
    const dir = Math.sin(phase) >= 0 ? (forward ? 1 : -1) : forward ? -1 : 1
    const moving = Math.abs(Math.sin(phase)) > 0.22
    const step = moving ? Math.floor(t * 7 + inst.phase * 2) % 2 : 0
    const bob = moving && step === 1 ? -1 : 0
    return { x, feet: lane.y, walking: moving, step, bob, dir }
  }

  function drawFloorCharacter(g, inst, t) {
    const pose = floorPose(inst, t)
    const blink = blinkAt(inst.worker.id || inst.worker.title, t)
    drawWorkerSprite(g, pose.x, pose.feet, {
      palette: inst.palette,
      state: inst.state,
      walking: pose.walking,
      step: pose.step,
      bob: pose.bob,
      blink
    })
    if (inst.kind === 'coffee') {
      const { R } = g
      const px = Math.round(pose.x)
      const fy = Math.round(pose.feet)
      const cyc = (t + inst.phase) % 3.4
      const sipping = cyc < 0.7
      const cupX = sipping ? px + 1 : px + 5
      const cupY = sipping ? fy - 10 : fy - 7
      R(cupX, cupY, 2, 2, '#f5ead8')
      R(cupX + (sipping ? -1 : 2), cupY, 1, 1, '#d8cbb3')
      R(cupX, cupY, 2, 1, '#fffaf0')
      if (!sipping) drawSteam(g, cupX + 1, cupY - 1, t, inst.phase)
    }
    return pose
  }

  global.BotOffice.chars = {
    blinkAt,
    drawWorkerSprite,
    drawManagerSprite,
    drawBubble,
    drawCat,
    floorPose,
    drawFloorCharacter
  }
})(window)
