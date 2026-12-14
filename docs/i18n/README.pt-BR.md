# ![Turnweave](../assets/turnweave.webp)

[English](../../README.md) · [Tiếng Việt](README.vi.md) · [简体中文](README.zh-CN.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Español](README.es.md) · **Português (BR)** · [Français](README.fr.md) · [Deutsch](README.de.md) · [Türkçe](README.tr.md)

**Continue no Codex uma tarefa iniciada no Claude Code e leve o resultado de volta ao Claude.** Cada agente mantém sua própria sessão, seus plugins, suas credenciais e permissões. O Turnweave transfere a conversa e as decisões necessárias para o próximo agente.

[1.0.0](https://github.com/huang-ml/turnweave/releases/tag/v1.0.0) · Claude Code · Codex · Grok · Antigravity · OpenCode

## Instalação

Use Node.js 20 ou superior. Para usar o servidor MCP opcional, instale `turnweave-mcp@1.0.0` junto com a CLI.

```bash
npm install --global turnweave@1.0.0
turnweave --version
```

## Executar a partir do código-fonte

Use o Git e o Node.js 20 ou superior no macOS ou Linux e faça login nos agentes que quiser usar. Se já clonou o repositório, comece com `npm ci` na raiz do projeto. A alteração do `PATH` vale apenas para o terminal atual.

```bash
git clone https://github.com/huang-ml/turnweave.git
cd turnweave
npm ci --ignore-scripts
export PATH="$PWD/scripts:$PATH"
turnweave doctor
```

No mesmo terminal, entre no diretório do projeto onde abriu o Claude Code. A lista começa pela sessão atualizada mais recentemente.

```bash
turnweave sessions claude
```

## Retomar uma sessão no Codex

Substitua `UUID` pelo ID completo da sessão. A prévia lê a conversa sem vincular sessões nem iniciar o Codex.

```bash
session_id='UUID'
turnweave handoff codex --from claude --session "$session_id" --no-import --dry-run
```

Confira a prévia e execute o comando abaixo no mesmo diretório para que o Codex veja as alterações que ainda não entraram em um commit.

```bash
turnweave handoff codex --from claude --session "$session_id" --no-import && turnweave codex
```

- **`--no-import`** inicia o Codex com uma mensagem de tamanho limitado e o caminho para o texto completo extraído. Remova a opção dos dois comandos para usar o plugin oficial de importação da OpenAI na primeira troca.
- **`--include-memory`** inclui o arquivo `MEMORY.md` do projeto do Claude apenas nesta transferência. Revise o arquivo antes. Seu conteúdo pode aparecer nos argumentos do processo, nos checkpoints locais e nas solicitações ao provedor do agente de destino.

## [Instruções do projeto](../site/project-context.md)

Revise os arquivos antes da troca. Use `--include-project` com `--from claude` para incluir instruções e regras aplicáveis. Repita `--path` para cada arquivo. A primeira importação nativa pode incluir resultados anteriores de ferramentas. Use `--no-import` para transferir apenas texto.

```bash
turnweave context scan claude
turnweave context diff claude codex --path src/main.ts
```

## Trocar de agente durante a conversa

Execute `turnweave doctor --fix` para revisar os hooks e as habilidades antes de instalar. Abra `turnweave claude`, digite `/turnweave codex` no Claude Code e use `$turnweave claude` no Codex para voltar. Cada linha de trabalho (lane) vincula uma sessão por agente.

---

[Guias](../README.md) · [Transferências](../site/handoffs.md) · [Privacidade](../site/privacy.md) · [Solução de problemas](../site/troubleshooting.md) · [Contribuir](../DEVELOPMENT.md) · [MIT](../../LICENSE)
