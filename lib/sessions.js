/**
 * 会话读取层：把 DSH 的 sessionQuery / sessions 服务包成记忆入库需要的样子。
 *
 *  - listSessionRecords：列出所有逻辑会话（只拿 header）
 *  - readSessionData：读某个会话的完整事件，抽出真人消息 / 助手文本 / 标题 / 最后活跃时间
 *  - collectSessionCandidates：与 INDEX.md 比对，给出未入库的候选（含是否满足闲置天数）
 *
 * 会话正文不落盘复制，只在内存里临时用；摘要由 ingest.js 请求模型生成。
 */
import { isCwdAllowed, normalizeCwd } from './config.js'
import { oneLine } from './store.js'

export const DAY_MS = 24 * 60 * 60 * 1000
const MAX_MESSAGES = 4000
const MAX_MESSAGE_CHARS = 1800

export function errorText(error) {
  return error instanceof Error ? error.message : String(error)
}

export function headerOf(record) {
  if (record && typeof record === 'object') {
    if (record.header && typeof record.header === 'object') return record.header
    if (record.session && record.session.header && typeof record.session.header === 'object') {
      return record.session.header
    }
  }
  return {}
}

export function sessionIdOf(record) {
  const header = headerOf(record)
  const id = header.id ?? record?.id ?? record?.session?.id
  return typeof id === 'string' ? id : ''
}

/** 只取 content 数组里的 text 块。 */
export function textOfContent(content) {
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const block of content) {
    if (block && block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
  }
  return parts.join('\n').trim()
}

function shortSid(id) {
  return String(id || '').replace(/^session-/, '').slice(0, 8)
}

/** 找会话服务；优先 sessionQuery（能读历史日志），退化到内存 sessions。 */
export async function listSessionRecords(ctx) {
  const get = typeof ctx.get === 'function' ? (name) => ctx.get(name) : () => undefined
  const query = get('sessionQuery')
  if (query && typeof query.listSessions === 'function') {
    try {
      const list = await query.listSessions()
      return {
        records: Array.isArray(list) ? list : [],
        source: 'sessionQuery',
        warnings: [],
      }
    } catch (error) {
      // 掉到 sessions 降级读取
      const store = get('sessions')
      if (store && typeof store.list === 'function') {
        const list = store.list()
        return {
          records: Array.isArray(list) ? list.map((s) => ({ id: s.id, header: s.header, live: true })) : [],
          source: 'sessions',
          warnings: [`sessionQuery 读取失败：${errorText(error)}；只能看内存会话`],
        }
      }
      return { records: [], source: 'none', warnings: [`sessionQuery 读取失败：${errorText(error)}`] }
    }
  }
  const store = get('sessions')
  if (store && typeof store.list === 'function') {
    const list = store.list()
    return {
      records: Array.isArray(list) ? list.map((s) => ({ id: s.id, header: s.header, live: true })) : [],
      source: 'sessions',
      warnings: ['当前只能用内存会话；历史会话不可见'],
    }
  }
  return { records: [], source: 'none', warnings: ['没有可用的会话来源（sessionQuery / sessions 都不可用）'] }
}

async function rawSession(ctx, record, id) {
  const get = typeof ctx.get === 'function' ? (name) => ctx.get(name) : () => undefined
  const query = get('sessionQuery')
  if (query && typeof query.readSession === 'function') {
    const snapshot = await query.readSession(id)
    return {
      session: snapshot?.session && typeof snapshot.session === 'object' ? snapshot.session : null,
      events: Array.isArray(snapshot?.events) ? snapshot.events : [],
      inherited: Number.isFinite(snapshot?.inheritedEventCount) ? snapshot.inheritedEventCount : 0,
    }
  }
  const store = get('sessions')
  const live = store && typeof store.get === 'function' ? store.get(id) : null
  const session = live ?? record?.session ?? null
  const events =
    session && typeof session.snapshotEvents === 'function'
      ? session.snapshotEvents()
      : Array.isArray(session?.events)
        ? session.events
        : Array.isArray(record?.events)
          ? record.events
          : []
  return {
    session,
    events,
    inherited: Number.isFinite(session?.inheritedEventCount) ? session.inheritedEventCount : 0,
  }
}

/** 读一个会话并抽成摘要输入。 */
export async function readSessionData(ctx, record) {
  const id = sessionIdOf(record)
  if (id === '') throw new Error('会话没有 id')
  const { session, events, inherited } = await rawSession(ctx, record, id)
  const header = session?.header && typeof session.header === 'object' ? session.header : headerOf(record)
  const messages = []
  let title = ''
  let lastActiveAt = Number(header.createdAt) || 0
  let eventCount = 0

  for (const event of events) {
    if (!event || typeof event !== 'object') continue
    if (inherited > 0 && Number.isFinite(event.seq) && event.seq <= inherited) continue
    eventCount += 1
    const time = Number(event.time) || 0
    if (time > lastActiveAt) lastActiveAt = time
    if (event.type === 'session/title') {
      const next = event.data && typeof event.data.title === 'string' ? event.data.title.trim() : ''
      if (next !== '') title = next
    } else if (event.type === 'user/message') {
      const source = event.data && typeof event.data.source === 'object' ? event.data.source : null
      if (!source || source.kind !== 'user') continue
      const text = textOfContent(event.data.content)
      if (text !== '' && messages.length < MAX_MESSAGES) messages.push({ role: 'user', text })
    } else if (event.type === 'assistant/message') {
      const content = event.data && event.data.message ? event.data.message.content : null
      const text = textOfContent(content)
      if (text !== '' && messages.length < MAX_MESSAGES) messages.push({ role: 'assistant', text })
    }
  }

  const userMessages = messages.filter((m) => m.role === 'user')
  const firstUser = userMessages.length > 0 ? userMessages[0].text : ''
  const userCount = userMessages.length
  const assistantCount = messages.length - userCount
  return {
    id,
    sid: shortSid(id),
    title: title || oneLine(firstUser.split('\n')[0], 30) || '未命名会话',
    cwd: typeof header.cwd === 'string' ? header.cwd : '',
    createdAt: Number(header.createdAt) || 0,
    lastActiveAt,
    userCount,
    assistantCount,
    messages,
    eventCount,
    inherited,
    live: record?.live === true,
    persisted: record?.persisted !== false,
    delegationDepth: Number(header.delegationDepth) || 0,
    isSeeded: header.isSeeded === true,
    parentSession: header.parentSession ?? null,
  }
}

/** 给模型看的会话摘录：真人消息 + 助手文本，头尾保留、中间省略。 */
export function buildDigest(data, limit = 14000) {
  const lines = []
  for (const message of data.messages || []) {
    const text = oneLine(message.text, MAX_MESSAGE_CHARS)
    if (text === '') continue
    lines.push(`[${message.role === 'user' ? '你' : '我'}] ${text}`)
  }
  if (lines.length === 0) return ''
  const full = lines.join('\n')
  if (full.length <= limit) return full

  const headBudget = Math.floor(limit * 0.56)
  const tailBudget = Math.floor(limit * 0.34)
  const head = []
  let used = 0
  let i = 0
  for (; i < lines.length; i += 1) {
    if (used + lines[i].length + 1 > headBudget) break
    head.push(lines[i])
    used += lines[i].length + 1
  }
  const tail = []
  used = 0
  let j = lines.length - 1
  for (; j > i; j -= 1) {
    if (used + lines[j].length + 1 > tailBudget) break
    tail.unshift(lines[j])
    used += lines[j].length + 1
  }
  const omitted = Math.max(0, j - i + 1)
  return [...head, `……（中间省略 ${omitted} 条消息）……`, ...tail].join('\n')
}

function round1(value) {
  return Math.round(value * 10) / 10
}

/**
 * 未入库会话候选。
 * @returns {{candidates: object[], counts: object, warnings: string[], source: string}}
 */
export async function collectSessionCandidates({
  ctx,
  entries,
  settings,
  currentSessionId = '',
  now = Date.now(),
}) {
  const { records, source, warnings } = await listSessionRecords(ctx)
  const indexed = new Set((entries || []).map((e) => e.sessionId).filter(Boolean))
  const out = []
  const counts = {
    all: records.length,
    indexed: 0,
    unindexed: 0,
    empty: 0,
    excludedByCwd: 0,
    excludedSubagent: 0,
    current: 0,
    errors: 0,
    candidates: 0,
  }

  for (const record of records) {
    const header = headerOf(record)
    const id = sessionIdOf(record)
    if (id === '') continue
    if (indexed.has(id)) {
      counts.indexed += 1
      continue
    }
    counts.unindexed += 1

    const depth = Number(header.delegationDepth) || 0
    if (depth > 0) {
      counts.excludedSubagent += 1
      continue
    }
    const cwd = typeof header.cwd === 'string' ? header.cwd : ''
    if (!isCwdAllowed(settings.cwdWhitelist, cwd)) {
      counts.excludedByCwd += 1
      continue
    }

    let data
    try {
      data = await readSessionData(ctx, record)
    } catch (error) {
      counts.errors += 1
      out.push({
        id,
        sid: shortSid(id),
        title: '（读取失败）',
        cwd,
        createdAt: Number(header.createdAt) || 0,
        lastActiveAt: 0,
        idleDays: 0,
        userCount: 0,
        assistantCount: 0,
        live: record?.live === true,
        isCurrent: currentSessionId !== '' && id === currentSessionId,
        idleReady: false,
        selectable: false,
        error: errorText(error),
      })
      continue
    }

    if (data.userCount === 0) {
      counts.empty += 1
      continue
    }
    counts.candidates += 1
    const isCurrent = currentSessionId !== '' && id === currentSessionId
    if (isCurrent) counts.current += 1
    const idleDays = Math.max(0, (now - data.lastActiveAt) / DAY_MS)
    const live = record?.live === true || data.live === true
    const idleReady = !live && !isCurrent && idleDays >= settings.idleDays
    out.push({
      id,
      sid: data.sid,
      title: data.title,
      cwd: normalizeCwd(data.cwd),
      createdAt: data.createdAt,
      lastActiveAt: data.lastActiveAt,
      idleDays: round1(idleDays),
      userCount: data.userCount,
      assistantCount: data.assistantCount,
      live,
      isCurrent,
      idleReady,
      selectable: !live && !isCurrent,
      error: null,
    })
  }

  out.sort((a, b) => (b.lastActiveAt || 0) - (a.lastActiveAt || 0) || (b.createdAt || 0) - (a.createdAt || 0))
  return { candidates: out, counts, warnings, source }
}
