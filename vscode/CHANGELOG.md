# Owlr AI changelog

## Unreleased

- `owlr map diff` and **Last AI Changes** now report values added to or
  removed from an existing enum, such as `+ value OrderStatus.REFUNDED`.
  Reordering an enum's values is not reported as a change.
- Project Map and **Last AI Changes** now follow Undo and Redo for Gemini,
  Claude Code and Codex. Restoring a file clears its current change and any
  dependent highlights it alone caused. Partial reversals update verified
  line totals for the prompt and the chat.
- Project Map keeps its position and zoom when you open, switch or close
  **Last AI Changes**, **Git**, **Cleanup**, **API info** or the **Inspector**.
  **Fit to window** uses the space left by the open panels.
- Project Map shows the last scan time and selected AI model. Open **AI scan
  history** for completed reviews, their duration and the total token count
  when the provider reports usage for every request.
  The local history survives a map reset.
- Choose **Reset Project Map…** from the Scan menu to clear saved scan
  decisions for one repository or the entire workspace. Manual settings
  are preserved. You can start a fresh setup when ready.
- AI-Assisted Scan now lists Codex, Claude Code and Gemini, shows the connection
  for each and explains disabled options. Owlr can use the native executables
  in the Codex and Claude Code editor extensions.
- Scan with Gemini using the Antigravity backend installed by the Google
  extension, Antigravity CLI, Gemini CLI or a compatible editor model.
  If only Antigravity Desktop is available, Owlr prepares each message
  for you to send.
- Owlr automatically removes verified scan conversations from local
  Antigravity history when using `agy`. The scan reports any uncertainty
  about cleanup.
- Playback status-bar controls (typing speed, pause/resume and skip) now expose descriptive screen reader labels that update with the current speed and pause state.
- Ignore `fetch(...)` examples inside JavaScript and TypeScript comments and
  string literals when scanning client API calls in Project Map.

## 0.1.30 - 2026-12-19

### Fixed

- `owlr map` now rejects an unknown `--format` or `--view` value with the
  accepted choices before it checks the setup, lists files or writes `--out`.
- Mermaid ER diagrams show tables such as `order-items` and
  `n_order_2ditems` as separate entities instead of merging them into one.
- Project Map now reads SQL enum values such as `'can''t'` as a single value, `can't`.

Platform packages include Owlr CLI 0.1.9. If you use the universal extension,
update your separately installed CLI to 0.1.9 to get these fixes.

## 0.1.29 - 2026-12-18

### Fixed

- Project Map now links Prisma foreign keys to the correct columns and shows
  the declared delete action even when a relation name contains text such
  as `references:` or `onDelete:`.

Platform packages include Owlr CLI 0.1.8. If you use the universal extension,
update your separately installed CLI to 0.1.8 to get this fix.

## 0.1.28 - 2026-12-18

### Getting started with this release

- Open **Project Map** from the Owlr AI sidebar and run **Owlr AI: Scan Project**
  in a trusted, local workspace. Each repository needs an initial AI-Assisted Scan
  with Codex or Claude Code, even if it has an older snapshot. Choose one folder
  or **All repositories**, select a model and use **Review input** before confirming.
  The agent may send project metadata and documentation excerpts to its provider.
  Large scans can make several requests and incur charges.
- Owlr saves validated settings in `.owlr/project.json`. Teams can share this
  file and add manual overrides. VS Code validates the settings as you edit.
  Normal scans, refreshes and automatic snapshots run locally. Use
  **AI-Assisted Scan of changes** to review uncovered folders, technologies and
  route styles, or **Full AI-Assisted Scan** to revisit the whole project.
- Native packages use the bundled Owlr CLI 0.1.7 for Project Map. If you use
  the universal extension, update your separate CLI to 0.1.7.
- Claude Code users can run `owlr init` again to add the native `Read` tool
  to the Owlr hook. Live Impact groups these reads by prompt.

### Added

#### Project Map

- Explore code and infrastructure together in **Architecture**. Zoom into
  components, containers, databases and proxies to see responsibilities,
  access checks, ports, images and build jobs. Follow links to Dockerfiles,
  Compose, Kubernetes, Helm, GitHub Actions and GitLab CI.
  Hide warning badges from the footer and review each warning in the inspector.
- Switch to **Structure** to browse the same snapshot by package and folder.
  Follow imports, inspect dependencies and use **Find in map** across
  views or **Reveal File in Project Map** from the editor. Personal notes
  and view preferences stay local.
- Trace possible HTTP calls across repositories. **API** links declarations,
  handlers and matching requests to source lines. Filter by HTTP, WebSocket
  or gRPC, and inspect unresolved calls in the coverage details.
- Route detection covers Express, Hono, Koa, Fastify, NestJS, FastAPI, Spring,
  Go HTTP handlers, Axum and Actix Web. Local scans can reuse registration
  patterns confirmed during assisted setup.
- Explore tables, collections, indexes, key patterns and access sites in
  **Data**. See relationship cardinality and distinguish inferred links by
  their dashed arrows. Supported sources include SQL migrations, Prisma,
  TypeORM, Mongoose, Beanie, SQLAlchemy, SQLModel, Cassandra, Redis and Valkey.
- Browse declared and candidate screens in **Pages**, including Flutter routes.
  Open **Commands** to explore CLI subcommands.
- Compare local changes, staged files or the last commit in **Git**. Use
  **Cleanup** to highlight or isolate potentially unused files and review
  what the scan could cover.

#### Agent activity

- Turn on **Live Impact** to see reads, planned edits, confirmed changes and
  possible effects on dependent files and API handlers. Activity spans every
  workspace folder, including Codex Desktop reads and searches. Recording
  continues with **Follow** off and while you have unsaved edits.
- **Last AI Changes** on the map opens on the latest chat. Select a prompt
  or **Entire chat** to see net changes. Reverting an edit reduces the line
  totals, and fully restored files drop out of the list. Each agent's row
  distinguishes created, modified and deleted files.
- Run **Owlr AI: Toggle AI Blame** to mark lines written by followed agents.
  Hover to see the agent, edit group and time. Filter markers independently
  of playback. Owlr hides markers it can no longer verify.
- Filter **Last AI Changes** and **Browse Change Groups** by agent. The
  workspace remembers the filter, and both views show file counts.

### Changed

- **Follow** keeps the map visible and opens source files beside it. Use
  the footer to switch between Live Impact, Git, Cleanup and recent changes.
  Press Escape to close a list. Large lists load more rows as you scroll.
- Automatic snapshots reuse unchanged files. Manual refresh requests a fresh
  scan. Optional CodeGraph, Graphify and codebase-memory exports provide
  context only during assisted setup.
- `owlr map --format inventory` exports the repository tree. Use
  `--scan-status` to check setup, `--check-config` to validate settings and
  `--assist-plan` to review an assisted scan before starting it.
- `owlr status` reports Gemini CLI hook health separately from Antigravity
  Desktop, including disabled hooks and missing or unreadable settings.

### Fixed

- Live Impact keeps reads and edits with the correct chat across folders.
  A delayed shell deletion stays with the session active when the file
  disappeared. A read without a prompt ID no longer hides the latest prompt.
- Map navigation reuses existing editor groups and opens the correct file
  and line in multi-root workspaces. `owlr read` and `owlr preview` reach
  the editor that owns the file even when run from another directory.
- Map file nodes support keyboard focus, accessible names, Enter and Space.
  Empty tabs stay hidden unless a comparison needs to show removed content.
- Scans resolve TypeScript imports ending in `.js`, preserve distinct apps
  that share paths, and leave ambiguous HTTP calls unlinked. Incremental
  scans retain other registrations and container assignments in the same file.
- Large assisted scans show all parts for review. A broken CodeGraph index
  no longer blocks native scans.
- Prisma links models across schema files, displays embedded MongoDB types
  and handles a closing bracket in a relation name. SQL scans preserve
  `--` in strings and keep foreign keys intact when a table is renamed.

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
