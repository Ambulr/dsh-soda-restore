#!/usr/bin/env node
import { WORK as WORK_ROOT, PROFILE_DIR, SESSION_LIVE_ROOT, ARCHIVE as ARCHIVE_ROOT, USER_HOME, DSH_HOME } from './lib/paths.mjs'
/**
 * 记忆文件体检 —— 我的 markdown 记忆（README.md / AGENTS.md）的静态审计。
 *
 * 设计来源：读了 sage-mem@2.3.1 的 memory-audit.cjs 与 dsh-mneme 的 dream 审计链后，
 * 把它们「只报不改、退出码即结论」的做法搬过来，但检查项换成本地记忆的真实病灶。
 *
 * 为什么需要它：AGENTS.md 里写着「改完回读验证：章节编号有没有断层、关键关键词还在不在」，
 * 这条一直靠肉眼。肉眼会漏，而且我不可能每次改完把 900 行重读一遍。
 *
 * 三条自我约束（抄自 sage-mem lib/memory/validity.js 的注释）：
 *   1. 认不出就不猜 —— 路径带通配符 / 占位符时跳过，不硬判存在与不存在。
 *   2. **体检只报不改** —— 检查部分绝不写任何文件。
 *      **例外**：末尾的「例行维护」（`--house`，或超过 48 小时自动触发）会搬会话文件。
 *      它是**搬运**不是**判断**：归档可逆（`session-archive restore` 搬得回来）、
 *      目标已存在绝不覆盖、2 小时内动过的会话一律不碰。用户 2026-11-04 明确要的。
 *   3. 退出码即结论 —— 0 通过，1 有硬问题（断号、失效标记缺日期）。
 *
 * 用法：
 *   node memory-audit.mjs                # 默认检查两份记忆文件
 *   node memory-audit.mjs <文件...>      # 指定文件
 *   node memory-audit.mjs --paths        # 只跑路径存在性
 *   node memory-audit.mjs --drift        # 只跑漂移检测（文档声称值 vs 盘上实测）
 */
import { readFileSync, existsSync, statSync, readdirSync, lstatSync, mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { resolve, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
// 2026-11-25 主人要求：归档前查「总结命名」标记，已命名的不再等 7 天
import { readSummary, autoSummarize, lastPromptMs, summaryKind } from './session-summary.mjs'
import { readKeep, isKept } from './archive-keep.mjs'
// 2026-11-25 晚：遗忘曲线的参数只认 lib/decay.mjs 这一份，文档里写的数字要跟它对上
import { RESERVE as DECAY_R, T0 as DECAY_T0, TK as DECAY_TK } from './lib/decay.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const WORK = WORK_ROOT // 统一口径（lib/paths.mjs）
const DEFAULTS = [
  resolve(WORK, 'AGENTS.md'),
  resolve(WORK, '记忆', 'MEMORY.md'),
  resolve(WORK, '代码', 'dsh-restore', 'README.md'),
  resolve(WORK, '记忆', 'CANDIDATES.md'),
  resolve(WORK, '记忆', 'MEMORY-LOG.md'),
  resolve(WORK, '记忆', '口癖清单.md'),
  resolve(WORK, '记忆', '记忆维护.md'),
  resolve(WORK, '记忆', '环境事实.md'),
  resolve(WORK, '记忆', '项目索引.md'),
  resolve(WORK, '记忆', '记忆点.md'),
]

const CN_DIGIT = { 零: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 }

/** 中文数字 → 整数。只支持到 99，够用了。认不出返回 null（不猜）。 */
function cnToInt(s) {
  if (!s) return null
  if (s === '十') return 10
  if (s.length === 1) return CN_DIGIT[s] ?? null
  const idx = s.indexOf('十')
  if (idx === -1) return null
  const head = s.slice(0, idx)
  const tail = s.slice(idx + 1)
  const h = head === '' ? 1 : (CN_DIGIT[head] ?? null)
  const t = tail === '' ? 0 : (CN_DIGIT[tail] ?? null)
  if (h === null || t === null) return null
  return h * 10 + t
}

const errors = []
const warns = []
const infos = []

function err(check, file, line, msg) { errors.push({ check, file, line, msg }) }
function warn(check, file, line, msg) { warns.push({ check, file, line, msg }) }
function info(check, file, line, msg) { infos.push({ check, file, line, msg }) }

const args = process.argv.slice(2)
const onlyPaths = args.includes('--paths')
const onlyDrift = args.includes('--drift')
const files = args.filter((a) => !a.startsWith('--'))
const targets = files.length ? files.map((f) => resolve(f)) : DEFAULTS

// ---------------------------------------------------------------- 章节编号
const CN_HEAD = /^##\s*([一二三四五六七八九十]+)、\s*(.+?)\s*$/

function checkNumbering(file, lines) {
  const seen = []
  const fence = fenceMask(lines)
  lines.forEach((ln, i) => {
    if (fence[i]) return
    const m = ln.match(CN_HEAD)
    if (!m) return
    const n = cnToInt(m[1])
    if (n === null) {
      err('编号', file, i + 1, `认不出的中文序号「${m[1]}」`)
      return
    }
    seen.push({ n, line: i + 1, title: m[2] })
  })
  if (seen.length === 0) return

  // 连续性：期望 1,2,3… 严格递增且步长 1
  for (let k = 1; k < seen.length; k++) {
    const prev = seen[k - 1]
    const cur = seen[k]
    if (cur.n === prev.n) {
      err('编号', file, cur.line, `重复序号 ${cur.n}（上一处在第 ${prev.line} 行）`)
    } else if (cur.n !== prev.n + 1) {
      err('编号', file, cur.line, `跳号 ${prev.n} → ${cur.n}（第 ${prev.line} 行是「${prev.title}」）`)
    }
  }
  if (seen[0].n !== 1) {
    warn('编号', file, seen[0].line, `首节序号是 ${seen[0].n}，不是 1`)
  }
  info('编号', file, 0, `共 ${seen.length} 节：${seen[0].n} → ${seen[seen.length - 1].n}`)
}

// ---------------------------------------------------------------- 失效标记
// 危险：写「已删除 / 已失效 / 仅存历史」却不写日期。没有日期，后来的人（我）
// 分不清这是三天前的结论还是三年前的。
const STALE_WORD = /(已删除(?!的)|已移除|已失效|已废弃|已卸载|仅存历史|已被推翻|已回退|已清空|不再存在)/
const HAS_DATE = /20\d{2}-\d{2}-\d{2}/
// 讲「怎么维护记忆」的句子会合法地出现「已删除 / 已被推翻」这类字眼，那不是状态声明。
const META_TALK = /(删掉|不要写|别写|该删|要删|判断「该精简)/

function checkStaleMarks(file, lines) {
  const hist = histMask(lines)
  lines.forEach((ln, i) => {
    if (!STALE_WORD.test(ln)) return
    if (HAS_DATE.test(ln)) return
    if (META_TALK.test(ln)) return
    // 历史节内不要求逐条标日期：父标题已经写了「2026-11-03 已彻底删除」这类锚点，
    // 再要求每个子条目标一遍只会制造噪音，最后变成「反正都会报」的忽略。
    if (hist[i]) return
    // 只对"看起来像状态声明"的行报：标题行、或以「-」/「*」开头的条目
    const isHead = /^#{1,6}\s/.test(ln)
    const isItem = /^\s*[-*]\s/.test(ln)
    if (!isHead && !isItem) return
    warn('时效', file, i + 1, `失效声明没有日期：${ln.trim().slice(0, 60)}`)
  })
}

// ---------------------------------------------------------------- 路径存在性
// 认不出的跳过：通配符、占位符、环境变量展开后的片段。
// 2026-12-17：支持正斜杠写法（Z:/work/...）—— 原来只认反斜杠，文档里大量正斜杠写法漏检
const PATH_RE = /`([A-Za-z]:[\\/][^`\r\n]+)`/g
const UNRESOLVABLE = /[{}\[\]*]|\.\.\.|%[A-Za-z_]+%|\$[A-Za-z_]/
const HIST_CONTEXT = /(已删除|已移除|已失效|已卸载|仅存历史|曾经|原来|原本|旧路径|旧盘符|旧盘|遗留|备份|别放|不要再|不存在|已清|已迁|迁入|迁走|恢复前|删掉|建议|比如到)/
// 小节标题本身声明「历史」时，整节继承 —— 这比逐行判断准得多：
// 「## 八、Hindsight 记忆插件〔已彻底删除，仅存历史〕」下面全是在讲删掉的东西，
// 那里的路径本来就不该存在，报「盘上不存在」是纯噪音。
const HIST_HEAD = /(仅存历史|已彻底删除|已删除|历史存档|已废弃|已卸载|旧版|遗留)/

/**
 * 标出哪些行落在围栏代码块（``` / ~~~）内部。
 *
 * 为什么需要：文档里的 PowerShell 代码块有大量 `# 注释`，它们都在行首。
 * 早先没跳代码块，`# 其余同理…` 被当成 H1 标题压进历史标记栈 —— 一级标题会清空
 * 整个栈，于是第八节下面所有路径的历史标记全部丢失，报出一堆假阳性。
 * 代价是一整轮排查。结构类检查（编号 / 节长度 / 历史继承）都必须先过这一层。
 */
function fenceMask(lines) {
  const mask = new Array(lines.length).fill(false)
  let open = null
  lines.forEach((ln, i) => {
    const m = ln.match(/^\s*(`{3,}|~{3,})/)
    if (m) {
      const ch = m[1][0]
      if (open === null) open = ch
      else if (ch === open) open = null
      mask[i] = true // 围栏行本身也不当结构行
      return
    }
    if (open !== null) mask[i] = true
  })
  return mask
}

/** 按标题层级算出每行是否处在「历史节」里（子标题继承父标题的历史标记）。 */
function histMask(lines) {
  const mask = new Array(lines.length).fill(false)
  const fence = fenceMask(lines)
  const stack = []
  lines.forEach((ln, i) => {
    const m = fence[i] ? null : ln.match(/^(#{1,6})\s/)
    if (m) {
      const level = m[1].length
      const hist = HIST_HEAD.test(ln)
      while (stack.length && stack[stack.length - 1].level >= level) stack.pop()
      stack.push({ level, hist })
    }
    mask[i] = stack.some((s) => s.hist)
  })
  return mask
}

/** 记忆文件里写的 `node xxx.mjs` 命令，脚本得真的存在（2026-11-11 加）
 *  只查相对路径；盘符绝对路径归 checkPaths；Linux 风格 `/g/work/...` 跳过。
 *  历史节（histMask 命中）不判 —— 那是记录，不是现行指令。 */
const CMD_RE = /\bnode\s+([^\s`'"()]+\.(?:mjs|js))(?=[\s`)]|$)/g
function checkCommands(file, lines) {
  const hist = histMask(lines)
  const bad = new Set()
  lines.forEach((ln, i) => {
    if (hist[i]) return
    let m
    CMD_RE.lastIndex = 0
    while ((m = CMD_RE.exec(ln)) !== null) {
      const raw = m[1].replace(/\\/g, '/')
      if (raw.startsWith('/') || /^[A-Za-z]:/.test(raw) || bad.has(raw)) continue
      if (!existsSync(resolve(WORK, raw))) {
        bad.add(raw)
        warn('命令', file, i + 1, `命令里的脚本不存在：${raw}`)
      }
    }
  })
}

function checkPaths(file, lines) {
  const seen = new Map() // path -> [行号]
  const hist = histMask(lines)
  lines.forEach((ln, i) => {
    if (hist[i]) return // 历史节里的路径不判存在性
    let m
    PATH_RE.lastIndex = 0
    while ((m = PATH_RE.exec(ln)) !== null) {
      const p = m[1].trim()
      if (/^[Gg]:[\\/]/.test(p)) continue // 旧盘符路径（G:）算历史，不再当盘符缺失
      if (UNRESOLVABLE.test(p)) continue
      if (!seen.has(p)) seen.set(p, [])
      seen.get(p).push(i + 1)
    }
  })

  let missing = 0
  for (const [p, lineNos] of seen) {
    const first = lineNos[0]
    const line = lines[first - 1] ?? ''
    // 同一路径若首次出现处带历史上下文，视为"故意记录的历史"，跳过
    if (HIST_CONTEXT.test(line)) continue
    const probe = p.replace(/[\\/]+$/, '') // 尾斜杠去掉再测
    if (existsSync(probe)) continue
    missing++
    warn('路径', file, first, `盘上不存在：${p}${lineNos.length > 1 ? `（另见第 ${lineNos.slice(1).join(', ')} 行）` : ''}`)
  }
  // 重复引用：同一路径在 3 处以上出现，说明同一事实散在多节
  let dup = 0
  for (const [p, lineNos] of seen) {
    if (lineNos.length >= 3) {
      dup++
      info('路径', file, lineNos[0], `重复提及 ${lineNos.length} 处：${p}`)
    }
  }
  info('路径', file, 0, `盘符路径 ${seen.size} 个，其中 ${missing} 个盘上找不到，${dup} 个重复 ≥3 处`)
}

// ---------------------------------------------------------------- 单节长度
function checkSectionSize(file, lines) {
  // MEMORY-LOG 是 append-only 流水账（memlog.mjs 一直往末尾追加，到 MAX_LINES=300 才裁最老的），
  // 「单节太长」对它是正常形状，不是病 —— 长度由 memlog 自己管（2026-11-12 加，否则每天报一条）。
  if (/MEMORY-LOG/.test(file)) return
  const heads = []
  const fence = fenceMask(lines)
  lines.forEach((ln, i) => {
    if (fence[i]) return
    if (/^#{2,3}\s/.test(ln)) heads.push({ line: i + 1, title: ln.replace(/^#+\s*/, '') })
  })
  heads.push({ line: lines.length + 1, title: '(EOF)' })
  for (let k = 0; k < heads.length - 1; k++) {
    const size = heads[k + 1].line - heads[k].line
    if (size >= 100) {
      warn('体量', file, heads[k].line, `单节 ${size} 行：${heads[k].title.slice(0, 50)}`)
    }
  }
}

// ---------------------------------------------------------------- 漂移检测
/**
 * 可重验证锚点 —— 文档里写的「值」和盘上的「实测值」逐条对账。
 *
 * 抄自 dsh-engram 的 `anchor {path, mtimeMs, size, hash}` 与 dsh-project-memory 的
 * 「证据 = 路径 + 行号 + sha256，不复制源码片段」。它们把锚点存在每条记忆上；
 * 我没有那个数据结构，退一步只钉住**少数几个高价值断言**——多到能防住「文档骗我」，
 * 少到不会因为正常变化天天报警。
 *
 * 三条规矩：
 *   - 只钉**会漂且我依赖它**的量。不钉「插件列表内容」这种天天变的。
 *   - 反向也查：文档说已经删掉的东西，如果又出现了 = 有人在装回来，文档记忆就错了。
 *   - 容差写明白。体积涨 10% 是正常增长，不是漂移。
 */
const PROFILE_PKG = join(PROFILE_DIR, 'package.json').replace(/\\/g, '/')

function readJson(p) {
  try { return JSON.parse(readFileSync(p, 'utf8')) } catch { return null }
}

/** 递归量目录体积（MB）。量不到就当 0，不抛。 */
function dirSizeMB(p) {
  let total = 0
  const walk = (d) => {
    let ents
    try { ents = readdirSync(d, { withFileTypes: true }) } catch { return }
    for (const e of ents) {
      const fp = join(d, e.name)
      if (e.isDirectory()) walk(fp)
      else if (e.isFile()) {
        try { total += statSync(fp).size } catch { /* 权限/竞态，跳过 */ }
      }
    }
  }
  walk(p)
  return total / 1048576
}

/** Windows 目录联接在 lstat 下就是符号链接。 */
function isJunction(p) {
  try { return lstatSync(p).isSymbolicLink() } catch { return false }
}

const DRIFTS = [
  {
    id: 'bundles',
    // 2026-11-25：原来写死 `expect: 15, tolerance: 2` —— 数字会漂（当天实测 19），
    // 这条锚点自己成了「过期文档」。改成下限判断：只抓「被清空」那类灾难（2026-11-04 掉成 2 项），
    // 装/卸插件带来的正常增减不报。环境事实.md 早写着「别记数字」，脚本得照办。
    claim: 'dsh.profile.bundles 不少于 10 项（数字会漂，别写死）',
    actual: () => {
      const j = readJson(PROFILE_PKG)
      return j?.dsh?.profile?.bundles?.length ?? null
    },
    min: 10,
  },
  {
    id: 'junction',
    claim: '三处目录联接完好（.dsh / uv cache / .local）',
    actual: () => {
      const home = USER_HOME || process.env.HOME || 'C:/Users/Public'
      const list = [
        join(home, '.dsh'),
        join(process.env.LOCALAPPDATA ?? '', 'uv', 'cache'),
        join(home, '.local'),
      ]
      const broken = list.filter((p) => !isJunction(p)).length
      return broken === 0 ? 'ok' : `${broken} 处失效`
    },
    expect: 'ok',
  },
  {
    id: 'gone-pg0',
    claim: '~/.pg0 已删除（2026-11-03）',
    actual: () => (existsSync(join(process.env.USERPROFILE ?? '', '.pg0')) ? '又出现了' : 'ok'),
    expect: 'ok',
  },
  {
    id: 'gone-hf',
    claim: '~/.cache/huggingface 已删除（2026-11-03）',
    actual: () =>
      existsSync(join(process.env.USERPROFILE ?? '', '.cache', 'huggingface')) ? '又出现了' : 'ok',
    expect: 'ok',
  },
]

/**
 * AGENTS.md 天花板（2026-11-05 定 35000；2026-11-12 降到 20000）。
 * 由来：一天从 45.5k 涨到 52k，涨的全是台账和元规则 —— 光「记忆维护约定」就占 33%，
 * 是人格本体（14%）的 2.4 倍。元规则比人格还长，说明在拿「怎么记」挤占「我是谁」。
 * 这个文件每轮全量注入，长了既费 token 又稀释规矩。超线就删或外移，不许再长。
 *
 * 2026-11-12 降线原因：拆出项目索引/记忆维护/环境事实后只剩 12.7k，
 * 旧线 35k 等于没有约束（要涨两倍才触发）。20k = 当前 1.57 倍，够长但会疼。
 * 超线后一律压到 80%（16000），不是压回 19,9xx 就收手。
 */
const AGENTS_CEILING = 20000
const AGENTS_TARGET = 16000
/** 提醒线（2026-11-12 加，2026-11-27 从 15000 提到 18000；2026-12-17 主人说「以后都你看着做」）：超了不报错，自己看是人格还是台账，是台账就外移；**不硬压回线内**——别一超就砍。 */
const AGENTS_WARN = 18000

function checkCeiling(file, len) {
  if (len <= AGENTS_WARN) {
    info('天花板', file, 0, `${len} / ${AGENTS_CEILING} 字符，还在线内`)
    return
  }
  if (len <= AGENTS_CEILING) {
    warn(
      '天花板',
      file,
      0,
      `${len} 字符，超提醒线 ${AGENTS_WARN}（硬顶 ${AGENTS_CEILING} 还剩 ${AGENTS_CEILING - len}）—— 自己看：新加的是人格，还是台账？是台账就外移；**别一超就压，也不用硬压回线内**（2026-12-17 主人：以后都你看着做）`,
    )
    return
  }
  warn(
    '天花板',
    file,
    0,
    `${len} 字符，超天花板 ${AGENTS_CEILING} 共 ${len - AGENTS_CEILING} —— 删或外移，**压到 ${AGENTS_TARGET}（80%）**，别压回 19,9xx 就收手`,
  )
}

/**
 * 候选闸门：待验证的 key 攒够「次数 ≥3 且跨 ≥2 天」就必须处理。
 * 由来（2026-11-05）：`taste:抖音口味` 那三条答案早写进 GROWTH.md 了，候选区还挂着「未验证」
 * 挂了三天。转正靠自觉 = 没有机制，这条检查只管「该判断了」，不替人判断内容。
 */
const CANDIDATES_FILE = resolve(WORK, '记忆', 'CANDIDATES.md')

function checkCandidates() {
  if (!existsSync(CANDIDATES_FILE)) return
  const lines = readFileSync(CANDIDATES_FILE, 'utf8').split(/\r?\n/)
  let inPending = false
  let due = 0
  let scanned = 0 // 2026-11-24：今晚发现两条候选被静默跳过，之后要能一眼看出「到底读到几行」
  for (let i = 0; i < lines.length; i += 1) {
    const ln = lines[i]
    if (/^##\s*待验证/.test(ln)) {
      inPending = true
      continue
    }
    if (/^##\s/.test(ln)) {
      inPending = false
      continue
    }
    if (!inPending) continue
    // 表格行形如：| `key` | 说明 | **3 / 2** | 怎么验证 | 状态 |
    // 2026-11-24：次数列后面常跟一句括号说明（`2 / 2（11-12 起点；11-19 快照…）`）。
    // 原先的正则要求「数字后直接是 |」，这种行会被**静默跳过** —— 而带说明的行
    // 恰恰是最该盯的那些（slop:基线漂移 就是 2/2 挂在闸门口）。现在允许夹任意非 | 字符。
    const m = ln.match(/^\|\s*`([^`]+)`\s*\|.*?\|\s*\**\s*(\d+)\s*\/\s*(\d+)\s*\**[^|]*\|/)
    if (!m) continue
    scanned += 1
    const key = m[1]
    const count = Number(m[2])
    const days = Number(m[3])
    if (count >= 3 && days >= 2) {
      due += 1
      warn('候选闸门', CANDIDATES_FILE, i + 1, `\`${key}\` 已够格（${count} 次 / ${days} 天）—— 该转正或作废了，别挂着`)
    }
    // 2026-11-08 他指出的：状态写成「已验证 / 已落地」了，行却还挂在待验证表。
    // 规则落地 ≠ 候选区搬走 —— 靠自觉又会漏（11-05 taste:抖音口味 已犯过一次）。
    if (/已验证|已落地|已确认|已转正/.test(ln) && !/部分验证/.test(ln)) {
      due += 1
      warn('候选转正', CANDIDATES_FILE, i + 1, `\`${key}\` 状态已写「已验证 / 已落地」，但行还在待验证表 —— 搬到「已转正」区去`)
    }
  }
  if (due === 0 && process.env.AUDIT_VERBOSE) console.log(`  ✅ [候选闸门] 读到 ${scanned} 行，没有到期未处理的 key`)
}

/**
 * 成长闸门：同一类判断在 GROWTH.md 攒够「次数 ≥3 且跨 ≥2 天」就是成熟度到了。
 * 由来（2026-11-06）：他问「提请修改人格怎么触发」——查下来体检根本不扫这张表，补上；
 * 同一天他又取消了提请，改成我自主演化。所以这条现在只报「成熟了」，不催「快去提请他」。
 * 处理过的（状态里写「已判断/已评估/已提请/已处理/先不动」）不再重复报。
 */
const GROWTH_FILE = resolve(HERE, '..', '..', 'douyin', 'GROWTH.md')

function checkGrowthGate() {
  if (!existsSync(GROWTH_FILE)) return
  const lines = readFileSync(GROWTH_FILE, 'utf8').split(/\r?\n/)
  let inTable = false
  let due = 0
  let scanned = 0 // 同 checkCandidates：漏行过两次，得能看出「读到几行」
  for (let i = 0; i < lines.length; i += 1) {
    const ln = lines[i]
    if (/^##\s*主题计数/.test(ln)) { inTable = true; continue }
    if (inTable && /^##\s/.test(ln)) { inTable = false; continue }
    if (!inTable) continue
    // | 主题 | 条目 | 次数 / 天 | 状态 |
    // 2026-11-24：同 checkCandidates —— 次数列常带括号说明（`3 / 3（信条 6 是它的前身）`），
    // 原先要求数字后直接是 `|`，这类行会被静默跳过。GROWTH 里已有一条（半成品优先 3/3）中招，
    // 只因状态写着「已落地」才没造成漏报；换个状态就漏了。
    const m = ln.match(/^\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|\s*[*]*\s*(\d+)\s*\/\s*(\d+)\s*\**[^|]*\|\s*([^|]+?)\s*\|\s*$/)
    if (!m) continue
    const theme = m[1].replace(/\*/g, '').trim()
    if (!theme || theme === '主题' || /^:?-+/.test(theme)) continue
    scanned += 1
    const count = Number(m[3])
    const days = Number(m[4])
    const status = m[5].replace(/\*/g, '').trim()
    // 2026-11-09 主人要求：到闸门当次结算，别攒。「待判断」本身就是没结算。
    if (/待判断/.test(status)) {
      due += 1
      warn('成长闸门', GROWTH_FILE, i + 1, `「${theme}」挂着「待判断」—— 到闸门要当次结算：改（写 ✅ 已落地）或写「先不动」+ 理由 + 放行条件；别攒（2026-11-09 他要求）`)
      continue
    }
    if (count >= 3 && days >= 2 && !/已判断|已评估|已提请|已处理|先不动|已演化|已落地|已内化/.test(status)) {
      due += 1
      warn('成长闸门', GROWTH_FILE, i + 1, `「${theme}」已成熟（${count} 次 / ${days} 天）—— 可自主演化；改不改自己判断，改了就记日志`)
    }
  }
  if (due === 0 && process.env.AUDIT_VERBOSE) console.log(`  ✅ [成长闸门] 读到 ${scanned} 行，没有到成熟度未处理的主题`)
}

/**
 * 章节指针：文档里写「README 第 X 节」的地方，README 里得真有那一节。
 * 由来（2026-11-09）：一天里把两节台账外移到 README 第二十二、二十三节，随后又回头修了
 * 候选区里指错的那条 —— 章节一重排指针就全烂，而且**不会报错**，只会静默指空。
 * 只认「README(.md) 第 中文数字 节」，认不出的跳过（不猜）。
 */
function checkSectionRefs() {
  const readme = resolve(WORK, '代码', 'dsh-restore', 'README.md')
  if (!existsSync(readme)) return
  const heads = new Set()
  for (const ln of readFileSync(readme, 'utf8').split(/\r?\n/)) {
    const m = ln.match(/^##\s+([一二三四五六七八九十]+)、/)
    if (m) { const n = cnToInt(m[1]); if (n !== null) heads.add(n) }
  }
  if (!heads.size) return
  const maxHead = Math.max(...heads)
  const scan = [resolve(WORK, 'AGENTS.md'), resolve(WORK, '记忆', 'CANDIDATES.md'), resolve(WORK, '记忆', '记忆维护.md'), resolve(WORK, '记忆', '环境事实.md')]
  for (const f of scan) {
    if (!existsSync(f)) continue
    const lines = readFileSync(f, 'utf8').split(/\r?\n/)
    for (let i = 0; i < lines.length; i += 1) {
      for (const m of lines[i].matchAll(/README(?:\.md)?[`」』\s]*第\s*([一二三四五六七八九十]+)\s*节/g)) {
        const n = cnToInt(m[1])
        if (n === null || heads.has(n)) continue
        warn('章节指针', f, i + 1, `写着「README 第${m[1]}节」，README 里没有这一节（现有 1–${maxHead}）`)
      }
    }
  }
}

/** 体积按容差比：20% 以内算正常增长（会话在长、包缓存累积）。 */
const SIZE_ANCHORS = [
  // 2026-11-24：915 → 766。不是我删了东西，是 dsh-runtimes 自己从 392 掉到 259
  // （11-05 还量到过 479）。旧值 915 时 ±20% 是 732–1098，766 已经在边缘上晃，
  // 再缩一点就会报「漂移」——报出来还以为是异常。锚点跟着现测值走。
  { id: 'moved-dsh', path: 'Z:/dsh-home/_moved/dsh', expect: 766 },
  { id: 'moved-uv', path: 'Z:/dsh-home/_moved/uv-cache', expect: 5155 }, // 实测量到 5155，原写 5075 差 1.6%
]

function checkDrift() {
  console.log('=== 漂移检测（文档声称 vs 盘上实测）===')
  for (const d of DRIFTS) {
    let got
    try { got = d.actual() } catch (e) { got = `读取失败: ${e.message}` }
    const withinTol = typeof d.expect === 'number' && d.tolerance != null
      && typeof got === 'number' && Math.abs(got - d.expect) <= d.tolerance
    // 下限型锚点（2026-11-25 加）：只关心「别掉下去」，不关心涨到多少
    const byMin = typeof d.min === 'number' && typeof got === 'number' && got >= d.min
    if (got === d.expect || withinTol || byMin) {
      // 全绿不打扰：正常模式下不宣告通过，只有对不上才进 warn 队列
      if (process.env.AUDIT_VERBOSE) console.log(`  ✅ [${d.id}] ${d.claim}`)
    } else {
      // 失败项交给末尾的统一输出，避免同一件事打两遍
      warn('漂移', '锚点', 0, `${d.id}: 声称「${d.expect ?? `≥${d.min}`}」，实测「${got}」 —— 先查是不是真被清空，再改文档`)
    }
  }
  for (const s of SIZE_ANCHORS) {
    const mb = dirSizeMB(s.path)
    const delta = Math.abs(mb - s.expect) / s.expect
    if (delta <= 0.2) {
      if (process.env.AUDIT_VERBOSE) console.log(`  ✅ [${s.id}] 声称 ${s.expect} MB，实测 ${mb.toFixed(0)} MB（±20% 容差）`)
    } else {
      warn('漂移', '锚点', 0, `${s.id}: 声称 ${s.expect} MB，实测 ${mb.toFixed(0)} MB（超 20% 容差）`)
    }
  }
}

// ---------------------------------------------------------------- 张力检查（文档声明 vs 代码常量）
/**
 * 张力层：文档里写死的「数字」和代码里真正的常量对账。
 *
 * 由来（2026-11-11 那次「自话」里翻到两条现场，2026-11-12 落地）：
 *   AGENTS 说「超 48 小时归档」而代码是 2 小时；口癖清单说 76 次而实际 115 次。
 *   两次都是「文档自己骗自己」—— 靠回忆抓不到，靠体检也抓不到，因为体检只查路径和编号。
 *   当时我写的是「记在这儿，不动手」，因为缺的不是概念，是一个会自动去对账的东西。
 *
 * 锚点只钉「文档明说了、代码里也有」的数字，宁少勿多：声明被误删/改写会报一次，
 * 那是提醒我回来看一眼锚点，不是崩溃。**对不上就改文档，别改脚本** —— 脚本是
 * 「现在真在跑的规则」，文档是「我以为在跑的规则」。口径有分歧时，脏的是后者。
 */
/**
 * 一个锚点可以声明**多处文档位置**（2026-11-24 加，原先只能一条一个文档）。
 *
 * 由来：同一个常量常常同时写在 AGENTS、记忆维护、build-board 里。旧写法只能拆成
 * 几条重复条目（`agents-ceiling` / `maint-ceiling` / `board-ceiling` 其实是同一个
 * `AGENTS_CEILING`），加一个常量要记住同步加几条、改一处名字要改好几处 —— 漏一处
 * 就等于有一份文档永远不校验，而它看起来还在「守着」。
 *
 * 现在 `sites` 一锚多址：`code()` 只算一次，每个位置单独校验、单独报错，报错带文档名。
 * 旧写法（`doc` + `re` 单条）仍然兼容，别急着全改。
 */
const DOC_ANCHORS = [
  { id: 'ceiling', what: '天花板', code: () => AGENTS_CEILING, sites: [
    { doc: 'AGENTS.md', re: /本文件 \*\*([\d,]+) 字符\*\*/ },
    { doc: '记忆/记忆维护.md', re: /\*\*([\d,]+) 字符（2026-11-05 定 30k/ },
  ] },
  { id: 'target', what: '80% 目标', code: () => AGENTS_TARGET, sites: [
    { doc: 'AGENTS.md', re: /压到 80%（([\d,]+)）/ },
    { doc: '记忆/记忆维护.md', re: /压到 80%（([\d,]+) 字符）/ },
  ] },
  { id: 'agents-warn', doc: 'AGENTS.md', re: /超 ([\d,]+) 就自己看/, code: () => AGENTS_WARN, what: '提醒线' },
  { id: 'archive-ttl', doc: '记忆/记忆维护.md', re: /归档动作每 (\d+) 小时跑一次/, code: () => ARCHIVE_TTL / 3600e3, what: '归档周期（小时）' },
  { id: 'active-guard', doc: '记忆/记忆维护.md', re: /(\d+) 小时保护线/, code: () => ACTIVE_GUARD / 3600e3, what: '保护线（小时）' },
  { id: 'tidy-ttl', doc: '记忆/记忆维护.md', re: /超 (\d+) 天没提交/, code: () => TIDY_TTL / 86400e3, what: '整理提醒（天）' },
  { id: 'board', what: '观星台·文件上限 / 总上限', code: () => AGENTS_CEILING, sites: [
    { doc: '代码/dsh-restore/scripts/build-board.mjs', re: /\bceiling:\s*(\d+)/ },
    { doc: '代码/dsh-restore/scripts/build-board.mjs', re: /agentsCeiling:\s*(\d+)/ },
  ] },
  // 2026-11-25 晚加：遗忘曲线参数（今天一天漂了三次，全靠肉眼抓）
  { id: 'decay-T0', what: '衰减 T 基数', code: () => DECAY_T0, sites: [
    { doc: '记忆/记忆点.md', re: /T = 365·\(([\d.]+) \+ [\d.]+·S\)/ },
  ] },
  { id: 'decay-TK', what: '衰减 T 斜率', code: () => DECAY_TK, sites: [
    { doc: '记忆/记忆点.md', re: /T = 365·\([\d.]+ \+ ([\d.]+)·S\)/ },
  ] },
  { id: 'decay-r', what: '衰减保底 r', code: () => DECAY_R, sites: [
    { doc: '记忆/记忆点.md', re: /`r = ([\d.]+)`/ },
  ] },
]

function checkTension() {
  let ok = 0
  let total = 0
  const bad = []
  for (const a of DOC_ANCHORS) {
    // 兼容旧写法：没写 sites 就当「这一个锚点只有一个位点」
    const sites = a.sites ?? [{ doc: a.doc, re: a.re }]
    const codeVal = a.code() // 同一锚点只算一次：一个常量可能被好几份文档同时声明
    const label = `${a.id}（${a.what}）`
    for (const s of sites) {
      total += 1
      const name = s.doc.replace(/^.*[\\/]/, '')
      const file = resolve(WORK, s.doc)
      if (!existsSync(file)) {
        bad.push(`  ${name}  [张力] ${label}：锚点指向的文档不存在 —— 路径改了？更新锚点`)
        continue
      }
      const m = readFileSync(file, 'utf8').match(s.re)
      if (!m) {
        bad.push(`  ${name}  [张力] ${label}：文档里找不到这条声明 —— 被改写了？更新锚点，或把数字写回去`)
        continue
      }
      const docVal = Number(m[1].replace(/,/g, ''))
      if (!Number.isFinite(docVal)) {
        bad.push(`  ${name}  [张力] ${label}：文档里「${m[1]}」解析不成数字`)
        continue
      }
      if (docVal !== codeVal) {
        bad.push(`  ${name}  [张力] ${label}：文档说 ${docVal}，代码是 ${codeVal} —— 改文档，别改脚本（脚本是现在真在跑的规则）`)
      } else {
        ok += 1
        if (process.env.AUDIT_VERBOSE) console.log(`  ✅ [${a.id}] ${name}: ${docVal} == 代码 ${codeVal}`)
      }
    }
  }
  if (bad.length) {
    console.log('\n=== 张力检查（文档声明 vs 代码常量）===')
    for (const l of bad) console.log(l)
  } else if (process.env.AUDIT_VERBOSE) {
    console.log(`\n=== 张力检查 ===  ${ok}/${total} 个文档位点对得上（${DOC_ANCHORS.length} 个锚点）`)
  }
  return bad.length
}

// ---------------------------------------------------------------- 根目录布局
/**
 * 根目录只留约定内的条目（2026-11-12 加）。
 *
 * 由来：11-12 根目录冒出一个乱码文件夹「涓存椂」，是我自己的 `_bench.ps1` 没 BOM 造的，
 * 藏了 18 小时没人发现 —— 因为没有任何检查看「根目录该有什么」。AGENTS 的
 * 「### 工作区目录结构」表早就写了规矩，只是没机制。
 *
 * 白名单来源：AGENTS.md 那张表（`Z:\work` 根只留 AGENTS.md / README.md / git 文件，
 * 其他一切进分类目录）。**改目录结构时同步改这里**，否则会误报一次。
 */
const ROOT_WHITELIST = new Set([
  'AGENTS.md', 'README.md', '.git', '.gitattributes', '.gitignore',
  // 2026-12-26：工作区按形态全面重组（C）后的根目录：内容区五块 + 台账在根
  '插件', '代码', '作品', '素材', '作品台账.md',
  '个人文档', '临时', '备份', '记忆', '运维',
  // 2026-11-27：绿色工具库（7-Zip / FFmpeg / smartmontools）。已进 AGENTS 目录表。
  '工具',
  // 2026-12-18：dsh-image-gen 第三方生图插件的输出目录（saveToWorkspace 默认把它建在工作区根）
  'dsh-image-gen',
  // 2026-11-26：凭证目录（B 站/抖音 cookies）。必须放根、必须在 .gitignore 里，
  // 因为它要显眼到「不会顺手拷走」，塞进 项目/ 反而容易被当成普通素材复制出去。
  '.secrets',
  // 2026-12-07：视觉模型路由插件的运行目录（artifacts + .vision-run-* 临时帧），插件自己建在根上，
  // 不是我放的 —— 加白名单，同时在 .gitignore 里挡掉。
  '.dsh-vision-router',
  // 2026-11-27：登录态统一入口（4 个浏览器 profile 的 junction，不是数据本体）。
  // 放根是为了「一处看全」，真数据在 代码/browser 与 fanqie-dl；台账见 记忆/登录态台账.md。
  '.profiles',
])

function checkRootLayout() {
  let names
  try { names = readdirSync(WORK) } catch { return }
  const extra = names.filter((n) => !ROOT_WHITELIST.has(n))
  if (extra.length) {
    warn('布局', '根目录', 0, `出现约定外的条目：${extra.join(' / ')} —— 根只留 AGENTS/README/台账/git + 形态分类目录（插件 代码 作品 素材 个人文档 记忆 工具 运维 备份 临时）；新东西按形态进分类目录或 临时/（白名单在 memory-audit.mjs 的 ROOT_WHITELIST）`)
  } else if (process.env.AUDIT_VERBOSE) {
    console.log(`  ✅ [布局] 根目录 ${names.length} 项，都在约定内`)
  }
}

// ---------------------------------------------------------------- 可达性（检查器的输入还在吗）
/**
 * 2026-11-24 加，照 plumbline 的 `src/reachability.mjs`。
 *
 * 它原话：一个注册了、逻辑也对的检测器，如果没有任何东西喂它要读的字段，
 * 它就**完全不能开火** —— 而从不工作的检测器里报出来的「干净」，跟能工作的
 * 检测器报的「干净」长得一模一样。
 *
 * 我这里对应的毛病更土：好几道闸门的开头是 `if (!existsSync(文件)) return`，
 * 文件被改名或挪走，那道检查就永久静默 —— 报告里看不出来，还以为它在守。
 * 所以这里显式列出「每道检查需要什么输入」，探一遍，不可达就说话。
 *
 * 依赖表刻意放在**这个独立位置**，不写进各检查函数里 —— 让检查自己宣布自己
 * 可达，就等于没有声明（跟 plumbline 那个「守卫拿 registry 比 registry」同型）。
 */
const REACHABILITY = [
  { id: '候选闸门', file: '记忆/CANDIDATES.md', section: /^##\s*待验证/m, rows: /^\|\s*`/m, what: '「## 待验证」下的表格行' },
  { id: '成长闸门', file: '代码/douyin/GROWTH.md', section: /^##\s*主题计数/m, rows: /^\|\s*\S.*\d+\s*\/\s*\d+/m, what: '「## 主题计数」下的「N / M」行' },
  { id: '章节指针', file: '代码/dsh-restore/README.md', section: /^##\s+[一二三四五六七八九十]+、/m, what: 'README 的「第 X 节」编号标题' },
]

function checkReachability() {
  let n = 0
  for (const r of REACHABILITY) {
    const p = resolve(WORK, r.file)
    const name = r.file.replace(/^.*[\\/]/, '')
    if (!existsSync(p)) {
      warn('可达性', r.file, 0, `${r.id}：${name} 不存在 —— 这道检查会静默跳过，别把「没报」当成「没问题」`)
      continue
    }
    const txt = readFileSync(p, 'utf8')
    if (r.section && !r.section.test(txt)) {
      warn('可达性', r.file, 0, `${r.id}：${name} 里找不到小节（${r.what}）—— 检查读不到内容`)
      continue
    }
    if (r.rows && !r.rows.test(txt)) {
      warn('可达性', r.file, 0, `${r.id}：${name} 里没有可解析的行（${r.what}）—— 检查跑了但什么都吃不到`)
      continue
    }
    n += 1
  }
  if (n === REACHABILITY.length && process.env.AUDIT_VERBOSE) {
    console.log(`  ✅ [可达性] ${n} 道闸门的输入都还在`)
  }
}

// ---------------------------------------------------------------- 主流程
function audit(file) {
  if (!existsSync(file)) {
    err('文件', file, 0, '记忆文件不存在')
    return
  }
  const raw = readFileSync(file, 'utf8')
  const lines = raw.split(/\r?\n/)

  if (raw.includes('\r\n')) {
    warn('格式', file, 0, '含 CRLF 换行（git diff 会整片变红）')
  }
  if (raw.charCodeAt(0) === 0xfeff) {
    warn('格式', file, 0, '带 UTF-8 BOM')
  }
  if (!raw.endsWith('\n')) {
    warn('格式', file, lines.length, '文件末尾没有换行')
  }

  if (onlyPaths) {
    checkPaths(file, lines)
    checkCommands(file, lines)
    return
  }
  checkNumbering(file, lines)
  checkStaleMarks(file, lines)
  checkPaths(file, lines)
  checkCommands(file, lines)
  checkSectionSize(file, lines)
  if (file.endsWith('AGENTS.md')) checkCeiling(file, raw.length)
  info('体量', file, 0, `${lines.length} 行 / ${(raw.length / 1024).toFixed(1)} KB`)
}

if (onlyDrift) {
  checkDrift()
  // 2026-11-24：`--drift` 只跑漂移 + 张力，**不执行候选闸门 / 成长闸门**。
  // 今晚我拿 `--drift` 当「全绿」看，还奇怪闸门计数怎么没打印 —— 它本来就没跑。
  if (process.env.AUDIT_VERBOSE) console.log('  ℹ️  --drift 不含候选闸门 / 成长闸门（那两道只在完整跑时执行）')
} else {
  for (const f of targets) audit(f)
  if (!onlyPaths) { checkReachability(); checkCandidates(); checkGrowthGate(); checkSectionRefs(); checkRootLayout() }
}

// ---------------------------------------------------------------- 输出
const MARK = { err: '❌', warn: '⚠️ ', info: 'ℹ️ ' }
function dump(list, label) {
  if (!list.length) return
  console.log(`\n${label} (${list.length})`)
  for (const it of list) {
    const name = it.file.replace(/^.*[\\/]/, '')
    console.log(`  ${name.padEnd(12)} ${it.line ? `L${it.line}` : '   '}  [${it.check}] ${it.msg}`)
  }
}
console.log('=== 记忆文件体检 ===')
dump(errors, '❌ 必须修')
dump(warns, '⚠️  需要判断')
if (process.env.AUDIT_VERBOSE) dump(infos, 'ℹ️  统计')
else {
  console.log(`\nℹ️  统计 (${infos.length} 条，设 AUDIT_VERBOSE=1 全部显示)`)
  for (const it of infos) console.log(`  [${it.check}] ${it.msg}`)
}

if (errors.length || warns.length) console.log(`\n结论：${errors.length} 个硬问题，${warns.length} 个待判断`)
else if (process.env.AUDIT_VERBOSE) console.log('\n全部通过')

// ---------------------------------------------------------------- 例行维护（借体检触发）
// 用户要求（2026-11-04）：每次跑体检时看一眼时间，超过一两天就归档没归档的会话、
// 并提醒整理记忆库。不依赖常驻定时器 —— 体检本来就跑得勤，拿它当触发点最省。
const HOUSE_STATE = resolve(HERE, '..', '.housekeeping.json')
const SESS_WS = join(SESSION_LIVE_ROOT, '--Z-work--')
const ARCH_WS = join(ARCHIVE_ROOT, '--Z-work--')
const ARCHIVE_TTL = 48 * 3600e3 // 48 小时做一次归档
const TIDY_TTL = 3 * 24 * 3600e3 // 3 天没提交就提醒整理（2026-11-04 用户从 7 天改短）
// 2026-11-14 主人发现「前几天会话不见了」，根因就是这里原来是 2 小时：
// 11-12、11-13 的六场聊完过了 2 小时就被例行维护搬进归档库，列表里直接消失。
// 2 小时不是「保护线」，是「保鲜期」。改成 7 天 —— 最近一周的会话一直留在列表里。
// 2026-11-25 主人定：**三天以上**才归档（原 7 天；当天先试过 24 小时，随后改成 3 天）。
// 三天内动过 = 还在用的会话，绝不碰；正在聊的会话 mtime 是当下，永远碰不到。
const ACTIVE_GUARD = 72 * 3600e3

function readState() {
  try {
    return JSON.parse(readFileSync(HOUSE_STATE, 'utf8'))
  } catch {
    return {}
  }
}
function saveState(o) {
  try {
    // 2026-12-17：非原子写改成 tmp + rename（坏文件会让例行维护重跑/状态错乱）
    const tmp = HOUSE_STATE + '.tmp-' + process.pid
    writeFileSync(tmp, JSON.stringify(o, null, 2) + '\n', 'utf8')
    renameSync(tmp, HOUSE_STATE)
  } catch (e) {
    console.error('⚠️ .housekeeping.json 写入失败：' + (e?.message || e))
  }
}

/** 待收尾队列（2026-12-23 闸门）：到期但没有手写/自动稿的会话不搬、不补占位，写这里交给摘要 worker / 人工 */
const PENDING_FILE = join(DSH_HOME, 'archive-pending.json')

function archiveStaleSessions(now) {
  if (!existsSync(SESS_WS)) return { moved: [], skipped: 0, autoNamed: [], pending: [] }
  const archived = existsSync(ARCH_WS) ? new Set(readdirSync(ARCH_WS)) : new Set()
  const moved = []
  const autoNamed = []
  const pending = []
  let skipped = 0
  let skippedWhite = 0
  let skippedActive = 0
  const keep = readKeep()
  for (const name of readdirSync(SESS_WS)) {
    if (archived.has(name)) continue
    // 2026-12-13 主人要求：白名单里的会话永远不搬（手动 archive 同口径）
    if (isKept(name, keep)) {
      skipped++
      skippedWhite++
      continue
    }
    const dir = join(SESS_WS, name)
    // 2026-11-11 修：子代理会话目录是纯 UUID、不带 `session-` 前缀，
    // 原来按前缀过滤会把它们永久留在活跃目录里。改为「有会话文件就认」。
    if (!existsSync(join(dir, 'session.v4.jsonl.zstd'))) continue
    let mt = 0
    try {
      mt = statSync(join(dir, 'session.v4.jsonl.zstd')).mtimeMs
    } catch {
      try {
        mt = statSync(dir).mtimeMs
      } catch {
        continue
      }
    }
    // ⚠️ 2026-11-25 修（主人截图抓到）：判断「多久没动」必须用**最后提问时间**，不是文件 mtime。
    // 11-24 晚搬会话（改 header 的 cwd）把整个文件重压了一遍，11-17~11-20 的老会话
    // mtime 全被刷成 11-24 —— 保护线从此失效，5 天、7 天前聊完的会话一直赖在列表里。
    // 侧栏显示的「N 天」也是拿索引里的 lastPromptAt 算的，两边对齐才不会各算各的。
    const lastActive = lastPromptMs(name) ?? mt
    // 2026-11-25 主人定：门槛统一「三天以上」，命名与否不再分档
    // （原来已命名的只留 30 分钟保护 —— 等于刚聊完就搬，11-14 那种「列表里没了」的翻版，撤掉）
    const sum = readSummary(dir, name)
    if (now - lastActive < ACTIVE_GUARD) {
      skipped++
      skippedActive++
      continue
    }
    // 2026-12-23 闸门（主人：「把补个占位再搬改成没手写总结就不搬、点名待收尾，做成后台批量收尾」）：
    // 到期但没有「手写」或「带 autoSource 有内容的自动稿」→ 不补占位、不搬，进 archive-pending.json，
    // 由摘要 worker / 主会话补完再搬。旧的 autoSummarize 兜底不再在归档路径上调用。
    const kind = summaryKind(sum)
    if (kind === 'none' || kind === 'placeholder') {
      const sid = name.replace(/^session-/, '').slice(0, 8)
      pending.push({ name, id: sid, title: sum.title || '', kind, ageHours: Math.round((now - lastActive) / 3600e3) })
      skipped++
      continue
    }
    const dst = join(ARCH_WS, name)
    if (existsSync(dst)) continue
    try {
      mkdirSync(ARCH_WS, { recursive: true })
      renameSync(dir, dst)
      moved.push(name.replace(/^session-/, '').slice(0, 8))
    } catch {
      // 文件被占用就下次再说，不重试
    }
  }
  if (moved.length) {
    // 2026-11-11 修：原来跑的是 list（只打印），index.md 不会更新 ——
    // 结果例行归档 14 场后，归档库的索引还停在 11-08。改成 index 重建，再 list 打印。
    spawnSync(process.execPath, [resolve(HERE, 'session-archive.mjs'), 'index'], { stdio: 'ignore' })
    spawnSync(process.execPath, [resolve(HERE, 'session-archive.mjs'), 'list'], { stdio: 'ignore' })
  }
  // 队列每次例行维护重写：补完的自动消失
  try {
    writeFileSync(PENDING_FILE, JSON.stringify({ updatedAt: new Date(now).toISOString(), note: '到期但无有效总结（手写或带 autoSource 的自动稿）——不搬，待补', items: pending }, null, 2) + '\n', 'utf8')
  } catch {}
  return { moved, skipped, skippedWhite, skippedActive, autoNamed, pending }
}

function gitLastCommitMs() {
  const r = spawnSync('git', ['-C', WORK, 'log', '-1', '--format=%ct'], { encoding: 'utf8' })
  const t = parseInt((r.stdout ?? '').trim(), 10)
  return Number.isFinite(t) ? t * 1000 : 0
}

function housekeeping(force) {
  const now = Date.now()
  const st = readState()
  const lines = []

  // 2026-12-17 修：lastArchiveAt 非法（NaN）时原来 !last 与 now-last>TTL 都为 false，
  // 例行归档会永久跳过。改成 Number.isFinite 校验，无效当 0 处理。
  const parsedLast = st.lastArchiveAt ? new Date(st.lastArchiveAt).getTime() : 0
  const last = Number.isFinite(parsedLast) ? parsedLast : 0
  if (force || !last || now - last > ARCHIVE_TTL) {
    const { moved, skipped, skippedWhite, skippedActive, autoNamed, pending } = archiveStaleSessions(now)
    st.lastArchiveAt = new Date(now).toISOString()
    saveState(st)
    if (moved.length) lines.push(`📦 归档 ${moved.length} 场：${moved.join(', ')}`)
    else if (process.env.AUDIT_VERBOSE) lines.push('📦 会话归档：没有到期的')
    if (skipped) lines.push(`    跳过 ${skipped} 场（白名单 ${skippedWhite ?? 0} 场，三天内活跃/总结校验不过 ${skippedActive ?? 0} 场）`)
    if (autoNamed.length) {
      lines.push(
        `✎ ${autoNamed.length} 场归档前没有手写总结，自动补了占位：${autoNamed.join(', ')}`,
        `   回头补：node 代码/dsh-restore/scripts/session-summary.mjs <前缀> "命名" "总结"（用 --pending 查还有哪些）`,
      )
    }
    if (pending && pending.length) {
      lines.push(`⏳ ${pending.length} 场到期但没收尾（不搬，已写 ~/.dsh/archive-pending.json，待摘要 worker / 手写补）：${pending.map((x) => x.id).join(', ')}`)
    }
  } else if (process.env.AUDIT_VERBOSE) {
    lines.push(`📦 会话归档：${((now - last) / 3600e3).toFixed(1)} 小时前刚做过`)
  }

  const tidyAt = gitLastCommitMs()
  if (tidyAt) {
    // TIDY_FAKE_DAYS 只用于验证提醒逻辑（模拟「已经过了 N 天」），正常不要设
    const fake = process.env.TIDY_FAKE_DAYS
    const days = fake ? Number(fake) : (now - tidyAt) / 86400e3
    const tag = fake ? '（模拟）' : ''
    if (days > TIDY_TTL / 86400e3) {
      lines.push(`🧹 记忆库 ${days.toFixed(1)} 天没提交${tag} —— 该整理了（体检 → 扫候选 → 降温 → commit）`)
    } else if (process.env.AUDIT_VERBOSE) {
      lines.push(`🧹 记忆库：${days.toFixed(1)} 天前有提交${tag}`)
    }
  }

  if (lines.length) console.log('\n=== 例行维护 ===')
  // 记录「上次完整体检」的时间戳：AGENTS.md「开工先看时间」那条靠它做比较。
  // 拿「每轮必读」替代宿主定时器 —— schedule_create 只投回原会话，撑不起跨会话纪律。
  st.lastAuditAt = new Date(now).toISOString()
  saveState(st)
  if (process.env.AUDIT_VERBOSE) console.log(`  ⏱  上次完整体检 → ${st.lastAuditAt}`)

  for (const l of lines) console.log('  ' + l)
}

const tensionBad = onlyPaths ? 0 : checkTension()
if (!onlyPaths && !onlyDrift) housekeeping(args.includes('--house'))

process.exit(errors.length || tensionBad ? 1 : 0)
