# dsh-soda-restore

**English** | [中文](README.zh.md)

A set of **maintenance scripts an agent runs on itself**: audit memory files, archive sessions, write session summaries, scan for hard-coded absolute paths, reconcile version numbers, follow PRs in the community market. One `selfcheck` runs the whole set.

It is the execution layer of [soda-memory-seed](https://github.com/Ambulr/soda-memory-seed) — that repository defines what memory should look like; this one checks whether it has drifted.

## What is inside

| Script | What it does |
|---|---|
| `selfcheck.mjs` | The entry point: one command runs everything below and summarises the result |
| `memory-audit.mjs` | Memory audit: dead paths, document drift, "tension" between numbers in docs and constants in code, expired candidates, session archiving |
| `session-archive.mjs` | Session archiving: move overdue sessions into the archive; `restore` moves them back; `keep add/remove/list` maintains a never-archive whitelist |
| `session-summary.mjs` | Session naming: write a title and a summary for a session into `SUMMARY.md` with a checksum |
| `check-encoding.mjs` | Encoding checks: UTF-8 / BOM / CRLF; a `.ps1` missing its BOM can be fixed with `--fix` |
| `path-audit.mjs` | Hard-coded paths: find absolute paths in source that point into the workspace but whose parent directory no longer exists |
| `version-audit.mjs` | Version reconciliation: check the ledger / work card / last git commit against each other |
| `publish-audit.mjs` | Publish-repo drift: for every work item with a GitHub URL, compare its version against `\publish\<repo>` |
| `market-watch.mjs` | Market watch: track PR review progress in the community plugin market and remind after N hours |
| `spin-audit.mjs` | Spin audit: scan recent sessions and flag "执行。" spam, long sleeps, and short-line repetition — read-only |
| `memlog.mjs` | Work log: append a timestamped entry to the memory log |
| `memory-ledger.mjs` | Memory-text fingerprint ledger: SHA256 per memory file; `verify` reports changed / lost; `accept --reason` records a change, `retire --reason` leaves a tombstone; `selftest` checks the checker |
| `inject-budget.mjs` | Per-turn injection size: reports AGENTS.md chars vs warn / ceiling lines, and the raw memory layer size (read on demand); appends one line to `注入字数.log` |

> **Not included**: `wrap-up.mjs` (session wrap-up) and `build-board.mjs` (the star board) both read private memory, so they stay local. The version number still tracks the local one.

## Usage

```bash
# Everything (including the speech-habit scan)
node scripts/selfcheck.mjs

# Fast (skips the slow parts)
node scripts/selfcheck.mjs --fast

# A single script
node scripts/version-audit.mjs
node scripts/path-audit.mjs [directory] [--all]
node scripts/market-watch.mjs --query
```

## Workspace root

The scripts use `process.env.SODA_WORK`, falling back to the current directory. So either `cd` to the workspace root first, or:

```powershell
$env:SODA_WORK = 'D:\my-work'
node scripts/selfcheck.mjs --fast
```

They assume a workspace roughly like this (the same shape as soda-memory-seed):

```
<root>/
  memory/          MEMORY.md / CANDIDATES.md / MEMORY-LOG.md / environment facts …
  projects/        the work area, including the project ledger
  .git/
```

A different structure still runs — it just reports "not found", which is what those checks are for.

## Install

```bash
dsh plugin --profile <profile> add dsh-soda-restore
```

Installing it into a profile only lists it in the plugin market (`apply()` is empty). To actually use it, run the scripts directly, or `npm i -g` and use `soda-selfcheck`.

## Notes

These scripts were originally written for one specific workspace; when they were extracted, hard-coded paths became `SODA_WORK`. **The observatory part is not included** (it reads private memory and session transcripts), and no project-specific configuration ships with them.

## Other projects by the author

- [soda-memory-seed](https://github.com/Ambulr/soda-memory-seed) — the memory framework (the upstream definition this repo implements)
- [soda-persona-seed](https://github.com/Ambulr/soda-persona-seed) — a base persona + starter memory for DSH
- [dsh-soda-authoring](https://github.com/Ambulr/dsh-soda-authoring) — a handbook for writing DSH skills and plugins
- [dsh-soda-github-upload](https://github.com/Ambulr/dsh-soda-github-upload) — the GitHub upload skill
- [dsh-soda-download-radar](https://github.com/Ambulr/dsh-soda-download-radar) — a download radar for DSH
- [dsh-soda-todo-nag](https://github.com/Ambulr/dsh-soda-todo-nag) — a todo-discipline guard for DSH

## Paths

All scripts resolve paths through `scripts/lib/paths.mjs`: `SODA_WORK` (workspace root, default current directory), `DSH_HOME` (default `~/.dsh`), `SODA_ARCHIVE` (default `<DSH_HOME>/session-archive`), `DSH_PROFILE_DIR` (default `<DSH_HOME>/profiles/desktop`). Nothing is hard-coded to a drive letter.

## License

MIT


## What changed in 1.23–1.25 (2026-12-17 → 12-23)

- **`session-summary.mjs`** — summaries now have four states: handwritten ✅ / auto draft ✎ (marked `autoSource:`, not nagged, can be overwritten by handwriting) / placeholder ⚠️ / missing ⬜. `--list` counts them per workspace root; `--pending` lists only placeholder/missing, auto drafts separately.
- **`memory-audit.mjs`** — archive gate: an expired session is **not** archived (and no longer filled with a placeholder) when it has no valid summary; it is listed in `~/.dsh/archive-pending.json` instead. Handwritten summaries and auto drafts with `autoSource:` still archive.
- **`version-audit.mjs`** — runtime business data of optionally-integrated sibling projects can be excluded from the "last commit date" check.

> These scripts default to the author's own layout (`Z:\work`, `~/.dsh`). Point environment variables / edit the top constants at your own workspace.
