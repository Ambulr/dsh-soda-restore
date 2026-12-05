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
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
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
  const h = hoursSince(state.lastCheckedAt)
  if (h >= state.everyHours) {
    console.log(
      '⏰ [市场关注] 距上次检查 %s：%d 个 PR 待看（%s）→ node scripts/market-watch.mjs --query，看完 --stamp',
      h === Infinity ? '从未查过' : h.toFixed(1) + 'h',
      state.items.length,
      prList(state.items),
    )
  } else {
    console.log('距上次检查 ' + h.toFixed(1) + 'h，%dh 内已查过（%d 个 PR 在跟）', state.everyHours, state.items.length)
  }
}
