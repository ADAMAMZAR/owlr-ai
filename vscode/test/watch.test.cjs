const test = require("node:test");
const assert = require("node:assert/strict");
const { mkdtempSync, mkdirSync, writeFileSync, unlinkSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { once, EventEmitter } = require("node:events");
const { watchVsCodeSetting, watchSetting } = require("../out/watch");
const { watchPath } = require("../out/watch-path");

test("native watchers follow a missing directory and atomic replacements", async t => {
    const root = mkdtempSync(path.join(tmpdir(), "owlr-config-"));
    const dir = path.join(root, "agent", "config"), file = path.join(dir, "hooks.json");
    const events = new EventEmitter();
    const sub = watchPath(file, () => events.emit("change"));
    const controller = new AbortController();
    const deadline = setTimeout(() => controller.abort(), 5000);
    t.after(() => { clearTimeout(deadline); sub.dispose(); rmSync(root, { recursive: true, force: true }); });
    const next = () => once(events, "change", { signal: controller.signal });
    const created = next();
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, "first");
    await created;
    const replaced = next();
    writeFileSync(file + ".tmp", "second");
    require("node:fs").renameSync(file + ".tmp", file);
    await replaced;
});

test("the panel observes terminal watch independently from editor watch", async t => {
    const home = mkdtempSync(path.join(tmpdir(), "owlr-terminal-watch-"));
    const dir = path.join(home, ".owlr");
    mkdirSync(dir);
    writeFileSync(path.join(dir, "vscode-watch.off"), "");
    const marker = path.join(dir, "terminal-watch.off");
    const events = new EventEmitter();
    const states = [];
    const sub = watchSetting("terminal", enabled => {
        states.push(enabled);
        events.emit("change");
    }, home);
    const timer = setTimeout(() => events.emit("error", Error("watch timeout")), 5000);
    t.after(() => { clearTimeout(timer); sub.dispose(); rmSync(home, { recursive: true, force: true }); });
    const paused = once(events, "change");
    writeFileSync(marker, "");
    await paused;
    const resumed = once(events, "change");
    unlinkSync(marker);
    await resumed;
    assert.deepEqual(states, [true, false, true]);
});

test("the extension loads a saved pause and observes user switches while open", async t => {
    const home = mkdtempSync(path.join(tmpdir(), "owlr-watch-"));
    const directory = path.join(home, ".owlr");
    mkdirSync(directory);
    const marker = path.join(directory, "vscode-watch.off");
    writeFileSync(marker, "");
    const events = new EventEmitter();
    const states = [];
    const subscription = watchVsCodeSetting(enabled => {
        states.push(enabled);
        events.emit("change", enabled);
    }, home);
    t.after(() => {
        subscription.dispose();
        rmSync(home, { recursive: true, force: true });
    });
    assert.deepEqual(states, [false]);
    // The production watcher lets Node exit. Keep the test alive until events arrive.
    const controller = new AbortController();
    const deadline = setTimeout(() => controller.abort(), 5000);
    t.after(() => clearTimeout(deadline));
    const next = () => once(events, "change", { signal: controller.signal });
    const resumed = next();
    unlinkSync(marker);
    assert.deepEqual(await resumed, [true]);
    const paused = next();
    writeFileSync(marker, "");
    assert.deepEqual(await paused, [false]);
    assert.deepEqual(states, [false, true, false]);
});

test("switches call the CLI and confirm the resulting marker before reporting success", async t => {
    const home = mkdtempSync(path.join(tmpdir(), "owlr-switch-"));
    const dir = path.join(home, ".owlr");
    mkdirSync(dir);
    t.after(() => rmSync(home, { recursive: true, force: true }));
    for (const target of ["terminal", "vscode"]) {
        const events = [];
        const sub = watchSetting(target, enabled => events.push(enabled), home);
        const marker = path.join(dir, target + "-watch.off");
        const exec = t.mock.method(require("node:child_process"), "execFile", (file, args, opts, done) => {
            assert.equal(file, "owlr");
            assert.deepEqual(args.slice(0, 2), ["watch", target]);
            if (args[2] === "on") unlinkSync(marker);
            else writeFileSync(marker, "");
            done(null, "", "");
        });
        try {
            await sub.set("owlr", false);
            await sub.set("owlr", true);
            exec.mock.mockImplementationOnce((file, args, opts, done) => done(null, "", ""));
            await assert.rejects(sub.set("owlr", false), /did not change/);
            exec.mock.mockImplementationOnce((file, args, opts, done) => done(Error("failed"), "", "denied"));
            await assert.rejects(sub.set("owlr", false), /denied/);
            assert.deepEqual(events, [true, false, true]);
        } finally {
            exec.mock.restore();
            sub.dispose();
        }
    }
});
