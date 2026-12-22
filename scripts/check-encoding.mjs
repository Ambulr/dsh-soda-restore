#!/usr/bin/env node
import { WORK } from './lib/paths.mjs'
/**
 * check-encoding.mjs — 脚本文件的编码体检
 *
 * 由来（2026-11-11）：AGENTS.md 里的「.ps1 必须带 BOM」那条被拆到 环境事实.md 之后，
 * 靠我自觉去查是靠不住的。主人说「做一个自动化检查」——那就让它自己会报错。
 *
 * 规则（都是踩过的坑）：
 *   .ps1 含中文却没 BOM  → Windows PowerShell 5.1 按 GBK 读，中文路径/输出全乱码
 *   .cmd/.bat 含中文却是 UTF-8 → cmd.exe 按 936 代码页读，乱码；配纯 LF 行尾更会炸成
 *                                "'l' is not recognized"（2026-11-10 真实事故）
 *   纯 ASCII 的文件不管编码，PS/CMD 都能读。
 *
 * 用法：
 *   node 项目/已成型/dsh-restore/scripts/check-encoding.mjs          # 查整个工作区
 *   node 项目/已成型/dsh-restore/scripts/check-encoding.mjs --fix    # 能给 .ps1 补 BOM 的直接补
 * 退出码：0 = 通过，1 = 有需要修的文件
 */
import fs from 'node:fs'
import path from 'node:path'

// 2026-12-17：--root 缺值 / 目录不存在时直接报错，不再「扫 0 个 ✅」
let ROOT = WORK
if (process.argv.includes('--root')) {
  const i = process.argv.indexOf('--root')
  ROOT = process.argv[i + 1]
  if (!ROOT || ROOT.startsWith('--')) { console.error('用法：check-encoding.mjs [--root <目录>] [--fix]'); process.exit(2) }
}
if (!fs.existsSync(ROOT) || !fs.statSync(ROOT).isDirectory()) {
  console.error(`❌ 目录不存在或不是目录：${ROOT}`)
  process.exit(2)
}
const FIX = process.argv.includes('--fix')

// 2026-11-26：加 .venv —— python 虚拟环境里的 activate.bat 是工具生成的，不该进编码检查
// （加了它之后，装完 ASR 每次 commit 都被这一条卡住）
const SKIP_DIRS = new Set(['node_modules', '.git', '备份', '临时', '_git-install', '.venv'])

function walk(dir, out = []) {
  let entries
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const e of entries) {
    if (e.name === '.git' || SKIP_DIRS.has(e.name)) continue
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (/\.(ps1|cmd|bat)$/i.test(e.name)) out.push(p)
  }
  return out
}

const problems = []
const scanned = walk(ROOT)
if (!scanned.length) {
  console.error(`❌ 在 ${ROOT} 下没有找到 .ps1/.cmd/.bat 文件（路径错了？）`)
  process.exit(1)
}
for (const p of scanned) {
  const b = fs.readFileSync(p)
  const bom = b.length >= 3 && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf
  const text = b.toString('utf8')
  const strictUtf8 = Buffer.from(text, 'utf8').equals(b)
  const hasNonAscii = b.some((x) => x > 127)
  const hasLfOnly = text.includes('\n') && !text.includes('\r\n')
  const rel = path.relative(ROOT, p)
  const ext = path.extname(p).toLowerCase()

  if (!hasNonAscii) continue // 纯 ASCII 不挑编码

  if (ext === '.ps1') {
    if (!(strictUtf8 && bom)) {
      problems.push({ p, rel, why: '含中文的 .ps1 缺 UTF-8 BOM（PS 5.1 会按 GBK 读，乱码）', fixable: strictUtf8 && !bom })
    }
  } else {
    // .cmd / .bat
    // 2026-12-17：带 chcp 65001 的 UTF-8 批处理本就合法，不误拦
    if (strictUtf8 && !/chcp\s+65001/i.test(text)) {
      problems.push({ p, rel, why: '含中文的 .cmd/.bat 是 UTF-8（cmd.exe 按 936 读会乱码）→ 转 GBK，或确认加了 chcp 65001', fixable: false })
    }
    if (hasLfOnly) {
      problems.push({ p, rel, why: '含中文的 .cmd/.bat 是纯 LF 行尾（双击会报 "\'l\' is not recognized"）→ 转 CRLF', fixable: false })
    }
  }
}

if (problems.length === 0) {
  console.log('✅ 脚本编码检查通过（.ps1 带 BOM / .cmd 本地编码 + CRLF）')
  process.exit(0)
}

for (const x of problems) {
  console.log(`❌ ${x.rel}`)
  console.log(`   ${x.why}`)
}

if (FIX) {
  let fixed = 0
  for (const x of problems) {
    if (!x.fixable) continue
    const b = fs.readFileSync(x.p)
    fs.writeFileSync(x.p, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), b]))
    fixed += 1
    console.log(`   ↳ 已补 BOM：${x.rel}`)
  }
  if (fixed) console.log(`\n补了 ${fixed} 个文件的 BOM`)
}

process.exit(1)
