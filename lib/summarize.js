/**
 * 入库摘要：把一段会话摘录交给 DSH 当前的默认模型，产出标题 / 短名 / 关键词 /
 * 事件摘要 / 主题 / 关联。模型不可用或输出不合规时，退回到一个不花钱的、
 * 基于标题和第一句话的兜底结果（仍能入库，只是质量差一点）。
 */
import { THEME_NAMES, THEME_PROMPT } from './themes.js'
import { oneLine } from './store.js'
import { buildDigest } from './sessions.js'

export const SUMMARY_SYSTEM = [
  '你是记忆整理助手。根据会话记录，写一条给未来的自己检索用的中文记忆索引。',
  '只输出一个 JSON 对象，不要输出解释、Markdown 代码块或额外文字。',
  '字段：',
  '  "title": 标题，20 个汉字以内；',
  '  "short": 星图上的短名，2–6 个汉字；',
  '  "keywords": 4–8 个关键词（字符串数组，便于以后搜到这段对话）；',
  '  "summary": 1–2 句事件摘要，90 个汉字以内，写清发生了什么、结果如何；',
  '  "theme": 只能选 A–F 之一；',
  '  "links": 最相关的已有记忆编号数组（M01 这种），最多 3 个，没有就 []；',
  '  "anchors": 可选：用户消息里的关键锚点（如 "U1 第一句 · U5 结论"），60 字以内。',
  '主题说明：',
  THEME_PROMPT,
  '不要编造会话里没有的事实。不确定的就不写。',
].join('\n')

/** 当前默认模型路由（拿不到就返回 null）。 */
export function defaultModelRoute(ctx) {
  const get = typeof ctx?.get === 'function' ? (name) => ctx.get(name) : () => undefined
  try {
    const selection = get('agentDefaultModel')?.currentSelection?.()
    if (selection && typeof selection.provider === 'string' && typeof selection.model === 'string') {
      return { provider: selection.provider, model: selection.model }
    }
  } catch {
    // 没挂默认模型插件时走 null
  }
  return null
}

/** 给模型看的完整提示（已有目录只取编号/短名/前三个词，用于挑 links）。 */
export function buildSummarizePrompt({ data, entries }) {
  const catalog = (entries || [])
    .slice(-120)
    .map((e) => `${e.id} ${e.short || e.title}｜${(e.keywords || []).slice(0, 3).join(' ')}`)
    .join('\n')
  const digest = buildDigest(data)
  return [
    `会话标题（DSH 自动起的）：${data.title || '（无）'}`,
    `会话日期：${new Date(data.createdAt || Date.now()).toISOString().slice(0, 10)}`,
    `工作目录：${data.cwd || '（未知）'}`,
    `用户消息 ${data.userCount} 条，助手文本 ${data.assistantCount} 条。`,
    '',
    '已有记忆目录（只用来挑选 links；不要选不存在的编号）：',
    catalog || '（空）',
    '',
    '会话记录：',
    digest || '（没有可读的对话文本）',
    '',
    '请输出一个 JSON 对象（字段：title / short / keywords / summary / theme / links / anchors）。',
  ].join('\n')
}

/** 从模型文本里抠出 JSON 对象（容忍 ```json 围栏和前后废话）。 */
export function parseJsonObject(text) {
  if (typeof text !== 'string' || text.trim() === '') return null
  const stripped = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')
  for (const candidate of [stripped, stripped.slice(stripped.indexOf('{'), stripped.lastIndexOf('}') + 1)]) {
    if (candidate === '' || candidate[0] !== '{') continue
    try {
      const value = JSON.parse(candidate)
      if (value !== null && typeof value === 'object' && !Array.isArray(value)) return value
    } catch {
      // 试下一个
    }
  }
  return null
}

/** 读 `ctx.llm.stream`，把文本增量拼起来。 */
export async function streamModelText(ctx, { provider, model, system, user, timeoutMs = 120000, maxTokens = 1600 }) {
  const llm = typeof ctx?.get === 'function' ? ctx.get('llm') : ctx?.llm
  if (!llm || typeof llm.stream !== 'function') throw new Error('llm 服务不可用')
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  if (typeof timer.unref === 'function') timer.unref()
  const parts = new Map()
  let finish = null
  try {
    for await (const chunk of llm.stream({
      provider,
      model,
      system,
      messages: [{ role: 'user', content: [{ type: 'text', text: user }] }],
      maxTokens,
      signal: controller.signal,
    })) {
      if (!chunk || typeof chunk !== 'object') continue
      const index = Number.isFinite(chunk.index) ? chunk.index : 0
      if (chunk.type === 'text-delta' && typeof chunk.text === 'string') {
        parts.set(index, (parts.get(index) ?? '') + chunk.text)
      } else if (chunk.type === 'block-end' && chunk.block && chunk.block.type === 'text' && typeof chunk.block.text === 'string') {
        if (!parts.get(index)) parts.set(index, chunk.block.text)
      } else if (chunk.type === 'finish') {
        finish = chunk.reason ?? chunk
      }
    }
  } finally {
    clearTimeout(timer)
  }
  const text = [...parts.entries()].sort((a, b) => a[0] - b[0]).map(([, value]) => value).join('')
  if (finish && finish.kind && finish.kind !== 'stop') {
    const detail = finish.failure && finish.failure.message ? `：${finish.failure.message}` : ''
    throw new Error(`模型结束原因 ${finish.kind}${detail}`)
  }
  if (text.trim() === '') throw new Error('模型没有返回文本')
  return text
}

const STOPWORDS = new Set([
  '我们', '你们', '他们', '这个', '那个', '可以', '什么', '怎么', '没有', '就是', '一个', '现在',
  '不是', '还是', '因为', '所以', '然后', '但是', '如果', '已经', '一下', '有点', '直接', '自己',
  '知道', '需要', '时候', '感觉', '这样', '那样', '应该', '不能', '可能', '不要', '你好', '谢谢',
  '请问', '帮我', '你看', '看看', '一下', '一点', '这样', '那里', '这里', '为什么', '怎么样',
])

/** 不靠模型的关键词兜底：标题 + 前几条用户消息里的短词。 */
export function guessKeywords(data) {
  const title = String(data.title || '')
  const text = [title, ...(data.messages || []).filter((m) => m.role === 'user').slice(0, 3).map((m) => m.text)].join(' ')
  const freq = new Map()
  const add = (word) => {
    const word2 = String(word || '').trim().toLowerCase()
    if (word2.length < 2 || STOPWORDS.has(word2)) return
    freq.set(word2, (freq.get(word2) ?? 0) + 1)
  }
  for (const word of title.match(/[A-Za-z][A-Za-z0-9._+-]{1,24}|[\u4e00-\u9fff]{2,8}/g) ?? []) add(word)
  for (const word of text.match(/[A-Za-z][A-Za-z0-9._+-]{1,24}/g) ?? []) add(word)
  for (const run of text.match(/[\u4e00-\u9fff]{2,}/g) ?? []) {
    if (run.length <= 4) add(run)
    else {
      for (let i = 0; i + 2 <= run.length && i < 24; i += 1) add(run.slice(i, i + 2))
    }
  }
  return [...freq.entries()]
    .sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)
    .slice(0, 6)
    .map(([word]) => word)
}

const THEME_RULES = [
  ['A', /人格|情感|恋人|想你|故事|童话|晚安|记忆|人设|陪伴|替代|爱/],
  ['B', /语音|tts|唱歌|音色|朗读|breezeblue|diffsinger|简谱|diff ?singer|表演版/],
  ['C', /服务器|代理|sing-?box|hysteria|vless|dns|网络|warp|节点|快照|流量|隧道|ip\b/],
  ['D', /手机|app|安装|下载|apk|adb|shizuku|打电话|b站|哔站|百度|安卓|桌面|快捷方式/],
  ['E', /插件|皮肤|开屏|用量|贴纸|设置页|界面|dsh|agent-md|harness|工具/],
]

export function guessTheme(text) {
  const input = String(text || '').toLowerCase()
  for (const [theme, rule] of THEME_RULES) {
    if (rule.test(input)) return theme
  }
  return 'F'
}

function tokensOf(text) {
  const out = []
  const lower = String(text || '').toLowerCase()
  for (const word of lower.match(/[a-z0-9][a-z0-9._+-]{1,24}/g) ?? []) out.push(word)
  for (const run of lower.match(/[\u4e00-\u9fff]+/g) ?? []) {
    if (run.length <= 2) {
      if (run.length === 2) out.push(run)
      continue
    }
    for (let i = 0; i + 2 <= run.length; i += 1) out.push(run.slice(i, i + 2))
  }
  return out
}

function tokenSet(entry) {
  return new Set(tokensOf([...(entry.keywords || []), entry.short || '', entry.title || ''].join(' ')))
}

export function guessLinks(entries, text) {
  const wanted = new Set(tokensOf(text))
  const scored = []
  for (const entry of entries || []) {
    const words = tokenSet(entry)
    let score = 0
    for (const word of wanted) if (words.has(word)) score += word.length >= 2 ? 1 : 0
    if (score > 0) scored.push([entry.id, score])
  }
  scored.sort((a, b) => b[1] - a[1])
  return scored.slice(0, 2).map(([id]) => id)
}

export function sanitizeSummary(raw, { entries, data }) {
  const existingIds = new Set((entries || []).map((e) => e.id))
  const text = String(raw?.title || '') + ' ' + String(raw?.summary || '') + ' ' + (Array.isArray(raw?.keywords) ? raw.keywords.join(' ') : '')
  const title = oneLine(raw?.title, 60) || oneLine(data.title, 60) || '未命名会话'
  const short = oneLine(raw?.short, 20) || title.slice(0, 6)
  let keywords = Array.isArray(raw?.keywords)
    ? raw.keywords
        .filter((k) => typeof k === 'string')
        .map((k) => oneLine(k, 24).replace(/^#/, ''))
        .filter(Boolean)
    : []
  keywords = [...new Set(keywords)].slice(0, 8)
  if (keywords.length === 0) keywords = guessKeywords(data)

  let summary = oneLine(raw?.summary, 300)
  if (summary === '') {
    const first = (data.messages || []).find((m) => m.role === 'user')
    summary = oneLine(first?.text || '', 120) || '（自动入库）'
  }

  const themeRaw = oneLine(raw?.theme, 4).toUpperCase()
  const theme = THEME_NAMES[themeRaw] ? themeRaw : guessTheme(`${title} ${keywords.join(' ')} ${summary}`)

  let links = Array.isArray(raw?.links)
    ? raw.links.filter((id) => typeof id === 'string' && existingIds.has(id.trim())).map((id) => id.trim())
    : []
  links = [...new Set(links)].slice(0, 3)
  if (links.length === 0) links = guessLinks(entries, `${title} ${keywords.join(' ')} ${summary}`)

  const anchors = oneLine(raw?.anchors, 160) || `U1（自动入库，共 ${data.userCount} 条用户消息）`
  const relation = links.length > 0 ? `自动关联：${links.join('、')}` : '自动入库（暂时没有关联）'
  return { title, short, keywords, summary, theme, links, anchors, relation }
}

/** 兜底条目（不用模型）。 */
export function fallbackSummary({ entries, data }) {
  const first = (data.messages || []).find((m) => m.role === 'user')
  const title = oneLine(data.title || first?.text || '未命名会话', 60)
  const keywords = guessKeywords(data)
  const summary = oneLine(first?.text || '（自动入库）', 150)
  const text = `${title} ${keywords.join(' ')} ${summary}`
  return sanitizeSummary(
    {
      title,
      short: title.slice(0, 6),
      keywords,
      summary,
      theme: guessTheme(text),
      links: guessLinks(entries, text),
      anchors: `U1（自动入库，共 ${data.userCount} 条用户消息）`,
    },
    { entries, data },
  )
}

/**
 * 生成一条记忆摘要。永远返回可写入的字段；失败时 source='fallback' 并带 error。
 */
export async function summarizeSession({ ctx, data, entries, settings, forceModel = false }) {
  if (!settings.summarizeWithModel && !forceModel) {
    return { ...fallbackSummary({ entries, data }), source: 'fallback', model: null, error: null }
  }
  const route = defaultModelRoute(ctx) ?? { provider: 'deepseek-official', model: 'deepseek-flash' }
  try {
    const text = await streamModelText(ctx, {
      provider: route.provider,
      model: route.model,
      system: SUMMARY_SYSTEM,
      user: buildSummarizePrompt({ data, entries }),
    })
    const raw = parseJsonObject(text)
    if (raw === null) throw new Error('模型返回的不是 JSON 对象')
    const fields = sanitizeSummary(raw, { entries, data })
    return { ...fields, source: 'model', model: route, error: null }
  } catch (error) {
    return {
      ...fallbackSummary({ entries, data }),
      source: 'fallback',
      model: route,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}
