import * as vscode from "vscode";
import { AttributionStore, digest } from "./attribution";
import type { AttributionPatch } from "./change-attribution";
import type { Attribution, Entry } from "./attribution";
import type { Agent } from "./groups";

const STORE = "aiBlame.v1";
const KNOWN: Agent[] = ["Claude Code", "Codex", "Codex Desktop", "Gemini"];

export function createAttribution(context: vscode.ExtensionContext) {
    const state = context.workspaceState;
    const store = new AttributionStore(state.get(STORE));
    // Hold a single hidden predecessor for an open document. Never restore it
    // merely because the file content happens to change again.
    const pending = new WeakMap<vscode.TextDocument, { previous: Entry; next: string }>();
    const hashes = new WeakMap<vscode.TextDocument, string>();
    let enabled = state.get("aiBlame.enabled", false);
    const known = new Set<Agent>([...KNOWN, ...store.saved().flatMap(([, entry]) => entry.lines.map(([, by]) => by.agent))]);
    const savedAgents = state.get<Agent[]>("aiBlame.agents");
    let agents = savedAgents && new Set(savedAgents);
    const styleIndex = (agent: Agent) => {
        const index = KNOWN.indexOf(agent);
        return index < 0 ? KNOWN.length : index;
    };
    const styles = Array.from({ length: KNOWN.length + 1 }, (_, index) => vscode.window.createTextEditorDecorationType({
        gutterIconPath: vscode.Uri.joinPath(context.extensionUri, "media", "blame-" + index + ".svg"),
        gutterIconSize: "contain"
    }));
    const key = (doc: vscode.TextDocument) => doc.uri.toString();
    const eligible = (doc: vscode.TextDocument) => doc.uri.scheme === "file" && vscode.workspace.getWorkspaceFolder(doc.uri);
    let writes = Promise.resolve();
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const saveNow = () => {
        if (timer) clearTimeout(timer);
        timer = undefined;
        const snapshot = store.saved();
        writes = writes.then(() => state.update(STORE, snapshot)).catch(error => console.warn("Owlr AI Blame state:", error));
        return writes;
    };
    const scheduleSave = () => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(saveNow, 300);
    };
    const observe = (doc: vscode.TextDocument) => {
        if (!eligible(doc)) return "";
        const uri = key(doc);
        const previous = store.entry(uri);
        if (!previous) return "";
        const hash = digest(doc.getText());
        hashes.set(doc, hash);
        if (previous.digest !== hash) {
            // Opening a file for replay can precede its verified receipt.
            // Hide stale offsets immediately, just as on a clean reload.
            pending.set(doc, { previous, next: hash });
            store.clear(uri);
            scheduleSave();
        }
        return hash;
    };
    const repaint = (doc?: vscode.TextDocument) => {
        for (const editor of vscode.window.visibleTextEditors) {
            if (doc && editor.document !== doc) continue;
            const file = editor.document;
            const lines = enabled ? store.lines(key(file), hashes.get(file) ?? observe(file)) : undefined;
            const decorations: vscode.DecorationOptions[][] = styles.map(() => []);
            for (const [line, by] of lines ?? []) {
                if (line >= file.lineCount || (agents && !agents.has(by.agent))) continue;
                const hover = new vscode.MarkdownString();
                hover.appendText(by.agent + " · " + by.title + " · " + new Date(by.time).toLocaleString());
                decorations[styleIndex(by.agent)].push({ range: file.lineAt(line).range, hoverMessage: hover });
            }
            styles.forEach((style, i) => editor.setDecorations(style, decorations[i]));
        }
    };
    context.subscriptions.push(
        { dispose: () => styles.forEach(style => style.dispose()) },
        vscode.commands.registerCommand("owlr.toggleAttribution", async () => {
            enabled = !enabled;
            await state.update("aiBlame.enabled", enabled);
            repaint();
            void vscode.window.setStatusBarMessage("Owlr AI Blame " + (enabled ? "enabled" : "hidden"), 2500);
        }),
        vscode.commands.registerCommand("owlr.filterAttribution", async () => {
            const items = Array.from(known, agent => ({ label: agent, picked: agents?.has(agent) ?? true }));
            const selection = await vscode.window.showQuickPick(items, { canPickMany: true, title: "Owlr AI Blame: Filter Agents" });
            if (!selection) return;
            agents = new Set(selection.map(item => item.label));
            await state.update("aiBlame.agents", Array.from(agents));
            repaint();
        }),
        vscode.workspace.onDidOpenTextDocument(observe),
        vscode.window.onDidChangeVisibleTextEditors(() => repaint()),
        vscode.workspace.onDidChangeTextDocument(({ document, contentChanges }) => {
            if (!contentChanges.length || !eligible(document)) return;
            pending.delete(document);
            const uri = key(document);
            if (!store.has(uri)) return;
            const oldHash = hashes.get(document);
            const hash = digest(document.getText());
            const version = document.version;
            hashes.set(document, hash);
            const update = (dirty: boolean) => {
                if (disposed || hashes.get(document) !== hash || document.version !== version || document.isClosed) return;
                if (oldHash && dirty) {
                    store.change(uri, oldHash, hash, contentChanges, document.lineCount);
                } else if (!store.lines(uri, hash)) {
                    const previous = store.entry(uri);
                    if (previous && previous.digest === oldHash) {
                        pending.set(document, { previous, next: hash });
                    }
                    store.clear(uri);
                }
                scheduleSave();
                repaint(document);
            };
            // VS Code may deliver the first editor edit before updating isDirty.
            // Do not remap a clean reload unless the editor confirms the same
            // document version became dirty. A superseding edit is safer to drop.
            if (document.isDirty) update(true);
            else {
                const previous = store.entry(uri);
                if (previous && previous.digest === oldHash && previous.digest !== hash) {
                    pending.set(document, { previous, next: hash });
                }
                setTimeout(() => {
                    if (document.isDirty) pending.delete(document);
                    update(document.isDirty);
                }, 40);
            }
        }),
        { dispose: () => { disposed = true; if (timer) void saveNow(); } }
    );
    for (const doc of vscode.workspace.textDocuments) observe(doc);
    repaint();
    return (doc: vscode.TextDocument, ranges: [number, number][], by: Attribution, patch?: AttributionPatch) => {
        if (!eligible(doc)) return;
        const uri = key(doc);
        const hash = digest(doc.getText());
        hashes.set(doc, hash);
        const prior = pending.get(doc);
        const verified = patch && prior?.next === hash && prior.previous.digest === patch.before
            ? { previous: prior.previous, edits: patch.edits } : undefined;
        // A hunk can match text that was already present elsewhere after an
        // intervening write. Keep the evidence for duplicate or later receipts.
        if (patch?.reconstructed && prior && !verified) {
            if (store.entry(uri) === prior.previous && store.clear(uri)) scheduleSave();
            repaint(doc);
            return;
        }
        pending.delete(doc);
        if (known.size < 128) known.add(by.agent);
        store.record(uri, hash, ranges, doc.lineCount, { ...by, title: by.title.slice(0, 160) }, verified);
        scheduleSave();
        repaint(doc);
    };
}
