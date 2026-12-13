# Owlr AI

**Watch your coding agent work.** Owlr AI follows Claude Code and Codex live
in VS Code: every file the agent edits opens and is replayed as it changes,
and every prompt becomes one group of changes you can review later.

![Claude Code edits two React components while Owlr AI replays every edit live](https://raw.githubusercontent.com/JJordan0C/owlr-ai/main/docs/demo.gif)

## Features

- **Live replay.** Each edit is typed out in the editor with a caret tagged
  with the agent's name: orange for Claude Code, blue for Codex. Pause it,
  change the speed or skip to the result from the status bar.
- **One prompt, one group.** The **Last AI Changes** view in the Explorer files every
  change under its session and prompt, and links each group to the commit
  that contains it.
- **Agent commands you can see.** Agents run their shell commands in a visible
  terminal tab and get the exit code back.
- **Local only.** Agent hooks reach the editor over `127.0.0.1`, authenticated
  with HMAC. Nothing leaves your machine.

## Getting started

1. Install the extension and open a trusted project. On **macOS**, **Linux** and
   **Windows x64**, run `owlr --version` in a new integrated terminal in
   VS Code or Cursor. The bundled CLI works even if you dismiss the prompt.
2. Choose **Install & Set Up Agents** in the notification or run **Owlr AI:
   Set Up Agents** from the Command Palette. Native packages ask before
   installing a missing CLI for your account so hooks have a stable path.
   Select Claude Code or Codex to install their hooks and skill,
   or Antigravity Desktop to configure its MCP server and file hooks.
3. Click **Owlr AI** in the status bar and choose **Auto**. Start a new agent
   session in your project and ask for a change.

For the CLI alone, run **Owlr AI: Install CLI Globally**. On Linux and macOS,
this installs `owlr` in `~/.cargo/bin` (or `$CARGO_HOME/bin`). If needed,
you can add that folder to PATH for new terminals when prompted. Owlr asks
before updating `.zprofile` on macOS or `.bashrc` or `.zshrc` on Linux.
The Windows installer updates your user PATH.

The status bar shows your selection, for example **Owlr AI (Auto)**. Click it
or run **Owlr AI: Show Controls** to open the panel beside your code. Check the
connection, CLI version and watch settings, switch agents, follow sessions and
subagents, open setup or view the project map.

If you skipped setup, choose **Install CLI Globally** in the panel. On
native packages, **Check for Updates** compares your global CLI with the
bundled version offline. Choose **Update CLI** when a newer copy is available.
The panel detects new agents without a reload and keeps undetected agents
disabled. **Last AI Changes** only lists edits in your open project folders.

**All projects → Codex hooks** shows how many of Owlr’s five hooks are
enabled and trusted. Choose **Enable all** to reactivate approved hooks.
For new hooks, review the command and events before choosing **Trust &
enable all**.

**Claude Code**, **Gemini CLI** and **Gemini (Antigravity)** have separate
hook counts under **All projects**. Choose **Set up hooks** to add missing
hooks or **Enable all** to restore Owlr hooks. Re-enabling hook support
globally can also allow other tools’ hooks to run.

Under **All projects**, choose **Auto**, a provider or **Off** (initially
**Off**) as the default. Switch **Editor watch** and **Terminal watch** on
or off independently for your user account. Your last choice under **This
project** overrides the default until you select **Use default**.

![owlr init finds Claude Code and Codex and installs their hooks](https://raw.githubusercontent.com/JJordan0C/owlr-ai/main/docs/init.gif)

## Requirements

- **Claude Code**, **Codex** (CLI or Desktop), **Gemini CLI** or **Antigravity Desktop** with Gemini.
- **macOS (Apple Silicon and Intel)** and **Windows x64** include the CLI.
  Agent terminals on macOS use the built-in zsh shell.
- **Linux x64, ARM64 and ARMv7 hard-float** and **Alpine x64 and ARM64**
  include the CLI. Agent terminals prefer Bash and also support zsh.
  Install the `bash` package in minimal Alpine containers for `owlr run`.
- The **universal VSIX** requires a separate CLI. Install it with
  `cargo install --locked --git https://github.com/JJordan0C/owlr-ai`, then
  run `owlr init` in a terminal.

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| `owlr.defaultFollow` | `off` | Default for projects without a local choice. Use `auto`, `off` or a provider such as `agent:codex`. |
| `owlr.charactersPerSecond` | `30` | Typing speed of the replay. |
| `owlr.maxSecondsPerEdit` | `6` | Longest animation for one edit; long or queued edits speed up. |
| `owlr.agentTerminals` | `3` | Terminal tabs each agent can use at once. Further commands wait in line. |
| `owlr.structureSnapshots` | `true` | After each prompt, show what it changed in the project structure. |
