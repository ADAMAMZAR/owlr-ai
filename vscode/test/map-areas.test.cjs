const test = require("node:test");
const assert = require("node:assert/strict");
const { MapExplorer, gridSize } = require("../out/map-explorer");

function project() {
    const model = {
        graphVersion: 1, modules: { "web/lib": [], "api/src": [] },
        modulePackages: { "web/lib": "web", "api/src": "api" },
        components: { web: { path: "web", name: "Store", kind: "frontend" },
            api: { path: "api", name: "Cart API", kind: "backend" } },
        files: {}, responsibilities: {}, dependencies: [], routes: [], clientCalls: [],
        findings: [], pages: [], tables: {}, enums: {}, relations: [],
        support: { generated: ["web/lib/generated/model.g.dart"] },
        structureFiles: ["web/pubspec.yaml", "api/data.sql"]
    };
    function add(file, kind) {
        model.files[file] = file.startsWith("web/") ? "web/lib" : "api/src";
        model.responsibilities[file] = { kind, source: "convention" };
    }
    function link(from, to, kind = "import", candidate = false) {
        model.dependencies.push({ from, to, kind, candidate, sources: [candidate ? "http-wrapper" : "native"], line: 2 });
    }
    add("web/lib/a.dart", "pages");
    add("web/lib/b.dart", "client");
    add("web/lib/c.dart", "tests");
    add("api/src/route.py", "api");
    add("api/src/db.py", "storage");
    add("api/src/doc.py", "models");
    link("web/lib/a.dart", "web/lib/b.dart");
    link("web/lib/c.dart", "web/lib/b.dart");
    link("web/lib/b.dart", "api/src/route.py", "http", true);
    link("api/src/route.py", "api/src/db.py");
    model.documentModels = { doc: { name: "Cart", collection: "carts", file: "api/src/doc.py", fields: [],
        accesses: [{ file: "api/src/db.py", line: 3, operation: "find" }] } };
    return { model, add, link };
}

function checkLayout(scene) {
    for (const a of scene.nodes) for (const b of scene.nodes) if (a !== b) {
        assert.ok(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y);
    }
    for (const e of scene.edges) {
        assert.ok(e.from !== e.to && [e.from, e.to].every(id => scene.nodes.some(n => n.id === id)));
    }
}

test("a single large source directory is grouped, searchable and reachable without flattening the tree", () => {
    const { model, add } = project();
    for (let i = 0; i < 830; i++) add("web/lib/parts/card_" + i + ".dart", "ui");
    const x = new MapExplorer(model);
    for (const width of [340, 790, 1620]) {
        const size = { width, height: 610 };
        const scene = x.scene({ pkg: "web" }, size);
        assert.deepEqual(scene, x.scene({ pkg: "web" }, size));
        checkLayout(scene);
        assert.equal(scene.nodes.length, 5);
        assert.equal(scene.nodes.find(n => n.area === "ui").detail, "830 files");
        assert.ok(!JSON.stringify(scene).includes("card_"));
        const support = scene.nodes.find(n => n.area === "support");
        const tests = x.scene(support.target, size).nodes.find(n => n.area === "tests");
        assert.ok(x.activity("web/lib/c.dart").includes(support.id));
        assert.ok(x.activity("web/lib/c.dart").includes(tests.id));
        assert.equal(x.scene(tests.target, size).nodes[0].file, "web/lib/c.dart");
        const reveal = "web/lib/parts/card_81.dart";
        const detail = x.scene({}, size, reveal);
        assert.equal(detail.navigation.at.area, "ui");
        assert.ok(detail.nodes.length <= gridSize(size).capacity && detail.nodes.some(n => n.file === reveal));
        const tree = x.tree.scene({}, size, reveal);
        assert.equal(tree.navigation.at.tree, "web/lib/parts");
        assert.equal(tree.edges.length, 0);
        assert.ok(tree.nodes.some(n => n.file === reveal));
        assert.equal(tree.navigation.total, 830);
    }
    assert.equal(x.search(".g.dart").total, 0);
    assert.equal(x.search(".g.dart", 0, true).total, 1);
    assert.equal(x.tree.scene({ tree: "../../outside" }).navigation.at.tree, "");
});

test("paths to schemas preserve uncertainty, direction and boundaries, and cannot use removed links", () => {
    const { model, link } = project();
    model.resources = { "web/lib/b.dart": ["Redis"] };
    link("api/src/route.py", "web/lib/b.dart");
    const x = new MapExplorer(model);
    const web = x.scene({ pkg: "web" });
    const pages = web.nodes.find(n => n.area === "pages");
    const client = web.nodes.find(n => n.area === "client");
    const service = web.nodes.find(n => n.area === "downstream");
    assert.ok(service.detail.includes("candidate"));
    assert.ok(web.edges.some(e => e.to === service.id && e.style === "candidate"));
    assert.ok(!x.relations.neighbors(client.id, "http", 8).count);
    const trace = x.relations.inspect(pages).trace;
    assert.equal(trace.model, "doc");
    assert.deepEqual(trace.steps.map(s => s.file), ["web/lib/a.dart", "web/lib/b.dart", "api/src/route.py", "api/src/db.py"]);
    assert.equal(trace.steps.filter(s => s.candidate).length, 1);
    assert.equal(x.relations.inspect(client, service).candidates, 1);
    const api = x.scene(service.target);
    assert.ok(api.edges.some(e => e.to === "db" && e.from === api.nodes.find(n => n.area === "storage").id));
    assert.equal(api.nodes.find(n => n.kind === "database").label, "MongoDB");
    const store = x.relations.inspect(api.nodes.find(n => n.kind === "database"));
    assert.deepEqual(store.files.map(f => f.path), ["api/src/db.py"]);
    const before = structuredClone(model);
    model.dependencies = model.dependencies.filter(e => e.to !== "api/src/db.py");
    model.documentModels.doc.accesses = [];
    delete model.files["web/lib/c.dart"];
    delete model.responsibilities["web/lib/c.dart"];
    const changed = new MapExplorer(model, before);
    assert.equal(changed.relations.inspect(pages).trace, undefined);
    assert.equal(changed.tree.scene({ tree: "web/lib" }).nodes.find(n => n.label === "c.dart").status, "removed");
    const diff = changed.scene({ pkg: "api" });
    assert.ok(diff.edges.some(e => e.style === "dep" && e.status === "removed"));
    assert.ok(diff.edges.some(e => e.style === "db" && e.status === "removed"));
    const removed = diff.nodes.find(n => n.kind === "database");
    assert.equal(removed.status, "removed");
    assert.equal(changed.relations.inspect(removed).files[0].path, "api/src/db.py");
});

test("dense areas aggregate by direction, keep supporting links on focus and preserve every inspected reference", () => {
    const { model, add, link } = project();
    const kinds = ["entry", "api", "logic", "jobs", "models", "storage", "security", "tests", "scripts"];
    for (const a of kinds) {
        const path = "api/src/" + a + ".py";
        add(path, a);
        for (const b of kinds) if (a !== b) link(path, "api/src/" + b + ".py");
    }
    link("api/src/logic.py", "api/src/storage.py", "call");
    const x = new MapExplorer(model);
    const scene = x.scene({ pkg: "api" });
    checkLayout(scene);
    assert.ok(scene.edges.filter(e => !e.secondary).length < scene.edges.length / 2);
    const logic = scene.nodes.find(n => n.area === "logic");
    const store = scene.nodes.find(n => n.area === "storage");
    const pair = scene.edges.filter(e => e.from === logic.id && e.to === store.id);
    assert.equal(pair.length, 1);
    assert.equal(pair[0].count, 2);
    assert.equal(x.relations.inspect(logic, store).total, 2);
    assert.ok(x.scene({ pkg: "api", focus: logic.id }).nodes.some(n => n.file === "api/src/storage.py"));
    const filtered = x.scene({ pkg: "api" }, undefined, undefined, undefined, "call");
    assert.deepEqual(filtered.edges.map(e => e.style), ["call"]);
    assert.equal(x.scene({ pkg: "api", area: "obsolete" }).navigation.at.area, undefined);
});
