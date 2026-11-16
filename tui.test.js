import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { KeymapLayer } from './keymap-layer.js'
import * as sdd from './sdd.js'

test('/team registers and opens the existing profile menu without an /sdd alias', async () => {
  const source = fs.readFileSync(new URL('./tui.js', import.meta.url), 'utf8')
  const executable = source
    .replace(/^import [\s\S]*? from '[^']+'\r?\n/gm, '')
    .replace('export default Plugin.define(', 'globalThis.plugin = Plugin.define(')
  const sandbox = {
    fs: { existsSync: () => true, readdirSync: () => ['ejemplo.json'] },
    os, path, KeymapLayer,
    jsx: (type, props) => ({ type, props }),
    Plugin: { define: (plugin) => plugin },
  }
  vm.runInNewContext(executable, sandbox, { filename: 'tui.js' })

  let layer
  let dialog
  const ctx = {
    keymap: { layer: (factory) => { layer = factory() } },
    ui: {
      slot: ({ render }) => render(),
      dialog: { select: async (input) => { dialog = input; return undefined } },
      toast: { show: () => assert.fail('unexpected error toast') },
    },
  }
  const vnode = sandbox.plugin.setup(ctx)
  vnode.type(vnode.props)
  assert.equal(layer.mode, 'global')
  const team = layer.commands.find((command) => command.id === 'full-chatgipiti.team')
  assert.ok(team)
  assert.equal(team.title, 'FULL CHATGIPITI · Equipo de agentes')
  assert.equal(team.palette, true)
  assert.equal(team.slash.name, 'team')
  for (const command of layer.commands) {
    assert.notEqual(command.id, 'full-chatgipiti.sdd')
    assert.notEqual(command.slash?.name, 'sdd')
    assert.equal(command.slash?.aliases?.includes('sdd') ?? false, false)
  }
  const subagents = layer.commands.find((command) => command.id === 'full-chatgipiti.subagents')
  assert.equal(subagents?.slash.name, 'subagents')

  await team.run()
  assert.equal(dialog.title, 'Equipo de agentes · Sin perfil activo')
  assert.deepEqual(Array.from(dialog.options, (option) => option.value), ['create', 'ejemplo'])
})

async function deletionScenario({ team, confirmation, unlinkError, invalidName }) {
  const root = path.join('mock-home', '.config', 'opencode')
  const dir = path.join(root, 'full-chatgipiti-profiles')
  const name = team === sdd.slimTeam ? 'slim-preset' : 'legacy-preset'
  const target = path.join(dir, `${name}.json`)
  const profile = { ...(team ? { team } : {}), agents: {} }
  for (const id of sdd.roster(profile)) profile.agents[id] = { model: 'provider/model', variant: 'low' }
  const files = new Map([
    [target, JSON.stringify(profile)],
    [path.join(dir, 'other.json'), JSON.stringify(profile)],
    [path.join(root, 'opencode.json'), 'protected config'],
    [path.join(root, 'opencode.jsonc'), 'protected configc'],
    [path.join(root, 'agent', 'build.md'), 'protected legacy agent'],
    [path.join(root, 'agents', 'slim-fixer.md'), 'protected slim agent'],
  ])
  const before = new Map(files)
  const unlinks = []
  const reads = []
  // Tracks files that were really removed, so the "never reload a deleted
  // profile" guarantee survives the active-state probe /team now performs on
  // every menu iteration.
  const removed = []
  const readLog = []
  const listings = []
  const mutations = []
  const fakefs = {
    existsSync: (file) => file === dir || files.has(file),
    readdirSync: (directory) => {
      assert.equal(directory, dir)
      const names = [...files.keys()].filter((file) => path.dirname(file) === dir).map((file) => path.basename(file))
      listings.push(names)
      return names
    },
    readFileSync: (file) => {
      reads.push(file)
      readLog.push({ file, afterRemoval: removed.includes(file) })
      assert.ok(files.has(file), 'must not load a deleted or unrelated file')
      return files.get(file)
    },
    unlinkSync: (file) => {
      unlinks.push(file)
      assert.equal(file, target)
      if (unlinkError) throw new Error('simulated unlink failure')
      assert.equal(files.delete(file), true)
      removed.push(file)
    },
    ...Object.fromEntries(['writeFileSync', 'mkdirSync', 'rmdirSync', 'rmSync', 'renameSync'].map((method) => [method, (...args) => {
      mutations.push([method, ...args])
      assert.fail(`unexpected filesystem mutation: ${method}`)
    }])),
  }
  const source = fs.readFileSync(new URL('./tui.js', import.meta.url), 'utf8')
    .replace(/^import [\s\S]*? from '[^']+'\r?\n/gm, '')
    .replace('export default Plugin.define(', 'globalThis.plugin = Plugin.define(')
  const sandbox = { fs: fakefs, os: { homedir: () => 'mock-home' }, path, Error, KeymapLayer, ...sdd,
    jsx: (type, props) => ({ type, props }), Plugin: { define: (value) => value } }
  vm.runInNewContext(source, sandbox, { filename: 'tui.js' })
  const deleted = confirmation === true && !unlinkError && !invalidName
  const choices = invalidName ? ['../escape', undefined]
    : deleted || unlinkError ? [name, 'delete', undefined] : [name, 'delete', undefined, undefined]
  const screens = []
  const confirms = []
  const toasts = []
  let layer
  const ctx = { keymap: { layer: (factory) => { layer = factory() } }, ui: {
    slot: ({ render }) => render(),
    dialog: {
      select: async (input) => {
        screens.push(input)
        assert.ok(choices.length, 'unexpected additional menu')
        return choices.shift()
      },
      confirm: async (input) => { confirms.push(input); return confirmation },
    },
    toast: { show: (input) => toasts.push(input) },
  } }
  const vnode = sandbox.plugin.setup(ctx); vnode.type(vnode.props)
  await layer.commands.find((command) => command.slash.name === 'team').run()
  assert.equal(choices.length, 0)
  assert.deepEqual(mutations, [])
  const expected = new Map(before)
  if (deleted) expected.delete(target)
  assert.deepEqual(files, expected, 'all other presets/configs/agents remain byte-identical')
  assert.deepEqual(unlinks, confirmation === true && !invalidName ? [target] : [])
  assert.equal(listings.length, 2, 'return to a freshly read top-level listing')
  assert.equal(listings[1].includes(`${name}.json`), !deleted)
  if (invalidName) {
    assert.equal(confirms.length, 0)
    assert.ok(reads.every((file) => path.dirname(file) === dir), 'traversal is rejected before any config or agent read')
    assert.equal(reads.some((file) => file.includes('escape')), false)
    assert.equal(toasts.length, 1)
    assert.equal(toasts[0].variant, 'error')
    assert.match(toasts[0].message, /Nombre de perfil inválido/)
    return
  }
  assert.equal(confirms.length, 1)
  assert.equal(confirms[0].title, 'Eliminar perfil')
  assert.equal(confirms[0].message, `¿Eliminar el perfil ${name}? Únicamente se borra el perfil guardado; no se modifica la configuración ni los agentes o modelos activos.`)
  assert.equal(confirms[0].label.confirm, 'Eliminar')
  assert.equal(confirms[0].label.cancel, 'Cancelar')
  assert.deepEqual(Array.from(screens[1].options, (option) => option.value), [...sdd.roster(profile), 'activate', 'rename', 'delete'])
  assert.equal(screens[1].options.at(-1).title, 'Eliminar perfil')
  const rename = screens[1].options.find((option) => option.value === 'rename')
  assert.equal(rename?.title, 'Renombrar perfil')
  if (deleted || unlinkError) {
    assert.deepEqual(readLog.filter((entry) => entry.afterRemoval), [], 'never reload a deleted profile')
    assert.equal(screens[2].title, 'Equipo de agentes · Sin perfil activo')
    assert.equal(toasts.length, 1)
    assert.equal(toasts[0].variant, unlinkError ? 'error' : 'success')
    assert.equal(toasts[0].message, unlinkError ? 'simulated unlink failure' : `Perfil ${name} eliminado.`)
  } else {
    assert.equal(screens[2].title, `Perfil · ${name}`, 'cancel resumes the same profile menu')
    assert.ok(reads.filter((file) => file === target).length >= 2, 'the profile is opened again only while it still exists')
    assert.deepEqual(toasts, [])
  }
}

for (const team of [undefined, sdd.slimTeam]) {
  const label = team ?? 'legacy'
  test(`/team deletes only the confirmed ${label} preset and refreshes`, () => deletionScenario({ team, confirmation: true }))
  for (const confirmation of [false, undefined, 'true', { value: true }]) {
    test(`/team ${label} cancellation/non-boolean ${JSON.stringify(confirmation)} preserves everything`, () => deletionScenario({ team, confirmation }))
  }
  test(`/team ${label} unlink failure reports only an error and preserves files`, () => deletionScenario({ team, confirmation: true, unlinkError: true }))
}

test('/team rejects traversal before any profile read or unlink', () => deletionScenario({ confirmation: true, invalidName: true }))
