import type { Location, View } from "./map-layout";
import type { MapExplorer } from "./map-explorer";
import { CanvasSize, gridSize } from "./map-grid";
import { catalog } from "./map-catalog";
import { searchDocuments, searchStores } from "./map-documents";
import { availableViews } from "./map-profiles";

export type HitKind = "component" | "module" | "service" | "database" | "table" | "endpoint" | "screen" | "command" | "file" | "repository";
/** One result. A target opens a place on the map, a file reveals the file, a root switches folder. */
export interface Hit { kind: HitKind; label: string; detail?: string; file?: string; root?: string; target?: Location }
export interface Section { kind: HitKind; label: string; total: number }
interface Matches { kind: HitKind; label: string; items: Hit[] }

/** Results per request, unless the webview asks for fewer. */
export const searchPage = 30;
const all = Number.MAX_SAFE_INTEGER;
const leaf = (file: string) => file.slice(file.lastIndexOf("/") + 1);
const parent = (file: string) => file.slice(0, Math.max(0, file.lastIndexOf("/")));

/** What each view shows first. The rest follows in the usual order. */
const first: Record<View, HitKind[]> = {
    architecture: ["component", "module", "service"], structure: ["file"], data: ["database", "table"],
    api: ["endpoint"], pages: ["screen"], commands: ["command"]
};
const order: HitKind[] = ["component", "module", "service", "database", "table", "endpoint", "screen", "command", "file"];

/** Returns one window of all matches, with the size of every section. */
export function windowOf(sections: Matches[], offset: number, limit: number) {
    const hits: Hit[] = [];
    let start = 0;
    for (const section of sections) {
        const end = start + section.items.length;
        if (hits.length < limit && offset < end) hits.push(...section.items.slice(Math.max(0, offset - start), Math.max(0, offset - start) + limit - hits.length));
        start = end;
    }
    return { total: start, hits, sections: sections.filter(s => s.items.length).map(({ kind, label, items }) => ({ kind, label, total: items.length })) };
}

export interface Query { query: string; view: View; size: CanvasSize; protocol?: string; infra?: "containers" | "kubernetes" }

// Scrolling asks for the next window of the same query: match once per snapshot.
const recent = new WeakMap<MapExplorer, { key: string; sections: Matches[] }>();

/** Architecture, data, interfaces and files of one snapshot, in sections. */
export function searchMap(explorer: MapExplorer, request: Query, offset = 0, limit = searchPage) {
    const term = request.query.trim().toLowerCase();
    const key = JSON.stringify([term, request.view, request.size.width, request.size.height, request.protocol, request.infra]);
    let sections = recent.get(explorer)?.key === key ? recent.get(explorer)!.sections : undefined;
    if (!sections) {
        sections = term ? collect(explorer, term, request) : [];
        recent.set(explorer, { key, sections });
    }
    return windowOf(sections, offset, limit);
}

function collect(explorer: MapExplorer, term: string, { query, view, size, protocol, infra }: Query): Matches[] {
    const views = availableViews(explorer);
    const has = (text?: string) => !!text && text.toLowerCase().includes(term);
    const found = new Map<HitKind, Matches>();
    const add = (kind: HitKind, label: string, items: Hit[]) => { if (items.length) found.set(kind, { kind, label, items }); };
    const { graph, relations } = explorer;

    if (views.includes("architecture")) {
        add("component", "Components", graph.names.flatMap(pkg => {
            const name = relations.names.get(pkg) ?? (pkg || explorer.after.root || "Project");
            if (!has(name) && !has(pkg)) return [];
            const modules = graph.packages.get(pkg)?.length ?? 0;
            return [{ kind: "component" as const, label: name, target: { pkg },
                detail: [pkg && pkg !== name ? pkg : "", modules + (modules === 1 ? " module" : " modules")].filter(Boolean).join(" · ") }];
        }));
        add("module", "Modules", graph.modules.flatMap(module => {
            if (!has(module)) return [];
            const files = explorer.filesIn(module), owner = graph.owners.get(module);
            const area = owner === undefined ? "" : relations.names.get(owner) ?? owner;
            const detail = [area, files.length + (files.length === 1 ? " file" : " files")].filter(Boolean).join(" · ");
            return [files.length === 1 ? { kind: "module" as const, label: module, detail, file: files[0] }
                : { kind: "module" as const, label: module, detail, target: { module } }];
        }));
        const boards = infra ? [infra, infra === "containers" ? "kubernetes" as const : "containers" as const] : ["containers" as const, "kubernetes" as const];
        if (!explorer.infrastructure.empty) add("service", "Services and resources", boards.flatMap(board => {
            const result = explorer.infrastructure.search(board, query, 0, all);
            return result.targets.map((target, i) => ({ kind: "service" as const, label: result.matchedSymbols[i], detail: result.files[i], target }));
        }));
    }
    if (views.includes("data")) {
        add("database", "Databases", searchStores(explorer.after, explorer.before, query).map(store => ({ kind: "database" as const,
            label: store.name, target: store.target, detail: store.tables ? store.tables + (store.tables === 1 ? " table" : " tables") : "Dependency or client" })));
        const docs = searchDocuments(explorer.after, size, query, 0, all);
        if (docs) add("table", "Tables and fields", docs.targets.map((target, i) => ({ kind: "table" as const,
            label: docs.matchedSymbols[i], detail: docs.files[i] || undefined, target })));
    }
    for (const kind of ["api", "pages"] as const) {
        if (!views.includes(kind)) continue;
        const result = catalog(explorer, kind).search(query, 0, kind === "api" && view === "api" ? protocol : undefined, all);
        add(kind === "api" ? "endpoint" : "screen", kind === "api" ? "Endpoints" : "Screens", result.targets.map((target, i) => ({
            kind: kind === "api" ? "endpoint" as const : "screen" as const, label: result.matchedSymbols[i], detail: result.files[i], target })));
    }
    if (views.includes("commands")) {
        const { capacity } = gridSize(size);
        const seen = new Map((explorer.before?.commands ?? []).concat(explorer.after.commands ?? []).map(c => [JSON.stringify([c.name, c.file]), c]));
        add("command", "Commands", [...seen.values()].flatMap((c, i) => has(c.name) || has(c.file) ? [{ kind: "command" as const,
            label: c.name, detail: c.file + " · L" + c.line, target: { catalog: "commands" as const, page: Math.floor(i / capacity) } }] : []));
    }
    if (explorer.hasInventory) {
        const result = explorer.search(query, 0, view === "structure", all);
        add("file", "Files", result.files.map((file, i) => {
            const symbol = result.matchedSymbols?.[i];
            return { kind: "file" as const, file, label: symbol ? symbol + " · " + leaf(file) : leaf(file), detail: parent(file) || undefined };
        }));
    }
    const preferred = infra ? ["service" as const, ...first[view]] : first[view];
    return [...preferred, ...order].filter((kind, i, list) => list.indexOf(kind) === i && found.has(kind)).map(kind => found.get(kind)!);
}
