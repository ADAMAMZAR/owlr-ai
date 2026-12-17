const { test } = require("node:test");
const assert = require("node:assert/strict");
const { StructureTracker, parseDiff } = require("../out/structure");

/** A runner whose snapshots are the current value of `state`, and manual timers. */
function setup() {
    const world = { state: "s0", snapshots: 0, diffs: [], batches: [] };
    const runner = {
        async snapshot(files) { world.snapshots++; world.batches.push(files); return world.state; },
        async diff(before, after) { world.diffs.push(before + ">" + after); return { summary: before + " to " + after, lines: ["+ table " + after] }; }
    };
    const pending = [];
    const timers = { set: callback => { pending.push(callback); return pending.length; }, clear: () => { pending.length = 0; } };
    const changes = [];
    const logs = [];
    const tracker = new StructureTracker(runner, (group, change) => changes.push([group, change]), m => logs.push(m), 2000, timers);
    return { world, tracker, pending, changes, logs };
}

test("automatic batches reuse known files, structural changes and manual refresh force discovery", async () => {
    const { world, tracker, pending } = setup();
    await tracker.start();
    tracker.changed("other.ts");
    assert.equal(pending.length, 0);
    tracker.edit("group", undefined, "a.ts");
    tracker.userSave("a.ts");
    pending.pop()();
    await tracker.start();
    assert.deepEqual(world.batches, [undefined, ["other.ts", "a.ts"]]);
    tracker.changed();
    tracker.userSave("b.ts");
    await tracker.flush(true);
    assert.equal(world.batches.at(-1), undefined);
    tracker.userSave("a.ts");
    await tracker.flush();
    assert.equal(world.batches.at(-1), undefined);
    tracker.dispose();
});

test("the panel shares the initial snapshot while startup is still running", async () => {
    const { world, tracker } = setup();
    assert.deepEqual(await Promise.all([tracker.start(), tracker.start()]), ["s0", "s0"]);
    assert.equal(world.snapshots, 1);
});

test("a group is compared from the snapshot before its first edit to the one after its last", async () => {
    const { world, tracker, pending, changes } = setup();
    await tracker.start();
    world.state = "s1"; // the hook fires after the write
    tracker.edit("g1");
    world.state = "s2";
    tracker.edit("g1");
    assert.equal(pending.length, 1, "edits re-arm a single quiet timer");
    await tracker.flush();
    assert.deepEqual(changes, [["g1", { before: "s0", after: "s2", summary: "s0 to s2", lines: ["+ table s2"], parallel: undefined }]]);
    assert.equal(world.snapshots, 2);

    // The same group continues later: it keeps its original baseline.
    world.state = "s3";
    tracker.edit("g1", "s0");
    await tracker.flush();
    assert.equal(changes[1][1].before, "s0");
    assert.equal(changes[1][1].after, "s3");
});

test("no structural change needs no diff, and parallel groups are flagged", async () => {
    const { world, tracker, changes } = setup();
    await tracker.start();
    tracker.edit("g1");
    await tracker.flush();
    assert.deepEqual(changes[0], ["g1", { before: "s0", after: "s0", summary: "no structural change", lines: [], parallel: undefined }]);
    assert.deepEqual(world.diffs, []);

    world.state = "s1";
    tracker.edit("a");
    tracker.edit("b");
    await tracker.flush();
    assert.deepEqual(changes.slice(1).map(([g, c]) => [g, c.before, c.after, c.parallel]), [["a", "s0", "s1", true], ["b", "s0", "s1", true]]);
});

test("a user save moves the baseline only while no group waits", async () => {
    const { world, tracker, pending, changes } = setup();
    await tracker.start();
    world.state = "user";
    tracker.userSave();
    assert.equal(pending.length, 1);
    await tracker.flush();
    assert.deepEqual(changes, []);
    world.state = "agent";
    tracker.edit("g");
    await tracker.flush();
    assert.equal(changes[0][1].before, "user", "the user's own change is not blamed on the agent");
});

test("a failing owlr disables snapshots instead of retrying", async () => {
    const { changes, logs, pending } = setup();
    const failing = new StructureTracker({ snapshot: async () => { throw new Error("unknown command map"); }, diff: async () => assert.fail() },
        (g, c) => changes.push([g, c]), m => logs.push(m), 2000, { set: cb => pending.push(cb), clear: () => { pending.length = 0; } });
    assert.equal(await failing.start(), undefined);
    failing.edit("g");
    assert.equal(pending.length, 0, "a disabled tracker arms nothing");
    assert.match(logs[0], /disabled.*unknown command map/);
});

test("transient failures affect one batch and a later save restores the baseline", async () => {
    const changes = [];
    let pass = 0;
    const tracker = new StructureTracker({
        async snapshot() {
            if (++pass === 2) throw Error("temporary read error");
            return "s" + pass;
        },
        async diff(before, after) { return { summary: before + ">" + after, lines: ["+ file"] }; }
    }, (_, change) => changes.push(change), () => {});
    await tracker.start();
    tracker.edit("first");
    await tracker.flush();
    assert.ok(changes[0].error);
    tracker.userSave();
    await tracker.flush();
    tracker.edit("next");
    await tracker.flush();
    assert.equal(changes[1].summary, "s3>s4");
    tracker.dispose();
});

test("diff text splits into change lines and a summary", () => {
    assert.deepEqual(parseDiff("+ page /x (a.tsx)\r\n~ column A.b → c (m.sql)\nSummary: +1 page, 1 column renamed\n"), {
        summary: "+1 page, 1 column renamed", lines: ["+ page /x (a.tsx)", "~ column A.b → c (m.sql)"]
    });
});
