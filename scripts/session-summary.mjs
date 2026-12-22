#!/usr/bin/env node
import { ARCHIVE as ARCHIVE_ROOT, PROJ_CACHE, SESSION_LIVE_ROOT } from './lib/paths.mjs'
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
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

export const SESSIONS = join(SESSION_LIVE_ROOT, '--Z-work--')
export const ARCHIVE = join(ARCHIVE_ROOT, '--Z-work--')
const SESSIONS_LIB = SESSION_LIVE_ROOT
const ARCHIVE_LIB = ARCHIVE_ROOT
const PROJCACHE = PROJ_CACHE

/** 列出 base 下所有工作区目录（--Z-work-- / --Z-dsh-home-qq-public-workspace-- …） */
function workspaceRoots(base) {
  try {
    return readdirSync(base, { withFileTypes: true })
      .filter((e) => e.isDirectory() && e.name.startsWith('--'))
      .map((e) => join(base, e.name))
  } catch {
    return []
  }
}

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
    // 2026-12-17 修：先统一换行符 —— 原来 CRLF 下 `^checksum:` 匹配不到，
    // 手写 SUMMARY.md 被当成未总结，归档兜底会把它覆盖成占位。
    const t = readFileSync(f, 'utf8').replace(/\r\n/g, '\n')
    const titleM = t.match(/^#\s+(.+)$/m)
    const csM = t.match(/^checksum:\s*([0-9a-f]{8})$/m)
    const atM = t.match(/^summarizedAt:\s*(.+)$/m)
    const hwM = t.match(/^handwritten:\s*(yes|no)$/m)
    const srcM = t.match(/^autoSource:\s*(.+)$/m)
    if (!titleM || !csM) return { ok: false, auto: false }
    const title = titleM[1].trim()
    const ok = csM[1] === checksum(name, title)
    // 2026-11-25：区分「手写」和「归档时兜底自动补的」—— 两者都有 checksum，
    // 但自动补的只有一句占位，别让它显示成已完成（主人问「归档前做命名整理了吗」就是抓的这个）
    const auto = hwM ? hwM[1] === 'no' : /自动补的命名/.test(t)
    return {
      ok,
      auto: ok && auto,
      // 2026-12-23：自动稿（模型/回填写的）带来源标记；只有 auto 没 autoSource 的是空占位
      autoSource: srcM ? srcM[1].trim() : '',
      title,
      summarizedAt: atM ? atM[1].trim() : '',
      raw: t,
    }
  } catch {
    return { ok: false, auto: false }
  }
}

export function writeSummary(dir, name, title, body, { handwritten = true, autoSource = '' } = {}) {
  // 2026-12-17：标题里的换行会让 `^#\s+(.+)$` 只取到首行，checksum 对不上
  const safeTitle = String(title ?? '').replace(/[\r\n]+/g, ' ').trim()
  const lines = [
    '# ' + safeTitle,
    'checksum: ' + checksum(name, safeTitle),
    'handwritten: ' + (handwritten ? 'yes' : 'no'),
    'summarizedAt: ' + new Date().toISOString(),
    'session: ' + name,
  ]
  if (autoSource && !handwritten) lines.push('autoSource: ' + String(autoSource).replace(/[\r\n]+/g, ' ').trim())
  lines.push('', '## 总结', '', (body || '').trim(), '')
  const text = lines.join('\n')
  writeFileSync(join(dir, MARKER), text, 'utf8')
  // 手写命名时顺手把侧栏显示的标题也改掉 —— SUMMARY.md 只给归档用，
  // 侧栏读的是 projcache 的 title（2026-11-25 主人问「真的做了吗」才补上这步）
  if (handwritten) syncSidebarTitle(name, safeTitle)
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
  const f = join(dir, MARKER)
  if (existsSync(f)) {
    if (readSummary(dir, name).ok) return null
    let raw = ''
    try { raw = readFileSync(f, 'utf8') } catch {}
    if (raw.trim()) {
      // 2026-12-17：已有非空 SUMMARY.md 但校验不过 —— 不覆盖，交给人工判断
      throw new Error(`SUMMARY.md 存在但校验不过（checksum 不符/被手工改过），拒绝覆盖：${f}`)
    }
  }
  const title = indexTitle(name) || `未命名会话 ${name.replace(/^session-/, '').slice(0, 8)}`
  return writeSummary(dir, name, title, '（自动补的命名 —— 归档时兜底生成，总结没手写）', { handwritten: false })
}

/** 目录名 → 8 位短 id。子代理目录没有 `session-` 前缀，不能写死 slice(8,16)
 *（2026-12-03 修：给 51d872f8 写总结时打印成 `-109d-4c`，功能没坏但会认错会话） */
function shortId(name) {
  return name.replace(/^session-/, '').slice(0, 8)
}

/**
 * 总结的四种状态（2026-12-23）：
 *   handwritten 手写（✅）
 *   draft       自动稿：handwritten:no + autoSource + 有正文（✎，有内容，可被手写覆盖，不催）
 *   placeholder 空占位：handwritten:no 但没有 autoSource，或正文是「自动补的命名」兜底（⚠️，待补）
 *   none        没写 / checksum 不过（⬜，待补）
 */
export function summaryKind(s) {
  if (!s || !s.ok) return 'none'
  if (!s.auto) return 'handwritten'
  const body = String(s.raw || '').split(/^##\s*总结\s*$/m)[1] || ''
  const b = body.trim()
  const empty = !b || /自动补的命名/.test(b)
  return s.autoSource && !empty ? 'draft' : 'placeholder'
}

function findByName(prefix) {
  const roots = [...workspaceRoots(SESSIONS_LIB), ...workspaceRoots(ARCHIVE_LIB)]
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
    console.log('会话总结状态（活会话，全部工作区根）：')
    const cnt = { handwritten: 0, draft: 0, placeholder: 0, none: 0 }
    for (const wsRoot of workspaceRoots(SESSIONS_LIB)) {
      for (const s of listSessionDirs(wsRoot)) {
      const r = readSummary(s.dir, s.name)
      const at = indexCreatedAt(s.name)
      const t = at ? at.toLocaleString('zh-CN') : '?'
      const id = s.name.replace(/^session-/, '').slice(0, 8)
      const k = summaryKind(r)
      cnt[k]++
      if (k === 'handwritten') console.log(`  ✅ ${id}  ${t}  ${r.title}`)
      else if (k === 'draft') console.log(`  ✎ ${id}  ${t}  ${r.title}（自动稿·${r.autoSource}，可被手写覆盖）`)
      else if (k === 'placeholder') console.log(`  ⚠️ ${id}  ${t}  ${r.title}（空占位，待补）`)
      else console.log(`  ⬜ ${id}  ${t}  ${indexTitle(s.name) || '(无索引)'}`)
      }
    }
    console.log(`\n手写 ${cnt.handwritten} 场 / 自动稿 ${cnt.draft} 场 / 空占位 ${cnt.placeholder} 场 / 没写 ${cnt.none} 场`)
    return
  }

  // 2026-11-25 加：归档时兜底补的那些空壳，靠这条命令找回来手写
  if (cmd === '--pending') {
    console.log('还没手写、需要补的（空占位 / 没写）—— 活会话 + 归档库（全部根）：')
    let need = 0
    const drafts = []
    for (const root of [...workspaceRoots(SESSIONS_LIB), ...workspaceRoots(ARCHIVE_LIB)]) {
      const isArchive = root.startsWith(ARCHIVE_LIB.replace(/\//g, '\\')) || root.replace(/\//g, '\\').toLowerCase().startsWith(ARCHIVE_LIB.replace(/\//g, '\\').toLowerCase())
      for (const s of listSessionDirs(root)) {
        const r = readSummary(s.dir, s.name)
        const k = summaryKind(r)
        if (k === 'handwritten') continue
        const where = isArchive ? '归档' : '活'
        const id = s.name.replace(/^session-/, '').slice(0, 8)
        if (k === 'draft') { drafts.push(`  ✎ ${where}  ${id}  ${r.title}（自动稿·${r.autoSource}）`); continue }
        need++
        if (k === 'placeholder') console.log(`  ⚠️ ${where}  ${id}  ${r.title}（空占位）`)
        else console.log(`  ⬜ ${where}  ${id}  ${indexTitle(s.name) || '(无索引标题)'}（没写）`)
      }
    }
    if (drafts.length) {
      console.log(`\n自动稿（有内容，不催手写、可被手写覆盖）${drafts.length} 场：`)
      for (const d of drafts) console.log(d)
    }
    console.log(`\n共 ${need} 场待补`)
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

  // 2026-12-17：从 JSON 文件读 id / 命名 / 正文（wrap-up 传长正文，避免 argv 超限）
  if (cmd === '--json') {
    const f = argv[1]
    if (!f) { console.error('用法: node session-summary.mjs --json <payload.json>'); process.exit(1) }
    let payload
    try { payload = JSON.parse(readFileSync(f, 'utf8')) } catch (e) { console.error(`总结 JSON 读不了：${e?.message || e}`); process.exit(1) }
    if (!payload || !payload.id || !payload.title) { console.error('总结 JSON 缺少 id 或 title'); process.exit(1) }
    const hits = findByName(String(payload.id))
    if (hits.length !== 1) { console.error(`「${payload.id}」命中 ${hits.length} 个`); process.exit(1) }
    const h = hits[0]
    writeSummary(h.dir, h.name, payload.title, payload.body || '')
    console.log(`✅ ${shortId(h.name)}  《${payload.title}》`)
    console.log(`   位置：${join(h.dir, MARKER)}`)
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

// 2026-12-17：realpath 失败/大小写不一致时不能静默变成「成功空跑」
function isMainModule() {
  try {
    const p = process.argv[1]
    if (!p) return false
    let a = p
    let b = fileURLToPath(import.meta.url)
    try { a = realpathSync(p) } catch {}
    try { b = realpathSync(b) } catch {}
    return resolve(a).toLowerCase() === resolve(b).toLowerCase()
  } catch {
    return false
  }
}
const isMain = isMainModule()

if (isMain) runCli()
