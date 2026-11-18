import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import * as sdd from './sdd.js'
import { KeymapLayer } from './keymap-layer.js'

// The installed Promise client lives inside @opencode/plugin's dependency tree.
// Resolve it relative to the plugin package so the check is portable.
let installedClientPath = null
try {
  const pluginEntry = createRequire(import.meta.url).resolve('@opencode/plugin')
  const candidate = path.join(path.dirname(pluginEntry), '..', '..', 'client', 'dist', 'promise', 'index.js')
  if (fs.existsSync(candidate)) installedClientPath = candidate
} catch {}

const source = fs.readFileSync(new URL('./tui.js', import.meta.url), 'utf8')
  .replace(/^import [\s\S]*? from '[^']+'\r?\n/gm, '')
  .replace('export default Plugin.define(', 'globalThis.plugin = Plugin.define(')
const sampleConfig = fs.readFileSync(new URL('./fixtures/opencode.sample.jsonc', import.meta.url), 'utf8')
const sampleAgent = fs.readFileSync(new URL('./fixtures/agent.sample.md', import.meta.url), 'utf8')

async function scenario({ team, initialAgent = 'orchestrator', legacyEntries, selectedAgent = team === sdd.slimTeam ? 'slim-orchestrator' : 'orchestrator', home = false, navigate = false, failure, realClient = false } = {}) {
  const root = path.join('mock-home', '.config', 'opencode')
  const dir = path.join(root, 'full-chatgipiti-profiles')
  const profile = { ...(team ? { team } : {}), agents: {} }
  for (const agent of sdd.roster(profile)) profile.agents[agent] = { model: 'openrouter/provider/model/with/slashes', variant: 'xhigh' }
  Object.assign(profile.agents, legacyEntries)
  const files = new Map([
    [path.join(dir, 'GO.json'), JSON.stringify(profile)],
    [path.join(dir, 'other.json'), 'other preset'],
    [path.join(root, 'opencode.jsonc'), sampleConfig],
  ])
  for (const agent of sdd.markdownAgents) files.set(path.join(root, 'agent', `${agent}.md`), sampleAgent)
  for (const agent of sdd.slimAgents) files.set(path.join(root, 'agents', `${agent}.md`), sampleAgent)
  const before = new Map(files)
  const writes = []
  const calls = []
  const original = { id: 'ses_original', agent: initialAgent, model: { providerID: 'old', id: 'override', variant: 'low' } }
  const sessions = new Map([[original.id, original], ['ses_other', { id: 'ses_other', agent: 'build' }]])
  const untouchedSession = JSON.stringify(sessions.get('ses_other'))
  const messageState = new Map([[original.id, {
    items: ['oldest-loaded-page', 'older-loaded-page', 'recent-response', 'running-subagent'].map((id) => ({ id })),
    cursor: 'next-page-after-loaded-history',
    loadedPages: 3,
    invalidated: false,
  }]])
  const historyBefore = structuredClone(messageState)
  let route = home ? { type: 'home' } : { type: 'session', sessionID: original.id }
  const location = { directory: 'original-location' }
  const expectedModel = { providerID: 'openrouter', id: 'provider/model/with/slashes', variant: 'xhigh' }
  const fakefs = {
    existsSync: (file) => file === dir || files.has(file),
    readdirSync: () => ['GO.json'],
    readFileSync: (file) => { assert.ok(files.has(file)); return files.get(file) },
    writeFileSync: (file, content) => {
      writes.push(file)
      if (failure === 'fs') throw new Error('simulated FS failure')
      files.set(file, content)
    },
    mkdirSync: () => {}, rmdirSync: () => {},
    unlinkSync: () => assert.fail('activation must not delete profiles'),
  }
  const sessionAPI = {
    get: async ({ sessionID }) => {
      calls.push(['get', sessionID])
      if (failure === 'get') throw new Error('simulated get failure')
      if (navigate) route = { type: 'session', sessionID: 'ses_other' }
      return structuredClone(sessions.get(sessionID))
    },
    switchAgent: async ({ sessionID, agent }) => {
      calls.push(['switchAgent', sessionID, agent])
      if (failure === 'switchAgent') throw new Error('simulated switchAgent failure')
      sessions.get(sessionID).agent = agent
    },
    switchModel: async ({ sessionID, model }) => {
      calls.push(['switchModel', sessionID, structuredClone(model)])
      if (failure === 'switchModel') throw new Error('simulated switchModel failure')
      sessions.get(sessionID).model = structuredClone(model)
    },
    ...Object.fromEntries(['interrupt', 'create', 'remove', 'fork', 'prompt'].map((name) => [name, () => assert.fail(`forbidden session.${name}`)])),
  }
  let client = { session: sessionAPI, location: { reload: () => assert.fail('forbidden reload') } }
  let reopenClient
  const requests = []
  if (realClient) {
    // Use the actual client version imported by the installed TUI plugin.
    const { OpenCode } = await import(pathToFileURL(installedClientPath).href)
    const mockFetch = async (input, init) => {
      const request = new Request(input, init)
      const url = new URL(request.url)
      const body = request.method === 'GET' ? undefined : await request.json()
      requests.push([request.method, url.pathname, body])
      assert.ok(url.pathname.startsWith('/api/session/ses_original'), 'only the bound session may be requested')
      if (request.method === 'GET') return Response.json({ data: await sessionAPI.get({ sessionID: original.id }) })
      if (url.pathname.endsWith('/agent')) await sessionAPI.switchAgent({ sessionID: original.id, ...body })
      else if (url.pathname.endsWith('/model')) await sessionAPI.switchModel({ sessionID: original.id, ...body })
      else assert.fail(`unexpected request ${request.method} ${url.pathname}`)
      return new Response(null, { status: 204 })
    }
    const makeClient = () => OpenCode.make({ baseUrl: 'http://mock.invalid', fetch: mockFetch })
    client = makeClient()
    reopenClient = makeClient
  }
  if (failure === 'missingAPI') delete client.session.switchModel
  const refresh = (name) => async (id) => {
    calls.push([name, id])
    if (failure === name) throw new Error(`simulated ${name} failure`)
  }
  const toasts = []
  const choices = ['GO', 'activate', undefined]
  let layer
  const ctx = {
    location, client,
    data: {
      location: { agent: {
        invalidate: (value) => { assert.equal(value, location); calls.push(['agents.invalidate']) },
        sync: async (value) => { assert.equal(value, location); calls.push(['agents.sync']); if (failure === 'catalog') throw new Error('simulated catalog failure') },
      } },
      session: {
        sync: refresh('session.sync'), invalidate: (id) => calls.push(['session.invalidate', id]),
        message: {
          list: (id) => messageState.get(id).items,
          sync: async (id) => {
            calls.push(['message.sync', id])
            // Model the installed client's destructive initial-page refresh.
            const state = messageState.get(id)
            state.items = state.items.slice(-2)
            state.cursor = 'next-page-after-initial-fetch'
            state.loadedPages = 1
            state.invalidated = false
          },
          invalidate: (id) => {
            calls.push(['message.invalidate', id])
            messageState.get(id).invalidated = true
          },
        },
      },
    },
    keymap: { layer: (factory) => { layer = factory() } },
    ui: {
      router: { current: () => route }, slot: ({ render }) => render(),
      dialog: { select: async () => {
        assert.ok(choices.length, 'unexpected menu')
        const choice = choices.shift()
        // Navigation while the profile dialog is pending cannot retarget /team.
        if (navigate && choice === 'GO') route = { type: 'session', sessionID: 'ses_other' }
        return choice
      } },
      toast: { show: (value) => toasts.push(value) },
      model: { set: () => assert.fail('nonexistent UI model setter'), variant: { set: () => assert.fail('cosmetic variant setter') } },
    },
  }
  const sandbox = { fs: fakefs, os: { homedir: () => 'mock-home' }, path, Error, ...sdd, KeymapLayer,
    jsx: (type, props) => ({ type, props }), Plugin: { define: (value) => value } }
  vm.runInNewContext(source, sandbox, { filename: 'tui.js' })
  const vnode = sandbox.plugin.setup(ctx); vnode.type(vnode.props)
  await layer.commands.find((command) => command.slash.name === 'team').run()
  assert.equal(choices.length, 0)
  assert.equal(toasts.length, 1)
  assert.equal(toasts[0].variant, failure ? 'error' : 'success')
  assert.deepEqual(messageState, historyBefore, 'loaded history pages, cursor and validity survive activation, including partial failures')
  assert.deepEqual(ctx.data.session.message.list(original.id), historyBefore.get(original.id).items)
  assert.deepEqual(calls.filter(([name]) => name.startsWith('message.')), [], 'never invalidate or refetch messages on success or failure')
  assert.equal(JSON.stringify(sessions.get('ses_other')), untouchedSession)
  assert.equal(files.get(path.join(dir, 'GO.json')), before.get(path.join(dir, 'GO.json')))
  assert.equal(files.get(path.join(dir, 'other.json')), 'other preset')
  const inactiveDir = path.join(root, team === sdd.slimTeam ? 'agent' : 'agents')
  for (const [file, content] of before) if (file.startsWith(inactiveDir + path.sep)) assert.equal(files.get(file), content)
  const switches = calls.filter(([name]) => name.startsWith('switch'))
  if (home) {
    assert.equal(calls.some(([name]) => name === 'get' || name.startsWith('session.') || name.startsWith('message.')), false)
    assert.deepEqual(switches, [])
    assert.match(toasts[0].message, /futuras sesiones y subagentes/)
  } else if (['fs', 'get', 'missingAPI', 'catalog'].includes(failure)) {
    assert.deepEqual(switches, [])
  } else {
    assert.deepEqual(switches.map(([name, id]) => [name, id]), failure === 'switchAgent'
      ? [['switchAgent', original.id]] : [['switchAgent', original.id], ['switchModel', original.id]])
    assert.equal(switches[0][2], selectedAgent)
    if (!failure || failure.endsWith('.sync')) {
      assert.deepEqual(sessions.get(original.id).model, expectedModel)
      assert.equal(sessions.get(original.id).agent, selectedAgent)
    }
  }
  if (['fs', 'get', 'missingAPI'].includes(failure)) {
    assert.deepEqual(files, before)
    if (failure !== 'fs') assert.deepEqual(writes, [])
    assert.doesNotMatch(toasts[0].message, /Defaults globales .* aplicados/)
  } else {
    assert.ok(writes.length, 'global defaults must still be applied')
    const expectedConfig = team === sdd.slimTeam
      ? sampleConfig.replace('"default_agent": "orchestrator"', '"default_agent": "slim-orchestrator"')
      : sampleConfig.replace('provider/model-explore#xhigh', 'openrouter/provider/model/with/slashes#xhigh')
    assert.equal(files.get(path.join(root, 'opencode.jsonc')), expectedConfig,
      'native modes, global model and unrelated JSONC remain byte-for-byte intact')
    const agentFile = path.join(root, team === sdd.slimTeam ? 'agents' : 'agent', `${team === sdd.slimTeam ? 'slim-orchestrator' : 'orchestrator'}.md`)
    assert.match(files.get(agentFile), /model: openrouter\/provider\/model\/with\/slashes#xhigh/)
    if (failure) assert.match(toasts[0].message, /Defaults globales del perfil GO aplicados/)
  }
  if (failure === 'switchModel') {
    assert.equal(sessions.get(original.id).agent, selectedAgent, 'do not blindly roll back a successful agent switch')
    assert.equal(sessions.get(original.id).model.id, 'override')
    assert.match(toasts[0].message, /parcial/)
  }
  if (!home && !['get', 'missingAPI', 'fs'].includes(failure)) {
    for (const name of ['session.invalidate', 'session.sync']) {
      assert.ok(calls.some(([method, id]) => method === name && id === original.id), name)
    }
  }
  if (!home && !failure) {
    assert.match(toasts[0].message, /guardado en la sesión para turnos posteriores, sin interrumpir/)
    assert.doesNotMatch(toasts[0].message, /reload|conserva su agente|nueva sesión/)
  }
  if (realClient) {
    // A new client instance reads the stored selection, not any TUI-local state.
    const reopened = await reopenClient().session.get({ sessionID: original.id })
    assert.equal(reopened.agent, selectedAgent)
    assert.deepEqual(reopened.model, expectedModel)
    assert.deepEqual(requests.map(([method, url]) => [method, url]), [
      ['GET', '/api/session/ses_original'], ['POST', '/api/session/ses_original/agent'],
      ['POST', '/api/session/ses_original/model'], ['GET', '/api/session/ses_original'],
    ])
  }
}

test('/team GO legacy replaces a persisted old override and variant for subsequent running-session turns', () => scenario())
for (const initialAgent of ['build', 'plan']) {
  test(`/team falls back to orchestrator from native ${initialAgent} without changing native config`, () => scenario({
    initialAgent,
    legacyEntries: { build: { model: 'provider/old-build', variant: 'high' }, plan: null, planner: false },
  }))
}
test('/team preserves a session using the team explore subagent', () => scenario({ initialAgent: 'explore', selectedAgent: 'explore' }))
test('/team legacy to Slim selects slim-orchestrator', () => scenario({ team: sdd.slimTeam }))
test('/team Slim to legacy selects orchestrator', () => scenario({ initialAgent: 'slim-fixer' }))
test('/team Slim preserves a matching specialist', () => scenario({ team: sdd.slimTeam, initialAgent: 'slim-fixer', selectedAgent: 'slim-fixer' }))
test('/team home applies global defaults without accessing a session API', () => scenario({ home: true }))
test('/team stays bound to the original session while dialogs and API calls await', () => scenario({ navigate: true }))
for (const failure of ['get', 'missingAPI', 'fs', 'catalog', 'switchAgent', 'switchModel', 'session.sync']) {
  test(`/team ${failure} failure never reports misleading success`, () => scenario({ team: sdd.slimTeam, failure }))
}
test('/team integrates the installed Promise client with mock fetch and persistent GET selection',
  { skip: !installedClientPath && 'installed @opencode/client not available' },
  () => scenario({ realClient: true }))
