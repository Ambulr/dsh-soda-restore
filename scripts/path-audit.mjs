import { WORK } from './lib/paths.mjs'
// path-audit.mjs — 扫工作区代码文件里写死的 Z: 绝对路径，报出「父目录都不存在」的那些
//
// 由来（2026-11-29）：2026-11-27 把 `项目/` 重构成 `已成型/在研/其他` 之后，
// douyin 40 个脚本（52 处）和 毕设 13 个采集脚本的 import 全还指着旧路径。
// 前一批是「跑起来静默写到工作区根下」，后一批是「一跑就 ERR_MODULE_NOT_FOUND」。
// 两次都是靠人偶然撞见 —— 这个脚本把它们一次扫出来。
//
// 判据只看**父目录**：文件本身可能是运行时生成的（`临时/`、`shots/`、`media/` 下的产物），
// 父目录还在就不算断；父目录都没了，那这条路径一定指不到东西。
//
// 用法: node path-audit.mjs [目录，默认 Z:\work] [--all]
//   默认跳过 `临时/` 下的一次性脚本（那里全是历史实验，断路径是常态，扫了会淹没真问题）
//   `--all` 才连临时一起看
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const includeTemp = args.includes('--all');
// 2026-12-17：--root 缺值/目录不存在时不再「扫 0 个文件 ✅」静默假通过
const rootIdx = args.indexOf('--root');
let ROOT;
if (rootIdx >= 0) {
  ROOT = args[rootIdx + 1];
  if (!ROOT || ROOT.startsWith('--')) { console.error('用法: node path-audit.mjs [--root <目录>] [--all]'); process.exit(2); }
} else {
  ROOT = args.find((a) => !a.startsWith('--')) || WORK;
}
if (!fs.existsSync(ROOT) || !fs.statSync(ROOT).isDirectory()) {
  console.error(`❌ 目录不存在或不是目录：${ROOT}`);
  process.exit(2);
}
const EXTS = /\.(mjs|js|cjs|ps1|py)$/;
// 2026-12-26 全量自检 v2.0：这行原来被一次批量替换写坏成 `'\\const EXTS = …'`，
// rootRe 从此匹配不上任何路径 → 永远「0 条 ✅」（自 12-18 起假绿）。改回正确的转义替换。
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const rootRe = new RegExp('^' + escRe(ROOT) + '[\\\\/]', 'i');
const tempPrefix = (ROOT + path.sep + '临时' + path.sep).toLowerCase();
// 这些目录里的东西要么是第三方、要么是运行时产物、要么是历史快照，扫了全是噪音
// 2026-11-29 首跑超时 2 分钟：fanqie-dl 自带 .git + 上千文件，备份/ 844 个文件，
// wechat-reader 底下还有 606 MB 解密数据 —— 全跳掉之后几秒就完了。
// 2026-12-26：wechat-reader 加进来 —— 整目录被 .gitignore 排除的隐私归档作品，里面 4 个一次性 py 还写着旧盘符路径，
// 不会再跑、也不该为它改隐私成品；其余真断的（毕设 / 拆件人）照报。
const SKIP_DIR = /^(node_modules|\.git|shots|media|profile|profile-ling|_moved|publish|工具|备份|_backup|fanqie-dl|wechat-reader|\.venv|venv|dist|build|__pycache__)$/;

function walk(dir, out = []) {
  let ents;
  try {
    ents = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const ent of ents) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (SKIP_DIR.test(ent.name)) continue;
      walk(p, out);
    } else if (EXTS.test(ent.name)) {
      out.push(p);
    }
  }
  return out;
}

// Z: 后面跟 1~2 个斜杠或反斜杠，再接路径字符（含中文）。不跨引号/空白/括号。
// 2026-12-26：字符集加 `%` 并做 URL 解码 —— 毕设 13 个采集脚本的 import 是
// `file:///` 加 URL 编码的旧项目目录（%E9%A1%B9%E7%9B%AE = 「项目」），旧正则只认到 % 前就断了，一直漏。
// （这里不写完整字面路径，免得本文件自己的注释被扫成断路径。）
const RE = /Z:[\\/]{1,2}[A-Za-z0-9_.\-\\/\u4e00-\u9fa5%]+/g;

const files = walk(ROOT);
if (!files.length) {
  console.error(`❌ 在 ${ROOT} 下一个代码文件都没扫到（路径错了？）`);
  process.exit(1);
}
const broken = [];

for (const f of files) {
  if (!includeTemp && /(^|[\\/])临时[\\/]/.test(f)) continue;
  let src;
  try {
    src = fs.readFileSync(f, 'utf8');
  } catch {
    continue;
  }
  const lines = src.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line.includes('Z:')) continue;
    RE.lastIndex = 0;
    let m;
    while ((m = RE.exec(line))) {
      let s = m[0];
      if (s.includes('%')) { try { s = decodeURIComponent(s); } catch { /* 截断的百分号串：按原文继续 */ } }
      // 把源码里的双反斜杠压成单反斜杠，正斜杠统一成反斜杠；小写 z: 也认（2026-12-26）
      let raw = s.replace(/[\\/]{1,2}/g, '\\');
      if (/^z:\\/i.test(raw)) raw = 'Z:' + raw.slice(2);
      if (!raw.startsWith('Z:\\') || raw.length < 8) continue;
      // 只关心 Z:\work 下的（别的盘不归我管）
      if (!rootRe.test(raw)) continue;
      // `临时/` 下的路径不报：那里本来随时会被清空，数据目录没了是常态不是 bug。
      // 真要在那个目录写东西的脚本，应该自己 mkdir（毕设那四个就是这么处理的梗）。
      if (tempPrefix && raw.toLowerCase().startsWith(tempPrefix)) continue;
      const parent = path.dirname(raw);
      if (!fs.existsSync(parent)) {
        broken.push({ file: path.relative(ROOT, f), line: i + 1, p: raw, parent });
      }
    }
  }
}

if (!broken.length) {
  console.log(`扫了 ${files.length} 个代码文件，父目录不存在的路径：0 条 ✅`);
  process.exit(0);
}

// 同一个父目录只报一次，免得一个断目录刷屏
const seen = new Map();
for (const b of broken) {
  if (!seen.has(b.parent)) seen.set(b.parent, []);
  seen.get(b.parent).push(b);
}

console.log(`扫了 ${files.length} 个代码文件，发现 ${seen.size} 个断掉的父目录（共 ${broken.length} 处引用）：\n`);
for (const [parent, list] of seen) {
  console.log(`✗ 父目录不存在: ${parent}`);
  for (const b of list.slice(0, 6)) console.log(`    ${b.file}:${b.line}  ${b.p}`);
  if (list.length > 6) console.log(`    ……另有 ${list.length - 6} 处`);
  console.log('');
}
process.exit(1);
