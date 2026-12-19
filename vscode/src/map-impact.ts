import * as path from "node:path";
import { isInside } from "./workspace";
import type { MapExplorer } from "./map-explorer";
import type { Location, Scene } from "./map-layout";
import { diffLines, maxDiffRounds, type Lines, type LineEdit } from "./patch";
import { agentName, Marks } from "./map-marks";
import { absent, digest, ImpactVersions, type Observation } from "./map-residual";
export { absent };

export type Operation = "read" | "intent" | "added" | "edited" | "removed";
/** The current lines are only used during recording. History keeps digests and counts. */
export type Contents = { before?: string; after?: string; lines?: number; current?: string[] };
/** `plus` and `minus` count the lines a task added and removed, net of its own later edits. */
type Touch = { file: string; op: Operation; time: number; write?: Operation; ranges?: Lines[]; base?: string; now?: string;
    lines?: number; plus?: number; minus?: number; digests?: LineEdit[]; observed?: Observation; read?: number; context?: string };
/** Agents work together when their latest events are this close. */
const recent = 12 * 60 * 60 * 1000;
/** Without an end event, a session that touches nothing for this long is not listed. */
const quiet = 60 * 60 * 1000;
/** A session that reported nothing for this long is no longer at work, even without an end event. */
const busyMs = 5 * 60 * 1000;
type Task = { root: string; id: string; agent: string; files: Touch[]; chat?: string; truncated?: boolean };
type Root = { id: string; name: string };

// Older snapshots only have task IDs. Recover known formats, never group by agent alone.
function chatId(agent: string, id: string, session?: string) {
    const name = agentName(agent);
    if (!session) {
        const parts = id.split("/");
        if (id.startsWith("session:")) session = parts.slice(1).join("/");
        else if (parts.length === 2 && (name === "Codex" || name === "Claude Code")) session = parts[0];
        else if (parts[0] === agent.toLowerCase()) session = parts[1];
    }
    return session ? "chat:" + name + "/" + session : undefined;
}

function entry(list: Task[], root: string, id: string, agent: string, chat?: string, time = Infinity) {
    const i = list.findIndex(t => t.root === root && t.id === id && t.chat === chat && agentName(t.agent) === agentName(agent));
    const task: Task = i < 0 ? { root, id, agent, chat, files: [] } : list.splice(i, 1)[0];
    // A watcher confirmation can arrive after the next prompt has already started.
    const latest = Math.max(time, task.files[0]?.time ?? time);
    let index = 0;
    while (index < list.length && list[index].files[0].time > latest) index++;
    list.splice(index, 0, task);
    list.length = Math.min(32, list.length);
    return task;
}

/** Apply the same event to the prompt and the chat, each with its own starting contents. */
function update(task: Task, next: Touch, edits?: LineEdit[], hashes?: LineEdit[], current?: string[], versions?: ImpactVersions) {
    const { file, op, time } = next;
    const old = task.files.findIndex(f => f.file === file);
    const saved = old < 0 ? undefined : task.files.splice(old, 1)[0];
    // A watcher can see the next agent write before its receipt arrives.
    // Only compose from a projection if it matches the receipt's preimage.
    let previous = saved;
    if (next.write && saved?.write && next.base !== undefined && next.base !== saved.now) {
        if (next.base === saved.base) previous = undefined;
        else if (next.base === saved.observed?.now) previous = saved.observed.hidden ? undefined : projected(saved);
    }
    const base = previous?.write ? previous.base : next.base;
    const now = next.write ? next.now : previous?.now;
    let write = next.write ?? previous?.write;
    if (write && write !== "removed" && previous?.write) write = base === absent ? "added" : "edited";
    const continuous = !previous?.write || !next.base || !previous.now || next.base === previous.now;
    const prior = !previous?.write || (previous.base !== undefined && previous.base === previous.now) ? [] : previous.digests;
    const digests = !next.write ? previous?.digests : continuous && hashes && prior && (write === "edited" || write === "added")
        ? compose(prior, hashes, current) : undefined;
    const counted = !digests && next.write && edits
        ? lineChanges(edits, op === "edited" && previous && !undone(previous) ? previous.ranges : undefined) : undefined;
    const totals = next.write && digests ? lineChanges(digests) : {
        ranges: !next.write ? previous?.ranges : counted ? counted.ranges : next.ranges,
        ...(continuous ? lineTotals(previous, next, write, counted) : {})
    };
    const lines = next.write ? next.lines : previous?.lines;
    let index = 0;
    while (index < task.files.length && task.files[index].time > time) index++;
    const observed = next.write ? undefined : saved?.observed;
    const read = op === "read" ? time : saved?.read;
    const context = next.write ? versions?.context(now, digests) : saved?.context;
    task.files.splice(index, 0, { file, op, time, write, base, now, lines, digests, observed, read, context, ...totals });
    if (task.files.length > 1000) {
        // A broad read during verification should not evict an earlier edit.
        let drop = task.files.length - 1;
        while (drop >= 0 && task.files[drop].write && !undone(task.files[drop])) drop--;
        task.files.splice(drop, 1);
        task.truncated = true;
    }
}

/** A file that a task changed and then put back as it was. */
function undone(f: Touch) {
    if (f.observed?.write) return false;
    return !!f.write && (f.observed?.hidden || (f.base !== undefined && f.base === f.now));
}

function projected(f: Touch): Touch {
    if (!f.observed) return f;
    const { now, lines, digests, ranges, plus, minus, write = f.write } = f.observed;
    return { ...f, observed: undefined, write, now, lines, digests, ranges, plus, minus };
}

function active(f: Touch): Touch[] {
    if (!undone(f)) return [projected(f)];
    return f.read === undefined ? [] : [{ file: f.file, op: "read", time: f.read }];
}

/** Lines added and removed, when every change to the file could be counted. */
function lineCount(f: Touch): [number, number] | undefined {
    return f.write && f.plus !== undefined && f.minus !== undefined ? [f.plus, f.minus] : undefined;
}

// Edits use post-edit, zero-based line offsets. Rebase earlier task ranges
// and discard deleted lines instead of attributing them to the next handler.
export function touchedLines(edits: LineEdit[], previous: Lines[] = []): Lines[] {
    return lineChanges(edits, previous).ranges;
}

// Keep only the changed line fingerprints that fit the diff algorithm's edit budget.
function digestCount(edits: LineEdit[]) {
    return edits.reduce((n, e) => n + e.removed.length + e.inserted.length, 0);
}
function lineDigests(edits: LineEdit[]) {
    if (digestCount(edits) > maxDiffRounds) return;
    return edits.map(e => ({ start: e.start, removed: e.removed.map(digest), inserted: e.inserted.map(digest) }));
}

/** Reverse both sets of hunks on the current lines, then compare the endpoints.
 * The unchanged lines between hunks matter when a restored line is duplicated. */
function compose(previous: LineEdit[], edits: LineEdit[], current?: string[]) {
    if (!previous.length) return edits;
    if (!edits.length) return previous;
    const offset = Math.min(previous[0].start, edits[0].start);
    const delta = edits.reduce((n, e) => n + e.inserted.length - e.removed.length, 0);
    const end = (h: LineEdit) => h.start + h.inserted.length;
    const limit = Math.max(end(previous.at(-1)!) + delta, end(edits.at(-1)!));
    if (current && limit > current.length) return;
    // Keep references to unchanged lines between distant edits. Only hash a
    // line when comparing it to a saved digest or retaining a changed span.
    const after = Array.from({ length: limit - offset - (current ? 0 : delta) }, (_, i) => "#" + i);
    if (!current) {
        for (const h of previous) after.splice(h.start - offset, h.inserted.length, ...h.inserted);
        for (const h of edits) after.splice(h.start - offset, h.removed.length, ...h.inserted);
    }
    const before = after.slice();
    for (const changes of [edits, previous]) for (let i = changes.length - 1; i >= 0; i--) {
        const h = changes[i];
        before.splice(h.start - offset, h.inserted.length, ...h.removed);
    }
    const cache = new Map<string, string>();
    const value = (ref: string) => current![offset + Number(ref.slice(1))];
    const hash = (ref: string) => {
        if (!current || ref[0] !== "#") return ref;
        if (!cache.has(ref)) cache.set(ref, digest(value(ref)));
        return cache.get(ref)!;
    };
    const net = diffLines(before, after, (a, b) => a === b ||
        (current && a[0] === "#" && b[0] === "#" ? value(a) === value(b) : hash(a) === hash(b)));
    if (digestCount(net) > maxDiffRounds) return;
    return net.map(h => ({ start: h.start + offset, removed: h.removed.map(hash), inserted: h.inserted.map(hash) }));
}

/** The lines that edits add and remove. Lines the task wrote earlier, in `previous`,
 * are its own: rewriting them changes neither count, removing them takes them back. */
export function lineChanges(edits: LineEdit[], previous: Lines[] = []) {
    let ranges = previous, plus = 0, minus = 0;
    for (const { start, removed, inserted } of edits) {
        const delta = inserted.length - removed.length, end = start + removed.length;
        const next: Lines[] = [];
        let own = 0;
        for (const [a, b] of ranges) {
            own += Math.max(0, Math.min(b + 1, end) - Math.max(a, start));
            if (a < start) next.push([a, Math.min(b, start - 1)]);
            if (b >= end) next.push([Math.max(end, a) + delta, b + delta]);
        }
        plus += inserted.length - own;
        minus += removed.length - own;
        if (inserted.length) next.push([start, start + inserted.length - 1]);
        ranges = next.slice(-64);
    }
    return { ranges, plus, minus };
}

/** Net line counts of a file for a task. Unknown when an edit could not be located. */
function lineTotals(previous: Touch | undefined, next: Touch, write: Operation | undefined, counted?: { plus: number; minus: number }) {
    const known = (t?: Touch): t is Touch & { plus: number; minus: number } => t?.plus !== undefined && t.minus !== undefined;
    if (!next.write) return previous?.write ? { plus: previous.plus, minus: previous.minus } : {};
    // A new file is new in full, whatever happened to it since.
    if (write === "added") return next.lines === undefined ? {} : { plus: next.lines, minus: 0 };
    if (write === "removed") {
        if (previous?.write === "removed") return { plus: previous.plus, minus: previous.minus };
        // Every line it had before the task is gone.
        return previous?.write === "edited" && known(previous) && previous.lines !== undefined
            ? { plus: 0, minus: Math.max(0, previous.lines - previous.plus + previous.minus) } : {};
    }
    // An older snapshot or a large rewrite can lack the baseline needed to
    // recognize restored lines. Do not present cumulative counts as a net diff.
    if (!counted || (previous?.write && !undone(previous))) return {};
    return { plus: counted.plus, minus: counted.minus };
}

// Keep only relative paths, event metadata and content digests. Never save a prompt, diff or source text.
export class ImpactLog {
    private readonly versions = new ImpactVersions();
    private index?: Map<string, { task: Task; touch: Touch }[]>;
    private readonly directories = new Set<string>();
    /** Sessions that have not touched a file yet. They end with the window. */
    private readonly sessions = new Map<string, { root: string; agent: string; time: number }>();
    /** The latest task of each session that is still answering, by agent and session. */
    private readonly working = new Map<string, { agent: string; session: string; id: string; time: number;
        known?: Map<string, Set<string>> }>();
    constructor(private tasks: Task[] = [], private chats: Task[] = [], private readonly titles?: {
        prompt(id: string): string | undefined;
        chat(agent: string, session: string): string | undefined;
    }) {
        // Seed the chat totals once from the prompts still available on upgrade.
        const restore = !chats.length;
        for (const task of [...tasks].reverse()) {
            task.chat ??= chatId(task.agent, task.id);
            if (!task.chat || !restore) continue;
            const chat = entry(chats, task.root, task.chat, task.agent);
            for (const file of [...task.files].reverse()) update(chat, file);
            if (task.truncated) chat.truncated = true;
        }
    }
    snapshot() { return this.tasks; }
    chatSnapshot() { return this.chats; }

    private writes() {
        if (this.index) return this.index;
        const index = this.index = new Map<string, { task: Task; touch: Touch }[]>();
        this.directories.clear();
        for (const task of [...this.tasks, ...this.chats]) for (const touch of task.files) {
            if (!touch.write) continue;
            const file = path.join(task.root, touch.file);
            if (!isInside(task.root, file)) continue;
            const key = fileKey(file);
            if (!index.has(key)) {
                index.set(key, []);
                let dir = path.dirname(key);
                while (!this.directories.has(dir)) {
                    this.directories.add(dir);
                    if (dir === fileKey(task.root) || dir === path.dirname(dir)) break;
                    dir = path.dirname(dir);
                }
            }
            index.get(key)!.push({ task, touch });
        }
        return index;
    }

    *paths(root: string, directory?: string) {
        const index = this.writes();
        if (directory && !this.directories.has(fileKey(directory))) return;
        for (const entries of index.values()) {
            const item = entries.find(e => e.task.root === root);
            if (!item) continue;
            const file = path.join(root, item.touch.file);
            if (!directory || isInside(directory, file)) yield file;
        }
    }

    tracks(root: string, file: string) {
        return this.writes().get(fileKey(file))?.some(e => e.task.root === root) ?? false;
    }

    hidden(id: string, agent: string, file: string) {
        return this.writes().get(fileKey(file))?.some(({ task, touch }) =>
            task.id === id && agentName(task.agent) === agentName(agent) && undone(touch)) ?? false;
    }

    /** A disappearing creation is an Undo candidate, never a new inferred deletion. */
    reversing(root: string, file: string) {
        return this.writes().get(fileKey(file))?.some(({ task, touch }) =>
            task.root === root && (touch.base === absent || touch.now === absent)) ?? false;
    }

    /** Only confirmed writes participate. No new event, timestamp or session
     * is created, even if a different agent happens to be working now. */
    reconcile(root: string, file: string, text: string | undefined) {
        const entries = this.writes().get(fileKey(file))?.filter(e => e.task.root === root);
        if (!entries?.length) return false;
        const { now, project } = this.versions.observe(text);
        // A single Undo can jump over several contiguous prompts or agents.
        const reverted = new Set([now]);
        for (const { touch } of [...entries].reverse()) {
            if (touch.base && touch.now && reverted.has(touch.base)) reverted.add(touch.now);
        }
        let changed = false;
        for (const { task, touch } of entries) {
            let observed = project(touch, !!touch.base && reverted.has(touch.base));
            // Restoring an earlier prompt can bring back lines that the latest
            // prompt replaced or deleted. Reuse its verified totals only when
            // both endpoints match the chat's current comparison.
            if (task.id.startsWith("chat:") && touch.base && now !== absent && now !== touch.base && now !== touch.now) {
                const prior = entries.find(e => e.task.chat === task.id && e.touch.base === touch.base && e.touch.now === now)?.touch;
                if (prior && (prior.write === "added" || prior.write === "edited")) {
                    const { write, lines, ranges, digests, plus, minus } = prior;
                    observed = { now, write, lines, ranges, digests, plus, minus };
                }
            }
            if (touch.observed?.now === observed?.now && touch.observed?.hidden === observed?.hidden
                && touch.observed?.write === observed?.write) continue;
            touch.observed = observed;
            changed = true;
        }
        return changed;
    }

    open(root: string, agent: string, session: string, time = Date.now()) {
        const key = root + "\n" + session;
        this.sessions.delete(key);
        this.sessions.set(key, { root, agent, time });
        if (this.sessions.size > 64) this.sessions.delete(this.sessions.keys().next().value!);
        return true;
    }
    /** Returns whether the session was waiting. */
    close(root: string, session: string) { return this.sessions.delete(root + "\n" + session); }

    record(root: string, id: string, agent: string, absolute: string, op: Operation, time = Date.now(), edits?: LineEdit[],
        contents: Contents = {}, session?: string, inferred = false) {
        if (!id || !path.isAbsolute(absolute) || !isInside(root, absolute)) return;
        const file = path.relative(root, absolute).split(path.sep).join("/");
        if (!file) return;
        const chat = chatId(agent, id, session);
        const next: Touch = { file, op, time, write: op === "read" || op === "intent" ? undefined : op,
            base: op === "added" ? absent : contents.before, now: op === "removed" ? absent : contents.after,
            lines: op === "removed" ? undefined : contents.lines };
        const hashes = (op === "edited" || op === "added") && edits ? lineDigests(edits) : undefined;
        if (next.write) this.versions.remember(next.now, contents.current);
        this.index = undefined;
        update(entry(this.tasks, root, id, agent, chat, time), next, edits, hashes, contents.current, this.versions);
        // Keep the net change even when earlier prompts fall out of the history.
        if (chat) update(entry(this.chats, root, chat, agent, undefined, time), next, edits, hashes, contents.current, this.versions);
        // A delayed filesystem observation must never restart a finished session.
        if (session && !inferred) {
            const key = agentName(agent) + "\n" + session;
            this.working.delete(key);
            this.working.set(key, { agent, session, id, time });
            if (this.working.size > 64) this.working.delete(this.working.keys().next().value!);
        }
        return file;
    }

    /** The session finished its answer, or ended. */
    rest(session: string) {
        for (const [key, w] of this.working) if (w.session === session) this.working.delete(key);
    }

    /** The only session at work at `time`, with the files of `root` that its task and
     * chat know. Several at once cannot tell who removed a file. */
    worker(root: string, time = Date.now()) {
        const busy = [...this.working.values()].filter(w => w.time <= time && time - w.time < busyMs);
        if (busy.length !== 1) return undefined;
        const [w] = busy;
        // A directory removal may send thousands of events between two agent actions.
        w.known ??= new Map();
        let known = w.known.get(root);
        if (!known) {
            const chat = chatId(w.agent, w.id, w.session);
            known = new Set([...this.tasks, ...this.chats].filter(t => t.root === root && (t.id === w.id || t.id === chat))
                .flatMap(t => t.files.map(f => f.file)));
            w.known.set(root, known);
        }
        return { agent: w.agent, session: w.session, id: w.id, time: w.time, known };
    }

    /** "" and "agent:NAME" show the latest chat of every agent or of one, with its reads.
     * "prompt:" and "prompt:NAME" show their latest prompt. A task or chat ID shows that one. */
    private choose(tasks: Task[], chats: Task[], selection: string, waiting: Set<string>) {
        // One task can change files in several folders of the workspace.
        const task = (picked: Task) => tasks.filter(t => t.id === picked.id && t.chat === picked.chat && agentName(t.agent) === agentName(picked.agent));
        const explicit = tasks.find(t => t.id === selection);
        if (explicit) return task(explicit);
        const entire = chats.filter(t => t.id === selection);
        if (entire.length) return entire;
        const prompts = selection.startsWith("prompt:");
        const named = selection.startsWith("agent:") ? selection.slice(6) : prompts ? selection.slice(7) : "";
        // Tasks are ordered by their latest event.
        const latest = new Map<string, Task>();
        for (const t of tasks) if (!latest.has(agentName(t.agent))) latest.set(agentName(t.agent), t);
        // A preview with no turn ID must not replace the last prompt in that chat.
        const prompt = (t: Task) => t.chat && t.id.startsWith("session:")
            ? tasks.find(p => p.chat === t.chat && !p.id.startsWith("session:")) ?? t : t;
        // A task without a known chat stands for its own.
        const scope = (t: Task) => {
            if (prompts) return task(prompt(t));
            const chat = t.chat ? chats.filter(c => c.id === t.chat) : [];
            return chat.length ? chat : task(t);
        };
        const own = named && latest.get(named);
        if (own) return scope(own);
        if (named && waiting.has(named)) return [];
        const now = tasks[0]?.files[0].time ?? 0;
        return [...latest.values()].filter(t => now - t.files[0].time < recent).flatMap(scope);
    }

    /** `roots` are the folders of the workspace. Work in the others marks their cards. */
    report(root: string, selection: string, explorer: MapExplorer | undefined, scene: Scene, offset = 0, roots: Root[] = [], limit = 40) {
        const names = new Map(roots.map(r => [r.id, r.name]));
        const ours = (folder: string) => folder === root || names.has(folder);
        const open = [...this.sessions.values()].filter(s => ours(s.root) && Date.now() - s.time < quiet)
            .map(s => ({ agent: agentName(s.agent), time: s.time })).sort((a, b) => b.time - a.time);
        const tasks = this.tasks.filter(t => ours(t.root));
        const chats = this.chats.filter(t => ours(t.root));
        const chosen = this.choose(tasks, chats, selection, new Set(open.map(s => s.agent)))
            .map(t => ({ ...t, files: t.files.flatMap(active) }));
        const automatic = (agent: string) => ["", "prompt:", "agent:" + agent, "prompt:" + agent].includes(selection);
        const waiting = open.filter(s => automatic(s.agent)).map(({ agent, time }) =>
            ({ agent, note: agent + " · Session open, no files touched since " +
                new Date(time).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) }));
        // Resolve names for display only. Do not copy prompts into either history.
        const chatOptions = chats.filter((t, i) => chats.findIndex(o => o.id === t.id) === i).map(t => {
            const agent = agentName(t.agent), session = t.id.slice(t.id.indexOf("/") + 1);
            const name = this.titles?.chat(agent, session) || session.slice(-8);
            return { id: t.id, agent, name, label: agent + " · " + name + " · " + new Date(t.files[0].time).toLocaleString() };
        });
        const options = tasks.filter((t, i) => tasks.findIndex(o => o.id === t.id) === i).map(t => ({
            id: t.id, chat: t.chat, agent: agentName(t.agent), title: this.titles?.prompt(t.id),
            label: t.agent + " · " + (t.id.startsWith("session:") ? "Session · " : "") +
                t.files[0].file.split("/").at(-1) + " · " + new Date(t.files[0].time).toLocaleTimeString()
        }));
        const changed = new Set(chosen.flatMap(t => t.files.filter(f => f.write).map(f => (t.root === root ? "" : t.root + "\n") + f.file)));
        const marks = new Marks(explorer, scene);
        const incoming = new Map<string, { note: string; agents: Set<string> }>();
        const matches = new Map<string, { label: string; at: Location }[]>();
        let candidates = 0, possible = 0;
        for (const task of chosen) {
            const agent = agentName(task.agent), dependents = new Set<string>();
            if (task.root !== root || !explorer) {
                for (const f of task.files) marks.root(task.root, f.write ?? f.op, agent);
                continue;
            }
            for (const f of task.files) {
                if (!scene.api) marks.file(f.file, f.write ?? f.op, agent, undefined, lineCount(f));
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
            const kept = task.files;
            const api = marks.endpoints(new Map(kept.map(f => [f.file, { op: f.write ?? f.op, ranges: f.ranges }])),
                new Set(kept.filter(f => f.write).map(f => f.file)), agent);
            possible += api.potential;
            for (const [file, hits] of api.matches) {
                matches.set(file, [...new Map([...matches.get(file) ?? [], ...hits].map(h => [h.label, h])).values()]);
            }
        }
        const several = new Set(chosen.map(t => t.id)).size > 1;
        // A chat entry has the chat ID. Prompt and session tasks only name their chat.
        const whole = new Set(chosen.filter(t => t.id.startsWith("chat:")).map(t => t.id));
        const entries = chosen.flatMap(task => task.files.map(({ digests: _, observed: _seen, context: _context, ...f }) => ({ ...f, agent: agentName(task.agent),
            root: task.root === root ? undefined : task.root })));
        if (chosen.length > 1) entries.sort((a, b) => b.time - a.time);
        type Row = { file: string; kind: string; note?: string; time?: number; agents: string[]; target?: Location;
            root?: string; rootName?: string; lines?: [number, number] };
        const rows: Row[] = entries.map(f => {
            const place = f.root ? { root: f.root, rootName: names.get(f.root) ?? path.basename(f.root) } : {};
            const hits = f.root ? undefined : matches.get(f.file);
            const match = hits?.length === 1 ? hits[0] : undefined;
            const since = f.write && (f.op === "read" ? "Read again since" : f.op === "intent" ? "Preparing another edit" : "");
            const lines = lineCount(f);
            return { file: f.file, kind: f.write ?? f.op, time: f.time, agents: [f.agent], target: match?.at, ...place,
                ...lines ? { lines } : {},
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
        return { options, chats: chatOptions, selected: several || whole.size ? undefined : chosen[0]?.id,
            chat: !several && whole.size === 1 ? [...whole][0] : undefined,
            latest: entries[0], latestTarget, breakdown, counts: [...counts],
            agents: [...new Set([...tasks.map(t => agentName(t.agent)), ...chatOptions.map(c => c.agent), ...open.map(s => s.agent)])].sort(),
            waiting, shown: chosen.map(t => agentName(t.agent)),
            marks: marks.list(), outside: marks.outside, total: rows.length, offset,
            rows: rows.slice(offset, offset + limit), summary: !chosen.length ? waiting.length ? "No files touched yet" : "Waiting for agent activity" :
                (chosen.some(t => t.truncated) ? "File history limited · " : "") + changed.size + " changed · " + incoming.size +
                " potential dependents" + (candidates ? " · " + candidates + " unverified links excluded" : "") };
    }
}

export function fileKey(file: string) {
    return process.platform === "win32" ? file.toLowerCase() : file;
}

/** Successful patch deletions never reach an editor because the file is gone. */
export function deletedPaths(command: unknown) {
    if (typeof command !== "string" || !command.startsWith("*** Begin Patch") || !command.trimEnd().endsWith("*** End Patch")) return [];
    return [...command.matchAll(/^\*\*\* Delete File: ([^\r\n]+)\r?$/gm)].map(m => m[1]);
}
