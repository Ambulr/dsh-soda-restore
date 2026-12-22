#!/usr/bin/env node
import { WORK as WORK_ROOT } from './lib/paths.mjs'
/**
 * publish-audit.mjs — 发布仓版本对账（2026-12-07）
 *
 * 由头：主人问「restore 和 memory-seed 的 GitHub 要不要跟市场做关联」，
 * 一查发现 `Z:\publish\dsh-soda-restore` 停在 1.5.1，作品已经 1.7.2 ——
 * 两个大版本的改动没推上去，而观星台、台账、version-audit 都看不出来（它们只管本地）。
 *
 * 判据：台账里「发布状态」带 `github.com/Ambulr/<repo>` 的行 → 对 `Z:\publish\<repo>` 读版本：
 *   - `package.json` 的 version（有就取）
 *   - 否则 `CHANGELOG.md` 顶部「当前 **x.y.z**」
 *   - 否则 README 里「版本：x.y.z」
 * 与台账版本比，不一致就报「发布仓落后 / 超前」。
 *
 * 用法：node publish-audit.mjs [--json]
 * 退出码：0 = 全部对齐；1 = 有对不上的
 */
import { existsSync, readFileSync } from 'node:fs'

const WORK = WORK_ROOT
const PUBLISH = process.env.SODA_PUBLISH || 'Z:\\publish'
const JSON_OUT = process.argv.includes('--json')

const ledgerPath = `${WORK}\\项目\\作品台账.md`
if (!existsSync(ledgerPath)) {
  console.log('❌ 找不到作品台账：' + ledgerPath)
  process.exit(1)
}

const norm = (s) => (s || '').replace(/（[^）]*）/g, '').replace(/\([^)]*\)/g, '').trim()

// 台账：作品名 / 版本 / 发布状态（含 GitHub 地址）
const rows = []
for (const line of readFileSync(ledgerPath, 'utf8').split(/\r?\n/)) {
  if (!line.trim().startsWith('|')) continue
  const c = line.split('|').slice(1, -1).map((s) => s.trim())
  if (c.length < 5) continue
  if (c[0] === '作品' || /^:?-{3,}/.test(c[0])) continue
  const name = c[0].replace(/\*\*/g, '').trim()
  const m = c[4].match(/github\.com\/Ambulr\/([A-Za-z0-9._-]+)/)
  if (!m) continue
  rows.push({ name, version: c[2], repo: m[1] })
}

/** 读发布仓里的版本号：package.json → CHANGELOG.md → README */
function publishVersion(dir) {
  const pkg = dir + '\\package.json'
  if (existsSync(pkg)) {
    try {
      return { v: JSON.parse(readFileSync(pkg, 'utf8')).version, src: 'package.json' }
    } catch { /* 落到下一档 */ }
  }
  const log = dir + '\\CHANGELOG.md'
  if (existsSync(log)) {
    const m = readFileSync(log, 'utf8').match(/当前\s*\*\*([\d.]+)\*\*/)
    if (m) return { v: m[1], src: 'CHANGELOG.md' }
  }
  for (const f of ['README.md', 'README.zh.md']) {
    const p = dir + '\\' + f
    if (!existsSync(p)) continue
    const m = readFileSync(p, 'utf8').match(/(?:版本|version)\s*[:：]\s*\*{0,2}([\d.]+)/i)
    if (m) return { v: m[1], src: f }
  }
  return { v: '', src: '' }
}

const result = []
for (const r of rows) {
  const dir = `${PUBLISH}\\${r.repo}`
  const rec = { name: r.name, repo: r.repo, ledgerVersion: r.version, status: 'OK' }
  if (!existsSync(dir)) {
    rec.status = '找不到发布仓 ' + dir
    result.push(rec)
    continue
  }
  const pv = publishVersion(dir)
  rec.publishVersion = pv.v
  rec.publishSource = pv.src
  if (!pv.v) {
    rec.status = '发布仓读不到版本号'
  } else if (norm(pv.v) !== norm(r.version)) {
    rec.status = '发布仓 v' + pv.v + ' ≠ 台账 v' + r.version
  }
  result.push(rec)
}

const bad = result.filter((r) => r.status !== 'OK')

if (JSON_OUT) {
  console.log(JSON.stringify({ total: result.length, bad: bad.length, rows: result }, null, 2))
} else if (bad.length === 0) {
  console.log(`✅ ${result.length} 个已发布仓库：发布仓版本与台账全部一致`)
} else {
  console.log(`❌ ${result.length} 个已发布仓库里 ${bad.length} 个对不上：`)
  for (const r of bad) {
    console.log(`  [${r.status}] ${r.name} → ${r.repo}`)
  }
  console.log('\n修法：把改动同步到 `Z:\\publish\\<repo>`、升版本号、推送，再回填台账 / 作品卡 / 图谱。')
}

process.exit(bad.length === 0 ? 0 : 1)
