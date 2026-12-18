import type { Location, MapModel, Navigation, Scene, SceneEdge, SceneNode, Status } from "./map-layout";
import { CanvasSize, combine, count, grid, gridSize, tile } from "./map-grid";
import type { MapExplorer } from "./map-explorer";
import { badge, httpTarget, protocolOf, routeId } from "./map-api-protocol";

type View = "api" | "pages";
export type Entry = {
    id: string; pkg: string; section: string; label: string; detail: string; role: string;
    file: string; line?: number; files: string[]; status: Status;
    route?: MapModel["routes"][number]; path?: string;
};
const leaf = (p: string) => p.slice(p.lastIndexOf("/") + 1);
const screens = /[_.-](?:screen|page|widget|view)$/i;
const companions = /[_.-](?:model|state|controller|bloc|viewmodel)$/i;
const base = (file: string) => file.replace(/\.[^./]+$/, "");
const stem = (file: string) => base(file).replace(screens, "").replace(companions, "");
const cache = new WeakMap<MapExplorer, Partial<Record<View, Catalog>>>();

function screenCandidate(model: MapModel, file: string) {
    return screens.test(base(file)) || model.symbols?.[file]?.some(s => /(?:Screen|Page|View|Widget)$/.test(s.name));
}

// Check availability without building the companion index for every dependency.
/** Route sources of the scanners that an AI-Assisted Scan enables. */
const routeSources: Record<string, string> = {
    express: "Express", koa: "Koa", hono: "Hono", fastify: "Fastify", spring: "Spring", "go-http": "Go net/http",
    gin: "Gin", echo: "Echo", chi: "Chi", axum: "Axum", actix: "Actix Web"
};

export function hasPages(model: MapModel) {
    const roles = model.responsibilities ?? {};
    return !!model.pages?.length || Object.keys(roles).some(file => roles[file].kind === "pages" && screenCandidate(model, file));
}

export function catalog(explorer: MapExplorer, view: View) {
    let catalogs = cache.get(explorer);
    if (!catalogs) cache.set(explorer, catalogs = {});
    return catalogs[view] ??= new Catalog(explorer, view);
}

function collect(model: MapModel, view: View) {
    const entries = new Map<string, Entry>();
    const owner = (f: string) => model.modulePackages?.[model.files?.[f] ?? ""] ?? "";
    if (view === "api") {
        for (const r of model.routes ?? []) {
            const pkg = owner(r.file);
            const id = routeId(r, pkg);
            const section = r.file.slice(pkg ? pkg.length + 1 : 0);
            const role = r.mountHint ? "Suggested mount" : r.source === "fastapi-router" ? "Mount unknown" : r.source === "fastapi" ? "FastAPI" :
                r.source === "fastapi-registration" ? "FastAPI wrapper" :
                r.source === "codegraph" ? "CodeGraph" : r.source === "scan" && r.handler ?
                    (r.handler.startsWith(r.file + "#") ? "Next.js" : "NestJS") : routeSources[r.source] ?? (r.source || "Source unknown");
            entries.set(id, { id, pkg, route: r, section, label: badge(r) + " " + r.path,
                detail: r.handler || leaf(r.file), role,
                file: r.file, line: r.line, files: [r.file], status: "same" });
        }
        return entries;
    }
    const members = new Set(Object.keys(model.responsibilities ?? {}).filter(f => model.responsibilities![f].kind === "pages"));
    const pairs = new Map<string, Set<string>>();
    // A companion needs both a matching local stem and a verified code reference.
    for (const link of model.dependencies ?? []) {
        if (link.candidate || !["import", "part", "export"].includes(link.kind)) continue;
        const [file, companion] = companions.test(base(link.from)) ? [link.to, link.from] : [link.from, link.to];
        if (!companions.test(base(companion)) || stem(file) !== stem(companion) || owner(file) !== owner(companion)) continue;
        if (!pairs.has(file)) pairs.set(file, new Set());
        pairs.get(file)!.add(companion);
    }
    const matched = new Set<string>();
    function add(file: string, page?: MapModel["pages"][number]) {
        const pkg = owner(file) || page?.package || "";
        const id = JSON.stringify([pkg, file, page?.path]);
        const files = [...new Set([file, ...[...(pairs.get(file) ?? [])].sort(), ...(page?.declaration ? [page.declaration] : [])])];
        files.forEach(f => matched.add(f));
        const candidate = screenCandidate(model, file);
        const section = page ? "Declared routes" : candidate ? "Candidate screens" : "Unclassified files";
        const title = leaf(stem(file)).replace(/[_-]+/g, " ");
        entries.set(id, { id, pkg, section, files, file, path: page?.path, label: page?.path ?? (candidate ? title : leaf(file)),
            role: page?.registration ? "Declared · wrapper" : page ? "Declared" : candidate ? "Candidate" : "Unclassified",
            detail: files.length > 1 ? count(files.length, "file") + " · " + leaf(file) : file, status: "same" });
    }
    for (const page of model.pages ?? []) add(page.file, page);
    for (const file of members) if (!matched.has(file) && !companions.test(base(file))) add(file);
    for (const file of members) if (!matched.has(file)) add(file);
    return entries;
}

class Catalog {
    readonly entries: readonly Entry[];
    private readonly api: boolean;

    constructor(private explorer: MapExplorer, private view: View) {
        this.api = view === "api";
        const items = collect(explorer.after, view);
        if (explorer.before) {
            const old = collect(explorer.before, view);
            for (const [id, item] of items) {
                if (!old.has(id)) item.status = "added";
                else {
                    const previous = old.get(id)!;
                    if (previous.detail !== item.detail || previous.role !== item.role ||
                        JSON.stringify(previous.route?.access) !== JSON.stringify(item.route?.access) ||
                        JSON.stringify(previous.files) !== JSON.stringify(item.files)) item.status = "changed";
                }
            }
            for (const [id, item] of old) if (!items.has(id)) items.set(id, { ...item, status: "removed" });
        }
        this.entries = [...items.values()].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    }

    hasScreens(pkg?: string) {
        return this.entries.some(e => e.pkg === pkg && (e.path !== undefined || e.role === "Candidate"));
    }

    private target(e: Entry): Location { return { catalog: this.view, pkg: e.pkg, section: e.section, item: e.id }; }

    search(query: string, offset: number, protocol?: string, limit = 8) {
        const files: string[] = [], targets: Location[] = [], matchedSymbols: string[] = [];
        const words = query.toLowerCase().trim().split(/\s+/);
        let total = 0;
        for (const e of this.entries) {
            const transport = e.route && protocolOf(e.route);
            if (protocol && protocol !== transport) continue;
            const haystack = [e.label, e.detail, e.pkg, ...e.files, transport === "ws" ? "websocket" : transport].join(" ").toLowerCase();
            if (!words.every(w => haystack.includes(w))) continue;
            if (total++ < offset || files.length >= limit) continue;
            files.push(e.file);
            matchedSymbols.push(e.label);
            const target = this.target(e);
            if (protocol) target.protocol = protocol;
            targets.push(target);
        }
        return { total, files, targets, matchedSymbols, noun: this.api ? "endpoint" : "screen" };
    }

    details(e: Entry): SceneNode[] {
        const model = e.status === "removed" ? this.explorer.before! : this.explorer.after;
        const items: SceneNode[] = e.files.map((file, i) => ({
            ...tile("file:" + file, "file", i || !e.route ? leaf(file) : e.detail, e.status),
            file, line: !i ? e.line : undefined, role: !i ? e.route ? e.role + " · Handler" : e.role :
                companions.test(base(file)) ? "Companion" : "Route declaration",
            detail: file + (!i && e.line ? " · L" + e.line : "")
        }));
        if (e.route && httpTarget(e.route)) {
            const same = model.routes.filter(r => httpTarget(r) && r.method === e.route!.method && r.path === e.route!.path);
            if (same.length === 1) for (const candidate of [false, true]) {
                for (const c of (candidate ? model.possibleCalls : model.clientCalls) ?? []) {
                    if (c.route !== e.label) continue;
                    items.push({ ...tile("call:" + items.length, "file", leaf(c.file), e.status),
                        role: candidate ? "Candidate caller" : "Matched caller", file: c.file, line: c.line,
                        detail: c.file + " · L" + c.line });
                }
            }
        }
        if (e.path) {
            const absent = e.status === "removed" ? "added" : "removed";
            const paths = new Map(this.entries.filter(n => n.pkg === e.pkg && n.path && n.status !== absent)
                .map(n => [n.path, n]));
            for (const link of model.navigation ?? []) {
                if ((link.package ?? "") !== e.pkg || link.to === link.from || link.to !== e.path && link.from !== e.path) continue;
                const incoming = link.to === e.path;
                const peer = paths.get(incoming ? link.from : link.to);
                if (!peer && !(incoming && link.from === "layout")) continue;
                items.push({ ...tile("nav:" + items.length, "page", peer?.label ?? "Layout", e.status),
                    role: incoming ? "From" : "Navigate to", detail: link.via,
                    file: link.via, target: peer ? this.target(peer) : undefined });
            }
        }
        return items;
    }

    scene(request: Location, size: CanvasSize, anchor?: string, architecture = false): Scene {
        const name = (pkg: string) => this.explorer.relations.names.get(pkg) ?? (pkg || "Root modules");
        let at: Location = architecture ? {} : { catalog: this.view };
        const trail: Navigation["trail"] = [{ label: architecture ? "Architecture" : this.api ? "API" : "Pages", at }];
        const pkg = request.pkg !== undefined && this.entries.some(e => e.pkg === request.pkg) ? request.pkg : undefined;
        if (pkg !== undefined) {
            at = { ...at, pkg };
            trail.push({ label: name(pkg), at });
            if (architecture) {
                at = { ...at, area: "pages" };
                trail.push({ label: "Pages & navigation", at });
            }
        }
        const all = pkg === undefined ? this.entries : this.entries.filter(e => e.pkg === pkg);
        const section = pkg !== undefined && all.some(e => e.section === request.section) ? request.section : undefined;
        if (section !== undefined) {
            at = { ...at, section };
            trail.push({ label: section, at });
        }
        const subset = section === undefined ? all : all.filter(e => e.section === section);
        const selected = section !== undefined && subset.find(e => e.id === request.item);
        const { capacity } = gridSize(size);
        const edges: SceneEdge[] = [];
        let items: SceneNode[];
        if (selected) {
            at = { ...at, item: selected.id };
            trail.push({ label: selected.label, at });
            items = this.details(selected);
            if (this.api) for (const n of items.slice(1)) edges.push({
                from: n.id, to: items[0].id, style: n.role === "Candidate caller" ? "candidate" : "http", status: n.status
            });
            else for (const n of items.slice(1)) if (n.id.startsWith("nav:")) {
                const outgoing = n.role === "Navigate to";
                edges.push({ from: outgoing ? items[0].id : n.id, to: outgoing ? n.id : items[0].id, style: "nav", status: n.status });
            }
        } else if (pkg === undefined || section === undefined && (this.api || !architecture || subset.length > capacity)) {
            const groups = new Map<string, Entry[]>();
            for (const e of subset) {
                const key = pkg === undefined ? e.pkg : e.section;
                if (!groups.has(key)) groups.set(key, []);
                groups.get(key)!.push(e);
            }
            items = [...groups].map(([key, entries]) => {
                const status = entries.map(e => e.status).reduce(combine);
                const service = pkg === undefined;
                const declared = entries.filter(e => e.path).length;
                return { ...tile(service ? "pkg:" + key : "section:" + key, service ? "package" : this.api ? "routes" : "page",
                    service ? name(key) : this.api ? leaf(key) : key, status),
                    target: { ...at, ...(service ? { pkg: key } : { section: key }) },
                    role: service ? this.api ? "Service" : count(declared, "declared route") : this.api ? key : undefined,
                    detail: this.api ? count(entries.length, "endpoint") : service ?
                        entries.filter(e => e.role === "Candidate").length + " candidates · " +
                        entries.filter(e => e.role === "Unclassified").length + " unclassified" :
                        key === "Candidate screens" ? entries.length + " · No verified route" :
                        entries.length === 1 ? "1 entry" : entries.length + " entries"
                };
            });
        } else {
            items = subset.map(e => ({
                ...tile("item:" + e.id, this.api ? "routes" : "page", e.label, e.status),
                file: e.file, detail: e.detail, role: e.role,
                target: { ...at, section: e.section, item: e.id }
            }));
            if (!this.api) {
                const paths = new Map(subset.filter(e => e.path).map(e => [e.path, "item:" + e.id]));
                const links = new Map<string, SceneEdge>();
                for (const [model, old] of [[this.explorer.after, false], [this.explorer.before, true]] as const) {
                    for (const link of model?.navigation ?? []) {
                        if ((link.package ?? "") !== pkg) continue;
                        const from = paths.get(link.from), to = paths.get(link.to);
                        if (!from || !to || from === to) continue;
                        const key = JSON.stringify([from, to]);
                        links.set(key, { from, to, style: "nav", status: !this.explorer.before || links.has(key) ? "same" : old ? "removed" : "added" });
                    }
                }
                edges.push(...links.values());
            }
        }
        // Keep the handler or screen visible across all pages of its references.
        const pin = selected && capacity > 1 && items.length > 1 ? 1 : 0;
        const stride = capacity - pin;
        const pages = Math.max(1, Math.ceil((items.length - pin) / stride));
        const index = anchor ? items.findIndex(n => n.id === anchor) : -1;
        const page = index < pin ? Math.min(request.page ?? 0, pages - 1) : Math.floor((index - pin) / stride);
        const slice = items.slice(0, pin).concat(items.slice(pin + page * stride, pin + (page + 1) * stride));
        const scene = grid(slice, edges, size,
            { at: { ...at, page }, trail, pages, total: items.length });
        if (!items.length) scene.empty = this.api ? "No static API declarations found." :
            "No declared routes or screen candidates. Check the component’s page directories in project settings.";
        return scene;
    }
}
