# All Bot Chats panel for Orca (전체 봇 대화)

An [Orca](https://github.com/stablyai/orca) plugin that adds a right-sidebar panel listing **every
bot's chats in one place, newest activity first**, with each chat's status, a one-line summary of
the agent's last answer, and the agent, model and reasoning effort it runs on. Press a chat's title
to open that chat in Orca.

> **Unofficial plugin, not affiliated with or endorsed by Orca or Stably AI.**
>
> **Support:** provided as-is under the [MIT license](LICENSE), with no support guaranteed. Issues
> and pull requests are welcome but may not get a response.

The panel's interface is in **Korean** (한국어). This README is in English, with a short Korean
section at the end.

## What it shows

- **One card per chat**: the bot's picture (Orca's own mascot, its emoji, or a coloured letter),
  how long ago the chat was active, the bot's name, a status label, and a pin star. Below that, the
  chat title, a one-line summary of the agent's last answer, and e.g. `Claude · Opus 5.5 · high`.
- **Status** (from Orca's own records, never guessed from the text):
  - **작업 중** (working): Orca reports the agent is on a turn.
  - **답변 대기** (waiting for you): Orca reports the agent is blocked or waiting on a person
    (a permission request, a question card), or the bot has an open "Needs you" item for this chat.
  - **작업 완료** (done): neither.
- **Filter chips** "작업 중 N" and "답변 대기 N": press one to see only those chats; press again
  to see all. If the bot picker or the pinned tab hides some, the panel says how many and why.
- **Sort**: newest, oldest, waiting first, or grouped by bot. A **bot picker** narrows the list
  to one bot. Sort, bot, tab and chip choices are remembered.
- **Tabs**: **전체** (all chats) and **고정** (pinned chats). Pins survive panel reloads, Orca
  restarts and plugin reinstalls.
- **Open a chat**: press its title (or Tab to it and press Enter). The panel says "열었어요" only
  after Orca reports that chat as the tab on screen.
- Closed chats are hidden. The list refreshes every minute while the panel is visible, and on the
  refresh button.
- Optional: hide the chats that a frequently running Orca automation leaves behind (see
  [Settings](#settings)).

## Requirements

- Orca **1.4.246 or newer** (the manifest's `engines.orca`); developed and tested on Orca 1.4.290.
- Developed and used on **Windows**. Listing chats should work wherever Orca runs; opening a chat
  from the panel relies on Orca internals (see below) and has only been tested on Windows. On macOS
  and Linux it hands the `orca://` link to `open` / `xdg-open`.
- The worker runs the `orca` CLI that ships with Orca, looked up in Orca's own install folders
  (never a bare `orca` from `PATH`). If yours is elsewhere, set `ORCA_CLI_COMMAND` to its absolute
  path; when none is found the panel says so.

## Install

```sh
orca plugin install mongsx/orca-all-chats-panel
```

The plugin runs its own worker code, so Orca stops with `approval_required`, lists the access it
asks for (below), and prints the exact command to re-run with `--approve <fingerprint>`. Without a
version Orca installs the newest `vX.Y.Z` tag, pinned to that commit. A specific version:

```sh
orca plugin install mongsx/orca-all-chats-panel@v0.11.0
```

Once installed, the plugin key is `mongsx.all-bot-chats` (Orca names the publisher after the
repository owner). Open the panel from Orca's right sidebar ("전체 봇 대화"), or with
`orca plugin open mongsx.all-bot-chats`. Update with `orca plugin update mongsx.all-bot-chats`.

## Access it asks for, and why

Orca shows this before you approve:

| Access | Why |
| --- | --- |
| `trusted-worker`: runs its own Node.js code on the Orca host with your user account's access | Orca's plugin API has no way to list bots or chats, so the worker reads them through the `orca` CLI and local files (details below). |
| `settings:own`: read and change the plugin's own settings | For the one setting, `runChatPromptPrefix`. |

What the worker does with that access (all on your computer; it makes **no network requests** and
calls **no model**):

- Runs read-only `orca` CLI commands: `bot list`, `bot chats`, `bot item list --status needs_you`,
  `agent list`, `agent read` (to summarize the last answer and to name agent mail by sender and
  subject), `worktree ps` (to find each bot's `bot.json` for its picture), and, only when the
  setting is used, `automations list` and `automations runs`.
- Opens Orca's session database (`agent-session-domain.db` in Orca's user data folder)
  **read-only** and reads three fields per chat: agent, model and effort. Never the conversation.
- Keeps pins in its own small file, outside Orca's plugin folders so they survive reinstalls:
  `%APPDATA%\orca-all-bot-chats\pins.json` (Windows), `~/Library/Application Support/orca-all-bot-chats/pins.json`
  (macOS), `~/.config/orca-all-bot-chats/pins.json` (Linux). Delete that folder to remove them.
- Only when you press a chat title: loads Orca's own CLI runtime client from the installed app
  (`resources/app.asar.unpacked/out/cli/runtime/client.js`, the same local identity every `orca`
  command uses) to call `agentSession.reveal`, `worktree.ps`, `session.tabs.list` and
  `session.tabs.activate`, and hands an `orca://bot/<bot id>` link to Orca to bring that bot's
  workspace on screen. These are **internal Orca methods and may change** with Orca updates; when a
  step fails the panel says so and tells you to open the bot from Orca's sidebar.

## Settings

In Orca's Settings, under this plugin (전체 봇 대화):

| Setting | Default | What it does |
| --- | --- | --- |
| `runChatPromptPrefix` ("숨길 자동화 실행 채팅") | empty | Every run of an Orca automation leaves a chat behind. Chats left by automations whose **prompt starts with this text** are hidden from the list, counts, chips and pinned tab. A "자동화 실행 채팅도 보기" switch appears in the panel to show them again. Empty hides nothing. |

How a chat is recognized as such a run chat: the worker finds the automations whose prompt starts
with the prefix (`orca automations list`) and the chats their runs made (`orca automations runs
--id <id>`, each run's `chatSessionId`). As a fallback (history unreadable, automation deleted), a
chat whose last question starts with the prefix **and** whose title ends in ` run <N>` also counts;
either alone does not. Answers are cached in memory, so the CLI is asked only for chats not seen
before, or after the prefix changes. A changed setting applies on the next refresh.

## How status and summaries work

- **Status**, first match wins: `orca agent list` says `blocked`/`waiting` → 답변 대기;
  `working` → 작업 중; the bot has a `needs_you` item owned by this chat → 답변 대기; otherwise
  작업 완료. If `agent list` cannot be read, unanswered chats show as 작업 중 and the panel says the
  statuses could not all be checked. Not caught: questions asked only in chat text without an
  item, chats running on another computer, and changes within the 1-minute refresh.
- **Summary**: the last agent message after the latest question (`orca agent read`, six chats at a
  time, re-read only when a chat changes). Code blocks, tables and rules are skipped; the first
  prose line's first sentence (two if the first is very short or a question), Markdown stripped,
  cut to 100 characters. Agent mail reads as sender and subject, e.g. "작업 에이전트 보고 · <subject>".

## Develop

The plugin has no build step and no dependencies: Orca transpiles the TypeScript/TSX when it loads.

```sh
orca plugin types .            # writes Orca's typings to .orca/types (tsconfig.json extends them)
orca plugin validate .         # manifest and files, the way Orca loads them
orca plugin test .             # unit tests (src/*.test.ts, src/*.test.tsx)
orca plugin check .            # renders the panel in each scenario of src/panel.check.ts
npx -p typescript tsc -p .     # type check
orca plugin dev watch .        # load this folder into Orca as a development plugin, stream logs
```

- `ORCA_LIVE_TEST=1 orca plugin test .` also runs one test against the real `orca` CLI and your
  running Orca. It prints counts only.
- `orca plugin shot . --scenario chats --theme dark` renders a scenario with its demo data (needs
  Orca's window minimized).
- Worker logs, including each step of opening a chat: `orca plugin logs mongsx.all-bot-chats`
  (or `local.all-bot-chats` for a development load).

Layout: `src/worker.ts` (worker: CLI calls and merging), `src/panel.tsx` (panel UI),
`src/protocol.ts` (panel ↔ worker types), `src/status.ts`, `src/summary.ts`, `src/run-chats.ts`,
`src/open-chat.ts`, `src/pins.ts`, `src/session-info.ts`, `src/mail.ts`, `src/labels.ts`,
`src/sort.ts`, `src/format.ts`.

The bot mascot pictures in `assets/mascots/` are 64 px renderings of Orca's own mascot drawings
(MIT, see [`assets/mascots/NOTICE.md`](assets/mascots/NOTICE.md)), made with
`tools/render-mascots.mjs`. A components panel can only draw image files inside the plugin, so they
are bundled.

## 한국어 안내

Orca 오른쪽 사이드바에 **모든 봇의 대화를 최근 활동 순으로** 모아 보여 주는 플러그인입니다.

> **비공식 플러그인이며, Orca나 Stably AI와 관련이 없고 그들의 보증을 받지 않았습니다.**
>
> **지원:** [MIT 라이선스](LICENSE)에 따라 있는 그대로 제공되며 지원을 보장하지 않습니다. 이슈와 풀 리퀘스트는
> 환영하지만 답을 받지 못할 수 있습니다.

- 카드마다 봇 그림, 몇 분 전인지, 봇 이름, 상태(**작업 중** / **답변 대기** / **작업 완료**), 고정 별,
  대화 제목, 에이전트 마지막 답변의 한 줄 요약, 에이전트·모델·추론 강도를 보여 줍니다.
- "작업 중 N" · "답변 대기 N" 칩을 누르면 그 상태의 대화만 봅니다. 정렬(최신순, 오래된순, 답변 대기 먼저,
  봇별), 봇 고르기, "전체" · "고정" 탭이 있고, 고른 것은 기억됩니다.
- 대화 제목을 누르면 Orca 창에서 그 대화가 열립니다(Orca 내부 기능을 써서 Orca 업데이트로 바뀔 수 있음).
- 설치: `orca plugin install mongsx/orca-all-chats-panel` 후 안내되는 `--approve <fingerprint>`로 다시 실행.
- 권한: `trusted-worker`(플러그인 API에 봇·대화 목록 기능이 없어 worker가 `orca` CLI와 로컬 파일을 읽음,
  네트워크 사용 없음)와 `settings:own`(설정 하나).
- 설정 `runChatPromptPrefix`: 프롬프트가 이 글로 시작하는 자동화가 실행마다 남기는 채팅을 숨깁니다.
  기본값은 비어 있어 아무것도 숨기지 않습니다. 숨긴 것이 있으면 패널의 "자동화 실행 채팅도 보기"
  스위치로 다시 볼 수 있습니다.

## License

[MIT](LICENSE) © 2026 mongsx
