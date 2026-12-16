// Runs against the VS Code editor in an isolated workspace, no Owlr CLI or hooks.
const vscode = require("vscode");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

exports.run = async () => {
    const log = line => fs.appendFileSync(process.env.OWLR_TEST_LOG, line + "\n");
    const waitFor = async (condition, message) => {
        for (let i = 0; i < 100; i++) {
            if (condition()) return;
            await new Promise(resolve => setTimeout(resolve, 50));
        }
        assert.fail(message);
    };
    const harness = vscode.extensions.getExtension("local.owlr-blame-harness");
    assert.ok(harness, "the isolated host harness was not loaded");
    const { workspaceState: state } = await harness.activate();
    const subscriptions = [];
    const context = { subscriptions, workspaceState: state,
        extensionUri: vscode.Uri.file(process.env.OWLR_EXTENSION) };
    const file = vscode.Uri.joinPath(vscode.workspace.workspaceFolders[0].uri, "blame.txt");
    const rows = () => state.get("aiBlame.v1")?.[0]?.[1]?.lines;
    const fileTabs = () => vscode.window.tabGroups.all.flatMap(group => group.tabs).filter(tab => tab.input instanceof vscode.TabInputText && tab.input.uri.toString() === file.toString());
    try {
        const { createAttribution } = require(path.join(process.env.OWLR_EXTENSION, "out/attribution-editor"));
        const record = createAttribution(context);
        await vscode.commands.executeCommand("owlr.toggleAttribution");
        fs.writeFileSync(file.fsPath, "a\nb\nc\n");
        const doc = await vscode.workspace.openTextDocument(file);
        const editor = await vscode.window.showTextDocument(doc, { preview: false });
        record(doc, [[1,1]], { agent: "Codex", title: "Host fixture", time: 123 });
        await waitFor(() => rows()?.[0][0] === 1, "original attribution was not saved");
        assert.equal(await editor.edit(edit => edit.insert(new vscode.Position(0,0), "new\n")), true);
        await waitFor(() => rows()?.[0][0] === 2, "insert did not shift attribution");
        assert.equal(await doc.save(), true);
        assert.equal(await vscode.window.tabGroups.close(fileTabs()), true);
        await waitFor(() => fileTabs().length === 0, "the original editor tab remained open");
        // Recreate the controller (as on extension activation), using the real
        // workspace storage, then ensure its restored marker survives reopening.
        subscriptions.splice(0).forEach(item => item.dispose());
        createAttribution(context);
        const unchanged = await vscode.workspace.openTextDocument(file);
        await vscode.window.showTextDocument(unchanged, { preview: false });
        assert.equal(rows()[0][0], 2);
        assert.equal(await vscode.window.tabGroups.close(fileTabs()), true);
        await waitFor(() => fileTabs().length === 0, "the unchanged editor tab remained open");
        fs.writeFileSync(file.fsPath, "external\nnew\na\nb\nc\n");
        const replaced = await vscode.workspace.openTextDocument(file);
        await vscode.window.showTextDocument(replaced, { preview: false });
        await waitFor(() => /^external/.test(replaced.getText()), "the editor did not reload the external change");
        await waitFor(() => state.get("aiBlame.v1")?.length === 0, "external edit did not clear attribution");
        const reopenedEditor = await vscode.window.showTextDocument(replaced, { preview: false });
        const { createAttribution: factory } = require(path.join(process.env.OWLR_EXTENSION, "out/attribution-editor"));
        subscriptions.splice(0).forEach(item => item.dispose());
        const recordAgain = factory(context);
        recordAgain(replaced, [[1,1], [3,3]], { agent: "Codex", title: "Fixture", time: 123 });
        await waitFor(() => rows()?.length === 2, "could not save two markers");
        assert.equal(await reopenedEditor.edit(edit => edit.replace(replaced.lineAt(1).range, "manually changed")), true);
        await waitFor(() => rows()?.length === 1 && rows()[0][0] === 3, "manual rewrite did not clear only the touched marker");
        log("PASS real VS Code: shift on editor edit, unchanged reopen, external rewrite clears, manual rewrite only clears touched marker");
        log("done");
    } catch (error) {
        log(error.stack ?? String(error));
        throw error;
    } finally {
        subscriptions.forEach(item => item.dispose());
    }
};
