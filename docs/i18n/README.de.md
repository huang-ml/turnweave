# ![Turnweave](../assets/turnweave.webp)

[English](../../README.md) · [Tiếng Việt](README.vi.md) · [简体中文](README.zh-CN.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Español](README.es.md) · [Português (BR)](README.pt-BR.md) · [Français](README.fr.md) · **Deutsch** · [Türkçe](README.tr.md)

**Setze eine Aufgabe aus Claude Code in Codex fort und bringe das Ergebnis zurück zu Claude.** Jeder Agent behält seine eigene Sitzung, Plugins, Zugangsdaten und Berechtigungen. Turnweave übergibt den Gesprächsverlauf und die Entscheidungen, die der nächste Agent braucht.

[1.0.0](https://github.com/huang-ml/turnweave/releases/tag/v1.0.0) · Claude Code · Codex · Grok · Antigravity · OpenCode

## Installation

Verwende Node.js 20 oder neuer. Für den optionalen MCP-Server installiere zusätzlich zur CLI `turnweave-mcp@1.0.0`.

```bash
npm install --global turnweave@1.0.0
turnweave --version
```

## Aus dem Quellcode starten

Nutze Git und Node.js 20 oder neuer unter macOS oder Linux und melde dich bei deinen Agenten an. Wenn du das Repository bereits geklont hast, beginne im Stammverzeichnis mit `npm ci`. Die Änderung an `PATH` gilt nur für das aktuelle Terminal.

```bash
git clone https://github.com/huang-ml/turnweave.git
cd turnweave
npm ci --ignore-scripts
export PATH="$PWD/scripts:$PATH"
turnweave doctor
```

Wechsle im selben Terminal in das Projektverzeichnis, in dem du Claude Code gestartet hast. Die zuletzt aktualisierte Sitzung steht ganz oben.

```bash
turnweave sessions claude
```

## Eine Sitzung in Codex fortsetzen

Ersetze `UUID` durch die vollständige Sitzungs-ID. Die Vorschau liest den Gesprächsverlauf, ohne Sitzungen zu verknüpfen oder Codex zu starten.

```bash
session_id='UUID'
turnweave handoff codex --from claude --session "$session_id" --no-import --dry-run
```

Prüfe die Vorschau und führe den folgenden Befehl im selben Verzeichnis aus. So sieht Codex auch Änderungen, die du noch nicht eingecheckt hast.

```bash
turnweave handoff codex --from claude --session "$session_id" --no-import && turnweave codex
```

- **`--no-import`** startet Codex mit einem begrenzten Eingabetext und dem Pfad zum vollständig extrahierten Text. Entferne die Option aus beiden Befehlen, um beim ersten Wechsel das offizielle Import-Plugin von OpenAI zu nutzen.
- **`--include-memory`** übergibt die Datei `MEMORY.md` des Claude-Projekts nur bei diesem Wechsel. Prüfe den Inhalt vorher. Er kann in Prozessargumenten, lokalen Prüfpunkten und Anfragen an den Anbieter des Zielagenten erscheinen.

## [Projektanweisungen](../site/project-context.md)

Prüfe vor dem Wechsel die Dateien. Mit `--include-project` und `--from claude` überträgst du die Anweisungen und passenden Regeln. Wiederhole `--path` für jede Datei. Beim ersten nativen Import können ältere Werkzeugausgaben enthalten sein. Verwende `--no-import` für die reine Textübergabe.

```bash
turnweave context scan claude
turnweave context diff claude codex --path src/main.ts
```

## Direkt im Agenten wechseln

Prüfe und installiere die Hooks und Skills mit `turnweave doctor --fix`. Starte `turnweave claude` und gib in Claude Code `/turnweave codex` ein. Mit `$turnweave claude` kehrst du aus Codex zurück. Jede Arbeitslinie (Lane) verknüpft eine Sitzung pro Agent.

---

[Anleitungen](../README.md) · [Übergabe](../site/handoffs.md) · [Datenschutz](../site/privacy.md) · [Fehlerbehebung](../site/troubleshooting.md) · [Mitwirken](../DEVELOPMENT.md) · [MIT](../../LICENSE)
