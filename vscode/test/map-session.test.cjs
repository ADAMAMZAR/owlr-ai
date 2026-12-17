const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");
const path = require("node:path");
const processes = require("node:child_process");
const { MapSession } = require("../out/map-session");

function setup(t, timeout = 1000) {
    const children = [];
    t.mock.method(processes, "spawn", (_exe, args) => {
        const child = Object.assign(new EventEmitter(), {
            args, stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
            kill() { this.killed = true; this.emit("close"); }
        });
        children.push(child);
        return child;
    });
    const root = path.resolve("sample");
    const session = new MapSession("owlr", root, "snapshot.tmp", timeout);
    t.after(() => session.dispose());
    return { session, children, root };
}

test("the session reuses its writer and sends only relative paths inside a JSON line", async t => {
    const { session, children, root } = setup(t);
    const first = session.snapshot();
    const [child] = children;
    assert.deepEqual(child.args, ["map", root, "--session", "--out", "snapshot.tmp"]);
    assert.equal(child.stdin.read().toString(), "null\n");
    child.stdout.write("scanned\n");
    assert.equal(await first, true);
    const changed = session.snapshot([path.join(root, "lib", "file.dart")]);
    assert.equal(child.stdin.read().toString(), '["lib/file.dart"]\n');
    assert.equal(children.length, 1);
    child.stdout.write("updated\n");
    assert.equal(await changed, true);
    session.dispose();
    assert.equal(child.killed, true);
    await assert.rejects(session.snapshot(), /disposed/);
});

test("an older CLI switches to one-shot scans for the lifetime of the folder", async t => {
    const { session, children } = setup(t);
    const pending = session.snapshot();
    children[0].stderr.write("Usage: owlr map [ROOT]\n");
    children[0].emit("close", 1);
    assert.equal(await pending, false);
    assert.equal(await session.snapshot(), false);
    assert.equal(children.length, 1);
});

test("timeouts and disposal release pending requests without a late result reaching another snapshot", async t => {
    const { session, children } = setup(t, 12);
    await assert.rejects(session.snapshot(), /timed out/);
    assert.equal(children[0].killed, true);
    const next = session.snapshot();
    children[0].stdout.write("updated\n");
    session.dispose();
    await assert.rejects(next, /disposed/);
    assert.equal(children[1].killed, true);
});
