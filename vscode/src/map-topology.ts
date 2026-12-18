import { finish, MapModel, Scene, SceneNode } from "./map-layout";
import type { CanvasSize } from "./map-explorer";

// Frameworks before their runtime. src/map/catalog.rs checks this list.
const priority = ["Flutter", "Next.js", "React", "Tauri", "NestJS", "Express", "Fastify", "Koa", "Hono", "FastAPI", "Django",
    "Flask", "Spring Boot", "Gin", "Echo", "Chi", "Axum", "Actix Web", "Node.js", "Go", "Kubernetes", "Docker"];

export function primaryTechnology(model: MapModel, path: string) {
    const tech = Object.hasOwn(model.technologies ?? {}, path) ? model.technologies![path] : [];
    return priority.find(t => tech.includes(t)) ?? tech[0];
}

/** Qualify only collisions. Prefer the shortest unique path, also when the stacks are identical. */
export function componentNames(model: MapModel) {
    const names = new Map<string, string>();
    const groups = new Map<string, string[]>();
    for (const [path, { name }] of Object.entries(model.components ?? {})) {
        const key = name.toLowerCase();
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key)!.push(path);
        names.set(path, name);
    }
    for (const group of groups.values()) {
        if (group.length < 2) continue;
        const paths = group.map(path => path.split("/"));
        const pending = new Set(group.keys());
        for (let depth = 1; pending.size; depth++) {
            const counts = new Map<string, number>();
            const tails = paths.map(parts => parts.slice(-depth).join("/"));
            for (const tail of tails) counts.set(tail, (counts.get(tail) ?? 0) + 1);
            for (const i of pending) {
                if (counts.get(tails[i]) !== 1 && depth < paths[i].length) continue;
                const name = names.get(group[i])!;
                const prefix = paths[i].at(-1)?.toLowerCase() === name.toLowerCase()
                    ? paths[i].slice(-depth, -1).join("/") : tails[i];
                names.set(group[i], prefix ? prefix + " / " + name : name);
                pending.delete(i);
            }
        }
    }
    return names;
}

export function layer(node: SceneNode): number {
    if (node.root) return node.area === "upstream" ? 0 : 2;
    if (node.kind === "database" || node.role === "database") return 2;
    if (node.role === "frontend" || node.role === "application") return 0;
    if (node.role === "backend" || node.role === "service") return 1;
    if (node.role === "infrastructure") return 4;
    return 3;
}

// Layer labels describe responsibilities, never a presumed execution order.
const rows = [
    ["Clients", "upstream"],
    ["Interface", "entry", "pages", "ui", "api"],
    ["Identity", "authentication", "authorization", "security"],
    ["Logic", "state", "logic", "jobs", "workflow"],
    ["Access", "client", "models", "storage"],
    ["External", "downstream", "database"],
    ["Other", "other", "support"],
    ["Infra", "infrastructure"]
];

function overviewEdges(scene: Scene) {
    const nodes = new Map(scene.nodes.map(n => [n.id, n]));
    const weight = (edge: Scene["edges"][number]) => {
        const from = nodes.get(edge.from)!, to = nodes.get(edge.to)!;
        if (from.area === "support" || to.area === "support") return -1;
        const distance = Math.abs(to.y - from.y);
        const adjacent = distance ? distance <= 120 : Math.abs(from.x - to.x) <= from.w + 30;
        return (adjacent ? 20 : 0) + (to.y > from.y ? 3 : 0) + Math.log2(edge.count ?? 1);
    };
    const incoming = new Set<string>(), outgoing = new Set<string>();
    const dense = scene.edges.length > scene.nodes.length;
    const main = new Set<Scene["edges"][number]>();
    const sorted = scene.edges.map(e => ({ e, score: weight(e) })).sort((a, b) => b.score - a.score);
    for (const { e, score } of sorted) {
        if (e.status === "same" && e.style === "dep" && (score < 0 ||
            (dense && outgoing.has(e.from) && (incoming.has(e.to) || score < 20)))) continue;
        incoming.add(e.to);
        outgoing.add(e.from);
        main.add(e);
    }
    return scene.edges.map(e => main.has(e) ? e : { ...e, secondary: true });
}

/** Lay out just the bounded overview. Keep peers together without assigning
 * an architectural role to a directory from its spelling or its position. */
export function arrangeComponents(scene: Scene, size: CanvasSize): Scene {
    const at = scene.navigation?.at;
    if (scene.navigation?.areas && !at?.area) {
        const levels = at?.support
            ? [{ label: "Support", items: scene.nodes }]
            : rows.map(([label, ...kinds]) => ({ label, fixed: kinds.includes("entry"), items: scene.nodes.filter(n => kinds.includes(n.area!))
                .sort((a, b) => kinds.indexOf(a.area!) - kinds.indexOf(b.area!)) }));
        const placed = arrange(scene, size, levels.filter(l => l.items.length));
        return { ...placed, edges: overviewEdges(placed) };
    }
    if (!at || at.module !== undefined || at.pkg !== undefined || scene.groups.length ||
        !scene.nodes.some(n => n.kind === "package" && layer(n) !== 3 || n.root)) return scene;
    const first = scene.nodes.some(n => n.role === "application") ? "Apps" : "Clients";
    const levels = [first, "Services", scene.nodes.some(n => n.root) ? "External" : "Data", "Other", "Infra"].map((label, index) =>
        ({ label, items: scene.nodes.filter(n => layer(n) === index) })).filter(l => l.items.length);
    return arrange(scene, size, levels);
}

function arrange(scene: Scene, size: CanvasSize, levels: { label: string; items: SceneNode[]; fixed?: boolean }[]): Scene {
    const gutter = size.width >= 700 ? 96 : 0;
    const room = size.width - 44 - gutter, gap = 26;
    const columns = Math.max(1, Math.min(7, Math.floor((room + gap) / (196 + gap)), Math.max(...levels.map(l => l.items.length))));
    const w = Math.max(168, Math.min(278, Math.floor((room + gap) / columns) - gap));
    const span = columns * (w + gap) - gap;
    const rowCount = levels.reduce((n, l) => n + Math.ceil(l.items.length / columns), 0);
    const used = 96 + 66 * rowCount;
    const spacing = Math.max(26, Math.min(46, Math.floor((size.height - used) / Math.max(1, rowCount - 1))));
    const nodes: SceneNode[] = [];
    const bands: NonNullable<Scene["bands"]> = [];
    const centers = new Map<string, number>();
    const neighbors = new Map<string, string[]>();
    for (const { from, to } of scene.edges) {
        for (const [id, other] of [[from, to], [to, from]]) {
            if (!neighbors.has(id)) neighbors.set(id, []);
            neighbors.get(id)!.push(other);
        }
    }
    let y = 20;
    for (const { label, items, fixed } of levels) {
        const score = (n: SceneNode) => {
            const positions = (neighbors.get(n.id) ?? []).filter(id => centers.has(id)).map(id => centers.get(id)!);
            return positions.length ? positions.reduce((a, b) => a + b) / positions.length : Number.MAX_VALUE;
        };
        if (!fixed) {
            items.sort((a, b) => score(a) - score(b) || (neighbors.get(b.id)?.length ?? 0) - (neighbors.get(a.id)?.length ?? 0));
        }
        const start = y;
        const h = items.every(n => n.kind === "database" || !(n.role || n.technology)) ? 52 : 66;
        for (let i = 0; i < items.length; i += columns) {
            const row = items.slice(i, i + columns);
            const left = 22 + gutter + (span - (row.length * (w + gap) - gap)) / 2;
            // Reserve the closest free column for each connected card. Fill the
            // remaining space with peers that have no links to earlier rows.
            const free = row.map((_, j) => j);
            const ordered = new Array<SceneNode>(row.length);
            for (const item of row) {
                const desired = fixed ? Number.MAX_VALUE : score(item);
                const distance = (j: number) => Math.abs(left + j * (w + gap) + w / 2 - desired);
                const j = free.reduce((a, b) => distance(a) <= distance(b) ? a : b);
                free.splice(free.indexOf(j), 1);
                ordered[j] = item;
            }
            for (const [j, item] of ordered.entries()) {
                const x = left + j * (w + gap);
                centers.set(item.id, x + w / 2);
                nodes.push({ ...item, x, y, w, h });
            }
            y += h + 26;
        }
        if (gutter) bands.push({ label, x: 18, y: (start + y - 26) / 2 });
        y += spacing - 26;
    }
    return { ...finish(nodes, scene.edges, [], ""), bands, navigation: scene.navigation };
}
