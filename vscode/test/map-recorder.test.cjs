const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { ImpactLog } = require("../out/map-impact");
const { ImpactRecorder } = require("../out/map-recorder");

function setup(t) {
    const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "owlr-impact-")));
    t.after(() => fs.rmSync(base, { recursive: true, force: true }));
    const roots = ["app", "other"].map(name => path.join(base, name));
    roots.forEach(root => fs.mkdirSync(root));
    const [root, other] = roots, log = new ImpactLog();
    const recorder = new ImpactRecorder(() => roots, log, (folder, task, file, agent, op, edits, contents, session) =>
        log.record(folder, task, agent, file, op, Date.now(), edits, contents, session));
    const write = (name, text, folder = root) => {
        fs.writeFileSync(path.join(folder, name), text);
        return path.join(folder, name);
    };
    const tasks = () => Object.fromEntries(log.snapshot().map(task => [path.basename(task.root) + ":" + task.id,
        task.files.map(f => [f.file, f.write ?? f.op])]));
    return { root, other, log, recorder, write, tasks };
}
const codex = { agent: "codex", session: "thread" }, claude = { agent: "claude-code", session: "session" };
const patch = (cwd, body, call = "call") => ({ version: 1, phase: "finished", tool: "apply_patch", tool_use_id: call, cwd,
    session_id: "thread", turn_id: "turn", input: { command: "*** Begin Patch\n" + body + "\n*** End Patch" } });

test("agents that work at the same time are all recorded, each in its own root", async t => {
    const { root, other, recorder, write, tasks } = setup(t);
    const file = write("one.ts", "new\n"), outside = write("two.ts", "new\n", other);
    const event = patch(root, "*** Update File: one.ts\n@@\n-old\n+new\n*** Delete File: gone.ts\n*** Update File: " + outside + "\n@@\n-old\n+new");
    // One listener receives the call. The edit in the other folder is recorded there.
    await recorder.event(root, event, codex);
    await recorder.event(other, event, codex);
    await recorder.event(root, { version: 1, kind: "preview", reason: "read", path: file }, claude);
    await recorder.event(root, { version: 1, kind: "preview", reason: "read", path: outside }, claude);
    await recorder.event(root, { ...patch(root, "*** Update File: one.ts\n@@\n-old\n+new", "failed"), turn_id: "later", output: { success: false } }, codex);
    assert.deepEqual(tasks(), {
        "other:session:claude-code/session": [["two.ts", "read"]],
        "app:session:claude-code/session": [["one.ts", "read"]],
        "other:thread/turn": [["two.ts", "edited"]],
        "app:thread/turn": [["one.ts", "edited"], ["gone.ts", "removed"]]
    });
    // A Desktop reader keeps to the files of its own folder.
    await recorder.change(root, root, { path: outside, added: false, hunks: [] }, "Codex Desktop", codex, "thread/desktop");
    assert.equal(tasks()["other:thread/desktop"], undefined);
});

test("Gemini distinguishes an empty preimage from a creation and groups snapshots up to Stop", async t => {
    const { root, log, recorder, write } = setup(t);
    const gemini = { agent: "gemini", session: "conversation" };
    const report = selection => log.report(root, selection, undefined, { nodes: [] });
    const edit = async (name, before, text, added) => {
        const event = { version: 1, kind: "snapshotEdit", path: write(name, text), before, text, added };
        recorder.identify(event, gemini);
        await recorder.event(root, event, gemini);
        return event.path;
    };
    const empty = await edit("empty.ts", "", "first", false);
    const created = await edit("created.ts", "", "", true);
    assert.deepEqual(report("prompt:").rows.map(r => r.kind), ["added", "edited"]);
    assert.equal(log.snapshot().length, 1);
    recorder.identify({ kind: "lifecycle", phase: "turnEnd" }, gemini);
    await edit("empty.ts", "first", "first\nsecond", false);
    assert.equal(log.snapshot().length, 2);
    assert.equal(report("prompt:").rows.length, 1);
    log.reconcile(root, empty, "first");
    assert.equal(report("prompt:").rows.length, 0);
    assert.deepEqual(report("").rows.map(r => r.kind), ["edited", "added"]);
    log.reconcile(root, empty, "");
    log.reconcile(root, created, undefined);
    assert.deepEqual(report("").rows, []);
    log.reconcile(root, created, "");
    assert.deepEqual(report("").rows.map(r => r.kind), ["added"]);
});

test("deletion and creation can be reversed repeatedly without crediting a busy agent or a duplicate watcher", async t => {
    const { root, log, recorder, write } = setup(t);
    const { Removals } = require("../out/map-removals");
    const created = write("created.ts", "created\n");
    const gone = path.join(root, "gone.ts");
    await recorder.event(root, patch(root, "*** Add File: created.ts\n+created\n*** Delete File: gone.ts"), codex);
    const report = () => log.report(root, "thread/turn", undefined, { nodes: [] });
    const removals = new Removals(log, async () => [], () => assert.fail("duplicate removal"));
    t.after(() => removals.dispose());
    for (let i = 0; i < 2; i++) {
        fs.unlinkSync(created);
        removals.deleted(root, created);
        log.reconcile(root, created, undefined);
        write("gone.ts", "original\n");
        log.reconcile(root, gone, "original\n");
        await removals.flush();
        assert.deepEqual(report().rows, []);
        write("created.ts", "created\n");
        log.reconcile(root, created, "created\n");
        fs.unlinkSync(gone);
        removals.deleted(root, gone);
        log.reconcile(root, gone, undefined);
        await removals.flush();
        assert.deepEqual(report().rows.map(r => r.kind), ["added", "removed"]);
        assert.equal(log.snapshot()[0].files.length, 2);
    }
});

test("a partial restoration across a repeated line uses the full span without saving its text", async t => {
    const { root, log, recorder, write } = setup(t);
    const edit = (before, after) => recorder.change(root, root,
        { path: write("demo.ts", after), added: false, hunks: [], before }, "Codex", codex, "thread/turn");
    await edit("original\nshared\nold\n", "shared\nold\n");
    await edit("shared\nold\n", "shared\noriginal\nshared\nnew\n");
    for (const history of [log.snapshot(), log.chatSnapshot()]) {
        const [file] = history[0].files;
        assert.deepEqual([file.plus, file.minus], [2, 1]);
        assert.doesNotMatch(JSON.stringify(history), /original|shared/);
        for (const h of file.digests) for (const hash of [...h.inserted, ...h.removed]) assert.match(hash, /^[\w-]{16}$/);
    }
});

test("Live Impact keeps API line ranges for verified file creations and hides stale ones", async t => {
    const { root, log, recorder, write } = setup(t);
    write("route.ts", "handler\r\nbody\r\n");
    write("stale.ts", "handler\nmanual\n");
    await recorder.event(root, patch(root, "*** Add File: route.ts\n+handler\n+body\n*** Add File: stale.ts\n+handler"), codex);
    for (const history of [log.snapshot(), log.chatSnapshot()]) {
        const files = new Map(history[0].files.map(file => [file.file, file]));
        assert.deepEqual(files.get("route.ts").ranges, [[0, 1]]);
        assert.equal(files.get("route.ts").plus, 2);
        assert.equal(files.get("stale.ts").write, "added");
        assert.equal(files.get("stale.ts").ranges, undefined);
        assert.equal(files.get("stale.ts").plus, undefined);
        assert.doesNotMatch(JSON.stringify(history), /handler|manual/);
    }
});

test("one edit reported twice counts once and keeps its lines", async t => {
    const { root, log, recorder, write } = setup(t);
    const file = write("one.ts", "a\nb\nnew\n");
    const event = patch(root, "*** Update File: one.ts\n@@\n+a\n+b\n new");
    await recorder.event(root, event, codex);
    await recorder.event(root, event, codex);
    const desktop = { path: file, added: false, hunks: [{ start: 0, anchor: "", eof: false, lines: ["+a", "+b", " new"] }] };
    await recorder.change(root, root, desktop, "Codex Desktop", codex, "thread/turn");
    assert.deepEqual(log.snapshot()[0].files.map(f => f.ranges), [[[0, 1]]]);
    // Without the hook, Codex Desktop is the only source.
    await recorder.change(root, root, desktop, "Codex Desktop", codex, "thread/next");
    assert.deepEqual([log.snapshot()[0].id, log.snapshot()[0].agent], ["thread/next", "Codex Desktop"]);
    // Something else changed those lines before the event arrived.
    write("one.ts", "different\n");
    await recorder.event(root, patch(root, "*** Update File: one.ts\n@@\n-x\n+y", "late"), codex);
    assert.deepEqual(log.snapshot()[0].files.map(f => [f.file, f.write, f.ranges]), [["one.ts", "edited", undefined]]);
});

test("a task shows the net result: a file created and deleted, or edited back, has no change", async t => {
    const { MapExplorer } = require("../out/map-explorer");
    const { root, other, log, recorder, write } = setup(t);
    const explorer = new MapExplorer({ graphVersion: 1, modules: { "": [] }, files: { "keep.ts": "", "back.ts": "" }, modulePackages: {}, components: {},
        dependencies: [], tables: {}, pages: [], enums: {}, findings: [], relations: [], routes: [], clientCalls: [] });
    const step = async (call, body) => recorder.event(root, patch(root, body, call), codex);
    write("page.ts", "x\n");
    await step("1", "*** Add File: page.ts\n+x");
    fs.rmSync(path.join(root, "page.ts"));
    await step("2", "*** Delete File: page.ts");
    write("back.ts", "a\r\nB\r\n");
    await step("3", "*** Update File: back.ts\n@@\n a\n-b\n+B");
    write("keep.ts", "one\nTWO\n");
    await step("4", "*** Update File: keep.ts\n@@\n one\n-two\n+TWO");
    write("back.ts", "a\nb");
    await step("5", "*** Update File: back.ts\n@@\n a\n-B\n+b");
    const report = log.report(root, "", explorer, explorer.scene({}));
    // Created and deleted, or edited back: neither is listed.
    assert.deepEqual(report.rows.map(r => [r.file, r.kind]), [["keep.ts", "edited"]]);
    assert.match(report.summary, /^1 changed/);
    // Only the file that stays changed counts, here without a card of its own.
    assert.deepEqual([report.marks, report.outside], [[], 1]);
    // Nothing in the history keeps the text itself.
    assert.ok(!JSON.stringify(log.snapshot()).includes("TWO"));
    // A change that stays after another edit stays a change.
    write("back.ts", "a\nc\n");
    await step("6", "*** Update File: back.ts\n@@\n a\n-b\n+c");
    assert.equal(log.report(root, "", explorer, explorer.scene({})).rows.find(r => r.file === "back.ts").kind, "edited");
    // Work in another folder of the workspace is listed and marks that folder's card.
    write("api.ts", "new\n", other);
    await recorder.event(other, patch(other, "*** Update File: api.ts\n@@\n-old\n+new", "7"), codex);
    const roots = [{ id: root, name: "app" }, { id: other, name: "api" }];
    const peer = { id: "root:1", root: other, kind: "package", label: "api", status: "same", x: 0, y: 0, w: 240, h: 66 };
    const scene = explorer.scene({});
    const wide = log.report(root, "", explorer, { ...scene, nodes: [...scene.nodes, peer] }, 0, roots);
    assert.deepEqual(wide.rows.filter(r => r.root).map(r => [r.file, r.root, r.rootName]), [["api.ts", other, "api"]]);
    assert.equal(new Map(wide.marks).get("root:1"), "edited");
    assert.equal(log.report(root, "", explorer, scene).rows.some(r => r.root), false);
    const workspace = log.report("owlr:workspace", "", undefined,
        { nodes: [{ ...peer, id: "root:0", root }, peer], edges: [], groups: [], width: 600, height: 100 }, 0, roots);
    assert.deepEqual(workspace.marks.map(m => m.slice(0, 2)), [["root:1", "edited"], ["root:0", "edited"]]);
    assert.deepEqual([workspace.rows.length, workspace.rows.every(r => r.rootName), workspace.summary], [3, true, "3 changed · 0 potential dependents"]);
});

test("previews use the active Codex turn when known, otherwise stay in their chat", async t => {
    const { root, log, recorder, write } = setup(t);
    const file = write("one.ts", "new\n");
    const preview = { kind: "preview", reason: "read", path: file, thread_id: "thread" };
    const active = async thread => { assert.equal(thread, "thread"); return "turn"; };
    await recorder.event(root, patch(root, "*** Update File: one.ts\n@@\n-old\n+new"), codex);
    await recorder.event(root, preview, codex, { active });
    assert.equal(log.snapshot().length, 1);
    assert.equal(log.snapshot()[0].files[0].write, "edited");
    await recorder.event(root, preview, codex, { active: async () => undefined });
    await recorder.event(root, { ...preview, thread_id: "child", turn_id: "other", agent_id: "child" },
        { ...codex, subagent: "child" }, { active });
    assert.deepEqual(log.snapshot().map(t => t.id), ["child/other", "session:codex/thread", "thread/turn"]);
    assert.equal(log.chatSnapshot().length, 1);
    assert.equal(log.chatSnapshot()[0].files[0].write, "edited");
});

test("the pieces of an edit being written are one preparation", t => {
    const { root, log, recorder } = setup(t);
    const file = path.join(root, "new.ts"), now = Date.now();
    for (const ms of [0, 100, 29_000]) recorder.intent(root, codex, "thread/call", "thread/turn", file, "Codex", now + ms);
    const [task] = log.snapshot();
    assert.deepEqual(task.files.map(f => [f.file, f.op, f.write]), [["new.ts", "intent", undefined]]);
    task.files[0].op = "marker";
    recorder.intent(root, codex, "thread/call", "thread/turn", file, "Codex", now + 29_500);
    assert.equal(task.files[0].op, "marker");
    recorder.intent(root, codex, "thread/second", "thread/turn", file, "Codex", now + 29_500);
    assert.equal(log.snapshot()[0].files[0].op, "intent");
});

test("an open session is listed until it touches a file or ends", async t => {
    const { MapExplorer } = require("../out/map-explorer");
    const { root, other, log, recorder, write } = setup(t);
    const explorer = new MapExplorer({ graphVersion: 1, modules: { "": [] }, files: { "one.ts": "" }, modulePackages: {}, components: {},
        dependencies: [], tables: {}, pages: [], enums: {}, findings: [], relations: [], routes: [], clientCalls: [] });
    const report = (selection = "", folder = root) => log.report(folder, selection, explorer, explorer.scene({}));
    log.open(root, "Codex", "thread");
    assert.deepEqual([report().agents, report().waiting.map(w => w.agent), report().summary], [["Codex"], ["Codex"], "No files touched yet"]);
    assert.match(report().waiting[0].note, /^Codex · Session open, no files touched since /);
    assert.equal(report("", other).waiting.length, 0);
    const file = write("one.ts", "new\n");
    await recorder.event(root, { version: 1, kind: "preview", reason: "read", path: file }, claude);
    // The other agent's work must not stand in for the one selected.
    assert.deepEqual([report("agent:Codex").rows, report("agent:Codex").shown], [[], []]);
    assert.deepEqual(report("agent:Claude Code").waiting, []);
    await recorder.event(root, patch(root, "*** Update File: one.ts\n@@\n-old\n+new"), codex);
    assert.deepEqual([report().waiting, report("agent:Codex").rows.length], [[], 1]);
    log.open(root, "Codex", "second");
    assert.deepEqual([log.close(root, "second"), log.close(root, "second"), report().waiting], [true, false, []]);
    log.open(root, "Codex", "stale", Date.now() - 2 * 3600_000);
    assert.deepEqual(report().waiting, []);
});
