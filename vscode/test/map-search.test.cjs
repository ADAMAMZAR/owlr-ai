const test = require("node:test");
const assert = require("node:assert/strict");
const { MapExplorer } = require("../out/map-explorer");
const { searchMap, windowOf } = require("../out/map-search");

const size = { width: 1200, height: 750 };
const model = () => ({
    root: "shop", graphVersion: 1,
    modules: { billing: [], "billing/api": ["billing"], web: ["billing/api"] },
    files: { "billing/invoice.ts": "billing", "billing/api/routes.ts": "billing/api", "billing/api/refund.ts": "billing/api",
        "web/page.tsx": "web", "web/cli.ts": "web" },
    symbols: { "web/page.tsx": [{ kind: "class", name: "BillingBanner", line: 3 }] },
    tables: { Invoice: { source: "prisma", store: "PostgreSQL", file: "db/schema.prisma", line: 1, primary: ["id"],
        columns: [{ name: "id", type: "String", line: 2 }, { name: "billingEmail", type: "String", line: 3 }] } },
    stores: [{ file: "package.json", line: 1, store: "Redis", kind: "dependency" }],
    routes: [{ method: "GET", path: "/billing/invoices", handler: "list", source: "express", file: "billing/api/routes.ts", line: 4 }],
    commands: [{ name: "billing-sync", file: "web/cli.ts", line: 2 }],
    findings: [], pages: [], enums: {}, relations: [], dependencies: []
});

test("Find in map searches architecture, data, interfaces and files, with the current view first", () => {
    const explorer = new MapExplorer(model());
    const result = searchMap(explorer, { query: "billing", view: "architecture", size });
    assert.deepEqual(result.sections.map(s => [s.kind, s.total]),
        [["component", 1], ["module", 2], ["table", 1], ["endpoint", 1], ["command", 1], ["file", 4]]);
    assert.equal(result.total, 10);
    const [component, single, folder] = result.hits;
    assert.deepEqual(component.target, { pkg: "billing" });
    // A module with one file reveals the file. Several files open the module.
    assert.deepEqual([single.file, single.target], ["billing/invoice.ts", undefined]);
    assert.deepEqual(folder.target, { module: "billing/api" });
    assert.deepEqual(result.hits.find(h => h.kind === "table").target, { data: "t:Invoice", page: 0 });
    assert.equal(result.hits.find(h => h.kind === "endpoint").target.catalog, "api");
    assert.deepEqual(result.hits.find(h => h.kind === "command").target, { catalog: "commands", page: 0 });
    // A declaration names the file it was found in.
    assert.ok(result.hits.some(h => h.kind === "file" && h.label === "BillingBanner · page.tsx" && h.detail === "web"));
    // The Data view lists tables first.
    assert.deepEqual(searchMap(explorer, { query: "billing", view: "data", size }).sections.map(s => s.kind)[0], "table");
});

test("Databases are found by name, with or without tables, and each window continues the last", () => {
    const explorer = new MapExplorer(model());
    assert.deepEqual(searchMap(explorer, { query: "redis", view: "api", size }).hits,
        [{ kind: "database", label: "Redis", target: { data: "store:Redis" }, detail: "Dependency or client" }]);
    assert.deepEqual(searchMap(explorer, { query: "postgres", view: "data", size }).hits[0],
        { kind: "database", label: "PostgreSQL", target: { data: "db:PostgreSQL" }, detail: "1 table" });
    const all = searchMap(explorer, { query: "billing", view: "architecture", size }).hits;
    const first = searchMap(explorer, { query: "billing", view: "architecture", size }, 0, 4);
    const second = searchMap(explorer, { query: "billing", view: "architecture", size }, 4, 4);
    const last = searchMap(explorer, { query: "billing", view: "architecture", size }, 8, 4);
    assert.deepEqual([...first.hits, ...second.hits, ...last.hits], all);
    assert.equal(last.hits.length, 2);
    assert.deepEqual(searchMap(explorer, { query: "  ", view: "architecture", size }), { total: 0, hits: [], sections: [] });
});

test("a window spans sections and skips empty ones", () => {
    const hit = (kind, label) => ({ kind, label });
    const sections = [{ kind: "component", label: "Components", items: [hit("component", "a")] },
        { kind: "module", label: "Modules", items: [] }, { kind: "file", label: "Files", items: ["x", "y", "z"].map(f => hit("file", f)) }];
    const result = windowOf(sections, 0, 2);
    assert.deepEqual(result.hits.map(h => h.label), ["a", "x"]);
    assert.deepEqual(result.sections, [{ kind: "component", label: "Components", total: 1 }, { kind: "file", label: "Files", total: 3 }]);
    assert.deepEqual(windowOf(sections, 2, 5).hits.map(h => h.label), ["y", "z"]);
    assert.deepEqual(windowOf(sections, 9, 5).hits, []);
});
