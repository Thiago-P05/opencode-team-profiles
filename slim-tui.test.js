import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import * as sdd from './sdd.js'
import * as subagents from './subagents.js'
import { KeymapLayer } from './keymap-layer.js'

test('mock TUI lists, edits and activates Slim; legacy activation restores default without touching Slim', async () => {
  const root = path.join(os.homedir(), '.config', 'opencode')
  const dir = path.join(root, 'full-chatgipiti-profiles')
  const cfg = path.join(root, 'opencode.jsonc')
  const config = fs.readFileSync(new URL('./fixtures/opencode.sample.jsonc', import.meta.url), 'utf8')
  const md = fs.readFileSync(new URL('./fixtures/agent.sample.md', import.meta.url), 'utf8')
  const slim = { team: sdd.slimTeam, agents: Object.fromEntries(sdd.slimAgents.map((id) => [id, { model: 'provider/model-old', variant: 'low' }])) }
  const legacy = { agents: Object.fromEntries(sdd.agentNames.map((id) => [id, { model: id === 'explore' ? 'provider/model-explore' : id === 'build' ? 'provider/model-build' : 'provider/model-old', variant: id === 'explore' ? 'xhigh' : id === 'build' ? 'high' : 'low' }])) }
  const files = new Map([[cfg, config], [path.join(dir, 'slim.json'), JSON.stringify(slim)], [path.join(dir, 'legacy.json'), JSON.stringify(legacy)]])
  for (const id of sdd.slimAgents) files.set(path.join(root, 'agents', `${id}.md`), md)
  for (const id of sdd.markdownAgents) files.set(path.join(root, 'agent', `${id}.md`), md)
  const fakefs = {
    existsSync: (file) => file === dir || files.has(file),
    readdirSync: () => ['slim.json', 'legacy.json'],
    readFileSync: (file) => { if (!files.has(file)) throw Error(`missing ${file}`); return files.get(file) },
    writeFileSync: (file, content) => files.set(file, content),
    mkdirSync: () => {}, rmdirSync: () => {},
  }
  const source = fs.readFileSync(new URL('./tui.js', import.meta.url), 'utf8')
    .replace(/^import [\s\S]*? from '[^']+'\r?\n/gm, '')
    .replace('export default Plugin.define(', 'globalThis.plugin = Plugin.define(')
  const sandbox = { fs: fakefs, os, path, KeymapLayer, ...sdd, ...subagents, jsx: (type, props) => ({ type, props }), Plugin: { define: (value) => value } }
  vm.runInNewContext(source, sandbox)
  const choices = ['slim', 'slim-fixer', 'variant', 'xhigh', 'activate', 'legacy', 'activate', undefined]
  const screens = []
  const toasts = []
  let layer
  const ctx = { location: {}, data: { location: { agent: { sync: async () => {}, list: () => [] }, model: { sync: async () => {}, list: () => [{ providerID: 'provider', id: 'model-old', variants: [{ id: 'low' }, { id: 'xhigh' }] }] } } }, keymap: { layer: (factory) => { layer = factory() } }, ui: { slot: ({ render }) => render(), dialog: { select: async (input) => { screens.push(input); return choices.shift() } }, toast: { show: (input) => toasts.push(input) } } }
  const vnode = sandbox.plugin.setup(ctx); vnode.type(vnode.props)
  await layer.commands.find((item) => item.slash.name === 'team').run()
  assert.deepEqual(Array.from(screens[1].options, (item) => item.value), [...sdd.slimAgents, 'activate', 'rename', 'delete'])
  assert.equal(JSON.parse(files.get(path.join(dir, 'slim.json'))).agents['slim-fixer'].variant, 'xhigh')
  assert.match(files.get(path.join(root, 'agents', 'slim-fixer.md')), /model: provider\/model-old#xhigh/)
  assert.equal(files.get(cfg), config)
  assert.equal(toasts.length, 2)
  assert.ok(toasts.every((toast) => toast.variant === 'success' && toast.message.includes('futuras sesiones')))
})
