# CLI reference

Run `owlr --help` for the command guide or `owlr <command> --help` for syntax.

## Setup and version

`owlr init` and `owlr setup` change local agent setup. They write hooks and
agent configuration for your user account. `owlr status`, `owlr agents --json`
and `owlr --version` are read-only checks. See [Setup](setup.md#agent-preferences)
for agent-specific instructions.

| Command | Purpose |
| --- | --- |
| `owlr init` | Discover agents and choose which ones to set up. Needs an interactive terminal: use the arrow keys and Space to select agents. |
| `owlr init --all` | Set up every detected agent without a prompt, for example in a script. |
| `owlr setup --agent NAME` | Set up one agent: `codex`, `claude-code` or `antigravity`. |
| `owlr --version` (or `-V`) | Print the CLI version, for example `owlr 1.2.3`. Read-only. |
| `owlr --version --json` | Print the version and build label as JSON. Read-only. |

`owlr --version --json` prints an object such as
`{"build":"release","version":"1.2.3"}`. `version` is the CLI release.
`build` says where the binary came from: `release` for a published build,
`source` for a standalone Cargo release build, `test` for a debug build, or
the name set in `OWLR_BUILD` when it was compiled (see
[Development](development.md)). The VS Code extension reads both fields to
show which CLI it found.

## Commands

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
