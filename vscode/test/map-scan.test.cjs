const { test } = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");

function scenario({ ready = false, choices = [], actions = [], agents = ["claude-code"], model = "custom",
    folders = ["project"], models = [], fail = false } = {}) {
    const commands = [], done = [], errors = [], dialogs = [], requests = [];
    const workspace = { isTrusted: true };
    const ui = {
        active: true,
        progress: () => {},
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
        end: (kind, message, detail) => { if (kind === "error") errors.push(detail); }
    };
    ui.pick = async items => {
        const label = choices.shift();
        if (label === undefined) return;
        const choice = items.find(i => i.label === label);
        assert.ok(choice, "unexpected choice " + label);
        return choice;
    };
    const load = Module._load;
    Module._load = function (id, ...args) {
        if (id === "vscode") return { workspace };
        if (id === "./codex-client") return { CodexClient: { open: async () => ({
            request: async (method, params) => { requests.push([method, params]); return { data: models }; },
            close: () => requests.push("close")
        }) } };
        return load.call(this, id, ...args);
    };
    const file = require.resolve("../out/map-scan");
    delete require.cache[file];
    let ProjectScan, runScanCommand;
    try { ({ ProjectScan, runScanCommand } = require(file)); } finally { Module._load = load; }
    const plan = { version: 1, id: "c".repeat(64), agents, prompt: "Exact metadata", directories: 2, clients: 1, responsibilities: 7 };
    const scan = new ProjectScan(() => folders.map(id => ({ id, name: id })), async (root, args) => {
        commands.push([root, ...args]);
        if (args[0] === "--scan-status") return { version: 1, initialized: ready };
        if (args[0] === "--workspace-plan" && args.includes("--peer")) {
            return { ...plan, version: 3, contracts: 2, repositories: folders.length,
                context: folders.flatMap((_, root) => plan.context.map(c => ({ ...c, root }))) };
        }
        if (args[0] === "--assist-plan") return plan;
        if (fail === true || fail === root) throw Error("Input changed");
        ready = true;
        return { version: 1, initialized: true, repositories: folders.length };
    }, async (...args) => done.push(args), () => ui, async roots => shown.push(roots.map(r => r.id)));
    const shown = [];
    return { scan, workspace, commands, done, errors, dialogs, requests, plan, shown, runScanCommand };
}

const start = "Start AI-Assisted Scan";
const assistedPlan = { version: 2, maxRounds: 3, guide: "Review the evidence",
    context: [{ tool: "readDocs", file: "README.md", evidence: ["Our mobile client uses the API."] }] };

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
    assert.equal(await s.scan.status("project"), "ready");
});

test("normal scan skips agents and questions, assisted rerun uses the explicit Codex model", async () => {
    const local = scenario({ ready: true, choices: ["Normal Scan"] });
    await local.scan.choose();
    assert.deepEqual(local.commands, [["project", "--scan-status"]]);
    assert.deepEqual(local.done, [["project", false]]);
    assert.deepEqual(local.requests, []);
    const s = scenario({ ready: true, choices: ["Full AI-Assisted Scan…", "Codex", "selected-model"],
        agents: ["codex"], models: [{ id: "selected-model" }], actions: [start] });
    await s.scan.choose();
    assert.deepEqual(s.errors, []);
    assert.deepEqual(s.requests, [["model/list", { limit: 100 }], "close"]);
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
        if (opts.agents) assert.match(s.errors[0], /requires/);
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
