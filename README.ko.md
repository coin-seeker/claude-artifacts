[English](README.md) | 한국어

# claude-artifacts

`claude-artifacts`는 3D 모델, 슬라이드, 문서, 스프레드시트, 디자인 등 Claude 아티팩트를 만들고 수정하고 내려받는 MCP 서버이자 CLI입니다. 전용 Google Chrome 프로필, Chrome DevTools Protocol(CDP), `playwright-core`를 통해 [claude.ai의 아티팩트](https://claude.ai/artifacts)를 조작합니다. 본인의 claude.ai 계정으로 로그인하세요. 생성 작업은 해당 계정의 사용량에 반영됩니다.

**비공식 프로젝트입니다.** Anthropic과 제휴 관계가 없으며 Anthropic의 보증을 받지 않습니다. 실제 웹 앱의 화면이 바뀌면 자동화가 작동하지 않을 수 있습니다. Anthropic의 약관을 준수하고 본인의 책임하에 사용하세요.

## 주요 기능

- 아티팩트를 만들고 후속 프롬프트로 수정하거나 여러 시안을 동시에 생성합니다.
- `3d`, `slides`, `doc`, `sheet`, `data`, `whiteboard`, `design`(기본값) 중 유형을 선택하세요. Design에만 `designSystem`과 `withoutDesignSystem: true` 중 하나를 반드시 지정해야 합니다.
- `wait: false`로 요청한 뒤 `artifact_check`로 진행 상황을 조회하면 도구 호출을 계속 열어 둘 필요가 없습니다.
- 파일을 로컬에 내려받아 변경 이력을 보관하거나 헤드리스 모드로 PNG 미리보기를 만듭니다. [미리보기와 다운로드](docs/preview-and-pull.md)를 참고하세요.
- 디자인 시스템 패키지를 동기화하고 SHA-256으로 내용을 검증합니다.
- 새 작업에 사용할 계정을 남은 사용량에 따라 자동으로 선택하거나 직접 지정할 수 있습니다.
- MCP 클라이언트 없이도 CLI로 주요 작업을 실행할 수 있습니다.

## 지원하는 아티팩트

| `type` | 만드는 것 | 기본 내보내기 형식 |
|---|---|---|
| `3d` | 3D 모델 | STL, 3MF, STEP |
| `slides` | 프레젠테이션 | PPTX, PDF |
| `doc` | 문서 | Markdown, DOCX |
| `sheet` | 스프레드시트 | 활성 시트 CSV(UTF-8 BOM 포함), XLSX |
| `design`(기본값) | 웹·앱 디자인 | 없음. `artifact_pull`로 프로젝트 파일을 내려받습니다. |
| `data`, `whiteboard` | 데이터 아티팩트, 화이트보드(실제 생성은 미검증) | 없음 |

Claude는 3D 모델의 GLB 내보내기를 제공하지 않습니다. 문서와 시트에는 프로젝트 파일이 없으므로 `artifact_iterate`에 프롬프트를 보내 수정하세요.

## 요구 사항

- Node.js 22 이상, Git, Bun(`bun.lock` 포함, 권장) 또는 npm이 필요합니다.
- Google Chrome과 [아티팩트](https://claude.ai/artifacts)를 사용할 수 있는 claude.ai 계정이 필요합니다.
- macOS에서 테스트했습니다. Chrome 기본 경로는 `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`입니다.
- Linux에서는 `CLAUDE_DESIGN_CHROME`에 Chrome 실행 파일 경로를 지정하세요. 디자인 시스템 동기화와 ZIP 다운로드에는 `/usr/bin/zip`이 필요합니다. Windows에서는 테스트하지 않았습니다.

## AI 에이전트로 설치하기

Claude Code, Codex, OpenCode, Cursor 등 코딩 에이전트에 아래 문구를 붙여 넣으세요. [설치 가이드](docs/llm-install.md)에 따라 로그인은 본인이 직접 진행합니다.

```text
다음 가이드를 순서대로 따라 claude-artifacts MCP 서버를 설치해 주세요.
https://raw.githubusercontent.com/coin-seeker/claude-artifacts/main/docs/llm-install.md
가이드에서 사람이 직접 해야 한다고 표시한 단계(claude.ai 로그인)에 들어가기 전에 제게 먼저 물어보세요.
```

## 직접 설치하기

```bash
git clone https://github.com/coin-seeker/claude-artifacts.git ~/.local/share/mcp-servers/claude-artifacts
cd ~/.local/share/mcp-servers/claude-artifacts
bun install --frozen-lockfile
pwd -P
```

npm을 사용한다면 Bun 명령 대신 `npm install`을 실행하세요. `playwright-core`는 브라우저를 다운로드하지 않습니다.

`DIR="$(pwd -P)"`를 설정하고 [설치 가이드 4단계의 브라우저 없는 동작 검사](docs/llm-install.md)를 실행하세요. `claude-artifacts: 19 tools`가 나오면 아래 설명에 따라 클라이언트에 서버를 등록하고 로그인하세요.

## 클라이언트 설정

`/ABS/PATH/claude-artifacts`를 `pwd -P`로 확인한 절대 경로로 바꾸세요. 기존 설정에 항목을 추가한 뒤 클라이언트를 다시 시작하세요. Chrome 경로가 기본값과 다르면 [설치 가이드](docs/llm-install.md) 5단계를 참고하세요.

### Claude Code

```bash
claude mcp add --scope user --transport stdio claude-artifacts -- node /ABS/PATH/claude-artifacts/src/server.mjs
claude mcp list
```

### Codex CLI

`~/.codex/config.toml`:

```toml
[mcp_servers.claude-artifacts]
command = "node"
args = ["/ABS/PATH/claude-artifacts/src/server.mjs"]
startup_timeout_sec = 30
tool_timeout_sec = 360
```

### OpenCode

`opencode --version`으로 버전을 확인하세요. `~/.config/opencode/opencode.json` 또는 `opencode.jsonc`에 아래 형식 중 하나만 사용하세요.

V2(`mcp.servers`): 기본 실행 제한 시간은 12시간입니다. 아래 예시는 6분으로 설정합니다.

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "servers": {
      "claude-artifacts": {
        "type": "local",
        "command": ["node", "/ABS/PATH/claude-artifacts/src/server.mjs"],
        "timeout": { "execution": 360000 }
      }
    }
  }
}
```

V1(이전 형식 `mcp.<name>`):

```json
{ "mcp": { "claude-artifacts": { "type": "local", "command": ["node", "/ABS/PATH/claude-artifacts/src/server.mjs"], "enabled": true, "timeout": 360000 } } }
```

### Cursor

`~/.cursor/mcp.json`:

```json
{ "mcpServers": { "claude-artifacts": { "type": "stdio", "command": "node", "args": ["/ABS/PATH/claude-artifacts/src/server.mjs"] } } }
```

### Claude Desktop

macOS에서 `~/Library/Application Support/Claude/claude_desktop_config.json`을 열거나 Settings > Developer > Edit Config를 선택하세요.

```json
{ "mcpServers": { "claude-artifacts": { "command": "node", "args": ["/ABS/PATH/claude-artifacts/src/server.mjs"] } } }
```

앱이 Node.js를 찾지 못하면 `node`를 `which node`로 확인한 절대 경로로 바꾸세요. 앱을 완전히 종료한 뒤 다시 실행하세요.

### 도구 호출 제한 시간

도구 호출당 최소 360초를 허용하세요. `artifact_login`은 로그인을 최대 290초까지 기다리며, `artifact_check`의 `waitSec`에는 최대 240초를 지정할 수 있습니다. 생성, 다운로드, 미리보기에도 60초 이상 걸릴 수 있습니다. 대부분의 클라이언트는 서버 시작 제한 시간을 별도로 설정합니다.

| 클라이언트 | 도구 호출 제한 시간 설정 | 기본값 | 할 일 |
|---|---|---|---|
| Claude Code | `MCP_TOOL_TIMEOUT`(밀리초). `claude` 프로세스의 환경 변수나 `~/.claude/settings.json`의 `env`에 지정 | 100,000,000밀리초 | 직접 낮추지 않았다면 그대로 두세요. 바꿨다면 `360000` 이상으로 설정하세요. |
| Codex CLI | 서버별 `tool_timeout_sec`(초) | 60초 | `tool_timeout_sec = 360`으로 설정하세요. |
| OpenCode V2 | 서버별 `timeout.execution` 또는 `mcp.timeout.execution`(밀리초) | 12시간 | 직접 낮추지 않았다면 그대로 두세요. |
| OpenCode V1 | 서버별 `timeout` 또는 `experimental.mcp_timeout`(밀리초) | 60,000밀리초 | `"timeout": 360000`으로 설정하세요. |
| Cursor | 공식 문서에 설정이 없음 | - | - |
| Claude Desktop | 공식 문서에 설정이 없음 | - | - |

## 처음 로그인하기

저장소에서 다음 명령을 실행하거나 클라이언트에서 `artifact_login`을 호출하세요.

```bash
node src/server.mjs login
```

전용 프로필이 로그아웃 상태일 때만 Chrome 창이 열립니다. 본인이 직접 claude.ai에 로그인하세요. 이후 서버는 기본적으로 같은 프로필을 헤드리스 모드에서 다시 사용합니다. 다른 계정을 추가하려면 `artifact_login({"account":"<name>"})`을 호출하세요.

**AI 에이전트는 로그인 정보나 인증 코드를 입력하거나, 쿠키를 읽거나, Chrome 프로필 디렉터리를 열어서는 안 됩니다.**

## 도구

| 도구 | 용도 |
|---|---|
| `artifact_types` | 유형 키, 제목, 슬러그와 생성 가능 여부를 확인합니다. |
| `artifact_login` | 필요할 때 로그인 창을 열고 계정 이메일의 일부를 가려 표시합니다. |
| `artifact_accounts` | 로그인 상태, 사용 한도, 사용이 제한된 계정과 추천 계정을 확인합니다. |
| `artifact_list` | 전체 목록 또는 `type`으로 지정한 유형과 파일 통계를 조회합니다. |
| `artifact_create` | 새 아티팩트를 만들거나 계정·유형·이름이 같은 기존 아티팩트를 사용합니다. |
| `artifact_variants` | 여러 시안을 비동기로 요청하며 동시에 최대 3개까지 생성합니다. |
| `artifact_iterate` | 문서와 시트를 포함한 기존 아티팩트에 후속 프롬프트를 보냅니다. |
| `artifact_pull` | 프로젝트 ID나 이름으로 원본 파일과 내보낸 파일을 내려받습니다. |
| `artifact_preview` | HTML 페이지 전체나 선택한 영역을 PNG로 렌더링합니다. |
| `artifact_get` | 아티팩트의 파일 하나를 읽습니다. |
| `artifact_status` | 대화 요약과 마지막으로 발언한 주체의 역할을 조회합니다. |
| `artifact_check` | 생성 진행 상황과 사용자 입력이 필요한지 확인합니다. |
| `artifact_answer` | 대기 중인 `AskUserQuestion`에 답해 같은 턴을 이어갑니다. 실제 서비스에서는 chat만 검증했고 Cowork는 미검증입니다. |
| `artifact_edit` | 지정한 문자열을 파일에서 수정하고 결과를 검증합니다. 요금제 사용량에 반영됩니다. |
| `artifact_delete` | 원격 아티팩트를 삭제합니다. 사용자의 명시적인 요청과 `confirm: true`가 필요합니다. |
| `design_system_sync` | 패키지를 동기화하고 검증합니다. `verifyOnly: true`를 지정하면 검증만 합니다. |
| `design_system_list` | 계정의 디자인 시스템 목록을 조회합니다. |
| `artifact_history` | claude.ai에서 직접 입력한 내용까지 포함해 프롬프트별 내역과 비용을 확인합니다. |
| `artifact_usage` | 계정별로 오늘 아티팩트를 게시한 횟수와 남은 횟수를 확인합니다. |

### 일반적인 작업 순서

1. `artifact_create`에 `{"type":"3d","prompt":"40 mm 정육면체를 만들어 줘","wait":false}`를 전달합니다. 응답의 `projectId`를 보관하세요.
2. 상태가 `generating`인 동안 해당 ID로 `artifact_check`를 호출합니다. `AskUserQuestion`이 나오면 사용자에게 `requiresAction[].questions`를 보여 주고 `artifact_answer`로 답변을 보냅니다. 확인 시간이 초과되면 다시 보내기 전에 상태를 조회하세요.
3. `done`이 되면 `artifact_pull`을 호출해 `files`, `exportedFiles`, `exportErrors`를 각각 확인합니다.
4. 같은 ID와 `wait: false`를 지정해 `artifact_iterate`로 수정 요청을 보내고 진행 상황을 다시 확인합니다.

[기본 내보내기](#지원하는-아티팩트)를 생략하려면 `exports: false`, 형식을 선택하려면 `exports: ["stl"]`을 지정하세요. [참조 문서](docs/reference.md)에서 리비전과 호환 별칭을 확인할 수 있습니다.

## CLI

저장소에서 다음 명령을 실행하세요. `<projectId>`는 실제 ID로 바꾸세요. `answer`는 대기 중인 질문이 있을 때만 `check`에서 받은 질문 원문으로 실행합니다.

```bash
node src/server.mjs types
node src/server.mjs list --type 3d --details
node src/server.mjs create "40 mm 정육면체를 만들어 줘" --type 3d --no-wait
node src/server.mjs list-systems
node src/server.mjs check <projectId>
node src/server.mjs answer <projectId> '{"한 변의 길이는?":"40 mm"}'
node src/server.mjs pull <projectId> --export stl --export step
```

## 주요 환경 변수

기존 프로필과 설정을 그대로 쓸 수 있도록 변수와 캐시 디렉터리에는 `CLAUDE_DESIGN_`, `claude-design-mcp` 이름을 유지합니다.

| 변수 | 기본값과 용도 |
|---|---|
| `CLAUDE_DESIGN_CHROME` | `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`, Chrome 실행 파일입니다. |
| `CLAUDE_DESIGN_PROFILE` | `~/.cache/claude-design-mcp/chrome-profile`, 기본 계정의 전용 프로필입니다. |
| `CLAUDE_DESIGN_CDP_PORT` | `9377`, 기본 계정의 디버깅 포트입니다. |
| `CLAUDE_DESIGN_STATE_DIR` | `~/.cache/claude-design-mcp`, 세션과 아티팩트 색인 및 사용량 캐시를 저장합니다. |
| `CLAUDE_DESIGN_DIR` | 현재 작업 디렉터리입니다. 다운로드 파일과 미리보기를 이 경로 아래에 저장합니다. |
| `CLAUDE_DESIGN_HEADLESS` | 기본으로 켜져 있습니다. `0`으로 설정하면 화면 밖에 Chrome 창을 엽니다. |
| `CLAUDE_DESIGN_IDLE_CLOSE_MS` | `1200000`(20분), MCP에만 적용됩니다. `0`으로 설정하면 Chrome을 계속 실행합니다. |
| `CLAUDE_DESIGN_HISTORY_DIR` | `~/.local/share/opencode-dashboard/claude-design-history`, 로컬 호출 기록을 저장합니다. |
| `CLAUDE_DESIGN_SELECTION_CONFIG` | `${XDG_DATA_HOME:-~/.local/share}/opencode-dashboard/auto-switch.json`, 계정 선택 규칙 파일입니다. |
| `CLAUDE_DESIGN_AUTO_APPROVE` | 기본으로 켜져 있습니다. `0`으로 설정하면 Cowork 도구 자동 승인과 `bypassPermissions` 전환을 끕니다. |

개발자의 `opencode-dashboard`와 연동하지 않아도 서버는 독립적으로 작동합니다. 설정 파일이 없으면 기본값을 사용하며 위 경로는 변경할 수 있습니다. 전체 변수와 옵션은 [운영 참고 문서](docs/reference.md)를 확인하세요.

## 데이터와 개인정보

Chrome 프로필에 로그인 세션이 저장됩니다. 계정 관련 도구는 쿠키나 가리지 않은 이메일 주소를 반환하지 않습니다. 호출 기록 디렉터리의 `events.ndjsonl`에는 프롬프트 원문이 기록되므로 프로필, 상태 디렉터리, 호출 기록을 공개하지 마세요.

다운로드한 파일과 미리보기는 기본적으로 `<CLAUDE_DESIGN_DIR>/<project>/`에 저장됩니다. 기본 방식으로 파일을 받으면 변경된 버전을 `<CLAUDE_DESIGN_DIR>/.revisions/<projectId>/<revisionId>/`에 보관합니다. `dir`을 지정하거나 ZIP을 요청하면 스냅샷을 저장하지 않습니다.

## 문제 해결

- **Chrome을 찾을 수 없음:** 서버 환경 변수 `CLAUDE_DESIGN_CHROME`에 실행 파일의 절대 경로를 지정하세요.
- **9377 포트 사용 중:** CLI와 클라이언트 양쪽에서 `CLAUDE_DESIGN_CDP_PORT`를 같은 빈 포트로 설정하세요.
- **로그아웃 또는 세션 만료:** `node src/server.mjs login`을 다시 실행하세요.
- **헤드리스 Chrome 접속 거부:** `CLAUDE_DESIGN_HEADLESS=0`으로 설정하고 클라이언트를 다시 시작하세요.
- **클라이언트 시간 초과:** 서버 시작뿐 아니라 도구 호출 제한 시간도 확인하세요. 오래 걸리는 생성 작업은 `wait: false`로 요청하고 `artifact_check`로 진행 상황을 조회하세요.

## 라이선스

[MIT](LICENSE)
