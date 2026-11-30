import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { slimAgents } from './sdd.js'

const root = path.join(os.homedir(), '.config', 'opencode', 'agents')
// The slim agent files are installed by the operator, not shipped in this repository.
const installed = fs.existsSync(root)
const noSlim = !installed && 'slim agent files not installed'
function agent(id) { return fs.readFileSync(path.join(root, `${id}.md`), 'utf8') }
function rules(source) {
  return [...source.matchAll(/  - action: (.+)\r?\n    resource: (.+)\r?\n    effect: (allow|deny|ask)/g)]
    .map(([, action, resource, effect]) => ({ action: action.replaceAll('"', ''), resource: resource.replaceAll('"', ''), effect }))
}

// This package is optional: the plugin does not declare a YAML dependency.
// Prefer a locally resolvable parser; on this installation an existing plugin
// cache supplies one. Never install or modify another plugin during the test.
const require = createRequire(import.meta.url)
let parseYaml
for (const name of ['yaml', path.join(os.homedir(), '.cache', 'opencode', 'packages', 'opencode-subagent-statusline@1.3.0', 'node_modules', 'yaml')]) {
  try { parseYaml = require(name).parse; break } catch { /* optional */ }
}

test('Slim advisory agents deny unknown tools, write, shell, delegation and sensitive reads', { skip: noSlim }, () => {
  for (const id of ['slim-explorer', 'slim-oracle', 'slim-observer', 'slim-councillor-alpha', 'slim-councillor-beta']) {
    const list = rules(agent(id))
    assert.deepEqual(list[0], { action: '*', resource: '*', effect: 'deny' }, id)
    assert.deepEqual(list.filter((r) => r.effect === 'allow').map((r) => r.action), ['read', 'glob', 'webfetch', 'websearch'])
    assert.ok(list.some((r) => r.action === 'read' && r.resource === '*.env*' && r.effect === 'deny'))
    assert.ok(list.some((r) => r.action === 'read' && r.resource === '*opencode.json*' && r.effect === 'deny'))
  }
  assert.deepEqual(rules(agent('slim-council')), [{ action: '*', resource: '*', effect: 'deny' }])
})

test('Slim routing permits only actual specialists; writers deny nested agents', { skip: noSlim }, () => {
  const orchestrator = agent('slim-orchestrator')
  const list = rules(orchestrator)
  assert.deepEqual(list[0], { action: 'subagent', resource: '*', effect: 'deny' })
  assert.deepEqual(list.slice(1).map((r) => r.resource).sort(), slimAgents.filter((id) => id !== 'slim-orchestrator').sort())
  assert.ok(list.slice(1).every((r) => r.action === 'subagent' && r.effect === 'allow'))
  for (const id of ['slim-designer', 'slim-fixer']) assert.ok(rules(agent(id)).some((r) => r.action === 'subagent' && r.resource === '*' && r.effect === 'deny'))
  assert.match(orchestrator, /respuestas COMPLETAS/)
  assert.match(orchestrator, /dos escritores simultáneos/)
  assert.doesNotMatch(orchestrator, /slim-planner|background_task|gh_grep|ast_grep/)
})

test('YAML rules block grep structurally for fictional private-file search requests', { skip: !parseYaml && 'YAML parser not installed' }, (t) => {
  const parent = process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Temp', 'opencode') : os.tmpdir()
  const dir = fs.mkdtempSync(path.join(parent, 'slim-permissions-fixture-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const marker = 'MARCADOR_FICTICIO'
  for (const filename of ['.env', 'opencode.jsonc', 'public.js']) {
    fs.writeFileSync(path.join(dir, filename), marker)
  }
  // OpenCode checks grep's regex, not its include path. These fixtures model
  // requests, but this test checks the YAML rule structure, not the runtime.
  const requests = ['.env', 'opencode.jsonc', 'public.js'].map((include) => ({ pattern: marker, include }))
  assert.ok(requests.every((request) => fs.readFileSync(path.join(dir, request.include), 'utf8') === request.pattern))
  for (const id of ['slim-explorer', 'slim-oracle', 'slim-observer', 'slim-councillor-alpha', 'slim-councillor-beta']) {
    const header = agent(id).split(/^---\s*$/m)[1]
    const list = parseYaml(header).permissions
    assert.deepEqual(list[0], { action: '*', resource: '*', effect: 'deny' }, id)
    assert.ok(list.slice(1).every((rule) => !['*', 'grep'].includes(rule.action) || rule.effect === 'deny'), id)
    const readAllow = list.findIndex((rule) => rule.action === 'read' && rule.resource === '*' && rule.effect === 'allow')
    const envDeny = list.findIndex((rule) => rule.action === 'read' && rule.resource === '*.env*' && rule.effect === 'deny')
    const configDeny = list.findIndex((rule) => rule.action === 'read' && rule.resource === '*opencode.json*' && rule.effect === 'deny')
    assert.ok(readAllow > 0 && envDeny > readAllow && configDeny > readAllow, id)
    assert.ok(list.slice(Math.min(envDeny, configDeny) + 1).every((rule) => !(rule.action === 'read' && rule.resource === '*' && rule.effect === 'allow')), id)
  }
})
