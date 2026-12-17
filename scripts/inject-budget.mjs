#!/usr/bin/env node
import { WORK as WORK_ROOT } from './lib/paths.mjs'
/**
 * inject-budget.mjs — 每轮注入字数观测（2026-12-17）
 *
 * 借《小曦项目报告》的注入瘦身（她那边的实测：her 3,169→1,690、fish 4,358→990）。
 * 我们这边真正每轮被宿主塞进上下文的是 **AGENTS.md**（工作区指令）；
 * `记忆/*.md` 是原料层、按需读，不自动注入 —— 这里分开记，别把原料层算进每轮预算。
 *
 * 做法：读 AGENTS.md（字符 / 行 / 字节）与 记忆/*.md（文件数 / 字符），
 * 打印一行并往 `项目/已成型/dsh-restore/注入字数.log` 追加一条（最多留 500 条）。
 * 提醒线 18,000 / 硬顶 20,000 跟 memory-audit 同口径；超线只在这行写出来，不单独报错
 * （硬闸在 memory-audit 的 ceiling，检重复了反而吵）。
 *
 * 用法：node inject-budget.mjs
 * 退出码：恒 0
 */
import { readFileSync, existsSync, readdirSync, statSync, appendFileSync, writeFileSync, renameSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const WORK = WORK_ROOT
const LOG = join(HERE, '..', '注入字数.log')
const WARN = 18000
const CEILING = 20000

function count(text) {
  return { chars: text.length, lines: text.split('\n').length, bytes: Buffer.byteLength(text, 'utf8') }
}

const agentsPath = join(WORK, 'AGENTS.md')
if (!existsSync(agentsPath)) {
  console.log('注入字数：找不到 AGENTS.md')
  process.exit(0)
}
const agents = count(readFileSync(agentsPath, 'utf8'))

const memDir = join(WORK, '记忆')
let memFiles = 0
let memChars = 0
if (existsSync(memDir)) {
  for (const name of readdirSync(memDir)) {
    if (!name.endsWith('.md') || name === 'MEMORY-LOG.md') continue
    try {
      if (!statSync(join(memDir, name)).isFile()) continue
      memChars += readFileSync(join(memDir, name), 'utf8').length
      memFiles += 1
    } catch { /* 读不到就跳过 */ }
  }
}

let flag = ''
if (agents.chars > CEILING) flag = `（超硬顶 ${CEILING}）`
else if (agents.chars > WARN) flag = `（超提醒线 ${WARN}）`

const line = `注入字数：AGENTS.md ${agents.chars} 字符 / ${agents.lines} 行${flag}（提醒线 ${WARN} · 硬顶 ${CEILING}）｜记忆原料 ${memFiles} 个 md 共 ${memChars} 字符（按需读，不计入每轮）`
console.log(line)

try {
  const stamp = new Date().toISOString()
  const entry = `${stamp} | AGENTS ${agents.chars} 字 / ${agents.lines} 行${flag} | 记忆原料 ${memFiles} md / ${memChars} 字`
  // 2026-12-17 修：原来每次把「旧历史 + 新行」整份 append 回去（历史被重复写入，
  // 500 行里只剩 45 条唯一行）。现在只追加新行；超过 500 条才 tmp+rename 重写裁旧。
  const old = existsSync(LOG) ? readFileSync(LOG, 'utf8').split(/\r?\n/).filter(Boolean) : []
  if (old.length + 1 > 500) {
    const next = [...old, entry].slice(-500)
    const tmp = `${LOG}.tmp-${process.pid}`
    writeFileSync(tmp, next.join('\n') + '\n', 'utf8')
    renameSync(tmp, LOG)
  } else {
    appendFileSync(LOG, entry + '\n', 'utf8')
  }
} catch { /* 日志写失败不影响观测输出 */ }
