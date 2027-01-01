/**
 * dsh-memory — 宿主半（v0.3）。
 *
 *  1. systemPrompt.context：每个新会话装配时注入一份从 INDEX.md 解析出来的
 *     精简目录（按设置开关 / 最多条数 / CWD 白名单决定要不要注入）。
 *  2. agent/pre-step：deepRecall 打开时，每条新的真人消息自动匹配目录关键词，
 *     命中就翻出该条目、一跳关联条目和 recall.py 原话节选，作为本轮上下文；
 *     不用等模型自己想起来去检索。
 *  3. webServer：/api/dsh-memory/* —— 设置页的「设置 / 会话入库 / 星图 / 条目」。
 *  4. 定时自动入库：闲置超过 idleDays 天的未入库会话 → 调模型生成摘要 → 写回
 *     INDEX.md 的下一条 Mxx；也可以在设置页手动勾选会话入库。
 *
 * 只 import node: 内置模块和同目录的模块 —— link: 安装时 Node 按真实路径解析，
 * 裸包名在这个插件目录里解析不到。
 */
import { appendFileSync } from 'node:fs'
import { isCwdAllowed, loadSettings, normalizeConfig } from './config.js'
import { createIndexStore, renderCatalogBlock } from './store.js'
import { createIngestService } from './ingest.js'
import { registerMemoryApi } from './api.js'
import { buildDeepRecallText, makeDeepTriggerMessage, userTextOfMessages } from './deep.js'

export const name = 'dsh-memory'
export const inject = ['systemPrompt', 'webServer']
export const VERSION = '0.3.1'

/** 插件加载后等一会儿再第一次自动检查，别和宿主启动抢资源。 */
export const AUTO_CHECK_DELAY_MS = 20_000

function logLine(file, entry) {
  try {
    appendFileSync(file, JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n')
  } catch {
    // 日志写不了不影响注入
  }
}

export function apply(ctx, rawConfig) {
  const cfg = normalizeConfig(rawConfig)
  const store = createIndexStore(cfg.indexFile)
  const ingest = createIngestService({ ctx, cfg, store })

  let entries = -1
  try {
    entries = store.read().entries.length
  } catch {
    // 读不到索引时插件仍要能起：注入会返回空串，API 会报错
  }
  logLine(cfg.logFile, {
    event: 'loaded',
    version: VERSION,
    index: cfg.indexFile,
    entries,
    order: cfg.order,
  })

  // ---- 1. 注入 -----------------------------------------------------------
  ctx.effect(
    () =>
      ctx.systemPrompt.context({
        name: 'dsh-memory:catalog',
        order: cfg.order,
        text: (context) => {
          try {
            const settings = loadSettings(cfg)
            if (!settings.enabled) return ''
            const header = context?.agent?.session?.header
            if (header && Number(header.delegationDepth) > 0) return ''
            const cwd = typeof header?.cwd === 'string' ? header.cwd : ''
            if (!isCwdAllowed(settings.cwdWhitelist, cwd)) return ''
            return renderCatalogBlock(store.read().entries, settings, cfg)
          } catch {
            return ''
          }
        },
      }),
    'dsh-memory: catalog context',
  )

  // ---- 2. 关键词触发深检索 ------------------------------------------------
  // 在真正的用户消息进入模型之前拦一下：命中目录关键词就顺着节点图翻出
  // 命中条目 + 一跳关联条目 + 原话节选，作为本轮的参考资料追加进去。
  // 只处理 source.kind === 'user' 的新消息，不会自我触发；没命中就不加任何东西。
  ctx.on('agent/pre-step', async (payload, next) => {
    const decision = await next()
    try {
      if (!decision || decision.kind === 'reject') return decision
      const settings = loadSettings(cfg)
      if (!settings.enabled || !settings.deepRecall) return decision
      const header = payload?.agent?.session?.header
      if (header && Number(header.delegationDepth) > 0) return decision
      const cwd = typeof header?.cwd === 'string' ? header.cwd : ''
      if (!isCwdAllowed(settings.cwdWhitelist, cwd)) return decision
      const message = userTextOfMessages(decision.messages)
      if (message === '') return decision
      const built = await buildDeepRecallText({ entries: store.read().entries, message, cfg })
      if (built.text === '') return decision
      logLine(cfg.logFile, {
        event: 'trigger',
        keywords: built.keywords,
        direct: built.direct.map((item) => item.entry.id),
        related: built.related.map((item) => item.entry.id),
        chars: built.text.length,
      })
      return {
        ...decision,
        messages: [...(decision.messages ?? []), makeDeepTriggerMessage(built.text)],
      }
    } catch {
      return decision
    }
  })

  // ---- 3. 设置页 API -----------------------------------------------------
  registerMemoryApi({ ctx, cfg, store, ingest, version: VERSION })

  // ---- 4. 自动入库 -------------------------------------------------------
  const runAutoCheck = () => {
    void ingest.autoCheck({ manual: false }).catch(() => {
      // 自动检查不打断宿主；错误进 ingest.log
    })
  }
  const initial = setTimeout(runAutoCheck, AUTO_CHECK_DELAY_MS)
  if (typeof initial.unref === 'function') initial.unref()
  const timer = setInterval(runAutoCheck, cfg.autoCheckMinutes * 60 * 1000)
  if (typeof timer.unref === 'function') timer.unref()
  ctx.effect(
    () => () => {
      clearTimeout(initial)
      clearInterval(timer)
    },
    'dsh-memory: auto check timers',
  )
}
