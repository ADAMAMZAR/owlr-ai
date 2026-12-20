# Project Map

Open **Owlr AI: Show Project Map** in a trusted, local VS Code workspace.
The Rust CLI owns discovery, validation,
dependency resolution and snapshots. The extension groups that evidence into
views. Browsing, filtering and searching use the displayed snapshot.

## First scan

Run **Owlr AI: Scan Project** or use **Start AI-Assisted Scan** on the map.
In a multi-root workspace, choose **All repositories** or a single folder.
Choose [Codex, Claude Code or Gemini](#choosing-an-agent).
Codex models come from the app server when available. Claude Code offers
aliases and exact IDs. Both CLIs also accept a model ID you enter.
If the selected model advertises reasoning
levels, leave **Model default** selected or pick a level. Higher effort may
increase latency and cost. Use **Review input** to inspect the initial
request, follow-up instructions and each available evidence item.
**One assisted scan can use substantial tokens and incur charges.** Your
agent may send project metadata, filtered documentation excerpts, dependency
names and code structure to its provider using your existing account.
Even filtered excerpts may contain sensitive project information. Cancel before starting
to leave the repository unchanged. No agent runs on opening the map.

Each root needs one successful setup, including projects with only manual
hints or old snapshots. The versioned `assisted` section of `.owlr/project.json`
records completion, even if the agent abstains on every question. A shared
configuration works for the whole team. Removing this section requires setup
again. **Normal Scan**, Refresh and automatic snapshots run locally without
an agent. On the map, **Scan** runs a Normal Scan. Its arrow offers
**AI-Assisted Scan of changes** and **Full AI-Assisted Scan** only on request.

**Last scan** shows the local date and time of the last scan you completed
from the map or **Scan Project**. After a Normal Scan, **Last AI** shows the
model and completion time of the last AI review. Opening the map and
automatic snapshots leave these times unchanged.

Select **AI scan history** to see completed reviews, newest first, for the
selected repository or workspace. A joint scan appears once in the workspace.
Each entry shows the agent, selected model, scan type, scope and any explicit
reasoning effort. **Duration** runs from confirmation through validation,
snapshot generation and display. **Tokens** adds up the usage reported by
the provider across every request, including follow-ups. A joint review
counts once across all repositories. The total can include cached tokens
and does not indicate the amount billed.

Missing values show as **Unavailable**. This includes earlier history entries
and token counts for editor models, Desktop or any scan where a request
lacks usage data. Automatic model selection and Desktop may leave the exact
model unknown. Owlr stores these details locally in the editor's workspace
state, without prompts or replies. Earlier scans and scans from other
workspaces are unavailable.

To start over, open the arrow beside **Scan** and choose **Reset Project Map…**.
In a workspace, choose one repository or **All repositories**. Check the
folders in the confirmation dialog. Reset removes the generated `assisted`
section from each selected `.owlr/project.json` and keeps manual settings,
source files and historical snapshots. If you share that file in Git, the
reset appears as a local change. Reset clears the current scan time and
keeps **AI scan history**. The map returns to **Set up Project Map**.
No agent runs until you start and confirm a new assisted scan.

Choose scope, agent, model and reasoning effort inside the map. **Review
input** shows the exact starting prompt and the evidence available for
follow-ups. Filter long lists by name or path. Evidence numbers start at
zero in each repository. After confirmation the map shows local discovery, agent rounds,
validation, saving and snapshot generation as they happen. **Keep working**
minimizes progress. Select the progress label to reopen it.

An assisted workspace scan has one confirmation. The first part of every
repository shares up to three requests. Each additional part is reviewed
separately and can use up to three more requests. Rust reads the folders
locally, then pairs possible HTTP callers
and handlers. The agent sees numbered inventories together with filtered
file and symbol references on both sides. The contract summary omits URL
values. Each folder's choices use its own inventory. The agent can suggest
the role a service plays for its callers. Only the local matcher creates
candidate links. Review the combined input before sharing multiple projects.
If any folder needs setup, this operation replaces assisted hints in **all**
selected folders. Select an individual folder to set it up separately.
Rust checks all answers and rechecks every inventory before saving. Each
file is replaced individually. A filesystem error during saving can leave
some completed configurations in place. Owlr reports how many were saved.

Rust proposes and the agent decides. Rust builds the inventory and the
available lookups locally, and lists what it found with its evidence: for
each directory, the technologies from its manifests, imports and files, and
the route declaration styles it could read there with their counts. The
agent confirms, rejects or adds technologies and styles from a closed list,
classifies components and areas, and can suggest Python import roots,
possible access checks, router groups and reusable registration functions.
Rust checks only that each answer uses known indexes and values.

Nothing is cut to fit a request. A large project is reviewed in parts, up to
32, and the confirmation shows how many requests that takes. Each part has
up to three requests: the initial choices, then specific evidence the agent
asks for by number. Rust tries the draft in memory and batches relevant
lookups and unresolved cases for refinement. The session ends early when no
further evidence is needed.

Normal scans apply the saved decisions locally. A confirmed route style reads
new files under that directory, so a new NestJS controller or Express router
appears without AI. Each scan also lists what the decisions do not cover yet:
a new directory, technology, route style, container or HTTP client, or a
decision whose directory no longer exists. The **Not covered by the
AI-Assisted Scan** entry in the Project view shows the list. **AI-Assisted
Scan of changes** reviews only those items and adds the answers to the saved
decisions. **Full AI-Assisted Scan** reviews everything again. Until a review
decides, a directory keeps the styles that Owlr read before reviews existed:
NestJS, Next.js, FastAPI and Flutter. A setup from an earlier version lists
its technologies and styles as not yet verified.

### Choosing an agent

The map checks for usable connections on each assisted scan. All three
agents stay visible. A disabled option explains what Owlr could not find.
Detection checks local installations and editor capabilities. The provider
still checks your sign-in, model access and quota. Review the connection
shown before starting. Owlr never retries a failed request on another account.

| Agent | Connections in order of preference |
| --- | --- |
| Codex | Codex CLI, a native CLI bundled with Desktop or the Codex extension, then an editor model identified as Codex from OpenAI |
| Claude Code | Claude Code CLI, a native CLI downloaded by Claude Desktop or bundled with the Claude Code extension, then an Anthropic Claude editor model |
| Gemini | Antigravity (`agy` on PATH or the Google extension's backend), Gemini CLI, a Google Gemini editor model, then Antigravity Desktop |

An editor extension can provide its agent without a separate installation.
Owlr checks the installed extension for a compatible executable. A chat
button alone cannot start an automated scan. The editor model API can
answer directly without files, chat messages in a panel or tools.

### Gemini in Antigravity IDE

Open the Google Antigravity extension in the IDE or VS Code and sign in.
After the extension sets up its local backend, choose **Gemini** and a
model in Owlr. You do not need to install a separate CLI. Owlr checks PATH
and then `~/.gemini/bin/agy` (`agy.exe` on Windows), even if your terminal
cannot find the command. If the backend is still installing, reopen the scan
after setup finishes. Owlr leaves the IDE settings and clipboard unchanged.

Use **Review input** to inspect the evidence before confirming. For each
request, Owlr starts a fresh Antigravity process in an empty directory.
The prompt and answer travel through standard input and output. Owlr denies
tool actions for the session, requests structured output when supported and
validates the final answer locally. Antigravity may still load your hooks
and MCP servers. Owlr ignores its own Google hooks during the scan.

After each request, Owlr asks `agy` to remove only the new scan conversation
from local history. The opening and final events must identify the same
conversation, even if the request failed. Owlr never lists your chats or
selects them by date. If the ID is uncertain or cleanup fails, the scan
reports that a conversation may remain. An interrupted scan can also leave
a conversation behind. This cleanup applies only to the `agy` connection.

### Gemini in Antigravity Desktop

Owlr uses Desktop only when it finds no automatic Gemini connection. Open
the first selected repository in Desktop and select Gemini. For each round,
Owlr opens a [prepared message](https://antigravity.google/press/) in the app.
Check the repository and model, then press Enter. The link carries only
delivery instructions and relative file names. The agent reads the reviewed
prompt from `request.json` and writes `answer.json` in the same temporary
`.owlr/scan-…` directory. Desktop may ask for file access or include extra
context. Owlr waits up to two minutes per reply and removes the temporary
files when it stops waiting. **Cancel scan** discards the draft. A message
already sent can finish later and leave a file behind. Owlr never reuses it.

### Command-line scans

The equivalent CLI flow uses a signed-in Codex, Claude Code, Gemini CLI
or Antigravity CLI installation with non-interactive support. Use `gemini`
with model `auto` or a Gemini model ID, or `antigravity-cli` with a Gemini
ID listed by `agy models`. On Windows, Owlr uses native binaries or runs
the Gemini CLI npm entry point with Node.js. It never runs shell wrappers.
Use a model ID available to your account and replace `ID` with the reviewed
plan's identifier.

```sh
owlr map --scan-status
owlr map --assist-plan
owlr map --assist --agent claude-code --model sonnet --plan-id ID
owlr map --out snapshot.json
```

For a review of the uncovered items only, pass `--incremental` to both
commands. It requires an earlier assisted scan of the same folder.

```sh
owlr map --assist-plan --incremental
owlr map --assist --incremental --agent claude-code --model sonnet --plan-id ID
```

`--assist-plan` runs local discovery. Its version 2 output includes the
initial `prompt` of every part, follow-up `guide`, possible `context` results,
agents, the number of `pages`, `maxRounds` and plan `id`. Keep this preview private. The CLI now requires `--plan-id ID`
to authorize that preview. VS Code passes it automatically. Update the CLI
and extension together to use the new flow. A failed agent, stale preview or
invalid answer leaves the existing configuration in place. Only the final
validated hints replace the `assisted` section. Run `owlr map` for the
deterministic snapshot.

For a joint setup, use the same ordered folders for both commands.

```sh
owlr map ./client --workspace-plan --peer ./service
owlr map ./client --workspace-assist --peer ./service --agent claude-code --model sonnet --plan-id ID
```

Repeat `--peer` for additional folders, up to 64 in total. The version 3
preview includes a single identifier bound to all inputs, the number of
repositories and the count of candidate contract summaries. The combined
prompt is limited to 256 KiB per round. See the [workspace
instructions](../skills/project-map/WORKSPACE.md). Older CLI clients can
still use the separate `--assist-plan --peer` previews and aggregate counts.

For Codex, the picker reads the selected model's
[supported reasoning efforts](https://developers.openai.com/codex/app-server/#list-models-modellist).
The CLI passes an explicit `--effort LEVEL` through
[`model_reasoning_effort`](https://developers.openai.com/codex/config-reference/).
For Claude Code, Owlr intersects the
[documented model levels](https://code.claude.com/docs/en/model-config)
with the installed CLI's `--help` output. Aliases and unknown capabilities
keep the default. Organization limits can cap the requested level.

Rust embeds the [Project Map skill](../skills/project-map/SKILL.md) and
[follow-up instructions](../skills/project-map/REVIEW.md). Each request is
limited to 48 KiB of input per folder before combining. The first request covers up to 64
directories with language counts, detected technologies, up to 10 child
directory names and 3 candidate entry points each. It also includes up to 40
file and receiver pairs and 40 observed HTTP wrapper signatures (file,
callee, method and path argument names, occurrence count). Up to 128
internal directories include language names, file counts and local signals
such as widget declarations, state classes or HTTP handlers. Large projects
share the input budget between components, internal directories and API
candidates. These may include up to 16 relative import roots, 48 local
function names with their file paths and usage counts, and 96 router
files or folders with their service and endpoint counts. Up to 48 registration
helpers share this budget. Each entry gives the helper kind, relative file,
name and number of matching uses.

The inventory lists up to 64 numbered lookups. The available results share
a separate 48 KiB budget, with at most 1,536 bytes per result. Rust samples
up to 48 documentation files and 48 manifests, each up to 128 KiB. It can
extract short architecture lines, package names, local imports, call shapes,
registration signatures and example use locations. Repeated import and call
samples within a component share one lookup with a file count. Each follow-up includes
up to eight new results, relevant draft choices and local questions such as
an unresolved router mount. A result is sent at most once. Byte limits
bound the input Owlr supplies. The model's token usage and pricing vary.

External agent CLIs run in a temporary directory with tool restrictions.
Antigravity Desktop uses its own permissions. Owlr accepts only supported
categories, inventory indexes and mappings to observed parameter positions.
Rust checks the proposed positions against the definition and replays
the convention at a matching
call site. Owlr saves no documentation excerpts, agent transcript or tool
responses in the configuration. It rechecks the reviewed inputs before saving. Normal
scans check for an actual literal request before considering a client hint.
Cross-repository matches remain candidates.

## Manual settings

For a project where package boundaries alone are misleading, edit the
manual fields of `.owlr/project.json` in the repository root. This example
shows just those fields. Preserve the existing `assisted` section.

```json
{
  "version": 1,
  "components": [
    {
      "path": "apps/portal",
      "name": "Portal",
      "kind": "frontend",
      "entryPoints": ["apps/portal/lib/main.dart"]
    },
    { "path": "services/catalog", "name": "Catalog", "kind": "service" }
  ],
  "roles": { "ops": "infrastructure", "tools/runtime": "thirdParty" },
  "responsibilities": { "apps/portal/lib/controls": "ui", "services/catalog/dispatch": "jobs" },
  "exclude": ["experiments"],
  "providers": { "codegraph": true, "graphify": false, "codebaseMemory": false }
}
```

Manual components override assisted components at the same path. Running
AI setup again replaces only `assisted` and preserves manual values. The
extension ships a [local JSON schema](../vscode/media/project.schema.json).
Run `owlr map --check-config` to validate syntax and paths without generating
a snapshot. The command exits unsuccessfully for a missing file or any
diagnostic. Once initialized, normal scans report invalid manual settings
and keep valid entries when individual component or path hints fail.
Repair malformed JSON before running setup.
Check these before relying on an exclusion.

- Use existing relative paths with forward slashes. Paths are literal.
  Absolute paths, empty segments, `.` and `..` are rejected. The configuration
  is limited to 256 KiB. Unknown fields and versions are rejected.
- A component names a nonempty directory. The closest package manifest or
  configured component owns a file. A component at a package root can supply
  the display name and kind. Entry points are repository-relative files
  inside the component. A kind describes intent and creates no graph edges.
- `include` restricts the scan to the listed files and subtrees when at least
  one path is valid. `exclude` wins. Include relevant manifests too.
  Hints cannot recover hidden paths or directories skipped during discovery.
- The closest `roles` entry overrides classification. Source, infrastructure,
  configuration, tests and workflows remain eligible for the map. Documentation,
  generated content, third-party bundles and artifacts are listed separately in
  the sidebar. For instance, an embedded Python runtime is detected when
  package distribution metadata and a native extension share a directory.
  A role of `source` can restore a misclassified source subtree.
- Use `responsibilities` to group files in **Architecture**. A directory rule
  also applies to new files under it, up to the next package or component.
  The most specific manual rule wins. Local observations such as HTTP handlers,
  database access and test roles take precedence over assisted suggestions.
  Remaining files use saved suggestions, then naming and declaration
  conventions. Unclassified files stay under **Other sources**.
  Invalid or missing paths produce diagnostics. Grouping creates no links.
  Use `authentication` for identity verification, `authorization` for
  role and permission checks and `security` for shared or ambiguous code.
  The scanner can refine an older assisted `security` label from local calls
  such as `verify_password` and `has_permission`. The labels describe
  responsibilities and provide no guarantee of endpoint protection.
- `owlr map --format inventory` shows discovery and automatic classification
  before configuration, including passive assets. It reads no source contents.
  The main snapshot omits manifests and passive assets from module membership.
- The optional `assisted.api` section holds `roots` (relative directories),
  `guards` (file and function name pairs) and `domains` (router paths mapped
  to representative paths in the same service). A directory rule covers new
  files. Rust checks the paths, imports, declarations and uses on each scan.
  Update the CLI and extension together before saving these new hints.
- `assisted.registrations` identifies reusable functions. For example, a
  reviewed service can contain `{"kind":"http","file":"api/routes.py","name":"expose"}`
  in this array. The file is the definition site. Calls can live in other
  source files within the same package or component. Owlr stores no argument
  positions, URLs or function bodies in the hint. A missing definition, a
  different kind or a lack of matching calls makes the hint inactive.
  The available kinds are `http`, `websocket`, `router`, `mount`, `store`,
  `command`, `workflow` for Python and `page` for Dart. See
  [Interpret the evidence](#interpret-the-evidence) for the supported patterns.
- `assisted.technologies` and `assisted.routeStyles` hold the agent's
  verdicts by directory, such as `{"apps/api":["nestjs","node"]}` and
  `{"apps/api":["nest"]}`. An empty list rejects every proposal for that
  directory. Technology IDs are `next`, `react`, `nestjs`, `express`,
  `fastify`, `koa`, `hono`, `fastapi`, `django`, `flask`, `flutter`, `spring`,
  `gin`, `echo`, `chi`, `axum`, `actix`, `tauri`, `node`, `go`, `docker` and
  `kubernetes`. Route styles are `nest`, `next`, `fastapi`, `flutter`,
  `express`, `koa`, `hono`, `fastify`, `spring`, `go-http`, `gin`, `echo`,
  `chi`, `axum` and `actix`. `assisted.reviewed` holds short fingerprints of
  the items the agent decided on, so a scan can tell what is new. Version 2
  of the `assisted` section adds these fields.
- `assisted.containers` names the component inside a Compose service,
  Kubernetes workload or Helm chart, such as
  `{"file":"compose.yaml","name":"shop","component":"apps/web"}`. A container
  that runs no component has a `role` instead: `service`, `database`,
  `broker`, `proxy` or `tool`. The agent is asked only about containers
  without other evidence. Components chosen this way stay possible matches,
  and a build, image or mount found by a later scan replaces them. See [Explore infrastructure](#explore-infrastructure).

Review the configuration before sharing it. Owlr stores neither API keys
nor the selected model in the file. Provider
exports, indexes and other local state can contain private information.

The optional `profile` at the root or on a component accepts `web`, `mobile`,
`desktop`, `cli`, `service`, `library`, `worker`, `infrastructure`, `mixed`
and `other`. New assisted scans save a repository-wide `assisted.profile`
even when all source files belong to subprojects, unless a manual profile
already exists. An optional `architecture` distinguishes `monolith`,
`modularMonolith`, `microservices` and `distributed`. It can remain absent
when evidence is insufficient. Root-level manual values override assisted
ones. Native evidence still determines which tabs have content.
The setup prompt may also include root language counts, root
technologies and up to five root entry candidates. The generated section
uses compact JSON. Manual settings stay indented. Share `.owlr/project.json`
after reviewing it. Keep optional provider exports such as
`.owlr/codebase-memory.json` private. Owlr never edits a project's ignore rules.
Personal notes, the connection filter and activity history
use local VS Code workspace storage.

## Explore infrastructure

**Architecture** is one map of code and infrastructure. Each component is
inside the containers that run it, and the header of the frame lists all of
them, from Compose, Kubernetes and Helm. A dashed frame is a possible match.
Databases, proxies and other published images have a card of their own. A
database that the code uses and the container that runs it are the same card.
Several containers of the same database stay separate. Then `depends_on`
decides which one a service uses.

Clients are on the left, followed by gateways, services, data and external
systems. Containers and folders without a connection are below them. The
legend explains the lines: requests, data, code and the dependencies that
Compose or an Ingress declares. Owlr leaves out a declared dependency when the
code already shows the same connection. Select the line to see both.

From a distance a card shows its name and technology. Zoom in to see the
image, ports and replicas of every container, the responsibilities of the
component with their counts, its Dockerfile and the pipeline job that builds
it. Select a row to open it. Hover or focus a card to follow its connections.
A repository with a single application and no other container shows its own
parts inside one frame.

Select the header of a frame for the container or the card for the component.
The inspector of a component lists its containers, its Dockerfile and the
pipeline jobs that build it. Open a container to find its declaration among
all the resources of that technology. Dockerfile cards identify the build directory or a component at that path.
They do not establish which cluster runs an image. Select a resource to inspect its
connections. Follow a link to another resource, or use **Source** to open
the declaration in an existing editor tab. Search across the board by name,
kind, file, namespace, image or port. Each page contains up to 20 resources.

The local scanner reads Dockerfile and Containerfile build stages and exposed
ports, Compose services, local builds and same-file `depends_on` declarations.
Build paths must resolve to an inventoried file.

A container is connected to a component by evidence, never by a similar
name alone:

1. The `COPY` and `ADD` sources of a Dockerfile show what an image contains.
   The build context comes from Compose or a pipeline when one declares it.
   A Dockerfile that copies several components equally stays unconnected.
2. A service is connected to a Dockerfile by its `build` section, or by an
   image that a build in the project produces. Owlr reads those builds from
   `.gitlab-ci.yml` with its local includes and from `.github/workflows`. It
   follows variables, GitLab templates, matrices, `docker build`, Buildah,
   Kaniko and the Docker build action without running anything.
3. A bind mount of a component folder gives a possible match.
4. Otherwise an AI-Assisted Scan can choose the component.

Variable parts of an image name, such as a branch, appear as `*`. They must
be in the same position on both sides. The map receives the file, line and
name of a job. Commands, variable values and registries stay out of it.
Remote includes, reusable workflows and composite actions are not read.

For Kubernetes, it reads
literal YAML workloads, Services, Ingresses and selected supporting resources.
Dashed arrows on the boards indicate possible Service selectors and Ingress backends.
Matches require the same explicit namespace or, if both omit it, the same
directory. A namespace may occur in multiple clusters. Owlr does not consult
a running cluster, render templates or follow YAML aliases. The board
omits Secret resources, environment values and registry prefixes.

A local Helm chart with a workload is one resource. Its images come from the
values that the templates use, also when the parent chart sets them. Owlr
does not render the templates, so ports, replicas and links of a chart are
missing. A dependency from a chart registry is listed by name.

Well-known images, such as PostgreSQL, RabbitMQ or NGINX, are recognized by
their exact repository name. An AI-Assisted Scan can give a role to the others.

## Follow a task and review changes

Select a repository and choose a layer or a list in the map footer.

While the map is on screen, files that Owlr follows open in another editor
group, to the right of the map if none is in use. The map stays visible.

Git and Live Impact keep the touched cards bright and step back the rest of
the map. Cards connected to a change stay between the two. Nothing is hidden,
and pointing at a card still shows all its links. A count on the border says
how many files were created (`+`), modified (`~`) and deleted (`−`). In Live
Impact it also says how many files may depend on the change. The card of a
single file counts the lines added (`+`) and removed (`−`) instead, when
every change to it could be located.

In Git, green means created, yellow modified and red deleted. A component
with several kinds of change mixes their colours in proportion. In Live
Impact each agent has its own colour, and a component that several agents
touched mixes theirs. A dashed border means that a card may be affected. A
changed Compose or Kubernetes file colours the containers it declares and
leaves the code they run alone.

While an agent works, the card of the file blinks for a few seconds: yellow
where it changes files and blue where it reads them. Turn on **Follow** next to
the zoom controls and the map also moves to each new change. While Follow is
on, a dot blinks in its icon.

The left of the footer holds the layers. **Live Impact** colours the latest
work of every agent on the map and keeps blinking, with no list open. The
choice stays the next time you open the map. **Warnings** shows or hides the
yellow badges. The right of the footer opens one list at a time: **Last AI
Changes**, **Git** or **Cleanup**. Select its button again or press Escape to
close it. While a list is open, the map shows what the list contains and Live
Impact waits until it closes. Opening, switching or closing a list preserves
the map's position and zoom. If a list covers a card, choose **Fit to window**
to fit the map beside the list or above it in a narrow editor.

Each list shows its files in sections that you can fold. Placeholders stand in
for the rows while they load, and more rows load as you scroll. Select a
file to find it on the map, or use the button on its row to open it in the
editor. A file that is not in the snapshot yet opens in the editor directly.

- **Last AI Changes** starts with the latest observed chat of each agent that
  worked within twelve hours of the last event, so the files read before
  the first change stay listed. Choose **Latest prompt** to see only the
  prompt being answered, or select one prompt or **Entire chat** of another
  conversation to pin it. Choose an agent to see its work alone. The choice
  stays when you switch agent or folder. The chat counts each
  file once per folder and compares its first known contents with the
  latest observed version. A read without a known prompt stays in the chat
  and leaves the latest prompt visible. Each agent's row says what that
  agent did: **U** for a file it created, **M** modified, **D** deleted and
  **R** for a file that may be affected. When one agent creates a file and
  another changes it, the first lists it as **U** and the second as **M**.
  Line counts show the net change for the prompt or chat. Gemini groups
  reads and writes until its end-of-turn hook arrives.
  Undo and Redo in the editor or an agent panel update both layers once
  Owlr observes the new contents. An unsaved editor buffer takes precedence
  over the file on disk. Saving, discarding changes or reopening the workspace
  checks the affected files again. No scan is required.
  Undoing the last prompt leaves that prompt selected. **Entire chat** still
  shows earlier work that remains. A restored file loses its change badge
  and only the **R** highlights that depended on it alone. Reads stay separate.
  Owlr checks previously modified paths, including untracked files, in
  their own workspace folder. It keeps short fingerprints and line counts
  so Redo can restore the same entry. A manual edit does not start a new
  agent event. After a large rewrite, a missing baseline or an ambiguous
  edit, Owlr omits line totals it cannot verify. An agent deletes files
  with shell commands that no hook describes. A file that disappears while
  exactly one session is at work, and that this session read or changed or
  Git tracks, is listed as its deletion. Owlr uses the session and prompt
  active when the file disappeared. With several sessions at work, or
  after the session finished its answer, nobody is credited. Changes are listed before preparations,
  reads and files that may be affected. Reads and preparations do
  not count as changes. A file that a task created and deleted, or edited
  back to its earlier content, is not listed. Owlr keeps a short digest of
  the content to tell, never the text. Live Impact covers
  every folder of the workspace. Work in another project is listed with its
  name and marks its card, on the workspace overview and next to the
  project you are viewing. Select one of its files to open that project's
  map. Potential dependents have a direct incoming link
  to a changed file. Each row gives the source, relationship and available
  line number. Unverified matches are excluded. **Before / after** appears
  when the change group has a saved structural comparison. A matched
  commit requires the existing change group's content checks. Live Impact
  records every agent while **Show live edits** is on. The editor's own
  Follow setting only chooses which files open, so work also appears with it
  off, while you type or when a file has unsaved changes. A new session is
  listed before it touches a file if the agent reports when it starts.
  Later prompts appear when Owlr observes file activity. The workspace
  retains up to 32 recent prompt or session groups and 32 separate chat
  summaries. Each folder counts separately, with up to 1,000 paths per
  entry. At that limit, Owlr keeps changed files ahead of reads.
  Older prompts can drop out of the list while their changes remain
  in the chat summary. On upgrade, Owlr can recover only the groups still
  in local history. This history stores neither source text nor prompts.
  In **API**, Owlr compares up to 64 recorded line ranges per file with
  handler spans in the displayed snapshot. A file-level pulse alone says
  nothing about an individual endpoint. Dashed rows identify possible
  impact through a resolved handler reference to a changed file. A single
  line match can open its endpoint directly. Later unrelated edits can
  shift the lines in an older task.
- **Git** defaults to tracked changes from HEAD to the working tree, so
  staged and unstaged edits to the same lines count once. **Staged**
  compares the index alone and **Last commit** compares HEAD with its first
  parent. A first commit uses an empty tree. **By component** adds up the
  changes of each component. Select a deleted text file to read it at the
  comparison base. Untracked files, conflicts and binaries add no lines.
  **Refresh Git** reads local metadata independently of the graph. Changes
  from other work on the branch stay separate from agent attribution.
- **Cleanup** lists possible unused JS/TS, Python and Dart files. The
  scanner walks verified references from known entries, including external
  routes and pages. It separates files with no verified incoming references
  from unreachable groups, including isolated cycles. Libraries, jobs,
  plugins, tests, generated code and uncertain targets have safeguards.
  Dynamic loading and missing entry points can prevent assessment of a
  component. Inspect the denominator and exclusions. Highlight, hide or
  isolate candidates without changing files or snapshots. Review runtime
  usage yourself before removing any file.

## Find screens, handlers and commands

The workspace overview shows **Architecture**. Select a repository to see
the tabs supported by its snapshot. In a comparison, either snapshot can
make a tab available so removed items stay accessible. If the selected tab
disappears, the map switches to the first available view.

Dashed cross-folder links also appear on the corresponding components and
responsibility areas. Inspect the link to find both files. In addition to
unambiguous HTTP path matches, Rust recognizes selected Python dynamic URL
expressions and literal method lists on route decorators. For an unresolved
tenant and router prefix it requires the same symbolic authority, the same
prefix and at least two distinct unique targets in one other repository.
These matches remain candidates and never enter verified impact results.
The optional `workspaceRole` field uses `authentication`, `authorization`,
`mixed` or `service`. It only supplies context for current incoming matches
that lack a more specific signal. A local login check alone cannot label a
whole repository. Historical comparisons omit live workspace edges.

| Tab | What makes it available |
| --- | --- |
| Architecture | Mapped modules |
| Structure | Files in the captured inventory, including supporting files |
| Data | Schema tables, enums, document models, database clients or storage evidence |
| Pages | Declared page routes or candidate screens |
| API | Declared endpoints, including routers with unknown mounts |
| Commands | Detected CLI subcommands |

Outgoing HTTP requests alone stay in **Architecture**. A profile hint alone
cannot enable a tab. **Pages** also includes unclassified files alongside
the declared routes or candidates. A matching local name and
an observed code link can group a widget, model and state file together.
Flutter recognition includes literal route maps, static class constants,
selected nested GoRoute and FFRoute registries and resolvable builders.
Only verified route destinations contribute navigation arrows.

**Commands** lists selected literal subcommands
from argparse, Commander and clap declarations. No commands are executed.

### Explore an API

Inspect a service or **Routes & API** and choose **Open API**. Large boards
group related endpoints by service, source directory, router or URL resource.
Flat routers can also group action paths by repeated resource names.
Reviewed area hints can group several routers. Shared handler references
and imports influence placement on boards with up to 56 areas. Proximity
does not imply a call. Select an area to zoom in. Its back arrow restores
the overview. Each block contains up to nine routes from a single file
and prefix. Click a block heading to zoom further or
use **Find in map** to search methods, paths and handlers across the
repository. **Mount unknown** means the router's public address is unresolved.
**Suggested mount** means a reviewed import root helped resolve a local
registration. Both stay out of HTTP matching.
Each row shows the method or protocol in text and color. A longer path shows the
suffix after the heading. Zoom further to see available signature details.

When the board contains several protocols, use **All protocols** beside
**API info** to pick one. Counts reflect the current service or repository.
Search, the inventory and Live Impact highlights follow the filter.
Selecting an endpoint and going back keeps the filter and zoom. A board
with a single protocol needs no selector.

**Normal Scan** recognizes literal FastAPI WebSocket paths on known apps
and routers (`@app.websocket`, `@router.websocket`, `add_api_websocket_route`
and `add_websocket_route`). For NestJS, single-line `@GrpcMethod` and
`@GrpcStreamMethod` declarations with explicit service and method names
appear as `Service/Method` under **gRPC**. Dynamic registrations and
inferred RPC names can be missing. Only HTTP endpoints participate in
HTTP caller matching, even when a WebSocket shares the same path.

Select a row to see callers on the left and references on the right.
The canvas shows a sample of large neighborhoods. **API info** lists up
to 80 links per section and opens source locations, Architecture, Structure
or Data. File imports give context. Only an observed handler reference is
labeled as such. A candidate caller, a directory role and an injected
dependency do not establish runtime behavior or access control.

**API info** opens by default in wide editors. Showing or hiding it keeps
the map in place. Inspect the file and line behind a declaration. Supported
evidence includes FastAPI signature types, Security, Depends and selected
authentication scheme constructors, NestJS guards, simple TypeScript
signatures and bounded method bodies, selected middleware registrations,
explicit schema configuration and selected Nginx or Caddy directives.
HTTP versions and compression are local declarations. A proxy can serve
multiple applications. Owlr never contacts a server to negotiate a protocol
or test compression. Repeated settings expand to individual source lines.
**Declared guards** counts endpoints with local evidence, including
dependencies traced through FastAPI applications, mounts and routers.
**Possible guards** counts endpoints with a reviewed hint alone. Inspect
an endpoint for names or expand **Analysis coverage** for missing evidence.
The inventory counts only methods present, starting with GET, POST, PUT,
PATCH and DELETE. Run **Normal Scan** with the updated CLI to refresh old
snapshots. To add the optional API hints, explicitly repeat **AI-Assisted
Scan** once and review the available context before confirming.

## Interpret the evidence

The JSON snapshot remains version 1. `graphVersion: 1` identifies the optional
file-level evidence. A dependency runs from the importing or calling file
to its target. Its identity is the repository-relative source, destination
and kind. Each entry lists contributing sources and may include a line.
Repeated observations are merged. Structural diffs compare confirmed edges
only when both snapshots carry that projection. An updated line number or a
second provider for the same fact does not change the edge identity.
Older snapshots still support module navigation.

- Native scanning handles local JS/TS imports, unambiguous Python imports
  under a package or its `src` directory and Dart imports, exports and parts.
  Literal Dart package names come from local `pubspec.yaml` files.
  Search a repository by symbol name to find the declaring Python or Dart
  file. The inspector links to the first 20 detected declarations in each
  file. The UTF-8 input limit is 1 MiB per file, or 4 MiB for Dart clients.
- Next.js, NestJS, FastAPI, Flutter and HTTP client recognition use specific
  declaration and call forms. Dynamic expressions and runtime configuration
  may be missed.
  A FastAPI router with no known application mount appears as a declaration
  only. Request resolution requires a direct app route or a known mount.
  Owlr follows selected explicit re-exports, nested router mounts,
  constant prefixes, literal registration loops, directly invoked setup
  helpers and simple local factories that return the constructed application.
  Direct FastAPI registrations such as `app.add_api_route` with literal
  methods and `app.add_api_websocket_route` work without a helper hint.
  A reviewed Python helper can delegate to one HTTP or WebSocket registration,
  return a decorator or router, or include a router. Owlr checks imports,
  arguments and literal prefixes again. Helpers may use up to six simple
  local assignments before delegating, or return an assigned call result.
  The scanner also handles bounded loops over local
  lists, tuples and literal dictionaries iterated with `.items()`. A
  suggested mount stays out of HTTP caller matching.
  The scanner never executes application code. Values from runtime factories,
  environment variables or arbitrary control flow may remain unresolved.
  It can pair a method and URL in a single named argument list
  or JS options object, including multiline calls. A variable base and
  whole interpolated segments can be stripped or matched to parameters.
  Standard argument names work on **Refresh map**. For custom wrappers,
  rerun **AI-Assisted Scan** to select observed signatures. Each later
  scan checks the file, callee and both argument names against the code.
  A unique match appears as a dotted amber candidate in **Architecture**
  and **API**. Ambiguous matches produce no link. Candidates are excluded
  from confirmed direct impact and file dependency diffs.
  Literal route matches describe source code. They cannot establish runtime
  deployment or prove that a request succeeds.
- Prisma, TypeORM, Mongoose, SQLAlchemy, CQL and SQL migrations can supply
  schema facts. **Data** distinguishes them from package declarations, client
  constructors, connection URL schemes and container images. Snapshots keep
  the name of the database and never the URL or its credentials. Client discovery includes qualified
  Cassandra imports, aliases and constructors inside factory functions.
  A dependency alone never creates a client link. The map describes local
  code and declarations only. A reviewed Python factory can add call sites
  for supported clients. Other supported helpers forward a subcommand to
  argparse or a named path and builder to a Flutter GoRoute or FFRoute.
  A Python helper forwarding a literal path to a unique local BPMN or DMN
  file supplies a candidate reference only. Owlr cannot infer execution.
- In the **Workspace** overview, a dashed line aggregates possible HTTP
  matches across roots. Inside a component the peer card and inspector
  count only calls visible in that component. These candidates stay separate
  from repository snapshots, change comparisons and direct impact counts.

## Exploring architecture and documents

The component overview uses configured roles to group clients, services,
data, other components and infrastructure. Duplicate names are qualified
by their parent paths. The diagram and the sidebar share these labels.
Local manifests and imports supply framework signals, with language and
role icons as fallbacks. Layout never creates dependencies. The bundled
technology paths are from [Simple Icons 14.15.0](https://github.com/simple-icons/simple-icons/tree/14.15.0)
([CC0](https://github.com/simple-icons/simple-icons/blob/14.15.0/LICENSE.md)),
with Qdrant from release 16.41.0. Databases without a mark there, such as Valkey
and SQL Server, use a generic icon.
Trademarks belong to their respective owners. Rendering works offline.

Enter a component in **Architecture** to see groups such as **Pages &
navigation**, **API clients**, **Routes & API** and **Persistence**. Open
**Supporting files** for tests, configuration, platform code, utilities,
assets and scripts. Select an area to inspect the grouping sources, or
enter it to browse its files. Hover, focus or select a card to reveal
secondary links in a dense view. A component can show up to four HTTP
peers. The inspector retains file references to other components.

**Static path to data** shows one short example from the selected file or
area to a declared document access. Follow the file links or open the schema.
The search considers up to 128 starting files and seven directed steps.
It prefers confirmed references, then allows explicitly marked HTTP
candidates. Imports show dependencies and cannot prove runtime execution.

Switch to **Structure** to browse the actual directory hierarchy captured in
the same snapshot. The first visit from a component starts in its directory.
Use **Show in Structure** on a file to jump to its parent folder. This view
also searches recorded support files and passive paths, including manifests.
The tabs remember their positions separately. Excluded files and empty
directories are absent. Older snapshots show only the files they recorded
and retain their module layout. A normal local refresh of an initialized
project enables area grouping without repeating setup.

**Data** opens on the databases the project uses. Each card shows what Owlr
found: tables, collections or key patterns, the most referenced names, and the
evidence, such as a schema, a client, a dependency or a container image.
Select a database to open its board. A database without a readable schema opens
the list of that evidence. Use the breadcrumbs or **Back** to choose another.

On the board, related cards
share an area, named after its schema file or its most connected entity. Zoom
out to read the areas and hover one to see which others it references. Zoom in
to read names, then keys, fields and types. Drag from anywhere to move around.

Arrows start at the field that holds the reference. `N` and `1` at their ends
give the cardinality: `N:1`, `1:1`, or `N:N` for a list of references. A card
with a dashed border is a join table between the two it points to. A small card
with ↗ stands for an entity in another area. Select it to go there.

- A solid arrow is declared: a foreign key, a Prisma `@relation`, a Beanie
  `Link`, or a validator that looks the document up.
- A dashed arrow is inferred from a field name such as `user_id` when exactly
  one entity matches. Treat it as a hint. Nothing in the code enforces it.
- Types stored inside a document, such as embedded Pydantic models and Prisma
  `type` blocks, appear as `{ } Type` on the card that stores them.
- Archives and insert models with the same fields, such as a `_deleted` copy,
  are listed on the card of the original.

Tables have a grid icon, documents `{…}` and keys a key. Icons and key labels
take the colour of the database.

| Schema | What Owlr reads |
| --- | --- |
| Prisma | Models, types, enums and relations. The datasource provider decides between tables and collections. Models split across several files are one schema. |
| TypeORM | Entities, embedded classes, relations with their join columns and tables, indexes and enums. |
| Mongoose | `new Schema` and NestJS `@Schema` classes, nested schemas, `ref` and indexes. |
| SQLAlchemy | Declarative classes and `Table`, with Flask-SQLAlchemy and SQLModel. `secondary` tables are join tables. |
| Beanie | Documents, embedded Pydantic models, links, indexes and access sites. |
| SQL | `CREATE TABLE` and `ALTER TABLE` in migrations and schema files. A mapper in the same package replaces them. |
| Cassandra | CQL tables and types, and cqlengine models. `PK` marks the partition key and `CK` the clustering key. |
| Redis and Valkey | The key patterns in JavaScript, TypeScript and Python calls. |

The dialect of a SQL or mapper schema comes from the closest evidence, such as a
driver, a client or a container image. When it stays ambiguous, the database is
called **SQL schema**. Owlr does not read Django, Sequelize or Drizzle models.

Redis and Valkey have no schema, so their board shows the keys the code builds.
In `session:{userId}`, the braces name what varies and `*` stands for a value
that Owlr cannot name. A card shows the type that the commands imply, the expiry,
the literal fields of a hash and the files that use the key. Keys that the code
receives from elsewhere are counted under **Keys built at runtime**. More than
ten patterns are grouped by their first segment.

For documents, the map uses the Python syntax tree to find Beanie documents and reachable
embedded Pydantic models. Select the title of a card to see typed fields,
aliases, selected constraints, static indexes, direct read/write call sites
and every entity that references it.
Follow an embedded type or link to open its model. Select the header, a
plain field or an operation to open the corresponding source location.
Search **Data** by table, collection, key, model, field name or alias to jump directly
to the matching page. Use the page controls for long lists and **Back** to return.

Only a literal settings name labels a collection. Other cards use the
declared class name. Owlr never connects to MongoDB. Runtime validators,
untyped documents, dynamically selected collections and indirect operations
may be missing. A client alone still appears as a client. The optional
`documentModels` snapshot section keys each declaration by relative
file and class. Changes to declared fields, indexes and links appear in
structural comparisons. Moving a declaration within a file or adding a
read site alone does not count as a schema change.

## Optional local providers

Owlr never invokes an indexer or connects to an MCP server. These inputs
are lookups for the AI-Assisted Scan only: scans never read them, and their
routes and links never enter a snapshot. The agent sees, per file, how many
routes an index found next to how many declarations Owlr reads there, and
which local files it links to, with relation names. A gap points the agent
to a route style to confirm. Missing, incompatible and stale inputs are
skipped.

| Provider | Local input and behavior |
| --- | --- |
| [CodeGraph](https://github.com/colbymchenry/codegraph/blob/main/src/db/schema.sql) | Reads an existing `.codegraph/codegraph.db` through SQLite in read-only mode by default. Routes and inter-file `calls` and `imports` count only for files whose content hashes match. Set `providers.codegraph` to `false` to skip it. |
| [Graphify](https://github.com/Graphify-Labs/graphify/blob/main/graphify/build.py) | Set `providers.graphify` to `true` for `graphify-out/graph.json`. Nodes need string IDs and relative `source_file` paths. Owlr accepts `EXTRACTED` imports and calls in `links` or `edges` with original `_src` and `_tgt` direction, or a directed graph. |
| [codebase-memory-mcp](https://github.com/DeusData/codebase-memory-mcp#readme) | Set `providers.codebaseMemory` to `true` for a local query result in `.owlr/codebase-memory.json`. Project the source file path as `src`, relationship type as `kind` and destination file path as `dst`. Use relative paths. |

An example of the expected codebase-memory projection follows.

```json
{
  "columns": ["src", "kind", "dst"],
  "rows": [["api/handler.py", "CALLS", "api/store.py"]]
}
```

Rows can also be objects with those three fields. Both JSON adapters accept
`IMPORTS` and `CALLS` (or lowercase equivalents) between distinct files in the
current inventory. Each export is limited to 64 MiB and 200,000 rows or
edges and Graphify to 200,000 nodes. A missing edge is never proof that two
files are unrelated.

## Explore and measure

In **Architecture**, click a node or press Space for details. A yellow **!**
marks a card with warnings. Review them under **Warnings** in the inspector.
Select **Warnings** in the map footer to hide or show the yellow badges. The
warnings remain available in the inspector.
Click a link to inspect its endpoints. **Focus** shows a bounded set of direct neighbors.
Incoming dependencies indicate potential direct impact. Use the inspector
to page through all references, including those outside the visible level.
Double-click, press Enter or use the arrow to descend. The breadcrumb and
Alt+Left restore context. Use **Owlr AI: Reveal File in Project Map** from
the editor to locate the active file. You can move the native sidebar view
using VS Code's view controls.

Automatic snapshots are batched after edits settle. For changes to known
source files, the extension sends relative paths to a local CLI child process.
It rereads those files and recomputes the model, including provider checks,
from the updated inputs. The cache holds decoded sources only in memory.
The child exits after 60 seconds of inactivity or when tracking stops.
The CLI drops its cache above 48 MiB of text or 100,000 classified files.
It rediscovers the project after 32 updates or two minutes, whichever comes
first. New, removed or unknown paths, large batches, manifest or configuration
changes and manual refreshes also request full discovery.

The extension uses VS Code file events to invalidate cached inputs. If an
external editor changes a file excluded from file watching or events are
lost, use **Refresh map** to force a clean read. The CLI must support
`--scan-status`. Disable `owlr.structureSnapshots` per workspace folder to
control the cost of automatic analysis. Browsing reuses the loaded model.

For synthetic checks, run `cargo test --locked --test architecture --test map`
from the repository root and `npm test` from `vscode/`. After the extension
build, `node scripts/bench-map.cjs` measures layout, search and evidence
indexing in Node. Pass a built CLI path as its first argument to also
measure an isolated on-disk fixture. These timings exclude SVG painting.

## Test from a development checkout

Run `cargo build --locked` from the repository root and `npm run build` in
`vscode/`. With VS Code's `--extensionDevelopmentPath` pointing to that
`vscode/` directory, Project Map prefers the local `target/debug` CLI.
Installed hooks and normal VS Code windows keep using their existing CLI.
Use a disposable project for setup tests since confirming writes a file.

## Try a temporary two-folder workspace

The demo uses the CLI from this checkout, two preconfigured repositories
and an isolated VS Code profile.
On Windows, run these commands from the repository root in PowerShell.

```powershell
cargo build --locked
$env:VSCODE_EXECUTABLE = Join-Path (Split-Path (Split-Path (Get-Command code).Source)) "Code.exe"
npm --prefix vscode run demo:map
```

Install extension dependencies with `npm ci` in `vscode/` on a fresh checkout.
On Linux, point `VSCODE_EXECUTABLE` at the VS Code executable. On macOS, the
runner can locate it from the `code` command. Run **Owlr AI: Show Project Map**
in the demo window. Try the dashed HTTP link between Portal and Services,
search for `lib/main.dart` and inspect the two matches. Closing the window
removes the generated workspace and profile. Save work elsewhere if needed.
Use `npm run test:host:map` in `vscode/` for the automated version.

## Command line and scanners

After setup, `owlr map` builds a local structural view of the modules
and their dependencies, the database schema, the pages and the links between
them, the HTTP routes and the client calls that reach them. Each snapshot is
deterministic, so `owlr map diff` reports what a change did to the structure,
for example a new table, a renamed column, a value added to an enum, a removed
route or a page that now queries the database directly. Enum values are compared
as a set, so reordering them is not a change.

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

Use [Project Map configuration](#manual-settings) to name components,
mark entry points, adjust file roles and choose which local indexes the
AI-Assisted Scan may consult.
Keep the generated `assisted` section when editing `.owlr/project.json`.
Validate the file with `owlr map --check-config`. Normal scans need no
installed agent and leave external indexes unchanged.

## Editor reference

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

Click a card with a yellow **!** in **Architecture** to see its warnings.
Select **Warnings** in the map footer to hide or show the badges.

The left of the footer holds the map layers. **Live Impact** colours what the
agents read and change without opening a list. **Warnings** shows or hides the
yellow badges. The right of the footer opens a list: **Last AI Changes**, **Git**
or **Cleanup**. Select the button again or press Escape to close it. While a
list is open, the map shows what the list contains and Live Impact waits.
Lists show placeholders while they load and add rows as you scroll.

**Last AI Changes** groups observed reads, previews and confirmed changes by prompt and by chat,
with a color for each agent. It starts with the latest chat, so the files an
agent read before its first change stay listed. Choose **Latest prompt**, one
prompt or **Entire chat** of another conversation instead. Choose one agent
or see them together. Each agent's row says what that agent did to the file:
**U** it created the file, **M** modified it, **D** deleted it, and **R** marks
a file that may be affected. File cards count the lines added and removed.
Turn on **Follow** next to the zoom controls to move the map as events
arrive. While it is on, a dot blinks in its icon. The history includes every agent,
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
Its results also cover the whole snapshot of the selected workspace folder
and comparison, grouped by kind: components, modules, services and
resources, databases, tables and fields, endpoints, screens, commands and
files, including files inside closed folders. The groups of the current tab
come first, and more results load as you scroll. Type a name, filename,
path fragment or extension such as `.dart`. Select a result with
the pointer or use the arrow keys and Enter to reveal it on its tab. A file
opens in **Architecture**, or in **Structure** when browsing folders.
Press Enter again on the focused file to open it beside the map.
Drag to pan, scroll to zoom, or use the zoom controls to return to 100%
or fit the map to the window. The extension computes the layout from the
snapshot and available space. The webview draws only the current scene.
