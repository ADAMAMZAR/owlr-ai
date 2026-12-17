import * as path from "node:path";
import { isInside } from "./workspace";
import type { MapExplorer } from "./map-explorer";
import type { Location, Scene } from "./map-layout";
import type { Lines, LineEdit } from "./patch";
import { agentName, Marks } from "./map-marks";

export type Operation = "read" | "intent" | "added" | "edited" | "removed";
/** Digests of a file before the first change of a task and after its latest one. */
export type Contents = { before?: string; after?: string };
/** The digest of a file that does not exist. */
export const absent = "-";
type Touch = { file: string; op: Operation; time: number; write?: Operation; ranges?: Lines[]; base?: string; now?: string };
/** Agents work together when their latest events are this close. */
const recent = 12 * 60 * 60 * 1000;
/** Without an end event, a session that touches nothing for this long is not listed. */
const quiet = 60 * 60 * 1000;
type Task = { root: string; id: string; agent: string; files: Touch[]; truncated?: boolean };
type Root = { id: string; name: string };

/** A file that a task changed and then put back as it was. */
function undone(f: Touch) {
    return !!f.write && f.base !== undefined && f.base === f.now;
}

// Edits use post-edit, zero-based line offsets. Rebase earlier task ranges
// and discard deleted lines instead of attributing them to the next handler.
export function touchedLines(edits: LineEdit[], previous: Lines[] = []): Lines[] {
    let ranges = previous;
    for (const { start, removed, inserted } of edits) {
        const delta = inserted.length - removed.length;
        const next: Lines[] = [];
        for (const [a, b] of ranges) {
            if (a < start) next.push([a, Math.min(b, start - 1)]);
            if (b >= start + removed.length) next.push([Math.max(start + removed.length, a) + delta, b + delta]);
        }
        if (inserted.length) next.push([start, start + inserted.length - 1]);
        ranges = next.slice(-64);
    }
    return ranges;
}

// Keep only relative paths, event metadata and content digests. Never save a prompt, diff or source text.
export class ImpactLog {
    /** Sessions that have not touched a file yet. They end with the window. */
    private readonly sessions = new Map<string, { root: string; agent: string; time: number }>();
    constructor(private tasks: Task[] = []) {}
    snapshot() { return this.tasks; }

    open(root: string, agent: string, session: string, time = Date.now()) {
        const key = root + "\n" + session;
        this.sessions.delete(key);
        this.sessions.set(key, { root, agent, time });
        if (this.sessions.size > 64) this.sessions.delete(this.sessions.keys().next().value!);
        return true;
    }
    /** Returns whether the session was waiting. */
    close(root: string, session: string) { return this.sessions.delete(root + "\n" + session); }

    record(root: string, id: string, agent: string, absolute: string, op: Operation, time = Date.now(), edits?: LineEdit[], contents: Contents = {}) {
        if (!id || !path.isAbsolute(absolute) || !isInside(root, absolute)) return;
        const file = path.relative(root, absolute).split(path.sep).join("/");
        if (!file) return;
        const i = this.tasks.findIndex(t => t.root === root && t.id === id);
        const task: Task = i < 0 ? { root, id, agent, files: [] } : this.tasks.splice(i, 1)[0];
        const old = task.files.findIndex(f => f.file === file);
        const previous = old < 0 ? undefined : task.files.splice(old, 1)[0];
        const write = op === "read" || op === "intent" ? previous?.write :
            op === "edited" && previous?.write === "added" ? "added" : op;
        const ranges = op === "read" || op === "intent" ? previous?.ranges :
            edits && touchedLines(edits, op === "edited" ? previous?.ranges : undefined);
        const writes = op === "added" || op === "edited" || op === "removed";
        // The content before the task is the one before its first change.
        const base = previous?.write ? previous.base : op === "added" ? absent : writes ? contents.before : undefined;
        const now = op === "removed" ? absent : writes ? contents.after : previous?.now;
        task.files.unshift({ file, op, time, write, ranges, ...base === undefined ? {} : { base }, ...now === undefined ? {} : { now } });
        if (task.files.length > 1000) { task.files.pop(); task.truncated = true; }
        this.tasks.unshift(task);
        this.tasks.length = Math.min(32, this.tasks.length);
        return file;
    }

    /** A selection is a task, "agent:" with a name for its latest task, or
     * empty for the latest task of every agent that worked recently. */
    private choose(tasks: Task[], selection: string, waiting: Set<string>) {
        // One task can change files in several folders of the workspace.
        const task = (id: string) => tasks.filter(t => t.id === id);
        if (tasks.some(t => t.id === selection)) return task(selection);
        // Tasks are ordered by their latest event.
        const latest = new Map<string, Task>();
        for (const t of tasks) if (!latest.has(agentName(t.agent))) latest.set(agentName(t.agent), t);
        const own = selection.startsWith("agent:") && latest.get(selection.slice(6));
        if (own) return task(own.id);
        if (selection.startsWith("agent:") && waiting.has(selection.slice(6))) return [];
        const now = tasks[0]?.files[0].time ?? 0;
        return [...latest.values()].filter(t => now - t.files[0].time < recent).flatMap(t => task(t.id));
    }

    /** `roots` are the folders of the workspace. Work in the others marks their cards. */
    report(root: string, selection: string, explorer: MapExplorer | undefined, scene: Scene, offset = 0, roots: Root[] = []) {
        const names = new Map(roots.map(r => [r.id, r.name]));
        const ours = (folder: string) => folder === root || names.has(folder);
        const open = [...this.sessions.values()].filter(s => ours(s.root) && Date.now() - s.time < quiet)
            .map(s => ({ agent: agentName(s.agent), time: s.time })).sort((a, b) => b.time - a.time);
        const tasks = this.tasks.filter(t => ours(t.root));
        const chosen = this.choose(tasks, selection, new Set(open.map(s => s.agent)));
        const waiting = open.filter(s => !selection || selection === "agent:" + s.agent).map(({ agent, time }) =>
            ({ agent, note: agent + " · Session open, no files touched since " +
                new Date(time).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) }));
        const options = tasks.filter((t, i) => tasks.findIndex(o => o.id === t.id) === i).map(t => ({ id: t.id, agent: agentName(t.agent), label: t.agent + " · " +
            (t.id.startsWith("session:") ? "Session · " : "") + t.files[0].file.split("/").at(-1) + " · " +
            new Date(t.files[0].time).toLocaleTimeString() }));
        const changed = new Set(chosen.flatMap(t => t.files.filter(f => f.write && !undone(f)).map(f => (t.root === root ? "" : t.root + "\n") + f.file)));
        const marks = new Marks(explorer, scene);
        const incoming = new Map<string, { note: string; agents: Set<string> }>();
        const matches = new Map<string, { label: string; at: Location }[]>();
        let candidates = 0, possible = 0;
        for (const task of chosen) {
            const agent = agentName(task.agent), dependents = new Set<string>();
            if (task.root !== root || !explorer) {
                for (const f of task.files) if (!undone(f)) marks.root(task.root, f.write ?? f.op, agent);
                continue;
            }
            for (const f of task.files) {
                if (undone(f)) continue;
                if (!scene.api) marks.file(f.file, f.write ?? f.op, agent);
                if (!f.write) continue;
                for (const ref of explorer.relations.incoming(f.file)) {
                    if (changed.has(ref.from)) continue;
                    if (ref.candidate) { candidates++; continue; }
                    if (!incoming.has(ref.from)) incoming.set(ref.from, { agents: new Set(), note: ref.kind + " → " + f.file + " · " +
                        ref.sources.join(", ") + (ref.line ? " · L" + ref.line : "") + (ref.status === "removed" ? " · before" : "") });
                    incoming.get(ref.from)!.agents.add(agent);
                    if (!scene.api && !dependents.has(ref.from)) marks.file(ref.from, "potential", agent);
                    dependents.add(ref.from);
                }
            }
            if (!scene.api) continue;
            const kept = task.files.filter(f => !undone(f));
            const api = marks.endpoints(new Map(kept.map(f => [f.file, { op: f.write ?? f.op, ranges: f.ranges }])),
                new Set(kept.filter(f => f.write).map(f => f.file)), agent);
            possible += api.potential;
            for (const [file, hits] of api.matches) {
                matches.set(file, [...new Map([...matches.get(file) ?? [], ...hits].map(h => [h.label, h])).values()]);
            }
        }
        const several = new Set(chosen.map(t => t.id)).size > 1;
        const entries = chosen.flatMap(task => task.files.filter(f => !undone(f)).map(f => ({ ...f, agent: agentName(task.agent),
            root: task.root === root ? undefined : task.root })));
        if (chosen.length > 1) entries.sort((a, b) => b.time - a.time);
        type Row = { file: string; kind: string; note?: string; time?: number; agents: string[]; target?: Location;
            root?: string; rootName?: string };
        const rows: Row[] = entries.map(f => {
            const place = f.root ? { root: f.root, rootName: names.get(f.root) ?? path.basename(f.root) } : {};
            const hits = f.root ? undefined : matches.get(f.file);
            const match = hits?.length === 1 ? hits[0] : undefined;
            const since = f.write && (f.op === "read" ? "Read again since" : f.op === "intent" ? "Preparing another edit" : "");
            return { file: f.file, kind: f.write ?? f.op, time: f.time, agents: [f.agent], target: match?.at, ...place,
                note: [since, hits && "Line match · " + (match?.label ?? hits.length + " endpoints")].filter(Boolean).join(" · ") || undefined };
        });
        const latestTarget = rows[0]?.target;
        for (const [file, { note, agents }] of incoming) rows.push({ file, kind: "potential", agents: [...agents], note });
        // Changes first. Within a kind of activity, the latest stays on top.
        const rank = (kind: string) => ["intent", "read", "potential"].indexOf(kind);
        rows.sort((a, b) => rank(a.kind) - rank(b.kind));
        const counts = new Map<string, number>();
        for (const { kind } of rows) counts.set(kind, (counts.get(kind) ?? 0) + 1);
        const direct = [...matches.values()].reduce((n, hits) => n + hits.length, 0);
        const breakdown = direct || possible
            ? direct + (direct === 1 ? " endpoint matches" : " endpoints match") + " current lines" +
                (possible ? " · " + possible + " possible via handler references" : "") : undefined;
        return { options, selected: several ? undefined : chosen[0]?.id, latest: entries[0], latestTarget, breakdown, counts: [...counts],
            agents: [...new Set([...tasks.map(t => agentName(t.agent)), ...open.map(s => s.agent)])].sort(), waiting, shown: chosen.map(t => agentName(t.agent)),
            marks: marks.list(), outside: marks.outside, total: rows.length, offset,
            rows: rows.slice(offset, offset + 40), summary: !chosen.length ? waiting.length ? "No files touched yet" : "Waiting for agent activity" :
                (chosen.some(t => t.truncated) ? "Latest 1,000 files · " : "") + changed.size + " changed · " + incoming.size +
                " potential dependents" + (candidates ? " · " + candidates + " unverified links excluded" : "") };
    }
}

/** Successful patch deletions never reach an editor because the file is gone. */
export function deletedPaths(command: unknown) {
    if (typeof command !== "string" || !command.startsWith("*** Begin Patch") || !command.trimEnd().endsWith("*** End Patch")) return [];
    return [...command.matchAll(/^\*\*\* Delete File: ([^\r\n]+)\r?$/gm)].map(m => m[1]);
}
