#!/usr/bin/env node
import { SESSION_LIVE_ROOT, ARCHIVE as ARCHIVE_ROOT } from './lib/paths.mjs'
/**
 * spin-audit.mjs — 空转体检（2026-12-07）
 *
 * 由头：`session-5b2b8cb9` 的 turn 93 空转了 2 小时 —— 259 步、118 分钟、
 * 803 次「执行。」、46 次 Start-Sleep、版本号从 0.5.13 发到 0.5.26。
 * 主人要一个能提前发现的东西。**不复活 spin-watch**（0.3.0 的
 * `agent.followup()` 缺 id/role，把一场会话写坏过），只做离线扫描：
 * 读落盘日志，不碰任何会话、不注入任何消息。
 *
 * 检测算法复用已归档 spin-watch 0.3.1 修好的「行级重复」判定（见
 * `备份/spin-watch-bak-20261125/index.js` 的 `detectRepetition`）：
 * 逐行 trim 后同一行出现 ≥8 次才算可疑。**不用 n-gram** —— 0.3.0 就是被
 * 「测试」×20 这种正常词频误报、写坏会话的。这次 turn 93 的「执行。」
 * 正是独立成行的形态（`\n\n执行。\n\n`），行级计数能抓。
 *
 * 判定口径（任一命中即「疑似」）：
 *   - 行级重复：某一行出现 ≥20 次，且该轮思考 ≥300 字
 *   - 「执行。」密度：>10 次/千字
 *   - 长等待：`Start-Sleep` ≥10 次
 *
 * 为什么行级阈值是 20 而不是 spin-watch 0.3.1 的 8：实测 8 会把正常开发轮
 * 里的「执行。」×10、「做。」×14 全报出来（26 条里一多半是噪声）；
 * turn 93 是 795 次、turn 94 是 129 次，20 这条线刚好分得开。宁缺勿滥。
 * 另附信息字段（不参与判定）：步数、耗时、思考字数、Sleep 总秒数、
 * 该轮出现过的唯一版本号个数（靠发补丁版本填时间的信号）。
 *
 * 用法：
 *   node 项目/已成型/dsh-restore/scripts/spin-audit.mjs          # 最近 1 天，只报新发现
 *   node .../spin-audit.mjs --days 3                             # 最近 3 天
 *   node .../spin-audit.mjs --all                                # 全量（含归档库），不节流
 *   node .../spin-audit.mjs --json                               # 输出 JSON
 *   node .../spin-audit.mjs --reset                              # 清「已报过」记录
 *
 * 退出码恒 0（只报不拦）。selfcheck 靠输出里的 `⏰` 行提醒，平时安静。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const STATE_FILE = path.resolve(HERE, '..', '.spin-audit.json')
const LIVE_ROOT = SESSION_LIVE_ROOT
// 归档库默认指本地；发布版用户设 SODA_ARCHIVE，不设就只扫 live。
// ARCHIVE_ROOT 来自 lib/paths.mjs

const args = process.argv.slice(2)
const ALL = args.includes('--all')
const JSON_OUT = args.includes('--json')
const RESET = args.includes('--reset')
const daysArg = args.indexOf('--days')
const DAYS = daysArg >= 0 && args[daysArg + 1] ? Math.max(1, Number(args[daysArg + 1]) || 1) : 1
const MIN_REPEAT = 20

/* ------------------------------------------------------------------ */
/* 会话读取                                                            */
/* ------------------------------------------------------------------ */

/** zstd 是多帧拼接：一次解一帧，按 bytesWritten 切片循环（session-times.mjs 同款）。 */
function readSession(file) {
  const buf = fs.readFileSync(file)
  let rest = buf
  const chunks = []
  while (rest.length > 0) {
    let r
    try { r = zlib.zstdDecompressSync(rest, { info: true }) } catch { break }
    const used = r.engine.bytesWritten
    if (!used || used <= 0) break
    chunks.push(r.buffer)
    rest = rest.subarray(used)
  }
  const events = []
  for (const l of Buffer.concat(chunks).toString('utf8').split('\n')) {
    if (!l.trim()) continue
    try { events.push(JSON.parse(l)) } catch { /* 坏帧跳过，不中断整场 */ }
  }
  return events
}

/** 枚举一个会话目录：返回 { id, dir, file } 或 null。 */
function sessionOf(dir, id) {
  const file = path.join(dir, 'session.v4.jsonl.zstd')
  if (!fs.existsSync(file)) return null
  return { id, dir, file }
}

/** 收集所有会话（live + 归档库），按最后活动时间倒序。 */
function collectSessions() {
  const out = []
  const scanRoot = (root) => {
    if (!fs.existsSync(root)) return
    for (const ws of fs.readdirSync(root)) {
      const wsDir = path.join(root, ws)
      let entries
      try { entries = fs.readdirSync(wsDir, { withFileTypes: true }) } catch { continue }
      for (const e of entries) {
        if (!e.isDirectory() || !e.name.startsWith('session-')) continue
        const s = sessionOf(path.join(wsDir, e.name), e.name)
        if (s) out.push(s)
      }
    }
  }
  scanRoot(LIVE_ROOT)
  if (ALL) scanRoot(ARCHIVE_ROOT)
  return out
}

/* ------------------------------------------------------------------ */
/* 检测                                                                */
/* ------------------------------------------------------------------ */

/**
 * 行级重复：逐行 trim，只统计「短句行」（2–12 字）出现 ≥minRepeat 次。
 *
 * 为什么不统计长行：正常叙述里的长句几乎不会整行重复；而空转的重复全是
 * 「执行。」「好。」「继续。」「时间 08:12。」这种短句。
 *
 * 2026-12-07 第一版实测误报：```` ``` ```` 在写代码的思考里出现 33 次被判空转 ——
 * 和 0.3.0 被「测试」×20 误报是同一类问题。所以加三道过滤：
 *   ① 代码围栏 / 表格行直接跳过；
 *   ② 纯符号行（`---`、`***`、`>` 引用）跳过；
 *   ③ 行内必须至少有一个文字或数字（```` ```js ```` 这种靠围栏规则挡）。
 */
function detectRepetition(text, minRepeat = MIN_REPEAT) {
  const counts = new Map()
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (!spinnableLine(line)) continue
    counts.set(line, (counts.get(line) || 0) + 1)
  }
  const out = []
  for (const [phrase, count] of counts) {
    if (count >= minRepeat) out.push({ phrase, count })
  }
  out.sort((a, b) => b.count - a.count)
  return out.slice(0, 5)
}

function spinnableLine(line) {
  if (line.length < 2 || line.length > 12) return false
  if (line.startsWith('```')) return false
  if (line.startsWith('|') || line.startsWith('`')) return false
  if (/^[-=*_~#>]+$/.test(line)) return false
  return /[\p{L}\p{N}]/u.test(line)
}

/** 按轮聚合指标。 */
function analyze(events) {
  const turns = new Map()
  const get = (n) => {
    if (!turns.has(n)) {
      turns.set(n, {
        turn: n, steps: 0, chars: 0, text: '', exec: 0,
        sleeps: 0, sleepSec: 0, versions: new Set(), t0: 0, t1: 0,
      })
    }
    return turns.get(n)
  }

  let cur = null
  for (const e of events) {
    if (e.type === 'turn/start' && Number.isFinite(e.data?.turn)) {
      cur = get(e.data.turn)
      if (e.time) cur.t0 = e.time
      continue
    }
    if (e.type === 'turn/end' && cur && e.time && !cur.t1) { cur.t1 = e.time; continue }
    if (e.type === 'step/start' && cur) { cur.steps += 1; continue }
    if (e.type !== 'assistant/message') continue
    const t = get(Number.isFinite(e.data?.turn) ? e.data.turn : cur?.turn)
    for (const p of e.data?.message?.content || []) {
      if (p.type === 'reasoning' && typeof p.text === 'string') {
        t.chars += [...p.text].length
        t.text += '\n' + p.text
        t.exec += (p.text.match(/执行。/g) || []).length
      } else if (p.type === 'tool-call') {
        const a = String(p.arguments || '')
        const m = a.match(/Start-Sleep\s+-Seconds\s+(\d+)/i)
        if (m) { t.sleeps += 1; t.sleepSec += Number(m[1]) }
        for (const v of a.match(/\b\d+\.\d+\.\d+\b/g) || []) t.versions.add(v)
      }
    }
  }

  const out = []
  for (const t of turns.values()) {
    if (t.steps === 0) continue
    const repeats = detectRepetition(t.text)
    out.push({
      turn: t.turn,
      steps: t.steps,
      chars: t.chars,
      exec: t.exec,
      execDensity: t.chars ? (t.exec / t.chars) * 1000 : 0,
      sleeps: t.sleeps,
      sleepSec: t.sleepSec,
      versionCount: t.versions.size,
      minutes: t.t0 && t.t1 ? (t.t1 - t.t0) / 60000 : 0,
      repeats,
    })
  }
  out.sort((a, b) => a.turn - b.turn)
  return out
}

/** 判定：返回命中原因，没命中返回 null。 */
function verdict(t) {
  const worst = t.repeats[0]
  if (worst && worst.count >= MIN_REPEAT && t.chars >= 300) return `重复行「${worst.phrase}」×${worst.count}`
  if (t.execDensity > 10) return `「执行。」密度 ${t.execDensity.toFixed(1)}/千字`
  if (t.sleeps >= 10) return `Start-Sleep ${t.sleeps} 次`
  return null
}

/* ------------------------------------------------------------------ */
/* 主流程                                                              */
/* ------------------------------------------------------------------ */

function loadState() {
  try {
    const j = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'))
    return { reported: j && typeof j.reported === 'object' ? j.reported : {} }
  } catch {
    return { reported: {} }
  }
}

function saveState(state) {
  try { fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), 'utf8') } catch { /* 只读环境就算了 */ }
}

const state = RESET ? { reported: {} } : loadState()
if (RESET) {
  saveState(state)
  console.log('已清空空转体检的「已报过」记录（下次运行会重新报）')
  process.exit(0)
}

const cutoff = ALL ? 0 : Date.now() - DAYS * 24 * 3600 * 1000
const findings = []
let scanned = 0
let skippedOld = 0

for (const s of collectSessions()) {
  // 先用 mtime 预筛，省掉历史会话的解压开销（mtime 被重写只会变新、不会变旧，预筛安全）。
  let mtime
  try { mtime = fs.statSync(s.file).mtimeMs } catch { continue }
  if (!ALL && mtime < cutoff) { skippedOld += 1; continue }

  let events
  try { events = readSession(s.file) } catch { continue }
  if (!events.length) continue
  const meta = events.find((e) => e.type === 'session')
  if (meta && (meta.delegationDepth > 0 || meta.parentSession)) continue   // 子代理会话不算
  const lastTime = Math.max(
    ...events.map((e) => (typeof e.time === 'number' ? e.time : 0)),
    mtime,
  )
  scanned += 1

  for (const t of analyze(events)) {
    const why = verdict(t)
    if (!why) continue
    findings.push({ id: s.id, turn: t.turn, ...t, why, key: `${s.id}:${t.turn}`, at: lastTime })
  }
}

findings.sort((a, b) => b.at - a.at)
const fresh = ALL ? findings : findings.filter((f) => !state.reported[f.key])
for (const f of findings) state.reported[f.key] = state.reported[f.key] || Date.now()
if (!ALL && !JSON_OUT) saveState(state)

if (JSON_OUT) {
  console.log(JSON.stringify({ scanned, days: ALL ? 'all' : DAYS, findings, fresh: fresh.length }, null, 2))
} else if (fresh.length) {
  const shortId = (id) => id.replace(/^session-/, '').slice(0, 8)
  // 全量模式（--all）命中可能上百条（历史会话里短句重复不少），明细只列「重度」：
  // 重复 ≥100 次 / 密度 >10 / 长等待。轻度的给条数，--json 自己看。
  const isHeavy = (f) => (f.repeats[0]?.count ?? 0) >= 100 || f.execDensity > 10 || f.sleeps >= 10
  const shown = (ALL ? fresh.filter(isHeavy) : fresh).slice(0, 10)
  const head = shown.slice(0, 5)
    .map((f) => `${shortId(f.id)}/${f.turn}（${f.steps} 步/${f.minutes.toFixed(0)} 分/${f.why}）`)
    .join('；')
  const more = fresh.length > shown.length ? ` …等 ${fresh.length} 轮` : ''
  console.log(`⏰ [空转体检] ${fresh.length} 轮疑似空转：${head}${more}`)
  for (const f of shown) {
    console.log(`   ${f.id} · turn ${f.turn} · ${f.steps} 步 / ${f.minutes.toFixed(1)} 分钟 / 思考 ${f.chars.toLocaleString()} 字`)
    console.log(`     命中：${f.why}｜执行。${f.exec} 次｜Sleep ${f.sleeps} 次（${(f.sleepSec / 60).toFixed(0)} 分钟）｜版本 ${f.versionCount} 个`)
    console.log(`     重复行 top：${f.repeats.slice(0, 3).map((r) => `「${r.phrase}」×${r.count}`).join(' ')}`)
  }
  console.log(`   扫描 ${scanned} 场（最近 ${ALL ? '全部' : DAYS + ' 天'}），跳过 ${skippedOld} 场旧会话；已报记录见 ${path.basename(STATE_FILE)}`)
} else if (findings.length) {
  console.log(`✅ 空转体检：扫描 ${scanned} 场（最近 ${ALL ? '全部' : DAYS + ' 天'}），${findings.length} 轮此前已报过，无新增`)
} else {
  console.log(`✅ 空转体检：扫描 ${scanned} 场（最近 ${ALL ? '全部' : DAYS + ' 天'}），无疑似空转`)
}
process.exit(0)
