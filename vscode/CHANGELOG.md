# Owlr AI changelog

## Unreleased

### Added

- Toggle AI Blame to see gutter markers and hover details for verified edits from followed agents. Filter markers by agent independently of Live Follow.
- Project Map detects static Express and Hono HTTP routes and links matching client requests.
- `owlr status` reports Gemini CLI hook health in its own section, separate from Antigravity Desktop. It shows how many Owlr hooks are active and whether the settings are missing, disabled or unreadable.
- Project Map detects static FastAPI routes and links matching client requests.
- Filter Last AI Changes and Browse Change Groups by agent with the filter icon in
  the view. Each workspace remembers the selection, and live playback keeps
  following the agent you chose.

### Changed

- Browse Change Groups shows each group's file count, like the Last AI Changes view.

## 0.1.27 - 2026-12-15

### Added

- Last AI Changes shows how many files in each group belong to the open workspace folders.

### Changed

- Owlr CLI 0.1.6 renames the Claude Code and Codex skill from `owlr-ai` to `ide-use`.
  Run `owlr init` and start a new agent session. Setup migrates unmodified
  releases and preserves customized copies.
- Renamed the Claude Code live writing plugin from `owlr-live` to
  `ide-live-use`. Setup migrates unmodified copies and keeps customized
  plugins in place without duplicating hooks.

### Fixed

- Invalid `owlr watch` commands print the expected syntax, `owlr watch terminal|vscode on|off`.
- Mermaid page diagrams show pages whose paths differ only in punctuation, such
  as `/user-settings` and `/user_settings`, as separate nodes.

## 0.1.26 - 2026-12-15

### Changed

- Idle extra agent terminals close after 5 minutes, or sooner in VS Code when
  their sessions end. If Owlr finds active processes or PowerShell jobs,
  or cannot verify that the shell is idle, it waits another full interval.
  The first tab and manually used tabs stay open. Set
  `owlr.terminalIdleMinutes` to at least 3 or to `null` to keep all tabs open.
- Owlr reduces background checks for installed agents, watches configuration
  files for changes and limits the memory used by cached project maps.
- Live previews reuse the unchanged lines of large files. Project maps skip
  unrelated JSON and SQL content and use less memory when matching routes.
- Bundled builds of Owlr CLI 0.1.5 are smaller. The Windows extension now
  ships one copy of the CLI, shared with its installer.

## 0.1.25 - 2026-12-14

### Added

- Watch Claude Code write edits in a read-only preview before saving. Choose
  **Auto** typing speed. Accept the one-time offer to install the Claude
  Code plugin or choose **Set up hooks** under **Agents**, then start a
  new Claude Code session.
- Preview Codex Desktop edits in blocks with **Auto** and the updated
  **owlr-ai** skill. Clients that receive native patch updates can forward
  them with `owlr live --events`. Owlr replays the confirmed edit when a
  preview is missing or incomplete.
- Check, install and re-enable hooks for Claude Code, Gemini CLI and
  Antigravity Desktop under **Agents**. Follow Gemini CLI reads and edits
  in VS Code. Review the status of all five Codex hooks and re-enable them
  together. Check new hooks before approving them.
- Install the global CLI from the panel or choose **Check for Updates** to
  compare it with the bundled CLI. The panel identifies extension and CLI
  test builds separately, distinguishes binaries with the same version
  and flags listeners that need a reload.

### Changed

- **Auto** adjusts typing speed to the remaining text across queued files.
  It switches to saved files when Codex reports completion. For other
  agents it finishes playback within two seconds of the turn ending, even
  when you interrupt Claude Code. Update the CLI and select **Set up hooks**
  under **Agents** to receive end events from Claude Code, Gemini CLI and
  Antigravity Desktop. Existing numeric speeds
  stay in effect. Choose **Typing speed** in the panel or status bar to
  switch to **Manual**.
- Find playback and sessions under **Live**, connections under **Agents**
  and preferences and CLI updates under **Settings**. Select the **TEST**
  badge to open **Versions & updates**. The panel reopens in the same editor
  group after a window reload, with current settings and sessions.
- The panel detects when apps are installed or removed, disables unavailable
  agents and flags new agents that need hooks until you open **Agents**.
  Run `owlr agents --json` to see which apps the CLI detected.

### Fixed

- **Last AI Changes** limits groups and files to the open workspace and
  uses the Codex prompt from the turn that made each edit.
- Previews, replays and files opened from **Last AI Changes** stay in the
  code editor when the Owlr panel has focus. Duplicate edit reports no
  longer speed up playback.
- On macOS, Owlr detects Claude Code installed by Claude Desktop even when
  `claude` is missing from PATH. Editor and terminal watch switches take
  effect even if you toggle them as soon as the window opens.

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
