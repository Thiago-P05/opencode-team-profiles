import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  agentNames,
  applyUpdates,
  builtinAgents,
  isProfileApplied,
  markdownAgents,
  markdownRoster,
  normalizeProfile,
  optionalAgents,
  planActivation,
  roster,
  setBuiltin,
  setDefaultAgent,
  slimAgents,
  slimTeam,
  updateFrontmatter,
} from './sdd.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const sampleConfig = fs.readFileSync(path.join(here, 'fixtures', 'opencode.sample.jsonc'), 'utf8')
const sampleAgent = fs.readFileSync(path.join(here, 'fixtures', 'agent.sample.md'), 'utf8')

function profile(overrides = {}) {
  const agents = {
    orchestrator: { model: 'provider/model-orch', variant: 'low' },
    explore: { model: 'provider/model-explore', variant: 'xhigh' },
    builder: { model: 'provider/model-build', variant: 'high' },
    judge: { model: 'provider/model-judge', variant: 'high' },
    ...overrides,
  }
  return { agents }
}

function agentSources(overrides = {}) {
  return Object.fromEntries(markdownAgents.map((name) => [name, overrides[name] ?? sampleAgent]))
}

test('setBuiltin is idempotent when combined model#variant already matches', () => {
  const next = setBuiltin(sampleConfig, 'build', 'provider/model-build', 'high')
  assert.equal(next, sampleConfig)
})

test('setBuiltin updates combined hash and preserves JSONC, MCP and extra fields', () => {
  const next = setBuiltin(sampleConfig, 'build', 'provider/model-build', 'low')
  assert.match(next, /"model": "provider\/model-build#low"/)
  assert.match(next, /"keep": "yes"/)
  assert.match(next, /"options": \{ "nested": true \}/)
  assert.match(next, /\/\/ builtin primary/)
  assert.match(next, /"model": "provider\/do-not-touch#max"/)
  assert.match(next, /"model": "leave-me"/)
  assert.match(next, /"mcp":  \{/)
  assert.equal(next.includes('provider/model-build#high'), false)
  const mcpIndex = next.indexOf('"mcp"')
  const extraIndex = next.indexOf('"extra"')
  assert.equal(next.slice(mcpIndex), sampleConfig.slice(sampleConfig.indexOf('"mcp"')))
  assert.equal(next.slice(extraIndex), sampleConfig.slice(sampleConfig.indexOf('"extra"')))
})

test('setBuiltin does not touch a nested build object outside agents', () => {
  const next = setBuiltin(sampleConfig, 'explore', 'provider/model-explore', 'medium')
  assert.match(next, /"model": "provider\/model-explore#medium"/)
  assert.match(next, /"build": \{\s*"model": "provider\/do-not-touch#max"/)
})

test('setBuiltin finds model after nested objects and comments with braces', () => {
  const source = `{
  "agents": {
    "build": {
      // } should not end the block
      "options": { "nested": { "again": 1 } },
      "model": "provider/model-build#high"
    }
  }
}`
  const next = setBuiltin(source, 'build', 'provider/other-build', 'max')
  assert.match(next, /"model": "provider\/other-build#max"/)
  assert.match(next, /"options": \{ "nested": \{ "again": 1 \} \}/)
  assert.match(next, /\/\/ \} should not end the block/)
})

test('setBuiltin keeps split variant field instead of hashing model', () => {
  const source = `{
  "agents": {
    "build": {
      "model": "provider/model-build",
      "variant": "high"
    }
  }
}`
  const same = setBuiltin(source, 'build', 'provider/model-build', 'high')
  assert.equal(same, source)
  const next = setBuiltin(source, 'build', 'provider/model-next', 'low')
  assert.match(next, /"model": "provider\/model-next"/)
  assert.match(next, /"variant": "low"/)
  assert.doesNotMatch(next, /model-next#/)
})

test('setBuiltin preserves CRLF and extra spacing around model', () => {
  const source = '{\r\n  "agents": {\r\n    "build": {\r\n      "model":  "provider/model-build#high"\r\n    }\r\n  }\r\n}\r\n'
  const same = setBuiltin(source, 'build', 'provider/model-build', 'high')
  assert.equal(same, source)
  const next = setBuiltin(source, 'build', 'provider/model-build', 'xhigh')
  assert.equal(next.includes('\r\n'), true)
  assert.match(next, /"model":  "provider\/model-build#xhigh"/)
})

test('updateFrontmatter is idempotent and preserves extra YAML and body', () => {
  const same = updateFrontmatter(sampleAgent, 'provider/model-old', 'low')
  assert.equal(same, sampleAgent)
  const next = updateFrontmatter(sampleAgent, 'provider/model-new', 'xhigh')
  assert.match(next, /^model: provider\/model-new#xhigh$/m)
  assert.match(next, /description: Sample agent/)
  assert.match(next, /mode: subagent/)
  assert.match(next, /effect: deny/)
  assert.match(next, /literal model: provider\/model-old#low/)
})

test('updateFrontmatter accepts CRLF frontmatter', () => {
  const source = '---\r\nmodel: provider/model-old#low\r\n---\r\n\r\nBody\r\n'
  const same = updateFrontmatter(source, 'provider/model-old', 'low')
  assert.equal(same, source)
  const next = updateFrontmatter(source, 'provider/model-new', 'high')
  assert.equal(next, '---\r\nmodel: provider/model-new#high\r\n---\r\n\r\nBody\r\n')
})

test('planActivation succeeds when jsonc models already match and only markdown changes', () => {
  const planned = planActivation(profile({
    builder: { model: 'provider/model-new', variant: 'max' },
  }), { configSource: sampleConfig, agentSources: agentSources() })
  assert.equal(planned.configAfter, sampleConfig)
  assert.match(planned.agentsAfter.builder, /model: provider\/model-new#max/)
  assert.match(planned.agentsAfter.orchestrator, /model: provider\/model-orch#low/)
})

test('planActivation is fully idempotent when everything already matches', () => {
  const sources = agentSources({
    orchestrator: updateFrontmatter(sampleAgent, 'provider/model-orch', 'low'),
    builder: updateFrontmatter(sampleAgent, 'provider/model-build', 'high'),
    judge: updateFrontmatter(sampleAgent, 'provider/model-judge', 'high'),
  })
  const planned = planActivation(profile(), { configSource: sampleConfig, agentSources: sources })
  assert.equal(planned.configAfter, sampleConfig)
  for (const agent of markdownAgents) assert.equal(planned.agentsAfter[agent], sources[agent])
})

test('isProfileApplied is true when the jsonc and every markdown agent already match', () => {
  const applied = agentSources({
    orchestrator: updateFrontmatter(sampleAgent, 'provider/model-orch', 'low'),
    builder: updateFrontmatter(sampleAgent, 'provider/model-build', 'high'),
    judge: updateFrontmatter(sampleAgent, 'provider/model-judge', 'high'),
  })
  assert.equal(isProfileApplied(profile(), { configSource: sampleConfig, agentSources: applied }), true,
    'activating again would rewrite nothing')
  // The same sources that are already applied are reported as such for a Slim profile too.
  const slim = { team: slimTeam, agents: Object.fromEntries(slimAgents.map((id) => [id, { model: 'provider/slim', variant: 'high' }])) }
  const slimSources = Object.fromEntries(slimAgents.map((id) => [id, updateFrontmatter(sampleAgent, 'provider/slim', 'high')]))
  const slimConfig = sampleConfig.replace('"default_agent": "orchestrator"', '"default_agent": "slim-orchestrator"')
  assert.equal(isProfileApplied(slim, { configSource: slimConfig, agentSources: slimSources }), true)
})

test('isProfileApplied is false as soon as the jsonc or one markdown agent differs', () => {
  const applied = agentSources({
    orchestrator: updateFrontmatter(sampleAgent, 'provider/model-orch', 'low'),
    builder: updateFrontmatter(sampleAgent, 'provider/model-build', 'high'),
    judge: updateFrontmatter(sampleAgent, 'provider/model-judge', 'high'),
  })
  for (const configSource of [
    sampleConfig.replace('"default_agent": "orchestrator"', '"default_agent": "build"'),
    sampleConfig.replace('provider/model-explore#xhigh', 'provider/model-explore#low'),
  ]) {
    assert.equal(isProfileApplied(profile(), { configSource, agentSources: applied }), false)
  }
  for (const judge of [
    sampleAgent,
    updateFrontmatter(sampleAgent, 'provider/model-judge', 'low'),
    updateFrontmatter(sampleAgent, 'other/model-judge', 'high'),
  ]) {
    assert.equal(isProfileApplied(profile(), { configSource: sampleConfig, agentSources: { ...applied, judge } }), false,
      'a single different markdown agent means the profile is not applied')
  }
  assert.equal(isProfileApplied(profile(), { configSource: sampleConfig, agentSources: { ...applied } }), true,
    'the untouched control sources still report applied')
})

test('isProfileApplied fails closed for an invalid profile or incomplete sources', () => {
  const applied = agentSources({
    orchestrator: updateFrontmatter(sampleAgent, 'provider/model-orch', 'low'),
    builder: updateFrontmatter(sampleAgent, 'provider/model-build', 'high'),
    judge: updateFrontmatter(sampleAgent, 'provider/model-judge', 'high'),
  })
  assert.equal(isProfileApplied({ agents: {} }, { configSource: sampleConfig, agentSources: applied }), false)
  assert.equal(isProfileApplied({ team: 'other', agents: {} }, { configSource: sampleConfig, agentSources: applied }), false)
  assert.equal(isProfileApplied(null, { configSource: sampleConfig, agentSources: applied }), false)
  assert.equal(isProfileApplied(profile(), {}), false, 'missing config and agent sources are not applied')
  assert.equal(isProfileApplied(profile(), { configSource: sampleConfig }), false, 'missing markdown sources are not applied')
  assert.equal(isProfileApplied(profile(), { configSource: sampleConfig, agentSources: { orchestrator: applied.orchestrator } }), false)
  assert.equal(isProfileApplied(profile(), { configSource: '{"agents":{}}', agentSources: applied }), false)
})

test('native Build, Plan and the global model do not affect the active profile', () => {
  const applied = agentSources({
    orchestrator: updateFrontmatter(sampleAgent, 'provider/model-orch', 'low'),
    builder: updateFrontmatter(sampleAgent, 'provider/model-build', 'high'),
    judge: updateFrontmatter(sampleAgent, 'provider/model-judge', 'high'),
  })
  const configSource = sampleConfig
    .replace('provider/model-build#high', 'provider/native-build#max')
    .replace('provider/model-plan', 'provider/native-plan')
    .replace('provider/global-model', 'provider/other-global-model')
  assert.equal(isProfileApplied(profile(), { configSource, agentSources: applied }), true)
})

test('planActivation updates explore without rewriting native modes or unrelated JSONC', () => {
  const planned = planActivation(profile({
    build: { model: 'provider/model-next', variant: 'medium' },
    plan: { model: 'provider/other-plan', variant: 'max' },
    explore: { model: 'provider/other-explore', variant: 'medium' },
  }), { configSource: sampleConfig, agentSources: agentSources() })
  assert.equal(planned.configAfter, sampleConfig.replace('provider/model-explore#xhigh', 'provider/other-explore#medium'))
})

test('applyUpdates skips unchanged files and rolls back partial writes', () => {
  const files = {
    'builder.md': 'old-md',
    'opencode.jsonc': 'old-config',
  }
  applyUpdates([
    { file: 'builder.md', before: 'old-md', after: 'old-md' },
    { file: 'opencode.jsonc', before: 'old-config', after: 'old-config' },
  ], (file, content) => {
    files[file] = content
    assert.fail(`should not write ${file}`)
  })
  assert.equal(files['builder.md'], 'old-md')

  const writes = []
  const failing = {
    'builder.md': 'old-md',
    'opencode.jsonc': 'old-config',
  }
  assert.throws(() => applyUpdates([
    { file: 'builder.md', before: 'old-md', after: 'new-md' },
    { file: 'opencode.jsonc', before: 'old-config', after: 'new-config' },
  ], (file, content) => {
    writes.push([file, content])
    if (file === 'opencode.jsonc' && content === 'new-config') throw new Error('disk full')
    failing[file] = content
  }), /disk full/)
  assert.equal(failing['builder.md'], 'old-md')
  assert.equal(failing['opencode.jsonc'], 'old-config')
  assert.deepEqual(writes, [
    ['builder.md', 'new-md'],
    ['opencode.jsonc', 'new-config'],
    ['opencode.jsonc', 'old-config'],
    ['builder.md', 'old-md'],
  ])
})

test('applyUpdates rolls back the in-progress file when the writer mutates then throws', () => {
  const files = {
    'builder.md': 'old-md',
    'opencode.jsonc': 'old-config',
  }
  let exploded = false
  assert.throws(() => applyUpdates([
    { file: 'builder.md', before: 'old-md', after: 'new-md' },
    { file: 'opencode.jsonc', before: 'old-config', after: 'new-config' },
  ], (file, content) => {
    if (!exploded && file === 'opencode.jsonc' && content === 'new-config') {
      files[file] = 'new-con'
      exploded = true
      throw new Error('partial write')
    }
    files[file] = content
  }), /partial write/)
  assert.equal(files['builder.md'], 'old-md')
  assert.equal(files['opencode.jsonc'], 'old-config')
})

test('tui.js plans activation before writing and does not fail unchanged jsonc', () => {
  const source = fs.readFileSync(new URL('./tui.js', import.meta.url), 'utf8')
  assert.match(source, /planActivation\(/)
  assert.match(source, /applyUpdates\(/)
  assert.match(source, /return normalizeProfile\(profile\)/)
  assert.match(source, /JSON\.stringify\(normalizeProfile\(profile\), null, 2\)/)
  assert.doesNotMatch(source, /La activación no cambió opencode\.jsonc/)
  assert.doesNotMatch(source, /\[\^}\]\*\?/)
})

test('team agent lists contain only the roles managed by /team', () => {
  assert.deepEqual(agentNames, ['orchestrator', 'explore', 'builder', 'judge'])
  assert.deepEqual(markdownAgents, ['orchestrator', 'builder', 'judge'])
  assert.deepEqual(builtinAgents, ['explore'])
  assert.deepEqual(optionalAgents, ['designer'])
})

test('normalizeProfile ignores legacy native modes and planner even when invalid', () => {
  const raw = profile({
    build: { model: 'invalid', variant: 'invalid' },
    plan: null,
    planner: false,
  })
  assert.deepEqual(normalizeProfile(raw), profile())
})

test('planActivation accepts invalid legacy fields without native agent blocks or Markdown', () => {
  const configSource = '{"default_agent":"orchestrator","agents":{"explore":{"model":"provider/model-explore#xhigh"}}}'
  const planned = planActivation(profile({
    build: false,
    plan: { model: '', variant: 'unknown' },
    planner: null,
  }), { configSource, agentSources: agentSources() })
  assert.deepEqual(Object.keys(planned.agentsAfter), markdownAgents)
  assert.match(planned.agentsAfter.orchestrator, /model: provider\/model-orch#low/)
  assert.match(planned.agentsAfter.builder, /model: provider\/model-build#high/)
  assert.match(planned.agentsAfter.judge, /model: provider\/model-judge#high/)
  assert.equal(planned.configAfter, configSource)
})

test('planActivation still rejects a profile missing a required agent even if planner is present', () => {
  const raw = profile({ planner: { model: 'provider/model-plan', variant: 'medium' } })
  delete raw.agents.builder
  assert.throws(() => planActivation(raw, { configSource: sampleConfig, agentSources: agentSources() }), /builder/)
})

test('planActivation still requires the explore config block', () => {
  const broken = '{"default_agent":"orchestrator","agents":{"build":{"model":"provider/model-build#high"}}}'
  assert.throws(() => planActivation(profile(), { configSource: broken, agentSources: agentSources() }),
    /No se encontró el bloque de explore/)
})

test('Slim activation only changes its markdown and root default, then legacy restores default', () => {
  const slim = { team: slimTeam, agents: Object.fromEntries(slimAgents.map((id) => [id, { model: 'provider/slim', variant: 'high' }])) }
  // Normalize to LF first: on Windows the fixtures may already be checked out with
  // CRLF, and a blind replaceAll would turn every line ending into CRCRLF.
  const sources = Object.fromEntries(slimAgents.map((id) => [id, sampleAgent.replace(/\r\n/g, '\n').replaceAll('\n', '\r\n')]))
  const initial = sampleConfig.replace(/\r\n/g, '\n').replaceAll('\n', '\r\n')
  const next = planActivation(slim, { configSource: initial, agentSources: sources })
  assert.equal(next.configAfter, initial.replace('"default_agent": "orchestrator"', '"default_agent": "slim-orchestrator"'))
  assert.deepEqual(Object.keys(next.agentsAfter), slimAgents)
  assert.ok(Object.values(next.agentsAfter).every((text) => text.includes('model: provider/slim#high\r\n')))
  assert.equal(planActivation(slim, { configSource: next.configAfter, agentSources: next.agentsAfter }).configAfter, next.configAfter)
  const legacy = planActivation(profile(), { configSource: next.configAfter, agentSources: agentSources() })
  assert.equal(legacy.configAfter, initial)
  assert.deepEqual(Object.keys(legacy.agentsAfter), markdownAgents)
})

test('unknown discriminator fails closed and default replacement ignores nested values', () => {
  assert.throws(() => normalizeProfile({ team: 'other', agents: {} }), /Equipo desconocido/)
  const source = '{"before":[{"default_agent":"wrong"}],"default_agent":"orchestrator","after": {"secret":"unchanged"}}'
  assert.equal(setDefaultAgent(source, 'slim-orchestrator'), source.replace('"default_agent":"orchestrator"', '"default_agent":"slim-orchestrator"'))
  assert.throws(() => setDefaultAgent('{"other":1}', 'orchestrator'), /Falta default_agent/)
})

test('Slim multi-file partial write failure rolls every file back', () => {
  const files = { a: 'old-a', b: 'old-b', config: 'old-config' }
  let failed = false
  assert.throws(() => applyUpdates(Object.keys(files).map((file) => ({ file, before: files[file], after: `new-${file}` })), (file, content) => {
    files[file] = content
    if (file === 'config' && !failed) { failed = true; throw Error('partial') }
  }), /partial/)
  assert.deepEqual(files, { a: 'old-a', b: 'old-b', config: 'old-config' })
})

test('normalizeProfile roundtrips a team profile with or without designer', () => {
  const standard = normalizeProfile(JSON.parse(JSON.stringify(profile())))
  assert.deepEqual(Object.keys(standard.agents), agentNames)
  assert.deepEqual(normalizeProfile(JSON.parse(JSON.stringify(standard))), standard)

  const raw = profile({ designer: { model: 'opencode-go/kimi-k3.1-pro', variant: 'high' } })
  const extended = normalizeProfile(JSON.parse(JSON.stringify(raw)))
  assert.deepEqual(Object.keys(extended.agents), [...agentNames, ...optionalAgents])
  assert.deepEqual(extended.agents.designer, { model: 'opencode-go/kimi-k3.1-pro', variant: 'high' })
  assert.deepEqual(normalizeProfile(JSON.parse(JSON.stringify(extended))), extended)
  assert.equal('team' in extended, false)
})

test('designer is optional when absent, present when valid and fails closed when invalid', () => {
  assert.deepEqual(roster(profile()), agentNames)
  assert.deepEqual(markdownRoster(profile()), markdownAgents)
  const withDesigner = profile({ designer: { model: 'opencode-go/kimi-k3.1-pro', variant: 'high' } })
  assert.deepEqual(roster(withDesigner), [...agentNames, ...optionalAgents])
  assert.deepEqual(markdownRoster(withDesigner), [...markdownAgents, ...optionalAgents])
  assert.throws(() => normalizeProfile(profile({ designer: null })), /designer/)
  assert.throws(() => normalizeProfile(profile({ designer: { model: '', variant: 'high' } })), /designer/)
  assert.throws(() => normalizeProfile(profile({ designer: { model: 'opencode-go/kimi-k3.1-pro', variant: 'ultra' } })), /designer/)
})

test('activation updates designer markdown while preserving body, permissions and unrelated JSONC', () => {
  const designerSource = sampleAgent.replace('description: Sample agent', 'description: Designer agent')
  const withDesigner = profile({ designer: { model: 'opencode-go/kimi-k3.1-pro', variant: 'high' } })
  const planned = planActivation(withDesigner, {
    configSource: sampleConfig,
    agentSources: { ...agentSources(), designer: designerSource },
  })
  assert.equal(planned.configAfter, sampleConfig)
  assert.deepEqual(Object.keys(planned.agentsAfter), [...markdownAgents, 'designer'])
  assert.match(planned.agentsAfter.designer, /^model: opencode-go\/kimi-k3\.1-pro#high$/m)
  assert.match(planned.agentsAfter.designer, /description: Designer agent/)
  assert.match(planned.agentsAfter.designer, /mode: subagent/)
  assert.match(planned.agentsAfter.designer, /- action: edit\r?\n    resource: "\*"\r?\n    effect: deny/)
  assert.match(planned.agentsAfter.designer, /Body must keep the literal model: provider\/model-old#low line\./)
  assert.throws(() => planActivation(withDesigner, { configSource: sampleConfig, agentSources: agentSources() }), /No se encontró el agente designer/)
})

test('activation without designer does not require designer.md or designer settings', () => {
  const planned = planActivation(profile(), { configSource: sampleConfig, agentSources: agentSources() })
  assert.equal(Object.hasOwn(planned.agentsAfter, 'designer'), false)
  assert.deepEqual(Object.keys(planned.agentsAfter), markdownAgents)
  assert.equal(planned.configAfter, sampleConfig)
})
