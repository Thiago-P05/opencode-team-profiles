import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { KeymapLayer } from './keymap-layer.js'
import * as sdd from './sdd.js'
import * as subagents from './subagents.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const opencodeRoot = path.join(os.homedir(), '.config', 'opencode')
const designerFile = path.join(opencodeRoot, 'agent', 'designer.md')
const orchestratorFile = path.join(opencodeRoot, 'agent', 'orchestrator.md')
// These files are the operator's installed agents, not part of this repository.
const installedAgents = fs.existsSync(designerFile) && fs.existsSync(orchestratorFile)
const noAgents = !installedAgents && 'installed agent files not found'
const sampleConfig = fs.readFileSync(path.join(here, 'fixtures', 'opencode.sample.jsonc'), 'utf8')
const sampleAgent = fs.readFileSync(path.join(here, 'fixtures', 'agent.sample.md'), 'utf8')
const tuiSource = fs.readFileSync(path.join(here, 'tui.js'), 'utf8')
  .replace(/^import [\s\S]*? from '[^']+'\r?\n/gm, '')
  .replace('export default Plugin.define(', 'globalThis.plugin = Plugin.define(')

const require = createRequire(import.meta.url)
let parseYaml
for (const name of ['yaml', path.join(os.homedir(), '.cache', 'opencode', 'packages', 'opencode-subagent-statusline@1.3.0', 'node_modules', 'yaml')]) {
  try { parseYaml = require(name).parse; break } catch { /* optional */ }
}

function regexRules(source) {
  return [...source.matchAll(/  - action: (.+)\r?\n    resource: (.+)\r?\n    effect: (allow|deny|ask)/g)]
    .map(([, action, resource, effect]) => ({ action: action.replaceAll('"', ''), resource: resource.replaceAll('"', ''), effect }))
}

function headerRules(source) {
  const header = source.split(/^---\s*$/m)[1]
  return parseYaml ? parseYaml(header).permissions : regexRules(source)
}

function legacyProfile(withDesigner = false) {
  const agents = Object.fromEntries(sdd.agentNames.map((id) => [id, { model: `provider/${id}`, variant: 'high' }]))
  if (withDesigner) agents.designer = { model: 'opencode-go/kimi-k3.1-pro', variant: 'high' }
  return { agents }
}

const catalogAgents = [
  ...sdd.agentNames.map((id) => ({ id, model: `provider/${id}#high` })),
]
const catalogModels = [
  { providerID: 'opencode-go', id: 'kimi-k3.1-pro', variants: [{ id: 'low' }, { id: 'high' }, { id: 'max' }] },
  { providerID: 'provider', id: 'alt', variants: ['low', 'high'] },
  { providerID: 'provider', id: 'xhigh-only', variants: ['low', 'xhigh'] },
]

async function runTui({ files, choices, agents = catalogAgents, models = catalogModels, prompt = 'nuevo', run = 'team' }) {
  const root = path.join('mock-home', '.config', 'opencode')
  const dir = path.join(root, 'full-chatgipiti-profiles')
  const screens = []
  const alerts = []
  const toasts = []
  const writes = []
  const fakefs = {
    existsSync: (file) => file === dir || files.has(file),
    readdirSync: (directory) => {
      assert.equal(directory, dir)
      return [...files.keys()].filter((file) => path.dirname(file) === dir).map((file) => path.basename(file))
    },
    readFileSync: (file) => {
      assert.ok(files.has(file), `unexpected read ${file}`)
      return files.get(file)
    },
    writeFileSync: (file, content) => { writes.push(file); files.set(file, content) },
    mkdirSync: () => {}, rmdirSync: () => {},
    unlinkSync: () => assert.fail('designer flow must not delete profiles'),
  }
  const sandbox = { fs: fakefs, os: { homedir: () => 'mock-home' }, path, Error, KeymapLayer, ...sdd, ...subagents,
    jsx: (type, props) => ({ type, props }), Plugin: { define: (value) => value } }
  vm.runInNewContext(tuiSource, sandbox, { filename: 'tui.js' })
  let layer
  const ctx = {
    location: {},
    data: { location: {
      agent: { sync: async () => {}, list: () => agents },
      model: { sync: async () => {}, list: () => models },
    } },
    keymap: { layer: (factory) => { layer = factory() } },
    ui: {
      slot: ({ render }) => render(),
      dialog: {
        select: async (input) => { screens.push(input); assert.ok(choices.length, 'unexpected menu'); return choices.shift() },
        prompt: async () => prompt,
        alert: async (input) => { alerts.push(input) },
      },
      toast: { show: (input) => toasts.push(input) },
    },
  }
  const vnode = sandbox.plugin.setup(ctx)
  vnode.type(vnode.props)
  await layer.commands.find((command) => command.slash.name === run).run()
  assert.equal(choices.length, 0)
  return { screens, alerts, toasts, writes, files, dir, root }
}

test('new legacy profile captures designer but not native modes when available in the catalog', async () => {
  const files = new Map([[path.join('mock-home', '.config', 'opencode', 'opencode.jsonc'), sampleConfig]])
  const result = await runTui({
    files,
    agents: [
      ...catalogAgents,
      { id: 'build', model: 'provider/native-build#low' },
      { id: 'plan', model: 'provider/native-plan#high' },
      { id: 'planner', model: 'provider/retired-planner#medium' },
      { id: 'designer', model: 'opencode-go/kimi-k3.1-pro', variants: ['low', 'high', 'max'] },
    ],
    choices: ['create', undefined, undefined],
  })
  const saved = JSON.parse(files.get(path.join(result.dir, 'nuevo.json')))
  assert.deepEqual(Object.keys(saved.agents), ['orchestrator', 'explore', 'builder', 'judge', 'designer'])
  assert.deepEqual(saved.agents.designer, { model: 'opencode-go/kimi-k3.1-pro', variant: 'high' })
  assert.deepEqual(saved.agents.orchestrator, { model: 'provider/orchestrator', variant: 'high' })
  assert.deepEqual(saved.agents.explore, { model: 'provider/explore', variant: 'high' })
  assert.deepEqual(result.toasts, [])
})

test('new legacy profile captures only the four core roles when designer is not in the catalog', async () => {
  const files = new Map([[path.join('mock-home', '.config', 'opencode', 'opencode.jsonc'), sampleConfig]])
  const result = await runTui({ files, choices: ['create', undefined, undefined] })
  const saved = JSON.parse(files.get(path.join(result.dir, 'nuevo.json')))
  assert.deepEqual(Object.keys(saved.agents), ['orchestrator', 'explore', 'builder', 'judge'])
  assert.equal(Object.hasOwn(saved.agents, 'designer'), false)
  assert.deepEqual(result.toasts, [])
})

test('designer effort menu only offers catalog variants low/high/max', async () => {
  const dir = path.join('mock-home', '.config', 'opencode', 'full-chatgipiti-profiles')
  const files = new Map([[path.join(dir, 'GO.json'), JSON.stringify(legacyProfile(true))]])
  const result = await runTui({ files, choices: ['GO', 'designer', 'variant', 'max', undefined, undefined] })
  const effort = result.screens.find((screen) => screen.title === 'Esfuerzo · designer')
  assert.deepEqual(Array.from(effort.options, (option) => option.value), ['low', 'high', 'max'])
  assert.equal(effort.options.some((option) => option.value === 'xhigh'), false)
  const saved = JSON.parse(files.get(path.join(dir, 'GO.json')))
  assert.equal(saved.agents.designer.variant, 'max')
  assert.equal(saved.agents.orchestrator.variant, 'high')
  assert.equal(result.toasts.length, 0)
})

test('designer model menu filters models by catalog variants', async () => {
  const dir = path.join('mock-home', '.config', 'opencode', 'full-chatgipiti-profiles')
  const files = new Map([[path.join(dir, 'GO.json'), JSON.stringify(legacyProfile(true))]])
  const result = await runTui({ files, choices: ['GO', 'designer', 'model', 'provider/alt', undefined, undefined] })
  const model = result.screens.find((screen) => screen.title === 'Modelo · designer')
  assert.deepEqual(Array.from(model.options, (option) => option.value), ['opencode-go/kimi-k3.1-pro', 'provider/alt'])
  const saved = JSON.parse(files.get(path.join(dir, 'GO.json')))
  assert.equal(saved.agents.designer.model, 'provider/alt')
  assert.equal(saved.agents.designer.variant, 'high')
  assert.equal(result.toasts.length, 0)
})

test('/subagents lists designer with design/implementation/review detail', async () => {
  const files = new Map()
  const result = await runTui({
    files,
    agents: [...catalogAgents, { id: 'designer', model: 'opencode-go/kimi-k3.1-pro#high' }],
    choices: ['designer', undefined],
    run: 'subagents',
  })
  const menu = result.screens[0]
  assert.ok(menu.options.some((option) => option.value === 'designer'))
  assert.match(menu.options.find((option) => option.value === 'designer').description, /Diseñar, implementar y revisar UI\/UX de GO/)
  assert.equal(result.alerts.length, 1)
  assert.equal(result.alerts[0].title, 'designer')
  assert.match(result.alerts[0].message, /Diseñar, implementar y revisar UI\/UX de GO/)
  assert.match(result.alerts[0].message, /Modelo: opencode-go\/kimi-k3.1-pro/)
  assert.match(result.alerts[0].message, /Esfuerzo: high/)
  assert.match(result.alerts[0].message, /solo informa/)
})

test('designer agent YAML allows implementation with gated shell and keeps default deny', { skip: (!parseYaml && 'YAML parser not installed') || noAgents }, () => {
  const source = fs.readFileSync(designerFile, 'utf8')
  const header = parseYaml(source.split(/^---\s*$/m)[1])
  assert.equal(header.mode, 'subagent')
  // The model is operator-configurable, as in the orchestrator: assert its shape only.
  assert.match(String(header.model ?? ''), /^[a-z0-9_-]+\/[a-z0-9._-]+(#[a-z0-9_-]+)?$/i)
  assert.match(header.description, /Diseña, implementa y revisa UI\/UX/)
  assert.doesNotMatch(header.description, /solo lectura/)
  const rules = header.permissions
  assert.deepEqual(rules[0], { action: '*', resource: '*', effect: 'deny' })
  assert.deepEqual(rules.filter((rule) => rule.effect === 'allow').map((rule) => rule.action), ['read', 'glob', 'webfetch', 'websearch', 'skill', 'edit'])
  assert.equal(rules.some((rule) => rule.effect === 'allow' && ['shell', 'subagent', 'grep', 'execute', 'mcp'].includes(rule.action)), false)
  assert.equal(rules.some((rule) => rule.effect === 'allow' && rule.action === '*'), false)
  assert.deepEqual(rules.find((rule) => rule.action === 'shell'), { action: 'shell', resource: '*', effect: 'ask' })
  assert.deepEqual(rules.find((rule) => rule.action === 'external_directory'), { action: 'external_directory', resource: '*', effect: 'ask' })
  assert.deepEqual(rules.at(-1), { action: 'subagent', resource: '*', effect: 'deny' })
  const at = (action, resource, effect) => rules.findIndex((rule) => rule.action === action && rule.resource === resource && rule.effect === effect)
  const readAllow = at('read', '*', 'allow')
  const editAllow = at('edit', '*', 'allow')
  assert.ok(readAllow > 0 && editAllow > readAllow)
  for (const resource of ['*.env*', '*opencode.json*']) {
    assert.ok(at('read', resource, 'deny') > readAllow, `read deny for ${resource} must follow the read allow`)
    assert.ok(at('edit', resource, 'deny') > editAllow, `edit deny for ${resource} must follow the edit allow`)
  }
})

test('designer body covers design, implementation, verification and review-only delivery', { skip: noAgents }, () => {
  const source = fs.readFileSync(designerFile, 'utf8')
  assert.match(source, /diseñás, implementás y revisás la interfaz/)
  assert.match(source, /No hay handoff obligatorio a `builder`/)
  assert.match(source, /Si la tarea es solo revisión/)
  assert.match(source, /No delegás a otros agentes/)
  assert.match(source, /sistema visual, los componentes, tokens y flujos existentes/)
  assert.match(source, /Antes de editar/)
  assert.match(source, /backend, contratos, dependencias ni configuración compartida sin aprobación/)
  assert.match(source, /no pises archivos que otro escritor esté usando/)
  assert.match(source, /estética genérica/)
  assert.match(source, /responsive mobile-first/)
  assert.match(source, /estados loading, empty, error, success, focus y disabled/)
  assert.match(source, /accesibilidad de teclado, semántica y contraste/)
  assert.match(source, /microcopy/)
  assert.match(source, /No impongas documentos ni pasos de planificación/)
  assert.match(source, /Si existe la skill `skill-frontend-design`/)
  assert.doesNotMatch(source, /`frontend-design`/)
  assert.match(source, /no asumas que está disponible/)
  assert.match(source, /no inventes comandos/)
  assert.match(source, /background: true/)
  assert.match(source, /timeout finito y explícito/)
  assert.match(source, /No hagas polling/)
  assert.match(source, /credenciales o secretos/)
  assert.match(source, /nunca afirmes una validación que no ejecutaste/)
  assert.match(source, /pruebas ejecutadas con su resultado real/)
  assert.match(source, /sin simular una implementación/)
  assert.doesNotMatch(source, /modo consultivo y solo lectura/)
})

test('orchestrator routes UI/UX to designer as a writer and keeps the existing models', { skip: (!parseYaml && 'YAML parser not installed') || noAgents }, () => {
  const source = fs.readFileSync(orchestratorFile, 'utf8')
  const header = parseYaml(source.split(/^---\s*$/m)[1])
  // The orchestrator keeps whatever model the operator configured; only the
  // shape is asserted so the check does not depend on a local configuration.
  assert.match(String(header.model ?? ''), /^[a-z0-9_-]+\/[a-z0-9._-]+(#[a-z0-9_-]+)?$/i)
  const rules = header.permissions
  assert.deepEqual(rules[0], { action: 'edit', resource: '*', effect: 'deny' })
  const subagentRules = rules.filter((rule) => rule.action === 'subagent')
  assert.deepEqual(subagentRules[0], { action: 'subagent', resource: '*', effect: 'deny' })
  assert.deepEqual(subagentRules.slice(1).map((rule) => [rule.resource, rule.effect]), [
    ['explore', 'allow'],
    ['builder', 'allow'],
    ['judge', 'allow'],
    ['designer', 'allow'],
  ])
  assert.match(source, /encargá la implementación a `builder` y, cuando la unidad sea de UI\/UX, a `designer`/)
  assert.match(source, /delegá a `designer` el diseño, la implementación y la revisión/)
  assert.match(source, /máximo dos escritores en total entre `builder` y `designer`/)
  assert.match(source, /archivos y responsabilidades son disjuntos/)
  assert.match(source, /si comparten archivos o hay dependencia, trabajá en secuencia/)
  assert.match(source, /cada escritor que ejecute las verificaciones pertinentes/)
  assert.match(source, /correcciones acotadas al escritor que corresponda/)
  assert.match(source, /`judge` valida el resultado/)
  assert.match(source, /`explore` no amplía su rol/)
  assert.doesNotMatch(source, /solo lectura —flujos/)
  assert.doesNotMatch(source, /handoff a `builder`/)
  assert.doesNotMatch(source, /planner/)
})
