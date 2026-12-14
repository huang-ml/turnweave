# ![Turnweave](../assets/turnweave.webp)

[English](../../README.md) · [Tiếng Việt](README.vi.md) · **简体中文** · [日本語](README.ja.md) · [한국어](README.ko.md) · [Español](README.es.md) · [Português (BR)](README.pt-BR.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Türkçe](README.tr.md)

**在 Codex 中接着做 Claude Code 的任务，再把结果带回 Claude。** 每个智能体都有独立的会话、插件、凭据和权限。Turnweave 会传递下一个智能体需要的对话内容和决策。

[1.1.0](https://github.com/huang-ml/turnweave/releases/tag/v1.1.0) · Claude Code · Codex · Grok · Antigravity · OpenCode

## 安装

登录 Codex 即可接续已保存的 Claude Code 会话。此流程无需 MCP。

**macOS / Linux** · [查看安装脚本](https://github.com/huang-ml/turnweave/blob/main/install.sh)

```bash
curl -fsSL https://raw.githubusercontent.com/huang-ml/turnweave/main/install.sh | bash
```

安装脚本会将命令安装到 `~/.local/bin`，无需 `sudo`，并在需要时下载 Turnweave 专用的 Node.js。如果终端找不到 `turnweave`，请按安装脚本输出的提示设置 `PATH`。

**也可使用 npm**

CLI 需要 Node.js 18.18 或更高版本。

```bash
npm install --global turnweave@1.1.0
turnweave --version
```

## [检查环境](../site/health-checks.md)

打开最初启动 Claude Code 的项目目录。`doctor` 会检查已安装的智能体、登录状态、插件以及会话记录是否可读，并保留现有设置。

```bash
turnweave doctor
```

在 `Available routes` 中找到 `claude->codex`。`CONFIGURED` 表示该路径已通过本地检查。`turnweave doctor --deep` 会向每个可用的智能体发送真实提问，可能会消耗使用额度。

缺少插件或技能时，可能会显示 `NOT CONFIGURED`。此时仍可用 `--no-import --dry-run` 预览已保存的会话。

## 交互式选择会话

在最初启动会话的项目目录中运行以下命令。

```bash
turnweave session
```

运行 `turnweave session claude` 直接查看 Claude Code 会话。按 `/` 可按 ID、日期或 lane 筛选，按 `r` 刷新。首次切换到 Codex 时，如果两种方式均可用，按 `t` 可在导入历史记录和仅发送文本之间切换。

使用 ↑/↓ 和 Enter 依次选择原来的智能体、会话和要接手的智能体。按 `p` 预览你的第一条消息，按 Esc 返回，按 `q` 退出。最后一次按 Enter 会启动所选智能体。

## 在 Codex 中接续已有会话

列出项目中的 Claude Code 会话，最近更新的排在最前面。

```bash
turnweave sessions claude
```

将 `UUID` 替换为完整的会话 ID。预览会读取对话记录，无需绑定会话或启动 Codex。

```bash
session_id='UUID'
turnweave handoff codex --from claude --session "$session_id" --no-import --dry-run
```

确认预览后在同一目录运行以下命令，Codex 就能看到尚未提交的修改。

```bash
turnweave handoff codex --from claude --session "$session_id" --no-import && turnweave codex
```

- **`--no-import`** 用一段有长度限制的提示词启动 Codex，并提供完整提取文本的路径。若希望首次切换时使用 OpenAI 官方导入插件，请从两条命令中都去掉此选项。
- **`--include-memory`** 仅在本次交接中附上 Claude 项目的 `MEMORY.md`。请先检查文件，内容可能出现在进程参数、本地检查点和发给接收方模型服务商的请求中。

## [项目说明](../site/project-context.md)

先检查项目文件。搭配使用 `--include-project` 和 `--from claude` 可传递项目说明与匹配的规则。可重复使用 `--path`。首次原生导入可能包含历史工具输出。仅传递文本时请使用 `--no-import`。

```bash
turnweave context scan claude
turnweave context diff claude codex --path src/main.ts
```

## 在智能体内切换

运行 `turnweave doctor --fix`，确认要安装的钩子和技能。用 `turnweave claude` 启动，在 Claude Code 中输入 `/turnweave codex`，再在 Codex 中用 `$turnweave claude` 返回。每条工作线（lane）为每个智能体绑定一个会话。

## [需要 MCP 吗？](../site/mcp.md)

模型上下文协议（Model Context Protocol，MCP）是 AI 应用调用外部工具的标准。安装可选的 `turnweave-mcp` 后，应用可以查看待交接的任务和支持的智能体列表。只有启用 `--allow-content` 后，应用才能搜索已保存的文本。

## 从源码运行

在 macOS 或 Linux 上准备好 Git 和 Node.js 20 或更高版本，并登录要使用的智能体。如果已克隆仓库，请在仓库根目录从 `npm ci --ignore-scripts` 开始执行。`PATH` 设置仅对当前终端有效。

```bash
git clone https://github.com/huang-ml/turnweave.git
cd turnweave
npm ci --ignore-scripts
export PATH="$PWD/scripts:$PATH"
turnweave --version
```

---

[指南](../README.md) · [会话交接](../site/handoffs.md) · [隐私](../site/privacy.md) · [故障排查](../site/troubleshooting.md) · [参与开发](../DEVELOPMENT.md) · [MIT](../../LICENSE)
