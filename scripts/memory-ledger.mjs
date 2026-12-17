#!/usr/bin/env node
import { WORK as WORK_ROOT } from './lib/paths.mjs'
/**
 * memory-ledger.mjs — 记忆正文指纹账本（2026-12-17）
 *
 * 借自《小曦项目报告》4.7 的 memory-ledger：
 *   - 给每份「已入账」的记忆正文记下指纹（SHA256 + 字数 + 行数 + 时间）；
 *   - verify 时报 changed / lost —— 正文被悄悄改了 / 删了，跑体检就能对出来；
 *   - sync 只补新文件，**不洗白已入账的改动**；
 *   - 改动必须 accept <path> --reason "..." 留痕，删除必须 retire <path> --reason "..." 留墓碑。
 *
 * 范围：AGENTS.md + 记忆/*.md
 *   - MEMORY-LOG.md 是 memlog 追加写的日志，不入账；
 *   - 记忆/散篇/ 是历史文本，不属于本账；
 *   - 记忆点-hits.json 是脚本写的状态，不入账。
 * 账本：记忆/记忆账本.jsonl（一行一条事件，只追加不覆盖）。
 *
 * 用法：
 *   node memory-ledger.mjs sync                   # 首次建账 / 把新文件补进账本（不动已入账文件）
 *   node memory-ledger.mjs verify                 # 对账（selfcheck 每轮跑）
 *   node memory-ledger.mjs accept <path>... --reason "为什么改"
 *   node memory-ledger.mjs accept --all --reason "为什么改"
 *   node memory-ledger.mjs retire <path> --reason "为什么删"
 *   node memory-ledger.mjs history [path] [n]     # 看最近 n 条（默认 20）
 *   node memory-ledger.mjs status                 # 当前入账清单
 *   node memory-ledger.mjs selftest               # 自测（临时目录，不碰真账本）
 *
 * 退出码：verify 0 = 全对，或只有「新文件未入账」（属于提示，不阻塞）；
 *         1 = changed / lost / 账本坏行。
 */
import {
  existsSync,
  readFileSync,
  writeFileSync,
  appendFileSync,
  readdirSync,
  statSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  openSync,
  readSync,
  closeSync,
} from 'node:fs'
import { createHash } from 'node:crypto'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'

const SELF = fileURLToPath(import.meta.url)
const ROOT = process.env.MEMORY_LEDGER_ROOT || WORK_ROOT
const MEM_DIR = join(ROOT, '记忆')
const LEDGER = join(MEM_DIR, '记忆账本.jsonl')

/** 不进账本的顶层 md（脚本追加日志） */
const SKIP = new Set(['MEMORY-LOG.md'])

/* ------------------------------------------------------------------ */
/* 目标与指纹                                                          */
/* ------------------------------------------------------------------ */

/** 本账覆盖的文件（相对 ROOT，用正斜杠存） */
function listTargets(root = ROOT) {
  const out = []
  if (existsSync(join(root, 'AGENTS.md'))) out.push('AGENTS.md')
  const dir = join(root, '记忆')
  if (existsSync(dir)) {
    for (const name of readdirSync(dir)) {
      if (!name.endsWith('.md')) continue
      if (SKIP.has(name)) continue
      try {
        if (statSync(join(dir, name)).isFile()) out.push(`记忆/${name}`)
      } catch { /* 读不到就不算 */ }
    }
  }
  return out.sort()
}

function fingerprint(rel, root = ROOT) {
  const buf = readFileSync(join(root, rel.replace(/\//g, '\\')))
  const text = buf.toString('utf8')
  return {
    sha256: createHash('sha256').update(buf).digest('hex'),
    chars: text.length,
    lines: text.split('\n').length,
  }
}

const short = (h) => (h ? h.slice(0, 8) : '--------')

/* ------------------------------------------------------------------ */
/* 账本读写                                                            */
/* ------------------------------------------------------------------ */

function loadLedger() {
  const state = new Map()
  const events = []
  if (!existsSync(LEDGER)) return { state, events, count: 0 }
  const lines = readFileSync(LEDGER, 'utf8').split('\n').filter((l) => l.trim())
  for (let i = 0; i < lines.length; i += 1) {
    let rec
    try {
      rec = JSON.parse(lines[i])
    } catch {
      throw new Error(`账本第 ${i + 1} 行坏了（不是合法 JSON）`)
    }
    if (!rec || typeof rec.path !== 'string' || typeof rec.event !== 'string') {
      throw new Error(`账本第 ${i + 1} 行坏了（缺 path / event）`)
    }
    events.push(rec)
    if (rec.event === 'retire') state.delete(rec.path)
    else state.set(rec.path, rec)
  }
  return { state, events, count: lines.length }
}

function appendRecord(rec) {
  mkdirSync(MEM_DIR, { recursive: true })
  // 2026-12-17：账本末尾没有换行时（手工改过）先补一个换行，不然新 JSON 会粘在坏行后面
  let prefix = ''
  try {
    const st = statSync(LEDGER)
    if (st.size > 0) {
      const fd = openSync(LEDGER, 'r')
      try {
        const b = Buffer.alloc(1)
        readSync(fd, b, 0, 1, st.size - 1)
        if (b[0] !== 0x0a) prefix = '\n'
      } finally { closeSync(fd) }
    }
  } catch {}
  appendFileSync(LEDGER, prefix + JSON.stringify({ t: new Date().toISOString(), ...rec }) + '\n', 'utf8')
}

/** 2026-12-17：用户从 PowerShell 复制路径是反斜杠，统一成正斜杠再查账本 */
const normalizeRel = (s) => String(s ?? '').replace(/\\/g, '/').replace(/^\.\//, '')

/** 指纹读不到（被占用/权限）→ 当问题报出来，不让 verify/accept 直接抛栈 */
function safeFingerprint(rel) {
  try { return { ok: true, fp: fingerprint(rel) } } catch (e) { return { ok: false, error: e?.message || String(e) } }
}

/* ------------------------------------------------------------------ */
/* 命令                                                                */
/* ------------------------------------------------------------------ */

function cmdSync() {
  const { state } = loadLedger()
  const targets = listTargets()
  let added = 0
  let skipped = 0
  let missingTracked = 0
  for (const rel of targets) {
    if (state.has(rel)) { skipped += 1; continue }
    const r = safeFingerprint(rel)
    if (!r.ok) { console.log(`  ⚠️ 读不了指纹：${rel} — ${r.error}`); continue }
    const fp = r.fp
    appendRecord({ event: 'sync', path: rel, ...fp })
    added += 1
  }
  for (const rel of state.keys()) {
    if (!targets.includes(rel)) missingTracked += 1
  }
  console.log(`记忆账本 sync：新入账 ${added} 个，已入账跳过 ${skipped} 个`)
  if (added) console.log(`  新入账：${targets.filter((r) => !state.has(r)).join('、')}`)
  if (missingTracked) console.log(`  ⚠️ 账本里还有 ${missingTracked} 个文件现在不在盘上（用 verify 看，删了用 retire）`)
  console.log('  （sync 不改已入账文件的指纹；改动请用 accept --reason 留痕）')
}

function cmdVerify() {
  let ledger
  try {
    ledger = loadLedger()
  } catch (error) {
    console.log(`❌ 记忆正文账本：${error.message}`)
    return 1
  }
  const { state } = ledger
  const targets = listTargets()
  const changed = []
  const lost = []
  const fresh = []
  const unreadable = []
  for (const [rel, rec] of state) {
    if (!targets.includes(rel)) { lost.push({ rel, rec }); continue }
    const r = safeFingerprint(rel)
    if (!r.ok) { unreadable.push({ rel, error: r.error }); continue }
    const fp = r.fp
    if (fp.sha256 !== rec.sha256) changed.push({ rel, rec, fp })
  }
  for (const rel of targets) {
    if (!state.has(rel)) fresh.push(rel)
  }
  const okCount = state.size - changed.length - lost.length
  if (unreadable.length) {
    console.log(`❌ 记忆正文账本：${unreadable.length} 个文件读不了指纹`)
    for (const u of unreadable) console.log(`    ${u.rel} — ${u.error}`)
  }
  if (!changed.length && !lost.length && !unreadable.length) {
    if (fresh.length) {
      console.log(`⚠️ 需要判断 (${fresh.length})`)
      for (const rel of fresh) console.log(`  ⚠️ 新文件未入账：${rel}（sync 补入账）`)
      console.log('  说明：不改退出码，提醒补账。')
    }
    console.log(`记忆正文账本：入账 ${state.size} 个，未动 ${okCount} 个`)
    return 0
  }
  console.log('❌ 记忆正文账本：对不上账')
  if (changed.length) {
    console.log(`  changed (${changed.length})`)
    for (const c of changed) {
      console.log(`    ${c.rel}  ${short(c.rec.sha256)} → ${short(c.fp.sha256)}  ${c.fp.chars} 字 / ${c.fp.lines} 行`)
    }
  }
  if (lost.length) {
    console.log(`  lost (${lost.length})`)
    for (const l of lost) console.log(`    ${l.rel}`)
  }
  if (fresh.length) {
    console.log(`  new (${fresh.length})：${fresh.join('、')}（sync 补入账）`)
  }
  console.log('  改过正文 → accept <path> --reason "为什么"；文件删了 → retire <path> --reason "为什么"')
  return 1
}

function parseArgs(argv) {
  const positional = []
  let reason = ''
  let all = false
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a === '--reason') reason = argv[++i] || ''
    else if (a === '--all') all = true
    else positional.push(a)
  }
  return { positional, reason, all }
}

function cmdAccept(argv) {
  const { positional, reason, all } = parseArgs(argv)
  if (!reason || !reason.trim()) {
    console.log('❌ accept 必须带 --reason "为什么"（不留理由的接受等于洗白）')
    return 2
  }
  if (!all && positional.length === 0) {
    console.log('❌ 用法：accept <path>... --reason "..."  或 accept --all --reason "..."')
    return 2
  }
  let ledger
  try {
    ledger = loadLedger()
  } catch (error) {
    console.log(`❌ 记忆正文账本：${error.message}`)
    return 1
  }
  const { state } = ledger
  const targets = listTargets()
  const pendingChanged = []
  for (const [rel, rec] of state) {
    if (!targets.includes(rel)) continue
    const r = safeFingerprint(rel)
    if (!r.ok) continue
    if (r.fp.sha256 !== rec.sha256) pendingChanged.push(rel)
  }
  const asked = all ? pendingChanged : positional.map(normalizeRel)
  if (asked.length === 0) {
    console.log('没有需要 accept 的改动（全部和账本一致）')
    return 0
  }
  let accepted = 0
  let failed = 0
  for (const rel of asked) {
    if (!state.has(rel)) {
      console.log(`  ⚠️ 未入账：${rel}（先 sync 补入账，或用 retire）`)
      failed += 1
      continue
    }
    if (!targets.includes(rel)) {
      console.log(`  ⚠️ 不在盘上：${rel}（删了请用 retire --reason）`)
      failed += 1
      continue
    }
    const r = safeFingerprint(rel)
    if (!r.ok) { console.log(`  ⚠️ 读不了指纹：${rel} — ${r.error}`); failed += 1; continue }
    const fp = r.fp
    const old = state.get(rel)
    if (fp.sha256 === old.sha256) {
      console.log(`  · 没变，跳过：${rel}`)
      continue
    }
    appendRecord({ event: 'accept', path: rel, from: old.sha256, ...fp, reason: reason.trim() })
    accepted += 1
    console.log(`  ✓ accept ${rel}  ${short(old.sha256)} → ${short(fp.sha256)}`)
  }
  console.log(`记忆账本 accept：${accepted} 个已留痕${failed ? `，${failed} 个没办成` : ''}`)
  return failed ? 1 : 0
}

function cmdRetire(argv) {
  const { positional, reason } = parseArgs(argv)
  if (!reason || !reason.trim()) {
    console.log('❌ retire 必须带 --reason "为什么"')
    return 2
  }
  const rel = normalizeRel(positional[0])
  if (!rel) {
    console.log('❌ 用法：retire <path> --reason "为什么"')
    return 2
  }
  let ledger
  try {
    ledger = loadLedger()
  } catch (error) {
    console.log(`❌ 记忆正文账本：${error.message}`)
    return 1
  }
  const { state } = ledger
  if (!state.has(rel)) {
    console.log(`  ⚠️ 账本里没有 ${rel}，无需 retire`)
    return 1
  }
  if (targetsHas(rel)) {
    console.log(`  ⚠️ ${rel} 还在盘上，retire 只给已删除的文件用；改了请用 accept`)
    return 1
  }
  appendRecord({ event: 'retire', path: rel, from: state.get(rel).sha256, reason: reason.trim() })
  console.log(`  ✓ retire ${rel}（墓碑已记）`)
  return 0
}

function targetsHas(rel) {
  return listTargets().includes(rel)
}

function cmdHistory(argv) {
  const { positional } = parseArgs(argv)
  const filter = positional[0] && !/^\d+$/.test(positional[0]) ? normalizeRel(positional[0]) : ''
  const n = Number(positional[0] && /^\d+$/.test(positional[0]) ? positional[0] : positional[1]) || 20
  let ledger
  try {
    ledger = loadLedger()
  } catch (error) {
    console.log(`❌ 记忆正文账本：${error.message}`)
    return 1
  }
  const rows = ledger.events.filter((e) => !filter || e.path === filter)
  const show = rows.slice(-n)
  console.log(`记忆账本事件：${rows.length} 条（显示最近 ${show.length} 条）`)
  for (const e of show) {
    console.log(`  ${e.t}  ${e.event.padEnd(8)} ${e.path}  ${short(e.sha256)}${e.reason ? `  — ${e.reason}` : ''}`)
  }
  return 0
}

function cmdStatus() {
  let ledger
  try {
    ledger = loadLedger()
  } catch (error) {
    console.log(`❌ 记忆正文账本：${error.message}`)
    return 1
  }
  const { state } = ledger
  console.log(`记忆账本：入账 ${state.size} 个文件`)
  for (const [rel, rec] of state) {
    console.log(`  ${rel}  ${short(rec.sha256)}  ${rec.chars} 字  ${rec.t}`)
  }
  return 0
}

/* ------------------------------------------------------------------ */
/* 自测（临时目录；不碰真账本）                                         */
/* ------------------------------------------------------------------ */

function runSelf(args, env) {
  const r = spawnSync(process.execPath, [SELF, ...args], {
    env: { ...process.env, ...env },
    encoding: 'utf8',
  })
  return { status: r.status, out: `${r.stdout || ''}${r.stderr || ''}` }
}

function cmdSelftest() {
  const tmp = mkdtempSync(join(tmpdir(), 'mem-ledger-'))
  const env = { MEMORY_LEDGER_ROOT: tmp }
  const results = []
  const check = (name, ok, detail = '') => results.push({ name, ok, detail })
  try {
    mkdirSync(join(tmp, '记忆'), { recursive: true })
    writeFileSync(join(tmp, 'AGENTS.md'), '# test\n- 规则一\n', 'utf8')
    writeFileSync(join(tmp, '记忆', '测试.md'), '- 记忆一条\n', 'utf8')

    let r = runSelf(['sync'], env)
    check('sync 建账', r.status === 0 && existsSync(join(tmp, '记忆', '记忆账本.jsonl')))
    r = runSelf(['verify'], env)
    check('干净时 verify 通过', r.status === 0, r.out.trim())

    writeFileSync(join(tmp, '记忆', '测试.md'), '- 被改过\n', 'utf8')
    r = runSelf(['verify'], env)
    check('改动被抓 changed', r.status !== 0 && /changed/.test(r.out), r.out.trim())
    r = runSelf(['accept', '记忆/测试.md'], env)
    check('accept 必须带 --reason', r.status !== 0, r.out.trim())
    r = runSelf(['accept', '记忆/测试.md', '--reason', '自测'], env)
    check('accept 留痕', r.status === 0 && /accept/.test(readFileSync(join(tmp, '记忆', '记忆账本.jsonl'), 'utf8')))
    r = runSelf(['verify'], env)
    check('accept 后通过', r.status === 0, r.out.trim())
    r = runSelf(['history', '记忆/测试.md'], env)
    check('history 能看到 accept 记录', /accept/.test(r.out) && /自测/.test(r.out), r.out.trim())

    writeFileSync(join(tmp, '记忆', '测试.md'), '- 又改一次\n', 'utf8')
    runSelf(['sync'], env)
    r = runSelf(['verify'], env)
    check('sync 不洗白已入账改动', r.status !== 0 && /changed/.test(r.out), r.out.trim())

    rmSync(join(tmp, '记忆', '测试.md'))
    r = runSelf(['verify'], env)
    check('删除被抓 lost', r.status !== 0 && /lost/.test(r.out), r.out.trim())
    r = runSelf(['retire', '记忆/测试.md', '--reason', '自测删'], env)
    check('retire 留墓碑', r.status === 0, r.out.trim())
    r = runSelf(['verify'], env)
    check('retire 后通过', r.status === 0, r.out.trim())

    writeFileSync(join(tmp, '记忆', '新.md'), '- 新条目\n', 'utf8')
    r = runSelf(['verify'], env)
    check('新文件只提醒不阻塞', r.status === 0 && /需要判断/.test(r.out), r.out.trim())

    const led = join(tmp, '记忆', '记忆账本.jsonl')
    writeFileSync(led, readFileSync(led, 'utf8') + '{bad json}\n', 'utf8')
    r = runSelf(['verify'], env)
    check('账本坏行报错', r.status !== 0 && /坏/.test(r.out), r.out.trim())
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
  const bad = results.filter((x) => !x.ok).length
  console.log('=== 记忆账本自测 ===')
  for (const x of results) console.log(`  ${x.ok ? '✅' : '❌'} ${x.name}${x.ok || !x.detail ? '' : ` — ${x.detail.split('\n')[0]}`}`)
  console.log(bad ? `\n${bad} 条不成立` : `\n${results.length} 项全部成立`)
  return bad ? 1 : 0
}

/* ------------------------------------------------------------------ */
/* 入口                                                                */
/* ------------------------------------------------------------------ */

const cmd = process.argv[2]
let code = 0
if (!cmd || cmd === '--help' || cmd === '-h') {
  console.log('用法：sync | verify | accept <path>... --reason "..." | accept --all --reason "..." | retire <path> --reason "..." | history [path] [n] | status | selftest')
} else if (cmd === 'sync') code = cmdSync()
else if (cmd === 'verify') code = cmdVerify()
else if (cmd === 'accept') code = cmdAccept(process.argv.slice(3))
else if (cmd === 'retire') code = cmdRetire(process.argv.slice(3))
else if (cmd === 'history') code = cmdHistory(process.argv.slice(3))
else if (cmd === 'status') code = cmdStatus()
else if (cmd === 'selftest') code = cmdSelftest()
else {
  console.log(`未知命令：${cmd}\n用法：sync | verify | accept | retire | history | status | selftest`)
  code = 2
}
process.exit(code)
