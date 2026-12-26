#!/usr/bin/env node
import { WORK as WORK_ROOT } from './lib/paths.mjs'
/**
 * version-audit.mjs — 作品版本对账（2026-11-30）
 *
 * 由头：主人问「更新 skill 那些成果有记录版本号同步更新吗」。
 * 查下来 jd / jd-lookup 升了代码，作品卡与台账还停在 1.0.0；
 * 另外 douyin-panel / browser / dsh-restore / todo-nag / 拆件人 也有同样的滞后。
 *
 * 判据（《作品台账》规则第 12 条）：**最近更新取该目录最后一次 git 提交**。
 * 所以对三处：台账表格 / 各作品目录的 作品卡.md / git log -1。
 *
 * 「版本」列允许带括号说明（如 `1.0.0（skill 内容 v3）`），比较时去掉括号。
 *
 * 2026-12-26：工作区按形态全面重组（C）后适配：
 *   - 台账搬到 Z:\work\作品台账.md，主表按「插件 · 在用 / 插件 · 已归档 / 代码 / 作品」分节，
 *     列变成 作品 | 状态 | 形态 | 版本 | 最近更新 | 发布状态 | 存放 | 一句话；「存放」写相对 Z:\work 的路径。
 *   - 只审有作品卡的主表四节；「研究报告（已交付）」「环境、素材与第三方」不对版本。
 *   - **搬家提交不算内容更新**：git 日期先取新路径上第一条非「工作区按形态全面重组（C」的提交；
 *     如果新路径只有搬家提交，就按 lib/moved-20261226.mjs 的对照表回到旧路径取最后一次内容提交。
 *     不这么做的话，几十件作品的「最近更新」会被搬家当天一次刷成 12-26。
 *
 * 用法：node version-audit.mjs [--json]
 * 退出码：0 = 全部一致；1 = 有对不上的（selfcheck 会把它标红）
 */
import { existsSync, readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { MOVED_FROM, REORG_MARK } from './lib/moved-20261226.mjs'

const WORK = WORK_ROOT
const JSON_OUT = process.argv.includes('--json')

const ledgerPath = `${WORK}\\作品台账.md`
if (!existsSync(ledgerPath)) {
  console.log('❌ 找不到作品台账：' + ledgerPath)
  process.exit(1)
}

const AUDITED = new Set(['插件 · 在用', '插件 · 已归档', '代码', '作品'])
const rows = []
let section = ''
for (const line of readFileSync(ledgerPath, 'utf8').split(/\r?\n/)) {
  if (/^## /.test(line)) { section = line.replace(/^## /, '').trim(); continue }
  if (!AUDITED.has(section)) continue
  if (!line.trim().startsWith('|')) continue
  let c = line.split('|')
  if (c[0].trim() === '') c.shift()
  if (c.length && c[c.length - 1].trim() === '') c.pop()
  c = c.map((s) => s.trim())
  if (c.length < 8) continue
  if (c[0] === '作品' || /^:?-{3,}/.test(c[0])) continue
  rows.push({ section, name: c[0], status: c[1], version: c[3], updated: c[4], store: c[6] })
}

const norm = (s) => (s || '').replace(/（[^）]*）/g, '').replace(/\([^)]*\)/g, '').trim()

/**
 * 状态主词（2026-12-26 加，v2.0 全量自检 04）：台账「状态」列与作品卡「成型状态」对账用。
 * 两边措辞可以不同（「已成型 · 已验证」/「在研 · 立项未开工」），只比主状态：
 * 已归档 / 已成型 / 在研（立项也算在研）。都认不出 → ''（按不一致报，别静默放过）。
 */
function statusMain(s) {
  const t = (s || '').replace(/\*\*/g, '').trim()
  if (!t) return ''
  for (const k of ['已归档', '已成型', '在研', '立项']) {
    if (t.includes(k)) return k === '立项' ? '在研' : k
  }
  return ''
}

/** 该目录是否被 git 跟踪（2026-12-26：gitDate 为空时用它区分「未纳入库」与「回溯失败」） */
function isTracked(rel) {
  try {
    const out = execFileSync('git', ['ls-files', '--', rel], { cwd: WORK, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 })
    return out.trim().length > 0
  } catch { return false }
}

/**
 * 观星台图谱的 KG_TABLE 也算一处（2026-12-07 加）。
 * 由头：升到 1.7.1 时图谱里 dsh-restore 还挂着 1.5.5，三处对账却全绿 —— 因为压根没查它。
 * 现在把 kg.js 里的版本也捞出来比，掉版本当场报。
 */
const kgPath = `${WORK}\\代码\\dsh-restore\\scripts\\kg.js`
const kgVersions = {}
if (existsSync(kgPath)) {
  for (const line of readFileSync(kgPath, 'utf8').split(/\r?\n/)) {
    if (!line.trim().startsWith("['")) continue
    const nm = line.match(/^\s*\['[^']+', '([^']+)'/)
    const vm = line.match(/'([^']*)', (\d+), '([^']*)'/)
    if (nm && vm) kgVersions[nm[1]] = vm[3]
  }
}
// 2026-12-17：静默跳过 = 假绿。台账一行没解析出来 / 图谱一条没解析出来都要报
const parseProblems = []
if (!rows.length) parseProblems.push('台账主表一行作品都没解析出来（表格格式变了？）')
if (Object.keys(kgVersions).length === 0) parseProblems.push('kg.js 里一条 KG_TABLE 都没解析出来（格式变了？）')
let gitOk = true
try { gitOk = execFileSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: WORK, encoding: 'utf8' }).trim() === 'true' } catch { gitOk = false }
if (!gitOk) parseProblems.push('git 不可用（所有目录都取不到日期）')

/** 台账「存放」列 → 相对 Z:\work 的路径（新树只认 插件 / 代码 / 作品 / 素材 开头） */
function storeDir(store) {
  const m = store.match(/`([^`]+)`/)
  if (!m) return null
  const rel = m[1].replace(/\\/g, '/').replace(/\/+$/, '')
  if (!/^(插件|代码|作品|素材)\//.test(rel)) return null
  return { rel, abs: `${WORK}\\${rel.replace(/\//g, '\\')}` }
}

/**
 * 该目录最后一次「内容」提交。
 *
 * ⚠️ 必须排除 `作品卡.md` 本身（2026-11-30 第一次跑就撞上自指）：
 * 作品卡是台账的镜像，不是作品内容。
 *
 * ⚠️ 也排除 `_*.mjs`（2026-12-10 加）：番茄上传脚本和起 Edge 的临时脚本曾被误放进 browser。
 *
 * ⚠️ 也排除 `scripts/kg.js`（2026-12-12 加）：kg.js 是观星台的图谱数据，拆件人每出一章版本号就变，
 * 就得去改 kg.js 里那一行 —— 它是数据不是内容，排除后只有真改 dsh-restore 代码才动日期。
 *
 * ⚠️ 2026-12-23 加 DATA_EXCLUDES（1.24.1）：tieba-ops 的营业轮次只写了
 * GROWTH.md / logs/ / 语料/ / 临时/，这些是营业运行产物不是作品内容。
 *
 * ⚠️ 2026-12-26 加搬家回溯：见文件头。
 */
const DATA_EXCLUDES = {
  '插件/在用/tieba': ['GROWTH.md', 'logs', '语料', '临时'],
}

function lastContentAt(absDir, relKey) {
  const p = absDir.replace(/\\/g, '/')
  const extra = (DATA_EXCLUDES[relKey] || []).map((x) => ':(exclude)' + p + '/' + x)
  const pathspec = [p, ':(exclude)' + p + '/作品卡.md', ':(exclude,glob)' + p + '/_*.mjs', ':(exclude)' + p + '/scripts/kg.js', ...extra]
  let out
  try {
    out = execFileSync('git', ['log', '--format=%H%x09%ad%x09%s', '--date=short', '--', ...pathspec], { cwd: WORK, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
  } catch {
    return ''
  }
  // 跳过结构重组的提交（不算内容更新）
  const hit = out.split(/\r?\n/).filter(Boolean).map((l) => l.split('\t')).find((c) => !(c[2] || '').includes(REORG_MARK))
  return hit ? hit[1] : ''
}

function lastCommit(rel, abs) {
  const cur = lastContentAt(abs, rel)
  if (cur) return cur
  // 2026-12-26：递归回溯 + visited 防环（以后第二次搬家：新→第一次新→原始，追得到底）
  const seen = new Set([rel])
  let oldRel = MOVED_FROM[rel]
  while (oldRel && !seen.has(oldRel)) {
    seen.add(oldRel)
    const oldAbs = `${WORK}\\${oldRel.replace(/\//g, '\\')}`
    // 旧路径在盘上多半已不在，但 git log 认历史 pathspec —— 不能先 existsSync
    const d = lastContentAt(oldAbs, rel)
    if (d) return d
    oldRel = MOVED_FROM[oldRel]
  }
  return ''
}

const result = []
for (const r of rows) {
  const sd = storeDir(r.store)
  const rec = { name: r.name, section: r.section, ledgerVersion: r.version, ledgerUpdated: r.updated, status: 'OK' }
  if (!sd) { rec.note = '存放列未解析'; rec.status = '无法解析'; result.push(rec); continue }
  rec.dir = sd.rel
  if (!existsSync(sd.abs)) { rec.note = '目录不存在'; rec.status = '目录不存在'; result.push(rec); continue }
  rec.gitDate = lastCommit(sd.rel, sd.abs)
  const cardPath = sd.abs + '\\作品卡.md'
  if (existsSync(cardPath)) {
    const t = readFileSync(cardPath, 'utf8')
    // 2026-12-17：作品卡两种写法都认（表格 | 版本 | x | 和列表 - 版本：x）
    const v = t.match(/\|\s*版本\s*\|\s*([^|\r\n]+)\|/) || t.match(/^\s*[-*]?\s*\*{0,2}版本\*{0,2}\s*[:：]\s*(.+)$/m)
    const u = t.match(/\|\s*最近更新\s*\|\s*([^|\r\n]+)\|/) || t.match(/^\s*[-*]?\s*\*{0,2}最近更新\*{0,2}\s*[:：]\s*(.+)$/m)
    rec.cardVersion = v ? v[1].trim() : ''
    rec.cardUpdated = u ? u[1].trim() : ''
    // 2026-12-26（04）：作品卡「成型状态」也纳入对账（台账 12-26 新加的「状态」列原来没人查）
    // 三种写法都认：表格「成型状态」、表格「状态」（market-radar）、列表「- **状态**：」（tieba / epz）
    const st = t.match(/\|\s*成型状态\s*\|\s*([^|\r\n]+)\|/) || t.match(/\|\s*状态\s*\|\s*([^|\r\n]+)\|/) || t.match(/^\s*[-*]?\s*\*{0,2}(?:成型状态|状态)\*{0,2}\s*[:：]\s*(.+)$/m)
    rec.cardStatus = st ? st[1].trim() : ''
  } else { rec.note = '无作品卡'; }

  const problems = []
  // 2026-12-17：图谱里的名字可能带说明（如 'douyin 脚本'），按前缀兜底对一次
  const kgKey = kgVersions[r.name] ? r.name
    : Object.keys(kgVersions).find((k) => k.startsWith(r.name + ' ') || r.name.startsWith(k + ' ')) || ''
  rec.kgVersion = kgKey ? kgVersions[kgKey] : ''
  if (!rec.cardVersion) problems.push('缺版本卡版本/无作品卡')
  if (!rec.cardUpdated) problems.push('缺作品卡最近更新')
  if (!rec.kgVersion) problems.push('图谱里没有这条')
  if (!rec.cardStatus) problems.push('缺作品卡成型状态')
  else if (statusMain(rec.cardStatus) !== statusMain(r.status)) problems.push(`状态不一致（台账「${statusMain(r.status) || r.status}」/ 卡「${statusMain(rec.cardStatus) || rec.cardStatus}」）`)
  if (!rec.gitDate) {
    // 2026-12-26（06）：gitDate 为空不再静默 OK —— 未纳入 git 的目录（fanqie-dl 整目录被 ignore）才记 note 放过；
    // 明明被跟踪却回溯不到内容提交 → 报出来（搬家表漏项 / topics 排除错）。
    if (isTracked(sd.rel)) problems.push('回溯不到内容提交（搬家表漏项？）')
    rec.note = (rec.note ? rec.note + '；' : '') + '未纳入 git 跟踪'
  }
  if (rec.cardVersion && norm(rec.cardVersion) !== norm(rec.ledgerVersion)) problems.push('版本不一致')
  if (rec.cardUpdated && rec.cardUpdated !== rec.ledgerUpdated) problems.push('日期不一致')
  // 2026-12-26（05）：日期改成双向严格 —— 台账/卡晚于最后一次内容提交也报（以前只报「git 比台账新」，
  // douyin-panel / memory-seed 只改了作品卡却把日期写成当天，静默通过）。
  if (rec.gitDate && rec.gitDate !== rec.ledgerUpdated) problems.push(rec.gitDate > rec.ledgerUpdated ? 'git 比台账新' : '台账/卡比 git 新（最近更新应是最后一次内容提交）')
  if (rec.kgVersion && norm(rec.kgVersion) !== norm(rec.ledgerVersion)) problems.push('图谱版本 ' + rec.kgVersion)
  if (problems.length) rec.status = problems.join(' / ')
  result.push(rec)
}

const bad = result.filter((r) => r.status !== 'OK')
for (const p of parseProblems) console.log('❌ ' + p)

if (JSON_OUT) {
  console.log(JSON.stringify({ total: result.length, bad: bad.length, rows: result }, null, 2))
} else if (bad.length === 0) {
  console.log(`✅ ${result.length} 行：台账 / 作品卡 / 图谱 / git 四处版本全部一致`)
} else {
  console.log(`❌ ${result.length} 行里 ${bad.length} 行对不上：`)
  for (const r of bad) {
    console.log(`  [${r.status}] ${r.name}（${r.dir || r.note}）`)
    console.log(`     台账 v${r.ledgerVersion} ${r.ledgerUpdated} | 卡片 v${r.cardVersion || '?'} ${r.cardUpdated || '?'} | 图谱 v${r.kgVersion || '—'} | git ${r.gitDate || '?'}`)
  }
  console.log('\n修法：把《作品台账》与作品目录里的 `作品卡.md` 的版本 / 最近更新对齐到 git 最后一次提交。')
}

process.exit(bad.length || parseProblems.length ? 1 : 0)
