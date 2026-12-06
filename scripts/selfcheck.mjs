#!/usr/bin/env node
/**
 * selfcheck.mjs — 自检总入口（2026-11-11）
 *
 * 由头：主人问「自检程序能不能合并」。
 * 结论是**合并入口，不合并代码** —— 每个检查程序各管一件事，出问题好定位；
 * 但我不该记住要跑几个，所以给一个命令跑全套、汇总一段结论。
 *
 * 用法：
 *   node 项目/已成型/dsh-restore/scripts/selfcheck.mjs          # 全套（含口癖扫描，要解压会话，慢几秒）
 *   node 项目/已成型/dsh-restore/scripts/selfcheck.mjs --fast   # 快速（跳过口癖），pre-commit 用这个
 *   node 项目/已成型/dsh-restore/scripts/selfcheck.mjs --quiet  # 只报失败项
 * 退出码：0 = 全过，1 = 有需要看的
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const WORK = (process.env.SODA_WORK || process.cwd())
const NODE = process.execPath
const FAST = process.argv.includes('--fast')
const FULL = process.argv.includes('--full')   // 2026-12-07：语法检查改成增量，--full 强制全量
const QUIET = process.argv.includes('--quiet')

const steps = [
  { name: '记忆文件体检', script: 'memory-audit.mjs', fast: true },
  { name: '脚本编码', script: 'check-encoding.mjs', fast: true },
  { name: '脚本语法', builtin: 'syntax', fast: true },
  // 2026-11-29 加：11-27 搬目录之后，代码里写死的旧路径在两天内连爆三处
  // （douyin 52 处、毕设 13 个 import、douyin-panel 启动提示）。判据只看父目录在不在。
  { name: '硬编码路径', script: 'path-audit.mjs', fast: true },
  // 2026-11-30 加：改了代码却忘更作品卡 / 台账，版本号就停在旧值。
  // 判据用台账自己写的「最近更新取该目录最后一次 git 提交」，三处对账。
  { name: '版本对账', script: 'version-audit.mjs', fast: true },
  // 2026-12-05 加：社区插件市场的 PR 审核进度。主人要求「会话开始检测时间超过 6 小时查一下」，
  // 选了挂进开工机制这条路 —— 不新增定时任务，靠每轮开工的 selfcheck 提醒。
  // 恒退出 0，只在超 6 小时时打印 ⏰ 行，不阻塞。
  { name: '市场关注', script: 'market-watch.mjs', fast: true },
  { name: '口癖扫描', script: 'scan-slop.mjs', args: ['--dist'], fast: false },
]

function run(cmd, args) {
  const r = spawnSync(cmd, args, { cwd: WORK, encoding: 'utf8' })
  return { code: r.status ?? 1, out: (r.stdout || '') + (r.stderr || '') }
}

/** 语法检查：把项目里所有 .mjs/.js 过一遍 `node --check`（跳过 node_modules / 浏览器 profile） */
const SYNTAX_CACHE = join(HERE, '..', '.syntax-cache.json')
function syntaxCheck() {
  const bad = []
  const roots = ['项目', '运维', '临时']
  const skip = /node_modules|\\profile|\\profile-ling|\.git|观星台/
  let cache = {}
  if (!FULL && existsSync(SYNTAX_CACHE)) {
    try { cache = JSON.parse(readFileSync(SYNTAX_CACHE, 'utf8')) } catch { cache = {} }
  }
  const next = {}
  let count = 0, skipped = 0
  const walk = (dir) => {
    let entries
    try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const e of entries) {
      const p = join(dir, e.name)
      if (e.isDirectory()) { if (!skip.test(p)) walk(p); continue }
      if (!/\.(mjs|js)$/.test(e.name)) continue
      count += 1
      let mtime = 0
      try { mtime = statSync(p).mtimeMs } catch { continue }
      if (cache[p] === mtime) { next[p] = mtime; skipped += 1; continue }
      const r = spawnSync(NODE, ['--check', p], { encoding: 'utf8' })
      if (r.status !== 0) bad.push({ p, err: (r.stderr || '').split('\n').find((l) => /Error|error/.test(l)) || '' })
      next[p] = mtime
    }
  }
  for (const r of roots) { const p = join(WORK, r); if (existsSync(p)) walk(p) }
  try { writeFileSync(SYNTAX_CACHE, JSON.stringify(next)) } catch { /* 只读目录就跳过 */ }
  return { count, skipped, bad }
}

const results = []
for (const s of steps) {
  if (FAST && !s.fast) { results.push({ ...s, code: 0, out: '（--fast 已跳过）', skipped: true }); continue }
  if (s.builtin === 'syntax') {
    const { count, skipped, bad } = syntaxCheck()
    const out = bad.length
      ? bad.map((b) => `❌ ${b.p.replace(WORK + '\\', '')}\n   ${b.err}`).join('\n')
      : `✅ ${count} 个脚本语法全过（本轮机检 ${count - skipped}，缓存命中 ${skipped}）`
    results.push({ ...s, code: bad.length ? 1 : 0, out })
    continue
  }
  const r = run(NODE, [join(HERE, s.script), ...(s.args || [])])
  results.push({ ...s, code: r.code, out: r.out.trim() })
}

console.log('=== 自检总览 ===')
let failed = 0
for (const r of results) {
  if (r.skipped) { console.log(`⏭  ${r.name}：${r.out}`); continue }
  if (r.code === 0) {
    // 提醒类输出（比如市场关注到点该查了）不管 QUIET 都显示 —— 它本来就是要被看到的。
    const remind = r.out.split('\n').filter((l) => l.startsWith('⏰'))
    if (remind.length) { console.log(remind.join('\n')); continue }
    // 2026-11-12：只报「通过」会把「需要判断」的 warn 一起藏掉（比如根目录乱放、布局异常）。
    // 体检脚本的汇总行带条数，这里揪出来显示，但不算失败。
    const m = r.out.match(/需要判断 \((\d+)\)/)
    if (m && Number(m[1]) > 0) {
      console.log(`⚠️  ${r.name}：${m[1]} 条待判断（细节：node scripts/memory-audit.mjs）`)
    } else if (!QUIET) {
      console.log(`✅ ${r.name}`)
    }
  } else {
    failed += 1
    console.log(`\n❌ ${r.name}`)
    console.log(r.out.split('\n').map((l) => '   ' + l).join('\n'))
  }
}
console.log(`\n${failed === 0 ? '全部通过' : `${failed} 项需要看`}`)
process.exit(failed === 0 ? 0 : 1)
