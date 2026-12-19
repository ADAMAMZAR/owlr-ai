const vscode = require("vscode");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const log = message => fs.appendFileSync(process.env.OWLR_TEST_LOG, message + "\n");
async function until(check) {
    for (let i = 0; i < 200; i++) {
        if (check()) return;
        await new Promise(resolve => setTimeout(resolve, 75));
    }
    assert.fail("Timed out waiting for " + check);
}

async function checkUndo(impacts, roots) {
    const root = roots[1].id;
    const fixture = path.join(path.dirname(process.env.OWLR_TEST_LOG), "services");
    assert.equal(path.relative(fs.realpathSync(fixture), root), "");
    const file = path.join(root, "undo.txt");
    const cli = path.join(process.env.CARGO_HOME, "bin", process.platform === "win32" ? "owlr.exe" : "owlr");
    const hook = (agent, payload) => require("node:child_process").execFileSync(cli,
        ["hook", "--agent", agent, ...agent === "antigravity" ? [] : ["--editor"]],
        { cwd: root, windowsHide: true, input: JSON.stringify({ cwd: root, ...payload }) });
    const gemini = (hookEventName, id) => hook("antigravity", {
        modelName: "gemini", conversationId: "map-undo", workspacePaths: [root], hookEventName,
        toolCall: { id, name: "edit_file", args: { Path: file } }
    });
    const report = selection => impacts.report(root, selection, undefined, { nodes: [] }, 0, roots);
    const writes = selection => report(selection).rows.filter(r => r.file === "undo.txt" && r.kind === "edited");
    const chat = "chat:Gemini/map-undo";
    fs.writeFileSync(file, "original\n");
    for (const [id, text] of [["one", "first\n"], ["two", "first\nsecond\n"]]) {
        gemini("PreToolUse", id);
        fs.writeFileSync(file, text);
        gemini("PostToolUse", id);
        gemini("Stop", id);
        await until(() => writes(chat)[0]?.lines?.[0] === (id === "one" ? 1 : 2));
    }
    const prompt = report("prompt:Gemini").selected;
    assert.deepEqual(writes(prompt)[0].lines, [1, 0]);
    fs.writeFileSync(file, "first\n");
    await until(() => !writes(prompt).length && writes(chat)[0]?.lines?.[0] === 1);
    fs.writeFileSync(file, "original\n");
    await until(() => !writes(chat).length);
    fs.writeFileSync(file, "first\nsecond\n");
    await until(() => writes(prompt).length === 1 && writes(chat)[0]?.lines?.[0] === 2);
    log("ok   Gemini hooks, external Undo across prompts and Redo refresh the chat without another hook");

    const editor = await vscode.window.showTextDocument(vscode.Uri.file(file));
    const doc = editor.document;
    await until(() => doc.getText() === "first\nsecond\n");
    const range = new vscode.Range(new vscode.Position(1, 0), doc.positionAt(doc.getText().length));
    assert.ok(await editor.edit(edit => edit.delete(range)));
    await until(() => doc.isDirty && !writes(prompt).length);
    assert.equal(fs.readFileSync(file, "utf8"), "first\nsecond\n");
    await vscode.commands.executeCommand("undo");
    await until(() => writes(prompt).length === 1);
    await vscode.commands.executeCommand("redo");
    await until(() => doc.isDirty && !writes(prompt).length);
    await vscode.commands.executeCommand("workbench.action.files.revert");
    await until(() => !doc.isDirty && writes(prompt).length === 1);
    log("ok   Unsaved changes, editor Undo, Redo and discard take precedence over the disk at the right time");

    for (const agent of ["codex", "claude-code"]) {
        const codex = agent === "codex", id = "map-" + agent;
        fs.writeFileSync(file, "first\nsecond\nthird\n");
        hook(agent, { hook_event_name: "PostToolUse", session_id: id, turn_id: "edit", tool_use_id: id,
            tool_name: codex ? "apply_patch" : "Edit", tool_input: codex
                ? { command: "*** Begin Patch\n*** Update File: undo.txt\n@@\n second\n+third\n*** End Patch" }
                : { file_path: file, old_string: "second", new_string: "second\nthird" },
            tool_response: codex ? {} : { structuredPatch: [{ newStart: 2, lines: [" second", "+third"] }] } });
        // An unknown selection falls back to the latest chats. Wait for this
        // receipt before restoring the disk or it may only see the first edit.
        await until(() => report(id + "/edit").selected === id + "/edit" && writes(id + "/edit").length === 1);
        assert.deepEqual(writes(id + "/edit")[0].lines, [1, 0]);
        fs.writeFileSync(file, "first\nsecond\n");
        await until(() => !writes(id + "/edit").length && writes(chat).length === 1);
        assert.deepEqual(writes(chat)[0].lines, [2, 1]);
        log("ok   Undo after the " + agent + " hook keeps Gemini's earlier changes");
    }
}

exports.run = async () => {
    try {
        log("VS Code " + vscode.version + " on " + process.platform);
        assert.ok(vscode.workspace.isTrusted);
        await vscode.extensions.getExtension("JJordan0C.owlr").activate();
        const panel = await vscode.commands.executeCommand("owlr.showMap");
        await until(() => panel?.overview?.nodes?.length === 2);
        const roots = panel.source.roots();
        assert.deepEqual(roots.map(r => r.name), ["Portal", "Services"]);
        const file = "lib/main.dart";
        assert.deepEqual(panel.overview.search(file).fileRoots, roots.map(r => r.id));
        await until(() => panel.overview.links.length === 1);
        assert.equal(panel.overview.links[0].request, "GET /items");
        assert.equal(panel.scene.edges[0].style, "candidate");
        log("ok   Workspace search and the HTTP candidate retain their roots");
        const setup = vscode.commands.executeCommand("owlr.scanProject");
        await until(() => panel.scanUI.current?.kind === "choice");
        assert.equal(panel.scanUI.current.items[0].label, "All repositories");
        await panel.receive({ type: "scanAnswer", serial: panel.scanUI.serial, index: 0 });
        await until(() => panel.scanUI.current?.items?.[0]?.label === "Normal Scan");
        await panel.receive({ type: "scanAnswer", serial: panel.scanUI.serial });
        await setup;
        assert.equal(panel.scanUI.current.kind, "close");
        log("ok   Scan opens in the map, offers scope and mode, and cancels without launching an agent");
        if (vscode.env.uriScheme.toLowerCase().includes("antigravity")) {
            const review = vscode.commands.executeCommand("owlr.scanProject");
            const choose = async label => {
                await until(() => panel.scanUI.current?.items?.some(item => item.label === label));
                const index = panel.scanUI.current.items.findIndex(item => item.label === label);
                await panel.receive({ type: "scanAnswer", serial: panel.scanUI.serial, index });
            };
            await choose("All repositories");
            await choose("Full AI-Assisted Scan…");
            await until(() => panel.scanUI.current?.items?.some(item => item.label === "Gemini"));
            const providers = panel.scanUI.current.items;
            assert.deepEqual(providers.map(p => p.label), ["Codex", "Claude Code", "Gemini"]);
            const gemini = providers.find(p => p.label === "Gemini");
            assert.equal(gemini.disabled, false);
            assert.match(gemini.description, /^Antigravity (· Google extension backend|CLI)$/);
            // Stop before listing models or launching any provider.
            await panel.receive({ type: "scanAnswer", serial: panel.scanUI.serial });
            await review;
            assert.equal(panel.scanUI.current.kind, "close");
            log("ok   Antigravity offers Gemini via " + gemini.description + " and cancels before sending");
        }
        const normal = vscode.commands.executeCommand("owlr.scanProject");
        await until(() => panel.scanUI.current?.items?.[0]?.label === "All repositories");
        await panel.receive({ type: "scanAnswer", serial: panel.scanUI.serial, index: 0 });
        await until(() => panel.scanUI.current?.items?.[0]?.label === "Normal Scan");
        await panel.receive({ type: "scanAnswer", serial: panel.scanUI.serial, index: 0 });
        await normal;
        assert.equal(panel.scanUI.current.kind, "done", panel.scanUI.current.detail);
        assert.equal(panel.overview.links.length, 1);
        const history = panel.source.scanHistory;
        assert.equal(history.summary(roots).last.local, true);
        assert.deepEqual(history.entries(roots), []);
        log("ok   Normal Scan refreshes both snapshots and matches their calls without AI");
        for (const root of roots) {
            await panel.receive({ type: "root", root: root.id, file });
            await until(() => panel.scene?.navigation?.reveal === "file:" + file && panel.root === root.id).catch(error => {
                log(JSON.stringify({ root: root.name, sameRoot: panel.root === root.id,
                    stillAvailable: panel.source.roots().some(r => r.id === root.id), at: panel.scene?.navigation?.at,
                    revealed: panel.scene?.navigation?.reveal, nodes: panel.scene?.nodes.map(n => n.id) }));
                throw error;
            });
            await panel.receive({ type: "open", root: root.id, file });
            await until(() => {
                const uri = vscode.window.activeTextEditor?.document.uri;
                return uri && path.relative(root.id, uri.fsPath) === path.normalize(file);
            });
            log("ok   " + root.name + " opens its own " + file);
        }
        const editor = vscode.window.activeTextEditor;
        const doc = editor.document;
        // Only edit the generated file inside the test runner's temporary directory.
        const fixture = path.join(path.dirname(process.env.OWLR_TEST_LOG), "services", file);
        assert.equal(path.relative(fs.realpathSync(fixture), fs.realpathSync(doc.uri.fsPath)), "");
        for (const name of ["First", "Second"]) {
            const range = new vscode.Range(new vscode.Position(0, 0), doc.positionAt(doc.getText().length));
            assert.ok(await editor.edit(edit => edit.replace(range, "class " + name + " {}\n")));
            assert.ok(await doc.save());
            await until(() => panel.model?.symbols?.[file]?.[0]?.name === name);
        }
        await vscode.commands.executeCommand("owlr.revealInMap", doc.uri);
        await until(() => panel.scene?.navigation?.reveal === "file:" + file);
        log("ok   Automatic snapshots and Reveal File in Project Map");
        await panel.visit(roots[1].id);
        const navigate = at => panel.receive({ type: "navigate", root: panel.root, group: panel.group, revision: panel.revision, at });
        // A split editor can legitimately collapse the same overview into ranges.
        await panel.receive({ type: "size", width: 262, height: 598 });
        const ranges = panel.scene.nodes.filter(n => n.id.startsWith("range:"));
        assert.ok(ranges.length > 1);
        const reached = new Set();
        for (const range of ranges) {
            await navigate(range.target);
            panel.scene.nodes.forEach(n => reached.add(n.id));
        }
        assert.ok(reached.has("pkg:api"));
        await navigate({});
        await panel.receive({ type: "size", width: 1100, height: 600 });
        assert.ok(panel.scene.nodes.some(n => n.id === "pkg:api"));
        const apps = panel.scene.nodes.filter(n => n.role === "frontend");
        assert.deepEqual(apps.map(n => n.label).sort(), ["admin / app", "mobile / app"]);
        assert.deepEqual(apps.map(n => n.technology).sort(), ["Flutter", "React"]);
        assert.equal(panel.scene.edges.filter(e => !e.from.startsWith("root:") && e.to === "pkg:api" && e.style === "candidate").length, 2);
        assert.ok(panel.scene.edges.some(e => e.from === "root:0" && e.to === "pkg:api" && e.style === "candidate"));
        assert.ok(panel.scene.nodes.some(n => n.root === roots[0].id));
        log("ok   Incoming workspace traffic is attached to the serving application");
        await navigate(apps.find(n => n.technology === "Flutter").target);
        const pages = panel.scene.nodes.find(n => n.area === "pages");
        assert.ok(pages && panel.scene.nodes.some(n => n.area === "client"));
        const trace = panel.explorer.relations.inspect(pages).trace;
        assert.equal(trace?.label, "items");
        assert.equal(trace.steps.filter(s => s.candidate).length, 1);
        assert.ok(trace.steps.some(s => s.file === "api/routes/items.py"));
        await navigate(pages.target);
        assert.equal(panel.scene.nodes[0].file, "mobile/app/lib/screens/catalog.dart");
        await panel.receive({ type: "view", view: "structure" });
        assert.equal(panel.scene.navigation.at.tree, "mobile/app");
        await navigate(panel.scene.nodes.find(n => n.label === "lib").target);
        assert.ok(panel.scene.nodes.some(n => n.label === "screens"));
        await panel.receive({ type: "view", view: "architecture" });
        assert.equal(panel.scene.navigation.at.area, "pages");
        await navigate({ pkg: "api" });
        assert.ok(panel.scene.nodes.some(n => n.area === "support"));
        assert.ok(panel.scene.edges.some(e => e.to === "db"));
        const api = panel.scene.nodes.find(n => n.area === "api");
        assert.equal(panel.explorer.relations.inspect(api).api, "api");
        await navigate({ catalog: "api", pkg: "api" });
        assert.equal(panel.view, "api");
        assert.deepEqual(panel.scene.api.protocols.map(p => p.id), ["http", "ws"]);
        await navigate({ catalog: "api", pkg: "api", protocol: "ws" });
        assert.equal(panel.scene.api.total, 1);
        const ws = panel.scene.nodes[0].api.rows[0];
        assert.equal(ws.method, "WS");
        await navigate(ws.target);
        assert.equal(panel.scene.navigation.at.protocol, "ws");
        assert.equal(panel.scene.api.selection.path, "/items");
        assert.deepEqual(panel.scene.api.selection.callers, []);
        assert.equal(panel.scene.api.selection.source, "FastAPI wrapper");
        assert.equal(panel.scene.api.selection.line, 10);
        log("ok   A saved WebSocket convention resolves to the current decorator on a local scan");
        await navigate({ catalog: "api", pkg: "api", protocol: "http" });
        assert.equal(panel.scene.api.total, 1);
        log("ok   protocol navigation separates HTTP and WebSocket on a shared path");
        const router = panel.scene.nodes.find(n => n.detail === "routes/items.py");
        assert.ok(router?.api?.rows?.length);
        assert.equal(router.api.rows[0].method, "GET");
        const impacts = panel.source.impacts;
        const route = router.api.rows[0];
        impacts.record(panel.root, "api-demo", "Codex", path.join(panel.root, router.file), "edited", Date.now(),
            [{ start: 6, inserted: ["    authorize()"], removed: [] }]);
        const report = impacts.report(panel.root, "api-demo", panel.explorer, panel.scene);
        assert.equal(new Map(report.marks).get(route.id), "edited");
        assert.deepEqual(report.latestTarget, route.target);
        await navigate(router.api.rows[0].target);
        const handler = panel.scene.nodes[0];
        assert.equal(handler.file, "api/routes/items.py");
        const reference = panel.scene.api.selection.references.find(r => r.name === "authorize");
        assert.equal(reference?.file, "api/auth.py");
        assert.equal(reference.line, 1);
        const openSource = async ({ file, line }) => {
            const root = panel.root;
            const column = panel.fileColumn();
            await panel.receive({ type: "open", file, line, root, revision: panel.revision });
            await until(() => vscode.window.activeTextEditor?.selection.active.line === line - 1 &&
                path.relative(root, vscode.window.activeTextEditor.document.uri.fsPath) === path.normalize(file)).catch(error => {
                const active = vscode.window.activeTextEditor;
                log(JSON.stringify({ file, line, sameRoot: panel.root === root,
                    active: active && path.relative(root, active.document.uri.fsPath), activeLine: active && active.selection.active.line + 1,
                    visible: vscode.window.visibleTextEditors.map(e => path.relative(root, e.document.uri.fsPath)) }));
                throw error;
            });
            assert.equal(panel.root, root);
            assert.equal(vscode.window.activeTextEditor.viewColumn, column, "API jumps stay in the source group beside the map");
        };
        await openSource(reference);
        log("ok   API activity matches the handler body and a resolved reference opens its declaration");
        assert.ok(handler.line > 0);
        await openSource(handler);
        assert.ok(panel.model.cleanup);
        log("ok   Routes & API reaches the exact handler source line and the normal scan includes cleanup coverage");
        await panel.visit(roots[1].id);
        await panel.receive({ type: "size", width: 1100, height: 600 });
        log("ok   Local grouping, file tree, separate navigation and a tentative path to a schema");
        await panel.receive({ type: "view", view: "data" });
        const mongo = panel.scene.nodes.find(n => n.label === "MongoDB");
        assert.ok(panel.scene.data.databases && mongo.data.summary.includes("collection"));
        await navigate(mongo.target);
        const items = panel.scene.nodes.find(n => n.label === "items");
        assert.equal(panel.scene.data.areas[items.data.area].store, "MongoDB");
        assert.ok(items.rows.some(row => row.data.link?.embedded && row.data.link.label === "Price"));
        await navigate(items.target);
        const rows = panel.scene.nodes[0].rows;
        assert.ok(rows.some(row => row.text === "Index" && row.value === "sku · unique"));
        // Opening a source beside the map can leave the webview narrower than a second card.
        await panel.receive({ type: "size", width: 480, height: 600 });
        assert.equal(panel.scene.nodes.length, 1);
        assert.ok(panel.scene.nodes[0].rows.some(row => row.value === "Price" && row.target?.data));
        await panel.receive({ type: "size", width: 1100, height: 600 });
        assert.ok(panel.scene.nodes.some(n => n.label === "Price" && n.rows?.some(row => row.text === "currency" && row.value === "str")));
        const read = rows.find(row => row.text.includes("read · find_all"));
        assert.equal(read.file, "api/catalog.py");
        await panel.receive({ type: "open", root: panel.root, revision: panel.revision, file: read.file, line: read.line });
        await until(() => vscode.window.activeTextEditor?.document.fileName.endsWith("catalog.py"));
        assert.equal(vscode.window.activeTextEditor.selection.start.line, 2);
        await navigate(rows.find(row => row.target).target);
        assert.ok(panel.scene.nodes[0].rows.some(row => row.note === "ge=0"));
        await panel.receive({ type: "view", view: "architecture" });
        // Opening the source above causes a deferred narrow resize. Check
        // the intended full-width scene before another host resize arrives.
        const fullWidth = panel.receive({ type: "size", width: 1100, height: 600 });
        assert.ok(panel.scene.nodes.some(n => n.id === "pkg:api"), JSON.stringify({
            view: panel.view, at: panel.scene.navigation?.at, size: panel.size, nodes: panel.scene.nodes.map(n => n.id)
        }));
        assert.ok(panel.scene.groups.some(g => g.deployment));
        assert.ok(panel.scene.nodes.some(n => n.target?.item && n.label === "server"));
        await fullWidth;
        log("ok   Duplicate app names, wrapper candidates, MongoDB documents, embedded fields and access locations");
        const containers = panel.scene.nodes.find(n => n.target?.infra === "containers");
        assert.ok(containers);
        await navigate(containers.target);
        assert.equal(panel.scene.edges[0].deployment.relation, "build");
        const service = panel.scene.nodes.find(n => n.label === "server");
        assert.equal(service.line, 2);
        const openService = () => panel.receive({ type: "open", root: panel.root, file: service.file,
            line: service.line, revision: panel.revision });
        await openService();
        await until(() => vscode.window.activeTextEditor?.document.fileName.endsWith("compose.yaml"));
        const { document, viewColumn } = vscode.window.activeTextEditor;
        await vscode.window.showTextDocument(document, { viewColumn, preview: false });
        await vscode.window.showTextDocument(vscode.Uri.file(path.join(panel.root, "api/Dockerfile")), { viewColumn });
        await openService();
        await openService();
        await until(() => vscode.window.activeTextEditor?.document === document);
        assert.equal(vscode.window.activeTextEditor.viewColumn, viewColumn);
        assert.equal(vscode.window.activeTextEditor.selection.start.line, 1);
        const copies = vscode.window.tabGroups.all.flatMap(g => g.tabs).filter(t =>
            t.input instanceof vscode.TabInputText && t.input.uri.toString() === document.uri.toString());
        assert.equal(copies.length, 1);
        await navigate({});
        log("ok   Infrastructure opens the declared line and repeated visits reuse the existing inactive tab");
        const config = path.join(path.dirname(process.env.OWLR_TEST_LOG), "services", ".owlr/project.json");
        const original = fs.readFileSync(config, "utf8");
        fs.writeFileSync(config, '{"version":1}');
        await until(() => panel.header?.setup && !panel.model);
        await panel.receive({ type: "refresh", root: panel.root });
        assert.equal(panel.model, undefined);
        await panel.visit("owlr:workspace");
        await until(() => panel.overview?.pending.length === 1);
        assert.deepEqual(panel.overview.pending, [roots[1].id]);
        assert.equal(panel.overview.links.length, 0);
        assert.ok(panel.overview.models[0]);
        fs.writeFileSync(config, original);
        await until(() => panel.overview?.links?.length === 1);
        log("ok   Manual settings alone lock one repository. Restoring validated hints resumes local scanning.");
        const portal = path.join(path.dirname(process.env.OWLR_TEST_LOG), "workspace");
        const client = "lib/catalog/items.dart";
        const settings = path.join(portal, ".owlr/project.json");
        const hints = JSON.parse(fs.readFileSync(settings, "utf8"));
        hints.assisted.httpClients = [{ file: client, receiver: "catalogClient" }];
        fs.writeFileSync(path.join(portal, client), "catalogClient.get('/items');\n");
        fs.writeFileSync(settings, JSON.stringify(hints));
        await until(() => panel.overview?.models[0]?.possibleCalls?.length === 1);
        assert.equal(panel.overview.models[0].clientCalls.length, 0);
        assert.equal(panel.overview.links.length, 1);
        assert.equal(panel.overview.links[0].caller, client);
        assert.equal(panel.scene.edges[0].style, "candidate");
        log("ok   A configured client contributes only a dashed HTTP candidate across repositories.");
        // These repositories are temporary fixtures. Simulate only the
        // native confirmation, exercising the real chooser, CLI and watchers.
        const confirmReset = panel.scanUI.confirmReset;
        const reset = async (label, approve) => {
            let confirmations = 0;
            panel.scanUI.confirmReset = async (_question, detail) => {
                confirmations++;
                assert.ok(detail.includes(roots[1].id));
                assert.equal(detail.includes(roots[0].id), label === "All repositories");
                return approve;
            };
            const action = panel.receive({ type: "scan", mode: "reset", root: panel.root, revision: panel.revision });
            await until(() => panel.scanUI.current?.kind === "choice");
            const index = panel.scanUI.current.items.findIndex(i => i.label === label);
            assert.ok(index >= 0);
            await panel.receive({ type: "scanAnswer", serial: panel.scanUI.serial, index });
            await action;
            assert.equal(confirmations, 1);
            assert.equal(panel.scanUI.current.kind, approve ? "done" : "close", panel.scanUI.current.detail);
        };
        try {
            // Seed only the metadata on these fixtures, without sending a prompt.
            await history.record(roots.map(r => r.id), { kind: "full", agent: "Gemini", model: "gemini-test",
                durationMs: 65600, totalTokens: 8123 });
            await reset("Services", false);
            assert.equal(fs.readFileSync(config, "utf8"), original);
            assert.equal(history.summary([roots[1]]).ai.model, "gemini-test");
            await reset("Services", true);
            await until(() => panel.header?.setup && !panel.model && !panel.scene);
            assert.equal(panel.root, roots[1].id);
            assert.equal(history.summary([roots[1]]).last, undefined);
            assert.equal(history.summary([roots[0]]).ai.model, "gemini-test");
            const manual = JSON.parse(original);
            delete manual.assisted;
            assert.deepEqual(JSON.parse(fs.readFileSync(config, "utf8")), manual);
            assert.deepEqual(JSON.parse(fs.readFileSync(settings, "utf8")), hints);
            fs.writeFileSync(config, original);
            await until(() => !panel.header?.setup && panel.model);
            await panel.visit("owlr:workspace");
            await reset("All repositories", true);
            await until(() => panel.header?.setup && !panel.scene && panel.overview?.pending.length === 2);
            assert.equal(panel.root, "owlr:workspace");
            assert.equal(history.summary(roots).last, undefined);
            assert.deepEqual(history.entries(roots).map(e => [e.model, e.durationMs, e.totalTokens]), [["gemini-test", 65600, 8123]]);
            log("ok   Reset clears last scan times and keeps one joint AI history entry");
            assert.ok(!JSON.parse(fs.readFileSync(settings, "utf8")).assisted);
            assert.ok(!JSON.parse(fs.readFileSync(config, "utf8")).assisted);
            log("ok   Reset keeps manual settings and returns one folder or the entire workspace to first setup");
        } finally {
            panel.scanUI.confirmReset = confirmReset;
        }
        await checkUndo(impacts, roots);
        log("done");
    } catch (error) {
        log(error.message);
        throw error;
    }
};
