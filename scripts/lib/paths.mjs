import os from 'node:os'
import path from 'node:path'

const HOME = process.env.USERPROFILE || os.homedir()

export const WORK = process.env.SODA_WORK || process.cwd()
export const DSH_HOME = process.env.DSH_HOME || path.join(HOME, '.dsh')
export const ARCHIVE = process.env.SODA_ARCHIVE || path.join(DSH_HOME, 'session-archive')
export const PROFILE_DIR = process.env.DSH_PROFILE_DIR || path.join(DSH_HOME, 'profiles', 'desktop')
export const PROJ_CACHE = path.join(DSH_HOME, 'storages', 'session_projcache', 'sessions')
export const SESSION_LIVE_ROOT = path.join(DSH_HOME, 'sessions')
export const USER_HOME = HOME
