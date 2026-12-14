# ![Turnweave](../assets/turnweave.webp)

[English](../../README.md) · [Tiếng Việt](README.vi.md) · [简体中文](README.zh-CN.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Español](README.es.md) · [Português (BR)](README.pt-BR.md) · **Français** · [Deutsch](README.de.md) · [Türkçe](README.tr.md)

**Poursuivez dans Codex une tâche commencée avec Claude Code, puis rapportez le résultat dans Claude.** Chaque agent conserve sa session, ses extensions, ses identifiants et ses permissions. Turnweave transmet la conversation et les décisions utiles à l’agent suivant.

[1.1.1](https://github.com/huang-ml/turnweave/releases/tag/v1.1.1) · Claude Code · Codex · Grok · Antigravity · OpenCode

## Installation

Connectez-vous à Codex pour reprendre une session Claude Code enregistrée. MCP est facultatif pour cette opération.

**macOS / Linux** · [Consulter le script d’installation](https://github.com/huang-ml/turnweave/blob/main/install.sh)

```bash
curl -fsSL https://raw.githubusercontent.com/huang-ml/turnweave/main/install.sh | bash
```

Le script installe la commande dans `~/.local/bin` sans `sudo` et télécharge si nécessaire une copie de Node.js réservée à Turnweave. Si le terminal ne trouve pas `turnweave`, suivez les instructions affichées pour `PATH`.

**Ou avec npm**

La CLI nécessite Node.js 18.18 ou une version ultérieure.

```bash
npm install --global turnweave@1.1.1
turnweave --version
```

## [Vérifier la configuration](../site/health-checks.md)

Ouvrez le répertoire du projet où vous avez lancé Claude Code. `doctor` vérifie les agents installés, l’état de connexion, les extensions et la lisibilité des sessions sans modifier vos réglages.

```bash
turnweave doctor
```

Repérez `claude->codex` sous `Available routes`. `CONFIGURED` indique que les vérifications locales ont réussi pour ce transfert. `turnweave doctor --deep` pose une vraie question à chaque agent disponible et peut consommer une partie de votre quota.

S’il manque une extension ou une compétence, `NOT CONFIGURED` peut s’afficher. Vous pouvez quand même prévisualiser une session enregistrée avec `--no-import --dry-run`.

## Sélection interactive d’une session

Exécutez cette commande dans le répertoire où vous avez démarré la session.

```bash
turnweave session
```

Lancez `turnweave session claude` pour afficher directement les sessions Claude Code. Appuyez sur `/` pour filtrer par ID, date ou lane et sur `r` pour actualiser. Au premier passage à Codex, `t` permet de choisir entre l’import de l’historique et l’envoi du texte seul si les deux options sont disponibles.

Avec ↑/↓ et Entrée, choisissez l’agent d’origine, la session puis l’agent avec lequel continuer. Appuyez sur `p` pour lire votre premier message, sur Échap pour revenir ou sur `q` pour quitter. La dernière validation lance l’agent.

## Reprendre une session dans Codex

Affichez les sessions Claude Code du projet, de la plus récemment mise à jour à la plus ancienne.

```bash
turnweave sessions claude
```

Remplacez `UUID` par l’identifiant complet de la session. L’aperçu lit la conversation sans associer les sessions ni lancer Codex.

```bash
session_id='UUID'
turnweave handoff codex --from claude --session "$session_id" --no-import --dry-run
```

Vérifiez l’aperçu, puis exécutez cette commande dans le même répertoire pour que Codex ait accès aux modifications en attente de commit.

```bash
turnweave handoff codex --from claude --session "$session_id" --no-import && turnweave codex
```

- **`--no-import`** lance Codex avec un message de taille limitée et le chemin du texte intégral extrait. Retirez cette option des deux commandes pour utiliser l’extension d’importation officielle d’OpenAI lors du premier transfert.
- **`--include-memory`** ajoute le fichier `MEMORY.md` du projet Claude à ce transfert uniquement. Relisez-le au préalable. Son contenu peut apparaître dans les arguments du processus, les points de contrôle locaux et les requêtes adressées au fournisseur de l’agent destinataire.

## [Consignes du projet](../site/project-context.md)

Vérifiez les fichiers avant de changer d’agent. Combinez `--include-project` et `--from claude` pour ajouter les consignes et règles applicables. Répétez `--path` pour chaque fichier. Le premier import natif peut inclure d’anciens résultats d’outils. Utilisez `--no-import` pour transmettre uniquement le texte.

```bash
turnweave context scan claude
turnweave context diff claude codex --path src/main.ts
```

## Changer d’agent en cours de session

Lancez `turnweave doctor --fix` pour examiner les hooks et les compétences avant leur installation. Démarrez `turnweave claude`, saisissez `/turnweave codex` dans Claude Code et utilisez `$turnweave claude` dans Codex pour revenir. Chaque fil de travail (lane) associe une session par agent.

## [Ai-je besoin de MCP ?](../site/mcp.md)

Le protocole MCP (Model Context Protocol) permet aux applications d’IA d’utiliser des outils externes. Avec le paquet facultatif `turnweave-mcp`, une application peut consulter les transferts en attente et lister les agents pris en charge. La recherche dans les textes enregistrés nécessite l’option `--allow-content`.

## Exécuter depuis les sources

Utilisez Git et Node.js 20 ou une version ultérieure sous macOS ou Linux et connectez-vous à vos agents. Si vous avez déjà cloné le dépôt, commencez par `npm ci --ignore-scripts` à sa racine. La modification de `PATH` se limite au terminal actuel.

```bash
git clone https://github.com/huang-ml/turnweave.git
cd turnweave
npm ci --ignore-scripts
export PATH="$PWD/scripts:$PATH"
turnweave --version
```

---

[Guides](../README.md) · [Transferts](../site/handoffs.md) · [Confidentialité](../site/privacy.md) · [Dépannage](../site/troubleshooting.md) · [Contribuer](../DEVELOPMENT.md) · [MIT](../../LICENSE)
