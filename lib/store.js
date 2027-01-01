/**
 * dsh-memory 的索引层：INDEX.md 是记忆的唯一来源。
 *
 *  - 解析：标题行 + 字段行（会话 / 短名 / 主题 / 节点 / 关键词 / 事件 / 关联 / 锚点）
 *  - 渲染：注入用的精简目录、星图用的结构数据
 *  - 写回：把新条目按格式插到「逐条索引」末尾，并维护速查表 / 覆盖行
 *
 * 旧的 star-map-data.json 不再由人手维护；需要的话由 buildStarMapData() 重新生成。
 */
import { existsSync, readFileSync, statSync } from 'node:fs'
import { THEME_COLORS, THEME_LABELS, THEME_NAMES } from './themes.js'

export const THEMES = Object.fromEntries(
  Object.keys(THEME_NAMES).map((key) => [
    key,
    {
      name: THEME_NAMES[key],
      label: THEME_LABELS[key],
      color: THEME_COLORS[key],
      cx: { A: 205, B: 100, C: 320, D: 205, E: 105, F: 315 }[key],
      cy: { A: 120, B: 300, C: 300, D: 475, E: 655, F: 655 }[key],
    },
  ]),
)

export const DEFAULT_THEME = 'F'
const SESSION_ID_RE = /session-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/
const FIELD_RE = /^\s*-\s*([\u4e00-\u9fa5A-Za-z]+)\s*[：:]\s*(.*)$/
const HEADING_RE = /^###\s+(M\d+)\s+·\s+(\d{4}-\d{2}-\d{2})\s+·\s+(.+?)\s*$/gm

export function oneLine(value, max = 4000) {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
}

function shortFromSession(sessionId) {
  return typeof sessionId === 'string' ? sessionId.replace(/^session-/, '').slice(0, 8) : ''
}

function fallbackShort(title) {
  return oneLine(title, 30).slice(0, 6) || '未命名'
}

/** 解析 INDEX.md，返回按 M 编号排序的条目。 */
export function parseIndex(text) {
  const entries = []
  const matches = [...String(text ?? '').matchAll(HEADING_RE)]
  for (let i = 0; i < matches.length; i += 1) {
    const m = matches[i]
    const start = m.index + m[0].length
    const end = i + 1 < matches.length ? matches[i + 1].index : text.length
    const body = text.slice(start, end)
    const fields = {}
    for (const line of body.split('\n')) {
      const fm = FIELD_RE.exec(line)
      if (!fm) continue
      const key = fm[1]
      if (['会话', '短名', '主题', '节点', '关键词', '事件', '关联', '锚点'].includes(key)) {
        fields[key] = fm[2].trim()
      }
    }
    const sessionId = (SESSION_ID_RE.exec(fields['会话'] ?? '') ?? [''])[0]
    const userMatch = /U(\d+)/.exec(fields['会话'] ?? '')
    const themeRaw = (fields['主题'] ?? '').trim().toUpperCase()
    const theme = THEMES[themeRaw] ? themeRaw : DEFAULT_THEME
    const title = oneLine(m[3], 200)
    entries.push({
      id: m[1],
      date: m[2],
      title,
      sessionId,
      sid: shortFromSession(sessionId),
      userCount: userMatch ? Number(userMatch[1]) : 0,
      short: oneLine(fields['短名'] ?? '') || fallbackShort(title),
      theme,
      nodes: (fields['节点'] ?? '')
        .split(/[\s,，、]+/)
        .map((s) => s.trim())
        .filter((s) => /^M\d+$/.test(s)),
      keywords: (fields['关键词'] ?? '')
        .split(/\s+\/\s+/)
        .map((s) => s.trim())
        .filter(Boolean),
      summary: oneLine(fields['事件'] ?? '', 4000),
      relation: oneLine(fields['关联'] ?? '', 4000),
      anchors: oneLine(fields['锚点'] ?? '', 4000),
    })
  }
  entries.sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)))
  return entries
}

/** 读 INDEX.md 的缓存层：按 mtime+size 失效。 */
export function createIndexStore(file) {
  let cache = null
  function read() {
    const st = statSync(file)
    if (cache !== null && cache.mtimeMs === st.mtimeMs && cache.size === st.size) return cache
    const text = readFileSync(file, 'utf8')
    cache = { text, entries: parseIndex(text), mtimeMs: st.mtimeMs, size: st.size }
    return cache
  }
  return {
    file,
    read,
    invalidate() {
      cache = null
    },
  }
}

/** 取节点图的邻接表（新条目只写了一侧的节点也按无向处理）。 */
export function buildAdjacency(entries) {
  const adjacency = new Map()
  const known = new Set(entries.map((e) => e.id))
  for (const entry of entries) {
    if (!adjacency.has(entry.id)) adjacency.set(entry.id, new Set())
  }
  for (const entry of entries) {
    for (const other of entry.nodes) {
      if (other === entry.id || !known.has(other)) continue
      adjacency.get(entry.id).add(other)
      adjacency.get(other).add(entry.id)
    }
  }
  return adjacency
}

export function sortedLinks(adjacency, id) {
  return [...(adjacency.get(id) ?? [])].sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)))
}

export function rangeOf(entries) {
  const dates = entries.map((e) => e.date).filter(Boolean).sort()
  return dates.length === 0 ? '' : `${dates[0]} → ${dates[dates.length - 1]}`
}

/** 注入目录的条目：编号 + 日期(MM-DD) + 短名 + 关键词。 */
export function catalogEntries(entries) {
  return entries
    .filter((e) => e && /^M\d+$/.test(e.id))
    .map((e) => ({
      id: e.id,
      date: e.date,
      name: e.short || e.title,
      // 注入的目录只带前几个词：更长的词表留在 INDEX / 条目页里
      keywords: e.keywords.slice(0, 5),
    }))
    .sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)))
}

export function catalogLine(entry) {
  const date = typeof entry.date === 'string' && entry.date.length >= 10 ? entry.date.slice(5) : entry.date
  const head = [entry.id, date, entry.name].filter(Boolean).join(' ')
  return entry.keywords.length > 0 ? `${head}｜${entry.keywords.join(' ')}` : head
}

/** 注入文本（与原 0.1 版格式一致，只是数据来自 INDEX.md）。 */
export function renderCatalogBlock(entries, settings, cfg) {
  const normalized = catalogEntries(entries)
  if (normalized.length === 0) return ''
  const total = normalized.length
  const range = rangeOf(entries)
  const intro = '## 跨对话记忆（dsh-memory 插件）'
  const pointer =
    `过去 ${total} 段对话的记忆${settings.includeCatalog ? '目录' : '记录'}` +
    (range ? `（${range}）` : '') +
    `。聊到过去的事或用户提到关键词时，先用 bash 运行 \`python3 ${cfg.recallScript} <关键词>\`；` +
    '要事件与关联用 `--event Mxx`，读原话用 `--session <id前缀>`。查不到就直说查不到，不要编。'
  const deepNote = settings.deepRecall
    ? '深检索已开启：新消息命中目录关键词时，插件会自动翻出命中条目、一跳关联条目和原话节选放进上下文；引用前用 recall.py 核对原话。'
    : ''

  if (!settings.includeCatalog) return [intro, pointer, deepNote].filter(Boolean).join('\n')

  const limit = settings.maxEntries > 0 ? settings.maxEntries : 60
  const shown = normalized.slice(-limit)
  const omitted = total - shown.length
  const note =
    omitted > 0 ? `（较早的 ${omitted} 条没列在这里；用 recall.py 搜关键词就能找到。）` : ''
  return [intro, pointer, deepNote, ...shown.map(catalogLine), note].filter(Boolean).join('\n')
}

/** 星图的结构数据（不含坐标；坐标由 starmap.js 计算）。 */
export function buildStarMapData(entries) {
  const adjacency = buildAdjacency(entries)
  const nodes = entries.map((entry) => ({
    id: entry.id,
    date: entry.date,
    title: entry.title,
    short: entry.short,
    theme: THEMES[entry.theme] ? entry.theme : DEFAULT_THEME,
    sid: entry.sid,
    keywords: entry.keywords,
    summary: entry.summary,
    links: sortedLinks(adjacency, entry.id),
  }))
  const pairs = new Set()
  for (const node of nodes) {
    for (const other of node.links) {
      if (node.id < other) pairs.add(`${node.id} ${other}`)
      else pairs.add(`${other} ${node.id}`)
    }
  }
  return {
    updated: '',
    range: rangeOf(entries),
    clusters: THEMES,
    nodes,
    links: [...pairs].sort().map((s) => s.split(' ')),
  }
}

function escapeCell(value) {
  return oneLine(value, 400).replace(/\|/g, '｜')
}

function coverageLine(entries) {
  if (entries.length === 0) return '> 覆盖：暂无条目。'
  const last = entries[entries.length - 1].id
  return `> 覆盖：${rangeOf(entries)}，共 ${entries.length} 条（${entries[0].id}–${last}）。`
}

function insertBlocks(text, blocks) {
  if (blocks.length === 0) return text
  const joined = blocks.join('\n\n')
  const tail = text.search(/\n## 未收录/)
  const sep = tail >= 0 ? text.lastIndexOf('\n---', tail) : -1
  if (sep >= 0) {
    const head = text.slice(0, sep).replace(/\s+$/, '')
    const rest = text.slice(sep).replace(/^\s+/, '')
    return `${head}\n\n${joined}\n\n${rest}`
  }
  return `${text.replace(/\s+$/, '')}\n\n${joined}\n`
}

function insertTimelineRows(text, rows) {
  if (rows.length === 0) return text
  const lines = text.split('\n')
  const header = lines.findIndex((l) => /^\|\s*编号\s*\|\s*日期\s*\|\s*标题\s*\|/.test(l))
  if (header < 0) return text
  let end = header + 1
  while (end < lines.length && lines[end].trim().startsWith('|')) end += 1
  lines.splice(end, 0, ...rows)
  return lines.join('\n')
}

/** 条目 → `### Mxx · 日期 · 标题` 块。 */
export function renderEntryBlock(entry) {
  const title = oneLine(entry.title, 120).replace(/·/g, '・')
  const lines = [
    `### ${entry.id} · ${entry.date} · ${title}`,
    `- 会话：\`${entry.sessionId}\`（U${entry.userCount ?? 0}）`,
    `- 短名：${oneLine(entry.short, 20)}`,
    `- 主题：${THEMES[entry.theme] ? entry.theme : DEFAULT_THEME}`,
    `- 节点：${(entry.nodes ?? []).join(' ')}`,
    `- 关键词：${(entry.keywords ?? []).join(' / ')}`,
    `- 事件：${oneLine(entry.summary, 4000)}`,
    `- 关联：${oneLine(entry.relation, 4000)}`,
    `- 锚点：${oneLine(entry.anchors, 4000)}`,
  ]
  return lines.join('\n')
}

/** 把新条目写进 INDEX.md 文本：条目块 + 速查表 + 覆盖行。返回新文本。 */
export function appendEntriesToIndex(text, newEntries) {
  if (!Array.isArray(newEntries) || newEntries.length === 0) return text
  let next = insertBlocks(text, newEntries.map(renderEntryBlock))
  const rows = newEntries.map(
    (e) =>
      `| ${e.id} | ${e.date} | ${escapeCell(e.title)} | ${e.sid ?? shortFromSession(e.sessionId)} | ${escapeCell(
        (e.keywords ?? []).join('、'),
      )} |`,
  )
  next = insertTimelineRows(next, rows)
  const entries = parseIndex(next)
  next = next.replace(/^> 覆盖：.*$/m, coverageLine(entries))
  return next
}

/** 现有条目的最大编号 + 1。 */
export function nextEntryId(entries) {
  let max = 0
  for (const e of entries) {
    const n = Number(String(e.id).slice(1))
    if (Number.isFinite(n) && n > max) max = n
  }
  return `M${String(max + 1).padStart(2, '0')}`
}

/** 目录快照（/entries 接口给人看的版本）。 */
export function entriesForClient(entries) {
  const adjacency = buildAdjacency(entries)
  return entries.map((e) => ({
    id: e.id,
    date: e.date,
    title: e.title,
    short: e.short,
    theme: e.theme,
    themeName: THEME_NAMES[e.theme] ?? THEME_NAMES[DEFAULT_THEME],
    themeColor: THEME_COLORS[e.theme] ?? THEME_COLORS[DEFAULT_THEME],
    keywords: e.keywords,
    summary: e.summary,
    relation: e.relation,
    anchors: e.anchors,
    nodes: sortedLinks(adjacency, e.id),
    sessionId: e.sessionId,
    sid: e.sid,
    userCount: e.userCount,
  }))
}

/** 旧版 star-map-data.json 的形状（兼容老的离线星图构建脚本）。 */
export function legacyStarMapData(entries, updated = '') {
  const data = buildStarMapData(entries)
  return {
    updated,
    range: data.range,
    clusters: data.clusters,
    nodes: data.nodes.map((n) => ({
      id: n.id,
      date: n.date,
      title: n.title,
      short: n.short,
      theme: n.theme,
      sid: n.sid,
      // 兼容旧版 v0.1 插件（它直接读这个文件做注入）：保留紧凑的 5 个词
      keywords: n.keywords.slice(0, 5),
      summary: n.summary,
      links: n.links,
    })),
  }
}

export function indexExists(file) {
  return existsSync(file)
}
