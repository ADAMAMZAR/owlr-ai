import { execFile } from "node:child_process";
import { CanvasSize, finish, grid, gridSize } from "./map-grid";
import type { MapExplorer } from "./map-explorer";
import { MapModel, Scene, SceneEdge, SceneNode } from "./map-layout";
import { details, language } from "./map-relations";
import { primaryTechnology } from "./map-topology";
import { httpTarget } from "./map-api-protocol";
import { identityLayers, projectDescription } from "./map-profiles";
import { Hit, windowOf } from "./map-search";

export const workspaceId = "owlr:workspace";
export interface Root { id: string; name: string }
export interface CrossLink {
    from: number; to: number; caller: string; handler: string; request: string;
    purpose?: MapModel["workspaceRole"]; callerLine?: number; handlerLine?: number; basis?: string;
}

function purpose(links: CrossLink[]) {
    const kinds = new Set(links.map(l => l.purpose));
    return [!!(kinds.has("authentication") || kinds.has("mixed")) && "Authentication",
        !!(kinds.has("authorization") || kinds.has("mixed")) && "Authorization"].filter(Boolean).join(" · ");
}

/** Only endpoint projections enter the CLI. Never send source files or absolute root paths. */
export async function matchWorkspace(exe: string, models: (MapModel | undefined)[]): Promise<CrossLink[]> {
    if (!models.some(m => m?.clientCalls?.length || m?.possibleCalls?.length || m?.contracts?.some(c => !c.inbound)) ||
        !models.some(m => m?.routes?.length || m?.contracts?.some(c => c.inbound))) return [];
    const endpoint = ({ file, method, path }: { file: string; method: string; path: string }) => ({ file, method, path });
    const text = JSON.stringify(models.map(m => ({
        contracts: m?.contracts, workspaceRole: m?.workspaceRole,
        routes: (m?.routes ?? []).filter(httpTarget).map(endpoint),
        calls: [...(m?.clientCalls ?? []), ...(m?.possibleCalls ?? [])].filter(c => !c.route).map(endpoint)
    })));
    if (Buffer.byteLength(text) > 16 << 20) throw Error("Workspace endpoint projection exceeds 16 MiB");
    return new Promise((resolve, reject) => {
        const child = execFile(exe, ["map", "--workspace-links"], { windowsHide: true, timeout: 10000, maxBuffer: 16 << 20 },
            (error, stdout) => {
                if (error) return reject(error);
                try {
                    const value = JSON.parse(stdout);
                    if (!Array.isArray(value)) throw Error("Unexpected workspace result");
                    resolve(value.filter(e => Number.isInteger(e?.from) && Number.isInteger(e?.to) && e.from !== e.to
                        && Object.hasOwn(models[e.from]?.files ?? {}, e.caller)
                        && Object.hasOwn(models[e.to]?.files ?? {}, e.handler) && typeof e.request === "string"));
                } catch (e) { reject(e); }
            });
        child.stdin?.on("error", reject);
        child.stdin?.end(text);
    });
}

export class WorkspaceOverview {
    private nodes: SceneNode[];
    private edges: SceneEdge[];
    private paths: string[][] = [];
    get fileCount() { return this.paths.reduce((count, paths) => count + paths.length, 0); }
    constructor(readonly roots: Root[], readonly models: (MapModel | undefined)[], readonly links: CrossLink[], readonly warning = "",
        readonly pending: string[] = []) {
        this.nodes = roots.map(({ id, name }, index) => {
            const model = models[index];
            const files = Object.keys(model?.files ?? {});
            this.paths.push(files);
            const languages = new Map<string, number>();
            for (const file of files) {
                const lang = language(file);
                languages.set(lang, (languages.get(lang) ?? 0) + 1);
            }
            const primary = [...languages].sort((a, b) => b[1] - a[1])[0];
            const technology = model && primaryTechnology(model, "");
            return {
                id: "root:" + index, kind: "package", label: name, root: id,
                detail: model ? Object.keys(model.modules).length + " modules · " + files.length + " files"
                    : pending.includes(id) ? "AI-Assisted Scan required" : "No snapshot",
                technology: technology && !["Kubernetes", "Docker"].includes(technology) ? technology : primary?.[0] ?? technology,
                role: purpose(links.filter(l => l.to === index)) || model && projectDescription(model) || primary?.[0],
                x: 0, y: 0, w: 0, h: 0, status: "same"
            };
        });
        const edges = new Map<string, SceneEdge>();
        for (const { from, to } of links) {
            const k = from + "/" + to;
            const prev = edges.get(k);
            if (prev) prev.count = (prev.count ?? 1) + 1;
            else edges.set(k, { from: "root:" + from, to: "root:" + to, style: "candidate", status: "same" });
        }
        this.edges = [...edges.values()];
    }

    /** Repositories, then their files, as sections of the search list. */
    find(query: string, offset = 0, limit = 30) {
        const term = query.trim().replaceAll("\\", "/").toLowerCase();
        const repositories: Hit[] = term ? this.roots.flatMap((root, index) => root.name.toLowerCase().includes(term) ? [{
            kind: "repository" as const, label: root.name, root: root.id,
            detail: (this.paths[index]?.length ?? 0).toLocaleString("en-US") + " mapped files" }] : []) : [];
        const files: Hit[] = [];
        // "web/src" names a folder of one repository. A repository name alone does not list all of its files.
        const prefixed = term.includes("/");
        if (term) for (const [index, paths] of this.paths.entries()) {
            const root = this.roots[index];
            for (const file of paths) {
                if (!(prefixed ? root.name + "/" + file : file).toLowerCase().includes(term)) continue;
                const slash = file.lastIndexOf("/");
                files.push({ kind: "file", label: file.slice(slash + 1), file, root: root.id,
                    detail: root.name + (slash > 0 ? " / " + file.slice(0, slash) : "") });
            }
        }
        return windowOf([{ kind: "repository", label: "Repositories", items: repositories }, { kind: "file", label: "Files", items: files }], offset, limit);
    }

    search(query: string, offset = 0, limit = 8) {
        const term = query.trim().replaceAll("\\", "/").toLowerCase();
        const files: string[] = [], fileRoots: string[] = [];
        let total = 0;
        if (term) for (const [index, paths] of this.paths.entries()) {
            const root = this.roots[index];
            for (const file of paths) {
                if (!(root.name + "/" + file).toLowerCase().includes(term)) continue;
                if (total++ < offset || files.length >= limit) continue;
                files.push(file);
                fileRoots.push(root.id);
            }
        }
        return { files, fileRoots, total };
    }

    scene(size: CanvasSize, requested = 0) {
        const { capacity } = gridSize(size);
        const pages = Math.max(1, Math.ceil(this.nodes.length / capacity));
        const page = Math.min(requested, pages - 1);
        return grid(this.nodes.slice(page * capacity, (page + 1) * capacity), this.edges, size, {
            at: { page }, total: this.nodes.length, pages, trail: [{ label: "Workspace", at: {} }]
        });
    }

    /** Project only onto visible owners. A file can belong to a component, an area or a plain module. */
    project(scene: Scene, explorer: MapExplorer, size: CanvasSize): Scene {
        const index = this.models.indexOf(explorer.after), nav = scene.navigation;
        if (index < 0 || !nav || nav.at.area || nav.at.module || nav.at.support || explorer.before) return scene;
        const visible = new Map(scene.nodes.map(n => [n.id, n.id]));
        for (const n of scene.nodes) for (const id of n.contains ?? []) visible.set(id, n.id);
        const peers = new Map<number, { node: SceneNode; outgoing: CrossLink[]; count: number }>();
        const edges = new Map<string, SceneEdge>();
        for (const link of this.links) {
            const outbound = link.from === index;
            if (!outbound && link.to !== index) continue;
            const local = explorer.activity(outbound ? link.caller : link.handler).map(id => visible.get(id)).find(Boolean);
            if (!local) continue;
            const other = outbound ? link.to : link.from;
            const remote = this.nodes[other];
            let peer = peers.get(other);
            if (!peer) {
                peer = { node: { ...remote }, outgoing: [], count: 0 };
                peers.set(other, peer);
            }
            peer.count++;
            if (outbound) peer.outgoing.push(link);
            const [from, to] = outbound ? [local, remote.id] : [remote.id, local];
            const key = JSON.stringify([from, to]);
            const edge = edges.get(key);
            if (edge) edge.count = (edge.count ?? 1) + 1;
            else edges.set(key, { from, to, style: "candidate", status: "same" });
        }
        const items = [...peers.values()].map(({ node, outgoing, count }) => {
            node.area = outgoing.length ? "downstream" : "upstream";
            node.role = outgoing.length ? purpose(outgoing) || "Service" : "Caller";
            node.detail = "Workspace · " + count + (count === 1 ? " HTTP match" : " HTTP matches");
            return node;
        });
        if (!items.length) return scene;
        const cols = Math.max(1, Math.min(items.length, gridSize(size).cols));
        for (const [i, item] of items.entries()) {
            Object.assign(item, { w: 240, h: 66, x: 20 + i % cols * 264, y: scene.height + 16 + Math.floor(i / cols) * 90 });
        }
        return { ...scene, ...finish(scene.nodes.concat(items), scene.edges.concat([...edges.values()]), scene.groups, ""),
            navigation: { ...nav, total: nav.total + items.length } };
    }

    inspectLocal(explorer: MapExplorer, node: SceneNode, peer?: SceneNode, offset = 0, scene?: Scene) {
        if (explorer.before || (!node.root && !peer?.root)) return;
        const index = this.models.indexOf(explorer.after);
        const remote = node.root ? node : peer!;
        const local = node.root ? peer : node;
        const other = this.nodes.findIndex(n => n.id === remote.id);
        const visible = !local && scene ? new Set(scene.nodes.map(n => n.id)) : undefined;
        return this.inspect(remote, undefined, offset, this.links.filter(link => {
            const fromLocal = link.from === index && link.to === other;
            const toLocal = link.from === other && link.to === index;
            if (!fromLocal && !toLocal) return false;
            const owners = explorer.activity(fromLocal ? link.caller : link.handler);
            if (!local) return !visible || owners.some(id => visible.has(id));
            return (node.root ? toLocal : fromLocal) && owners.includes(local.id);
        }));
    }

    inspect(node: SceneNode, peer?: SceneNode, offset = 0, links = this.links) {
        const i = this.nodes.findIndex(n => n.id === node.id);
        const result = details(node.label, node.detail);
        const model = this.models[i];
        if (this.warning) result.notes.push(this.warning);
        const role = purpose(links.filter(l => peer ? l.from === i && this.nodes[l.to]?.id === peer.id : l.to === i));
        if (role) result.notes.push("Possible role for callers · " + role);
        if (model) {
            const local = identityLayers(model);
            result.notes.push(...[projectDescription(model), local && "Local code · " + local].filter(Boolean));
        }
        result.notes.push("Dashed links are possible HTTP matches. A path alone does not establish a deployed connection.");
        for (const c of Object.values(model?.components ?? {}).slice(0, 12)) result.notes.push(c.name + " · " + c.kind);
        for (const link of links) {
            if (peer ? link.from !== i || this.nodes[link.to]?.id !== peer.id : link.from !== i && link.to !== i) continue;
            result.candidates++;
            if (result.total++ < offset || result.references.length >= 10) continue;
            result.references.push({
                direction: link.from === i ? "out" : "in", from: link.caller, to: link.handler,
                fromRoot: this.roots[link.from].id, toRoot: this.roots[link.to].id, status: "same",
                kind: "http", line: link.callerLine, sources: [link.request, purpose([link]), link.basis ?? "",
                    link.handlerLine ? "handler L" + link.handlerLine : ""].filter(Boolean), candidate: true
            });
        }
        result.offset = offset;
        return result;
    }
}
