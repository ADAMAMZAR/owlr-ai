import type { Location, MapModel, Navigation, Scene, SceneNode, Status } from "./map-layout";
import { CanvasSize, combine, count, defaultCanvas, grid, gridSize, tile } from "./map-grid";

function inventory(model: MapModel) {
    const files = new Set(Object.keys(model.files ?? {}));
    for (const path of model.structureFiles ?? []) files.add(path);
    for (const paths of Object.values(model.support ?? {})) for (const path of paths) files.add(path);
    return files;
}

const parent = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));

/** Browse only the captured inventory, including files outside the dependency graph.
 * No filesystem reads, even for historical comparisons. */
export class StructureTree {
    private readonly now: Set<string>;
    private readonly then?: Set<string>;
    readonly paths: string[];
    private cache?: { dir: string; children: (SceneNode | string)[] };

    constructor(private after: MapModel, before?: MapModel) {
        this.now = inventory(after);
        this.then = before && inventory(before);
        this.paths = this.then ? [...new Set([...this.now, ...this.then])].sort() : [...this.now].sort();
    }

    has(path: string) { return this.now.has(path) || !!this.then?.has(path); }

    private status(path: string): Status {
        if (!this.then) return "same";
        return !this.now.has(path) ? "removed" : this.then.has(path) ? "same" : "added";
    }

    private children(dir: string) {
        if (this.cache?.dir === dir) return this.cache.children;
        const prefix = dir ? dir + "/" : "";
        const folders = new Map<string, { node: SceneNode; n: number }>();
        const files: string[] = [];
        for (const path of this.paths) {
            if (path < prefix) continue;
            if (!path.startsWith(prefix)) break;
            const slash = path.indexOf("/", prefix.length);
            if (slash < 0) { files.push(path); continue; }
            const key = path.slice(0, slash);
            const status = this.status(path);
            const folder = folders.get(key);
            if (folder) {
                folder.node.status = combine(folder.node.status, status);
                folder.n++;
            } else {
                const node = tile("dir:" + key, "folder", key.slice(prefix.length), status);
                node.target = { tree: key };
                folders.set(key, { node, n: 1 });
            }
        }
        const children = [...folders.values()].map(({ node, n }) => ({ ...node, detail: count(n, "file") }));
        this.cache = { dir, children: [...children, ...files] };
        return this.cache.children;
    }

    scene(request: Location, size: CanvasSize = defaultCanvas, reveal?: string, anchor?: string): Scene {
        const file = reveal && this.has(reveal) ? reveal : undefined;
        let dir = file ? parent(file) : request.tree ?? "";
        let items = this.children(dir);
        if (!items.length && dir) {
            dir = "";
            items = this.children(dir);
        }
        const trail: Navigation["trail"] = [{ label: this.after.root || "Project", at: { tree: "" } }];
        let path = "";
        if (dir) for (const segment of dir.split("/")) {
            path = path ? path + "/" + segment : segment;
            trail.push({ label: segment, at: { tree: path } });
        }
        const { capacity } = gridSize(size);
        const pin = file ? "file:" + file : anchor;
        const position = pin ? items.findIndex(n => (typeof n === "string" ? "file:" + n : n.id) === pin) : -1;
        const pages = Math.max(1, Math.ceil(items.length / capacity));
        const page = position >= 0 ? Math.floor(position / capacity) : Math.min(pages - 1, Math.max(0, request.page ?? 0));
        const nodes = items.slice(page * capacity, (page + 1) * capacity).map(n => typeof n === "string"
            ? { ...tile("file:" + n, "file", n.slice(n.lastIndexOf("/") + 1), this.status(n)), file: n }
            : n);
        const scene = grid(nodes, [], size, { at: { tree: dir, page }, trail, pages, total: items.length,
            reveal: file ? pin : undefined });
        if (!nodes.length) scene.empty = "No file inventory in this snapshot.";
        return scene;
    }
}
