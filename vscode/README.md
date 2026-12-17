# Owlr AI

**Watch your coding agent work.** Owlr AI follows Claude Code and Codex live
in VS Code: every file the agent edits opens and is replayed as it changes,
and every prompt becomes one group of changes you can review later.

![Claude Code edits two React components while Owlr AI replays every edit live](https://raw.githubusercontent.com/JJordan0C/owlr-ai/main/docs/demo.gif)

## Features

- **Live replay.** Each edit is typed out in the editor with a caret tagged
  with the agent's name: orange for Claude Code, blue for Codex. Pause it,
  change the speed or skip to the result from the status bar.
- **Live writing.** With Claude Code, the text appears while the model is still
  generating it, before the file is saved.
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
or run **Owlr AI: Show Controls** to open the panel beside your code.

- **Live** lets you choose an agent or session, adjust typing speed and
  open the project map. The list shows the three most recent sessions,
  active sessions and your selection. **Show all sessions** reveals the rest.
- **Agents** shows each detected app and its hook status. Choose **Set up
  agents** to start setup. Owlr detects new agents without a window reload
  and marks them with a badge here and a bell in the status bar. On macOS this
  includes the Claude Code that comes with Claude Desktop.
- **Settings** groups preferences, the shortcut to Owlr's VS Code settings
  and **Versions & updates**.

Choose **Typing speed** in the panel or run **Owlr AI: Set Typing Speed**.
**Auto** types faster while there is more text to show, queued files included,
and slows to a natural pace as it catches up. When Codex reports completion,
Auto immediately switches to the saved files. For other agents it finishes
typing in at most two seconds, including when you interrupt Claude Code.
If you set up Claude Code, Gemini
CLI or Antigravity Desktop hooks with an earlier version, choose **Set up
hooks** again to add the end-of-response event and, for Claude Code, live
writing. New Claude Code sessions then show edits while they are generated.
In Codex Desktop the **ide-use** skill can preview larger patches in blocks
before saving. Update the CLI and run `owlr setup --agent codex` to update the skill.
Where that is not available, edits are replayed as soon as they are applied.
**Manual** lets you choose
the number of characters per second. You can switch during playback from
the status bar without changing which agent you follow.

In **Agents**, review the commands and events for each app before enabling
hooks. Claude Code, Gemini CLI and Antigravity Desktop each have their own
**Set up hooks** action. For Codex, **Set up Codex** also installs the Owlr
skill. Choose **Enable all** to restore disabled hooks or **Trust & enable
all** to approve new hooks after review. Enabling hooks for an entire
account may allow other tools' hooks to run.

In **Settings**, choose **Auto**, a provider or **Off** (initially **Off**)
as the **Default agent**. **Show live edits** and **Show terminal commands**
apply across projects and work independently. To override the default for
one project, choose an agent in **Live → Follow**. Choose **Use default**
from the same menu to reset the override.

Open **Settings → Versions & updates** or click the **TEST** badge to check
the extension and CLI builds separately. **Bundled CLI** appears when the
VSIX includes a different copy. The panel flags a running listener that
needs a window reload after a CLI change.

If you skipped setup, choose **Install CLI Globally** in **Settings**. On
native packages, **Check for Updates** compares your global CLI with the
bundled version offline. Choose **Update CLI** when a newer copy is available.
**Last AI Changes** only lists edits in your open project folders. Select its
filter icon to review the groups of one or more agents.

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
| `owlr.charactersPerSecond` | `"auto"` | Adaptive typing or a manual speed of 1–500 characters per second. Existing numbers keep manual mode. |
| `owlr.maxSecondsPerEdit` | `null` | Maximum active playback time per edit. Defaults to 16 seconds in Auto and 6 in Manual. Long or queued edits speed up. |
| `owlr.agentTerminals` | `3` | Terminal tabs each agent can use at once. Further commands wait in line. |
| `owlr.terminalIdleMinutes` | `5` | Close unused extra tabs after this many minutes (minimum 3), or sooner when all known sessions using the tab end. Active processes, unfinished PowerShell jobs or an inconclusive check postpone closure by another interval. The first tab and tabs used manually stay open. Use `null` to disable automatic closure and preserve all shell state. |
| `owlr.structureSnapshots` | `true` | After each prompt, show what it changed in the project structure. |


### AI Blame

Run **Owlr AI: Toggle AI Blame** to show line-level gutter markers for verified edits Owlr observed while following agents. Hover a marked line to see the agent, edit group and time. **Owlr AI: Filter AI Blame Agents** changes only the visible markers, not who Owlr follows or how replays work. Markers are stored locally for this workspace, not in the repository; they do not reconstruct older edits or attribute manual edits. If Owlr cannot match a saved marker to the current file, it hides it rather than guessing.
