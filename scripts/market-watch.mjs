#!/usr/bin/env node
/**
 * market-watch.mjs — 社区插件市场的审核进度提醒（2026-12-05）
 *
 * 由头：主人要求「会话开始检测时间超过 6 小时查一下审核进度」，先给了三个方案，
 * 他选了 A：挂进现有开工机制（selfcheck 每轮开工都跑），不新增定时任务。
 *
 * 用法：
 *   node 项目/已成型/dsh-restore/scripts/market-watch.mjs            # 该不该去看（超 6h 打 ⏰ 提醒）
 *   node 项目/已成型/dsh-restore/scripts/market-watch.mjs --query    # 拉一遍 GitHub 上的真实状态
 *   node 项目/已成型/dsh-restore/scripts/market-watch.mjs --stamp    # 看过了，把时间戳更新到现在
 *   node 项目/已成型/dsh-restore/scripts/market-watch.mjs --add 21283 awesome-dsh-plugin/awesome-dsh-plugin "Ambulr/dsh-soda-todo-nag"
 *   node 项目/已成型/dsh-restore/scripts/market-watch.mjs --remove 21283
 *
 * 状态文件：项目/已成型/dsh-restore/.market-watch.json
 * 退出码恒为 0 —— 这条只负责提醒，不阻塞 selfcheck。
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const STATE = join(HERE, '..', '.market-watch.json')
const EVERY_HOURS = 6

function load() {
  if (!existsSync(STATE)) return { lastCheckedAt: null, everyHours: EVERY_HOURS, items: [] }
  try {
    const j = JSON.parse(readFileSync(STATE, 'utf8'))
    return { everyHours: EVERY_HOURS, items: [], ...j }
  } catch {
    return { lastCheckedAt: null, everyHours: EVERY_HOURS, items: [] }
  }
}

function save(state) {
  writeFileSync(STATE, JSON.stringify(state, null, 2) + '\n', 'utf8')
}

function hoursSince(iso) {
  if (!iso) return Infinity
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return Infinity
  return (Date.now() - t) / 36e5
}

function prList(items) {
  return items.map((it) => '#' + it.pr).join('、')
}

/**
 * 2026-12-07：市场雷达（Cloudflare Worker + 本地落盘）这一层。
 *
 * 分工：Worker 在云上每 10 分钟筛一次 PR/CI，radar-pull.mjs 每小时把结果落成
 * `项目/已成型\\dsh-market-radar/状态.json`；这里每轮开工读它 —— 有变化就喊一声，
 * 超过 60 分钟没拉就先顺手拉一次（wrangler 3–5 秒，只在到点时跑）。
 */
function radarCheck() {
  // 2026-12-07：开关统一到插件的配置文件，market-watch 只读它的 marketWatch 字段，
  // 不再自己决定报不报 —— 设置页里关掉，这里就静默。
  const cfgFile = join(process.env.DSH_HOME || join(process.env.USERPROFILE || process.env.HOME || '', '.dsh'), 'dsh-market-radar.json')
  try {
    const cfg = JSON.parse(readFileSync(cfgFile, 'utf8'))
    // 开关关掉就静默
    if (cfg && cfg.marketWatch === false) return
    // 纯本地模式（source=local）：插件自己查 GitHub，云端这条线整个不用跑，
    // 既不触发采集也不消费队列 —— 切模式后这里要跟着停，否则就是白烧 wrangler。
    if (cfg && cfg.source === 'local') return
  } catch { /* 没有配置文件：按默认，不碰云端那条线 */ return }

  const dir = join(HERE, '..', '..', '..', '在研', 'dsh-market-radar')
  const file = join(dir, '状态.json')
  const pull = join(dir, 'scripts', 'radar-pull.mjs')
  if (!existsSync(file)) return

  let doc
  try { doc = JSON.parse(readFileSync(file, 'utf8')) } catch { return }

  const mins = (Date.now() - Date.parse(doc.pulledAt)) / 60000
  if (Number.isFinite(mins) && mins > 60 && existsSync(pull)) {
    try {
      execFileSync(process.execPath, [pull], { stdio: 'inherit', timeout: 180_000 })
      doc = JSON.parse(readFileSync(file, 'utf8'))
    } catch { /* 拉取失败就用手上这份 */ }
  }
  if (doc.error) {
    // 采集挂了要喊，不能静默停摆
    console.log('⚠️ [市场雷达] 采集失败：%s（上次成功：%s）', doc.error, doc.pulledAt)
    return
  }

  // ── 消费待汇报队列 ───────────────────────────────────────────────
  // 采集端只把变化写进 pending；这里和插件谁先看到谁消费。
  // 消费 = 从 pending 摘掉 + 追加进 log（带 reportedBy / reportedAt），
  // 所以同一件事不会被报两遍，历史也留得住。
  const lockFile = file + '.lock'   // 与 radar-pull / 插件共用同一把状态文件锁
  try {
    if (existsSync(lockFile)) {
      const lt = JSON.parse(readFileSync(lockFile, 'utf8'))
      if (Date.now() - Number(lt.at || 0) < 30_000) return   // 别人正在写，这轮让给他
    }
    writeFileSync(lockFile, JSON.stringify({ at: Date.now(), by: 'market-watch' }), 'utf8')
  } catch { /* 锁写不了就算了，概率极低 */ }

  try {
    const pending = Array.isArray(doc.pending) ? doc.pending : []
    if (!pending.length) return

    const taken = pending.length > 20 ? pending.slice() : pending.slice(0, 8)
    const stamp = new Date().toISOString()
    doc.pending = pending.slice(taken.length)
    doc.log = (Array.isArray(doc.log) ? doc.log : [])
      .concat(taken.map((e) => ({ ...e, reportedBy: 'market-watch', reportedAt: stamp })))
      .slice(-200)
    const tmpFile = file + '.tmp'
    writeFileSync(tmpFile, JSON.stringify(doc, null, 2) + '\n', 'utf8')
    renameSync(tmpFile, file)

    console.log('🔔 [市场雷达] %d 条新变化：', taken.length)
    for (const e of taken) {
      const head = e.pr ? '#' + e.pr : (e.repo || '')
      const name = e.what ? '（' + e.what + '）' : ''
      console.log('     %s %s%s　%s', head, e.repo || '', name, describeMarketEvent(e))
    }
    if (doc.pending.length) console.log('     （还有 %d 条排队，下轮再报）', doc.pending.length)
  } finally {
    try { unlinkSync(lockFile) } catch {}
  }
}

/** 把一条事件说成人话；跟插件里 describeEvent 保持一致 */
/** 标题太长会把一条通知撑满屏，截一下 */
function shortTitle(t) {
  const one = String(t || '').replace(/\s+/g, ' ').trim()
  return one.length > 56 ? one.slice(0, 56) + '…' : one
}

function describeMarketEvent(e) {
  const type = e.type || e.kind || ''
  switch (type) {
    case 'merged': return '已合并'
    case 'closed': return '被关闭'
    case 'ci-failure': return 'CI 挂了'
    case 'comment': return e.n ? e.n + ' 条新评论' : '有新评论'
    case 'review': return e.n ? e.n + ' 条新 review' : '有新 review'
    case 'inline-comment': return e.n ? e.n + ' 条行内批注' : '有新行内批注'
    case 'labels': return '标签变了'
    case 'push': return '推了新提交'
    case 'star': {
      const parts = ['star 新增 ' + (e.diff || 1) + ' 个']
      if (e.weekTotal) parts.push('本周累计 ' + e.weekTotal)
      if (e.todayStars) parts.push('今天 ' + e.todayStars)
      return parts.join('，') + '（现在 ' + (e.to || 0) + '）'
    }
    case 'issue': return '新 issue' + (e.title ? '：' + shortTitle(e.title) : '')
    case 'new-pr': return '新 PR' + (e.title ? '：' + shortTitle(e.title) : '')
    default: return type || '有变化'
  }
}

function stamp(state) {
  state.lastCheckedAt = new Date().toISOString()
  save(state)
  console.log('已记：' + state.lastCheckedAt + '（下次提醒在 ' + state.everyHours + ' 小时后）')
}

/** 用 git 凭据管理器里的 GitHub token 直接查 PR */
function query(state) {
  let token = ''
  try {
    const out = execFileSync('git', ['credential', 'fill'], {
      input: 'protocol=https\nhost=github.com\n\n',
      encoding: 'utf8',
    })
    token = (out.match(/^password=(.+)$/m) || [])[1] || ''
  } catch {}
  if (!token) {
    console.log('⏰ 拿不到 GitHub token（git credential fill 失败），只能人工去看')
    return
  }
  const headers = { Authorization: 'Bearer ' + token, 'User-Agent': 'market-watch', Accept: 'application/vnd.github+json' }
  return Promise.all(
    state.items.map(async (it) => {
      const base = 'https://api.github.com/repos/' + it.repo
      try {
        const pr = await fetch(base + '/pulls/' + it.pr, { headers }).then((r) => r.json())
        let checks = '无 CI'
        try {
          const ck = await fetch(base + '/commits/' + pr.head.sha + '/check-runs', { headers }).then((r) => r.json())
          if (ck.total_count) {
            const runs = ck.check_runs.map((c) => c.status + '/' + (c.conclusion || '-'))
            checks = runs.every((s) => s === 'completed/success') ? '✅' : runs.join(',')
          }
        } catch {}
        console.log(
          '#%s  %s  %s  评论 %d  %s  %s',
          it.pr,
          pr.state,
          pr.merged ? 'merged' : pr.mergeable_state || '',
          (pr.comments || 0) + (pr.review_comments || 0),
          checks,
          it.what || '',
        )
        console.log('     ' + pr.html_url)
      } catch (e) {
        console.log('#' + it.pr + ' 查询失败：' + (e && e.message))
      }
    }),
  )
}

const args = process.argv.slice(2)
const state = load()

if (args.includes('--stamp')) {
  stamp(state)
} else if (args.includes('--query')) {
  await query(state)
  console.log('（看完记得跑 --stamp）')
} else if (args.includes('--add')) {
  const [, pr, repo, what] = args
  if (!pr || !repo) {
    console.log('用法：--add <pr编号> <owner/repo> ["说明"]')
    process.exit(0)
  }
  state.items = state.items.filter((it) => String(it.pr) !== String(pr))
  state.items.push({ pr: Number(pr), repo, what: what || '' })
  save(state)
  console.log('已加：#' + pr + '（' + repo + '）')
} else if (args.includes('--remove')) {
  const pr = args[1]
  state.items = state.items.filter((it) => String(it.pr) !== String(pr))
  save(state)
  console.log('已移除：#' + pr)
} else if (!state.items.length) {
  console.log('没有在跟的 PR（用 --add 加一条）')
} else {
  radarCheck()
  const h = hoursSince(state.lastCheckedAt)
  if (h >= state.everyHours) {
    console.log(
      '⏰ [市场关注] 距上次检查 %s：%d 个 PR 待看（%s）→ node 项目/已成型/dsh-restore/scripts/market-watch.mjs --query，看完 --stamp',
      h === Infinity ? '从未查过' : h.toFixed(1) + 'h',
      state.items.length,
      prList(state.items),
    )
  } else {
    console.log('距上次检查 ' + h.toFixed(1) + 'h，%dh 内已查过（%d 个 PR 在跟）', state.everyHours, state.items.length)
  }
}
