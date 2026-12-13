const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const { readFileSync } = require("node:fs");
const path = require("node:path");

const updates = [], switches = [];
const vscode = { ConfigurationTarget: { Global: 1 },
    workspace: { getConfiguration: () => ({ get: () => "off", update: (...args) => updates.push(args) }) },
    StatusBarAlignment: { Right: 2 }, ViewColumn: { Beside: -2, Two: 2 },
    Uri: { joinPath: (...parts) => parts.join("/") } };
const load = Module._load;
Module._load = function(id, ...args) {
    if (id === "vscode") return vscode;
    if (id === "./watch") return { watchSetting: () => ({ dispose() {}, set: (_, enabled) => switches.push(["terminal", enabled]) }) };
    return load.call(this, id, ...args);
};
const { controlRows, targetKey, Controls, narrowPanel, panelWidth } = require("../out/controls");
const cliStatus = require("../out/cli-status");
const codexHooks = require("../out/codex-hooks");
const agentHooks = require("../out/agent-hooks");
vscode.workspace.onDidChangeWorkspaceFolders = () => ({ dispose() {} });
vscode.workspace.isTrusted = true;
const { OwlStatus, wakeFrames, lookFrames } = require("../out/startup");
Module._load = load;

test("the owl font and the panel are included in the extension manifest", () => {
    const { contributes } = require("../package.json");
    const icon = contributes.icons["owlr-owl"].default;
    assert.equal(readFileSync(path.resolve(__dirname, "..", icon.fontPath)).toString("ascii", 0, 4), "wOFF");
    assert.ok(contributes.commands.some(c => c.command === "owlr.showControls"));
});

test("startup wakes the owl, loops until ready and stops on disposal or reduced motion", t => {
    const item = { show: t.mock.fn(), dispose: t.mock.fn() };
    vscode.window = { createStatusBarItem: () => item };
    const timers = [];
    const timer = t.mock.method(global, "setTimeout", (fn, ms) => { timers.push({ fn, ms }); return timers.length; });
    const clear = t.mock.method(global, "clearTimeout", () => {});
    const tick = () => timers.at(-1).fn();
    const manifest = require("../package.json");
    assert.ok(manifest.activationEvents.includes("*"));
    const expect = frames => {
        for (const [icon, ms] of frames) {
            assert.equal(item.text, "$(owlr-" + icon + ")");
            assert.equal(item.accessibilityInformation.label, "Owlr AI is starting");
            assert.equal(timers.at(-1).ms, ms);
            assert.ok(manifest.contributes.icons["owlr-" + icon]);
            tick();
        }
    };

    // Ready before the owl is awake: it still wakes up and looks around once.
    const status = new OwlStatus();
    assert.equal(item.show.mock.callCount(), 1);
    status.ready("Codex");
    expect(wakeFrames);
    status.ready("Auto");
    expect(lookFrames);
    assert.equal(item.text, "$(owlr-owl) Owlr AI (Auto)");
    assert.equal(item.accessibilityInformation.label, "Owlr AI (Auto)");
    const settled = timers.length;

    // Not ready yet: keep looping, then settle at the end of the current loop.
    const slow = new OwlStatus();
    expect(wakeFrames);
    expect(lookFrames);
    expect(lookFrames.slice(0, 3));
    slow.ready("Off");
    expect(lookFrames.slice(3));
    assert.equal(item.text, "$(owlr-owl) Owlr AI (Off)");

    new OwlStatus().dispose();
    assert.equal(clear.mock.calls.at(-1).arguments[0], timers.length);
    t.mock.method(vscode.workspace, "getConfiguration", () => ({ get: () => "on" }));
    const before = timer.mock.callCount();
    const reduced = new OwlStatus();
    assert.equal(item.text, "$(owlr-owl)");
    reduced.ready("Off");
    assert.equal(item.text, "$(owlr-owl) Owlr AI (Off)");
    reduced.dispose();
    assert.equal(timer.mock.callCount(), before);
    assert.ok(settled > wakeFrames.length);
});

test("the status label opens one right-hand panel and reflects only the selected target", async t => {
    const config = vscode.workspace.getConfiguration();
    t.mock.method(vscode.workspace, "getConfiguration", () => ({ ...config, get: () => "on" }));
    const status = { show() {} }, commands = {}, panels = [], messages = [], executed = [];
    const disposable = { dispose() {} };
    let focus, terminal, detected = new Set(["codex"]);
    const discover = t.mock.method(cliStatus, "discoverAgents", async () => detected);
    const hooks = t.mock.method(codexHooks, "inspectHooks", async () => ({ label: "Disabled", action: "Enable all", revision: "seen" }));
    const enable = t.mock.method(codexHooks, "enableHooks", async () => {
        hooks.mock.mockImplementation(async () => ({ label: "Enabled · 5/5" }));
    });
    const inspect = t.mock.method(cliStatus, "inspectCli", async () => ({
        label: "Bundled v0.1.4", detail: "Global CLI not installed.", action: "Install CLI Globally"
    }));
    vscode.commands = {
        registerCommand(id, callback) { commands[id] = callback; return disposable; },
        executeCommand(id) { executed.push(id); }
    };
    vscode.window = {
        onDidChangeWindowState(fn) { focus = fn; return disposable; },
        onDidEndTerminalShellExecution(fn) { terminal = fn; return disposable; },
        createStatusBarItem: () => status,
        createWebviewPanel(type, title, column, options) {
            assert.equal(column.viewColumn, vscode.ViewColumn.Beside);
            assert.equal(options.enableScripts, true);
            const view = {
                visible: true, reveal: t.mock.fn(), onDidChangeViewState: () => disposable,
                onDidDispose(fn) { this.dispose = fn; },
                webview: { asWebviewUri: uri => uri, onDidReceiveMessage(fn) { this.receive = fn; return disposable; },
                    postMessage(message) { messages.push(message); } }
            };
            panels.push(view);
            return view;
        }
    };
    const selected = [];
    const controls = new Controls({ extension: { packageJSON: { version: "1" } }, extensionUri: "root",
        extensionPath: "test", subscriptions: [] }, () => [
            { label: "$(sparkle) Auto", target: "auto" }, { label: "$(account) Codex", target: { agent: "codex" } },
            { label: "Session", target: { agent: "codex", session: "s" } }
        ], target => selected.push(target), new OwlStatus(), enabled => switches.push(["editor", enabled]));
    const state = { defaultTarget: "auto", inherited: true, starting: false, connected: 1, folders: 2, editor: false, current: "auto", name: "Auto" };
    await new Promise(setImmediate);
    assert.equal(discover.mock.callCount(), 0);
    controls.update({ ...state, starting: true });
    assert.equal(status.text, "$(owlr-owl)");
    controls.update(state);
    assert.equal(status.text, "$(owlr-owl) Owlr AI (Auto)");
    assert.equal(status.command, "owlr.toggleControls");
    assert.equal(status.tooltip, undefined);
    assert.equal(panels.length, 0);
    commands[status.command]();
    const web = panels[0].webview;
    await web.receive({ action: "ready" });
    assert.equal(messages.at(-1).hooks.codex.action, "Enable all");
    await web.receive({ action: "hooks", key: "codex:stale" });
    assert.equal(enable.mock.callCount(), 0);
    await web.receive({ action: "hooks", key: "codex:seen" });
    assert.equal(enable.mock.callCount(), 1);
    assert.equal(messages.at(-1).hooks.codex.label, "Enabled · 5/5");
    assert.equal(messages.at(-1).cli.action, "Install CLI Globally");
    assert.equal(messages[0].connection, "1/2 folders connected");
    assert.equal(messages[0].editor, false);
    assert.equal(messages[0].terminal, true);
    assert.match(web.html, /default-src 'none'/);
    assert.equal(messages[0].rows[0].selected, true);
    await web.receive({ action: "follow", key: messages[0].rows[1].key });
    assert.deepEqual(selected, [{ agent: "codex" }]);
    controls.update({ ...state, current: selected[0], name: "Codex", editor: true, connected: 0 });
    assert.equal(status.text, "$(owlr-owl) Owlr AI (Codex)");
    assert.equal(messages.at(-1).rows[1].selected, true);
    controls.update({ ...state, current: "off", name: "Off" });
    assert.equal(status.text, "$(owlr-owl) Owlr AI (Off)");
    assert.equal(messages[0].inherited, true);
    assert.equal(messages[0].defaultKey, targetKey("auto"));
    await web.receive({ action: "inherit" });
    assert.deepEqual(selected, [{ agent: "codex" }, undefined]);
    await web.receive({ action: "default", key: messages[0].rows[2].key });
    await web.receive({ action: "default", key: messages[0].rows[1].key });
    assert.deepEqual(updates, [["defaultFollow", "agent:codex", vscode.ConfigurationTarget.Global]]);
    await web.receive({ action: "editor", enabled: true });
    await web.receive({ action: "terminal", enabled: "off" });
    await web.receive({ action: "terminal", enabled: false });
    assert.deepEqual(switches, [["editor", true], ["terminal", false]]);
    assert.deepEqual(messages.at(-1).pending, []);
    web.receive({ action: "workbench.action.closeWindow" });
    assert.deepEqual(executed, []);
    await web.receive({ action: "install" });
    assert.deepEqual(executed, ["owlr.installCli"]);
    inspect.mock.mockImplementation(async () => ({ label: "Global v0.1.4", detail: "Up to date" }));
    await web.receive({ action: "check" });
    assert.equal(messages.at(-1).cli.detail, "Up to date");
    await web.receive({ action: "install" });
    assert.deepEqual(executed, ["owlr.installCli"]);

    const inspectOther = t.mock.method(agentHooks, "inspectAgentHooks", async agent =>
        ({ label: "Disabled", action: "Enable all", revision: agent + "-seen" }));
    const enableOther = t.mock.method(agentHooks, "enableAgentHooks", async () => {});
    detected = new Set(["gemini", "antigravity", "claude-code"]);
    await web.receive({ action: "discover" });
    assert.deepEqual(Object.keys(messages.at(-1).hooks), ["claude-code", "gemini", "antigravity"]);
    assert.equal(inspectOther.mock.callCount(), 3);
    await web.receive({ action: "hooks", key: "gemini:antigravity-seen" });
    await web.receive({ action: "hooks", key: "codex:seen" });
    assert.equal(enableOther.mock.callCount(), 0);
    assert.equal(enable.mock.callCount(), 1);
    await web.receive({ action: "hooks", key: "gemini:gemini-seen" });
    assert.deepEqual(enableOther.mock.calls[0].arguments, ["gemini", "gemini-seen"]);
    assert.equal(inspectOther.mock.callCount(), 6);
    detected = new Set();
    await web.receive({ action: "discover" });
    assert.deepEqual(messages.at(-1).hooks, {});
    assert.deepEqual(messages.at(-1).rows.map(row => row.disabled), [false, true, true]);
    await web.receive({ action: "follow", key: messages[0].rows[2].key });
    await web.receive({ action: "default", key: messages[0].rows[1].key });
    assert.equal(selected.length, 2);
    assert.equal(updates.length, 1);
    detected = new Set(["codex"]);
    terminal();
    await new Promise(setImmediate);
    assert.deepEqual(messages.at(-1).rows.map(row => row.disabled), [false, false, false]);
    detected = undefined;
    focus({ focused: true });
    await new Promise(setImmediate);
    assert.equal(messages.at(-1).discoveryFailed, true);
    assert.equal(messages.at(-1).rows[1].disabled, true);
    const scans = discover.mock.callCount();
    panels[0].visible = false;
    await web.receive({ action: "discover" });
    terminal();
    assert.equal(discover.mock.callCount(), scans);
    panels[0].visible = true;
    commands["owlr.showControls"]();
    assert.equal(panels.length, 1);
    assert.equal(panels[0].reveal.mock.callCount(), 1);
    panels[0].dispose();
    commands["owlr.showControls"]();
    assert.equal(panels.length, 2);
    // A second click on the status item closes a visible panel and a third opens it again.
    let closed = 0;
    const dispose = panels[1].dispose;
    panels[1].dispose = () => { closed++; dispose(); };
    commands[status.command]();
    assert.equal(closed, 1);
    assert.equal(panels.length, 2);
    commands[status.command]();
    assert.equal(panels.length, 3);
    // Hidden behind another tab: bring it forward instead of closing it.
    panels[2].visible = false;
    commands[status.command]();
    assert.equal(panels.length, 3);
    assert.equal(panels[2].reveal.mock.callCount(), 1);
});

test("a panel that splits a single editor opens narrow, once", async t => {
    const layouts = [], groups = [{ viewColumn: 1 }];
    vscode.commands = {
        registerCommand(id, callback) { this[id] = callback; return { dispose() {} }; },
        executeCommand(id, layout) { if (id === "vscode.setEditorLayout") layouts.push(layout); }
    };
    let receive;
    vscode.window = {
        onDidChangeWindowState: () => ({ dispose() {} }),
        onDidEndTerminalShellExecution: () => ({ dispose() {} }),
        createStatusBarItem: () => ({ show() {} }),
        tabGroups: { get all() { return groups; }, activeTabGroup: groups[0] },
        createWebviewPanel() {
            setImmediate(() => groups.push({ viewColumn: 2 }));
            return { visible: true, viewColumn: 2, onDidChangeViewState: () => ({ dispose() {} }), onDidDispose() {},
                webview: { asWebviewUri: uri => uri, onDidReceiveMessage(fn) { receive = fn; return { dispose() {} }; }, postMessage() {} } };
        }
    };
    t.mock.method(Controls.prototype, "checkCli", () => {});
    t.mock.method(cliStatus, "discoverAgents", async () => new Set());
    const controls = new Controls({ extension: { packageJSON: { version: "1" } }, extensionUri: "root", extensionPath: "test", subscriptions: [] },
        () => [], () => {}, { ready() {} }, () => {});
    vscode.commands["owlr.toggleControls"]();
    await new Promise(setImmediate);
    receive({ action: "ready", width: 600 });
    receive({ action: "ready", width: 600 });
    assert.deepEqual(layouts, [{ orientation: 0, groups: [{ size: 1200 - panelWidth }, { size: panelWidth }] }]);
    await narrowPanel(panelWidth);
    await narrowPanel("wide");
    assert.equal(layouts.length, 1);
    vscode.window.tabGroups.activeTabGroup = groups[1];
    assert.equal(controls.editorColumn, 1);
});

test("live files avoid the Owlr split after focus changes, moves and closing the original editor", () => {
    const controls = Object.create(Controls.prototype);
    const first = { viewColumn: 1 }, source = { viewColumn: 2 }, panel = { viewColumn: 3 };
    const tabs = { activeTabGroup: panel, all: [first, source, panel] };
    vscode.window = { tabGroups: tabs };
    assert.equal(controls.editorColumn, undefined);
    controls.sourceGroup = source;
    controls.view = { viewColumn: 3 };
    assert.equal(controls.editorColumn, 2);
    tabs.activeTabGroup = first;
    assert.equal(controls.editorColumn, 1);
    tabs.activeTabGroup = panel;
    panel.viewColumn = controls.view.viewColumn = 1;
    first.viewColumn = 2;
    source.viewColumn = 3;
    assert.equal(controls.editorColumn, 3);
    tabs.all = [panel, first];
    assert.equal(controls.editorColumn, 2);
    tabs.all = [panel];
    assert.equal(controls.editorColumn, vscode.ViewColumn.Beside);
});

test("either Gemini application enables the same follow target", () => {
    const choices = [{ label: "Gemini", target: { agent: "gemini" } }];
    for (const app of ["gemini", "antigravity"]) {
        assert.equal(controlRows(choices, "off", new Set([app]))[0].disabled, false);
    }
    assert.equal(controlRows(choices, "off", new Set(["codex"]))[0].disabled, true);
});

test("panel distinguishes a whole session, its active child and a custom provider", () => {
    const target = { agent: "custom", session: "id" };
    const child = { ...target, subagent: "child" };
    const rows = controlRows([
        { label: "$(account) custom", target: { agent: "custom" } }, { label: "Sessions" },
        { label: "$(circle-outline) custom · Session", target },
        { label: " $(arrow-small-right) $(circle-filled) Worker", description: "Current · file.ts", target: child }
    ], child);
    assert.deepEqual(rows.map(r => [r.label, r.session, r.child, r.active, r.selected]), [
        ["custom", false, false, false, false], ["custom · Session", true, false, false, false],
        ["Worker", true, true, true, true]
    ]);
    assert.equal(rows[2].detail, "file.ts");
});

test("selection resolves the displayed key against the current list and ignores stale or arbitrary keys", async () => {
    const selected = [];
    const a = { agent: "codex", session: "a" }, b = { agent: "codex", session: "b" };
    const controls = Object.create(Controls.prototype);
    controls.agents = new Set(["codex"]);
    controls.select = target => selected.push(target);
    controls.choices = () => [{ target: b }, { target: a }];
    await controls.followKey(targetKey(a));
    controls.choices = () => [{ target: b }];
    await controls.followKey(targetKey(a));
    await controls.followKey("workbench.action.closeWindow");
    assert.deepEqual(selected, [a]);
});
