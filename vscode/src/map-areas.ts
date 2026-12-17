import type { Location, moduleGraph, Navigation, Row, Scene, SceneEdge, SceneNode, Status } from "./map-layout";
import { CanvasSize, combine, count, grid, gridSize, tile } from "./map-grid";

type Graph = ReturnType<typeof moduleGraph>;
const labels = new Map(Object.entries({
    entry: "Entry points", pages: "Pages & navigation", ui: "UI components", state: "State management",
    client: "API clients", api: "Routes & API", security: "Security & middleware", logic: "Business logic",
    authentication: "Authentication", authorization: "Authorization",
    models: "Models", storage: "Persistence", jobs: "Workers & jobs", workflow: "Workflows", other: "Other sources",
    platform: "Platform", assets: "Assets", tests: "Tests", configuration: "Configuration", utilities: "Utilities",
    scripts: "Scripts", support: "Supporting files"
}));
const supporting = new Set(["platform", "assets", "tests", "configuration", "utilities", "scripts"]);
type Area = {
    id: string; kind: string; files: string[]; status: Status; stores: Set<string>; previous: Set<string>;
    support?: Area; counts: Map<string, number>;
};
const title = (area: Area) => labels.get(area.kind)!;
/** What an area contains, beyond its files. */
function measure(area: Area) {
    for (const [name, n] of area.counts) return name === "access" ? n + (n === 1 ? " access" : " accesses") : count(n, name);
    return count(area.files.length, "file");
}

function storeStatus(now: Set<string>, then: Set<string>, comparing: boolean): Status {
    if (!comparing) return "same";
    if (!then.size) return "added";
    if (!now.size) return "removed";
    return now.size === then.size && [...now].every(name => then.has(name)) ? "same" : "changed";
}

/** A projection of snapshot membership. Only file evidence connects two areas. */
export class Areas {
    private readonly groups = new Map<string, Map<string, Area>>();
    readonly byFile = new Map<string, Area>();
    readonly members = new Map<string, string[]>();
    private readonly peers = new Map<string, Map<string, { direction: string; confirmed: boolean }>>();

    constructor(private graph: Graph) {
        const { after, before } = graph;
        if (!after.responsibilities) return;
        const areaFor = (pkg: string, kind: string, status: Status) => {
            if (!this.groups.has(pkg)) this.groups.set(pkg, new Map());
            const groups = this.groups.get(pkg)!;
            let area = groups.get(kind);
            if (!area) {
                area = { id: "area:" + JSON.stringify([pkg, kind]), kind, status, files: [],
                    stores: new Set(), previous: new Set(), counts: new Map() };
                groups.set(kind, area);
                this.members.set(area.id, area.files);
            } else area.status = combine(area.status, status);
            return area;
        };
        for (const file of Object.keys(graph.files).sort()) {
            const pkg = graph.owners.get(graph.files[file]);
            if (pkg === undefined) continue;
            const now = after.responsibilities[file]?.kind;
            const then = before?.responsibilities?.[file]?.kind;
            const kind = now ?? then ?? "other";
            const status = this.status(file);
            const area = areaFor(pkg, labels.has(kind) && kind !== "support" ? kind : "other", status);
            area.files.push(file);
            if (supporting.has(kind)) {
                area.support = areaFor(pkg, "support", status);
                area.support.files.push(file);
            }
            this.byFile.set(file, area);
        }
        const add = (file: string, key: string, store?: string, prior = false) => {
            const area = this.byFile.get(file);
            if (!area) return;
            if (!prior) area.counts.set(key, (area.counts.get(key) ?? 0) + 1);
            if (store) {
                const bucket = prior ? "previous" : "stores";
                area[bucket].add(store);
                area.support?.[bucket].add(store);
            }
        };
        for (const r of after.routes ?? []) add(r.file, "route");
        for (const p of after.pages ?? []) add(p.file, "page");
        for (const c of after.clientCalls ?? []) add(c.file, "request");
        for (const c of after.possibleCalls ?? []) add(c.file, "candidate");
        for (const [model, prior] of [[after, false], [before, true]] as const) {
            if (!model) continue;
            for (const [file, names] of Object.entries(model.resources ?? {}))
                for (const name of names) add(file, "client", name, prior);
            for (const doc of Object.values(model.documentModels ?? {})) {
                if (!prior) add(doc.file, "model");
                for (const a of doc.accesses) add(a.file, "access", "MongoDB", prior);
            }
        }
    }

    private status(file: string): Status {
        const { after, before } = this.graph;
        if (!before) return "same";
        if (!Object.hasOwn(after.files ?? {}, file)) return "removed";
        if (!Object.hasOwn(before.files ?? {}, file)) return "added";
        const old = before.responsibilities?.[file];
        return old && old.kind !== after.responsibilities?.[file]?.kind ? "changed" : "same";
    }

    /** The responsibilities with the most files, as rows of a component. */
    summary(pkg: string, limit: number): Row[] {
        const all = [...this.groups.get(pkg)?.values() ?? []].filter(a => a.kind !== "support" && !a.support && a.kind !== "other")
            .sort((a, b) => b.files.length - a.files.length);
        const rows = all.slice(0, all.length > limit ? limit - 1 : limit).map<Row>(area =>
            ({ text: title(area), value: measure(area), target: { pkg, area: area.kind }, status: area.status }));
        if (rows.length < all.length) rows.push({ text: count(all.length - rows.length, "more area"), value: "Explore",
            target: { pkg }, status: all.slice(rows.length).map(a => a.status).reduce(combine) });
        return rows;
    }

    addRequest(from: string, to: string, confirmed: boolean) {
        const { owners, files } = this.graph;
        const a = owners.get(files[from]), b = owners.get(files[to]);
        if (a === undefined || b === undefined || a === b) return;
        if (!this.peers.has(a)) this.peers.set(a, new Map());
        if (!this.peers.has(b)) this.peers.set(b, new Map());
        const connect = (pkg: string, target: string, direction: string) => {
            const peers = this.peers.get(pkg)!;
            if (!peers.get(target)?.confirmed) peers.set(target, { direction, confirmed });
        };
        connect(a, b, "downstream");
        connect(b, a, "upstream");
    }

    scene(pkg: string, request: Location, trail: Navigation["trail"], size: CanvasSize,
        file?: string, anchor?: string): Scene | undefined {
        const groups = this.groups.get(pkg);
        if (!groups) return;
        const selected = file ? this.byFile.get(file) : groups.get(request.area ?? "");
        const support = selected?.support || (!selected && request.support && groups.get("support"));
        const at: Location = support ? { pkg, support: true } : { pkg };
        if (support) trail.push({ label: title(support), at });
        if (selected && selected.kind !== "support") {
            const location = { ...at, area: selected.kind };
            trail.push({ label: title(selected), at: location });
            const { capacity } = gridSize(size);
            const paths = selected.files;
            const pages = Math.ceil(paths.length / capacity);
            const pin = file ?? (anchor?.startsWith("file:") ? anchor.slice(5) : undefined);
            const pos = pin ? paths.indexOf(pin) : -1;
            const page = pos >= 0 ? Math.floor(pos / capacity) : Math.min(pages - 1, Math.max(0, request.page ?? 0));
            const items = paths.slice(page * capacity, (page + 1) * capacity).map(path => {
                const slash = path.lastIndexOf("/");
                return { ...tile("file:" + path, "file", path.slice(slash + 1), this.status(path)), file: path,
                    detail: path.slice(pkg ? pkg.length + 1 : 0, Math.max(0, slash)) };
            });
            return grid(items, [], size, { at: { ...location, page }, trail, pages, total: paths.length,
                reveal: file ? "file:" + file : undefined, areas: true });
        }
        const items: SceneNode[] = [];
        const edges: SceneEdge[] = [];
        const stores = new Set<string>(), previous = new Set<string>();
        const comparing = !!this.graph.before?.graphVersion;
        for (const [kind, area] of groups) {
            if (!!area.support !== !!support) continue;
            const detail = [count(area.files.length, "file")];
            if (kind === "support") detail.push(count([...groups.keys()].filter(k => supporting.has(k)).length, "group"));
            else if (area.counts.size) detail.push(measure(area));
            items.push({ ...tile(area.id, "module", title(area), area.status), area: kind, detail: detail.join(" · "),
                target: kind === "support" ? { pkg, support: true } : { ...at, area: kind } });
            if (area.stores.size || area.previous.size) {
                for (const name of area.stores) stores.add(name);
                for (const name of area.previous) previous.add(name);
                edges.push({ from: area.id, to: "db", style: "db", status: storeStatus(area.stores, area.previous, comparing) });
            }
        }
        if (stores.size || previous.size) {
            const names = new Set([...stores, ...previous]);
            const label = names.size === 1 ? [...names][0] : "Databases";
            items.push({ ...tile("db", "database", label, storeStatus(stores, previous, comparing)), area: "database",
                scope: pkg,
                technology: names.size === 1 ? label : undefined, detail: names.size > 1 ? [...names].sort().join(" · ") : undefined,
                target: { data: names.size === 1 ? "db:" + label : "overview" } });
        }
        // Keep the overview bounded. Further peers are still available in the inspector.
        if (!support) for (const [name, { direction, confirmed }] of [...(this.peers.get(pkg) ?? [])].slice(0, 4)) {
            items.push({ ...tile("pkg:" + name, "package", name || "Root modules", "same"), area: direction,
                detail: (direction === "upstream" ? "Incoming HTTP" : "Outgoing HTTP") + (confirmed ? "" : " · candidate"),
                target: { pkg: name } });
        }
        return { nodes: items, edges, groups: [], width: 0, height: 0,
            navigation: { at, trail, pages: 1, total: items.length, areas: true } };
    }
}
