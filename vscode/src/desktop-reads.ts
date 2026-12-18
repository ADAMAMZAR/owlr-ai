import * as path from "node:path";
import { existsSync } from "node:fs";
import * as vscode from "vscode";
import { RecentCache } from "./cache";
import { CodexConnection } from "./codex-client";
import { codexHome, fileKey } from "./codex-hooks";
import type { CodexThread } from "./codex-origin";
import { DesktopRead, desktopReads, DesktopTool } from "./codex-reads";
import { approvedHook, Hook } from "./desktop";
import { isInside, workspaceFile } from "./workspace";

type Item = { item: DesktopTool & { id: string }; turnId: string; completedAtMs: number | null };
export type ReadTarget = (thread: CodexThread, turn: string, read: DesktopRead) => void;
type Client = Pick<CodexConnection, "request" | "dispose">;
const recentMs = 12_000;

/** One watcher per window. A rollout notification carries only a thread hint.
 * The app server supplies completed items, attribution and hook approval.
 * No polling on idle workspaces and no transcript parsing or history import. */
export function followDesktopReads(roots: ReadonlyMap<string, ReadTarget>, warn: (message: string) => void,
    client: Client = new CodexConnection()): vscode.Disposable {
    const watcher = vscode.workspace.createFileSystemWatcher(
        new vscode.RelativePattern(codexHome, "sessions/*/*/*/rollout-*.jsonl"), false, false, true);
    const started = Date.now();
    const seen = new RecentCache<true>(4096);
    const threads = new RecentCache<CodexThread>(128);
    const pending = new Map<string, string>();
    let disposed = false, busy = false, timer: NodeJS.Timeout | undefined, warning = false;

    function changed(uri: vscode.Uri) {
        const file = uri.fsPath;
        const id = /-([\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12})\.jsonl$/i.exec(path.basename(file))?.[1];
        if (disposed || !id || uri.scheme !== "file" || !roots.size) return;
        pending.set(id, file);
        schedule();
    }

    function schedule() {
        if (!timer && !busy && !disposed && pending.size)
            timer = setTimeout(() => { timer = undefined; void flush(); }, 200);
    }

    async function approved() {
        const global = path.join(codexHome, "hooks.json");
        const files = new Map([...roots].map(([root, read]) =>
            [root, { read, hooks: [global, path.join(root, ".codex/hooks.json")] }] as const)
            .filter(([, value]) => value.hooks.some(existsSync)));
        const allowed = new Map<string, ReadTarget>();
        if (!files.size) return allowed;
        const result = await client.request<{ data: { cwd: string; hooks: Hook[] }[] }>("hooks/list", { cwds: [...files.keys()] });
        for (const { cwd, hooks } of result.data) {
            const folder = files.get(cwd);
            if (folder && hooks.some(h => approvedHook(h, folder.hooks))) allowed.set(cwd, folder.read);
        }
        return allowed;
    }

    async function identify(id: string, file: string) {
        let thread = threads.get(id);
        if (!thread) {
            const result = await client.request<{ thread: CodexThread }>("thread/read", { threadId: id });
            thread = result.thread;
            if (thread.id !== id || !thread.path || fileKey(thread.path) !== fileKey(file)) return;
            if (thread.originator !== "Codex Desktop") {
                if (!thread.parentThreadId) return;
                const parent = await client.request<{ thread: CodexThread }>("thread/read", { threadId: thread.parentThreadId });
                if (parent.thread.originator !== "Codex Desktop") return;
            }
            threads.set(id, thread);
        }
        if (thread.path && fileKey(thread.path) === fileKey(file)) return thread;
    }

    async function collect(thread: CodexThread, allowed: Map<string, ReadTarget>) {
        const earliest = Math.max(started, Date.now() - recentMs);
        const items: Item[] = [];
        let cursor: string | null = null;
        do {
            const page: { data: Item[]; nextCursor: string | null } = await client.request("thread/items/list", {
                threadId: thread.id, sortDirection: "desc", limit: 16, cursor, deferOutput: {}
            });
            if (disposed) return;
            let older = false;
            for (const row of page.data) {
                if (row.completedAtMs === null) continue;
                if (row.completedAtMs < earliest) { older = true; continue; }
                if (row.item.type !== "commandExecution" && row.item.type !== "mcpToolCall") continue;
                const key = JSON.stringify([thread.id, row.turnId, row.item.id]);
                if (seen.get(key)) continue;
                seen.set(key, true);
                items.push(row);
            }
            cursor = older ? null : page.nextCursor;
        } while (cursor && !disposed);

        for (const { item, turnId } of items.reverse()) {
            const batch = new Map<string, { root: string; read: DesktopRead }>();
            for (const read of desktopReads(item, thread.cwd)) {
                if (disposed) return;
                // Reject unrelated paths before touching the filesystem. Check
                // the physical owner again for symlinks and nested workspaces.
                if (![...allowed.keys()].some(root => isInside(root, read.file))) continue;
                const target = await workspaceFile(read.file, roots.keys());
                if (target && allowed.has(target.root)) batch.set(target.file, {
                    root: target.root, read: { ...read, file: target.file }
                });
            }
            for (const { root, read } of batch.values()) {
                const deliver = allowed.get(root);
                if (!disposed && deliver && roots.get(root) === deliver) deliver(thread, turnId, read);
            }
        }
    }

    async function flush() {
        busy = true;
        const batch = [...pending];
        pending.clear();
        try {
            const allowed = await approved();
            if (!allowed.size || disposed) return;
            for (const [id, file] of batch) {
                if (disposed) return;
                // A just-created or ephemeral thread may not be indexed yet.
                const thread = await identify(id, file).catch(() => undefined);
                if (thread && !disposed) await collect(thread, allowed);
            }
            warning = false;
        } catch {
            if (!disposed && !warning) warn("Codex Desktop read activity unavailable");
            warning = true;
        } finally {
            busy = false;
            schedule();
        }
    }

    watcher.onDidCreate(changed);
    watcher.onDidChange(changed);
    return { dispose() {
        disposed = true;
        clearTimeout(timer);
        pending.clear();
        watcher.dispose();
        client.dispose();
    } };
}
