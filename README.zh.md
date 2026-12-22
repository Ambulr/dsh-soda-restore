# dsh-soda-restore

[English](README.md) | **中文**

一组**给 agent 自己用的维护脚本**：体检记忆文件、归档会话、给会话写总结命名、扫写死的绝对路径、对账版本号、盯社区市场的 PR。一条 `selfcheck` 跑全套。

它是 [soda-memory-seed](https://github.com/Ambulr/soda-memory-seed) 的执行层 —— 那个仓库定义「记忆该长什么样」，这个仓库负责「有没有长歪」。

## 里面有什么

| 脚本 | 干什么 |
|---|---|
| `selfcheck.mjs` | 总入口：一条命令跑下面全部，汇总成一段结论 |
| `memory-audit.mjs` | 记忆体检：失效路径、文档漂移、文档数字与代码常量的「张力」对账、候选区过期、会话归档 |
| `session-archive.mjs` | 会话归档：超期会话搬进归档库，可 `restore` 搬回；`keep add/remove/list` 管白名单（列进去的永不归档） |
| `session-summary.mjs` | 会话总结命名：给一场会话写标题和总结，落 `SUMMARY.md` 带 checksum |
| `check-encoding.mjs` | 编码检查：UTF-8 / BOM / CRLF，`.ps1` 缺 BOM 能直接 `--fix` |
| `path-audit.mjs` | 硬编码路径：扫出源码里指向工作区、但父目录已经不存在的绝对路径 |
| `version-audit.mjs` | 版本对账：台账 / 作品卡 / git 最后一次提交三处对一遍 |
| `publish-audit.mjs` | 发布仓对账：台账里带 GitHub 地址的作品 → 对发布目录读版本，不一致就报 |
| `market-watch.mjs` | 市场跟进：盯社区插件市场的 PR 审核进度，超过设定小时数就提醒 |
| `spin-audit.mjs` | 空转体检：扫最近的会话，报「执行。」刷屏 / 长 Sleep / 短句重复 —— 只报不改 |
| `memlog.mjs` | 工作日志：往记忆日志追加一条带时间的记录 |
| `memory-ledger.mjs` | 记忆正文指纹账本：每份记忆文件记 SHA256；`verify` 报 changed / lost；`accept --reason` 留痕、`retire --reason` 留墓碑；`selftest` 自测 13 项 |
| `inject-budget.mjs` | 每轮注入字数观测：报 AGENTS.md 字符数与提醒/硬顶线、记忆原料层总量；每次往 `注入字数.log` 追加一行 |

> **没放进来的一部分**：`wrap-up.mjs`（会话收尾）和 `build-board.mjs`（观星台）都读过私人记忆内容，只留在本地；发布版不含。版本号仍与本地对齐。

## 用法

```bash
# 全套（含口癖扫描）
node scripts/selfcheck.mjs

# 快速（跳过慢项）
node scripts/selfcheck.mjs --fast

# 单个脚本
node scripts/version-audit.mjs
node scripts/path-audit.mjs [目录] [--all]
node scripts/market-watch.mjs --query
```

## 工作区根目录

脚本默认用 `process.env.SODA_WORK`，没设就用当前目录。所以要么 `cd` 到工作区根再跑，要么：

```powershell
$env:SODA_WORK = 'D:\my-work'
node scripts/selfcheck.mjs --fast
```

它们假设工作区大致长这样（跟 soda-memory-seed 一致）：

```
<root>/
  记忆/            MEMORY.md / CANDIDATES.md / MEMORY-LOG.md / 环境事实.md …
  项目/            作品区，含 作品台账.md
  .git/
```

结构不一样也能跑，只是会报「找不到」——那些检查就是干这个的。

## 装

```bash
dsh plugin --profile <profile> add dsh-soda-restore
```

装进 profile 只是让它出现在插件市场里（`apply()` 是空的）。真要用直接跑脚本，或者 `npm i -g` 之后用 `soda-selfcheck`。

## 说明

这些脚本原本是给一个具体工作区写的，抽出来时把写死的路径改成了 `SODA_WORK`。**没有包含**观星台那部分（它读的是私人记忆和会话原文），也没带任何具体项目的配置。

## 作者其他项目

- [soda-memory-seed](https://github.com/Ambulr/soda-memory-seed) —— 记忆框架（本仓库的上游定义）
- [soda-persona-seed](https://github.com/Ambulr/soda-persona-seed) —— DSH 通用底层人格 + 基本记忆
- [dsh-soda-authoring](https://github.com/Ambulr/dsh-soda-authoring) —— DSH 插件 / skill 制作手册
- [dsh-soda-github-upload](https://github.com/Ambulr/dsh-soda-github-upload) —— GitHub 上传 skill
- [dsh-soda-download-radar](https://github.com/Ambulr/dsh-soda-download-radar) —— DSH 下载雷达
- [dsh-soda-todo-nag](https://github.com/Ambulr/dsh-soda-todo-nag) —— DSH 的 todo 纪律守卫

## License

MIT


## 1.23–1.25 改了什么（2026-12-17 → 12-23）

- **`session-summary.mjs`**：摘要四态 —— 手写 ✅ / 自动稿 ✎（带 `autoSource:`，不催手写、可被手写覆盖）/ 空占位 ⚠️ / 没写 ⬜；`--list` 全根按四态计数，`--pending` 只列要补的占位/没写，自动稿另列。
- **`memory-audit.mjs`**：归档闸门 —— 到期会话没有有效总结时**不搬、也不再补占位**，写进 `~/.dsh/archive-pending.json` 队列；手写与带 `autoSource:` 的自动稿照常归档。
- **`version-audit.mjs`**：可排除可选搭配作品的营业运行数据（不把运行日志当内容更新）。

> 脚本默认沿用作者自己的目录约定（`Z:\work`、`~/.dsh`），换机器请按自己的路径调整环境变量或顶部常量。
