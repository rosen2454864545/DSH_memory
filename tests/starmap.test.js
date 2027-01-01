import test from 'node:test'
import assert from 'node:assert/strict'

import { buildStarMapData, parseIndex } from '../lib/store.js'
import { layoutStarMap, minNodeGap, renderStarMapHtml } from '../lib/starmap.js'
import { fixtureIndexText, makeConfig, makeDir } from './helpers.js'

const entries = parseIndex(fixtureIndexText())

test('buildStarMapData：节点/关系/主题齐备', () => {
  const data = buildStarMapData(entries)
  assert.equal(data.nodes.length, 2)
  assert.deepEqual(data.links, [['M01', 'M02']])
  assert.deepEqual(data.nodes[0].links, ['M02'])
  assert.deepEqual(data.nodes[1].links, ['M01'])
  assert.equal(data.range, '2026-10-16 → 2026-11-21')
  assert.equal(data.clusters.C.color, '#38bdf8')
})

test('layoutStarMap：坐标有限、在画布内、不重叠', () => {
  const data = buildStarMapData(entries)
  const nodes = layoutStarMap(data)
  for (const node of nodes) {
    assert.ok(Number.isFinite(node.x) && Number.isFinite(node.y))
    assert.ok(node.x >= 20 && node.x <= 400)
    assert.ok(node.y >= 20 && node.y <= 680)
    assert.ok(node.r >= 10)
  }
  const gap = minNodeGap(nodes)
  assert.ok(gap.gap > 0, `最小间距 ${gap.gap}`)
})

test('renderStarMapHtml：模板占位符全部替换，数据内嵌可解析', () => {
  const dir = makeDir()
  const cfg = makeConfig(dir)
  const html = renderStarMapHtml({ entries, cfg, updated: '2027-01-01' })
  assert.ok(!/__[A-Z_]+__/.test(html))
  assert.ok(html.includes('<b>2</b> 段对话'))
  assert.ok(html.includes('<b>6</b> 条线索'))
  assert.ok(html.includes('2026-10-16 → 2026-11-21'))
  assert.ok(html.includes('data-id="M01"'))
  assert.ok(html.includes('data-id="M02"'))
  assert.ok(html.includes('python3 ' + cfg.recallScript + ' --event'))
  assert.ok(html.includes(cfg.indexFile))
  assert.ok(html.includes('id="gradA"'))

  const match = /<script id="star-data" type="application\/json">([\s\S]*?)<\/script>/.exec(html)
  assert.ok(match)
  const payload = JSON.parse(match[1])
  assert.equal(payload.nodes.length, 2)
  assert.ok(Number.isFinite(payload.nodes[0].x))
  assert.deepEqual(payload.links, [['M01', 'M02']])
})
