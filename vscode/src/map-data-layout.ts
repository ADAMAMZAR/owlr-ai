// Layered placement and orthogonal routing for the data view.
//
// Cards sit in columns. A reference leaves its row, runs down a lane between
// two columns and enters the referenced card at its title. When it has to pass
// a column, it reserves a slot there, so a line never runs behind a card.
// References to the same card share a lane and arrive as one arrow.

export interface Box { id: string; w: number; h: number }
/** `port` keeps apart arrows that end on the same card with another meaning. */
export interface Wire { from: string; to: string; y: number; port: string }
export type Point = [number, number];
export interface Arrangement { width: number; height: number; at: Map<string, { x: number; y: number }>; paths: Point[][] }

export const portY = 24;
const gapY = 34, slot = 10, lane = 13, side = 34;

interface Item { id: string; h: number; y: number; box?: Box }
interface Bus { key: string; to: string; right: boolean; order: number; wires: Wire[]; slots: Map<number, Item>; lanes: Map<number, number> }

/** Columns from the right: what others reference comes first. Cycles are cut where they cost least. */
function columns(boxes: Box[], wires: Wire[], limit: number) {
    const out = new Map(boxes.map(b => [b.id, new Set<string>()])), into = new Map(boxes.map(b => [b.id, new Set<string>()]));
    for (const { from, to } of wires) if (from !== to) { out.get(from)!.add(to); into.get(to)!.add(from); }
    const rest = new Map(boxes.map(b => [b.id, b])), column = new Map<string, number>(), used: number[] = [];
    const open = (set: Set<string>) => [...set].filter(id => rest.has(id)).length;
    while (rest.size) {
        let best: Box | undefined, score = -Infinity;
        for (const box of rest.values()) {
            const waiting = open(out.get(box.id)!);
            const value = waiting ? open(into.get(box.id)!) - waiting - 1e6 : open(into.get(box.id)!);
            if (value > score) { best = box; score = value; }
        }
        const { id, h } = best!;
        rest.delete(id);
        let at = Math.max(-1, ...[...out.get(id)!, ...into.get(id)!].map(n => column.get(n) ?? -1)) + 1;
        while (used[at] && used[at] + h > limit) at++;
        used[at] = (used[at] ?? 0) + h + gapY;
        column.set(id, at);
    }
    // A card that references nothing moves next to the first one that needs it.
    for (const { id } of boxes) {
        if (out.get(id)!.size || !into.get(id)!.size) continue;
        const nearest = Math.min(...[...into.get(id)!].map(n => column.get(n)!)) - 1;
        if (nearest > column.get(id)!) column.set(id, nearest);
    }
    const filled = [...new Set(column.values())].sort((a, b) => a - b);
    for (const [id, at] of column) column.set(id, filled.indexOf(at));
    return { column, count: filled.length };
}

/** Keeps the cards of a layer in columns of their own, from the right. */
function layered(boxes: Box[], wires: Wire[], limit: number, layers: ReadonlyMap<string, number>) {
    const column = new Map<string, number>();
    let count = 0;
    for (const layer of [...new Set(boxes.map(b => layers.get(b.id)!))].sort((a, b) => a - b)) {
        const own = boxes.filter(b => layers.get(b.id) === layer);
        const part = columns(own, wires.filter(w => layers.get(w.from) === layer && layers.get(w.to) === layer), limit);
        for (const [id, at] of part.column) column.set(id, count + at);
        count += part.count;
    }
    return { column, count };
}

/** Closest positions to the wanted ones that keep the order and the gaps. */
function settle(items: Item[], wanted: number[]) {
    const offsets: number[] = [];
    let offset = 0;
    for (const item of items) { offsets.push(offset); offset += item.h + (item.box ? gapY : slot); }
    const blocks: { sum: number; n: number }[] = [];
    wanted.forEach((y, i) => {
        blocks.push({ sum: y - offsets[i], n: 1 });
        while (blocks.length > 1) {
            const [a, b] = blocks.slice(-2);
            if (a.sum / a.n <= b.sum / b.n) break;
            blocks.splice(-2, 2, { sum: a.sum + b.sum, n: a.n + b.n });
        }
    });
    let i = 0;
    for (const { sum, n } of blocks) for (let k = 0; k < n; k++, i++) items[i].y = sum / n + offsets[i];
}

export function arrange(boxes: Box[], wires: Wire[], aspect = 1.2, order?: ReadonlyMap<string, number>): Arrangement {
    const byId = new Map(boxes.map(b => [b.id, b]));
    const area = boxes.reduce((sum, b) => sum + (b.w + 120) * (b.h + gapY), 0);
    const limit = Math.max(...boxes.map(b => b.h), Math.sqrt(area / aspect));
    const { column, count } = order ? layered(boxes, wires, limit, order) : columns(boxes, wires, limit);
    const layers: Item[][] = Array.from({ length: count }, () => []);
    const items = new Map<string, Item>();
    for (const box of boxes) {
        const item = { id: box.id, h: box.h, y: 0, box };
        items.set(box.id, item);
        layers[column.get(box.id)!].push(item);
    }
    const buses = new Map<string, Bus>();
    for (const wire of wires) {
        const from = column.get(wire.from)!, to = column.get(wire.to)!;
        const right = from >= to, key = JSON.stringify([wire.to, right, wire.port]);
        let bus = buses.get(key);
        if (!bus) buses.set(key, bus = { key, to: wire.to, right, order: 0, wires: [], slots: new Map(), lanes: new Map() });
        bus.wires.push(wire);
        for (let at = Math.min(from, to) + 1; at < Math.max(from, to); at++) {
            if (bus.slots.has(at)) continue;
            const item = { id: key + at, h: 2, y: 0 };
            bus.slots.set(at, item);
            layers[at].push(item);
        }
    }
    // Two arrows with another meaning end on the same side: stack their tips.
    const tips = new Map<string, number>();
    for (const bus of buses.values()) {
        const end = bus.to + bus.right;
        bus.order = tips.get(end) ?? 0;
        tips.set(end, bus.order + 1);
    }
    const tipY = (bus: Bus) => items.get(bus.to)!.y + portY + bus.order * 14;
    const step = (bus: Bus) => bus.right ? -1 : 1;

    // Pull connected ends level. Each entry is an item, its offset and its peer.
    const pulls = new Map<Item, (() => number)[]>();
    const pull = (a: Item, offsetA: number, b: Item, offsetB: number) => {
        for (const [item, own, peer, other] of [[a, offsetA, b, offsetB], [b, offsetB, a, offsetA]] as const) {
            if (!pulls.has(item)) pulls.set(item, []);
            pulls.get(item)!.push(() => peer.y + other - own);
        }
    };
    for (const bus of buses.values()) {
        const target = items.get(bus.to)!, offset = portY + bus.order * 14;
        const next = (at: number): [Item, number] => bus.slots.has(at) ? [bus.slots.get(at)!, 1] : [target, offset];
        for (const wire of bus.wires) if (wire.from !== wire.to) pull(items.get(wire.from)!, wire.y, ...next(column.get(wire.from)! + step(bus)));
        for (const [at, item] of bus.slots) pull(item, 1, ...next(at + step(bus)));
    }
    const mean = (item: Item) => {
        const list = pulls.get(item);
        return list ? list.reduce((sum, f) => sum + f(), 0) / list.length : item.y;
    };
    for (const layer of layers) settle(layer, layer.map(() => 0));
    for (let round = 0; round < 16; round++) {
        const order = round % 2 ? layers : [...layers].reverse();
        for (const layer of order) {
            const wanted = new Map(layer.map(item => [item, mean(item)]));
            // The order is fixed halfway so that positions can converge.
            if (round < 10) layer.sort((a, b) => wanted.get(a)! + a.h / 2 - wanted.get(b)! - b.h / 2 || (a.id < b.id ? -1 : 1));
            settle(layer, layer.map(item => wanted.get(item)!));
        }
    }
    const all = layers.flat(), top = Math.min(...all.map(i => i.y));
    for (const item of all) item.y = Math.round(item.y - top);

    // One lane per arrow and gap. Arrows that do not overlap share it.
    const gaps: number[] = Array(Math.max(0, count + 1)).fill(side);
    const busy: { at: number; top: number; bottom: number }[][] = [];
    const sourceY = (wire: Wire) => items.get(wire.from)!.y + wire.y;
    const spans: { bus: Bus; gap: number; top: number; bottom: number }[] = [];
    for (const bus of buses.values()) {
        const levels = new Map<number, number[]>();
        const add = (gap: number, ...ys: number[]) => levels.set(gap, [...levels.get(gap) ?? [], ...ys]);
        const gapOf = (at: number) => bus.right ? at : at + 1;
        const arrive = (at: number) => bus.slots.has(at) ? bus.slots.get(at)!.y + 1 : tipY(bus);
        for (const wire of bus.wires) {
            const at = column.get(wire.from)!;
            add(gapOf(at), sourceY(wire), wire.from === wire.to ? tipY(bus) : arrive(at + step(bus)));
        }
        for (const [at, item] of bus.slots) add(gapOf(at), item.y + 1, arrive(at + step(bus)));
        for (const [gap, ys] of levels) spans.push({ bus, gap, top: Math.min(...ys), bottom: Math.max(...ys) });
    }
    spans.sort((a, b) => a.gap - b.gap || (b.bottom - b.top) - (a.bottom - a.top) || (a.bus.key < b.bus.key ? -1 : 1));
    for (const { bus, gap, top, bottom } of spans) {
        const lanes = busy[gap] ??= [];
        let at = 0;
        while (lanes.some(l => l.at === at && l.top < bottom + 12 && top < l.bottom + 12)) at++;
        lanes.push({ at, top, bottom });
        bus.lanes.set(gap, at);
        gaps[gap] = Math.max(gaps[gap], 2 * side + at * lane);
    }

    // Gap n is to the right of column n. Column 0 is the rightmost one.
    const widths = layers.map(layer => Math.max(0, ...layer.map(i => i.box?.w ?? 0)));
    const left: number[] = Array(count).fill(0);
    const outer = (gap: number) => busy[gap]?.length ? gaps[gap] : 0;
    let x = outer(count);
    for (let at = count - 1; at >= 0; at--) {
        left[at] = x;
        x += widths[at] + (at ? Math.max(gaps[at], 2 * side) : outer(0));
    }
    const laneX = (gap: number, at: number) => gap === count ? left[count - 1] - side - at * lane : left[gap] + widths[gap] + side + at * lane;
    const at = new Map<string, { x: number; y: number }>();
    for (const [index, layer] of layers.entries()) for (const item of layer) if (item.box) at.set(item.id, { x: left[index], y: item.y });

    const path = new Map<Wire, Point[]>();
    for (const bus of buses.values()) for (const wire of bus.wires) {
        const source = byId.get(wire.from)!, target = byId.get(wire.to)!;
        let index = column.get(wire.from)!, y = sourceY(wire);
        const points: Point[] = [[left[index] + (bus.right ? source.w : 0), y]];
        const turn = (gap: number, next: number) => {
            const lx = laneX(gap, bus.lanes.get(gap)!);
            points.push([lx, y], [lx, next]);
            y = next;
        };
        if (wire.from === wire.to) {
            turn(index, tipY(bus));
            points.push([left[index] + target.w, y]);
        } else {
            for (; index !== column.get(wire.to)!; index += step(bus)) {
                const slotItem = bus.slots.get(index + step(bus));
                turn(bus.right ? index : index + 1, slotItem ? slotItem.y + 1 : tipY(bus));
            }
            points.push([left[index] + (bus.right ? 0 : target.w), y]);
        }
        path.set(wire, points.filter((p, i) => !i || p[0] !== points[i - 1][0] || p[1] !== points[i - 1][1]));
    }
    return { width: x, height: Math.max(0, ...all.map(i => i.y + i.h)), at, paths: wires.map(w => path.get(w)!) };
}

/**
 * Groups entities that reference each other more than the rest (greedy
 * modularity). Something everybody references does not pull everybody together.
 */
export function communities(ids: string[], edges: [string, string][], limit: number): string[][] {
    const group = new Map(ids.map(id => [id, id])), members = new Map(ids.map(id => [id, [id]]));
    const weight = new Map(ids.map(id => [id, new Map<string, number>()])), degree = new Map(ids.map(id => [id, 0]));
    let total = 0;
    for (const [a, b] of edges) {
        if (a === b || !group.has(a) || !group.has(b)) continue;
        for (const [p, q] of [[a, b], [b, a]]) {
            weight.get(p)!.set(q, (weight.get(p)!.get(q) ?? 0) + 1);
            degree.set(p, degree.get(p)! + 1);
        }
        total += 2;
    }
    for (;;) {
        let best: [string, string] | undefined, gain = 1e-9;
        for (const [a, peers] of weight) for (const [b, w] of peers) {
            if (a >= b || members.get(a)!.length + members.get(b)!.length > limit) continue;
            const value = w / total - degree.get(a)! * degree.get(b)! / (total * total);
            if (value > gain) { gain = value; best = [a, b]; }
        }
        if (!best) break;
        const [a, b] = best;
        members.get(a)!.push(...members.get(b)!);
        degree.set(a, degree.get(a)! + degree.get(b)!);
        for (const [peer, w] of weight.get(b)!) {
            weight.get(peer)!.delete(b);
            if (peer === a) continue;
            weight.get(a)!.set(peer, (weight.get(a)!.get(peer) ?? 0) + w);
            weight.get(peer)!.set(a, weight.get(a)!.get(peer)!);
        }
        weight.delete(b);
        members.delete(b);
        degree.delete(b);
    }
    return [...members.values()];
}

/** Boxes side by side without overlaps. Tries several orders and widths and keeps the one that fits the canvas best. */
export function pack<T extends { w: number; h: number }>(boxes: T[], aspect: number, gap: number) {
    const orders = [(b: T) => b.h, (b: T) => b.w, (b: T) => b.w * b.h]
        .map(size => boxes.map((box, i) => ({ box, i })).sort((a, b) => size(b.box) - size(a.box) || a.i - b.i));
    const widest = Math.max(0, ...boxes.map(b => b.w)), area = boxes.reduce((sum, b) => sum + (b.w + gap) * (b.h + gap), 0);
    let best: { at: Map<T, { x: number; y: number }>; width: number; height: number } | undefined, score = Infinity;
    for (const sorted of orders) for (let n = 0; n < 14; n++) {
        const limit = Math.max(widest, Math.sqrt(area * aspect) * (.75 + n * .1));
        const at = new Map<T, { x: number; y: number }>();
        // Free stretches below boxes already placed, as a skyline.
        let skyline = [{ x: 0, w: limit, y: 0 }];
        for (const { box } of sorted) {
            let spot: { x: number; y: number } | undefined;
            for (let i = 0; i < skyline.length; i++) {
                const x = skyline[i].x;
                if (x + box.w > limit + .5) break;
                const y = Math.max(...skyline.filter(s => s.x < x + box.w + gap && s.x + s.w > x).map(s => s.y));
                if (!spot || y < spot.y) spot = { x, y };
            }
            const { x, y } = spot!, end = x + box.w + gap;
            at.set(box, { x, y });
            skyline = [...skyline.flatMap(s => {
                const parts = [];
                if (s.x < x) parts.push({ x: s.x, w: Math.min(s.x + s.w, x) - s.x, y: s.y });
                if (s.x + s.w > end) parts.push({ x: Math.max(s.x, end), w: s.x + s.w - Math.max(s.x, end), y: s.y });
                return parts;
            }), { x, w: box.w + gap, y: y + box.h + gap }].filter(s => s.w > 0).sort((a, b) => a.x - b.x);
        }
        const width = Math.max(0, ...boxes.map(b => at.get(b)!.x + b.w)), height = Math.max(0, ...boxes.map(b => at.get(b)!.y + b.h));
        const value = Math.max(width / aspect, height);
        if (value < score - .5) { score = value; best = { at, width, height }; }
    }
    return best!;
}
