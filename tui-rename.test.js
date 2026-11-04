import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import * as sdd from './sdd.js'
import { KeymapLayer } from './keymap-layer.js'

const source = fs.readFileSync(new URL('./tui.js', import.meta.url), 'utf8')
  .replace(/^import [\s\S]*? from '[^']+'\r?\n/gm, '')
  .replace('export default Plugin.define(', 'globalThis.plugin = Plugin.define(')

// Every profile stores an extra property that normalizeProfile would drop:
// keeping those bytes proves the file was relinked, never rewritten.
function profileText(team) {
  const profile = { ...(team ? { team } : {}), agents: {} }
  for (const id of sdd.roster(profile)) profile.agents[id] = { model: 'provider/model', variant: 'low' }
  profile.extras = 'bytes crudos'
  return JSON.stringify(profile)
}

async function renameScenario({
  team,
  original = team ? 'slim-preset' : 'legacy-preset',
  promptResult,
  selectChoices = [original, 'rename', undefined],
  caseInsensitive = true,
  linkError,
  unlinkFailure, // { code, sourceGone?, targetGone? }: simulated unlinkSync(source) failure plus concurrent external changes
  probeFails, // makes every file existence check after the failure throw, so the state probe cannot verify
}) {
  const root = path.join('mock-home', '.config', 'opencode')
  const dir = path.join(root, 'full-chatgipiti-profiles')
  const sourceFile = path.join(dir, `${original}.json`)
  const originalBytes = profileText(team)
  const nextName = typeof promptResult === 'string' && /^[a-z0-9][a-z0-9_-]*$/.test(promptResult.trim())
    ? promptResult.trim()
    : ''
  const targetPath = nextName ? path.join(dir, `${nextName}.json`) : undefined
  const files = new Map([
    [path.join(root, 'opencode.json'), 'protected config'],
    [path.join(root, 'opencode.jsonc'), 'protected configc'],
    [sourceFile, originalBytes],
    [path.join(dir, 'other.json'), profileText()],
    [path.join(root, 'agent', 'orchestrator.md'), 'protected legacy agent'],
    [path.join(root, 'agents', 'slim-orchestrator.md'), 'protected slim agent'],
  ])
  const listings = []
  const links = []
  const unlinks = []
  const mutations = []
  const toasts = []
  const prompts = []
  const screens = []
  const catalogCalls = []
  const choices = [...selectChoices]
  const sameName = (a, b) => (caseInsensitive ? a.toLowerCase() === b.toLowerCase() : a === b)
  const exists = (file) => file === dir || [...files.keys()].some((key) => sameName(key, file))
  const linkFailure = linkError instanceof Error
    ? linkError
    : linkError?.code ? Object.assign(new Error(linkError.code), { code: linkError.code }) : undefined
  const probeBroken = { failed: false }
  const fakefs = {
    existsSync: (file) => {
      if (probeBroken.failed && file !== dir) throw Object.assign(new Error('simulated probe failure'), { code: 'EPROBE' })
      return exists(file)
    },
    readdirSync: (directory) => {
      assert.equal(directory, dir)
      const names = [...files.keys()].filter((file) => path.dirname(file) === dir).map((file) => path.basename(file))
      listings.push(names)
      return names
    },
    readFileSync: (file) => {
      assert.ok(files.has(file), `must not read an absent file: ${file}`)
      return files.get(file)
    },
    linkSync: (from, to) => {
      links.push([from, to])
      assert.equal(files.has(to), false, 'linkSync must never receive an already-existing destination')
      if (linkFailure) throw linkFailure
      files.set(to, files.get(from))
    },
    unlinkSync: (file) => {
      unlinks.push(file)
      // The old destructive rollback is gone: no code path may ever unlink the
      // freshly created link. Only the original name is ever unlinked.
      assert.equal(file, sourceFile, 'transferProfile must never unlink anything but the old profile name')
      assert.ok(files.has(file), `unlinked name must exist: ${file}`)
      if (unlinkFailure) {
        if (unlinkFailure.sourceGone) files.delete(file)
        if (unlinkFailure.targetGone) {
          assert.ok(targetPath && unlinkFailure.targetGone && files.has(targetPath))
          files.delete(targetPath)
        }
        if (probeFails) probeBroken.failed = true
        throw Object.assign(new Error(`simulated ${unlinkFailure.code} failure`), { code: unlinkFailure.code })
      }
      files.delete(file)
    },
  }
  for (const method of ['writeFileSync', 'mkdirSync', 'rmdirSync', 'rmSync', 'renameSync', 'copyFileSync']) {
    fakefs[method] = (...args) => { mutations.push([method, ...args]); assert.fail(`unexpected filesystem mutation: ${method}`) }
  }
  const sandbox = { fs: fakefs, os: { homedir: () => 'mock-home' }, path, Error, KeymapLayer, ...sdd,
    jsx: (type, props) => ({ type, props }), Plugin: { define: (value) => value } }
  vm.runInNewContext(source, sandbox, { filename: 'tui.js' })
  let layer
  const ctx = {
    keymap: { layer: (factory) => { layer = factory() } },
    // No client and no data.session at all: if rename code touched them, it would throw.
    data: { location: {
      agent: { sync: async () => { catalogCalls.push('agent.sync') }, list: () => [] },
      model: { sync: async () => { catalogCalls.push('model.sync') }, list: () => [] },
    } },
    ui: {
      slot: ({ render }) => render(),
      dialog: {
        select: async (input) => {
          screens.push(input)
          assert.ok(choices.length, 'unexpected additional menu')
          return choices.shift()
        },
        prompt: async (input) => { prompts.push(input); return promptResult },
      },
      toast: { show: (input) => toasts.push(input) },
    },
  }
  const vnode = sandbox.plugin.setup(ctx)
  vnode.type(vnode.props)
  await layer.commands.find((command) => command.slash.name === 'team').run()
  assert.equal(choices.length, 0)
  assert.deepEqual(mutations, [], 'rename must never write, copy, mkdir, rmdir, rm or rename')
  assert.deepEqual(catalogCalls, [], 'renaming must not consult the agent/model catalog')
  return { files, links, unlinks, toasts, prompts, screens, listings, root, dir, sourceFile, originalBytes }
}

for (const team of [undefined, sdd.slimTeam]) {
  const label = team ?? 'legacy'
  const original = team ? 'slim-preset' : 'legacy-preset'
  const renamed = `renamed-${label}`
  const rosterKeys = sdd.roster(team === sdd.slimTeam ? { team: sdd.slimTeam } : {})

  test(`/team ${label} rename keeps the exact bytes, lists the new name and leaves it editable`, async () => {
    const result = await renameScenario({
      team,
      promptResult: renamed,
      selectChoices: [original, 'rename', renamed, undefined, undefined],
    })
    const targetFile = path.join(result.dir, `${renamed}.json`)
    assert.deepEqual(result.links, [[result.sourceFile, targetFile]], 'the transfer is a single hard link')
    assert.deepEqual(result.unlinks, [result.sourceFile], 'and a single unlink of the original name')
    assert.equal(result.files.has(result.sourceFile), false, 'the old name disappeared')
    assert.equal(result.files.get(targetFile), result.originalBytes, 'destination bytes are identical, including extra fields')
    assert.equal(JSON.parse(result.files.get(targetFile)).extras, 'bytes crudos', 'normalizeProfile must not have rewritten the profile')
    assert.ok(result.screens[1].title.includes(original))
    assert.ok(result.screens[1].options.some((option) => option.title === 'Renombrar perfil' && option.value === 'rename'))
    assert.equal(result.prompts[0]?.title, `Nuevo nombre del perfil ${original}`)
    assert.equal(result.screens[3].title, `Perfil · ${renamed}`, 'the renamed profile menu opens with the roster')
    assert.deepEqual(Array.from(result.screens[3].options, (option) => option.value), [...rosterKeys, 'activate', 'rename', 'delete'])
    assert.equal(result.screens[4].title, 'FULL CHATGIPITI · Equipo de agentes')
    const listing = result.listings.at(-1) ?? []
    assert.equal(listing.includes(`${renamed}.json`), true, 'the listing shows the new name')
    assert.equal(listing.includes(`${original}.json`), false, 'the listing no longer shows the old name')
    assert.equal(result.toasts.length, 1)
    assert.equal(result.toasts[0].variant, 'success')
    assert.match(result.toasts[0].message, new RegExp(`${original}.*${renamed}`))
    assert.match(result.toasts[0].message, /no cambiaron/)
  })

  test(`/team ${label} rename preserves every other file byte by byte`, async () => {
    const result = await renameScenario({
      team,
      promptResult: renamed,
      selectChoices: [original, 'rename', undefined],
    })
    assert.equal(result.files.get(path.join(result.root, 'opencode.jsonc')), 'protected configc')
    assert.equal(result.files.get(path.join(result.root, 'opencode.json')), 'protected config')
    assert.equal(result.files.get(path.join(result.root, 'agent', 'orchestrator.md')), 'protected legacy agent')
    assert.equal(result.files.get(path.join(result.root, 'agents', 'slim-orchestrator.md')), 'protected slim agent')
    assert.equal(result.files.get(path.join(result.dir, 'other.json')), profileText(), 'another preset is untouched')
    assert.deepEqual(result.unlinks, [result.sourceFile])
    assert.equal(result.files.has(path.join(result.dir, `${renamed}.json`)), true)
    assert.ok((result.listings.at(-1) ?? []).includes(`${renamed}.json`))
  })

  for (const [labelCase, prompt] of [['Esc/cancel', undefined], ['empty string', ''], ['whitespace', '   ']]) {
    test(`/team ${labelCase} rename prompt does not touch any data for ${label}`, async () => {
      const result = await renameScenario({
        team,
        promptResult: prompt,
        selectChoices: [original, 'rename', undefined, undefined],
      })
      assert.equal(result.files.has(result.sourceFile), true)
      assert.deepEqual(result.links, [])
      assert.deepEqual(result.unlinks, [])
      assert.equal((result.listings.at(-1) ?? []).includes(`${original}.json`), true)
      assert.deepEqual(result.toasts, [])
      assert.ok(result.screens.some((screen) => screen.title === `Perfil · ${original}`), 'stays on the same profile menu')
    })
  }

  test(`/team ${label} rename rejects traversal and invalid names with a plain error`, async () => {
    const result = await renameScenario({
      team,
      promptResult: '../escape',
      selectChoices: [original, 'rename', undefined],
    })
    assert.deepEqual(result.links, [])
    assert.deepEqual(result.unlinks, [])
    assert.equal(result.files.has(result.sourceFile), true)
    assert.equal(result.toasts.length, 1)
    assert.equal(result.toasts[0].variant, 'error')
    assert.match(result.toasts[0].message, /Nombre de perfil inválido/)
  })

  for (const [reservedCase, reserved] of [['lowercase', 'create'], ['uppercase', 'CREATE'], ['lowercase', 'engram'], ['uppercase', 'ENGRAM']]) {
    test(`/team ${label} rename refuses the reserved menu ${reservedCase} name ${reserved}`, async () => {
      const result = await renameScenario({
        team,
        promptResult: reserved,
        selectChoices: [original, 'rename', undefined],
      })
      assert.deepEqual(result.links, [])
      assert.deepEqual(result.unlinks, [])
      assert.equal(result.files.has(result.sourceFile), true)
      assert.equal(result.toasts.length, 1)
      assert.equal(result.toasts[0].variant, 'error')
      assert.match(result.toasts[0].message, /colisiona con una opción del menú/)
    })
  }

  test(`/team ${label} rename will not replace an existing profile through another casing on Windows`, async () => {
    const result = await renameScenario({
      team,
      promptResult: 'OTHER',
      selectChoices: [original, 'rename', undefined],
    })
    assert.deepEqual(result.links, [], 'the collision is caught before touching the filesystem')
    assert.deepEqual(result.unlinks, [])
    assert.equal(result.files.get(path.join(result.dir, 'other.json')), profileText(), 'the existing profile is intact')
    assert.equal(result.files.has(result.sourceFile), true)
    assert.equal(result.toasts.length, 1)
    assert.equal(result.toasts[0].variant, 'error')
    assert.match(result.toasts[0].message, /Ya existe un perfil llamado OTHER/)
  })

  test(`/team ${label} rename to the exact same name is a clear no-op`, async () => {
    const result = await renameScenario({
      team,
      promptResult: original,
      selectChoices: [original, 'rename', undefined, undefined],
    })
    assert.deepEqual(result.links, [])
    assert.deepEqual(result.unlinks, [])
    assert.equal(result.files.has(result.sourceFile), true)
    assert.equal(result.toasts.length, 1)
    assert.match(result.toasts[0].message, new RegExp(`ya se llama ${original}`))
    assert.match(result.toasts[0].message, /no se cambió nada/)
  })

  test(`/team ${label} rename to its own capitals explains the Windows collision`, async () => {
    const result = await renameScenario({
      team,
      promptResult: original.toUpperCase(),
      selectChoices: [original, 'rename', undefined],
    })
    assert.deepEqual(result.links, [])
    assert.deepEqual(result.unlinks, [])
    assert.equal(result.files.has(result.sourceFile), true)
    assert.equal(result.toasts.length, 1)
    assert.equal(result.toasts[0].variant, 'error')
    assert.match(result.toasts[0].message, /mismo archivo/)
  })
}

test('/team rename keeps the original when creating the link fails', async () => {
  const result = await renameScenario({
    promptResult: 'next-name',
    selectChoices: ['legacy-preset', 'rename', undefined],
    linkError: new Error('simulated link failure'),
  })
  assert.equal(result.files.has(result.sourceFile), true, 'the original profile is untouched')
  assert.equal(result.files.has(path.join(result.dir, 'next-name.json')), false, 'nothing new was created')
  assert.deepEqual(result.unlinks, [])
  assert.equal(result.toasts.length, 1)
  assert.equal(result.toasts[0].variant, 'error')
  assert.match(result.toasts[0].message, /No se pudo renombrar/)
  assert.match(result.toasts[0].message, /falló crear el enlace/)
  assert.match(result.toasts[0].message, /no llegó a liberar/)
  assert.match(result.toasts[0].message, /verificá ambos nombres/)
  assert.doesNotMatch(result.toasts[0].message, /no fue modificado ni borrado/)
})

test('/team rename keeps the original when the destination appears concurrently (EEXIST)', async () => {
  const result = await renameScenario({
    promptResult: 'raced',
    selectChoices: ['legacy-preset', 'rename', undefined],
    linkError: { code: 'EEXIST' },
  })
  assert.equal(result.files.has(result.sourceFile), true)
  assert.deepEqual(result.unlinks, [], 'the original name is never removed without the link being complete')
  assert.equal(result.toasts.length, 1)
  assert.equal(result.toasts[0].variant, 'error')
  assert.match(result.toasts[0].message, /raced/)
  assert.match(result.toasts[0].message, /no se reemplazó/)
  assert.match(result.toasts[0].message, /no modificó ni borró el perfil legacy-preset/)
  assert.match(result.toasts[0].message, /verificar el estado actual/)
})

test('/team rename preserves the renamed copy when the original was removed concurrently (ENOENT)', async () => {
  const result = await renameScenario({
    promptResult: 'rescued',
    selectChoices: ['legacy-preset', 'rename', undefined],
    unlinkFailure: { code: 'ENOENT', sourceGone: true },
  })
  const rescued = path.join(result.dir, 'rescued.json')
  assert.deepEqual(result.links, [[result.sourceFile, rescued]])
  assert.deepEqual(result.unlinks, [result.sourceFile], 'only the original name was ever unlinked, never the new copy')
  assert.equal(result.files.has(result.sourceFile), false, 'the external removal of the old name is in effect')
  assert.equal(result.files.has(rescued), true, 'the only remaining copy is never deleted')
  assert.equal(result.files.get(rescued), result.originalBytes, 'the preserved copy holds the exact original bytes')
  assert.equal(result.toasts.length, 1)
  assert.equal(result.toasts[0].variant, 'error')
  assert.match(result.toasts[0].message, /parcial/)
  assert.match(result.toasts[0].message, /se conservó/)
  assert.match(result.toasts[0].message, /rescued/)
  assert.match(result.toasts[0].message, /ya no quedó accesible/)
  assert.match(result.toasts[0].message, /no se garantiza el contenido/)
})

test('/team rename keeps both names and reports the possible duplicate after an unlink failure (EACCES)', async () => {
  const result = await renameScenario({
    promptResult: 'stuck',
    selectChoices: ['legacy-preset', 'rename', undefined],
    unlinkFailure: { code: 'EACCES' },
  })
  assert.deepEqual(result.links, [[result.sourceFile, path.join(result.dir, 'stuck.json')]])
  assert.deepEqual(result.unlinks, [result.sourceFile], 'no destructive cleanup unlink may follow the failure')
  assert.equal(result.files.has(result.sourceFile), true, 'the original survived the failed unlink')
  const stuck = path.join(result.dir, 'stuck.json')
  assert.equal(result.files.has(stuck), true, 'the freshly created link is preserved, not rolled back')
  assert.equal(result.files.get(stuck), result.originalBytes)
  assert.equal(result.toasts.length, 1)
  assert.equal(result.toasts[0].variant, 'error')
  assert.match(result.toasts[0].message, /parcial/)
  assert.match(result.toasts[0].message, /posible duplicado/)
  assert.match(result.toasts[0].message, /No se intentó borrar el destino/)
  assert.match(result.toasts[0].message, /verificá manualmente ambos nombres actuales/)
  assert.match(result.toasts[0].message, /stuck/)
})

test('/team rename reports honestly when the new name is concurrently removed (source kept)', async () => {
  const result = await renameScenario({
    promptResult: 'vanished',
    selectChoices: ['legacy-preset', 'rename', undefined],
    unlinkFailure: { code: 'EACCES', targetGone: true },
  })
  assert.deepEqual(result.unlinks, [result.sourceFile], 'nothing extra is deleted or overwritten')
  assert.equal(result.files.has(result.sourceFile), true, 'the original name remains')
  assert.equal(result.files.has(path.join(result.dir, 'vanished.json')), false, 'the new name is gone by an external actor')
  assert.equal(result.toasts.length, 1)
  assert.equal(result.toasts[0].variant, 'error')
  assert.match(result.toasts[0].message, /parcial/)
  assert.match(result.toasts[0].message, /vanished/)
  assert.match(result.toasts[0].message, /ya no quedó accesible/)
  assert.match(result.toasts[0].message, /sigue accesible/)
  assert.match(result.toasts[0].message, /No se intentó borrar el destino/)
  assert.match(result.toasts[0].message, /verificá manualmente ambos nombres actuales/)
})

test('/team rename reports honestly when external actors left no accessible name', async () => {
  const result = await renameScenario({
    promptResult: 'bothgone',
    selectChoices: ['legacy-preset', 'rename', undefined],
    unlinkFailure: { code: 'ENOENT', sourceGone: true, targetGone: true },
  })
  assert.deepEqual(result.unlinks, [result.sourceFile])
  assert.equal(result.files.has(result.sourceFile), false)
  assert.equal(result.files.has(path.join(result.dir, 'bothgone.json')), false)
  assert.equal(result.toasts.length, 1)
  assert.equal(result.toasts[0].variant, 'error')
  assert.match(result.toasts[0].message, /a mitad/)
  assert.match(result.toasts[0].message, /bothgone/)
  assert.match(result.toasts[0].message, /ninguno de los dos nombres \(legacy-preset ni bothgone\) quedó accesible/)
  assert.match(result.toasts[0].message, /verificá manualmente el estado y los nombres/)
  assert.match(result.toasts[0].message, /Otro proceso pudo/)
})

test('/team rename asks for manual verification when the state cannot be probed', async () => {
  const result = await renameScenario({
    promptResult: 'opaque',
    selectChoices: ['legacy-preset', 'rename', undefined],
    unlinkFailure: { code: 'EACCES' },
    probeFails: true,
  })
  assert.deepEqual(result.unlinks, [result.sourceFile])
  assert.equal(result.files.has(result.sourceFile), true)
  assert.equal(result.files.has(path.join(result.dir, 'opaque.json')), true, 'nothing was destroyed anyway')
  assert.equal(result.toasts.length, 1)
  assert.equal(result.toasts[0].variant, 'error')
  assert.match(result.toasts[0].message, /parcial/)
  assert.match(result.toasts[0].message, /opaque/)
  assert.match(result.toasts[0].message, /la inspección del estado falló/)
  assert.match(result.toasts[0].message, /simulated probe failure/)
  assert.match(result.toasts[0].message, /no se pudo verificar qué queda de/)
  assert.match(result.toasts[0].message, /No se intentó borrar el destino/)
  assert.match(result.toasts[0].message, /verificá manualmente ambos nombres actuales/)
})

// Real-FS scenarios run inside an isolated mkdtemp folder: the sandbox points
// the plugin's homedir() there, so the real home profiles/config stay untouched.
function tempDirSetup() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'chatgipiti-rename-'))
  const dir = path.join(tmp, '.config', 'opencode', 'full-chatgipiti-profiles')
  fs.mkdirSync(dir, { recursive: true })
  return { tmp, dir }
}

test('real FS: rename keeps the exact bytes and cleans the old name in an isolated temp dir', async () => {
  const { tmp, dir } = tempDirSetup()
  try {
    const root = path.join(tmp, '.config', 'opencode')
    const bytesA = profileText()
    const bytesB = profileText(sdd.slimTeam)
    fs.writeFileSync(path.join(dir, 'a.json'), bytesA)
    fs.writeFileSync(path.join(dir, 'b.json'), bytesB)
    const result = await runRealRename({ tmp, choices: ['a', 'rename', 'z', undefined, undefined], promptResult: 'z' })
    assert.equal(fs.existsSync(path.join(dir, 'a.json')), false, 'the old name disappeared')
    const moved = fs.readFileSync(path.join(dir, 'z.json'), 'utf8')
    assert.equal(moved, bytesA, 'the destination holds the exact original bytes, including extra fields')
    assert.equal(JSON.parse(moved).extras, 'bytes crudos')
    assert.equal(fs.readFileSync(path.join(dir, 'b.json'), 'utf8'), bytesB, 'the other preset is untouched')
    assert.ok(fs.existsSync(path.join(root, 'opencode.jsonc')) === false, 'no config was created')
    assert.deepEqual(fs.readdirSync(dir).sort(), ['b.json', 'z.json'])
    assert.equal(result.toasts.at(-1)?.variant, 'success')
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('real FS: rename never replaces an existing destination file', async () => {
  const { tmp, dir } = tempDirSetup()
  try {
    const bytesA = profileText()
    const bytesB = 'perfil ajeno B'
    fs.writeFileSync(path.join(dir, 'a.json'), bytesA)
    fs.writeFileSync(path.join(dir, 'b.json'), bytesB)
    const result = await runRealRename({ tmp, choices: ['a', 'rename', undefined], promptResult: 'b' })
    assert.equal(fs.readFileSync(path.join(dir, 'b.json'), 'utf8'), bytesB, 'the existing destination was not replaced')
    assert.equal(fs.readFileSync(path.join(dir, 'a.json'), 'utf8'), bytesA, 'the original was not deleted')
    assert.deepEqual(fs.readdirSync(dir).sort(), ['a.json', 'b.json'], 'no half-renamed file was left behind')
    assert.equal(result.toasts.length, 1)
    assert.equal(result.toasts[0].variant, 'error')
    assert.match(result.toasts[0].message, /Ya existe un perfil llamado b/)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('real FS: concurrent destination existing only at link time (EEXIST) keeps both profiles', async () => {
  const { tmp, dir } = tempDirSetup()
  try {
    const bytesA = profileText()
    const bytesB = 'perfil ajeno B'
    fs.writeFileSync(path.join(dir, 'a.json'), bytesA)
    fs.writeFileSync(path.join(dir, 'b.json'), bytesB)
    // Simulate the destination appearing between the existence check and the
    // hard link: the plugin's existsSync is blinded, the real fs is not.
    const result = await runRealRename({
      tmp,
      choices: ['a', 'rename', undefined],
      promptResult: 'b',
      blinded: (file) => file === path.join(dir, 'b.json'),
    })
    assert.equal(fs.readFileSync(path.join(dir, 'a.json'), 'utf8'), bytesA, 'the original survived a link-level collision')
    assert.equal(fs.readFileSync(path.join(dir, 'b.json'), 'utf8'), bytesB, 'nothing replaced the destination')
    assert.equal(result.toasts.length, 1)
    assert.equal(result.toasts[0].variant, 'error')
    assert.match(result.toasts[0].message, /no se reemplazó/)
    assert.match(result.toasts[0].message, /no modificó ni borró/)
    assert.match(result.toasts[0].message, /verificar el estado actual/)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('real FS: Windows forbids reaching an existing profile through a capitals-only name', { skip: process.platform !== 'win32' && 'case-insensitive names are a Windows filesystem semantic' }, async () => {
  const { tmp, dir } = tempDirSetup()
  try {
    const bytesA = profileText()
    const bytesB = 'perfil ajeno B'
    fs.writeFileSync(path.join(dir, 'a.json'), bytesA)
    fs.writeFileSync(path.join(dir, 'b.json'), bytesB)
    const result = await runRealRename({ tmp, choices: ['a', 'rename', undefined], promptResult: 'B' })
    assert.equal(fs.readFileSync(path.join(dir, 'b.json'), 'utf8'), bytesB, 'B never replaced b')
    assert.equal(fs.readFileSync(path.join(dir, 'a.json'), 'utf8'), bytesA)
    assert.deepEqual(fs.readdirSync(dir).sort(), ['a.json', 'b.json'])
    assert.equal(result.toasts.length, 1)
    assert.equal(result.toasts[0].variant, 'error')
    assert.match(result.toasts[0].message, /Ya existe un perfil llamado B/)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

async function runRealRename({ tmp, choices, promptResult, blinded }) {
  const fsImpl = blinded ? { ...fs, existsSync: (file) => (blinded(file) ? false : fs.existsSync(file)) } : fs
  const sandbox = { fs: fsImpl, os: { homedir: () => tmp }, path, Error, KeymapLayer, ...sdd,
    jsx: (type, props) => ({ type, props }), Plugin: { define: (value) => value } }
  vm.runInNewContext(source, sandbox, { filename: 'tui.js' })
  const queue = [...choices]
  const screens = []
  const toasts = []
  const prompts = []
  let layer
  const ctx = {
    keymap: { layer: (factory) => { layer = factory() } },
    data: { location: { agent: { sync: async () => {}, list: () => [] }, model: { sync: async () => {}, list: () => [] } } },
    ui: {
      slot: ({ render }) => render(),
      dialog: {
        select: async (input) => {
          screens.push(input)
          assert.ok(queue.length, 'unexpected additional menu')
          return queue.shift()
        },
        prompt: async (input) => { prompts.push(input); return promptResult },
      },
      toast: { show: (input) => toasts.push(input) },
    },
  }
  const vnode = sandbox.plugin.setup(ctx)
  vnode.type(vnode.props)
  await layer.commands.find((command) => command.slash.name === 'team').run()
  assert.equal(queue.length, 0)
  return { screens, toasts, prompts }
}
