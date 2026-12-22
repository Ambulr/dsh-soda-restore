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
 * 用法：node version-audit.mjs [--json]
 * 退出码：0 = 全部一致；1 = 有对不上的（selfcheck 会把它标红）
 */
import { existsSync, readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'

const WORK = WORK_ROOT
const JSON_OUT = process.argv.includes('--json')

const ledgerPath = `${WORK}\\项目\\作品台账.md`
if (!existsSync(ledgerPath)) {
  console.log('❌ 找不到作品台账：' + ledgerPath)
  process.exit(1)
}

const rows = []
let section = ''
for (const line of readFileSync(ledgerPath, 'utf8').split(/\r?\n/)) {
  if (/^## /.test(line)) { section = line.replace(/^## /, '').trim(); continue }
  if (!line.trim().startsWith('|')) continue
  const c = line.split('|').slice(1, -1).map((s) => s.trim())
  if (c.length < 6) continue
  if (c[0] === '作品' || /^:?-{3,}/.test(c[0])) continue
  rows.push({ section, name: c[0], version: c[2], updated: c[3], store: c[5] })
}

const norm = (s) => (s || '').replace(/（[^）]*）/g, '').replace(/\([^)]*\)/g, '').trim()

/**
 * 观星台图谱的 KG_TABLE 也算一处（2026-12-07 加）。
 * 由头：升到 1.7.1 时图谱里 dsh-restore 还挂着 1.5.5，三处对账却全绿 —— 因为压根没查它。
 * 现在把 kg.js 里的版本也捞出来比，掉版本当场报。
 */
const kgPath = `${WORK}\\项目\\已成型\\dsh-restore\\scripts\\kg.js`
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
if (!rows.length) parseProblems.push('台账里一行作品都没解析出来（表格格式变了？）')
if (Object.keys(kgVersions).length === 0) parseProblems.push('kg.js 里一条 KG_TABLE 都没解析出来（格式变了？）')
let gitOk = true
try { gitOk = execFileSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: WORK, encoding: 'utf8' }).trim() === 'true' } catch { gitOk = false }
if (!gitOk) parseProblems.push('git 不可用（所有目录都取不到日期）')

function storeDir(store) {
  const m = store.match(/`(已成型|在研|其他)\/([^`]+)`/)
  if (!m) return null
  const rel = `${m[1]}/${m[2].replace(/\/+$/, '')}`
  return { rel, abs: `${WORK}\\项目\\${rel.replace(/\//g, '\\')}` }
}

/**
 * 该目录最后一次「内容」提交。
 *
 * ⚠️ 必须排除 `作品卡.md` 本身（2026-11-30 第一次跑就撞上自指）：
 * 作品卡是台账的镜像，不是作品内容。只改作品卡的那次提交如果算进来，
 * git 日期就永远比台账新一天 —— 这台账自己就没法收敛。
 *
 * ⚠️ 也排除 `_*.mjs`（2026-12-10 加）：番茄上传脚本和起 Edge 的临时脚本曾被误放进
 * `已成型/browser/`（_edit_*.mjs、_boot.mjs），每次重传都把 browser 的「最近更新」顶到当天。
 * 它们是一次性工具、不是作品内容；已挪去 `在研/拆件人/scripts/upload/`，
 * 这里排掉历史残留，否则移动提交（删除）还会再触达一次。
 *
 * ⚠️ 也排除 `scripts/kg.js`（2026-12-12 加）：kg.js 是观星台的图谱数据，拆件人每出一章版本号就变，
 * 就得去改 kg.js 里那一行 —— 于是 dsh-restore 的「最近更新」被小说写作顶到当天、台账被迫跟着 bump
 * （12-11 一天两次：1.16.0 → 1.16.1 → 1.16.2）。它是数据不是内容，排除后只有真改 dsh-restore 代码才动日期。
 *
 * ⚠️ 2026-12-23 加 DATA_EXCLUDES（1.24.1）：tieba-ops 的 12-21/12-22 营业轮次只写了
 * GROWTH.md / logs/ / 语料/ / 临时/，被下一个会话的全局 wrap-up（8f15f2a0）一并扫进 git 后，
 * 该目录的 git 日期变成 12-23，而代码版本还是 0.9.0、台账 12-20 —— 被误报「git 比台账新」。
 * 这些是营业运行产物不是作品内容；tieba 的「最近更新」只认代码 / 配置 / 文档 / 测试的提交。
 */
const DATA_EXCLUDES = {
  '项目/在研/tieba': ['GROWTH.md', 'logs', '语料', '临时'],
}

function lastCommit(dir) {
  const p = dir.replace(/\\/g, '/')
  const rel = p.replace(WORK.replace(/\\/g, '/').replace(/\/+$/, '') + '/', '')
  const extra = (DATA_EXCLUDES[rel] || []).map((x) => ':(exclude)' + p + '/' + x)
  try {
    return execFileSync('git', ['log', '-1', '--format=%ad', '--date=short', '--', p, ':(exclude)' + p + '/作品卡.md', ':(exclude,glob)' + p + '/_*.mjs', ':(exclude)' + p + '/scripts/kg.js', ...extra], {
      cwd: WORK, encoding: 'utf8',
    }).trim()
  } catch {
    return ''
  }
}

const result = []
for (const r of rows) {
  const sd = storeDir(r.store)
  const rec = { name: r.name, section: r.section, ledgerVersion: r.version, ledgerUpdated: r.updated, status: 'OK' }
  if (!sd) { rec.note = '存放列未解析'; rec.status = '无法解析'; result.push(rec); continue }
  rec.dir = sd.rel
  rec.gitDate = lastCommit(sd.abs)
  const cardPath = sd.abs + '\\作品卡.md'
  if (existsSync(cardPath)) {
    const t = readFileSync(cardPath, 'utf8')
    // 2026-12-17：作品卡两种写法都认（表格 | 版本 | x | 和列表 - 版本：x）
    const v = t.match(/\|\s*版本\s*\|\s*([^|\r\n]+)\|/) || t.match(/^\s*[-*]?\s*\*{0,2}版本\*{0,2}\s*[:：]\s*(.+)$/m)
    const u = t.match(/\|\s*最近更新\s*\|\s*([^|\r\n]+)\|/) || t.match(/^\s*[-*]?\s*\*{0,2}最近更新\*{0,2}\s*[:：]\s*(.+)$/m)
    rec.cardVersion = v ? v[1].trim() : ''
    rec.cardUpdated = u ? u[1].trim() : ''
  } else { rec.note = '无作品卡'; }

  const problems = []
  // 2026-12-17：图谱里的名字可能带说明（如 'douyin 脚本'），按前缀兜底对一次
  const kgKey = kgVersions[r.name] ? r.name
    : Object.keys(kgVersions).find((k) => k.startsWith(r.name + ' ') || r.name.startsWith(k + ' ')) || ''
  rec.kgVersion = kgKey ? kgVersions[kgKey] : ''
  if (!rec.cardVersion) problems.push('缺版本卡版本/无作品卡')
  if (!rec.cardUpdated) problems.push('缺作品卡最近更新')
  if (!rec.kgVersion) problems.push('图谱里没有这条')
  if (!rec.gitDate) rec.note = (rec.note ? rec.note + '；' : '') + '未纳入 git 跟踪'
  if (rec.cardVersion && norm(rec.cardVersion) !== norm(rec.ledgerVersion)) problems.push('版本不一致')
  if (rec.cardUpdated && rec.cardUpdated !== rec.ledgerUpdated) problems.push('日期不一致')
  if (rec.gitDate && rec.gitDate > rec.ledgerUpdated) problems.push('git 比台账新')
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
