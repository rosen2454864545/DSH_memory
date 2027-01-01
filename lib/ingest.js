/**
 * 入库服务：把选中的会话变成 INDEX.md 里的一条 Mxx。
 *
 *  - 手动：设置页勾选 → start(ids, 'manual')
 *  - 自动：闲置超过 idleDays 天 → autoCheck() 挑出来 → start(ids, 'auto')
 *  - 任务串行执行，进度放在内存里给设置页轮询；结果写 ingest.log 和 state.lastRun
 *
 * 依赖 ctx.get 的可选服务：sessionQuery / sessions / llm / agentDefaultModel。
 */
import { appendFileSync } from 'node:fs'
import {
  appendEntriesToIndex,
  legacyStarMapData,
  nextEntryId,
} from './store.js'
import {
  collectSessionCandidates,
  errorText,
  headerOf,
  listSessionRecords,
  readSessionData,
  sessionIdOf,
} from './sessions.js'
import { summarizeSession } from './summarize.js'
import { loadSettings, saveState, writeJsonAtomic, writeTextAtomic, ymd } from './config.js'

export const AUTO_BATCH = 5

function busyError() {
  const error = new Error('已有入库任务在运行，请稍等')
  error.status = 409
  return error
}

function badRequest(message) {
  const error = new Error(message)
  error.status = 400
  return error
}

export function createIngestService({ ctx, cfg, store }) {
  let job = null
  let running = false

  function appendLog(entry) {
    try {
      appendFileSync(cfg.ingestLogFile, JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n')
    } catch {
      // 日志写不了不影响入库
    }
  }

  function snapshot() {
    if (job === null) return null
    return {
      ...job,
      current: job.current ? { ...job.current } : null,
      results: job.results.map((item) => ({ ...item })),
      errors: job.errors.map((item) => ({ ...item })),
    }
  }

  /** 旧版离线星图的数据文件（只作兼容缓存，不是手改来源）。 */
  function syncLegacyMap() {
    try {
      const entries = store.read().entries
      writeJsonAtomic(cfg.starMapDataFile, legacyStarMapData(entries, ymd()))
    } catch {
      // 兼容文件写不了不影响主流程
    }
  }

  async function run(targets) {
    const activeJob = job
    try {
      for (const target of targets) {
        activeJob.current = { sessionId: target.id, title: '' }
        try {
          const data = await readSessionData(ctx, target.record)
          activeJob.current = { sessionId: target.id, title: data.title }
          if (data.userCount === 0) throw new Error('这个会话没有用户消息，跳过')

          const before = store.read().entries
          const duplicate = before.find((entry) => entry.sessionId === target.id)
          if (duplicate) throw new Error(`已经入过索引（${duplicate.id}）`)

          const settings = loadSettings(cfg)
          const summary = await summarizeSession({ ctx, data, entries: before, settings })
          const id = nextEntryId(before)
          const entry = {
            id,
            date: ymd(data.createdAt || Date.now()),
            title: summary.title,
            short: summary.short,
            theme: summary.theme,
            nodes: summary.links,
            keywords: summary.keywords,
            summary: summary.summary,
            relation: summary.relation,
            anchors: summary.anchors,
            sessionId: data.id,
            sid: data.sid,
            userCount: data.userCount,
          }
          const current = store.read()
          writeTextAtomic(cfg.indexFile, appendEntriesToIndex(current.text, [entry]))
          store.invalidate()

          const result = {
            sessionId: data.id,
            ok: true,
            entryId: id,
            title: entry.title,
            source: summary.source,
            model: summary.model,
            fallbackReason: summary.error,
          }
          activeJob.results.push(result)
          appendLog({ ...result, ok: true })
        } catch (error) {
          const message = errorText(error)
          activeJob.errors.push({ sessionId: target.id, error: message })
          appendLog({ sessionId: target.id, ok: false, error: message })
        } finally {
          activeJob.done += 1
          activeJob.current = null
        }
      }
    } finally {
      activeJob.running = false
      activeJob.finishedAt = Date.now()
      activeJob.current = null
      running = false
      const added = activeJob.results.length
      const failed = activeJob.errors.length
      saveState(cfg, {
        lastRun: {
          id: activeJob.id,
          mode: activeJob.mode,
          startedAt: activeJob.startedAt,
          finishedAt: activeJob.finishedAt,
          total: activeJob.total,
          added,
          failed,
        },
      })
      syncLegacyMap()
    }
  }

  /**
   * 开始一个入库任务。
   * @param {string[]} ids 会话 id（完整 session-...）
   * @param {'manual'|'auto'} mode
   * @returns {Promise<object>} 任务快照
   */
  async function start(ids, mode = 'manual') {
    if (running) throw busyError()
    const requested = [...new Set((Array.isArray(ids) ? ids : []).filter((id) => typeof id === 'string' && id !== ''))]
    if (requested.length === 0) throw badRequest('没有选择会话')

    let records = []
    try {
      records = (await listSessionRecords(ctx)).records
    } catch {
      records = []
    }
    const recordById = new Map()
    for (const record of records) recordById.set(sessionIdOf(record), record)

    let indexed = new Set()
    try {
      indexed = new Set(store.read().entries.map((entry) => entry.sessionId).filter(Boolean))
    } catch {
      // INDEX 读不了交给 run 里报错
    }

    const targets = []
    const errors = []
    for (const id of requested) {
      if (indexed.has(id)) {
        errors.push({ sessionId: id, error: '已经在索引里了' })
        continue
      }
      const record = recordById.get(id)
      if (!record) {
        errors.push({ sessionId: id, error: '找不到这个会话（可能已被删除）' })
        continue
      }
      if ((Number(headerOf(record).delegationDepth) || 0) > 0) {
        errors.push({ sessionId: id, error: '子代理会话不入库' })
        continue
      }
      targets.push({ id, record, createdAt: Number(headerOf(record).createdAt) || 0 })
    }
    targets.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))

    job = {
      id: `job-${Date.now()}`,
      mode,
      running: true,
      startedAt: Date.now(),
      finishedAt: null,
      total: targets.length + errors.length,
      done: errors.length,
      current: null,
      results: [],
      errors,
    }
    running = true
    void run(targets).catch((error) => {
      // run 的 finally 会收尾；这里只记一条兜底错误
      appendLog({ error: errorText(error) })
      try {
        job.running = false
        job.finishedAt = Date.now()
        running = false
      } catch {
        // ignore
      }
    })
    return snapshot()
  }

  /**
   * 检查并入库闲置会话。
   * @param {{manual?: boolean}} options
   */
  async function autoCheck({ manual = false } = {}) {
    if (running) return { status: 'busy', job: snapshot() }
    const settings = loadSettings(cfg)
    const checkedAt = new Date().toISOString()
    if (!settings.autoIngest) {
      if (!manual) saveState(cfg, { lastAutoCheckAt: checkedAt })
      return { status: 'auto-disabled', checkedAt }
    }

    let entries
    try {
      entries = store.read().entries
    } catch (error) {
      return { status: 'error', checkedAt, error: errorText(error) }
    }
    const result = await collectSessionCandidates({ ctx, entries, settings, now: Date.now() })
    const ready = result.candidates.filter((c) => c.idleReady && c.selectable)
    saveState(cfg, { lastAutoCheckAt: checkedAt })
    if (ready.length === 0) return { status: 'nothing', checkedAt, candidates: 0, job: snapshot() }

    const ids = ready.slice(0, AUTO_BATCH).map((c) => c.id)
    const started = await start(ids, 'auto')
    return { status: 'started', checkedAt, candidates: ready.length, batch: ids.length, job: started }
  }

  /** 读取任务状态；没有任务时返回上次的运行记录。 */
  function jobState() {
    return snapshot()
  }

  return { start, autoCheck, jobState, snapshot }
}
