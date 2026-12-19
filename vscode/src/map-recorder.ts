import { randomUUID } from "node:crypto";
import { lstat, readFile, realpath } from "node:fs/promises";
import * as path from "node:path";
import { RecentCache } from "./cache";
import type { CodexTurns } from "./codex-turns";
import { Origin, providerName } from "./follow";
import { absent, deletedPaths, ImpactLog, Operation, Contents } from "./map-impact";
import { fingerprint } from "./map-residual";
import { diffLines, dispatchSnapshot, FileChange, LineEdit, normalizeFileText, resolveEdits, textLines, toolChanges } from "./patch";
import { futureFile, workspaceFile } from "./workspace";

type Event = ReturnType<typeof JSON.parse>;
type Touch = (root: string, task: string, file: string, agent: string, operation: Operation, edits?: LineEdit[], contents?: Contents, session?: string) => void;
/** Pieces of the same edit this close together are one preparation. */
const sameIntentMs = 30_000;

export { fingerprint };

/** The text before a set of edits, from the text after them. */
export function previousText(text: string, edits: LineEdit[]) {
    const lines = text.replace(/\r\n/g, "\n").split("\n");
    if (lines.at(-1) === "") lines.pop();
    for (const { start, removed, inserted } of [...edits].reverse()) lines.splice(start, inserted.length, ...removed);
    return lines.join("\n");
}

/** The task an event belongs to, as used by the change groups. */
export function taskId(event: Event, origin: Origin) {
    const session = origin.agent === "codex" ? event.agent_id || event.session_id || origin.subagent || origin.session
        : origin.agent === "claude-code" ? origin.session : origin.agent + "/" + origin.session;
    // A read without a turn belongs to the session. One group per tool
    // would evict the task history after a short burst of reads.
    const turn = event.turn_id || (event.kind === "preview" ? undefined : event.tool_use_id);
    return turn ? session + "/" + turn : "session:" + origin.agent + "/" + session;
}

/** Whether a tool call completed and may have changed files. */
export function succeeded(event: Event) {
    return event.phase === "finished" && !event.error && event.output?.success !== false && typeof event.cwd === "string";
}

/** Files of this root that a successful patch deleted and nothing wrote again. */
export async function removedFiles(root: string, cwd: string, event: Event, roots: Iterable<string>) {
    const files: string[] = [];
    if (event.tool !== "apply_patch") return files;
    for (const removed of deletedPaths(event.input?.command)) {
        const target = await futureFile(path.resolve(cwd, removed), roots);
        if (target?.root === root && await lstat(target.file).then(() => false, e => e.code === "ENOENT")) files.push(target.file);
    }
    return files;
}

/** Feeds Live Impact with the work of every agent. What opens in the editor
 * depends on Follow, on typing and on unsaved files. This does not. */
export class ImpactRecorder {
    private readonly geminiTurns = new RecentCache<string | undefined>(64);
    private readonly calls = new RecentCache<true>(1024);
    private readonly intents = new RecentCache<number>(1024);
    private readonly reporters = new RecentCache<string>(4096);

    constructor(private readonly roots: () => Iterable<string>, private readonly impacts: ImpactLog, private readonly touch: Touch) {}

    /** Gemini provides a conversation and Stop, but no prompt id. Give all
     * reads and writes until Stop the same id, including the Explorer group. */
    identify(event: Event, origin: Origin) {
        if (origin.agent !== "gemini" || !origin.session) return;
        if (event.kind === "lifecycle" && ["sessionEnd", "turnEnd"].includes(event.phase)) {
            this.geminiTurns.set(origin.session, undefined);
        } else if (event.kind === "preview" || event.kind === "snapshotEdit") {
            event.turn_id ||= this.geminiTurns.get(origin.session) ?? randomUUID();
            this.geminiTurns.set(origin.session, event.turn_id);
        }
    }

    /** `from` is the folder whose listener reported the event, `root` the one that owns the file. */
    private record(from: string, root: string, origin: Origin, task: string, file: string, agent: string, operation: Operation,
        edits?: LineEdit[], contents?: Contents) {
        if (origin.session) for (const folder of new Set([from, root])) this.impacts.close(folder, origin.session);
        this.touch(root, task, file, agent, operation, edits, contents, origin.session);
    }

    async event(root: string, event: Event, origin: Origin, turns?: Pick<CodexTurns, "active">) {
        if (!origin.agent || !origin.session) return;
        const agent = providerName(origin.agent), task = taskId(event, origin);
        if (event.kind === "preview") {
            if (typeof event.path !== "string" || !path.isAbsolute(event.path) || (event.reason !== "read" && event.reason !== "beforeEdit")) return;
            // A session can work in every folder of the workspace, whichever reports it.
            const target = await futureFile(event.path, this.roots());
            if (!target) return;
            let group = task;
            if (turns && origin.agent === "codex" && !event.turn_id) {
                const thread = origin.subagent || event.thread_id || origin.session;
                // CLI previews only carry a thread. Do not stall playback if the local server is unavailable.
                const turn = await Promise.race([turns.active(thread), new Promise<undefined>(resolve => setTimeout(resolve, 100))]);
                if (turn) group = thread + "/" + turn;
            }
            this.record(root, target.root, origin, group, target.file, agent, event.reason === "read" ? "read" : "intent");
            return;
        }
        if (event.kind === "snapshotEdit") {
            await dispatchSnapshot(event, change => this.change(root, root, change, agent, origin, task));
            return;
        }
        if (!succeeded(event)) return;
        // Project and user hooks can both report one call, also to two folders.
        const call = event.tool_use_id && [origin.session, event.tool_use_id].join("\n");
        if (call && this.calls.get(call)) return;
        if (call) this.calls.set(call, true);
        const cwd = await realpath(event.cwd);
        for (const folder of new Set(this.roots())) {
            for (const file of await removedFiles(folder, cwd, event, this.roots())) this.record(root, folder, origin, task, file, agent, "removed");
        }
        for (const change of toolChanges(event.tool, event.input, event.output)) await this.change(root, cwd, change, agent, origin, task, true);
    }

    /** One confirmed change. Lines that no longer match the disk still mark the file.
     * With `anywhere`, a file in another folder of the workspace is recorded there. */
    async change(root: string, cwd: string, change: FileChange, source: string, origin: Origin, task: string, anywhere = false) {
        const target = await workspaceFile(path.resolve(cwd, change.path), this.roots());
        if (!target || (!anywhere && target.root !== root)) return;
        // Codex edits can arrive from its hook and again from Codex Desktop.
        // Whichever reports a file first keeps reporting it for this task.
        const key = task + "\n" + target.file, reporter = this.reporters.get(key);
        if (reporter && reporter !== source) return;
        this.reporters.set(key, source);
        // A later save or Undo may already have replaced a snapshot's result.
        // Record its actual endpoints; the observer compares the live version.
        const disk = change.before !== undefined && change.expectedText !== undefined ? normalizeFileText(change.expectedText)
            : await readFile(target.file, "utf8").then(normalizeFileText, () => undefined);
        if (disk === undefined || (!change.added && change.before !== undefined && normalizeFileText(change.before) === disk)) return;
        const current = textLines(disk);
        // A change reported as two full texts has no hunks to place: compare the texts.
        const { edits, complete } = change.before !== undefined && !change.hunks.length && !change.added
            ? { edits: diffLines(textLines(change.before), current), complete: true } : resolveEdits(change, disk);
        const before = change.added ? absent : change.before !== undefined ? fingerprint(change.before)
            : complete ? fingerprint(previousText(disk, edits)) : undefined;
        this.record(root, target.root, origin, task, target.file, source, change.added ? "added" : "edited", complete ? edits : undefined,
            { before, after: fingerprint(disk), lines: change.added && !complete ? undefined : current.length, current });
    }

    /** An edit that an agent is still writing. Called for every piece of it. */
    intent(root: string, origin: Origin, call: string, task: string, file: string, agent: string, now = Date.now()) {
        const key = call + "\n" + file, last = this.intents.get(key);
        if (last !== undefined && now - last < sameIntentMs) return;
        this.intents.set(key, now);
        this.record(root, root, origin, task, file, agent, "intent");
    }
}
