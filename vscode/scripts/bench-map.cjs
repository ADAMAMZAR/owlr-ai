// From vscode/: npm run build, then node scripts/bench-map.cjs.
// Pass the path to a built owlr binary to also measure a synthetic on-disk project.
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { performance } = require("node:perf_hooks");
const { layout } = require("../out/map-layout");
const { MapExplorer } = require("../out/map-explorer");
const { apiMap } = require("../out/map-api");

function project(modules, files) {
    const model = { modules: {}, files: {}, findings: [] };
    const name = i => "app/m" + String(i).padStart(4, "0");
    for (let i = 0; i < modules; i++) {
        model.modules[name(i)] = [i + 1, i + 5].filter(n => n < modules).map(name);
    }
    for (let i = 0; i < files; i++) {
        const owner = name(i % modules);
        model.files[owner + "/f" + i + ".ts"] = owner;
    }
    return model;
}

function median(run) {
    const times = Array.from({ length: 5 }, () => {
        const start = performance.now();
        run();
        return performance.now() - start;
    }).sort((a, b) => a - b);
    return +times[2].toFixed(3);
}

// Measure an API board and a zoom request separately from rendering.
for (const count of [1000, 10000]) {
    const routes = Array.from({ length: count }, (_, i) => ({
        file: "app/api.py", handler: "read_" + i, method: "GET", path: "/v1/items/" + i, source: "fastapi", line: i * 5 + 1
    }));
    const api = apiMap(new MapExplorer({ modules: { app: [] }, files: { "app/api.py": "app" }, routes, findings: [], pages: [] }));
    const build = () => api.scene({}, { width: 1200, height: 700 });
    const scene = build(), visible = scene.nodes.slice(0, 12);
    assert.equal(scene.api.total, count);
    assert.ok(scene.nodes.every(n => !n.api.rows));
    console.log(JSON.stringify({ stage: "api", count, blocks: scene.nodes.length, bytes: Buffer.byteLength(JSON.stringify(scene)),
        medianMs: median(build), detailMs: median(() => visible.map(n => api.rows(n.id))) }));
}

// Exercise the related-router layout and its bounded large-board fallback.
for (const areas of [24, 120]) {
    const files = {}, routes = [], dependencies = [];
    for (let i = 0; i < areas; i++) {
        const file = "src/api/routes/domain" + i + ".py";
        files[file] = "app";
        dependencies.push({ from: file, to: "src/group" + Math.floor(i / 3) + ".py", kind: "import", sources: ["python"] });
        for (let j = 0; j < 80; j++) routes.push({
            file, method: "GET", path: "/action" + (j % 8) + "/" + j, handler: "read_" + j, source: "fastapi", line: j * 4 + 1
        });
    }
    const board = apiMap(new MapExplorer({ modules: { app: [] }, files, routes, dependencies, findings: [], pages: [] }));
    const build = () => board.scene({}, { width: 1200, height: 700 });
    const scene = build();
    assert.equal(scene.api.areas.length, areas);
    assert.equal(scene.api.areas.reduce((n, a) => n + a.total, 0), routes.length);
    assert.ok(scene.nodes.every(n => !n.api.rows));
    console.log(JSON.stringify({ stage: "api-areas", areas, count: routes.length, blocks: scene.nodes.length,
        bytes: Buffer.byteLength(JSON.stringify(scene)), medianMs: median(build) }));
}

// Layout only, without I/O or a webview.
for (let i = 0; i < 4; i++) layout("architecture", project(30, 300));
for (const [modules, files] of [[100, 1000], [100, 10000], [500, 10000]]) {
    const model = project(modules, files);
    const scene = layout("architecture", model);
    assert.equal(scene.nodes.length, modules);
    assert.equal(scene.edges.length, 2 * modules - 6);
    const medianMs = median(() => layout("architecture", model));
    console.log(JSON.stringify({ stage: "layout", files, nodes: scene.nodes.length, edges: scene.edges.length, medianMs }));
}

// One large directory, including non-visible files. Measure the host-side
// work separately from SVG rendering and the cost of the CLI.
{
    const model = project(1, 30000);
    const indexMs = median(() => new MapExplorer(model));
    const explorer = new MapExplorer(model);
    const directory = { module: "app/m0000" };
    const first = performance.now();
    const scene = explorer.scene(directory);
    const firstPageMs = +(performance.now() - first).toFixed(3);
    const nextPageMs = median(() => explorer.scene({ ...directory, page: 1 }));
    const searchMs = median(() => explorer.search(".ts"));
    const revealMs = median(() => explorer.scene({}, undefined, "app/m0000/f9999.ts"));
    assert.ok(scene.nodes.length <= 48);
    assert.equal(scene.navigation.total, 30000);
    console.log(JSON.stringify({ stage: "navigation", files: 30000, visible: scene.nodes.length,
        bytes: Buffer.byteLength(JSON.stringify(scene)), indexMs, firstPageMs, nextPageMs, searchMs, revealMs }));
}

// Include real reference indexing. No edge or file list crosses the webview
// boundary unless its endpoints or the selected evidence are being displayed.
{
    const model = project(100, 30000);
    model.graphVersion = 1;
    const files = Object.keys(model.files);
    model.dependencies = files.flatMap((from, i) => [1, 5].filter(n => i % 100 + n < 100)
        .map(n => ({ from, to: files[i + n], kind: "import", sources: ["js-ts"] })));
    const start = performance.now();
    const explorer = new MapExplorer(model);
    const indexMs = +(performance.now() - start).toFixed(3);
    const first = explorer.scene({});
    const at = first.nodes[0].target;
    const scene = explorer.scene(at);
    const drawMs = median(() => explorer.scene(at));
    const inspect = () => explorer.relations.inspect(scene.nodes[0]);
    const inspectMs = median(inspect);
    assert.ok(scene.nodes.length <= 48 && inspect().references.length === 10);
    console.log(JSON.stringify({ stage: "evidence", files: files.length, dependencies: model.dependencies.length,
        visible: scene.nodes.length, bytes: Buffer.byteLength(JSON.stringify(scene)), indexMs, drawMs, inspectMs }));
    const kinds = ["entry", "pages", "state", "client", "ui", "models", "tests", "other"];
    model.responsibilities = Object.fromEntries(files.map((file, i) =>
        [file, { kind: kinds[i % kinds.length], source: "convention" }]));
    const begin = performance.now();
    const grouped = new MapExplorer(model);
    const groupIndexMs = +(performance.now() - begin).toFixed(3);
    const firstArea = performance.now();
    const arch = grouped.scene({});
    const firstAreaMs = +(performance.now() - firstArea).toFixed(3);
    const tree = grouped.tree.scene({ tree: "app" });
    assert.ok(arch.navigation.areas && arch.nodes.length === kinds.length);
    assert.ok(tree.nodes.length <= 48 && tree.navigation.total === 100);
    console.log(JSON.stringify({ stage: "areas", files: files.length, dependencies: model.dependencies.length,
        visible: arch.nodes.length, bytes: Buffer.byteLength(JSON.stringify(arch)), groupIndexMs,
        firstAreaMs, resizeMs: median(() => grouped.scene({}, { width: 820, height: 600 })),
        treePageMs: median(() => grouped.tree.scene({ tree: "app", page: 1 })) }));
}

// Include process startup, scanning, serialization and stdout. Exclude fixture
// creation, JSON decoding, and verification from the timed section.
async function benchmarkCli(exe) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "owlr-map-"));
    fs.mkdirSync(path.join(root, ".owlr"));
    fs.writeFileSync(path.join(root, ".owlr/project.json"),
        JSON.stringify({ version: 1, assisted: { version: 1, components: [], httpClients: [] } }));
    const output = path.join(root, ".benchmark.tmp");
    const { MapSession } = require("../out/map-session");
    const session = new MapSession(exe, root, output, 60000);
    try {
        const extensions = ["dart", "py", "rs", "bpmn", "ts"];
        for (let i = 0; i < 500; i++) {
            const dir = path.join(root, "m" + i);
            fs.mkdirSync(dir);
            for (let j = 0; j < 20; j++) {
                const ext = extensions[j % extensions.length];
                fs.writeFileSync(path.join(dir, "f" + j + "." + ext), ext === "ts" ? "export const n = 1;" : "");
            }
        }
        const run = () => execFileSync(exe, ["map", root], { windowsHide: true, maxBuffer: 64 << 20 });
        const snapshot = run();
        const model = JSON.parse(snapshot.toString());
        assert.equal(Object.keys(model.files).length, 10000);
        assert.equal(Object.keys(model.modules).length, 500);
        assert.ok(Object.values(model.modules).every(deps => deps.length === 0));
        const medianMs = median(run);
        assert.ok(snapshot.equals(run()), "unchanged inputs must produce identical snapshots");
        console.log(JSON.stringify({ stage: "CLI", files: 10000, modules: 500, bytes: snapshot.length, medianMs }));
        assert.ok(await session.snapshot());
        assert.ok(snapshot.equals(fs.readFileSync(output)));
        const file = path.join(root, "m0", "f0.dart");
        const elapsed = [];
        for (let i = 0; i < 5; i++) {
            fs.writeFileSync(file, "class Example" + i + " {}");
            const start = performance.now();
            assert.ok(await session.snapshot([file]));
            elapsed.push(performance.now() - start);
            assert.equal(JSON.parse(fs.readFileSync(output))?.symbols["m0/f0.dart"][0].name, "Example" + i);
        }
        assert.ok(run().equals(fs.readFileSync(output)), "a warm snapshot must equal a fresh scan");
        console.log(JSON.stringify({ stage: "CLI session", files: 10000, changed: 1,
            medianMs: +elapsed.sort((a, b) => a - b)[2].toFixed(3) }));
    } finally {
        session.dispose();
        fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    }
}

if (process.argv[2]) benchmarkCli(path.resolve(process.argv[2])).catch(e => {
    console.error(e);
    process.exitCode = 1;
});
