# Project Map

Open **Owlr AI: Show Project Map** in a trusted, local VS Code workspace.
The Rust CLI owns discovery, validation,
dependency resolution and snapshots. The extension groups that evidence into
views. Browsing, filtering and searching use the displayed snapshot.

## First scan

Run **Owlr AI: Scan Project** or use **Start AI-Assisted Scan** on the map.
In a multi-root workspace, choose **All repositories** or a single folder.
Choose an installed agent and a model. Codex models come from
the app server when available. Claude Code offers aliases and exact IDs.
You can also enter a model ID. If the selected model advertises reasoning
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
an agent. **Scan…** offers another assisted run only on request.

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

The equivalent CLI flow uses a signed-in Codex or Claude Code installation
with non-interactive support. On Windows, Owlr runs native executables only.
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

The agent runs in a temporary directory. Owlr accepts only supported
categories, inventory indexes and mappings to observed parameter positions.
It gives the agent no shell or file-reading tool. Rust checks the proposed
positions against the definition and replays the convention at a matching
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

Select a repository and choose a tool in the map footer.

While the map is on screen, files that Owlr follows open in another editor
group, to the right of the map if none is in use. The map stays visible.

Git and Live Impact keep the touched cards bright and step back the rest of
the map. Cards connected to a change stay between the two. Nothing is hidden,
and pointing at a card still shows all its links. A count on the border says
how many files were created (`+`), modified (`~`) and deleted (`−`).

In Git, green means created, yellow modified and red deleted. A component
with several kinds of change mixes their colours in proportion. In Live
Impact each agent has its own colour, and a component that several agents
touched mixes theirs. A dashed border means that a card may be affected. A
changed Compose or Kubernetes file colours the containers it declares and
leaves the code they run alone.

While an agent works, the card of the file blinks for a few seconds: yellow
where it changes files and blue where it reads them. With **Follow**, the map
also moves to each new change.

The button of a tool turns it on and shows its list. Hide the list from its
title and the tool stays on: the map keeps its colours and keeps blinking.
Select the button again to show the list, or turn the tool off with the close
button. A list you hid stays hidden the next time.

The panel of each tool lists the files in sections that you can fold. Select a
file to find it on the map, or use the button on its row to open it in the
editor. A file that is not in the snapshot yet opens in the editor directly.

- **Live Impact** starts with the latest observed task of each agent that
  worked within twelve hours of the last event. Choose an agent to see its
  work alone, or select a task to pin it. **Follow** in the panel's title
  moves the camera on new events. Changes are listed before preparations,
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
  listed before it touches a file if the agent reports when it starts. Shell
  commands that read files are not reported, and neither is a later turn of
  the same session until it touches one. Session-only activity can appear
  separately. Owlr retains up
  to 32 recent groups and 1,000 paths per group without saving source or
  prompts in this history.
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

**API info** stays outside the zoomable canvas. It opens by default in
wide editors. Inspect the file and line behind a declaration. Supported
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

In **Architecture**, click a node or press Space for details. Click a link
to inspect its endpoints. **Focus** shows a bounded set of direct neighbors.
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
