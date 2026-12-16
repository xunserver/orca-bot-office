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

  function createOfficeScene(canvas, options) {
    const opts = options || {}
    const ctx = canvas.getContext('2d')
    const layerCache = typeof SH.createLayerCache === 'function' ? SH.createLayerCache(opts) : null
    const hasRaf =
      typeof global.requestAnimationFrame === 'function' &&
      typeof global.cancelAnimationFrame === 'function'
    let snapshot = null
    let layout = null
    let theme = 'dark'
    let timer = null
    let observer = null
    let rafId = null
    let running = false
    let hidden = false
    let pendingImmediate = false
    let lastDrawStamp = -Infinity
    let draws = 0
    let fontEpoch = 0
    let visibilityAttached = false
    let unloadAttached = false
    let dprMedia = null
    let dprMediaHandler = null
    let lastDpr = null
    let frameErrors = 0

    function getDoc() {
      return global.document || null
    }

    function isDocumentHidden() {
      const doc = getDoc()
      return Boolean(doc && (doc.visibilityState === 'hidden' || doc.hidden === true))
    }

    function currentDprValue() {
      const value = Number(global.devicePixelRatio)
      return Number.isFinite(value) && value > 0 ? value : 1
    }

    function resize() {
      const parent = canvas.parentElement
      const rect = canvas.getBoundingClientRect()
      const cssW = Math.max(320, Math.round(rect.width || (parent ? parent.clientWidth : 0) || 960))
      const logicalH = layout ? layout.H : 302
      lastDpr = currentDprValue()
      const dpr = Math.min(lastDpr, 2)
      const targetW = Math.round(cssW * dpr)
      const targetH = Math.round((targetW * logicalH) / SH.W)
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW
        canvas.height = targetH
      }
      canvas.style.aspectRatio = `${SH.W} / ${logicalH}`
    }

    function drawNow() {
      if (!snapshot || !layout) return
      const t = performance.now() / 1000
      draws += 1
      SH.drawScene(ctx, canvas, layout, snapshot, theme, t, {
        cache: layerCache,
        fontEpoch
      })
    }

    function requestDraw(force) {
      if (!running) {
        drawNow()
        return
      }
      if (hidden) {
        if (force) pendingImmediate = true
        return
      }
      if (!hasRaf) {
        drawNow()
        return
      }
      if (force) pendingImmediate = true
      if (rafId === null) rafId = global.requestAnimationFrame(onFrame)
    }

    function onFrame(ts) {
      rafId = null
      if (!running || hidden) return
      try {
        const now = typeof ts === 'number' ? ts : performance.now()
        const elapsed = now - lastDrawStamp
        if (pendingImmediate || lastDrawStamp === -Infinity || elapsed >= SH.FRAME_INTERVAL_MS - 1) {
          pendingImmediate = false
          lastDrawStamp = now
          drawNow()
        }
      } catch (_error) {
        frameErrors += 1
      } finally {
        if (running && !hidden && rafId === null) {
          rafId = global.requestAnimationFrame(onFrame)
        }
      }
    }

    function onFallbackTick() {
      if (!running || hidden) return
      try {
        drawNow()
      } catch (_error) {
        frameErrors += 1
      }
    }

    function startFallbackLoop(immediate) {
      if (timer !== null) global.clearInterval(timer)
      timer = global.setInterval(onFallbackTick, SH.FRAME_INTERVAL_MS)
      if (immediate) drawNow()
    }

    function stopLoops() {
      if (timer !== null) {
        global.clearInterval(timer)
        timer = null
      }
      if (rafId !== null) {
        global.cancelAnimationFrame(rafId)
        rafId = null
      }
    }

    function onVisibilityChange() {
      const nextHidden = isDocumentHidden()
      if (nextHidden === hidden) return
      hidden = nextHidden
      if (hidden) {
        pendingImmediate = false
        stopLoops()
        return
      }
      if (!running) return
      if (hasRaf) {
        pendingImmediate = true
        lastDrawStamp = -Infinity
        if (rafId === null) rafId = global.requestAnimationFrame(onFrame)
      } else {
        stopLoops()
        startFallbackLoop(true)
      }
    }

    function onUnload() {
      releaseCaches()
    }

    function detachDprWatch() {
      if (!dprMedia) return
      try {
        if (dprMediaHandler) {
          if (typeof dprMedia.removeEventListener === 'function') {
            dprMedia.removeEventListener('change', dprMediaHandler)
          } else if (typeof dprMedia.removeListener === 'function') {
            dprMedia.removeListener(dprMediaHandler)
          }
        }
      } catch (_error) {
        // Ignore listener cleanup failures.
      }
      dprMedia = null
      dprMediaHandler = null
    }

    function attachDprWatch() {
      detachDprWatch()
      if (typeof global.matchMedia !== 'function') return
      try {
        const media = global.matchMedia(`(resolution: ${currentDprValue()}dppx)`)
        if (!media) return
        const handler = () => {
          checkDprChange()
          attachDprWatch()
        }
        if (typeof media.addEventListener === 'function') {
          media.addEventListener('change', handler)
        } else if (typeof media.addListener === 'function') {
          media.addListener(handler)
        } else {
          return
        }
        dprMedia = media
        dprMediaHandler = handler
      } catch (_error) {
        dprMedia = null
        dprMediaHandler = null
      }
    }

    function checkDprChange() {
      const next = currentDprValue()
      if (next === lastDpr) return
      lastDpr = next
      if (!running) return
      resize()
      requestDraw(true)
    }

    function onWindowResize() {
      checkDprChange()
    }

    function attachListeners() {
      const doc = getDoc()
      if (!visibilityAttached && doc && typeof doc.addEventListener === 'function') {
        doc.addEventListener('visibilitychange', onVisibilityChange)
        visibilityAttached = true
      }
      if (!unloadAttached && typeof global.addEventListener === 'function') {
        global.addEventListener('pagehide', onUnload)
        global.addEventListener('beforeunload', onUnload)
        global.addEventListener('resize', onWindowResize)
        unloadAttached = true
      }
    }

    function detachListeners() {
      const doc = getDoc()
      if (visibilityAttached && doc && typeof doc.removeEventListener === 'function') {
        doc.removeEventListener('visibilitychange', onVisibilityChange)
      }
      if (unloadAttached && typeof global.removeEventListener === 'function') {
        global.removeEventListener('pagehide', onUnload)
        global.removeEventListener('beforeunload', onUnload)
        global.removeEventListener('resize', onWindowResize)
      }
      visibilityAttached = false
      unloadAttached = false
    }

    function releaseCaches() {
      if (layerCache) layerCache.releaseAll()
    }

    function setSnapshot(next) {
      snapshot = normalizeSnapshot(next)
      layout = SH.computeLayout(snapshot)
      resize()
      requestDraw(true)
    }

    function setTheme(next) {
      theme = next === 'light' ? 'light' : 'dark'
      requestDraw(true)
    }

    function render() {
      requestDraw(true)
    }

    function start() {
      if (running) return
      running = true
      hidden = isDocumentHidden()
      lastDpr = currentDprValue()
      attachListeners()
      attachDprWatch()
      if (typeof ResizeObserver === 'function' && canvas.parentElement) {
        observer = new ResizeObserver(() => {
          resize()
          requestDraw(true)
        })
        observer.observe(canvas.parentElement)
      }
      if (hidden) return
      if (hasRaf) {
        pendingImmediate = true
        if (rafId === null) rafId = global.requestAnimationFrame(onFrame)
      } else {
        startFallbackLoop(true)
      }
    }

    function stop() {
      running = false
      hidden = false
      pendingImmediate = false
      stopLoops()
      if (observer) observer.disconnect()
      observer = null
      detachDprWatch()
      detachListeners()
      releaseCaches()
    }

    function invalidateFonts() {
      fontEpoch += 1
      if (SH.parts && typeof SH.parts.clearMeasureCache === 'function') {
        SH.parts.clearMeasureCache()
      }
      releaseCaches()
      requestDraw(true)
    }

    function getRenderStats() {
      const cacheStats = layerCache
        ? layerCache.getStats()
        : {
            enabled: false,
            budgetBytes: 0,
            bytes: 0,
            layers: 0,
            hits: 0,
            misses: 0,
            builds: 0,
            blits: 0,
            fallbacks: 0,
            overBudget: 0,
            evictions: 0,
            invalidations: 0
          }
      return {
        ...cacheStats,
        draws,
        hidden,
        running,
        raf: hasRaf,
        fontEpoch,
        frameErrors,
        measure: SH.parts && typeof SH.parts.getMeasureCacheStats === 'function'
          ? SH.parts.getMeasureCacheStats()
          : null
      }
    }

    return {
      setSnapshot,
      setTheme,
      resize,
      start,
      stop,
      render,
      invalidateFonts,
      releaseCaches,
      getRenderStats,
      getLayout: () => layout,
      getSnapshot: () => snapshot
    }
  }

  global.BotOfficeScene = { create: createOfficeScene }
})(window)
