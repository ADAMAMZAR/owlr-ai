const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { MapExplorer } = require("../out/map-explorer");
const { ImpactLog, deletedPaths } = require("../out/map-impact");
const { cleanupReport } = require("../out/map-cleanup");
const root = path.resolve("first");
const other = path.resolve("other");
const graph = { graphVersion: 1, modules: { client: ["core"], core: [] }, modulePackages: { client: "app", core: "service" },
    components: { service: { path: "service", kind: "backend", name: "Service" } },
    files: { "client/app.ts": "client", "core/code.ts": "core", "client/guess.ts": "client" },
    dependencies: [
        { from: "client/app.ts", to: "core/code.ts", kind: "import", sources: ["typescript"], line: 12 },
        { from: "client/guess.ts", to: "core/code.ts", kind: "http", sources: ["guess"], candidate: true }
    ], tables: {}, pages: [], enums: {}, findings: [], relations: [], routes: [], clientCalls: [] };
const explorer = new MapExplorer(graph);
const scene = explorer.scene({});
function add(log, root, group, op, file = "core/code.ts") {
    log.record(root, group, "Codex", path.join(root, file), op, Date.now() - 15000);
}

test("task history survives the pulse and reopening, without attributing reads or another root's edits", () => {
    const log = new ImpactLog();
    add(log, root, "one", "read");
    add(log, root, "two", "intent");
    add(log, other, "one", "edited");
    add(log, root, "one", "added", "../escape.md");
    assert.equal(log.report(root, "one", explorer, scene).rows[0].kind, "read");
    assert.match(log.report(root, "two", explorer, scene).summary, /^0 changed/);
    assert.equal(log.report(other, "one", explorer, scene).options.length, 1);
    add(log, root, "two", "added");
    add(log, root, "two", "edited");
    add(log, root, "two", "read");
    const saved = new ImpactLog(JSON.parse(JSON.stringify(log.snapshot())));
    const report = saved.report(root, "two", explorer, scene);
    assert.equal(report.options.length, 2);
    assert.deepEqual(report.rows.map(r => [r.file, r.kind]), [["core/code.ts", "added"], ["client/app.ts", "potential"]]);
    assert.match(report.rows[1].note, /import → core\/code.ts · typescript · L12/);
    assert.match(report.summary, /1 unverified/);
    assert.equal(new Map(report.marks).get("pkg:service"), "added");
    assert.equal(new Map(report.marks).get("pkg:app"), "potential");
    assert.match(saved.report(root, "one", explorer, scene).summary, /^0 changed/);
    assert.match(saved.report(path.resolve("third"), "", explorer, scene).summary, /Waiting/);
});

test("removed dependencies stay visible in a task comparison and patch bodies cannot masquerade as deletes", () => {
    const log = new ImpactLog();
    add(log, root, "task", "removed");
    const diff = new MapExplorer({ ...graph, files: { "client/app.ts": "client" }, dependencies: [] }, graph);
    const report = log.report(root, "task", diff, diff.scene({}));
    assert.equal(report.rows[0].kind, "removed");
    assert.match(report.rows[1].note, /before/);
    assert.deepEqual(deletedPaths("*** Begin Patch\r\n*** Delete File: old file.py\r\n+*** Delete File: fake\r\n*** End Patch"), ["old file.py"]);
    assert.deepEqual(deletedPaths("*** Delete File: fake"), []);
});

test("a card that stands for a range of packages is marked and masked by what it contains", () => {
    const names = Array.from({ length: 40 }, (_, i) => "pkg" + String(i).padStart(2, "0")), each = value => Object.fromEntries(names.map(n => [n, value(n)]));
    const wide = new MapExplorer({ ...graph, modules: each(() => []), modulePackages: each(n => n), components: undefined, dependencies: [],
        files: Object.fromEntries(names.map(n => [n + "/main.ts", n])),
        cleanup: { analyzed: 40, roots: 1, candidates: { "pkg39/main.ts": "unreferenced" }, excluded: {} } });
    const overview = wide.scene({}, { width: 700, height: 500 }), last = overview.nodes.at(-1);
    assert.match(last.id, /^range:/);
    const log = new ImpactLog();
    add(log, root, "task", "edited", "pkg39/main.ts");
    const report = log.report(root, "", wide, overview);
    assert.deepEqual([report.marks.map(m => m.slice(0, 2)), report.outside], [[[last.id, "edited"]], 0]);
    const isolated = cleanupReport(wide, overview, "isolate", 0);
    assert.deepEqual([isolated.marks, isolated.hidden.includes(last.id), isolated.hidden.length], [[[last.id, "candidate"]], false, overview.nodes.length - 1]);
});

test("Live Impact keeps a split overview and its peer reads visible, including inside large ranges", () => {
    const { WorkspaceOverview } = require("../out/map-workspace");
    const roots = [{ id: root, name: "Client" }, { id: other, name: "API" }];
    const size = { width: 825, height: 645 };
    for (const length of [22, 90]) {
        const names = Array.from({ length }, (_, i) => "pkg" + i);
        const each = fn => Object.fromEntries(names.map(n => [n, fn(n)]));
        const model = { ...graph, modules: each(() => []), modulePackages: each(n => n), components: undefined,
            dependencies: [], files: Object.fromEntries(names.map(n => [n + "/main.ts", n])) };
        const map = new MapExplorer(model);
        const ws = new WorkspaceOverview(roots, [model, graph], [{ from: 0, to: 1, caller: "pkg1/main.ts", handler: "core/code.ts", request: "GET /" }]);
        const split = map.scene({}, size, undefined, undefined, "", ws, true);
        assert.ok(split.nodes.some(n => n.root === other));
        assert.equal(split.nodes.some(n => n.id.startsWith("range:")), length === 90);
        const log = new ImpactLog();
        add(log, root, "turn", "read", "pkg1/main.ts");
        add(log, other, "turn", "read");
        const report = log.report(root, "", map, split, 0, roots);
        assert.equal(report.outside, 0);
        assert.equal(report.marks.length, 2);
    }
});

test("every agent shows its latest task until one agent or task is chosen", () => {
    const log = new ImpactLog(), now = Date.now(), hour = 3600000;
    const add = (id, agent, file, op, time) => log.record(root, id, agent, path.join(root, file), op, time);
    add("old", "Gemini", "client/app.ts", "edited", now - 30 * hour);
    add("first", "Claude Code", "client/guess.ts", "edited", now - 3 * hour);
    add("second", "Claude Code", "client/app.ts", "edited", now - 2 * hour);
    add("third", "Codex Desktop", "client/app.ts", "read", now - hour);
    add("third", "Codex Desktop", "core/code.ts", "removed", now);
    const all = log.report(root, "", explorer, scene), marks = new Map(all.marks.map(([id, op, more]) => [id, more]));
    assert.deepEqual([all.agents, all.shown, all.selected], [["Claude Code", "Codex", "Gemini"], ["Codex", "Claude Code"], undefined]);
    assert.deepEqual(marks.get("pkg:app"), { parts: [["edited", 1], ["read", 1]], agents: ["Claude Code", "Codex"] });
    assert.deepEqual(marks.get("pkg:service"), { parts: [["removed", 1]], agents: ["Codex"] });
    // Changes come before reads, even older ones.
    assert.deepEqual(all.rows.map(r => [r.file, r.agents[0]]), [["core/code.ts", "Codex"], ["client/app.ts", "Claude Code"], ["client/app.ts", "Codex"]]);
    assert.deepEqual(all.counts, [["removed", 1], ["edited", 1], ["read", 1]]);
    assert.equal(all.rows[0].time, now);
    const claude = log.report(root, "agent:Claude Code", explorer, scene);
    assert.deepEqual([claude.selected, claude.marks.map(m => m[0])], ["second", ["pkg:app"]]);
    assert.equal(log.report(root, "agent:Gemini", explorer, scene).selected, "old");
    assert.equal(log.report(root, "first", explorer, scene).rows[0].file, "client/guess.ts");
});
