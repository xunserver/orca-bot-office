(function (global) {
  'use strict'

  const W = 520
  const M = 8
  const GAP = 8
  const GM_H = 110
  const CORR_H = 20
  const ROOM_H = 150
  const MAX_VISIBLE_WORKERS = 10
  const FRAME_INTERVAL_MS = 100
  const RENDER_CACHE_BUDGET_BYTES = 16 * 1024 * 1024

  const FONT =
    '"Ark Pixel", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", "Source Han Sans SC", "WenQuanYi Micro Hei", system-ui, sans-serif'

  const UNKNOWN_STATE = 'unknown'
  const KNOWN_STATES = new Set(['working', 'blocked', 'waiting', 'idle', 'done', 'unknown'])

  const STATE_COLORS = {
    working: '#63e39b',
    blocked: '#ff7a7a',
    waiting: '#ffc857',
    idle: '#9fb4d4',
    done: '#7f8fa8',
    unknown: '#c792ea'
  }

  const STATE_LABELS = {
    working: '工作中',
    blocked: '等待处理',
    waiting: '等待中',
    idle: '空闲',
    done: '已完成',
    unknown: '状态未知'
  }

  function normalizeState(value) {
    return KNOWN_STATES.has(value) ? value : UNKNOWN_STATE
  }

  function stateColor(value) {
    return STATE_COLORS[normalizeState(value)]
  }

  function stateLabel(value) {
    return STATE_LABELS[normalizeState(value)]
  }

  const PROJECT_PALETTES = [
    {
      accent: '#5fd3c0',
      accentDark: '#2f8d85',
      accentSoft: '#a6efe4',
      icon: 'chip',
      wall: '#2c4260',
      wallStripe: '#324b6d',
      wainscot: '#22344e',
      trim: '#5fd3c0'
    },
    {
      accent: '#f2b84b',
      accentDark: '#b17a24',
      accentSoft: '#ffe0a0',
      icon: 'server',
      wall: '#2d405e',
      wallStripe: '#35496a',
      wainscot: '#22334c',
      trim: '#f2b84b'
    },
    {
      accent: '#d386ff',
      accentDark: '#8c4ab8',
      accentSoft: '#ecc6ff',
      icon: 'window',
      wall: '#303f63',
      wallStripe: '#384a72',
      wainscot: '#243352',
      trim: '#d386ff'
    },
    {
      accent: '#ff9a7a',
      accentDark: '#b35c43',
      accentSoft: '#ffcab6',
      icon: 'rocket',
      wall: '#2e4560',
      wallStripe: '#374f6e',
      wainscot: '#23364f',
      trim: '#ff9a7a'
    },
    {
      accent: '#8ed36b',
      accentDark: '#4f8c38',
      accentSoft: '#c9eda9',
      icon: 'bolt',
      wall: '#2d4760',
      wallStripe: '#35526f',
      wainscot: '#22384f',
      trim: '#8ed36b'
    }
  ]

  const GM_PALETTE = {
    wall: '#263a57',
    wallStripe: '#2d4465',
    wainscot: '#1e2e47',
    trim: '#e2b76c',
    floor: '#5c3446',
    floorAlt: '#663b4e',
    floorPattern: '#7a485e'
  }

  const SKIES = [
    ['#3b5ba5', '#5f7cc4', '#93b7e0', '#d7e8f7'],
    ['#d97757', '#f0a35c', '#f6c97b', '#fbe5b8'],
    ['#2e3a72', '#4b4f95', '#8a5f9e', '#e4827a'],
    ['#2b506e', '#3f728f', '#6ba7b8', '#c9e5dd']
  ]

  const SKINS = ['#f6cfae', '#eab68b', '#d29a6c', '#b17a52', '#8f5e3f', '#f9dcc0']
  const HAIRS = ['#2a1c19', '#4b2f22', '#7b5232', '#d8b25a', '#b34747', '#3a4a66', '#d9d9e2', '#1f2937']
  const SHIRTS = ['#4fa3d9', '#53c2a5', '#e6a23c', '#c77dff', '#e06c75', '#79c76a', '#d98cb3', '#8f9bb3', '#f2b84b', '#5b9bd5']
  const PANTS = ['#2c3347', '#3b3350', '#2d3f4a', '#433a34', '#1f2a3c']
  const BOOK_COLORS = ['#e06c75', '#e6a23c', '#5fd3c0', '#7aa2f7', '#c77dff', '#8ed36b', '#f2c14e', '#d98cb3', '#9fb4d4']

  function hash(value) {
    const text = String(value ?? '')
    let h = 2166136261
    for (let i = 0; i < text.length; i += 1) {
      h ^= text.charCodeAt(i)
      h = Math.imul(h, 16777619)
    }
    return h >>> 0
  }

  function workerPalette(seed, accent) {
    const h = hash(seed)
    return {
      skin: SKINS[h % SKINS.length],
      hair: HAIRS[(h >>> 3) % HAIRS.length],
      hairStyle: (h >>> 6) % 4,
      shirt: (h >>> 9) % 3 === 0 ? accent : SHIRTS[(h >>> 9) % SHIRTS.length],
      pants: PANTS[(h >>> 13) % PANTS.length],
      seed: h
    }
  }

  function managerPalette(name, pal) {
    const h = hash(name)
    return {
      skin: SKINS[(h + 2) % SKINS.length],
      hair: (h >>> 4) % 5 === 0 ? '#d5d7e2' : HAIRS[(h >>> 3) % HAIRS.length],
      hairStyle: (h >>> 6) % 3,
      suit: pal.accent,
      suitDark: pal.accentDark,
      suitHi: pal.accentSoft,
      tie: '#f7f1df',
      pants: '#252b3b',
      glasses: false,
      seed: h
    }
  }

  function gmPalette() {
    return {
      skin: '#f0c39c',
      hair: '#d9dbe6',
      hairStyle: 0,
      suit: '#31456e',
      suitDark: '#22304f',
      suitHi: '#4c69a6',
      tie: '#f3c65a',
      pants: '#1f2638',
      glasses: true,
      seed: 7
    }
  }

  function clipText(value, max) {
    const text = String(value ?? '')
    return text.length > max ? `${text.slice(0, Math.max(0, max - 1))}…` : text
  }

  global.BotOffice = {
    W,
    M,
    GAP,
    GM_H,
    CORR_H,
    ROOM_H,
    MAX_VISIBLE_WORKERS,
    FRAME_INTERVAL_MS,
    RENDER_CACHE_BUDGET_BYTES,
    FONT,
    UNKNOWN_STATE,
    STATE_COLORS,
    STATE_LABELS,
    normalizeState,
    stateColor,
    stateLabel,
    PROJECT_PALETTES,
    GM_PALETTE,
    SKIES,
    SKINS,
    HAIRS,
    SHIRTS,
    PANTS,
    BOOK_COLORS,
    hash,
    workerPalette,
    managerPalette,
    gmPalette,
    clipText
  }
})(window)
