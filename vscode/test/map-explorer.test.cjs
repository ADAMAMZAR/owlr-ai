const { test } = require("node:test");
const assert = require("node:assert/strict");
const { MapExplorer } = require("../out/map-explorer");
const { layout } = require("../out/map-layout");

function project(files = {}, deps = {}, packages = {}) {
    const modules = Object.fromEntries(Object.values(files).map(m => [m, deps[m] ?? []]));
    const modulePackages = Object.fromEntries(Object.keys(modules).map(m => [m, packages[m] ?? ""]));
    return { root: "sample", files, modules, modulePackages, findings: [], routes: [], pages: [], tables: {}, enums: {} };
}

function checkBounds(scene, size) {
    assert.ok(scene.width <= size.width * 1.12, "width " + scene.width);
    assert.ok(scene.height <= (size.height - 52) * 1.12, "height " + scene.height);
    const ids = new Set(scene.nodes.concat(scene.groups).map(n => n.id));
    assert.equal(ids.size, scene.nodes.length + scene.groups.length);
    for (const edge of scene.edges) assert.ok(ids.has(edge.from) && ids.has(edge.to));
    for (const a of scene.nodes) {
        for (const b of scene.nodes) {
            if (a !== b) assert.ok(a.x + a.w <= b.x || b.x + b.w <= a.x ||
                a.y + a.h <= b.y || b.y + b.h <= a.y, a.id + " overlaps " + b.id);
        }
    }
}

test("disconnected modules wrap in two dimensions and package overviews retain only evidenced links", () => {
    const files = {}, packages = {};
    for (let i = 0; i < 37; i++) {
        const name = "part-" + i;
        files[name + "/file.py"] = name;
        packages[name] = i < 15 ? "" : i < 30 ? "app" : "worker";
    }
    const deps = { "part-0": ["part-1", "part-15"], "part-1": ["part-15"], "part-15": ["worker (HTTP)"] };
    const model = project(files, deps, packages);
    const whole = layout("architecture", model);
    assert.ok(whole.width < 1250);
    assert.equal(whole.nodes.length, 37);
    assert.equal(whole.edges.length, 4);
    const explorer = new MapExplorer(model);
    for (const size of [{ width: 1130, height: 565 }, { width: 365, height: 510 }]) {
        const scene = explorer.scene({}, size);
        checkBounds(scene, size);
        assert.equal(scene.nodes.length, 3);
        assert.ok(scene.nodes.every(n => n.kind === "package"));
        assert.deepEqual(scene.edges.map(e => [e.from, e.to, e.style]),
            [["pkg:", "pkg:app", "dep"], ["pkg:app", "pkg:worker", "http"]]);
        const root = explorer.scene(scene.nodes.find(n => n.target.pkg === "").target, size);
        checkBounds(root, size);
        assert.equal(root.navigation.total, 15);
        assert.equal(root.navigation.trail.at(-1).label, "Root modules");
        assert.ok(root.nodes.every(n => n.kind === "module"));
        assert.deepEqual(explorer.scene(root.navigation.trail[0].at, size), scene);
    }
});

test("a folder with 30,000 files stays paged and a search reaches a file on the last page", () => {
    const files = {};
    for (let i = 0; i < 30000; i++) files["app/lib/deep/item_" + String(i).padStart(5, "0") + ".dart"] = "app/lib";
    files["app/lib/first.dart"] = "app/lib";
    const explorer = new MapExplorer(project(files));
    const size = { width: 980, height: 570 };
    const start = explorer.scene({}, size);
    const module = explorer.scene(start.nodes[0].target, size);
    assert.deepEqual(module.nodes.map(n => [n.kind, n.label]), [["folder", "deep"], ["file", "first.dart"]]);
    const nested = explorer.scene(module.nodes[0].target, size);
    checkBounds(nested, size);
    assert.equal(nested.navigation.total, 30000);
    assert.ok(nested.navigation.pages > 1000 && nested.nodes.length <= 24);
    assert.ok(JSON.stringify(nested).length < 10000);
    assert.equal(nested.edges.length, 0);
    const results = explorer.search(".DART");
    assert.equal(results.total, 30001);
    assert.equal(results.files.length, 8);
    assert.equal(explorer.search(".dart", 8).files[0], "app/lib/deep/item_00008.dart");
    const file = "app/lib/deep/item_29999.dart";
    const match = explorer.search("DEEP\\ITEM_29999");
    assert.deepEqual(match, { total: 1, files: [file] });
    const scene = explorer.scene({}, size, file);
    checkBounds(scene, size);
    assert.equal(scene.navigation.at.page, scene.navigation.pages - 1);
    assert.equal(scene.nodes.at(-1).file, file);
    assert.equal(scene.navigation.reveal, scene.nodes.at(-1).id);
    const split = explorer.scene(scene.navigation.at, { width: 380, height: 480 }, undefined, scene.navigation.reveal);
    assert.equal(split.nodes.at(-1).file, file, "splitting the editor keeps the selected file on screen");
    assert.equal(split.navigation.at.page, split.navigation.pages - 1);
    assert.deepEqual(scene.navigation.trail.map(c => c.label), ["sample", "app/lib", "deep"]);
    assert.ok(explorer.activity(file).includes(module.nodes[0].id));
    assert.ok(explorer.activity(file).includes(scene.navigation.reveal));
    assert.deepEqual(explorer.scene(scene.navigation.trail[1].at, size), module);
    assert.deepEqual(explorer.scene({ module: "missing" }, size), start);
    assert.deepEqual(explorer.scene({ module: "app/lib", dir: "../outside" }, size), module);
});

test("snapshot comparisons keep removed children and live updates recover after a directory disappears", () => {
    const before = project({ "a/archive/gone.py": "a", "a/kept.py": "a", "b/never.py": "b" });
    const after = project({ "a/new.py": "a", "a/kept.py": "a", "b/never.py": "b" });
    const explorer = new MapExplorer(after, before);
    const level = explorer.scene({ module: "a" });
    assert.deepEqual(level.nodes.map(n => [n.label, n.status]),
        [["archive", "removed"], ["kept.py", "same"], ["new.py", "added"]]);
    const archive = level.nodes[0].target;
    const gone = explorer.scene(archive);
    assert.equal(gone.nodes[0].status, "removed");
    assert.deepEqual(explorer.filesIn("a", "a/archive"), ["a/archive/gone.py"]);
    assert.deepEqual(explorer.filesIn("a", "b"), []);
    const fresh = new MapExplorer(after);
    assert.deepEqual(fresh.scene(archive), fresh.scene({ module: "a" }));
    assert.equal(fresh.search("gone").total, 0);
});

test("legacy module labels never misplace files and identically named directories keep their path", () => {
    const old = project({ "east/api/src/lib/x.ts": "api/lib", "west/api/src/lib/x.ts": "api/lib" });
    delete old.modulePackages;
    const explorer = new MapExplorer(old);
    const level = explorer.scene({ module: "api/lib" });
    assert.deepEqual(level.nodes.map(n => n.label), ["east", "west"]);
    const matches = explorer.search("x.ts");
    for (const match of matches.files) {
        const deep = explorer.scene({}, undefined, match);
        assert.equal(deep.nodes[0].file, match);
        assert.equal(deep.navigation.trail.length, 6);
    }
});

test("resizing a diagram with long labels keeps every package reachable", () => {
    const files = {}, packages = {};
    for (const prefix of ["a", "b"]) {
        const name = prefix + "/long".repeat(12);
        files[name + "/a.ts"] = name;
        files[name + "/b.ts"] = name;
        packages[name] = prefix;
    }
    const size = { width: 360, height: 390 };
    const explorer = new MapExplorer(project(files, {}, packages));
    const overview = explorer.scene({}, size);
    for (const pkg of overview.nodes) {
        assert.equal(pkg.kind, "package");
        const branch = explorer.scene(pkg.target, size);
        assert.equal(branch.nodes[0].kind, "module");
        assert.equal(explorer.scene(branch.nodes[0].target, size).nodes.length, 2);
        checkBounds(branch, size);
    }
});
