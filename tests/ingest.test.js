import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { loadSettings, loadState, saveSettings } from '../lib/config.js'
import { createIndexStore, parseIndex } from '../lib/store.js'
import { createIngestService } from '../lib/ingest.js'
import {
  DAY,
  eventAssistant,
  eventTitle,
  eventUser,
  fakeLlm,
  makeConfig,
  makeCtx,
  makeDir,
  sessionRecord,
  waitFor,
  writeFixtureIndex,
} from './helpers.js'

function newService({ dir, sessions, llm }) {
  writeFixtureIndex(dir)
  const cfg = makeConfig(dir)
  const ctx = makeCtx({ sessions, llm })
  const store = createIndexStore(cfg.indexFile)
  const ingest = createIngestService({ ctx, cfg, store })
  return { cfg, ctx, store, ingest }
}

function newSession(id, { cwd = '/work/alpha', createdAt = Date.UTC(2026, 11, 30, 12), events } = {}) {
  return sessionRecord({
    id,
    cwd,
    createdAt,
    events: events ?? [
      eventTitle('新会话：整理服务器', Date.UTC(2026, 11, 30, 12) + 1000),
      eventUser('帮我整理一下服务器的 DNS 和 Hysteria2 配置', Date.UTC(2026, 11, 30, 12) + 2000),
      eventAssistant('已经整理好了。', Date.UTC(2026, 11, 30, 12) + 3000),
    ],
  })
}

const goodJson = JSON.stringify({
  title: '整理服务器 DNS 与 Hysteria2',
  short: '服务器整理',
  keywords: ['服务器', 'DNS', 'Hysteria2', 'sing-box', '整理'],
  summary: '整理了服务器的 DNS 与 Hysteria2 配置。',
  theme: 'C',
  links: ['M01'],
  anchors: 'U1 第一句',
})

test('start：手动入库新增 M03，写 INDEX / 日志 / 状态 / 旧星图数据', async () => {
  const dir = makeDir()
  const id = 'session-12345678-0000-0000-0000-000000000000'
  const session = newSession(id)
  const { cfg, ingest } = newService({ dir, sessions: [session], llm: fakeLlm(goodJson) })

  const job = await ingest.start([id], 'manual')
  assert.equal(job.running, true)
  assert.equal(job.total, 1)
  await waitFor(() => !ingest.jobState().running)

  const done = ingest.jobState()
  assert.equal(done.done, 1)
  assert.equal(done.results.length, 1)
  assert.equal(done.errors.length, 0)
  const result = done.results[0]
  assert.equal(result.ok, true)
  assert.equal(result.entryId, 'M03')
  assert.equal(result.source, 'model')
  assert.equal(result.fallbackReason, null)

  const text = readFileSync(cfg.indexFile, 'utf8')
  const entries = parseIndex(text)
  assert.equal(entries.length, 3)
  const entry = entries[2]
  assert.equal(entry.id, 'M03')
  assert.equal(entry.date, '2026-12-30')
  assert.equal(entry.title, '整理服务器 DNS 与 Hysteria2')
  assert.equal(entry.short, '服务器整理')
  assert.equal(entry.theme, 'C')
  assert.deepEqual(entry.nodes, ['M01'])
  assert.equal(entry.sessionId, id)
  assert.equal(entry.userCount, 1)
  assert.match(text, /> 覆盖：2026-10-16 → 2026-12-30，共 3 条（M01–M03）。/)
  assert.match(text, /\| M03 \| 2026-12-30 \|/)

  const log = readFileSync(cfg.ingestLogFile, 'utf8')
  assert.match(log, /"entryId":"M03"/)
  assert.match(log, /"source":"model"/)
  const state = loadState(cfg)
  assert.equal(state.lastRun.total, 1)
  assert.equal(state.lastRun.added, 1)
  assert.equal(state.lastRun.failed, 0)
  assert.ok(existsSync(cfg.starMapDataFile))
  const legacy = JSON.parse(readFileSync(cfg.starMapDataFile, 'utf8'))
  assert.equal(legacy.nodes.length, 3)
})

test('start：模型输出坏 JSON → 兜底条目也入库，原因写日志', async () => {
  const dir = makeDir()
  const id = 'session-23456789-0000-0000-0000-000000000000'
  const session = newSession(id, {
    events: [
      eventUser('帮我看看 sing-box 的服务器为什么慢', Date.UTC(2026, 11, 30, 12) + 1000),
      eventAssistant('我先看 DNS。', Date.UTC(2026, 11, 30, 12) + 2000),
    ],
  })
  const { cfg, ingest } = newService({ dir, sessions: [session], llm: fakeLlm('模型说这不是 JSON') })
  await ingest.start([id], 'manual')
  await waitFor(() => !ingest.jobState().running)
  const done = ingest.jobState()
  assert.equal(done.results.length, 1)
  assert.equal(done.results[0].source, 'fallback')
  assert.match(done.results[0].fallbackReason, /不是 JSON/)
  assert.equal(done.results[0].entryId, 'M03')
  const entries = parseIndex(readFileSync(cfg.indexFile, 'utf8'))
  assert.equal(entries.length, 3)
  assert.equal(entries[2].theme, 'C')
  assert.match(entries[2].summary, /sing-box/)
  const log = readFileSync(cfg.ingestLogFile, 'utf8')
  assert.match(log, /"source":"fallback"/)
  assert.match(log, /不是 JSON/)
})

test('start：已入库的会话进 errors，不重复写；不存在的会话也报错', async () => {
  const dir = makeDir()
  const indexedId = 'session-aaaaaaaa-0000-0000-0000-000000000001' // fixture 里 M01 的会话
  const session = sessionRecord({ id: indexedId, events: [eventUser('旧', 1)] })
  const { ingest } = newService({ dir, sessions: [session], llm: fakeLlm(goodJson) })
  await ingest.start([indexedId, 'session-ffffffff-0000-0000-0000-000000000000'], 'manual')
  await waitFor(() => !ingest.jobState().running)
  const done = ingest.jobState()
  assert.equal(done.results.length, 0)
  assert.equal(done.errors.length, 2)
  assert.match(done.errors[0].error, /已经在索引里了/)
  assert.match(done.errors[1].error, /找不到这个会话/)
})

test('autoCheck：只挑闲置的未入库会话；没得挑时返回 nothing', async () => {
  const dir = makeDir()
  const now = Date.now()
  const idleId = 'session-34567890-0000-0000-0000-000000000000'
  const recentId = 'session-45678901-0000-0000-0000-000000000000'
  const idle = sessionRecord({
    id: idleId,
    createdAt: now - 20 * DAY,
    events: [
      eventTitle('闲置的服务器会话', now - 10 * DAY),
      eventUser('十天前的服务器配置', now - 10 * DAY + 1000),
      eventAssistant('好的', now - 10 * DAY + 2000),
    ],
  })
  const recent = sessionRecord({
    id: recentId,
    createdAt: now - 2 * DAY,
    events: [
      eventTitle('刚聊过的会话', now - DAY),
      eventUser('昨天还在聊', now - DAY),
      eventAssistant('在的', now - DAY + 1000),
    ],
  })
  const { cfg, ingest } = newService({ dir, sessions: [idle, recent], llm: fakeLlm(goodJson) })

  const first = await ingest.autoCheck({ manual: false })
  assert.equal(first.status, 'started')
  assert.equal(first.batch, 1)
  assert.equal(first.candidates, 1)
  await waitFor(() => !ingest.jobState().running)
  const done = ingest.jobState()
  assert.equal(done.results.length, 1)
  assert.equal(done.results[0].sessionId, idleId)
  assert.equal(done.results[0].entryId, 'M03')
  assert.equal(loadState(cfg).lastAutoCheckAt !== null, true)

  const second = await ingest.autoCheck({ manual: false })
  assert.equal(second.status, 'nothing')
  assert.equal(second.candidates, 0)
  // 近期的仍未入库
  assert.equal(parseIndex(readFileSync(cfg.indexFile, 'utf8')).length, 3)
  assert.ok(!readFileSync(cfg.indexFile, 'utf8').includes(recentId))
})

test('autoCheck：自动入库关掉时不动手', async () => {
  const dir = makeDir()
  const id = 'session-56789012-0000-0000-0000-000000000000'
  const session = newSession(id)
  const { cfg, ingest } = newService({ dir, sessions: [session], llm: fakeLlm(goodJson) })
  saveSettings(cfg, { autoIngest: false })
  assert.equal(loadSettings(cfg).autoIngest, false)
  const result = await ingest.autoCheck({ manual: true })
  assert.equal(result.status, 'auto-disabled')
  assert.equal(parseIndex(readFileSync(cfg.indexFile, 'utf8')).length, 2)
})
