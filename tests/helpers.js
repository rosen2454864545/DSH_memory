/** 测试夹具：临时目录、INDEX 夹具、mock ctx / 服务 / 路由调用。 */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { normalizeConfig } from '../lib/config.js'

export const DAY = 24 * 60 * 60 * 1000

export function makeDir() {
  return mkdtempSync(path.join(tmpdir(), 'dsh-memory-test-'))
}

export function makeConfig(dir) {
  return normalizeConfig({
    indexFile: path.join(dir, 'INDEX.md'),
    recallScript: path.join(dir, 'recall.py'),
    logFile: path.join(dir, 'plugin-load.log'),
    settingsFile: path.join(dir, 'settings.json'),
    stateFile: path.join(dir, 'state.json'),
    ingestLogFile: path.join(dir, 'ingest.log'),
    starMapDataFile: path.join(dir, 'star-map-data.json'),
  })
}

export function fixtureIndexText() {
  return [
    '# 测试索引',
    '',
    '> 覆盖：2026-10-16 → 2026-11-21，共 2 条（M01–M02）。',
    '',
    '## 时间轴（速查）',
    '',
    '| 编号 | 日期 | 标题 | 会话前缀 | 关键词 |',
    '|---|---|---|---|---|',
    '| M01 | 2026-10-16 | 第一条 | aaaaaaaa | 测试、第一条 |',
    '| M02 | 2026-11-21 | 第二条 | bbbbbbbb | 测试、第二条 |',
    '',
    '## 逐条索引',
    '',
    '### M01 · 2026-10-16 · 第一条',
    '- 会话：`session-aaaaaaaa-0000-0000-0000-000000000001`（U2）',
    '- 短名：第一条',
    '- 主题：A',
    '- 节点：M02',
    '- 关键词：测试 / 第一条',
    '- 事件：第一条事件',
    '- 关联：M02',
    '- 锚点：U1',
    '',
    '### M02 · 2026-11-21 · 第二条',
    '- 会话：`session-bbbbbbbb-0000-0000-0000-000000000002`（U1）',
    '- 短名：第二条',
    '- 主题：B',
    '- 节点：M01',
    '- 关键词：测试 / 第二条',
    '- 事件：第二条事件',
    '- 关联：M01',
    '- 锚点：U1',
    '',
    '---',
    '',
    '## 未收录 / 说明',
    '',
    '- 空会话忽略。',
    '',
  ].join('\n')
}

export function writeFixtureIndex(dir, text = fixtureIndexText()) {
  writeFileSync(path.join(dir, 'INDEX.md'), text, 'utf8')
}

export function eventUser(text, time = 0, sourceKind = 'user') {
  return {
    seq: 0,
    time,
    type: 'user/message',
    data: {
      content: [{ type: 'text', text }],
      source: { kind: sourceKind },
    },
  }
}

export function eventAssistant(text, time = 0) {
  return {
    seq: 0,
    time,
    type: 'assistant/message',
    data: { message: { content: [{ type: 'text', text }] } },
  }
}

export function eventTitle(title, time = 0) {
  return { seq: 0, time, type: 'session/title', data: { title } }
}

/** 把 seq 自动补上的事件序列。 */
export function seqEvents(events) {
  return events.map((event, index) => ({ ...event, seq: index + 1 }))
}

export function sessionRecord({ id, cwd = '/work/alpha', createdAt = 0, delegationDepth = 0, live = false, events = [], inherited = 0, persisted = true }) {
  const header = {
    id,
    cwd,
    createdAt,
    delegationDepth,
    parentSession: null,
    isSeeded: inherited > 0,
  }
  return {
    record: { header, live, persisted },
    snapshot: { session: { header }, events: seqEvents(events), inheritedEventCount: inherited },
  }
}

/** mock ctx：把服务塞进一个 ctx.get 里，记录 context / route 注册。 */
export function makeCtx({ sessions = [], modelRoute = { provider: 'deepseek-official', model: 'deepseek-flash' }, llm = null } = {}) {
  const byId = new Map()
  for (const item of sessions) {
    byId.set(item.record.header.id, item.snapshot)
  }
  const records = sessions.map((item) => item.record)
  const contexts = []
  const routes = []
  const effects = []
  const listeners = new Map()
  const ctx = {
    contexts,
    routes,
    effects,
    listeners,
    on(event, handler, options) {
      const list = listeners.get(event) ?? []
      list.push({ handler, options })
      listeners.set(event, list)
      return () => {
        const index = list.findIndex((item) => item.handler === handler)
        if (index >= 0) list.splice(index, 1)
      }
    },
    effect(fn) {
      const dispose = fn()
      if (typeof dispose === 'function') effects.push(dispose)
      return dispose
    },
    systemPrompt: {
      context(def) {
        contexts.push(def)
        return () => {}
      },
    },
    webServer: {
      register(def) {
        routes.push(def)
        return () => {}
      },
    },
    get(name) {
      if (name === 'sessionQuery') {
        return {
          listSessions: async () => records,
          readSession: async (id) => byId.get(id),
        }
      }
      if (name === 'agentDefaultModel') {
        return { currentSelection: () => modelRoute }
      }
      if (name === 'llm' && llm !== null) return llm
      if (name === 'sessions') {
        return {
          list: () => sessions.map((item) => ({
            id: item.record.header.id,
            header: item.record.header,
            snapshotEvents: () => item.snapshot.events,
            inheritedEventCount: item.snapshot.inheritedEventCount,
          })),
          get: (id) => {
            const found = sessions.find((item) => item.record.header.id === id)
            return found
              ? {
                  header: found.record.header,
                  snapshotEvents: () => found.snapshot.events,
                  inheritedEventCount: found.snapshot.inheritedEventCount,
                }
              : undefined
          },
        }
      }
      return undefined
    },
  }
  return ctx
}

export function fakeLlm(response) {
  return {
    async *stream(options) {
      const value = typeof response === 'function' ? response(options) : response
      if (value instanceof Error) throw value
      yield { type: 'text-delta', index: 0, text: value }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  }
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export async function waitFor(predicate, timeoutMs = 3000, intervalMs = 25) {
  const started = Date.now()
  for (;;) {
    const value = await predicate()
    if (value) return value
    if (Date.now() - started > timeoutMs) throw new Error('waitFor 超时')
    await sleep(intervalMs)
  }
}

export function callRoute(handler, method, url, body) {
  return new Promise((resolve, reject) => {
    const req = {
      method,
      url,
      async *[Symbol.asyncIterator]() {
        if (body !== undefined) yield Buffer.from(JSON.stringify(body))
      },
    }
    let status = 0
    let headers = {}
    const chunks = []
    const res = {
      writeHead(code, nextHeaders) {
        status = code
        headers = nextHeaders ?? {}
      },
      end(chunk) {
        if (chunk !== undefined) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)))
        const text = Buffer.concat(chunks).toString('utf8')
        let json = null
        try {
          json = text === '' ? null : JSON.parse(text)
        } catch {
          json = null
        }
        resolve({ status, headers, text, json })
      },
    }
    Promise.resolve(handler(req, res)).catch(reject)
  })
}

export function ensureDir(dir) {
  mkdirSync(dir, { recursive: true })
}
