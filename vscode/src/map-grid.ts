import type { Navigation, Scene, SceneEdge, SceneGroup, SceneNode, Status } from "./map-layout";

export interface CanvasSize { width: number; height: number }
export const defaultCanvas = { width: 1100, height: 600 };

const gap = 24, margin = 20, height = 66;
const maxCols = 8, maxRows = 6;
export const maxGridCapacity = maxCols * maxRows;
export const gridSize = ({ width, height: h }: CanvasSize) => {
    const cols = Math.max(1, Math.min(maxCols, Math.floor((width - 2 * margin + gap) / (204 + gap))));
    // Keep room for the zoom controls and one row for dependency routing.
    const rows = Math.max(1, Math.min(maxRows, Math.floor((h - 2 * margin - 52) / (height + gap))));
    return { cols, rows, capacity: cols * rows };
};

export function count(n: number, label: string) {
    return n.toLocaleString("en-US") + " " + label + (n === 1 ? "" : "s");
}

export function combine(a: Status, b: Status): Status { return a === b ? a : "changed"; }

export function tile(id: string, kind: SceneNode["kind"], label: string, status: Status): SceneNode {
    return { id, kind, label, status, x: 0, y: 0, w: 0, h: height };
}

export function finish(nodes: SceneNode[], edges: SceneEdge[], groups: SceneGroup[], empty: string): Scene {
    const right = Math.max(0, ...nodes.map(n => n.x + n.w), ...groups.map(g => g.x + g.w));
    const bottom = Math.max(0, ...nodes.map(n => n.y + n.h), ...groups.map(g => g.y + g.h));
    const ids = new Set(nodes.map(n => n.id).concat(groups.map(g => g.id)));
    return {
        nodes, groups, edges: edges.filter(e => ids.has(e.from) && ids.has(e.to)),
        width: right + 24, height: bottom + 24, empty: nodes.length ? undefined : empty
    };
}

/** A level only transports its current page. Edges with a hidden endpoint stay off the canvas. */
export function grid(items: SceneNode[], edges: SceneEdge[], size: CanvasSize, navigation: Navigation): Scene {
    const { cols, rows } = gridSize(size);
    const ideal = Math.ceil(Math.sqrt(items.length * size.width / (2 * size.height)));
    const columns = Math.min(cols, Math.max(1, ideal, Math.ceil(items.length / rows)));
    const w = Math.max(168, Math.min(284, Math.floor((size.width - 2 * margin + gap) / columns) - gap));
    const nodes = items.map((item, i) => ({
        ...item, w, h: height,
        x: margin + (i % columns) * (w + gap),
        y: margin + Math.floor(i / columns) * (height + gap)
    }));
    const database = edges.filter(e => e.to === "db" && nodes.some(n => n.id === e.from));
    if (database.length) {
        nodes.push({
            ...tile("db", "database", "database", database.map(e => e.status).reduce(combine)), w: 150, h: 46,
            x: margin + (columns * (w + gap) - gap - 150) / 2,
            y: margin + Math.ceil(items.length / columns) * (height + gap)
        });
    }
    return { ...finish(nodes, edges, [], "No modules found."), navigation };
}
