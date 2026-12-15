const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { groupCommit } = require("../out/group-git");

test("a group gets the commit that changed every file to its recorded contents", async () => {
    const files = ["a.ts", "b.ts"].map(name => ({
        repo: "/project", name, base: "before", digest: createHash("sha256").update(name + "\n").digest("hex")
    }));
    const readGit = async (_repo, command, ...args) => {
        switch (command) {
            case "log":
                assert.ok(args.includes("before..HEAD"));
                return "partial\ndifferent\nmatched\n";
            case "diff-tree": return args.at(-1) === "partial" ? "a.ts\0" : "a.ts\0b.ts\0";
            case "cat-file": {
                const [commit, name] = args.at(-1).split(":");
                return commit === "different" && name === "b.ts" ? "other" : name + "\r\n";
            }
            default: throw Error(command);
        }
    };
    assert.equal(await groupCommit(files, readGit), "matched");
    const historyReads = [];
    const emptyHistory = async (_repo, command) => {
        historyReads.push(command);
        return "";
    };
    assert.equal(await groupCommit(files, emptyHistory), undefined);
    assert.deepEqual(historyReads, ["log"]);
    files[1].repo = "/other";
    assert.equal(await groupCommit(files, readGit), undefined);
});

test("Last AI Changes scopes stored groups, mixed edits and the last badge to open folders", async t => {
    const Module = require("node:module");
    const path = require("node:path");
    const { fileURLToPath, pathToFileURL } = require("node:url");
    const first = path.resolve("app"), second = path.resolve("app-other");
    const folder = fsPath => ({ uri: { scheme: "file", fsPath } });
    const entry = root => ({ uri: pathToFileURL(path.join(root, "index.ts")).href, line: 0 });
    const local = entry(first), other = entry(second);
    const history = [
        { id: "foreign", title: "Other project", files: [other], structure: { summary: "Added module", lines: ["Added module"] } },
        { id: "empty", title: "No changes", files: [] },
        { id: "both", title: "Both", agent: "Codex", files: [local, other] }
    ];
    let updateFolders;
    const commands = {}, picker = { onDidAccept() {}, onDidHide() {}, show() {} };
    const vscode = {
        EventEmitter: class { fire() {} },
        Uri: { parse: uri => ({ scheme: "file", fsPath: fileURLToPath(uri) }) },
        TreeItem: class { constructor(label) { this.label = label; } },
        ThemeIcon: class {}, TreeItemCollapsibleState: { Collapsed: 1 },
        workspace: { workspaceFolders: [folder(first)], onDidChangeWorkspaceFolders(fn) { updateFolders = fn; } },
        window: {
            createTreeView: () => ({ onDidChangeVisibility() {} }), onDidChangeWindowState() {},
            createQuickPick: () => picker
        },
        commands: { registerCommand: (id, fn) => { commands[id] = fn; } }
    };
    const load = Module._load;
    const mock = t.mock.method(Module, "_load", function(id, ...args) {
        return id === "vscode" ? vscode : load.call(this, id, ...args);
    });
    const { Groups } = require("../out/groups");
    mock.mock.restore();
    const tree = new Groups({ get: () => history, update() {} }, () => 1);
    const ids = () => tree.getChildren().map(group => group.id);
    assert.deepEqual(ids(), ["both"]);
    assert.deepEqual(tree.getChildren(history[2]), [local]);
    assert.equal(tree.getTreeItem(history[2]).label, "(last) Both");
    assert.equal(tree.getTreeItem(history[2]).description, "Codex · 1 file");
    const shown = [];
    vscode.Range = class {};
    vscode.workspace.openTextDocument = async uri => ({ uri, lineCount: 1, lineAt: () => ({ range: { start: 0 } }) });
    vscode.window.showTextDocument = (doc, opts) => shown.push([doc.uri.fsPath, opts.viewColumn]);
    await tree.open(other);
    await tree.open(local);
    assert.deepEqual(shown, [[path.join(first, "index.ts"), 1]]);
    tree.record("outside", "Wrong window", "Codex", other);
    tree.record("both", "Outside follow-up", "Codex", other);
    assert.equal(history[2].title, "Both");
    vscode.workspace.workspaceFolders = [];
    updateFolders();
    assert.deepEqual(ids(), []);
    vscode.workspace.workspaceFolders = [folder(first), folder(second)];
    updateFolders();
    assert.deepEqual(ids(), ["foreign", "both"]);
    assert.deepEqual(tree.getChildren(history[2]), [local, other]);
    assert.equal(tree.getTreeItem(history[2]).description, "Codex · 2 files");
    assert.equal(tree.getChildren(history[0])[0].kind, "structure");
    assert.equal(tree.getTreeItem(history[0]).description, "1 file");
    assert.equal(tree.getTreeItem(history[0]).label, "(last) Other project");
    history.push({ id: "bare", title: "No agent", files: [local, other, other] });
    vscode.workspace.workspaceFolders = [folder(first)];
    updateFolders();
    tree.onDidChangeTreeData = () => ({ dispose() {} });
    vscode.workspace.asRelativePath = uri => uri.fsPath;
    commands["owlr.browseGroups"]();
    const rows = () => picker.items.map(row => [row.label, row.description]);
    assert.deepEqual(rows(), [["$(chevron-right) (last) Both", "Codex · 1 file"], ["$(chevron-right) No agent", "1 file"]]);
});
