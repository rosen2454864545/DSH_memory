import test from 'node:test'
import assert from 'node:assert/strict'

import { apply } from '../lib/index.js'
import { saveSettings } from '../lib/config.js'
import {
  fakeLlm,
  fixtureIndexText,
  makeConfig,
  makeCtx,
  makeDir,
  writeFixtureIndex,
} from './helpers.js'

function setup() {
  const dir = makeDir()
  writeFixtureIndex(dir)
  const cfg = makeConfig(dir)
  const ctx = makeCtx({ llm: fakeLlm('{}') })
  apply(ctx, cfg)
  const handlers = (ctx.listeners.get('agent/pre-step') ?? []).map((item) => item.handler)
  assert.equal(handlers.length, 1)
  return { dir, cfg, ctx, preStep: handlers[0] }
}

const agent = { session: { header: { cwd: '/work/alpha', delegationDepth: 0 } } }

function userMessage(text, kind = 'user') {
  return {
    id: 'm-user-' + text,
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind },
  }
}

function decisionOf(messages) {
  return { kind: 'enter', messages }
}

test('agent/pre-step：命中关键词时追加一条 dsh-memory 上下文，原消息保留', async () => {
  const { preStep } = setup()
  const original = userMessage('还记得第一条吗')
  const decision = decisionOf([original])
  const result = await preStep({ agent, turn: 1, step: 1 }, async () => decision)
  assert.equal(result.messages.length, 2)
  assert.equal(result.messages[0], original)
  const trigger = result.messages[1]
  assert.equal(trigger.role, 'user')
  assert.equal(trigger.source.kind, 'dsh-memory')
  assert.match(trigger.content[0].text, /^## 记忆关键词触发/)
  assert.match(trigger.content[0].text, /### M01 · 2026-10-16 · 第一条/)
  assert.match(trigger.content[0].text, /M02 · 2026-11-21 · 第二条/)
  assert.notEqual(trigger.id, original.id)
})

test('agent/pre-step：没命中、非真人消息、reject 都不追加', async () => {
  const { preStep } = setup()
  let result = await preStep({ agent }, async () => decisionOf([userMessage('今天天气不错')]))
  assert.equal(result.messages.length, 1)

  result = await preStep({ agent }, async () => decisionOf([userMessage('第一条', 'time-context')]))
  assert.equal(result.messages.length, 1)

  const rejected = { kind: 'reject', reason: 'no' }
  result = await preStep({ agent }, async () => rejected)
  assert.equal(result, rejected)
})

test('agent/pre-step：开关 / 白名单 / 子代理会拦下深检索', async () => {
  const { cfg, preStep } = setup()
  const message = userMessage('第一条')

  saveSettings(cfg, { deepRecall: false })
  let result = await preStep({ agent }, async () => decisionOf([message]))
  assert.equal(result.messages.length, 1)

  saveSettings(cfg, { deepRecall: true, enabled: false })
  result = await preStep({ agent }, async () => decisionOf([message]))
  assert.equal(result.messages.length, 1)

  saveSettings(cfg, { enabled: true, cwdWhitelist: ['/work/beta'] })
  result = await preStep({ agent }, async () => decisionOf([message]))
  assert.equal(result.messages.length, 1)

  const subAgent = { session: { header: { cwd: '/work/beta', delegationDepth: 1 } } }
  saveSettings(cfg, { cwdWhitelist: [] })
  result = await preStep({ agent: subAgent }, async () => decisionOf([message]))
  assert.equal(result.messages.length, 1)
})

test('catalog 注入里会说明深检索已开启；关闭后不再出现', () => {
  const { cfg, ctx } = setup()
  const def = ctx.contexts[0]
  const context = { agent: { session: { header: { cwd: '/work/alpha', delegationDepth: 0 } } } }
  assert.match(def.text(context), /深检索已开启/)
  saveSettings(cfg, { deepRecall: false })
  assert.ok(!def.text(context).includes('深检索已开启'))
})
