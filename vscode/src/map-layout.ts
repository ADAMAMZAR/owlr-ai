// Turns `owlr map` snapshots into positioned scenes for the map panel.
//
// Everything here is pure and deterministic: the same models always give the
// same coordinates, so the map does not move between updates and a change is
// visible as a change. With a `before` model the scene is the union of both,
// each element tagged added, removed, changed or same: removed elements stay
// where they were instead of letting the layout close the gap.

import { defaultCanvas, finish } from "./map-grid";
import { badge, httpTarget, routeId } from "./map-api-protocol";
import { dataScene } from "./map-documents";
import { keyId } from "./map-data-model";
import { databasesOf } from "./map-databases";
import { StructureTree } from "./map-tree";
import { commandScene } from "./map-profiles";
export { finish } from "./map-grid";

export type Status = "same" | "added" | "removed" | "changed";

export interface Dependency {
    from: string; to: string; kind: "import" | "export" | "part" | "call" | "navigation" | "http" | "workflow";
    sources: string[]; line?: number; candidate?: boolean;
}
export interface Component { path: string; name: string; kind: string; entryPoints?: string[] }
export interface DocumentModel {
    name: string; file: string; line: number; collection?: string; embedded: boolean;
    fields: { name: string; type: string; line: number; file?: string; alias?: string; constraints: string[];
        target?: string; relation?: string }[];
    extends?: string;
    indexes: string[];
    accesses: { file: string; line: number; operation: string }[];
}

export interface Anomaly {
    kind: string;
    subject: string;
    detail?: string;
}

export interface MapModel {
    workspaceRole?: "authentication" | "authorization" | "mixed" | "service";
    contracts?: { file: string; method: string; path: string; inbound: boolean; line: number;
        purpose?: MapModel["workspaceRole"]; origin?: string; symbol?: string }[];
    apiSettings?: import("./map-api-evidence").Setting[];
    apiHandlers?: Record<string, import("./map-api-evidence").Handler[]>;
    apiDomains?: Record<string, string>;
    profiles?: Record<string, string>;
    projectProfile?: string;
    architecture?: string;
    infrastructure?: import("./map-infrastructure").Resource[];
    cleanup?: { roots: number; analyzed: number; excluded: Record<string, number>;
        candidates: Record<string, "unreferenced" | "unreachable"> };
    commands?: { file: string; line: number; name: string; registration?: boolean }[];
    stores?: { file: string; line: number; store: string; kind: "client" | "dependency" | "schema" | "factory" | "url" | "service"; name?: string }[];
    /** Key patterns of Redis and Valkey. */
    keySpaces?: import("./map-data-model").KeySpace[];
    graphVersion?: number;
    roles?: Record<string, string>;
    components?: Record<string, Component>;
    technologies?: Record<string, string[]>;
    documentModels?: Record<string, DocumentModel>;
    support?: Record<string, string[]>;
    responsibilities?: Record<string, { kind: string; source: string }>;
    structureFiles?: string[];
    diagnostics?: string[];
    /** What the saved AI-Assisted Scan does not cover yet. */
    anomalies?: Anomaly[];
    dependencies?: Dependency[];
    symbols?: Record<string, { kind: string; line: number; name: string }[]>;
    resources?: Record<string, string[]>;
    root?: string;
    modules: Record<string, string[]>;
    modulePackages?: Record<string, string>;
    pages: { path: string; file: string; package?: string; declaration?: string; registration?: boolean }[];
    navigation: { from: string; to: string; via: string; package?: string }[];
    routes: { method: string; protocol?: string; path: string; handler: string; file: string; source: string; line?: number;
        mountHint?: boolean; access?: { declared?: string[]; hints?: string[] } }[];
    clientCalls: { file: string; line: number; method: string; path: string; route?: string }[];
    possibleCalls?: MapModel["clientCalls"];
    tables: Record<string, { columns: { name: string; type: string; optional?: boolean; line?: number }[]; source: string; file?: string;
        line?: number; store?: string; storedAs?: string; embedded?: boolean; join?: boolean;
        primary?: string[]; partition?: string[]; unique?: string[][]; indexes?: string[][]; aliases?: Record<string, string> }>;
    enums: Record<string, string[]>;
    relations: { from: string; to: string; onDelete?: string }[];
    dataLinks?: import("./map-data-model").DataLink[];
    renames?: { table: string; from: string; to: string; evidence: string }[];
    findings: { kind: string; severity: string; subject: string; detail: string }[];
    files?: Record<string, string>;
    stale?: string[];
    sources?: string[];
}

export interface Row { text: string; status: Status; value?: string; note?: string; file?: string; line?: number; target?: Location;
    data?: import("./map-documents").DataRow }
/** All paths are relative to the selected snapshot. An empty package is the root package. */
export interface Location {
    pkg?: string; module?: string; dir?: string; page?: number;
    focus?: string; cluster?: number; data?: string;
    infra?: "containers" | "kubernetes";
    tree?: string; area?: string; support?: boolean;
    catalog?: "api" | "pages" | "commands"; section?: string; item?: string; protocol?: string;
}
export interface Navigation {
    at: Location;
    trail: { label: string; at: Location }[];
    pages: number;
    total: number;
    links?: number;
    areas?: boolean;
    reveal?: string;
    outside?: { file: string; incoming: boolean; count: number }[];
}
export interface SceneNode {
    api?: import("./map-api").Card;
    data?: import("./map-documents").DataCard;
    id: string;
    kind: "module" | "package" | "folder" | "file" | "database" | "table" | "enum" | "page" | "layout" | "client" | "routes";
    label: string;
    detail?: string;
    rows?: Row[];
    x: number; y: number; w: number; h: number;
    status: Status;
    /** File opened when the node is clicked. */
    file?: string;
    /** The extension owns the potentially large list of files in this module. */
    module?: string;
    target?: Location;
    /** Cards that a card for a whole range stands for. */
    contains?: string[];
    root?: string;
    role?: string;
    area?: string;
    /** Bound client evidence to the component displaying a shared store. */
    scope?: string;
    technology?: string;
    line?: number;
    outside?: number;
    /** Compact header of the frame with this id. */
    chip?: string;
    badge?: string;
    findings?: string[];
}
export interface SceneEdge {
    from: string; to: string;
    /** Row index of the anchor inside a node with rows. */
    fromRow?: number; toRow?: number;
    status: Status;
    style: "dep" | "db" | "http" | "nav" | "fk" | "call" | "candidate" | "infra";
    candidateKind?: "workflow" | "route";
    /** Routed by the extension, around every card. */
    points?: [number, number][];
    deployment?: { relation: string; points: [number, number][] };
    count?: number;
    secondary?: boolean;
    data?: import("./map-documents").DataEdge;
}
export interface SceneGroup {
    id: string; label: string; x: number; y: number; w: number; h: number; status: Status; deployment?: boolean;
    /** The component enclosed by its container. Edges reach the frame. */
    member?: string;
    candidate?: boolean;
}
export interface Scene {
    api?: import("./map-api").Overview;
    data?: import("./map-documents").DataBoard;
    /** Cards show more while zooming in. Kinds are the connections to explain. */
    stack?: { kinds: SceneEdge["style"][] };
    nodes: SceneNode[]; edges: SceneEdge[]; groups: SceneGroup[];
    width: number; height: number; empty?: string;
    navigation?: Navigation;
    bands?: { label: string; x: number; y: number; w?: number; h?: number }[];
}

export type View = "architecture" | "structure" | "data" | "pages" | "api" | "commands";
export const VIEWS: View[] = ["architecture", "structure", "data", "pages", "api", "commands"];

const CHAR = 7.5;
const ROW = 20;
const HEADER = 30;
const GAP_X = 28;
const GAP_Y = 56;
const PAD = 24;
const TITLE = 24;
const MARGIN = 24;

export function layout(view: View, after: MapModel, before?: MapModel): Scene {
    switch (view) {
        case "commands": return commandScene(after, before);
        case "architecture": return placeModules(moduleGraph(after, before));
        case "structure": return new StructureTree(after, before).scene({});
        case "data": return dataScene(after, before, {}, defaultCanvas);
        case "pages": return pages(after, before);
        case "api": return api(after, before);
    }
}

/** `added`/`removed` from membership; `changed` when `same` says the contents differ. */
function statusOf(inAfter: boolean, inBefore: boolean, hasBefore: boolean, same = true): Status {
    if (!hasBefore) return "same";
    if (!inBefore) return "added";
    if (!inAfter) return "removed";
    return same ? "same" : "changed";
}

function union<T>(a: Iterable<T>, b: Iterable<T> = []) {
    return [...new Set([...a, ...b])];
}

function width(texts: string[], minimum = 140) {
    // Reserve room for the leading icon and both text insets.
    return Math.max(minimum, Math.ceil(Math.max(0, ...texts.map(t => t.length)) * CHAR) + 56);
}

/**
 * Longest-path layering: every node sits below all of its parents. `parents`
 * maps a node to the nodes that point at it. Cycles are cut by bounding the
 * number of relaxation rounds.
 */
function ranks(ids: string[], parents: Map<string, string[]>) {
    const rank = new Map(ids.map(id => [id, 0]));
    for (let round = 0; round < ids.length; round++) {
        let moved = false;
        for (const id of ids) {
            const wanted = Math.max(0, ...(parents.get(id) ?? []).filter(p => rank.has(p) && p !== id).map(p => rank.get(p)! + 1));
            if (wanted > rank.get(id)! && wanted < ids.length) { rank.set(id, wanted); moved = true; }
        }
        if (!moved) break;
    }
    return rank;
}

/** Orders each layer alphabetically, then once by the mean position of its parents. */
function order(ids: string[], rank: Map<string, number>, parents: Map<string, string[]>) {
    const layers: string[][] = [];
    for (const id of [...ids].sort()) (layers[rank.get(id)!] ??= []).push(id);
    const position = new Map<string, number>();
    layers.forEach((layer, index) => {
        if (index > 0) {
            const score = (id: string) => {
                const placed = (parents.get(id) ?? []).filter(p => position.has(p)).map(p => position.get(p)!);
                return placed.length ? placed.reduce((a, b) => a + b, 0) / placed.length : Number.MAX_SAFE_INTEGER;
            };
            layer.sort((a, b) => score(a) - score(b) || a.localeCompare(b));
        }
        layer.forEach((id, i) => position.set(id, i));
    });
    return layers.filter(Boolean);
}

/** Places sized nodes layer by layer, centered, from (x0, y0). Returns the block size. */
function place(layers: string[][], nodes: Map<string, SceneNode>, x0: number, y0: number) {
    const widths = layers.map(layer => layer.reduce((sum, id) => sum + nodes.get(id)!.w, 0) + GAP_X * (layer.length - 1));
    const total = Math.max(0, ...widths);
    let y = y0;
    layers.forEach((layer, index) => {
        let x = x0 + (total - widths[index]) / 2;
        const height = Math.max(...layer.map(id => nodes.get(id)!.h));
        for (const id of layer) {
            const node = nodes.get(id)!;
            node.x = x;
            node.y = y;
            x += node.w + GAP_X;
        }
        y += height + GAP_Y;
    });
    return { w: total, h: y - y0 - GAP_Y };
}


function packageOf(module: string, prefixes: Set<string>) {
    const slash = module.indexOf("/");
    if (slash > 0) return module.slice(0, slash);
    return prefixes.has(module) ? module : "";
}

// Repository paths can also be property names inherited from Object.prototype.
function own<T>(record: Record<string, T> | undefined, key: string) {
    return record && Object.hasOwn(record, key) ? record[key] : undefined;
}

/** Membership and evidence are independent of the current viewport. */
export function moduleGraph(after: MapModel, before?: MapModel) {
    const modules = union(Object.keys(after.modules), before ? Object.keys(before.modules) : []).sort();
    const depsOf = (model: MapModel | undefined, module: string) => new Set(own(model?.modules, module) ?? []);
    const nodes = new Map<string, SceneNode>();
    const edges: SceneEdge[] = [];
    const files = before ? { ...before.files, ...after.files } : after.files ?? {};
    const counts = new Map<string, number>();
    for (const owner of Object.values(files)) counts.set(owner, (counts.get(owner) ?? 0) + 1);
    const warnings = new Map<string, string[]>();
    for (const finding of after.findings) {
        const owner = own(files, finding.subject);
        if (!owner) continue;
        const list = warnings.get(owner) ?? [];
        list.push(finding.kind + ": " + finding.detail);
        warnings.set(owner, list);
    }
    for (const module of modules) {
        const now = depsOf(after, module);
        const then = depsOf(before, module);
        const same = now.size === then.size && [...now].every(d => then.has(d));
        const count = counts.get(module) ?? 0;
        nodes.set("m:" + module, {
            id: "m:" + module, kind: "module", label: module, x: 0, y: 0, w: width([module]), h: 48,
            detail: `${count} file${count === 1 ? "" : "s"}`, module: count ? module : undefined,
            status: statusOf(Object.hasOwn(after.modules, module), !!before && Object.hasOwn(before.modules, module), !!before, same),
            findings: warnings.get(module) ?? []
        });
        for (const dependency of union(now, then).sort()) {
            const status = statusOf(now.has(dependency), then.has(dependency), !!before);
            if (dependency === "database") edges.push({ from: "m:" + module, to: "db", status, style: "db" });
            else if (dependency.endsWith(" (HTTP)")) edges.push({ from: "m:" + module, to: "pkg:" + dependency.slice(0, -7), status, style: "http" });
            else edges.push({ from: "m:" + module, to: "m:" + dependency, status, style: "dep" });
        }
    }
    const clients = new Set(edges.filter(e => e.style === "http").map(e => e.from.slice(2)));
    const { names, packages, owners } = modulePackages(modules, after, before, clients);
    return { after, before, modules, packages, names, owners, files, nodes, edges };
}

/** The sidebar only needs package membership. Do not construct graph edges and nodes for it. */
export function modulePackages(modules: string[], after: MapModel, before?: MapModel, clients?: Set<string>) {
    // Older snapshots only have module labels. Infer their packages once.
    const prefixes = new Set(modules.filter(m => m.includes("/")).map(m => m.split("/", 1)[0]));
    const packages = new Map<string, string[]>();
    const owners = new Map<string, string>();
    for (const module of modules) {
        const name = own(after.modulePackages, module) ?? own(before?.modulePackages, module) ?? packageOf(module, prefixes);
        owners.set(module, name);
        const members = packages.get(name) ?? [];
        members.push(module);
        packages.set(name, members);
    }
    const isClient = (name: string) => (packages.get(name) ?? []).some(m => clients?.has(m) ??
        after.modules[m]?.some(d => d.endsWith(" (HTTP)")));
    const names = [...packages.keys()].sort((a, b) => Number(isClient(b)) - Number(isClient(a)) || a.localeCompare(b));
    return { packages, names, owners };
}

/** Wrap wide ranks, then pack the package boxes into as many rows as needed. */
export function placeModules(graph: ReturnType<typeof moduleGraph>, available = 1200): Scene {
    const { after, before, nodes, edges, packages, names } = graph;
    const groups: SceneGroup[] = [];
    let x = MARGIN, y = MARGIN, rowHeight = 0;
    const limit = Math.max(220, available - 2 * MARGIN);
    const incoming = new Map<string, string[]>();
    for (const edge of edges) {
        if (edge.style !== "dep") continue;
        if (!incoming.has(edge.to)) incoming.set(edge.to, []);
        incoming.get(edge.to)!.push(edge.from);
    }
    for (const name of names) {
        const members = packages.get(name)!.map(m => "m:" + m);
        const memberIds = new Set(members);
        const parents = new Map<string, string[]>();
        for (const id of members) parents.set(id, (incoming.get(id) ?? []).filter(p => memberIds.has(p)));
        const rows: string[][] = [];
        for (const layer of order(members, ranks(members, parents), parents)) {
            let row: string[] = [], used = 0;
            for (const id of layer) {
                const w = nodes.get(id)!.w;
                if (row.length && used + w > limit - 2 * PAD) {
                    rows.push(row);
                    row = [];
                    used = 0;
                }
                row.push(id);
                used += w + GAP_X;
            }
            rows.push(row);
        }
        const size = place(rows, nodes, PAD, TITLE + PAD);
        const w = size.w + 2 * PAD, h = size.h + TITLE + 2 * PAD;
        if (x > MARGIN && x + w > MARGIN + limit) {
            x = MARGIN;
            y += rowHeight + GAP_X;
            rowHeight = 0;
        }
        for (const id of members) {
            const node = nodes.get(id)!;
            node.x += x;
            node.y += y;
        }
        const groupModules = packages.get(name)!;
        const inAfter = groupModules.some(m => Object.hasOwn(after.modules, m));
        const inBefore = !!before && groupModules.some(m => Object.hasOwn(before.modules, m));
        groups.push({
            id: "pkg:" + name, label: name || after.root || "project", x, y,
            w, h, status: statusOf(inAfter, inBefore, !!before)
        });
        x += w + GAP_X;
        rowHeight = Math.max(rowHeight, h);
    }
    const all = [...nodes.values()];
    if (edges.some(e => e.style === "db")) {
        const users = edges.filter(e => e.style === "db").map(e => nodes.get(e.from)!).filter(Boolean);
        const center = users.reduce((sum, n) => sum + n.x + n.w / 2, 0) / Math.max(1, users.length);
        const bottom = Math.max(...groups.map(g => g.y + g.h));
        const status: Status = edges.filter(e => e.style === "db").every(e => e.status === "added") && before ? "added" : "same";
        all.push({ id: "db", kind: "database", label: "database", x: center - 70, y: bottom + GAP_Y, w: 140, h: 48, status });
    }
    return finish(all, edges, groups, "No modules found.");
}

function pageKey(pkg: string | undefined, path: string) {
    return pkg ? JSON.stringify([pkg, path]) : path;
}

function pages(after: MapModel, before?: MapModel): Scene {
    type Link = MapModel["navigation"][number];
    const key = (n: Link) => JSON.stringify([n.package ?? "", n.from, n.to]);
    const index = (model?: MapModel) => ({
        pages: new Map(model?.pages.map(p => [pageKey(p.package, p.path), p] as const)),
        links: new Map(model?.navigation.map(n => [key(n), n] as const))
    });
    const now = index(after), then = index(before);
    const paths = union(now.pages.keys(), then.pages.keys()).sort();
    const links = new Map([...then.links, ...now.links]);
    const linkStatus = (link: Link) => statusOf(now.links.has(key(link)), then.links.has(key(link)), !!before);
    const isLayout = (from: string) => from.startsWith("layout");
    const nodes = new Map<string, SceneNode>();
    const orphans = new Set(after.findings.filter(f => f.kind === "orphan-page").map(f => f.subject));
    for (const path of paths) {
        const page = now.pages.get(path) ?? then.pages.get(path)!;
        const detail = page.package ? page.file : page.file.split("/").slice(-2).join("/");
        nodes.set("p:" + path, {
            id: "p:" + path, kind: "page", label: page.path, detail, file: page.file,
            status: statusOf(now.pages.has(path), then.pages.has(path), !!before),
            x: 0, y: 0, w: width([page.path, detail], 120), h: 46,
            findings: orphans.has(page.package ? page.file : page.path) ? ["orphan-page: no link reaches this page"] : []
        });
    }
    // Layouts link to many pages: show their links as rows instead of edges.
    const layoutLinks = [...links.values()].filter(l => isLayout(l.from));
    const layouts = new Map<string, Link[]>();
    for (const link of layoutLinks) {
        const id = pageKey(link.package, link.from);
        const group = layouts.get(id) ?? [];
        group.push(link);
        layouts.set(id, group);
    }
    const layoutNodes: SceneNode[] = [...layouts.keys()].sort().map(id => {
        const group = layouts.get(id)!;
        const name = [group[0].package, group[0].from].filter(Boolean).join(" · ");
        const rows = group.sort((a, b) => a.to.localeCompare(b.to)).map(l => ({ text: "→ " + l.to, status: linkStatus(l) }));
        return {
            id: "layout:" + id, kind: "layout", label: name, detail: "navigation on every page", rows, x: 0, y: 0,
            w: width([name + "    navigation on every page", ...rows.map(r => r.text)], 150), h: HEADER + rows.length * ROW + 6,
            status: rows.every(r => r.status === "added") && before ? "added" : rows.every(r => r.status === "same") ? "same" : "changed"
        };
    });
    const edges: SceneEdge[] = [...links.values()].filter(l => !isLayout(l.from))
        .map(l => ({
            from: "p:" + pageKey(l.package, l.from), to: "p:" + pageKey(l.package, l.to),
            status: linkStatus(l), style: "nav" as const
        }));
    const parents = new Map<string, string[]>();
    const children = new Map<string, string[]>();
    for (const { from, to } of edges) {
        if (from === to) continue;
        if (!parents.has(to)) parents.set(to, []);
        if (!children.has(from)) children.set(from, []);
        parents.get(to)!.push(from);
        children.get(from)!.push(to);
    }
    // Depth from the home page; pages in the layout navigation start one level down.
    const depth = new Map<string, number>();
    const queue: string[] = [];
    for (const node of nodes.values()) if (node.label === "/") { depth.set(node.id, 0); queue.push(node.id); }
    for (const link of layoutLinks) {
        const id = "p:" + pageKey(link.package, link.to);
        if (nodes.has(id) && !depth.has(id)) { depth.set(id, 1); queue.push(id); }
    }
    for (let i = 0; i < queue.length; i++) {
        const id = queue[i];
        for (const child of children.get(id) ?? []) {
            if (!depth.has(child)) { depth.set(child, depth.get(id)! + 1); queue.push(child); }
        }
    }
    const reached = [...nodes.keys()].filter(id => depth.has(id));
    const unreached = [...nodes.keys()].filter(id => !depth.has(id));
    const layers = order(reached, depth, parents);
    const top = MARGIN + (layoutNodes.length ? Math.max(...layoutNodes.map(n => n.h)) + GAP_Y : 0);
    const size = place(layers, nodes, MARGIN, top);
    let x = MARGIN;
    for (const node of layoutNodes) { node.x = x; node.y = MARGIN; x += node.w + GAP_X; }
    const groups: SceneGroup[] = [];
    if (unreached.length) {
        const gx = MARGIN + Math.max(size.w, x - MARGIN) + GAP_X * 2;
        const inner = place(unreached.sort().map(id => [id]), nodes, gx + PAD, top + TITLE + PAD);
        groups.push({ id: "unreached", label: "Not linked", x: gx, y: top, w: inner.w + 2 * PAD, h: inner.h + TITLE + 2 * PAD, status: "same" });
    }
    return finish([...layoutNodes, ...nodes.values()], edges, groups, "No recognized page declarations. Coverage includes Next.js and literal Flutter routes.");
}

function api(after: MapModel, before?: MapModel): Scene {
    const files = { ...before?.files, ...after.files };
    const moduleOf = (file: string) => own(files, file) ?? file.split("/").slice(0, -1).join("/");
    type Route = MapModel["routes"][number];
    function index(model?: MapModel) {
        const routes = new Map<string, Route>();
        const byRequest = new Map<string, string | undefined>();
        for (const r of model?.routes ?? []) {
            const id = routeId(r);
            routes.set(id, r);
            if (!httpTarget(r)) continue;
            const request = r.method + " " + r.path;
            byRequest.set(request, byRequest.has(request) ? undefined : id);
        }
        const calls = new Map<string, { module: string; route: string; file: string; candidate: boolean }>();
        const called = new Set<string>();
        const possible = new Set<string>();
        const clients = new Set<string>();
        for (const candidate of [true, false]) for (const call of (candidate ? model?.possibleCalls : model?.clientCalls) ?? []) {
            const route = call.route && byRequest.get(call.route);
            if (!route) continue;
            const module = moduleOf(call.file);
            calls.set(JSON.stringify([module, route]), { module, route, file: call.file, candidate });
            (candidate ? possible : called).add(route);
            clients.add(module);
        }
        return { routes, calls, called, clients, possible };
    }
    const current = index(after), previous = index(before);
    const routes = new Map([...previous.routes, ...current.routes]);
    // Route modules on the right, one node each with a row per route.
    const byModule = new Map<string, string[]>();
    for (const [key, route] of routes) byModule.set(moduleOf(route.file), [...(byModule.get(moduleOf(route.file)) ?? []), key]);
    const rowOf = new Map<string, [string, number]>();
    const servers: SceneNode[] = [...byModule.keys()].sort().map(module => {
        const keys = byModule.get(module)!.sort((a, b) => routes.get(a)!.path.localeCompare(routes.get(b)!.path) || a.localeCompare(b));
        const rows: Row[] = keys.map((key, index) => {
            rowOf.set(key, ["r:" + module, index]);
            const now = current.routes.get(key);
            const then = previous.routes.get(key);
            const route = routes.get(key)!;
            return {
                text: `${badge(route).padEnd(6)} ${route.path}  → ${route.handler}`,
                status: statusOf(!!now, !!then, !!before, !now || !then || now.handler === then.handler),
                note: now && httpTarget(now) && !current.called.has(key) ? current.possible.has(key) ? "possible client" : "no client call" : undefined
            };
        });
        const file = routes.get(keys[0])!.file;
        return {
            id: "r:" + module, kind: "routes", label: module, rows, file, x: 0, y: 0, w: width([module, ...rows.map(r => r.text + (r.note ? "  · " + r.note : ""))], 200),
            h: HEADER + rows.length * ROW + 6,
            status: rows.every(r => r.status === "added") && before ? "added" : rows.every(r => r.status === "removed") && before ? "removed"
                : rows.every(r => r.status === "same") ? "same" : "changed"
        };
    });
    // Client modules on the left, an edge per (module, route) pair.
    const calls = new Map([...previous.calls, ...current.calls]);
    const clientModules = union([...calls.values()].map(c => c.module)).sort();
    const clients: SceneNode[] = clientModules.map(module => ({
        id: "c:" + module, kind: "client", label: module, detail: "client", x: 0, y: 0, w: width([module]), h: 48,
        file: [...calls.values()].find(c => c.module === module)?.file,
        status: statusOf(current.clients.has(module), previous.clients.has(module), !!before)
    }));
    const edges: SceneEdge[] = [];
    for (const [id, call] of calls) {
        const target = rowOf.get(call.route);
        if (!target) continue;
        const inAfter = current.calls.has(id);
        const inBefore = previous.calls.has(id);
        edges.push({ from: "c:" + call.module, to: target[0], toRow: target[1], status: statusOf(inAfter, inBefore, !!before),
            style: call.candidate ? "candidate" : "call" });
    }
    const clientWidth = Math.max(0, ...clients.map(n => n.w));
    let y = MARGIN;
    for (const node of servers) { node.x = MARGIN + (clients.length ? clientWidth + 160 : 0); node.y = y; y += node.h + GAP_X; }
    const serverHeight = y - MARGIN;
    const clientHeight = clients.reduce((sum, n) => sum + n.h + GAP_X, 0);
    let cy = MARGIN + Math.max(0, (serverHeight - clientHeight) / 2);
    for (const node of clients) { node.x = MARGIN; node.y = cy; cy += node.h + GAP_X; }
    return finish([...clients, ...servers], edges, [], "No recognized API declarations. Owlr reads NestJS, Next.js and FastAPI, and Express, Koa, Hono, Fastify, Spring, Go and Rust routers that an AI-Assisted Scan confirmed.");
}

/** Scene node ids that contain `file`, in every view. */
export function nodesForFile(model: MapModel, file: string): string[] {
    const ids: string[] = [];
    const module = own(model.files, file);
    if (module) ids.push("m:" + module, "c:" + module);
    if (model.routes.some(r => r.file === file) && module) ids.push("r:" + module);
    for (const page of model.pages) if (page.file === file) ids.push("p:" + pageKey(page.package, page.path));
    for (const [name, table] of Object.entries(model.tables)) if (table.file === file) ids.push("t:" + name);
    for (const [id, doc] of Object.entries(model.documentModels ?? {})) {
        if (doc.file === file || doc.accesses.some(access => access.file === file)) ids.push("doc:" + id);
    }
    for (const key of model.keySpaces ?? []) if (key.accesses.some(a => a.file === file)) ids.push(keyId(key));
    ids.push(...databasesOf(model, file).map(store => "db:" + store));
    for (const name of Object.keys(model.enums)) if (Object.values(model.tables).some(t => t.file === file)) ids.push("e:" + name);
    return ids;
}
