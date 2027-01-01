import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'

import {
  DEFAULT_SETTINGS,
  isCwdAllowed,
  loadSettings,
  loadState,
  normalizeConfig,
  normalizeCwd,
  normalizeSettings,
  normalizeWhitelist,
  saveSettings,
  saveState,
  ymd,
} from '../lib/config.js'
import { makeConfig, makeDir } from './helpers.js'

test('normalizeConfig：默认路径落在 <DSH_HOME>/memory 下', () => {
  const cfg = normalizeConfig({}, { DSH_HOME: '/tmp/home-xyz' })
  assert.equal(cfg.indexFile, '/tmp/home-xyz/memory/INDEX.md')
  assert.equal(cfg.recallScript, '/tmp/home-xyz/memory/recall.py')
  assert.equal(cfg.settingsFile, '/tmp/home-xyz/memory/dsh-memory-settings.json')
  assert.equal(cfg.stateFile, '/tmp/home-xyz/memory/dsh-memory-state.json')
  assert.equal(cfg.ingestLogFile, '/tmp/home-xyz/memory/ingest.log')
  assert.equal(cfg.starMapDataFile, '/tmp/home-xyz/memory/star-map-data.json')
  assert.equal(cfg.order, 265)
  assert.equal(cfg.autoCheckMinutes, 30)
  assert.equal(cfg.maxEntries, 60)
  assert.match(cfg.starMapTemplate, /assets\/star-map-template\.html$/)
})

test('normalizeConfig：越界的数字被夹住，字符串路径可覆盖', () => {
  const cfg = normalizeConfig(
    {
      order: 300,
      autoCheckMinutes: 99999,
      maxEntries: 999,
      indexFile: '/x/IDX.md',
      settingsFile: '/x/s.json',
    },
    { DSH_HOME: '/tmp/none' },
  )
  assert.equal(cfg.order, 300)
  assert.equal(cfg.autoCheckMinutes, 1440)
  assert.equal(cfg.maxEntries, 200)
  assert.equal(cfg.indexFile, '/x/IDX.md')
  assert.equal(cfg.settingsFile, '/x/s.json')
})

test('normalizeWhitelist / normalizeCwd：去空、去重、规范化', () => {
  assert.equal(normalizeCwd('  /work/alpha/  '), '/work/alpha')
  assert.equal(normalizeCwd(''), '')
  assert.equal(normalizeCwd(123), '')
  assert.deepEqual(normalizeWhitelist('/work/alpha\n/work/alpha/\n\n  /work/beta '), ['/work/alpha', '/work/beta'])
  assert.deepEqual(normalizeWhitelist(['/a', '/a', '', '/b/']), ['/a', '/b'])
})

test('normalizeSettings：布尔/数字/白名单校验，保留关掉的开关', () => {
  const parsed = normalizeSettings({
    enabled: false,
    includeCatalog: false,
    deepRecall: false,
    maxEntries: '12',
    cwdWhitelist: '/work/a\n/work/a\n/work/b',
    autoIngest: false,
    idleDays: 999,
    summarizeWithModel: false,
    unknownKey: 'ignored',
  })
  assert.equal(parsed.enabled, false)
  assert.equal(parsed.includeCatalog, false)
  assert.equal(parsed.deepRecall, false)
  assert.equal(parsed.maxEntries, 12)
  assert.deepEqual(parsed.cwdWhitelist, ['/work/a', '/work/b'])
  assert.equal(parsed.autoIngest, false)
  assert.equal(parsed.idleDays, 365)
  assert.equal(parsed.summarizeWithModel, false)
  assert.deepEqual(Object.keys(parsed).sort(), Object.keys(DEFAULT_SETTINGS).sort())

  const fallback = normalizeSettings({ maxEntries: -5, idleDays: 0, enabled: 'no' })
  assert.equal(fallback.maxEntries, 1)
  assert.equal(fallback.idleDays, 1)
  assert.equal(fallback.enabled, true)
})

test('设置与运行状态：保存后能读回', () => {
  const dir = makeDir()
  const cfg = makeConfig(dir)
  assert.deepEqual(loadSettings(cfg), DEFAULT_SETTINGS)

  const saved = saveSettings(cfg, {
    enabled: false,
    includeCatalog: false,
    deepRecall: false,
    maxEntries: 12,
    cwdWhitelist: ['/work/a', '/work/a', '/work/b'],
    autoIngest: false,
    idleDays: 99,
    summarizeWithModel: false,
  })
  assert.equal(saved.enabled, false)
  assert.equal(saved.deepRecall, false)
  assert.equal(saved.maxEntries, 12)
  assert.deepEqual(saved.cwdWhitelist, ['/work/a', '/work/b'])
  assert.equal(saved.idleDays, 99)
  assert.deepEqual(loadSettings(cfg), saved)
  assert.equal(loadSettings(cfg).cwdWhitelist[0], path.resolve('/work/a'))

  const state = saveState(cfg, { lastAutoCheckAt: '2027-01-01T00:00:00.000Z', lastRun: { total: 2 } })
  assert.equal(state.lastAutoCheckAt, '2027-01-01T00:00:00.000Z')
  assert.deepEqual(loadState(cfg), state)
})

test('isCwdAllowed：空白名单全放行；非空必须精确包含', () => {
  assert.equal(isCwdAllowed([], '/work/a'), true)
  assert.equal(isCwdAllowed(['/work/a'], '/work/a'), true)
  assert.equal(isCwdAllowed(['/work/a'], '/work/a/'), true)
  assert.equal(isCwdAllowed(['/work/a'], '/work/b'), false)
  assert.equal(isCwdAllowed(['/work/a'], ''), false)
})

test('ymd：按本地时区给出 YYYY-MM-DD', () => {
  assert.equal(ymd(new Date(2027, 0, 1, 12, 30).getTime()), '2027-01-01')
  assert.equal(ymd(new Date(2026, 11, 31, 23, 59).getTime()), '2026-12-31')
  assert.equal(ymd('not a date'), '')
})
