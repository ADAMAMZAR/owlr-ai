import { Location, MapModel, moduleGraph, Navigation, placeModules, Scene, SceneEdge, SceneNode, Status } from "./map-layout";
import { CanvasSize, combine, count, defaultCanvas, grid, gridSize, maxGridCapacity, tile } from "./map-grid";
import { StructureTree } from "./map-tree";
import { Relations } from "./map-relations";
import { arrangeComponents } from "./map-topology";
import { Infrastructure } from "./map-infrastructure";
import { stack } from "./map-stack";
export { CanvasSize, defaultCanvas, grid, gridSize } from "./map-grid";

function parent(file: string) { return file.slice(0, Math.max(0, file.lastIndexOf("/"))); }
function leaf(file: string) { return file.slice(file.lastIndexOf("/") + 1); }

/** One index per displayed snapshot pair. No disk reads or synthetic dependencies. */
export class MapExplorer {
    readonly graph: ReturnType<typeof moduleGraph>;
    readonly relations: Relations;
    private deployments?: Infrastructure;
    get infrastructure() { return this.deployments ??= new Infrastructure(this.after, this.before); }
    private inventory?: StructureTree;
    private lastOverview?: { key: string; scene: Scene };
    get tree() { return this.inventory ??= new StructureTree(this.after, this.before); }
    get hasInventory() { return this.paths.length > 0 || this.tree.paths.length > 0; }
    private readonly files = new Map<string, string[]>();
    private readonly paths: string[];
    private readonly packages: SceneNode[];
    private readonly showRootModules: boolean;
    readonly summary: string;
    private readonly links: SceneEdge[];
    private readonly bases = new Map<string, string>();
    // Files stay as paths until they actually enter the visible page.
    private folderCache?: { module: string; dir: string; children: (SceneNode | string)[] };

    constructor(readonly after: MapModel, readonly before?: MapModel) {
        const graph = this.graph = moduleGraph(after, before);
        this.relations = new Relations(graph);
        this.paths = Object.keys(graph.files).sort();
        const n = before ? Object.keys(after.files ?? {}).length : this.paths.length;
        const fileLinks = (after.dependencies ?? []).reduce((n, edge) => n + Number(!edge.candidate), 0);
        this.summary = after.graphVersion ? count(n, "mapped file") + " · " + count(fileLinks, "file link") : "";
        for (const file of this.paths) {
            const owner = graph.files[file];
            if (!this.files.has(owner)) this.files.set(owner, []);
            this.files.get(owner)!.push(file);
        }
        for (const [module, paths] of this.files) {
            const node = graph.nodes.get("m:" + module);
            if (node && paths.length > 1) node.target = { module };
            if (node && after.graphVersion && paths.length === 1) node.file = paths[0];
            // Legacy labels can omit src/ or an ancestor. Never trim a guessed prefix.
            const base = module === "(root)" ? "" : module.replace(/^\.\//, "").replace(/\/$/, "");
            this.bases.set(module, base && paths.every(p => p.startsWith(base + "/")) ? base : "");
        }
        this.showRootModules = !!after.graphVersion && graph.names.length > 1
            && (graph.packages.get("")?.length ?? 0) <= 8 && !graph.edges.some(e => e.to === "pkg:");
        this.packages = graph.names.flatMap<SceneNode>(pkg => {
            const members = graph.packages.get(pkg)!;
            if (!pkg && this.showRootModules) return members.map(name => graph.nodes.get("m:" + name)!);
            let status = graph.nodes.get("m:" + members[0])!.status;
            let files = 0;
            const findings: string[] = [];
            for (const member of members) {
                const node = graph.nodes.get("m:" + member)!;
                status = combine(status, node.status);
                files += this.files.get(member)?.length ?? 0;
                for (const warning of node.findings ?? []) findings.push(warning);
            }
            return {
                ...tile("pkg:" + pkg, "package", this.relations.names.get(pkg) ?? (pkg || this.rootName), status), target: { pkg }, findings,
                detail: count(members.length, "module") + " · " + count(files, "file")
            };
        });
        // Only aggregate observed inter-package links. Containment never becomes an edge.
        const links = new Map<string, SceneEdge>();
        const owner = (id: string) => id.startsWith("m:") ? graph.owners.get(id.slice(2)) : undefined;
        for (const edge of graph.edges) {
            const source = owner(edge.from), destination = owner(edge.to);
            if (source === undefined || (edge.to.startsWith("m:") && destination === undefined)) continue;
            const from = this.showRootModules && source === "" ? edge.from : "pkg:" + source;
            const to = destination === undefined || (this.showRootModules && destination === "") ? edge.to : "pkg:" + destination;
            if (from === to) continue;
            const key = JSON.stringify([from, to, edge.style]);
            const previous = links.get(key);
            if (previous) previous.status = combine(previous.status, edge.status);
            else links.set(key, { ...edge, from, to });
        }
        this.links = [...links.values()];
    }

    /** Snapshot-local substring search, bounded even when an extension matches every file. */
    search(query: string, offset = 0, tree = false, limit = 8) {
        const term = query.trim().toLowerCase().replaceAll("\\", "/");
        const files: string[] = [];
        const matchedSymbols: string[] = [];
        const declarations = this.after.symbols;
        let total = 0;
        if (term) for (const path of tree ? this.tree.paths : this.paths) {
            let symbol = "";
            if (!path.toLowerCase().includes(term)) {
                if (!declarations || !Object.hasOwn(declarations, path)) continue;
                symbol = declarations[path].find(s => s.name.toLowerCase().includes(term))?.name ?? "";
                if (!symbol) continue;
            }
            if (total++ >= offset && files.length < limit) {
                files.push(path);
                matchedSymbols.push(symbol);
            }
        }
        return matchedSymbols.some(Boolean) ? { files, total, matchedSymbols } : { files, total };
    }

    filesIn(module: string, dir?: string): readonly string[] {
        const files = this.files.get(module) ?? [];
        return dir ? files.filter(f => f.startsWith(dir + "/")) : files;
    }

    private neighbours?: Map<string, string>;
    /** The cards of a file, also when the snapshot does not contain it:
     * a deleted or new file belongs where its neighbours are. */
    locate(file: string): string[] {
        const ids = this.activity(file), dir = parent(file);
        if (Object.hasOwn(this.graph.files, file) || this.inventory?.has(file)) return ids;
        if (!this.neighbours) {
            this.neighbours = new Map();
            for (const path of this.paths) if (!this.neighbours.has(parent(path))) this.neighbours.set(parent(path), path);
        }
        const near = this.neighbours.get(dir);
        if (near) ids.push(...this.activity(near).filter(id => !/^(file|infra|unit):/.test(id)));
        else {
            let owner: string | undefined;
            for (let path = dir; path; path = parent(path)) {
                ids.push("dir:" + path);
                if (this.graph.packages.has(path)) owner ??= path;
            }
            if (owner) ids.push("pkg:" + owner);
        }
        return ids;
    }

    activity(file: string): string[] {
        const resources = this.infrastructure.activity(file);
        if (!Object.hasOwn(this.graph.files, file) && !this.inventory?.has(file)) return resources;
        const module = this.graph.files[file], pkg = this.graph.owners.get(module);
        const ids = ["file:" + file, ...resources];
        if (module) ids.push("m:" + module, "c:" + module, "r:" + module);
        if (pkg !== undefined) ids.push("pkg:" + pkg);
        const area = this.relations.areas.byFile.get(file);
        if (area) ids.push(area.id);
        if (area?.support) ids.push(area.support.id);
        for (let path = parent(file); path; path = parent(path)) ids.push("dir:" + path);
        return ids;
    }

    /** A component also lists the containers that run it. */
    inspect(node: SceneNode, peer?: SceneNode, offset = 0, filter = "") {
        const resource = node.kind !== "database" && this.infrastructure.inspect(node, peer);
        if (resource) return resource;
        const store = peer && !filter ? this.infrastructure.store(peer.id) : undefined;
        if (store && this.relations.storesOf(node.id).includes(store)) {
            return this.infrastructure.relate(node, peer!, this.relations.inspect(node, { ...peer!, id: "db:" + store, kind: "database" }, offset, filter));
        }
        const data = this.relations.inspect(node, peer, offset, filter);
        if (peer) return this.infrastructure.relate(node, peer, data);
        return !peer && node.kind === "package" && node.target?.pkg !== undefined && !node.root
            ? this.infrastructure.describe(node.target.pkg, data) : data;
    }

    /** A project with a single package is that package. */
    private get rootName() { return this.graph.names.length === 1 ? this.after.root || "Application" : "Root modules"; }

    private fileStatus(file: string): Status {
        if (!this.before) return "same";
        if (!Object.hasOwn(this.after.files ?? {}, file)) return "removed";
        return Object.hasOwn(this.before.files ?? {}, file) ? "same" : "added";
    }

    private children(module: string, dir: string) {
        if (this.folderCache?.module === module && this.folderCache.dir === dir) return this.folderCache.children;
        const folders = new Map<string, { node: SceneNode; count: number }>();
        const files: string[] = [];
        const prefix = dir ? dir + "/" : "";
        for (const file of this.files.get(module) ?? []) {
            if (!file.startsWith(prefix)) continue;
            const slash = file.indexOf("/", prefix.length);
            if (slash < 0) {
                files.push(file);
            } else {
                const path = file.slice(0, slash);
                const status = this.fileStatus(file);
                const folder = folders.get(path);
                if (folder) {
                    folder.count++;
                    folder.node.status = combine(folder.node.status, status);
                } else {
                    const node = tile("dir:" + path, "folder", leaf(path), status);
                    node.target = { module, dir: path };
                    folders.set(path, { node, count: 1 });
                }
            }
        }
        const children = [...folders.values()].map(({ node, count: n }) => ({ ...node, detail: count(n, "file") }));
        const all = [...children, ...files];
        this.folderCache = { module, dir, children: all };
        return all;
    }

    scene(request: Location, size = defaultCanvas, reveal?: string, anchor?: string, filter = "",
        workspace?: import("./map-workspace").WorkspaceOverview, liveImpact = false): Scene {
        if (request.infra && !reveal) {
            const board = this.infrastructure.scene(request.infra, request, size);
            if (board) return board;
        }
        const level = this.level(request, size, reveal, anchor, liveImpact);
        const navAt = level.navigation?.at;
        // All responsibilities fit in a bounded overview. Its evidence is
        // independent of viewport size, unlike a page of files.
        const key = level.navigation?.areas && !navAt?.area && JSON.stringify([navAt?.pkg, !!navAt?.support, filter]);
        let scene: Scene;
        if (key && key === this.lastOverview?.key) {
            const previous = this.lastOverview.scene;
            scene = { ...previous, navigation: { ...previous.navigation!, ...level.navigation! } };
        } else {
            scene = this.relations.annotate(level, filter);
            if (key) this.lastOverview = { key, scene };
        }
        if (!reveal && !request.focus && workspace && (!filter || filter === "http" || filter === "candidate"))
            scene = workspace.project(scene, this, size);
        const chosen = request.focus && scene.nodes.find(node => node.id === request.focus);
        if (!chosen || reveal || !scene.navigation) {
            return !reveal && !request.focus && scene.navigation?.trail.length === 1 && !navAt?.support
                && !this.infrastructure.empty ? stack(scene, size, this.infrastructure, this.relations, filter) : arrangeComponents(scene, size);
        }
        const nav = scene.navigation;
        const { peers, count } = this.relations.neighbors(chosen.id, filter, Math.max(1, gridSize(size).capacity - 1));
        const items = [chosen], edges: SceneEdge[] = [];
        for (const { file, incoming, status } of peers.values()) {
            const id = "file:" + file;
            if (!items.some(n => n.id === id)) {
                items.push({ ...tile(id, "file", leaf(file), this.fileStatus(file)), file, detail: parent(file) });
            }
            edges.push({ from: incoming ? id : chosen.id, to: incoming ? chosen.id : id, style: "dep", status });
        }
        return grid(items, edges, size, { at: { ...nav.at, focus: chosen.id },
            trail: [...nav.trail, { label: "Focus · " + chosen.label, at: nav.at }],
            pages: 1, total: items.length, links: count });
    }

    private level(request: Location, size: CanvasSize, reveal?: string, anchor?: string, liveImpact = false): Scene {
        const { names, packages, edges, modules, nodes, owners } = this.graph;
        let { capacity } = gridSize(size);
        const trail: Navigation["trail"] = [{ label: this.after.root || "Project", at: {} }];
        // Keep dependency layers when the diagram fits. Switch to packages
        // and bounded grids when fitting the entire diagram would shrink text.
        const small = modules.length <= Math.min(12, capacity) && names.length <= 3
            ? placeModules(this.graph, size.width) : undefined;
        const fits = small && small.width <= size.width * 1.12 && small.height <= (size.height - 52) * 1.12;
        const overview = names.length > 1 && (!fits || !!this.after.responsibilities) || Object.keys(this.after.components ?? {}).length > 0
            || names.length === 1 && !!this.after.graphVersion && this.infrastructure.composed;
        const file = reveal && Object.hasOwn(this.graph.files, reveal) ? reveal : undefined;
        const module = file ? this.graph.files[file] : request.module;
        const pkg = module !== undefined ? owners.get(module) : request.pkg ?? (!overview && names.length === 1 ? names[0] : undefined);
        let at: Location = {};
        let page = Number.isSafeInteger(request.page) ? Math.max(0, request.page!) : 0;
        const paged = (total: number, links: SceneEdge[], nodeAt: (i: number) => SceneNode, position = -1) => {
            // Group long architectural lists into visible, named ranges. These
            // are navigation aids, and never participate in the graph.
            if (this.after.graphVersion && at.module === undefined && total > capacity && capacity > 1) {
                const span = Math.max(capacity, Math.ceil(total / capacity));
                const start = request.cluster ?? -1;
                if (start < 0 || start >= total || start % span !== 0) {
                    const ranges: SceneNode[] = [];
                    for (let i = 0; i < total; i += span) {
                        const end = Math.min(i + span, total);
                        const label = nodeAt(i).label + " – " + nodeAt(end - 1).label;
                        ranges.push({ ...tile("range:" + i, "folder", label, "same"), target: { ...at, cluster: i },
                            contains: Array.from({ length: end - i }, (_, n) => nodeAt(i + n).id),
                            detail: count(end - i, at.pkg === undefined && overview ? "package" : "module") });
                    }
                    return grid(ranges, [], size, { at, trail, pages: 1, total, links: edges.length });
                }
                at = { ...at, cluster: start };
                const end = Math.min(start + span, total);
                trail.push({ label: nodeAt(start).label + " – " + nodeAt(end - 1).label, at });
                const original = nodeAt;
                nodeAt = i => original(start + i);
                total = end - start;
                position -= start;
            }
            const pages = Math.max(1, Math.ceil(total / capacity));
            if (position >= 0) page = Math.floor(position / capacity);
            page = Math.min(page, pages - 1);
            const start = page * capacity;
            const items = Array.from({ length: Math.min(capacity, total - start) }, (_, i) => nodeAt(start + i));
            return grid(items, links, size, {
                at: { ...at, page }, trail, pages, total, reveal: file ? "file:" + file : undefined,
                links: at.module === undefined ? edges.length : undefined
            });
        };
        let members = modules;
        if (overview && !(this.showRootModules && pkg === "" && module !== undefined && !file)) {
            // Opening a preview halves the canvas. Keep a bounded package
            // overview intact while following work, even in a narrow split.
            if (liveImpact && this.packages.length <= maxGridCapacity)
                capacity = Math.max(capacity, this.packages.length);
            if (pkg === undefined || !packages.has(pkg)) {
                return paged(this.packages.length, this.links, i => this.packages[i],
                    anchor ? this.packages.findIndex(n => n.id === anchor) : -1);
            }
            trail[0].at.page = Math.max(0, Math.floor(this.packages.findIndex(n => n.id === "pkg:" + pkg) / capacity));
            at = { pkg };
            trail.push({ label: this.relations.names.get(pkg) ?? (pkg || this.rootName), at });
            members = packages.get(pkg)!;
        }
        if (pkg !== undefined && (file || module === undefined)) {
            const areas = this.relations.areas.scene(pkg, request, trail, size, file, anchor);
            if (areas) return areas;
        }
        const moduleLabel = (name: string) => {
            if (!overview || !pkg) return name;
            if (name === pkg) return "Package files";
            return name.startsWith(pkg + "/") ? name.slice(pkg.length + 1) : name;
        };
        if (module !== undefined && owners.has(module) && this.files.has(module)) {
            trail.at(-1)!.at.page = Math.floor(members.indexOf(module) / capacity);
            const base = this.bases.get(module)!;
            let dir = file ? parent(file) : request.dir || base;
            if (base && dir !== base && !dir.startsWith(base + "/")) dir = base;
            // A live update can remove the directory being viewed.
            let children = this.children(module, dir);
            if (!children.length && dir !== base) {
                dir = base;
                children = this.children(module, base);
                page = 0;
            }
            at = { module };
            trail.push({ label: moduleLabel(module), at });
            if (dir !== base) {
                let path = base;
                for (const segment of dir.slice(base ? base.length + 1 : 0).split("/")) {
                    path = path ? path + "/" + segment : segment;
                    at = { module, dir: path };
                    trail.push({ label: segment, at });
                }
            }
            const pin = file ? "file:" + file : anchor;
            const pinnedPath = pin?.startsWith("file:") ? pin.slice(5) : undefined;
            const position = pin ? children.findIndex(child =>
                typeof child === "string" ? child === pinnedPath : child.id === pin) : -1;
            return paged(children.length, [], i => {
                const child = children[i];
                if (this.after.graphVersion && typeof child !== "string" && child.target?.dir) {
                    let folder = child;
                    const paths = this.files.get(module)!;
                    const prefix = child.target.dir + "/";
                    // Collapse a chain only if every descendant shares it.
                    const first = lowerBound(paths, prefix);
                    const last = lowerBound(paths, child.target.dir + "0") - 1;
                    let common = parent(paths[first]);
                    while (common.length > child.target.dir.length && !paths[last].startsWith(common + "/")) common = parent(common);
                    if (common !== child.target.dir) folder = { ...child, id: "dir:" + common,
                        target: { module, dir: common }, label: common.slice(dir ? dir.length + 1 : 0) };
                    return folder;
                }
                return typeof child === "string"
                    ? { ...tile("file:" + child, "file", leaf(child), this.fileStatus(child)), file: child } : child;
            }, position);
        }
        if (small && fits && !overview) {
            return { ...small, navigation: { at, trail, pages: 1, total: members.length } };
        }
        return paged(members.length, edges, i => {
            const name = members[i];
            return { ...nodes.get("m:" + name)!, label: moduleLabel(name) };
        }, anchor?.startsWith("m:") ? members.indexOf(anchor.slice(2)) : -1);
    }
}

function lowerBound(sorted: string[], prefix: string) {
    let low = 0, high = sorted.length;
    while (low < high) {
        const mid = (low + high) >>> 1;
        if (sorted[mid] < prefix) low = mid + 1;
        else high = mid;
    }
    return low;
}
