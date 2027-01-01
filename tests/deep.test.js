import test from 'node:test'
import assert from 'node:assert/strict'

import {
  buildDeepRecallText,
  containsKeyword,
  detectDeepTriggers,
  fuzzyContains,
  keywordFrequencies,
  MATCH_TIERS,
  makeDeepTriggerMessage,
  matchKeyword,
  renderDeepBlock,
  userTextOfMessages,
} from '../lib/deep.js'
import { parseIndex } from '../lib/store.js'
import { fixtureIndexText } from './helpers.js'

test('containsKeyword：中文/空格归一化，短英文词有边界', () => {
  assert.equal(containsKeyword('给我找个香港 ip 呗', '香港 IP'), true)
  assert.equal(containsKeyword('给我找个香港IP呗', '香港 IP'), true)
  assert.equal(containsKeyword('pip install foo', 'IP'), false)
  assert.equal(containsKeyword('这个 ip 地址', 'IP'), true)
  assert.equal(containsKeyword('i love you', 'I LOVE YOU'), true)
  assert.equal(containsKeyword('随便聊聊', '第一条'), false)
  assert.equal(containsKeyword('我想听你唱首歌', '唱歌'), true)
  assert.equal(containsKeyword('还记得香港的 IP 吗', '香港 IP'), true)
  assert.equal(containsKeyword('还记得香港那边的 IP 吗', '香港 IP'), true)
  assert.equal(containsKeyword('唱到一半忘了词', '唱歌'), false)
  assert.equal(containsKeyword('唱。歌', '唱歌'), false)
})

test('matchKeyword：分层记录把握，多段词各段都在也能命中', () => {
  assert.equal(matchKeyword('香港 IP 配置', '香港 IP').tier, 'exact')
  assert.equal(matchKeyword('香港IP配置', '香港 IP').tier, 'compact')
  const parts = matchKeyword('香港那边的 IP 还记得吗', '香港 IP')
  assert.equal(parts.tier, 'parts')
  assert.ok(parts.score < MATCH_TIERS.compact.score)
  const jump = matchKeyword('我想听你唱首歌', '唱歌')
  assert.equal(jump.tier, 'jump')
  assert.equal(jump.gap, 1)
  assert.equal(matchKeyword('想听你说话', '想你'), null)
  assert.equal(matchKeyword('pip install', 'IP'), null)
  assert.equal(matchKeyword('I really love you', 'I LOVE YOU').tier, 'parts')
  assert.equal(matchKeyword('唱。歌', '唱歌'), null)
})

test('fuzzyContains：中文跳字最多夹两个字，英文不参与', () => {
  assert.equal(fuzzyContains('唱首歌', '唱歌'), true)
  assert.equal(fuzzyContains('唱一首歌', '唱歌'), true)
  assert.equal(fuzzyContains('唱的什么歌', '唱歌'), false)
  assert.equal(fuzzyContains('想听你说话', '想你'), false)
  assert.equal(fuzzyContains('pip install', 'IP'), false)
})

test('keywordFrequencies：同一个词在一条里重复只算一次', () => {
  const entries = [
    { id: 'M01', keywords: ['测试', '测试', '一'] },
    { id: 'M02', keywords: ['测试', '二'] },
  ]
  assert.equal(keywordFrequencies(entries).get('测试'), 2)
})

test('detectDeepTriggers：命中条目 + 沿节点图一跳关联，按分数排序', () => {
  const entries = parseIndex(fixtureIndexText())
  const hit = detectDeepTriggers(entries, '还记得第一条吗')
  assert.deepEqual(hit.direct.map((item) => item.entry.id), ['M01'])
  assert.deepEqual(hit.direct[0].matched, ['第一条'])
  assert.deepEqual(hit.related.map((item) => item.entry.id), ['M02'])
  assert.deepEqual(hit.related[0].from, ['M01'])
  assert.deepEqual(hit.keywords, ['第一条'])

  const none = detectDeepTriggers(entries, '今天天气不错')
  assert.equal(none.direct.length, 0)
  assert.equal(none.related.length, 0)
})

test('detectDeepTriggers：出现在太多条记忆里的通用词不触发', () => {
  const entries = Array.from({ length: 5 }, (_, index) => ({
    id: `M0${index + 1}`,
    keywords: ['常用词'],
    nodes: [],
  }))
  assert.equal(detectDeepTriggers(entries, '常用词').direct.length, 0)
  assert.equal(detectDeepTriggers(entries, '常用词', { maxKeywordFrequency: 5 }).direct.length, 5)
})

test('detectDeepTriggers：高把握的精确命中排在跳字命中前面', () => {
  const entries = [
    { id: 'M01', keywords: ['唱歌'], nodes: [] },
    { id: 'M02', keywords: ['第一条'], nodes: [] },
  ]
  const hit = detectDeepTriggers(entries, '唱首歌，第一条')
  assert.deepEqual(hit.direct.map((item) => item.entry.id), ['M02', 'M01'])
  assert.deepEqual(
    hit.direct.map((item) => item.bestTier),
    ['exact', 'jump'],
  )
  assert.ok(hit.direct[0].matches[0].score > hit.direct[1].matches[0].score)
})

test('renderDeepBlock：带命中、关联、原话和核对提醒，超长会截断', () => {
  const entries = parseIndex(fixtureIndexText())
  const hit = detectDeepTriggers(entries, '第一条')
  const text = renderDeepBlock({
    ...hit,
    snippets: '■ M01 U1: 第一条原话',
    cfg: { recallScript: '/path/to/dsh-memory/recall.py' },
  })
  assert.match(text, /^## 记忆关键词触发（dsh-memory 深检索）/)
  assert.match(text, /不是用户刚说的话/)
  assert.match(text, /### M01 · 2026-10-16 · 第一条/)
  assert.match(text, /命中关键词：第一条/)
  assert.match(text, /关联条目（沿「节点」图一跳）/)
  assert.match(text, /M02 · 2026-11-21 · 第二条/)
  assert.match(text, /recall\.py --session aaaaaaaa/)
  assert.match(text, /第一条原话/)
  assert.match(text, /核对原话/)

  const short = renderDeepBlock({ ...hit, snippets: '', cfg: {}, maxChars: 80 })
  assert.ok(short.length < 150)
  assert.match(short, /已截断/)
})

test('buildDeepRecallText：没有命中返回空串；不取原话时只注入目录级内容', async () => {
  const entries = parseIndex(fixtureIndexText())
  const miss = await buildDeepRecallText({ entries, message: '无关的话', cfg: {} })
  assert.equal(miss.text, '')

  const hit = await buildDeepRecallText({
    entries,
    message: '第一条',
    cfg: { recallScript: '/definitely/not/here/recall.py' },
    fetchSnippets: false,
  })
  assert.match(hit.text, /M01 · 2026-10-16 · 第一条/)
  assert.match(hit.text, /M02 · 2026-11-21 · 第二条/)
})

test('makeDeepTriggerMessage：user 消息、source.kind=dsh-memory、每次新 id', () => {
  const first = makeDeepTriggerMessage('记忆内容')
  const second = makeDeepTriggerMessage('记忆内容')
  assert.equal(first.role, 'user')
  assert.equal(first.source.kind, 'dsh-memory')
  assert.equal(first.source.form, 'snapshot')
  assert.equal(first.source.sections[0].name, 'dsh-memory:deep-recall')
  assert.equal(first.source.sections[0].text, '记忆内容')
  assert.equal(first.content[0].text, '记忆内容')
  assert.notEqual(first.id, second.id)
})

test('userTextOfMessages：只取真人消息，跳过注入上下文与工具结果', () => {
  const messages = [
    { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '第一句' }] },
    { role: 'user', source: { kind: 'time-context' }, content: [{ type: 'text', text: '时间' }] },
    { role: 'assistant', source: { kind: 'model' }, content: [{ type: 'text', text: '回答' }] },
    { role: 'user', source: { kind: 'user' }, content: [{ type: 'image' }, { type: 'text', text: '第二句' }] },
  ]
  assert.equal(userTextOfMessages(messages), '第一句\n第二句')
  assert.equal(userTextOfMessages([]), '')
})
