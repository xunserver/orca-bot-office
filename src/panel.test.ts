// @ts-nocheck -- the runtime modules are browser classic scripts; tests run through `orca plugin test`.
import { assert, test } from 'orca/testing'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import { createOfficeSnapshotHandler } from './worker.mjs'

const SRC_DIR = path.dirname(fileURLToPath(import.meta.url))
const PANEL_HTML = fs.readFileSync(path.join(SRC_DIR, 'panel.html'), 'utf8')
const SCENE_FILES = ['scene-shared.js', 'scene-parts.js', 'scene-chars.js', 'scene-layout.js', 'scene-draw.js']
const PANEL_FILES = [...SCENE_FILES, 'scene.js', 'panel.js']
const BASE_EPOCH = new Date(2026, 11, 15, 10, 0, 0).getTime()
const UNKNOWN_COLOR = '#c792ea'

async function flushMicrotasks() {
  for (let i = 0; i < 5; i += 1) {
    await new Promise((resolve) => setImmediate(resolve))
  }
}

function createClock() {
  let now = 0
  let nextId = 1
  const timers = new Map()

  function setTimeoutFake(callback, delay = 0, ...args) {
    const id = nextId++
    timers.set(id, {
      id,
      callback,
      args,
      due: now + Math.max(0, Number(delay) || 0),
      interval: null
    })
    return id
  }

  function setIntervalFake(callback, delay = 0, ...args) {
    const id = nextId++
    const interval = Math.max(1, Number(delay) || 1)
    timers.set(id, { id, callback, args, due: now + interval, interval })
    return id
  }

  function clear(id) {
    timers.delete(id)
  }

  async function advance(ms) {
    const target = now + Math.max(0, Number(ms) || 0)
    let guard = 0
    while (true) {
      guard += 1
      if (guard > 50000) throw new Error('fake clock runaway')
      let next = null
      for (const timer of timers.values()) {
        if (timer.due > target) continue
        if (!next || timer.due < next.due || (timer.due === next.due && timer.id < next.id)) next = timer
      }
      if (!next) break
      now = next.due
      if (next.interval === null) timers.delete(next.id)
      else next.due = now + next.interval
      next.callback(...next.args)
      await flushMicrotasks()
    }
    now = target
    await flushMicrotasks()
  }

  return {
    now: () => now,
    epochNow: () => BASE_EPOCH + now,
    setTimeout: setTimeoutFake,
    setInterval: setIntervalFake,
    clearTimeout: clear,
    clearInterval: clear,
    advance,
    skip(ms) {
      now += Math.max(0, Number(ms) || 0)
    }
  }
}

function createRafController() {
  let nextId = 1
  let now = 0
  const callbacks = new Map()
  return {
    now: () => now,
    pending: () => callbacks.size,
    request(callback) {
      const id = nextId++
      callbacks.set(id, callback)
      return id
    },
    cancel(id) {
      callbacks.delete(id)
    },
    async frame(step = 1000 / 60) {
      now += step
      const batch = [...callbacks.entries()]
      callbacks.clear()
      for (const [, callback] of batch) callback(now)
      await flushMicrotasks()
    },
    async frames(count, step) {
      for (let i = 0; i < count; i += 1) await this.frame(step)
    }
  }
}

function createFakeDate(clock) {
  class FakeDate extends Date {
    constructor(...args) {
      if (args.length) super(...args)
      else super(clock.epochNow())
    }
    static now() {
      return clock.epochNow()
    }
  }
  return FakeDate
}

function createContext(recordOps) {
  const ops = []
  const ctx = {
    ops,
    fillStyle: '#000000',
    font: '10px sans-serif',
    globalAlpha: 1,
    textAlign: 'left',
    textBaseline: 'alphabetic',
    fillRect(x, y, w, h) {
      if (recordOps) ops.push({ type: 'rect', x, y, w, h, color: this.fillStyle })
    },
    clearRect(x, y, w, h) {
      if (recordOps) ops.push({ type: 'clear', x, y, w, h })
    },
    fillText(text, x, y) {
      if (recordOps) {
        ops.push({
          type: 'text',
          text: String(text),
          x,
          y,
          color: this.fillStyle,
          font: this.font,
          align: this.textAlign,
          baseline: this.textBaseline
        })
      }
    },
    measureText(text) {
      const match = /(\d+(?:\.\d+)?)px/.exec(this.font)
      const px = match ? Number(match[1]) : 10
      let width = 0
      for (const char of String(text)) {
        width += /[\u2e80-\u9fff\uff00-\uffef]/.test(char) ? px : px * 0.6
      }
      return { width }
    },
    save() {},
    restore() {},
    beginPath() {},
    rect() {},
    clip() {},
    drawImage() {}
  }
  return ctx
}

function parseTestColor(value) {
  const text = String(value || '').trim()
  if (text[0] === '#') {
    let hex = text.slice(1)
    if (hex.length === 3) hex = hex.split('').map((ch) => ch + ch).join('')
    const n = parseInt(hex.slice(0, 6), 16)
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255, 1]
  }
  const match = /^rgba?\(([^)]+)\)$/.exec(text)
  if (match) {
    const parts = match[1].split(',').map((part) => Number(part.trim()))
    return [parts[0] / 255, parts[1] / 255, parts[2] / 255, parts.length > 3 ? parts[3] : 1]
  }
  return [1, 1, 1, 1]
}

function textWidthForTest(text, px) {
  let width = 0
  for (const char of String(text)) {
    width += /[⺀-鿿＀-￯]/.test(char) ? px : px * 0.6
  }
  return width
}

function createPixelCanvas(initialWidth, initialHeight) {
  let width = Math.max(0, Math.floor(Number(initialWidth) || 0))
  let height = Math.max(0, Math.floor(Number(initialHeight) || 0))
  let pixels = new Uint8ClampedArray(width * height * 4)
  const colorCache = new Map()
  let fillStyle = '#000000'
  let font = '10px sans-serif'
  let globalAlpha = 1
  let textAlign = 'left'
  let textBaseline = 'alphabetic'
  let clip = null
  let path = null
  let stack = []

  function resetState() {
    fillStyle = '#000000'
    font = '10px sans-serif'
    globalAlpha = 1
    textAlign = 'left'
    textBaseline = 'alphabetic'
    clip = null
    path = null
    stack = []
  }

  function colorOf(value) {
    const key = String(value)
    let parsed = colorCache.get(key)
    if (!parsed) {
      parsed = parseTestColor(key)
      colorCache.set(key, parsed)
    }
    return parsed
  }

  function boundsRect(x, y, w, h) {
    let x0 = Math.max(0, Math.floor(Math.min(x, x + w)))
    let y0 = Math.max(0, Math.floor(Math.min(y, y + h)))
    let x1 = Math.min(width, Math.ceil(Math.max(x, x + w)))
    let y1 = Math.min(height, Math.ceil(Math.max(y, y + h)))
    if (clip) {
      x0 = Math.max(x0, clip.x0)
      y0 = Math.max(y0, clip.y0)
      x1 = Math.min(x1, clip.x1)
      y1 = Math.min(y1, clip.y1)
    }
    return { x0, y0, x1, y1 }
  }

  function fillBox(x, y, w, h, color, alpha) {
    const { x0, y0, x1, y1 } = boundsRect(x, y, w, h)
    if (x1 <= x0 || y1 <= y0) return
    const [r, g, b, baseA] = colorOf(color)
    const sa = baseA * alpha
    if (sa <= 0) return
    const alpha255 = sa >= 1 ? 1 : Math.round(sa * 255) / 255
    for (let py = y0; py < y1; py += 1) {
      let index = (py * width + x0) * 4
      for (let px = x0; px < x1; px += 1) {
        if (sa >= 0.999) {
          pixels[index] = Math.round(r * 255)
          pixels[index + 1] = Math.round(g * 255)
          pixels[index + 2] = Math.round(b * 255)
          pixels[index + 3] = 255
        } else {
          const da = pixels[index + 3] / 255
          const outA = alpha255 + da * (1 - alpha255)
          if (outA > 0) {
            const inv = da * (1 - alpha255)
            pixels[index] = Math.round(((r * alpha255 + (pixels[index] / 255) * inv) / outA) * 255)
            pixels[index + 1] = Math.round(
              ((g * alpha255 + (pixels[index + 1] / 255) * inv) / outA) * 255
            )
            pixels[index + 2] = Math.round(
              ((b * alpha255 + (pixels[index + 2] / 255) * inv) / outA) * 255
            )
            pixels[index + 3] = Math.round(outA * 255)
          }
        }
        index += 4
      }
    }
  }

  function clearBox(x, y, w, h) {
    const { x0, y0, x1, y1 } = boundsRect(x, y, w, h)
    for (let py = y0; py < y1; py += 1) {
      const start = (py * width + x0) * 4
      const end = (py * width + x1) * 4
      pixels.fill(0, start, end)
    }
  }

  const ctx = {
    get fillStyle() {
      return fillStyle
    },
    set fillStyle(value) {
      fillStyle = value
    },
    get font() {
      return font
    },
    set font(value) {
      font = value
    },
    get globalAlpha() {
      return globalAlpha
    },
    set globalAlpha(value) {
      globalAlpha = Number(value)
    },
    get textAlign() {
      return textAlign
    },
    set textAlign(value) {
      textAlign = value
    },
    get textBaseline() {
      return textBaseline
    },
    set textBaseline(value) {
      textBaseline = value
    },
    save() {
      stack.push({
        fillStyle,
        font,
        globalAlpha,
        textAlign,
        textBaseline,
        clip: clip ? { ...clip } : null
      })
    },
    restore() {
      const state = stack.pop()
      if (!state) return
      fillStyle = state.fillStyle
      font = state.font
      globalAlpha = state.globalAlpha
      textAlign = state.textAlign
      textBaseline = state.textBaseline
      clip = state.clip
    },
    beginPath() {
      path = null
    },
    rect(x, y, w, h) {
      path = { x, y, w, h }
    },
    clip() {
      if (!path) return
      const next = {
        x0: Math.max(0, Math.floor(Math.min(path.x, path.x + path.w))),
        y0: Math.max(0, Math.floor(Math.min(path.y, path.y + path.h))),
        x1: Math.min(width, Math.ceil(Math.max(path.x, path.x + path.w))),
        y1: Math.min(height, Math.ceil(Math.max(path.y, path.y + path.h)))
      }
      if (clip) {
        next.x0 = Math.max(next.x0, clip.x0)
        next.y0 = Math.max(next.y0, clip.y0)
        next.x1 = Math.min(next.x1, clip.x1)
        next.y1 = Math.min(next.y1, clip.y1)
      }
      clip = next
    },
    fillRect(x, y, w, h) {
      fillBox(x, y, w, h, fillStyle, globalAlpha)
    },
    clearRect(x, y, w, h) {
      clearBox(x, y, w, h)
    },
    fillText(text, x, y) {
      const match = /(\d+(?:\.\d+)?)px/.exec(font)
      const px = match ? Number(match[1]) : 10
      const width = textWidthForTest(text, px)
      let left = x
      if (textAlign === 'center') left = x - width / 2
      else if (textAlign === 'right' || textAlign === 'end') left = x - width
      let top = y - px
      if (textBaseline === 'middle') top = y - px / 2
      else if (textBaseline === 'top' || textBaseline === 'hanging') top = y
      fillBox(Math.round(left), Math.round(top), Math.max(1, Math.round(width)), Math.max(1, Math.round(px)), fillStyle, globalAlpha)
    },
    measureText(text) {
      const match = /(\d+(?:\.\d+)?)px/.exec(font)
      const px = match ? Number(match[1]) : 10
      return { width: textWidthForTest(text, px) }
    },
    drawImage(source, dx, dy) {
      const src = source && source.pixels
      if (!src) return
      const sw = source.width
      const sh = source.height
      const ox = Math.round(dx)
      const oy = Math.round(dy)
      const { x0, y0, x1, y1 } = boundsRect(ox, oy, sw, sh)
      const alpha = globalAlpha
      for (let py = y0; py < y1; py += 1) {
        const sy = py - oy
        let srcIndex = (sy * sw + (x0 - ox)) * 4
        let dstIndex = (py * width + x0) * 4
        for (let px = x0; px < x1; px += 1) {
          const a = src[srcIndex + 3]
          if (a) {
            const sa = (a / 255) * alpha
            if (sa >= 0.999) {
              pixels[dstIndex] = src[srcIndex]
              pixels[dstIndex + 1] = src[srcIndex + 1]
              pixels[dstIndex + 2] = src[srcIndex + 2]
              pixels[dstIndex + 3] = 255
            } else if (sa > 0) {
              const da = pixels[dstIndex + 3] / 255
              const outA = sa + da * (1 - sa)
              if (outA > 0) {
                const inv = da * (1 - sa)
                const sr = src[srcIndex] / 255
                const sg = src[srcIndex + 1] / 255
                const sb = src[srcIndex + 2] / 255
                pixels[dstIndex] = Math.round(((sr * sa + (pixels[dstIndex] / 255) * inv) / outA) * 255)
                pixels[dstIndex + 1] = Math.round(
                  ((sg * sa + (pixels[dstIndex + 1] / 255) * inv) / outA) * 255
                )
                pixels[dstIndex + 2] = Math.round(
                  ((sb * sa + (pixels[dstIndex + 2] / 255) * inv) / outA) * 255
                )
                pixels[dstIndex + 3] = Math.round(outA * 255)
              }
            }
          }
          srcIndex += 4
          dstIndex += 4
        }
      }
    }
  }

  const canvas = {
    get width() {
      return width
    },
    set width(value) {
      const next = Math.max(0, Math.floor(Number(value) || 0))
      if (next === width) return
      width = next
      pixels = new Uint8ClampedArray(width * height * 4)
      resetState()
    },
    get height() {
      return height
    },
    set height(value) {
      const next = Math.max(0, Math.floor(Number(value) || 0))
      if (next === height) return
      height = next
      pixels = new Uint8ClampedArray(width * height * 4)
      resetState()
    },
    get pixels() {
      return pixels
    },
    getContext() {
      return ctx
    }
  }
  return canvas
}

function createRecordingCanvas(initialWidth, initialHeight) {
  let width = Math.max(0, Math.floor(Number(initialWidth) || 0))
  let height = Math.max(0, Math.floor(Number(initialHeight) || 0))
  const ctx = createContext(false)
  return {
    get width() {
      return width
    },
    set width(value) {
      width = Math.max(0, Math.floor(Number(value) || 0))
    },
    get height() {
      return height
    },
    set height(value) {
      height = Math.max(0, Math.floor(Number(value) || 0))
    },
    getContext() {
      return ctx
    }
  }
}

function buffersEqual(a, b) {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false
  }
  return true
}

function pixelDiffSummary(a, b, width) {
  let diffChannels = 0
  let diffPixels = 0
  let maxDiff = 0
  const samples = []
  for (let i = 0; i < a.length; i += 4) {
    let differs = false
    for (let c = 0; c < 4; c += 1) {
      const delta = Math.abs(a[i + c] - b[i + c])
      if (!delta) continue
      differs = true
      diffChannels += 1
      if (delta > maxDiff) maxDiff = delta
      if (samples.length < 6) {
        const pixelIndex = i / 4
        samples.push({
          x: pixelIndex % width,
          y: Math.floor(pixelIndex / width),
          channel: c,
          a: a[i + c],
          b: b[i + c]
        })
      }
    }
    if (differs) diffPixels += 1
  }
  return { diffChannels, diffPixels, maxDiff, samples }
}

function createMatchMediaMock(sandbox) {
  const entries = []
  return {
    matchMedia(query) {
      const match = /resolution:\s*([\d.]+)dppx/.exec(String(query))
      const expected = match ? Number(match[1]) : null
      const listeners = []
      const entry = {
        query: String(query),
        listeners,
        matches: expected === null ? false : expected === Number(sandbox.devicePixelRatio || 1)
      }
      const supportsAddEventListener = true
      const media = {
        media: entry.query,
        get matches() {
          return entry.matches
        },
        addEventListener(type, handler) {
          if (type === 'change' && typeof handler === 'function' && !listeners.includes(handler)) {
            listeners.push(handler)
          }
        },
        removeEventListener(type, handler) {
          if (type !== 'change') return
          const index = listeners.indexOf(handler)
          if (index >= 0) listeners.splice(index, 1)
        }
      }
      if (!supportsAddEventListener) return media
      entry.media = media
      entries.push(entry)
      return media
    },
    change(nextDpr) {
      sandbox.devicePixelRatio = nextDpr
      for (const entry of [...entries]) {
        const match = /resolution:\s*([\d.]+)dppx/.exec(entry.query)
        const expected = match ? Number(match[1]) : null
        const nextMatches = expected === null ? false : expected === Number(nextDpr)
        if (nextMatches === entry.matches) continue
        entry.matches = nextMatches
        for (const handler of [...entry.listeners]) {
          handler({ matches: nextMatches, media: entry.query })
        }
      }
    },
    listenerCount() {
      return entries.reduce((sum, entry) => sum + entry.listeners.length, 0)
    }
  }
}

function createSceneHarness(options = {}) {
  const clock = createClock()
  const raf = options.raf ? createRafController() : null
  const sandbox = {}
  sandbox.window = sandbox
  sandbox.console = console
  sandbox.performance = { now: () => clock.now() }
  sandbox.Date = createFakeDate(clock)
  sandbox.setTimeout = clock.setTimeout
  sandbox.clearTimeout = clock.clearTimeout
  sandbox.setInterval = clock.setInterval
  sandbox.clearInterval = clock.clearInterval
  sandbox.devicePixelRatio = options.dpr || 1
  const media = createMatchMediaMock(sandbox)
  sandbox.matchMedia = (query) => media.matchMedia(query)
  const windowListeners = {}
  sandbox.addEventListener = (type, handler) => {
    if (!windowListeners[type]) windowListeners[type] = []
    windowListeners[type].push(handler)
  }
  sandbox.removeEventListener = (type, handler) => {
    windowListeners[type] = (windowListeners[type] || []).filter((item) => item !== handler)
  }
  const docListeners = {}
  const doc = {
    visibilityState: options.hidden ? 'hidden' : 'visible',
    hidden: Boolean(options.hidden),
    addEventListener(type, handler) {
      if (!docListeners[type]) docListeners[type] = []
      docListeners[type].push(handler)
    },
    removeEventListener(type, handler) {
      docListeners[type] = (docListeners[type] || []).filter((item) => item !== handler)
    },
    dispatch(type) {
      for (const handler of [...(docListeners[type] || [])]) handler({ type })
    }
  }
  sandbox.document = doc
  if (raf) {
    sandbox.requestAnimationFrame = raf.request
    sandbox.cancelAnimationFrame = raf.cancel
  }
  const factory = options.pixel
    ? (w, h) => createPixelCanvas(w, h)
    : (w, h) => createRecordingCanvas(w, h)
  if (options.offscreen !== false) {
    sandbox.OffscreenCanvas = function OffscreenCanvas(width, height) {
      return factory(width, height)
    }
  }
  vm.createContext(sandbox)
  for (const file of [...SCENE_FILES, 'scene.js']) {
    vm.runInContext(fs.readFileSync(path.join(SRC_DIR, file), 'utf8'), sandbox, { filename: file })
  }
  const canvas = factory(0, 0)
  canvas.style = {}
  const cssWidth = options.width || 600
  canvas.parentElement = { clientWidth: cssWidth }
  canvas.getBoundingClientRect = () => ({
    width: cssWidth,
    height: 300,
    top: 0,
    left: 0,
    right: cssWidth,
    bottom: 300
  })
  const scene = sandbox.BotOfficeScene.create(canvas, options.sceneOptions || {})
  return {
    sandbox,
    SH: sandbox.BotOffice,
    scene,
    canvas,
    clock,
    doc,
    raf,
    media,
    setVisibility(hidden) {
      doc.visibilityState = hidden ? 'hidden' : 'visible'
      doc.hidden = Boolean(hidden)
      doc.dispatch('visibilitychange')
    },
    dispatchWindow(type) {
      for (const handler of [...(windowListeners[type] || [])]) handler({ type })
    }
  }
}

function createSceneWorld() {
  const sandbox = {}
  sandbox.window = sandbox
  sandbox.console = console
  const clock = createClock()
  sandbox.performance = { now: () => clock.now() }
  sandbox.Date = createFakeDate(clock)
  vm.createContext(sandbox)
  for (const file of SCENE_FILES) {
    vm.runInContext(fs.readFileSync(path.join(SRC_DIR, file), 'utf8'), sandbox, { filename: file })
  }
  function render(snapshot, t, width = 1040) {
    const SH = sandbox.BotOffice
    const layout = SH.computeLayout(snapshot)
    const canvas = { width, height: Math.round((width * layout.H) / SH.W) }
    const ctx = createContext(true)
    SH.drawScene(ctx, canvas, layout, snapshot, 'dark', t)
    return { layout, ops: ctx.ops, canvas, ctx, SH }
  }
  return { sandbox, SH: sandbox.BotOffice, render }
}

function createFakeElement(tagName, id = '') {
  const classes = new Set()
  const el = {
    tagName: String(tagName).toUpperCase(),
    id,
    title: '',
    disabled: false,
    dataset: {},
    style: {},
    children: [],
    parentElement: null,
    attributes: {},
    listeners: {},
    _text: '',
    get textContent() {
      if (!this.children.length) return this._text
      return this._text + this.children.map((child) => child.textContent).join('')
    },
    set textContent(value) {
      this._text = value === null || value === undefined ? '' : String(value)
      this.children = []
    },
    appendChild(child) {
      this.children.push(child)
      child.parentElement = this
      return child
    },
    replaceChildren(...nodes) {
      this._text = ''
      this.children = []
      for (const node of nodes) {
        if (typeof node === 'string') this._text += node
        else {
          this.children.push(node)
          node.parentElement = this
        }
      }
    },
    setAttribute(name, value) {
      this.attributes[name] = String(value)
    },
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(this.attributes, name) ? this.attributes[name] : null
    },
    addEventListener(type, handler) {
      if (!this.listeners[type]) this.listeners[type] = []
      this.listeners[type].push(handler)
    },
    removeEventListener(type, handler) {
      this.listeners[type] = (this.listeners[type] || []).filter((item) => item !== handler)
    },
    click() {
      for (const handler of this.listeners.click || []) handler({ target: this })
    },
    getBoundingClientRect() {
      if (this.tagName === 'CANVAS') {
        return { width: 1000, height: 500, top: 0, left: 0, right: 1000, bottom: 500 }
      }
      return { width: 1000, height: 0, top: 0, left: 0, right: 1000, bottom: 0 }
    },
    get clientWidth() {
      return 1000
    }
  }
  Object.defineProperty(el, 'className', {
    get() {
      return [...classes].join(' ')
    },
    set(value) {
      classes.clear()
      for (const name of String(value || '').split(/\s+/).filter(Boolean)) classes.add(name)
    }
  })
  el.classList = {
    add(...names) {
      for (const name of names) classes.add(name)
    },
    remove(...names) {
      for (const name of names) classes.delete(name)
    },
    toggle(name, force) {
      if (force === undefined) {
        if (classes.has(name)) {
          classes.delete(name)
          return false
        }
        classes.add(name)
        return true
      }
      if (force) classes.add(name)
      else classes.delete(name)
      return Boolean(force)
    },
    contains(name) {
      return classes.has(name)
    }
  }
  return el
}

function createDom(recordOps) {
  const elements = {}
  for (const match of PANEL_HTML.matchAll(/\bid="([^"]+)"/g)) {
    const id = match[1]
    elements[id] = createFakeElement(id === 'office-canvas' ? 'canvas' : 'div', id)
  }
  const canvas = elements['office-canvas']
  const stage = elements.stage
  canvas.parentElement = stage
  stage.parentElement = elements['stage-wrap']
  const ctx = createContext(recordOps)
  canvas.getContext = () => ctx
  const docListeners = {}
  const document = {
    documentElement: { dataset: { theme: 'dark' } },
    body: createFakeElement('body'),
    visibilityState: 'visible',
    hidden: false,
    addEventListener(type, handler) {
      if (!docListeners[type]) docListeners[type] = []
      docListeners[type].push(handler)
    },
    removeEventListener(type, handler) {
      docListeners[type] = (docListeners[type] || []).filter((item) => item !== handler)
    },
    dispatch(type) {
      for (const handler of [...(docListeners[type] || [])]) handler({ type })
    },
    getElementById(id) {
      return elements[id] || null
    },
    createElement(tagName) {
      return createFakeElement(tagName)
    },
    fonts: { load: () => Promise.resolve([]) }
  }
  return { elements, canvas, stage, ctx, document }
}

function createMockOrca(requestImpl) {
  const requests = []
  const handlers = {}
  const orca = {
    env: { theme: { colorScheme: 'dark' } },
    on(event, handler) {
      handlers[event] = handler
      return {
        dispose() {
          delete handlers[event]
        }
      }
    },
    plugin: {
      request(name, input, options) {
        if (typeof requestImpl === 'function') {
          return requestImpl(name, input, options)
        }
        return new Promise((resolve, reject) => {
          requests.push({ name, input, options, resolve, reject, settled: false })
        })
      }
    }
  }
  return {
    orca,
    requests,
    handlers,
    emitTheme(scheme) {
      if (handlers.theme) handlers.theme({ colorScheme: scheme })
    }
  }
}

function createPanelHarness(options = {}) {
  const clock = createClock()
  const mock = createMockOrca(options.requestImpl)
  const dom = createDom(Boolean(options.recordOps))
  const sandbox = {}
  const windowListeners = {}
  sandbox.window = sandbox
  sandbox.document = dom.document
  sandbox.console = console
  sandbox.Date = createFakeDate(clock)
  sandbox.performance = { now: () => clock.now() }
  sandbox.setTimeout = clock.setTimeout
  sandbox.clearTimeout = clock.clearTimeout
  sandbox.setInterval = clock.setInterval
  sandbox.clearInterval = clock.clearInterval
  sandbox.devicePixelRatio = 1
  sandbox.AbortController = AbortController
  sandbox.addEventListener = (type, handler) => {
    if (!windowListeners[type]) windowListeners[type] = []
    windowListeners[type].push(handler)
  }
  sandbox.removeEventListener = (type, handler) => {
    windowListeners[type] = (windowListeners[type] || []).filter((item) => item !== handler)
  }
  sandbox.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  sandbox.orca = mock.orca
  const raf = options.raf ? createRafController() : null
  if (raf) {
    sandbox.requestAnimationFrame = raf.request
    sandbox.cancelAnimationFrame = raf.cancel
  }
  vm.createContext(sandbox)
  for (const file of PANEL_FILES) {
    vm.runInContext(fs.readFileSync(path.join(SRC_DIR, file), 'utf8'), sandbox, { filename: file })
  }
  const api = sandbox.BotOfficePanel
  assert.ok(api, 'panel should expose BotOfficePanel for inspection')
  const harness = {
    sandbox,
    window: sandbox,
    document: dom.document,
    elements: dom.elements,
    canvas: dom.canvas,
    ctx: dom.ctx,
    clock,
    mock,
    requests: mock.requests,
    api,
    scene: api.getScene(),
    raf,
    setVisibility(hidden) {
      dom.document.visibilityState = hidden ? 'hidden' : 'visible'
      dom.document.hidden = Boolean(hidden)
      dom.document.dispatch('visibilitychange')
    },
    dispatchWindow(type, event = {}) {
      for (const handler of [...(windowListeners[type] || [])]) handler({ type, ...event })
    },
    advance: (ms) => clock.advance(ms),
    skip: (ms) => clock.skip(ms),
    flush: flushMicrotasks,
    async respond(index, snapshot) {
      const req = mock.requests[index]
      assert.ok(req, `request ${index} should exist`)
      req.settled = true
      req.resolve(snapshot)
      await flushMicrotasks()
    },
    async fail(index, message) {
      const req = mock.requests[index]
      assert.ok(req, `request ${index} should exist`)
      req.settled = true
      req.reject(new Error(message))
      await flushMicrotasks()
    },
    latestRequest() {
      return mock.requests[mock.requests.length - 1]
    }
  }
  return harness
}

function person(name, state = 'working', extra = {}) {
  return {
    name,
    state,
    agent: 'claude',
    paused: false,
    chats: 1,
    totalChats: 2,
    lastActivityAt: null,
    specialty: '',
    sample: false,
    ...extra
  }
}

function worker(id, title, state = 'working', extra = {}) {
  return {
    id: `worker:${id}`,
    dispatchId: `ctx_${id}`,
    dispatchIds: [`ctx_${id}`],
    sessionId: id,
    parentSessionId: null,
    parentPaneKey: null,
    title,
    role: 'worker',
    state,
    agent: 'claude',
    liveness: state === 'working' ? 'live' : 'unknown',
    updatedAt: null,
    kind: 'dispatch',
    sample: false,
    ...extra
  }
}

function countsFromWorkers(workers) {
  const counts = { working: 0, blocked: 0, waiting: 0, idle: 0, done: 0, unknown: 0, total: workers.length }
  for (const item of workers) {
    const state = counts[item.state] !== undefined ? item.state : 'unknown'
    counts[state] += 1
  }
  counts.total = workers.length
  return counts
}

function project(index, name, options = {}) {
  const workers = options.workers || []
  const counts = options.counts !== undefined ? options.counts : countsFromWorkers(workers)
  const totalWorkers =
    options.totalWorkers !== undefined
      ? options.totalWorkers
      : counts
        ? counts.total
        : null
  const managerName = options.managerName || `${name} 项目经理`
  return {
    id: options.id || `bot:${name}`,
    botId: options.botId !== undefined ? options.botId : `bot-${name}`,
    name,
    managerName,
    projectId: options.projectId !== undefined ? options.projectId : `repo:${name}`,
    projectName: options.projectName !== undefined ? options.projectName : name,
    repo: options.repo !== undefined ? options.repo : name,
    aliases: [name.toLowerCase()],
    manager:
      options.manager !== undefined
        ? options.manager
        : person(managerName, options.managerState || 'working'),
    workers,
    totalWorkers,
    overflow: options.overflow !== undefined ? options.overflow : 0,
    counts,
    countsError: options.countsError !== undefined ? options.countsError : null,
    sample: false
  }
}

function makeTotals(projects, helpers, extras, unattributed) {
  const keys = ['working', 'blocked', 'waiting', 'idle', 'done', 'unknown']
  const allKnown = projects.every((item) => item.counts && typeof item.totalWorkers === 'number')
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
  if (allKnown) {
    totals.workers = projects.reduce((sum, item) => sum + item.totalWorkers, 0)
    for (const key of keys) totals[key] = projects.reduce((sum, item) => sum + (item.counts[key] || 0), 0)
  }
  return totals
}

function makeSnapshot(options = {}) {
  const projects = options.projects || []
  const helpers = options.helpers || []
  const extras = options.extras || []
  const unattributed = options.unattributed || []
  const generalManager =
    options.generalManager === undefined ? person('总经理', 'working') : options.generalManager
  const source = options.source || 'live'
  return {
    schemaVersion: 2,
    generatedAt: options.generatedAt || BASE_EPOCH,
    source,
    mode: options.mode || (source === 'sample' ? 'sample' : 'live'),
    error: options.error !== undefined ? options.error : null,
    notes: options.notes || [],
    generalManager,
    projects,
    helpers,
    extras,
    unattributed,
    totals: options.totals || makeTotals(projects, helpers, extras, unattributed)
  }
}

function sampleSnapshot() {
  const workers = [
    worker('s1', '开发 worker · 示例一', 'working'),
    worker('s2', '评审 worker · 示例二', 'waiting')
  ]
  return makeSnapshot({
    source: 'sample',
    mode: 'sample',
    notes: ['示例数据：未使用 Orca 实时状态'],
    projects: [project(0, '示例项目', { workers, managerName: '示例项目 项目经理' })],
    helpers: [worker('sh', '专项 worker · 示例', 'working')],
    extras: [person('个人助理', 'idle', { sample: true })],
    generalManager: person('总经理', 'working', { sample: true })
  })
}

function summaryText(harness) {
  return harness.elements.summary.textContent
}

function noticeText(harness) {
  return ['sample-notice', 'stale-notice', 'error-notice', 'partial-notice']
    .filter((id) => !harness.elements[id].classList.contains('hidden'))
    .map((id) => harness.elements[id].textContent)
    .join(' | ')
}

function opsText(ops) {
  return ops.filter((op) => op.type === 'text').map((op) => op.text)
}

function opsHaveText(ops, needle) {
  return opsText(ops).some((text) => text.includes(needle))
}

test('panel starts with a live loading state and never injects sample content', async () => {
  const h = createPanelHarness({ recordOps: true })
  assert.equal(h.api.getState().loading, true)
  assert.equal(h.api.getState().snapshot, null)
  assert.equal(h.elements['source-badge'].textContent, '加载中…')
  assert.equal(h.elements['source-badge'].dataset.tone, 'loading')
  assert.equal(h.elements['loading-note'].classList.contains('hidden'), false)
  assert.equal(h.elements['sample-notice'].classList.contains('hidden'), true)
  assert.equal(h.elements['sample-btn'].getAttribute('aria-pressed'), 'false')
  assert.match(summaryText(h), /正在读取/)
  assert.equal(h.requests.length, 1)
  assert.equal(h.requests[0].name, 'office.snapshot')
  assert.equal(h.requests[0].input.mode, 'auto')
  assert.equal(h.requests[0].options.timeoutMs, h.api.constants.REQUEST_TIMEOUT_MS)
  const sceneSnapshot = h.scene.getSnapshot()
  assert.equal(sceneSnapshot.generalManager, null)
  assert.deepEqual(Array.from(sceneSnapshot.projects), [])
  assert.notEqual(sceneSnapshot.source, 'sample')
  assert.equal(opsHaveText(h.ctx.ops, '正在读取 Orca 实时状态'), true)
  assert.equal(opsHaveText(h.ctx.ops, '示例'), false)
  assert.equal(h.scene.getLayout().rooms.length, 0)
})

test('live snapshot replaces loading state with source, summary and rooms', async () => {
  const h = createPanelHarness()
  const pixelWorker = worker('pixel-1', '开发 T0+T1：数据采集与统计', 'working')
  const live = makeSnapshot({
    projects: [
      project(0, '像素办公室', {
        managerName: '像素办公室 项目经理',
        workers: [pixelWorker]
      }),
      project(1, 'xui', { managerName: 'xui 项目经理', workers: [] })
    ]
  })
  await h.respond(0, live)
  assert.equal(h.api.getState().loading, false)
  assert.equal(h.elements['loading-note'].classList.contains('hidden'), true)
  assert.equal(h.elements['source-badge'].textContent, '实时数据')
  assert.equal(h.elements['source-badge'].dataset.tone, 'live')
  assert.match(h.elements['updated-at'].textContent, /更新于 \d\d:\d\d:\d\d/)
  assert.equal(h.elements['sample-notice'].classList.contains('hidden'), true)
  assert.match(summaryText(h), /项目经理2/)
  assert.match(summaryText(h), /worker1/)
  assert.match(summaryText(h), /未知状态0/)
  assert.equal(h.scene.getSnapshot().source, 'live')
  const layout = h.scene.getLayout()
  assert.equal(layout.rooms.length, 2)
  const pixelRoom = layout.rooms.find((room) => room.managerName === '像素办公室 项目经理')
  assert.ok(pixelRoom, 'pixel office room should exist')
  assert.equal(pixelRoom.projectName, '像素办公室')
  assert.equal(pixelRoom.managerName, '像素办公室 项目经理')
  assert.equal(pixelRoom.instances.length, 1)
  assert.equal(pixelRoom.instances[0].workerId, 'worker:pixel-1')
  assert.equal(pixelRoom.totalWorkers, 1)
  assert.equal(pixelRoom.hiddenCount, 0)
  assert.match(h.elements['data-notes'].textContent, /project list/)
  assert.equal(noticeText(h).includes('读取失败'), false)
})

test('unknown state stays unknown in summary, legend, door sign and bubbles', async () => {
  const h = createPanelHarness({ recordOps: true })
  const snapshot = makeSnapshot({
    projects: [
      project(0, '未知项目', {
        managerState: 'unknown',
        workers: [worker('u1', '未知状态 worker', 'unknown')],
        manager: person('未知项目 项目经理', 'unknown')
      })
    ]
  })
  await h.respond(0, snapshot)
  await h.advance(120)
  assert.match(summaryText(h), /未知状态1/)
  const unknownChip = h.elements.summary.children.find(
    (child) => child.className.includes('chip') && child.textContent.includes('未知状态')
  )
  assert.ok(unknownChip, 'summary should render an unknown-state chip')
  assert.ok(
    unknownChip.children.some((child) => child.className === 'dot unknown'),
    'summary unknown chip should use the unknown dot'
  )
  assert.match(PANEL_HTML, /<i class="dot unknown"><\/i>状态未知/)
  const room = h.scene.getLayout().rooms[0]
  assert.equal(room.managerState, 'unknown')
  assert.equal(room.instances[0].state, 'unknown')
  assert.equal(h.scene.getSnapshot().projects[0].manager.state, 'unknown')
  const ops = h.ctx.ops
  assert.equal(opsHaveText(ops, '状态未知'), true)
  assert.equal(opsText(ops).some((text) => text === '空闲'), false)
  assert.ok(opsText(ops).some((text) => text.includes('未知1')))
  assert.equal(opsText(ops).some((text) => /空闲\s*[1-9]/.test(text)), false)
  const unknownTexts = ops.filter((op) => op.type === 'text' && op.text === '?' && op.color === UNKNOWN_COLOR)
  assert.ok(unknownTexts.length >= 2, 'manager and worker should show unknown bubbles')
  const unknownRects = ops.filter((op) => op.type === 'rect' && op.color === UNKNOWN_COLOR)
  assert.ok(unknownRects.length >= 2, 'unknown dots and bubbles should use the unknown color')
  assert.equal(h.scene.getLayout().gm.state, 'working')
  const managerBubble = h.scene.getLayout().rooms[0].managerInstance
  assert.equal(managerBubble.state, 'unknown')
})

test('missing GM and empty data render explicit notices without fabricated people or rooms', async () => {
  const h = createPanelHarness({ recordOps: true })
  const snapshot = makeSnapshot({ generalManager: null, projects: [] })
  await h.respond(0, snapshot)
  assert.match(summaryText(h), /总经理缺少/)
  assert.match(summaryText(h), /项目经理0/)
  assert.match(summaryText(h), /worker0/)
  const layout = h.scene.getLayout()
  assert.equal(layout.rooms.length, 0)
  assert.equal(layout.gm.generalManager, null)
  assert.equal(layout.gm.hasGeneralManager, false)
  assert.equal(layout.gm.state, 'unknown')
  assert.equal(h.scene.getSnapshot().generalManager, null)
  assert.equal(opsHaveText(h.ctx.ops, '缺少总经理 bot'), true)
  assert.equal(opsHaveText(h.ctx.ops, '暂无项目经理 bot'), true)
  assert.equal(opsHaveText(h.ctx.ops, '总经理办公室'), true)
  assert.equal(layout.H > layout.corridor.y + layout.corridor.h, true)
})

test('zero workers stay distinct from unknown counts', async () => {
  const h = createPanelHarness({ recordOps: true })
  const zeroProject = project(0, '空房间', {
    workers: [],
    counts: { working: 0, blocked: 0, waiting: 0, idle: 0, done: 0, unknown: 0, total: 0 },
    totalWorkers: 0
  })
  const unknownProject = project(1, '部分失败房间', {
    workers: [],
    counts: null,
    totalWorkers: null,
    countsError: 'worker-list 读取不完整'
  })
  const snapshot = makeSnapshot({ projects: [zeroProject, unknownProject], source: 'partial', notes: ['worker-list 获取失败'] })
  await h.respond(0, snapshot)
  const layout = h.scene.getLayout()
  const zeroRoom = layout.rooms[0]
  const unknownRoom = layout.rooms[1]
  assert.equal(zeroRoom.totalWorkers, 0)
  assert.equal(zeroRoom.counts.total, 0)
  assert.equal(zeroRoom.hiddenCount, 0)
  assert.equal(zeroRoom.instances.length, 0)
  assert.equal(unknownRoom.totalWorkers, null)
  assert.equal(unknownRoom.counts, null)
  assert.equal(unknownRoom.hiddenCount, null)
  assert.equal(unknownRoom.instances.length, 0)
  assert.match(summaryText(h), /worker未知/)
  assert.match(summaryText(h), /工作中未知/)
  assert.equal(opsHaveText(h.ctx.ops, '暂无 worker'), true)
  assert.equal(opsHaveText(h.ctx.ops, '人数未知'), true)
  assert.equal(opsHaveText(h.ctx.ops, '另有 0'), false)
  assert.equal(opsHaveText(h.ctx.ops, '共 null'), false)
  const totals = h.api.computeTotals(snapshot)
  assert.equal(totals.workers, null)
  assert.equal(totals.working, null)
  assert.equal(totals.unknown, null)
  assert.equal(totals.projects, 2)
  const zeroOnly = makeSnapshot({ projects: [zeroProject] })
  const zeroTotals = h.api.computeTotals(zeroOnly)
  assert.equal(zeroTotals.workers, 0)
  assert.equal(zeroTotals.working, 0)
  assert.equal(zeroTotals.unknown, 0)
})

test('unattributed workers and extras never enter rooms or GM special seats', async () => {
  const h = createPanelHarness({ recordOps: true })
  const pixelWorker = worker('pixel-1', '开发 T0+T1：数据采集与统计', 'working')
  const helper = worker('helper-1', '专项 worker · 像素办公室插件', 'working')
  const lost = worker('lost-1', '无法归属的 worker', 'working', { reason: 'other bot parent' })
  const snapshot = makeSnapshot({
    projects: [project(0, '像素办公室', { managerName: '像素办公室 项目经理', workers: [pixelWorker] })],
    helpers: [helper],
    extras: [person('个人助理', 'idle')],
    unattributed: [lost],
    notes: []
  })
  await h.respond(0, snapshot)
  const layout = h.scene.getLayout()
  const room = layout.rooms[0]
  assert.equal(room.managerName, '像素办公室 项目经理')
  assert.deepEqual(
    Array.from(room.instances, (inst) => inst.workerId),
    ['worker:pixel-1']
  )
  assert.deepEqual(
    Array.from(layout.gm.helperSeats, (seat) => seat.workerId),
    ['worker:helper-1']
  )
  const serialized = JSON.stringify(layout)
  assert.equal(serialized.includes('lost-1'), false)
  assert.equal(serialized.includes('无法归属的 worker'), false)
  assert.equal(opsHaveText(h.ctx.ops, '无法归属的 worker'), false)
  assert.equal(layout.rooms.every((item) => item.instances.every((inst) => inst.workerId !== 'worker:lost-1')), true)
  assert.match(summaryText(h), /未归属 worker1/)
  assert.match(summaryText(h), /专项 worker1/)
  assert.match(summaryText(h), /其他 bot1/)
  assert.match(h.elements['data-notes'].textContent, /无法确认直接归属/)

  const noHelperHarness = createPanelHarness()
  const noHelper = makeSnapshot({
    projects: [project(0, '像素办公室', { managerName: '像素办公室 项目经理', workers: [pixelWorker] })],
    helpers: [],
    unattributed: [lost]
  })
  await noHelperHarness.respond(0, noHelper)
  const noHelperLayout = noHelperHarness.scene.getLayout()
  assert.equal(noHelperLayout.gm.helperSeats.length, 0)
  assert.equal(noHelperLayout.gm.helperDesk, null)
  assert.equal(noHelperLayout.gm.helperHidden, 0)
  assert.equal(noHelperLayout.rooms[0].instances.length, 1)
})

test('visible worker count follows actual layout seats and hidden count balances total', async () => {
  const h = createPanelHarness({ recordOps: true })
  const manyWorkers = []
  for (let i = 0; i < 12; i += 1) {
    manyWorkers.push(worker(`w-${i}`, `开发 worker ${i}`, 'working'))
  }
  const snapshot = makeSnapshot({
    projects: [
      project(0, '超额项目', {
        workers: manyWorkers,
        counts: countsFromWorkers(manyWorkers),
        totalWorkers: 13
      })
    ]
  })
  // stored workers may be capped at 12 while totalWorkers is 13
  snapshot.projects[0].counts.total = 13
  await h.respond(0, snapshot)
  const layout = h.scene.getLayout()
  const room = layout.rooms[0]
  assert.equal(room.seats.length, 7)
  assert.equal(room.instances.length, 7)
  assert.equal(room.visibleWorkers, 7)
  assert.equal(room.hiddenCount, 6)
  assert.equal(room.instances.length + room.hiddenCount, 13)
  assert.equal(opsHaveText(h.ctx.ops, '另有 6 位 worker'), true)

  const cases = [
    { total: 0, visible: 0, hidden: 0, label: '暂无 worker' },
    { total: 2, visible: 2, hidden: 0, label: null },
    { total: 7, visible: 7, hidden: 0, label: null },
    { total: 10, visible: 7, hidden: 3, label: '另有 3 位 worker' }
  ]
  for (const item of cases) {
    const workers = []
    for (let i = 0; i < Math.min(item.total, 12); i += 1) {
      workers.push(worker(`c-${item.total}-${i}`, `worker ${i}`, 'working'))
    }
    const counts = countsFromWorkers(workers)
    counts.total = item.total
    const single = makeSnapshot({
      projects: [project(0, `人数 ${item.total}`, { workers, counts, totalWorkers: item.total })]
    })
    const world = createSceneWorld()
    const rendered = world.render(single, 0.3)
    const target = rendered.layout.rooms[0]
    assert.equal(target.instances.length, item.visible, `visible for total ${item.total}`)
    assert.equal(target.hiddenCount, item.hidden, `hidden for total ${item.total}`)
    assert.equal(target.instances.length + target.hiddenCount, item.total)
    if (item.label) assert.equal(opsHaveText(rendered.ops, item.label), true)
    if (item.hidden === 0 && item.total > 0) {
      assert.equal(opsHaveText(rendered.ops, '另有'), false)
    }
  }

  const threeSnap = makeSnapshot({
    projects: [0, 1, 2].map((index) => {
      const workers = []
      for (let i = 0; i < 7; i += 1) workers.push(worker(`m-${index}-${i}`, `worker ${i}`, 'working'))
      return project(index, `项目 ${index}`, { workers, totalWorkers: 7 })
    })
  })
  const threeLayout = createSceneWorld().render(threeSnap, 0.2).layout
  assert.equal(threeLayout.cols, 3)
  for (const room of threeLayout.rooms) {
    assert.equal(room.seats.length, 6)
    assert.equal(room.instances.length, 6)
    assert.equal(room.hiddenCount, 1)
    assert.equal(room.instances.length + room.hiddenCount, 7)
  }
})

test('layouts cover 0, 2 and 7 offices, clip long names and stay within bounds', () => {
  const world = createSceneWorld()
  const expectedCols = { 0: 1, 1: 1, 2: 2, 3: 3, 4: 2, 7: 3 }
  let previousH = 0
  for (const count of [0, 1, 2, 3, 4, 7]) {
    const projects = []
    for (let i = 0; i < count; i += 1) {
      projects.push(project(i, `项目 ${i}`, { workers: [worker(`l-${i}`, 'worker', 'working')] }))
    }
    const snapshot = makeSnapshot({ projects, generalManager: count === 0 ? null : person('总经理', 'working') })
    const layout = world.SH.computeLayout(snapshot)
    assert.equal(layout.rooms.length, count)
    if (count === 0) {
      assert.equal(layout.rows, 0)
      assert.ok(layout.H > layout.corridor.y + layout.corridor.h)
    } else {
      assert.equal(layout.cols, expectedCols[count], `cols for ${count}`)
      assert.equal(layout.rows, Math.ceil(count / expectedCols[count]))
      assert.ok(layout.H >= previousH, `height should not shrink for ${count} offices`)
      previousH = layout.H
    }
    const seenX = []
    for (const room of layout.rooms) {
      const { x, y, w, h } = room.rect
      assert.ok(x >= 0 && y >= layout.gridY)
      assert.ok(x + w <= layout.W)
      assert.ok(y + h <= layout.H)
      for (const other of seenX) {
        const overlapX = x < other.x + other.w && x + w > other.x
        const overlapY = y < other.y + other.h && y + h > other.y
        assert.equal(overlapX && overlapY, false, 'rooms should not overlap')
      }
      seenX.push(room.rect)
    }
    assert.equal(new Set(layout.rooms.map((room) => room.projectId)).size, count)
    const rendered = world.render(snapshot, 0.4)
    assert.ok(rendered.ops.length > 0)
  }

  const longName = '超长项目名称用于验证门牌和排版不会被撑破'.repeat(4)
  const longSnapshot = makeSnapshot({
    projects: [project(0, longName, { managerName: '超长名称项目经理', workers: [] })]
  })
  const drawn = world.render(longSnapshot, 0.25)
  const titleOps = drawn.ops.filter((op) => op.type === 'text' && op.text.includes('…'))
  assert.ok(titleOps.length >= 1, 'long project name should be truncated with ellipsis')
  assert.equal(opsHaveText(drawn.ops, longName), false)

  const sharedPrefix = '超长同前缀项目名称用于区分不同办公室的末端标识'
  const siblingSnapshot = makeSnapshot({
    projects: [
      project(0, `${sharedPrefix}·甲区`, { workers: [] }),
      project(1, `${sharedPrefix}·乙区`, { workers: [] })
    ]
  })
  const siblingDrawn = world.render(siblingSnapshot, 0.2)
  const siblingTitles = siblingDrawn.ops
    .filter(
      (op) =>
        op.type === 'text' &&
        op.text.includes('超长同前缀') &&
        (op.text.includes('甲') || op.text.includes('乙'))
    )
    .map((op) => op.text)
  assert.ok(new Set(siblingTitles).size >= 2, 'same-prefix long project names should stay distinguishable')
  assert.ok(siblingTitles.some((text) => text.includes('甲')))
  assert.ok(siblingTitles.some((text) => text.includes('乙')))
  for (const op of drawn.ops.filter((item) => item.type === 'text')) {
    const match = /(\d+(?:\.\d+)?)px/.exec(op.font)
    const px = match ? Number(match[1]) : 10
    assert.ok(op.x >= 0 && op.x <= drawn.canvas.width + 1, `text x within canvas: ${op.text}`)
    assert.ok(op.y >= 0 && op.y <= drawn.canvas.height + 1, `text y within canvas: ${op.text}`)
    assert.ok(px >= 5, 'font size should stay readable')
  }
})

test('door sign status lines stay complete and readable at 900 and 1400 widths', () => {
  const world = createSceneWorld()
  const states = ['working', 'blocked', 'waiting', 'idle', 'done', 'unknown']
  const makeRoomProject = (index, name, managerName) => {
    const roomWorkers = states.map((state, offset) =>
      worker(`room-${index}-${state}`, `worker ${index}-${offset}`, state)
    )
    return project(index, name, {
      id: `bot:room-${index}`,
      botId: `room-${index}`,
      managerName,
      workers: roomWorkers,
      counts: countsFromWorkers(roomWorkers),
      totalWorkers: roomWorkers.length
    })
  }
  const fontPx = (op) => {
    const match = /(\d+(?:\.\d+)?)px/.exec(op.font)
    return match ? Number(match[1]) : 0
  }
  for (const width of [900, 1400]) {
    const snapshot = makeSnapshot({
      projects: [0, 1, 2].map((index) => makeRoomProject(index, `项目${index}`, `项目${index} 项目经理`))
    })
    const rendered = world.render(snapshot, 0.25, width)
    assert.equal(rendered.layout.rooms.length, 3)
    const textOps = rendered.ops.filter((op) => op.type === 'text')
    const line1 = textOps.filter(
      (op) => op.text.includes('工作1') && op.text.includes('等待处理1') && op.text.includes('等待中1')
    )
    const line2 = textOps.filter(
      (op) =>
        op.text.includes('空闲1') &&
        op.text.includes('已完成1') &&
        op.text.includes('未知1') &&
        op.text.includes('共6')
    )
    assert.equal(line1.length, 3, `line1 count at ${width}px`)
    assert.equal(line2.length, 3, `line2 count at ${width}px`)
    for (const op of [...line1, ...line2]) {
      assert.equal(op.text.includes('…'), false, `status line should not truncate: ${op.text}`)
      assert.ok(
        fontPx(op) >= (width <= 900 ? 8 : 12),
        `status font ${fontPx(op)}px too small at ${width}px`
      )
    }
  }

  const longName = '超长项目名称用于验证窄屏多房间门牌状态不被省略截断'.repeat(2)
  const longProjects = Array.from({ length: 7 }, (_, index) =>
    makeRoomProject(index, `${longName}·${index}`, `长名经理${index}`)
  )
  const longSnapshot = makeSnapshot({ projects: longProjects })
  const drawn = world.render(longSnapshot, 0.25, 900)
  assert.equal(drawn.layout.rooms.length, 7)
  assert.equal(drawn.layout.cols, 3)
  const longTexts = drawn.ops.filter((op) => op.type === 'text')
  const longLine1 = longTexts.filter(
    (op) => op.text.includes('工作1') && op.text.includes('等待处理1') && op.text.includes('等待中1')
  )
  const longLine2 = longTexts.filter(
    (op) =>
      op.text.includes('空闲1') &&
      op.text.includes('已完成1') &&
      op.text.includes('未知1') &&
      op.text.includes('共6')
  )
  assert.equal(longLine1.length, 7)
  assert.equal(longLine2.length, 7)
  for (const op of [...longLine1, ...longLine2]) {
    assert.equal(op.text.includes('…'), false, `long-name status line should not truncate: ${op.text}`)
    assert.ok(fontPx(op) >= 8)
  }
  for (let index = 0; index < 7; index += 1) {
    assert.ok(
      longTexts.some((op) => op.text.includes(`长名经理${index}`)),
      `manager ${index} should remain readable`
    )
  }
})

test('theme switching updates document theme and redraws without errors', async () => {
  const h = createPanelHarness()
  assert.equal(h.document.documentElement.dataset.theme, 'dark')
  await h.respond(0, makeSnapshot({ projects: [project(0, '主题项目')] }))
  h.mock.emitTheme('light')
  assert.equal(h.document.documentElement.dataset.theme, 'light')
  h.mock.emitTheme('dark')
  assert.equal(h.document.documentElement.dataset.theme, 'dark')
  h.scene.setTheme('light')
  h.scene.render()
  h.scene.setTheme('dark')
  h.scene.render()
  assert.equal(h.scene.getLayout().rooms.length, 1)
})

test('sample data is manual-only, visibly marked and isolated from live success time', async () => {
  const h = createPanelHarness()
  await h.advance(1234)
  const live = makeSnapshot({ projects: [project(0, '实时项目', { workers: [worker('real-1', '真实 worker', 'working')] })] })
  await h.respond(0, live)
  const firstSuccess = h.api.getState().lastLiveSuccessAt
  assert.equal(firstSuccess, BASE_EPOCH + 1234)
  const updatedBefore = h.elements['updated-at'].textContent
  assert.match(updatedBefore, /更新于 10:00:01/)

  h.elements['sample-btn'].click()
  assert.equal(h.api.getState().mode, 'sample')
  assert.equal(h.elements['sample-btn'].getAttribute('aria-pressed'), 'true')
  assert.equal(h.api.getState().loading, true)
  assert.equal(h.elements['sample-notice'].classList.contains('hidden'), false)
  assert.equal(h.elements['source-badge'].textContent, '示例数据 · 加载中')
  assert.equal(h.elements['source-badge'].dataset.tone, 'sample')
  assert.equal(h.elements['loading-note'].textContent, '正在读取示例数据…')
  assert.equal(h.requests.length, 2)
  assert.equal(h.requests[1].input.mode, 'sample')
  const sample = sampleSnapshot()
  await h.respond(1, sample)
  assert.equal(h.elements['source-badge'].textContent, '示例数据 · 手动')
  assert.equal(h.elements['source-badge'].dataset.tone, 'sample')
  assert.equal(h.elements['sample-notice'].classList.contains('hidden'), false)
  assert.match(h.elements['sample-notice'].textContent, /示例数据/)
  assert.match(h.elements['sample-notice'].textContent, /手动/)
  assert.match(summaryText(h), /示例数据手动/)
  assert.equal(h.scene.getSnapshot().source, 'sample')
  assert.equal(h.api.getState().lastLiveSuccessAt, firstSuccess)
  assert.equal(h.api.getState().lastLiveSnapshot.source, 'live')
  assert.match(h.elements['updated-at'].textContent, /示例数据/)
  const beforePoll = h.requests.length
  await h.advance(20000)
  assert.equal(h.requests.length, beforePoll, 'sample mode should not start live polling')

  h.elements['sample-btn'].click()
  assert.equal(h.api.getState().mode, 'auto')
  assert.equal(h.elements['sample-notice'].classList.contains('hidden'), true)
  assert.equal(h.scene.getSnapshot().source, null)
  assert.equal(h.requests.length, beforePoll + 1)
  assert.equal(h.latestRequest().input.mode, 'auto')
  const nextLive = makeSnapshot({ projects: [project(0, '恢复项目', { workers: [worker('real-2', '恢复后 worker', 'working')] })] })
  await h.respond(h.requests.length - 1, nextLive)
  assert.equal(h.elements['source-badge'].textContent, '实时数据')
  assert.equal(h.elements['sample-notice'].classList.contains('hidden'), true)
  assert.equal(h.scene.getSnapshot().source, 'live')
  assert.equal(h.scene.getSnapshot().projects[0].name, '恢复项目')
  assert.equal(h.api.getState().lastLiveSuccessAt > firstSuccess, true)
  assert.equal(noticeText(h), '')
})

test('live failure never falls back to sample and reports the failure reason', async () => {
  const h = createPanelHarness()
  await h.fail(0, 'orca CLI 不可用')
  assert.equal(h.api.getState().loading, false)
  assert.equal(h.api.getState().lastLiveSuccessAt, null)
  assert.equal(h.elements['source-badge'].dataset.tone, 'error')
  assert.match(h.elements['source-badge'].textContent, /读取失败/)
  assert.equal(h.elements['sample-notice'].classList.contains('hidden'), true)
  assert.equal(h.elements['error-notice'].classList.contains('hidden'), false)
  assert.match(h.elements['error-notice'].textContent, /orca CLI 不可用/)
  assert.equal(h.elements['stale-notice'].classList.contains('hidden'), true)
  assert.equal(h.scene.getSnapshot().source, 'error')
  assert.equal(h.scene.getSnapshot().generalManager, null)
  assert.equal(h.scene.getSnapshot().projects.length, 0)
  assert.match(summaryText(h), /总经理缺少/)
  assert.match(summaryText(h), /worker未知/)
  assert.match(h.elements['updated-at'].textContent, /尚无实时成功/)
  assert.match(h.elements['data-notes'].textContent, /orca CLI 不可用/)
})

test('worker error snapshot is treated as failure, not as empty live data', async () => {
  const h = createPanelHarness()
  const errorSnapshot = makeSnapshot({
    source: 'error',
    error: 'bot list 解析失败',
    notes: ['读取失败：bot list 解析失败'],
    generalManager: null,
    projects: [],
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
  })
  await h.respond(0, errorSnapshot)
  assert.equal(h.elements['source-badge'].dataset.tone, 'error')
  assert.match(h.elements['error-notice'].textContent, /bot list 解析失败/)
  assert.equal(h.scene.getSnapshot().source, 'error')
  assert.equal(h.api.getState().lastLiveSuccessAt, null)
  assert.equal(h.elements['sample-notice'].classList.contains('hidden'), true)
})

test('partial snapshot is distinct and does not advance last live success time', async () => {  const h = createPanelHarness()
  const live = makeSnapshot({ projects: [project(0, '完整项目', { workers: [worker('p1', 'worker', 'working')] })] })
  await h.respond(0, live)
  const firstSuccess = h.api.getState().lastLiveSuccessAt
  h.api.refresh()
  const partial = makeSnapshot({
    source: 'partial',
    notes: ['project list 获取失败：超时', 'worktree ps 结果被截断'],
    projects: [
      project(0, '部分项目', {
        workers: [],
        counts: null,
        totalWorkers: null,
        countsError: 'worktree ps 不可用'
      })
    ]
  })
  await h.respond(1, partial)
  assert.equal(h.elements['source-badge'].textContent, '部分实时')
  assert.equal(h.elements['source-badge'].dataset.tone, 'warn')
  assert.equal(h.elements['partial-notice'].classList.contains('hidden'), false)
  assert.match(h.elements['partial-notice'].textContent, /project list 获取失败/)
  assert.equal(h.api.getState().error, null)
  assert.equal(h.api.getState().stale, false)
  assert.equal(h.api.getState().lastLiveSuccessAt, firstSuccess)
  assert.match(h.elements['updated-at'].textContent, /上次完整实时/)
  assert.equal(h.scene.getSnapshot().source, 'partial')
  assert.match(summaryText(h), /worker未知/)
  assert.equal(h.elements['sample-notice'].classList.contains('hidden'), true)
  assert.match(h.elements['data-notes'].textContent, /worktree ps 不可用/)

  await h.advance(1500)
  h.api.refresh()
  const recovered = makeSnapshot({ projects: [project(0, '恢复完整项目')] })
  await h.respond(2, recovered)
  assert.equal(h.elements['source-badge'].textContent, '实时数据')
  assert.equal(h.elements['partial-notice'].classList.contains('hidden'), true)
  assert.equal(h.api.getState().lastLiveSuccessAt > firstSuccess, true)
})

test('manual sample switch shows sample indicator and consistent loading text during load', async () => {
  const h = createPanelHarness({ recordOps: true })
  h.ctx.ops.length = 0
  h.elements['sample-btn'].click()
  await h.advance(120)
  assert.equal(h.api.getState().loading, true)
  assert.equal(h.elements['source-badge'].textContent, '示例数据 · 加载中')
  assert.equal(h.elements['source-badge'].dataset.tone, 'sample')
  assert.equal(h.elements['loading-note'].classList.contains('hidden'), false)
  assert.equal(h.elements['loading-note'].textContent, '正在读取示例数据…')
  assert.equal(h.elements['sample-notice'].classList.contains('hidden'), false)
  assert.match(h.elements['sample-notice'].textContent, /示例数据/)
  assert.match(h.elements['updated-at'].textContent, /正在读取示例数据/)
  assert.match(summaryText(h), /正在读取示例数据/)
  assert.equal(summaryText(h).includes('Orca 实时状态'), false)
  assert.equal(opsHaveText(h.ctx.ops, '正在读取示例数据'), true)
  assert.equal(opsHaveText(h.ctx.ops, '正在读取 Orca 实时状态'), false)
  assert.equal(h.scene.getSnapshot().mode, 'sample')
  assert.equal(h.scene.getLayout().mode, 'sample')
  assert.equal(h.scene.getLayout().loadingText, '正在读取示例数据…')
  await h.respond(1, sampleSnapshot())
  assert.equal(h.elements['source-badge'].textContent, '示例数据 · 手动')
  assert.equal(h.elements['loading-note'].classList.contains('hidden'), true)
})

test('partial snapshot does not replace the last live picture used after failure', async () => {
  const h = createPanelHarness({ recordOps: true })
  await h.advance(1000)
  const live = makeSnapshot({
    projects: [project(0, '完整实时项目', { workers: [worker('l1', '实时 worker', 'working')] })]
  })
  await h.respond(0, live)
  const liveSuccessAt = h.api.getState().lastLiveSuccessAt
  assert.equal(liveSuccessAt, BASE_EPOCH + 1000)
  await h.advance(2000)
  h.api.refresh()
  const partial = makeSnapshot({
    source: 'partial',
    notes: ['worktree ps 不可用'],
    projects: [
      project(0, '部分项目', {
        workers: [],
        counts: null,
        totalWorkers: null,
        countsError: 'worktree ps 不可用或被截断'
      })
    ]
  })
  await h.respond(1, partial)
  assert.equal(h.api.getState().lastLiveSnapshot.projects[0].name, '完整实时项目')
  assert.equal(h.elements['source-badge'].textContent, '部分实时')
  h.api.refresh()
  await h.fail(2, 'orca CLI 超时')
  assert.equal(h.api.getState().stale, true)
  assert.equal(h.api.getState().lastLiveSuccessAt, liveSuccessAt)
  assert.equal(h.scene.getSnapshot().source, 'live')
  assert.equal(h.scene.getSnapshot().projects[0].name, '完整实时项目')
  assert.match(h.elements['updated-at'].textContent, /上次实时成功 10:00:01/)
  assert.match(h.elements['stale-notice'].textContent, /10:00:01/)
})

test('summary and room door details separate blocked and waiting and include idle and done', async () => {
  const h = createPanelHarness({ recordOps: true })
  const workers = [
    worker('s-working', '开发 worker · 工作中', 'working'),
    worker('s-blocked', '开发 worker · 等待处理', 'blocked'),
    worker('s-waiting', '开发 worker · 等待中', 'waiting'),
    worker('s-idle', '开发 worker · 空闲', 'idle'),
    worker('s-done', '开发 worker · 已完成', 'done'),
    worker('s-unknown', '开发 worker · 未知', 'unknown')
  ]
  const snapshot = makeSnapshot({ projects: [project(0, '状态项目', { workers })] })
  await h.respond(0, snapshot)
  await h.advance(120)
  const summary = summaryText(h)
  assert.match(summary, /等待处理1/)
  assert.match(summary, /等待中1/)
  assert.match(summary, /空闲1/)
  assert.match(summary, /已完成1/)
  const blockedChip = h.elements.summary.children.find(
    (child) => child.className.includes('chip') && child.textContent.includes('等待处理')
  )
  const waitingChip = h.elements.summary.children.find(
    (child) => child.className.includes('chip') && child.textContent.includes('等待中')
  )
  assert.ok(blockedChip && waitingChip)
  assert.ok(blockedChip.children.some((child) => child.className === 'dot blocked'))
  assert.ok(waitingChip.children.some((child) => child.className === 'dot waiting'))
  const detailTexts = opsText(h.ctx.ops)
  const detailLine1 = detailTexts.find(
    (text) => text.includes('工作1') && text.includes('等待处理1') && text.includes('等待中1')
  )
  const detailLine2 = detailTexts.find(
    (text) =>
      text.includes('空闲1') &&
      text.includes('已完成1') &&
      text.includes('未知1') &&
      text.includes('共6')
  )
  assert.ok(detailLine1, 'door sign should render separate blocked/waiting details')
  assert.ok(detailLine2, 'door sign should render idle/done/unknown and total details')
  assert.equal(detailLine1.includes('…'), false)
  assert.equal(detailLine2.includes('…'), false)
})

test('replays N to N+1 to N room changes and reordering without disturbing other teams', async () => {
  const h = createPanelHarness()
  const teamA = [worker('a1', '开发 A', 'working')]
  const teamB = [worker('b1', '开发 B', 'waiting')]
  const teamC = [worker('c1', '开发 C', 'blocked')]
  const projectSpec = (key, team) => ({
    id: `bot:${key}`,
    botId: `bot-${key}`,
    managerName: `${key} 项目经理`,
    workers: team
  })
  const build = (entries) =>
    makeSnapshot({
      projects: entries.map(([key, team]) => project(0, key, projectSpec(key, team)))
    })
  const roomSnapshot = () =>
    h.scene
      .getLayout()
      .rooms.map((room) => ({
        projectId: room.projectId,
        workers: Array.from(room.instances, (inst) => inst.workerId),
        totalWorkers: room.totalWorkers,
        counts: room.counts
      }))
  const first = build([
    ['项目A', teamA],
    ['项目B', teamB]
  ])
  await h.respond(0, first)
  assert.deepEqual(
    roomSnapshot().map((room) => room.projectId),
    ['bot:项目A', 'bot:项目B']
  )
  const roomsN = roomSnapshot()
  assert.deepEqual(roomsN[0].workers, ['worker:a1'])
  assert.deepEqual(roomsN[1].workers, ['worker:b1'])
  assert.equal(roomsN[0].counts.working, 1)
  assert.equal(roomsN[1].counts.waiting, 1)

  h.api.refresh()
  const added = build([
    ['项目A', teamA],
    ['项目B', teamB],
    ['项目C', teamC]
  ])
  await h.respond(1, added)
  const roomsN1 = roomSnapshot()
  assert.equal(roomsN1.length, 3)
  assert.deepEqual(roomsN1[0], roomsN[0])
  assert.deepEqual(roomsN1[1], roomsN[1])
  assert.equal(roomsN1[2].projectId, 'bot:项目C')
  assert.deepEqual(roomsN1[2].workers, ['worker:c1'])
  assert.equal(roomsN1[2].counts.blocked, 1)

  h.api.refresh()
  const removedAndReordered = build([
    ['项目B', teamB],
    ['项目A', teamA]
  ])
  await h.respond(2, removedAndReordered)
  const roomsBack = roomSnapshot()
  assert.equal(roomsBack.length, 2)
  assert.deepEqual(
    roomsBack.map((room) => room.projectId),
    ['bot:项目B', 'bot:项目A']
  )
  assert.deepEqual(roomsBack[0], roomsN[1])
  assert.deepEqual(roomsBack[1], roomsN[0])
  assert.equal(roomsBack.some((room) => room.projectId === 'bot:项目C'), false)
})

test('failure retains the previous live picture as visibly stale and recovery replaces it', async () => {
  const h = createPanelHarness()
  await h.advance(2500)
  const first = makeSnapshot({
    projects: [project(0, '第一次实时项目', { workers: [worker('a1', 'worker A', 'working')] })]
  })
  await h.respond(0, first)
  const firstSuccess = h.api.getState().lastLiveSuccessAt
  assert.equal(firstSuccess, BASE_EPOCH + 2500)
  const firstUpdated = h.elements['updated-at'].textContent
  assert.match(firstUpdated, /更新于 10:00:02/)
  await h.advance(2000)
  h.api.refresh()
  await h.fail(1, 'EACCES: 拒绝访问 orca CLI')
  assert.equal(h.api.getState().stale, true)
  assert.equal(h.api.getState().error, 'EACCES: 拒绝访问 orca CLI')
  assert.equal(h.api.getState().lastLiveSuccessAt, firstSuccess)
  assert.equal(h.elements['source-badge'].dataset.tone, 'error')
  assert.match(h.elements['source-badge'].textContent, /过期/)
  assert.equal(h.elements['stale-notice'].classList.contains('hidden'), false)
  assert.match(h.elements['stale-notice'].textContent, /上次实时成功/)
  assert.match(h.elements['stale-notice'].textContent, /10:00:02/)
  assert.equal(h.elements['error-notice'].classList.contains('hidden'), false)
  assert.match(h.elements['error-notice'].textContent, /EACCES/)
  assert.equal(h.scene.getSnapshot().projects[0].name, '第一次实时项目')
  assert.equal(h.scene.getSnapshot().source, 'live')
  assert.match(h.elements['updated-at'].textContent, /上次实时成功 10:00:02/)

  await h.advance(3000)
  h.api.refresh()
  const second = makeSnapshot({
    projects: [project(0, '第二次实时项目', { workers: [worker('b1', 'worker B', 'working')] })]
  })
  await h.respond(2, second)
  assert.equal(h.api.getState().stale, false)
  assert.equal(h.api.getState().error, null)
  assert.equal(h.elements['stale-notice'].classList.contains('hidden'), true)
  assert.equal(h.elements['error-notice'].classList.contains('hidden'), true)
  assert.equal(h.elements['source-badge'].textContent, '实时数据')
  assert.equal(h.scene.getSnapshot().projects[0].name, '第二次实时项目')
  assert.equal(h.scene.getSnapshot().projects.some((item) => item.name === '第一次实时项目'), false)
  assert.equal(h.api.getState().lastLiveSuccessAt, BASE_EPOCH + 7500)
  assert.match(h.elements['updated-at'].textContent, /更新于 10:00:07/)
  assert.equal(h.elements['data-notes'].textContent.includes('EACCES'), false)
})

test('late responses are discarded by request generation across mode switches and refreshes', async () => {
  const h = createPanelHarness()
  const lateLive = makeSnapshot({ projects: [project(0, '迟到的实时项目')] })
  const sample = sampleSnapshot()
  const liveNow = makeSnapshot({ projects: [project(0, '当前实时项目')] })

  h.elements['sample-btn'].click()
  assert.equal(h.requests.length, 2)
  await h.respond(1, sample)
  assert.equal(h.scene.getSnapshot().source, 'sample')
  await h.respond(0, lateLive)
  assert.equal(h.scene.getSnapshot().source, 'sample', 'late auto response must not replace sample')
  assert.equal(h.elements['sample-notice'].classList.contains('hidden'), false)
  assert.equal(h.api.getState().snapshot.source, 'sample')

  h.elements['sample-btn'].click()
  assert.equal(h.requests.length, 3)
  assert.equal(h.scene.getSnapshot().source, null)
  await h.respond(2, liveNow)
  assert.equal(h.scene.getSnapshot().projects[0].name, '当前实时项目')
  assert.equal(h.elements['sample-notice'].classList.contains('hidden'), true)

  const h2 = createPanelHarness()
  h2.elements['sample-btn'].click() // request 1 sample pending
  h2.elements['sample-btn'].click() // back to auto, request 2
  assert.equal(h2.requests.length, 3)
  await h2.respond(1, sample)
  assert.equal(h2.api.getState().snapshot, null, 'late sample response must be ignored after leaving sample')
  assert.equal(h2.scene.getSnapshot().source, null)
  await h2.respond(2, liveNow)
  assert.equal(h2.scene.getSnapshot().source, 'live')

  const h3 = createPanelHarness()
  h3.api.refresh() // request 1 supersedes initial request 0
  assert.equal(h3.requests.length, 2)
  await h3.respond(1, liveNow)
  await h3.respond(0, makeSnapshot({ projects: [project(0, '更迟的旧响应')] }))
  assert.equal(h3.scene.getSnapshot().projects[0].name, '当前实时项目')
})

test('polling refreshes within 30 seconds and retries promptly after timeout', async () => {
  const h = createPanelHarness()
  const constants = h.api.constants
  assert.ok(constants.AUTO_POLL_GAP_MS + constants.REQUEST_TIMEOUT_MS <= 30000)
  assert.ok(constants.REQUEST_TIMEOUT_MS + constants.TIMEOUT_RETRY_MS <= 30000)

  const first = makeSnapshot({ projects: [project(0, '轮询项目', { workers: [worker('r1', 'worker 1', 'working')] })] })
  await h.respond(0, first)
  assert.equal(h.requests.length, 1)
  await h.advance(constants.AUTO_POLL_GAP_MS - 1)
  assert.equal(h.requests.length, 1)
  await h.advance(1)
  assert.equal(h.requests.length, 2)

  const changed = makeSnapshot({
    projects: [project(0, '轮询项目', { workers: [worker('r1', 'worker 1', 'working'), worker('r2', 'worker 2', 'waiting')] })]
  })
  await h.respond(1, changed)
  assert.match(summaryText(h), /worker2/)
  assert.equal(h.scene.getSnapshot().projects[0].workers.length, 2)

  await h.advance(constants.AUTO_POLL_GAP_MS)
  assert.equal(h.requests.length, 3)
  const hungRequest = h.requests[2]
  await h.advance(constants.REQUEST_TIMEOUT_MS + 10)
  assert.equal(h.api.getState().loading, false)
  assert.equal(h.api.getState().stale, true)
  assert.match(h.elements['error-notice'].textContent, /超时/)
  assert.equal(h.elements['source-badge'].dataset.tone, 'error')
  const afterTimeout = h.requests.length
  await h.advance(constants.TIMEOUT_RETRY_MS - 50)
  assert.equal(h.requests.length, afterTimeout)
  await h.advance(60)
  assert.equal(h.requests.length, afterTimeout + 1, 'timeout should trigger a prompt retry')
  const retried = h.requests[h.requests.length - 1]
  hungRequest.resolve(makeSnapshot({ projects: [project(0, '超时后才到的旧数据')] }))
  await flushMicrotasks()
  assert.equal(h.scene.getSnapshot().projects[0].name, '轮询项目', 'timed-out late response must be ignored')
  const recovered = makeSnapshot({ projects: [project(0, '超时重试成功项目')] })
  retried.resolve(recovered)
  await flushMicrotasks()
  assert.equal(h.elements['source-badge'].textContent, '实时数据')
  assert.equal(h.elements['error-notice'].classList.contains('hidden'), true)
  assert.equal(h.scene.getSnapshot().projects[0].name, '超时重试成功项目')
  assert.equal(h.api.getState().stale, false)
})

test('delayed snapshot responses update within 30 seconds without overlapping polls', async () => {
  const h = createPanelHarness()
  const first = makeSnapshot({ projects: [project(0, '延迟项目', { workers: [worker('d1', 'worker 1', 'working')] })] })
  await h.respond(0, first)
  const firstSuccess = h.api.getState().lastLiveSuccessAt
  await h.advance(h.api.constants.AUTO_POLL_GAP_MS)
  assert.equal(h.requests.length, 2)
  await h.advance(5000)
  assert.equal(h.requests.length, 2, 'polling must not start another request while one is active')
  const changed = makeSnapshot({
    projects: [project(0, '延迟项目', { workers: [worker('d2', 'worker 2', 'working')] })]
  })
  h.requests[1].resolve(changed)
  await flushMicrotasks()
  assert.equal(h.scene.getSnapshot().projects[0].workers[0].sessionId, 'd2')
  assert.ok(h.api.getState().lastLiveSuccessAt - firstSuccess <= 30000)
  assert.equal(h.api.getState().lastLiveSuccessAt - firstSuccess, 9000)
})

test('scene draw handles null and malformed snapshots and animates multiple workers', () => {
  const world = createSceneWorld()
  const empty = world.render(null, 0.2)
  assert.equal(empty.layout.rooms.length, 0)
  assert.ok(empty.layout.H > 0)
  assert.ok(empty.ops.length > 0)
  const malformed = world.render({ projects: [null, { name: '缺字段项目' }], generalManager: null }, 0.3)
  assert.equal(malformed.layout.rooms.length, 1)
  assert.equal(malformed.layout.rooms[0].managerInstance, null)
  assert.equal(malformed.layout.rooms[0].totalWorkers, null)
  assert.equal(malformed.layout.rooms[0].hiddenCount, null)

  const workers = [
    worker('anim-desk', '开发 worker · 桌面', 'working'),
    worker('anim-floor', '评审 worker · 走动', 'waiting')
  ]
  const snapshot = makeSnapshot({
    projects: [project(0, '动画项目', { workers })]
  })
  const layout = world.SH.computeLayout(snapshot)
  const room = layout.rooms[0]
  assert.equal(room.instances.length, 2)
  assert.deepEqual(
    Array.from(room.instances, (inst) => inst.workerId).sort(),
    ['worker:anim-desk', 'worker:anim-floor']
  )
  assert.equal(room.instances[0].type, 'desk')
  assert.equal(room.instances[1].type, 'floor')
  const frameA = world.render(snapshot, 0.15)
  const frameB = world.render(snapshot, 0.75)
  const signature = (ops) =>
    ops
      .map((op) =>
        op.type === 'rect'
          ? `r:${op.x},${op.y},${op.w},${op.h}:${op.color}`
          : `t:${op.text}:${op.x},${op.y}:${op.color}`
      )
      .join('|')
  assert.notEqual(signature(frameA.ops), signature(frameB.ops), 'animation frames should differ')
  const shirtColors = room.instances.map((inst) => inst.palette.shirt)
  for (const color of shirtColors) {
    const positionsA = frameA.ops
      .filter((op) => op.type === 'rect' && op.color === color)
      .map((op) => `${op.x},${op.y}`)
    const positionsB = frameB.ops
      .filter((op) => op.type === 'rect' && op.color === color)
      .map((op) => `${op.x},${op.y}`)
    assert.ok(positionsA.length > 0, `worker sprite color ${color} should be drawn`)
    assert.notEqual(positionsA.join(';'), positionsB.join(';'), 'worker sprite should move between frames')
  }
})

test('polling enforces 4s boundaries, manual refresh resets schedule and pause/resume works', async () => {
  const h = createPanelHarness()
  const gap = h.api.constants.AUTO_POLL_GAP_MS
  const first = makeSnapshot({ projects: [project(0, '边界项目')] })
  await h.respond(0, first)
  assert.equal(h.requests.length, 1)
  await h.advance(1500)
  h.api.refresh()
  assert.equal(h.requests.length, 2)
  await h.respond(1, makeSnapshot({ projects: [project(0, '刷新后项目')] }))
  await h.advance(gap - 1)
  assert.equal(h.requests.length, 2)
  await h.advance(1)
  assert.equal(h.requests.length, 3, 'manual refresh restarts the 4s gap from completion')
  h.elements['auto-btn'].click()
  assert.equal(h.api.getState().auto, false)
  await h.respond(2, first)
  assert.equal(h.requests.length, 3)
  await h.advance(gap * 3)
  assert.equal(h.requests.length, 3, 'paused auto must not poll')
  h.elements['auto-btn'].click()
  assert.equal(h.api.getState().auto, true)
  assert.equal(h.requests.length, 4, 'resuming auto requests immediately')
  await h.respond(3, first)
  await h.advance(gap - 1)
  assert.equal(h.requests.length, 4)
  await h.advance(1)
  assert.equal(h.requests.length, 5)
})

test('background visibility keeps polling and overdue resume catches up once', async () => {
  const h = createPanelHarness()
  const gap = h.api.constants.AUTO_POLL_GAP_MS
  await h.respond(0, makeSnapshot({ projects: [project(0, '后台项目')] }))
  await h.advance(1000)
  h.setVisibility(true)
  await h.advance(gap - 1000)
  assert.equal(h.requests.length, 2, 'background stop-drawing must not extend polling')
  await h.respond(
    1,
    makeSnapshot({ projects: [project(0, '后台项目', { workers: [worker('bg', '后台 worker', 'working')] })] })
  )
  h.skip(gap + 500)
  assert.equal(h.requests.length, 2)
  h.setVisibility(true)
  assert.equal(h.requests.length, 2, 'hidden visibilitychange must not request')
  h.setVisibility(false)
  assert.equal(h.requests.length, 3, 'overdue poll should catch up immediately on visible')
  h.setVisibility(true)
  h.setVisibility(false)
  assert.equal(h.requests.length, 3, 'active request must not be duplicated by visibility')
  await h.advance(1000)
  assert.equal(h.requests.length, 3, 'old poll timer must be cleared after catch-up')
  await h.respond(2, makeSnapshot({ projects: [project(0, '恢复可见项目')] }))
  h.elements['auto-btn'].click()
  await h.advance(gap + 100)
  assert.equal(h.requests.length, 3)
  h.skip(gap + 1000)
  h.setVisibility(true)
  h.setVisibility(false)
  assert.equal(h.requests.length, 3, 'auto off must not catch up on resume')
})

test('summary replaces DOM only when content changes while chrome regions update independently', async () => {
  const h = createPanelHarness()
  const initialChip = h.elements.summary.children[0]
  h.api.refresh()
  assert.equal(h.elements.summary.children[0], initialChip, 'loading summary node is reused')
  const live = makeSnapshot({
    projects: [project(0, '缓存项目', { workers: [worker('c1', '缓存 worker', 'working')] })]
  })
  await h.respond(1, live)
  const chips = [...h.elements.summary.children]
  assert.match(summaryText(h), /worker1/)
  const updatedBefore = h.elements['updated-at'].textContent
  await h.advance(3000)
  h.api.refresh()
  assert.equal(h.elements['refresh-btn'].textContent, '刷新中…')
  assert.equal(h.elements['loading-note'].classList.contains('hidden'), false)
  assert.deepEqual(h.elements.summary.children, chips, 'loading refresh keeps identical summary content intact')
  assert.equal(h.elements['updated-at'].textContent, updatedBefore)
  const sameContent = makeSnapshot({
    projects: [project(1, '只改名称不计入摘要', { workers: [worker('c2', '缓存 worker', 'working')] })]
  })
  await h.respond(2, sameContent)
  assert.deepEqual(h.elements.summary.children, chips, 'same summary content must not rebuild chips')
  assert.notEqual(h.elements['updated-at'].textContent, updatedBefore, 'success time updates independently')
  assert.equal(h.elements['refresh-btn'].textContent, '刷新')
  h.api.refresh()
  await h.fail(3, '读取又失败了')
  assert.deepEqual(h.elements.summary.children, chips, 'stale failure keeps summary content')
  assert.equal(h.elements['source-badge'].dataset.tone, 'error')
  assert.match(h.elements['source-badge'].textContent, /过期/)
  assert.match(h.elements['error-notice'].textContent, /读取又失败了/)
  assert.match(h.elements['updated-at'].textContent, /上次实时成功/)
  h.api.refresh()
  await h.respond(
    4,
    makeSnapshot({
      projects: [
        project(0, '缓存项目', {
          workers: [worker('c1', '缓存 worker', 'working'), worker('c2', '新增 worker', 'waiting')]
        })
      ]
    })
  )
  assert.notDeepEqual(h.elements.summary.children, chips, 'changed summary content rebuilds chips')
  assert.match(summaryText(h), /worker2/)
  assert.equal(h.elements['error-notice'].classList.contains('hidden'), true)
  assert.equal(h.elements['stale-notice'].classList.contains('hidden'), true)
})

test('cached scene layers match direct pixels at fixed animation times and preserve animation', () => {
  const snapshot = makeSnapshot({
    projects: [
      project(0, '像素项目', {
        workers: [
          worker('pa', '开发 A', 'working'),
          worker('pb', '评审 B', 'waiting'),
          worker('pc', '空闲 C', 'idle')
        ]
      }),
      project(1, '第二项目', {
        managerState: 'blocked',
        workers: [worker('pd', '开发 D', 'blocked')]
      })
    ],
    helpers: [worker('ph', '专项 worker', 'unknown')],
    extras: [person('助理', 'idle')]
  })
  const cached = createSceneHarness({ pixel: true, width: 520 })
  const direct = createSceneHarness({ pixel: true, width: 520, offscreen: false })
  cached.clock.skip(250)
  direct.clock.skip(250)
  cached.scene.setSnapshot(snapshot)
  direct.scene.setSnapshot(snapshot)
  const initialStats = cached.scene.getRenderStats()
  assert.equal(initialStats.layers, 7)
  assert.ok(initialStats.bytes > 0)
  assert.ok(initialStats.bytes <= cached.SH.RENDER_CACHE_BUDGET_BYTES)
  const totalPixels = cached.canvas.width * cached.canvas.height
  const firstDiff = pixelDiffSummary(cached.canvas.pixels, direct.canvas.pixels, cached.canvas.width)
  assert.ok(
    firstDiff.maxDiff <= 1 && firstDiff.diffPixels <= Math.max(4, Math.floor(totalPixels * 0.001)),
    `first cached frame equals direct: ${JSON.stringify(firstDiff)}`
  )
  const frameA = cached.canvas.pixels.slice()
  cached.clock.skip(400)
  direct.clock.skip(400)
  cached.scene.render()
  direct.scene.render()
  const secondDiff = pixelDiffSummary(cached.canvas.pixels, direct.canvas.pixels, cached.canvas.width)
  assert.ok(
    secondDiff.maxDiff <= 1 && secondDiff.diffPixels <= Math.max(4, Math.floor(totalPixels * 0.001)),
    `second cached frame equals direct: ${JSON.stringify(secondDiff)}`
  )
  assert.equal(buffersEqual(frameA, cached.canvas.pixels), false, 'animation frames must still differ')
  const afterStats = cached.scene.getRenderStats()
  assert.ok(afterStats.hits >= 7, 'unchanged static layers are reused')
  assert.ok(afterStats.measure.hits > 0, 'text measurements are cached')
  assert.equal(direct.scene.getRenderStats().layers, 0, 'direct fallback does not allocate layer pixels')
})

test('scene cache invalidates per room for visible changes and all layers for theme, DPR, font and layout', () => {
  const h = createSceneHarness({ width: 600 })
  const snap = makeSnapshot({
    projects: [0, 1, 2].map((index) =>
      project(index, `项目${index}`, { workers: [worker(`v-${index}`, '开发 worker', 'working')] })
    )
  })
  h.scene.setSnapshot(snap)
  let stats = h.scene.getRenderStats()
  assert.equal(stats.layers, 9)
  assert.equal(stats.builds, 9)
  assert.ok(stats.bytes > 0 && stats.bytes <= stats.budgetBytes)
  h.scene.render()
  stats = h.scene.getRenderStats()
  assert.equal(stats.hits, 9)
  assert.equal(stats.builds, 9)

  const hitsBeforeState = stats.hits
  const buildsBeforeState = stats.builds
  h.scene.setSnapshot(
    makeSnapshot({
      projects: [
        project(0, '项目0', { workers: [worker('v-0', '开发 worker', 'working')] }),
        project(1, '项目1', {
          managerState: 'waiting',
          workers: [worker('v-1', '开发 worker', 'waiting')]
        }),
        project(2, '项目2', { workers: [worker('v-2', '开发 worker', 'working')] })
      ]
    })
  )
  stats = h.scene.getRenderStats()
  assert.equal(stats.builds, buildsBeforeState + 2, 'only the changed room rebuilds bg+fg')
  assert.equal(stats.hits - hitsBeforeState, 7, 'unchanged rooms and chrome reuse cached layers')

  const hitsBeforeOverflow = stats.hits
  const buildsBeforeOverflow = stats.builds
  const overflowProjects = [
    project(0, '项目0', {
      workers: [worker('v-0', '开发 worker', 'working')],
      counts: { working: 1, blocked: 0, waiting: 0, idle: 0, done: 0, unknown: 0, total: 5 },
      totalWorkers: 5
    }),
    project(1, '项目1', {
      managerState: 'waiting',
      workers: [worker('v-1', '开发 worker', 'waiting')]
    }),
    project(2, '项目2', { workers: [worker('v-2', '开发 worker', 'working')] })
  ]
  h.scene.setSnapshot(makeSnapshot({ projects: overflowProjects }))
  stats = h.scene.getRenderStats()
  assert.equal(stats.builds, buildsBeforeOverflow + 2, 'overflow count invalidates its room')
  assert.equal(stats.hits - hitsBeforeOverflow, 7)

  const hitsBeforeMember = stats.hits
  const buildsBeforeMember = stats.builds
  h.scene.setSnapshot(
    makeSnapshot({
      projects: [
        overflowProjects[0],
        overflowProjects[1],
        project(2, '项目2', {
          workers: [
            worker('v-2', '开发 worker', 'working'),
            worker('v-3', '新增 worker', 'working')
          ]
        })
      ]
    })
  )
  stats = h.scene.getRenderStats()
  assert.equal(stats.builds, buildsBeforeMember + 2, 'member change invalidates its room')
  assert.equal(stats.hits - hitsBeforeMember, 7)

  const buildsBeforeTheme = stats.builds
  h.scene.setTheme('light')
  stats = h.scene.getRenderStats()
  assert.equal(stats.builds, buildsBeforeTheme + 9, 'theme change invalidates all layers')
  assert.equal(stats.layers, 9)

  const buildsBeforeDpr = stats.builds
  h.sandbox.devicePixelRatio = 2
  h.scene.resize()
  h.scene.render()
  stats = h.scene.getRenderStats()
  assert.equal(h.canvas.width, 1200)
  assert.equal(stats.builds, buildsBeforeDpr + 9, 'DPR change invalidates all layers')
  assert.ok(stats.bytes <= stats.budgetBytes)

  const buildsBeforeFont = stats.builds
  h.scene.invalidateFonts()
  stats = h.scene.getRenderStats()
  assert.equal(stats.fontEpoch, 1)
  assert.equal(stats.builds, buildsBeforeFont + 9, 'font invalidation rebuilds layers')
  assert.ok(stats.measure.misses > 0, 'font invalidation clears measurement cache')

  const buildsBeforeLayout = stats.builds
  const fourProjects = [0, 1, 2, 3].map((index) =>
    project(index, `项目${index}`, { workers: [worker(`v-${index}`, '开发 worker', 'working')] })
  )
  h.scene.setSnapshot(makeSnapshot({ projects: fourProjects }))
  stats = h.scene.getRenderStats()
  assert.equal(stats.layers, 11)
  assert.ok(stats.builds >= buildsBeforeLayout + 11, 'layout change invalidates affected layers')
  assert.ok(stats.bytes <= stats.budgetBytes)
})

test('scene keeps 10Hz rAF drawing, merges same-frame redraws, stops hidden and resumes immediately', async () => {
  const h = createSceneHarness({ width: 520, raf: true })
  const snap = makeSnapshot({
    projects: [project(0, '帧率项目', { workers: [worker('f1', '动画 worker', 'working')] })]
  })
  h.scene.setSnapshot(snap)
  const initialDraws = h.scene.getRenderStats().draws
  assert.equal(initialDraws, 1)
  h.scene.start()
  assert.equal(h.raf.pending(), 1)
  await h.raf.frame()
  assert.equal(h.scene.getRenderStats().draws, initialDraws + 1, 'first frame draws immediately')
  const initialStatsCached = h.scene.getRenderStats()
  const deltas = []
  for (let i = 0; i < 59; i += 1) {
    const before = h.scene.getRenderStats().draws
    await h.raf.frame()
    deltas.push(h.scene.getRenderStats().draws - before)
  }
  assert.equal(Math.max(...deltas), 1, 'at most one draw per frame')
  const framesInSecond = h.scene.getRenderStats().draws - initialDraws
  assert.ok(framesInSecond >= 9 && framesInSecond <= 12, `expected ~10Hz, got ${framesInSecond}`)
  const steadyStats = h.scene.getRenderStats()
  assert.equal(steadyStats.bytes, initialStatsCached.bytes, 'continuous frames keep static cache memory stable')
  assert.equal(steadyStats.layers, initialStatsCached.layers)

  const beforeMerge = h.scene.getRenderStats().draws
  h.scene.setSnapshot(snap)
  h.scene.setTheme('light')
  h.scene.setTheme('dark')
  h.scene.render()
  assert.equal(h.raf.pending(), 1, 'same-frame redraw requests coalesce')
  await h.raf.frame()
  assert.equal(h.scene.getRenderStats().draws, beforeMerge + 1, 'coalesced frame draws once')

  h.setVisibility(true)
  assert.equal(h.raf.pending(), 0, 'hidden cancels pending rAF')
  const hiddenDraws = h.scene.getRenderStats().draws
  await h.raf.frames(30)
  assert.equal(h.scene.getRenderStats().draws, hiddenDraws, 'hidden stops drawing')
  h.scene.setSnapshot(
    makeSnapshot({
      projects: [project(0, '隐藏更新项目', { workers: [worker('f2', '新 worker', 'idle')] })]
    })
  )
  assert.equal(h.scene.getRenderStats().draws, hiddenDraws, 'hidden snapshot updates do not draw')
  h.setVisibility(false)
  assert.equal(h.raf.pending(), 1)
  await h.raf.frame(1)
  assert.equal(h.scene.getRenderStats().draws, hiddenDraws + 1, 'visible resumes with immediate redraw')
  assert.equal(h.scene.getLayout().rooms[0].projectName, '隐藏更新项目')
  h.scene.stop()
})

test('scene no-rAF fallback keeps interval drawing while respecting visibility', async () => {
  const h = createSceneHarness({ width: 520, raf: false })
  const snap = makeSnapshot({
    projects: [project(0, '回退帧项目', { workers: [worker('n1', 'worker', 'working')] })]
  })
  h.scene.setSnapshot(snap)
  assert.equal(h.scene.getRenderStats().draws, 1)
  h.scene.start()
  const startDraws = h.scene.getRenderStats().draws
  assert.equal(startDraws, 2, 'start draws synchronously without rAF')
  await h.clock.advance(300)
  const afterInterval = h.scene.getRenderStats().draws
  assert.ok(afterInterval - startDraws >= 3 && afterInterval - startDraws <= 4)
  h.setVisibility(true)
  await h.clock.advance(500)
  const hiddenDraws = h.scene.getRenderStats().draws
  assert.equal(hiddenDraws, afterInterval, 'hidden stops fallback drawing')
  h.setVisibility(false)
  assert.equal(h.scene.getRenderStats().draws, hiddenDraws + 1, 'visible draws immediately')
  h.scene.stop()
})

test('layer cache stays within 16 MiB, falls back over budget and releases on unload', () => {
  const h = createSceneHarness({ width: 900 })
  assert.equal(h.SH.RENDER_CACHE_BUDGET_BYTES, 16 * 1024 * 1024)
  const projects = [0, 1, 2, 3, 4].map((index) =>
    project(index, `内存项目${index}`, { workers: [worker(`m-${index}`, '内存 worker', 'working')] })
  )
  const snap = makeSnapshot({ projects })
  h.scene.setSnapshot(snap)
  let stats = h.scene.getRenderStats()
  assert.ok(stats.bytes > 0)
  assert.ok(stats.bytes <= 16 * 1024 * 1024)
  assert.equal(stats.budgetBytes, 16 * 1024 * 1024)

  const wide = createSceneHarness({ width: 1400 })
  wide.scene.setSnapshot(snap)
  const wideStats = wide.scene.getRenderStats()
  assert.ok(wideStats.bytes > 0 && wideStats.bytes <= 16 * 1024 * 1024)
  assert.ok(wideStats.layers >= 1)

  const smallSnap = makeSnapshot({
    projects: [project(0, '回退项目', { workers: [worker('t1', 'worker', 'working')] })]
  })
  const direct = createSceneHarness({ pixel: true, width: 400, offscreen: false })
  direct.scene.setSnapshot(smallSnap)
  const tiny = createSceneHarness({ pixel: true, width: 400, sceneOptions: { maxCacheBytes: 1024 } })
  tiny.scene.setSnapshot(smallSnap)
  const tinyStats = tiny.scene.getRenderStats()
  assert.equal(tinyStats.bytes, 0)
  assert.equal(tinyStats.layers, 0)
  assert.ok(tinyStats.overBudget > 0)
  assert.ok(tinyStats.fallbacks > 0)
  assert.equal(buffersEqual(tiny.canvas.pixels, direct.canvas.pixels), true, 'over-budget fallback matches direct')

  const partial = createSceneHarness({ pixel: true, width: 400, sceneOptions: { maxCacheBytes: 40000 } })
  partial.scene.setSnapshot(smallSnap)
  const partialStats = partial.scene.getRenderStats()
  assert.ok(partialStats.bytes > 0 && partialStats.bytes <= 40000)
  assert.ok(partialStats.overBudget > 0)
  assert.equal(buffersEqual(partial.canvas.pixels, direct.canvas.pixels), true, 'partial cache matches direct')

  const h2 = createSceneHarness({ width: 900 })
  h2.scene.start()
  h2.scene.setSnapshot(snap)
  assert.ok(h2.scene.getRenderStats().bytes > 0)
  h2.dispatchWindow('pagehide')
  assert.equal(h2.scene.getRenderStats().bytes, 0)
  assert.equal(h2.scene.getRenderStats().layers, 0)
  h2.scene.setSnapshot(snap)
  assert.ok(h2.scene.getRenderStats().bytes > 0)
  h2.scene.stop()
  assert.equal(h2.scene.getRenderStats().bytes, 0)
})

test('panel passes AbortSignal and aborts on refresh, mode switch, timeout and pagehide', async () => {
  const h = createPanelHarness()
  assert.equal(h.requests.length, 1)
  const firstSignal = h.requests[0].options && h.requests[0].options.signal
  assert.ok(firstSignal && typeof firstSignal.aborted === 'boolean', 'request receives AbortSignal')
  assert.equal(firstSignal.aborted, false)

  h.api.refresh()
  assert.equal(h.requests.length, 2)
  assert.equal(firstSignal.aborted, true, 'superseded request aborts host request')

  const secondSignal = h.requests[1].options.signal
  assert.equal(secondSignal.aborted, false)
  h.elements['sample-btn'].click()
  assert.equal(h.requests.length, 3)
  assert.equal(secondSignal.aborted, true, 'mode switch aborts active host request')
  assert.equal(h.requests[2].input.mode, 'sample')
  const sampleSignal = h.requests[2].options.signal

  await h.advance(h.api.constants.REQUEST_TIMEOUT_MS + 5)
  assert.equal(sampleSignal.aborted, true, 'local timeout aborts host request')

  h.elements['sample-btn'].click()
  assert.equal(h.requests.length, 4)
  assert.equal(h.requests[3].input.mode, 'auto')
  const lastSignal = h.requests[3].options.signal
  assert.equal(lastSignal.aborted, false)
  h.dispatchWindow('pagehide')
  assert.equal(lastSignal.aborted, true, 'pagehide aborts active host request')
})

test('panel AbortSignal cancels shared worker collection through the real handler', async () => {
  const starts = []
  const handler = createOfficeSnapshotHandler({
    collect: (options) => {
      let resolveJob
      const job = new Promise((resolve) => {
        resolveJob = resolve
      })
      starts.push({ options, resolve: resolveJob })
      return job
    }
  })
  const h = createPanelHarness({
    requestImpl: (name, input, options) => handler(input, { signal: options && options.signal })
  })
  assert.equal(starts.length, 1)
  assert.equal(starts[0].options.mode, 'auto')
  assert.equal(starts[0].options.signal.aborted, false)

  h.elements['sample-btn'].click()
  assert.equal(starts.length, 2)
  assert.equal(starts[0].options.signal.aborted, true, 'panel abort reaches worker collect signal')
  assert.equal(starts[1].options.mode, 'sample')
  assert.equal(starts[1].options.signal.aborted, false)
  starts[1].resolve(sampleSnapshot())
  await h.flush()
  assert.equal(h.elements['source-badge'].textContent, '示例数据 · 手动')

  h.elements['sample-btn'].click()
  assert.equal(starts.length, 3)
  assert.equal(starts[1].options.signal.aborted, false)
  h.dispatchWindow('pagehide')
  assert.equal(starts[2].options.signal.aborted, true)
})

test('scene listens for devicePixelRatio changes and invalidates caches automatically', async () => {
  const h = createSceneHarness({ width: 520, raf: true })
  const snap = makeSnapshot({
    projects: [project(0, 'DPR 项目', { workers: [worker('d1', 'DPR worker', 'working')] })]
  })
  h.scene.setSnapshot(snap)
  h.scene.start()
  await h.raf.frame()
  let stats = h.scene.getRenderStats()
  assert.equal(h.canvas.width, 520)
  const layers = stats.layers
  assert.ok(layers > 0)
  const buildsBefore = stats.builds

  h.media.change(2)
  await h.raf.frame()
  stats = h.scene.getRenderStats()
  assert.equal(h.canvas.width, 1040, 'canvas backing store follows devicePixelRatio')
  assert.equal(stats.builds, buildsBefore + layers, 'all cached layers rebuild on DPR change')
  assert.ok(stats.bytes <= stats.budgetBytes)

  const buildsBeforeBack = stats.builds
  h.media.change(1)
  await h.raf.frame()
  stats = h.scene.getRenderStats()
  assert.equal(h.canvas.width, 520)
  assert.equal(stats.builds, buildsBeforeBack + layers, 'changing DPR back rebuilds layers')

  h.scene.stop()
  assert.equal(h.media.listenerCount(), 0, 'stop removes DPR listener')
})

test('rAF frame callback keeps scheduling after a draw exception', async () => {
  const h = createSceneHarness({ width: 520, raf: true })
  h.scene.setSnapshot(
    makeSnapshot({
      projects: [project(0, '异常帧项目', { workers: [worker('e1', 'worker', 'working')] })]
    })
  )
  h.scene.start()
  await h.raf.frame()
  const original = h.SH.drawScene
  let throwNext = true
  let successfulAfterThrow = 0
  h.SH.drawScene = (...args) => {
    if (throwNext) {
      throwNext = false
      throw new Error('draw boom')
    }
    successfulAfterThrow += 1
    return original(...args)
  }
  h.scene.render()
  await h.raf.frame(10)
  assert.equal(throwNext, false, 'draw exception was thrown')
  assert.equal(h.raf.pending(), 1, 'animation loop reschedules after a frame exception')
  assert.equal(successfulAfterThrow, 0)
  await h.raf.frame(200)
  assert.equal(successfulAfterThrow, 1, 'later frames still draw')
  assert.equal(h.raf.pending(), 1)
  h.SH.drawScene = original
  h.scene.stop()
})

test('sample failure after live success keeps sample identity and never reports live staleness', async () => {
  const h = createPanelHarness({ recordOps: true })
  await h.advance(1000)
  const live = makeSnapshot({
    projects: [project(0, '实时项目', { workers: [worker('r1', '实时 worker', 'working')] })]
  })
  await h.respond(0, live)
  assert.match(h.elements['updated-at'].textContent, /更新于/)

  h.elements['sample-btn'].click()
  assert.equal(h.requests.length, 2)
  h.ctx.ops.length = 0
  await h.fail(1, '示例源读取失败')
  assert.equal(h.api.getState().mode, 'sample')
  assert.equal(h.api.getState().stale, false)
  assert.equal(h.elements['source-badge'].textContent.includes('实时读取失败'), false)
  assert.equal(h.elements['source-badge'].textContent.includes('过期'), false)
  assert.match(h.elements['source-badge'].textContent, /示例数据/)
  assert.equal(h.elements['source-badge'].dataset.tone, 'sample')
  assert.match(summaryText(h), /示例数据/)
  assert.equal(opsHaveText(h.ctx.ops, '实时数据读取失败'), false)
  assert.equal(opsHaveText(h.ctx.ops, '示例数据读取失败'), true)
  assert.equal(h.elements['sample-notice'].classList.contains('hidden'), false)
  assert.match(h.elements['sample-notice'].textContent, /示例数据/)
  assert.equal(h.elements['stale-notice'].classList.contains('hidden'), true)
  assert.equal(h.elements['error-notice'].classList.contains('hidden'), false)
  assert.match(h.elements['error-notice'].textContent, /示例源读取失败/)
  assert.equal(h.elements['error-notice'].textContent.includes('实时读取失败'), false)
  assert.match(h.elements['updated-at'].textContent, /示例数据/)
  assert.equal(h.elements['updated-at'].textContent.includes('上次实时成功'), false)

  h.api.refresh()
  assert.equal(h.requests.length, 3)
  await h.respond(
    2,
    makeSnapshot({
      source: 'error',
      mode: 'sample',
      error: '示例源错误快照',
      notes: ['读取失败：示例源错误快照'],
      generalManager: null,
      projects: []
    })
  )
  assert.match(h.elements['source-badge'].textContent, /示例数据/)
  assert.equal(h.elements['source-badge'].textContent.includes('过期'), false)
  assert.equal(h.elements['sample-notice'].classList.contains('hidden'), false)
  assert.equal(h.elements['stale-notice'].classList.contains('hidden'), true)
  assert.match(h.elements['error-notice'].textContent, /示例源错误快照/)
})

test('bfcache pageshow and visibility restore resume polling without duplicates', async () => {
  const h = createPanelHarness()
  const gap = h.api.constants.AUTO_POLL_GAP_MS
  await h.respond(0, makeSnapshot({ projects: [project(0, '缓存恢复项目')] }))
  assert.equal(h.requests.length, 1)
  h.dispatchWindow('pageshow', { persisted: false })
  assert.equal(h.requests.length, 1, 'non-persisted pageshow must not request')

  await h.advance(1000)
  h.dispatchWindow('pagehide')
  await h.advance(gap + 1000)
  assert.equal(h.requests.length, 1, 'pagehide clears the polling timer')

  h.dispatchWindow('pageshow', { persisted: true })
  assert.equal(h.requests.length, 2, 'bfcache restore requests immediately')
  const restored = h.requests[1]
  assert.ok(restored.options && restored.options.signal && typeof restored.options.signal.aborted === 'boolean')
  h.setVisibility(false)
  assert.equal(h.requests.length, 2, 'visibility restore must not duplicate the pageshow request')
  await h.respond(1, makeSnapshot({ projects: [project(0, '恢复后项目')] }))
  assert.equal(h.scene.getSnapshot().projects[0].name, '恢复后项目')
  await h.advance(gap - 1)
  assert.equal(h.requests.length, 2)
  await h.advance(1)
  assert.equal(h.requests.length, 3, 'polling resumes on the normal 4s cadence after restore')
  await h.respond(2, makeSnapshot({ projects: [project(0, '恢复轮询项目')] }))

  const hidden = createPanelHarness()
  await hidden.respond(0, makeSnapshot({ projects: [project(0, '隐藏恢复项目')] }))
  await hidden.advance(1000)
  hidden.setVisibility(true)
  hidden.dispatchWindow('pagehide')
  hidden.dispatchWindow('pageshow', { persisted: true })
  assert.equal(hidden.requests.length, 1, 'hidden bfcache restore must wait for visibility')
  hidden.setVisibility(false)
  assert.equal(hidden.requests.length, 2, 'visible after hidden bfcache restore requests once')
  hidden.setVisibility(false)
  assert.equal(hidden.requests.length, 2, 'repeated visible event must not duplicate active request')
  await hidden.respond(1, makeSnapshot({ projects: [project(0, '隐藏恢复后项目')] }))
  assert.equal(hidden.scene.getSnapshot().projects[0].name, '隐藏恢复后项目')
  await hidden.advance(gap)
  assert.equal(hidden.requests.length, 3, 'polling resumes after hidden bfcache restore')
})
