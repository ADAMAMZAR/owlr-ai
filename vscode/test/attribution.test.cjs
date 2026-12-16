const test = require("node:test");
const assert = require("node:assert/strict");
const { AttributionStore, digest, moveLines } = require("../out/attribution");
const a = { agent: "Codex", title: "Agent edit", time: 123 };
const b = { agent: "Gemini", title: "Overwrite", time: 124 };
const delta = (l, c, ll, cc, rangeOffset, rangeLength, text) =>
    ({ range: { start: {line:l,character:c}, end:{line:ll,character:cc} }, rangeOffset, rangeLength, text });

test("preserves boundaries for inserted/deleted whole lines; removes manual rewrites", () => {
    const lines = [[0,a],[2,a],[3,b]];
    assert.deepEqual(moveLines(lines,[delta(2,0,2,0,4,0,"insert\n"),delta(0,0,0,1,0,1,"x")]),[[3,a],[4,b]]);
    assert.deepEqual(moveLines(lines,[delta(1,0,3,0,2,4,"")]),[[0,a],[1,b]]);
    assert.deepEqual(moveLines(lines,[delta(2,1,3,1,5,2,"")]),[[0,a]]);
});
test("workspace reload restores exact content or suppresses stale external offsets", () => {
    const original = digest("a\nb\nc");
    const s = new AttributionStore();
    s.record("file",original,[[1,1]],3,a);
    const reopened = new AttributionStore(JSON.parse(JSON.stringify(s.saved())));
    assert.deepEqual(reopened.lines("file",digest("a\r\nb\r\nc")),[[1,a]]);
    assert.equal(reopened.lines("file",digest("x\na\nb\nc")),undefined);
});
test("latest observed overlapping writer wins and remains independently filterable", () => {
    const s = new AttributionStore(), h = digest("test");
    s.record("file",h,[[0,2]],3,a);
    s.record("file",h,[[1,1]],3,b);
    assert.deepEqual(s.lines("file",h).filter(([, by]) => by.agent === "Gemini"),[[1,b]]);
    assert.equal(s.lines("file",h).filter(([, by]) => by.agent === "Codex").length,2);
});
test("bounds persisted work per workspace and per file", () => {
    const s = new AttributionStore(), h = digest("test");
    for (let i=0;i<70;i++) s.record(String(i),h,[[0,3000]],3001,a);
    assert.equal(s.saved().length,64);
    assert.equal(s.lines("69",h).length,2000);
    assert.equal(s.lines("0",h),undefined);
});

test("verified partial reload preserves surviving markers and replaces only the changed lines", () => {
    const { codexEditKey } = require("../out/replay");
    const s = new AttributionStore(), oldHash = digest("a\nb\nc\n");
    s.record("file",oldHash,[[0,2]],3,a);
    const edits = [{ start: 1, removed: ["b"], inserted: ["B","B2"] }];
    const final = "a\nB\nB2\nc\n";
    assert.equal(codexEditKey(final, edits, false, true),oldHash);
    const previous = s.entry("file");
    s.clear("file");
    s.record("file",digest(final),[[1,2]],4,b,{previous,edits});
    assert.deepEqual(new Map(s.lines("file",digest(final))),new Map([[0,a],[3,a],[1,b],[2,b]]));
});
