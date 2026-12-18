# Agent terminals

`owlr run` runs an agent's shell commands where you can see them and returns
the exit code to the agent.

## VS Code terminal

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

## Standalone Windows Terminal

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

## Optional RTK output filtering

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
