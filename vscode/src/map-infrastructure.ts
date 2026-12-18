import type { Location, MapModel, Row, Scene, SceneEdge, SceneGroup, SceneNode, Status } from "./map-layout";
import { arrange, pack } from "./map-data-layout";
import { CanvasSize, combine, count, finish, tile } from "./map-grid";
import { details, Details } from "./map-relations";
import { Unit, Units, units } from "./map-stack";
import { componentNames } from "./map-topology";

export interface Resource {
    file: string; line: number; technology: "Docker" | "Compose" | "Kubernetes";
    kind: string; name: string; namespace?: string; images?: string[]; ports?: string[]; replicas?: number;
    /** The software of a well-known image and its part in the architecture. */
    product?: string; role?: "service" | "database" | "broker" | "proxy" | "tool";
    links?: { target: number; relation: string; candidate: boolean }[];
    /** The component in this container, or built by this Dockerfile. */
    runs?: { component: string; basis: string; candidate: boolean };
    builds?: { file: string; line: number; name?: string }[];
}
const evidence: Record<string, string> = {
    copy: "The Dockerfile copies this component",
    location: "The Dockerfile is in this component",
    build: "The service builds a Dockerfile of this component",
    image: "A build in this project produces the image",
    mount: "The service mounts the component folder",
    assisted: "Chosen in the AI-Assisted Scan"
};
const workloads = ["Deployment", "StatefulSet", "DaemonSet", "Pod", "ReplicaSet", "Job", "CronJob", "Chart"];
export const containers = (r: Resource) => r.technology === "Compose" || workloads.includes(r.kind);
type Board = NonNullable<Location["infra"]>;
const labels = { containers: "Docker & Compose", kubernetes: "Kubernetes" };
const boardOf = (r: Resource): Board => r.technology === "Kubernetes" ? "kubernetes" : "containers";
export function infrastructureBoards(resources: Resource[] = []) {
    const counts = new Map<Board, number>();
    for (const resource of resources) {
        const key = boardOf(resource);
        counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return [...counts].map(([infra, count]) => ({ infra, label: labels[infra], count }));
}
const jobs = (builds: Resource["builds"] = []) => builds.map(b => "Built by " + (b.name || "a pipeline job") + " · " + b.file + " L" + b.line);
const directory = (file: string) => file.slice(0, Math.max(0, file.lastIndexOf("/"))) || "Project root";
const areaOf = (r: Resource) => r.namespace ? "Namespace · " + r.namespace :
    r.technology === "Compose" ? r.file : directory(r.file);
const pageSize = 20;
export interface Link { from: string; to: string; relation: string; candidate: boolean; status: Status }
export interface Entry { id: string; resource: Resource; status: Status; adjacent: Link[] }

// Resolve integer references inside each snapshot before comparing them. Line
// movements and inserting a manifest earlier in the inventory are not edits.
function index(rows: Resource[] = []) {
    const ordinals = new Map<string, number>();
    const ids = rows.map(r => {
        const key = "infra:" + JSON.stringify([r.file, r.namespace, r.technology, r.kind, r.name]);
        const n = ordinals.get(key) ?? 0;
        ordinals.set(key, n + 1);
        return key + ":" + n;
    });
    const entries = new Map<string, Resource>(), links = new Map<string, Link>();
    rows.forEach((r, i) => {
        const from = ids[i];
        entries.set(from, r);
        for (const { target, relation, candidate } of r.links ?? []) {
            const to = ids[target];
            if (!to || to === from) continue;
            links.set(JSON.stringify([from, to, relation, candidate]), { from, to, relation, candidate, status: "same" });
        }
    });
    return { entries, links };
}

function card({ id, resource: r, status }: Entry, names: Map<string, string>): SceneNode {
    const rows: Row[] = [];
    if (r.images?.length) rows.push({ text: r.technology === "Docker" ? "Base images" : "Images", value: r.images.join(", "), status: "same" });
    if (r.product && r.technology !== "Docker") rows.push({ text: "Software", value: r.product, note: r.role, status: "same" });
    if (r.ports?.length) rows.push({ text: "Ports", value: r.ports.join(", "), status: "same" });
    if (r.replicas !== undefined) rows.push({ text: "Replicas", value: String(r.replicas), status: "same" });
    if (r.runs) rows.push({ text: "Component", value: names.get(r.runs.component) ?? (r.runs.component || "Project root"),
        note: r.runs.candidate ? "possible" : undefined, target: { pkg: r.runs.component }, status: "same" });
    rows.push({ text: "Source", value: r.file, note: "L" + r.line, file: r.file, line: r.line, status: "same" });
    const label = r.technology === "Docker" ? r.file : r.name;
    return { ...tile(id, "file", label, status), rows, w: 326, h: 38 + rows.length * 20,
        technology: r.technology === "Compose" ? "Docker" : r.technology, role: r.technology,
        detail: r.kind === "Chart" ? "Helm chart" : r.kind, file: r.file, line: r.line };
}

export class Infrastructure {
    readonly entries = new Map<string, Entry>();
    private readonly boards = new Map<Board, Entry[]>();
    private readonly files = new Map<string, string[]>();
    /** Containers and Dockerfiles of each component, in source order. */
    private readonly components = new Map<string, Entry[]>();
    private readonly names: Map<string, string>;

    constructor(private readonly after: MapModel, before?: MapModel) {
        this.names = componentNames(after);
        if (!after.infrastructure?.length && !before?.infrastructure?.length) return;
        const now = index(after.infrastructure), old = index(before?.infrastructure);
        const facts = (r: Resource) => JSON.stringify([r.images, r.ports, r.replicas]);
        for (const [id, resource] of new Map([...old.entries, ...now.entries])) {
            const previous = old.entries.get(id);
            const status = !before ? "same" : !previous ? "added" : !now.entries.has(id) ? "removed" :
                facts(previous) === facts(resource) ? "same" : "changed";
            const entry: Entry = { id, resource, status, adjacent: [] };
            this.entries.set(id, entry);
            const board = boardOf(resource);
            if (!this.boards.has(board)) this.boards.set(board, []);
            this.boards.get(board)!.push(entry);
            const component = resource.runs?.component;
            if (component !== undefined) {
                if (!this.components.has(component)) this.components.set(component, []);
                this.components.get(component)!.push(entry);
            }
            if (!this.files.has(resource.file)) this.files.set(resource.file, ["infra:" + board]);
            this.files.get(resource.file)!.push(id);
        }
        for (const [key, link] of new Map([...old.links, ...now.links])) {
            if (before) link.status = !old.links.has(key) ? "added" : !now.links.has(key) ? "removed" : "same";
            const source = this.entries.get(link.from)!;
            if (source.status === "same" && link.status !== "same") source.status = "changed";
            source.adjacent.push(link);
            this.entries.get(link.to)!.adjacent.push(link);
        }
        for (const [board, entries] of this.boards) {
            entries.sort((a, b) => areaOf(a.resource).localeCompare(areaOf(b.resource), "en") || a.id.localeCompare(b.id, "en"));
            if (entries.length <= pageSize) continue;
            // Keep a Service beside its workloads, and a Compose project beside
            // its builds, even if their source directories sort far apart.
            const ordered: Entry[] = [], seen = new Set<string>();
            const append = (entry: Entry) => {
                // A chart can run an image of the other board.
                if (boardOf(entry.resource) === board && !seen.has(entry.id)) {
                    seen.add(entry.id);
                    ordered.push(entry);
                }
            };
            for (const seed of entries) {
                const start = ordered.length;
                append(seed);
                for (let i = start; i < ordered.length; i++) {
                    const item = ordered[i];
                    for (const link of item.adjacent) append(this.entries.get(link.from === item.id ? link.to : link.from)!);
                }
            }
            this.boards.set(board, ordered);
        }
    }

    activity(file: string) {
        const ids = this.files.get(file) ?? [];
        // A manifest declares containers. It does not change the code in them.
        return [...new Set(ids.concat(ids.flatMap(id => [...this.seats.get(id) ?? [], this.placed.get(id) ?? "pkg:"]
            .filter(card => !card.startsWith("pkg:")))))];
    }

    /** Declarations about one thing, and where the overview draws them. */
    private grouped?: Units;
    private placed = new Map<string, string>();
    get units() { return this.grouped ??= units(this.entries); }
    /** A header can stand for several declarations, and a chart can have several headers. */
    private seats = new Map<string, string[]>();
    place(nodes: ReadonlyMap<Unit, string>, seats: [entry: string, chip: string][] = []) {
        this.seats = new Map();
        for (const [entry, chip] of seats) this.seats.set(entry, [...this.seats.get(entry) ?? [], chip]);
        this.placed = new Map();
        for (const [unit, id] of nodes) for (const e of [...unit.containers, ...unit.builds, ...unit.access]) this.placed.set(e.id, id);
    }
    get empty() { return !this.entries.size; }
    /** Enough containers to draw even a single application among them. */
    get composed() { return this.units.list.filter(u => u.containers.length).length > 1; }
    readonly labels = labels;
    readonly boardOf = boardOf;
    boardNames() { return [...this.boards.keys()]; }
    status(board: Board) { return (this.boards.get(board) ?? []).map(e => e.status).reduce(combine, "same"); }
    technology(component: string) {
        return (this.after.technologies?.[component] ?? []).find(t => t !== "Docker" && t !== "Kubernetes");
    }

    /** Declared links from one card of the overview to another. */
    private between(from: string, to: string) {
        const found: { from: Entry; to: Entry; link: Link }[] = [];
        for (const [id, node] of this.placed) if (node === from) for (const link of this.entries.get(id)!.adjacent) {
            if (link.from === id && this.placed.get(link.to) === to)
                found.push({ from: this.entries.get(id)!, to: this.entries.get(link.to)!, link });
        }
        return found;
    }

    /** What manifests say about a connection, next to what the code says. */
    relate(node: SceneNode, peer: SceneNode, data: Details) {
        for (const { from, to, link } of this.between(node.id, peer.id).slice(0, 16)) data.resources = [...data.resources ?? [], {
            label: (link.candidate ? "Possible " : "") + link.relation.replace("_", " ") + " · " + from.resource.name + " → " + to.resource.name + " · "
                + from.resource.file, at: { infra: boardOf(from.resource), item: from.id } }];
        return data;
    }
    /** The database that a card of the overview runs. */
    store(id: string) {
        const entry = [...this.placed].find(([, node]) => node === id)?.[0];
        const unit = entry && this.units.of.get(entry)?.find(u => u.role === "database");
        return unit ? unit.product : undefined;
    }

    search(infra: Board, query: string, offset: number, limit = 8) {
        const q = query.trim().toLowerCase();
        const matches = (this.boards.get(infra) ?? []).filter(({ resource: r }) =>
            [r.kind, r.name, r.file, r.namespace, r.runs?.component, ...(r.images ?? []), ...(r.ports ?? [])].join(" ").toLowerCase().includes(q));
        const hits = matches.slice(offset, offset + limit);
        return { noun: "resource", total: matches.length, files: hits.map(e => e.resource.file),
            matchedSymbols: hits.map(({ resource: r }) => r.kind + " · " + r.name),
            targets: hits.map(e => ({ infra, item: e.id })) };
    }

    inspect(node: SceneNode, peer?: SceneNode) {
        const item = this.entries.get((node.id.startsWith("unit:") ? node.id.slice(5) : node.id).split("\n")[0]);
        if (!item && !node.target?.infra) return;
        const data = details(node.label, item ? item.resource.technology + " · " + item.resource.kind : node.detail);
        data.notes.push("Local declarations only. Running instances and deployed configuration are unverified.");
        if (!item) return data;
        if (peer && this.placed.get(item.id) === node.id) {
            data.title = node.label + " → " + peer.label;
            return this.relate(node, peer, data);
        }
        for (const row of card(item, this.names).rows!) if (row.text !== "Component") data.notes.push(row.text + " · " + row.value + (row.note ? " · " + row.note : ""));
        const { runs, builds } = item.resource;
        if (runs) data.notes.push(evidence[runs.basis] ?? "Matched by the scanner");
        data.notes.push(...jobs(builds));
        const links = peer ? item.adjacent.filter(l => l.from === item.id && l.to === peer.id) : item.adjacent;
        data.resources = links.slice(0, 64).map(l => {
            const outgoing = l.from === item.id;
            const other = this.entries.get(outgoing ? l.to : l.from)!;
            const label = (outgoing ? "→ " : "← ") + (l.candidate ? "Possible " : "") + l.relation +
                " · " + other.resource.kind + " / " + other.resource.name + (l.status === "same" ? "" : " · " + l.status);
            return { label, at: { infra: boardOf(other.resource), item: other.id } };
        });
        if (links.length > 64) data.notes.push("Showing 64 of " + count(links.length, "connection"));
        const twins = peer || !containers(item.resource) ? [] : (this.units.of.get(item.id) ?? []).flatMap(u => u.containers).filter(e => e !== item
            && e.resource.technology === item.resource.technology && e.resource.name === item.resource.name);
        for (const e of twins.slice(0, 16)) data.resources.push({ label: "Also declared in · " + e.resource.file,
            at: { infra: boardOf(e.resource), item: e.id } });
        if (runs && !peer) {
            data.resources.unshift({ label: (runs.candidate ? "Possible component" : "Component") + " · " +
                (this.names.get(runs.component) ?? (runs.component || "Project root")), at: { pkg: runs.component } });
        }
        return data;
    }

    /** Adds the containers of a component to its own details. */
    describe(component: string, data: Details) {
        const entries = this.components.get(component);
        if (!entries) return data;
        data.resources = [...data.resources ?? [], ...entries.slice(0, 32).map(({ id, resource: r }) => ({
            label: (r.runs!.candidate ? "Possibly " : "") + (containers(r) ? "runs in · " + (r.kind === "Chart" ? "Helm chart" : r.technology + " " + r.kind) + " / " + r.name
                : "built from · " + r.file), at: { infra: boardOf(r), item: id } }))]
            .map(r => ({ ...r, label: r.label[0].toUpperCase() + r.label.slice(1) }));
        for (const { resource: r } of entries) data.notes.push(...jobs(r.builds));
        return data;
    }

    scene(infra: Board, request: Location, size: CanvasSize): Scene | undefined {
        const all = this.boards.get(infra);
        if (!all?.length) return;
        const pages = Math.ceil(all.length / pageSize);
        const position = request.item ? all.findIndex(e => e.id === request.item) : -1;
        const page = position >= 0 ? Math.floor(position / pageSize) : Math.min(pages - 1, Math.max(0, request.page ?? 0));
        const items = all.slice(page * pageSize, (page + 1) * pageSize);
        const areas = new Map(items.map(e => [e.id, areaOf(e.resource)]));
        const links = items.flatMap(e => e.adjacent.filter(l => l.from === e.id && areas.has(l.to)));
        // A Compose build can point at a Dockerfile in another directory.
        // Keep related cards inside the same routed area on the current page.
        for (const link of links) {
            const from = areas.get(link.from)!, to = areas.get(link.to)!;
            if (from !== to) for (const [id, area] of areas) if (area === to) areas.set(id, from);
        }
        const aspect = Math.max(.6, Math.min(2.4, size.width / Math.max(1, size.height)));
        const boxes = [...new Set(areas.values())].map(label => {
            const nodes = items.filter(e => areas.get(e.id) === label).map(e => card(e, this.names));
            const wires = links.filter(l => areas.get(l.from) === label);
            const layout = arrange(nodes, wires.map(l => ({ from: l.from, to: l.to, y: 16, port: l.relation })), aspect);
            const compose = new Set(nodes.filter(n => n.role === "Compose").map(n => n.file));
            const title = compose.size > 1 ? count(compose.size, "Compose file") + " · shared builds" : label;
            return { label: title, nodes, wires, layout, w: layout.width + 36, h: layout.height + 56 };
        });
        const { at } = pack(boxes, aspect, 26);
        const groups: SceneGroup[] = [], nodes: SceneNode[] = [], edges: SceneEdge[] = [];
        for (const box of boxes) {
            const spot = at.get(box)!, x = spot.x + 20, y = spot.y + 20;
            groups.push({ id: "deployment:" + box.nodes[0].id, label: box.label, x, y, w: box.w, h: box.h, status: "same" });
            for (const node of box.nodes) {
                const pos = box.layout.at.get(node.id)!;
                nodes.push({ ...node, x: x + 18 + pos.x, y: y + 38 + pos.y });
            }
            box.wires.forEach(({ from, to, relation, candidate, status }, i) => edges.push({
                from, to, status, style: candidate ? "candidate" : "dep",
                deployment: { relation, points: box.layout.paths[i].map(([a, b]) => [x + 18 + a, y + 38 + b]) }
            }));
        }
        return { ...finish(nodes, edges, groups, ""), navigation: { at: { infra, page }, pages, total: all.length,
            reveal: position >= 0 ? request.item : undefined,
            trail: [{ label: "Architecture", at: {} }, { label: labels[infra], at: { infra } }] } };
    }
}
