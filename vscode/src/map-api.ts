import type { Location, Scene, SceneNode } from "./map-layout";
import type { MapExplorer } from "./map-explorer";
import { catalog, Entry } from "./map-catalog";
import { CanvasSize, combine } from "./map-grid";
import { evidence, Evidence, focusScene, signature } from "./map-api-evidence";
import { badge, protocolLabel, protocolOf } from "./map-api-protocol";
import type { Lines } from "./patch";
import { arrangeAreas, Area, cardHeight, cardWidth } from "./map-api-areas";

export type Endpoint = Entry & { route: NonNullable<Entry["route"]> };
export type ApiRow = {
    id: string; method: string; path: string; handler: string; line?: number;
    target: Location; status: Entry["status"]; detail: string;
};
export type Card = {
    total: number; methods: [string, number][]; part?: string; rows?: ApiRow[]; area?: number; protocolLabel?: string;
};
export type Overview = Evidence & {
    total: number; blocks: number; services: number; methods: [string, number][]; areas?: Area[];
    protocols: { id: string; label: string; total: number }[]; protocol?: string;
};
export type Block = { id: string; pkg: string; prefix: string; protocol: string; routes: Endpoint[]; part?: string };
const cache = new WeakMap<MapExplorer, ApiMap>();
const blockSize = 9;
const collator = new Intl.Collator("en", { numeric: true });
const compare = (a: string, b: string) => collator.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0);

export function apiMap(explorer: MapExplorer) {
    let board = cache.get(explorer);
    if (!board) cache.set(explorer, board = new ApiMap(explorer));
    return board;
}

function prefixOf(path: string) {
    if (!path.startsWith("/")) return path.split("/")[0];
    const parts = path.split("/").filter(Boolean);
    let at = 0;
    while (at < parts.length - 1 && /^(?:api|v\d+(?:\.\d+)*)$/i.test(parts[at])) at++;
    if (parts[at] && !/^[:{[*]/.test(parts[at])) at++;
    return "/" + parts.slice(0, at).join("/");
}

const verbs = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS", "TRACE", "CONNECT"];
const order = (v: string) => verbs.includes(v) ? verbs.indexOf(v) : verbs.length;
const byMethod = (a: string, b: string) => order(a) - order(b) || compare(a, b);
function methods(entries: Endpoint[]) {
    const counts = new Map<string, number>();
    for (const { route } of entries) {
        const key = badge(route);
        counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return [...counts].sort(([a], [b]) => byMethod(a, b));
}

function target(e: Endpoint, protocol?: string): Location {
    return { catalog: "api", pkg: e.pkg, section: e.section, item: e.id, ...(protocol && { protocol }) };
}

function row(e: Endpoint, explorer: MapExplorer, protocol?: string): ApiRow {
    const { path, line } = e.route;
    const h = signature(e.status === "removed" ? explorer.before! : explorer.after, e);
    const params = path.split("/").filter(p => /^[:{[*]/.test(p));
    const guard = h?.security?.length || e.route.access?.declared?.length ? "Guard" : e.route.access?.hints?.length ? "Guard hint" : "";
    const detail = [guard, h?.parameters?.join(", ") || params.join(", "),
        h?.response && "→ " + h.response, line && "L" + line].filter(Boolean).join(" · ");
    return { id: "route:" + e.id, method: badge(e.route), path, handler: e.detail, line, status: e.status,
        target: target(e, protocol), detail };
}

/** One rectangle per short run of routes. The host keeps off-screen row data. */
class ApiMap {
    private readonly services = new Map<string, Block[]>();
    private readonly blocks = new Map<string, Block>();
    private readonly endpoints = new Map<string, Endpoint>();

    constructor(private explorer: MapExplorer) {
        const groups = new Map<string, Endpoint[]>();
        for (const entry of catalog(explorer, "api").entries) {
            if (!entry.route) continue;
            const parts = [entry.pkg, entry.file, prefixOf(entry.route.path), entry.role];
            const protocol = protocolOf(entry.route);
            if (protocol !== "http") parts.push(protocol);
            const key = JSON.stringify(parts);
            if (!groups.has(key)) groups.set(key, []);
            groups.get(key)!.push(entry as Endpoint);
            this.endpoints.set(entry.id, entry as Endpoint);
        }
        for (const [key, entries] of [...groups].sort(([a], [b]) => compare(a, b))) {
            const { pkg, route } = entries[0];
            const prefix = prefixOf(route.path);
            entries.sort((a, b) => byMethod(a.route.method, b.route.method) || compare(a.route.path, b.route.path));
            if (!this.services.has(pkg)) this.services.set(pkg, []);
            for (let i = 0; i < entries.length; i += blockSize) {
                const id = "api:" + key + "/" + i;
                const part = entries.length > blockSize ? (i + 1) + "–" + Math.min(i + blockSize, entries.length) + " / " + entries.length : undefined;
                const block = { id, pkg, prefix, protocol: protocolOf(route), routes: entries.slice(i, i + blockSize), part };
                this.services.get(pkg)!.push(block);
                this.blocks.set(id, block);
            }
        }
    }

    rows(id: string, protocol?: string) {
        return this.blocks.get(id)?.routes.map(e => row(e, this.explorer, protocol)) ?? [];
    }

    /** File activity lights a block. Only intersecting source spans light its rows. */
    impact(scene: Scene, events: Map<string, { op: string; ranges?: Lines[] }>, changed?: Set<string>) {
        const marks = new Map<string, string>();
        const matches = new Map<string, { label: string; at: Location }[]>();
        const selected = scene.navigation?.at.item;
        const precise = new Set<string>();
        const fallback = new Map<string, string>();
        let potential = 0;
        for (const node of scene.nodes) {
            const block = this.blocks.get(node.id);
            const single = selected && this.endpoints.get(selected);
            const routes = block?.routes ?? (single && node.id === "route:" + selected ? [single] : []);
            if (!routes.length) {
                const op = node.file && events.get(node.file)?.op;
                if (op) marks.set(node.id, op);
                continue;
            }
            const file = routes[0].file;
            const event = events.get(file);
            if (block && event) fallback.set(node.id, file);
            if (!event?.ranges?.length && !changed?.size) continue;
            for (const e of routes) {
                if (e.status === "removed") continue;
                const h = signature(this.explorer.after, e);
                const line = e.line;
                // A registration can be separate from the function it binds.
                if (line && event?.ranges?.some(([start, end]) =>
                    (start < line && end + 1 >= line) ||
                    (h && start < h.end && end + 1 >= Math.min(h.definition ?? line, line)))) {
                    if (!matches.has(file)) matches.set(file, []);
                    matches.get(file)!.push({ label: e.label, at: target(e, scene.api?.protocol) });
                    marks.set("route:" + e.id, event.op);
                    marks.set(node.id, event.op);
                    precise.add(file);
                } else if (changed?.size && h?.references?.some(r => changed.has(r.file))) {
                    marks.set("route:" + e.id, "potential");
                    if (!marks.has(node.id)) marks.set(node.id, "potential");
                    potential++;
                }
            }
        }
        for (const [id, file] of fallback) if (!precise.has(file)) marks.set(id, events.get(file)!.op);
        return { marks, matches, potential };
    }

    scene(request: Location, size: CanvasSize): Scene {
        const pkg = request.pkg !== undefined && this.services.has(request.pkg) ? request.pkg : undefined;
        const service = (key: string) => this.explorer.relations.names.get(key) ?? (key || "Root modules");
        const selected = this.endpoints.get(request.item ?? "");
        const available = pkg === undefined ? [...this.services] : [[pkg, this.services.get(pkg)!] as const];
        const counts = new Map<string, number>();
        for (const [, list] of available) for (const b of list) {
            counts.set(b.protocol, (counts.get(b.protocol) ?? 0) + b.routes.length);
        }
        const rank = (id: string) => id === "http" ? 0 : id === "ws" ? 1 : 2;
        const protocols = [...counts].sort(([a], [b]) => rank(a) - rank(b) || compare(a, b))
            .map(([id, total]) => ({ id, label: protocolLabel(id), total }));
        const protocol = request.protocol && counts.has(request.protocol) ? request.protocol : undefined;
        const groups = protocol ? available.map(([key, list]) =>
            [key, list.filter(b => b.protocol === protocol)] as const).filter(([, list]) => list.length) : available;
        const blocks = groups.flatMap(([, list]) => list);
        const routes = blocks.flatMap(b => b.routes);
        const http = routes.filter(e => protocolOf(e.route) === "http");
        const httpPackages = new Set(http.map(e => e.pkg));
        // Repository-wide proxy declarations can live outside any service.
        const includeSettings = (key: string) => http.length > 0 &&
            (!key || httpPackages.has(key) || (pkg === undefined && !this.services.has(key)));
        const api: Overview = { total: routes.length, methods: methods(http), blocks: blocks.length, services: groups.length,
            protocols, protocol, ...evidence(this.explorer, routes, includeSettings) };
        const root: Location = { catalog: "api", ...(protocol && { protocol }) };
        const at: Location = { ...root, pkg };
        const trail: { label: string; at: Location }[] = [{ label: "API", at: root }];
        if (pkg !== undefined) trail.push({ label: service(pkg), at });
        if (selected && selected.pkg === pkg && (!protocol || protocolOf(selected.route) === protocol)) {
            const location = target(selected, protocol);
            return focusScene(this.explorer, selected, api, location, [...trail, { label: selected.label, at: location }]);
        }
        const nodes: SceneNode[] = [], bands: NonNullable<Scene["bands"]> = [];
        const width = cardWidth, gap = 26, margin = 30;
        const aspect = Math.max(.65, Math.min(2.6, size.width / Math.max(1, size.height)));
        const areaLayout = arrangeAreas(this.explorer, groups, aspect, service, methods);
        const place = (block: Block, x: number, y: number, area?: number) => {
            const { id, routes } = block;
            const first = routes[0];
            nodes.push({ id, kind: "routes", label: block.prefix, file: first.file, detail: first.section, role: first.role,
                status: routes.map(e => e.status).reduce(combine), x, y, w: width, h: cardHeight(block),
                api: { total: routes.length, methods: methods(routes), part: block.part, area,
                    protocolLabel: !protocol && protocols.length > 1 ? protocolLabel(block.protocol) : undefined,
                    rows: api.total <= 80 ? this.rows(id, protocol) : undefined } });
        };
        const navigation = { at, trail, pages: 1, total: routes.length };
        if (areaLayout) {
            api.areas = areaLayout.areas;
            for (const block of blocks) {
                const { x, y, area } = areaLayout.positions.get(block.id)!;
                place(block, x, y, area);
            }
            return { api, nodes, bands, edges: [], groups: [], width: areaLayout.width, height: areaLayout.height, navigation };
        }
        const avg = 110 + (44 * api.total + 47 * groups.length) / Math.max(1, blocks.length);
        const columns = Math.max(1, Math.round(Math.sqrt(blocks.length * aspect * avg / width)));
        const bottom = Array<number>(columns).fill(margin);
        let right = 0;
        for (const [key, list] of groups) {
            // A small service can share a row with its neighbors. Reserve a
            // contiguous span so that headings cannot split another service.
            const span = Math.min(columns, list.length);
            let start = 0, y = Infinity;
            for (let i = 0; i <= columns - span; i++) {
                const top = Math.max(...bottom.slice(i, i + span));
                if (top < y) { start = i; y = top; }
            }
            const n = list.reduce((sum, b) => sum + b.routes.length, 0);
            const left = margin + start * (width + gap);
            bands.push({ x: left, y: y + 11, label: service(key) + "  ·  " + n + (n === 1 ? " endpoint" : " endpoints") });
            const heights = Array<number>(span).fill(y + 37);
            for (const block of list) {
                const top = Math.min(...heights), col = heights.indexOf(top);
                const x = left + col * (width + gap);
                place(block, x, top);
                right = Math.max(right, x + width);
                heights[col] += cardHeight(block) + gap;
            }
            bottom.fill(Math.max(...heights) + 10, start, start + span);
        }
        return { api, nodes, bands, edges: [], groups: [], width: right + margin, height: Math.max(...bottom), navigation };
    }
}
