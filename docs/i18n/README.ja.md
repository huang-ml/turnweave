# ![Turnweave](../assets/turnweave.webp)

[English](../../README.md) · [Tiếng Việt](README.vi.md) · [简体中文](README.zh-CN.md) · **日本語** · [한국어](README.ko.md) · [Español](README.es.md) · [Português (BR)](README.pt-BR.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Türkçe](README.tr.md)

**Claude Code で始めた作業を Codex で続け、結果を Claude に持ち帰れます。** セッション、プラグイン、認証情報、権限はエージェントごとに独立しています。Turnweave は次のエージェントに必要な会話と決定事項を引き継ぎます。

[1.1.0](https://github.com/huang-ml/turnweave/releases/tag/v1.1.0) · Claude Code · Codex · Grok · Antigravity · OpenCode

## インストール

保存済みの Claude Code セッションを引き継ぐには、Codex にログインしてください。この手順では MCP は不要です。

**macOS / Linux** · [インストールスクリプトを確認](https://github.com/huang-ml/turnweave/blob/main/install.sh)

```bash
curl -fsSL https://raw.githubusercontent.com/huang-ml/turnweave/main/install.sh | bash
```

`sudo` を使わずに `~/.local/bin` にインストールします。必要に応じて Turnweave 専用の Node.js をダウンロードします。`turnweave` が見つからない場合は、表示された手順に従って `PATH` を設定してください。

**npm を使う場合**

CLI には Node.js 18.18 以上が必要です。

```bash
npm install --global turnweave@1.1.0
turnweave --version
```

## [環境を確認する](../site/health-checks.md)

Claude Code を起動したプロジェクトのディレクトリを開きます。`doctor` は設定を変更せずに、インストール済みのエージェント、ログイン状態、プラグイン、セッション履歴を読み取れるかどうかを確認します。

```bash
turnweave doctor
```

`Available routes` の `claude->codex` を確認します。`CONFIGURED` は、この経路がローカルのチェックに合格したことを示します。`turnweave doctor --deep` は利用可能な各エージェントに実際に質問を送るため、利用枠を消費する場合があります。

プラグインやスキルがない場合は `NOT CONFIGURED` と表示されることがあります。その場合でも `--no-import --dry-run` で保存済みのセッションをプレビューできます。

## 対話メニューでセッションを選ぶ

セッションを開始したディレクトリで次のコマンドを実行します。

```bash
turnweave session
```

`turnweave session claude` で Claude Code のセッション一覧を直接開けます。`/` で ID・日付・レーンを絞り込み、`r` で更新します。初めて Codex に切り替えるとき、両方の方法が使える場合は `t` で履歴のインポートとテキストのみの送信を切り替えられます。

↑/↓ と Enter で、元のエージェント、セッション、作業を続けるエージェントの順に選びます。`p` で最初のユーザーメッセージを確認し、Esc で戻り、`q` で終了できます。最後に Enter を押すとエージェントが起動します。

## 保存したセッションの続きを Codex で開く

プロジェクトの Claude Code セッションを最終更新が新しい順に表示します。

```bash
turnweave sessions claude
```

`UUID` を省略していないセッション ID に置き換えます。プレビューでは会話履歴を読み取るだけで、セッションの紐付けや Codex の起動は行いません。

```bash
session_id='UUID'
turnweave handoff codex --from claude --session "$session_id" --no-import --dry-run
```

プレビューを確認したら、同じディレクトリで次のコマンドを実行します。コミット前の変更も Codex から見えます。

```bash
turnweave handoff codex --from claude --session "$session_id" --no-import && turnweave codex
```

- **`--no-import`** 長さを制限したプロンプトと、抽出した全文の保存先を Codex に渡します。初回に OpenAI 公式のインポートプラグインを使う場合は、両方のコマンドからこのオプションを外します。
- **`--include-memory`** 今回に限り Claude プロジェクトの `MEMORY.md` を追加します。内容がプロセス引数、ローカルのチェックポイント、引き継ぎ先のプロバイダーへのリクエストに含まれる場合があるため、事前に確認してください。

## [プロジェクトの指示](../site/project-context.md)

事前にファイルを確認してください。`--include-project` と `--from claude` で指示と該当するルールを渡せます。`--path` は複数指定できます。初回のネイティブインポートには過去のツール出力が含まれる場合があります。テキストだけを渡すには `--no-import` を使います。

```bash
turnweave context scan claude
turnweave context diff claude codex --path src/main.ts
```

## エージェント内で切り替える

`turnweave doctor --fix` でフックとスキルを確認してインストールします。`turnweave claude` で起動し、Claude Code で `/turnweave codex` と入力します。Codex から戻るには `$turnweave claude` を使います。各レーンにはエージェントごとにセッションを一つ紐付けられます。

## [MCP は必要ですか？](../site/mcp.md)

Model Context Protocol（MCP）は、AI アプリが外部ツールを呼び出すための標準規格です。オプションの `turnweave-mcp` を導入すると、アプリから保留中の引き継ぎや対応エージェントの一覧を確認できます。保存されたテキストを検索するには `--allow-content` が必要です。

## ソースから実行する

macOS または Linux で Git と Node.js 20 以上を用意し、使うエージェントにログインします。すでにクローンしている場合は、リポジトリのルートで `npm ci --ignore-scripts` から始めてください。`PATH` の変更は現在のターミナルだけに適用されます。

```bash
git clone https://github.com/huang-ml/turnweave.git
cd turnweave
npm ci --ignore-scripts
export PATH="$PWD/scripts:$PATH"
turnweave --version
```

---

[ガイド](../README.md) · [引き継ぎ](../site/handoffs.md) · [プライバシー](../site/privacy.md) · [トラブル対処](../site/troubleshooting.md) · [開発に参加](../DEVELOPMENT.md) · [MIT](../../LICENSE)
