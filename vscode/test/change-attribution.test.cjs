const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const Module = require("node:module");

const { dispatchSnapshot, desktopAddition, toolChanges } = require("../out/patch");
const { resolveReveal, snapshotLineEdits } = require("../out/change-attribution");

test("snapshot aligns separated edits and rejects ambiguous duplicate lines", () => {
    assert.deepEqual(snapshotLineEdits("one\ntwo\nthree\nfour\n", "ONE\ntwo\nthree\nFOUR\n"), [
        { start: 0, removed: ["one"], inserted: ["ONE"] },
        { start: 3, removed: ["four"], inserted: ["FOUR"] }
    ]);
    assert.equal(snapshotLineEdits("repeat\nend\n", "repeat\nrepeat\nend\n"), undefined);
    assert.equal(snapshotLineEdits("line\n".repeat(2500), "other\n".repeat(2500)), undefined);
    assert.deepEqual(snapshotLineEdits("one\n", "one"), []);
});

test("Desktop add only credits matching creation contents, not a later write or a missing receipt", () => {
    function attribute(diff, disk) {
        const change = desktopAddition("a.txt", diff);
        let a;
        if (change) resolveReveal(change, disk, "Codex Desktop")?.attribute(written => { a = { written }; });
        return a;
    }
    assert.deepEqual(attribute("\uFEFFfirst\r\nsecond\r\n", "first\nsecond\n"), { written: [[0, 1]] });
    assert.equal(attribute("first\nsecond\n", "first\nrewritten\n"), undefined);
    assert.equal(attribute(undefined, "unknown\n"), undefined);
    assert.equal(attribute("", ""), undefined);
    assert.equal(attribute("same\n", "same"), undefined);
});

function cliChanges(...body) {
    const command = ["*** Begin Patch", ...body, "*** End Patch", ""].join("\r\n");
    return toolChanges("apply_patch", { command }, null);
}

function cliWritten(change, disk) {
    let written;
    resolveReveal(change, disk, "Codex CLI")?.attribute(lines => { written = lines; });
    return written;
}

test("Codex CLI Add File credits the exact creation, never a later append or rewrite", () => {
    const [change] = cliChanges("*** Add File: demo.txt", "+first");
    assert.deepEqual(cliWritten(change, "first\n"), [[0, 0]]);
    assert.equal(cliWritten(change, "first\nsecond\n"), undefined);
    assert.equal(cliWritten(change, "first"), undefined);
    assert.equal(cliWritten(change, "rewritten\n"), undefined);
});

test("Codex CLI creations preserve line endings, empty lines and whitespace, independently of neighboring hunks", () => {
    const [first, empty, update, second] = cliChanges(
        "*** Add File: first.txt", "+first  ", "+",
        "*** Add File: empty.txt",
        "*** Update File: existing.txt", "@@", "-before", "+after",
        "*** Delete File: deleted.txt",
        "*** Add File: second.txt", "+second");
    assert.deepEqual(cliWritten(first, "first  \n\n"), [[0, 1]]);
    assert.equal(cliWritten(first, "first\n\n"), undefined);
    assert.equal(cliWritten(empty, ""), undefined);
    assert.deepEqual(cliWritten(update, "after\n"), [[0, 0]]);
    assert.deepEqual(cliWritten(second, "second\n"), [[0, 0]]);
});

test("Codex CLI rejects an unrecognized Add File section without dropping other files", () => {
    const changes = cliChanges("*** Add File: bad.txt", "+first", "@@", "+second",
        "*** Add File: good.txt", "+third");
    assert.deepEqual(changes.map(change => change.path), ["good.txt"]);
    assert.deepEqual(cliWritten(changes[0], "third\n"), [[0, 0]]);
});

test("Added-file hunks without a complete creation receipt never grant attribution", () => {
    const incomplete = { path: "demo.txt", added: true,
        hunks: [{ anchor: "", lines: ["+first"], eof: false }] };
    assert.equal(cliWritten(incomplete, "first\nsecond\n"), undefined);
});

test("creation and Gemini snapshot use the editor event path; latest writer wins and filter only hides", async t => {
    const changes = [], commands = new Map(), visible = new Map(), saved = new Map([["aiBlame.enabled", true]]);
    const file = path.resolve("fixture.txt");
    let text = "old\nkeep\nremove\n", selection;
    const doc = {
        uri: { scheme: "file", toString: () => "file:fixture" }, version: 1,
        getText: () => text, get lineCount() { return text.split("\n").length; },
        lineAt: line => ({ range: { line } })
    };
    const editor = { document: doc, setDecorations: (s, decorations) => visible.set(s.index, decorations.map(d => d.range.line)) };
    let idx = 0;
    const events = () => ({ dispose() {} });
    const api = {
        Uri: { joinPath() {} },
        MarkdownString: class { appendText() {} },
        workspace: {
            getWorkspaceFolder: () => ({}), textDocuments: [doc], onDidOpenTextDocument: events,
            onDidChangeTextDocument(fn) { changes.push(fn); return events(); }
        },
        window: {
            visibleTextEditors: [editor], onDidChangeVisibleTextEditors: events,
            createTextEditorDecorationType: () => ({ ...events(), index: idx++ }),
            showQuickPick: () => selection && selection.map(label => ({ label }))
        },
        commands: { registerCommand(id, fn) { commands.set(id, fn); return events(); } }
    };
    const load = Module._load;
    const mock = t.mock.method(Module, "_load", function(id, ...args) {
        return id === "vscode" ? api : load.call(this, id, ...args);
    });
    const { createAttribution } = require("../out/attribution-editor");
    mock.mock.restore();
    const context = { subscriptions: [], workspaceState: {
        get: (k, fallback) => saved.get(k) ?? fallback,
        async update(k, value) { saved.set(k, value); }
    } };
    const record = createAttribution(context);
    t.after(() => context.subscriptions.forEach(d => d.dispose()));

    function accept(change, agent) {
        if (change) resolveReveal(change, text, agent)?.attribute((written, before) =>
            record(doc, written, { agent, title: "Fixture", time: doc.version }, before));
    }
    function reload(after) {
        const prior = text;
        text = after;
        doc.version++;
        // A synchronous clean buffer replacement followed by the agent receipt.
        changes.forEach(h => h({ document: doc, contentChanges: [{ rangeOffset: 0, rangeLength: prior.length,
            range: { start: { line: 0, character: 0 }, end: { line: prior.split("\n").length - 1, character: 0 } },
            text: after }] }));
        return prior;
    }
    const gemini = (before, after, version = 1) => dispatchSnapshot(
        { version, kind: "snapshotEdit", path: file, before, text: after }, change => accept(change, "Gemini"));
    accept(desktopAddition(file, "old\nkeep\nremove\n"), "Codex Desktop");
    assert.deepEqual(visible.get(2), [0, 1, 2]);

    const previous = reload("new\nkeep\nremove\n");
    assert.equal(await gemini(previous, text), true);
    assert.deepEqual(visible.get(2), [1, 2]);
    assert.deepEqual(visible.get(3), [0]);
    accept(desktopAddition(file, previous), "Codex Desktop");
    assert.deepEqual(visible.get(2), [1, 2]);
    assert.deepEqual(visible.get(3), [0]);

    const beforeDelete = reload("new\nkeep\n");
    assert.equal(await gemini(beforeDelete, text), true);
    assert.deepEqual(visible.get(2), [1]);
    assert.deepEqual(visible.get(3), [0]);
    assert.equal(await gemini(beforeDelete, text, 2), false);

    selection = ["Codex Desktop"];
    await commands.get("owlr.filterAttribution")();
    assert.deepEqual(visible.get(2), [1]);
    assert.deepEqual(visible.get(3), []);
    selection = ["Gemini", "Codex Desktop"];
    await commands.get("owlr.filterAttribution")();
    assert.deepEqual(visible.get(2), [1]);
    assert.deepEqual(visible.get(3), [0]);
});
