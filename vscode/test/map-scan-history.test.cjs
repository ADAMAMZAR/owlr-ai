const { test } = require("node:test");
const assert = require("node:assert/strict");
const { ScanHistory } = require("../out/map-scan-history");

const app = { id: "/work/app", name: "App" }, api = { id: "/work/api", name: "API" };
const initial = { kind: "initial", agent: "Gemini", model: "gemini-example" };

test("scan details survive reopen, stay scoped and keep one AI entry per completed review", async () => {
    let saved;
    const storage = {
        get: () => saved,
        update: async (_, data) => { saved = JSON.parse(JSON.stringify(data)); }
    };
    const history = new ScanHistory(storage);
    await history.record([app.id, api.id], initial);
    const first = history.summary([app]).ai;
    await history.record([app.id], { kind: "changes", agent: "Codex", model: "new-model", effort: "high",
        durationMs: 45678, totalTokens: 54321 });
    await history.record([app.id]);
    const restored = new ScanHistory(storage);
    const entries = restored.entries([app, api]);
    assert.deepEqual(entries.map(s => [s.scope, s.model]), [["App", "new-model"], ["App + API", initial.model]]);
    assert.deepEqual(entries.map(s => [s.durationMs, s.totalTokens]), [[45678, 54321], [undefined, undefined]]);
    assert.equal(restored.summary([app]).last.local, true);
    assert.equal(restored.summary([app]).ai.model, "new-model");
    assert.equal(restored.summary([app]).ai.effort, "high");
    assert.equal(restored.summary([api]).count, 1);
    assert.equal(restored.summary([api]).last.at, first.at);
    assert.equal(restored.summary([api], true).last, undefined);
    assert.deepEqual(restored.entries([]), []);
    assert.ok(!JSON.stringify(entries).includes("/work/"));
    await restored.reset([app.id]);
    assert.deepEqual(restored.summary([app]), { last: undefined, ai: undefined, count: 2 });
    assert.equal(restored.summary([app, api]).ai.model, initial.model);
    assert.equal(restored.summary([api]).last.local, false);
    assert.deepEqual(new ScanHistory(storage).entries([app, api]), entries);
});

test("malformed history is ignored and unavailable storage does not fail a completed scan", async () => {
    let changes = 0, warnings = 0;
    const history = new ScanHistory({
        get: () => ({ latest: [null], reviews: [{ at: 1, roots: [app.id] }, { at: "yesterday" }] }),
        update: async () => { throw Error("Storage unavailable"); }
    }, () => changes++, () => warnings++);
    assert.deepEqual(history.entries([app]), []);
    await history.record([app.id], initial);
    assert.deepEqual([changes, warnings, history.summary([app]).count], [1, 1, 1]);
});
