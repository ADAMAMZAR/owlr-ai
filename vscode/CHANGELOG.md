# Owlr AI changelog

## Unreleased

### Added

- Toggle AI Blame to see gutter markers and hover details for verified edits from followed agents. Filter markers by agent independently of Live Follow.
- In the map's **Last AI Changes** list, select a single prompt or **Entire chat** to see the net changes across prompts. A read without a prompt ID no longer hides the latest prompt's changes in that chat.
- **Last AI Changes** starts with the latest chat, so the files an agent read before its first change stay listed. Choose **Latest prompt** to see only the prompt being answered. The choice stays when you switch agent or folder.
- Live Impact lists the files that Claude Code reads with its own Read tool, grouped with the prompt being answered. Run `owlr init` again to update the Claude Code hook.
- A file that an agent created is marked **U** in Live Impact, as in VS Code. Each agent's row says what that agent did, so a file created by one agent and changed by another shows **U** and **M**.
- Live Impact marks shell deletions as **D** for the session active when the file disappeared, even if a different chat starts during verification. The file must be known to that session or tracked by Git, and only one session can be active.
- File cards show lines added and removed in Git and Live Impact. Restoring part of an edit reduces the net counts for the prompt and chat. Component cards in Live Impact also count the files that may depend on the change.
- Click a card in **Architecture** to review its warnings in the inspector. **Warnings** in the map footer hides or shows the yellow badges, and each warning stays in the inspector.
- Follow API references and handlers in the editor beside the map without opening a new editor group for every jump.
- **Live Impact** is a map layer: turn it on in the footer to colour what agents read and change without opening a list. **Last AI Changes**, **Git** and **Cleanup** open their lists from the other side of the footer. While a list is open, the map shows what it lists and Live Impact waits.
- **Find in map** also finds components, modules, services and resources, databases, tables and fields, endpoints, screens and commands, grouped by kind with the current tab's groups first. More results load as you scroll.
- Project Map detects static Express and Hono HTTP routes and links matching client requests.
- `owlr status` reports Gemini CLI hook health in its own section, separate from Antigravity Desktop. It shows how many Owlr hooks are active and whether the settings are missing, disabled or unreadable.
- Project Map detects static FastAPI routes and links matching client requests.
- Filter Last AI Changes and Browse Change Groups by agent with the filter icon in
  the view. Each workspace remembers the selection, and live playback keeps
  following the agent you chose.

- **Architecture** shows code and infrastructure on one zoomable map. Each component is inside all the containers that run it, next to databases, proxies and published images, with requests, data access and declared container dependencies between them. Zoom in for images, ports, responsibilities, Dockerfiles and pipeline jobs.
- Owlr connects containers and components through Dockerfile copies, Compose builds, image names, Helm charts and the builds in GitLab pipelines and GitHub workflows. An AI-Assisted Scan can suggest a component or a role for the remaining containers.
- Set up a scan in the map editor and follow progress by phase. **All repositories** reviews the first part of each inventory and HTTP evidence together. Each additional part can use up to three more agent requests. Normal scans reuse each repository's settings locally.
- Follow possible cross-repository calls from the workspace into the calling and serving components. Inspect the files on both sides. Local authentication checks and a service's possible role for its callers are shown separately.
- Flutter scans reuse exports and tokenize Dart in one pass. The editor shares pending snapshot reads.
- See the project profile and architectural style separately. Explore authentication and authorization responsibilities in Architecture.
- Open Docker, Compose and Kubernetes declarations from Architecture. Inspect resource links and jump to their source lines.
- Review the possible inputs and token cost of an AI-Assisted Scan. The agent can request focused evidence from Rust, refine a local draft and suggest reusable registration conventions. Normal scans recheck those conventions offline.
- Follow a task in **Live Impact**. Inspect reads, planned edits, confirmed changes and direct dependents separately. Each agent has its own color, and you can see the latest work of all agents together or choose one. It records every agent, also with **Follow** off, while you type or when a file has unsaved changes, and lists new sessions before they touch a file.
- With the Project Map on screen, followed files open beside it and the map stays visible. Its tab has the Owlr icon.
- Live Impact follows recognizable Codex Desktop reads and search results without requiring `owlr read`. A split editor keeps the architecture overview and links to other workspace folders visible. Map Follow can switch folders.
- `owlr read` and `owlr preview` reach the editor that owns the file even when a task starts outside its workspace.
- **Live Impact** shows the work of agents in every folder of the workspace, also on the workspace overview, and marks the cards of the other projects. It counts the net result of a task: a file that was created and deleted, or edited back to its earlier content, is not listed. Files that may be affected are marked **R** (related).
- The map blinks where an agent is working: yellow where it changes files and blue where it reads them.
- Close the list of **Last AI Changes**, **Git** or **Cleanup** with its footer button or Escape.
- The **Live Impact** and **Git** panels group files by what happened to them. Each row shows the name, the folder and the time or line counts, and opens the file on the map or in the editor.
- **Git** and **Live Impact** dim what was not touched. A component with created, modified and deleted files mixes green, yellow and red and shows how many of each it has.
- Explore API routes on a continuous, zoomable canvas with color-coded methods. Inspect declarations, callers, file dependencies and data references. Live Impact highlights matching endpoint lines and possible effects separately.
- Explore related routers in zoomable API areas. API info lists only used methods in HTTP order, groups repeated declarations and keeps unresolved evidence in expandable coverage details.
- **Data** opens on the databases a project uses, with their logos, contents and evidence. Choose one to open its board.
- **Data** reads TypeORM, Mongoose, SQLAlchemy, SQLModel and cqlengine models and CQL tables, with their relations. It recognizes PostgreSQL, MySQL, MariaDB, SQLite, SQL Server, Oracle, MongoDB, Cassandra, Redis, Valkey, Elasticsearch and other databases from dependencies, clients, connection URL schemes and container images.
- **Data** shows the Redis and Valkey key patterns that JavaScript, TypeScript and Python code builds, with their type, expiry and uses.
- Explore the database on a zoomable board in **Data**. Arrows show references with their cardinality for SQL tables and MongoDB collections, join tables are marked and dashed arrows mark references inferred from a field name. Select a title for indexes, access sites and everything that references it.
- Filter mixed API maps by protocol. Normal Scan detects FastAPI WebSockets and explicit NestJS gRPC handlers. Keyboard focus follows the rounded edges of API areas, groups and rows.
- Review suggested import roots, possible guards and API areas during assisted setup. Local scans recheck FastAPI mounts, prefixes and scoped security dependencies without another agent request. Suggested mounts stay out of HTTP matching.
- Review reusable registration helpers during AI-Assisted Scan. Normal scans follow supported FastAPI registrations, Flutter route builders, Python database factories, CLI helpers and local workflow references without an agent.
- Browse declared or candidate screens in **Pages**. File icons identify common languages.
- Project profiles, CLI commands, static Flutter route registries, Cassandra client and CQL evidence, and optional model-specific reasoning effort for assisted setup. Personal notes and view preferences stay local.
- **Git** shows the branch, file changes and line totals for local, staged and last-commit comparisons. **Cleanup** can highlight, hide or isolate potentially unused files and explains coverage limits.
- Explore responsibilities inside a component in **Architecture** and browse the same snapshot by folder in **Structure**. Focus a card for extra links and follow static references to declared document accesses.
- AI-Assisted Scan can classify internal directories. Normal scans reuse validated rules for new files and work without an installed agent.
- Project Map arranges components by role, distinguishes duplicate app names and shows local technology icons.
- Inspect possible HTTP connections from named Dart, JS/TS and Python requests to mounted routes. The optional repeat AI-Assisted Scan can classify additional observed call signatures.
- Explore MongoDB schemas declared with Beanie, including embedded Pydantic models, links, indexes and source locations for reads and writes.
- Project Map groups files by package and folder across languages. The CLI also exports a repository tree with `owlr map --format inventory`.
- Explore large maps one level at a time with breadcrumbs, Back and paged folders. Find in map can reveal a file from anywhere in the selected folder's snapshot.
- Project Map recognizes Express, Koa, Hono, Fastify, Flask, Spring Boot, Gin, Echo, Chi, Axum and Actix Web from every manifest, including `requirements.txt`, `go.mod`, `pom.xml` and Gradle build files, and shows NestJS with its own icon instead of Node.js.
- After an AI-Assisted Scan confirms them, normal scans read routes declared with Express, Koa, Hono and Fastify, including mounts across files, as well as Spring controllers, Go `net/http`, Gin, Echo and Chi handlers, and Axum and Actix Web routes.
- The Project view lists what the saved AI-Assisted Scan does not cover yet, such as a new folder, technology or route style. **AI-Assisted Scan of changes** reviews only those items and keeps every other decision.
- The Owlr AI sidebar and workspace overview connect repository navigation, file search and the active editor. Inspect a node or link to see its evidence, including dependencies outside the current view.
- Project Map supports manual component overrides, Dart and Python imports, selected Flutter and FastAPI routes, database client references and file-level dependency comparisons. Local Graphify and codebase-memory-mcp exports are opt-in.

### Changed

- The map lists show placeholders while they load and add rows as you scroll. **Git** starts reading when the pointer reaches its button and runs its Git commands in parallel.
- **Follow** on the map sits next to the zoom controls. While it is on, a dot blinks in its icon.
- The map has one **Scan** button for a Normal Scan. Its arrow offers **AI-Assisted Scan of changes** and **Full AI-Assisted Scan**.
- Browse Change Groups shows each group's file count, like the Last AI Changes view.
- The first Project Map scan per repository requires **Owlr AI: Scan Project**. Choose Codex or Claude Code and a model, review the metadata and confirm. Owlr saves validated hints in `.owlr/project.json`. Automatic scans stay local. Run another AI-Assisted Scan explicitly to replace those hints.
- Project Map has a new toolbar, node icons and zoom controls. Search the current view by name, file or row, and hover or focus a node to highlight its connections.
- In Architecture, click or press Space to inspect and double-click or press Enter to explore. Generated code, documentation, build artifacts and detected third-party bundles appear separately under Supporting files.
- Automatic map snapshots can reuse unchanged source text in a short-lived local CLI process. Refresh map always requests a fresh scan.
- In an AI-Assisted Scan, Owlr proposes each directory's technologies and route styles with their evidence, and the agent confirms or corrects them. Normal scans apply these decisions. A large project is reviewed in several parts instead of being cut to fit one request, and the confirmation shows the number of requests.
- CodeGraph, Graphify and codebase-memory exports only help the agent during an AI-Assisted Scan. Scans no longer take routes or links from them.
- NestJS routes come from a syntax tree, so decorators across several lines, prefixes from constants, including imported ones, and `@Controller({ path })` are read.

### Fixed

- Incremental scans keep other HTTP clients, wrapper signatures, registration helpers and container assignments in the same file.
- Native packages use the bundled CLI for Project Map even when an older CLI is installed globally.
- Large assisted scans can preview all parts and their evidence, including workspaces with more than 32 parts in total.
- Live Impact records the files that a session changes in another folder of the workspace, and the Codex Desktop edits that the editor does not follow.
- Opening a file again from Project Map reuses its existing editor group, including an inactive tab.
- Project Map follows TypeScript imports that end in `.js`.
- Prisma schemas for MongoDB appear as collections with their embedded types. Relations between models in different schema files are linked instead of listed as columns.
- Project Map hides empty tabs for each repository and keeps tabs with removed content available during comparisons. Outgoing requests alone no longer open an empty **API** tab.
- Project Map keeps each workspace folder's comparisons and file links separate, including prompts that edit multiple folders.
- Applications can share page URLs and API paths without losing entries in Project Map or its comparisons. Ambiguous HTTP calls stay unlinked.
- A broken CodeGraph index no longer blocks native map scans. Owlr checks indexed routes and handlers against the source files, including non-JavaScript files.
- Project Map file nodes can now be focused with the keyboard, expose accessible names, and open their files with Enter or Space.
- Project Map no longer crashes when a Prisma relation name contains a closing bracket before the field list.
- Project Map now preserves `--` inside SQL strings and keeps foreign key relationships intact when a migration renames a table.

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
