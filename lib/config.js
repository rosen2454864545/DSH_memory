/**
 * dsh-memory 的配置 / 设置持久化层。
 *
 * 分工：
 *   - 部署级的固定项（路径、顺序）来自 profile 的插件配置；
 *   - 日常可改的设置（注入开关、目录模式、CWD 白名单、自动入库、闲置天数…）
 *     存在 <DSH_HOME>/memory/dsh-memory-settings.json，设置页直接改它。
 *
 * 全部用 node: 内置模块；写入采用「临时文件 + rename」，避免读到半截 JSON。
 */
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const DEFAULT_ORDER = 265
export const DEFAULT_MAX_ENTRIES = 60
export const DEFAULT_AUTO_CHECK_MINUTES = 30
export const DEFAULT_STAR_MAP_TEMPLATE = fileURLToPath(
  new URL('../assets/star-map-template.html', import.meta.url),
)

/** 设置页能改的全部字段。 */
export const DEFAULT_SETTINGS = {
  enabled: true,
  includeCatalog: true,
  deepRecall: true,
  maxEntries: DEFAULT_MAX_ENTRIES,
  cwdWhitelist: [],
  autoIngest: true,
  idleDays: 7,
  summarizeWithModel: true,
}

/** <DSH_HOME>/memory；DSH_HOME 没设时退回 ~/.dsh。 */
export function memoryDirOf(env = process.env) {
  const home =
    typeof env.DSH_HOME === 'string' && env.DSH_HOME.trim() !== ''
      ? env.DSH_HOME
      : path.join(env.HOME || '/root', '.dsh')
  return path.join(home, 'memory')
}

function str(value, fallback) {
  return typeof value === 'string' && value.trim() !== '' ? value : fallback
}

function clampInt(value, fallback, min, max) {
  const raw = typeof value === 'string' && value.trim() !== '' ? Number(value) : value
  if (!Number.isFinite(raw)) return fallback
  const n = Math.trunc(Number(raw))
  return Math.min(max, Math.max(min, n))
}

/** 部署级配置：路径可以改，但通常不用动。 */
export function normalizeConfig(raw, env = process.env) {
  const input = raw !== null && typeof raw === 'object' ? raw : {}
  const dir = memoryDirOf(env)
  return {
    // 下面几个只是「设置文件里没写时」的初始值，之后由设置页管理
    enabled: input.enabled !== false,
    includeCatalog: input.includeCatalog !== false,
    deepRecall: input.deepRecall !== false,
    maxEntries: clampInt(input.maxEntries, DEFAULT_MAX_ENTRIES, 1, 200),
    order: Number.isFinite(input.order) ? input.order : DEFAULT_ORDER,
    autoCheckMinutes: clampInt(input.autoCheckMinutes, DEFAULT_AUTO_CHECK_MINUTES, 5, 24 * 60),

    indexFile: str(input.indexFile, path.join(dir, 'INDEX.md')),
    recallScript: str(input.recallScript, path.join(dir, 'recall.py')),
    logFile: str(input.logFile, path.join(dir, 'plugin-load.log')),
    settingsFile: str(input.settingsFile, path.join(dir, 'dsh-memory-settings.json')),
    stateFile: str(input.stateFile, path.join(dir, 'dsh-memory-state.json')),
    ingestLogFile: str(input.ingestLogFile, path.join(dir, 'ingest.log')),
    starMapDataFile: str(input.starMapDataFile, path.join(dir, 'star-map-data.json')),
    starMapTemplate: str(input.starMapTemplate, DEFAULT_STAR_MAP_TEMPLATE),
  }
}

/** 一条 CWD 白名单值 → 规范路径；空串返回 ''。 */
export function normalizeCwd(value) {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  if (trimmed === '') return ''
  let resolved = path.resolve(trimmed)
  if (resolved.length > 1) resolved = resolved.replace(/\/+$/, '')
  return resolved
}

/** 白名单数组归一化：字符串按行拆开，去空、去重、限 100 条。 */
export function normalizeWhitelist(value) {
  let list = []
  if (Array.isArray(value)) list = value
  else if (typeof value === 'string') list = value.split(/\r?\n/)
  const out = []
  const seen = new Set()
  for (const item of list) {
    const cwd = normalizeCwd(item)
    if (cwd === '' || seen.has(cwd)) continue
    seen.add(cwd)
    out.push(cwd)
    if (out.length >= 100) break
  }
  return out
}

/** 合并 / 校验设置字段；未知字段丢掉。 */
export function normalizeSettings(raw, defaults = DEFAULT_SETTINGS) {
  const input = raw !== null && typeof raw === 'object' ? raw : {}
  const base = defaults !== null && typeof defaults === 'object' ? defaults : DEFAULT_SETTINGS
  const bool = (value, fallback) => (typeof value === 'boolean' ? value : fallback)
  return {
    enabled: bool(input.enabled, bool(base.enabled, true)),
    includeCatalog: bool(input.includeCatalog, bool(base.includeCatalog, true)),
    deepRecall: bool(input.deepRecall, bool(base.deepRecall, true)),
    maxEntries: clampInt(input.maxEntries, clampInt(base.maxEntries, DEFAULT_MAX_ENTRIES, 1, 200), 1, 200),
    cwdWhitelist: normalizeWhitelist(input.cwdWhitelist ?? base.cwdWhitelist ?? []),
    autoIngest: bool(input.autoIngest, bool(base.autoIngest, true)),
    idleDays: clampInt(input.idleDays, clampInt(base.idleDays, 7, 1, 365), 1, 365),
    summarizeWithModel: bool(input.summarizeWithModel, bool(base.summarizeWithModel, true)),
  }
}

/** 设置文件的初始值：部署配置优先用作默认，设置文件里的值覆盖它。 */
export function defaultSettingsFromConfig(cfg) {
  return normalizeSettings({
    enabled: cfg.enabled,
    includeCatalog: cfg.includeCatalog,
    deepRecall: cfg.deepRecall,
    maxEntries: cfg.maxEntries,
    cwdWhitelist: [],
    autoIngest: DEFAULT_SETTINGS.autoIngest,
    idleDays: DEFAULT_SETTINGS.idleDays,
    summarizeWithModel: DEFAULT_SETTINGS.summarizeWithModel,
  })
}

/** 原子写文本。 */
export function writeTextAtomic(file, text) {
  const dir = path.dirname(file)
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`
  writeFileSync(tmp, text, 'utf8')
  try {
    renameSync(tmp, file)
  } catch (error) {
    try {
      writeFileSync(file, text, 'utf8')
    } catch {
      // 保留临时文件给排障
    }
    throw error
  }
}

export function writeJsonAtomic(file, value) {
  writeTextAtomic(file, JSON.stringify(value, null, 2) + '\n')
}

export function readJsonFile(file, fallback = null) {
  try {
    if (!existsSync(file)) return fallback
    const text = readFileSync(file, 'utf8').trim()
    if (text === '') return fallback
    return JSON.parse(text)
  } catch {
    return fallback
  }
}

/** 读设置（没有文件时用部署默认值）。 */
export function loadSettings(cfg) {
  const defaults = defaultSettingsFromConfig(cfg)
  const stored = readJsonFile(cfg.settingsFile, null)
  if (stored === null) return defaults
  return normalizeSettings(stored, defaults)
}

/** 合并保存一批设置字段；返回保存后的完整设置。 */
export function saveSettings(cfg, patch) {
  const prev = loadSettings(cfg)
  const next = normalizeSettings({ ...prev, ...(patch !== null && typeof patch === 'object' ? patch : {}) }, prev)
  writeJsonAtomic(cfg.settingsFile, next)
  return next
}

/** 运行状态：上次自动检查时间、上次入库结果。 */
export function loadState(cfg) {
  const raw = readJsonFile(cfg.stateFile, null)
  const input = raw !== null && typeof raw === 'object' ? raw : {}
  return {
    lastAutoCheckAt: typeof input.lastAutoCheckAt === 'string' ? input.lastAutoCheckAt : null,
    lastRun: input.lastRun !== null && typeof input.lastRun === 'object' ? input.lastRun : null,
  }
}

export function saveState(cfg, patch) {
  const prev = loadState(cfg)
  const next = {
    ...prev,
    ...(patch !== null && typeof patch === 'object' ? patch : {}),
  }
  try {
    writeJsonAtomic(cfg.stateFile, next)
  } catch {
    // 状态写不了不影响主流程
  }
  return next
}

/** 这个 cwd 是否在注入 / 入库范围内。白名单为空 = 全部允许。 */
export function isCwdAllowed(whitelist, cwd) {
  const list = normalizeWhitelist(whitelist)
  if (list.length === 0) return true
  const normalized = normalizeCwd(cwd)
  if (normalized === '') return false
  return list.includes(normalized)
}

/** 'YYYY-MM-DD'（本地时区） */
export function ymd(ms = Date.now()) {
  const date = ms instanceof Date ? ms : new Date(ms)
  if (Number.isNaN(date.getTime())) return ''
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

export function fileStamp(file) {
  try {
    const st = statSync(file)
    return `${st.mtimeMs}:${st.size}`
  } catch {
    return 'missing'
  }
}
