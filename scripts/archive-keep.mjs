import { DSH_HOME } from './lib/paths.mjs'
/**
 * 归档白名单 —— 列在里面的会话永远不搬走。
 *
 * 2026-12-13 主人要求：QQ 渠道常用的几个会话不想被 72 小时门槛搬进归档库。
 *
 * 白名单是**用户数据**，不进仓库：`~/.dsh/session-archive-keep.json`
 *   { "keep": ["session-f14ac579", "session-b2158fad"] }
 *
 * 匹配口径和 `matchSessions` 一致：会话目录名「包含」白名单里的某一项即可，
 * 所以写 8 位短前缀也能命中，写全名最保险。
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export const KEEP_FILE = join(DSH_HOME, 'session-archive-keep.json')

export function readKeep() {
  try {
    const j = JSON.parse(readFileSync(KEEP_FILE, 'utf8'))
    return Array.isArray(j?.keep)
      ? j.keep.filter((x) => typeof x === 'string' && x.trim())
      : []
  } catch {
    return []
  }
}

/** 去重、去空后写回；返回落盘后的清单。 */
export function writeKeep(list) {
  const clean = [...new Set(list.map((x) => String(x).trim()).filter(Boolean))]
  mkdirSync(dirname(KEEP_FILE), { recursive: true })
  writeFileSync(KEEP_FILE, JSON.stringify({ keep: clean }, null, 2) + '\n', 'utf8')
  return clean
}

export function isKept(name, keep = readKeep()) {
  return keep.some((p) => name.includes(p))
}
