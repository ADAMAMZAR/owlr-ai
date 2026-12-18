const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const { desktopReads } = require("../out/codex-reads");

const cwd = path.resolve("project");
const read = (file, lines = null) => ({ file: path.resolve(cwd, file), lines });
const shell = (command, output = "", extra = {}) => desktopReads({
    type: "commandExecution", cwd, exitCode: 0, status: "completed", aggregatedOutput: output,
    commandActions: [{ type: "unknown", command }], ...extra
});

test("Codex reads use the command cwd, PowerShell paths, native actions and line windows", () => {
    assert.deepEqual(shell("Set-Location -LiteralPath 'with spaces'; Get-Content -LiteralPath 'a,b.py' -TotalCount 22 | Select-Object -Skip 9"),
        [read("with spaces/a,b.py", [10, 22])]);
    assert.deepEqual(shell('rtk proxy pwsh -NoProfile -Command "Get-Content -LiteralPath \'a.py\',\'b.py\'"'),
        [read("a.py"), read("b.py")]);
    assert.deepEqual(shell("rtk read a.py; cat b.py; sed -n '30,32p' c.py; head -n 8 d.py"),
        [read("a.py"), read("b.py"), read("c.py", [30, 32]), read("d.py", [1, 8])]);
    assert.deepEqual(shell("rtk proxy owlr run --agent codex 'Get-Content b.py | Select-Object -First 4 -Skip 2'"),
        [read("b.py", [3, 6])]);
    assert.deepEqual(shell("", "", { commandActions: [{ type: "read", path: "a.py" }, { type: "read", path: "a.py" }] }),
        [read("a.py")]);
    assert.deepEqual(shell("function Read-Lines($path,$a,$b) { Get-Content $path -TotalCount $b | Select-Object -Skip $a }\nRead-Lines 'x.py' 5 15"),
        [read("x.py", [5, 15])]);
    assert.deepEqual(desktopReads({ type: "mcpToolCall", status: "completed", tool: "read_text_file",
        arguments: { path: "f.txt" }, result: {} }, cwd), [read("f.txt")]);
});

test("ripgrep marks matching files inside its search scope, not the pattern or a directory listing", () => {
    assert.deepEqual(shell("rtk proxy rg -n -i -g '*.py' 'one|two' lib | Select-Object -First 12",
        "lib/a.py:17:one\nlib/a.py:22:two\nlib/b.py:1:one\nother/c.py:1:two\n"),
        [read("lib/a.py", [17, 17]), read("lib/b.py", [1, 1])]);
    assert.deepEqual(shell("rg -n '^' src/file.py", "23:the result"), [read("src/file.py", [23, 23])]);
    assert.deepEqual(shell("rg text src", "src/a.py:some text\nsrc/b.py:more text"), [read("src/a.py"), read("src/b.py")]);
    assert.deepEqual(shell("rg -l text src", "src/a.py\nsrc/b.py"), [read("src/a.py"), read("src/b.py")]);
    assert.deepEqual(shell("rg --files src", "src/a.py:13:result"), []);
    assert.deepEqual(shell("rg -n 'a.py' other.py", "", { exitCode: 1 }), []);
    assert.deepEqual(shell("rg -n foo", Array.from({ length: 60 }, (_, i) => i + ".py:1:x").join("\n")).length, 32);
});

test("skip failures, dynamic paths, native previews and quoted commands", () => {
    for (const command of ["rtk proxy owlr read a.py 1 4", "owlr preview b.py",
        "owlr run --agent codex 'owlr read b.py'", "Get-Content $file", 'Write-Output "cat f; Get-Content x"',
        "echo hello # cat b.py", "cat *.py", "cd $dir; cat wrong.py"])
        assert.deepEqual(shell(command), [], command);
    assert.deepEqual(shell("cat bad", "", { exitCode: 1 }), []);
    assert.deepEqual(shell("cat bad", "", { status: "failed" }), []);
    assert.deepEqual(shell("cat bad", "", { cwd: "unresolved" }), []);
});

test("one rollout watcher checks the thread, physical workspace owner, hook approval, freshness and duplicates", async t => {
    const Module = require("node:module");
    const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(require("node:os").tmpdir(), "owlr-reads-")));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const folders = ["client", "server", "outside"].map(n => path.join(dir, n));
    for (const folder of folders) {
        fs.mkdirSync(path.join(folder, ".codex"), { recursive: true });
        fs.writeFileSync(path.join(folder, ".codex/hooks.json"), "{}");
        fs.writeFileSync(path.join(folder, "file.ts"), "one\ntwo");
    }
    const id = "00000000-0000-0000-0000-000000000001";
    const file = path.join(dir, "rollout-date-" + id + ".jsonl");
    let changed, closed = false, verified = false, pages = 0;
    const watcher = { onDidChange(fn) { changed = fn; }, onDidCreate() {}, dispose() { closed = true; } };
    const load = Module._load;
    const mock = t.mock.method(Module, "_load", function(name, ...args) {
        if (name === "vscode") return { RelativePattern: class {}, workspace: { createFileSystemWatcher: () => watcher } };
        return load.call(this, name, ...args);
    });
    const { followDesktopReads } = require("../out/desktop-reads");
    mock.mock.restore();
    const seen = [], messages = [];
    const roots = new Map(folders.slice(0, 2).map(root => [root, (thread, turn, read) => seen.push([thread.id, turn, read.file])]));
    const row = (n, cwd, time) => ({ item: { id: String(n), type: "commandExecution", status: "completed", exitCode: 0,
        cwd, commandActions: [{ type: "read", path: "file.ts" }] }, turnId: "turn", completedAtMs: time });
    const client = {
        dispose() {},
        async request(method, params) {
            if (method === "hooks/list") return { data: params.cwds.map(cwd => ({ cwd, hooks: [{
                enabled: true, trustStatus: cwd === folders[1] ? "trusted" : "untrusted", eventName: "postToolUse",
                command: "owlr hook --agent codex --editor", sourcePath: path.join(cwd, ".codex/hooks.json")
            }] })) };
            if (method === "thread/read") return { thread: { id, path: verified ? file : file + ".bad", originator: "Codex Desktop", cwd: dir } };
            assert.equal(method, "thread/items/list");
            pages++;
            return { data: [row(3, folders[0], Date.now()), row(2, folders[1], Date.now()), row(1, folders[2], Date.now()),
                row(0, folders[1], Date.now() - 60000)], nextCursor: null };
        }
    };
    const desktop = followDesktopReads(roots, s => messages.push(s), client);
    t.after(() => desktop.dispose());
    const notify = async () => {
        changed({ scheme: "file", fsPath: file });
        await new Promise(resolve => setTimeout(resolve, 350));
    };
    await notify();
    assert.equal(pages, 0);
    verified = true;
    await notify();
    await notify();
    assert.equal(pages, 2);
    assert.deepEqual(messages, []);
    assert.deepEqual(seen, [[id, "turn", path.join(folders[1], "file.ts")]]);
    desktop.dispose();
    assert.ok(closed);
});
