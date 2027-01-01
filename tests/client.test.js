import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

const clientFile = fileURLToPath(new URL('../lib/client.js', import.meta.url))

test('client.js：node --check 语法通过', () => {
  const out = execFileSync(process.execPath, ['--check', clientFile], { encoding: 'utf8' })
  assert.equal(out.trim(), '')
})

test('client.js：加载后注册「记忆」设置页', () => {
  const code = readFileSync(clientFile, 'utf8')
  const definitions = []
  const window = {
    __ModuleLoader__: {
      load(definition) {
        definitions.push(definition)
      },
    },
  }
  const fakeReact = {
    createElement() {
      return null
    },
    useState() {
      return [null, () => {}]
    },
    useEffect() {},
    useMemo(fn) {
      return fn()
    },
    useRef(initial) {
      return { current: initial }
    },
    useCallback(fn) {
      return fn
    },
    Component: class Component {
      constructor(props) {
        this.props = props
      }
    },
  }
  const fakeDocument = {
    getElementById() {
      return null
    },
    createElement() {
      return { id: '', textContent: '' }
    },
    head: { appendChild() {} },
  }
  const sandbox = {
    window,
    console,
    document: fakeDocument,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    fetch() {
      throw new Error('不应在这里发请求')
    },
  }
  vm.runInNewContext(code, sandbox, { filename: clientFile })
  assert.equal(definitions.length, 1)
  const definition = definitions[0]
  assert.equal(definition.id, 'dsh-memory')
  const moduleExports = definition.factory((name) => {
    if (name === 'react') return fakeReact
    throw new Error('未知依赖 ' + name)
  })
  assert.equal(moduleExports.name, 'dsh-memory')
  assert.equal(Array.from(moduleExports.inject).join(','), 'slots')
  assert.equal(typeof moduleExports.apply, 'function')

  let injected = null
  let registered = null
  const ctx = {
    effect(fn) {
      const dispose = fn()
      if (typeof dispose === 'function') dispose()
      return () => {}
    },
    slots: {
      inject(name, callback) {
        injected = { name, callback }
      },
      register(definition2, render) {
        registered = { definition: definition2, render }
        return () => {}
      },
    },
  }
  moduleExports.apply(ctx)
  assert.equal(injected.name, 'settings.section')
  const slotResult = injected.callback()
  assert.equal(typeof slotResult, 'function')
  assert.equal(registered.definition.name, 'settings.section')
  assert.equal(registered.definition.id, 'memory')
  assert.equal(registered.definition.order, 48)
  assert.equal(registered.definition.label(), '记忆')
  assert.equal(typeof registered.render, 'function')
})

test('package.json：声明了客户端入口与 bundle', () => {
  const pkg = JSON.parse(readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8'))
  assert.equal(pkg.name, 'dsh-memory')
  assert.equal(pkg.exports['./client'], './lib/client.js')
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml')
  assert.equal(pkg.dsh.client.platform, 'web')
  assert.equal(pkg.files.includes('assets'), true)
})
