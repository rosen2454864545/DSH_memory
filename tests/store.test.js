import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import {
  appendEntriesToIndex,
  buildAdjacency,
  buildStarMapData,
  catalogEntries,
  catalogLine,
  createIndexStore,
  entriesForClient,
  legacyStarMapData,
  nextEntryId,
  parseIndex,
  rangeOf,
  renderCatalogBlock,
  renderEntryBlock,
  sortedLinks,
} from '../lib/store.js'
import { fixtureIndexText, makeConfig, makeDir, writeFixtureIndex } from './helpers.js'

test('parseIndex：标题行 + 字段（会话/短名/主题/节点/关键词/事件/关联/锚点）', () => {
  const entries = parseIndex(fixtureIndexText())
  assert.equal(entries.length, 2)
  const first = entries[0]
  assert.equal(first.id, 'M01')
  assert.equal(first.date, '2026-10-16')
  assert.equal(first.title, '第一条')
  assert.equal(first.sessionId, 'session-aaaaaaaa-0000-0000-0000-000000000001')
  assert.equal(first.sid, 'aaaaaaaa')
  assert.equal(first.userCount, 2)
  assert.equal(first.short, '第一条')
  assert.equal(first.theme, 'A')
  assert.deepEqual(first.nodes, ['M02'])
  assert.deepEqual(first.keywords, ['测试', '第一条'])
  assert.equal(first.summary, '第一条事件')
  assert.equal(first.relation, 'M02')
  assert.equal(first.anchors, 'U1')
})

test('parseIndex：关键词里的斜杠不拆（3.65MB/s）', () => {
  const text = fixtureIndexText().replace('- 关键词：测试 / 第一条', '- 关键词：香港 IP / 3.65MB/s / DNS')
  const entries = parseIndex(text)
  assert.deepEqual(entries[0].keywords, ['香港 IP', '3.65MB/s', 'DNS'])
})

test('parseIndex：缺字段时短名/主题有兜底，节点非法值被丢掉，编号按数字排序', () => {
  const text = [
    '### M10 · 2026-11-01 · 十号条目',
    '- 会话：`session-cccccccc-0000-0000-0000-000000000003`（U1）',
    '- 关键词：甲 / 乙',
    '',
    '### M02 · 2026-10-01 · 二号条目',
    '- 会话：`session-dddddddd-0000-0000-0000-000000000004`',
    '- 主题：Z',
    '- 节点：M10 bad M999',
    '',
  ].join('\n')
  const entries = parseIndex(text)
  assert.deepEqual(entries.map((entry) => entry.id), ['M02', 'M10'])
  assert.equal(entries[0].short, '二号条目')
  assert.equal(entries[0].theme, 'F')
  assert.deepEqual(entries[0].nodes, ['M10', 'M999'])
  assert.equal(entries[1].short, '十号条目')
  assert.equal(entries[1].theme, 'F')
})

test('buildAdjacency：只写了一侧也按无向处理，排序稳定', () => {
  const entries = [
    { id: 'M01', nodes: [] },
    { id: 'M02', nodes: ['M01'] },
    { id: 'M03', nodes: ['M02', 'M02', 'M03', 'M99'] },
  ]
  const adjacency = buildAdjacency(entries)
  assert.deepEqual(sortedLinks(adjacency, 'M01'), ['M02'])
  assert.deepEqual(sortedLinks(adjacency, 'M02'), ['M01', 'M03'])
  assert.deepEqual(sortedLinks(adjacency, 'M03'), ['M02'])
})

test('createIndexStore：按 mtime/size 缓存，文件改了会失效', () => {
  const dir = makeDir()
  writeFixtureIndex(dir)
  const store = createIndexStore(path.join(dir, 'INDEX.md'))
  const first = store.read()
  assert.equal(first.entries.length, 2)
  assert.equal(store.read(), first)
  writeFileSync(path.join(dir, 'INDEX.md'), fixtureIndexText() + '\n', 'utf8')
  const second = store.read()
  assert.notEqual(second, first)
  store.invalidate()
  assert.notEqual(store.read(), second)
})

test('renderCatalogBlock：目录格式、每条最多 5 个关键词、开关与截断', () => {
  const entries = parseIndex(fixtureIndexText())
  entries[0].keywords = ['一', '二', '三', '四', '五', '六', '七']
  const cfg = { recallScript: '/path/to/dsh-memory/recall.py' }
  const settings = { includeCatalog: true, maxEntries: 60 }

  const block = renderCatalogBlock(entries, settings, cfg)
  assert.match(block, /^## 跨对话记忆（dsh-memory 插件）/)
  assert.match(block, /M01 10-16 第一条｜一 二 三 四 五/)
  assert.ok(!block.includes('一 二 三 四 五 六'))
  assert.match(block, /recall\.py/)
  assert.match(block, /过去 2 段对话的记忆目录/)

  const truncated = renderCatalogBlock(entries, { includeCatalog: true, maxEntries: 1 }, cfg)
  assert.ok(truncated.includes('M02 11-21 第二条'))
  assert.ok(!truncated.includes('M01 10-16'))
  assert.match(truncated, /较早的 1 条/)

  const pointer = renderCatalogBlock(entries, { includeCatalog: false, maxEntries: 60 }, cfg)
  assert.match(pointer, /过去 2 段对话的记忆记录/)
  assert.ok(!pointer.includes('M01 10-16'))
  assert.match(pointer, /recall\.py/)

  assert.equal(renderCatalogBlock([], settings, cfg), '')
  assert.equal(catalogEntries(entries)[0].keywords.length, 5)
  assert.equal(catalogLine({ id: 'M01', date: '2026-10-16', name: '第一条', keywords: ['测试'] }), 'M01 10-16 第一条｜测试')
})

test('rangeOf / nextEntryId', () => {
  const entries = parseIndex(fixtureIndexText())
  assert.equal(rangeOf(entries), '2026-10-16 → 2026-11-21')
  assert.equal(nextEntryId(entries), 'M03')
  assert.equal(nextEntryId([]), 'M01')
  assert.equal(nextEntryId([{ id: 'M99' }]), 'M100')
})

test('appendEntriesToIndex：新条目插在「未收录」前，速查表加行、覆盖行更新', () => {
  const dir = makeDir()
  const cfg = makeConfig(dir)
  writeFixtureIndex(dir)
  const before = readFileSync(cfg.indexFile, 'utf8')
  const entry = {
    id: 'M03',
    date: '2026-12-30',
    title: '新来的条目',
    sessionId: 'session-eeeeeeee-0000-0000-0000-000000000005',
    sid: 'eeeeeeee',
    userCount: 3,
    short: '新条目',
    theme: 'C',
    nodes: ['M01'],
    keywords: ['新来的', '测试'],
    summary: '一个新的摘要',
    relation: '自动关联：M01',
    anchors: 'U1（自动入库）',
  }
  const after = appendEntriesToIndex(before, [entry])
  const entries = parseIndex(after)
  assert.equal(entries.length, 3)
  assert.equal(entries[2].id, 'M03')
  assert.deepEqual(entries[2].nodes, ['M01'])
  assert.ok(after.includes('### M03 · 2026-12-30 · 新来的条目'))
  assert.ok(after.indexOf('### M03') < after.indexOf('## 未收录'))
  assert.ok(after.includes('| M03 | 2026-12-30 | 新来的条目 | eeeeeeee | 新来的、测试 |'))
  assert.ok(after.includes('> 覆盖：2026-10-16 → 2026-12-30，共 3 条（M01–M03）。'))
  assert.equal(parseIndex(after)[2].sessionId, entry.sessionId)
})

test('buildStarMapData / entriesForClient / legacyStarMapData', () => {
  const entries = parseIndex(fixtureIndexText())
  const map = buildStarMapData(entries)
  assert.equal(map.nodes.length, 2)
  assert.deepEqual(map.links, [['M01', 'M02']])
  assert.deepEqual(map.nodes[0].links, ['M02'])
  assert.equal(map.clusters.A.name, '人格·情感·记忆')
  assert.equal(map.range, '2026-10-16 → 2026-11-21')

  const client = entriesForClient(entries)
  assert.equal(client[0].themeColor, '#f472b6')
  assert.deepEqual(client[0].nodes, ['M02'])
  assert.equal(client[0].themeName, '人格·情感·记忆')

  const legacy = legacyStarMapData(entries, '2027-01-01')
  assert.equal(legacy.updated, '2027-01-01')
  assert.equal(legacy.nodes.length, 2)
  assert.equal(legacy.nodes[0].title, '第一条')
  assert.ok(!('links' in legacy))
})

test('renderEntryBlock：标题里的 · 被换成・，保持可解析', () => {
  const block = renderEntryBlock({
    id: 'M09',
    date: '2027-01-01',
    title: 'A · B',
    sessionId: 'session-ffffffff-0000-0000-0000-000000000006',
    userCount: 1,
    short: '短名',
    theme: 'E',
    nodes: ['M01'],
    keywords: ['k1', 'k2'],
    summary: '摘要',
    relation: '关联',
    anchors: '锚点',
  })
  assert.match(block, /^### M09 · 2027-01-01 · A ・ B/m)
  assert.equal(parseIndex(block)[0].title, 'A ・ B')
})
