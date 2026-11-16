import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { jsx } from '@opentui/solid/jsx-runtime'
import { createEffect, onCleanup } from 'solid-js'
import { Plugin } from '@opencode/plugin/tui'
import { KeymapLayer } from './keymap-layer.js'
import { ensureEngramServer } from './engram-server.js'
import {
  applyUpdates,
  efforts,
  isProfileApplied,
  markdownRoster,
  normalizeProfile,
  planActivation,
  roster,
  slimTeam,
} from './sdd.js'
import { formatSubagentModel, purposes, subagentDetailAlert } from './subagents.js'

const root = path.join(os.homedir(), '.config', 'opencode')
const profileDir = path.join(root, 'full-chatgipiti-profiles')
const configFile = path.join(root, 'opencode.jsonc')
const agentDir = path.join(root, 'agent')
const slimAgentDir = path.join(root, 'agents')

function fail(message) {
  throw new Error(message)
}

function profileFile(name) {
  if (!/^[a-z0-9][a-z0-9_-]*$/i.test(name)) fail('Nombre de perfil inválido. Usá letras, números, guiones o guion bajo.')
  return path.join(profileDir, `${name}.json`)
}

function load(name) {
  const file = profileFile(name)
  if (!fs.existsSync(file)) fail(`No existe el perfil ${name}`)
  let profile
  try {
    profile = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    fail(`No se pudo leer el perfil ${name}`)
  }
  if (!profile || typeof profile !== 'object' || !profile.agents) fail(`Perfil inválido: ${name}`)
  return normalizeProfile(profile)
}

function save(name, profile) {
  fs.mkdirSync(profileDir, { recursive: true })
  fs.writeFileSync(profileFile(name), JSON.stringify(normalizeProfile(profile), null, 2) + '\n')
}

// Values of the top-level /team menu: renaming into them (any case) would hijack that menu.
const menuReservedNames = ['create']

// Returns the destination path for renaming `name` to `next`, or undefined for a clear no-op.
// Only reads happen here; the file transfer is deferred to transferProfile.
function renameTarget(name, next) {
  profileFile(next)
  if (next.toLowerCase() === name.toLowerCase()) {
    if (next === name) return undefined
    fail(`El perfil ya se llama ${name}; en Windows un nombre que solo cambia mayúsculas y minúsculas representa el mismo archivo.`)
  }
  if (menuReservedNames.some((reserved) => reserved.toLowerCase() === next.toLowerCase())) {
    fail(`No se puede usar el nombre ${next}: colisiona con una opción del menú de /team.`)
  }
  const target = profileFile(next)
  if (fs.existsSync(target)) fail(`Ya existe un perfil llamado ${next}; no se reemplaza.`)
  return target
}

// Moves the profile from `name` to `next` without rewriting a single byte of it.
// linkSync never replaces an existing destination (it fails with EEXIST instead),
// so the transfer unlinks the original only after the destination link exists.
// If unlinking the original then fails, the new link is NEVER removed: after a
// concurrent external removal of the original it would be the only remaining
// copy. The report instead probes the current names read-only and describes
// only what was observed, deferring the rest to manual verification.
function transferProfile(name, next) {
  const source = profileFile(name)
  const target = profileFile(next)
  try {
    fs.linkSync(source, target)
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    if (error?.code === 'EEXIST') fail(`Ya existe un perfil llamado ${next}; no se reemplazó nada. Este intento no modificó ni borró el perfil ${name}, pero si otro proceso está cambiando los perfiles conviene verificar el estado actual.`)
    fail(`No se pudo renombrar el perfil a ${next}: falló crear el enlace (${detail}). Este intento no creó ningún archivo nuevo y no llegó a liberar ${name}; verificá ambos nombres.`)
  }
  try {
    fs.unlinkSync(source)
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    let sourceWasAccessible
    let targetWasAccessible
    let probeDetail
    try {
      sourceWasAccessible = fs.existsSync(source)
      targetWasAccessible = fs.existsSync(target)
    } catch (probeError) {
      // Keep the real inspection failure for the report, leaving the state unknown rather than guessing.
      probeDetail = probeError instanceof Error ? probeError.message : String(probeError)
    }
    const unknown = sourceWasAccessible === undefined || targetWasAccessible === undefined
    if (!unknown && !targetWasAccessible && !sourceWasAccessible) {
      fail(`El cambio de nombre quedó a mitad: al reportar el error (${detail}) ninguno de los dos nombres (${name} ni ${next}) quedó accesible. Otro proceso pudo moverlos, retirarlos o modificarlos; verificá manualmente el estado y los nombres actuales.`)
    }
    if (!unknown && !targetWasAccessible) {
      fail(`El cambio de nombre quedó parcial: el nombre ${next} ya no quedó accesible al reportar el error (${detail}), mientras que ${name} sigue accesible. No se intentó borrar el destino y este intento no sobrescribió nada; verificá manualmente ambos nombres actuales.`)
    }
    if (unknown) {
      fail(`El cambio de nombre quedó parcial: la inspección del estado falló (${probeDetail}) tras el error al liberar el nombre (${detail}); no se pudo verificar qué queda de ${name} y de ${next}. No se intentó borrar el destino y este intento no sobrescribió nada; verificá manualmente ambos nombres actuales.`)
    }
    if (!sourceWasAccessible) {
      fail(`El cambio de nombre quedó parcial: el archivo bajo el nuevo nombre se conservó y quedó accesible como ${next}; el nombre original ${name} ya no quedó accesible al intentar liberarlo (${detail}). Ante actividad de otro proceso no se garantiza el contenido; verificá el archivo.`)
    }
    fail(`El cambio de nombre quedó parcial: el perfil quedó accesible como ${name} y también como ${next} (posible duplicado). No se intentó borrar el destino y el intento de liberar el original falló (${detail}); verificá manualmente ambos nombres actuales.`)
  }
}

function selected(result) {
  if (result == null || result === false) return undefined
  return typeof result === 'object' && result !== null && 'value' in result ? result.value : result
}

async function pick(ctx, title, options) {
  if (!options.length) fail('No hay opciones disponibles')
  return selected(await ctx.ui.dialog.select({ title, options }))
}

function toastError(ctx, error) {
  ctx.ui.toast.show({
    title: 'FULL CHATGIPITI',
    message: error instanceof Error ? error.message : String(error),
    variant: 'error',
  })
}

async function catalog(ctx) {
  try {
    const location = ctx.location ?? ctx.data.location.default()
    await Promise.all([
      ctx.data.location.agent.sync(location),
      ctx.data.location.model.sync(location),
    ])
    return {
      agents: ctx.data.location.agent.list(location) ?? [],
      models: ctx.data.location.model.list(location) ?? [],
    }
  } catch (error) {
    fail(`No se pudo leer el catálogo de agentes/modelos: ${error instanceof Error ? error.message : String(error)}`)
  }
}

function agentId(entry) {
  return entry?.id ?? entry?.name
}

function modelString(agent) {
  const model = agent?.model
  if (typeof model === 'string') return model
  if (model?.providerID && (model.model || model.id || model.modelID)) {
    const id = model.model ?? model.id ?? model.modelID
    return `${model.providerID}/${id}${model.variant ? `#${model.variant}` : ''}`
  }
  return ''
}

function modelVariants(entry) {
  const variants = entry?.variants
  return Array.isArray(variants) ? variants.map((item) => typeof item === 'string' ? item : item?.id).filter(Boolean)
    : variants && typeof variants === 'object' ? Object.keys(variants) : []
}

function usesCatalogVariants(profile, agent) {
  return profile.team === slimTeam || agent === 'designer'
}

function currentSettings(agents, team) {
  const settings = team === slimTeam ? { team, agents: {} } : { agents: {} }
  const names = [...roster(settings)]
  // designer is optional: keep it when the catalog already offers it, never fail for its absence.
  if (team !== slimTeam && agents.some((entry) => agentId(entry) === 'designer')) names.push('designer')
  for (const name of names) {
    const agent = agents.find((entry) => agentId(entry) === name)
    const raw = modelString(agent)
    const hash = raw.lastIndexOf('#')
    const model = hash > 0 ? raw.slice(0, hash) : raw
    if (!model) fail(`No se encontró el modelo actual de ${name} en el catálogo`)
    let variant = hash > 0 ? raw.slice(hash + 1) : 'medium'
    if (hash <= 0 && name === 'designer') {
      const variants = modelVariants(agent).filter((value) => efforts.includes(value))
      variant = variants.includes('high') ? 'high' : variants[0] ?? 'medium'
    }
    settings.agents[name] = { model, variant }
  }
  return settings
}

function activate(_name, profile) {
  const lock = path.join(profileDir, '.team-activation.lock')
  try {
    fs.mkdirSync(lock)
  } catch (error) {
    if (error?.code === 'EEXIST') fail('Otra activación está en curso; intentá nuevamente')
    throw error
  }
  try {
  const dir = profile.team === slimTeam ? slimAgentDir : agentDir
  const markdownAgents = markdownRoster(profile)
  const agentSources = Object.fromEntries(markdownAgents.map((agent) => {
    const file = path.join(dir, `${agent}.md`)
    return [agent, fs.readFileSync(file, 'utf8')]
  }))
  const configSource = fs.readFileSync(configFile, 'utf8')
  const planned = planActivation(profile, { configSource, agentSources })
  applyUpdates([
    ...markdownAgents.map((agent) => ({
      file: path.join(dir, `${agent}.md`),
      before: agentSources[agent],
      after: planned.agentsAfter[agent],
    })),
    { file: configFile, before: configSource, after: planned.configAfter },
  ], (file, content) => fs.writeFileSync(file, content))
  } finally {
    fs.rmdirSync(lock)
  }
}

// Reads the exact files an activation of `profile` would compare against.
// Returns undefined as soon as one of them is absent, so nothing is read blind.
function activationSources(profile) {
  const dir = profile.team === slimTeam ? slimAgentDir : agentDir
  const agentSources = {}
  for (const agent of markdownRoster(profile)) {
    const file = path.join(dir, `${agent}.md`)
    if (!fs.existsSync(file)) return undefined
    agentSources[agent] = fs.readFileSync(file, 'utf8')
  }
  if (!fs.existsSync(configFile)) return undefined
  return { configSource: fs.readFileSync(configFile, 'utf8'), agentSources }
}

// Saved profiles whose activation would change nothing on disk. Read-only and
// fail-open for the menu: a missing file or a broken profile is just "not active".
function activeProfiles(available) {
  const active = []
  for (const name of available) {
    try {
      const profile = load(name)
      const sources = activationSources(profile)
      if (sources && isProfileApplied(profile, sources)) active.push(name)
    } catch { /* never block /team because of one profile */ }
  }
  return active
}

function teamTitle(active) {
  if (active.length === 1) return `Equipo de agentes · Activo: ${active[0]}`
  if (active.length > 1) return `Equipo de agentes · Activos: ${active.join(', ')}`
  return 'Equipo de agentes · Sin perfil activo'
}

async function memories(ctx) {
  const cwd = ctx.location?.directory ?? ctx.data?.location?.default?.()?.directory ?? process.cwd()
  let project = path.basename(cwd).toLowerCase()
  const local = path.join(cwd, '.engram', 'config.json')
  if (fs.existsSync(local)) {
    try {
      const value = JSON.parse(fs.readFileSync(local, 'utf8')).project_name
      if (typeof value === 'string' && value.trim()) project = value.trim()
    } catch { /* usar el nombre del directorio */ }
  }
  let observations
  try {
    const port = await ensureEngramServer({ timeoutMs: 15000 })
    const response = await fetch(`http://127.0.0.1:${port}/observations/recent?project=${encodeURIComponent(project)}&limit=50`, {
      signal: AbortSignal.timeout(5000),
    })
    if (!response.ok) fail(`Engram respondió ${response.status}`)
    observations = await response.json()
  } catch (error) {
    fail(`No se pudieron consultar las memorias: ${error instanceof Error ? error.message : 'error de conexión con Engram'}`)
  }
  if (!Array.isArray(observations)) fail('Respuesta inesperada de Engram')
  while (true) {
    const choice = await pick(ctx, `Memorias: ${project}`, observations.length
      ? observations.map((memory) => ({
          title: `[${memory.id}] ${memory.title ?? memory.topic_key ?? 'Sin título'}`.slice(0, 60),
          value: String(memory.id),
          description: memory.type ?? 'manual',
        }))
      : [{ title: 'Sin memorias', value: 'empty', disabled: true }])
    if (!choice || choice === 'empty') return
    const memory = observations.find((item) => String(item.id) === choice)
    if (!memory) return
    await ctx.ui.dialog.alert({ title: memory.title ?? 'Memoria', message: String(memory.content ?? 'Sin contenido') })
  }
}

async function refreshSession(ctx, sessionID) {
  ctx.data.session.invalidate(sessionID)
  // Native message events preserve loaded history pages and their pagination cursor.
  await ctx.data.session.sync(sessionID)
}

async function activateProfile(ctx, name, profile, target) {
  let selection
  if (target.sessionID) {
    const session = ctx.client?.session
    if (typeof session?.get !== 'function' || typeof session.switchAgent !== 'function' || typeof session.switchModel !== 'function') {
      fail('La API de selección de sesión no está disponible; no se aplicó el perfil.')
    }
    const current = await session.get({ sessionID: target.sessionID })
    if (!current) fail('No se pudo leer la sesión objetivo; no se aplicó el perfil.')
    const agent = roster(profile).includes(current.agent) ? current.agent
      : profile.team === slimTeam ? 'slim-orchestrator' : 'orchestrator'
    const setting = profile.agents[agent]
    const slash = setting?.model?.indexOf('/') ?? -1
    if (slash <= 0 || slash === setting.model.length - 1) fail(`Modelo inválido para ${agent}; no se aplicó el perfil.`)
    selection = { agent, model: { providerID: setting.model.slice(0, slash), id: setting.model.slice(slash + 1), variant: setting.variant } }
  }
  activate(name, profile)
  let persisted = false
  try {
    // File watching owns server config updates; never reload locations or interrupt work.
    ctx.data.location.agent.invalidate?.(target.location)
    await ctx.data.location.agent.sync(target.location)
    if (selection) {
      await ctx.client.session.switchAgent({ sessionID: target.sessionID, agent: selection.agent })
      await ctx.client.session.switchModel({ sessionID: target.sessionID, model: selection.model })
      persisted = true
      await refreshSession(ctx, target.sessionID)
    }
  } catch (error) {
    if (selection && !persisted) {
      try { await refreshSession(ctx, target.sessionID) } catch { /* retain the original failure; do not roll back selections */ }
    }
    const state = persisted ? 'La selección de sesión se guardó, pero no se pudo refrescar la UI'
      : selection ? 'La selección de sesión no se completó y puede haber quedado parcial'
      : 'No se pudo refrescar el catálogo de agentes'
    fail(`Defaults globales del perfil ${name} aplicados. ${state}: ${error instanceof Error ? error.message : String(error)}. No se revirtieron selecciones ni se interrumpió trabajo en curso.`)
  }
  ctx.ui.toast.show({
    title: 'FULL CHATGIPITI',
    message: selection
      ? `Perfil ${name} aplicado a los defaults y guardado en la sesión para turnos posteriores, sin interrumpir respuestas ni subagentes en curso.`
      : `Perfil ${name} aplicado a los defaults para futuras sesiones y subagentes.`,
    variant: 'success',
  })
}

// Ephemeral ownership only: neither an armed deletion nor its callbacks can be
// reused by a later /team or /subagents invocation.
const teamViews = new WeakMap()

function beginTeamView(ctx) {
  teamViews.get(ctx)?.cancel?.()
  const view = {}
  teamViews.set(ctx, view)
  return view
}

function keyboardDelete(ctx, view, name) {
  return new Promise((resolve) => {
    let live = true
    const routeKey = (value) => JSON.stringify(value)
    const route = routeKey(ctx.ui.router?.current())
    const finish = (refresh = false) => {
      if (!live) return
      live = false
      if (view.cancel === cancel) delete view.cancel
      resolve(refresh)
    }
    const cancel = () => finish()
    view.cancel = cancel
    function Warning() {
      onCleanup(cancel)
      createEffect(() => {
        if (live && routeKey(ctx.ui.router?.current()) !== route) {
          finish()
          ctx.ui.dialog.clear()
        }
      })
      const back = () => {
        if (!live) return
        finish()
        ctx.ui.dialog.clear()
      }
      // This layer belongs to this rendered dialog, NOT the app slot. A select
      // action cannot do this: its onTrigger also runs on click and Tab+Enter,
      // and receives no keyboard event. Only the named key command can delete.
      ctx.keymap.layer(() => ({
        mode: 'modal',
        priority: 10,
        commands: [
          {
            id: 'full-chatgipiti.profile.delete.confirm',
            title: 'Confirmar eliminación del perfil con Ctrl+D',
            bind: 'ctrl+d',
            run: (_input, event) => {
              if (!live || teamViews.get(ctx) !== view || !event?.ctrl || event.name !== 'd'
                || event.shift || event.meta || event.option || event.repeat || event.eventType === 'release') return
              if (routeKey(ctx.ui.router?.current()) !== route) return back()
              // Consume before any filesystem call (including failure); rapid
              // repeated dispatch and retained callbacks cannot unlink twice.
              finish(true)
              try {
                fs.unlinkSync(profileFile(name))
                ctx.ui.toast.show({ title: 'FULL CHATGIPITI', message: `Perfil ${name} eliminado.`, variant: 'success' })
              } catch (error) {
                toastError(ctx, error)
              }
              ctx.ui.dialog.clear()
            },
          },
          ...['escape', 'ctrl+c', 'up', 'down', 'left', 'right', 'home', 'end', 'pageup', 'pagedown',
            'ctrl+n', 'ctrl+p', 'return', 'tab', 'shift+tab', 'backspace', 'delete', 'space', '/',
            ...'abcdefghijklmnopqrstuvwxyz0123456789'].map((bind) => ({ bind, run: back })),
        ],
      }))
      return jsx('box', {
        flexDirection: 'column', gap: 1, padding: 1,
        children: [
          jsx('text', { fg: ctx.theme?.text?.feedback?.error?.base, children: `Eliminar perfil · ${name}` }),
          jsx('text', { fg: ctx.theme?.text?.feedback?.error?.base, children: `Presioná Ctrl+D de nuevo para confirmar la eliminación de ${name}.` }),
          jsx('text', { children: 'Únicamente se borra el perfil guardado; no se modifica la configuración ni los agentes o modelos activos. Esc cancela.' }),
        ],
      })
    }
    try {
      ctx.ui.dialog.show(() => jsx(Warning, {}), cancel)
    } catch (error) {
      finish()
      toastError(ctx, error)
    }
  })
}

async function pickProfile(ctx, view, available, active, options) {
  let live = true
  let pending
  try {
    const choice = selected(await ctx.ui.dialog.select({
      title: teamTitle(active), options,
      actions: [{
        bind: 'ctrl+d', title: 'Eliminar perfil',
        onTrigger(value) {
          if (!live || pending || teamViews.get(ctx) !== view || typeof value !== 'string'
            || menuReservedNames.includes(value.toLowerCase()) || !available.includes(value)) return
          try {
            if (!fs.existsSync(profileFile(value))) fail(`No existe el perfil ${value}`)
            pending = keyboardDelete(ctx, view, value)
          } catch (error) {
            toastError(ctx, error)
          }
        },
      }],
    }))
    live = false
    // Replacing the select resolves it with undefined. Wait for the child flow,
    // never race the parent loop against the still-open warning.
    return pending ? { refresh: await pending } : { choice }
  } finally {
    live = false
  }
}

async function profiles(ctx) {
  const view = beginTeamView(ctx)
  // Bind the command to its original tab, including while dialogs or requests await.
  const route = ctx.ui.router?.current()
  const target = {
    sessionID: route?.type === 'session' ? route.sessionID : undefined,
    location: ctx.location ?? ctx.data?.location?.default?.(),
  }
  while (teamViews.get(ctx) === view) {
    const available = fs.existsSync(profileDir)
      ? fs.readdirSync(profileDir).filter((name) => /^[a-z0-9][a-z0-9_-]*\.json$/i.test(name)).map((name) => name.slice(0, -5))
      : []
    // Recomputed on every iteration so the marker follows activation, rename and deletion.
    const active = activeProfiles(available)
    const result = await pickProfile(ctx, view, available, active, [
      { title: 'Crear perfil desde configuración actual', value: 'create' },
      ...available.map((name) => active.includes(name)
        ? { title: `ACTIVO · ${name}`, value: name, description: 'Perfil activo · Editar o eliminar' }
        : { title: name, value: name, description: 'Editar, activar o eliminar' }),
    ])
    if (teamViews.get(ctx) !== view) return
    if (result.refresh) continue
    const choice = result.choice
    if (!choice) return
    try {
      let name = choice
      if (choice === 'create') {
        const raw = await ctx.ui.dialog.prompt({ title: 'Nombre del nuevo perfil', placeholder: 'mi-perfil' })
        if (!raw) continue
        name = String(raw).trim()
        if (!name) continue
        if (fs.existsSync(profileFile(name))) fail('El perfil ya existe')
        const team = await pick(ctx, 'Equipo del perfil', [
          { title: 'FULL CHATGIPITI', value: 'legacy' },
          { title: 'OH-MY-OPENCODE-SLIM', value: slimTeam },
        ])
        if (!team) continue
        save(name, currentSettings((await catalog(ctx)).agents, team))
      }
      while (true) {
        const profile = load(name)
        const action = await pick(ctx, `Perfil · ${name}`, [
          ...roster(profile).map((agent) => ({
            title: agent,
            value: agent,
            description: `${profile.agents[agent]?.model ?? 'Sin modelo'} · ${profile.agents[agent]?.variant ?? ''}`,
          })),
          { title: 'Activar perfil', value: 'activate' },
          { title: 'Renombrar perfil', value: 'rename' },
          { title: 'Eliminar perfil', value: 'delete' },
        ])
        if (!action) break
        if (action === 'delete') {
          const confirmed = await ctx.ui.dialog.confirm({
            title: 'Eliminar perfil',
            message: `¿Eliminar el perfil ${name}? Únicamente se borra el perfil guardado; no se modifica la configuración ni los agentes o modelos activos.`,
            label: { confirm: 'Eliminar', cancel: 'Cancelar' },
          })
          if (confirmed !== true) continue
          fs.unlinkSync(profileFile(name))
          ctx.ui.toast.show({
            title: 'FULL CHATGIPITI',
            message: `Perfil ${name} eliminado.`,
            variant: 'success',
          })
          break
        }
        if (action === 'activate') {
          await activateProfile(ctx, name, profile, target)
          break
        }
        if (action === 'rename') {
          const raw = await ctx.ui.dialog.prompt({ title: `Nuevo nombre del perfil ${name}`, placeholder: 'mi-perfil' })
          if (!raw) continue
          const next = String(raw).trim()
          if (!next) continue
          const targetName = renameTarget(name, next)
          if (!targetName) {
            ctx.ui.toast.show({
              title: 'FULL CHATGIPITI',
              message: `El perfil ya se llama ${name}; no se cambió nada.`,
              variant: 'success',
            })
            continue
          }
          // Renaming only relinks the saved file: no profile is applied, and the
          // configuration, agents and session stay exactly as they are.
          transferProfile(name, next)
          ctx.ui.toast.show({
            title: 'FULL CHATGIPITI',
            message: `Perfil ${name} renombrado a ${next}; el contenido del perfil, la configuración y los agentes activos no cambiaron.`,
            variant: 'success',
          })
          break
        }
        const setting = profile.agents[action]
        if (!setting) fail(`El perfil ${name} no define ${action}`)
        const field = await pick(ctx, `${name} · ${action}`, [
          { title: `Cambiar modelo: ${setting.model}`, value: 'model' },
          { title: `Cambiar esfuerzo: ${setting.variant}`, value: 'variant' },
        ])
        if (!field) continue
        if (field === 'variant') {
          let available = efforts
          if (usesCatalogVariants(profile, action)) {
            const { models } = await catalog(ctx)
            const entry = models.find((item) => `${item.providerID}/${item.id ?? item.modelID ?? item.model}` === setting.model)
            available = modelVariants(entry).filter((value) => efforts.includes(value))
            if (!available.length) fail(`El catálogo no confirma variantes para ${setting.model}`)
          }
          const effort = await pick(ctx, `Esfuerzo · ${action}`, available.map((value) => ({ title: value, value })))
          if (!effort) continue
          setting.variant = effort
          save(name, profile)
        } else if (field === 'model') {
          const { models } = await catalog(ctx)
          const choices = models.map((model) => {
            const id = model.id ?? model.modelID ?? model.model
            const title = model.name ?? id
            const provider = model.providerID
            if (!title || !provider || !id) return null
            if (usesCatalogVariants(profile, action) && !modelVariants(model).includes(setting.variant)) return null
            return { title: `${provider}/${id}`, value: `${provider}/${id}`, description: title === id ? undefined : title }
          }).filter(Boolean)
          if (!choices.length) fail('El catálogo de modelos está vacío o no se pudo resolver')
          const model = await pick(ctx, `Modelo · ${action}`, choices)
          if (!model) continue
          setting.model = model
          save(name, profile)
        }
      }
    } catch (error) {
      toastError(ctx, error)
    }
  }
}

async function subagents(ctx) {
  beginTeamView(ctx)
  let agents = []
  try {
    agents = (await catalog(ctx)).agents
  } catch (error) {
    toastError(ctx, error)
  }
  while (true) {
    const choice = await pick(ctx, 'FULL CHATGIPITI · Subagentes', Object.entries(purposes).filter(([name]) => agents.some((entry) => agentId(entry) === name)).map(([name, purpose]) => {
      const agent = agents.find((entry) => agentId(entry) === name)
      return { title: name, value: name, description: `${purpose} · ${modelString(agent) || 'modelo heredado'}` }
    }))
    if (!choice) return
    const agent = agents.find((entry) => agentId(entry) === choice)
    const { model, variant } = formatSubagentModel(modelString(agent))
    await ctx.ui.dialog.alert(subagentDetailAlert(choice, {
      purpose: purposes[choice],
      model,
      variant,
    }))
  }
}

function commands(ctx) {
  return {
    mode: 'global',
    commands: [
      {
        id: 'full-chatgipiti.team',
        title: 'FULL CHATGIPITI · Equipo de agentes',
        description: 'Crear, editar, activar y eliminar perfiles de tus agentes',
        group: 'FULL CHATGIPITI',
        palette: true,
        slash: { name: 'team' },
        run: () => profiles(ctx).catch((error) => toastError(ctx, error)),
      },
      {
        id: 'full-chatgipiti.subagents',
        title: 'FULL CHATGIPITI · Subagentes',
        description: 'Ver subagentes, modelos e invocación',
        group: 'FULL CHATGIPITI',
        palette: true,
        slash: { name: 'subagents' },
        run: () => subagents(ctx).catch((error) => toastError(ctx, error)),
      },
      {
        id: 'full-chatgipiti.memory',
        title: 'FULL CHATGIPITI · Memorias Engram',
        description: 'Ver memorias recientes del proyecto en Engram',
        group: 'FULL CHATGIPITI',
        palette: true,
        slash: { name: 'memory' },
        run: () => memories(ctx).catch((error) => toastError(ctx, error)),
      },
    ],
  }
}

export default Plugin.define({
  id: 'full-chatgipiti.cli',
  setup(ctx) {
    // keymap.layer() is owned by the calling Solid component. The slot render
    // only returns a child; layer() runs when that child mounts under Keymap.Provider.
    return ctx.ui.slot({
      append: 'app',
      render: () => jsx(KeymapLayer, { keymap: ctx.keymap, factory: () => commands(ctx) }),
    })
  },
})
