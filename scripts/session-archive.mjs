#!/usr/bin/env node
/**
 * 会话归档库 —— 把不常用的会话搬出 `sessions`，保持工作区清爽。
 *
 * 为什么要有这个：DSH 的会话列表读的是 `~/.dsh/sessions/--<工作区>--/`。
 * 会话多了列表就长，但他明确说过「归档的会话为了工作区目录清爽肯定还要归档」。
 * 所以归档 ≠ 删除：移到另一个目录，随时能搬回来。
 *
 * 三个动作：
 *   archive   sessions → 归档库（movs，同盘、秒级）
 *   restore   归档库 → sessions
 *   add       任意外部目录 → 归档库（复制，不删源）
 *
 * `add` 故意只复制不删：源可能是回收站，删了不可逆，清不清由人决定。
 *
 * 用法：
 *   node session-archive.mjs list
 *   node session-archive.mjs archive <会话id前缀...>
 *   node session-archive.mjs archive --all-but <保留的前缀...>
 *   node session-archive.mjs restore <前缀...>
 *   node session-archive.mjs add <源目录> [--workspace --Z-work--]
 */
import { cpSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
// 2026-11-25 主人要求：归档前必须有「总结命名」标记，没有就先补一个
import { readSummary, autoSummarize } from './session-summary.mjs'
// 2026-12-13 主人要求：常用会话进白名单，永远不搬
import { KEEP_FILE, readKeep, writeKeep, isKept } from './archive-keep.mjs'
import { fileURLToPath } from 'node:url'

const LIB = 'Z:/dsh-home/session-archive'
const SESSIONS = join(process.env.USERPROFILE ?? '', '.dsh', 'sessions')
const PROJCACHE = join(process.env.USERPROFILE ?? '', '.dsh', 'storages', 'session_projcache', 'sessions')
const WS = '--Z-work--'
// 恢复命令里写自己的真实路径：脚本搬家后清单里的话依然能用。
const SELF = fileURLToPath(import.meta.url)

const argv = process.argv.slice(2)
const cmd = argv[0]
const ids = argv.slice(1).filter((a) => !a.startsWith('--'))
const allBut = argv.includes('--all-but')
  ? argv.slice(argv.indexOf('--all-but') + 1).filter((a) => !a.startsWith('--'))
  : null
// 2026-12-17 修：`archive --all-but` 漏写前缀时 allBut=[]，原来会命中「除白名单外全部」。
// 这种高危误操作必须当场报用法错误，不能默认「一个都不保留」。
if (allBut && allBut.length === 0) {
  console.error('❌ archive --all-but 需要至少一个保留前缀（不会默认「一个都不保留」）')
  process.exit(1)
}

// ---------------------------------------------------------------- 工具
const mb = (n) => (n / 1048576).toFixed(2) + ' MB'

/** 会话正文大小；目录不存在返回 0。 */
function bodySize(dir) {
  const f = join(dir, 'session.v4.jsonl.zstd')
  try { return statSync(f).size } catch { return 0 }
}

/** 从 projcache 索引读标题和创建时间。读不到就返回 null（不猜）。 */
function metaOf(sessionName) {
  const f = join(PROJCACHE, sessionName + '.json')
  if (!existsSync(f)) return null
  try {
    const j = JSON.parse(readFileSync(f, 'utf8'))
    return {
      title: j?.record?.rows?.title?.val || '(无标题)',
      createdAt: j?.record?.identity?.createdAt
        ? new Date(j.record.identity.createdAt)
        : null,
    }
  } catch { return null }
}

function listWorkspaces(root) {
  if (!existsSync(root)) return []
  return readdirSync(root, { withFileTypes: true })
    .filter((e) => e.isDirectory() && e.name.startsWith('--'))
    .map((e) => e.name)
}

function listSessions(wsRoot) {
  if (!existsSync(wsRoot)) return []
  // 2026-11-11 修：子代理会话目录是纯 UUID、不带 `session-` 前缀。
  // 按前缀过滤会让它们永远搬不走，改为「有会话文件就认」。
  return readdirSync(wsRoot, { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(join(wsRoot, e.name, 'session.v4.jsonl.zstd')))
    .map((e) => e.name)
    .sort()
}

/** 目录名 → 8 位短 id。子代理目录没有 `session-` 前缀，别写死 slice(8,16)
 *（2026-12-03 和 session-summary 一起修，那边的 bug 就是这样打成了 `-109d-4c`） */
function shortId(name) {
  return name.replace(/^session-/, '').slice(0, 8)
}

/** 前缀匹配：允许只写前 8 位。命中多个就报错，不猜。 */
function matchSessions(all, prefixes) {
  const out = new Set()
  for (const p of prefixes) {
    const hit = all.filter((n) => n.includes(p))
    if (hit.length === 0) console.error(`  ✗ 没找到含「${p}」的会话`)
    else if (hit.length > 1) console.error(`  ✗「${p}」命中 ${hit.length} 个，写长一点：${hit.map((h) => shortId(h)).join(', ')}`)
    else out.add(hit[0])
  }
  return [...out]
}

// ---------------------------------------------------------------- 索引
function rebuildIndex() {
  const now = new Date().toLocaleString('zh-CN')
  const lines = [
    '# 会话归档库',
    '',
    '> 不常用的会话放这里，保持 `~/.dsh/sessions` 干净。',
    '> DSH 不会扫这个目录，所以这里的会话不会出现在会话列表里。',
    `> 最后更新：${now}`,
    '',
  ]
  let total = 0
  let count = 0
  for (const ws of listWorkspaces(LIB)) {
    const list = listSessions(join(LIB, ws))
    if (list.length === 0) continue
    lines.push(`## ${ws}`, '')
    lines.push('| 会话 | 标题 | 创建时间 | 大小 |')
    lines.push('|---|---|---|---|')
    for (const s of list) {
      const sz = bodySize(join(LIB, ws, s))
      total += sz
      count++
      const m = metaOf(s)
      const t = m?.createdAt ? m.createdAt.toLocaleString('zh-CN') : '?'
      lines.push(`| \`${s.replace('session-', '')}\` | ${m?.title ?? '(无索引)'} | ${t} | ${mb(sz)} |`)
    }
    lines.push('')
  }
  lines.push(`**合计 ${count} 场 / ${mb(total)}**`, '')
  lines.push('## 怎么搬回来')
  lines.push('')
  lines.push('```powershell')
  lines.push(`node "${SELF}" restore <会话id前缀>`)
  lines.push('```')
  lines.push('')
  lines.push('搬回去后重启 DSH，会话就回到列表里了。')
  lines.push('')
  writeFileSync(join(LIB, 'index.md'), lines.join('\n'), 'utf8')
}

// ---------------------------------------------------------------- 动作
function doArchive() {
  const src = join(SESSIONS, WS)
  const dst = join(LIB, WS)
  mkdirSync(dst, { recursive: true })
  const all = listSessions(src)
  const keep = readKeep()
  const picked = allBut ? all.filter((n) => !allBut.some((p) => n.includes(p))) : matchSessions(all, ids)
  const targets = picked.filter((n) => !isKept(n, keep))
  const keptOut = picked.filter((n) => isKept(n, keep))
  if (keptOut.length) console.log(`  ⏭ 白名单跳过 ${keptOut.length} 场：${keptOut.map(shortId).join(', ')}`)
  if (!targets.length) return console.log('没有要归档的会话')
  let done = 0
  for (const s of targets) {
    const from = join(src, s)
    const to = join(dst, s)
    if (existsSync(to)) {
      console.error(`  ✗ 归档库里已有同名会话，跳过：${shortId(s)}`)
      continue
    }
    // 2026-11-25 主人要求：归档前必须已总结命名，没有就先补
    if (!readSummary(from, s).ok) {
      try {
        autoSummarize(from, s)
        console.log(`  ✎ 补命名：${shortId(s)}`)
      } catch (e) {
        // 2026-12-17：已有 SUMMARY.md 但校验不过 → 不覆盖、不归档
        console.error(`  ✗ 总结命名失败，跳过归档：${shortId(s)} — ${e?.message || e}`)
        continue
      }
    }
    renameSync(from, to)
    done++
    console.log(`  → ${shortId(s)}  ${mb(bodySize(to))}`)
  }
  rebuildIndex()
  console.log(`已归档 ${done} 场（计划 ${targets.length} 场）`)
}

function doRestore() {
  for (const ws of listWorkspaces(LIB)) {
    const src = join(LIB, ws)
    const dst = join(SESSIONS, ws)
    mkdirSync(dst, { recursive: true })
    const all = listSessions(src)
    const targets = matchSessions(all, ids)
    for (const s of targets) {
      const from = join(src, s)
      const to = join(dst, s)
      if (existsSync(to)) {
        console.error(`  ✗ sessions 里已有同名会话，跳过：${shortId(s)}`)
        continue
      }
      renameSync(from, to)
      console.log(`  ← ${shortId(s)}  ${mb(bodySize(to))}`)
    }
  }
  rebuildIndex()
}

function doAdd() {
  if (!ids[0]) return console.error('用法：add <源目录> [--workspace --Z-work--]')
  const src = resolve(ids[0])
  if (!existsSync(src)) return console.error('源目录不存在：' + src)
  const wsArg = argv.indexOf('--workspace')
  const ws = wsArg >= 0 && argv[wsArg + 1] ? argv[wsArg + 1] : WS
  const dst = join(LIB, ws)
  mkdirSync(dst, { recursive: true })
  let n = 0
  // 2026-11-11 修：「是不是会话目录」改成看有没有 session.v4.jsonl.zstd。
  // 子代理会话的目录是纯 UUID、不带 session- 前缀，按前缀判断会把它当父目录，
  // 再 readdirSync 进去就抛错/漏掉。
  const hasSession = (p) => existsSync(join(p, 'session.v4.jsonl.zstd'))
  // 2026-12-17 修：注释说支持「直接给会话目录」，但代码只扫子项 → 复制 0 场还报成功。
  const candidates = []
  if (hasSession(src)) {
    candidates.push({ name: basename(src), path: src })
  } else {
    for (const e of readdirSync(src, { withFileTypes: true })) {
      if (!e.isDirectory()) continue
      const entryPath = join(src, e.name)
      if (hasSession(entryPath)) {
        candidates.push({ name: e.name, path: entryPath })
        continue
      }
      for (const c of readdirSync(entryPath, { withFileTypes: true })) {
        if (c.isDirectory() && hasSession(join(entryPath, c.name))) {
          candidates.push({ name: c.name, path: join(entryPath, c.name) })
        }
      }
    }
  }
  for (const c of candidates) {
      const to = join(dst, c.name)
      if (existsSync(to)) {
        console.error(`  ✗ 已存在，跳过：${shortId(c.name)}`)
        continue
      }
      cpSync(c.path, to, { recursive: true })
      console.log(`  + ${shortId(c.name)}  ${mb(bodySize(to))}`)
      n++
  }
  rebuildIndex()
  console.log(`新增 ${n} 场（复制，源未动）`)
}

function doList() {
  const total = listWorkspaces(LIB).reduce(
    (acc, ws) => acc + listSessions(join(LIB, ws)).reduce((a, s) => a + bodySize(join(LIB, ws, s)), acc),
    0,
  )
  console.log(`归档库：${LIB}`)
  for (const ws of listWorkspaces(LIB)) {
    const list = listSessions(join(LIB, ws))
    console.log(`  ${ws}  ${list.length} 场`)
    for (const s of list) {
      console.log(`    ${s.replace('session-', '')}  ${mb(bodySize(join(LIB, ws, s)))}  ${metaOf(s)?.title ?? '(无索引)'}`)
    }
  }
  console.log(`合计 ${mb(total)}`)
  console.log(`清单：${join(LIB, 'index.md')}`)
}

// ---------------------------------------------------------------- 白名单
function doKeep() {
  const op = argv[1]
  const rest = argv.slice(2).filter((a) => !a.startsWith('--'))
  const cur = readKeep()
  if (!op || op === 'list') {
    if (!cur.length) return console.log(`白名单为空：${KEEP_FILE}`)
    console.log(`白名单（${cur.length} 项）：${KEEP_FILE}`)
    for (const p of cur) console.log(`  ${p}`)
    return
  }
  if (op === 'add') {
    if (!rest.length) return console.log('用法：keep add <会话前缀...>')
    const next = writeKeep([...cur, ...rest])
    console.log(`已加入 ${rest.length} 项，现在共 ${next.length} 项`)
    for (const p of rest) console.log(`  + ${p}`)
    return
  }
  if (op === 'remove') {
    if (!rest.length) return console.log('用法：keep remove <会话前缀...>')
    const next = writeKeep(cur.filter((p) => !rest.some((r) => p.includes(r) || r.includes(p))))
    console.log(`已移除，现在共 ${next.length} 项`)
    return
  }
  console.log('用法：keep list | keep add <前缀...> | keep remove <前缀...>')
}

// ---------------------------------------------------------------- 入口
switch (cmd) {
  case 'archive': doArchive(); break
  case 'keep': doKeep(); break
  case 'restore': doRestore(); break
  case 'add': doAdd(); break
  case 'list': doList(); break
  case 'index': rebuildIndex(); console.log('索引已重建：' + join(LIB, 'index.md')); break
  default:
    console.log(`会话归档库

  list                          看归档库里有什么
  archive <前缀...>             sessions → 归档库
  archive --all-but <前缀...>   除了这些，其余全归档
  restore <前缀...>             归档库 → sessions
  add <源目录>                  任意目录 → 归档库（复制，不删源）
  keep list                     看白名单
  keep add <前缀...>            加进白名单（永不归档）
  keep remove <前缀...>         移出白名单
  index                         重建 index.md
`)
}
