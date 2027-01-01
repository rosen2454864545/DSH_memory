import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { apply } from '../lib/index.js'
import { loadSettings, saveSettings } from '../lib/config.js'
import { parseIndex } from '../lib/store.js'
import {
  DAY,
  callRoute,
  eventAssistant,
  eventTitle,
  eventUser,
  fakeLlm,
  fixtureIndexText,
  makeConfig,
  makeCtx,
  makeDir,
  sessionRecord,
  waitFor,
  writeFixtureIndex,
} from './helpers.js'

const goodJson = JSON.stringify({
  title: 'API 入库测试',
  short: 'API 入库',
  keywords: ['API', '入库', '测试'],
  summary: '通过 HTTP API 入库了一条记忆。',
  theme: 'E',
  links: ['M01'],
})

function setup(extraEvents) {
  const dir = makeDir()
  writeFixtureIndex(dir)
  const cfg = makeConfig(dir)
  const now = Date.now()
  const idleId = 'session-11111111-0000-0000-0000-000000000000'
  const idle = sessionRecord({
    id: idleId,
    cwd: '/work/alpha',
    createdAt: now - 20 * DAY,
    events: extraEvents ?? [
      eventTitle('闲置的 API 测试会话', now - 10 * DAY),
      eventUser('十天前的一段 API 对话', now - 10 * DAY + 1000),
      eventAssistant('好', now - 10 * DAY + 2000),
    ],
  })
  const recent = sessionRecord({
    id: 'session-22222222-0000-0000-0000-000000000000',
    cwd: '/work/beta',
    createdAt: now - 2 * DAY,
    events: [
      eventTitle('昨天在 beta 的会话', now - DAY),
      eventUser('beta 里的会话', now - DAY),
      eventAssistant('嗯', now - DAY + 1000),
    ],
  })
  const ctx = makeCtx({ sessions: [idle, recent], llm: fakeLlm(goodJson) })
  apply(ctx, cfg)
  assert.equal(ctx.contexts.length, 1)
  assert.equal(ctx.routes.length, 1)
  return { dir, cfg, ctx, idle, recent, idleId }
}

test('apply：注册 dsh-memory:catalog 并遵守开关 / CWD 白名单 / 子代理', () => {
  const { cfg, ctx } = setup()
  const def = ctx.contexts[0]
  assert.equal(def.name, 'dsh-memory:catalog')
  assert.equal(def.order, 265)
  const alpha = { agent: { session: { header: { cwd: '/work/alpha', delegationDepth: 0 } } } }
  const beta = { agent: { session: { header: { cwd: '/work/beta', delegationDepth: 0 } } } }
  assert.match(def.text(alpha), /^## 跨对话记忆（dsh-memory 插件）/)
  assert.match(def.text(alpha), /M01 10-16 第一条/)
  assert.equal(def.text({ agent: { session: { header: { cwd: '/work/alpha', delegationDepth: 1 } } } }), '')

  saveSettings(cfg, { cwdWhitelist: ['/work/beta'] })
  assert.equal(def.text(alpha), '')
  assert.match(def.text(beta), /M01 10-16/)

  saveSettings(cfg, { enabled: false })
  assert.equal(def.text(beta), '')

  saveSettings(cfg, { enabled: true, includeCatalog: false, cwdWhitelist: [] })
  const pointer = def.text(alpha)
  assert.match(pointer, /记忆记录/)
  assert.ok(!pointer.includes('M01 10-16'))

  assert.equal(loadSettings(cfg).includeCatalog, false)
})

test('HTTP API：state → sessions → state 保存 → preview → entries → 星图 → ingest', async () => {
  const { cfg, ctx, idleId } = setup()
  const handler = ctx.routes[0].handler
  const get = (path) => callRoute(handler, 'GET', '/api/dsh-memory' + path)
  const post = (path, body) => callRoute(handler, 'POST', '/api/dsh-memory' + path, body)

  let res = await get('/state')
  assert.equal(res.status, 200)
  assert.equal(res.json.counts.entries, 2)
  assert.equal(res.json.counts.sessions, 2)
  assert.ok(res.json.knownCwds.includes('/work/alpha'))
  assert.ok(res.json.knownCwds.includes('/work/beta'))
  assert.equal(res.json.settings.enabled, true)
  assert.equal(res.json.settings.deepRecall, true)
  assert.equal(res.json.version, '0.3.1')

  res = await get('/sessions')
  assert.equal(res.status, 200)
  assert.equal(res.json.candidates.length, 2)
  assert.equal(res.json.counts.candidates, 2)
  const idleCand = res.json.candidates.find((c) => c.id === idleId)
  assert.equal(idleCand.idleReady, true)

  res = await get('/preview')
  assert.equal(res.status, 200)
  assert.ok(res.json.chars > 100)
  assert.equal(res.json.wouldInject, true)
  assert.match(res.json.text, /M01 10-16/)

  res = await get('/entries')
  assert.equal(res.status, 200)
  assert.equal(res.json.entries.length, 2)
  assert.equal(res.json.entries[0].themeColor, '#f472b6')

  res = await get('/star-map.html')
  assert.equal(res.status, 200)
  assert.match(res.headers['content-type'], /text\/html/)
  assert.match(res.text, /data-id="M01"/)
  assert.ok(!/__[A-Z_]+__/.test(res.text))

  // 保存设置：只留指针 + 白名单 alpha + 关自动入库
  res = await post('/state', {
    includeCatalog: false,
    deepRecall: false,
    cwdWhitelist: ['/work/alpha', '/work/alpha/'],
    autoIngest: false,
    idleDays: 30,
  })
  assert.equal(res.status, 200)
  assert.equal(res.json.settings.includeCatalog, false)
  assert.equal(res.json.settings.deepRecall, false)
  assert.deepEqual(res.json.settings.cwdWhitelist, ['/work/alpha'])
  assert.equal(res.json.settings.autoIngest, false)
  assert.equal(res.json.settings.idleDays, 30)

  // 白名单生效：beta 被排除
  res = await get('/sessions')
  assert.equal(res.json.candidates.length, 1)
  assert.equal(res.json.candidates[0].id, idleId)
  assert.equal(res.json.counts.excludedByCwd, 1)

  // 预览现在只有指针
  res = await get('/preview')
  assert.match(res.json.text, /记忆记录/)
  assert.ok(!res.json.text.includes('M01 10-16'))
  // 白名单外 cwd 的预览 wouldInject=false
  res = await get('/preview?cwd=' + encodeURIComponent('/work/beta'))
  assert.equal(res.json.wouldInject, false)
  assert.equal(res.json.current.whitelisted, false)

  // 手动入库（即便自动入库是关的）
  res = await post('/ingest', { ids: [idleId] })
  assert.equal(res.status, 200)
  assert.equal(res.json.job.running, true)
  await waitFor(async () => {
    const jobRes = await get('/job')
    return jobRes.json.job && !jobRes.json.job.running
  })
  res = await get('/job')
  assert.equal(res.json.job.results.length, 1)
  assert.equal(res.json.job.results[0].entryId, 'M03')
  assert.equal(res.json.job.results[0].source, 'model')

  res = await get('/entries')
  assert.equal(res.json.entries.length, 3)
  assert.equal(res.json.entries[2].title, 'API 入库测试')
  assert.equal(parseIndex(readFileSync(cfg.indexFile, 'utf8')).length, 3)

  res = await get('/nope')
  assert.equal(res.status, 404)
  assert.equal(res.json.ok, false)
})

test('HTTP API：auto-check 在自动关闭时返回 auto-disabled', async () => {
  const { cfg, ctx } = setup()
  saveSettings(cfg, { autoIngest: false })
  const handler = ctx.routes[0].handler
  const res = await callRoute(handler, 'POST', '/api/dsh-memory/auto-check', {})
  assert.equal(res.status, 200)
  assert.equal(res.json.status, 'auto-disabled')
})

test('HTTP API：小于压缩阈值的 JSON 会被填充，避免宿主 gzip 中间件挂住', async () => {
  const { ctx } = setup()
  const handler = ctx.routes[0].handler
  for (const path of ['/state', '/sessions', '/job', '/nope']) {
    const res = await callRoute(handler, 'GET', '/api/dsh-memory' + path)
    assert.ok(Buffer.byteLength(res.text) >= 1400, `${path} 只有 ${Buffer.byteLength(res.text)} 字节`)
    assert.equal(typeof res.json, 'object')
  }
})
