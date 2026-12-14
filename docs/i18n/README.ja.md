# ![Turnweave](../assets/turnweave.webp)

[English](../../README.md) · [Tiếng Việt](README.vi.md) · [简体中文](README.zh-CN.md) · **日本語** · [한국어](README.ko.md) · [Español](README.es.md) · [Português (BR)](README.pt-BR.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Türkçe](README.tr.md)

**Claude Code で始めた作業を Codex で続け、結果を Claude に持ち帰れます。** セッション、プラグイン、認証情報、権限はエージェントごとに独立しています。Turnweave は次のエージェントに必要な会話と決定事項を引き継ぎます。

[1.0.0](https://github.com/huang-ml/turnweave/releases/tag/v1.0.0) · Claude Code · Codex · Grok · Antigravity · OpenCode

## インストール

Node.js 20 以上を使用してください。MCP サーバーが必要な場合は、CLI と一緒に `turnweave-mcp@1.0.0` をインストールします。

```bash
npm install --global turnweave@1.0.0
turnweave --version
```

## ソースから実行する

macOS または Linux で Git と Node.js 20 以上を用意し、使うエージェントにログインします。すでにクローンしている場合は、リポジトリのルートで `npm ci` から始めてください。`PATH` の変更は現在のターミナルだけに適用されます。

```bash
git clone https://github.com/huang-ml/turnweave.git
cd turnweave
npm ci --ignore-scripts
export PATH="$PWD/scripts:$PATH"
turnweave doctor
```

同じターミナルで、Claude Code を起動したプロジェクトのディレクトリに移動します。最終更新が新しい順にセッションを表示します。

```bash
turnweave sessions claude
```

## 保存したセッションの続きを Codex で開く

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

---

[ガイド](../README.md) · [引き継ぎ](../site/handoffs.md) · [プライバシー](../site/privacy.md) · [トラブル対処](../site/troubleshooting.md) · [開発に参加](../DEVELOPMENT.md) · [MIT](../../LICENSE)
