import test from 'node:test'
import assert from 'node:assert/strict'

import { parseIndex } from '../lib/store.js'
import {
  buildDigest,
  collectSessionCandidates,
  listSessionRecords,
  readSessionData,
  textOfContent,
} from '../lib/sessions.js'
import {
  eventAssistant,
  eventTitle,
  eventUser,
  fixtureIndexText,
  makeCtx,
  sessionRecord,
} from './helpers.js'

test('textOfContent：只拼 text 块', () => {
  assert.equal(
    textOfContent([
      { type: 'text', text: '你好' },
      { type: 'image' },
      { type: 'text', text: '世界' },
    ]),
    '你好\n世界',
  )
  assert.equal(textOfContent(null), '')
  assert.equal(textOfContent([{ type: 'text', text: '' }]), '')
})

test('readSessionData：只取真人消息，跳过注入与继承事件', async () => {
  const t = 1_000_000
  const item = sessionRecord({
    id: 'session-11111111-0000-0000-0000-000000000001',
    cwd: '/work/alpha',
    createdAt: 100,
    inherited: 1,
    events: [
      eventUser('父会话的旧消息', t - 500), // seq 1，会被继承计数跳过
      eventTitle('第一个标题', t),
      eventUser('真正的用户消息', t + 1000),
      eventUser('注入的运行时上下文', t + 2000, 'runtime-context'),
      eventAssistant('助手回答', t + 3000),
    ],
  })
  const ctx = makeCtx({ sessions: [item] })
  const data = await readSessionData(ctx, item.record)
  assert.equal(data.title, '第一个标题')
  assert.equal(data.userCount, 1)
  assert.equal(data.assistantCount, 1)
  assert.equal(data.messages.length, 2)
  assert.deepEqual(data.messages.map((m) => m.role), ['user', 'assistant'])
  assert.equal(data.messages[0].text, '真正的用户消息')
  assert.equal(data.lastActiveAt, t + 3000)
  assert.equal(data.cwd, '/work/alpha')
  assert.equal(data.delegationDepth, 0)
})

test('readSessionData：没有标题时用第一句用户消息兜底', async () => {
  const item = sessionRecord({
    id: 'session-22222222-0000-0000-0000-000000000002',
    createdAt: 10,
    events: [eventUser('帮我看看这个问题\n第二行', 100), eventAssistant('好', 200)],
  })
  const ctx = makeCtx({ sessions: [item] })
  const data = await readSessionData(ctx, item.record)
  assert.equal(data.title, '帮我看看这个问题')
  assert.equal(data.lastActiveAt, 200)
})

test('buildDigest：超长时保留头尾、中间省略', () => {
  const messages = Array.from({ length: 10 }, (_, index) => ({
    role: index % 2 === 0 ? 'user' : 'assistant',
    text: '消息' + index + ' ' + 'x'.repeat(40),
  }))
  const full = buildDigest({ messages }, 10000)
  assert.match(full, /^\[你\] 消息0/)
  assert.equal(full.split('\n').length, 10)
  const short = buildDigest({ messages }, 400)
  assert.ok(short.includes('中间省略'))
  assert.match(short, /消息0/)
  assert.match(short, /消息9/)
  assert.ok(short.length < full.length)
  assert.equal(buildDigest({ messages: [] }, 400), '')
})

test('listSessionRecords：没有 sessionQuery 时退化到 sessions 服务', async () => {
  const ctx = {
    get(name) {
      if (name !== 'sessions') return undefined
      return {
        list: () => [{ id: 'session-x', header: { id: 'session-x', cwd: '/w' } }],
      }
    },
  }
  const result = await listSessionRecords(ctx)
  assert.equal(result.source, 'sessions')
  assert.equal(result.records.length, 1)
  assert.ok(result.warnings.length > 0)
})

test('collectSessionCandidates：计数、白名单、闲置、当前/进行中、子代理', async () => {
  const now = 200 * 24 * 60 * 60 * 1000
  const day = 24 * 60 * 60 * 1000
  const mk = (id, options) =>
    sessionRecord({
      id: 'session-' + id + '-0000-0000-0000-000000000000',
      createdAt: now - 30 * day,
      ...options,
      events: options?.events ?? [
        eventUser('会话 ' + id, now - (options?.idleDays ?? 1) * day),
        eventAssistant('好的', now - (options?.idleDays ?? 1) * day + 1000),
      ],
    })

  const indexed = sessionRecord({
    id: 'session-aaaaaaaa-0000-0000-0000-000000000001',
    createdAt: now - 30 * day,
    events: [eventUser('已入库', now - day)],
  })
  const idle = mk('11111111', { cwd: '/work/alpha', idleDays: 10, events: [eventUser('闲置十天', now - 10 * day)] })
  const recent = mk('22222222', { cwd: '/work/alpha', idleDays: 1 })
  const beta = mk('33333333', { cwd: '/work/beta', idleDays: 10 })
  const sub = sessionRecord({
    id: 'session-44444444-0000-0000-0000-000000000000',
    cwd: '/work/alpha',
    createdAt: now - 30 * day,
    delegationDepth: 1,
    events: [eventUser('子代理', now - day)],
  })
  const empty = sessionRecord({
    id: 'session-55555555-0000-0000-0000-000000000000',
    cwd: '/work/alpha',
    createdAt: now - 30 * day,
    events: [eventTitle('空会话', now - 5 * day)],
  })
  const current = mk('66666666', { cwd: '/work/alpha', idleDays: 1 })
  const live = mk('77777777', { cwd: '/work/alpha', idleDays: 10, live: true })

  const sessions = [indexed, idle, recent, beta, sub, empty, current, live]
  const ctx = makeCtx({ sessions })
  const entries = parseIndex(fixtureIndexText())
  const settings = { cwdWhitelist: [], idleDays: 7 }

  const all = await collectSessionCandidates({
    ctx,
    entries,
    settings,
    currentSessionId: current.record.header.id,
    now,
  })
  assert.equal(all.counts.all, 8)
  assert.equal(all.counts.indexed, 1)
  assert.equal(all.counts.unindexed, 7)
  assert.equal(all.counts.excludedSubagent, 1)
  assert.equal(all.counts.excludedByCwd, 0)
  assert.equal(all.counts.empty, 1)
  assert.equal(all.counts.current, 1)
  assert.equal(all.counts.candidates, 5) // idle / recent / beta / current / live
  assert.equal(all.candidates.length, 5)

  const idleCand = all.candidates.find((c) => c.id === idle.record.header.id)
  assert.equal(idleCand.idleReady, true)
  assert.equal(idleCand.selectable, true)
  assert.equal(idleCand.idleDays, 10)

  const recentCand = all.candidates.find((c) => c.id === recent.record.header.id)
  assert.equal(recentCand.idleReady, false)
  assert.equal(recentCand.selectable, true)

  const currentCand = all.candidates.find((c) => c.id === current.record.header.id)
  assert.equal(currentCand.isCurrent, true)
  assert.equal(currentCand.selectable, false)
  assert.equal(currentCand.idleReady, false)

  const liveCand = all.candidates.find((c) => c.id === live.record.header.id)
  assert.equal(liveCand.live, true)
  assert.equal(liveCand.selectable, false)
  assert.equal(liveCand.idleReady, false)

  // CWD 白名单只放 /work/alpha → beta 被排除
  const restricted = await collectSessionCandidates({
    ctx,
    entries,
    settings: { cwdWhitelist: ['/work/alpha'], idleDays: 7 },
    currentSessionId: '',
    now,
  })
  assert.equal(restricted.counts.excludedByCwd, 1)
  assert.ok(!restricted.candidates.some((c) => c.id === beta.record.header.id))
  // currentSessionId 传空时，current 会话变成可手选、但仍不算闲置
  const after = restricted.candidates.find((c) => c.id === current.record.header.id)
  assert.equal(after.isCurrent, false)
  assert.equal(after.idleReady, false)
  assert.equal(after.selectable, true)
})
