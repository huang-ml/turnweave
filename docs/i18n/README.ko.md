# ![Turnweave](../assets/turnweave.webp)

[English](../../README.md) · [Tiếng Việt](README.vi.md) · [简体中文](README.zh-CN.md) · [日本語](README.ja.md) · **한국어** · [Español](README.es.md) · [Português (BR)](README.pt-BR.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Türkçe](README.tr.md)

**Claude Code에서 시작한 작업을 Codex에서 이어 가고 결과를 Claude로 가져오세요.** 각 에이전트는 자체 세션, 플러그인, 인증 정보와 권한을 유지합니다. Turnweave는 다음 에이전트에 필요한 대화와 결정 사항을 전달합니다.

[1.1.2](https://github.com/huang-ml/turnweave/releases/tag/v1.1.2) · Claude Code · Codex · Grok · Antigravity · OpenCode

## 설치

저장한 Claude Code 세션을 이어 가려면 Codex에 로그인하세요. 이 과정에는 MCP가 필요하지 않습니다.

**macOS / Linux** · [설치 스크립트 확인](https://github.com/huang-ml/turnweave/blob/main/install.sh)

```bash
curl -fsSL https://raw.githubusercontent.com/huang-ml/turnweave/main/install.sh | bash
```

`sudo` 없이 `~/.local/bin`에 설치합니다. 필요한 경우 Turnweave 전용 Node.js를 다운로드합니다. 터미널에서 `turnweave`를 찾을 수 없으면 설치 후 출력된 안내에 따라 `PATH`를 설정하세요.

**또는 npm 사용**

CLI를 사용하려면 Node.js 18.18 이상이 필요합니다.

```bash
npm install --global turnweave@1.1.2
turnweave --version
```

## [환경 확인하기](../site/health-checks.md)

Claude Code를 실행했던 프로젝트 디렉터리를 여세요. `doctor`는 설정을 변경하지 않고 설치된 에이전트, 로그인 상태, 플러그인과 세션 기록을 읽을 수 있는지 확인합니다.

```bash
turnweave doctor
```

`Available routes`에서 `claude->codex`를 찾으세요. `CONFIGURED`는 해당 경로가 로컬 검사를 통과했다는 뜻입니다. `turnweave doctor --deep`은 사용 가능한 각 에이전트에 실제 질문을 보내므로 사용량이 차감될 수 있습니다.

플러그인이나 스킬이 없으면 `NOT CONFIGURED`가 표시될 수 있습니다. 이 경우에도 `--no-import --dry-run`으로 저장한 세션을 미리 볼 수 있습니다.

## 대화형 세션 선택

세션을 시작한 디렉터리에서 다음 명령을 실행하세요.

```bash
turnweave session
```

`turnweave session claude`로 Claude Code 세션 목록을 바로 엽니다. `/`로 ID, 날짜, 레인을 검색하고 `r`로 새로 고칩니다. 처음 Codex로 전환할 때 두 방식이 모두 지원되면 `t`로 기록 가져오기와 텍스트만 보내기 중 하나를 선택할 수 있습니다.

↑/↓와 Enter로 기존 에이전트, 세션, 작업을 이어갈 에이전트를 차례로 선택하세요. `p`로 첫 사용자 메시지를 미리 보고 Esc로 돌아가거나 `q`로 종료할 수 있습니다. 마지막에 Enter를 누르면 에이전트가 실행됩니다.

## 저장한 세션을 Codex에서 이어 가기

프로젝트의 Claude Code 세션을 최근에 업데이트된 순서로 표시하세요.

```bash
turnweave sessions claude
```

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

## [MCP가 필요한가요?](../site/mcp.md)

Model Context Protocol(MCP)은 AI 앱이 외부 도구를 호출할 수 있게 해 주는 표준입니다. 선택 패키지인 `turnweave-mcp`를 설치하면 앱에서 대기 중인 인계 작업과 지원되는 에이전트 목록을 확인할 수 있습니다. 저장된 텍스트를 검색하려면 `--allow-content`를 활성화해야 합니다.

## 소스에서 실행하기

macOS 또는 Linux에서 Git과 Node.js 20 이상을 준비하고 사용할 에이전트에 로그인하세요. 이미 저장소를 복제했다면 최상위 디렉터리에서 `npm ci --ignore-scripts`부터 실행하세요. `PATH` 설정은 현재 터미널에만 적용됩니다.

```bash
git clone https://github.com/huang-ml/turnweave.git
cd turnweave
npm ci --ignore-scripts
export PATH="$PWD/scripts:$PATH"
turnweave --version
```

---

[안내서](../README.md) · [세션 전달](../site/handoffs.md) · [개인정보 보호](../site/privacy.md) · [문제 해결](../site/troubleshooting.md) · [기여하기](../DEVELOPMENT.md) · [MIT](../../LICENSE)
