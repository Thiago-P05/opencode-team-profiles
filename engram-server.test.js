import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { ensureEngramServer } from './engram-server.js'

function response(ok, body = []) {
  return { ok, json: async () => body }
}
const privateConfig = {
  existsSync: () => true,
  readFileSync: () => JSON.stringify({ mode: 'remote', port: 17437 }),
}

test('uses an already-running local HTTP service without spawning', async () => {
  let spawns = 0
  const port = 17437
  assert.equal(await ensureEngramServer({
    ...privateConfig,
    port,
    fetchImpl: async () => response(true, []),
    spawnImpl: () => { spawns++ },
  }), port)
  assert.equal(spawns, 0)
})

test('starts only the SSH wrapper detached on Windows and waits for readiness', async () => {
  let requests = 0
  let argsSeen
  let optionsSeen
  let unrefed = false
  const child = new EventEmitter()
  child.unref = () => { unrefed = true }
  const port = 17437
  await ensureEngramServer({
    ...privateConfig,
    port,
    platform: 'win32',
    existsSync: () => true,
    fetchImpl: async () => ++requests === 1 ? response(false) : response(true, []),
    spawnImpl: (...args) => { [argsSeen, optionsSeen] = [args, args[2]]; return child },
    sleep: async () => {},
  })
  assert.equal(argsSeen[0], 'python')
  assert.match(argsSeen[1][0], /run\.py$/)
  assert.equal(argsSeen[1][1], 'serve')
  assert.equal(argsSeen[2].shell, false)
  assert.equal(argsSeen[2].detached, true)
  assert.equal(argsSeen[2].stdio, 'ignore')
  assert.equal(optionsSeen.env.ENGRAM_PORT, String(port))
  assert.equal(unrefed, true)
})

test('rejects malformed ports before making network or process calls', async () => {
  let called = false
  assert.throws(() => ensureEngramServer({
    port: '7437;bad',
    fetchImpl: async () => { called = true },
    spawnImpl: () => { called = true },
  }), /ENGRAM_PORT/)
  assert.equal(called, false)
})

test('a mismatched ENGRAM_PORT fails explicitly before probing or spawning', async () => {
  let spawned = false
  await assert.rejects(ensureEngramServer({
    ...privateConfig,
    port: 7437,
    fetchImpl: async () => assert.fail('must not probe the remote port locally'),
    spawnImpl: () => { spawned = true },
  }), /ENGRAM_PORT=7437 no coincide con el puerto local del túnel Engram \(17437/)
  assert.equal(spawned, false)
})

test('does not report readiness for a non-array response and times out usefully', async () => {
  await assert.rejects(ensureEngramServer({
    ...privateConfig,
    port: 17437,
    timeoutMs: 2,
    fetchImpl: async () => response(true, {}),
    spawnImpl: () => new EventEmitter(),
    sleep: async () => {},
  }), /Engram no quedó disponible/)
})

test('missing, invalid and legacy configurations fail closed without local fallback', async () => {
  for (const overrides of [
    { existsSync: () => false },
    { readFileSync: () => 'invalid' },
    { readFileSync: () => JSON.stringify({ mode: 'local', port: 17437 }) },
  ]) {
    let spawned = false
    await assert.rejects(ensureEngramServer({
      ...privateConfig, ...overrides, port: 17437,
      fetchImpl: async () => response(false),
      spawnImpl: () => { spawned = true },
    }), /configuration/)
    assert.equal(spawned, false)
  }
})
