/**
 * paths.mjs — 统一的路径口径（2026-12-17 深夜，全量自检 §6 的「路径口径统一」）
 *
 * 原来各脚本各写各的：有的 USERPROFILE + '.dsh'，有的 Z:\dsh-home\_moved\dsh，有的写死 Z:\work。
 * 本机 ~/.dsh 恰好是指向 DSH_HOME 的 junction 所以都碰巧能跑；换机、拆 junction 或改 DSH_HOME 就会散。
 *
 * 规则：
 *   WORK       = SODA_WORK   || Z:\work
 *   DSH_HOME   = DSH_HOME    || <home>/.dsh        （home 取 USERPROFILE / os.homedir()）
 *   ARCHIVE    = SODA_ARCHIVE || Z:\dsh-home\session-archive
 *   PROFILE_DIR= DSH_PROFILE_DIR || <DSH_HOME>/profiles/desktop
 */
import os from 'node:os'
import path from 'node:path'

const HOME = process.env.USERPROFILE || os.homedir()

export const WORK = process.env.SODA_WORK || 'Z:\\work'
export const DSH_HOME = process.env.DSH_HOME || path.join(HOME, '.dsh')
export const ARCHIVE = process.env.SODA_ARCHIVE || 'Z:\\dsh-home\\session-archive'
export const PROFILE_DIR = process.env.DSH_PROFILE_DIR || path.join(DSH_HOME, 'profiles', 'desktop')
export const PROJ_CACHE = path.join(DSH_HOME, 'storages', 'session_projcache', 'sessions')
export const SESSION_LIVE_ROOT = path.join(DSH_HOME, 'sessions')
export const USER_HOME = HOME
