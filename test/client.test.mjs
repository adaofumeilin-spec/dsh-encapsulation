import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')

function loadClientModule() {
  let registered = null
  const fakeWindow = {
    __ModuleLoader__: {
      load(module) {
        registered = module
      },
    },
  }
  new Function('window', source)(fakeWindow)
  assert.ok(registered, 'bundle 应该注册一个模块')
  return registered
}

const React = {
  createElement: (type, props, ...children) => ({ type, props, children }),
  useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => undefined],
  useEffect: () => undefined,
  useLayoutEffect: () => undefined,
  useCallback: (fn) => fn,
  useMemo: (fn) => fn(),
  useRef: (value) => ({ current: value }),
  Component: class Component {
    constructor(props) {
      this.props = props
      this.state = {}
    }
  },
}

test('client bundle：id 与包名一致，工厂只依赖 react', () => {
  const module = loadClientModule()
  assert.equal(module.id, 'dsh-encapsulation')
  const api = module.factory((name) => {
    assert.equal(name, 'react')
    return React
  })
  assert.deepEqual(Object.keys(api).sort(), ['apply', 'inject', 'name'])
  assert.equal(api.name, 'dsh-encapsulation')
  assert.ok(api.inject.includes('slots'))
})

test('client bundle：注册侧栏入口与主面板，id/key 都是 dsh-encapsulation', () => {
  const module = loadClientModule()
  const api = module.factory(() => React)

  const registrations = []
  const ctx = {
    locale: { register: () => () => undefined, bind: () => (key) => undefined },
    layout: { selectPanel: () => undefined },
    slots: {
      inject: (name, callback) => {
        callback()
      },
      register: (definition, component) => {
        registrations.push({ slot: definition.name, key: definition.id || definition.key, component })
        return () => undefined
      },
    },
  }
  api.apply(ctx)

  const sidebar = registrations.find((row) => row.slot === 'sidebar.panellist')
  const main = registrations.find((row) => row.slot === 'main')
  assert.ok(sidebar, '应该注册 sidebar.panellist')
  assert.ok(main, '应该注册 main')
  assert.equal(sidebar.key, 'dsh-encapsulation')
  assert.equal(main.key, 'dsh-encapsulation')
  assert.equal(typeof sidebar.component, 'function')
  assert.equal(typeof main.component, 'function')
})

test('client bundle：工作台能渲染出根节点而不抛错', () => {
  const module = loadClientModule()
  const api = module.factory(() => React)

  let mainComponent = null
  const ctx = {
    locale: { register: () => () => undefined, bind: () => (key) => key },
    layout: { selectPanel: () => undefined },
    slots: {
      inject: (name, callback) => callback(),
      register: (definition, component) => {
        if (definition.name === 'main') mainComponent = component
        return () => undefined
      },
    },
  }
  api.apply(ctx)
  assert.ok(mainComponent, '应该拿到 main 组件')

  const tree = mainComponent({})
  assert.ok(tree, '组件应该返回渲染树')
  // fake React 把 children 放在节点顶层；最外层是 Boundary，child 是 WorkSurface
  assert.ok(Array.isArray(tree.children) && tree.children.length > 0, '应该渲染出子节点')
  assert.equal(typeof tree.children[0].type, 'function')
})
