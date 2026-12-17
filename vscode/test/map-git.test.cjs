const test = require("node:test");
const assert = require("node:assert/strict");
const { gitReport, readChanges, deletedSource } = require("../out/map-git");
const { MapExplorer } = require("../out/map-explorer");
const head = "b".repeat(40), parent = "c".repeat(40), second = "d".repeat(40);

function fixture({ branch = "release", tip = head, parents = [parent, second], prefix = "" } = {}) {
    const calls = [];
    async function run(root, ...args) {
        calls.push(args);
        switch (args[0]) {
            case "rev-parse": return args.includes("--show-prefix") ? prefix + "\n" :
                args.includes("--is-shallow-repository") ? "false" : "sha1";
            case "rev-list": return [tip, ...parents].join(" ");
            case "status": return ["# branch.oid " + tip, "# branch.head " + branch,
                "1 MM N... 1 1 1 a b " + prefix + "lib/x.py", "? " + prefix + "new file",
                "u UU N... 1 1 1 1 x y z " + prefix + "conflict file", ""].join("\0");
            case "diff": return (args.includes("--numstat") ?
                ["10\t4\tlib/x.py", "1\t2\t", "old/a", "lib/a", "-\t-\tasset", "0\t17\tlib/old", ""] :
                ["M", "lib/x.py", "R096", "old/a", "lib/a", "A", "asset", "D", "lib/old", ""]).join("\0");
            case "cat-file": return "base contents";
            default: throw Error("Unexpected Git command");
        }
    }
    return { run, calls };
}

test("working tree is compared once to HEAD, untracked, conflicts and binary files are excluded from totals", async () => {
    const mock = fixture({ prefix: "project/" });
    const data = await readChanges("one", "local", mock.run);
    assert.equal(data.branch, "release");
    assert.equal(data.changes.length, 6);
    assert.equal(data.changes[1].from, "old/a");
    assert.equal(data.changes[2].binary, true);
    assert.equal(data.changes[4].file, "new file");
    assert.equal(data.changes[5].file, "conflict file");
    const explorer = new MapExplorer({ modules: { lib: [] }, files: { "lib/x.py": "lib" }, modulePackages: { lib: "lib" },
        graphVersion: 1, dependencies: [], routes: [], tables: {}, clientCalls: [], pages: [], enums: {}, findings: [], relations: [] });
    const report = gitReport(data, "local", explorer, explorer.scene({}), 0);
    assert.match(report.summary, /\+11 −23 · 6 files · 1 binary/);
    assert.ok(report.totals.some(c => c.plus === 11 && c.minus === 23));
    assert.deepEqual(report.git, { branch: "release", commit: "bbbbbbbb", plus: 11, minus: 23, binaries: 1 });
    // Conflicts come first and new files last. Only counted lines appear on a row.
    assert.deepEqual(report.rows.map(r => [r.file, r.plus, r.minus, r.note]), [["conflict file", undefined, undefined, undefined],
        ["lib/x.py", 10, 4, undefined], ["lib/a", 1, 2, "From old/a"], ["asset", undefined, undefined, "Binary"],
        ["lib/old", 0, 17, undefined], ["new file", undefined, undefined, undefined]]);
    assert.deepEqual(report.rows.filter(r => r.offMap).map(r => r.file), ["conflict file", "lib/a", "asset", "new file"]);
    assert.equal(await deletedSource("one", data, "lib/old", mock.run), "base contents");
    assert.equal(mock.calls.at(-1)[2], head + ":project/lib/old");
    assert.equal(await deletedSource("one", data, "../fake", mock.run), undefined);
    for (const call of mock.calls.filter(args => args[0] === "diff")) {
        assert.ok(call.includes(head) && call.includes("--no-ext-diff") && call.includes("--no-textconv") && !call.includes("--cached"));
    }
});

test("staged only, first parent of a merge, detached, initial and unborn branches keep separate bases", async () => {
    const staged = fixture({ branch: "topic" });
    assert.equal((await readChanges("two", "staged", staged.run)).branch, "topic");
    assert.ok(staged.calls.filter(a => a[0] === "diff").every(a => a.includes("--cached")));
    const merge = fixture({ branch: "(detached)" });
    const result = await readChanges("one", "commit", merge.run);
    assert.equal(result.branch, "Detached bbbbbbbb");
    assert.equal(result.changes.length, 4);
    assert.equal(result.base, parent);
    assert.ok(merge.calls.filter(a => a[0] === "diff").every(a => a.includes(parent) && a.includes(head) && !a.includes(second)));
    const initial = await readChanges("one", "commit", fixture({ parents: [] }).run);
    const unborn = fixture({ tip: "(initial)" });
    assert.equal((await readChanges("two", "local", unborn.run)).base, initial.base);
    assert.equal((await readChanges("two", "commit", unborn.run)).changes.length, 0);
    await assert.rejects(readChanges("no git", "local", async () => { throw Error("not a repository"); }));
    assert.match(gitReport(undefined, "local", {}, { nodes: [] }, 0).summary, /unavailable/);
});

test("a component counts each kind of change once per file, also for files the snapshot lost", () => {
    const explorer = new MapExplorer({ graphVersion: 1, modules: { "api/app": [], web: [] }, modulePackages: { "api/app": "api", web: "web" },
        components: { api: { path: "api", kind: "backend", name: "api" }, web: { path: "web", kind: "frontend", name: "web" } },
        files: { "api/app/a.py": "api/app", "api/app/b.py": "api/app", "web/main.ts": "web" }, structureFiles: ["api/README.md"],
        dependencies: [], routes: [], tables: {}, clientCalls: [], pages: [], enums: {}, findings: [], relations: [] });
    const change = (file, kind) => ({ file, kind, plus: 1, minus: 0 });
    const data = { branch: "main", head, prefix: "", base: parent, changes: [change("api/app/a.py", "edited"), change("api/app/b.py", "renamed"),
        change("api/app/new.py", "untracked"), change("api/gone/old.py", "removed"), change("docs/x.md", "added")] };
    const marks = scene => {
        const report = gitReport(data, "local", explorer, scene, 0);
        return [new Map(report.marks.map(([id, op, more]) => [id, [op, ...more.parts.map(p => p.join(" "))]])), report.outside];
    };
    const [cards, outside] = marks(explorer.scene({}));
    assert.deepEqual(cards.get("pkg:api"), ["removed", "added 1", "edited 2", "removed 1"]);
    assert.equal(cards.has("pkg:web"), false);
    assert.equal(outside, 1);
    const [folders] = marks(explorer.tree.scene({ tree: "" }));
    assert.deepEqual(folders.get("dir:api"), ["removed", "added 1", "edited 2", "removed 1"]);
    assert.equal(folders.has("dir:web"), false);
});
