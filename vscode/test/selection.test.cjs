const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const vscode = { window: {}, workspace: {} };
const load = Module._load;
Module._load = function(id, ...args) {
    if (id === "vscode") return vscode;
    return load.call(this, id, ...args);
};
const { activeSelection } = require("../out/selection");
Module._load = load;

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "owlr-selection-")));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const folder = { uri: { toString: () => `file://${root}` } };

function at(text, offset) {
    const before = text.slice(0, offset).split("\n");
    return { line: before.length - 1, character: before[before.length - 1].length };
}

function span(text, start, end) {
    return { start: at(text, start), end: at(text, end), isEmpty: start === end };
}

function editor(text, selections, { dirty = false } = {}) {
    const file = path.join(root, "sample.ts");
    fs.writeFileSync(file, text);
    const offsetAt = position => {
        const lines = text.split("\n");
        let offset = 0;
        for (let line = 0; line < position.line; line++) offset += lines[line].length + 1;
        return offset + position.character;
    };
    const document = {
        uri: { scheme: "file", fsPath: file, toString: () => `file://${file}` },
        isDirty: dirty,
        offsetAt,
        getText: selection => text.slice(offsetAt(selection.start), offsetAt(selection.end)),
    };
    const active = { document, selections };
    vscode.window.activeTextEditor = active;
    vscode.workspace.getWorkspaceFolder = () => folder;
    return file;
}

const tooLarge = { error: "The selection is too large. Select a smaller block." };

test("a non-BMP character before the selection moves its columns by two UTF-16 code units", async () => {
    const text = 'const face = "😀"; target();\n';
    const start = text.indexOf("target");
    const file = editor(text, [span(text, start, start + "target".length)]);
    assert.deepEqual(await activeSelection(folder, root), {
        path: file,
        ranges: [{ start: { line: 1, column: 20 }, end: { line: 1, column: 26 }, text: "target" }],
    });
});

test("multiple selections keep their order and skip an empty cursor", async () => {
    const text = "alpha\nbeta gamma\ndelta\n";
    const gamma = text.indexOf("gamma");
    const file = editor(text, [span(text, 0, 5), span(text, 3, 3), span(text, gamma, text.indexOf("\ndelta") + 6)]);
    assert.deepEqual(await activeSelection(folder, root), {
        path: file,
        ranges: [
            { start: { line: 1, column: 1 }, end: { line: 1, column: 6 }, text: "alpha" },
            { start: { line: 2, column: 6 }, end: { line: 3, column: 6 }, text: "gamma\ndelta" },
        ],
    });
});

test("128 selected ranges are accepted and 129 are refused", async () => {
    const text = "x\n".repeat(129);
    const ranges = count => Array.from({ length: count }, (_, line) => span(text, line * 2, line * 2 + 1));
    editor(text, ranges(128));
    const accepted = await activeSelection(folder, root);
    assert.equal(accepted.ranges.length, 128);
    assert.deepEqual(accepted.ranges[127], { start: { line: 128, column: 1 }, end: { line: 128, column: 2 }, text: "x" });
    editor(text, ranges(129));
    assert.deepEqual(await activeSelection(folder, root), tooLarge);
});

test("the size limit counts UTF-16 code units: 262,144 are accepted and 262,145 are refused", async () => {
    const limit = 256 * 1024;
    const text = "😀".repeat(limit / 2) + "x\n";
    assert.equal(text.length, limit + 2);
    editor(text, [span(text, 0, limit)]);
    const accepted = await activeSelection(folder, root);
    assert.equal(accepted.ranges[0].text.length, limit);
    assert.deepEqual(accepted.ranges[0].end, { line: 1, column: limit + 1 });
    editor(text, [span(text, 0, limit + 1)]);
    assert.deepEqual(await activeSelection(folder, root), tooLarge);
});

test("the limit applies to the total of several selections", async () => {
    const half = 128 * 1024;
    const text = "a".repeat(half) + "\n" + "b".repeat(half + 1) + "\n";
    const second = half + 1;
    editor(text, [span(text, 0, half), span(text, second, second + half)]);
    assert.equal((await activeSelection(folder, root)).ranges.length, 2);
    editor(text, [span(text, 0, half), span(text, second, second + half + 1)]);
    assert.deepEqual(await activeSelection(folder, root), tooLarge);
});

test("an unsaved document and an empty selection keep their errors", async () => {
    const text = "alpha\n";
    editor(text, [span(text, 0, 5)], { dirty: true });
    assert.deepEqual(await activeSelection(folder, root), { error: "Save the selected file before requesting an edit." });
    editor(text, [span(text, 2, 2)]);
    assert.deepEqual(await activeSelection(folder, root), { error: "No text is selected in the active editor." });
});
