# ![Turnweave](../assets/turnweave.webp)

[English](../../README.md) · [Tiếng Việt](README.vi.md) · [简体中文](README.zh-CN.md) · [日本語](README.ja.md) · **한국어** · [Español](README.es.md) · [Português (BR)](README.pt-BR.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Türkçe](README.tr.md)

**Claude Code에서 시작한 작업을 Codex에서 이어 가고 결과를 Claude로 가져오세요.** 각 에이전트는 자체 세션, 플러그인, 인증 정보와 권한을 유지합니다. Turnweave는 다음 에이전트에 필요한 대화와 결정 사항을 전달합니다.

[1.0.0](https://github.com/huang-ml/turnweave/releases/tag/v1.0.0) · Claude Code · Codex · Grok · Antigravity · OpenCode

## 설치

Node.js 20 이상을 사용하세요. MCP 서버가 필요하면 CLI와 함께 `turnweave-mcp@1.0.0`도 설치하세요.

```bash
npm install --global turnweave@1.0.0
turnweave --version
```

## 소스에서 실행하기

macOS 또는 Linux에서 Git과 Node.js 20 이상을 준비하고 사용할 에이전트에 로그인하세요. 이미 저장소를 복제했다면 최상위 디렉터리에서 `npm ci`부터 실행하세요. `PATH` 설정은 현재 터미널에만 적용됩니다.

```bash
git clone https://github.com/huang-ml/turnweave.git
cd turnweave
npm ci --ignore-scripts
export PATH="$PWD/scripts:$PATH"
turnweave doctor
```

같은 터미널에서 처음 Claude Code를 실행한 프로젝트 디렉터리로 이동하세요. 최근에 업데이트된 세션부터 표시됩니다.

```bash
turnweave sessions claude
```

## 저장한 세션을 Codex에서 이어 가기

`UUID`를 전체 세션 ID로 바꾸세요. 미리보기는 대화 기록을 읽기만 하며 세션을 연결하거나 Codex를 실행하지 않습니다.

```bash
session_id='UUID'
turnweave handoff codex --from claude --session "$session_id" --no-import --dry-run
```

미리보기를 확인한 뒤 같은 디렉터리에서 다음 명령을 실행하세요. 커밋하지 않은 변경 사항도 Codex에 보입니다.

```bash
turnweave handoff codex --from claude --session "$session_id" --no-import && turnweave codex
```

- **`--no-import`** 길이가 제한된 프롬프트와 추출한 전체 텍스트의 경로를 Codex에 전달합니다. 처음 전환할 때 OpenAI 공식 가져오기 플러그인을 사용하려면 두 명령에서 이 옵션을 빼세요.
- **`--include-memory`** 이번에만 Claude 프로젝트의 `MEMORY.md`를 함께 전달합니다. 내용이 프로세스 인수, 로컬 체크포인트, 대상 에이전트의 서비스 제공업체에 보내는 요청에 포함될 수 있으므로 먼저 검토하세요.

## [프로젝트 지침](../site/project-context.md)

먼저 파일을 검토하세요. `--include-project`와 `--from claude`를 함께 사용하면 지침과 적용되는 규칙을 전달합니다. `--path`를 여러 번 지정할 수 있습니다. 최초 기본 가져오기에 이전 도구 출력이 포함될 수 있습니다. 텍스트만 전달하려면 `--no-import`를 사용하세요.

```bash
turnweave context scan claude
turnweave context diff claude codex --path src/main.ts
```

## 에이전트 안에서 전환하기

`turnweave doctor --fix`로 훅과 스킬을 확인하고 설치하세요. `turnweave claude`로 시작해 Claude Code에서 `/turnweave codex`를 입력하세요. Codex에서 `$turnweave claude`를 입력하면 돌아옵니다. 각 작업 레인에는 에이전트마다 세션 하나를 연결할 수 있습니다.

---

[안내서](../README.md) · [세션 전달](../site/handoffs.md) · [개인정보 보호](../site/privacy.md) · [문제 해결](../site/troubleshooting.md) · [기여하기](../DEVELOPMENT.md) · [MIT](../../LICENSE)
