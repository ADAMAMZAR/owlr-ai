import { readFile, realpath, stat } from "node:fs/promises";
import * as path from "node:path";
import * as vscode from "vscode";
import { fileKey, ImpactLog } from "./map-impact";
import type { Removals } from "./map-removals";
import { isInside } from "./workspace";

/** Recheck only previously confirmed writes. A panel Undo may replace a
 * directory on disk, while editor Undo can leave the file unsaved. */
export function watchImpact(folder: vscode.WorkspaceFolder, root: string, impacts: ImpactLog,
    removals: Removals, changed: () => void) {
    const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(folder, "**/*"));
    const pending = new Map<string, { file: string; due: number }>();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let disposed = false, running = false;
    const active = () => !disposed && vscode.workspace.isTrusted;
    const local = (uri: vscode.Uri) => {
        if (uri.scheme !== "file") return;
        if (isInside(folder.uri.fsPath, uri.fsPath)) return path.join(root, path.relative(folder.uri.fsPath, uri.fsPath));
        if (isInside(root, uri.fsPath)) return uri.fsPath;
    };

    function enqueue(file: string) {
        if (!active()) return;
        pending.set(fileKey(file), { file, due: Date.now() + 120 });
        if (!running) timer ??= setTimeout(flush, 125);
    }

    async function read(file: string) {
        for (const doc of vscode.workspace.textDocuments) {
            if (!doc.isDirty || doc.isClosed) continue;
            const candidate = local(doc.uri);
            if (candidate && fileKey(candidate) === fileKey(file)) return doc.getText();
        }
        try {
            // A tracked path may since have been replaced by a symlink.
            if (fileKey(await realpath(file)) !== fileKey(file) || !(await stat(file)).isFile()) return null;
            return await readFile(file, "utf8");
        } catch (error) {
            // A sharing violation or permission failure does not prove deletion.
            return (error as NodeJS.ErrnoException).code === "ENOENT" ? undefined : null;
        }
    }

    async function flush() {
        timer = undefined;
        running = true;
        let dirty = false;
        const now = Date.now();
        for (const [key, request] of pending) {
            if (!active()) break;
            if (request.due > now) continue;
            pending.delete(key);
            const text = await read(request.file);
            // A superseding document edit, hook or watcher wins over a slow read.
            if (text !== null && active() && !pending.has(key) && impacts.reconcile(root, request.file, text)) dirty = true;
        }
        running = false;
        if (active() && dirty) changed();
        if (active() && pending.size) timer = setTimeout(flush, 125);
    }

    const document = (doc: vscode.TextDocument) => {
        const file = local(doc.uri);
        if (file && impacts.tracks(root, file)) enqueue(file);
    };
    const event = (uri: vscode.Uri, kind: "changed" | "created" | "deleted") => {
        const file = local(uri);
        if (!file || !active()) return;
        if (impacts.tracks(root, file)) enqueue(file);
        else if (kind !== "changed") for (const known of impacts.paths(root, file)) enqueue(known);
        if (kind === "deleted") removals.deleted(root, file);
    };
    const subscriptions = [
        watcher,
        watcher.onDidChange(uri => event(uri, "changed")),
        watcher.onDidCreate(uri => event(uri, "created")),
        watcher.onDidDelete(uri => event(uri, "deleted")),
        vscode.workspace.onDidChangeTextDocument(e => { if (e.contentChanges.length) document(e.document); }),
        vscode.workspace.onDidOpenTextDocument(document),
        vscode.workspace.onDidSaveTextDocument(document),
        vscode.workspace.onDidCloseTextDocument(document)
    ];
    for (const file of impacts.paths(root)) enqueue(file);
    return { check: enqueue, dispose() {
        disposed = true;
        clearTimeout(timer);
        pending.clear();
        subscriptions.forEach(s => s.dispose());
    } };
}
