/**
 * dsh-memory 的同源 HTTP API（/api/dsh-memory/*），给设置页的浏览器半侧用。
 *
 *  GET  /state?session=   设置 + 统计 + 已知工作目录 + 当前任务
 *  POST /state            保存设置（只接受设置字段）
 *  GET  /sessions?session= 未入库的会话候选
 *  POST /ingest           把选中的会话入库（后台任务）
 *  GET  /job              查询入库任务进度
 *  POST /auto-check       立刻跑一次闲置会话检查
 *  GET  /entries          已入库条目（设置页的「条目」页）
 *  GET  /preview?session= 当前设置下的注入文本预览
 *  GET  /star-map.html    从 INDEX.md 现生成的星图页面（iframe）
 */
import {
  loadSettings,
  loadState,
  normalizeCwd,
  saveSettings,
  ymd,
  isCwdAllowed,
  DEFAULT_SETTINGS,
} from './config.js'
import { entriesForClient, renderCatalogBlock } from './store.js'
import {
  collectSessionCandidates,
  errorText,
  headerOf,
  listSessionRecords,
  sessionIdOf,
} from './sessions.js'
import { renderStarMapHtml } from './starmap.js'
import { AUTO_BATCH } from './ingest.js'

export const API_PREFIX = '/api/dsh-memory'

function queryOf(req) {
  try {
    return new URL(req.url ?? '/', 'http://localhost').searchParams
  } catch {
    return new URLSearchParams()
  }
}

// DSH 0.3.0-rc.5 的 web gzip 中间件对小于阈值（默认 1024 字节）的 JSON 响应会挂住
// （连其他插件的 404 也这样）。给短响应补一个无害的 _pad，让它走 gzip 分支；
// 宿主修好后可以删掉。阈值在 profile 的 web-server 配置里。
const MIN_JSON_BYTES = 1400
function padJson(text, body) {
  if (Buffer.byteLength(text) >= MIN_JSON_BYTES) return text
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return text
  const base = JSON.stringify({ ...body, _pad: '' })
  const need = MIN_JSON_BYTES - Buffer.byteLength(base) + 8
  return JSON.stringify({ ...body, _pad: ' '.repeat(Math.max(0, need)) })
}

function sendJson(res, status, body) {
  const text = padJson(JSON.stringify(body), body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(Buffer.byteLength(text)),
    'cache-control': 'no-store',
  })
  res.end(text)
}

function sendHtml(res, status, html) {
  res.writeHead(status, {
    'content-type': 'text/html; charset=utf-8',
    'content-length': String(Buffer.byteLength(html)),
    'cache-control': 'no-store',
  })
  res.end(html)
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch])
}

async function readJsonBody(req, maxBytes = 64 * 1024) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buffer.length
    if (size > maxBytes) throw new Error('请求体过大')
    chunks.push(buffer)
  }
  if (chunks.length === 0) return {}
  const text = Buffer.concat(chunks).toString('utf8').trim()
  if (text === '') return {}
  const parsed = JSON.parse(text)
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('请求体必须是 JSON 对象')
  return parsed
}

function knownCwdsOf(records) {
  const out = new Set()
  for (const record of records) {
    const cwd = normalizeCwd(headerOf(record).cwd)
    if (cwd !== '') out.add(cwd)
  }
  return [...out].sort()
}

function currentOf(records, sessionId) {
  if (typeof sessionId !== 'string' || sessionId === '') return null
  for (const record of records) {
    if (sessionIdOf(record) === sessionId) {
      return {
        id: sessionId,
        cwd: normalizeCwd(headerOf(record).cwd),
        found: true,
      }
    }
  }
  return { id: sessionId, cwd: '', found: false }
}

async function buildStatePayload({ ctx, cfg, store, ingest, version, sessionId }) {
  const settings = loadSettings(cfg)
  let entries = []
  let indexError = null
  let mtimeMs = 0
  try {
    const read = store.read()
    entries = read.entries
    mtimeMs = read.mtimeMs
  } catch (error) {
    indexError = errorText(error)
  }
  const list = await listSessionRecords(ctx)
  const records = list.records
  const current = currentOf(records, sessionId)
  return {
    ok: true,
    version,
    settings,
    defaults: DEFAULT_SETTINGS,
    state: loadState(cfg),
    job: ingest.snapshot(),
    paths: {
      indexFile: cfg.indexFile,
      recallScript: cfg.recallScript,
      settingsFile: cfg.settingsFile,
      stateFile: cfg.stateFile,
      ingestLogFile: cfg.ingestLogFile,
    },
    counts: {
      entries: entries.length,
      sessions: records.length,
      indexUpdatedAt: mtimeMs > 0 ? new Date(mtimeMs).toISOString() : null,
    },
    knownCwds: knownCwdsOf(records),
    current: current
      ? {
          ...current,
          whitelisted: isCwdAllowed(settings.cwdWhitelist, current.cwd),
        }
      : null,
    autoCheckMinutes: cfg.autoCheckMinutes,
    autoBatch: AUTO_BATCH,
    warnings: [...(list.warnings ?? []), ...(indexError ? [`INDEX.md 读取失败：${indexError}`] : [])],
  }
}

export function registerMemoryApi({ ctx, cfg, store, ingest, version }) {
  ctx.webServer.register({
    kind: 'prefix',
    path: API_PREFIX,
    handler: async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://localhost')
      let route = url.pathname.slice(API_PREFIX.length) || '/'
      if (route.length > 1 && route.endsWith('/')) route = route.slice(0, -1)
      const method = req.method ?? 'GET'
      const sessionId = url.searchParams.get('session') ?? ''

      try {
        if (route === '/state' && method === 'GET') {
          return sendJson(res, 200, await buildStatePayload({ ctx, cfg, store, ingest, version, sessionId }))
        }

        if (route === '/state' && method === 'POST') {
          const body = await readJsonBody(req)
          const patch = {}
          for (const key of ['enabled', 'includeCatalog', 'deepRecall', 'maxEntries', 'cwdWhitelist', 'autoIngest', 'idleDays', 'summarizeWithModel']) {
            if (Object.prototype.hasOwnProperty.call(body, key)) patch[key] = body[key]
          }
          const next = saveSettings(cfg, patch)
          if (next.autoIngest) {
            setImmediate(() => {
              void ingest.autoCheck({ manual: false }).catch(() => {})
            })
          }
          return sendJson(res, 200, await buildStatePayload({ ctx, cfg, store, ingest, version, sessionId }))
        }

        if (route === '/sessions' && method === 'GET') {
          const settings = loadSettings(cfg)
          let entries = []
          try {
            entries = store.read().entries
          } catch {
            entries = []
          }
          const result = await collectSessionCandidates({
            ctx,
            entries,
            settings,
            currentSessionId: sessionId,
            now: Date.now(),
          })
          return sendJson(res, 200, {
            ok: true,
            ...result,
            settings: { ...settings },
            state: loadState(cfg),
            job: ingest.snapshot(),
            autoCheckMinutes: cfg.autoCheckMinutes,
            autoBatch: AUTO_BATCH,
          })
        }

        if (route === '/entries' && method === 'GET') {
          let entries = []
          let indexError = null
          try {
            entries = store.read().entries
          } catch (error) {
            indexError = errorText(error)
          }
          return sendJson(res, 200, {
            ok: true,
            entries: entriesForClient(entries),
            count: entries.length,
            indexError,
          })
        }

        if (route === '/preview' && method === 'GET') {
          const settings = loadSettings(cfg)
          let entries = []
          let indexError = null
          try {
            entries = store.read().entries
          } catch (error) {
            indexError = errorText(error)
          }
          const list = await listSessionRecords(ctx)
          const current = currentOf(list.records, sessionId)
          const cwd = url.searchParams.get('cwd') ?? current?.cwd ?? ''
          const whitelisted = isCwdAllowed(settings.cwdWhitelist, cwd)
          const text = renderCatalogBlock(entries, settings, cfg)
          return sendJson(res, 200, {
            ok: true,
            text,
            chars: text.length,
            settings,
            current: current ? { ...current, whitelisted } : { cwd, whitelisted },
            wouldInject: Boolean(settings.enabled && whitelisted && text !== ''),
            indexError,
            warnings: list.warnings ?? [],
          })
        }

        if (route === '/job' && method === 'GET') {
          return sendJson(res, 200, { ok: true, job: ingest.snapshot(), state: loadState(cfg) })
        }

        if (route === '/ingest' && method === 'POST') {
          const body = await readJsonBody(req)
          const ids = Array.isArray(body.ids) ? body.ids : typeof body.ids === 'string' ? [body.ids] : []
          const job = await ingest.start(ids, 'manual')
          return sendJson(res, 200, { ok: true, job })
        }

        if (route === '/auto-check' && method === 'POST') {
          const result = await ingest.autoCheck({ manual: true })
          return sendJson(res, 200, { ok: true, ...result })
        }

        if (route === '/star-map.html' && method === 'GET') {
          const read = store.read()
          const html = renderStarMapHtml({
            entries: read.entries,
            cfg,
            updated: ymd(read.mtimeMs),
          })
          return sendHtml(res, 200, html)
        }

        return sendJson(res, 404, { ok: false, error: `没有这个接口：${route}` })
      } catch (error) {
        const status = Number.isFinite(error?.status) ? error.status : 500
        try {
          sendJson(res, status, { ok: false, error: errorText(error) })
        } catch {
          // 连接已断开时忽略
        }
      }
    },
  })
}
