/**
 * dsh-memory —— 浏览器半侧（手写 bundle，不需要构建）。
 *
 * 注册「记忆」设置页（settings.section），四个页签：
 *   - 设置：注入开关 / 目录模式 / 加深关联词检索 / 最多条数 / CWD 白名单 / 自动入库 / 闲置天数 / 注入预览
 *   - 会话入库：未入库会话列表（自动挑闲置的，也可以手动勾选）＋ 任务进度
 *   - 星图：同源 iframe，宿主从 INDEX.md 现生成（可视化 + 点开看详情）
 *   - 条目：搜索、展开、看关联与原文入口
 *
 * 只走同源 HTTP（/api/dsh-memory/*）。改完用 `node --check lib/client.js` 验语法。
 */
(typeof window !== 'undefined' && window.__ModuleLoader__ ? window.__ModuleLoader__ : { load: function () {} }).load({
  id: 'dsh-memory',
  factory: function (require) {
    const module = { exports: {} }
    const exports = module.exports
    const React = require('react')
    const h = React.createElement
    const useState = React.useState
    const useEffect = React.useEffect
    const useMemo = React.useMemo
    const useRef = React.useRef
    const useCallback = React.useCallback

    const API = '/api/dsh-memory'
    const STYLE_ID = 'dsh-memory-styles'

    // ---- 小工具 ------------------------------------------------------------

    function readJson(res) {
      return res.text().then(function (text) {
        let data = null
        try {
          data = text === '' ? null : JSON.parse(text)
        } catch (error) {
          data = null
        }
        if (!res.ok) {
          const message = data && data.error ? data.error : 'HTTP ' + res.status
          const error = new Error(message)
          error.status = res.status
          throw error
        }
        if (data === null) {
          const error = new Error('服务端返回了空响应')
          error.status = res.status
          throw error
        }
        return data
      })
    }

    function apiGet(path) {
      return fetch(API + path, { cache: 'no-store' }).then(readJson)
    }

    function apiPost(path, body) {
      return fetch(API + path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body || {}),
      }).then(readJson)
    }

    function pad2(n) {
      return n < 10 ? '0' + n : String(n)
    }

    function formatDay(ms) {
      if (!ms) return '—'
      const d = new Date(ms)
      if (isNaN(d.getTime())) return '—'
      return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate())
    }

    function formatWhen(iso) {
      if (!iso) return '—'
      const d = new Date(iso)
      if (isNaN(d.getTime())) return '—'
      return '(' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ')'
    }

    function splitLines(text) {
      const out = []
      const seen = new Set()
      for (const part of String(text || '').split(/\r?\n/)) {
        const line = part.trim()
        if (line === '' || seen.has(line)) continue
        seen.add(line)
        out.push(line)
      }
      return out
    }

    function toInt(value, fallback) {
      const n = Number(value)
      return Number.isFinite(n) ? Math.trunc(n) : fallback
    }

    function formatCounts(counts) {
      if (!counts) return ''
      return '已入库 ' + counts.indexed + ' · 未入库 ' + counts.unindexed + ' · 候选 ' + counts.candidates
    }

    // ---- 通用小组件 --------------------------------------------------------

    function Button(props) {
      let cls = 'mem-btn'
      if (props.primary) cls += ' mem-btn-primary'
      if (props.className) cls += ' ' + props.className
      return h(
        'button',
        {
          type: 'button',
          className: cls,
          disabled: !!props.disabled,
          title: props.title,
          onClick: props.onClick,
        },
        props.children,
      )
    }

    function Warn(props) {
      return h('div', { className: 'mem-warn ' + (props.kind || '') }, props.children)
    }

    function ToggleRow(props) {
      return h(
        'label',
        { className: 'mem-row mem-row-click' },
        h(
          'span',
          { className: 'mem-row-main' },
          h('span', { className: 'mem-label' }, props.title),
          props.desc ? h('span', { className: 'mem-desc' }, props.desc) : null,
        ),
        h('input', {
          type: 'checkbox',
          className: 'mem-check',
          checked: !!props.checked,
          disabled: !!props.disabled,
          onChange: function (event) {
            props.onChange(event.target.checked)
          },
        }),
      )
    }

    function NumberRow(props) {
      return h(
        'label',
        { className: 'mem-row mem-row-click' },
        h(
          'span',
          { className: 'mem-row-main' },
          h('span', { className: 'mem-label' }, props.title),
          props.desc ? h('span', { className: 'mem-desc' }, props.desc) : null,
        ),
        h('input', {
          type: 'number',
          className: 'mem-input mem-num',
          min: props.min,
          max: props.max,
          step: 1,
          value: props.value,
          onChange: function (event) {
            props.onChange(event.target.value)
          },
        }),
      )
    }

    // ---- 设置页外壳 --------------------------------------------------------

    class ErrorBoundary extends React.Component {
      constructor(props) {
        super(props)
        this.state = { error: null }
      }
      static getDerivedStateFromError(error) {
        return { error: error }
      }
      componentDidCatch(error, info) {
        try {
          console.error('[dsh-memory]', error, info)
        } catch (ignored) {
          // ignore
        }
      }
      render() {
        if (this.state.error) {
          return h(
            'div',
            { className: 'mem-root' },
            h(
              'div',
              { className: 'mem-card' },
              h(
                'div',
                { className: 'mem-block' },
                h('div', { className: 'mem-h1' }, '记忆设置页出错了'),
                h('div', { className: 'mem-warn' }, String((this.state.error && this.state.error.message) || this.state.error)),
                h(
                  'div',
                  { className: 'mem-actions' },
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'mem-btn',
                      onClick: function () {
                        this.setState({ error: null })
                      }.bind(this),
                    },
                    '重试',
                  ),
                ),
              ),
            ),
          )
        }
        return this.props.children
      }
    }

    function MemorySection(rawProps) {
      const props = rawProps || {}
      const sessionId = typeof props.sessionId === 'string' ? props.sessionId : ''
      const [tab, setTab] = useState('settings')
      const [payload, setPayload] = useState(null)
      const [loading, setLoading] = useState(true)
      const [loadError, setLoadError] = useState('')
      const [reloadKey, setReloadKey] = useState(0)
      const [toast, setToast] = useState(null)
      const toastTimer = useRef(0)

      const notify = useCallback(function (text, kind) {
        if (toastTimer.current) clearTimeout(toastTimer.current)
        setToast({ text: text, kind: kind || 'ok' })
        toastTimer.current = setTimeout(function () {
          setToast(null)
        }, 4500)
      }, [])

      const reload = useCallback(function () {
        setReloadKey(function (key) {
          return key + 1
        })
      }, [])

      useEffect(function () {
        let alive = true
        setLoading(true)
        apiGet('/state?session=' + encodeURIComponent(sessionId))
          .then(function (data) {
            if (!alive) return
            setPayload(data)
            setLoadError('')
          })
          .catch(function (error) {
            if (!alive) return
            setLoadError(error.message || String(error))
          })
          .finally(function () {
            if (alive) setLoading(false)
          })
        return function () {
          alive = false
        }
      }, [sessionId, reloadKey])

      const jobRunning = !!(payload && payload.job && payload.job.running)
      const jobId = jobRunning ? payload.job.id : ''

      useEffect(function () {
        if (!jobId) return
        let alive = true
        const timer = setInterval(function () {
          apiGet('/job')
            .then(function (data) {
              if (!alive) return
              setPayload(function (prev) {
                if (!prev) return prev
                return Object.assign({}, prev, { job: data.job, state: data.state || prev.state })
              })
              if (!data.job || !data.job.running) {
                clearInterval(timer)
                reload()
              }
            })
            .catch(function () {
              // 断一下网就继续下一秒再试
            })
        }, 1200)
        return function () {
          alive = false
          clearInterval(timer)
        }
      }, [jobId, reload])

      useEffect(function () {
        return function () {
          if (toastTimer.current) clearTimeout(toastTimer.current)
        }
      }, [])

      if (payload === null && loading) {
        return h('div', { className: 'mem-root' }, h('div', { className: 'mem-empty' }, '正在读取记忆设置…'))
      }
      if (payload === null) {
        return h(
          'div',
          { className: 'mem-root' },
          h(
            'div',
            { className: 'mem-card' },
            h(
              'div',
              { className: 'mem-block' },
              h('div', { className: 'mem-h1' }, '记忆'),
              h('div', { className: 'mem-warn' }, '读取失败：' + (loadError || '未知错误')),
              h(
                'div',
                { className: 'mem-actions' },
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'mem-btn',
                    onClick: reload,
                  },
                  '重试',
                ),
              ),
            ),
          ),
        )
      }

      const settings = payload.settings || {}
      const counts = payload.counts || {}
      const tabs = [
        { id: 'settings', label: '设置' },
        { id: 'ingest', label: '会话入库' },
        { id: 'map', label: '星图' },
        { id: 'entries', label: '条目' },
      ]

      let content = null
      if (tab === 'settings') {
        content = h(SettingsPanel, {
          data: payload,
          sessionId: sessionId,
          notify: notify,
          onSaved: function (next) {
            setPayload(next)
            reload()
          },
        })
      } else if (tab === 'ingest') {
        content = h(IngestPanel, {
          data: payload,
          sessionId: sessionId,
          job: payload.job,
          reloadKey: reloadKey,
          notify: notify,
          onJob: function (job) {
            setPayload(function (prev) {
              return prev ? Object.assign({}, prev, { job: job }) : prev
            })
          },
        })
      } else if (tab === 'map') {
        content = h(StarMapPanel, {
          stamp: (counts && counts.indexUpdatedAt) || '',
          sessionId: sessionId,
        })
      } else {
        content = h(EntriesPanel, { reloadKey: reloadKey, recallScript: payload.paths && payload.paths.recallScript })
      }

      return h(
        'div',
        { className: 'mem-root' },
        h(
          'div',
          { className: 'mem-head' },
          h(
            'div',
            { className: 'mem-head-left' },
            h('div', { className: 'mem-h1' }, '记忆'),
            h(
              'div',
              { className: 'mem-sub' },
              counts.entries + ' 条记忆 · ' + counts.sessions + ' 个会话' +
                (settings.enabled ? '' : ' · 注入已关') +
                ((settings.cwdWhitelist && settings.cwdWhitelist.length > 0)
                  ? ' · 白名单 ' + settings.cwdWhitelist.length + ' 个工作区'
                  : ''),
            ),
          ),
          h(
            'div',
            { className: 'mem-head-right' },
            jobRunning ? h('span', { className: 'mem-badge mem-badge-cur' }, '入库中') : null,
            h(
              'button',
              {
                type: 'button',
                className: 'mem-btn',
                onClick: reload,
              },
              '刷新',
            ),
          ),
        ),
        toast !== null ? h('div', { className: 'mem-toast mem-toast-' + toast.kind }, toast.text) : null,
        loadError !== '' ? h(Warn, { kind: 'mem-warn-err' }, '上次刷新失败：' + loadError) : null,
        payload.warnings && payload.warnings.length > 0
          ? h(Warn, null, payload.warnings.join('；'))
          : null,
        h(
          'div',
          { className: 'mem-tabs', role: 'tablist' },
          tabs.map(function (item) {
            return h(
              'button',
              {
                key: item.id,
                type: 'button',
                role: 'tab',
                'aria-selected': tab === item.id,
                className: 'mem-tab' + (tab === item.id ? ' mem-tab-on' : ''),
                onClick: function () {
                  setTab(item.id)
                },
              },
              item.label,
            )
          }),
        ),
        content,
        h(
          'div',
          { className: 'mem-footer' },
          h('span', { className: 'mem-muted' }, '索引：'),
          h('code', { className: 'mem-mono', title: payload.paths && payload.paths.indexFile }, (payload.paths && payload.paths.indexFile) || ''),
          h('span', { className: 'mem-footer-ver' }, 'dsh-memory ' + payload.version),
        ),
      )
    }

    // ---- 设置页签 ----------------------------------------------------------

    function SettingsPanel(props) {
      const data = props.data
      const serverSettings = data.settings || {}
      const [form, setForm] = useState(function () {
        return Object.assign({}, serverSettings)
      })
      const [whitelistText, setWhitelistText] = useState(function () {
        return (serverSettings.cwdWhitelist || []).join('\n')
      })
      const [saving, setSaving] = useState(false)
      const [previewing, setPreviewing] = useState(false)
      const [preview, setPreview] = useState(null)

      useEffect(function () {
        setForm(Object.assign({}, data.settings || {}))
        setWhitelistText(((data.settings && data.settings.cwdWhitelist) || []).join('\n'))
      }, [data.settings])

      function setField(key, value) {
        setForm(function (prev) {
          const next = Object.assign({}, prev)
          next[key] = value
          return next
        })
      }

      function toggleCwd(cwd) {
        const lines = splitLines(whitelistText)
        const index = lines.indexOf(cwd)
        if (index >= 0) lines.splice(index, 1)
        else lines.push(cwd)
        setWhitelistText(lines.join('\n'))
      }

      function save() {
        if (saving) return
        const body = {
          enabled: !!form.enabled,
          includeCatalog: !!form.includeCatalog,
          deepRecall: !!form.deepRecall,
          maxEntries: toInt(form.maxEntries, 60),
          cwdWhitelist: splitLines(whitelistText),
          autoIngest: !!form.autoIngest,
          idleDays: toInt(form.idleDays, 7),
          summarizeWithModel: !!form.summarizeWithModel,
        }
        setSaving(true)
        apiPost('/state?session=' + encodeURIComponent(props.sessionId || ''), body)
          .then(function (next) {
            props.onSaved(next)
            props.notify('设置已保存', 'ok')
            setPreview(null)
          })
          .catch(function (error) {
            props.notify('保存失败：' + (error.message || error), 'err')
          })
          .finally(function () {
            setSaving(false)
          })
      }

      function loadPreview() {
        if (previewing) return
        setPreviewing(true)
        apiGet('/preview?session=' + encodeURIComponent(props.sessionId || ''))
          .then(function (result) {
            setPreview(result)
          })
          .catch(function (error) {
            props.notify('预览失败：' + (error.message || error), 'err')
          })
          .finally(function () {
            setPreviewing(false)
          })
      }

      const wlLines = splitLines(whitelistText)
      const knownCwds = Array.isArray(data.knownCwds) ? data.knownCwds : []
      const current = data.current || null
      const currentBlocked = !!(current && current.whitelisted === false)

      return h(
        'div',
        { className: 'mem-panel' },

        h(
          'div',
          { className: 'mem-card' },
          h('div', { className: 'mem-card-title' }, '注入'),
          h(ToggleRow, {
            title: '新会话注入记忆目录',
            desc: '关掉后插件完全不再往上下文里放记忆目录（设置页仍可查看 / 入库）。',
            checked: !!form.enabled,
            onChange: function (value) {
              setField('enabled', value)
            },
          }),
          h(ToggleRow, {
            title: '注入完整目录',
            desc: '打开：25 行目录（编号 + 日期 + 短名 + 关键词）；关掉：只留一句查询指引（约 200 字）。',
            checked: !!form.includeCatalog,
            onChange: function (value) {
              setField('includeCatalog', value)
            },
          }),
          h(ToggleRow, {
            title: '加深关联词检索',
            desc:
              '打开后，每条新消息命中目录关键词时，插件会自动翻出命中条目、沿「节点」一跳的关联条目和原话节选，放进当前上下文；关掉就只保留目录与手动 recall。',
            checked: !!form.deepRecall,
            onChange: function (value) {
              setField('deepRecall', value)
            },
          }),
          h(NumberRow, {
            title: '最多列出条数',
            desc: '超过这个数只列最近的，并注明省略了多少。',
            value: String(form.maxEntries ?? 60),
            min: 1,
            max: 200,
            onChange: function (value) {
              setField('maxEntries', value)
            },
          }),
        ),

        h(
          'div',
          { className: 'mem-card' },
          h('div', { className: 'mem-card-title' }, '会话入库'),
          h(ToggleRow, {
            title: '自动入库闲置会话',
            desc: '未入库的会话超过「闲置天数」没动，就自动生成摘要写进索引（会调用模型）。',
            checked: !!form.autoIngest,
            onChange: function (value) {
              setField('autoIngest', value)
            },
          }),
          h(NumberRow, {
            title: '闲置天数',
            desc: '最后一次活动距今超过这么多天，才算闲置（1–365）。',
            value: String(form.idleDays ?? 7),
            min: 1,
            max: 365,
            onChange: function (value) {
              setField('idleDays', value)
            },
          }),
          h(ToggleRow, {
            title: '入库时用模型总结',
            desc: '关掉后不调用模型：只存标题和第一句话（更快但更粗糙）。',
            checked: !!form.summarizeWithModel,
            onChange: function (value) {
              setField('summarizeWithModel', value)
            },
          }),
        ),

        h(
          'div',
          { className: 'mem-card' },
          h('div', { className: 'mem-card-title' }, 'CWD 白名单'),
          h(
            'div',
            { className: 'mem-block' },
            h(
              'div',
              { className: 'mem-desc' },
              '每行一个工作目录的完整路径，精确匹配。留空 = 所有工作区都注入、都能入库。',
            ),
            current
              ? h(
                  'div',
                  { className: 'mem-desc mem-current-cwd' },
                  '当前会话的工作目录：' + (current.cwd || '（未知）') +
                    (currentBlocked ? '（不在白名单，注入会被跳过）' : '（允许）'),
                )
              : null,
            knownCwds.length > 0
              ? h(
                  'div',
                  { className: 'mem-chips' },
                  knownCwds.map(function (cwd) {
                    const on = wlLines.indexOf(cwd) >= 0
                    return h(
                      'button',
                      {
                        key: cwd,
                        type: 'button',
                        className: 'mem-chip' + (on ? ' mem-chip-on' : ''),
                        title: cwd,
                        onClick: function () {
                          toggleCwd(cwd)
                        },
                      },
                      on ? '✓ ' : '+ ',
                      cwd,
                    )
                  }),
                )
              : null,
            h('textarea', {
              className: 'mem-textarea',
              placeholder: '/path/to/workspace',
              spellCheck: false,
              value: whitelistText,
              onChange: function (event) {
                setWhitelistText(event.target.value)
              },
            }),
          ),
        ),

        h(
          'div',
          { className: 'mem-actions' },
          h(Button, { primary: true, disabled: saving, onClick: save }, saving ? '保存中…' : '保存设置'),
          h(Button, { disabled: previewing, onClick: loadPreview }, previewing ? '生成中…' : '预览注入'),
          h('span', { className: 'mem-muted mem-flex' }, '保存后立即生效'),
        ),

        preview !== null
          ? h(
              'div',
              { className: 'mem-card' },
              h(
                'div',
                { className: 'mem-card-title' },
                '注入预览',
                h('span', { className: 'mem-muted mem-title-note' }, '按已保存的设置生成'),
              ),
              h(
                'div',
                { className: 'mem-block' },
                h(
                  'div',
                  { className: 'mem-desc mem-strong' },
                  preview.wouldInject
                    ? '当前会话会被注入 · ' + preview.chars + ' 字'
                    : !preview.settings.enabled
                      ? '插件注入已关闭'
                      : preview.current && preview.current.whitelisted === false
                        ? '当前会话不在 CWD 白名单，注入会被跳过'
                        : '当前不会注入',
                ),
                preview.current && preview.current.cwd
                  ? h('div', { className: 'mem-desc' }, 'cwd：' + preview.current.cwd)
                  : null,
              ),
              h('pre', { className: 'mem-pre' }, preview.text || '（空）'),
            )
          : null,
      )
    }

    // ---- 入库页签 ----------------------------------------------------------

    function JobPanel(props) {
      const job = props.job
      if (!job) return null
      const total = Number(job.total) || 0
      const done = Math.min(total, Number(job.done) || 0)
      const pct = total > 0 ? Math.round((done / total) * 100) : 100
      const fallback = job.results && job.results.some(function (item) {
        return item.source === 'fallback'
      })
      return h(
        'div',
        { className: 'mem-card' },
        h(
          'div',
          { className: 'mem-card-title' },
          job.running ? '入库任务进行中' : '入库任务',
          h('span', { className: 'mem-muted mem-title-note' }, job.mode === 'auto' ? '自动' : '手动'),
        ),
        h(
          'div',
          { className: 'mem-block' },
          h(
            'div',
            { className: 'mem-desc mem-strong' },
            job.running
              ? '已完成 ' + done + ' / ' + total
              : '完成 ' + done + ' / ' + total + ' · 新增 ' + (job.results ? job.results.length : 0) +
                ' · 失败 ' + (job.errors ? job.errors.length : 0),
          ),
          job.running && job.current
            ? h('div', { className: 'mem-desc' }, '正在读：' + (job.current.title || job.current.sessionId))
            : null,
          h(
            'div',
            { className: 'mem-progress' },
            h('div', { className: 'mem-progress-bar', style: { width: pct + '%' } }),
          ),
        ),
        job.results && job.results.length > 0
          ? h(
              'div',
              { className: 'mem-job-list' },
              job.results.map(function (item) {
                return h(
                  'div',
                  { className: 'mem-job-item', key: item.sessionId },
                  h('span', { className: 'mem-badge mem-badge-ok' }, item.entryId || '已存'),
                  h('span', { className: 'mem-job-title' }, item.title || item.sessionId),
                  h('span', { className: 'mem-job-src' }, item.source === 'fallback' ? '兜底' : '模型'),
                  item.fallbackReason
                    ? h('span', { className: 'mem-job-reason', title: item.fallbackReason }, '· ' + item.fallbackReason)
                    : null,
                )
              }),
              fallback
                ? h(
                    'div',
                    { className: 'mem-desc mem-warn-text' },
                    '有会话走了兜底摘要（模型不可用或输出格式不对），可以在条目页重新确认一下。',
                  )
                : null,
            )
          : null,
        job.errors && job.errors.length > 0
          ? h(
              'div',
              { className: 'mem-job-list' },
              job.errors.map(function (item, index) {
                return h(
                  'div',
                  { className: 'mem-job-item mem-job-err', key: item.sessionId + '-' + index },
                  h('span', { className: 'mem-badge mem-badge-err' }, '失败'),
                  h('span', { className: 'mem-job-title' }, item.sessionId),
                  h('span', { className: 'mem-job-reason' }, item.error),
                )
              }),
            )
          : null,
      )
    }

    function IngestPanel(props) {
      const sessionId = props.sessionId || ''
      const [data, setData] = useState(null)
      const [loading, setLoading] = useState(true)
      const [error, setError] = useState('')
      const [selected, setSelected] = useState({})
      const [busy, setBusy] = useState('')
      const [tick, setTick] = useState(0)

      useEffect(function () {
        let alive = true
        setLoading(true)
        apiGet('/sessions?session=' + encodeURIComponent(sessionId))
          .then(function (result) {
            if (!alive) return
            setData(result)
            setError('')
          })
          .catch(function (err) {
            if (alive) setError(err.message || String(err))
          })
          .finally(function () {
            if (alive) setLoading(false)
          })
        return function () {
          alive = false
        }
      }, [sessionId, props.reloadKey, tick])

      useEffect(function () {
        if (data && data.job && data.job.running) {
          const current = props.job
          if (!current || !current.running || current.id !== data.job.id) {
            props.onJob(data.job)
          }
        }
      }, [data])

      useEffect(function () {
        if (!data || !Array.isArray(data.candidates)) return
        setSelected(function (prev) {
          const next = {}
          for (const item of data.candidates) {
            if (prev[item.id] && item.selectable && !item.error) next[item.id] = true
          }
          return next
        })
      }, [data])

      const settings = (data && data.settings) || (props.data && props.data.settings) || {}
      const candidates = data && Array.isArray(data.candidates) ? data.candidates : []
      const counts = (data && data.counts) || {}
      const state = (data && data.state) || (props.data && props.data.state) || {}
      const job = (props.data && props.data.job) || (data && data.job) || null
      const jobRunning = !!(job && job.running) || !!props.job && !!props.job.running
      const selectable = candidates.filter(function (item) {
        return item.selectable && !item.error
      })
      const selectedIds = Object.keys(selected).filter(function (id) {
        return selected[id] && selectable.some(function (item) {
          return item.id === id
        })
      })
      const allSelected = selectable.length > 0 && selectable.every(function (item) {
        return !!selected[item.id]
      })
      const warnings = (data && data.warnings) || []
      const lastRun = state.lastRun || null
      const autoMinutes = (data && data.autoCheckMinutes) || 0
      const autoBatch = (data && data.autoBatch) || 0

      function toggle(id) {
        setSelected(function (prev) {
          const next = Object.assign({}, prev)
          if (next[id]) delete next[id]
          else next[id] = true
          return next
        })
      }

      function toggleAll() {
        if (allSelected) {
          setSelected({})
          return
        }
        const next = {}
        for (const item of selectable) next[item.id] = true
        setSelected(next)
      }

      function startIngest() {
        if (selectedIds.length === 0 || busy) return
        setBusy('ingest')
        apiPost('/ingest', { ids: selectedIds })
          .then(function (result) {
            if (result.job) props.onJob(result.job)
            props.notify('开始入库 ' + selectedIds.length + ' 条', 'ok')
            setSelected({})
          })
          .catch(function (err) {
            props.notify('入库失败：' + (err.message || err), 'err')
          })
          .finally(function () {
            setBusy('')
          })
      }

      function startAutoCheck() {
        if (busy || jobRunning) return
        setBusy('auto')
        apiPost('/auto-check', {})
          .then(function (result) {
            if (result.status === 'started') {
              if (result.job) props.onJob(result.job)
              props.notify('开始自动入库 ' + result.batch + ' 条', 'ok')
            } else if (result.status === 'nothing') {
              props.notify('没有满足闲置条件的会话', 'ok')
            } else if (result.status === 'auto-disabled') {
              props.notify('自动入库在设置里是关闭的', 'warn')
            } else if (result.status === 'busy') {
              props.notify('已有入库任务在运行', 'warn')
            } else if (result.status === 'error') {
              props.notify('检查失败：' + (result.error || '未知错误'), 'err')
            }
          })
          .catch(function (err) {
            props.notify('检查失败：' + (err.message || err), 'err')
          })
          .finally(function () {
            setBusy('')
          })
      }

      if (error !== '') {
        return h(
          'div',
          { className: 'mem-card' },
          h(
            'div',
            { className: 'mem-block' },
            h('div', { className: 'mem-warn' }, '读取会话失败：' + error),
            h(
              'div',
              { className: 'mem-actions' },
              h(
                Button,
                {
                  onClick: function () {
                    setError('')
                    setTick(function (value) {
                      return value + 1
                    })
                  },
                },
                '重试',
              ),
            ),
          ),
        )
      }

      return h(
        'div',
        { className: 'mem-panel' },
        h(JobPanel, { job: job }),
        h(
          'div',
          { className: 'mem-card' },
          h('div', { className: 'mem-card-title' }, '自动入库'),
          h(
            'div',
            { className: 'mem-block' },
            h(
              'div',
              { className: 'mem-desc' },
              settings.autoIngest
                ? '开 · 闲置 ≥ ' + settings.idleDays + ' 天 · 每 ' + autoMinutes + ' 分钟检查一次 · 每次最多 ' + autoBatch + ' 条'
                : '关（可在「设置」里打开）',
            ),
            h(
              'div',
              { className: 'mem-desc' },
              '上次自动检查：' + (state.lastAutoCheckAt ? formatWhen(state.lastAutoCheckAt) : '还没有'),
            ),
            lastRun
              ? h(
                  'div',
                  { className: 'mem-desc' },
                  '上次入库：' + formatWhen(lastRun.finishedAt) + ' · ' +
                    (lastRun.mode === 'auto' ? '自动' : '手动') + ' · 新增 ' + lastRun.added + ' · 失败 ' + lastRun.failed,
                )
              : null,
          ),
          h(
            'div',
            { className: 'mem-actions' },
            h(
              Button,
              {
                primary: true,
                disabled: busy === 'auto' || jobRunning || !settings.autoIngest,
                onClick: startAutoCheck,
                title: settings.autoIngest ? '' : '自动入库在设置里是关闭的',
              },
              busy === 'auto' ? '检查中…' : '立即检查自动入库',
            ),
            h('span', { className: 'mem-muted mem-flex' }, '只挑闲置的会话；手动的见下面'),
          ),
        ),
        h(
          'div',
          { className: 'mem-card' },
          h(
            'div',
            { className: 'mem-card-title' },
            '未入库会话',
            h('span', { className: 'mem-muted mem-title-note' }, formatCounts(counts)),
          ),
          warnings.length > 0 ? h('div', { className: 'mem-block mem-warn-text' }, warnings.join('；')) : null,
          loading
            ? h('div', { className: 'mem-empty' }, '正在扫描会话…')
            : candidates.length === 0
              ? h(
                  'div',
                  { className: 'mem-empty' },
                  h('div', null, '没有待入库的会话。'),
                  h('div', { className: 'mem-desc' }, '新的对话结束后会出现在这里；闲置超过 ' + settings.idleDays + ' 天的会自动入库。'),
                  counts.excludedByCwd > 0
                    ? h('div', { className: 'mem-desc' }, '另有 ' + counts.excludedByCwd + ' 个会话因 CWD 白名单被排除。')
                    : null,
                )
              : h(
                  'div',
                  null,
                  h(
                    'div',
                    { className: 'mem-selectbar' },
                    h(
                      'label',
                      { className: 'mem-selectall' },
                      h('input', {
                        type: 'checkbox',
                        className: 'mem-check',
                        checked: allSelected,
                        disabled: selectable.length === 0,
                        onChange: toggleAll,
                      }),
                      h('span', null, '全选（' + selectable.length + ' 个可入库）'),
                    ),
                  ),
                  candidates.map(function (item) {
                    const checked = !!selected[item.id]
                    const meta = []
                    if (item.isCurrent) {
                      meta.push(h('span', { key: 'cur', className: 'mem-badge mem-badge-cur' }, '当前会话'))
                    }
                    if (item.live && !item.isCurrent) {
                      meta.push(h('span', { key: 'live', className: 'mem-badge' }, '进行中'))
                    }
                    if (item.idleReady) {
                      meta.push(h('span', { key: 'idle', className: 'mem-badge mem-badge-ok' }, '满足闲置'))
                    }
                    if (item.error) {
                      meta.push(h('span', { key: 'err', className: 'mem-badge mem-badge-err' }, '读取失败'))
                    }
                    return h(
                      'div',
                      { className: 'mem-cand', key: item.id },
                      h('input', {
                        type: 'checkbox',
                        className: 'mem-check mem-cand-check',
                        checked: checked,
                        disabled: !item.selectable || !!item.error || busy === 'ingest' || jobRunning,
                        onChange: function () {
                          toggle(item.id)
                        },
                      }),
                      h(
                        'div',
                        { className: 'mem-cand-main' },
                        h('div', { className: 'mem-cand-title' }, item.title || item.id),
                        h(
                          'div',
                          { className: 'mem-cand-meta' },
                          h('span', { className: 'mem-mono' }, item.sid),
                          h('span', null, formatDay(item.createdAt)),
                          h('span', { className: 'mem-cand-cwd', title: item.cwd || '' }, item.cwd || '（无 cwd）'),
                          h('span', null, '用户 ' + item.userCount),
                          h('span', null, '闲置 ' + item.idleDays + ' 天'),
                          meta,
                        ),
                        item.error ? h('div', { className: 'mem-desc mem-err' }, item.error) : null,
                      ),
                    )
                  }),
                  h(
                    'div',
                    { className: 'mem-actions' },
                    h(
                      Button,
                      {
                        primary: true,
                        disabled: selectedIds.length === 0 || busy === 'ingest' || jobRunning,
                        onClick: startIngest,
                      },
                      busy === 'ingest' ? '提交中…' : '存入选中的 ' + selectedIds.length + ' 条',
                    ),
                    h('span', { className: 'mem-muted mem-flex' }, '当前 / 进行中的会话不能选'),
                  ),
                ),
        ),
      )
    }

    // ---- 星图页签 ----------------------------------------------------------

    function StarMapPanel(props) {
      const [nonce, setNonce] = useState(function () {
        return Date.now()
      })
      useEffect(function () {
        setNonce(Date.now())
      }, [props.stamp])
      const src = API + '/star-map.html?v=' + nonce
      return h(
        'div',
        { className: 'mem-panel' },
        h(
          'div',
          { className: 'mem-map-bar' },
          h('span', { className: 'mem-muted' }, '由 INDEX.md 实时生成；点节点看详情'),
          h(
            'a',
            { className: 'mem-link', href: src, target: '_blank', rel: 'noopener noreferrer' },
            '在新标签页打开',
          ),
        ),
        h('iframe', {
          key: nonce,
          className: 'mem-map-frame',
          src: src,
          title: '记忆星图',
        }),
      )
    }

    // ---- 条目页签 ----------------------------------------------------------

    function EntriesPanel(props) {
      const [entries, setEntries] = useState(null)
      const [error, setError] = useState('')
      const [query, setQuery] = useState('')
      const [expanded, setExpanded] = useState('')

      useEffect(function () {
        let alive = true
        apiGet('/entries')
          .then(function (result) {
            if (!alive) return
            setEntries(Array.isArray(result.entries) ? result.entries : [])
            setError('')
          })
          .catch(function (err) {
            if (alive) setError(err.message || String(err))
          })
        return function () {
          alive = false
        }
      }, [props.reloadKey])

      const filtered = useMemo(function () {
        const list = entries || []
        const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean)
        if (words.length === 0) return list
        return list.filter(function (entry) {
          const hay = [
            entry.id,
            entry.date,
            entry.title,
            entry.short,
            entry.summary,
            entry.relation,
            entry.anchors,
            (entry.keywords || []).join(' '),
            (entry.nodes || []).join(' '),
          ]
            .join(' ')
            .toLowerCase()
          return words.every(function (word) {
            return hay.indexOf(word) >= 0
          })
        })
      }, [entries, query])

      if (error !== '') {
        return h('div', { className: 'mem-card' }, h('div', { className: 'mem-block' }, h('div', { className: 'mem-warn' }, '读取条目失败：' + error)))
      }
      if (entries === null) {
        return h('div', { className: 'mem-card' }, h('div', { className: 'mem-empty' }, '正在读取条目…'))
      }

      return h(
        'div',
        { className: 'mem-panel' },
        h(
          'div',
          { className: 'mem-searchrow' },
          h('input', {
            type: 'search',
            className: 'mem-input mem-search',
            placeholder: '搜编号 / 日期 / 标题 / 关键词 / 摘要',
            value: query,
            onChange: function (event) {
              setQuery(event.target.value)
            },
          }),
          h('span', { className: 'mem-muted' }, filtered.length + ' / ' + entries.length + ' 条'),
        ),
        h(
          'div',
          { className: 'mem-card' },
          filtered.length === 0
            ? h('div', { className: 'mem-empty' }, '没有匹配的条目。')
            : filtered.map(function (entry) {
                const open = expanded === entry.id
                return h(
                  'div',
                  { key: entry.id, className: 'mem-entry' },
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'mem-entry-head',
                      onClick: function () {
                        setExpanded(open ? '' : entry.id)
                      },
                    },
                    h(
                      'span',
                      {
                        className: 'mem-id',
                        style: { color: entry.themeColor || 'inherit', borderColor: entry.themeColor || 'currentColor' },
                      },
                      entry.id,
                    ),
                    h('span', { className: 'mem-entry-date' }, entry.date),
                    h('span', { className: 'mem-entry-title' }, entry.title),
                    h('span', { className: 'mem-entry-arrow' }, open ? '▾' : '▸'),
                  ),
                  open
                    ? h(
                        'div',
                        { className: 'mem-entry-body' },
                        h(
                          'div',
                          { className: 'mem-kws' },
                          (entry.keywords || []).map(function (kw, index) {
                            return h('span', { key: kw + index, className: 'mem-kw' }, kw)
                          }),
                        ),
                        h('div', { className: 'mem-entry-summary' }, entry.summary || '（无摘要）'),
                        entry.relation ? h('div', { className: 'mem-desc' }, '关联：' + entry.relation) : null,
                        entry.anchors ? h('div', { className: 'mem-desc' }, '锚点：' + entry.anchors) : null,
                        entry.nodes && entry.nodes.length > 0
                          ? h(
                              'div',
                              { className: 'mem-entry-nodes' },
                              h('span', { className: 'mem-muted' }, '节点：'),
                              entry.nodes.map(function (id) {
                                return h(
                                  'button',
                                  {
                                    key: id,
                                    type: 'button',
                                    className: 'mem-chip mem-node',
                                    onClick: function () {
                                      setQuery('')
                                      setExpanded(id)
                                    },
                                  },
                                  id,
                                )
                              }),
                            )
                          : null,
                        h(
                          'div',
                          { className: 'mem-desc mem-mono' },
                          'python3 ' + (props.recallScript || 'recall.py') + ' --event ' + entry.id,
                        ),
                        h(
                          'div',
                          { className: 'mem-desc' },
                          '会话 ' + (entry.sessionId || entry.sid) + '（--session ' + entry.sid + '）',
                        ),
                      )
                    : null,
                )
              }),
        ),
      )
    }

    // ---- 样式 --------------------------------------------------------------

    const CSS = `
.mem-root{
  --mem-fg:var(--dsw-alias-label-primary,#1f1c18);
  --mem-muted:var(--dsw-alias-label-secondary,#6f6558);
  --mem-faint:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-dimmed,#8a7f6e));
  --mem-card:var(--dsw-alias-bg-layer-1,#fffdf8);
  --mem-bar:var(--dsw-alias-bg-layer-2,#f4efe4);
  --mem-field:var(--dsw-alias-bg-layer-3,var(--dsw-alias-bg-layer-2,#fbf7ef));
  --mem-line:var(--dsw-alias-border-l2,#e3daca);
  --mem-line-soft:var(--dsw-alias-border-l1,#ece5d8);
  --mem-hover:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.10));
  --mem-brand:var(--dsw-alias-brand-primary,var(--dsw-alias-button-primary-fill,#1f1c18));
  --mem-brand-fg:var(--dsw-alias-label-primary-foreground,#fffdf8);
  --mem-ok:var(--dsw-alias-state-success-primary,#2f6b46);
  --mem-warn:var(--dsw-alias-state-warn-primary,#8a6a2f);
  --mem-err:var(--dsw-alias-state-error-primary,#a83a2c);
  font-family:var(--dsw-font-family-sans,var(--dsw-font-family,-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif));
  color:var(--mem-fg);
  display:flex; flex-direction:column; gap:12px; padding:2px; box-sizing:border-box; max-width:100%;
}
.mem-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;}
.mem-head-left{flex:1 1 auto;min-width:0;}
.mem-head-right{display:flex;align-items:center;gap:8px;flex:0 0 auto;}
.mem-h1{font-size:15px;font-weight:650;letter-spacing:.2px;line-height:1.4;}
.mem-sub{font-size:12.5px;color:var(--mem-muted);margin-top:4px;line-height:1.6;}
.mem-tabs{display:flex;gap:4px;border-bottom:1px solid var(--mem-line-soft);overflow-x:auto;}
.mem-tab{font:inherit;font-size:12.5px;padding:7px 11px;border:0;border-bottom:2px solid transparent;background:transparent;color:var(--mem-muted);cursor:pointer;white-space:nowrap;}
.mem-tab:hover{color:var(--mem-fg);}
.mem-tab-on{border-bottom-color:var(--mem-brand);color:var(--mem-fg);font-weight:600;}
.mem-panel{display:flex;flex-direction:column;gap:12px;min-width:0;}
.mem-card{background:var(--mem-card);border:1px solid var(--mem-line);border-radius:12px;overflow:hidden;}
.mem-card-title{display:flex;align-items:baseline;justify-content:space-between;gap:8px;font-size:12px;font-weight:650;color:var(--mem-muted);padding:9px 13px;background:var(--mem-bar);border-bottom:1px solid var(--mem-line-soft);}
.mem-title-note{font-weight:400;font-size:11.5px;}
.mem-row{display:flex;align-items:center;gap:12px;padding:10px 13px;border-bottom:1px solid var(--mem-line-soft);}
.mem-row:last-child{border-bottom:0;}
.mem-row-click{cursor:pointer;}
.mem-row-main{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;gap:3px;}
.mem-label{font-size:12.5px;color:var(--mem-fg);line-height:1.45;}
.mem-desc{font-size:11.5px;color:var(--mem-muted);line-height:1.6;}
.mem-strong{color:var(--mem-fg);}
.mem-block{padding:11px 13px;display:flex;flex-direction:column;gap:6px;}
.mem-check{width:16px;height:16px;accent-color:var(--mem-brand);cursor:pointer;flex:0 0 auto;}
.mem-input{font:inherit;font-size:12.5px;padding:6px 9px;border-radius:8px;border:1px solid var(--mem-line);background:var(--mem-field);color:var(--mem-fg);min-width:0;box-sizing:border-box;}
.mem-num{width:86px;text-align:right;flex:0 0 auto;}
.mem-textarea{width:100%;box-sizing:border-box;min-height:86px;resize:vertical;font-family:var(--dsw-font-family-mono,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace);font-size:12px;line-height:1.65;padding:8px 10px;border-radius:8px;border:1px solid var(--mem-line);background:var(--mem-field);color:var(--mem-fg);}
.mem-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;font:inherit;font-size:12.5px;padding:6px 11px;border-radius:8px;border:1px solid var(--mem-line-soft);background:var(--mem-card);color:var(--mem-fg);cursor:pointer;white-space:nowrap;}
.mem-btn:hover:not(:disabled){background:var(--mem-hover);border-color:var(--mem-line);}
.mem-btn:disabled{opacity:.45;cursor:default;}
.mem-btn-primary{background:var(--mem-brand);border-color:var(--mem-brand);color:var(--mem-brand-fg);font-weight:600;}
.mem-btn-primary:hover:not(:disabled){background:var(--mem-brand);border-color:var(--mem-brand);opacity:.92;}
.mem-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:11px 13px;}
.mem-flex{flex:1 1 auto;min-width:0;}
.mem-chips{display:flex;flex-wrap:wrap;gap:5px;}
.mem-chip{font:inherit;font-size:11px;padding:3px 8px;border-radius:999px;border:1px solid var(--mem-line-soft);background:var(--mem-card);color:var(--mem-muted);cursor:pointer;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.mem-chip:hover{background:var(--mem-hover);color:var(--mem-fg);}
.mem-chip-on{border-color:var(--mem-brand);color:var(--mem-fg);}
.mem-kw{font-size:11px;color:var(--mem-muted);background:var(--mem-bar);border:1px solid var(--mem-line-soft);border-radius:999px;padding:2px 8px;}
.mem-kws{display:flex;flex-wrap:wrap;gap:5px;margin-bottom:8px;}
.mem-toast{font-size:12px;border-radius:9px;padding:8px 11px;border:1px solid var(--mem-line);background:var(--mem-bar);color:var(--mem-fg);line-height:1.5;}
.mem-toast-ok{color:var(--mem-ok);border-color:color-mix(in srgb,var(--mem-ok) 35%,transparent);}
.mem-toast-err{color:var(--mem-err);border-color:color-mix(in srgb,var(--mem-err) 35%,transparent);}
.mem-toast-warn{color:var(--mem-warn);border-color:color-mix(in srgb,var(--mem-warn) 35%,transparent);}
.mem-warn{font-size:12px;line-height:1.6;border:1px solid color-mix(in srgb,var(--mem-warn) 35%,transparent);background:color-mix(in srgb,var(--mem-warn) 8%,transparent);color:var(--mem-warn);border-radius:10px;padding:8px 11px;}
.mem-warn-err{color:var(--mem-err);border-color:color-mix(in srgb,var(--mem-err) 35%,transparent);background:color-mix(in srgb,var(--mem-err) 8%,transparent);}
.mem-warn-text{color:var(--mem-warn);}
.mem-err{color:var(--mem-err);}
.mem-empty{padding:20px 14px;text-align:center;color:var(--mem-muted);font-size:12.5px;line-height:1.7;display:flex;flex-direction:column;gap:4px;}
.mem-muted{color:var(--mem-muted);}
.mem-mono{font-family:var(--dsw-font-family-mono,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace);font-size:11.5px;}
.mem-pre{margin:0;padding:11px 13px;background:var(--mem-field);border-top:1px solid var(--mem-line-soft);font-family:var(--dsw-font-family-mono,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace);font-size:11.5px;line-height:1.65;white-space:pre-wrap;word-break:break-word;color:var(--mem-fg);max-height:320px;overflow:auto;}
.mem-current-cwd{word-break:break-all;}
.mem-selectbar{padding:8px 13px;border-bottom:1px solid var(--mem-line-soft);}
.mem-selectall{display:inline-flex;align-items:center;gap:7px;font-size:12px;color:var(--mem-muted);cursor:pointer;}
.mem-cand{display:flex;align-items:flex-start;gap:10px;padding:10px 13px;border-bottom:1px solid var(--mem-line-soft);}
.mem-cand:last-child{border-bottom:0;}
.mem-cand-check{margin-top:3px;}
.mem-cand-main{flex:1 1 auto;min-width:0;}
.mem-cand-title{font-size:12.5px;font-weight:600;line-height:1.45;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.mem-cand-meta{display:flex;flex-wrap:wrap;gap:4px 9px;margin-top:4px;font-size:11px;color:var(--mem-muted);align-items:center;}
.mem-cand-cwd{max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.mem-badge{display:inline-flex;align-items:center;font-size:10.5px;border-radius:6px;padding:1px 6px;border:1px solid var(--mem-line-soft);color:var(--mem-muted);white-space:nowrap;}
.mem-badge-ok{color:var(--mem-ok);border-color:color-mix(in srgb,var(--mem-ok) 35%,transparent);}
.mem-badge-err{color:var(--mem-err);border-color:color-mix(in srgb,var(--mem-err) 35%,transparent);}
.mem-badge-cur{color:var(--mem-brand);border-color:color-mix(in srgb,var(--mem-brand) 35%,transparent);}
.mem-progress{height:6px;border-radius:999px;background:var(--mem-field);overflow:hidden;margin-top:2px;}
.mem-progress-bar{height:100%;background:var(--mem-brand);transition:width .2s ease;}
.mem-job-list{border-top:1px solid var(--mem-line-soft);max-height:260px;overflow:auto;}
.mem-job-item{display:flex;align-items:center;gap:7px;padding:7px 13px;font-size:11.5px;border-bottom:1px solid var(--mem-line-soft);}
.mem-job-item:last-child{border-bottom:0;}
.mem-job-title{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.mem-job-src{color:var(--mem-muted);font-size:10.5px;flex:0 0 auto;}
.mem-job-reason{color:var(--mem-muted);font-size:10.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:50%;}
.mem-job-err{color:var(--mem-err);}
.mem-map-bar{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:11.5px;padding:0 2px;}
.mem-link{color:var(--mem-brand);text-decoration:none;font-size:11.5px;}
.mem-link:hover{text-decoration:underline;}
.mem-map-frame{display:block;width:100%;height:72vh;min-height:520px;border:1px solid var(--mem-line);border-radius:12px;background:#080c14;}
.mem-searchrow{display:flex;align-items:center;gap:8px;}
.mem-search{flex:1 1 auto;}
.mem-entry{border-bottom:1px solid var(--mem-line-soft);}
.mem-entry:last-child{border-bottom:0;}
.mem-entry-head{display:flex;align-items:center;gap:8px;width:100%;text-align:left;border:0;background:transparent;color:var(--mem-fg);font:inherit;padding:9px 13px;cursor:pointer;}
.mem-entry-head:hover{background:var(--mem-hover);}
.mem-id{font-family:var(--dsw-font-family-mono,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace);font-size:11px;font-weight:700;border:1px solid currentColor;border-radius:6px;padding:1px 5px;flex:0 0 auto;}
.mem-entry-date{font-size:11px;color:var(--mem-muted);flex:0 0 auto;font-family:var(--dsw-font-family-mono,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace);}
.mem-entry-title{flex:1 1 auto;min-width:0;font-size:12.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.mem-entry-arrow{color:var(--mem-faint);font-size:11px;flex:0 0 auto;}
.mem-entry-body{padding:0 13px 12px;display:flex;flex-direction:column;gap:6px;}
.mem-entry-summary{font-size:12.5px;line-height:1.7;color:var(--mem-fg);}
.mem-entry-nodes{display:flex;align-items:center;flex-wrap:wrap;gap:5px;font-size:11.5px;}
.mem-node{font-family:var(--dsw-font-family-mono,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace);}
.mem-footer{display:flex;align-items:center;gap:5px;flex-wrap:wrap;font-size:10.5px;color:var(--mem-muted);padding:2px 2px 6px;}
.mem-footer code{overflow-wrap:anywhere;}
.mem-footer-ver{margin-left:auto;opacity:.75;}
@media (max-width:560px){
  .mem-head{gap:8px;}
  .mem-head-right{gap:6px;}
  .mem-input,.mem-textarea{font-size:16px;}
  .mem-row{padding:10px 11px;gap:8px;}
  .mem-block{padding:10px 11px;}
  .mem-cand{padding:10px 11px;}
  .mem-actions{padding:10px 11px;}
  .mem-map-frame{height:68vh;min-height:440px;}
  .mem-title-note{display:none;}
}
@supports not (color:var(--dsw-alias-label-primary)){
  .mem-root{--mem-fg:#241f18;--mem-muted:#6f6558;--mem-faint:#9a9084;--mem-card:#fffdf8;--mem-bar:#f6f2ea;--mem-field:#fbf8f2;--mem-line:#e0d7c8;--mem-line-soft:#ece5d8;--mem-hover:rgba(0,0,0,.05);--mem-brand:#241f18;--mem-brand-fg:#fffdf8;--mem-ok:#2f6b46;--mem-warn:#8a6a2f;--mem-err:#a83a2c;}
}
`

    // ---- 注册 --------------------------------------------------------------

    function apply(ctx) {
      ctx.effect(function () {
        if (document.getElementById(STYLE_ID) === null) {
          const style = document.createElement('style')
          style.id = STYLE_ID
          style.textContent = CSS
          document.head.appendChild(style)
        }
        return function () {
          const el = document.getElementById(STYLE_ID)
          if (el !== null && el.parentNode !== null) el.parentNode.removeChild(el)
        }
      }, 'dsh-memory: styles')

      ctx.slots.inject('settings.section', function () {
        return ctx.slots.register(
          {
            name: 'settings.section',
            id: 'memory',
            order: 48,
            label: function () {
              return '记忆'
            },
          },
          function (props) {
            return h(ErrorBoundary, null, h(MemorySection, props || {}))
          },
        )
      })
    }

    module.exports = {
      name: 'dsh-memory',
      inject: ['slots'],
      apply: apply,
    }
    return module.exports
  },
})
