const test = require("node:test");
const assert = require("node:assert/strict");
const { MapExplorer, gridSize } = require("../out/map-explorer");
const { catalog } = require("../out/map-catalog");
const { availableViews, commandScene } = require("../out/map-profiles");
const size = { width: 1100, height: 780 };
test("view availability and store evidence work even without an initialized client", () => {
    const { dataScene } = require("../out/map-documents");
    const m = project();
    m.profiles = { left: "cli" };
    m.commands = [{ name: "check", file: "left/main.py", line: 12 }];
    m.stores = [{ store: "Cassandra", kind: "dependency", file: "left/requirements.txt", line: 1 }];
    assert.deepEqual(availableViews(new MapExplorer(m)), ["architecture", "structure", "data", "commands"]);
    assert.equal(commandScene(m).nodes[0].line, 12);
    const store = dataScene(m, undefined, {}, size).nodes[0];
    assert.deepEqual([store.detail, store.data.about], ["No schema found", "Dependency"]);
    const evidence = dataScene(m, undefined, store.target, size);
    assert.match(evidence.navigation.trail.at(-1).label, /No client/);
    assert.equal(evidence.nodes[0].file, "left/requirements.txt");
});
test("reviewed registrations preserve their source and declaration in each catalog", () => {
    const { dataScene } = require("../out/map-documents");
    const m = project();
    const file = "left/main.py";
    m.routes = [{ method: "POST", path: "/events", file, handler: "log", line: 42, source: "fastapi-registration" }];
    m.pages = [{ path: "/view", file: "left/view.dart", declaration: "left/app.dart", registration: true }];
    m.commands = [{ name: "review", file, line: 6, registration: true }];
    m.stores = [{ store: "Redis", file, line: 5, name: "cache", kind: "factory" }];
    const explorer = new MapExplorer(m);
    assert.equal(catalog(explorer, "api").entries[0].role, "FastAPI wrapper");
    const page = catalog(explorer, "pages").entries[0];
    assert.equal(page.role, "Declared · wrapper");
    assert.deepEqual(page.files, ["left/view.dart", "left/app.dart"]);
    assert.equal(commandScene(m).nodes[0].role, "CLI command · wrapper");
    const [factory] = dataScene(m, undefined, { data: "store:Redis" }, size).nodes;
    assert.equal(factory.role, "Client factory call");
    assert.equal(factory.line, 5);
});

function project() {
    return { graphVersion: 1, modules: { a: [], b: [] }, modulePackages: { a: "left", b: "right" },
        components: { left: { path: "left", name: "One", kind: "backend" } },
        files: { "left/main.py": "a", "left/extra.py": "a", "right/main.py": "b" },
        routes: [], clientCalls: [], possibleCalls: [], dependencies: [], tables: {}, pages: [], enums: {}, findings: [], relations: [] };
}

test("tabs depend on browsable evidence, including removed content and mixed projects", () => {
    const file = "left/main.py";
    const cli = { ...project(), profiles: { left: "cli" }, commands: [{ file, line: 2, name: "check" }],
        resources: { [file]: [] }, responsibilities: { [file]: { kind: "pages" } },
        clientCalls: [{ file, line: 4, method: "GET", path: "/remote" }],
        possibleCalls: [{ file, line: 6, method: "GET", path: "/maybe" }] };
    const views = (after, before) => availableViews(new MapExplorer(after, before));
    assert.deepEqual(views(cli), ["architecture", "structure", "commands"]);
    const cases = [
        ["data", { resources: { [file]: ["Redis"] } }],
        ["data", { tables: { items: { columns: [] } } }],
        ["data", { enums: { Kind: ["item"] } }],
        ["data", { documentModels: { item: { name: "Item", file, line: 1, fields: [], indexes: [], accesses: [] } } }],
        ["pages", { pages: [{ file, path: "/" }] }],
        ["pages", { symbols: { [file]: [{ name: "HomeScreen" }] } }],
        ["api", { routes: [{ file, path: "/items", method: "GET", source: "fastapi-router" }] }]
    ];
    for (const [view, facts] of cases) {
        const mixed = { ...cli, ...facts };
        const expected = ["architecture", "structure", view, "commands"];
        assert.deepEqual(views(mixed), expected);
        assert.deepEqual(views(cli, mixed), expected);
    }
    const empty = { ...project(), files: {}, modules: {} };
    assert.deepEqual(views({ ...empty, support: { docs: ["README.md"] } }), ["structure"]);
    assert.deepEqual(views(empty, { ...empty, structureFiles: ["config.toml"] }), ["structure"]);
    assert.deepEqual(views({ ...empty, modules: { legacy: [] } }), ["architecture"]);
});

for (const length of [250, 1000]) test("bounded API catalog with " + length + " endpoints, source lines and duplicate routes", () => {
    const m = project();
    for (let i = 0; i < length; i++) m.routes.push({ method: "GET", path: "/items/" + i, handler: "lookup" + i,
        file: i === 1 ? "left/extra.py" : "left/main.py", source: "fastapi", line: i + 4 });
    m.routes.push({ ...m.routes[0], file: "right/main.py" }, { ...m.routes[2], source: "fastapi-router", path: "/local" });
    const call = { file: "right/main.py", route: "GET /items/1", line: 42, path: "/items/1", method: "GET" };
    m.clientCalls.push(call, { ...call, route: "GET /items/0" });
    m.possibleCalls.push({ ...call, line: 53 });
    const explorer = new MapExplorer(m);
    const api = catalog(explorer, "api");
    const packages = api.scene({}, size).nodes;
    assert.equal(packages.length, 2);
    const component = explorer.scene({}).nodes.find(n => n.target.pkg === "left");
    assert.equal(explorer.relations.inspect(component).api, "left");
    const router = api.scene({ pkg: "left" }, size).nodes.find(n => n.label === "main.py");
    const scene = api.scene(router.target, size);
    assert.ok(scene.height < size.height && scene.nodes.length <= gridSize(size).capacity && scene.navigation.pages > 1);
    assert.equal(api.search("get lookup" + (length - 1), 0).total, 1);
    assert.equal(api.search("GET /items/0", 0).total, 2);
    assert.equal(api.scene(api.search("GET /items/0", 0).targets[0], size).nodes.length, 1);
    assert.equal(api.scene(api.search("GET /local", 0).targets[0], size).nodes[0].role, "Mount unknown · Handler");
    const detail = api.scene(api.search("left/extra.py", 0).targets[0], size);
    assert.equal(detail.nodes[0].file, "left/extra.py");
    assert.equal(detail.nodes[0].line, 5);
    assert.deepEqual(detail.nodes.slice(1).map(n => n.role), ["Matched caller", "Candidate caller"]);
});

test("screens, connected companions and unresolved files stay explorable with zero declared routes", () => {
    const m = project();
    const [main, model, state, free] = ["cart_widget", "cart_model", "cart_state", "util"].map(n => "left/" + n + ".dart");
    for (const f of [main, model, state, free]) m.files[f] = "a";
    m.responsibilities = { [main]: { kind: "pages" }, [model]: { kind: "pages" }, [free]: { kind: "pages" } };
    m.dependencies = [model, state].map(to => ({ from: main, to, kind: "import", sources: ["dart"] }));
    const explorer = new MapExplorer(m);
    assert.ok(availableViews(explorer).includes("pages"));
    const pages = catalog(explorer, "pages");
    assert.equal(pages.scene({}, size).nodes[0].role, "0 declared routes");
    const overview = pages.scene({ pkg: "left" }, size);
    assert.deepEqual(overview.nodes.map(n => n.label).sort(), ["Candidate screens", "Unclassified files"]);
    const summary = pages.scene({ area: "pages", pkg: "left" }, size, undefined, true);
    assert.equal(summary.nodes.length, 2);
    assert.equal(summary.edges.length, 0);
    const item = pages.scene(pages.search("cart_model", 0).targets[0], size);
    assert.deepEqual(item.nodes.map(n => n.file), [main, model, state]);
});

test("page details keep verified navigation across pages and layout source links", () => {
    const m = project();
    m.pages = [{ package: "left", path: "/", file: "left/home.tsx" },
        { package: "left", path: "/checkout", file: "left/order.tsx" }];
    m.navigation = [{ package: "left", from: "/", to: "/checkout", via: "left/home.tsx" },
        { package: "left", from: "layout", to: "/", via: "left/nav.tsx" }];
    const pages = catalog(new MapExplorer(m), "pages");
    const scene = pages.scene(pages.search("home", 0).targets[0], size);
    assert.equal(scene.edges.length, 2);
    assert.equal(scene.nodes.find(n => n.label === "Layout").file, "left/nav.tsx");
    assert.equal(pages.scene(scene.nodes.find(n => n.label === "/checkout").target, size).nodes[0].file, "left/order.tsx");
});
