# ![Turnweave](../assets/turnweave.webp)

[English](../../README.md) · [Tiếng Việt](README.vi.md) · [简体中文](README.zh-CN.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Español](README.es.md) · **Português (BR)** · [Français](README.fr.md) · [Deutsch](README.de.md) · [Türkçe](README.tr.md)

**Continue no Codex uma tarefa iniciada no Claude Code e leve o resultado de volta ao Claude.** Cada agente mantém sua própria sessão, seus plugins, suas credenciais e permissões. O Turnweave transfere a conversa e as decisões necessárias para o próximo agente.

[1.1.1](https://github.com/huang-ml/turnweave/releases/tag/v1.1.1) · Claude Code · Codex · Grok · Antigravity · OpenCode

## Instalação

Faça login no Codex para retomar uma sessão salva do Claude Code. O MCP é opcional nesse fluxo.

**macOS / Linux** · [Ver o instalador](https://github.com/huang-ml/turnweave/blob/main/install.sh)

```bash
curl -fsSL https://raw.githubusercontent.com/huang-ml/turnweave/main/install.sh | bash
```

O script instala o comando em `~/.local/bin` sem `sudo` e baixa uma cópia do Node.js para uso exclusivo do Turnweave se necessário. Se o terminal não encontrar `turnweave`, siga as instruções sobre `PATH` exibidas pelo instalador.

**Ou use npm**

A CLI requer Node.js 18.18 ou superior.

```bash
npm install --global turnweave@1.1.1
turnweave --version
```

## [Verificar a configuração](../site/health-checks.md)

Abra o diretório do projeto onde iniciou o Claude Code. O comando `doctor` verifica os agentes instalados, o estado do login, os plugins e a leitura das sessões sem alterar suas configurações.

```bash
turnweave doctor
```

Procure `claude->codex` em `Available routes`. `CONFIGURED` indica que a rota passou nas verificações locais. O comando `turnweave doctor --deep` envia uma pergunta real a cada agente disponível e pode consumir parte da sua cota.

Se faltar um plugin ou uma habilidade, pode aparecer `NOT CONFIGURED`. Mesmo assim, você pode usar `--no-import --dry-run` para ver uma prévia da sessão salva.

## Seleção interativa de sessões

Execute este comando no diretório onde você iniciou a sessão.

```bash
turnweave session
```

Use `turnweave session claude` para ir direto às sessões do Claude Code. Pressione `/` para filtrar por ID, data ou lane e `r` para atualizar. Na primeira troca para o Codex, `t` alterna entre importar o histórico e enviar apenas o texto quando as duas opções estão disponíveis.

Use ↑/↓ e Enter para escolher o agente original, a sessão e o agente com o qual deseja continuar. Pressione `p` para ver sua primeira mensagem, Esc para voltar ou `q` para sair. A última confirmação com Enter inicia o agente.

## Retomar uma sessão no Codex

Liste as sessões do Claude Code no projeto, começando pela que foi atualizada mais recentemente.

```bash
turnweave sessions claude
```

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

## [Preciso do MCP?](../site/mcp.md)

O Model Context Protocol (MCP) permite que aplicativos de IA usem ferramentas externas. Com o pacote opcional `turnweave-mcp`, o aplicativo pode consultar transferências pendentes e listar os agentes compatíveis. Para pesquisar no texto salvo, ative `--allow-content`.

## Executar a partir do código-fonte

Use o Git e o Node.js 20 ou superior no macOS ou Linux e faça login nos agentes que quiser usar. Se já clonou o repositório, comece com `npm ci --ignore-scripts` na raiz do projeto. A alteração do `PATH` vale apenas para o terminal atual.

```bash
git clone https://github.com/huang-ml/turnweave.git
cd turnweave
npm ci --ignore-scripts
export PATH="$PWD/scripts:$PATH"
turnweave --version
```

---

[Guias](../README.md) · [Transferências](../site/handoffs.md) · [Privacidade](../site/privacy.md) · [Solução de problemas](../site/troubleshooting.md) · [Contribuir](../DEVELOPMENT.md) · [MIT](../../LICENSE)
