(function (global) {
  'use strict'

  const SH = global.BotOffice

  function normalizeSnapshot(next) {
    if (!next || typeof next !== 'object') {
      return {
        schemaVersion: 2,
        source: null,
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
    return {
      ...next,
      projects: Array.isArray(next.projects) ? next.projects : [],
      helpers: Array.isArray(next.helpers) ? next.helpers : [],
      extras: Array.isArray(next.extras) ? next.extras : [],
      unattributed: Array.isArray(next.unattributed) ? next.unattributed : [],
      notes: Array.isArray(next.notes) ? next.notes : []
    }
  }

  function createOfficeScene(canvas) {
    const ctx = canvas.getContext('2d')
    let snapshot = null
    let layout = null
    let theme = 'dark'
    let timer = null
    let observer = null

    function resize() {
      const parent = canvas.parentElement
      const rect = canvas.getBoundingClientRect()
      const cssW = Math.max(320, Math.round(rect.width || (parent ? parent.clientWidth : 0) || 960))
      const logicalH = layout ? layout.H : 302
      const dpr = Math.min(global.devicePixelRatio || 1, 2)
      const targetW = Math.round(cssW * dpr)
      const targetH = Math.round((targetW * logicalH) / SH.W)
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW
        canvas.height = targetH
      }
      canvas.style.aspectRatio = `${SH.W} / ${logicalH}`
    }

    function render() {
      if (!snapshot || !layout) return
      const t = performance.now() / 1000
      SH.drawScene(ctx, canvas, layout, snapshot, theme, t)
    }

    function setSnapshot(next) {
      snapshot = normalizeSnapshot(next)
      layout = SH.computeLayout(snapshot)
      resize()
      render()
    }

    function setTheme(next) {
      theme = next === 'light' ? 'light' : 'dark'
      render()
    }

    function start() {
      if (timer) return
      timer = global.setInterval(render, 100)
      if (typeof ResizeObserver === 'function' && canvas.parentElement) {
        observer = new ResizeObserver(() => {
          resize()
          render()
        })
        observer.observe(canvas.parentElement)
      }
      render()
    }

    function stop() {
      if (timer) global.clearInterval(timer)
      timer = null
      if (observer) observer.disconnect()
      observer = null
    }

    return {
      setSnapshot,
      setTheme,
      resize,
      start,
      stop,
      render,
      getLayout: () => layout,
      getSnapshot: () => snapshot
    }
  }

  global.BotOfficeScene = { create: createOfficeScene }
})(window)
