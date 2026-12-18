// What a tool found on the cards of a scene. A card can contain files with
// different operations, or files that different agents touched.

import { apiMap } from "./map-api";
import type { MapExplorer } from "./map-explorer";
import type { Scene } from "./map-layout";

/** Weakest first. The strongest one describes a card in a single word. */
const priority = ["potential", "read", "intent", "edited", "added", "removed", "conflict"];
/** Green, yellow and red come first, then what did not change. */
const shown = ["added", "edited", "removed", "conflict", "intent", "read", "potential"];
const writes = new Set(["added", "edited", "removed"]);
/** `lines` is null once a change without line counts reached the card. */
type Entry = { op: string; parts: Map<string, number>; agents: Set<string>; lines?: [number, number] | null };
export type Mark = [id: string, op: string, more: { parts: [string, number][]; agents: string[]; lines?: [number, number] }];

/** One name, and one colour, for the desktop and terminal editions of an agent. */
export function agentName(agent: string) {
    const name = agent.toLowerCase();
    return name.includes("codex") ? "Codex" : name.includes("claude") ? "Claude Code" :
        name.includes("antigravity") ? "Antigravity" : name.includes("gemini") ? "Gemini" : agent;
}

export class Marks {
    private readonly all = new Map<string, Entry>();
    private readonly visible: ReadonlySet<string>;
    private readonly cards = new Map<string, string[]>();
    private readonly ranges = new Map<string, string>();
    /** Files without a card in this view. */
    outside = 0;

    constructor(private readonly explorer: MapExplorer | undefined, private readonly scene: Scene) {
        this.visible = new Set(scene.nodes.map(n => n.id));
        for (const n of scene.nodes) for (const id of n.contains ?? []) this.ranges.set(id, n.id);
        if (!scene.api) for (const n of scene.nodes) if (n.file) this.cards.set(n.file, [...this.cards.get(n.file) ?? [], n.id]);
    }

    add(id: string, op: string, agent?: string, lines?: [number, number]) {
        const entry: Entry = this.all.get(id) ?? { op, parts: new Map(), agents: new Set() };
        if (priority.indexOf(op) > priority.indexOf(entry.op)) entry.op = op;
        entry.parts.set(op, (entry.parts.get(op) ?? 0) + 1);
        if (agent) entry.agents.add(agent);
        if (writes.has(op)) entry.lines = !lines || entry.lines === null ? null
            : entry.lines ? [entry.lines[0] + lines[0], entry.lines[1] + lines[1]] : lines;
        this.all.set(id, entry);
    }

    /** Counts the file once on every card that contains it. */
    file(file: string, op: string, agent?: string, pkg?: string, lines?: [number, number]) {
        const ids = new Set([...this.explorer?.locate(file) ?? [], ...this.cards.get(file) ?? [], ...pkg === undefined ? [] : ["pkg:" + pkg]]);
        for (const id of [...ids]) if (this.ranges.has(id)) ids.add(this.ranges.get(id)!);
        let found = false;
        for (const id of ids) if (this.visible.has(id)) { this.add(id, op, agent, lines); found = true; }
        if (!found && op !== "potential") this.outside++;
    }

    /** A file in another folder of the workspace marks the card of that folder. */
    root(root: string, op: string, agent?: string) {
        const cards = this.scene.nodes.filter(n => n.root === root);
        for (const card of cards) this.add(card.id, op, agent);
        if (!cards.length && op !== "potential") this.outside++;
    }

    /** Endpoints match by line. A file without line evidence marks its groups. */
    endpoints(events: Parameters<ReturnType<typeof apiMap>["impact"]>[1], changed?: Set<string>, agent?: string) {
        const found = apiMap(this.explorer!).impact(this.scene, events, changed);
        for (const [id, op] of found.marks) this.add(id, op, agent);
        return found;
    }

    list(): Mark[] {
        return [...this.all].map(([id, { op, parts, agents, lines }]) => [id, op, {
            parts: [...parts].sort((a, b) => shown.indexOf(a[0]) - shown.indexOf(b[0])), agents: [...agents].sort(),
            ...lines ? { lines } : {} }]);
    }
}
