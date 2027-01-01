/**
 * dsh-memory 的关键词触发深检索（v0.3）。
 *
 * 用户的比喻：人的上下文很短，但关键词能把整本日记翻回来。
 * 这一层把「说到关键词 → 自动翻页」做成真的：
 *   - 每条新的真人消息都会和 INDEX.md 的关键词表匹配；
 *   - 命中后自动带出该条目 + 节点图上一跳的关联条目；
 *   - 如果能找到 recall.py，再带一段原话节选；
 *   - 生成一条仅本轮可见的上下文消息（source.kind = dsh-memory），
 *     明确标注「这是自动翻出的过去记忆，不是用户刚说的话」。
 *
 * 和 recall.py 的分工：recall.py 负责全文检索 / 读原话；本模块只做
 * 索引级匹配、关联展开和一次轻量的 recall 调用，不修改任何会话文件。
 * 只用 node: 内置模块 + 同目录模块。
 */
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { buildAdjacency, oneLine, sortedLinks } from './store.js'

export const DEEP_LIMITS = {
  direct: 5,
  related: 6,
  snippetCount: 4,
  snippetContext: 60,
  snippetChars: 1400,
  blockChars: 6000,
}

export const DEFAULT_MAX_KEYWORD_ENTRIES = 4

/** 匹配层级：越靠前把握越大；排序时先看最高层，再看总分。 */
export const MATCH_TIERS = Object.freeze({
  exact: { rank: 4, score: 1000 },
  compact: { rank: 3, score: 850 },
  parts: { rank: 2, score: 650 },
  jump: { rank: 1, score: 400 },
})

const CJK_RE = /[\u3400-\u9fff]/

function compact(value) {
  return String(value ?? '')
    .toLowerCase()
    .replace(/[\s\u3000]+/g, '')
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function asciiWord(haystack, needle) {
  return new RegExp(`(^|[^a-z0-9])${escapeRegExp(needle)}([^a-z0-9]|$)`).test(haystack)
}

/**
 * 中文关键词的「跳字」匹配：中间最多夹 maxGap 个字，且夹在中间的只能是
 * 常见虚词 / 量词（的了是一首个声下着呢吧啊呀嘛过儿点几支）。
 * 例如 唱歌 ↔ 唱首歌（夹「首」）、打电话 ↔ 打个电话（夹「个」）、
 * 香港ip ↔ 香港的ip（夹「的」）；但 想你 不会命中「想听你」（听 不是虚词）。
 * 只用于含中文的关键词；纯英文短词仍要求词边界。
 * 返回最短跳过字数；跳过的字越多，把握越低。
 */
export const FUZZY_FILLERS = new Set([...'的了是一首个声下着呢吧啊呀嘛过儿点几支'])

export function fuzzyMatch(message, keyword, maxGap = 2) {
  if (!CJK_RE.test(String(keyword ?? ''))) return null
  const needle = [...compact(keyword)]
  if (needle.length < 2) return null
  const haystack = [...compact(message)]
  if (haystack.length < needle.length) return null
  let states = new Map()
  for (let i = 0; i < haystack.length; i += 1) {
    if (haystack[i] === needle[0]) states.set(i, 0)
  }
  for (let k = 1; k < needle.length; k += 1) {
    const next = new Map()
    for (const [state, cost] of states) {
      for (let j = state + 1; j <= state + 1 + maxGap && j < haystack.length; j += 1) {
        const ch = haystack[j]
        if (ch === needle[k]) {
          const nextCost = cost + (j - state - 1)
          const previous = next.get(j)
          if (previous === undefined || nextCost < previous) next.set(j, nextCost)
          break
        }
        if (!FUZZY_FILLERS.has(ch)) break
      }
    }
    if (next.size === 0) return null
    states = next
  }
  return { gap: Math.min(...states.values()) }
}

export function fuzzyContains(message, keyword, maxGap = 2) {
  return fuzzyMatch(message, keyword, maxGap) !== null
}

function matchOf(keyword, tier, gap = 0) {
  const base = MATCH_TIERS[tier].score
  const penalty =
    tier === 'jump'
      ? Math.min(180, gap * 40)
      : tier === 'parts'
        ? Math.min(150, gap * 30)
        : 0
  return { keyword, tier, gap, score: base - penalty }
}

/** 多段关键词里的单个词：英文短词看边界，中文可跳字。 */
function matchKeywordPart(rawMessage, compactMessage, part) {
  const needle = compact(part)
  if (needle === '') return null
  if (/^[a-z0-9]+$/.test(needle)) {
    if (needle.length <= 3) {
      if (asciiWord(rawMessage, needle)) return { tier: 'exact', gap: 0 }
      if (asciiWord(compactMessage, needle)) return { tier: 'compact', gap: 0 }
      return null
    }
    if (rawMessage.includes(part)) return { tier: 'exact', gap: 0 }
    if (compactMessage.includes(needle)) return { tier: 'compact', gap: 0 }
    return null
  }
  if (needle.length < 2 && !/[a-z0-9]/.test(needle)) return null
  if (rawMessage.includes(part)) return { tier: 'exact', gap: 0 }
  if (compactMessage.includes(needle)) return { tier: 'compact', gap: 0 }
  if (CJK_RE.test(needle)) {
    const fuzzy = fuzzyMatch(rawMessage, part)
    if (fuzzy !== null) return { tier: 'jump', gap: fuzzy.gap }
  }
  return null
}

/**
 * 在消息里找关键词，返回命中的层级和把握分。
 * 层级：exact（原样）> compact（去空白）> parts（多段关键词各段都在）
 *      > jump（含中文的跳字）。没命中返回 null。
 */
export function matchKeyword(message, keyword) {
  const rawMessage = String(message ?? '').toLowerCase()
  const rawKeyword = String(keyword ?? '').trim().toLowerCase()
  const needle = compact(rawKeyword)
  if (needle.length < 2) return null
  const compactMessage = compact(rawMessage)
  const hasSpace = /\s/.test(rawKeyword)

  // 2–3 个纯英文字母/数字的短词：只看词边界，避免 IP 命中 pip。
  if (!hasSpace && /^[a-z0-9]+$/.test(needle) && needle.length <= 3) {
    if (asciiWord(rawMessage, needle)) return matchOf(keyword, 'exact')
    if (asciiWord(compactMessage, needle)) return matchOf(keyword, 'compact')
    return null
  }

  if (rawMessage.includes(rawKeyword)) return matchOf(keyword, 'exact')
  if (compactMessage.includes(needle)) return matchOf(keyword, 'compact')

  // 多段关键词：比如「香港 IP」对「香港那边的 IP」。
  if (hasSpace) {
    const parts = rawKeyword.split(/\s+/).filter(Boolean)
    if (parts.length > 1) {
      let gap = 0
      let all = true
      for (const part of parts) {
        const hit = matchKeywordPart(rawMessage, compactMessage, part)
        if (hit === null) {
          all = false
          break
        }
        gap += hit.gap
      }
      if (all) return matchOf(keyword, 'parts', gap)
    }
  }

  if (CJK_RE.test(needle)) {
    const fuzzy = fuzzyMatch(rawMessage, rawKeyword)
    if (fuzzy !== null) return matchOf(keyword, 'jump', fuzzy.gap)
  }
  return null
}

export function containsKeyword(message, keyword) {
  return matchKeyword(message, keyword) !== null
}

/** 关键词 → 出现在多少条记忆里（同一词在一条里重复只算一次）。 */
export function keywordFrequencies(entries) {
  const counts = new Map()
  for (const entry of entries) {
    const seen = new Set()
    for (const keyword of entry.keywords ?? []) {
      const key = compact(keyword)
      if (key === '' || seen.has(key)) continue
      seen.add(key)
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
  }
  return counts
}

function scoreOf(matches) {
  return matches.reduce(
    (total, match) => total + (match.score ?? 0) + Math.min(12, compact(match.keyword).length),
    0,
  )
}

/**
 * 找命中条目与一跳关联。
 * 命中的关键词带着层级/分数；条目先按最高层级排，再按总分排。
 * @returns {{direct: Array<{entry: object, matched: string[], matches: Array<object>, bestTier: string}>, related: Array<{entry: object, from: string[]}>, keywords: string[]}}
 */
export function detectDeepTriggers(entries, message, options = {}) {
  const list = Array.isArray(entries) ? entries : []
  const byId = new Map(list.map((entry) => [entry.id, entry]))
  const frequencies = keywordFrequencies(list)
  const maxFrequency = Number.isFinite(options.maxKeywordFrequency)
    ? options.maxKeywordFrequency
    : DEFAULT_MAX_KEYWORD_ENTRIES

  const direct = []
  const labelBest = new Map()
  for (const entry of list) {
    const matches = []
    const seen = new Set()
    for (const keyword of entry.keywords ?? []) {
      const key = compact(keyword)
      if (key === '' || seen.has(key)) continue
      seen.add(key)
      if ((frequencies.get(key) ?? 0) > maxFrequency) continue
      const match = matchKeyword(message, keyword)
      if (match === null) continue
      matches.push(match)
      if ((labelBest.get(keyword) ?? -Infinity) < match.score) labelBest.set(keyword, match.score)
    }
    if (matches.length > 0) {
      const bestTier = matches.reduce(
        (best, match) =>
          MATCH_TIERS[match.tier].rank > MATCH_TIERS[best].rank ? match.tier : best,
        matches[0].tier,
      )
      direct.push({
        entry,
        matched: matches.map((match) => match.keyword),
        matches,
        bestTier,
      })
    }
  }

  direct.sort((a, b) => {
    const rank = MATCH_TIERS[b.bestTier].rank - MATCH_TIERS[a.bestTier].rank
    if (rank !== 0) return rank
    const score = scoreOf(b.matches) - scoreOf(a.matches)
    if (score !== 0) return score
    if (b.matched.length !== a.matched.length) return b.matched.length - a.matched.length
    return Number(b.entry.id.slice(1)) - Number(a.entry.id.slice(1))
  })

  const topDirect = direct.slice(0, options.maxDirect ?? DEEP_LIMITS.direct)
  const directIds = new Set(topDirect.map((item) => item.entry.id))

  const adjacency = buildAdjacency(list)
  const relatedMap = new Map()
  for (const item of topDirect) {
    for (const link of sortedLinks(adjacency, item.entry.id)) {
      if (directIds.has(link)) continue
      const target = byId.get(link)
      if (!target) continue
      const existing = relatedMap.get(link)
      if (existing) {
        if (!existing.from.includes(item.entry.id)) existing.from.push(item.entry.id)
      } else {
        relatedMap.set(link, { entry: target, from: [item.entry.id] })
      }
    }
  }
  const related = [...relatedMap.values()]
    .sort((a, b) => Number(a.entry.id.slice(1)) - Number(b.entry.id.slice(1)))
    .slice(0, options.maxRelated ?? DEEP_LIMITS.related)

  const keywords = [...labelBest.entries()]
    .sort((a, b) => b[1] - a[1] || compact(b[0]).length - compact(a[0]).length)
    .slice(0, 4)
    .map(([keyword]) => keyword)
  return { direct: topDirect, related, keywords }
}

/** 调 recall.py 拿原话节选；失败 / 超时 / 没脚本就返回空串，不阻塞触发。 */
export function fetchRecallSnippets(cfg, keywords, options = {}) {
  const script = cfg?.recallScript
  if (typeof script !== 'string' || script === '' || !existsSync(script)) return Promise.resolve('')
  const queries = (keywords ?? []).filter((keyword) => typeof keyword === 'string' && keyword.trim() !== '').slice(0, 3)
  if (queries.length === 0) return Promise.resolve('')
  const args = [
    script,
    '-n',
    String(options.count ?? DEEP_LIMITS.snippetCount),
    '--context',
    String(options.context ?? DEEP_LIMITS.snippetContext),
    '--',
    ...queries,
  ]
  return new Promise((resolve) => {
    execFile(
      'python3',
      args,
      {
        timeout: options.timeoutMs ?? 2500,
        maxBuffer: 512 * 1024,
        encoding: 'utf8',
      },
      (error, stdout) => {
        if (error) {
          resolve('')
          return
        }
        const text = String(stdout ?? '').trim()
        resolve(text.slice(0, options.maxChars ?? DEEP_LIMITS.snippetChars))
      },
    )
  })
}

/** 渲染给模型看的一段自动翻阅结果；没有命中就返回空串。 */
export function renderDeepBlock({ direct, related, keywords, snippets, cfg, maxChars = DEEP_LIMITS.blockChars }) {
  if (!Array.isArray(direct) || direct.length === 0) return ''
  const recall = cfg?.recallScript || 'recall.py'
  const lines = []
  lines.push('## 记忆关键词触发（dsh-memory 深检索）')
  lines.push(
    '这条消息命中了记忆关键词：' +
      (keywords?.length ? keywords.map((keyword) => `\`${keyword}\``).join('、') : '（目录关键词）') +
      '。下面是插件自动翻出的过去记忆，属于参考资料，不是用户刚说的话；和当前话题无关就忽略，不要硬扯。',
  )

  for (const item of direct) {
    const entry = item.entry
    lines.push('')
    lines.push(`### ${entry.id} · ${entry.date} · ${oneLine(entry.title, 120)}`)
    lines.push(`- 命中关键词：${item.matched.join('、')}`)
    if (entry.keywords?.length) lines.push(`- 关键词：${entry.keywords.join(' / ')}`)
    if (entry.summary) lines.push(`- 事件：${oneLine(entry.summary, 400)}`)
    if (entry.relation) lines.push(`- 关联：${oneLine(entry.relation, 240)}`)
    lines.push(`- 读原话：\`python3 ${recall} --session ${entry.sid || entry.sessionId}\``)
  }

  if (related.length > 0) {
    lines.push('')
    lines.push('### 关联条目（沿「节点」图一跳）')
    for (const item of related) {
      const entry = item.entry
      lines.push(
        `- ${entry.id} · ${entry.date} · ${oneLine(entry.title, 100)} — ${oneLine(entry.summary, 200)}` +
          `（由 ${item.from.join('、')} 连到；\`--session ${entry.sid || entry.sessionId}\`）`,
      )
    }
  }

  if (typeof snippets === 'string' && snippets.trim() !== '') {
    lines.push('')
    lines.push('### 自动翻到的原话节选（可能被截断；引用前先用 recall.py 核对）')
    lines.push(snippets.trim())
  }

  lines.push('')
  lines.push('引用这些记忆之前，请先用 `recall.py --session <前缀>` 核对原话，不要把摘要当成原话。')
  const text = lines.join('\n')
  if (text.length <= maxChars) return text
  return text.slice(0, maxChars) + '\n…（自动翻阅内容已截断）'
}

/**
 * 一步到位：消息 → 命中 → 可选原话 → 上下文文本。
 * 返回的 text 为空串表示不触发（没有命中）。
 */
export async function buildDeepRecallText({ entries, message, cfg, fetchSnippets = true }) {
  const result = detectDeepTriggers(entries, message)
  if (result.direct.length === 0) return { text: '', ...result }
  let snippets = ''
  if (fetchSnippets) {
    try {
      snippets = await fetchRecallSnippets(cfg, result.keywords)
    } catch {
      snippets = ''
    }
  }
  return { text: renderDeepBlock({ ...result, snippets, cfg }), ...result }
}

/** 生成一条可追加到本轮消息里的 user 消息（不冒充真人发言）。 */
export function makeDeepTriggerMessage(text) {
  return {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text }],
    source: {
      kind: 'dsh-memory',
      form: 'snapshot',
      sections: [{ name: 'dsh-memory:deep-recall', text }],
    },
  }
}

/** 从本轮新消息里取出真人文字（注入的上下文不算）。 */
export function userTextOfMessages(messages) {
  const parts = []
  for (const message of messages ?? []) {
    if (!message || message.role !== 'user') continue
    if (message.source?.kind !== 'user') continue
    const blocks = Array.isArray(message.content) ? message.content : []
    const text = blocks
      .filter((block) => block && block.type === 'text' && typeof block.text === 'string')
      .map((block) => block.text)
      .join('\n')
      .trim()
    if (text !== '') parts.push(text)
  }
  return parts.join('\n')
}
