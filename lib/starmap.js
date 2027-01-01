/**
 * 星图：从 INDEX.md 的条目生成一份自包含的可交互 HTML（给设置页的 iframe 用）。
 *
 * 布局是 build_star_map.py 里那套力导向的 JS 移植（900 次迭代）：
 * 每个主题的节点围成一圈、主题名留在圆心，跨主题的关联把星团轻轻拉在一起。
 */
import { readFileSync } from 'node:fs'
import { buildStarMapData } from './store.js'
import { ymd } from './config.js'

export const MAP_W = 420
export const MAP_H = 700

function ringRadius(count) {
  return 38 + 4.6 * count
}

function fmt(value) {
  return String(Math.round(value * 10) / 10)
}

/** 力导向布局：给节点补上 x / y / r。 */
export function layoutStarMap(data) {
  const nodes = data.nodes.map((node) => ({ ...node }))
  const clusters = data.clusters
  const groups = new Map()
  for (const node of nodes) {
    if (!groups.has(node.theme)) groups.set(node.theme, [])
    groups.get(node.theme).push(node)
  }
  for (const [theme, arr] of groups) {
    const center = clusters[theme] ?? clusters.F
    const radius = ringRadius(arr.length)
    arr.forEach((node, index) => {
      const angle = -Math.PI / 2 + (2 * Math.PI * index) / arr.length
      node.x = center.cx + radius * Math.cos(angle)
      node.y = center.cy + radius * Math.sin(angle)
      node.vx = 0
      node.vy = 0
    })
  }

  const indexOf = new Map()
  nodes.forEach((node, index) => indexOf.set(node.id, index))
  const degree = new Map()
  for (const [a, b] of data.links) {
    degree.set(a, (degree.get(a) ?? 0) + 1)
    degree.set(b, (degree.get(b) ?? 0) + 1)
  }

  for (let iteration = 0; iteration < 900; iteration += 1) {
    for (const node of nodes) {
      node.fx = 0
      node.fy = 0
    }
    // 节点间斥力
    for (let i = 0; i < nodes.length; i += 1) {
      const a = nodes[i]
      for (let j = i + 1; j < nodes.length; j += 1) {
        const b = nodes[j]
        const dx = b.x - a.x
        const dy = b.y - a.y
        let d2 = dx * dx + dy * dy
        if (d2 < 1e-6) d2 = 1e-6
        const d = Math.sqrt(d2)
        const force = 1400 / d2
        const ux = dx / d
        const uy = dy / d
        a.fx -= ux * force
        a.fy -= uy * force
        b.fx += ux * force
        b.fy += uy * force
      }
    }
    // 关联弹簧
    for (const [idA, idB] of data.links) {
      const a = nodes[indexOf.get(idA)]
      const b = nodes[indexOf.get(idB)]
      if (!a || !b) continue
      const dx = b.x - a.x
      const dy = b.y - a.y
      const d = Math.sqrt(dx * dx + dy * dy) || 0.01
      const target = a.theme === b.theme ? 70 : 105
      const force = (d - target) * 0.014
      const ux = dx / d
      const uy = dy / d
      a.fx += ux * force
      a.fy += uy * force
      b.fx -= ux * force
      b.fy -= uy * force
    }
    // 各回各的主题环；圆心留空；整体往中心微拉
    for (const node of nodes) {
      const center = clusters[node.theme] ?? clusters.F
      let dx = node.x - center.cx
      let dy = node.y - center.cy
      const d = Math.sqrt(dx * dx + dy * dy) || 0.01
      const ux = dx / d
      const uy = dy / d
      const force = (d - ringRadius(groups.get(node.theme)?.length ?? 1)) * 0.02
      node.fx -= ux * force
      node.fy -= uy * force
      if (d < 44) {
        node.fx += ux * (44 - d) * 0.35
        node.fy += uy * (44 - d) * 0.35
      }
      node.fx += (MAP_W / 2 - node.x) * 0.0006
      node.fy += (MAP_H / 2 - node.y) * 0.0006
    }
    // 积分 + 边界
    for (const node of nodes) {
      node.vx = (node.vx + node.fx) * 0.72
      node.vy = (node.vy + node.fy) * 0.72
      node.x += node.vx
      node.y += node.vy
      node.x = Math.min(MAP_W - 20, Math.max(20, node.x))
      node.y = Math.min(MAP_H - 20, Math.max(20, node.y))
    }
  }

  for (const node of nodes) {
    node.r = Math.round((10.2 + Math.min(degree.get(node.id) ?? 0, 7) * 0.7) * 100) / 100
  }
  return nodes
}

/** 节点两两之间的最小空隙（测试用）。 */
export function minNodeGap(nodes) {
  let worst = Infinity
  let pair = null
  for (let i = 0; i < nodes.length; i += 1) {
    for (let j = i + 1; j < nodes.length; j += 1) {
      const a = nodes[i]
      const b = nodes[j]
      const gap = Math.hypot(a.x - b.x, a.y - b.y) - a.r - b.r
      if (gap < worst) {
        worst = gap
        pair = [a.id, b.id]
      }
    }
  }
  return { gap: worst, pair }
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function sub(template, key, value) {
  return template.split(`__${key}__`).join(String(value))
}

/** 生成自包含的星图页面。 */
export function renderStarMapHtml({ entries, cfg, updated, readTemplate }) {
  const data = buildStarMapData(entries)
  const nodes = layoutStarMap(data)
  const updatedText = updated || ymd(Date.now())
  data.updated = updatedText
  const byId = new Map(nodes.map((node) => [node.id, node]))

  const gradients = Object.entries(data.clusters)
    .map(([theme, cluster]) => {
      const color = cluster.color
      return (
        `<radialGradient id="grad${theme}" cx="50%" cy="50%" r="50%">` +
        `<stop offset="0%" stop-color="${color}" stop-opacity=".20"/>` +
        `<stop offset=".55" stop-color="${color}" stop-opacity=".07"/>` +
        `<stop offset="1" stop-color="${color}" stop-opacity="0"/>` +
        `</radialGradient>`
      )
    })
    .join('\n        ')

  const linksSvg = data.links
    .map(([a, b]) => {
      const na = byId.get(a)
      const nb = byId.get(b)
      if (!na || !nb) return ''
      const color = (data.clusters[na.theme] ?? data.clusters.F).color
      return `<line class="edge" data-a="${a}" data-b="${b}" x1="${fmt(na.x)}" y1="${fmt(na.y)}" x2="${fmt(nb.x)}" y2="${fmt(nb.y)}" style="--c:${color}"/>`
    })
    .filter(Boolean)
    .join('\n        ')

  const clustersSvg = Object.entries(data.clusters)
    .map(([theme, cluster]) => {
      const cx = fmt(cluster.cx)
      const cy = fmt(cluster.cy)
      const lines = String(cluster.label).split('\n')
      const ys = lines.length === 1 ? [cluster.cy + 3.5] : [cluster.cy - 2.0, cluster.cy + 9.5]
      const tspans = lines
        .map((line, index) => `<tspan x="${cx}" y="${fmt(ys[index])}">${escapeHtml(line)}</tspan>`)
        .join('')
      return (
        `<g class="cluster" data-theme="${theme}" style="--c:${cluster.color}">` +
        `<circle class="glow" cx="${cx}" cy="${cy}" r="78" fill="url(#grad${theme})"/>` +
        `<circle class="chit" cx="${cx}" cy="${cy}" r="32"/>` +
        `<text class="clabel" text-anchor="middle">${tspans}</text>` +
        `</g>`
      )
    })
    .join('\n        ')

  const nodesSvg = nodes
    .map((node) => {
      const color = (data.clusters[node.theme] ?? data.clusters.F).color
      return (
        `<g class="node" data-id="${node.id}" transform="translate(${fmt(node.x)} ${fmt(node.y)})" style="--c:${color}">` +
        `<circle class="hit" r="19"/>` +
        `<circle class="dot" r="${fmt(node.r)}"/>` +
        `<text class="nid" text-anchor="middle" y="3.1">${node.id}</text>` +
        `</g>`
      )
    })
    .join('\n        ')

  const payload = {
    updated: data.updated,
    range: data.range,
    clusters: data.clusters,
    nodes: nodes.map((node) => ({
      id: node.id,
      date: node.date,
      title: node.title,
      short: node.short,
      theme: node.theme,
      sid: node.sid,
      keywords: node.keywords,
      summary: node.summary,
      links: node.links,
      x: node.x,
      y: node.y,
      r: node.r,
    })),
    links: data.links,
  }
  const starJson = JSON.stringify(payload).replace(/</g, '\\u003c')

  const template = readTemplate ?? ((file) => readFileSync(file, 'utf8'))
  let html = template(cfg.starMapTemplate)
  html = sub(html, 'COUNT', nodes.length)
  html = sub(html, 'THEME_COUNT', Object.keys(data.clusters).length)
  html = sub(html, 'RANGE', escapeHtml(data.range))
  html = sub(html, 'UPDATED', escapeHtml(updatedText))
  html = sub(html, 'INDEX_FILE', escapeHtml(cfg.indexFile))
  html = sub(html, 'RECALL_SCRIPT', escapeHtml(cfg.recallScript))
  html = sub(html, 'GRADIENTS', gradients)
  html = sub(html, 'LINKS_SVG', linksSvg)
  html = sub(html, 'CLUSTERS_SVG', clustersSvg)
  html = sub(html, 'NODES_SVG', nodesSvg)
  html = sub(html, 'STAR_JSON', starJson)
  return html
}
