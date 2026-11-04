# Equipo OH-MY-OPENCODE-SLIM para /team

Adaptación de roles y flujo de [oh-my-opencode-slim](https://github.com/alvinunreal/oh-my-opencode-slim), commit `fbd9de5694c3fdde0138d79e6f465d83d45cf3d6`; licencia MIT completa en [LICENSE](LICENSE). No instala ese plugin ni reproduce sus herramientas exclusivas.

En `/team`, elegí `OH-MY-OPENCODE-SLIM`, editá modelos/esfuerzos si corresponde y seleccioná **Activar perfil**. La configuración se recarga automáticamente; `/reload` fuerza una recarga. El cambio de agente predeterminado se aplica a futuras sesiones: una sesión existente conserva su selección de agente y modelo. `/subagents` muestra los especialistas registrados; pedí al agente principal que use uno por nombre.

Explorer investiga; Oracle asesora; Designer y Fixer implementan; Observer es opcional y requiere visión, no confirmada por esta instalación. Para Council el orquestador consulta a alpha y beta por separado y pasa sus respuestas completas y fallos a Council, que no tiene herramientas. Los modelos predeterminados de alpha y beta son diferentes, pero eso no garantiza diversidad de criterio; si se configuran iguales debe informarse.

Los cinco asesores de solo lectura navegan con `glob` y `read` en archivos permitidos. No pueden usar `grep`: su permiso evalúa la expresión de búsqueda y no el archivo buscado, por lo que podría revelar contenido sensible incluso con un filtro de ruta. Tampoco tienen shell, `execute` ni herramientas MCP como alternativa. Se deniega la lectura directa de `.env*` y `opencode.json*`; estas reglas no sustituyen una política general para todos los archivos sensibles posibles.

Para volver, activá el perfil `FULL-CHATGIPITI` en `/team`; restaura el agente predeterminado legacy y los modelos de ese perfil sin cambiar los agentes Slim. La activación modifica los archivos Markdown correspondientes y `opencode.jsonc`; preservá una copia segura de tu configuración antes de cambios manuales. Un lock de activación impide escrituras simultáneas; si un proceso se interrumpe abruptamente y queda `full-chatgipiti-profiles/.team-activation.lock`, verificá primero que no haya una activación en curso antes de quitar ese directorio vacío.
