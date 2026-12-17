import type { Location, MapModel, Scene, SceneEdge, SceneNode } from "./map-layout";
import type { MapExplorer } from "./map-explorer";
import { catalog } from "./map-catalog";
import type { Endpoint, Overview } from "./map-api";
import { badge, protocolOf } from "./map-api-protocol";

export type Setting = { package: string; kind: string; value: string; file: string; line: number };
export type Handler = {
    line: number; definition: number; end: number; parameters?: string[]; response?: string;
    security?: string[]; dependencies?: string[];
    references?: { kind: string; file: string; line: number; name: string }[];
};
type Link = {
    kind: string; caption?: string; file: string; line?: number; label: string; target?: Location; candidate?: boolean;
};
export type Selection = {
    method: string; path: string; handler: string; file: string; line?: number; source: string;
    removed: boolean; parameters: string[]; response?: string; security: string[]; guardHints: string[]; dependencies: string[];
    callers: Link[]; references: Link[]; imports: Link[]; data: Link[]; truncated: boolean;
};
export type Evidence = {
    settings: (Setting & { removed?: boolean })[]; settingsTotal: number;
    versions: string[]; frameworks: string[]; security: number; guardHints: number; unmounted: number; mountHints: number;
    selection?: Selection;
};

const handlers = new WeakMap<MapModel, Map<string, Map<number, Handler>>>();
export function signature(model: MapModel, entry: Endpoint) {
    if (!entry.line) return;
    let index = handlers.get(model);
    if (!index) handlers.set(model, index = new Map());
    let byLine = index.get(entry.file);
    if (!byLine) {
        byLine = new Map((model.apiHandlers?.[entry.file] ?? []).map(h => [h.line, h]));
        index.set(entry.file, byLine);
    }
    return byLine.get(entry.line);
}

export function evidence(explorer: MapExplorer, routes: Endpoint[], includeSettings: (pkg: string) => boolean): Evidence {
    const versions = new Set<string>(), frameworks = new Set<string>();
    const settings = new Map<string, Setting & { removed?: boolean }>();
    let security = 0, guardHints = 0, unmounted = 0, mountHints = 0;
    for (const e of routes) {
        const model = e.status === "removed" ? explorer.before! : explorer.after;
        const protocol = protocolOf(e.route);
        const version = (protocol === "http" || protocol === "ws") &&
            e.route.path.split("/").find(part => /^v\d+(?:\.\d+)*$/i.test(part));
        if (version) versions.add(version);
        if (e.route.mountHint) mountHints++;
        else if (e.route.source === "fastapi-router") unmounted++;
        if (e.route.source?.startsWith("fastapi")) frameworks.add("FastAPI");
        if (e.route.source === "scan" && e.route.handler) frameworks.add(e.role);
        if (e.route.access?.declared?.length || signature(model, e)?.security?.length) security++;
        else if (e.route.access?.hints?.length) guardHints++;
    }
    for (const [model, removed] of [[explorer.after, false], [explorer.before, true]] as const) {
        for (const s of model?.apiSettings ?? []) {
            if (!includeSettings(s.package)) continue;
            const key = JSON.stringify([s.file, s.kind, s.value, s.line]);
            if (!settings.has(key)) settings.set(key, { ...s, removed });
        }
    }
    return { settings: [...settings.values()].slice(0, 100), settingsTotal: settings.size,
        versions: [...versions].sort(), frameworks: [...frameworks].sort(), security, guardHints, unmounted, mountHints };
}

function selection(explorer: MapExplorer, entry: Endpoint): Selection {
    const removed = entry.status === "removed", m = removed ? explorer.before! : explorer.after;
    const h = signature(m, entry);
    const callers = catalog(explorer, "api").details(entry).slice(1).map(n => ({
        file: n.file!, label: n.label, line: n.line, kind: n.role!, candidate: n.role === "Candidate caller"
    }));
    const role = (file: string, kind: string) => {
        const area = m.responsibilities?.[file];
        if (!area || area.source === "fallback") return kind;
        return kind + " · " + area.kind + (area.source === "assisted" ? " (setup hint)" : " (" + area.source + ")");
    };
    const references = (h?.references ?? []).map(r => ({ ...r, label: r.name, caption: r.kind, kind: role(r.file, r.kind) }));
    const imports: Link[] = [], data: Link[] = [];
    const linked = new Set(references.map(r => r.file));
    for (const dep of m.dependencies ?? []) {
        if (dep.from !== entry.file || dep.candidate || linked.has(dep.to) || !["import", "export", "call", "part"].includes(dep.kind)) continue;
        linked.add(dep.to);
        const caption = "File " + dep.kind;
        imports.push({ file: dep.to, caption, kind: role(dep.to, caption + " · " + dep.sources.join(", ")),
            label: dep.to.split("/").at(-1)! });
    }
    for (const [id, doc] of Object.entries(m.documentModels ?? {})) {
        const direct = doc.accesses.find(a => a.file === entry.file && h && a.line >= h.definition && a.line <= h.end);
        const related = direct ?? doc.accesses.find(a => linked.has(a.file) || a.file === entry.file);
        if (!related && !linked.has(doc.file)) continue;
        data.push({ file: doc.file, line: doc.line, label: doc.collection ?? doc.name,
            kind: direct ? "Handler · " + direct.operation : "Related file · " + (related?.operation ?? "model"),
            target: { data: id } });
    }
    for (const [name, table] of Object.entries(m.tables ?? {})) {
        if (table.file && linked.has(table.file)) data.push({ file: table.file, label: name, kind: "Related schema", target: { data: "t:" + name } });
    }
    const params = [...(h?.parameters ?? [])];
    for (const part of entry.route.path.split("/").filter(p => /^[:{[*]/.test(p))) {
        const name = part.replace(/^[:{[*]+|[}\]]+$/g, "");
        if (!params.some(p => p.split(":")[0] === name)) params.push("Path · " + part);
    }
    return { removed, method: badge(entry.route), path: entry.route.path, file: entry.file, line: entry.line,
        handler: entry.detail, source: entry.role, response: h?.response, parameters: params,
        security: [...new Set([...(h?.security ?? []), ...(entry.route.access?.declared ?? [])])],
        guardHints: entry.route.access?.hints ?? [], dependencies: h?.dependencies ?? [],
        callers: callers.slice(0, 80), references: references.slice(0, 80), imports: imports.slice(0, 80), data: data.slice(0, 80),
        truncated: [callers, references, imports, data].some(list => list.length > 80) };
}

/** Keep file context distinct from references observed inside the handler. */
export function focusScene(explorer: MapExplorer, entry: Endpoint, api: Overview, at: Location,
    trail: {label: string; at: Location}[]): Scene {
    const detail = api.selection = selection(explorer, entry);
    const left = detail.callers.slice(0, 5);
    const right = [...detail.references, ...detail.imports].slice(0, 5);
    const docs = detail.data.slice(0, 3);
    const width = 266, step = width + 76;
    const middle = Math.max(left.length, right.length + docs.length, 1) * 90 / 2 + 38;
    const x = 26 + (left.length ? step : 0);
    const node: SceneNode = { id: "route:" + entry.id, kind: "routes", label: entry.label, detail: entry.detail,
        role: entry.role + " · Handler", file: entry.file, line: entry.line, x, y: middle - 42, w: 316, h: 84, status: entry.status };
    const nodes = [node], edges: SceneEdge[] = [];
    const column = (list: Link[], incoming: boolean) => list.forEach((link, i) => {
        const id = (incoming ? "caller:" : "related:") + i;
        nodes.push({ id, kind: link.target ? "database" : "file", file: link.file, line: link.line, target: link.target,
            label: link.label, role: link.caption ?? link.kind, detail: link.file, x: incoming ? 26 : x + node.w + 76,
            w: width, h: 70, y: middle - (list.length * 90) / 2 + i * 90 + 10, status: "same" });
        edges.push({ from: incoming ? id : node.id, to: incoming ? node.id : id, status: "same",
            style: link.candidate ? "candidate" : link.target ? "db" : incoming ? "http" : "dep" });
    });
    column(left, true);
    column([...right, ...docs], false);
    return { api, nodes, edges, groups: [], height: middle * 2, width: Math.max(...nodes.map(n => n.x + n.w)) + 26,
        navigation: { at, trail, pages: 1, total: nodes.length } };
}
