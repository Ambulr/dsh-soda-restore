#!/usr/bin/env node
import { WORK as WORK_ROOT } from './lib/paths.mjs'
/**
 * selfcheck.mjs — 自检总入口（2026-11-11）
 *
 * 由头：主人问「自检程序能不能合并」。
 * 结论是**合并入口，不合并代码** —— 每个检查程序各管一件事，出问题好定位；
 * 但我不该记住要跑几个，所以给一个命令跑全套、汇总一段结论。
 *
 * 用法：
 *   node 代码/dsh-restore/scripts/selfcheck.mjs          # 全套（含口癖扫描，要解压会话，慢几秒）
 *   node 代码/dsh-restore/scripts/selfcheck.mjs --fast   # 快速（跳过口癖），pre-commit 用这个
 *   node 代码/dsh-restore/scripts/selfcheck.mjs --quiet  # 只报失败项
 * 退出码：0 = 全过，1 = 有需要看的
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const WORK = WORK_ROOT
const NODE = process.execPath
const FAST = process.argv.includes('--fast')
const FULL = process.argv.includes('--full')   // 2026-12-07：语法检查改成增量，--full 强制全量
const QUIET = process.argv.includes('--quiet')

const steps = [
  { name: '记忆文件体检', script: 'memory-audit.mjs', fast: true },
  // 2026-12-17 加：记忆正文指纹账本（借小曦 memory-ledger 思路）。
  // 改了 AGENTS.md / 记忆/*.md 要 accept --reason，不然这里红（changed / lost 退出 1）；新文件只提醒。
  { name: '记忆正文账本', script: 'memory-ledger.mjs', args: ['verify'], fast: true },
  // 2026-12-17 加：账本自测（临时目录 13 项，不碰真账本）。检查器自己得能被相信。
  { name: '记忆账本自测', script: 'memory-ledger.mjs', args: ['selftest'], fast: true },
  // 2026-12-17 加：每轮注入字数观测（AGENTS.md 是每轮注入，记忆原料按需读）；写 注入字数.log，恒退出 0。
  { name: '注入字数', script: 'inject-budget.mjs', fast: true },
  // 2026-12-17 加：补丁重放验收（从 .bak 重放到临时副本跟线上逐字节 diff）、
  // 备份恢复演练（30 天内跑过就跳过）、只读评估采集（写 eval/ 一天一份）、QQ 作用域核对。
  { name: '补丁重放', script: 'patch-audit.mjs', fast: true },
  { name: '备份演练', script: 'backup-drill.mjs', fast: true },
  { name: '评估采集', script: 'eval-collect.mjs', fast: true },
  { name: 'QQ 作用域', script: '../../../插件/在用/dsh-qq-public-preset/verify-scope.mjs', fast: true },
  { name: '脚本编码', script: 'check-encoding.mjs', fast: true },
  { name: '脚本语法', builtin: 'syntax', fast: true },
  // 2026-11-29 加：11-27 搬目录之后，代码里写死的旧路径在两天内连爆三处
  // （douyin 52 处、毕设 13 个 import、douyin-panel 启动提示）。判据只看父目录在不在。
  { name: '硬编码路径', script: 'path-audit.mjs', fast: true },
  // 2026-11-30 加：改了代码却忘更作品卡 / 台账，版本号就停在旧值。
  // 判据用台账自己写的「最近更新取该目录最后一次 git 提交」，三处对账。
  { name: '版本对账', script: 'version-audit.mjs', fast: true },
  // 2026-12-07 加：发布仓版本落后。dsh-soda-restore 停在 1.5.1、作品已经 1.7.2 两周没人发现；
  // 判据：台账里带 github.com/Ambulr/<repo> 的行 → Z:\publish\<repo> 读版本，不一致就报。
  { name: '发布仓对账', script: 'publish-audit.mjs', fast: true },
  // 2026-12-07 加：检查器自己还活着没 —— 造坏文件断言「该报的确实报了」（12 条，2.2 秒）。
  // 之前只在「动过体检脚本」时手动跑，等于指望人记得；它比大多数检查还便宜，直接每轮跑。
  { name: '检查器自检', script: 'verify-checks.mjs', fast: true, exclusive: true },
  // 2026-12-05 加：社区插件市场的 PR 审核进度。主人要求「会话开始检测时间超过 6 小时查一下」，
  // 选了挂进开工机制这条路 —— 不新增定时任务，靠每轮开工的 selfcheck 提醒。
  // 恒退出 0，只在超 6 小时时打印 ⏰ 行，不阻塞。
  { name: '市场关注', script: 'market-watch.mjs', fast: true },
  // 2026-12-07 加：空转体检。`session-5b2b8cb9` 那场空转 2 小时（259 步 / 803 次「执行。」）
  // 是主人自己看见才叫停的；这个检查让下次能提前报出来。只扫最近 1 天、恒退出 0，
  // 已报过的轮次不重复吵（状态在 `.spin-audit.json`）。
  { name: '空转体检', script: 'spin-audit.mjs', fast: true },
  { name: '口癖扫描', script: 'scan-slop.mjs', args: ['--dist'], fast: false },
]

/**
 * 跑一个检查脚本（异步，方便并行）。
 * 2026-12-07：顺序跑 4.8s 里有大半是等在单个检查上，改并行收集输出。
 */
function run(cmd, args) {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { cwd: WORK })
    let out = ''
    p.stdout.on('data', (d) => { out += d })
    p.stderr.on('data', (d) => { out += d })
    p.on('error', (e) => resolve({ code: 1, out: out + String(e) }))
    p.on('close', (code) => resolve({ code: code ?? 1, out }))
  })
}

/**
 * 语法检查：把项目里所有 .mjs/.js 过一遍 `node --check`（跳过 node_modules / 浏览器 profile）。
 *
 * 2026-12-07 改成**增量**：每轮开工都要跑它，但全量 400+ 个文件、每个起一次 node 进程，
 * 实测吃掉 15 秒 —— 是 selfcheck --fast 里最大的一块，而绝大多数文件根本没动。
 * 现在按 mtime 缓存（`.syntax-cache.json`），只查新增/改过的；`--full` 强制全量。
 */
const SYNTAX_CACHE = join(HERE, '..', '.syntax-cache.json')
function syntaxCheck() {
  const bad = []
  const roots = ['插件', '代码', '作品', '个人文档', '运维', '临时']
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
  try { writeFileSync(SYNTAX_CACHE, JSON.stringify(next)) } catch { /* 只读目录就跳过写缓存 */ }
  return { count, skipped, bad }
}

const results = new Array(steps.length)
async function execOne(s, i) {
  if (FAST && !s.fast) { results[i] = { ...s, code: 0, out: '（--fast 已跳过）', skipped: true }; return }
  if (s.builtin === 'syntax') {
    const { count, skipped, bad } = syntaxCheck()
    const out = bad.length
      ? bad.map((b) => `❌ ${b.p.replace(WORK + '\\', '')}\n   ${b.err}`).join('\n')
      : `✅ ${count} 个脚本语法全过（本轮机检 ${count - skipped}，缓存命中 ${skipped}）`
    results[i] = { ...s, code: bad.length ? 1 : 0, out }
    return
  }
  const r = await run(NODE, [join(HERE, s.script), ...(s.args || [])])
  results[i] = { ...s, code: r.code, out: r.out.trim() }
}
// 分三轮：
//   A 只读检查并行（memory-audit / 编码 / 路径 / 版本 / 发布仓 / 市场 / 口癖）
//   B 语法（增量，内部起子进程；放在 A 之后，避免和 A 抢 CPU）
//   C verify-checks **独占** —— 它会真的把 memory-audit.mjs 改成坏版本再还原，
//     跟别的检查同时跑会让它们读到变异文件（假数据），所以必须最后单独跑
const indexed = steps.map((s, i) => ({ s, i }))
const readonly = indexed.filter((x) => !x.s.exclusive && x.s.builtin !== 'syntax')
const syntaxStep = indexed.filter((x) => x.s.builtin === 'syntax')
const exclusive = indexed.filter((x) => x.s.exclusive)
await Promise.all(readonly.map((x) => execOne(x.s, x.i)))
for (const x of syntaxStep) await execOne(x.s, x.i)
for (const x of exclusive) await execOne(x.s, x.i)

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
      // 2026-12-07：以前只报条数、不报内容，等于「有 3 条自己去看」——
      // 实际上大多数人不会去看。现在直接把警告行带出来（最多 6 行）。
      console.log(`⚠️  ${r.name}：${m[1]} 条待判断`)
      r.out.split('\n').filter((l) => l.trim().startsWith('⚠️')).slice(0, 6)
        .forEach((l) => console.log('   ' + l.trim().replace(/^⚠️\s*/, '')))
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
