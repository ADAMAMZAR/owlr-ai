const test = require("node:test");
const assert = require("node:assert/strict");
const { cleanupReport } = require("../out/map-cleanup");
const { MapExplorer } = require("../out/map-explorer");

function explorer() {
    return new MapExplorer({ graphVersion: 1, modules: { src: [] }, modulePackages: { src: "app" },
        files: { "app/main.ts": "src", "app/mixed/a.ts": "src", "app/mixed/b.ts": "src", "app/old/c.ts": "src" },
        cleanup: { roots: 1, analyzed: 4, excluded: { Tests: 5 }, candidates: {
            "app/mixed/a.ts": "unreachable", "app/old/c.ts": "unreferenced" } },
        dependencies: [], routes: [], tables: {}, clientCalls: [], pages: [], enums: {}, findings: [], relations: [] });
}

test("cleanup hides only wholly flagged folders, preserves mixed folders and never edits the snapshot", () => {
    const index = explorer(), scene = index.tree.scene({ tree: "app" });
    const before = JSON.stringify([index.after, scene]);
    const hidden = cleanupReport(index, scene, "hide", 0);
    assert.deepEqual(hidden.hidden, ["dir:app/old"]);
    assert.match(hidden.summary, /2 candidates \/ 4 analyzed/);
    const isolated = cleanupReport(index, scene, "isolate", 0);
    assert.deepEqual(isolated.hidden, ["file:app/main.ts"]);
    assert.equal(isolated.marks.length, 2);
    assert.deepEqual(cleanupReport(index, scene, "show", 0).marks, []);
    assert.deepEqual(cleanupReport(index, scene, "highlight", 0).hidden, []);
    assert.equal(JSON.stringify([index.after, scene]), before);
});
test("missing and partial coverage never appear as verified zero unused files", () => {
    const index = explorer();
    index.after.cleanup = { roots: 0, analyzed: 0, candidates: {}, excluded: { unknown: 25 } };
    const scene = index.scene({});
    assert.match(cleanupReport(index, scene, "", 0).summary, /Insufficient/);
    delete index.after.cleanup;
    assert.match(cleanupReport(index, scene, "", 0).summary, /unavailable/);
});
