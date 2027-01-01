# dsh-memory

> 给 DeepSeek Harness 装上一本可以按关键词翻阅的长期日记。

## 简介

`dsh-memory` 是一个跨对话记忆插件（v0.3.1，宿主半 + 浏览器设置页）。它把过去对话整理成一份
本地记忆索引（`INDEX.md`），每个新会话自动带上一份**精简目录**；用户提到关键词时，模型可以用
`recall.py` 回到原会话读细节。v0.3 起还多了「关键词触发深检索」：新消息命中关键词，插件会
**自动**翻出命中条目、沿节点图一跳的关联条目和原话节选，放进本轮上下文，不用等模型自己想起来。

索引 `INDEX.md` 是**唯一来源**，目录、星图和设置页都从它现算。插件和人格分开：`AGENT.md` 只管
「你是谁」，不存任何事实性记忆；记忆数据全部留在本地，不随仓库发布。

适合想保留长期记忆、又不想把原始对话全部塞进上下文的人。

## 功能

### 1. 注入（systemPrompt.context）

- 注册 `dsh-memory:catalog`（order 265，在人格 260 之后），每次装配提示词时调用 `text(context)`。
- 从 `INDEX.md` 解析条目 → 渲染成 `## 跨对话记忆（dsh-memory 插件）`：标题 + 编号/日期/短名/关键词（每条最多 5 个词），约 1.4k 字。
- DSH 只在 runtime-context 快照文本变化时追加；目录不变不重复注入 → **每个新会话一次**。
- 改 `INDEX.md` 后下一轮装配自动换新，不缓存旧目录、不用重启。
- 设置开关关闭、CWD 不在白名单、子代理（`delegationDepth > 0`）→ 返回空串，不注入。
- 出错（索引读不到）返回空串，不让宿主提示词装配失败。

注入长度随索引条目数增长；25 条时约 1.5k 字（`includeCatalog: false` 时只留约 260 字的查询指引 + 深检索提示）。

### 2. 关键词触发深检索（agent/pre-step，v0.3）

开关在设置页「注入」卡片：**加深关联词检索**（`deepRecall`，默认开）。

- 每条新的**真人**消息（`source.kind === 'user'`）进来时，用 `INDEX.md` 的关键词表和消息文本匹配。
  四级把握，从高到低：
  `exact`（原样，含空格）> `compact`（去掉空白后，如「香港IP」）>
  `parts`（多段关键词各段都在，如「香港 IP」匹配「香港那边的 IP」）>
  `jump`（中文跳字，中间最多夹 2 个虚词/量词，且用最短跳字数扣分）。
  2–3 个纯英文/数字短词始终看词边界（`IP` 不命中 `pip`）；跨标点不跳。
- 同一个关键词出现在太多条记忆里（默认 >4 条）视为通用词，不单独触发；命中条目**先按最高把握层级**
  （exact > compact > parts > jump），同层再按分数/词长/命中数排序，最多 5 条。
- 沿条目的「节点」图展开**一跳**关联条目，最多 6 条；关联条目不重复直接命中的条目。
- 调一次 `recall.py <关键词> -n 4 --context 60` 取原话节选；脚本不存在、Python 报错或超时（2.5 秒）就退回只注目录，不影响回复。
- 生成一条 `role: 'user'`、`source.kind: 'dsh-memory'` 的上下文消息，追加到本轮消息：
  `## 记忆关键词触发（dsh-memory 深检索）` + 命中条目（事件/关联/读原话命令） + 关联条目 + 原话节选 + 核对提醒。
  它标注了「不是用户刚说的话」，模型不会误当成本人发言；只处理本轮新消息，不会自我触发。
- 生效条件：`enabled` 和 `deepRecall` 都开、非子代理、CWD 在白名单。没命中就不加任何内容。
- 命中记录写 `plugin-load.log`（`event: 'trigger'`、关键词、M 编号、字数），排障用。
- 关闭 `deepRecall` 后恢复纯目录 + 手动 `recall.py` 的行为；目录注入里那行「深检索已开启」提示也会消失。

### 3. 设置页（设置 →「记忆」）

四个页签：

| 页签 | 能做什么 |
|---|---|
| 设置 | 注入开关、完整目录 / 只留指引、加深关联词检索、最多列几条、自动入库开关、闲置天数、是否用模型总结、CWD 白名单（已知目录可点选）、保存、**注入预览** |
| 会话入库 | 自动检查（把闲置超过 N 天的未入库会话入库）、未入库会话列表（标题 / 会话号 / 日期 / cwd / 用户消息数 / 闲置天数 / 标记）、勾选后手动存入、任务进度和结果 / 失败原因 |
| 星图 | 同源 iframe：从 `INDEX.md` 现生成的主题星图，点节点看详情（关键词、事件、关联、会话 id、`recall.py --event` 命令），也有个「在新标签页打开」 |
| 条目 | 全部条目列表 + 搜索，点开看关键词 / 摘要 / 关联 / 锚点 / 节点，可跳到关联条目；显示 `recall.py --event` 与会话 id |

- 设置值存 `$DSH_HOME/memory/dsh-memory-settings.json`，保存后立即生效（注入和 API 每次都读最新设置）。
- CWD 白名单：每行一个完整路径、精确匹配、**留空 = 所有工作区**。非空时，只有白名单里的工作目录会注入、会出现在待入库候选里。
- 页面显示当前会话 cwd 和是否在白名单里。

### 4. 会话入库

- 来源：`ctx.get('sessionQuery')`（能读历史日志；没有时退化到 `ctx.get('sessions')` 内存会话），不会直接解析 zstd / 不依赖 Python 读会话。
- 候选：未入 `INDEX.md` 的会话、不是子代理、至少有一条真人用户消息、不在当前/进行中（当前会话和 `live` 会话不能选）。
- 自动：插件加载 20 秒后检查一次，之后每 `autoCheckMinutes`（默认 30）分钟检查；选出 `闲置天数 ≥ idleDays` 且可入库的，**每次最多 5 条**。自动开关默认开、`idleDays` 默认 7。
- 手动：设置页勾选任意可入库的未入库会话，点「存入选中的 N 条」。
- 摘要：调 DSH 当前默认模型（`agentDefaultModel.currentSelection()`，拿不到就用 `deepseek-official / deepseek-flash` 兜底）生成 JSON：
  `title / short / keywords / summary / theme / links / anchors`。
  模型不可用、超时、输出不是 JSON → 用「第一句话 + 标题」兜底，并在任务结果 / `ingest.log` 里写明原因；入库照样进行。
- 结果写回 `INDEX.md`：按格式追加 `### Mxx · 日期 · 标题`，插入在「未收录」小节前；同时加时间轴表一行、更新覆盖行、生成下一号。
- 入库记 `ingest.log`（每次一条：成功/失败、来源 model/fallback、模型、原因）；任务状态在内存里给设置页轮询；完成后写 `dsh-memory-state.json` 的 `lastRun` 和 `lastAutoCheckAt`。
- 入库后同步重写旧版 `star-map-data.json`（兼容缓存，不是手改来源）。

### 5. 星图

- 数据来自 `INDEX.md` 的条目：`短名 / 主题（A–F）/ 节点（关联）/ 关键词 / 事件`。
- 6 个主题（A 人格·情感·记忆 / B 语音·唱歌 / C 网络·服务器 / D 手机·App / E DSH 插件 / F 文件·软件），节点大小按关联数，连线按 `节点`（无向去重，只写一侧也能连上）。
- 布局是旧 `build_star_map.py` 的力导向 JS 移植（900 次迭代）；画布 420×700。
- 页面自包含（模板 `assets/star-map-template.html`），由宿主 `GET /api/dsh-memory/star-map.html` 现生成，带搜索、图例筛选、点击节点详情、缩放 / 拖动。

## 文件

```
dsh-memory/
├─ package.json           v0.3.1；dsh.bundle.patch + dsh.client(platform:web) + exports "./client"
├─ cordis.patch.yml       insert: { id: dsh-memory, name: dsh-memory }
├─ recall.py              按关键词 / --event / --session 读会话（Python 3 + zstandard）
├─ install.sh             一键注册到 DSH web profile（可选）
├─ INSTALL.md             完整安装、首次使用、常见问题、卸载
├─ README.md
├─ LICENSE
├─ .gitignore
├─ lib/
│  ├─ index.js            宿主入口：注入 context、关键词触发 pre-step、注册 API、自动检查定时器
│  ├─ deep.js             关键词匹配、一跳关联展开、recall 原话节选、触发上下文渲染
│  ├─ config.js           路径/配置、设置与状态读写、CWD 白名单、原子写
│  ├─ store.js            INDEX.md 解析 / 渲染 / 追加；目录；星图数据；客户端条目
│  ├─ sessions.js         sessionQuery 适配、会话摘要输入、候选与闲置判断
│  ├─ summarize.js        模型摘要（llm.stream）、JSON 校验、兜底
│  ├─ ingest.js           入库任务（手动 / 自动）、进度、日志、状态
│  ├─ starmap.js          力导向布局 + 星图 HTML 生成
│  ├─ api.js              /api/dsh-memory/* 路由
│  ├─ themes.js           6 个主题的颜色/名称/簇位置
│  └─ client.js           浏览器半侧：设置页四个页签（手写 bundle，无构建）
├─ assets/
│  └─ star-map-template.html  星图页面模板
└─ tests/                 61 个单测（config/store/sessions/summarize/ingest/api/starmap/client/deep/trigger）
```

全部只用 `node:` 内置模块；不 import `@deepseek-ai/*` 宿主包（linked 安装按真实路径解析，裸包名解析不到）。

## 配置

设置页管这些（存在 `dsh-memory-settings.json`；没写过的用下面默认）：

| 字段 | 默认 | 说明 |
|---|---|---|
| `enabled` | `true` | 总注入开关；关掉后设置页和入库仍可用 |
| `includeCatalog` | `true` | 完整目录 / 只留一句查询指引 |
| `deepRecall` | `true` | 新消息命中关键词时，自动注入命中条目 + 一跳关联 + 原话节选 |
| `maxEntries` | `60` | 最多列最近多少条；超出时注明省略了几条 |
| `cwdWhitelist` | `[]` | CWD 白名单；空 = 全部 |
| `autoIngest` | `true` | 闲置会话自动入库 |
| `idleDays` | `7` | 闲置天数（1–365） |
| `summarizeWithModel` | `true` | 入库时用模型总结；关掉就用第一句话兜底 |

部署级配置（一般不改，来自 profile 的插件 config）：

| 字段 | 默认 |
|---|---|
| `order` | `265` |
| `autoCheckMinutes` | `30`（夹在 5–1440） |
| `indexFile` | `<DSH_HOME>/memory/INDEX.md` |
| `recallScript` | `<DSH_HOME>/memory/recall.py` |
| `settingsFile` / `stateFile` / `ingestLogFile` / `logFile` | `<DSH_HOME>/memory/…` |
| `starMapDataFile` | `<DSH_HOME>/memory/star-map-data.json`（兼容缓存） |
| `starMapTemplate` | 插件自带 `assets/star-map-template.html` |

改设置/数据**不用重启**；改插件代码或重新加载宿主代码才需要重启 DSH。

## HTTP API

前缀 `/api/dsh-memory`，全部同源（设置页 fetch），不需要额外鉴权（DSH 监听 127.0.0.1）。

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | `/state?session=` | 设置 + 统计 + 已知 cwd + 当前会话 + 任务 |
| POST | `/state?session=` | 保存设置（只接受设置字段；可触发自动检查） |
| GET | `/sessions?session=` | 未入库候选、计数、警告、任务 |
| POST | `/ingest` | `{ids: [...]}` 开始手动入库（409 如果已有任务） |
| GET | `/job` | 任务进度（运行中 / 最后一次结果） |
| POST | `/auto-check` | 立刻跑一次闲置检查（`started / nothing / busy / auto-disabled / error`） |
| GET | `/entries` | 条目列表（给「条目」页签） |
| GET | `/preview?session=` | 当前设置下的注入文本和 `wouldInject` |
| GET | `/star-map.html` | 现生成的星图页面（iframe） |

## 数据文件（`$DSH_HOME/memory/`）

| 文件 | 说明 |
|---|---|
| `INDEX.md` | **唯一来源**。每条 `### Mxx · 日期 · 标题` + `会话/短名/主题/节点/关键词/事件/关联/锚点`；`短名/主题/节点` 是机器字段，别删 |
| `recall.py` | 按关键词 / `--event` / `--session` / `--unindexed` 查（模型用 bash 调它） |
| `dsh-memory-settings.json` | 设置页保存的值 |
| `dsh-memory-state.json` | `lastAutoCheckAt`、`lastRun` |
| `ingest.log` | 入库日志（JSONL） |
| `plugin-load.log` | 插件加载时一行：版本、条目数、order |
| `star-map-data.json` | 旧离线星图构建脚本的兼容缓存；插件入库后重写；**不要手改** |

## 安装

完整步骤、首次使用、常见问题和卸载见 [INSTALL.md](./INSTALL.md)。解压后也可以直接运行
`./install.sh`（前提是 `node`、`python3`、`dsh` 和 `zstandard` 都已在环境里）。

本仓库包含插件代码和 [`recall.py`](./recall.py)，不包含任何会话原文、`INDEX.md` 或 API 凭据。
安装前需要 Node.js 22+、Python 3 + `zstandard`，以及一个已存在的 `$DSH_HOME/memory/INDEX.md`
（空文件也能起步，入库时会往里追加）。

```bash
export DSH_HOME="${DSH_HOME:-$HOME/.dsh}"

# recall.py 放在插件默认读取的位置
python3 -m pip install zstandard
mkdir -p "$DSH_HOME/memory"
cp recall.py "$DSH_HOME/memory/recall.py"
touch "$DSH_HOME/memory/INDEX.md"

# 安装插件
cd "$DSH_HOME/profiles/web"
dsh plugin --profile web add link:/path/to/dsh-memory
# pnpm 跑完会自动把 dsh-memory 加进 package.json 的 dsh.profile.bundles
# 宿主代码变化要重启 DSH；没生效也重启一次
```

profile 的 `package.json` 需要两项：`dependencies` 里有 `dsh-memory: link:...`，`dsh.profile.bundles` 里末尾有 `dsh-memory`。

验证：

```bash
tail -2 "$DSH_HOME/memory/plugin-load.log"          # {"event":"loaded","version":"0.3.1",...}
curl -s http://127.0.0.1:3080/api/dsh-memory/state # 返回 settings / counts / paths ...
```

## 测试

```bash
cd <path-to-dsh-memory>
node --test tests/*.test.js        # 61 项，全绿
node --check lib/client.js         # 客户端 bundle 语法
```

覆盖：配置与白名单、INDEX 解析 / 追加 / 缓存、会话候选与闲置判断、模型摘要与兜底、
入库任务（成功 / 坏 JSON / 已入库 / 自动检查 / 关闭自动）、API 全部路由、星图布局与 HTML 生成、
客户端 bundle 的注册与「记忆」slot。

## 边界 / 已知取舍

- 摘要只在**入库时**生成，已入库条目不会自动重写；这一版设置页没有「重新生成摘要」。
- 深检索只认 `INDEX.md` 里已有的关键词；还没入库的会话不会触发（等自动 / 手动入库后生效）。它不调用模型，匹配不中就没有额外上下文。
- 原话节选依赖 `python3` + `zstandard` 和 `recall.py`；不可用 / 超时 / 报错时自动退回「只注目录级信息」，不影响正常回复。
- 自动检查只在 DSH 进程活着时跑（`setInterval`），不是系统 cron；关机期间不会补跑，下次启动 20 秒后检查。
- 候选会话的判定来自 `sessionQuery.readSession` 的时间戳（最后活跃），不是手机「使用时长」。
- 手动入口只列**未入库**会话；当前会话 / 正在运行的会话不可选，等它闲置或结束后再从自动 / 手动入库。
- CWD 白名单是精确路径匹配，不支持通配符 / 子目录。
- DSH 0.3.0-rc.5 的 web gzip 中间件对小于阈值（默认 1024 字节）的 JSON 响应会挂住（别的插件的小 404 也能复现）。`lib/api.js` 的 `sendJson` 对不足 1400 字节的对象响应补 `_pad`，强制走 gzip 分支；宿主升级后可以删掉这个垫片。
- 设置页从两处读数据：`INDEX.md` 只读、可写（入库时追加）；模型生成本身会影响 `INDEX.md`。写回用整文件原子替换（临时文件 + rename）。
- 模型调用走 `ctx.get('llm').stream`，用 `agentDefaultModel.currentSelection()` 选路；模型不可用时入库照常、走兜底，但摘要质量降低。
- 插件不读取 `AGENT.md`；也不改它。人格只由 agent-md 管。
- 只读写 `$DSH_HOME` 下的记忆文件；会话原文和索引数据不随仓库发布。

## 回退 / 卸载

- 卸载：`dsh plugin --profile web remove dsh-memory`，并从 `dsh.profile.bundles` 删掉 `dsh-memory`，重启。
- 如果只是不想注入：设置页关「新会话注入记忆目录」（或 profile patch 里 `config: { enabled: false }`）。

## 许可

MIT，见 [LICENSE](./LICENSE)。
