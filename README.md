<p align="center">
  <img src="vscode/media/icon.png" width="112" alt="owlr logo: an owl with one orange eye for Claude Code and one blue eye for Codex">
</p>

<h1 align="center">owlr</h1>

<p align="center">
  <strong>Watch your agent use your editor, and see the map of what it builds.</strong><br>
  For Claude Code, Codex and Gemini in VS Code, Cursor and Antigravity IDE.
</p>

<p align="center">
  <a href="https://marketplace.visualstudio.com/items?itemName=JJordan0C.owlr"><img src="https://vsmarketplacebadges.dev/version-short/JJordan0C.owlr.svg?label=VS%20Marketplace&amp;color=007ACC" alt="VS Code Marketplace version"></a>
  <a href="https://open-vsx.org/extension/JJordan0C/owlr"><img src="https://img.shields.io/open-vsx/dt/JJordan0C/owlr?label=Open%20VSX%20downloads&amp;color=8E44AD" alt="Open VSX downloads"></a>
  <a href="https://github.com/JJordan0C/owlr-ai/stargazers"><img src="https://img.shields.io/github/stars/JJordan0C/owlr-ai?style=flat&amp;label=Stars&amp;logo=github&amp;color=E3B341" alt="GitHub stars"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/JJordan0C/owlr-ai?label=License" alt="MIT license"></a>
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="#documentation">Documentation</a> ·
  <a href="https://github.com/JJordan0C/owlr-ai/discussions">Discussions</a> ·
  <a href="vscode/CHANGELOG.md">Changelog</a> ·
  <a href="CONTRIBUTING.md">Contributing</a>
</p>

owlr started with one question: what is the agent doing in my editor right
now? It shows you. The files the agent reads open at the lines it reads, its
edits are typed out live behind a cursor with its name, and its shell commands
run in a terminal tab you can see.

Agents write most of the code now, and we are told our job is to keep a clear
map of the project. **So where is that map?** owlr draws it from your
repository: components, pages, HTTP routes, the database and the calls that
connect them. While the agent works, the map lights up what it reads and
changes, right beside the code it is writing. Every prompt leaves a structural
diff you can review.

<p align="center">
  <img src="docs/media/map-live.gif" width="100%"
       alt="A prompt in Claude Code lights up the cards it reads and changes on the Project Map while the new code is typed live beside the map">
</p>

## What you get

**Watch the agent use your editor.** Set **Follow** to **Auto** and each file
the agent reads or edits opens in your IDE. Edits are replayed as they happen,
with a cursor tagged with the agent's name: orange for Claude Code, blue for
Codex. With Claude Code the text appears while the model is still generating
it. Pause the replay, speed it up or skip to the result.

<p align="center">
  <img src="docs/demo.gif" width="100%"
       alt="Claude Code edits two React components, one prompt each, while owlr replays every edit live in the editor">
</p>

**A map of the real project.** Project Map builds a local, deterministic view
of the repository: components and modules, pages and the links between them,
HTTP routes and the client calls that reach them, tables and relations. A
one-time AI-Assisted Scan confirms the technologies and conventions. Every scan
after that runs on your machine.

<p align="center">
  <img src="docs/media/map-explore.gif" width="100%"
       alt="Exploring the Project Map: the architecture overview, the layers and routes of the API, the database tables and the page graph">
</p>

**See what the agent touches.** **Live Impact** colours the cards an agent
reads and changes, one colour per agent, and marks the files that may depend on
them. With **Follow** on **Auto**, each file opens beside the map, so you see
the structure and the code change together.

**Review what each prompt did.** Every prompt becomes one group in **Last AI
Changes**, linked to the commit that contains it. Its **Structure** node sums
up what the prompt did to the architecture, for example `+1 table, +3 routes,
+1 page`. Pick the prompt on the map to see additions in green, changes in
yellow and removals in red.

<p align="center">
  <img src="docs/media/prompt-diff.gif" width="100%"
       alt="Selecting a prompt on the Project Map highlights the routes, table and page it added, then Last AI Changes lists its files">
</p>

**Agent commands you can see.** `owlr run` executes the agent's shell commands
in a visible terminal tab, in VS Code or in Windows Terminal when the editor is
closed, and returns the exit code to the agent.

**Local by default.** Agent hooks talk to the editor over `127.0.0.1`,
authenticated with HMAC. Scans, snapshots and diffs run locally and never enter
the agent's context. Only an AI-Assisted Scan that you start sends metadata,
filtered documentation excerpts and code structure to your agent's provider.

## Quick start

1. Install **Owlr AI** from the
   [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=JJordan0C.owlr),
   or from [Open VSX](https://open-vsx.org/extension/JJordan0C/owlr) for
   Cursor, Antigravity IDE, Windsurf and VSCodium:

   ```powershell
   code --install-extension JJordan0C.owlr
   ```

2. Open a trusted project and choose **Install & Set Up Agents** when the
   extension asks. It installs the `owlr` CLI and runs `owlr init`, which adds
   Owlr's hooks and skill to the agents you select. [Setup](docs/setup.md)
   covers each platform, Codex hook review, Gemini and Antigravity.
3. Run **Owlr AI: Scan Project**. Choose **Codex**, **Claude Code** or
   **Gemini**. The map shows [how Owlr will contact each agent](docs/project-map.md#choosing-an-agent)
   and explains why an unavailable option is disabled.
   In Antigravity IDE, Owlr can use the Google extension's local backend
   without a separate CLI installation. Choose the Gemini model in Owlr.
   The first scan asks your agent to confirm the repository's technologies
   and conventions. It can use substantial tokens, so check **Review input**
   before you start it. Later scans are local.
4. Click **Owlr AI (Off)** in the status bar and choose **Auto**. Open the map,
   turn on **Live Impact** and start a new agent session in the folder.

Run `owlr status` in the project to check the editor connection and agent setup.

## Works with

- **Agents:** Claude Code, Codex (CLI and Desktop) and Gemini CLI, plus Gemini
  edit tracking in Antigravity Desktop.
- **Editors:** VS Code, Cursor and Antigravity IDE, plus Windsurf and VSCodium
  through Open VSX.
- **Platforms:** macOS (Apple Silicon and Intel), Linux x64, ARM64 and ARMv7,
  Alpine and Windows x64. The standalone terminal needs Windows Terminal.
- **Map scanners:** TypeScript and JavaScript (Next.js, NestJS, Express, Koa,
  Hono, Fastify), Python (FastAPI), Dart and Flutter, Go, Spring, Axum, Actix
  Web, Prisma, SQL and CQL. See [all sources](docs/project-map.md#command-line-and-scanners).

## The CLI at a glance

```powershell
owlr status                           # watch settings, editor connection, agent setup
owlr map --out before.json            # structural snapshot of the repository
owlr map diff before.json after.json  # what a change did to the structure
owlr map --format mermaid > MAP.md    # the map as Mermaid diagrams
owlr run 'cargo test'                 # an agent command in a visible terminal
owlr read src/main.rs 10 40           # print lines and highlight them in the editor
owlr selection                        # the current VS Code selection as JSON
```

The [CLI reference](docs/cli.md) lists every command.

## Documentation

| Page | What it covers |
| --- | --- |
| [Setup](docs/setup.md) | Installing the CLI, agent setup and preferences, the Windows installer, Antigravity Desktop. |
| [Project Map](docs/project-map.md) | The first scan, views, Live Impact, change review, scanners and configuration. |
| [Follow agents](docs/follow.md) | Follow modes, live writing, Codex previews, typing speed, Send to, Collect Open Tabs. |
| [Agent terminals](docs/terminal.md) | `owlr run` in VS Code and Windows Terminal, RTK output filtering. |
| [CLI reference](docs/cli.md) | Every command and its options. |
| [How owlr works](docs/architecture.md) | The listener protocol, hook events for other agents, the extension's modules. |
| [Development](docs/development.md) | Building from source, tests, Marketplace packages and releases. |

## Community

Ask questions and share ideas in
[Discussions](https://github.com/JJordan0C/owlr-ai/discussions). Report bugs
and request scanners or features in
[Issues](https://github.com/JJordan0C/owlr-ai/issues). General feedback goes in
[#1](https://github.com/JJordan0C/owlr-ai/issues/1). Before you open a pull
request, read the [contribution guide](CONTRIBUTING.md).

### Contributors

Thanks to everyone who has made owlr better:

<p align="center">
  <a href="https://github.com/JJordan0C/owlr-ai/graphs/contributors">
    <img src="https://contrib.rocks/image?repo=JJordan0C/owlr-ai&amp;columns=12" alt="Avatars of the people who have contributed to owlr">
  </a>
</p>

### Star history

If owlr helps you see what your agents do, a ⭐ helps others find it.

<p align="center">
  <a href="https://www.star-history.com/?type=date&amp;repos=JJordan0C%2Fowlr-ai">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=JJordan0C/owlr-ai&amp;type=Date&amp;theme=dark">
      <img src="https://api.star-history.com/svg?repos=JJordan0C/owlr-ai&amp;type=Date" width="640" alt="GitHub stars over time for JJordan0C/owlr-ai">
    </picture>
  </a>
</p>

## License

[MIT](LICENSE)
