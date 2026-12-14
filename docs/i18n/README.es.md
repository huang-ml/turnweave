# ![Turnweave](../assets/turnweave.webp)

[English](../../README.md) · [Tiếng Việt](README.vi.md) · [简体中文](README.zh-CN.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · **Español** · [Português (BR)](README.pt-BR.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Türkçe](README.tr.md)

**Continúa en Codex una tarea de Claude Code y vuelve a Claude con el resultado.** Cada agente conserva su sesión, complementos, credenciales y permisos. Turnweave transfiere la conversación y las decisiones que necesita el siguiente agente.

[1.1.1](https://github.com/huang-ml/turnweave/releases/tag/v1.1.1) · Claude Code · Codex · Grok · Antigravity · OpenCode

## Instalación

Inicia sesión en Codex para retomar una sesión guardada de Claude Code. Para ello puedes prescindir de MCP.

**macOS / Linux** · [Revisar el instalador](https://github.com/huang-ml/turnweave/blob/main/install.sh)

```bash
curl -fsSL https://raw.githubusercontent.com/huang-ml/turnweave/main/install.sh | bash
```

El instalador coloca el comando en `~/.local/bin` sin usar `sudo` y descarga una copia privada de Node.js si hace falta. Si la terminal no encuentra `turnweave`, sigue las indicaciones sobre `PATH` que muestra el instalador.

**O usa npm**

La CLI requiere Node.js 18.18 o posterior.

```bash
npm install --global turnweave@1.1.1
turnweave --version
```

## [Comprobar la configuración](../site/health-checks.md)

Abre el directorio del proyecto donde iniciaste Claude Code. `doctor` comprueba los agentes instalados, el estado de autenticación, los plugins y la lectura de las sesiones sin modificar tu configuración.

```bash
turnweave doctor
```

Busca `claude->codex` en `Available routes`. `CONFIGURED` indica que se superaron las comprobaciones locales para esa ruta. `turnweave doctor --deep` envía una pregunta real a cada agente disponible y puede consumir parte de tu cuota.

Si falta un plugin o una habilidad, puede aparecer `NOT CONFIGURED`. Aun así, puedes obtener una vista previa de una sesión guardada con `--no-import --dry-run`.

## Selector interactivo de sesiones

Ejecuta este comando en el directorio donde iniciaste la sesión.

```bash
turnweave session
```

Usa `turnweave session claude` para ver directamente las sesiones de Claude Code. Pulsa `/` para filtrar por ID, fecha o lane y `r` para actualizar. La primera vez que cambies a Codex, `t` alterna entre importar el historial y enviar solo texto si ambas opciones están disponibles.

Usa ↑/↓ y Enter para elegir el agente de origen, la sesión y el agente con el que quieres continuar. Pulsa `p` para ver tu primer mensaje, Esc para volver o `q` para salir. La última pulsación de Enter abre el agente.

## Retomar una sesión en Codex

Lista las sesiones de Claude Code del proyecto, empezando por la que se actualizó más recientemente.

```bash
turnweave sessions claude
```

Sustituye `UUID` por el identificador completo de la sesión. La vista previa lee la conversación sin vincular sesiones ni abrir Codex.

```bash
session_id='UUID'
turnweave handoff codex --from claude --session "$session_id" --no-import --dry-run
```

Revisa la vista previa y ejecuta el siguiente comando en el mismo directorio para que Codex vea los cambios pendientes de commit.

```bash
turnweave handoff codex --from claude --session "$session_id" --no-import && turnweave codex
```

- **`--no-import`** inicia Codex con un mensaje de tamaño limitado y la ruta al texto completo extraído. Quita esta opción de ambos comandos para usar el complemento oficial de importación de OpenAI en el primer cambio.
- **`--include-memory`** añade el archivo `MEMORY.md` del proyecto de Claude solo en esta transferencia. Revísalo antes. Su contenido puede aparecer en los argumentos del proceso, en los puntos de control locales y en las solicitudes al proveedor del agente de destino.

## [Instrucciones del proyecto](../site/project-context.md)

Revisa los archivos antes del cambio. Usa `--include-project` con `--from claude` para añadir las instrucciones y reglas aplicables. Repite `--path` para cada archivo. La primera importación nativa puede incluir resultados anteriores de herramientas. Usa `--no-import` para transferir solo texto.

```bash
turnweave context scan claude
turnweave context diff claude codex --path src/main.ts
```

## Cambiar desde un agente

Ejecuta `turnweave doctor --fix` para revisar los hooks y las habilidades antes de instalarlos. Abre `turnweave claude`, escribe `/turnweave codex` en Claude Code y usa `$turnweave claude` en Codex para volver. Cada línea de trabajo (lane) vincula una sesión por agente.

## [¿Necesito MCP?](../site/mcp.md)

Model Context Protocol (MCP) permite que las aplicaciones de IA usen herramientas externas. Con el paquete opcional `turnweave-mcp`, una aplicación puede consultar las transferencias pendientes y enumerar los agentes compatibles. Para buscar en el texto guardado hay que activar `--allow-content`.

## Ejecutar desde el código fuente

Usa Git y Node.js 20 o superior en macOS o Linux e inicia sesión en tus agentes. Si ya has clonado el repositorio, empieza con `npm ci --ignore-scripts` en su directorio raíz. El cambio de `PATH` solo afecta al terminal actual.

```bash
git clone https://github.com/huang-ml/turnweave.git
cd turnweave
npm ci --ignore-scripts
export PATH="$PWD/scripts:$PATH"
turnweave --version
```

---

[Guías](../README.md) · [Transferencias](../site/handoffs.md) · [Privacidad](../site/privacy.md) · [Solución de problemas](../site/troubleshooting.md) · [Contribuir](../DEVELOPMENT.md) · [MIT](../../LICENSE)
