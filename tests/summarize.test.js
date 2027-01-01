import test from 'node:test'
import assert from 'node:assert/strict'

import { parseIndex } from '../lib/store.js'
import {
  buildSummarizePrompt,
  defaultModelRoute,
  fallbackSummary,
  guessKeywords,
  guessLinks,
  guessTheme,
  parseJsonObject,
  sanitizeSummary,
  streamModelText,
  summarizeSession,
} from '../lib/summarize.js'
import { fixtureIndexText, makeCtx } from './helpers.js'

const entries = parseIndex(fixtureIndexText())
const data = {
  id: 'session-11111111-0000-0000-0000-000000000001',
  sid: '11111111',
  title: '帮我测试服务器配置',
  cwd: '/work/alpha',
  createdAt: Date.UTC(2026, 11, 30),
  userCount: 1,
  assistantCount: 1,
  messages: [
    { role: 'user', text: '帮我看看 sing-box 的香港服务器，DNS 怎么配？' },
    { role: 'assistant', text: '先看 DNS 写法，再用 Hysteria2 验证。' },
  ],
}

test('parseJsonObject：围栏 / 前后废话 / 非对象', () => {
  assert.deepEqual(parseJsonObject('{"a":1}'), { a: 1 })
  assert.deepEqual(parseJsonObject('```json\n{"a":2}\n```'), { a: 2 })
  assert.deepEqual(parseJsonObject('好的，结果是 {"a":3} 以上'), { a: 3 })
  assert.equal(parseJsonObject('not json'), null)
  assert.equal(parseJsonObject('[1,2]'), null)
  assert.equal(parseJsonObject(''), null)
})

test('guessTheme：按关键词规则兜底', () => {
  assert.equal(guessTheme('香港服务器 sing-box DNS'), 'C')
  assert.equal(guessTheme('唱首歌 简谱 大肥鱼'), 'B')
  assert.equal(guessTheme('一个插件的设置页'), 'E')
  assert.equal(guessTheme('讲个晚安故事'), 'A')
  assert.equal(guessTheme('随便的一堆文字'), 'F')
})

test('guessLinks / guessKeywords', () => {
  assert.deepEqual(guessLinks(entries, '这是第一条'), ['M01'])
  assert.deepEqual(guessLinks(entries, '测试'), ['M01', 'M02'])
  const keywords = guessKeywords(data)
  assert.ok(Array.isArray(keywords))
  assert.ok(keywords.length > 0)
  assert.ok(keywords.every((word) => typeof word === 'string' && word.length >= 2))
})

test('sanitizeSummary：去重/截断/非法值兜底/只保留已存在的关联', () => {
  const raw = {
    title: ' 新标题 ',
    short: '短名',
    keywords: ['一', '一', '二', '三', '四', '五', '六', '七', '八', '九'],
    summary: '一句话摘要',
    theme: 'C',
    links: ['M01', 'M99', 'M01', 'M02'],
    anchors: 'U1 第一句',
  }
  const out = sanitizeSummary(raw, { entries, data })
  assert.equal(out.title, '新标题')
  assert.equal(out.short, '短名')
  assert.deepEqual(out.keywords, ['一', '二', '三', '四', '五', '六', '七', '八'])
  assert.equal(out.theme, 'C')
  assert.deepEqual(out.links, ['M01', 'M02'])
  assert.equal(out.relation, '自动关联：M01、M02')
  assert.equal(out.anchors, 'U1 第一句')

  const invalid = sanitizeSummary({ theme: 'Z', title: '', keywords: 'oops', links: [] }, { entries, data })
  assert.ok(['A', 'B', 'C', 'D', 'E', 'F'].includes(invalid.theme))
  assert.equal(invalid.title, data.title)
  assert.ok(invalid.keywords.length > 0)
  assert.deepEqual(invalid.links, guessLinks(entries, `${invalid.title} ${invalid.keywords.join(' ')} ${invalid.summary}`))
  assert.equal(invalid.relation, invalid.links.length > 0 ? `自动关联：${invalid.links.join('、')}` : '自动入库（暂时没有关联）')
})

test('fallbackSummary：第一句话就能成摘要', () => {
  const out = fallbackSummary({ entries, data })
  assert.equal(out.title, data.title)
  assert.match(out.summary, /sing-box/)
  assert.ok(out.keywords.length > 0)
  assert.equal(out.theme, 'C')
  assert.equal(out.source, undefined)
})

test('streamModelText：拼 text-delta、支持 block-end 兜底、处理结束原因', async () => {
  const hello = {
    get: (name) =>
      name === 'llm'
        ? {
            stream: async function* () {
              yield { type: 'text-delta', index: 0, text: '你' }
              yield { type: 'text-delta', index: 0, text: '好' }
              yield { type: 'block-end', index: 0, block: { type: 'text', text: '你好' } }
              yield { type: 'finish', reason: { kind: 'stop' } }
            },
          }
        : undefined,
  }
  assert.equal(await streamModelText(hello, { provider: 'p', model: 'm', system: 's', user: 'u' }), '你好')

  const blockOnly = {
    get: (name) =>
      name === 'llm'
        ? {
            stream: async function* () {
              yield { type: 'block-end', index: 1, block: { type: 'text', text: '块文本' } }
              yield { type: 'finish', reason: { kind: 'stop' } }
            },
          }
        : undefined,
  }
  assert.equal(await streamModelText(blockOnly, { provider: 'p', model: 'm', system: 's', user: 'u' }), '块文本')

  const failed = {
    get: (name) =>
      name === 'llm'
        ? {
            stream: async function* () {
              yield { type: 'finish', reason: { kind: 'error', failure: { message: '额度没了' } } }
            },
          }
        : undefined,
  }
  await assert.rejects(() => streamModelText(failed, { provider: 'p', model: 'm', system: 's', user: 'u' }), /额度没了/)

  const empty = {
    get: (name) => (name === 'llm' ? { stream: async function* () { yield { type: 'finish', reason: { kind: 'stop' } } } } : undefined),
  }
  await assert.rejects(() => streamModelText(empty, { provider: 'p', model: 'm', system: 's', user: 'u' }), /没有返回文本/)

  await assert.rejects(
    () => streamModelText({ get: () => undefined }, { provider: 'p', model: 'm', system: 's', user: 'u' }),
    /llm 服务不可用/,
  )
})

test('summarizeSession：模型成功走 model；坏 JSON / 抛错走兜底并带原因', async () => {
  const good = makeCtx({
    llm: {
      async *stream() {
        yield {
          type: 'text-delta',
          index: 0,
          text: JSON.stringify({
            title: '香港服务器 DNS 配置',
            short: '香港DNS',
            keywords: ['香港', 'sing-box', 'DNS', 'Hysteria2', '服务器'],
            summary: '讨论了香港服务器的 DNS 与 Hysteria2 验证。',
            theme: 'C',
            links: ['M01'],
            anchors: 'U1 问配置',
          }),
        }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    },
  })
  const settings = { summarizeWithModel: true }
  const modelResult = await summarizeSession({ ctx: good, data, entries, settings })
  assert.equal(modelResult.source, 'model')
  assert.equal(modelResult.title, '香港服务器 DNS 配置')
  assert.equal(modelResult.theme, 'C')
  assert.deepEqual(modelResult.links, ['M01'])
  assert.equal(modelResult.error, null)
  assert.deepEqual(modelResult.model, { provider: 'deepseek-official', model: 'deepseek-flash' })

  const badJson = makeCtx({ llm: { async *stream() { yield { type: 'text-delta', index: 0, text: '不是 JSON' }; yield { type: 'finish', reason: { kind: 'stop' } } } } })
  const badResult = await summarizeSession({ ctx: badJson, data, entries, settings })
  assert.equal(badResult.source, 'fallback')
  assert.match(badResult.error, /不是 JSON/)
  assert.equal(badResult.title, data.title)

  const boom = makeCtx({ llm: { async *stream() { throw new Error('网络断开了') } } })
  const boomResult = await summarizeSession({ ctx: boom, data, entries, settings })
  assert.equal(boomResult.source, 'fallback')
  assert.match(boomResult.error, /网络断开了/)

  let called = false
  const noModel = makeCtx({ llm: { async *stream() { called = true } } })
  const offResult = await summarizeSession({ ctx: noModel, data, entries, settings: { summarizeWithModel: false } })
  assert.equal(offResult.source, 'fallback')
  assert.equal(offResult.error, null)
  assert.equal(called, false)
})

test('defaultModelRoute / buildSummarizePrompt', () => {
  assert.deepEqual(defaultModelRoute(makeCtx()), { provider: 'deepseek-official', model: 'deepseek-flash' })
  const prompt = buildSummarizePrompt({ data, entries })
  assert.match(prompt, /已有记忆目录/)
  assert.match(prompt, /M01 第一条/)
  assert.match(prompt, /\[你\] 帮我看看 sing-box/)
  assert.match(prompt, /\[我\] 先看 DNS 写法/)
  assert.match(prompt, /只用来挑选 links/)
})
