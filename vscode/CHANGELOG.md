# Owlr AI changelog

## Unreleased

- The controls group playback and sessions under **Live**, app connections
  under **Agents**, and preferences and CLI updates under **Settings**.
  Select the **TEST** badge to jump to **Versions & updates**.
- The controls identify test builds of the extension and CLI separately,
  distinguish same-version binaries and flag listeners awaiting a reload.
- The Owlr controls load in one document and reopen in the same editor group
  after a window reload, with the current settings and sessions.
- **Auto** typing speed follows the amount of text still to show, queued files
  included: large edits start quickly and settle into natural typing.
  Duplicate reports of an edit no longer speed up playback.
  Auto switches to the saved files as soon as Codex reports completion.
  For other agents, Auto finishes typing in at most two seconds, including
  when you interrupt Claude Code. It also
  responds to session and subagent end events. For Claude Code, Gemini CLI and
  Antigravity Desktop, update the CLI and choose **Set up hooks** under
  **Agents** to add the new event.
  Choose **Typing speed** in the Owlr panel
  or status bar to switch to **Manual**. Existing numeric speeds stay in effect.
- **Live writing** with Claude Code: in **Auto**, edits appear while the model
  generates them, before the file is saved. If you already use Owlr with
  Claude Code, a one-time notification offers to turn it on: it updates the CLI
  if needed and adds a small Claude Code plugin. You can also choose **Set up
  hooks** under **Agents**. Start a new session afterwards.
- Codex Desktop can preview edits in blocks with the updated **owlr-ai**
  skill and **Auto**. Clients that receive native patch updates can forward
  them with `owlr live --events`. Unavailable or incomplete previews fall
  back to replay of the confirmed edit.
- Check, install and re-enable Owlr hooks for Claude Code, Gemini CLI and
  Antigravity Desktop under **Agents**. Follow Gemini CLI file reads
  and edits directly in VS Code.
- Switching editor or terminal watch right after a window opens is no longer
  missed on macOS.
- **Last AI Changes** filters saved groups and files to the open workspace
  folders and uses the Codex prompt from the turn that made the edit.
- On macOS, Owlr finds the Claude Code that Claude Desktop installs, even
  without a `claude` command in PATH.
- When a new agent is installed and still needs its hooks, the **Agents** tab
  shows a badge and the status bar item a bell until you open the tab.
- The Owlr panel disables undetected agents and picks up installations and
  removals while it is open. Run `owlr agents --json` to see what the CLI found.
- Install the global CLI from the panel after dismissing setup, or choose
  **Check for Updates** to compare it with the bundled CLI and install a
  newer copy.
- Check the status of Owlr’s five Codex hooks under **Agents** and
  re-enable them together. Review new hooks before approving them.
- Live previews, replays and files opened from **Last AI Changes** stay in
  the code editor when the Owlr panel has focus.

## 0.1.24 - 2026-12-13

### Added

- The macOS extension ships with a native CLI for Apple Silicon and Intel.
  Use it immediately in VS Code or choose **Install & Set Up Agents** to
  install a stable copy for hooks. Adding the CLI to your zsh PATH is optional.
- Agent terminals on macOS use the built-in zsh shell and keep their working
  directory and variables between commands.
- Linux x64, ARM64 and ARMv7 hard-float packages and Alpine x64 and ARM64
  packages include a static CLI. Install it for your account from VS Code
  without Rust. Shell profile changes are optional.
- Linux agent terminals prefer Bash, then zsh, then PowerShell.

### Fixed

- On macOS, Owlr now finds Codex inside ChatGPT or the standalone Codex app
  when VS Code starts without Codex on PATH. This restores edit replay after
  a file preview and lets agent setup find the bundled CLI.
- On macOS, fast terminal commands could report “Invalid argument” when the
  listener closed the connection before the CLI read the exit status.
- Owlr zsh tabs now skip Oh My Posh prompt hooks that could leave a finished
  command waiting for an exit status. Other terminals are unaffected.

## 0.1.22 - 2026-12-10

### Added

- Agents can run several `owlr run` commands at once in VS Code. Each agent
  gets up to `owlr.agentTerminals` tabs (3 by default), and further commands
  wait in line instead of failing because the tab is busy. Commands run one
  after another still share the first tab and its shell state.
- Windows Terminal tabs opened by `owlr run --standalone` follow the same rule:
  parallel commands open further tabs, and beyond the limit they wait for a
  free tab. Set the limit with `agentTerminals` in `~/.owlr/preferences.json`.

### Fixed

- Edits replay in the editor that has the edited project open, even when the
  agent session started in another folder. This covers Codex Desktop threads
  and hook events from Claude Code and Codex.
- Commands in the agent terminal no longer stop at an interactive git or gh
  pager waiting for a key. Previously the agent fell back to a separate Windows
  Terminal tab while the editor terminal stayed busy.

## 0.1.21 - 2026-12-09

### Added

- Open **Owlr AI: Show Controls** from the Command Palette or click **Owlr AI**
  in the status bar to switch agents, follow sessions, check the CLI connection
  and toggle editor and terminal watch independently.
- Set a default follow mode for all projects with `owlr.defaultFollow`. Each
  project can override it or switch back with **Use default**.
- The owl in the status bar animates while the extension starts and respects
  the editor's reduced motion setting.

### Changed

- **Send to** now lists destinations in an editor submenu. It detects clients
  in the background and supports adding selected code to the Antigravity IDE chat.
- Choosing a desktop app in **Send to** copies the selection and file ranges
  and briefly confirms the copy without switching windows.
- The **Owlr AI** view in the VS Code Explorer is now called **Last AI Changes**,
  matching Antigravity Desktop.
- On Windows x64, new integrated terminals can use the bundled CLI. Choose
  **Owlr AI: Install CLI Globally** to use it in external terminals too.

## 0.1.20 - 2026-12-09

- Follow a single agent session across folders in a trusted multi-root workspace.
- Connect agents with custom hooks and select them in **Choose Agent to Follow**
  after their first session event.
- Check whether Codex has approved the Owlr hooks for the current folder with
  `owlr status`.

## 0.1.19 - 2026-12-08

- Track Gemini edits by conversation in Antigravity Desktop and replay them
  in Antigravity IDE.
- In **Last AI Changes**, switch between recent projects and open a single
  file or a whole group in Antigravity IDE or VS Code.

## 0.1.18 - 2026-12-08

- Fixed an issue that caused the same Codex edit to replay twice.
