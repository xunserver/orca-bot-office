import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildSampleSnapshot, buildSnapshot, classifyBots, clip } from './office-data.mjs'

export function resolveOrcaCli(env = process.env) {
  const home = env.HOME || os.homedir()
  const candidates = []
  if (env.ORCA_CLI_COMMAND) candidates.push(env.ORCA_CLI_COMMAND)
  if (env.ORCA_CLI_BIN_DIR) candidates.push(path.join(env.ORCA_CLI_BIN_DIR, 'orca'))
  candidates.push(path.join(home, '.config/orca/cli/bin/orca'), path.join(home, '.local/bin/orca'))
  for (const candidate of candidates) {
    try {
      fs.accessSync(candidate, fs.constants.X_OK)
      return candidate
    } catch {
      // try the next candidate
    }
  }
  return 'orca'
}

export function parseCliJson(text) {
  const raw = String(text ?? '').trim()
  if (!raw) throw new Error('orca CLI 输出为空')
  try {
    return JSON.parse(raw)
  } catch {
    const start = raw.indexOf('{')
    const end = raw.lastIndexOf('}')
    if (start >= 0 && end > start) {
      return JSON.parse(raw.slice(start, end + 1))
    }
    throw new Error(`orca CLI 返回非 JSON：${clip(raw, 80)}`)
  }
}

export function runOrcaJson(args, { cli = resolveOrcaCli(), timeoutMs = 8000 } = {}) {
  return new Promise((resolve, reject) => {
    execFile(
      cli,
      args,
      { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8', windowsHide: true },
      (error, stdout, stderr) => {
        if (error) {
          const detail = clip(String(stderr || '').trim() || error.message, 180)
          reject(new Error(detail))
          return
        }
        let parsed
        try {
          parsed = parseCliJson(stdout)
        } catch (parseError) {
          reject(parseError)
          return
        }
        if (parsed && parsed.ok === false) {
          reject(new Error(parsed.error?.message || 'orca CLI 调用失败'))
          return
        }
        resolve(parsed && typeof parsed === 'object' && 'result' in parsed ? parsed.result : parsed)
      }
    )
  })
}

export async function collectSnapshot(options = {}) {
  const now = typeof options.now === 'function' ? options.now : () => Date.now()
  const mode = options.mode === 'sample' ? 'sample' : 'auto'
  if (mode === 'sample') {
    const sample = buildSampleSnapshot(now())
    sample.notes = ['示例数据：已手动切换到示例模式']
    return sample
  }

  const cli = options.cli || resolveOrcaCli()
  const run = typeof options.run === 'function' ? options.run : (args, opts) => runOrcaJson(args, { cli, ...opts })
  const notes = []
  let partial = false

  const settle = async (args, label, timeoutMs = 7000) => {
    try {
      return await run(args, { timeoutMs })
    } catch (error) {
      partial = true
      notes.push(`${label} 获取失败：${clip(error?.message || error, 70)}`)
      return null
    }
  }

  const [botsRes, agentsRes, dispatchesRes] = await Promise.all([
    settle(['bot', 'list', '--json'], 'bot list'),
    settle(['agent', 'list', '--json'], 'agent list'),
    settle(['orchestration', 'worker-list', '--json'], 'worker-list')
  ])

  const bots = Array.isArray(botsRes?.bots) ? botsRes.bots : []
  if (bots.length === 0) {
    const sample = buildSampleSnapshot(now())
    sample.notes = [...notes, '实时数据不可用，已回退示例数据']
    return sample
  }

  const agents = Array.isArray(agentsRes?.agents) ? agentsRes.agents : []
  const dispatches = Array.isArray(dispatchesRes?.workers) ? dispatchesRes.workers : []

  const { gm, managers, others } = classifyBots(bots)
  const chatTargets = []
  const pushTarget = (name) => {
    const text = String(name || '').trim()
    if (text && !chatTargets.includes(text) && chatTargets.length < 10) chatTargets.push(text)
  }
  if (gm?.name) pushTarget(gm.name)
  for (const manager of managers) pushTarget(manager.managerName)
  for (const other of others) pushTarget(other.name)

  const chatsByBot = {}
  let chatFailures = 0
  await Promise.all(
    chatTargets.map(async (name) => {
      try {
        const result = await run(['bot', 'chats', '--bot', name, '--all', '--json'], { timeoutMs: 5000 })
        if (result && typeof result === 'object') chatsByBot[name] = result
      } catch {
        chatFailures += 1
      }
    })
  )
  if (chatFailures > 0) {
    partial = true
    notes.push(`${chatFailures} 个 bot 的活跃度获取失败`)
  }

  const snapshot = buildSnapshot({
    now: now(),
    bots,
    agents,
    dispatches,
    chatsByBot,
    source: partial ? 'partial' : 'live',
    mode: 'live',
    notes
  })

  if (!snapshot.projects || snapshot.projects.length === 0) {
    const sample = buildSampleSnapshot(now())
    sample.notes = [...notes, '未发现项目经理 bot，已回退示例数据']
    return sample
  }
  return snapshot
}
