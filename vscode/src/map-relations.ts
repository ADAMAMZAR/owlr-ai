import { Dependency, Scene, SceneEdge, SceneNode, Status, moduleGraph } from "./map-layout";
import { componentNames, primaryTechnology } from "./map-topology";
import { Areas } from "./map-areas";
import { badge, httpTarget } from "./map-api-protocol";

export interface Reference extends Dependency {
    request?: string;
    direction: "in" | "out" | "inside";
    status: Status;
    fromRoot?: string;
    toRoot?: string;
}
export interface Details {
    api?: string;
    pages?: string;
    resources?: { label: string; at: import("./map-layout").Location }[];
    personalNote?: string;
    title: string; subtitle?: string; notes: string[];
    incoming: number; outgoing: number; internal: number; candidates: number;
    references: Reference[]; total: number; offset: number;
    files: { path: string; description: string }[];
    symbols: { name: string; kind: string; line: number }[];
    symbolCount: number;
    filters: string[];
    trace?: { steps: { file: string; via: string; line?: number; candidate?: boolean }[]; model: string; label: string };
}

export function details(title: string, subtitle?: string): Details {
    return { title, subtitle, notes: [], incoming: 0, outgoing: 0, internal: 0, candidates: 0,
        references: [], total: 0, offset: 0, files: [], filters: [], symbols: [], symbolCount: 0 };
}

type Fact = Dependency & { status: Status; request?: string };
type Graph = ReturnType<typeof moduleGraph>;
function visibleCandidate(e: Dependency) {
    return e.candidate && ((e.kind === "http" && e.sources.includes("http-wrapper")) ||
        (e.kind === "workflow" && e.sources.includes("registration")));
}
function key(e: Dependency) { return JSON.stringify([e.from, e.to, e.kind, !!e.candidate]); }

export function language(file: string) {
    const ext = file.split(".").at(-1)?.toLowerCase();
    switch (ext) {
        case "ts": case "tsx": case "mts": case "cts": return "TypeScript";
        case "js": case "jsx": case "mjs": case "cjs": return "JavaScript";
        case "py": case "pyi": return "Python";
        case "rs": return "Rust";
        case "dart": return "Dart";
        default: return ext && /^[a-z0-9]{1,10}$/.test(ext) ? ext.toUpperCase() : "Other";
    }
}

/** Index references once, including the opposite endpoint outside this scene.
 * A file can be a member of its module, its package and several nested folders. */
export class Relations {
    private readonly byNode = new Map<string, Fact[]>();
    private readonly members = new Map<string, string[]>();
    private readonly roles = new Map<string, string>();
    readonly languages = new Set<string>();
    readonly kinds = new Set<string>();
    readonly names: Map<string, string>;
    readonly areas: Areas;
    private readonly stores = new Set<string>();
    private readonly accesses = new Map<string, { model: string; label: string; line: number; operation: string }>();
    constructor(private graph: Graph) {
        const { after, before } = graph;
        this.names = componentNames(after);
        this.areas = new Areas(graph);
        for (const technologies of Object.values(after.resources ?? {})) for (const name of technologies) this.stores.add(name);
        if (Object.keys(after.documentModels ?? {}).length) this.stores.add("MongoDB");
        for (const [model, doc] of Object.entries(after.documentModels ?? {})) {
            for (const a of doc.accesses) if (!this.accesses.has(a.file))
                this.accesses.set(a.file, { model, label: doc.collection ?? doc.name, line: a.line, operation: a.operation });
        }
        const routes = new Map((after.routes ?? []).filter(httpTarget).map(r => [r.method + " " + r.path, r.file]));
        const requests = new Map<string, string>();
        for (const call of [...after.clientCalls ?? [], ...after.possibleCalls ?? []]) if (call.route && routes.has(call.route)) {
            requests.set(JSON.stringify([call.file, routes.get(call.route), call.line]), call.route);
        }
        const old = new Map((before?.dependencies ?? []).map(e => [key(e), e]));
        const add = (edge: Dependency, status: Status) => {
            if (!Object.hasOwn(graph.files, edge.from) || !Object.hasOwn(graph.files, edge.to)) return;
            const fact: Fact = { ...edge, status };
            if (edge.kind === "http" && (!edge.candidate || visibleCandidate(edge))) {
                fact.request = requests.get(JSON.stringify([edge.from, edge.to, edge.line]));
                if (after.responsibilities) this.areas.addRequest(edge.from, edge.to, !edge.candidate);
            }
            if (!edge.candidate || visibleCandidate(edge)) this.kinds.add(edge.kind);
            const ids = new Set([...this.ids(edge.from), ...this.ids(edge.to)]);
            for (const id of ids) {
                if (!this.byNode.has(id)) this.byNode.set(id, []);
                this.byNode.get(id)!.push(fact);
            }
        };
        for (const e of after.dependencies ?? []) {
            const present = old.delete(key(e));
            add(e, before?.graphVersion && !present ? "added" : "same");
        }
        for (const edge of old.values()) if (!edge.candidate && after.graphVersion) add(edge, "removed");
        for (const [file, owner] of Object.entries(graph.files)) {
            this.languages.add(language(file));
            for (const id of ["m:" + owner, "pkg:" + graph.owners.get(owner)]) {
                if (!this.members.has(id)) this.members.set(id, []);
                this.members.get(id)!.push(file);
            }
        }
        for (const [id, files] of this.members) {
            const role = this.role(files[0]);
            if (role !== "source" && files.every(file => this.role(file) === role)) this.roles.set(id, role);
            else if (after.graphVersion && id.startsWith("pkg:")) {
                const counts = new Map<string, number>();
                for (const file of files) {
                    const lang = language(file);
                    counts.set(lang, (counts.get(lang) ?? 0) + 1);
                }
                const primary = [...counts].sort((a, b) => b[1] - a[1])[0];
                if (primary && primary[1] * 2 > files.length && primary[0] !== "Other") this.roles.set(id, primary[0]);
            }
        }
    }

    /** Databases used by the files of a node, also before the change. */
    storesOf(id: string): string[] {
        const { after, before } = this.graph, files = this.members.get(id) ?? [], found = new Set<string>();
        for (const model of [after, before]) for (const file of files) {
            for (const name of model?.resources?.[file] ?? []) found.add(name);
        }
        if (this.accesses.size && files.some(file => this.accesses.has(file))) found.add("MongoDB");
        return [...found].sort();
    }
    filesOf(id: string): readonly string[] { return this.members.get(id) ?? []; }
    uses(store: string) { return this.stores.has(store); }

    private role(file: string) {
        const record = this.graph.after.roles ?? {};
        return Object.hasOwn(record, file) ? record[file] : "source";
    }
    private *ids(path: string) {
        const module = this.graph.files[path];
        yield "file:" + path;
        yield "m:" + module;
        const area = this.areas.byFile.get(path);
        if (area) yield area.id;
        if (area?.support) yield area.support.id;
        yield "pkg:" + this.graph.owners.get(module);
        for (let i = path.lastIndexOf("/"); i > 0; i = path.lastIndexOf("/", i - 1)) yield "dir:" + path.slice(0, i);
    }
    private contains(id: string, path: string) {
        const module = this.graph.files[path];
        if (id.startsWith("file:")) return path === id.slice(5);
        if (id.startsWith("dir:")) return path.startsWith(id.slice(4) + "/");
        if (id.startsWith("m:")) return id.slice(2) === module;
        if (id.startsWith("area:")) {
            const area = this.areas.byFile.get(path);
            return area?.id === id || area?.support?.id === id;
        }
        return id === "pkg:" + this.graph.owners.get(module);
    }
    private visible(path: string, nodes: Set<string>) {
        for (const id of this.ids(path)) if (nodes.has(id)) return id;
    }

    *incoming(file: string) {
        for (const edge of this.byNode.get("file:" + file) ?? []) if (edge.to === file) yield edge;
    }

    neighbors(id: string, filter: string, limit: number) {
        const peers = new Map<string, { file: string; incoming: boolean; status: Status }>();
        let count = 0;
        for (const edge of this.byNode.get(id) ?? []) {
            if (edge.candidate || edge.status === "removed" || (filter && filter !== edge.kind)) continue;
            const incoming = this.contains(id, edge.to);
            if (this.contains(id, edge.from) === incoming) continue;
            count++;
            const file = incoming ? edge.from : edge.to;
            const key = Number(incoming) + file;
            if (!peers.has(key) && peers.size < limit) peers.set(key, { file, incoming, status: edge.status });
        }
        return { peers, count };
    }

    annotate(scene: Scene, filter = ""): Scene {
        const { after } = this.graph;
        const ids = new Set(scene.nodes.map(n => n.id));
        const edges = new Map<string, SceneEdge>();
        const external = new Map<string, { file: string; incoming: boolean; count: number }>();
        const areas = scene.navigation?.areas;
        const folders = scene.navigation?.at.module !== undefined || areas;
        const owner = "pkg:" + scene.navigation?.at.pkg;
        const endpoint = (file: string) => {
            if (!areas) return this.visible(file, ids);
            if (scene.navigation?.at.area) return ids.has("file:" + file) ? "file:" + file : undefined;
            const area = this.areas.byFile.get(file);
            if (area && ids.has(area.id)) return area.id;
            if (area?.support && ids.has(area.support.id)) return area.support.id;
            const pkg = "pkg:" + this.graph.owners.get(this.graph.files[file]);
            return ids.has(pkg) ? pkg : undefined;
        };
        const nodes = scene.nodes.map(node => {
            const id = node.id;
            let outside = 0;
            let status = node.status;
            for (const e of this.byNode.get(id) ?? []) {
                if ((e.candidate && !visibleCandidate(e)) || (filter && filter !== e.kind)) continue;
                if (areas && node.kind === "package" && !this.contains(owner, e.from) && !this.contains(owner, e.to)) continue;
                if (!e.candidate && status === "same" && e.status !== "same") status = "changed";
                const from = endpoint(e.from), to = endpoint(e.to);
                if (!from || !to) {
                    if (e.status === "removed") continue;
                    outside++;
                    const file = !from ? e.from : e.to;
                    const key = Number(!from) + file;
                    const peer = external.get(key);
                    if (peer) peer.count++;
                    else external.set(key, { file, incoming: !from, count: 1 });
                    continue;
                }
                if (from !== id || from === to || (!folders && !filter && !e.candidate)) continue;
                const style = e.candidate ? "candidate" : e.kind === "http" ? "http" : areas && !filter ? "dep"
                    : e.kind === "navigation" ? "nav" : e.kind === "call" ? "call" : "dep";
                const workflow = e.kind === "workflow" && !!e.candidate;
                const k = JSON.stringify([from, to, style, workflow]);
                const prior = edges.get(k);
                if (prior) {
                    prior.count = (prior.count ?? 1) + 1;
                    if (prior.status !== e.status) prior.status = "changed";
                } else {
                    const edge: SceneEdge = { from, to, style, status: e.status };
                    if (workflow) edge.candidateKind = "workflow";
                    edges.set(k, edge);
                }
            }
            const pkg = node.kind === "package" ? node.target?.pkg : undefined;
            const component = pkg && Object.hasOwn(after.components ?? {}, pkg) ? after.components![pkg] : undefined;
            const role = component?.kind ?? this.roles.get(id) ?? (node.file ? this.role(node.file) : undefined);
            if (node.kind === "database" && areas) return node;
            if (node.kind === "database" && this.stores.size) {
                const label = this.stores.size === 1 ? [...this.stores][0] : "Databases";
                const detail = this.stores.size > 1 ? [...this.stores].sort().join(" · ") : undefined;
                return { ...node, status, label, detail, technology: detail ? undefined : label,
                    target: { data: detail ? "overview" : "db:" + label } };
            }
            const technology = pkg !== undefined ? primaryTechnology(after, pkg) ?? (this.languages.has(this.roles.get(id)!) ? this.roles.get(id) : undefined) : undefined;
            return { ...node, status, technology, label: pkg !== undefined ? this.names.get(pkg) ?? node.label : node.label,
                role: role && role !== "source" ? role : undefined, outside: outside || undefined };
        });
        if (scene.navigation && external.size) {
            scene.navigation.outside = [...external.values()].sort((a, b) => b.count - a.count).slice(0, 6);
        }
        const links = filter || (folders && !areas) ? [...edges.values()] : scene.edges.concat([...edges.values()]);
        // A confirmed request between the same endpoints takes precedence on the canvas.
        const confirmed = new Set(links.filter(e => e.style === "http").map(e => JSON.stringify([e.from, e.to])));
        return { ...scene, nodes, edges: links.filter(e => e.style !== "candidate" || e.candidateKind === "workflow"
            || !confirmed.has(JSON.stringify([e.from, e.to]))) };
    }

    /** One short static path, on demand. Imported code need not run, and a
     * wrapper match is still tentative. Never traverse removed edges. */
    private trace(files: string[], allowCandidate: boolean): Details["trace"] {
        if (!this.accesses.size) return;
        const queue = files.slice(0, 128).map(file => ({ file, depth: 0 }));
        const seen = new Set(queue.map(s => s.file));
        const previous = new Map<string, Fact>();
        let budget = 4000;
        for (const { file, depth } of queue) {
            const access = this.accesses.get(file);
            if (access) {
                const steps: NonNullable<Details["trace"]>["steps"] = [{ file, via: access.operation, line: access.line }];
                let step = previous.get(file);
                while (step) {
                    steps.push({ file: step.from, via: step.request ?? step.kind, line: step.line, candidate: step.candidate });
                    step = previous.get(step.from);
                }
                return { steps: steps.reverse(), model: access.model, label: access.label };
            }
            if (depth >= 7 || budget <= 0) continue;
            for (const e of this.byNode.get("file:" + file) ?? []) {
                if (--budget < 0 || seen.size >= 1200) break;
                if (e.from !== file || e.status === "removed" || seen.has(e.to)) continue;
                if (e.candidate && !(allowCandidate && e.kind === "http" && visibleCandidate(e))) continue;
                seen.add(e.to);
                previous.set(e.to, e);
                queue.push({ file: e.to, depth: depth + 1 });
            }
        }
    }

    inspect(node: SceneNode, peer?: SceneNode, offset = 0, filter = ""): Details {
        const { after, before } = this.graph;
        const id = node.id;
        const result = details(node.label, node.file ?? node.module ?? node.target?.dir ?? (node.area ? node.detail : node.target?.pkg) ?? node.detail);
        const files = node.file ? [node.file] : this.areas.members.get(id) ?? this.members.get(id) ?? [];
        const owner = node.target?.pkg ?? (node.module !== undefined ? this.graph.owners.get(node.module) : undefined);
        if (!peer && owner !== undefined && (!node.area || node.area === "api") &&
            [after, before].some(m => m?.routes?.some(r => this.graph.owners.get(this.graph.files[r.file]) === owner))) {
            result.api = owner;
        }
        const component = node.kind === "package" && node.target?.pkg && Object.hasOwn(after.components ?? {}, node.target.pkg)
            ? after.components![node.target.pkg] : undefined;
        if (component) result.notes.push("Configured " + component.kind + " · " + component.path);
        if (owner !== undefined && Object.hasOwn(after.profiles ?? {}, owner)) result.notes.push("Project profile · " + after.profiles![owner]);
        if (node.technology) result.notes.push(node.technology);
        if (node.role && !component) result.notes.push(node.role);
        if (node.status !== "same") result.notes.push("Comparison · " + node.status);
        if (node.outside) result.notes.push(node.outside + " links outside this view");
        const counts = new Map<string, number>();
        const origins = new Map<string, number>();
        for (const file of files) {
            const source = after.responsibilities?.[file]?.source;
            if (source && (node.file || this.areas.members.has(id))) origins.set(source, (origins.get(source) ?? 0) + 1);
            const lang = language(file);
            counts.set(lang, (counts.get(lang) ?? 0) + 1);
        }
        if (counts.size) result.notes.push([...counts].sort((a,b) => b[1] - a[1]).slice(0,5).map(([k,v]) => k + " " + v).join(" · "));
        if (origins.size) result.notes.push("Grouping · " + [...origins].map(([k,v]) => k + " " + v).join(" · "));
        const types = new Set<string>();
        result.offset = offset;
        const resource = peer?.kind === "database" || node.kind === "database";
        // The board has one card per database. An area links to all of them.
        const card = [peer, node].find(n => n?.kind === "database")?.id, store = card?.startsWith("db:") ? card.slice(3) : undefined;
        if (!peer && !filter && !offset && (node.file || this.areas.members.has(id))) {
            result.trace = this.trace(files, false) ?? this.trace(files, true);
        }
        for (const e of resource ? [] : this.byNode.get(id) ?? []) {
            const from = this.contains(id, e.from), to = this.contains(id, e.to);
            if (peer && !(from && this.contains(peer.id, e.to))) continue;
            const direction = from && to ? "inside" : from ? "out" : "in";
            if (e.candidate) result.candidates++;
            else if (e.status !== "removed") {
                if (direction === "inside") result.internal++;
                else if (direction === "out") result.outgoing++;
                else result.incoming++;
            }
            types.add(e.kind);
            if (filter && filter !== e.kind && !(filter === direction && !e.candidate && e.status !== "removed")
                && !(filter === "candidate" && e.candidate)) continue;
            if (result.total++ >= offset && result.references.length < 10) result.references.push({ ...e, direction });
        }
        result.filters = [...types].sort();
        for (const file of component?.entryPoints ?? []) {
            if (Object.hasOwn(this.graph.files, file) && result.files.length < 8)
                result.files.push({ path: file, description: "Configured entry point" });
        }
        const contains = (file: string) => node.kind === "database"
            ? node.scope === undefined || this.contains("pkg:" + node.scope, file)
            : this.contains(id, file);
        const resources = resource && before && (node.status === "removed" || peer?.status === "removed") ? before : after;
        if (resource && (!store || store === "MongoDB")) for (const doc of Object.values(resources.documentModels ?? {})) {
            for (const access of doc.accesses) {
                if (result.files.length >= 16) break;
                if (contains(access.file)) result.files.push({ path: access.file,
                    description: (doc.collection ?? doc.name) + " · " + access.operation + " · L" + access.line });
            }
        }
        for (const route of after.routes ?? []) if (!resource && contains(route.file) && result.files.length < 16) {
            result.files.push({ path: route.file, description: badge(route) + " " + route.path + " · " + route.source });
        }
        for (const call of after.clientCalls ?? []) if (!resource && contains(call.file) && result.files.length < 16) {
            result.files.push({ path: call.file, description: "Calls " + call.method + " " + call.path });
        }
        for (const call of after.possibleCalls ?? []) if (!resource && contains(call.file) && result.files.length < 16) {
            result.files.push({ path: call.file, description: "Possible HTTP client · " + call.method + " " + call.path });
        }
        for (const [path, names] of Object.entries(resources.resources ?? {})) {
            if (contains(path) && (!store || names.includes(store)) && result.files.length < 16) result.files.push({ path, description: names.join(", ") });
        }
        if (node.file) {
            const symbols = after.symbols?.[node.file] ?? before?.symbols?.[node.file] ?? [];
            if (Array.isArray(symbols)) {
                result.symbols = symbols.slice(0, 20);
                result.symbolCount = symbols.length;
            }
        }
        for (const warning of node.findings?.slice(0, 5) ?? []) result.notes.push(warning);
        if (peer) result.title = node.label + " → " + peer.label;
        if (!result.total && !filter && !result.files.length) result.notes.push(after.graphVersion
            ? "No file-level evidence for this selection." : "Legacy snapshot. Refresh for file-level evidence.");
        return result;
    }
}
