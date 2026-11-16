import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import * as sdd from './sdd.js'
import { KeymapLayer } from './keymap-layer.js'

const source = fs.readFileSync(new URL('./tui.js', import.meta.url), 'utf8')
  .replace(/^import [\s\S]*? from '[^']+'\r?\n/gm, '')
  .replace('export default Plugin.define(', 'globalThis.plugin = Plugin.define(')
const flush = async () => { for (let i = 0; i < 16; i++) await Promise.resolve() }

// Models the host contract: actions do NOT settle select; replacement/clear do.
// Component-owned keymaps and cleanup are scoped to the mounted dialog. These
// mocks deliberately do not claim to test physical keyboard delivery or render.
function harness({ team, unlinkError, missing } = {}) {
  const root = path.join('isolated-home', '.config', 'opencode')
  const dir = path.join(root, 'full-chatgipiti-profiles')
  const file = (name) => path.join(dir, `${name}.json`)
  const profile = { ...(team ? { team } : {}), agents: {} }
  for (const name of sdd.roster(profile)) profile.agents[name] = { model: 'provider/model', variant: 'low' }
  const files = new Map([
    [file('alpha'), JSON.stringify(profile)], [file('beta'), JSON.stringify(profile)],
    [path.join(root, 'opencode.jsonc'), 'config'], [path.join(root, 'opencode.json'), 'config2'],
    [path.join(root, 'agent', 'orchestrator.md'), 'legacy'],
    [path.join(root, 'agents', 'slim-orchestrator.md'), 'slim'],
  ])
  const before = new Map(files), unlinks = [], toasts = [], screens = [], layers = [], effects = [], fetches = []
  let current, owner, route = { type: 'session', sessionID: 'untouched' }
  const close = () => {
    const old = current
    current = undefined
    if (!old) return
    old.closed = true
    old.onClose?.()
    for (const cleanup of old.cleanups) cleanup()
    old.resolve?.(undefined)
  }
  const mount = (node) => {
    if (typeof node?.type === 'function') return mount(node.type(node.props))
    return node
  }
  const replace = (dialog) => { close(); current = dialog; screens.push(dialog) }
  const fakefs = {
    existsSync: (p) => p === dir || (!missing || p !== file('alpha')) && files.has(p),
    readdirSync: () => [...files.keys()].filter((p) => path.dirname(p) === dir).map((p) => path.basename(p)),
    readFileSync: (p) => { assert.ok(files.has(p)); return files.get(p) },
    unlinkSync: (p) => {
      unlinks.push(p)
      if (unlinkError) throw new Error('simulated unlink failure')
      if (!files.delete(p)) throw new Error('ENOENT')
    },
    ...Object.fromEntries(['writeFileSync', 'mkdirSync', 'rmdirSync', 'rmSync', 'renameSync', 'linkSync'].map((method) =>
      [method, () => assert.fail(`unexpected filesystem mutation ${method}`)])),
  }
  const ctx = {
    location: { directory: 'isolated-project' },
    data: { location: {
      agent: { sync: async () => {}, list: () => [] },
      model: { sync: async () => {}, list: () => [] },
    } },
    keymap: { layer(factory) { const layer = { ...factory(), owner }; layers.push(layer) } },
    theme: { text: { feedback: { error: { base: 'semantic-error' } } } },
    ui: {
      router: { current: () => route },
      slot: ({ render }) => render(),
      toast: { show: (toast) => toasts.push(toast) },
      dialog: {
        select(input) {
          return new Promise((resolve) => replace({ kind: 'select', input, resolve, cleanups: [] }))
        },
        show(render, onClose) {
          const dialog = { kind: 'custom', onClose, cleanups: [] }
          replace(dialog)
          owner = dialog
          try { dialog.rendered = mount(render()) } finally { owner = undefined }
        },
        clear: close,
        confirm: () => assert.fail('shortcut must not use Enter/click confirmation'),
      },
    },
  }
  const sandbox = { fs: fakefs, os: { homedir: () => 'isolated-home' }, path, Error, ...sdd, KeymapLayer,
    purposes: { explore: 'read-only' },
    process: { env: {}, cwd: () => 'isolated-project' }, AbortSignal,
    ensureEngramServer: async () => 17437,
    fetch: async (url) => {
      fetches.push(url)
      return { ok: true, json: async () => [{ id: 42, title: 'Test memory', type: 'discovery' }] }
    },
    onCleanup: (cleanup) => { assert.ok(owner); owner.cleanups.push(cleanup) },
    createEffect: (effect) => { effects.push({ owner, effect }); effect() },
    jsx: (type, props) => ({ type, props }), Plugin: { define: (value) => value } }
  vm.runInNewContext(source, sandbox, { filename: 'tui.js' })
  mount(sandbox.plugin.setup(ctx))
  const run = () => layers[0].commands.find((c) => c.slash?.name === 'team').run()
  const action = (name) => current.input.actions.find((a) => a.bind === 'ctrl+d').onTrigger(name)
  const key = (bind, event = { name: 'd', ctrl: true }) => {
    const layer = [...layers].reverse().find((l) => l.owner === current && !l.owner?.closed)
    return layer?.commands.find((c) => c.bind === bind)?.run(undefined, event)
  }
  const choose = (value) => { const dialog = current; dialog.resolve(value); close() }
  return { run, action, key, choose, close, files, before, unlinks, toasts, screens, layers, file,
    subagents: () => layers[0].commands.find((c) => c.slash?.name === 'subagents').run(),
    memory: () => layers[0].commands.find((c) => c.slash?.name === 'memory').run(),
    get current() { return current },
    get fetches() { return fetches },
    changeRoute() {
      route = { type: 'home' }
      for (const entry of effects) if (!entry.owner.closed) entry.effect()
    },
    foreign() { ctx.ui.dialog.select({ title: 'Providers', options: [] }) },
  }
}

for (const team of [undefined, sdd.slimTeam]) {
  test(`Ctrl+D deletes only named ${team ?? 'legacy'} profile on second keyboard event and refreshes`, async () => {
    const h = harness({ team }), running = h.run()
    const first = h.current
    assert.equal(first.input.actions[0].bind, 'ctrl+d')
    h.action('alpha')
    assert.deepEqual(h.unlinks, [])
    assert.equal(h.current.kind, 'custom')
    const rendered = h.current.rendered.props.children
    assert.match(rendered[1].props.children, /Ctrl\+D de nuevo.*alpha/)
    assert.equal(rendered[1].props.fg, 'semantic-error')
    const retained = h.layers.at(-1).commands.find((c) => c.bind === 'ctrl+d').run
    assert.equal(h.layers.at(-1).mode, 'modal')
    assert.equal(h.layers.at(-1).owner, h.current)
    // Neither programmatic dispatch nor another key nor autorepeat confirms.
    for (const event of [undefined, { name: 'return' }, { name: 'd', ctrl: true, repeat: true }]) retained(undefined, event)
    assert.deepEqual(h.unlinks, [])
    await flush()
    assert.equal(h.current.kind, 'custom', 'parent must not reopen while child awaits')
    h.key('ctrl+d')
    retained(undefined, { name: 'd', ctrl: true })
    first.input.actions[0].onTrigger('beta')
    await flush()
    assert.deepEqual(h.unlinks, [h.file('alpha')])
    const expected = new Map(h.before); expected.delete(h.file('alpha'))
    assert.deepEqual(h.files, expected, 'configs/agents/other profile byte-identical')
    assert.deepEqual(Array.from(h.current.input.options, (o) => o.value), ['create', 'beta'])
    assert.equal(h.toasts.length, 1)
    assert.equal(h.toasts[0].variant, 'success')
    assert.equal(h.layers[0].commands.some((c) => c.bind === 'ctrl+d'), false, 'no app/global shortcut')
    h.close(); await running
  })
}

for (const cancel of ['escape', 'ctrl+c', 'up', 'down', 'ctrl+n', 'ctrl+p', 'return', 'tab', 'shift+tab', 'a', '/', 'backspace', 'close', 'foreign', 'route']) {
  test(`armed deletion is invalid after ${cancel}, including retained callbacks`, async () => {
    const h = harness(), running = h.run()
    h.action('alpha')
    const retained = h.layers.at(-1).commands.find((c) => c.bind === 'ctrl+d').run
    if (cancel === 'close') h.close()
    else if (cancel === 'foreign') h.foreign()
    else if (cancel === 'route') h.changeRoute()
    else h.key(cancel, { name: cancel })
    retained(undefined, { name: 'd', ctrl: true })
    await flush(); await running
    assert.deepEqual(h.unlinks, [])
    assert.deepEqual(h.files, h.before)
    assert.deepEqual(h.toasts, [])
    if (cancel === 'foreign') assert.equal(h.current.input.title, 'Providers', 'old loop cannot replace foreign view')
    h.close()
  })
}

test('new invocation cannot reuse earlier confirmation or selected profile', async () => {
  const h = harness(), old = h.run()
  h.action('alpha')
  const retained = h.layers.at(-1).commands.find((c) => c.bind === 'ctrl+d').run
  const next = h.run()
  retained(undefined, { name: 'd', ctrl: true })
  h.action('beta')
  assert.deepEqual(h.unlinks, [])
  h.key('ctrl+d'); await flush()
  assert.deepEqual(h.unlinks, [h.file('beta')])
  assert.ok(h.files.has(h.file('alpha')))
  h.close(); await Promise.all([old, next])
})

test('/subagents invalidates an armed /team before its async catalog request', async () => {
  const h = harness(), running = h.run()
  h.action('alpha')
  const retained = h.layers.at(-1).commands.find((c) => c.bind === 'ctrl+d').run
  const other = h.subagents()
  retained(undefined, { name: 'd', ctrl: true })
  await flush(); await running
  assert.deepEqual(h.unlinks, [])
  // Empty catalog reports the existing no-options error, never a deletion.
  await other
  h.close()
})

test('/memory lists recent observations through the returned tunnel port without touching profiles', async () => {
  const h = harness(), running = h.memory()
  await flush()
  assert.match(h.current.input.title, /^Memorias:/)
  assert.equal(h.current.input.options[0].value, '42')
  assert.equal(h.current.input.actions, undefined, 'the list has no destructive action')
  assert.equal(h.fetches.length, 1)
  assert.match(h.fetches[0], /^http:\/\/127\.0\.0\.1:17437\/observations\/recent\?project=/,
    'the port comes from ensureEngramServer, never the remote 7437')
  assert.match(h.fetches[0], /[?&]limit=/)
  assert.deepEqual(h.unlinks, [], 'listing memories deletes nothing')
  assert.deepEqual(h.files, h.before, 'profiles, config and agents stay byte-identical')
  h.close(); await running
  assert.equal(h.current, undefined, 'closing the list returns cleanly and opens nothing else')
})

test('selection/search changes before arming use the current action value only', async () => {
  const h = harness(), running = h.run()
  // The host owns filtering/navigation, and passes its current selected value.
  h.action('create'); h.action('subagents'); h.action('CREATE'); h.action(undefined)
  h.action('../escape'); h.action('not-listed')
  assert.equal(h.current.kind, 'select')
  h.action('beta'); h.key('ctrl+d'); await flush()
  assert.deepEqual(h.unlinks, [h.file('beta')])
  h.close(); await running
})

test('select action alone never settles select; rapid first events open only one warning', async () => {
  const h = harness(), running = h.run(), parent = h.current
  parent.input.actions[0].onTrigger('create')
  await flush()
  assert.equal(h.current, parent)
  parent.input.actions[0].onTrigger('alpha')
  parent.input.actions[0].onTrigger('beta')
  assert.equal(h.screens.filter((s) => s.kind === 'custom').length, 1)
  assert.deepEqual(h.unlinks, [])
  h.close(); await running
})

test('missing profile at first key reports error and cannot arm', async () => {
  const h = harness({ missing: true }), running = h.run()
  h.action('alpha')
  assert.equal(h.current.kind, 'select')
  assert.deepEqual(h.unlinks, [])
  assert.equal(h.toasts[0].variant, 'error')
  assert.match(h.toasts[0].message, /No existe el perfil alpha/)
  h.close(); await running
})

for (const error of ['unlink', 'disappeared']) {
  test(`${error} failure reports no success, consumes confirmation and refreshes`, async () => {
    const h = harness({ unlinkError: error === 'unlink' }), running = h.run()
    h.action('alpha')
    const retained = h.layers.at(-1).commands.find((c) => c.bind === 'ctrl+d').run
    if (error === 'disappeared') h.files.delete(h.file('alpha'))
    h.key('ctrl+d'); retained(undefined, { name: 'd', ctrl: true }); await flush()
    assert.deepEqual(h.unlinks, [h.file('alpha')])
    assert.equal(h.toasts.length, 1)
    assert.equal(h.toasts[0].variant, 'error')
    assert.equal(h.current.kind, 'select')
    if (error === 'unlink') assert.deepEqual(h.files, h.before)
    h.close(); await running
  })
}
