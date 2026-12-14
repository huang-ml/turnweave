# ![Turnweave](../assets/turnweave.webp)

[English](../../README.md) · [Tiếng Việt](README.vi.md) · [简体中文](README.zh-CN.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Español](README.es.md) · [Português (BR)](README.pt-BR.md) · [Français](README.fr.md) · **Deutsch** · [Türkçe](README.tr.md)

**Setze eine Aufgabe aus Claude Code in Codex fort und bringe das Ergebnis zurück zu Claude.** Jeder Agent behält seine eigene Sitzung, Plugins, Zugangsdaten und Berechtigungen. Turnweave übergibt den Gesprächsverlauf und die Entscheidungen, die der nächste Agent braucht.

[1.1.1](https://github.com/huang-ml/turnweave/releases/tag/v1.1.1) · Claude Code · Codex · Grok · Antigravity · OpenCode

## Installation

Melde dich bei Codex an, um eine gespeicherte Claude-Code-Sitzung fortzusetzen. Dafür brauchst du kein MCP.

**macOS / Linux** · [Installationsskript ansehen](https://github.com/huang-ml/turnweave/blob/main/install.sh)

```bash
curl -fsSL https://raw.githubusercontent.com/huang-ml/turnweave/main/install.sh | bash
```

Das Skript installiert Turnweave ohne `sudo` in `~/.local/bin` und lädt bei Bedarf eine eigene Kopie von Node.js herunter. Falls die Shell `turnweave` nicht findet, folge den angezeigten Hinweisen zu `PATH`.

**Alternativ mit npm**

Die CLI benötigt Node.js ab Version 18.18.

```bash
npm install --global turnweave@1.1.1
turnweave --version
```

## [Einrichtung prüfen](../site/health-checks.md)

Öffne das Projektverzeichnis, in dem du Claude Code gestartet hast. `doctor` prüft die installierten Agenten, den Anmeldestatus, die Plugins und die Lesbarkeit der Sitzungsdateien, ohne deine Einstellungen zu ändern.

```bash
turnweave doctor
```

Suche unter `Available routes` nach `claude->codex`. `CONFIGURED` bedeutet, dass die lokalen Prüfungen für diesen Wechsel erfolgreich waren. `turnweave doctor --deep` stellt jedem verfügbaren Agenten eine echte Frage und kann dein Kontingent belasten.

Fehlt ein Plugin oder ein Skill, kann `NOT CONFIGURED` erscheinen. Mit `--no-import --dry-run` kannst du trotzdem eine Vorschau einer gespeicherten Sitzung anzeigen.

## Sitzung im Terminal auswählen

Führe diesen Befehl in dem Verzeichnis aus, in dem du die Sitzung begonnen hast.

```bash
turnweave session
```

Mit `turnweave session claude` gelangst du direkt zu den Claude-Code-Sitzungen. Mit `/` filterst du nach ID, Datum oder Lane, mit `r` aktualisierst du die Liste. Beim ersten Wechsel zu Codex kannst du mit `t` zwischen dem Import des Verlaufs und der reinen Textübergabe wechseln, sofern beides verfügbar ist.

Wähle mit ↑/↓ und der Eingabetaste den ursprünglichen Agenten, die Sitzung und den Agenten zum Fortfahren aus. Mit `p` siehst du deine erste Nachricht, mit Esc gehst du zurück und mit `q` verlässt du das Menü. Die letzte Bestätigung startet den Agenten.

## Eine Sitzung in Codex fortsetzen

Liste die Claude-Code-Sitzungen des Projekts auf. Die zuletzt aktualisierte Sitzung steht ganz oben.

```bash
turnweave sessions claude
```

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

## [Brauche ich MCP?](../site/mcp.md)

Über das Model Context Protocol (MCP) können KI-Anwendungen externe Werkzeuge aufrufen. Mit dem optionalen Paket `turnweave-mcp` kann eine Anwendung ausstehende Übergaben prüfen und unterstützte Agenten auflisten. Die Suche in gespeicherten Texten erfordert `--allow-content`.

## Aus dem Quellcode starten

Nutze Git und Node.js 20 oder neuer unter macOS oder Linux und melde dich bei deinen Agenten an. Wenn du das Repository bereits geklont hast, beginne im Stammverzeichnis mit `npm ci --ignore-scripts`. Die Änderung an `PATH` gilt nur für das aktuelle Terminal.

```bash
git clone https://github.com/huang-ml/turnweave.git
cd turnweave
npm ci --ignore-scripts
export PATH="$PWD/scripts:$PATH"
turnweave --version
```

---

[Anleitungen](../README.md) · [Übergabe](../site/handoffs.md) · [Datenschutz](../site/privacy.md) · [Fehlerbehebung](../site/troubleshooting.md) · [Mitwirken](../DEVELOPMENT.md) · [MIT](../../LICENSE)
