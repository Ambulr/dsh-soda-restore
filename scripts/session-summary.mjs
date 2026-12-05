#!/usr/bin/env node
/**
 * 会话总结命名（2026-11-25 主人要求）
 *
 * 规则：
 *   1. 每次**会话**结束（主人会说「晚安 / 收工 / 睡吧」这类话）都要写总结 + 命名
 *   2. 标记文件：<会话目录>/SUMMARY.md。存在且 checksum 对得上 = 已总结
 *   3. 归档前先查标记：没命名的先补命名，再归档
 *   4. 命名的会话不再受 7 天冷却限制，只保留 30 分钟（防止把正在聊的会话归档走）
 *
 * 用法：
 *   node session-summary.mjs <id前缀> "命名" "总结正文"
 *   node session-summary.mjs --auto <id前缀...>    用索引标题兜底补一个
 *   node session-summary.mjs --list                列出活会话的总结状态
 *
 * ⚠️ 这个文件既当库被 import（memory-audit / session-archive），又当 CLI 跑。
 *    CLI 部分必须关在 isMain 守卫里 —— 2026-11-25 踩过：没守卫时 memory-audit
 *    import 它，它把 memory-audit 的 `--paths` 当成自己的参数，直接报用法退出，
 *    整个体检当场瘫痪。
 */
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

export const SESSIONS = join(process.env.USERPROFILE ?? '', '.dsh', 'sessions', '--Z-work--')
export const ARCHIVE = 'Z:/dsh-home/session-archive/--Z-work--'
const PROJCACHE = join(process.env.USERPROFILE ?? '', '.dsh', 'storages', 'session_projcache', 'sessions')

export const MARKER = 'SUMMARY.md'

/**
 * 会话索引里的「最后提问时间」（毫秒）；没索引返回 null。
 * 2026-11-25 起归档保护线拿它当主判据 —— 侧栏显示的「N 天前」用的也是这个值。
 * 为什么不用文件 mtime：改 header / 搬工作区 / restore 都会重写整个文件，
 * mtime 会被刷成「刚才」，老会话就永远不老。
 */
export function lastPromptMs(name) {
  const f = join(PROJCACHE, name + '.json')
  if (!existsSync(f)) return null
  try {
    const j = JSON.parse(readFileSync(f, 'utf8'))
    const t = j?.record?.rows?.sessionListMetadata?.val?.lastPromptAt
    return typeof t === 'number' && t > 0 ? t : null
  } catch {
    return null
  }
}

export function checksum(name, title) {
  return createHash('sha256').update(name + '|' + title).digest('hex').slice(0, 8)
}

function indexTitle(name) {
  const f = join(PROJCACHE, name + '.json')
  if (!existsSync(f)) return ''
  try {
    const j = JSON.parse(readFileSync(f, 'utf8'))
    return j?.record?.rows?.title?.val || ''
  } catch {
    return ''
  }
}

function indexCreatedAt(name) {
  const f = join(PROJCACHE, name + '.json')
  if (!existsSync(f)) return null
  try {
    const j = JSON.parse(readFileSync(f, 'utf8'))
    const t = j?.record?.identity?.createdAt
    return t ? new Date(t) : null
  } catch {
    return null
  }
}

export function listSessionDirs(root) {
  if (!existsSync(root)) return []
  return readdirSync(root, { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(join(root, e.name, 'session.v4.jsonl.zstd')))
    .map((e) => ({ name: e.name, dir: join(root, e.name) }))
}

/** 读标记 → { ok, title, summarizedAt }；ok=false 表示没写或者 checksum 对不上 */
export function readSummary(dir, name) {
  const f = join(dir, MARKER)
  if (!existsSync(f)) return { ok: false, auto: false }
  try {
    const t = readFileSync(f, 'utf8')
    const titleM = t.match(/^#\s+(.+)$/m)
    const csM = t.match(/^checksum:\s*([0-9a-f]{8})$/m)
    const atM = t.match(/^summarizedAt:\s*(.+)$/m)
    const hwM = t.match(/^handwritten:\s*(yes|no)$/m)
    if (!titleM || !csM) return { ok: false, auto: false }
    const title = titleM[1].trim()
    const ok = csM[1] === checksum(name, title)
    // 2026-11-25：区分「手写」和「归档时兜底自动补的」—— 两者都有 checksum，
    // 但自动补的只有一句占位，别让它显示成已完成（主人问「归档前做命名整理了吗」就是抓的这个）
    const auto = hwM ? hwM[1] === 'no' : /自动补的命名/.test(t)
    return {
      ok,
      auto: ok && auto,
      title,
      summarizedAt: atM ? atM[1].trim() : '',
      raw: t,
    }
  } catch {
    return { ok: false, auto: false }
  }
}

export function writeSummary(dir, name, title, body, { handwritten = true } = {}) {
  const text = [
    '# ' + title,
    'checksum: ' + checksum(name, title),
    'handwritten: ' + (handwritten ? 'yes' : 'no'),
    'summarizedAt: ' + new Date().toISOString(),
    'session: ' + name,
    '',
    '## 总结',
    '',
    (body || '').trim(),
    '',
  ].join('\n')
  writeFileSync(join(dir, MARKER), text, 'utf8')
  // 手写命名时顺手把侧栏显示的标题也改掉 —— SUMMARY.md 只给归档用，
  // 侧栏读的是 projcache 的 title（2026-11-25 主人问「真的做了吗」才补上这步）
  if (handwritten) syncSidebarTitle(name, title)
  return text
}

/** 把标题写进 projcache：DSH 侧栏的会话名读的就是 record.rows.title.val */
export function syncSidebarTitle(name, title) {
  const f = join(PROJCACHE, name + '.json')
  if (!existsSync(f)) return false
  try {
    const j = JSON.parse(readFileSync(f, 'utf8'))
    if (!j || !j.record || !j.record.rows || !j.record.rows.title) return false
    if (j.record.rows.title.val === title) return true
    j.record.rows.title.val = title
    writeFileSync(f, JSON.stringify(j), 'utf8')
    return true
  } catch {
    return false
  }
}

/** 兜底：没手写命名时，用索引里的标题补一个（明确标 handwritten: no，之后要回来补真总结） */
export function autoSummarize(dir, name) {
  const title = indexTitle(name) || `未命名会话 ${name.replace(/^session-/, '').slice(0, 8)}`
  return writeSummary(dir, name, title, '（自动补的命名 —— 归档时兜底生成，总结没手写）', { handwritten: false })
}

/** 目录名 → 8 位短 id。子代理目录没有 `session-` 前缀，不能写死 slice(8,16)
 *（2026-12-03 修：给 51d872f8 写总结时打印成 `-109d-4c`，功能没坏但会认错会话） */
function shortId(name) {
  return name.replace(/^session-/, '').slice(0, 8)
}

function findByName(prefix) {
  const roots = [SESSIONS, ARCHIVE]
  const hits = []
  for (const root of roots) {
    for (const s of listSessionDirs(root)) {
      if (s.name.includes(prefix)) hits.push({ ...s, root })
    }
  }
  return hits
}

// ---------------------------------------------------------------- CLI（只在直接运行时执行）
function runCli() {
  const argv = process.argv.slice(2)
  const cmd = argv[0]

  if (cmd === '--list' || cmd === undefined) {
    console.log('会话总结状态（活会话）：')
    let done = 0
    let auto = 0
    let todo = 0
    for (const s of listSessionDirs(SESSIONS)) {
      const r = readSummary(s.dir, s.name)
      const at = indexCreatedAt(s.name)
      const t = at ? at.toLocaleString('zh-CN') : '?'
      const id = s.name.replace(/^session-/, '').slice(0, 8)
      if (r.ok && !r.auto) {
        done++
        console.log(`  ✅ ${id}  ${t}  ${r.title}`)
      } else if (r.ok && r.auto) {
        auto++
        console.log(`  ⚠️ ${id}  ${t}  ${r.title}（自动补的，待手写）`)
      } else {
        todo++
        console.log(`  ⬜ ${id}  ${t}  ${indexTitle(s.name) || '(无索引)'}`)
      }
    }
    console.log(`\n手写 ${done} 场 / 自动补 ${auto} 场（待手写）/ 没标记 ${todo} 场`)
    return
  }

  // 2026-11-25 加：归档时兜底补的那些空壳，靠这条命令找回来手写
  if (cmd === '--pending') {
    console.log('自动补的总结（还没手写）—— 活会话 + 归档库：')
    let n = 0
    for (const root of [SESSIONS, ARCHIVE]) {
      for (const s of listSessionDirs(root)) {
        const r = readSummary(s.dir, s.name)
        if (!r.ok || !r.auto) continue
        n++
        const where = root === ARCHIVE ? '归档' : '活'
        console.log(`  ⚠️ ${where}  ${s.name.replace(/^session-/, '').slice(0, 8)}  ${r.title}`)
      }
    }
    console.log(`\n共 ${n} 场待手写`)
    return
  }

  if (cmd === '--auto') {
    const prefixes = argv.slice(1)
    if (!prefixes.length) {
      console.error('用法: node session-summary.mjs --auto <id前缀...>')
      process.exit(1)
    }
    for (const p of prefixes) {
      const hits = findByName(p)
      if (hits.length !== 1) {
        console.error(`  ✗「${p}」命中 ${hits.length} 个，写长一点`)
        continue
      }
      const h = hits[0]
      if (readSummary(h.dir, h.name).ok) {
        console.log(`  = ${shortId(h.name)} 已有标记，跳过`)
        continue
      }
      autoSummarize(h.dir, h.name)
      console.log(`  ✎ ${shortId(h.name)} 补命名：${indexTitle(h.name) || '(无索引标题)'}`)
    }
    return
  }

  const [prefix, title, ...rest] = argv
  if (!prefix || !title) {
    console.error('用法: node session-summary.mjs <id前缀> "命名" "总结正文"')
    process.exit(1)
  }
  const hits = findByName(prefix)
  if (hits.length !== 1) {
    console.error(`「${prefix}」命中 ${hits.length} 个：` + hits.map((h) => shortId(h.name)).join(', '))
    process.exit(1)
  }
  const h = hits[0]
  writeSummary(h.dir, h.name, title, rest.join(' '))
  console.log(`✅ ${shortId(h.name)}  《${title}》`)
  console.log(`   位置：${join(h.dir, MARKER)}`)
}

const isMain =
  process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href

if (isMain) runCli()
