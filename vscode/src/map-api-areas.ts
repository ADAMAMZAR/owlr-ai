import type { Block, Endpoint } from "./map-api";
import { signature } from "./map-api-evidence";
import type { MapExplorer } from "./map-explorer";

type Point = { x: number; y: number };
type Rect = Point & { w: number; h: number };
export type Area = Rect & {
    label: string; service: string; source: string; hinted: boolean;
    total: number; methods: [string, number][]; examples: string[];
};
type Region = { area: Area; blocks: Block[]; refs: Set<string> };
type Groups = readonly (readonly [string, Block[]])[];
const generic = /^(?:src|app|api|v\d+|routes?|routers?|controllers?|handlers?|views?|index|main|__init__|endpoints?)$/i;
const stem = (s: string) => s.replace(/\.[^.]+$/, "").replace(/[_.-](?:routers?|routes?|controllers?|handlers?|views?)$/i, "");
const title = (s: string) => s.replace(/[_-]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^./, c => c.toUpperCase());
const resource = (prefix: string) => prefix.split("/").at(-1)!;
const words = (prefix: string) => [...new Set(title(resource(prefix)).toLowerCase().split(/[. ]+/)
    .filter(w => w.length >= 3 && !generic.test(w) && !/^(?:\d+|get|post|put|patch|delete|list|create|add|remove|update|find|set|save|all|new|read)$/.test(w)))];
const gap = 64;
export const cardWidth = 460;
export const cardHeight = (b: Block) => 84 + 44 * b.routes.length;

function cluster(explorer: MapExplorer, blocks: Block[]) {
    const buckets = new Map<string, { label: string; source: string; hinted: boolean; blocks: Block[] }>();
    const model = (e: Endpoint) => e.status === "removed" ? explorer.before! : explorer.after;
    const representatives = new Set(blocks.map(b => model(b.routes[0]).apiDomains?.[b.routes[0].file]).filter(Boolean));
    const shared = blocks[0].routes[0].section.split("/").slice(0, -1);
    const prefixes = new Map<string, number>();
    for (const b of blocks) {
        const path = b.routes[0].section.split("/").slice(0, -1);
        while (shared.length && !shared.every((p, i) => path[i] === p)) shared.pop();
        prefixes.set(b.prefix, (prefixes.get(b.prefix) ?? 0) + b.routes.length);
    }
    // A flat controller can hold many action-style paths. Prefer a repeated
    // resource token to one area per action, without changing any route URL.
    const flat = blocks.every(b => b.routes[0].file === blocks[0].routes[0].file);
    const frequency = new Map<string, number>();
    if (flat && prefixes.size >= 8) {
        for (const prefix of prefixes.keys()) for (const word of words(prefix)) frequency.set(word, (frequency.get(word) ?? 0) + 1);
    }
    for (const block of blocks) {
        const e = block.routes[0], hint = model(e).apiDomains?.[e.file];
        // An explicitly selected representative belongs to its own area too.
        const representative = hint || (representatives.has(e.file) ? e.file : undefined);
        const dir = e.section.split("/").slice(shared.length, -1).find(p => !generic.test(p) && !p.startsWith("["));
        const file = stem(e.file.split("/").at(-1)!);
        const token = frequency.size ? words(block.prefix).filter(w => frequency.get(w)! > 1 && frequency.get(w)! < prefixes.size)
            .sort((a, b) => frequency.get(b)! - frequency.get(a)!)[0] : undefined;
        const part = resource(block.prefix);
        const byPrefix = !dir && (generic.test(file) || flat) && part && !generic.test(part) &&
            (prefixes.size < 12 || prefixes.get(block.prefix)! > 1);
        const source = representative ?? dir ?? (byPrefix && !token ? block.prefix : e.section);
        const label = representative ? stem(representative.split("/").at(-1)!) :
            dir ?? token ?? (byPrefix ? part : generic.test(file) ? "Other routes" : file);
        const key = representative ? "setup:" + representative : dir ? "dir:" + dir : token ? "word:" + token :
            byPrefix ? "url:" + block.prefix : "file:" + e.file;
        if (!buckets.has(key)) buckets.set(key, { label: title(label), source, hinted: false, blocks: [] });
        const bucket = buckets.get(key)!;
        bucket.hinted ||= !!hint;
        bucket.blocks.push(block);
    }
    return [...buckets.values()];
}

// A shared import is useful for proximity, never a reason to draw a call edge.
// Bound the neighbor search. Large collections take a linear shelf pass.
function position(regions: Region[], aspect: number) {
    if (regions.length > 56) {
        const limit = Math.sqrt(regions.reduce((n, { area: a }) => n + (a.w + gap) * (a.h + gap), 0) * aspect);
        let x = 0, y = 0, bottom = 0;
        for (const { area } of regions) {
            if (x && x + area.w > limit) { x = 0; y = bottom; }
            area.x = x;
            area.y = y;
            x += area.w + gap;
            bottom = Math.max(bottom, y + area.h + gap);
        }
        return;
    }
    const frequency = new Map<string, number>();
    for (const { refs } of regions) for (const ref of refs) frequency.set(ref, (frequency.get(ref) ?? 0) + 1);
    const placed: Region[] = [];
    for (const region of regions) {
        const { area: a, refs } = region;
        const weights = placed.map(other => {
            if (other.area.service !== a.service) return 0;
            let shared = .15;
            for (const ref of refs) if (other.refs.has(ref) && frequency.get(ref)! < regions.length) shared += 2 / frequency.get(ref)!;
            return shared;
        });
        let best = Infinity;
        const tryAt = (x: number, y: number) => {
            const cx = x + a.w / 2, cy = y + a.h / 2;
            let cost = Math.hypot(cx / aspect, cy);
            for (const [i, { area: b }] of placed.entries()) {
                if (x < b.x + b.w + gap && x + a.w + gap > b.x && y < b.y + b.h + gap && y + a.h + gap > b.y) return;
                cost += weights[i] * Math.hypot(cx - b.x - b.w / 2, cy - b.y - b.h / 2);
            }
            if (cost < best) { best = cost; a.x = x; a.y = y; }
        };
        if (!placed.length) tryAt(-a.w / 2, -a.h / 2);
        for (const { area: b } of placed) {
            for (const y of [b.y + (b.h - a.h) / 2, b.y, b.y + b.h - a.h]) {
                tryAt(b.x - a.w - gap, y);
                tryAt(b.x + b.w + gap, y);
            }
            for (const x of [b.x + (b.w - a.w) / 2, b.x, b.x + b.w - a.w]) {
                tryAt(x, b.y - a.h - gap);
                tryAt(x, b.y + b.h + gap);
            }
        }
        placed.push(region);
    }
}

export function arrangeAreas(explorer: MapExplorer, groups: Groups, aspect: number,
    service: (key: string) => string, methods: (routes: Endpoint[]) => [string, number][]) {
    if (!groups.some(([, list]) => list.length >= 8 || list.some(b => explorer.after.apiDomains?.[b.routes[0].file]))) return;
    const regions: Region[] = [];
    const positions = new Map<string, Point & { area: number }>();
    const imports = new Map<string, Set<string>>();
    for (const d of explorer.after.dependencies ?? []) {
        if (d.candidate || d.kind !== "import") continue;
        if (!imports.has(d.from)) imports.set(d.from, new Set());
        imports.get(d.from)!.add(d.to);
    }
    for (const [pkg, list] of groups) {
        const clusters = cluster(explorer, list);
        if (clusters.length === 1 && groups.length === 1 && !clusters[0].hinted) return;
        for (const { label, source, hinted, blocks } of clusters) {
            const routes = blocks.flatMap(b => b.routes);
            const columns = Math.max(1, Math.round(Math.sqrt((blocks.length * 104 + routes.length * 44) * 1.45 / cardWidth)));
            const heights = Array<number>(columns).fill(61);
            const refs = new Set<string>();
            for (const b of blocks) {
                const y = Math.min(...heights), col = heights.indexOf(y);
                positions.set(b.id, { x: 20 + col * (cardWidth + 20), y, area: regions.length });
                heights[col] += cardHeight(b) + 20;
                for (const r of b.routes) {
                    const m = r.status === "removed" ? explorer.before! : explorer.after;
                    for (const ref of signature(m, r)?.references ?? []) refs.add(ref.file);
                }
                for (const dep of imports.get(b.routes[0].file) ?? []) refs.add(dep);
            }
            const examples = [...new Set(blocks.map(b => b.prefix))].filter(p => p !== "/").slice(0, 3);
            const name = service(pkg);
            regions.push({ refs, blocks, area: { x: 0, y: 0, w: 20 + columns * (cardWidth + 20), h: Math.max(246, ...heights),
                label: groups.length > 1 ? name + " / " + label : label, source, hinted, total: routes.length,
                methods: methods(routes), examples, service: name } });
        }
    }
    // Sort a copy so the area IDs stored on individual blocks stay stable.
    position([...regions].sort((a, b) => b.area.total - a.area.total), aspect);
    let left = 0, top = 0, width = 0, height = 0;
    for (const { area } of regions) { left = Math.min(left, area.x); top = Math.min(top, area.y); }
    for (const { area, blocks } of regions) {
        area.x += 32 - left;
        area.y += 32 - top;
        width = Math.max(width, area.x + area.w + 32);
        height = Math.max(height, area.y + area.h + 32);
        for (const b of blocks) {
            const p = positions.get(b.id)!;
            p.x += area.x;
            p.y += area.y;
        }
    }
    return { areas: regions.map(r => r.area), positions, width, height };
}
