# ![Turnweave](../assets/turnweave.webp)

[English](../../README.md) · [Tiếng Việt](README.vi.md) · [简体中文](README.zh-CN.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · **Español** · [Português (BR)](README.pt-BR.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Türkçe](README.tr.md)

**Continúa en Codex una tarea de Claude Code y vuelve a Claude con el resultado.** Cada agente conserva su sesión, complementos, credenciales y permisos. Turnweave transfiere la conversación y las decisiones que necesita el siguiente agente.

[1.0.0](https://github.com/huang-ml/turnweave/releases/tag/v1.0.0) · Claude Code · Codex · Grok · Antigravity · OpenCode

## Instalación

Usa Node.js 20 o superior. Si necesitas el servidor MCP opcional, instala `turnweave-mcp@1.0.0` junto con la CLI.

```bash
npm install --global turnweave@1.0.0
turnweave --version
```

## Ejecutar desde el código fuente

Usa Git y Node.js 20 o superior en macOS o Linux e inicia sesión en tus agentes. Si ya has clonado el repositorio, empieza con `npm ci` en su directorio raíz. El cambio de `PATH` solo afecta al terminal actual.

```bash
git clone https://github.com/huang-ml/turnweave.git
cd turnweave
npm ci --ignore-scripts
export PATH="$PWD/scripts:$PATH"
turnweave doctor
```

En el mismo terminal, entra en el directorio del proyecto donde abriste Claude Code. Las sesiones aparecen por fecha de actualización, de la más reciente a la más antigua.

```bash
turnweave sessions claude
```

## Retomar una sesión en Codex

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

---

[Guías](../README.md) · [Transferencias](../site/handoffs.md) · [Privacidad](../site/privacy.md) · [Solución de problemas](../site/troubleshooting.md) · [Contribuir](../DEVELOPMENT.md) · [MIT](../../LICENSE)
