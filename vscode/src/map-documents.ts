// The data view. It opens on the databases of the project. The board of one shows
// every table, collection or key pattern as a card with its fields, framed by
// area. Opening a card shows all of it, what it stores inside and who references it.

import { CanvasSize, count as counted, finish, grid, gridSize } from "./map-grid";
import { arrange, communities, pack, Point, Wire } from "./map-data-layout";
import { databases, evidenceLabels } from "./map-databases";
import { DataModel, Entity, Evidence, Field, unknownKeys, unknownStore } from "./map-data-model";
import type { Location, MapModel, Navigation, Row, Scene, SceneEdge, SceneNode, Status } from "./map-layout";

export interface DataRow {
    key?: "primary" | "unique" | "clustering";
    /** Indentation of a field stored inside an object. */
    depth?: number;
    kind?: "section" | "more" | "copy" | "index" | "access";
    /** Set when the field points somewhere: the label to show and the card to reveal. */
    link?: { label: string; card: string; cardinality: string; evidence?: Evidence; embedded?: boolean };
    /** Full text for the tooltip, when the row shows less. */
    hint?: string;
}
export interface DataCard {
    kind: string; summary: string; area?: number; store?: string; join?: string; subtitle?: string;
    /** Stands for the card with this id, which lives in another area. */
    refers?: string;
    /** Already shows everything. Its title does not lead further. */
    open?: boolean;
    /** Of a database on the first screen: what it holds and how it was found. */
    names?: string[]; about?: string; used?: string;
}
export interface DataEdge {
    points: Point[]; ends: [string, string]; evidence: Evidence; embedded?: boolean; label: string;
    /** Cards that light up with this arrow besides the two it connects. */
    cards: string[];
}
export interface DataArea { label: string; detail: string; x: number; y: number; w: number; h: number; names: string[]; store?: string;
    /** Entities that differ from the snapshot before. */
    changes?: number }
export interface DataBoard { areas: DataArea[]; databases?: boolean; counts: string; inferred: boolean; embedded: boolean }

const rowHeight = 24, header = 56, cardWidth = 372, keyWidth = 470, pad = 30, title = 62;
const heightOf = (rows: number) => header + rows * rowHeight + (rows ? 10 : 0);

function fieldCapacity(size: CanvasSize) { return Math.max(6, Math.min(28, Math.floor((size.height - 135) / 20))); }
function page(at: Location, total: number, capacity: number, trail: Navigation["trail"]): Navigation {
    const pages = Math.max(1, Math.ceil(total / capacity));
    return { at: { ...at, page: Math.min(Math.max(0, at.page ?? 0), pages - 1) }, pages, total, trail };
}
const targetOf = (e: Entity): Location => ({ data: e.id.startsWith("doc:") ? e.key : e.id });
const cache = new WeakMap<MapModel, { before?: MapModel; model: DataModel }>();
function dataModel(after: MapModel, before?: MapModel) {
    const known = cache.get(after);
    if (known && known.before === before) return known.model;
    const model = new DataModel(after, before);
    cache.set(after, { before, model });
    return model;
}

/** Match names beyond the visible page, without exporting the model list to the webview. */
export function searchDocuments(model: MapModel, size: CanvasSize, query: string, offset: number, limit = 8) {
    const term = query.trim().toLowerCase();
    const matches = (name?: string) => !!name?.toLowerCase().includes(term);
    const files: string[] = [], matchedSymbols: string[] = [], targets: Location[] = [];
    let total = 0;
    for (const entity of dataModel(model).entities.values()) {
        const own = matches(entity.label) || matches(entity.model);
        const index = own ? -1 : entity.fields.findIndex(f => matches(f.name) || f.notes.some(n => n.startsWith("stored as ") && matches(n)));
        if (!own && index < 0) continue;
        if (total++ < offset || files.length >= limit) continue;
        files.push(entity.file ?? "");
        matchedSymbols.push(entity.label + (index < 0 ? "" : "." + entity.fields[index].name));
        targets.push({ ...targetOf(entity), page: Math.floor(Math.max(0, index) / fieldCapacity(size)) });
    }
    return total ? { files, matchedSymbols, targets, total } : undefined;
}

/** Databases by name, also those known only from a dependency, a client or a schema file. */
export function searchStores(after: MapModel, before: MapModel | undefined, query: string) {
    const term = query.trim().toLowerCase();
    const entities = [...dataModel(after, before).entities.values()];
    const tables = new Map<string, number>();
    for (const e of entities) if (e.store) tables.set(e.store, (tables.get(e.store) ?? 0) + 1);
    const names = new Set([...tables.keys(), ...[...after.stores ?? [], ...before?.stores ?? []].map(s => s.store)]);
    return [...names].filter(name => name && name.toLowerCase().includes(term)).sort().map(name => ({
        name, tables: tables.get(name) ?? 0, target: { data: (tables.has(name) ? "db:" : "store:") + name } as Location }));
}

/** A snapshot of declarations and call sites. No connection to a database. */
export function dataScene(after: MapModel, before: MapModel | undefined, at: Location, size: CanvasSize): Scene {
    const root: Navigation["trail"] = [{ label: "Data", at: { data: "overview" } }];
    const model = dataModel(after, before), entities = [...model.entities.values()];
    const selected = model.entities.get(at.data ?? "") ?? entities.find(e => e.id === at.data);
    if (selected) return schema(model, selected, size, at.page, [...root, { label: selected.store, at: { data: "db:" + selected.store } }]);
    // Older saved locations have the name alone.
    const store = at.data?.replace(/^(?:db|store):/, "");
    if (store && !at.data!.startsWith("store:") && entities.some(e => e.store === store)) return board(model, store, root);
    return (store && storeScene(after, before, { ...at, data: "store:" + store }, size, root)) || databases(model, after, before, root, size);
}

function storeScene(after: MapModel, before: MapModel | undefined, at: Location, size: CanvasSize, root: Navigation["trail"]) {
    const name = at.data!.slice(6);
    const list = (model?: MapModel) => new Map((model?.stores ?? []).filter(e => e.store === name).map(e => [JSON.stringify(e), e]));
    const now = list(after), then = list(before);
    const entries = [...new Map([...now, ...then])];
    if (!entries.length) return;
    const missing = ["dependency", "client", "schema"].filter(k => ![...now.values()].some(e => e.kind === k));
    const trail = [...root, { label: name + (missing.length ? " · No " + missing.join(" / ") + " evidence" : ""), at: { data: at.data } }];
    const { capacity } = gridSize(size);
    const nav = page({ data: at.data, page: at.page }, entries.length, capacity, trail);
    const start = nav.at.page! * capacity;
    const items: SceneNode[] = entries.slice(start, start + capacity).map(([id, e]) => ({
        id, kind: "file", file: e.file, line: e.line, label: e.name ?? e.file.split("/").at(-1)!,
        role: evidenceLabels[e.kind], detail: e.file + " · L" + e.line,
        x: 0, y: 0, w: 0, h: 0, status: !before ? "same" : !now.has(id) ? "removed" : then.has(id) ? "same" : "added"
    }));
    return grid(items, [], size, nav);
}

function subtitle(e: Entity) {
    return e.model ?? e.kind;
}
function summary(e: Entity) {
    if (e.kind === "Key") return counted(e.accesses.length, "use");
    return [counted(e.fields.length, "field"), e.indexes.length && e.indexes.length + (e.indexes.length === 1 ? " index" : " indexes")]
        .filter(Boolean).join(" · ");
}
const short = (evidence?: Evidence) => evidence === "name" ? "Inferred from the field name" :
    evidence === "validator" ? "Checked by a validator" : "Declared";

/** Types as short as they can be read. The tooltip and the detail page keep the declaration. */
function brief(type: string) {
    const bare = type.replace(/\b(?:typing|datetime|uuid|decimal|bson|beanie)\.(?=\w)/g, "");
    const optional = /^Optional\[(.*)\]$/.exec(bare) ?? /^(.*\S)\s*\|\s*None$/.exec(bare);
    return optional ? (optional[1].includes("|") ? "(" + optional[1] + ")" : optional[1]) + "?" : bare;
}
function fieldRow(model: DataModel, f: Field, depth = 0, full = false): Row {
    const values = model.enums.get(f.type.replace(/\?|\[\]/g, ""))?.values.map(v => v.text);
    const value = full ? f.type : brief(f.type);
    return { text: f.name, value, status: f.status, note: f.notes.join(" · ") || undefined, file: f.file, line: f.line,
        data: { key: f.key, depth, hint: [value !== f.type && f.type, values?.join(" | ")].filter(Boolean).join("\n") || undefined } };
}

/** Rows of a board card: every key and reference, then as many fields as fit. */
function cardRows(model: DataModel, e: Entity, maxRows: number) {
    const references = new Map(model.references(e.key).map(r => [r.path, r]));
    const rows: (Row & { path?: string })[] = [];
    const inside = [...references.keys()].filter(path => path.includes("."));
    const important = (f: Field) => !!f.key || f.status !== "same" || references.has(f.name) || inside.some(p => p.startsWith(f.name + "."));
    const composite = new Map([...references.keys()].filter(p => p.includes(", ")).flatMap(p => p.split(", ").map(f => [f, p] as const)));
    const link = (row: Row & { path?: string }, path: string) => {
        const r = references.get(path);
        if (!r) return row;
        const to = model.entities.get(r.to)!;
        row.path = path;
        row.data = { ...row.data, link: { label: to.label, card: to.id, cardinality: r.cardinality, evidence: r.evidence } };
        return row;
    };
    let room = Math.max(0, maxRows - inside.length - e.fields.filter(important).length);
    const spare = maxRows - e.fields.length - inside.length;
    let nested = Math.max(0, spare), hidden = 0;
    for (const f of e.fields) {
        if (!important(f) && room-- <= 0) { hidden++; continue; }
        const row = link(fieldRow(model, f), composite.get(f.name) ?? f.name);
        rows.push(row);
        const embedded = model.linkOf(e.key, f.name, "embedded");
        if (!embedded) continue;
        const type = model.entities.get(embedded.to)!;
        row.data = { ...row.data, link: { label: type.label, card: type.id, cardinality: embedded.cardinality, embedded: true },
            hint: "Stored inside · " + type.fields.map(x => x.name + ": " + brief(x.type)).join(", ") };
        row.target = targetOf(type);
        // References inside an object always show. The rest only when there is room.
        const children = inside.filter(p => p.startsWith(f.name + "."));
        for (const path of children) {
            const r = references.get(path)!;
            rows.push(link({ text: path.slice(f.name.length + 1), value: "", status: r.status, file: type.file, line: type.line,
                data: { depth: 1 } }, path));
        }
        const rest = type.fields.filter(x => !children.includes(f.name + "." + x.name));
        if (rest.length && rest.length <= Math.min(4, nested)) {
            nested -= rest.length;
            rows.push(...rest.map(x => ({ ...fieldRow(model, x, 1), status: f.status })));
        }
    }
    if (hidden) rows.push({ text: "+ " + counted(hidden, "more field"), status: "same", target: targetOf(e), data: { kind: "more" } });
    for (const path of references.keys()) {
        // An implicit join table has no field of its own.
        if (path) continue;
        rows.push(link({ text: "(join table)", value: "", status: references.get(path)!.status, data: {} }, path));
    }
    if (e.kind === "Key") {
        const files = new Map<string, Entity["accesses"]>();
        for (const a of e.accesses) files.set(a.file, [...files.get(a.file) ?? [], a]);
        const shown = [...files].slice(0, files.size > 6 ? 5 : 6);
        rows.push(...shown.map(([file, list]): Row => ({ text: file.split("/").at(-1)!, status: e.status, file, line: list[0].line,
            value: [...new Set(list.map(a => a.operation.split(" · ").at(-1)))].join(", "),
            data: { kind: "access", hint: file + " · " + list.map(a => "L" + a.line).join(", ") } })));
        if (shown.length < files.size) rows.push({ text: "+ " + counted(files.size - shown.length, "more file"), status: "same", target: targetOf(e),
            data: { kind: "more" } });
    }
    const copies = model.copies(e.key);
    if (copies.length) {
        rows.push({ text: "Copies with the same fields", status: "same", data: { kind: "section" } });
        const shown = copies.length > 5 ? copies.slice(0, 4) : copies;
        for (const { entity, extra } of shown) {
            rows.push({ text: entity.label === e.label || entity.kind === "Document" ? entity.model ?? entity.label : entity.label,
                value: entity.label === e.label || entity.kind === "Document" ? "same collection" : "separate collection",
                note: extra ? "+" + counted(extra, "field") : undefined, status: entity.status, target: targetOf(entity), data: { kind: "copy" } });
        }
        if (shown.length < copies.length) {
            rows.push({ text: "+ " + (copies.length - shown.length) + " more", status: "same", target: targetOf(e), data: { kind: "more" } });
        }
    }
    return { rows, references };
}

/** Keys have no references. Their first segment is how people group them. */
function namespaces(stored: Entity[]) {
    const found = new Map<string, string[]>();
    for (const e of stored) {
        const [first] = e.label.split(/(?<!\{[^}]*):/);
        found.set(first, [...found.get(first) ?? [], e.key]);
    }
    const alone = [...found].filter(([, keys]) => keys.length === 1).flatMap(([, keys]) => keys);
    const areas = [...found].filter(([, keys]) => keys.length > 1).sort(([, a], [, b]) => b.length - a.length)
        .map(([label, keys]) => ({ label: label + ":", keys }));
    return alone.length ? [...areas, { label: areas.length ? "Other keys" : "", keys: alone }] : areas;
}

/** Areas follow the schema files when the author split them, and references otherwise. */
function areasOf(model: DataModel, stored: Entity[]) {
    if (stored.length > 10 && stored[0].kind === "Key") return namespaces(stored);
    const edges = stored.flatMap(e => model.references(e.key).map(r => [e.key, r.to] as [string, string]));
    const linked = new Set(edges.filter(([a, b]) => a !== b).flat());
    const name = (path: string) => path.split("/").at(-1)!.replace(/\.[^.]+$/, "").replace(/[-_.]+/g, " ").replace(/^./, c => c.toUpperCase());
    const found: { label: string; keys: string[] }[] = [];
    const alone = stored.filter(e => !linked.has(e.key)).map(e => e.key);
    const rest = stored.filter(e => linked.has(e.key));
    if (stored.length <= 10) return [{ label: "", keys: stored.map(e => e.key) }];
    const files = new Map<string, string[]>();
    for (const e of rest) files.set(e.file ?? "", [...files.get(e.file ?? "") ?? [], e.key]);
    const split = [...files.values()].filter(keys => keys.length > 1);
    if (files.size > 2 && split.length > 1 && split.flat().length >= rest.length * .6) {
        for (const [file, keys] of [...files].sort(([, a], [, b]) => b.length - a.length)) {
            // A file with one model joins the area it is closest to.
            const peers = new Map<typeof found[number], number>();
            if (keys.length === 1) for (const edge of edges) {
                if (!edge.includes(keys[0])) continue;
                const area = found.find(a => a.keys.includes(edge[0] === keys[0] ? edge[1] : edge[0]));
                if (area) peers.set(area, (peers.get(area) ?? 0) + 1);
            }
            const [closest] = [...peers].sort(([, a], [, b]) => b - a);
            if (closest) closest[0].keys.push(keys[0]);
            else found.push({ label: name(file), keys });
        }
    } else {
        const degree = new Map<string, number>();
        for (const key of edges.flat()) degree.set(key, (degree.get(key) ?? 0) + 1);
        for (const keys of communities(rest.map(e => e.key), edges, 12)) {
            const [main] = [...keys].sort((a, b) => degree.get(b)! - degree.get(a)! || (a < b ? -1 : 1));
            found.push({ label: model.entities.get(main)!.label, keys });
        }
    }
    if (alone.length) found.push({ label: "No references", keys: alone });
    return found;
}

/** Enums that the fields of a database use. Those that nobody uses belong to no database in particular. */
function enumsOf(model: DataModel, store: string) {
    const bare = (type: string) => type.replace(/\?|\[\]/g, "");
    const entities = [...model.entities.values()].filter(e => e.kind !== "Key");
    const everywhere = new Set(entities.flatMap(e => e.fields.map(f => bare(f.type))));
    const here = entities.filter(e => e.store === store), own = new Set(here.flatMap(e => e.fields.map(f => bare(f.type))));
    return [...model.enums].filter(([name]) => here.length && (own.has(name) || !everywhere.has(name)));
}

function board(model: DataModel, store: string, trail: Navigation["trail"]): Scene {
    const entities = model.stored().filter(e => e.store === store);
    // Not the one of the canvas: opening a file beside the map must not move every card.
    const aspect = 1.7;
    const areas: DataArea[] = [], parts: { area: DataArea; nodes: SceneNode[]; edges: SceneEdge[]; w: number; h: number }[] = [];
    // A very large schema keeps keys and references. The other fields are one click away.
    const maxRows = entities.length > 400 ? 0 : 16;
    let total = 0, inferred = false, embedded = false;
    const shown = store === unknownStore ? undefined : store;
    const frame = (label: string, detail: string, nodes: SceneNode[], edges: SceneEdge[], width: number, height: number, store?: string) => {
        const w = Math.max(340, width + 2 * pad), h = height + title + pad;
        const area: DataArea = { label, detail, x: 0, y: 0, w, h, store, names: nodes.filter(n => !n.data?.refers).map(n => n.label),
            changes: nodes.filter(n => n.status !== "same" || edges.some(e => e.from === n.id && e.status !== "same")).length || undefined };
        for (const n of nodes) n.data!.area = areas.length;
        areas.push(area);
        parts.push({ area, nodes, edges, w, h });
    };
    for (const { label, keys } of areasOf(model, entities)) {
        const members = new Set(keys), nodes = new Map<string, SceneNode>(), wires: (Wire & { edge: SceneEdge })[] = [];
        const prefix = "a" + areas.length + ":";
        for (const key of [...keys].sort((a, b) => model.entities.get(a)!.label.localeCompare(model.entities.get(b)!.label) || (a < b ? -1 : 1))) {
            const e = model.entities.get(key)!;
            const { rows, references } = cardRows(model, e, maxRows);
            const ends = [...new Set([...references.values()].map(r => model.entities.get(r.to)!.label))];
            nodes.set(e.id, { id: e.id, kind: "table", label: e.label, file: e.file, line: e.line, status: e.status, rows, target: targetOf(e),
                technology: shown, x: 0, y: 0, w: e.kind === "Key" ? keyWidth : cardWidth, h: heightOf(rows.length),
                data: { kind: e.kind, subtitle: subtitle(e), summary: summary(e), store: shown,
                    join: e.join ? "Connects " + ends.join(" ↔ ") : undefined } });
            embedded ||= rows.some(r => r.data?.link?.embedded);
            for (const [index, row] of rows.entries()) {
                const r = row.path === undefined ? undefined : references.get(row.path);
                delete row.path;
                if (!r) continue;
                total++;
                inferred ||= r.evidence === "name";
                const to = model.entities.get(r.to)!;
                // Another database has a board of its own. The row still leads there.
                if (to.store !== store) { row.target = targetOf(to); continue; }
                let id = to.id;
                if (!members.has(r.to)) {
                    id = prefix + to.id;
                    if (!nodes.has(id)) nodes.set(id, { id, kind: "table", label: to.label, status: "same", x: 0, y: 0, w: 208, h: 48,
                        data: { kind: to.kind, summary: "", refers: to.id } });
                }
                const [a, b] = r.cardinality.split(":") as [string, string];
                wires.push({ from: e.id, to: id, y: header + index * rowHeight + rowHeight / 2, port: b,
                    edge: { from: e.id, to: id, fromRow: index, style: "fk", status: r.status, data: { points: [], ends: [a, b], evidence: r.evidence,
                        cards: id === to.id ? [] : [to.id], label: e.label + "." + r.path + " → " + to.label + " · " + r.cardinality + " · " + short(r.evidence) } } });
            }
        }
        const list = [...nodes.values()];
        const connected = new Set(wires.flatMap(w => [w.from, w.to]));
        const loose = list.filter(n => !connected.has(n.id)), joined = list.filter(n => connected.has(n.id));
        const placed = joined.length ? arrange(joined, wires, 1.6) : undefined;
        for (const n of joined) Object.assign(n, { x: placed!.at.get(n.id)!.x, y: placed!.at.get(n.id)!.y });
        wires.forEach((w, i) => w.edge.data!.points = placed!.paths[i]);
        let width = placed?.width ?? 0, height = placed?.height ?? 0;
        if (loose.length) {
            const below = pack(loose, joined.length ? width / Math.max(300, height / 2) : aspect, 26);
            const top = height ? height + 40 : 0;
            for (const n of loose) { n.x = below.at.get(n)!.x; n.y = below.at.get(n)!.y + top; }
            width = Math.max(width, below.width);
            height = top + below.height;
        }
        const noun = entities[0].kind === "Table" ? "table" : entities[0].kind === "Key" ? "key" : "collection";
        const listed = keys.reduce((n, key) => n + 1 + model.copies(key).length, 0);
        frame(label || shown || unknownStore, counted(listed, noun),
            list, wires.map(w => w.edge), width, height, shown);
    }
    const enums = enumsOf(model, store);
    if (enums.length) {
        const nodes: SceneNode[] = enums.sort(([a], [b]) => a.localeCompare(b)).map(([name, { values, status }]) => {
            const shown = values.length > 9 && status === "same" ? values.slice(0, 8) : values;
            const rows: Row[] = shown.map(v => ({ text: v.text, status: v.status, data: {} }));
            if (shown.length < values.length) rows.push({ text: "+ " + (values.length - shown.length) + " more", status: "same",
                data: { kind: "more", hint: values.map(v => v.text).join(" | ") } });
            return { id: "e:" + name, kind: "enum", label: name, rows, status, x: 0, y: 0, w: 252, h: heightOf(rows.length),
                data: { kind: "Enum", summary: counted(values.length, "value") } };
        });
        const inner = pack(nodes, aspect * 1.5, 22);
        for (const n of nodes) Object.assign(n, inner.at.get(n));
        frame("Enums", counted(nodes.length, "type"), nodes, [], inner.width, inner.height);
    }
    const placed = pack(parts, aspect, 44);
    for (const part of parts) {
        const { x, y } = placed.at.get(part)!;
        Object.assign(part.area, { x: x + 24, y: y + 24 });
        for (const n of part.nodes) { n.x += x + 24 + pad; n.y += y + 24 + title; }
        for (const e of part.edges) e.data!.points = e.data!.points.map(([px, py]) => [px + x + 24 + pad, py + y + 24 + title]);
    }
    const scene = finish(parts.flatMap(p => p.nodes), parts.flatMap(p => p.edges), [], "");
    const listed = [...model.entities.values()].filter(e => e.kind !== "Embedded" && e.label !== unknownKeys && e.store === store).length;
    const noun = entities[0]?.kind === "Key" ? "key pattern" : "entity";
    return { ...scene, width: scene.nodes.length ? placed.width + 48 : 0, height: scene.nodes.length ? placed.height + 48 : 0,
        data: { areas, inferred, embedded, counts: [listed && counted(listed, noun).replace("entitys", "entities"),
            total && counted(total, "reference"), areas.length > 1 && counted(areas.length, "area")].filter(Boolean).join(" · ") },
        navigation: { at: { data: "db:" + store }, trail: [...trail, { label: store, at: { data: "db:" + store } }], pages: 1, total: entities.length } };
}

function callerRow(link: DataModel["links"][number], other: Entity): Row {
    return { text: link.fields?.join(", ") || "(join table)", status: link.status, target: targetOf(other),
        value: link.cardinality + (link.evidence === "name" ? " · by name" : ""), data: {} };
}

/** Everything one entity declares, next to what it contains and who points at it. */
function schema(model: DataModel, e: Entity, size: CanvasSize, number: number | undefined, root: Navigation["trail"]): Scene {
    const rows: Row[] = e.fields.map(f => {
        const row = fieldRow(model, f, 0, true), link = model.linkOf(e.key, f.name);
        if (!link) return row;
        const to = model.entities.get(link.to)!;
        return { ...row, target: targetOf(to), data: { ...row.data, link: { label: to.label, card: "doc:" + to.id, cardinality: link.cardinality,
            evidence: link.evidence, embedded: link.kind === "embedded" } } };
    });
    for (const i of e.indexes) rows.push({ text: "Index", value: i.text, status: i.status, data: { kind: "index" } });
    for (const { entity, extra } of model.copies(e.key)) rows.push({ text: entity.label, value: entity.model ?? entity.kind,
        note: extra ? "+" + counted(extra, "field") : "same fields", status: entity.status, target: targetOf(entity), data: { kind: "copy" } });
    for (const a of e.accesses) rows.push({ text: a.operation, value: a.file + ":" + a.line, status: "same", file: a.file, line: a.line,
        data: { kind: "access" } });
    if (!rows.length) rows.push({ text: "No static fields or accesses found", status: "same", data: {} });
    const capacity = fieldCapacity(size);
    const nav = page(targetOf(e), rows.length, capacity, [...root, { label: e.label, at: targetOf(e) }]);
    nav.at.page = Math.min(Math.max(0, number ?? 0), nav.pages - 1);
    const start = nav.at.page * capacity, visible = rows.slice(start, start + capacity);

    const main: SceneNode = { id: e.id, kind: "table", label: e.label, technology: e.store === unknownStore ? undefined : e.store,
        rows: visible, x: 0, y: 0, w: 560, h: heightOf(visible.length), status: e.status, file: e.file, line: e.line,
        data: { kind: e.kind, subtitle: subtitle(e), summary: summary(e), store: e.store, open: true } };
    const nodes = new Map([[e.id, main]]), wires: (Wire & { edge: SceneEdge })[] = [];
    const card = (other: Entity, preview: number) => {
        if (nodes.has(other.id)) return;
        const fields: Row[] = other.fields.slice(0, preview).map(f => ({ ...fieldRow(model, f), target: targetOf(other) }));
        if (preview && other.fields.length > preview) {
            fields.push({ text: "+ " + counted(other.fields.length - preview, "more field"), status: "same", target: targetOf(other), data: { kind: "more" } });
        }
        nodes.set(other.id, { id: other.id, kind: "table", label: other.label, status: other.status, rows: fields, target: targetOf(other),
            file: other.file, line: other.line, technology: other.store === unknownStore ? undefined : other.store,
            x: 0, y: 0, w: 320, h: heightOf(fields.length), data: { kind: other.kind, subtitle: subtitle(other), summary: summary(other), store: other.store } });
    };
    const wire = (from: string, to: string, y: number, cardinality: string, evidence: Evidence, status: Status, label: string, embedded = false, fromRow?: number) => {
        const [a, b] = cardinality.split(":") as [string, string];
        wires.push({ from, to, y, port: b + embedded, edge: { from, to, fromRow, status, style: "fk",
            data: { points: [], ends: [a, b], evidence, embedded, cards: [], label: label + " · " + cardinality + " · " + (embedded ? "Stored inside" : short(evidence)) } } });
    };
    // A source file opened beside the map leaves room for one readable card.
    const narrow = size.width < 640;
    if (!narrow) for (const [index, row] of visible.entries()) {
        const link = row.data?.link && model.linkOf(e.key, row.text);
        if (!link) continue;
        const other = model.entities.get(link.to)!;
        card(other, link.kind === "embedded" ? 6 : 0);
        wire(e.id, other.id, header + index * rowHeight + rowHeight / 2, link.cardinality, link.evidence, link.status,
            e.label + "." + row.text + " → " + other.label, link.kind === "embedded", index);
    }
    // Who points here, once per entity. Archives repeat their original.
    const incoming = new Map<string, typeof model.links>();
    for (const link of model.links) {
        if (link.to !== e.key || link.from === e.key || model.root(link.from) !== link.from) continue;
        incoming.set(link.from, [...incoming.get(link.from) ?? [], link]);
    }
    const from = (link: typeof model.links[number]) => link.fields?.join(", ") || "(join table)";
    const join = (id: string, row: number, link: typeof model.links[number], other: Entity) =>
        wire(id, e.id, header + row * rowHeight + rowHeight / 2, link.cardinality, link.evidence, link.status,
            other.label + "." + from(link) + " → " + e.label, link.kind === "embedded", row);
    if (!narrow && incoming.size <= 6) for (const [key, list] of incoming) {
        const other = model.entities.get(key)!;
        if (nodes.has(other.id)) {
            // Both reference each other: the card is there already.
            const node = nodes.get(other.id)!, first = node.rows!.length;
            node.rows!.push(...list.map(link => callerRow(link, other)));
            node.h = heightOf(node.rows!.length);
            list.forEach((link, i) => join(other.id, first + i, link, other));
            continue;
        }
        card(other, 0);
        const node = nodes.get(other.id)!;
        node.rows = list.map(link => callerRow(link, other));
        node.h = heightOf(node.rows.length);
        list.forEach((link, i) => join(other.id, i, link, other));
    } else if (!narrow) {
        // Something everybody references reads better as a list than as dozens of cards.
        const callers = [...incoming].flatMap(([key, list]) => list.map(link => ({ link, other: model.entities.get(key)! })))
            .sort((a, b) => a.other.label.localeCompare(b.other.label) || from(a.link).localeCompare(from(b.link)));
        const shown = callers.slice(0, Math.max(10, capacity)), id = "by:" + e.id;
        const hidden = callers.length - shown.length;
        const fields: Row[] = shown.map(({ link, other }) => ({ ...callerRow(link, other), text: other.label + "." + from(link) }));
        if (hidden) fields.push({ text: "+ " + hidden + " more", status: "same",
            data: { kind: "more", hint: callers.slice(shown.length).map(c => c.other.label + "." + from(c.link)).join("\n") } });
        nodes.set(id, { id, kind: "table", label: "Referenced by", status: "same", rows: fields, x: 0, y: 0, w: cardWidth, h: heightOf(fields.length),
            data: { kind: "", subtitle: "", summary: counted(incoming.size, e.kind === "Table" ? "table" : "collection") } });
        shown.forEach(({ link, other }, i) => join(id, i, link, other));
    }
    const list = [...nodes.values()], placed = arrange(list, wires, 1.6);
    for (const n of list) { const p = placed.at.get(n.id)!; n.x = p.x + 24; n.y = p.y + 24; }
    const edges = wires.map((w, i) => ({ ...w.edge, data: { ...w.edge.data!, points: placed.paths[i].map(([x, y]) => [x + 24, y + 24] as Point) } }));
    return { ...finish(list, edges, [], ""), width: placed.width + 48, height: placed.height + 48, navigation: nav,
        data: { areas: [], inferred: edges.some(x => x.data.evidence === "name"), embedded: edges.some(x => x.data.embedded),
            counts: [summary(e), incoming.size && "referenced by " + incoming.size]
                .filter(Boolean).join(" · ") } };
}
