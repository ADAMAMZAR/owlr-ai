<p align="center">
  <img src="vscode/media/icon.png" width="112" alt="owlr logo: an owl with one orange eye for Claude Code and one blue eye for Codex">
</p>

<h1 align="center">owlr</h1>

<p align="center">
  <a href="https://marketplace.visualstudio.com/items?itemName=JJordan0C.owlr"><img src="https://img.shields.io/badge/VS%20Code-Install-007ACC" alt="Install from VS Code Marketplace"></a>
  <a href="https://open-vsx.org/extension/JJordan0C/owlr"><img src="https://img.shields.io/badge/Open%20VSX-Install-8E44AD" alt="Install from Open VSX"></a>
  <a href="https://github.com/JJordan0C/owlr-ai/releases/latest"><img src="https://img.shields.io/github/v/release/JJordan0C/owlr-ai" alt="Latest GitHub release"></a>
  <a href="https://open-vsx.org/extension/JJordan0C/owlr"><img src="https://img.shields.io/open-vsx/dt/JJordan0C/owlr?label=Downloads" alt="Open VSX downloads"></a>
  <a href="#star-history"><img src="https://img.shields.io/github/stars/JJordan0C/owlr-ai?style=flat&amp;label=Stars" alt="GitHub stars"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/JJordan0C/owlr-ai" alt="MIT license"></a>
</p>

**Watch your coding agent work.** owlr follows Claude Code and Codex live in
VS Code: every file the agent edits opens and is replayed as it changes, and
every prompt becomes one group of changes you can review later.

<p align="center">
  <img src="docs/demo.gif" width="100%"
       alt="Claude Code edits two React components, one prompt each, while owlr replays every edit live in VS Code">
</p>

## What you get

- **Live replay.** Each edit is replayed in VS Code with a caret tagged with
  the agent's name: orange for Claude Code, blue for Codex. Pause it, speed it
  up or skip to the result.
- **Live writing.** With Claude Code, the text appears while the model is still
  generating it, before the file is saved.
- **One prompt, one group.** **Last AI Changes** shows prompts that changed
  files in the open project folders. Each group links to the commit that
  contains its changes.
- **Agent commands you can see.** `owlr run` executes the agent's shell
  commands in a visible terminal tab, in VS Code or in Windows Terminal when
  the editor is closed, and returns the exit code to the agent.
- **Local monitoring.** Agent hooks talk to the editor over `127.0.0.1`,
  authenticated with HMAC. Project Map's explicit AI-Assisted Scan uses
  your chosen agent, which may send metadata, filtered documentation
  excerpts and code structure to its provider.

Works with **Claude Code**, **Codex** (CLI and Desktop) and **Gemini CLI** in **VS Code**, plus
Gemini edit tracking in **Antigravity Desktop** and replay in **Antigravity IDE**. The standalone
terminal needs Windows and Windows Terminal.

## Quick start

You need Claude Code, Codex, Gemini CLI or Antigravity Desktop with Gemini.

1. Install **Owlr AI** from the
   [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=JJordan0C.owlr),
   or from [Open VSX](https://open-vsx.org/extension/JJordan0C/owlr) for
   Cursor, Windsurf and VSCodium:

   ```powershell
   code --install-extension JJordan0C.owlr
   ```

2. Set up your agents.
   - On **macOS**, **Linux** and **Windows x64**, open a trusted
     project in VS Code or Cursor. Run `owlr --version` in a new integrated
     terminal to check the bundled CLI. Choose **Install & Set Up Agents** to
     install a stable copy for agent hooks and run `owlr init`. Choose
     **Install CLI Globally** for the CLI alone. Both commands are available
     later in the Command Palette as **Owlr AI: Set Up Agents** and
     **Owlr AI: Install CLI Globally**. Dismissing the prompt leaves the
     bundled CLI available in the editor.
   - On **macOS and Linux**, the CLI installs in `~/.cargo/bin` or
     `$CARGO_HOME/bin` without Rust or administrator rights. If that directory
     is missing from PATH, you can add it to your shell profile when prompted.
     Owlr uses `.zprofile` on macOS and `.bashrc` or `.zshrc` on Linux.
     The Windows installer updates your user PATH.
   - The native packages cover Apple Silicon and Intel Macs, Linux x64,
     ARM64 and ARMv7 hard-float, Alpine x64 and ARM64, and Windows x64.
     With the **universal VSIX**, use stable Rust to install the CLI.

     ```bash
     cargo install --locked --git https://github.com/JJordan0C/owlr-ai
     owlr init
     ```

<p align="center">
  <img src="docs/init.gif" width="720"
       alt="owlr init finds Claude Code and Codex, then installs the global hooks and the ide-use skill for both">
</p>

Select your agents in the setup prompt. For standalone Gemini CLI, use
**Owlr AI → Agents → Gemini CLI → Set up hooks** in VS Code.
For Codex, review the hooks in
`/hooks` or **Settings > Hooks**. Open your project folder in VS Code,
click **Owlr AI (Off)** in the status bar and choose **Auto**. Start a new agent
session in that folder and ask for an edit. Run `owlr status` there to check
the bridge connection and both watch settings.

If you previously used the local `owlr-local.owlr` build, keep only
`JJordan0C.owlr` enabled and run **Developer: Reload Window**. With a native package,
run **Owlr AI: Install CLI Globally** to update the CLI if `owlr status` omits the watch settings.

### Build from source

Install Git, a current stable Rust toolchain with Cargo, Node.js 22 or later
with npm, and VS Code with the `code` command on your PATH. On Windows,
building the CLI requires the MSVC C++ build tools and the Windows SDK.

```powershell
git clone https://github.com/JJordan0C/owlr-ai.git
cd owlr-ai
cargo install --locked --path .
cd vscode
npm ci
npx --yes @vscode/vsce@4.1.1 package --no-dependencies --out owlr.vsix
code --install-extension ./owlr.vsix
cd ..
owlr init
```

Local VSIX packages and debug CLI builds carry a **Test** badge. To name a
test, set `OWLR_BUILD` before compiling either component, for example
`$env:OWLR_BUILD = "Auto timing"` in PowerShell or `export OWLR_BUILD="Auto timing"`
in a POSIX shell. A standalone Cargo release build defaults to **Source**.
The publish workflow sets `OWLR_BUILD=release` for version tags. Run
`owlr --version --json` to check a CLI's embedded build label.

For an older, verified test CLI without a build label, set `OWLR_TEST_CLI` to
its executable path when packaging a local test extension. Only the exact
file's SHA-256 digest is stored in the VSIX. A different unmarked binary
remains **Unmarked**.

## What's in the repository

- **`owlr`**: a small Rust binary (`src/`) that agent hooks invoke and that the
  editor runs as a listener. It also hosts standalone terminal sessions.
- **Owlr AI**: a VS Code extension (`vscode/`) that replays the edits
  and groups them per prompt.

## How the two halves talk

```
agent hook ──▶ owlr hook ──▶ TCP (127.0.0.1) ──▶ owlr listen ──▶ stdout ──▶ extension
```

1. The extension spawns `owlr listen` once per workspace folder. The listener
   binds an ephemeral loopback port and writes `{port, key}` to
   `~/.owlr/listeners/<sha256 of the folder>.json`.
2. A user hook installed by `owlr init` runs
   `owlr hook --agent <name> --editor`. It reads the tool event from stdin,
   normalises it, walks up from `cwd` to find the registry entry of an ancestor
   folder, and connects. Claude Code sends no turn id, so for edits the hook
   takes the `promptId` of the last row of the session transcript instead.
3. Both sides prove they hold the key with an HMAC-SHA256 challenge/response
   (`listener.rs`), so another local process cannot inject events.
4. The listener writes each accepted frame as one JSON line on its stdout; the
   extension reads those lines.

The channel is bidirectional. `owlr selection` sends
`{"kind":"selectionRequest"}`, the listener asks the editor over its stdin/stdout
pipe, and the reply (active file + selected ranges) comes back on the socket.

For example, with two cursors selecting `cart` on line 3 and `total` on line 8 of `src/checkout.ts`, `owlr selection` prints:

```json
{
  "path": "/workspace/src/checkout.ts",
  "ranges": [
    { "start": { "line": 3, "column": 7 }, "end": { "line": 3, "column": 11 }, "text": "cart" },
    { "start": { "line": 8, "column": 10 }, "end": { "line": 8, "column": 15 }, "text": "total" }
  ]
}
```

Lines and columns are one-based, columns count UTF-16 code units, and the `end` position is exclusive (for example, `a🦉` spans columns 1 to 4 because `🦉` is a UTF-16 surrogate pair). Callers can read `range.text` directly; if you use JavaScript's `slice` on a single line, subtract 1 from both `start.column` and `end.column`.

If every selection in the active editor is empty, select some text and retry. If the active document has unsaved changes, save the file first and retry.

### Multi-root workspaces and other agents

Start the agent in any local folder of the trusted VS Code workspace. A single
session can preview and edit files in the other folders in that window. Owlr
checks the resolved path of each file, including the destination of a move.

For an agent with custom hooks, send one JSON event on stdin to
`owlr hook --agent example-ai --editor` per invocation. Use a stable identifier
of up to 64 lowercase ASCII letters, digits, dots, underscores or hyphens,
starting with a letter or digit. The agent appears in **Choose Agent to Follow**
after its first session event. For example, after a successful edit, send

```json
{
  "hook_event_name": "PostToolUse",
  "session_id": "session-1",
  "tool_use_id": "edit-1",
  "cwd": "/work/frontend",
  "tool_name": "Edit",
  "tool_input": { "file_path": "../backend/example.txt" },
  "tool_response": { "before": "old\n", "text": "new\n" }
}
```

Replace `cwd` with the agent's absolute working directory. Send the full file
contents before and after the edit. Owlr also accepts `Read` with `file_path`,
`Edit` and `Write` with structured patches, and `apply_patch` with the patch in
`tool_input.command`. For CLI previews, set `OWLR_AGENT` and `OWLR_SESSION_ID`
in the agent process before calling `owlr read` or `owlr preview`.

### Terminal commands

`owlr run 'cargo test'` uses the VS Code terminal when the workspace listener
is available. On Windows it opens Windows Terminal when there is no listener.
On macOS, the extension uses `/bin/zsh`. On Linux it looks for Bash, then zsh,
then PowerShell. Minimal Alpine containers need the `bash` package for
agent terminals. File replay and the CLI work without Bash. Windows uses PowerShell.
Codex tabs have a blue icon and Claude Code tabs an orange one. Each tab starts in the
workspace root and retains its own shell state. The CLI detects the calling
agent from its environment. Pass `--agent codex` or `--agent claude-code` to
choose explicitly. Commands without a detected agent use the **Agent** tab.

Commands an agent runs one after another share its first tab and the shell
state there. A command that arrives while that tab is busy opens the next tab,
for example **Codex PowerShell 2**, up to `owlr.agentTerminals` tabs per agent
(3 by default). Further commands wait in line, and `owlr run` reports the
position on stderr. A command typed in an agent tab also keeps the tab busy.

Owlr keeps the first tab and any tab where you run a command yourself.
An extra tab closes when all the Codex or Claude Code sessions known to have
used it have ended, provided every command had a session ID. Ending a turn
doesn't end a session. Otherwise an idle extra tab closes after 5 minutes,
including for Gemini and clients without session IDs. The timer starts again
after each command. A selected VS Code tab waits until you switch away.
Set `owlr.terminalIdleMinutes` to an integer of at least 3 or to `null` to
disable automatic closure.

Before closing an extra tab, even at session end, Owlr checks for child
processes and unfinished PowerShell jobs. On Linux and macOS it also checks
for other processes on the same terminal. If a check fails or finds activity,
Owlr keeps the tab open and retries after the configured interval. Closing a
tab discards its shell state. Use `null` if you need to preserve that state
or rely on detached work that can no longer be traced to the shell.

The terminal uses VS Code shell integration. Owlr zsh tabs load your shell
configuration and skip Oh My Posh prompt hooks so VS Code can report when
a command finishes. Other terminals keep their usual prompt. On macOS and Linux,
`owlr run --agent codex "sh -c 'exit 7'"` returns 7. On Windows the prompt
reports the native program's PowerShell `$LASTEXITCODE`. For example,
`owlr run --agent codex 'cmd.exe /d /c exit 7'` returns 7 to the caller on
Windows. A successful command returns 0. Press Ctrl+C in the tab to interrupt.

### Install the CLI on Windows

Run `OWLR-Setup-<version>-windows-x64.exe` once for your Windows account.
The installer places `owlr.exe` in `%USERPROFILE%\.cargo\bin` (or
`%CARGO_HOME%\bin`) and adds that directory to your user PATH. Open a new
terminal in any folder and run `owlr --version`. The installer includes the CLI
and works without Rust. Pass `/quiet` for unattended installation.

To build the installer from source on Windows, run
`./installer/build-windows.ps1`. The resulting executable is in `target/`.

To prepare a clean recording, run `pwsh -File ./installer/remove-windows.ps1`
from this directory to preview the installed CLI, packaged skills and global
OWLR hook entries. Close VS Code and OWLR terminals, then add `-Apply` to
remove the listed items. The script saves the original settings next to each
edited JSON file and keeps unrelated hooks, customized skills and the shared
Cargo bin directory.

### Agent preferences

Use the CLI to pause or resume either watch for your user account, across
all workspaces. Both are enabled by default.

```powershell
owlr watch terminal off
owlr watch vscode off
owlr status
owlr watch terminal on
owlr watch vscode on
```

With terminal watch off, `owlr run` executes each command in a fresh local
shell in the caller's directory. It streams output directly and returns the
exit code. Shell variables and directory changes last for that command.
With VS Code watch off, the extension pauses previews, replay and automatic
change recording in open windows. Existing groups remain available. Turning
the watch back on resumes the workspace's selected Follow mode. The terminal
and selection bridge remain available independently. `owlr status` shows
the two user settings and the current workspace's bridge connection.
For Gemini CLI, it reports whether the user settings file exists and how many
Owlr hooks are active, without creating or changing the file. The CLI respects
`GEMINI_CLI_HOME`.

Run `owlr init` in a terminal. It looks for Claude Code, Codex and Antigravity
Desktop, and reports Antigravity IDE separately. For a missing agent, enter its executable or bin folder,
or press Enter to skip it. Use ↑/↓ to move, Space to toggle an agent or
**All detected agents**, and Enter to confirm. Esc cancels the selection.
For unattended setup use `owlr init --all` to select all detected agents.
Open a new session in each selected agent. For Claude Code and Codex, setup
installs the `ide-use` skill and merges OWLR's edit and session hooks into
`~/.claude/settings.json` and `~/.codex/hooks.json`. The CLI respects
`CLAUDE_CONFIG_DIR` and `CODEX_HOME`. In Codex, review the new hooks using
`/hooks` or **Settings > Hooks**. To configure only one agent, run
`owlr setup --agent claude-code` or `owlr setup --agent codex`.
Run `owlr status` in a project to check the VS Code connection, user hook
configuration and installed skill for both agents. For configured global Codex
hooks, **Hook trust** reports whether Codex has approved the Owlr hooks for
the current folder. If it shows **Approval required** or **Disabled**, open
`/hooks` or **Settings > Hooks** in Codex and review the Owlr commands.
**Unable to verify** means Codex did not return a conclusive result. Check
the same menu manually.

**Update available** means
`owlr init` can upgrade a recognized older copy of the skill. **Locally modified**
means the contents differ from known releases. Setup preserves these files for
manual review. Run `owlr init` to migrate packaged copies of `owlr-ai` or
`owlr-workspace` to `ide-use`. Setup keeps linked folders and folders with
extra files.
Use `owlr --help` for the command guide or `owlr <command> --help` for syntax.
The installed skill asks which editor you use, whether to prefer its integrated
terminal or Windows Terminal, and whether to select the shell automatically.
Agents using the skill share your answers in `~/.owlr/preferences.json`.
Ask the agent to change a default at any time. A one-off terminal request
applies to that command. VS Code supports file previews and the integrated
terminal. Antigravity Desktop lists changed files in a local MCP App. Windows Terminal works independently of the editor.

### Antigravity Desktop

Select **Antigravity Desktop** in `owlr init`, or run
`owlr setup --agent antigravity`. Setup configures the MCP server and Gemini
file hooks under `~/.gemini/config`. Existing workspace arguments and hooks
are preserved on repeated runs. Antigravity IDE is optional when using VS Code.
Run `owlr status` to check the applications, editor connections, MCP server and hooks.

For manual setup, add this entry to the existing `mcpServers` object in
`mcp_config.json`, using the absolute path to the executable:

```json
"owlr-ai": {
  "command": "C:\\Users\\you\\.cargo\\bin\\owlr.exe",
  "args": ["antigravity"]
}
```

Open **Last AI Changes** in the Antigravity Desktop sidebar. Use **Project**
to follow one of the ten most recent local projects. The panel initially
selects the most recent, using the project's last conversation time or its
configuration file's modification time when it has no conversation history.
An existing workspace argument still works as a fallback. Leave the panel
visible while the agent works. If the panel is missing, open **Plugins →
Installed → MCP Servers** and check the status of `owlr-ai`. An
“Access is denied” message at this step means the app could not start the
configured executable. Check its path and the matching Windows security event.

Select Antigravity Desktop in the agent skill, or set
`OWLR_EDITOR=antigravity` for a single CLI invocation.
Use the editor icons in a group header to open all its files in Antigravity IDE
or VS Code. Expand the group to open individual files using the same icons on
each row. Reads and pending edits stay out of the list.
The panel also detects changes to UTF-8 files up to 256 KiB announced by `owlr preview`.

If setting up the hooks manually, add the `owlr-ai` entry from
[`antigravity-hooks.json`](docs/antigravity-hooks.json) to
`~/.gemini/config/hooks.json`. Make sure Antigravity can find `owlr` on PATH.
Select Gemini's project in **Last AI Changes**. Successful `edit_file` and
`write_file` changes are grouped by conversation. A successful `read_file`
opens an editor preview and highlights the requested lines when provided.
To follow reads and typing, open the
project in an IDE with the Owlr AI extension and select **Auto**
or **Gemini** in the follow menu. A request from Antigravity Desktop prefers
Antigravity IDE. Codex and Claude Code prefer VS Code. When only one IDE has
the project open it receives the replay. Automatic replay never launches an IDE.
Edits made through Gemini shell commands do not emit these hooks.

### Standalone Windows Terminal

Install Windows Terminal and make sure `wt.exe` is on PATH. The CLI opens a
named window for the project and reuses a tab for each agent and shell. The tab
shows the command and its full output live. Commands share a working directory,
variables and environment within that tab. Type a line in an idle tab to run it
in the same session. Codex tabs are blue and Claude Code tabs are orange.

Commands run one after another use the first tab. While it is busy, a parallel
command opens the next one, for example **Codex PowerShell 7 (2)**, up to
`agentTerminals` tabs per agent and shell (3 by default, at most 8). Set it in
`~/.owlr/preferences.json`, for example `{"agentTerminals": 2}`. Beyond the
limit `owlr run` waits for a free tab and says so on stderr.

Windows Terminal uses the idle timeout because standalone tabs don't receive
session-end events. The first tab and tabs used manually stay open. Set
`terminalIdleMinutes` in `~/.owlr/preferences.json` to change the 5-minute
timeout (minimum 3) or use `null` to disable it. Extra tabs check this
preference on startup, after commands and before closing. Active child
processes, unfinished PowerShell jobs and inconclusive checks postpone
closure by another full interval.

```powershell
owlr run --standalone 'cargo test'
owlr run --agent codex --shell pwsh '$PSVersionTable.PSVersion'
owlr run --agent claude-code --shell powershell '$PSVersionTable.PSVersion'
owlr run --shell cmd 'echo ready & exit /b 7'
```

`--shell` selects a standalone tab even when VS Code is open. The default is
PowerShell 7 (`pwsh`) when available, then Windows PowerShell 5.1
(`powershell`). An unquoted batch filename ending in `.cmd` or `.bat` at the
start of a command selects cmd. Use `--shell cmd` for cmd built-ins or batch
paths containing spaces.
The CLI returns the shell's exit code. The standalone host captures stdout
and stderr together. Programs that require a full-screen interactive console
may behave differently with their output redirected.

### Optional RTK output filtering

We recommend RTK (Rust Token Killer) for agents to reduce token usage.
When it is on PATH, invoke the CLI as `rtk proxy owlr`, for example
`rtk proxy owlr run --standalone 'cargo test'`. The proxy preserves the
CLI's exit code. The CLI sends a copy of recognized command output, such as
`cargo test` or `git diff`, through `rtk pipe` after completion. The visible
tab always shows the original command and output. Both terminal backends use
the same filter, and the command runs once.

Without RTK, invoke `owlr` directly. It streams the full output. Unrecognized
commands, compound commands and output over 1 MiB also pass through in full.
If filtering fails or yields no shorter result, the CLI returns the captured
output. Pass `--raw` for an immediate, unfiltered stream, including when
another program consumes the output.

### Commands

| Command | Purpose |
| --- | --- |
| `owlr watch terminal\|vscode on\|off` | Set either watch for the current user. |
| `owlr status` | Show watch settings, the workspace connection and agent setup. |
| `owlr agents --json` | List detected agent applications without changing their setup. |
| `owlr hooks --agent claude-code\|gemini\|antigravity --json` | Check user-level Owlr hooks and the available action. After review, append `--enable REVISION` with the returned revision to apply that action. |
| `owlr listen` | Serve the current folder until stdin closes (run by the extension). |
| `owlr hook [--agent NAME] [--editor]` | Forward one tool event read from stdin. |
| `owlr hook --agent antigravity` | Send a native Gemini file event to Last AI Changes. |
| `owlr hook --agent gemini --native` | Forward a Gemini CLI file event from standard input. |
| `owlr read FILE [FIRST LAST]` | Print numbered lines **and** open/highlight them in the editor. |
| `owlr preview FILE [FIRST LAST]` | Show a file in the editor before an edit touches it. |
| `owlr selection` | Print the current VS Code selection as JSON. |
| `owlr run [--agent codex\|claude-code] [--standalone] [--shell pwsh\|powershell\|cmd] [--raw] 'COMMAND'` | Execute a command in the agent tab, or locally when terminal watch is off, and return its exit code. |
| `owlr map [ROOT] [--format json\|mermaid\|inventory] [--view all\|architecture\|data\|pages] [--out FILE]` | Print a structure snapshot, Mermaid diagrams or a file inventory. |
| `owlr map [ROOT] --scan-status` | Check whether a repository has completed AI setup. |
| `owlr map [ROOT] --assist-plan` | Preview the initial request, possible follow-up evidence, available agents and plan ID locally. |
| `owlr map [ROOT] --assist --agent codex\|claude-code --model MODEL [--effort LEVEL] --plan-id ID [--incremental]` | Authorize the requests of the reviewed plan and save validated Project Map hints. With `--incremental`, review only what the saved hints do not cover. |
| `owlr map [ROOT] --check-config` | Validate Project Map hints against the folder's inventory. |
| `owlr map diff OLD.json NEW.json [--format text\|json]` | Compare two structure snapshots. |

#### Collect Open Tabs (VS Code)

You can group and set aside open editor tabs at any time—even without an active agent session:

1. Run **Owlr AI: Collect Open Tabs**.
2. Select `src/cart.ts` and `src/checkout.ts` in the picker and confirm the selection.
3. Enter `Checkout review` and confirm. Only the selected, saved, unpinned workspace file tabs close. Unselected, dirty and pinned tabs stay open.
4. Reopen `src/checkout.ts` from **Last AI Changes** or **Owlr AI: Browse Change Groups**.

### Project map

For the first scan of each repository, run **Owlr AI: Scan Project** in a
trusted workspace. In a multi-root workspace, choose one folder or **All
repositories**. The map shows setup and live progress in the editor.
An assisted workspace scan reviews the selected inventories and possible HTTP
contracts together. Each folder keeps its own configuration.
Choose Codex or Claude Code and a model. Use **Review
input** to inspect what the agent may send to its provider, including
relative paths, filtered documentation excerpts, dependency and function
names, argument names, code structure and counts. Rust proposes the
technologies and route styles of each directory with their evidence, and the
agent confirms or corrects them. A large project is reviewed in parts, so
nothing is left out. Each part can make up to three requests and use
substantial tokens at your expense. Rust checks the answers locally and saves
validated hints in `.owlr/project.json`. Folders with an existing assisted
configuration are ready to use. Local scanners reuse the decisions for new
files and routes. For example, when a service registers routes through a
shared function, Owlr can save its name and location and follow new calls
locally. When a scan finds a new directory, technology or route style, the
Project view lists it, and **AI-Assisted Scan of changes** reviews only those
items. Every assisted scan requires an explicit request.
See the [CLI setup instructions](docs/project-map.md#first-scan).

After setup, `owlr map` builds a local structural view of the modules
and their dependencies, the database schema, the pages and the links between
them, the HTTP routes and the client calls that reach them. Each snapshot is
deterministic, so `owlr map diff` reports what a change did to the structure,
for example a new table, a renamed column, a removed route or a page that now
queries the database directly.

```powershell
owlr map --out before.json
# … the agent works …
owlr map --out after.json
owlr map diff before.json after.json
owlr map --format mermaid > MAP.md
owlr map --format inventory
```

`--format inventory` lists the repository, directories and files as JSON.
Each node has a repository-relative ID, such as `file:src/main.dart`, and
each child names its parent. File sizes and language hints come from metadata
and extensions. This command reads no source contents or external indexes.
Use the default JSON snapshots for `owlr map diff`.

Both scans skip dot-prefixed entries, symbolic links and common output or
dependency directories (`node_modules`, `target`, `dist`, `build`, `out`,
`coverage`, `vendor`, `__pycache__` and `venv`). Architecture groups files
even in languages without a parser. A file's presence alone adds no dependency.
Manifests, SQL and Prisma schemas, and common assets stay in the inventory
without creating application modules.

| Source | What it provides |
| --- | --- |
| CodeGraph, Graphify and codebase-memory-mcp | Lookups for the AI-Assisted Scan only. Scans never read them. |
| JavaScript and TypeScript | Relative imports, database clients, TypeORM entities, Mongoose schemas, and Redis or Valkey key patterns. |
| Dart and Flutter | Literal imports, exports and parts, local package names, selected declarations, routes and named navigation. |
| Python and FastAPI | Local imports, class and function declarations, literal routes, database client constructors, Beanie, SQLAlchemy and cqlengine models, and Redis or Valkey key patterns. |
| `schema.prisma` | Tables, columns, enums and relations. |
| SQL migrations (`migrations/`, `schema.sql`) | The schema when no mapper declares it, and column renames as evidence for diffs. |
| CQL (`*.cql`) | Cassandra tables, types and keys. |
| Dependencies and Compose files | Which databases a package uses. |
| Next.js `app/` and `pages/` | Pages, layouts and the links between them (`href`, `router.push`, `redirect`). |
| NestJS controllers, Next.js route handlers | Routes, including multi-line decorators and prefixes from constants. |
| Express, Koa, Hono, Fastify, Spring, Go (`net/http`, Gin, Echo, Chi), Axum and Actix Web | Routes, with Express, Koa, Hono and Fastify mounts followed across files, in directories where an AI-Assisted Scan confirmed the style. |
| `fetch` calls | Client requests. Equally specific matches in different files stay unresolved. |

Technologies come from every manifest (`package.json`, `Cargo.toml`,
`pubspec.yaml`, `pyproject.toml`, `requirements.txt`, `go.mod`, `pom.xml`
and Gradle build files), Python and Dart imports, Dockerfiles and Kubernetes
manifests. After an AI-Assisted Scan, the map shows the agent's verdict.

The closest `package.json`, `Cargo.toml`, `pubspec.yaml`, `pyproject.toml`,
`go.mod` or `pom.xml` defines a package. Otherwise the repository root is
used. A module groups files by the first directory below the package or
its `src/` folder. Its ID keeps the relative path, so `api/src/cart` and
`api/cart` stay distinct. Comparing older snapshots with new ones can show
renamed modules as removals and additions.

The findings so far are `layer-violation` (a package that
serves pages imports a database client) and `orphan-page` (no link leads to
the page).

Use [Project Map configuration](docs/project-map.md) to name components,
mark entry points, adjust file roles and choose which local indexes the
AI-Assisted Scan may consult.
Keep the generated `assisted` section when editing `.owlr/project.json`.
Validate the file with `owlr map --check-config`. Normal scans need no
installed agent and leave external indexes unchanged.

In VS Code, the **Owlr AI** Activity Bar view lists repositories, components,
modules, languages and supporting files. In a multi-root workspace the canvas
opens on **Workspace**. Dashed links there are possible HTTP matches. Search
across folders or choose a repository for its map and change comparisons.
In **Architecture**, enter a component to see how its pages, clients,
handlers, business logic and storage fit together. Open **Supporting files**
for tests, platform code and configuration. Hover or focus to reveal extra
links. **Structure** browses the actual folders and files in the same snapshot.
Click an architecture node or press Space to inspect it. Select a connection
to see its evidence. Double-click, press Enter or use the arrow to explore.
Configured components are arranged by role. Technology icons come from
local evidence. Duplicate names include enough of the parent path to tell
them apart. A dotted amber connection marks a possible HTTP match.
**Focus** shows direct dependencies. The bottom strip links to files outside
the current view. Use **Owlr AI: Reveal File in Project Map** from the code editor
to go in the opposite direction.
Use **Open file…** to search the current branch of the tree.
The breadcrumb jumps to an ancestor. **Back** (Alt+Left) returns to the
previous level with its zoom and position. Use the page arrows for wide
directories. The footer distinguishes visible connections from the total
module connections in the snapshot. Containment alone adds no dependency.

Use the footer to open **Live Impact**, **Git** or **Cleanup**. Live Impact
groups observed reads, previews and confirmed changes by task, with a color
for each agent. Choose one agent or see them together. Enable
**Follow** to move the map as events arrive. The history includes every agent,
also when the editor follows another one or none. Followed files open beside
the map and leave it on screen. Map Follow can move between workspace folders.

With VS Code watch on and a trusted Owlr hook, the extension uses the local
Codex app server to observe completed Desktop reads, including common
PowerShell commands, `cat` and file matches from `rg -n`. It only previews
files in the trusted workspace. Directory listings, dynamically computed paths
and tools that return no file evidence can be invisible. Use `owlr read` for
exact line ranges, even from a directory outside the project.

Git mixes green, yellow and red
on components with created, modified and deleted files. Both dim what was not
touched. Git compares the working tree,
stage or last commit independently of the selected task. Cleanup lists
potentially unused files and explains gaps in coverage. None of these
controls sends project data to an agent.

Each change group in **Last AI Changes** gets a **Structure** node with
what its prompt did to the project, for example `+1 page, new layer-violation`.
A group with a new high-severity finding shows a warning icon. For initialized
folders the extension takes a snapshot on open and another once an agent's edits have
been quiet for two seconds, then compares the group's first and last
snapshots. `owlr map` runs in the editor, never in the agent: the hook prints
nothing and no snapshot enters the agent's context, so it costs no tokens.
When two agents edit at the same time their changes cannot be told apart, and
the node says so. A file saved by the user moves the baseline, so the next
group is not blamed for it. Snapshots live in the extension's workspace
storage, one file per distinct structure, and are deleted with their groups.
During automatic snapshots a short-lived local CLI process can reuse unchanged
source text in memory. Additions, deletions, unknown inputs and **Refresh map**
trigger fresh discovery. Older CLIs use the regular snapshot command.
Turn it off with `owlr.structureSnapshots`. An `owlr` build without `map`
disables it with a note in the Owlr AI output channel.
With automatic snapshots off, the panel scans each displayed folder once.
Use **Refresh map** to pick up changes without enabling background scans.

**Owlr AI: Show Project Map** (the hierarchy icon in the **Last AI Changes** view) opens
the map in a panel. **Architecture** groups components and responsibilities.
**Structure** shows folders and files. Tabs appear when the selected repository
has content for them. A CLI with detected commands and no other catalogs
shows **Architecture**, **Structure** and **Commands**. In a comparison,
tabs also include content from the earlier snapshot so you can inspect removals.
Inspect a service and choose **Open API** to browse its routers and endpoints.
On mixed boards, **All protocols** filters the map and search results by
protocol, including HTTP, FastAPI WebSockets and supported NestJS gRPC methods.
On large boards, select an area to explore related routers. Zoom into a
URL prefix to see color-coded methods, paths and handlers. Select
a route to inspect callers, source files and data references. **API info**
shows local configuration evidence, including HTTP versions and compression
when detected. Expand **Analysis coverage** to review unresolved mounts
and access checks. Setup suggestions stay separate from declarations.
**Pages** separates declared routes, candidates and unclassified files.
Pick a prompt in
the selector to see what it changed: added in green, changed in yellow,
removed in red and dashed, kept in place so the layout does not shift. While
an agent edits a file, the module, page, routes or table that contain it
pulse in the agent's color. Hover over a node or focus it with Tab to trace
its connections. Enter opens a file from a file-backed node.
**Find in map** searches names, file paths and rows in the current view.
Press Enter or Shift+Enter to cycle through matches and Escape to clear.
It also searches all files mapped to modules in the selected workspace
folder and comparison, including files inside closed folders. Type a
filename, path fragment or extension such as `.dart`. Select a result with
the pointer or use the arrow keys and Enter to reveal it in **Architecture**
or in **Structure** when browsing folders.
Press Enter again on the focused file to open it beside the map.
Drag to pan, scroll to zoom, or use the zoom controls to return to 100%
or fit the map to the window. The extension computes the layout from the
snapshot and available space. The webview draws only the current scene.

## Inside the extension (`vscode/src/`)

| File | Role |
| --- | --- |
| `extension.ts` | Activation, listener process, event routing, decorations, the `reveal` pipeline. |
| `follow.ts` | What to follow: bounded activity per session and subagent, the Auto lock and the status count. Pure, unit-tested. |
| `patch.ts` | Turns Claude `structuredPatch`, Codex `*** Begin Patch` and Codex Desktop unified diffs into `FileChange` → `LineEdit[]`, resolved against the file on disk. |
| `replay.ts` | Reconstructs the *pre-edit* text from the final text plus the edits, then yields it back character by character; deleted whole lines are selected, then removed at once. Pure, fully unit-tested. |
| `playback.ts` | Drives the replay in a read-only virtual document (`owlr-playback:` scheme), with a caret tagged with the agent name and the speed/pause/skip status-bar buttons. |
| `groups.ts` | The **Last AI Changes** tree view: every edit is recorded under `session/turn`, so one prompt becomes one group of files. Also the quick-pick browser, the agent filter and *Collect Open Tabs*. |
| `map-layout.ts` | Positions the map views from one snapshot, or the union of two with each element marked added, changed, removed or same. Pure and deterministic, unit-tested. |
| `map-explorer.ts` | Indexes mapped paths for search and builds the visible page of the architecture view. |
| `map-panel.ts` | The **Owlr Map** webview panel: view, prompt and folder selection, live activity. `media/map.js` draws the scene as SVG. |
| `map-recorder.ts` | Records what every agent reads and changes for **Live Impact**, independently of Follow. Merges the hook and Codex Desktop reports of one edit. |
| `structure.ts` | Structure snapshots around agent edits (`owlr map`, debounced, one at a time) and the per-group structural diff shown under **Structure**. Pure scheduling logic, unit-tested with a fake runner. |
| `group-git.ts` | Records a per-file snapshot (repo, path, HEAD, sha256) and later looks for the commit whose contents match the whole group — that is where the `(a1b2c3d4)` badge on a group comes from. |
| `desktop.ts` | Codex **Desktop** has no hooks process, so changes are discovered by watching the filesystem and querying the Codex app server for the completed turn, which also supplies the prompt used as the group title. |
| `codex-client.ts` | Minimal JSON-lines client for `codex app-server --stdio`. |
| `playback-clock.ts` | Decides how much to type on each frame, from the text still to show in this edit and the queue, and how long the finish of a completed turn may take. Pure, unit-tested. |
| `codex-turns.ts`, `claude-turns.ts` | Tell whether the turn that made an edit has ended, from the Codex app server or the rows appended to the Claude Code transcript. Checked only while **Auto** plays. |
| `live.ts` | Shows an edit while Claude Code generates it: which old lines the incoming text replaces, how the pieces become steady typing and how several edits of one response build on each other. Pure, unit-tested. |
| `selection.ts` | Validates and serialises the active editor selection. |

### Reveal pipeline

In a trusted local folder, click **Owlr AI** in the status bar or run **Owlr AI:
Show Controls** to open the controls beside your code.
**Owlr AI: Choose Agent to Follow** still opens the searchable list.

- **Live** lets you choose who to **Follow** in this project, set **Typing speed**
  and open the project map. Select a session to follow it directly. The list
  keeps the three most recent sessions, active sessions and your selection
  visible. **Show all sessions** reveals the rest.
- **Agents** lists each detected app and its hook status. Choose **Set up
  agents** to start setup. Apps Owlr could not find are listed separately.
- **Settings** contains your preferences, a shortcut to Owlr's VS Code settings
  and **Versions & updates**.

To review one agent's work while following another, select the filter icon in
**Last AI Changes** and tick one or more agents. The view and **Owlr AI: Browse
Change Groups** then list only their groups. While a filter is active its icon is
filled and the selected agents appear next to the view title. The workspace
remembers the selection. Choose **All agents** to see the full history again,
including groups with no agent recorded.

Select the **TEST** badge or open **Settings → Versions & updates** to check
**Extension** and **CLI in use** for build badges and
short identifiers. **Bundled CLI** appears when the package includes a
different copy. Installing a VSIX leaves an existing global CLI in place.
If you replace that CLI while connected, check **Live listener** and reload
the window to start the new copy.

If you dismissed the first installation prompt, select **Install CLI Globally**
in **Settings**. **Check for Updates** compares your global CLI with the copy
in the installed extension, entirely offline. When that copy is newer,
select **Update CLI** and confirm the replacement. The universal VSIX has
no bundled CLI and offers **Check CLI** to verify a separate installation.

The panel disables built-in agents the CLI cannot find. It checks again
when you return to the editor, when a terminal command finishes and every
three seconds while visible. Installing an agent enables its option without
reloading VS Code. **Gemini** follows both Gemini CLI and Antigravity
Desktop. Each has its own entry under **Agents**.

When Codex is detected, **Agents → Codex** shows how many of
Owlr’s five hooks are enabled and trusted. Choose **Enable all** to turn
previously approved hooks back on. If a hook needs approval, review the
command and events before choosing **Trust & enable all**. **Set up Codex**
installs missing hooks and the `ide-use` skill.

If hook support is off for your entire Codex account, **Enable hooks for this account**
turns it on separately. This can also allow other trusted hooks to run.

For **Claude Code**, **Gemini CLI** and **Antigravity Desktop**, the panel
counts the events covered by Owlr in your user settings. Claude Code uses
six events and the plugin for live writing, Gemini CLI and Antigravity Desktop
three events each. One of them reports the end of a response. If you set up
hooks with an earlier version, update the CLI and add what is missing. Review the
command, then select **Set up hooks** to add missing hooks or **Enable all**
to restore disabled Owlr hooks. These buttons leave other skills, plugins and MCP
servers unchanged. For the Antigravity Desktop panel, run `owlr setup --agent antigravity`.

If Claude Code or Gemini CLI has disabled hooks globally, the panel offers
a separate switch that can also reactivate other tools’ hooks. Shared or
customized definitions may require manual review. Project settings and
managed policies can override user settings. Start a new agent session
after setup to pick up the changes.

Under **Settings**, set **Default agent** to **Auto**, a provider or
**Off** (the initial default). **Show live edits** and **Show terminal commands**
are independent, user-wide switches backed by `owlr watch`. Turning editor watch
off pauses previews without changing which agent you follow.

Your last choice under **Live → Follow** takes precedence, even if it matches
the current default. Select **Use default** from that menu to follow global changes again.
Sessions and subagents are specific to a workspace.

- **Auto** follows one active agent at a time and switches to another only
  after the followed one has been quiet for 10 s or has finished.
- An individual provider (including custom agents with recent sessions), or **Off**.
- A **session**, subagents included, labelled with its title, the last file
  it touched and when.
- When a session has subagents, its **main thread** or **one subagent** alone,
  labelled with the subagent type and its task (for example
  `Explore · Find the parser`).

The owl turns its head while Owlr checks the CLI and connects to the workspace.
The status bar then shows the selection, for example **Owlr AI (Auto)** or
**Owlr AI (Codex)**. Recent sessions are kept for a day across window reloads.
An unattributed preview appears only in **Auto** while no agent holds it.

#### Live writing with Claude Code

`owlr init` and **Set up hooks** install the `ide-live-use` Claude Code plugin in
`~/.claude/skills/ide-live-use/`. Setup renames an unmodified `owlr-live` copy
and leaves a customized copy in place without installing a second plugin.
New sessions load the plugin automatically. While the
model writes the arguments of an Edit or Write call, the plugin passes them to
the local Owlr CLI, and the editor types them about a quarter of a second
later. The frame is read-only: your file changes only when Claude Code applies
the edit, which then opens with the new lines highlighted. A refused, failed
or interrupted edit closes without leaving anything behind.

Turning **Follow** off closes the preview. If you follow the agent again before
it finishes, the preview catches up and continues. One you close yourself stays
closed until the edit is applied.

If you set up Claude Code with an earlier version of Owlr, a notification offers
to turn this on. It appears once, while you follow an agent in Auto. **Turn On**
updates the CLI if needed and adds the plugin and any missing Owlr hooks. Later,
use **Set up hooks** under **Agents**.

This needs **Typing speed** on **Auto** and a Claude Code version whose plugins
can read a response as it streams (tested with 2.1.345). Other Claude Code
versions and Manual speed use the replay after each edit.

The source is in `plugins/claude-code/`. Setup updates its own copy and leaves
one you have changed alone. Delete the folder to remove it.

#### Live previews with Codex

With **Auto** selected, Codex Desktop can send read-only drafts before
applying a patch. Update the CLI and extension, run `owlr setup --agent codex`
and use the **ide-use** skill in a new local chat. The skill asks Codex to
send each growing patch section to `owlr live` on standard input while composing
larger edits. Each preview is a snapshot of one file. This requires a client
that can retain patch text across tool calls. The agent chooses when to send
blocks. A normal patch without previews still uses Auto replay.

An app-server client that already receives `item/fileChange/patchUpdated`
can forward these JSON lines to `owlr live --events` in the thread's working
directory. Forward `item/completed` and `turn/completed` too, so that a patch
that fails, is declined or is interrupted closes its preview right away. Keep one
`owlr live --events` process open for the whole turn and write every line to it:
a separate process per line does not know which previews are open. This
experimental event depends on the server running the turn.
Owlr does not change server flags or attach to private Desktop connections.
Keep the regular Codex hooks enabled for confirmation. Owlr skips replay
only for matching drafts displayed in the editor. Unconfirmed drafts expire.

#### Typing speed

**Typing speed** controls the replay independently of the agent you follow.
Choose it in the Owlr panel, click the speed in the status bar during a replay,
or run **Owlr AI: Set Typing Speed**.

- **Auto** is the default. Its speed follows the amount of text still to
  show, queued files included: it starts large edits quickly and settles into
  natural typing, with short pauses at line breaks. An edit takes from about
  one to four seconds, usually less than the agent needs to write the next.
  At high speeds it reveals complete lines.
  When Codex reports that its response has ended, Auto immediately switches
  to the saved files. For other agents it finishes typing in under a second
  for one file and two at most in all. Any remaining files open at their final contents.
  The same happens when a session or subagent ends. For Claude Code, Auto
  reads the session transcript while a replay is running to notice an
  interruption, or the end of a session that started in another project. If you
  cancel Gemini CLI while a tool is running, a replay in progress can still
  play to its end.
- **Manual** lets you enter 1–500 characters per second. An existing numeric
  `owlr.charactersPerSecond` setting keeps its manual speed.

The default time limit per edit is 16 seconds in Auto and 6 seconds in Manual.
Set `owlr.maxSecondsPerEdit` to override it. Pausing stops the playback clock.
In Auto, a confirmed end still shows the result during a pause.
Edits that have waited at least 10 seconds open at the result.

Claude Code subagents run under their parent's session id. Their tool hooks
carry `agent_id` and `agent_type`, which `owlr hook` forwards with the task
description that Claude Code records in
`<session>/subagents/agent-<id>.meta.json`. A subagent's `owlr read` or
`owlr preview` finds its subagent by looking for the still unanswered call in
the transcripts written in the last two minutes, reading only their last
512 KiB.

Codex identifies each spawned agent by its thread ID. The extension combines
the hook's session and agent IDs with the same IDs from Desktop thread metadata
and shell previews (`CODEX_SESSION_ID` and `CODEX_THREAD_ID`). Desktop file
changes are attributed to the thread that recorded the edit. For tool hooks
without an agent ID, Owlr matches a known turn or verifies the transcript path
against the App Server. An unresolved event is visible when following the
whole session, the provider or all agents.

The user hooks cover new folders automatically. In projects with legacy
project-level Codex hooks, registering the same command at both scopes can
deliver an event twice. Keep one registration for each OWLR event.

Select code, right-click and open **Send to**. Choose a destination from the
submenu, or run **Owlr AI: Send to…** from the Command Palette. For a single
saved selection, the Codex and Claude Code extensions and Antigravity IDE can
add context directly to the chat in the editor.

For desktop apps, Owlr copies the file path, line and column ranges and
selected text to the clipboard. A brief notification confirms the copy.
Switch to your chat and paste when you're ready.

CLIs also use manual paste. For IDE commands, Owlr falls back to copying for
unsaved edits, multiple selections or an unavailable command. If several
integrated terminals run the chosen CLI, pick one to focus. Owlr never
submits a prompt.

`receiveHook` → tool format parsing → `reveal()`, which waits for the open
document to match what is on disk, resolves the changed line ranges, records the
group, plays the typing animation, then highlights the final ranges. Everything
is skipped while *follow* is off, while the user typed in the last 1.2 s, or when
the document is dirty — the extension never writes to a file.

## Development

Start with the [contribution guide](CONTRIBUTING.md) to create a branch,
record user-visible changes and open a pull request. Every change to `main`
goes through a PR, including maintainer changes. GitHub runs both test
suites on Linux, Windows and macOS (Apple Silicon and Intel) before merge.

```bash
cargo test --locked && cargo clippy --all-targets --locked
cd vscode && npm ci && npm test            # builds with tsc, then node --test
```

For Project Map, the extension uses the bundled CLI so both sides speak the
same protocol. A development host looks in `target/debug` first. The universal
package and other extension commands check `~/.cargo/bin` (or `$CARGO_HOME/bin`),
then the bundled CLI if present, then `PATH`. Setup uses the installed CLI so
hooks keep working across extension updates.

### Marketplace packages

```powershell
vscode/scripts/package.ps1 -Repo owner/name      # writes vscode/dist/owlr-<version>-win32-x64.vsix and owlr-<version>.vsix
```

On macOS, install the Xcode command line tools and run `npm ci` in `vscode/`.
From the repository root, build either or both packages.

```bash
rustup target add aarch64-apple-darwin x86_64-apple-darwin
bash vscode/scripts/package-unix.sh owner/name darwin-arm64
bash vscode/scripts/package-unix.sh owner/name darwin-x64
```

For Linux packages, run `npm ci` in `vscode/` and put Zig 0.14.1 on PATH.
The build uses Zig to compile SQLite and Rust's bundled linker to produce
static musl binaries. Linux and Alpine share one executable per architecture.
On Linux, install `qemu-user` to smoke-test foreign architectures.

```bash
rustup target add x86_64-unknown-linux-musl aarch64-unknown-linux-musl armv7-unknown-linux-musleabihf
for target in linux-x64 linux-arm64 linux-armhf alpine-x64 alpine-arm64; do
  bash vscode/scripts/package-unix.sh owner/name "$target"
done
```

Each macOS VSIX in `vscode/dist/` contains an ad hoc signed CLI for one
architecture. The script checks the packaged target, execute bit, architecture
and signature. The `win32-x64` package bundles the CLI and Windows installer.
The universal fallback has no binaries. The extension adds the selected CLI
directory to new integrated terminals and asks before installing or replacing
the per-user copy.

Record user-visible changes under **Unreleased** in the
[extension changelog](vscode/CHANGELOG.md) as you make them. All nine packages
include this file.

To release a new version, open a release PR that updates the extension version
in `vscode/package.json` and its npm lockfile. Check the merged PRs since
the previous release for missing notes. Move the unreleased notes under a heading such as
`## 0.1.20 - 2026-12-09` using the new version and release date. Leave an empty
`## Unreleased` above it for the next cycle. After the PR merges, tag the
merged commit on `main` and push the matching version tag (for example,
`v0.1.20`). The **Publish Owlr AI** GitHub Actions workflow runs the Rust and
extension tests on Linux, Windows x64, Apple Silicon and Intel Macs. Separate release jobs
publish the same packages as `JJordan0C.owlr` on Visual Studio Marketplace
and Open VSX using Trusted Publishing. Each registry trusts `publish.yml`
with its own GitHub environment (`vscode-marketplace` or `open-vsx`).
Running the workflow manually builds and tests the packages without publishing them.

## Star history

<p align="center">
  <a href="https://www.star-history.com/?type=date&amp;repos=JJordan0C%2Fowlr-ai">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=JJordan0C/owlr-ai&amp;type=Date&amp;theme=dark">
      <img src="https://api.star-history.com/svg?repos=JJordan0C/owlr-ai&amp;type=Date" alt="GitHub stars over time for JJordan0C/owlr-ai">
    </picture>
  </a>
</p>
