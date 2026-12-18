const test = require("node:test");
const assert = require("node:assert/strict");
const { MapExplorer, gridSize } = require("../out/map-explorer");
const { layout } = require("../out/map-layout");
const { WorkspaceOverview } = require("../out/map-workspace");
const { dataScene, searchDocuments } = require("../out/map-documents");

function model() {
    return {
        graphVersion: 1, modules: { client: ["server"], server: [] },
        modulePackages: { client: "app", server: "service" },
        components: { app: { path: "app", name: "Portal", kind: "frontend", entryPoints: ["client/a.dart"] } },
        files: { "client/a.dart": "client", "client/b.dart": "client", "server/main.py": "server" },
        dependencies: [
            { from: "client/a.dart", to: "client/b.dart", kind: "import", sources: ["dart"], line: 2 },
            { from: "client/a.dart", to: "server/main.py", kind: "call", sources: ["codegraph"] },
            { from: "server/main.py", to: "client/a.dart", kind: "import", sources: ["graphify"], candidate: true }
        ],
        routes: [], clientCalls: [], tables: {}, relations: [], pages: [], enums: {}, findings: [],
        symbols: { "client/a.dart": [{ kind: "class", name: "Widget", line: 8 }] }
    };
}

test("workspace links follow the caller into its package and area without promoting local login checks", () => {
    const m = model(), service = model();
    m.components.service = { path: "service", kind: "backend", name: "API" };
    m.responsibilities = { "server/main.py": { kind: "client", source: "native" } };
    service.responsibilities = { "server/main.py": { kind: "authentication", source: "native" } };
    const roots = [{ id: "a", name: "Portal" }, { id: "b", name: "Policy" }];
    const size = { width: 1200, height: 800 };
    const links = [{ from: 0, to: 1, caller: "server/main.py", handler: "server/main.py",
        request: "POST /access", callerLine: 3, handlerLine: 18, purpose: "authorization" }];
    const workspace = new WorkspaceOverview(roots, [m, service], links);
    assert.equal(workspace.scene(size).nodes[1].role, "Authorization");
    assert.notEqual(new WorkspaceOverview(roots, [m, service], []).scene(size).nodes[1].role, "Authentication");
    const explorer = new MapExplorer(m);
    const view = (at, filter = "", ex = explorer) => ex.scene(at, size, undefined, undefined, filter, workspace);
    const repo = view({});
    const peer = repo.nodes.find(n => n.root === "b");
    assert.equal(peer.role, "Authorization");
    const api = repo.nodes.find(n => n.id === "pkg:service");
    assert.ok(repo.edges.some(e => e.to === peer.id && e.from === api.id && e.style === "candidate"));
    const detail = workspace.inspectLocal(explorer, api, peer);
    assert.equal(detail.references[0].toRoot, "b");
    assert.equal(detail.references[0].fromRoot, "a");
    assert.equal(detail.references[0].line, 3);
    assert.ok(view({ pkg: "service" }).edges.some(e => e.to === peer.id));
    assert.ok(!view({ pkg: "app" }).nodes.some(n => n.root));
    assert.ok(!view({}, "import").nodes.some(n => n.root));
    assert.ok(!view({}, "", new MapExplorer(m, model())).nodes.some(n => n.root));
    const reverse = view({}, "", new MapExplorer(service));
    assert.ok(reverse.edges.some(e => e.from === "root:0" && e.to === "pkg:service"));
});

test("the peer card and inspector use only the calls made from the visible component", () => {
    const m = model(), explorer = new MapExplorer(m);
    const roots = [{ id: "a", name: "Portal" }, { id: "b", name: "Identity" }];
    const links = [
        { from: 0, to: 1, caller: "client/a.dart", handler: "server/main.py", request: "POST /login", purpose: "authentication" },
        { from: 0, to: 1, caller: "server/main.py", handler: "server/main.py", request: "GET /roles", purpose: "authorization" }
    ];
    const workspace = new WorkspaceOverview(roots, [m, model()], links);
    const size = { width: 1200, height: 800 };
    assert.equal(workspace.scene(size).nodes[1].role, "Authentication · Authorization");
    const scene = explorer.scene({ pkg: "service" }, size, undefined, undefined, "", workspace);
    const node = scene.nodes.find(n => n.root === "b");
    assert.equal(node.role, "Authorization");
    assert.equal(node.detail, "Workspace · 1 HTTP match");
    const detail = workspace.inspectLocal(explorer, node, undefined, 0, scene);
    assert.equal(detail.total, 1);
    assert.equal(detail.references[0].from, "server/main.py");
});

test("the component view accepts a file-only snapshot without an HTTP projection", () => {
    const m = model();
    delete m.routes;
    delete m.possibleCalls;
    assert.ok(new MapExplorer(m).scene({}).nodes.length);
});

test("component layers distinguish identical names and keep possible calls out of impact", () => {
    const m = model();
    m.modules = { client: [], server: ["database"], web: [], deploy: [] };
    m.modulePackages = { client: "mobile/app", server: "service", web: "web/app", deploy: "deploy" };
    m.components = Object.fromEntries([["mobile/app", "frontend"], ["web/app", "frontend"], ["service", "backend"],
        ["deploy", "infrastructure"]].map(([path, kind]) => [path, { path, kind, name: path.split("/").at(-1) }]));
    m.technologies = { "mobile/app": ["Flutter"], service: ["Docker", "FastAPI"] };
    m.resources = { "server/main.py": ["MongoDB"] };
    m.dependencies = [{ from: "client/a.dart", to: "server/main.py", kind: "http", sources: ["http-wrapper"], candidate: true, line: 5 }];
    m.possibleCalls = [{ file: "client/a.dart", line: 5, method: "GET", path: "/items/*", route: "GET /items/:id" }];
    m.routes = [{ method: "GET", path: "/items/:id", handler: "items", file: "server/main.py", source: "fastapi" }];
    const explorer = new MapExplorer(m);
    for (const width of [620, 1080, 1700]) {
        const size = { width, height: 820 };
        const scene = explorer.scene({}, size);
        assert.deepEqual(scene, explorer.scene({}, size));
        const mobile = scene.nodes.find(n => n.label === "mobile / app");
        const server = scene.nodes.find(n => n.label === "service");
        assert.ok(scene.nodes.some(n => n.label === "web / app"));
        assert.equal(mobile.technology, "Flutter");
        assert.equal(server.technology, "FastAPI");
        assert.ok(mobile.y < server.y && server.y < scene.nodes.find(n => n.label === "MongoDB").y);
        assert.ok(scene.edges.some(e => e.from === mobile.id && e.to === server.id && e.style === "candidate"));
        assert.equal(explorer.relations.neighbors(mobile.id, "", 10).count, 0);
        assert.equal(explorer.relations.inspect(mobile, server).references[0].request, "GET /items/:id");
        assert.equal(explorer.scene({}, size, undefined, undefined, "http").edges[0].style, "candidate");
        assert.equal(explorer.scene({}, size, undefined, undefined, "import").edges.length, 0);
        assert.equal(explorer.scene(mobile.target, size).navigation.trail.at(-1).label, mobile.label);
        for (const a of scene.nodes) for (const b of scene.nodes) if (a !== b) {
            assert.ok(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y);
        }
    }
    const api = layout("api", m);
    assert.equal(api.edges[0].style, "candidate");
    assert.equal(api.nodes.find(n => n.rows).rows[0].note, "possible client");
});

test("reviewed workflow paths are inspectable candidates and never confirmed impact", () => {
    const m = model();
    const from = "server/main.py", to = "server/check.bpmn";
    m.files[to] = "server";
    m.dependencies = [{ from, to, kind: "workflow", sources: ["registration"], line: 12, candidate: true }];
    const explorer = new MapExplorer(m);
    const scene = explorer.scene({ module: "server" }, undefined, undefined, undefined, "workflow");
    assert.ok(explorer.relations.kinds.has("workflow"));
    assert.equal(scene.edges.length, 1);
    assert.equal(scene.edges[0].candidateKind, "workflow");
    assert.equal(scene.edges[0].style, "candidate");
    const origin = scene.nodes.find(n => n.file === from);
    const info = explorer.relations.inspect(origin);
    assert.equal(info.references[0].line, 12);
    assert.equal(info.candidates, 1);
    assert.equal(info.outgoing, 0);
    assert.equal(explorer.relations.neighbors(origin.id, "", 10).count, 0);
});

test("document pages expose declared fields, links, indexes and source locations without fitting the entire schema", () => {
    const m = model();
    const file = "server/main.py", id = file + "#Item", embedded = file + "#Detail";
    const field = { name: "detail", line: 2, type: "Detail", constraints: [], relation: "embedded", target: embedded };
    const doc = { name: "Item", file, line: 1, embedded: false, collection: "items", fields: [field], indexes: ["sku · unique"],
        accesses: [{ file, line: 11, operation: "read · get" }] };
    m.documentModels = { [id]: doc, [embedded]: { ...doc, name: "Detail", collection: undefined, embedded: true, fields: [], indexes: [], accesses: [] } };
    const size = { width: 900, height: 460 };
    const overview = dataScene(m, undefined, { data: "db:MongoDB" }, size);
    // What a document stores inside is part of its card.
    assert.equal(overview.edges.length, 0);
    assert.deepEqual(overview.nodes.map(n => n.label), ["items"]);
    assert.ok(overview.nodes[0].rows[0].data.link.embedded);
    const at = overview.nodes.find(n => n.label === "items").target;
    const details = dataScene(m, undefined, at, size);
    assert.equal(details.edges[0].fromRow, 0);
    assert.equal(details.nodes[0].rows[2].line, 11);
    assert.equal(details.nodes[0].rows[1].text, "Index");
    assert.equal(details.nodes[0].rows[1].value, "sku · unique");
    assert.equal(dataScene(m, undefined, details.nodes[0].rows[0].target, size).nodes[0].label, "Detail");
    const before = structuredClone(m);
    doc.fields[0].line++;
    assert.equal(dataScene(m, before, at, size).nodes[0].status, "same");
    doc.fields.push(...Array.from({ length: 200 }, (_, i) => ({ name: "n" + i, type: "str", line: i + 3, constraints: [] })));
    const last = dataScene(structuredClone(m), before, { ...at, page: 999 }, size);
    assert.equal(last.nodes[0].status, "changed");
    assert.ok(last.nodes[0].rows.length < 20 && last.navigation.pages > 1);
    assert.equal(last.nodes[0].rows.at(-1).line, 11);
    const match = searchDocuments(m, size, "N194", 0);
    assert.equal(match.total, 1);
    assert.ok(dataScene(m, undefined, match.targets[0], size).nodes[0].rows.some(row => row.text === "n194" && row.value === "str"));
    for (let i = 0; i < 1000; i++) m.documentModels[file + "#" + i] = { ...doc, collection: String(i), fields: [] };
    // "MongoDB" was a page of its own before the board. Saved locations still open.
    const board = dataScene(structuredClone(m), undefined, { data: "MongoDB" }, size);
    assert.equal(board.nodes.length, 1001);
    assert.equal(board.navigation.total, 1001);
    m.resources = { [file]: ["Redis"] };
    const stores = dataScene(structuredClone(m), undefined, {}, size);
    assert.deepEqual(stores.nodes.map(n => [n.label, n.detail]), [["MongoDB", "1,001 collections"], ["Redis", "No schema found"]]);
});

test("configured component, direct impact, internal dependencies and unverified evidence stay distinct", () => {
    const explorer = new MapExplorer(model());
    const root = explorer.scene({});
    const app = root.nodes.find(n => n.id === "pkg:app");
    assert.equal(app.label, "Portal");
    assert.equal(app.role, "frontend");
    const result = explorer.relations.inspect(app);
    assert.deepEqual([result.outgoing, result.internal, result.candidates, result.incoming], [1, 1, 1, 0]);
    assert.equal(result.files[0].path, "client/a.dart");
    assert.equal(explorer.relations.inspect(app, undefined, 0, "in").total, 0);
    assert.equal(explorer.relations.inspect(app, undefined, 0, "candidate").total, 1);
    const service = root.nodes.find(n => n.id === "pkg:service");
    assert.equal(explorer.relations.inspect(service).incoming, 1);
    assert.equal(explorer.relations.inspect(app, service).total, 1);
    assert.equal(explorer.scene({}, undefined, undefined, undefined, "import").edges.length, 0);
    const files = explorer.scene({ module: "client" });
    assert.equal(files.edges.length, 1);
    const a = files.nodes.find(n => n.file === "client/a.dart");
    assert.equal(a.outside, 1);
    assert.deepEqual(explorer.relations.inspect(a).symbols, [{ kind: "class", name: "Widget", line: 8 }]);
    assert.deepEqual(explorer.search("widget"), { files: ["client/a.dart"], total: 1, matchedSymbols: ["Widget"] });
    const focus = explorer.scene({ module: "client", focus: a.id });
    assert.ok(focus.nodes.some(n => n.file === "server/main.py"));
    assert.equal(focus.edges.length, 2);
});

test("focus still finds peers beyond a page of internal evidence, diffs exclude removed edges from impact", () => {
    const after = model();
    for (let i = 0; i < 25; i++) {
        const to = "client/" + i + ".dart";
        after.files[to] = "client";
        after.dependencies.unshift({ from: "client/a.dart", to, kind: "import", sources: ["dart"] });
    }
    const explorer = new MapExplorer(after);
    const app = explorer.scene({}).nodes.find(n => n.id === "pkg:app");
    assert.equal(explorer.relations.inspect(app).references.length, 10);
    assert.equal(explorer.relations.inspect(app, undefined, 20).references.length, 8);
    assert.equal(explorer.scene({ focus: app.id }).edges.length, 1);
    const changed = new MapExplorer({ ...after, dependencies: [], modules: { client: [], server: [] } }, after);
    const old = changed.relations.inspect(app);
    assert.equal(old.outgoing, 0);
    assert.equal(old.references[0].status, "removed");
    assert.equal(changed.scene({ focus: app.id }).edges.length, 0);
});

test("architectural ranges keep the first scene bounded, folder chains still reveal their files", () => {
    const after = model();
    for (let i = 0; i < 90; i++) {
        after.modules["dep-" + i] = [];
        after.modulePackages["dep-" + i] = "library-" + i;
    }
    after.files["client/sub/deep/path/main.dart"] = "client";
    const explorer = new MapExplorer(after);
    const size = { width: 850, height: 480 };
    const scene = explorer.scene({}, size);
    assert.equal(scene.navigation.pages, 1);
    assert.ok(scene.nodes.length <= gridSize(size).capacity);
    assert.ok(scene.nodes.every(n => n.id.startsWith("range:")));
    const first = explorer.scene(scene.nodes[0].target, size);
    assert.ok(first.nodes.every(n => n.id.startsWith("pkg:")));
    const folder = explorer.scene({ module: "client" }).nodes.find(n => n.kind === "folder");
    assert.equal(folder.label, "sub/deep/path");
    assert.equal(explorer.scene(folder.target).nodes[0].file, "client/sub/deep/path/main.dart");
});

test("small unowned modules remain visible beside components and expose their external links", () => {
    const after = model();
    after.files["scripts/task.py"] = "scripts";
    after.modulePackages.scripts = "";
    after.modules.scripts = ["server"];
    after.dependencies.push({ from: "scripts/task.py", to: "server/main.py", kind: "import", sources: ["python"] });
    const explorer = new MapExplorer(after);
    const root = explorer.scene({});
    assert.ok(root.nodes.some(n => n.id === "m:scripts" && n.file === "scripts/task.py"));
    assert.ok(root.edges.some(e => e.from === "m:scripts" && e.to === "pkg:service"));
    assert.equal(explorer.summary, "4 mapped files · 3 file links");
    const folder = explorer.scene({ module: "client" });
    assert.deepEqual(folder.navigation.outside, [{ file: "server/main.py", incoming: false, count: 1 }]);
});

test("workspace search paginates across roots and data shows client uses without adding tables", () => {
    const after = model();
    after.resources = { "server/main.py": ["MongoDB", "Redis"] };
    const scene = layout("data", after);
    assert.equal(scene.nodes.length, 2);
    assert.ok(scene.nodes.every(n => n.kind === "database" && n.file === "server/main.py"));
    const roots = Array.from({ length: 10 }, (_, i) => ({ id: "folder" + i, name: "folder" + i }));
    const workspace = new WorkspaceOverview(roots, roots.map(() => after), []);
    const first = workspace.search("main.py");
    assert.equal(first.total, 10);
    assert.equal(first.files.length, 8);
    assert.deepEqual(workspace.search("main.py", 8).fileRoots, ["folder8", "folder9"]);
});
