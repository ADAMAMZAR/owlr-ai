import type { MapExplorer } from "./map-explorer";
import type { Scene } from "./map-layout";

const options = [
    { id: "highlight", label: "Highlight candidates" }, { id: "hide", label: "Hide candidates" },
    { id: "isolate", label: "Only candidates" }, { id: "show", label: "List only" }
];
const membership = new WeakMap<MapExplorer, Map<string, number>>();
const hit = 1, keep = 2;

function index(explorer: MapExplorer) {
    const cached = membership.get(explorer);
    if (cached) return cached;
    const mask = new Map<string, number>();
    const candidates = explorer.after.cleanup!.candidates;
    for (const file of explorer.tree.paths) {
        const flag = Object.hasOwn(candidates, file) ? hit : keep;
        for (const id of explorer.activity(file)) mask.set(id, (mask.get(id) ?? 0) | flag);
    }
    membership.set(explorer, mask);
    return mask;
}

export function cleanupReport(explorer: MapExplorer, scene: Scene, mode: string, offset: number, limit = 40) {
    const data = explorer.after.cleanup;
    if (!data) return { summary: "Coverage unavailable in this snapshot. Run a normal scan.", rows: [], total: 0 };
    const selected = options.some(o => o.id === mode) ? mode : "highlight";
    const files = Object.entries(data.candidates);
    const marks: [string, string][] = [], hidden: string[] = [];
    if (files.length && selected !== "show") {
        const mask = index(explorer);
        for (const node of scene.nodes) {
            const status = node.contains ? node.contains.reduce((all, id) => all | (mask.get(id) ?? 0), 0)
                : mask.get(node.id) ?? (node.file ? mask.get("file:" + node.file) : undefined);
            if (selected === "hide") {
                if (status === hit) hidden.push(node.id);
            } else if (status && status & hit) marks.push([node.id, "candidate"]);
            else if (selected === "isolate") hidden.push(node.id);
        }
    }
    const summary = data.analyzed ? files.length + " candidates / " + data.analyzed + " analyzed files · " + data.roots +
        " entry points" : "Insufficient coverage to assess unused files.";
    const rows = files.slice(offset, offset + limit).map(([file, kind]) => ({ file, kind, tree: true,
        note: kind === "unreferenced" ? "No verified incoming reference and no path from known entries." :
            "Has references but no verified path from known entries. May belong to an isolated cycle." }));
    const components = Object.entries(data.excluded).map(([reason, n]) => reason + " · " + n);
    // Section sizes before every row is loaded.
    const counts = new Map<string, number>();
    for (const [, kind] of files) counts.set(kind, (counts.get(kind) ?? 0) + 1);
    return { selected, summary, rows, offset, counts: [...counts], hidden, total: files.length, marks, components, options: files.length ? options : [],
        breakdown: "Static candidates only. Check external and dynamic uses before deleting anything." };
}
