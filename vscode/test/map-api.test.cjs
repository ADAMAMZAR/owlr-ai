const test = require("node:test");
const assert = require("node:assert/strict");
const { MapExplorer } = require("../out/map-explorer");
const { apiMap } = require("../out/map-api");
const size = { width: 1200, height: 750 };
const file = "app/router.py";
const route = (method, path, line, source = "fastapi") => ({ method, path, line, file, source, handler: "lookup" + line });
const model = routes => ({
    modules: { app: [], tools: [] }, modulePackages: { app: "app", tools: "tools" },
    files: { [file]: "app", "tools/routes.py": "tools" }, routes, findings: [], dependencies: [],
    tables: {}, enums: {}, resources: {}, clientCalls: [], possibleCalls: [], pages: []
});

test("groups are scoped by application, router, mount and URL prefix; methods remain addressable", () => {
    const m = model([route("GET", "/api/v2/book", 14), route("DELETE", "/api/v2/book/:id", 24),
        route("POST", "/api/v2/author", 35), route("GET", "/api/v2/book/local", 40, "fastapi-router"),
        { ...route("GET", "/api/v2/book", 4), file: "tools/routes.py" }]);
    const api = apiMap(new MapExplorer(m));
    const overview = api.scene({}, size);
    assert.equal(overview.api.services, 2);
    assert.equal(overview.api.total, 5);
    assert.equal(overview.nodes.length, 4);
    const service = api.scene({ pkg: "app" }, size);
    const books = service.nodes.find(n => n.api.total === 2);
    assert.equal(books.label, "/api/v2/book");
    assert.equal(books.api.rows[1].method, "DELETE");
    const detail = api.scene(books.api.rows[1].target, size);
    assert.equal(detail.nodes[0].line, 24);
    assert.equal(detail.nodes[0].file, file);
    assert.equal(detail.navigation.trail.at(-1).label, "DELETE /api/v2/book/:id");
});

test("protocol scope keeps the correct inventory, evidence, search targets and live ranges", () => {
    const { catalog } = require("../out/map-catalog");
    const get = route("GET", "/v1/feed", 4);
    const socket = { ...route("WS", get.path, 20), protocol: "ws" };
    const rpc = { ...route("gRPC", "Catalog/Read", 8, "scan"), protocol: "grpc", file: "tools/routes.py" };
    const m = model([get, socket, rpc, { ...route("WS", "/local", 32, "fastapi-router"), protocol: "ws" }]);
    m.clientCalls = [{ file: "client.ts", method: "GET", path: get.path, route: "GET " + get.path, line: 9 }];
    m.apiSettings = ["app", "infra", "tools"].map(pkg =>
        ({ file: pkg + "/server.conf", line: 1, package: pkg, kind: "protocol", value: "HTTP/2" }));
    m.apiHandlers = { [file]: [{ line: 20, definition: 11, end: 13, security: ["token"] }] };
    const explorer = new MapExplorer(m);
    const board = apiMap(explorer);
    const all = board.scene({}, size);
    assert.deepEqual(all.api.protocols.map(p => [p.label, p.total]), [["HTTP", 1], ["WS", 2], ["gRPC", 1]]);
    assert.deepEqual(all.api.methods, [["GET", 1]]);
    assert.deepEqual(all.api.settings.map(s => s.package), ["app", "infra"]);
    assert.deepEqual(board.scene({ protocol: "http" }, size).api.settings, all.api.settings);
    assert.equal(all.nodes.filter(n => n.label === get.path).length, 2);
    const ws = board.scene({ pkg: "app", protocol: "ws" }, size);
    assert.deepEqual(ws.api.protocols.map(p => p.id), ["http", "ws"]);
    assert.deepEqual(ws.api.methods, []);
    assert.equal(ws.api.total, 2);
    assert.equal(ws.api.security, 1);
    assert.equal(ws.api.unmounted, 1);
    assert.equal(ws.api.settings.length, 0);
    const endpoint = ws.nodes.find(n => n.label === get.path).api.rows[0];
    const hits = catalog(explorer, "api").search("websocket feed", 0, "ws");
    assert.deepEqual(hits.targets, [endpoint.target]);
    assert.deepEqual(catalog(explorer, "api").search("feed", 0, "http").matchedSymbols, ["GET /v1/feed"]);
    const focus = board.scene(endpoint.target, size);
    assert.equal(focus.api.selection.method, "WS");
    assert.deepEqual(focus.api.selection.callers, []);
    assert.ok(focus.navigation.trail.every(c => c.at.protocol === "ws"));
    const activity = line => board.impact(ws, new Map([[file, { op: "edited", ranges: [[line - 1, line - 1]] }]]));
    for (const line of [11, 13, 20]) assert.deepEqual(activity(line).matches.get(file)[0].at, endpoint.target);
    for (const line of [4, 14, 19]) assert.equal(activity(line).matches.size, 0);
    const http = board.scene({ ...endpoint.target, protocol: "http" }, size);
    assert.equal(http.api.selection, undefined);
    assert.equal(http.api.settings.length, 1);
    assert.equal(board.scene(http.nodes[0].api.rows[0].target, size).api.selection.callers.length, 1);
    const grpc = board.scene({ protocol: "grpc" }, size);
    assert.equal(grpc.nodes[0].label, "Catalog");
    assert.equal(grpc.api.services, 1);
    assert.deepEqual(grpc.api.frameworks, ["NestJS"]);
});

test("protocol selection handles lazy rows, historical markers, new providers and stale filters", () => {
    const http = route("GET", "/events/0", 1);
    const sockets = Array.from({ length: 92 }, (_, i) =>
        ({ ...route("WS", "/events/" + i, 2 + i), protocol: "ws" }));
    const old = model([http, { ...sockets[0], source: "codegraph", method: "WEBSOCKET", protocol: undefined }]);
    const board = apiMap(new MapExplorer(model([http, ...sockets]), old));
    const scene = board.scene({ protocol: "ws" }, size);
    assert.equal(scene.api.total, 92);
    assert.ok(scene.nodes.every(n => !n.api.rows));
    const rows = board.rows(scene.nodes[0].id, scene.api.protocol);
    assert.equal(rows[0].target.protocol, "ws");
    assert.equal(rows[0].status, "changed");
    const current = model([http]);
    const removed = apiMap(new MapExplorer(current, old)).scene({ protocol: "ws" }, size);
    assert.equal(removed.nodes[0].api.rows[0].status, "removed");
    const refreshed = apiMap(new MapExplorer(current)).scene({ protocol: "ws" }, size);
    assert.equal(refreshed.navigation.at.protocol, undefined);
    assert.equal(refreshed.api.total, 1);
    assert.equal(refreshed.nodes[0].api.rows[0].target.item, JSON.stringify(["app", "GET", http.path, file]));
    const extended = model([http, { ...http, protocol: "mqtt" }]);
    const custom = apiMap(new MapExplorer(extended)).scene({ protocol: "mqtt" }, size);
    assert.deepEqual(custom.api.protocols.map(p => p.label), ["HTTP", "MQTT"]);
    assert.equal(custom.nodes[0].api.rows[0].method, "MQTT");
    assert.deepEqual(custom.api.methods, []);
});

test("API areas group related routers without changing endpoint identity or inventing edges", () => {
    const m = model([]);
    m.apiDomains = { "app/routes/invoices.py": "app/routes/orders.py" };
    for (const name of ["orders", "invoices", "customers", "inventory", "delivery"]) {
        const router = "app/routes/" + name + ".py";
        m.files[router] = "app";
        for (let i = 0; i < 7; i++) m.routes.push({ ...route("GET", "/action" + i, 4 + i), file: router });
        if (name === "orders" || name === "delivery") {
            m.dependencies.push({ from: router, to: "app/warehouse.py", kind: "import", sources: ["python"] });
        }
    }
    const board = apiMap(new MapExplorer(m));
    for (const view of [size, { width: 440, height: 900 }]) {
        const scene = board.scene({}, view);
        const areas = scene.api.areas;
        assert.deepEqual(areas, apiMap(new MapExplorer({ ...m, routes: m.routes.slice().reverse() })).scene({}, view).api.areas);
        assert.equal(areas.length, 4);
        assert.equal(areas.find(a => a.hinted).label, "Orders");
        assert.equal(areas.find(a => a.hinted).total, 14);
        assert.equal(scene.edges.length, 0);
        assert.equal(new Set(scene.nodes.flatMap(n => board.rows(n.id).map(r => r.id))).size, 35);
        for (const [i, a] of areas.entries()) {
            assert.ok(a.x > 0 && a.y > 0 && a.x + a.w <= scene.width && a.y + a.h <= scene.height);
            for (const b of areas.slice(i + 1)) {
                assert.ok(a.x + a.w < b.x || b.x + b.w < a.x || a.y + a.h < b.y || b.y + b.h < a.y);
            }
            const nodes = scene.nodes.filter(n => n.api.area === i);
            assert.equal(nodes.length, a.total);
            for (const n of nodes) {
                assert.ok(n.x > a.x && n.y > a.y && n.x + n.w < a.x + a.w && n.y + n.h < a.y + a.h);
            }
        }
    }
});

test("a shared source tree and flat action URLs retain meaningful groups", () => {
    const m = model([]);
    const local = "app/src/portal/http/routes/catalog.py";
    m.files[local] = "app";
    for (const name of ["Books", "Orders", "Returns"]) {
        for (const verb of ["get", "create", "list", "remove"]) {
            m.routes.push({ ...route("POST", "/" + verb + name, 5 + m.routes.length), file: local });
        }
    }
    const scene = () => apiMap(new MapExplorer(m)).scene({}, size);
    const flat = scene();
    assert.deepEqual(flat.api.areas.map(a => a.label).sort(), ["Books", "Orders", "Returns"]);
    assert.equal(flat.api.total, 12);
    assert.ok(flat.nodes.some(n => n.api.rows[0].path === "/listOrders"));
    const other = "app/src/portal/http/routes/pricing.py";
    m.files[other] = "app";
    m.routes.push({ ...route("POST", "/estimate", 4), file: other });
    assert.deepEqual(scene().api.areas.map(a => a.label).sort(), ["Catalog", "Pricing"]);
});

test("small services share the available width without overlapping headings", () => {
    const m = model([]);
    for (let i = 0; i < 50; i++) {
        const pkg = "service-" + i, router = pkg + "/api.py";
        m.modules[pkg] = [];
        m.modulePackages[pkg] = pkg;
        m.files[router] = pkg;
        m.routes.push({ ...route("GET", "/version", 4), file: router });
    }
    const overview = apiMap(new MapExplorer(m)).scene({}, size);
    assert.equal(overview.bands.length, 50);
    assert.ok(overview.width > overview.height);
    assert.equal(new Set(overview.bands.map(b => b.x + "/" + b.y)).size, 50);
    assert.ok(overview.bands.every((b, i) => b.x === overview.nodes[i].x && b.y < overview.nodes[i].y));
});

test("large groups form one continuous board with bounded lazily loaded blocks", () => {
    const routes = Array.from({ length: 1000 }, (_, i) => route("GET", "/books/" + i, 3 * i + 1));
    const board = apiMap(new MapExplorer(model(routes.slice(1)), model(routes)));
    const scene = board.scene({}, size);
    assert.equal(scene.navigation.pages, 1);
    assert.equal(scene.api.total, 1000);
    assert.ok(scene.nodes.every(n => n.api.total <= 9 && !n.api.rows && n.h <= 480));
    for (const [i, a] of scene.nodes.entries()) for (const b of scene.nodes.slice(i + 1)) {
        assert.ok(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y);
    }
    const rows = scene.nodes.flatMap(n => board.rows(n.id));
    assert.equal(new Set(rows.map(r => r.id)).size, 1000);
    assert.equal(rows[0].status, "removed");
    assert.equal(rows.at(-1).path, "/books/999");
});

test("verb counts and rows follow HTTP order and keep access declarations separate from setup hints", () => {
    const verbs = ["TRACE", "FOO", "POST", "HEAD", "OPTIONS", "DELETE", "PATCH", "GET"];
    const m = model(verbs.map((verb, i) => route(verb, "/plans", i + 1)));
    m.routes[1].source = m.routes[2].source = "fastapi-router";
    m.routes[1].mountHint = true;
    m.routes[1].access = { hints: ["check_access"] };
    m.routes[3].access = { declared: ["HTTP Basic"], hints: ["get_account"] };
    m.routes[4].access = { declared: ["Bearer"] };
    m.apiHandlers = { [file]: [{ line: 4, security: ["HTTP Basic"] }, { line: 6, security: ["token"] }] };
    const board = apiMap(new MapExplorer(m));
    const scene = board.scene({}, size);
    const overview = scene.api;
    assert.deepEqual(overview.methods, ["GET", "POST", "PATCH", "DELETE", "HEAD", "OPTIONS", "TRACE", "FOO"].map(v => [v, 1]));
    assert.deepEqual(scene.nodes.find(n => n.role === "FastAPI").api.rows.map(r => r.method),
        ["GET", "PATCH", "DELETE", "HEAD", "OPTIONS", "TRACE"]);
    assert.equal(overview.unmounted, 1);
    assert.equal(overview.mountHints, 1);
    assert.equal(overview.security, 3);
    assert.equal(overview.guardHints, 1);
    const details = method => board.scene(scene.nodes.flatMap(n => n.api.rows).find(r => r.method === method).target, size).api.selection;
    assert.deepEqual(details("HEAD").security, ["HTTP Basic"]);
    assert.equal(details("FOO").source, "Suggested mount");
    assert.deepEqual(details("FOO").guardHints, ["check_access"]);
    assert.deepEqual(details("FOO").security, []);
    const old = { ...m, routes: m.routes.map(r => ({ ...r, access: undefined })) };
    const compared = apiMap(new MapExplorer(m, old)).scene({}, size);
    assert.equal(compared.nodes.flatMap(n => n.api.rows).find(r => r.method === "OPTIONS").status, "changed");
});

test("endpoint context separates declaration evidence, handler references, file imports and data", () => {
    const m = model([route("GET", "/v1/items/{id}", 12)]);
    m.apiSettings = ["app", "tools", ""].map(pkg =>
        ({ package: pkg, file: pkg + "server.conf", kind: "protocol", value: "HTTP/2", line: 9 }));
    m.apiHandlers = { [file]: [{ line: 12, definition: 13, end: 16, parameters: ["id: int"], response: "Item",
        security: ["token"], references: [{ kind: "Call", file: "app/store.py", line: 3, name: "load" }] }] };
    m.responsibilities = { "app/store.py": { kind: "storage", source: "assisted" } };
    m.dependencies.push(...["app/store.py", "app/log.py"].map(to => ({ from: file, to, kind: "import", sources: ["python"] })));
    m.documentModels = { item: { name: "Item", file: "app/item.py", line: 2,
        accesses: [{ operation: "find", file, line: 15 }] } };
    const board = apiMap(new MapExplorer(m));
    const scene = board.scene(board.scene({}, size).nodes[0].api.rows[0].target, size);
    assert.deepEqual(scene.api.versions, ["v1"]);
    assert.deepEqual(scene.api.settings.map(s => s.package), ["app", ""]);
    assert.equal(scene.api.security, 1);
    assert.deepEqual(scene.api.selection.parameters, ["id: int"]);
    assert.deepEqual(scene.api.selection.imports.map(s => s.file), ["app/log.py"]);
    assert.equal(scene.api.selection.references[0].line, 3);
    assert.equal(scene.api.selection.references[0].kind, "Call · storage (setup hint)");
    assert.equal(scene.api.selection.data[0].kind, "Handler · find");
    assert.ok(scene.nodes.some(n => n.target?.data === "item"));
    assert.equal(scene.edges.length, 3);
});

test("API activity distinguishes line matches, broad file events and possible handler impact", () => {
    const { ImpactLog, touchedLines } = require("../out/map-impact");
    const path = require("node:path"), root = path.resolve("service");
    const m = model([route("GET", "/users", 3), route("POST", "/users", 10), route("GET", "/orders", 17)]);
    m.apiHandlers = { [file]: [{ line: 3, end: 7 }, { line: 10, end: 13,
        references: [{ kind: "Call", file: "app/store.py", line: 3, name: "save" }] }, { line: 17, end: 19 }] };
    const explorer = new MapExplorer(m);
    const board = apiMap(explorer);
    const scene = board.scene({}, size);
    const users = scene.nodes.find(n => n.label === "/users");
    const broad = board.impact(scene, new Map([[file, { op: "read" }]])).marks;
    assert.deepEqual([...broad.keys()].sort(), scene.nodes.map(n => n.id).sort());
    const log = new ImpactLog();
    log.record(root, "a", "Codex", path.join(root, file), "edited", 3,
        [{ start: 5, inserted: ["private source"], removed: [] }]);
    log.record(root, "a", "Codex", path.join(root, "app/store.py"), "edited", 4);
    const saved = JSON.stringify(log.snapshot());
    assert.ok(!saved.includes("private source"));
    const report = new ImpactLog(JSON.parse(saved)).report(root, "", explorer, scene);
    const marks = new Map(report.marks);
    assert.equal(marks.get(users.api.rows[0].id), "edited");
    assert.equal(marks.get(users.api.rows[1].id), "potential");
    assert.equal(marks.size, 3);
    assert.deepEqual(report.rows.find(r => r.file === file).target, users.api.rows[0].target);
    const selected = board.scene(users.api.rows[1].target, size);
    assert.equal(new Map(log.report(root, "", explorer, selected).marks).get(users.api.rows[1].id), "potential");
    const shift = [{ start: 0, inserted: ["a", "b"], removed: [] }];
    assert.deepEqual(touchedLines(shift, [[6, 8]]), [[8, 10], [0, 1]]);
    assert.deepEqual(touchedLines([{ start: 4, inserted: [], removed: ["a"] }], [[4, 4]]), []);
});
