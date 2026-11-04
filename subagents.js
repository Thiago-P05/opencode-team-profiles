export const purposes = {
  explore: 'Investigar el código; no divide el trabajo',
  builder: 'Implementar una tarea delegada',
  judge: 'Revisar el resultado',
  designer: 'Diseñar, implementar y revisar UI/UX de GO en el alcance delegado; no toca backend',
  'slim-explorer': 'Investigar código y documentación externa',
  'slim-oracle': 'Asesorar en arquitectura, revisión y depuración difícil',
  'slim-designer': 'Diseñar e implementar UI/UX',
  'slim-fixer': 'Implementar cambios acotados',
  'slim-council': 'Sintetizar respuestas completas de consejeros, sin herramientas',
  'slim-observer': 'Analizar imágenes y PDF; requiere modelo con visión',
  'slim-councillor-alpha': 'Analizar independientemente como consejero alpha',
  'slim-councillor-beta': 'Analizar independientemente como consejero beta',
}

export function formatSubagentModel(raw) {
  const value = typeof raw === 'string' ? raw : ''
  const hash = value.lastIndexOf('#')
  const model = hash > 0 ? value.slice(0, hash) : (value || 'heredado')
  const variant = hash > 0 ? value.slice(hash + 1) : 'heredado'
  return { model, variant }
}

export function subagentDetailAlert(name, input) {
  const purpose = input?.purpose ?? purposes[name] ?? ''
  const model = input?.model ?? 'heredado'
  const variant = input?.variant ?? 'heredado'
  return {
    title: name,
    message: [
      purpose,
      `Modelo: ${model}`,
      `Esfuerzo: ${variant}`,
      `Invocación: pedí al agente principal que use el subagente ${name}. Este menú solo informa; no lanza el subagente.`,
    ].join('\n'),
  }
}
