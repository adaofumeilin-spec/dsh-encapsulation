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

test('主 Harness 版本更新按钮：最新版本时置灰不可点，有新版本才可点', () => {
  // 检查更新：进入主 Harness 详情时自动拉 update-info，刷新时带 refresh=1 绕过缓存
  assert.ok(source.includes('/dsh-encapsulation/main-harness/update-info'), '应请求 update-info')
  assert.ok(source.includes("'?refresh=1'"), '刷新应强制重新检查')
  // 更新动作必须带 confirm:true（后端拒绝无确认的更新）
  assert.ok(source.includes('/dsh-encapsulation/main-harness/update'), '应调用 update 接口')
  assert.ok(source.includes('{ confirm: true }'), '更新请求应带 confirm:true')
  // 按钮：当前已是 upToDate 时 disabled；禁用态样式为半透明灰 + not-allowed
  assert.ok(source.includes('disabled: updateDisabled'), '版本更新按钮应使用 updateDisabled')
  assert.ok(source.includes('upToDate ||'), 'disabled 逻辑应包含 upToDate')
  assert.ok(source.includes('updateAvailable'), '应只在有新版时可点')
  assert.ok(source.includes('updateAvailable) setShowUpdate(true)'), '有新版时点击应弹出确认框')
  assert.ok(source.includes('updateVersion'), '按钮文案 key 应为 updateVersion')
  assert.ok(source.includes('.dshpcl-btn:disabled{opacity:.5;cursor:not-allowed}'), '禁用态应是灰色且不可点')
  // 有新版时显示对比提示；检查失败显示错误 + 可重试
  assert.ok(source.includes('updateAvailableHint'), '应提示当前版本与最新版本')
  assert.ok(source.includes('updateCheckFailed'), '检查失败应提示可重试')
  // 进度浮窗识别更新阶段
  assert.ok(source.includes("progress.phase === 'updating'"), '进度浮窗应识别 updating 阶段')
  assert.ok(source.includes("progressUpdating: '正在下载更新'"), '中文应有更新进度文案')
  assert.ok(source.includes("progressUpdating: 'Downloading update'"), '英文应有更新进度文案')
  assert.ok(source.includes("updateConfirmTitle: '更新主 Harness'"), '中文应有更新确认弹窗标题')
  assert.ok(source.includes("updateConfirmTitle: 'Update main Harness'"), '英文应有更新确认弹窗标题')
})
