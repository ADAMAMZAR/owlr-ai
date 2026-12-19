const { test } = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { ScanHistory } = require("../out/map-scan-history");
const projectScope = [{ id: "project", name: "Project" }];

function project(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "owlr-gemini-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    return root;
}

function scenario({ ready = false, choices = [], actions = [], agents = ["claude-code"], model = "custom",
    folders = ["project"], models = [], fail = false, ide = false, chatModels = [], prompts = [],
    onOpen, extensions = {}, agyModels = [], runAssist, confirmReset = () => false } = {}) {
    const commands = [], done = [], errors = [], dialogs = [], requests = [];
    const menus = [], editor = [], answers = [], options = [], binaries = [], completed = [];
    const workspace = { isTrusted: true, textDocuments: [] };
    const cleared = [], confirmations = [];
    const ui = {
        active: true,
        progress: () => {},
        confirmReset: async (message, detail) => {
            confirmations.push([message, detail]);
            return confirmReset(workspace);
        },
        editorRequest: async (round, provider, channel, detail, run) => {
            const stop = new AbortController();
            editor.push({ round, provider, channel, detail, stop });
            return run(stop.signal);
        },
        input: async options => {
            assert.ok(options.validateInput("--unsafe"));
            return model;
        },
        message: async (message, detail, ...buttons) => {
            dialogs.push([message, detail]);
            const action = actions.shift();
            if (typeof action === "function") return action(workspace);
            if (action) assert.ok(buttons.includes(action));
            return action;
        },
        end: (kind, message, detail) => {
            if (kind === "error") errors.push(detail);
            if (kind === "done") completed.push(detail);
        }
    };
    ui.pick = async items => {
        menus.push(items.map(i => i.label));
        options.push(items);
        const label = choices.shift();
        if (label === undefined) return;
        const choice = items.find(i => i.label === label);
        assert.ok(choice, "unexpected choice " + label);
        return choice;
    };
    const load = Module._load;
    Module._load = function (id, ...args) {
        if (id === "vscode") return {
            workspace, env: { uriScheme: ide ? "antigravity-ide" : "vscode",
                openExternal: async link => onOpen?.(link, workspace, editor.at(-1).stop) },
            Uri: { parse: value => new URL(value) },
            extensions: { getExtension: id => extensions[id] },
            lm: { selectChatModels: async () => { requests.push("models"); return chatModels; } },
            LanguageModelChatMessage: { User: text => ({ text }) },
            CancellationTokenSource: class { token = {}; dispose() {} cancel() {} }
        };
        if (id === "./codex-client") return { CodexClient: { open: async () => ({
            request: async (method, params) => { requests.push([method, params]); return { data: models }; },
            close: () => requests.push("close")
        }) } };
        return load.call(this, id, ...args);
    };
    const file = require.resolve("../out/map-scan");
    delete require.cache[file];
    delete require.cache[require.resolve("../out/map-scan-chat")];
    delete require.cache[require.resolve("../out/map-scan-providers")];
    let ProjectScan, runScanCommand;
    try { ({ ProjectScan, runScanCommand } = require(file)); } finally { Module._load = load; }
    const plan = { version: 1, id: "c".repeat(64), agents, prompt: "Exact metadata", directories: 2, clients: 1, responsibilities: 7 };
    const history = new ScanHistory({ get() {}, async update() {} });
    const scan = new ProjectScan(() => folders.map(id => ({ id, name: id })), async (root, args, report, ask, binary) => {
        commands.push([root, ...args]);
        if (binary) binaries.push(binary);
        if (args[0] === "--scan-status") return { version: 1, initialized: ready };
        if (args[0] === "--reset-plan") return { version: 1, repositories: 1 + args.filter(a => a === "--peer").length,
            id: "d".repeat(64) };
        if (args[0] === "--reset-map") {
            if (fail) throw Error("Input changed");
            ready = false;
            return { version: 1, repositories: 1 + args.filter(a => a === "--peer").length, initialized: false };
        }
        if (args[0] === "--assist-models") return { models: agyModels };
        if (args[0] === "--workspace-plan" && args.includes("--peer")) {
            return { ...plan, version: 3, contracts: 2, repositories: folders.length,
                context: folders.flatMap((_, root) => plan.context.map(c => ({ ...c, root }))) };
        }
        if (args[0] === "--assist-plan") return plan;
        if (runAssist && args[0] === "--assist") return runAssist(runScanCommand, root, args, report);
        if (fail === true || fail === root) throw Error("Input changed");
        if (ask) for (const prompt of prompts) {
            const answer = await ask(prompt, new AbortController().signal);
            if (answer === undefined) return;
            answers.push(JSON.parse(answer));
        }
        ready = true;
        return { version: 1, initialized: true, repositories: folders.length };
    }, async (...args) => done.push(args), () => ui, async roots => shown.push(roots.map(r => r.id)), root => cleared.push(root), history);
    const shown = [];
    return { scan, history, workspace, commands, done, errors, completed, dialogs, requests, plan, shown, runScanCommand, menus, editor, answers, options, binaries, cleared, confirmations };
}

test("reset confirms the requested scope, clears cached setup and returns to a first scan without an agent", async () => {
    for (const all of [true, false]) {
        const s = scenario({ ready: true, folders: ["app", "api"], choices: [all ? "All repositories" : "api"],
            confirmReset: () => true });
        await s.scan.choose("app", "reset");
        const roots = all ? ["app", "api"] : ["api"];
        const peer = all ? ["--peer", "api"] : [];
        assert.deepEqual(s.commands.slice(-2), [[roots[0], "--reset-plan", ...peer],
            [roots[0], "--reset-map", ...peer, "--plan-id", "d".repeat(64)]]);
        assert.equal(s.confirmations.length, 1);
        assert.ok(s.confirmations[0][1].endsWith(roots.join("\n")));
        assert.deepEqual(s.cleared, roots);
        assert.deepEqual(s.shown, [roots]);
        assert.deepEqual([s.errors, s.done, s.requests], [[], [], []]);
        assert.match(s.completed[0], /build a new map/);
        assert.equal(await s.scan.status(roots[0]), "required");
    }
    const single = scenario({ ready: true, choices: ["Reset Project Map…"], confirmReset: () => true });
    await single.history.record(["project"], { agent: "Gemini", model: "gemini-test", kind: "initial" });
    await single.scan.choose();
    assert.deepEqual(single.cleared, ["project"]);
    assert.equal(single.history.summary(projectScope).last, undefined);
    assert.equal(single.history.entries(projectScope)[0].model, "gemini-test");
    await single.scan.choose();
    assert.equal(single.commands.at(-1)[1], "--assist-plan");
    assert.deepEqual(single.menus.at(-1), ["Codex", "Claude Code", "Gemini"]);
});

test("reset requires saved decisions, a clean document, current trust and explicit confirmation", async () => {
    const dirty = { isDirty: true, uri: { scheme: "file", fsPath: path.join("project", ".owlr", "project.json") } };
    for (const confirmReset of [() => false, ws => { ws.isTrusted = false; return true; },
        ws => { ws.textDocuments.push(dirty); return true; }]) {
        const s = scenario({ ready: true, confirmReset });
        await s.scan.choose("project", "reset");
        assert.deepEqual(s.commands.map(c => c[1]), ["--scan-status", "--reset-plan"]);
        assert.deepEqual([s.done, s.cleared, s.shown, s.completed, s.requests], [[], [], [], [], []]);
    }
    const unsaved = scenario({ ready: true, confirmReset: () => true });
    unsaved.workspace.textDocuments.push(dirty);
    await unsaved.scan.choose("project", "reset");
    assert.match(unsaved.errors[0], /unsaved changes/);
    assert.equal(unsaved.confirmations.length, 0);
    const absent = scenario({ ready: false });
    await absent.scan.choose("project", "reset");
    assert.deepEqual(absent.commands, [["project", "--scan-status"]]);
    assert.deepEqual(absent.confirmations, []);
    const stale = scenario({ ready: true, confirmReset: () => true, fail: true });
    await stale.scan.choose("project", "reset");
    assert.deepEqual(stale.errors, ["Input changed"]);
    assert.deepEqual(stale.cleared, []);
    assert.equal(stale.scan.isSaving("project"), false);
});

const start = "Start AI-Assisted Scan";
const assistedPlan = { version: 2, maxRounds: 3, guide: "Review the evidence",
    context: [{ tool: "readDocs", file: "README.md", evidence: ["Our mobile client uses the API."] }] };

function antigravity(options = {}) {
    const s = scenario({ ide: true, agents: [], choices: ["Gemini"], actions: [start], prompts: ["inventory"], ...options });
    Object.assign(s.plan, assistedPlan, { editorAgents: ["gemini-ide"], effort: true });
    return s;
}

function destination(root, message) {
    assert.ok(!message.includes(root));
    const match = /\.owlr\/scan-[a-f0-9]{24}-\d+\/answer\.json/.exec(message);
    assert.ok(match);
    return path.join(root, match[0]);
}

function desktop(options) {
    const s = antigravity(options);
    s.plan.antigravityDesktop = true;
    return s;
}

test("Desktop delivers each approved turn in a separate directory and only sends instructions to the app", async t => {
    const root = project(t), files = [], messages = [], prompts = [];
    const s = desktop({ folders: [root], choices: ["Gemini", "Initial request", "Desktop instructions"],
        actions: ["Review input", "Back to confirmation", "Review input", "Back to confirmation", start],
        prompts: ["inventory", "next"], onOpen: link => {
            const message = link.searchParams.get("prompt");
            const file = destination(root, message);
            assert.ok(files.every(old => old !== file && !fs.existsSync(old)));
            files.push(file);
            prompts.push(JSON.parse(fs.readFileSync(path.join(path.dirname(file), "request.json"), "utf8")).prompt);
            messages.push(message);
            fs.writeFileSync(file, files.length === 1 ? '{\n  "components": [], "httpClients": []\n}' : "{}");
            return true;
        } });
    await s.scan.choose();
    assert.deepEqual(s.errors, []);
    assert.deepEqual(s.menus[0], ["Codex", "Claude Code", "Gemini"]);
    assert.deepEqual(s.options[0].map(i => i.disabled), [true, true, false]);
    assert.match(s.dialogs[0][1], /cannot switch or verify/);
    assert.equal(s.dialogs[1][1], s.plan.prompt);
    assert.equal(messages[0], s.dialogs[3][1]);
    assert.deepEqual(prompts, ["inventory", "next"]);
    assert.deepEqual(s.requests, ["models"]);
    assert.deepEqual(s.answers, [{ components: [], httpClients: [] }, {}]);
    assert.deepEqual(s.editor.map(item => item.round), [1, 2]);
    assert.deepEqual(s.commands.at(-1), [root, "--assist", "--agent", "gemini-ide", "--model", "gemini", "--plan-id", s.plan.id]);
    assert.deepEqual(s.done, [[root, true]]);
    assert.deepEqual(fs.readdirSync(root), []);
});

test("the chooser shows three providers and disables unsupported editor routes and unknown agents", async () => {
    const other = antigravity({ ide: false, choices: [], agents: ["gemini-ide", "future", "codex"] });
    await other.scan.choose();
    assert.deepEqual(other.options[0].map(i => i.disabled), [false, true, true]);
    const old = antigravity();
    delete old.plan.editorAgents;
    await old.scan.choose();
    assert.match(old.options[0][2].description, /update Owlr/);
    assert.equal(old.options[0][2].disabled, true);
    assert.deepEqual(old.done, []);
    const both = desktop({ agents: ["claude-code", "gemini-ide"], choices: [] });
    await both.scan.choose();
    assert.deepEqual(both.options[0].map(i => i.disabled), [true, false, false]);
    const local = antigravity({ ready: true, choices: ["Normal Scan"] });
    await local.scan.choose();
    for (const s of [old, local]) assert.deepEqual(s.requests, []);
    for (const s of [other, both]) assert.deepEqual(s.requests, ["models"]);
    const unsupported = antigravity();
    await unsupported.scan.choose();
    assert.ok(unsupported.options[0].every(i => i.disabled && i.description.includes("Unavailable")));
    assert.deepEqual(unsupported.done, []);
    assert.deepEqual(unsupported.requests, ["models"]);
    const cliOnly = antigravity({ agents: ["codex"], choices: [] });
    await cliOnly.scan.choose();
    assert.deepEqual(cliOnly.options[0].map(i => i.disabled), [false, true, true]);
});

test("Antigravity takes priority over Gemini CLI, direct editor access and Desktop", async () => {
    for (const [agents, label, model, route] of [
        [["gemini", "antigravity-cli"], "gemini-test", "gemini-test", "antigravity-cli"],
        [["antigravity-cli"], "gemini-test", "gemini-test", "antigravity-cli"],
        [["gemini"], "Default Gemini model", "auto", "gemini"]
    ]) {
        const s = antigravity({ agents, choices: ["Gemini", label], agyModels: ["--option", "claude-x", "gemini-test"] });
        s.plan.antigravityDesktop = true;
        await s.scan.choose();
        assert.deepEqual(s.errors, []);
        assert.deepEqual(s.menus[1], [label, "Enter another model ID…"]);
        assert.deepEqual(s.commands.at(-1), ["project", "--assist", "--agent", route, "--model", model, "--plan-id", s.plan.id]);
        const { ai } = s.history.summary(projectScope);
        assert.equal(ai.agent, "Gemini");
        assert.equal(ai.model, model === "auto" ? "Auto (model not reported)" : model);
        assert.deepEqual(s.requests, []);
        assert.deepEqual(s.done, [["project", true]]);
    }
    for (const ide of [true, false]) {
        const s = antigravity({ ide, agents: ["antigravity-cli"], choices: ["Gemini", "gemini-local"],
            agyModels: ["gemini-local"] });
        s.plan.agentSources = { "antigravity-cli": "extension" };
        await s.scan.choose();
        assert.match(s.options[0][2].description, /Google extension backend/);
        assert.match(s.dialogs[0][1], /automatically removes each new scan conversation.*conversation history/);
        assert.doesNotMatch(s.completed[0], /remain in Antigravity history/);
        assert.doesNotMatch(s.dialogs[0][1], /Press Enter|Agent panel/);
        assert.deepEqual(s.editor, []);
        assert.deepEqual(s.requests, []);
        assert.deepEqual(s.done, [["project", true]]);
    }
    const joint = antigravity({ agents: ["antigravity-cli"], folders: ["app", "api"],
        choices: ["All repositories", "Gemini", "gemini-test"], agyModels: ["gemini-test"] });
    await joint.scan.choose();
    assert.deepEqual(joint.commands.at(-2), ["app", "--assist-models", "--agent", "antigravity-cli", "--peer", "api"]);
    assert.deepEqual(joint.done, [["app", true], ["api", true]]);
});

test("scan history times only confirmed work through display and accepts only reported token totals", async t => {
    let clock = 0;
    t.mock.method(performance, "now", () => clock);
    for (const totalTokens of [12845, 0, undefined, -2, 3.5, "12", Number.MAX_SAFE_INTEGER + 1]) {
        const s = scenario({
            choices: ["Claude Code", "sonnet"],
            actions: [() => { clock += 70000; return start; }],
            runAssist: async () => { clock += 5000; return { version: 1, initialized: true, totalTokens }; }
        });
        s.scan.display = async () => { clock += 234; };
        await s.scan.choose();
        assert.deepEqual(s.errors, []);
        const [entry] = s.history.entries(projectScope);
        assert.equal(entry.durationMs, 5234);
        assert.equal(entry.totalTokens, [12845, 0].includes(totalTokens) ? totalTokens : undefined);
    }
});

test("the Antigravity history warning survives both successful and failed scans", async t => {
    const processes = require("node:child_process");
    const execFile = processes.execFile;
    let failed = false;
    t.mock.method(processes, "execFile", (_exe, _args, options, done) => {
        const script = [
            "console.error('owlr-scan antigravity-history Some scan conversations may remain in Antigravity history.');",
            failed ? "console.error('Agent failed'); process.exitCode = 1;" : "console.log(JSON.stringify({version:1,initialized:true,totalTokens:1456}));"
        ].join("\n");
        return execFile(process.execPath, ["-e", script], options, done);
    });
    for (failed of [false, true]) {
        const s = antigravity({ agents: ["antigravity-cli"], choices: ["Gemini", "gemini-local"],
            agyModels: ["gemini-local"], runAssist: (run, root, args, report) => run("owlr", root, args, report) });
        await s.scan.choose();
        const detail = failed ? s.errors[0] : s.completed[0];
        assert.match(detail, failed ? /Agent failed/ : /Hints updated/);
        assert.match(detail, /may remain in Antigravity history/);
        assert.doesNotMatch(detail, /owlr-scan/);
        assert.equal(s.done.length, failed ? 0 : 1);
        assert.equal(s.history.summary(projectScope).ai?.totalTokens, failed ? undefined : 1456);
    }
});

test("only the last Gemini fallback opens Desktop, keeping the reviewed input out of the URI", async t => {
    const root = project(t), links = [];
    const onOpen = async link => {
        assert.equal(link.protocol, "antigravity:");
        assert.equal(link.hostname, "open");
        const message = link.searchParams.get("prompt");
        const file = destination(root, message);
        assert.ok(!message.includes("private evidence"));
        assert.match(message, /request\.json/);
        const request = path.join(path.dirname(file), "request.json");
        assert.deepEqual(JSON.parse(fs.readFileSync(request, "utf8")), { prompt: "private evidence" });
        links.push(link);
        fs.writeFileSync(file, "{}");
        return true;
    };
    const chat = { name: "Gemini", family: "gemini", id: "gemini-test", vendor: "google",
        sendRequest: async () => ({ text: ["{}"] }) };
    const automatic = desktop({ folders: [root], onOpen, choices: ["Gemini", chat.name], chatModels: [chat] });
    await automatic.scan.choose();
    assert.deepEqual(automatic.requests, ["models"]);
    assert.deepEqual(automatic.done, [[root, true]]);
    assert.equal(links.length, 0);
    for (const confirm of [false, true]) {
        const s = antigravity({ ide: false, folders: [root], prompts: ["private evidence"], onOpen, actions: confirm ? [start] : [] });
        s.plan.antigravityDesktop = true;
        await s.scan.choose();
        assert.deepEqual(s.errors, []);
        assert.match(s.dialogs[0][1], /Press Enter/);
        assert.equal(links.length, Number(confirm));
        assert.deepEqual(s.answers, confirm ? [{}] : []);
        assert.equal(s.history.summary([{ id: root, name: "Test" }]).ai?.model, confirm ? "Model not reported by Desktop" : undefined);
        assert.deepEqual(fs.readdirSync(root), []);
    }
    const rejected = antigravity({ ide: false, folders: [root], onOpen: async () => false });
    rejected.plan.antigravityDesktop = true;
    await rejected.scan.choose();
    assert.match(rejected.errors[0], /Could not open/);
    assert.deepEqual(rejected.done, []);
    assert.deepEqual(fs.readdirSync(root), []);
});

test("Codex and Claude reuse the extension executable only outside the workspace and only without a native agent", async t => {
    const root = project(t), extension = project(t);
    const platform = { win32: "windows", darwin: "macos", linux: "linux" }[process.platform];
    const arch = process.arch === "arm64" ? "aarch64" : "x86_64";
    for (const [name, id, key, relative] of [
        ["Codex", "codex", "openai.chatgpt", "bin/" + platform + "-" + arch + "/codex"],
        ["Claude Code", "claude-code", "anthropic.claude-code", "resources/native-binary/claude"]
    ]) {
        const binary = path.join(extension, relative + (process.platform === "win32" ? ".exe" : ""));
        fs.mkdirSync(path.dirname(binary), { recursive: true });
        fs.writeFileSync(binary, "fixture", { mode: 0o700 });
        const extensions = { [key]: { extensionUri: { scheme: "file", fsPath: extension } } };
        const make = (agents, folder, choices) => scenario({ agents, folders: [folder], choices,
            actions: [start], extensions, models: [{ id: "sonnet" }] });
        const s = make([], root, [name, "sonnet"]);
        await s.scan.choose();
        assert.deepEqual(s.errors, []);
        // The provider's async realpath expands Windows 8.3 aliases in the temp directory.
        assert.deepEqual(s.binaries, [fs.realpathSync.native(binary)]);
        assert.match(s.dialogs[0][0], /IDE extension/);
        assert.deepEqual(s.done, [[root, true]]);
        const unsafe = make([], extension, [name]);
        await unsafe.scan.choose();
        assert.deepEqual(unsafe.done, []);
        assert.ok(unsafe.options[0].find(item => item.label === name).disabled);
        const desktop = make([id], root, [name, "sonnet"]);
        desktop.plan.agentSources = { [id]: "desktop" };
        await desktop.scan.choose();
        assert.deepEqual(desktop.binaries, []);
        assert.match(desktop.dialogs[0][0], /Desktop/);
        assert.deepEqual(desktop.done, [[root, true]]);
    }
});

test("official IDE language models work without a CLI for Codex and Claude, excluding other vendors", async () => {
    for (const [label, provider, vendor, id] of [
        ["Claude Code", "claude-code", "anthropic", "claude-sonnet"], ["Codex", "codex", "openai", "gpt-5-codex"]
    ]) {
        const model = { name: id, family: id, vendor, id, sendRequest: async () => ({ text: ["{}"] }) };
        const s = antigravity({ ide: false, choices: [label, id], chatModels: [model, { ...model, vendor: "other" }] });
        s.plan.editorAgents = ["codex-ide", "claude-code-ide", "gemini-ide"];
        await s.scan.choose();
        assert.deepEqual(s.menus[1], [id]);
        assert.deepEqual(s.requests, ["models"]);
        assert.deepEqual(s.answers, [{}]);
        assert.deepEqual(s.commands.at(-1).slice(2, 6), ["--agent", provider + "-ide", "--model", provider]);
    }
});

test("Gemini cancellation, lost trust and the reviewed round cap prevent further submissions", async t => {
    const root = project(t);
    const cancel = desktop({ folders: [root], actions: [] });
    await cancel.scan.choose();
    assert.deepEqual(cancel.requests, ["models"]);
    for (const onOpen of [
        (_link, ws) => { ws.isTrusted = false; return true; },
        (_link, _ws, stop) => { stop.abort(); return true; }
    ]) {
        const s = desktop({ folders: [root], onOpen });
        await s.scan.choose();
        assert.deepEqual([s.errors, s.answers, s.done], [[], [], []]);
        assert.equal(s.editor.length, 1);
        assert.deepEqual(fs.readdirSync(root), []);
    }
    const folders = [project(t), root];
    const moved = desktop({ folders, choices: [root, "Gemini"], onOpen: () => { folders.pop(); return true; } });
    await moved.scan.choose();
    assert.equal(moved.editor.length, 1);
    assert.deepEqual([moved.done, moved.answers, fs.readdirSync(root)], [[], [], []]);
    const cap = desktop({ folders: [root], prompts: ["a", "b", "c", "d"],
        onOpen: link => { fs.writeFileSync(destination(root, link.searchParams.get("prompt")), "{}"); return true; } });
    await cap.scan.choose();
    assert.equal(cap.answers.length, 3);
    assert.match(cap.errors[0], /request count/);
    assert.deepEqual(cap.done, []);
});

test("a Gemini model exposed by the IDE receives only confirmed prompts without tools", async () => {
    const sent = [];
    const chat = { name: "Gemini Pro", id: "gemini-pro", vendor: "google", family: "gemini",
        sendRequest: async (messages, options) => { sent.push([messages, options]); return { text: ["{", "}"] }; } };
    const chatModels = [chat, { ...chat, name: "Unrelated", vendor: "other" }];
    const cancelled = antigravity({ chatModels, choices: ["Gemini", chat.name], actions: [] });
    await cancelled.scan.choose();
    assert.deepEqual(sent, []);
    assert.deepEqual(cancelled.menus[1], ["Gemini Pro"]);
    const joint = antigravity({ chatModels, folders: ["client", "server"], choices: ["All repositories", "Gemini", chat.name] });
    await joint.scan.choose();
    assert.deepEqual(joint.errors, []);
    assert.deepEqual(sent, [[[{ text: "inventory" }], {}]]);
    assert.equal(joint.editor[0].channel, "IDE · direct model access");
    assert.equal(joint.commands.at(-1)[1], "--workspace-assist");
    assert.deepEqual(joint.done, [["client", true], ["server", true]]);
    const entries = joint.history.entries([{ id: "client", name: "App" }, { id: "server", name: "API" }]);
    assert.equal(entries.length, 1);
    assert.equal(entries[0].model, chat.id);
    const changes = antigravity({ ready: true, chatModels, choices: ["Gemini", chat.name] });
    await changes.scan.choose("project", "changes");
    assert.ok(changes.commands.at(-1).includes("--incremental"));
    assert.deepEqual(changes.menus.at(-1), [chat.name]);
    assert.deepEqual(changes.requests, ["models"]);
});

test("Gemini uses the selected workspace folder, preserves existing files and never retries a failed command", async t => {
    const root = project(t), other = project(t);
    fs.mkdirSync(path.join(root, ".owlr"));
    const settings = path.join(root, ".owlr", "project.json");
    fs.writeFileSync(settings, "keep");
    let opens = 0;
    const s = desktop({ folders: [other, root], choices: [root, "Gemini"], onOpen: link => {
        opens++;
        fs.writeFileSync(destination(root, link.searchParams.get("prompt")), "{}");
        throw Error("Provider detail that should stay private");
    } });
    await s.scan.choose();
    assert.equal(opens, 1);
    assert.deepEqual(s.requests, ["models"]);
    assert.match(s.errors[0], /Could not open Antigravity Desktop/);
    assert.deepEqual(s.done, []);
    assert.deepEqual(fs.readdirSync(other), []);
    assert.deepEqual(fs.readdirSync(path.join(root, ".owlr")), ["project.json"]);
    assert.equal(fs.readFileSync(settings, "utf8"), "keep");
});

test("Gemini refuses linked paths, oversized replies and timeouts, and waits for partial writes", async t => {
    const { GeminiDesktop } = require("../out/map-gemini-file");
    const root = project(t), outside = project(t);
    const base = path.join(root, ".owlr");
    const desktop = new GeminiDesktop(root);
    const send = async () => assert.fail("unsafe folder must not receive a prompt");
    fs.symlinkSync(outside, base, process.platform === "win32" ? "junction" : "dir");
    await assert.rejects(desktop.exchange(1, "inventory", send, () => true), /ordinary local/);
    assert.deepEqual(fs.readdirSync(outside), []);
    fs.unlinkSync(base);
    const file = round => destination(root, desktop.instructions(round));
    await assert.rejects(desktop.exchange(2, "inventory", async () => fs.writeFileSync(file(2), "x".repeat(65537)), () => true), /64 KiB/);
    await assert.rejects(desktop.exchange(3, "inventory", async () => {}, () => true, 0), /No reply/);
    const result = await desktop.exchange(4, "inventory", async () => {
        fs.writeFileSync(file(4), "{");
        setTimeout(() => fs.appendFileSync(file(4), "}"), 300);
    }, () => true);
    assert.equal(result, "{}");
    await assert.rejects(desktop.exchange(5, "inventory", async () => {
        fs.writeFileSync(file(5), "[]");
        fs.utimesSync(file(5), new Date(0), new Date(0));
    }, () => true), /valid JSON object/);
    assert.deepEqual(fs.readdirSync(root), []);
});

test("a late Desktop reply cannot satisfy a new scan or cause unrelated files to be removed", async t => {
    const { GeminiDesktop } = require("../out/map-gemini-file");
    const root = project(t);
    const old = new GeminiDesktop(root), next = new GeminiDesktop(root);
    const stale = destination(root, old.instructions(1)), file = destination(root, next.instructions(1));
    let active = true;
    assert.equal(await old.exchange(1, "inventory", async () => { active = false; }, () => active), undefined);
    assert.deepEqual(fs.readdirSync(root), []);
    const extra = path.join(path.dirname(file), "keep.txt");
    const result = await next.exchange(1, "inventory", async () => {
        fs.mkdirSync(path.dirname(stale));
        fs.writeFileSync(stale, '{"late":true}');
        fs.writeFileSync(extra, "keep");
        fs.writeFileSync(file, "{}");
    }, () => true);
    assert.equal(result, "{}");
    assert.equal(fs.existsSync(file), false);
    assert.equal(fs.readFileSync(stale, "utf8"), '{"late":true}');
    assert.equal(fs.readFileSync(extra, "utf8"), "keep");
});

test("the editor pipe handles split requests, follow-ups and cancellation without exposing prompts in errors", async () => {
    const { runEditorScan } = require("../out/map-scan-editor");
    const script = [
        "const lines = require('node:readline').createInterface({input:process.stdin});",
        "console.log(JSON.stringify({prompt:'x'.repeat(150000)}));",
        "let round=0;",
        "lines.on('line', line => {",
        "  if (line !== '{}') process.exit(2);",
        "  if (++round === 1) console.log(JSON.stringify({prompt:'second'}));",
        "  else console.log(JSON.stringify({version:1,initialized:true}));",
        "});"
    ].join("\n");
    const run = ask => runEditorScan(process.execPath, ["-e", script], 10000, ask, () => {});
    const prompts = [];
    assert.deepEqual(await run(async prompt => { prompts.push(prompt.length); return "{}"; }),
        { version: 1, initialized: true });
    assert.deepEqual(prompts, [150000, 6]);
    assert.equal(await run(async () => undefined), undefined);
    await assert.rejects(run(async () => "{}\n{}"), /Invalid editor scan response/);
});

test("the scan command reads all pages and evidence through the real stdout buffer", async t => {
    const processes = require("node:child_process");
    const execFile = processes.execFile;
    const script = [
        "const roots = Number(process.argv[1]), pages = 1 + 31 * roots;",
        "const prompt = 'x'.repeat(pages * 48000);",
        "const context = Array.from({length:1024 * roots}, () => ({tool:'readDocs', file:'README.md', evidence:'a'.repeat(1400)}));",
        "process.stdout.write(JSON.stringify({pages, prompt, context, maxRounds:3 * pages}));"
    ].join("\n");
    t.mock.method(processes, "execFile", (_exe, args, options, done) => {
        const roots = args.includes("--peer") ? "2" : "1";
        return execFile(process.execPath, ["-e", script, roots], options, done);
    });
    const { runScanCommand } = scenario();
    const result = await runScanCommand("owlr", "project", ["--assist-plan"]);
    assert.equal(result.prompt.length, 32 * 48000);
    assert.equal(result.context.length, 1024);
    const workspace = await runScanCommand("owlr", "project", ["--workspace-plan", "--peer", "other"]);
    assert.equal(workspace.prompt.length, 63 * 48000);
    assert.equal(workspace.context.length, 2048);
});

test("a joint review shares the first page and allows up to 31 more per folder", async () => {
    for (const pages of [63, 64]) {
        const s = scenario({ folders: ["client", "server"], choices: ["All repositories", "Claude Code", "sonnet"] });
        Object.assign(s.plan, assistedPlan, { pages, maxRounds: pages * 3 });
        await s.scan.choose();
        if (pages === 63) {
            assert.deepEqual(s.errors, []);
            assert.match(s.dialogs[0][1], /189 requests in total/);
        } else assert.equal(s.errors.length, 1);
        assert.equal(s.commands.at(-1)[1], "--workspace-plan");
    }
});

test("workspace scope uses one reviewed request for all callers and services, even from a root", async () => {
    const folders = ["client", "policy"];
    const s = scenario({ folders, choices: ["All repositories", "Claude Code", "sonnet", "Initial request", "policy · 0 · readDocs"],
        actions: ["Review input", "Back to confirmation", "Review input", "Back to confirmation", start] });
    Object.assign(s.plan, assistedPlan);
    await s.scan.choose("policy");
    assert.deepEqual(s.errors, []);
    assert.match(s.dialogs[0][1], /3 requests in total/);
    assert.match(s.dialogs[0][1], /2 possible HTTP contracts/);
    assert.equal(JSON.parse(s.dialogs[3][1]).root, 1);
    assert.deepEqual(s.commands.slice(2), [
        ["client", "--workspace-plan", "--peer", "policy"],
        ["client", "--workspace-assist", "--peer", "policy", "--agent", "claude-code", "--model", "sonnet",
            "--plan-id", s.plan.id]
    ]);
    assert.deepEqual(s.done, [["client", true], ["policy", true]]);
    assert.deepEqual(s.shown, [folders]);
    const local = scenario({ folders, ready: true, choices: ["All repositories", "Normal Scan"] });
    await local.scan.choose();
    assert.deepEqual(local.commands, folders.map(r => [r, "--scan-status"]));
    assert.deepEqual(local.done, [["client", false], ["policy", false]]);
    assert.deepEqual(local.shown, [folders]);
    const one = scenario({ folders, ready: true, choices: ["client", "Normal Scan"] });
    await one.scan.choose("policy");
    assert.deepEqual(one.commands, [["client", "--scan-status"]]);
    assert.deepEqual(one.shown, [["client"]]);
    const cancel = scenario({ folders, choices: ["All repositories", "Claude Code", "sonnet"],
        actions: [() => { folders.pop(); return start; }] });
    Object.assign(cancel.plan, assistedPlan);
    await cancel.scan.choose();
    assert.ok(!cancel.commands.some(c => c[1].endsWith("assist")));
});

test("a workspace stops on a failed plan without retrying or claiming the remaining roots", async () => {
    const folders = ["client", "policy", "storage"];
    const s = scenario({ folders, fail: true, choices: ["All repositories", "Claude Code", "sonnet"], actions: [start] });
    Object.assign(s.plan, assistedPlan);
    await s.scan.choose();
    assert.deepEqual(s.done, []);
    assert.deepEqual(s.shown, []);
    assert.deepEqual(s.commands.filter(c => c[1].endsWith("assist")).map(c => c[0]), ["client"]);
    assert.match(s.errors[0], /Input changed/);
});

test("review the context of a bounded assisted session before committing to its cost", async () => {
    const s = scenario({ choices: ["Claude Code", "sonnet", "0 · readDocs", "Follow-up instructions"],
        actions: ["Review input", "Back to confirmation", "Review input", "Back to confirmation", start] });
    Object.assign(s.plan, assistedPlan);
    await s.scan.choose();
    assert.deepEqual(s.errors, []);
    assert.match(s.dialogs[0][1], /3 requests.*tokens.*charges.*README/);
    assert.deepEqual(JSON.parse(s.dialogs[1][1]), assistedPlan.context[0]);
    assert.equal(s.dialogs[3][1], assistedPlan.guide);
    assert.deepEqual(s.commands.filter(c => c[1] === "--assist"), [
        ["project", "--assist", "--agent", "claude-code", "--model", "sonnet", "--plan-id", s.plan.id]
    ]);
    assert.deepEqual(s.done, [["project", true]]);
});

test("reject unreviewable plans and stop on cancelled preview or lost trust", async () => {
    for (const invalid of [{ maxRounds: 50 }, { maxRounds: 99, pages: 33 }, { maxRounds: 3, pages: 2 },
        { context: [{ tool: "readDocs" }] }, { guide: "" },
        { context: [{ ...assistedPlan.context[0], root: 1 }] }]) {
        const s = scenario();
        Object.assign(s.plan, assistedPlan, invalid);
        await s.scan.choose();
        assert.equal(s.errors.length, 1);
        assert.equal(s.commands.at(-1)[1], "--assist-plan");
    }
    for (const label of [undefined, "Initial request"]) {
        const s = scenario({ choices: ["Claude Code", "sonnet", label], actions: ["Review input",
            workspace => { workspace.isTrusted = false; return "Back to confirmation"; }, start] });
        Object.assign(s.plan, assistedPlan);
        await s.scan.choose();
        assert.deepEqual(s.errors, []);
        assert.equal(s.commands.at(-1)[1], "--assist-plan");
    }
});

test("status is local and coalesced, one confirmed first scan applies the reviewed choices to its own root", async () => {
    const s = scenario({ folders: ["a", "project"], choices: ["project", "Claude Code", "sonnet"],
        actions: ["Review input", "Back to confirmation", start] });
    s.plan.apiChoices = 4;
    s.plan.registrations = 6;
    s.plan.containers = 2;
    assert.deepEqual(await Promise.all([s.scan.status("project"), s.scan.status("project")]), ["required", "required"]);
    assert.deepEqual(s.commands, [["project", "--scan-status"]]);
    await Promise.all([s.scan.choose(), s.scan.choose()]);
    assert.deepEqual(s.errors, []);
    assert.deepEqual(s.commands.slice(1), [
        ["project", "--scan-status"], ["project", "--assist-plan"],
        ["project", "--assist", "--agent", "claude-code", "--model", "sonnet", "--plan-id", s.plan.id]
    ]);
    assert.match(s.dialogs[0][1], /7 areas/);
    assert.match(s.dialogs[0][1], /4 API choices.*local function names/);
    assert.match(s.dialogs[0][1], /2 containers without a build.*image name/);
    assert.match(s.dialogs[0][1], /6 registration helpers.*use count.*locally/);
    assert.equal(s.dialogs[1][1], s.plan.prompt);
    assert.deepEqual(s.done, [["project", true]]);
    const { last, ai, count } = s.history.summary(projectScope);
    assert.equal(count, 1);
    assert.equal(last.local, false);
    assert.deepEqual([ai.at, ai.agent, ai.model, ai.kind], [last.at, "Claude Code", "sonnet", "initial"]);
    assert.equal(await s.scan.status("project"), "ready");
});

test("normal scan skips agents and questions, assisted rerun uses the explicit Codex model", async () => {
    const local = scenario({ ready: true, choices: ["Normal Scan"] });
    await local.scan.choose();
    assert.deepEqual(local.commands, [["project", "--scan-status"]]);
    assert.deepEqual(local.done, [["project", false]]);
    assert.equal(local.history.summary(projectScope).last.local, true);
    assert.deepEqual(local.history.entries(projectScope), []);
    assert.deepEqual(local.requests, []);
    const s = scenario({ ready: true, choices: ["Full AI-Assisted Scan…", "Codex", "selected-model"],
        agents: ["codex"], models: [{ id: "selected-model" }], actions: [start] });
    await s.scan.choose();
    assert.deepEqual(s.errors, []);
    assert.deepEqual(s.requests, [["model/list", { limit: 100 }], "close"]);
    assert.equal(s.history.summary(projectScope).ai.kind, "full");
    assert.equal(s.history.summary(projectScope).ai.model, "selected-model");
    assert.deepEqual(s.commands.at(-1), ["project", "--assist", "--agent", "codex", "--model", "selected-model", "--plan-id", s.plan.id]);
});

test("an incremental scan reviews only uncovered changes, in as many parts as it needs", async () => {
    const s = scenario({ ready: true, choices: ["AI-Assisted Scan of changes…", "Codex", "selected-model"],
        agents: ["codex"], models: [{ id: "selected-model" }], actions: [start] });
    Object.assign(s.plan, assistedPlan, { maxRounds: 9, pages: 3, incremental: true, technologies: 4 });
    await s.scan.choose();
    assert.deepEqual(s.errors, []);
    assert.match(s.dialogs[0][1], /Up to 9 requests in total \(3 parts, so nothing is left out\)/);
    assert.match(s.dialogs[0][1], /4 technologies and route styles to verify/);
    assert.match(s.dialogs[0][1], /adds the answers to the assisted hints/);
    assert.deepEqual(s.history.entries(projectScope).map(entry => entry.kind), ["changes"]);
    assert.deepEqual(s.commands.slice(1), [
        ["project", "--assist-plan", "--incremental"],
        ["project", "--assist", "--incremental", "--agent", "codex", "--model", "selected-model", "--plan-id", s.plan.id]
    ]);
    // Several repositories are reviewed together, never incrementally.
    const both = scenario({ folders: ["a", "b"], ready: true, choices: ["All repositories", "AI-Assisted Scan of changes…"] });
    await both.scan.choose();
    assert.match(both.errors[0] ?? "unexpected choice", /unexpected choice/);
});

test("the selected model advertises reasoning levels and cancelling the picker never starts an agent", async () => {
    for (const effort of ["high", "Model default", undefined]) {
        const s = scenario({ choices: ["Codex", "example", effort], agents: ["codex"], actions: [start],
            models: [{ id: "example", supportedReasoningEfforts: [{ reasoningEffort: "high" }] }] });
        s.plan.effort = true;
        await s.scan.choose("project");
        assert.deepEqual(s.errors, []);
        assert.equal(s.commands.at(-1).includes("--assist"), !!effort);
        assert.equal(s.commands.at(-1).includes("--effort"), effort === "high");
        assert.equal(s.history.summary(projectScope).count, Number(!!effort));
        assert.equal(s.history.summary(projectScope).ai?.effort, effort === "high" ? "high" : undefined);
    }
});

test("no agent runs on cancellation, missing CLI, lost trust, forged root or invalid model", async () => {
    for (const opts of [{}, { choices: ["Claude Code"] }, { choices: ["Claude Code", "sonnet"] },
        { agents: [] }, { choices: ["Claude Code", "Enter another model ID…"], model: "--flag" },
        { choices: ["Claude Code", "opus"], actions: [workspace => { workspace.isTrusted = false; return start; }] }]) {
        const s = scenario(opts);
        await s.scan.choose("elsewhere");
        assert.deepEqual(s.commands, []);
        await s.scan.choose();
        assert.equal(s.commands.some(c => c[1] === "--assist"), false);
        assert.deepEqual(s.done, []);
        if (opts.agents) {
            assert.deepEqual(s.menus[0], ["Codex", "Claude Code", "Gemini"]);
            assert.ok(s.options[0].every(i => i.disabled));
        }
    }
    const s = scenario();
    s.workspace.isTrusted = false;
    await s.scan.choose();
    assert.equal(await s.scan.status("project"), "unavailable");
    assert.deepEqual(s.commands, []);
});

test("a failed agent never silently runs a normal scan or retries", async () => {
    const s = scenario({ fail: true, choices: ["Claude Code", "haiku"], actions: [start] });
    await s.scan.choose();
    assert.match(s.errors[0], /Input changed/);
    assert.equal(await s.scan.status("project"), "required");
    assert.equal(s.commands.filter(c => c[1] === "--assist").length, 1);
    assert.deepEqual(s.done, []);
    assert.equal(s.history.summary(projectScope).last, undefined);
    assert.deepEqual(s.history.entries(projectScope), []);
});

test("the map's scan menu skips the mode question, still asks for the scope and never skips a first assisted scan", async () => {
    const local = scenario({ ready: true });
    await local.scan.choose("project", "normal");
    assert.deepEqual(local.done, [["project", false]]);
    const changes = scenario({ ready: true, choices: ["Codex", "selected-model"], agents: ["codex"], models: [{ id: "selected-model" }], actions: [start] });
    await changes.scan.choose("project", "changes");
    assert.deepEqual(changes.errors, []);
    assert.deepEqual(changes.commands[1], ["project", "--assist-plan", "--incremental"]);
    const full = scenario({ ready: true, choices: ["Codex", "selected-model"], agents: ["codex"], models: [{ id: "selected-model" }], actions: [start] });
    await full.scan.choose("project", "full");
    assert.deepEqual(full.commands[1], ["project", "--assist-plan"]);
    // A batch has no incremental scan: the dialog asks for the mode instead.
    const both = scenario({ folders: ["a", "b"], ready: true, choices: ["All repositories", "Normal Scan"] });
    await both.scan.choose("a", "changes");
    assert.deepEqual(both.done.map(([root]) => root), ["a", "b"]);
    // The first scan learns the conventions: a Normal Scan from the menu cannot skip it.
    const first = scenario({ ready: false, choices: [] });
    await first.scan.choose("project", "normal");
    assert.deepEqual(first.done, []);
    assert.deepEqual(first.commands.map(c => c[1]), ["--scan-status", "--assist-plan"]);
});
