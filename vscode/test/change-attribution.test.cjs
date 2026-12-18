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

function editorFixture(t, text) {
    const changes = [], commands = new Map(), visible = new Map(), saved = new Map([["aiBlame.enabled", true]]);
    const file = path.resolve("fixture.txt");
    let selection, opened, editorsChanged;
    const document = () => ({
        uri: { scheme: "file", toString: () => "file:fixture" }, version: 1,
        getText: () => text, get lineCount() { return text.split("\n").length; },
        lineAt: line => ({ range: { line } })
    });
    let doc = document();
    const editor = { document: doc, setDecorations: (s, decorations) => visible.set(s.index, decorations.map(d => d.range.line)) };
    let idx = 0;
    const events = () => ({ dispose() {} });
    const api = {
        Uri: { joinPath() {} },
        MarkdownString: class { appendText() {} },
        workspace: {
            getWorkspaceFolder: () => ({}), textDocuments: [doc],
            onDidOpenTextDocument(fn) { opened = fn; return events(); },
            onDidChangeTextDocument(fn) { changes.push(fn); return events(); }
        },
        window: {
            visibleTextEditors: [editor],
            onDidChangeVisibleTextEditors(fn) { editorsChanged = fn; return events(); },
            createTextEditorDecorationType: () => ({ ...events(), index: idx++ }),
            showQuickPick: () => selection && selection.map(label => ({ label }))
        },
        commands: { registerCommand(id, fn) { commands.set(id, fn); return events(); } }
    };
    const load = Module._load;
    const mock = t.mock.method(Module, "_load", function(id, ...args) {
        return id === "vscode" ? api : load.call(this, id, ...args);
    });
    // Load the controller with this test's VS Code events and workspace state.
    delete require.cache[require.resolve("../out/attribution-editor")];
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
    function reopen(after) {
        doc.isClosed = true;
        text = after;
        editor.document = doc = document();
        api.workspace.textDocuments = [doc];
        opened(doc);
        editorsChanged();
    }
    const gemini = (before, version = 1) => dispatchSnapshot(
        { version, kind: "snapshotEdit", path: file, before, text }, change => accept(change, "Gemini"));
    const filter = agents => {
        selection = agents;
        return commands.get("owlr.filterAttribution")();
    };
    return { file, visible, accept, reload, reopen, gemini, filter };
}

test("creation and Gemini snapshot use the editor event path; latest writer wins and filter only hides", async t => {
    const { file, visible, accept, reload, gemini, filter } = editorFixture(t, "old\nkeep\nremove\n");
    accept(desktopAddition(file, "old\nkeep\nremove\n"), "Codex Desktop");
    assert.deepEqual(visible.get(2), [0, 1, 2]);

    const previous = reload("new\nkeep\nremove\n");
    assert.equal(await gemini(previous), true);
    assert.deepEqual(visible.get(2), [1, 2]);
    assert.deepEqual(visible.get(3), [0]);
    accept(desktopAddition(file, previous), "Codex Desktop");
    assert.deepEqual(visible.get(2), [1, 2]);
    assert.deepEqual(visible.get(3), [0]);

    const beforeDelete = reload("new\nkeep\n");
    assert.equal(await gemini(beforeDelete), true);
    assert.deepEqual(visible.get(2), [1]);
    assert.deepEqual(visible.get(3), [0]);
    assert.equal(await gemini(beforeDelete, 2), false);

    await filter(["Codex Desktop"]);
    assert.deepEqual(visible.get(2), [1]);
    assert.deepEqual(visible.get(3), []);
    await filter(["Gemini", "Codex Desktop"]);
    assert.deepEqual(visible.get(2), [1]);
    assert.deepEqual(visible.get(3), [0]);
});

test("a stale Codex hunk cannot claim a different line that already had the replacement text", t => {
    const content = "old\nkeep\nnew\n";
    const { file, visible, accept, reload } = editorFixture(t, content);
    const [create] = toolChanges("Write", { file_path: file, content }, { type: "create" });
    accept(create, "Claude Code");
    assert.deepEqual(visible.get(0), [0, 1, 2]);
    const [change] = cliChanges("*** Update File: fixture.txt", "@@", "-old", "+new");
    reload("manual\nkeep\nnew\n");
    accept(change, "Codex");
    assert.deepEqual(visible.get(1), []);
    assert.deepEqual(visible.get(0), []);
    // A duplicate receipt is just as uncertain.
    accept(change, "Codex");
    assert.deepEqual(visible.get(1), []);
});

test("a verified Gemini snapshot restores untouched Codex markers after reopening a changed file", async t => {
    const { visible, accept, reopen, gemini } = editorFixture(t, "one\ntwo\n");
    const [created] = cliChanges("*** Add File: fixture.txt", "+one", "+two");
    accept(created, "Codex");
    assert.deepEqual(visible.get(1), [0, 1]);
    reopen("one\nTWO\n");
    assert.deepEqual(visible.get(1), []);
    assert.equal(await gemini("one\ntwo\n"), true);
    assert.deepEqual(visible.get(1), [0]);
    assert.deepEqual(visible.get(3), [1]);
});

test("a full snapshot can verify new lines without reviving stale markers from an older file", async t => {
    const { visible, accept, reopen, gemini } = editorFixture(t, "old\ntwo\n");
    const [created] = cliChanges("*** Add File: fixture.txt", "+old", "+two");
    accept(created, "Codex");
    reopen("manual\nTWO\n");
    assert.deepEqual(visible.get(1), []);
    assert.equal(await gemini("manual\ntwo\n"), true);
    assert.deepEqual(visible.get(1), []);
    assert.deepEqual(visible.get(3), [1]);
});
