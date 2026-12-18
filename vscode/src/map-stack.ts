// The architecture on one board: components inside the containers that run
// them, the databases and proxies around them, and what connects them all.
// Positions fit the detailed cards. How much a card shows depends on the zoom.

import type { Row, Scene, SceneEdge, SceneGroup, SceneNode, Status } from "./map-layout";
import { arrange, Wire } from "./map-data-layout";
import { CanvasSize, combine, count, finish, tile } from "./map-grid";
import { containers as isContainer, Entry, Infrastructure } from "./map-infrastructure";
import type { Relations } from "./map-relations";
import { arrangeComponents, layer } from "./map-topology";

/** A container, or several that run the same thing, with what is inside. */
export interface Unit {
    key: string;
    component?: string;
    containers: Entry[];
    /** Dockerfiles that build the image. */
    builds: Entry[];
    /** Kubernetes Services and Ingresses in front of the containers. */
    access: Entry[];
    product?: string;
    role?: string;
}
export interface Units { list: Unit[]; of: Map<string, Unit[]>; rest: Entry[] }

const card = { w: 300, head: 64, row: 24 }, frame = { side: 8, gap: 6, chip: 42 };
const shownContainers = 8, shownUnits = 72;
const plain = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, "");
const unique = <T>(list: T[], key: (item: T) => string) => [...new Map(list.map(item => [key(item), item])).values()];

/** Groups declarations that are about one thing. Builds and images decide.
 * A name only joins two declarations that nothing else explains. */
export function units(entries: Map<string, Entry>): Units {
    const list = new Map<string, Unit>(), of = new Map<string, Unit[]>();
    const unit = (key: string, component?: string) => {
        if (!list.has(key)) list.set(key, { key, component, containers: [], builds: [], access: [] });
        return list.get(key)!;
    };
    const assign = (entry: Entry, to: Unit, part: "containers" | "builds" | "access") => {
        to[part].push(entry);
        of.set(entry.id, [...of.get(entry.id) ?? [], to]);
    };
    const owner = (e: Entry) => e.resource.runs?.component;
    const targets = (e: Entry, relations: string[]) => e.adjacent.filter(l => l.from === e.id && relations.includes(l.relation)).map(l => l.to);
    const all = [...entries.values()];
    for (const e of all) if (e.resource.technology === "Docker") {
        const component = owner(e);
        assign(e, unit(component === undefined ? "file:" + e.id : "component:" + component, component), "builds");
    }
    const unexplained: Entry[] = [];
    for (const e of all) if (isContainer(e.resource)) {
        const component = owner(e);
        if (component !== undefined) { assign(e, unit("component:" + component, component), "containers"); continue; }
        const built = new Set(targets(e, ["build", "image"]).flatMap(id => of.get(id) ?? []));
        for (const u of built) assign(e, u, "containers");
        if (!built.size) unexplained.push(e);
    }
    const named = new Map<string, Unit>();
    for (const u of list.values()) if (u.component === undefined) for (const e of u.containers) named.set(plain(e.resource.name), u);
    for (const e of unexplained) {
        const name = plain(e.resource.name);
        assign(e, named.get(name) ?? unit("name:" + name), "containers");
    }
    const behind = (ids: string[]) => new Set(ids.flatMap(id => of.get(id) ?? []));
    for (const e of all) if (e.resource.kind === "Service" && e.resource.technology === "Kubernetes") {
        const found = behind(targets(e, ["selector"]));
        if (found.size === 1) assign(e, [...found][0], "access");
    }
    for (const e of all) if (e.resource.kind === "Ingress") {
        const found = behind(targets(e, ["backend"]));
        if (found.size === 1) assign(e, [...found][0], "access");
        else if (found.size) {
            const gateway = unit("ingress:" + e.id);
            gateway.role = "proxy";
            gateway.product = "Ingress";
            assign(e, gateway, "containers");
        }
    }
    for (const u of list.values()) {
        const known = [...u.containers, ...u.builds].map(e => e.resource);
        u.role ??= known.find(r => r.role)?.role;
        u.product ??= (known.find(r => r.role && r.product) ?? known.find(r => r.product))?.product;
    }
    return { list: [...list.values()], of, rest: all.filter(e => !of.has(e.id)) };
}

/** One header per container. Files for several environments declare it again. */
function headers(unit: Unit, names: string[]) {
    const groups = new Map<string, Entry[]>();
    for (const e of unit.containers) {
        const key = e.resource.technology + " " + plain(e.resource.name);
        groups.set(key, [...groups.get(key) ?? [], e]);
    }
    const own = new Set(names.map(plain));
    const rank = (list: Entry[]) => (list[0].resource.technology === "Kubernetes" ? -1000 : 0) + (own.has(plain(list[0].resource.name)) ? 100 : 0)
        + list.flatMap(e => e.adjacent.filter(l => l.to === e.id && l.relation === "depends_on")).length;
    return [...groups.values()].sort((a, b) => rank(b) - rank(a));
}

const kindOf = (r: Entry["resource"]) => r.kind === "Chart" ? "Helm chart" : r.technology === "Compose" ? "Compose" : r.kind;
function summary(list: Entry[], access: Entry[]) {
    const resources = list.map(e => e.resource), own = access.filter(e => e.resource.technology === resources[0].technology).map(e => e.resource);
    const ports = [...new Set([...resources, ...own].flatMap(r => r.ports ?? []))];
    const images = [...new Set(resources.flatMap(r => r.images ?? []))];
    const replicas = resources.find(r => r.replicas !== undefined)?.replicas;
    return { ports, detail: [kindOf(resources[0]), images.length > 1 ? count(images.length, "image") : images[0], replicas !== undefined && count(replicas, "replica"),
        ...new Set(own.map(r => r.kind)), resources.length > 1 && count(resources.length, "declaration")].filter(Boolean).join(" · ") };
}

const same = (row: Omit<Row, "status">): Row => ({ ...row, status: "same" });

function builds(unit: Unit): Row[] {
    const jobs = unique(unit.builds.flatMap(e => e.resource.builds ?? []), j => j.file + " " + (j.name ?? j.line));
    return [...unit.builds.slice(0, 2).map(e => same({ text: "Dockerfile", value: e.resource.file, file: e.resource.file, line: e.resource.line })),
        ...jobs.slice(0, 2).map(j => same({ text: "Built by", value: j.name || "Pipeline job", note: j.file, file: j.file, line: j.line }))];
}

interface Box { node: SceneNode; chips: SceneNode[]; group?: SceneGroup; layer: number; w: number; h: number; unit?: Unit; seats?: [string, string][] }

/** Puts a card in its container. Coordinates are relative to the frame. */
function enclose(node: SceneNode, unit: Unit, infra: Infrastructure, level: number): Box {
    const group: SceneGroup = { id: "container:" + (unit.component ?? unit.key), label: node.label, member: node.id, deployment: true,
        status: [...unit.containers, ...unit.builds].map(e => e.status).reduce(combine), x: 0, y: 0, w: card.w + 2 * frame.side, h: 0,
        candidate: unit.component !== undefined && [...unit.containers, ...unit.builds].every(e => e.resource.runs?.candidate) || undefined };
    const seats: [string, string][] = [];
    const chip = (list: Entry[], label: string, detail: string, stack?: string): SceneNode => {
        const r = list[0].resource;
        // A chart can run the images of several cards. Each one shows it.
        const id = infra.units.of.get(list[0].id)!.length > 1 ? list[0].id + "\n" + unit.key : list[0].id;
        for (const e of list) seats.push([e.id, id]);
        return { ...tile(id, "file", label, list.map(e => e.status).reduce(combine)), chip: group.id,
            technology: r.technology === "Kubernetes" ? "Kubernetes" : "Docker", role: r.technology === "Docker" ? "Dockerfile" : kindOf(r),
            badge: stack, detail, file: r.file, line: r.line, target: { infra: infra.boardOf(r), item: list[0].id } };
    };
    const lists = headers(unit, [node.label, unit.component?.split("/").at(-1) ?? "", unit.product ?? ""]);
    const visible = lists.length > shownContainers ? lists.slice(0, shownContainers - 1) : lists;
    const chips = visible.map(list => {
        const { ports, detail } = summary(list, unit.access);
        return chip(list, list[0].resource.name, detail, ports.length > 2 ? count(ports.length, "port") : ports.join(", "));
    });
    if (visible.length < lists.length) {
        const rest = lists.slice(visible.length);
        chips.push(chip(rest[0], count(rest.length, "more container"), rest.map(list => list[0].resource.name).join(", ")));
        for (const e of rest.slice(1).flat()) seats.push([e.id, chips.at(-1)!.id]);
    }
    // An image that no manifest runs. The pipeline may deploy it elsewhere.
    if (!chips.length) chips.push(chip(unit.builds, "Dockerfile", unit.builds.map(e => e.resource.file).join(", ")));
    let y = frame.gap;
    for (const item of chips) {
        Object.assign(item, { x: frame.side - 2, y, w: card.w + 4, h: frame.chip });
        y += frame.chip + 2;
    }
    Object.assign(node, { x: frame.side, y: y + 2 });
    group.h = node.y + node.h + frame.side;
    return { node, chips, group, layer: level, w: group.w, h: group.h, unit, seats };
}

type Board = ReturnType<Infrastructure["boardOf"]>;
function kinds(entries: Entry[]) {
    const found = new Map<string, number>();
    for (const e of entries) found.set(e.resource.kind, (found.get(e.resource.kind) ?? 0) + 1);
    return [...found].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([kind, n]) => count(n, kind)).join(" · ");
}
/** The way to every declaration of a board. */
const gate = (board: Board, infra: Infrastructure, detail: string): SceneNode => ({ ...tile("infra:" + board, "module", infra.labels[board],
    infra.status(board)), technology: board === "kubernetes" ? "Kubernetes" : "Docker", detail, target: { infra: board } });

/** A single application shows its own parts. Its container goes around them. */
export function wrap(scene: Scene, size: CanvasSize, infra: Infrastructure): Scene {
    const inner = arrangeComponents(scene, size), { list, rest } = infra.units;
    infra.place(new Map());
    const own = list.filter(u => u.component !== undefined), unit = own.length === 1 && list.length === 1 ? own[0] : undefined;
    const nodes: SceneNode[] = [], groups = [...inner.groups], shift = unit ? { x: 12, y: 52 } : { x: 0, y: 0 };
    let bottom = inner.height;
    if (unit) {
        const id = "container:" + unit.component, w = Math.max(inner.width, 260);
        const { chips, group } = enclose({ ...tile("", "package", "", "same"), w: 0, h: 0 }, unit, infra, 0);
        const each = Math.min(280, (w - 12) / chips.length);
        chips.forEach((chip, i) => nodes.push({ ...chip, detail: chip.badge || chip.detail, badge: undefined, chip: id, x: 18 + i * each, y: 17, w: each - 6, h: 24 }));
        groups.push({ ...group!, id, member: undefined, x: 12, y: 12, w, h: inner.height + 34 });
        bottom += 58;
    }
    const left = unit ? rest : [...infra.entries.values()];
    let x = 20;
    for (const board of infra.boardNames()) {
        const entries = left.filter(e => infra.boardOf(e.resource) === board);
        if (!entries.length) continue;
        nodes.push({ ...gate(board, infra, kinds(entries)), x, y: bottom + 12, w: 260 });
        x += 284;
    }
    const move = <T extends { x: number; y: number }>(item: T) => ({ ...item, x: item.x + shift.x, y: item.y + shift.y });
    const moved = inner.nodes.map(move);
    return { ...finish([...nodes, ...moved], inner.edges, groups.map(g => inner.groups.includes(g) ? move(g) : g), inner.empty ?? ""),
        bands: inner.bands?.map(move), navigation: scene.navigation };
}

const height = (rows: Row[]) => card.head + (rows.length ? rows.length * card.row + 10 : 2);
/** From right to left, so that requests and references read left to right. */
const titles = ["External", "Data", "Services", "Gateways", "Clients"];
const styles: SceneEdge["style"][] = ["http", "db", "dep", "nav", "call", "candidate", "infra"];

export function stack(scene: Scene, size: CanvasSize, infra: Infrastructure, relations: Relations, filter: string): Scene {
    if (scene.nodes.length && !scene.nodes.some(n => n.kind === "package" || n.target?.cluster !== undefined)) return wrap(scene, size, infra);
    const nav = scene.navigation!, { list, of, rest } = infra.units;
    const partial = nav.pages > 1 || scene.nodes.some(n => n.target?.cluster !== undefined);
    const owned = new Map(list.filter(u => u.component !== undefined).map(u => [u.component!, u]));
    const boxes = new Map<string, Box>(), place = new Map<Unit, string>(), stores = new Map<string, Unit[]>();
    const linked = new Set(scene.edges.flatMap(e => [e.from, e.to]));
    const add = (box: Box) => {
        boxes.set(box.node.id, box);
        if (!box.unit) return;
        place.set(box.unit, box.node.id);
        const { role, product } = box.unit;
        if (role === "database" && product) stores.set(product, [...stores.get(product) ?? [], box.unit]);
    };

    for (const source of scene.nodes) {
        if (source.id === "db") continue;
        const pkg = source.kind === "package" ? source.target?.pkg : undefined, unit = pkg === undefined ? undefined : owned.get(pkg);
        const node = { ...source, w: card.w };
        let level = source.root ? layer(source) === 0 ? 4 : 0 : { 0: 4, 1: 2, 2: 1 }[layer(source)] ?? -1;
        if (pkg !== undefined) {
            node.rows = relations.areas.summary(pkg, 4);
            if (!unit && node.technology === "Docker") node.technology = infra.technology(pkg);
            if (unit) {
                node.rows.push(...builds(unit));
                // The frame already says Docker. Show what runs inside it.
                const configured = level < 0 && unit.role && unit.product;
                if (configured || node.technology === "Docker" || node.technology === "Kubernetes") node.technology =
                    configured ? unit.product : infra.technology(pkg) ?? unit.product;
                if (level < 0) level = unit.role === "database" || unit.role === "broker" ? 1 : unit.role === "proxy" ? 3 : 2;
                if (configured) node.role = unit.role;
            }
        }
        if (level < 0 && linked.has(source.id)) level = 2;
        node.h = height(node.rows ?? []);
        add(unit ? enclose(node, unit, infra, level) : { node, chips: [], layer: level, w: node.w, h: node.h });
    }

    // Containers without a component of the project inside: databases,
    // proxies, tools and applications that come from somewhere else.
    const weight = (u: Unit) => u.containers.reduce((n, e) => n + e.adjacent.filter(l => l.relation === "depends_on").length, u.containers.length ? 1 : 0);
    const others = partial ? [] : list.filter(u => u.component === undefined).sort((a, b) => weight(b) - weight(a));
    const hidden = new Map<Board, number>();
    for (const u of others.slice(shownUnits)) {
        const board = infra.boardOf((u.containers[0] ?? u.builds[0]).resource);
        hidden.set(board, (hidden.get(board) ?? 0) + 1);
    }
    for (const u of others.slice(0, shownUnits)) {
        const main = headers(u, [])[0]?.[0] ?? u.builds[0], r = main.resource;
        const folder = r.file.split("/").at(-2);
        const label = u.product ?? (u.containers.length ? r.name : folder ?? r.file);
        const rows = [...u.role === "database" && relations.uses(label) ? [same({ text: "Data", value: "Open the schema", target: { data: "db:" + label } })] : [],
            ...builds(u), ...u.builds.length ? [] : unique(u.containers, e => e.resource.file).slice(0, 3)
                .map(e => same({ text: "Declared in", value: e.resource.file, file: e.resource.file, line: e.resource.line }))];
        const node: SceneNode = { ...tile("unit:" + main.id, "module", label, main.status), w: card.w, h: height(rows), rows,
            technology: u.product, role: u.role ?? (u.containers.length ? "service" : "image"),
            detail: u.product && r.images?.length ? r.images.at(-1) : u.builds.length ? "Built in this project" : r.kind === "Ingress" ? r.namespace : "External image",
            file: r.file, line: r.line, target: { infra: infra.boardOf(r), item: main.id } };
        add(enclose(node, u, infra, u.role === "database" || u.role === "broker" ? 1 : u.role === "proxy" ? 3 : 2));
    }

    // Join the database that the code uses with the container that runs it.
    const edges: SceneEdge[] = [], wires: Wire[] = [], joined = new Map<string, SceneEdge>();
    const connect = (edge: SceneEdge, y?: number) => {
        const from = boxes.get(edge.from), to = boxes.get(edge.to);
        if (!from || !to || from === to) return;
        const key = JSON.stringify([edge.from, edge.to, edge.style, edge.candidateKind]), previous = joined.get(key);
        if (previous) {
            previous.count = (previous.count ?? 1) + (edge.count ?? 1);
            previous.status = combine(previous.status, edge.status);
            return;
        }
        joined.set(key, edge);
        edges.push(edge);
        wires.push({ from: edge.from, to: edge.to, y: y ?? from.node.y + 32, port: edge.style });
    };
    for (const box of boxes.values()) if (!box.group) { box.node.x = 0; box.node.y = 0; }
    const depends = new Map<Unit, Set<Unit>>();
    for (const u of list) for (const e of u.containers) for (const l of e.adjacent) {
        if (l.from !== e.id || l.relation !== "depends_on" && l.relation !== "backend") continue;
        for (const target of of.get(l.to) ?? []) if (target !== u) depends.set(u, (depends.get(u) ?? new Set()).add(target));
    }
    const locate = (store: string, from: string, status: Status) => {
        const known = stores.get(store) ?? [], unit = boxes.get(from)?.unit;
        const near = known.length > 1 && unit ? known.filter(u => depends.get(unit)?.has(u)) : known;
        if (near.length === 1) return place.get(near[0])!;
        const id = "db:" + store;
        if (!boxes.has(id)) add({ node: { ...tile(id, "database", store, status), w: card.w, h: height([]), technology: store, role: "database",
            detail: known.length ? "Several containers match" : "Used by the code", target: { data: id } }, chips: [], layer: 1, w: card.w, h: height([]) });
        return id;
    };
    for (const edge of scene.edges) {
        if (edge.to !== "db") { connect({ ...edge }); continue; }
        const used = relations.storesOf(edge.from);
        for (const store of used) connect({ ...edge, to: locate(store, edge.from, edge.status) });
        if (!used.length) {
            const generic = scene.nodes.find(n => n.id === "db");
            if (generic && !boxes.has("db")) add({ node: { ...generic, w: card.w, h: height([]) }, chips: [], layer: 1, w: card.w, h: height([]) });
            connect({ ...edge });
        }
    }
    // What a container waits for, unless the code already shows the same link.
    if (!filter) for (const box of [...boxes.values()]) for (const e of box.unit?.containers ?? []) for (const l of e.adjacent) {
        if (l.from !== e.id || l.relation !== "depends_on" && l.relation !== "backend") continue;
        for (const target of of.get(l.to) ?? []) {
            const to = place.get(target);
            if (!to || edges.some(x => x.style !== "infra" && x.from === box.node.id && x.to === to)) continue;
            const chip = box.chips.find(c => plain(c.label) === plain(e.resource.name)) ?? box.chips[0];
            connect({ from: box.node.id, to, style: "infra", status: l.status, candidateKind: l.candidate ? "route" : undefined }, chip.y + frame.chip / 2);
        }
    }

    // Everything on the board has a place by role. What has neither a role
    // nor a connection goes below, with the resources that only configure.
    const connected = new Set(edges.flatMap(e => [e.from, e.to]));
    for (const box of boxes.values()) if (box.unit && box.unit.component === undefined && box.layer > 1 && !connected.has(box.node.id)) box.layer = -1;
    const main = [...boxes.values()].filter(b => b.layer >= 0), below = [...boxes.values()].filter(b => b.layer < 0);
    for (const board of infra.boardNames()) {
        const entries = rest.filter(e => infra.boardOf(e.resource) === board);
        if (!entries.length) continue;
        // The folder that holds these manifests already has a card.
        const own = below.find(b => {
            const files = relations.filesOf(b.node.id);
            return (b.node.role === "infrastructure" || files.every(f => infra.activity(f).length)) && entries.every(e => files.includes(e.resource.file));
        });
        const detail = kinds(entries);
        if (own && !hidden.get(board)) {
            own.node.detail = detail;
            own.node.technology = infra.labels[board];
            own.node.role = "infrastructure";
            own.node.rows = [...own.node.rows ?? [], same({ text: "Resources", value: infra.labels[board], target: { infra: board } })];
            own.h = own.node.h = height(own.node.rows);
        } else hidden.set(board, hidden.get(board) ?? 0);
        if (hidden.has(board)) portal(board, [hidden.get(board) && count(hidden.get(board)!, "more container"), detail].filter(Boolean).join(" · "));
    }
    function portal(board: Board, detail: string) {
        below.push({ node: { ...gate(board, infra, detail), w: card.w, h: height([]) }, chips: [], layer: -1, w: card.w, h: height([]) });
    }
    for (const board of hidden.keys()) if (!below.some(b => b.node.id === "infra:" + board)) portal(board, count(hidden.get(board)!, "more container"));
    if (partial) for (const board of infra.boardNames()) if (!below.some(b => b.node.id === "infra:" + board)) portal(board, "All declarations");

    below.sort((a, b) => b.h - a.h);
    const step = card.w + 2 * frame.side + 24, layers = new Map(main.map(b => [b.node.id, b.layer]));
    /** Rows for what has no place by role, as wide as the board above. */
    const strip = (width: number) => {
        const columns = Math.max(1, Math.min(below.length, Math.floor((Math.max(width, size.width) + 24) / step))), rows: Box[][] = [];
        for (let i = 0; i < below.length; i += columns) rows.push(below.slice(i, i + columns));
        return { columns, rows, height: rows.reduce((sum, row) => sum + Math.max(...row.map(b => b.h)) + 24, 0) };
    };
    // Routing decides how much room the lines need, so compare a few shapes
    // and keep the one that fits the panel at the largest scale.
    const fit = (a: ReturnType<typeof arrange>) => {
        const extra = strip(a.width);
        return Math.min(size.width / (Math.max(a.width, extra.columns * step) + 70), size.height / (a.height + extra.height + (below.length ? 190 : 110)));
    };
    const aspect = size.width / Math.max(1, size.height);
    const placed = [.6, .9, 1.3, 1.8, 2.5, 3.5].map(ratio => arrange(main.map(b => ({ id: b.node.id, w: b.w, h: b.h })), wires, aspect * ratio, layers))
        .reduce((a, b) => fit(b) > fit(a) * 1.01 ? b : a);
    const top = 64, left = 34, nodes: SceneNode[] = [], groups: SceneGroup[] = [], bands: NonNullable<Scene["bands"]> = [];
    const put = (box: Box, x: number, y: number) => {
        if (box.group) groups.push({ ...box.group, x, y });
        for (const n of [...box.chips, box.node]) nodes.push({ ...n, x: x + n.x, y: y + n.y });
    };
    for (const box of main) {
        const { x, y } = placed.at.get(box.node.id)!;
        put(box, left + x, top + y);
    }
    for (const [level, label] of titles.entries()) {
        const own = main.filter(b => b.layer === level);
        if (!own.length) continue;
        const x = Math.min(...own.map(b => placed.at.get(b.node.id)!.x)), right = Math.max(...own.map(b => placed.at.get(b.node.id)!.x + b.w));
        bands.push({ label, x: left + x - 14, y: 20, w: right - x + 28, h: placed.height + 60 });
    }
    let bottom = main.length ? top + placed.height + 20 : 20;
    if (below.length) {
        const { columns, rows } = strip(placed.width), start = bottom + (main.length ? 34 : 0);
        let y = start + 40;
        for (const row of rows) {
            row.forEach((box, j) => put(box, left + j * step, y));
            y += Math.max(...row.map(b => b.h)) + 24;
        }
        bands.push({ label: "No detected connections", x: left - 14, y: start, w: columns * step - 24 + 28, h: y - start - 8 });
        bottom = y;
    }
    edges.forEach((edge, i) => { edge.points = placed.paths[i].map(([x, y]) => [left + x, top + y]); });
    infra.place(place, [...boxes.values()].flatMap(b => b.seats ?? []));
    const result = finish(nodes, edges, groups, scene.empty ?? "No modules found.");
    return { ...result, width: Math.max(result.width, ...bands.map(b => b.x + (b.w ?? 0) + 20)), height: Math.max(result.height, bottom), bands,
        stack: { kinds: styles.filter(style => edges.some(e => e.style === style)) },
        navigation: partial ? nav : { ...nav, total: boxes.size, links: edges.length } };
}
