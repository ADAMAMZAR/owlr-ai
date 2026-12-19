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

test("a session preview cannot displace the latest prompt, including in an older workspace", () => {
    const saved = [
        { root, id: "session:codex/thread", agent: "Codex", files: [{ file: "core/code.ts", op: "read", time: 5000 }] },
        { root, id: "thread/turn", agent: "Codex Desktop", files: [{ file: "core/code.ts", op: "edited", write: "edited", time: 1000 }] }
    ];
    const log = new ImpactLog(saved, [], {
        chat: (agent, session) => agent === "Codex" && session === "thread" ? "Shop" : undefined,
        prompt: id => id === "thread/turn" ? "Add inventory" : undefined
    });
    for (const selection of ["prompt:", "prompt:Codex", "thread/turn"]) {
        const report = log.report(root, selection, explorer, scene);
        assert.equal(report.selected, "thread/turn");
        assert.equal(report.chat, undefined);
        assert.deepEqual(report.rows.map(r => r.kind), ["edited", "potential"]);
        assert.equal(report.chats.length, 1);
        assert.match(report.chats[0].label, /Codex · Shop/);
        assert.equal(report.chats[0].name, "Shop");
        assert.equal(report.options.find(o => o.id === report.selected).title, "Add inventory");
        assert.doesNotMatch(JSON.stringify([log.snapshot(), log.chatSnapshot()]), /Shop|Add inventory/);
    }
    // By default the latest chat is shown whole, with the read made after the prompt's change.
    const chat = log.report(root, "", explorer, scene).chats[0].id;
    for (const selection of ["", "agent:Codex", chat]) {
        const report = log.report(root, selection, explorer, scene);
        assert.deepEqual([report.selected, report.chat], [undefined, chat]);
        assert.equal(report.rows[0].note, "Read again since");
    }
    // A genuinely different conversation with no edits still shows its own reads.
    add(log, root, "session:codex/other", "read", "client/guess.ts");
    assert.equal(log.report(root, "prompt:", explorer, scene).selected, "session:codex/other");
    assert.deepEqual(log.report(root, "", explorer, scene).rows.map(r => [r.file, r.kind]), [["client/guess.ts", "read"]]);
    assert.equal(log.report(root, chat, explorer, scene).rows[0].kind, "edited");
});

test("the latest chat keeps the reads of a prompt after the next prompt changes files", () => {
    const log = new ImpactLog();
    let time = 1000;
    const record = (id, file, op, contents = {}, agent = "Claude Code", session = "s1") =>
        log.record(root, id, agent, path.join(root, file), op, ++time, undefined, contents, session);
    // Claude Code reads with the Read tool, then answers the next prompt with edits.
    record("s1/p1", "client/app.ts", "read");
    record("s1/p1", "client/guess.ts", "read");
    for (const selection of ["", "agent:Claude Code", "prompt:", "prompt:Claude Code"]) {
        assert.deepEqual(log.report(root, selection, explorer, scene).rows.map(r => r.kind), ["read", "read"], selection);
    }
    record("s1/p2", "core/code.ts", "edited", { before: "a", after: "b" });
    // Older clients sent reads without a prompt: they stay in the chat too.
    record("session:claude-code/s1", "client/other.ts", "read");
    const chat = log.report(root, "", explorer, scene);
    assert.deepEqual(chat.rows.map(r => [r.file, r.kind]), [["core/code.ts", "edited"], ["client/other.ts", "read"],
        ["client/guess.ts", "read"], ["client/app.ts", "read"], ["client/app.ts", "potential"]]);
    assert.equal(chat.chat, "chat:Claude Code/s1");
    assert.deepEqual(log.report(root, "agent:Claude Code", explorer, scene).rows.length, 5);
    const prompt = log.report(root, "prompt:Claude Code", explorer, scene);
    assert.equal(prompt.selected, "s1/p2");
    assert.deepEqual(prompt.rows.map(r => [r.file, r.kind]), [["core/code.ts", "edited"], ["client/app.ts", "potential"]]);
    assert.deepEqual(log.report(root, "s1/p1", explorer, scene).rows.map(r => r.kind), ["read", "read"]);
});

test("each agent's chat says what it did to a file: one created it, another changed it", () => {
    const log = new ImpactLog();
    let time = 1000;
    const record = (id, agent, session, op, contents) =>
        log.record(root, id, agent, path.join(root, "core/code.ts"), op, ++time, undefined, contents, session);
    record("t/one", "Codex", "t", "added", { after: "a", lines: 3 });
    record("s/two", "Claude Code", "s", "edited", { before: "a", after: "b", lines: 4 });
    const all = log.report(root, "", explorer, scene);
    assert.deepEqual(all.rows.filter(r => r.kind !== "potential").map(r => [r.agents[0], r.kind]),
        [["Claude Code", "edited"], ["Codex", "added"]]);
    assert.deepEqual(log.report(root, "agent:Codex", explorer, scene).rows[0].lines, [3, 0]);
});

function history() {
    const { fingerprint } = require("../out/map-recorder");
    const { textLines, diffLines } = require("../out/patch");
    let log = new ImpactLog(), time = 0;
    const file = (name, folder) => path.join(folder, name);
    return {
        get log() { return log; },
        edit(name, before, after, id = "s/one", agent = "Gemini", folder = root) {
            const current = textLines(after);
            log.record(folder, id, agent, file(name, folder), before === undefined ? "added" : "edited", ++time,
                diffLines(textLines(before ?? ""), current),
                { before: before === undefined ? undefined : fingerprint(before), after: fingerprint(after), current, lines: current.length }, id.split("/")[0]);
        },
        see: (name, text, folder = root) => log.reconcile(folder, file(name, folder), text),
        report: (selection = "") => log.report(root, selection, explorer, scene),
        reopen() {
            const saved = JSON.stringify([log.snapshot(), log.chatSnapshot()]);
            log = new ImpactLog(...JSON.parse(saved));
            return saved;
        }
    };
}

test("full and partial external Undo recompute current writes and shared dependents, Redo is idempotent", () => {
    const h = history();
    const files = ["core/code.ts", "client/guess.ts", "b.ts", "c.ts", "d.ts"];
    const linked = new MapExplorer({ ...graph, dependencies: [...graph.dependencies,
        { from: "client/app.ts", to: files[1], kind: "import", sources: ["typescript"] }] });
    const report = () => h.log.report(root, "", linked, scene);
    for (const file of files) h.edit(file, "old", "new");
    assert.match(report().summary, /^5 changed · 1 potential/);
    h.see(files[0], "old");
    h.see(files[4], "old");
    assert.match(report().summary, /^3 changed · 1 potential/);
    assert.deepEqual(report().rows.filter(r => r.kind === "edited").map(r => r.file), files.slice(1, 4).reverse());
    h.see(files[1], "old");
    assert.match(report().summary, /^2 changed · 0 potential/);
    for (const file of files) h.see(file, "old");
    assert.deepEqual([report().rows, report().marks, report().counts], [[], [], []]);
    assert.equal(h.log.snapshot()[0].files.length, 5);
    h.reopen();
    assert.deepEqual(report().rows, []);
    assert.equal(h.see(files[0], "new\r\n"), true);
    assert.equal(h.see(files[0], "new"), false);
    assert.deepEqual(report().rows.map(r => [r.kind, r.lines]), [["edited", [1, 1]], ["potential", undefined]]);
    assert.equal(h.log.snapshot().length, 1);
});

test("partial reversal and manual lines keep only surviving agent counts and current API ranges", () => {
    const h = history(), file = "core/code.ts";
    const old = "untouched-source", ten = Array.from({ length: 10 }, (_, i) => "added-source-" + i);
    const text = n => [old, ...ten.slice(0, n)].join("\n");
    h.edit(file, old, text(10));
    const check = (plus, start) => {
        for (const scope of ["prompt:Gemini", "chat:Gemini/s"]) {
            const report = h.report(scope);
            assert.deepEqual(report.rows[0].lines, [plus, 0]);
            assert.deepEqual(report.latest.ranges, [[start, start + plus - 1]]);
            assert.deepEqual(report.marks.find(([id]) => id === "pkg:service")[2].lines, [plus, 0]);
        }
    };
    h.see(file, "user-source\n" + text(6));
    check(6, 2);
    h.see(file, text(6));
    check(6, 1);
    assert.doesNotMatch(h.reopen(), /untouched-source|added-source|user-source/);
    check(6, 1);
    h.see(file, text(10));
    check(10, 1);
    h.see(file, "user-source\n" + old);
    assert.deepEqual(h.report().rows, []);
    h.see(file, text(10));
    check(10, 1);
});

test("a partial Undo while closed needs verified boundaries before restoring line counts", () => {
    const file = "core/code.ts";
    for (const prefix of ["head", "unrelated"]) {
        const h = history();
        h.edit(file, "head\nend", "head\none\ntwo\nthree\nend");
        h.reopen();
        h.see(file, prefix + "\none\ntwo\nend");
        assert.deepEqual(h.report().rows[0].lines, prefix === "head" ? [2, 0] : undefined);
    }
});

test("the latest prompt stays selected when undone while the chat retains earlier work and reads", () => {
    const h = history(), file = "core/code.ts";
    h.edit(file, "original", "first");
    h.edit(file, "first", "first\nsecond", "s/two");
    h.log.record(root, "s/two", "Gemini", path.join(root, "read.ts"), "read", 3, undefined, {}, "s");
    h.see(file, "first");
    assert.equal(h.report("prompt:").selected, "s/two");
    assert.deepEqual(h.report("prompt:").rows.map(r => r.kind), ["read"]);
    assert.deepEqual(h.report("chat:Gemini/s").rows[0].lines, [1, 1]);
    h.reopen();
    assert.deepEqual(h.report("s/one").rows[0].lines, [1, 1]);
    assert.deepEqual(h.report().rows[0].lines, [1, 1]);
    h.see(file, "first\nsecond");
    assert.deepEqual(h.report("prompt:").rows[0].lines, [1, 0]);
    assert.deepEqual(h.report().rows[0].lines, [2, 1]);
    h.see(file, "original");
    assert.deepEqual(h.report("s/two").rows.map(r => r.kind), ["read"]);
    assert.deepEqual(h.report().rows.map(r => r.kind), ["read"]);
});

test("restoring a replaced or deleted first prompt recovers its chat counts, even with a cold cache", () => {
    for (const initial of ["original", undefined]) for (const operation of ["replace", "delete"]) {
        const h = history(), file = "core/code.ts";
        h.edit(file, initial, "first");
        if (operation === "replace") h.edit(file, "first", "replacement", "s/two");
        else h.log.record(root, "s/two", "Gemini", path.join(root, file), "removed", 2, undefined, {}, "s");
        h.reopen();
        h.see(file, "first");
        assert.deepEqual(h.report("prompt:").rows, []);
        const row = h.report().rows[0];
        assert.deepEqual([row.kind, row.lines], initial ? ["edited", [1, 1]] : ["added", [1, 0]]);
        h.see(file, operation === "replace" ? "replacement" : undefined);
        assert.deepEqual(h.report("prompt:").rows[0].kind, operation === "replace" ? "edited" : "removed");
        if (!initial && operation === "delete") assert.deepEqual(h.report().rows, []);
    }
});

test("a new manual replacement after Undo cannot revive the reverted agent", () => {
    const h = history(), file = "core/code.ts";
    h.edit(file, "before", "agent");
    h.see(file, "before");
    h.see(file, "manual");
    assert.deepEqual(h.report().rows, []);
    h.see(file, "agent");
    assert.deepEqual(h.report().rows[0].lines, [1, 1]);
});

test("Undo of a second agent affects only its file in its own root, even after reopening", () => {
    for (const second of ["Claude Code", "Codex Desktop"]) {
        const h = history(), file = "core/code.ts";
        h.edit(file, "start", "first");
        h.edit(file, "first", "second", "b/change", second);
        h.edit(file, "first", "second", "b/change", second, other);
        h.see(file, "first");
        h.reopen();
        const roots = [{ id: root, name: "One" }, { id: other, name: "Two" }];
        const workspace = () => h.log.report("owlr:workspace", "", undefined,
            { nodes: roots.map(r => ({ root: r.id, id: r.name })) }, 0, roots);
        assert.deepEqual(h.report().rows[0].agents, ["Gemini"]);
        assert.deepEqual(h.report("b/change").rows, []);
        assert.match(workspace().summary, /^2 changed/);
        assert.deepEqual(workspace().marks.map(m => m[0]).sort(), ["One", "Two"]);
        h.see(file, "first", other);
        assert.deepEqual(workspace().marks.map(m => m[0]), ["One"]);
        h.see(file, "start");
        assert.deepEqual(workspace().marks, []);
    }
});

test("line counts are net for the prompt and the chat, and reach the file's card", () => {
    const log = new ImpactLog();
    let time = 1000;
    const edit = (id, edits, before, after, lines, file = "core/code.ts") =>
        log.record(root, id, "Codex", path.join(root, file), "edited", ++time, edits, { before, after, lines }, "t");
    // Replace two lines with three, then rewrite one of the new lines and add one elsewhere.
    edit("t/one", [{ start: 4, removed: ["a", "b"], inserted: ["c", "d", "e"] }], "v0", "v1", 11);
    edit("t/two", [{ start: 5, removed: ["d"], inserted: ["D"] }, { start: 9, removed: [], inserted: ["f"] }], "v1", "v2", 12);
    const lines = id => log.report(root, id, explorer, scene).rows[0].lines;
    assert.deepEqual([lines("t/one"), lines("t/two")], [[3, 2], [2, 1]]);
    const chat = log.report(root, "chat:Codex/t", explorer, scene);
    assert.deepEqual(chat.rows[0].lines, [4, 2]);
    const file = new MapExplorer(graph).tree.scene({ tree: "core" });
    assert.deepEqual(new Map(log.report(root, "chat:Codex/t", explorer, file).marks.map(([id, , more]) => [id, more.lines]))
        .get("file:core/code.ts"), [4, 2]);
    // Removing its own new lines takes them back.
    edit("t/three", [{ start: 4, removed: ["c", "D", "e"], inserted: [] }], "v2", "v3", 9);
    assert.deepEqual(log.report(root, "chat:Codex/t", explorer, scene).rows[0].lines, [1, 2]);
    // Deleting the file removes every line it had before the chat.
    log.record(root, "t/four", "Codex", path.join(root, "core/code.ts"), "removed", ++time, undefined, {}, "t");
    assert.deepEqual(log.report(root, "chat:Codex/t", explorer, scene).rows[0].lines, [0, 10]);
    // An edit that could not be placed leaves the counts unknown.
    edit("t/five", undefined, "x", "y", 5, "client/app.ts");
    assert.equal(log.report(root, "t/five", explorer, scene).rows[0].lines, undefined);
});

test("restoring one original line reduces the net counts and ranges across prompts and reopening", () => {
    let log = new ImpactLog();
    const file = path.join(root, "core/code.ts");
    const edit = (id, time, edits) => log.record(root, "s/" + id, "Codex", file, "edited", time,
        edits, { before: "v" + (time - 1), after: "v" + time, lines: 4 }, "s");
    edit("one", 1, [{ start: 0, removed: ["original first"], inserted: ["changed first"] },
        { start: 3, removed: ["original last"], inserted: ["changed last"] }]);
    const saved = JSON.stringify([log.snapshot(), log.chatSnapshot()]);
    assert.doesNotMatch(saved, /original first|changed first|original last|changed last/);
    log = new ImpactLog(...JSON.parse(saved));
    edit("two", 2, [{ start: 0, removed: ["changed first"], inserted: ["original first"] }]);
    const counts = id => log.report(root, id, explorer, scene).rows[0].lines;
    assert.deepEqual(counts("s/one"), [2, 2]);
    assert.deepEqual(counts("s/two"), [1, 1]);
    assert.deepEqual(counts("chat:Codex/s"), [1, 1]);
    assert.deepEqual(log.chatSnapshot()[0].files[0].ranges, [[3, 3]]);
});

test("partial reversions inside a replacement survive inserts and deletes in the same prompt", () => {
    const log = new ImpactLog();
    let time = 0;
    const edit = (start, removed, inserted) => log.record(root, "s/p", "Claude Code", path.join(root, "core/code.ts"),
        "edited", ++time, [{ start, removed, inserted }], {}, "s");
    edit(2, ["a", "b"], ["A", "B"]);
    edit(0, [], ["header"]);
    edit(4, ["B"], ["b"]);
    for (const id of ["s/p", "chat:Claude Code/s"]) assert.deepEqual(log.report(root, id, explorer, scene).rows[0].lines, [2, 1]);
    edit(3, ["A"], []);
    edit(3, [], ["a"]);
    assert.deepEqual(log.report(root, "s/p", explorer, scene).rows[0].lines, [1, 0]);
    assert.deepEqual(log.snapshot()[0].files[0].ranges, [[0, 0]]);
});

test("large replacements count partial restorations only with a known baseline", () => {
    const { maxDiffRounds } = require("../out/patch");
    const restoreOne = size => {
        const log = new ImpactLog(), file = path.join(root, "core/code.ts");
        const initial = Array.from({ length: size }, (_, i) => "old " + i);
        const changed = initial.map(line => "new " + line);
        log.record(root, "s/a", "Codex", file, "edited", 1, [{ start: 0, removed: initial, inserted: changed }], { current: changed });
        const current = [initial[0], ...changed.slice(1)];
        log.record(root, "s/b", "Codex", file, "edited", 2, [{ start: 0, removed: [changed[0]], inserted: [initial[0]] }], { current });
        assert.deepEqual(log.report(root, "s/a", explorer, scene).rows[0].lines, [size, size]);
        assert.deepEqual(log.report(root, "s/b", explorer, scene).rows[0].lines, [1, 1]);
        return log.report(root, "chat:Codex/s", explorer, scene).rows[0].lines;
    };
    assert.deepEqual(restoreOne(600), [599, 599]);
    assert.equal(restoreOne(maxDiffRounds + 1), undefined);
});

test("a file that disappears is credited to the only session at work", () => {
    const log = new ImpactLog();
    const now = Date.now();
    log.record(root, "s/p1", "Claude Code", path.join(root, "core/code.ts"), "read", now - 1000, undefined, {}, "s");
    const worker = log.worker(root, now);
    assert.deepEqual([worker.id, worker.agent, worker.session, [...worker.known]], ["s/p1", "Claude Code", "s", ["core/code.ts"]]);
    assert.equal(log.worker(root, now + 6 * 60 * 1000), undefined);
    log.record(other, "t/q", "Codex", path.join(other, "x.ts"), "read", now, undefined, {}, "t");
    assert.equal(log.worker(root, now), undefined);
    log.rest("t");
    assert.equal(log.worker(root, now).session, "s");
    log.rest("s");
    assert.equal(log.worker(root, now), undefined);
});

test("deletions keep their original prompt while the watcher waits for the filesystem", async () => {
    const { Removals } = require("../out/map-removals");
    const log = new ImpactLog();
    const file = name => path.join(root, name);
    const work = (session, prompt, time) => log.record(root, session + "/" + prompt, "Codex", file("active.ts"), "read",
        time, undefined, {}, session);
    const removals = new Removals(log, async (_, paths) => paths,
        (folder, task, path, agent, session, time) => log.record(folder, task, agent, path, "removed", time, undefined, {}, session, true),
        async () => false);
    removals.deleted(root, file("before.ts"), 100);
    work("first", "a", 110);
    removals.deleted(root, file("one.ts"), 120);
    work("first", "b", 130);
    removals.deleted(root, file("two.ts"), 140);
    work("second", "c", 150);
    removals.deleted(root, file("ambiguous.ts"), 160);
    log.rest("first");
    removals.deleted(root, file("three.ts"), 170);
    work("second", "d", 180);
    await removals.flush();
    assert.deepEqual(log.snapshot().map(t => [t.id, t.files.filter(f => f.write).map(f => f.file)]), [
        ["second/d", []], ["second/c", ["three.ts"]], ["first/b", ["two.ts"]], ["first/a", ["one.ts"]]
    ]);
    assert.equal(log.worker(root, 190).id, "second/d");
    assert.equal(log.chatSnapshot()[0].id, "chat:Codex/second");
    assert.equal(log.chatSnapshot()[0].files[0].time, 180);
    log.rest("second");
    assert.equal(log.worker(root, 200), undefined);
    removals.dispose();
});

test("an entire chat keeps net changes across prompts, agents, workspace folders and reopening", () => {
    const log = new ImpactLog();
    let time = 0;
    const record = (id, file, op, before, after, folder = root, agent = "Codex", session = "main") =>
        log.record(folder, id, agent, path.join(folder, file), op, ++time, undefined, { before, after }, session);
    record("main/one", "core/code.ts", "added", undefined, "a");
    record("main/one", "temp.ts", "added", undefined, "new");
    record("main/one", "back.ts", "edited", "x", "y");
    record("main/one", "replace.ts", "removed");
    record("main/two", "core/code.ts", "edited", "a", "b", root, "Codex Desktop");
    record("main/two", "temp.ts", "removed");
    record("main/two", "back.ts", "edited", "y", "x");
    record("main/two", "replace.ts", "added", undefined, "new");
    record("child/three", "core/code.ts", "edited", "a", "b", other);
    record("session:codex/main", "client/guess.ts", "read");
    record("main/unrelated", "unrelated.ts", "added", undefined, "x", root, "Claude Code");
    record("else/other", "extra.ts", "added", undefined, "x", root, "Codex", "else");
    const roots = [{ id: other, name: "Other" }];
    const report = id => log.report(root, id, explorer, scene, 0, roots);
    const chat = report("main/one").options.find(o => o.id === "main/one").chat;
    assert.equal(report("").chats.length, 3);
    assert.equal(report("main/two").rows.find(r => r.file === "core/code.ts").kind, "edited");
    const all = report(chat);
    assert.equal(all.selected, undefined);
    assert.deepEqual(all.rows.map(r => [r.file, r.kind, r.rootName]), [
        ["core/code.ts", "edited", "Other"], ["replace.ts", "edited", undefined], ["core/code.ts", "added", undefined],
        ["client/guess.ts", "read", undefined], ["client/app.ts", "potential", undefined]
    ]);
    assert.match(all.summary, /^3 changed · 1 potential/);
    for (let i = 0; i < 40; i++) record("main/p" + i, "read.ts", "read");
    assert.ok(!report("").options.some(o => o.id === "main/one"));
    const restored = new ImpactLog(...JSON.parse(JSON.stringify([log.snapshot(), log.chatSnapshot()])));
    assert.match(restored.report(root, chat, explorer, scene, 0, roots).summary, /^3 changed · 1 potential/);
    assert.equal(restored.report(root, chat, explorer, scene).rows.find(r => r.file === "core/code.ts").kind, "added");
});

test("a broad read does not evict a change from the prompt or chat", () => {
    const log = new ImpactLog();
    add(log, root, "thread/turn", "edited");
    for (let i = 0; i < 1001; i++) add(log, root, "thread/turn", "read", "check" + i + ".ts");
    for (const history of [log.snapshot(), log.chatSnapshot()]) {
        assert.equal(history[0].files.length, 1000);
        const report = log.report(root, history[0].id, explorer, scene);
        assert.match(report.summary, /File history limited · 1 changed/);
        assert.equal(report.rows[0].file, "core/code.ts");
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

test("deleted files and folders are credited when the session knew them or Git tracks them", async () => {
    const { Removals } = require("../out/map-removals");
    const log = new ImpactLog();
    const now = Date.now();
    log.record(root, "s/p1", "Claude Code", path.join(root, "core/code.ts"), "read", now, undefined, {}, "s");
    const removed = [], asked = [];
    const gone = new Set(["core/code.ts", "old/a.ts", "old/b.ts", "build/out.js"].map(f => path.join(root, f)));
    const removals = new Removals(log, async (folder, paths) => { asked.push(paths); return ["old/a.ts", "old/b.ts", "kept.ts"]; },
        (folder, task, file, agent, session) => removed.push([path.relative(folder, file).split(path.sep).join("/"), task, agent, session]),
        async file => !gone.has(file));
    for (const file of ["core/code.ts", "old", "build/out.js", "kept.ts"]) removals.deleted(root, path.join(root, file), now);
    removals.deleted(root, path.join(other, "x.ts"), now);
    removals.deleted(root, path.join(root, ".git", "index.lock"), now);
    await removals.flush();
    assert.deepEqual(asked, [["core/code.ts", "old", "build/out.js", "kept.ts"]]);
    // An untracked build output nobody read is not credited. A file still on disk was only replaced.
    assert.deepEqual(removed.sort(), [["core/code.ts", "s/p1", "Claude Code", "s"], ["old/a.ts", "s/p1", "Claude Code", "s"],
        ["old/b.ts", "s/p1", "Claude Code", "s"]]);
    // With two sessions at work, or none, nobody is credited.
    log.record(root, "t/q", "Codex", path.join(root, "client/app.ts"), "read", now, undefined, {}, "t");
    removals.deleted(root, path.join(root, "core/code.ts"), now);
    await removals.flush();
    assert.equal(removed.length, 3);
    removals.dispose();
});
