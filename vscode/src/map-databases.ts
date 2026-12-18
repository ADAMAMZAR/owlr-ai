// The first screen of the data view: one card per database the project uses.
// Choosing one opens its board, or its evidence when nothing describes a schema.

import { CanvasSize, count as counted, finish } from "./map-grid";
import { DataModel, Entity, unknownKeys, unknownStore } from "./map-data-model";
import type { MapModel, Navigation, Scene, SceneNode, Status } from "./map-layout";

const relational = "Relational database", documents = "Document database", keyValue = "Key-value store", wide = "Wide-column store",
    search = "Search engine", vector = "Vector database";
const kinds: Record<string, string> = {
    PostgreSQL: relational, MySQL: relational, MariaDB: relational, SQLite: relational, "SQL Server": relational, Oracle: relational,
    CockroachDB: relational, Supabase: relational, MongoDB: documents, Firestore: documents, CouchDB: documents, Couchbase: documents,
    Redis: keyValue, Valkey: keyValue, Memcached: keyValue, DynamoDB: "Key-value and document database", Cassandra: wide, ScyllaDB: wide,
    Elasticsearch: search, OpenSearch: search, Neo4j: "Graph database", InfluxDB: "Time series database",
    ClickHouse: "Analytical database", DuckDB: "Analytical database", Qdrant: vector, Milvus: vector, [unknownStore]: "Database not identified"
};
const sources: Record<string, string> = { prisma: "Prisma", typeorm: "TypeORM", mongoose: "Mongoose", sqlalchemy: "SQLAlchemy",
    sqlmodel: "SQLModel", cqlengine: "cqlengine", cql: "CQL", sql: "SQL", codegraph: "CodeGraph" };
export const evidenceLabels = { dependency: "Dependency", client: "Client constructor", schema: "Table declaration", factory: "Client factory call",
    url: "Connection URL", service: "Container" };
/** Libraries that older snapshots list where a database is expected. */
const mapper = /prisma|typeorm|sequelize|mongoose|drizzle|knex/i;

interface Usage { files: Set<string>; facts: Set<keyof typeof evidenceLabels>; sources: Set<string>; signature: string[] }

function usage(model?: MapModel) {
    const found = new Map<string, Usage>();
    const of = (store: string) => {
        if (!found.has(store)) found.set(store, { files: new Set(), facts: new Set(), sources: new Set(), signature: [] });
        return found.get(store)!;
    };
    for (const table of Object.values(model?.tables ?? {})) of(table.store ?? unknownStore).sources.add(sources[table.source] ?? table.source);
    if (Object.keys(model?.documentModels ?? {}).length) of("MongoDB").sources.add("Python models");
    for (const key of model?.keySpaces ?? []) for (const a of key.accesses) of(key.store).files.add(a.file);
    for (const e of model?.stores ?? []) {
        const entry = of(e.store);
        entry.facts.add(e.kind);
        entry.signature.push(e.kind + " " + e.file);
    }
    const known = found.size > 0;
    for (const [file, names] of Object.entries(model?.resources ?? {})) for (const name of names) {
        if (known && mapper.test(name)) continue;
        of(name).files.add(file);
    }
    return found;
}

/** Databases a file belongs to, for the marks of an agent at work. */
export function databasesOf(model: MapModel, file: string): string[] {
    const found = new Set(model.resources?.[file] ?? []);
    for (const table of Object.values(model.tables ?? {})) if (table.file === file) found.add(table.store ?? unknownStore);
    for (const doc of Object.values(model.documentModels ?? {})) {
        if (doc.file === file || doc.accesses.some(a => a.file === file)) found.add("MongoDB");
    }
    for (const e of model.stores ?? []) if (e.file === file) found.add(e.store);
    for (const key of model.keySpaces ?? []) if (key.accesses.some(a => a.file === file)) found.add(key.store);
    return [...found];
}

export function databases(model: DataModel, after: MapModel, before: MapModel | undefined, trail: Navigation["trail"], size: CanvasSize): Scene {
    const now = usage(after), then = usage(before);
    const schema = new Map<string, Entity[]>();
    for (const e of model.entities.values()) schema.set(e.store, [...schema.get(e.store) ?? [], e]);
    const incoming = new Map<string, number>(), references = new Map<string, number>();
    for (const link of model.links) if (link.kind === "reference") incoming.set(link.to, (incoming.get(link.to) ?? 0) + 1);
    // The same count as on the board.
    for (const e of model.stored()) {
        const own = model.references(e.key).filter(r => model.entities.get(r.to)!.store === e.store).length;
        references.set(e.store, (references.get(e.store) ?? 0) + own);
    }
    const names = [...new Set([...schema.keys(), ...now.keys(), ...then.keys()])]
        .sort((a, b) => (schema.get(b)?.length ?? 0) - (schema.get(a)?.length ?? 0) || (a < b ? -1 : 1));
    const weight = (e: Entity) => e.kind !== "Key" ? incoming.get(e.key) ?? 0 : e.label.startsWith("{") ? -1 : e.accesses.length;
    const nodes: SceneNode[] = names.map(store => {
        const entities = schema.get(store) ?? [], stored = entities.filter(e => e.kind !== "Embedded" && e.label !== unknownKeys);
        const used = now.get(store) ?? then.get(store), facts = [...used?.facts ?? []];
        const noun = stored.some(e => e.kind === "Key") ? "key pattern" : stored.some(e => e.kind === "Collection" || e.kind === "Document")
            ? "collection" : "table";
        const links = references.get(store), files = used?.files.size;
        const changes = entities.filter(e => e.status !== "same").length;
        const evidence = (u?: Usage) => JSON.stringify([...new Set(u?.signature)].sort());
        const status: Status = !before ? "same" : !then.has(store) ? "added" : !now.has(store) ? "removed"
            : changes || evidence(now.get(store)) !== evidence(then.get(store)) ? "changed" : "same";
        const summary = stored.length ? [counted(stored.length, noun), links && counted(links, "reference")].filter(Boolean).join(" · ")
            : "No schema found";
        const about = [...used?.sources ?? [], ...facts.map(f => ({ client: "Client", factory: "Client", schema: "Schema file", url: "URL" } as Record<string, string>)[f]
            ?? evidenceLabels[f]), changes && changes + " changed"].filter(Boolean) as string[];
        return { id: "db:" + store, kind: "database", label: store, technology: store, detail: summary, status,
            target: entities.length ? { data: "db:" + store } : facts.length ? { data: "store:" + store } : undefined,
            file: !entities.length && !facts.length && files === 1 ? [...used!.files][0] : undefined,
            x: 0, y: 0, w: 384, h: 188,
            data: { kind: "Database", store, used: files ? counted(files, "file") : undefined, subtitle: kinds[store] ?? "Database", summary,
                // The ones everything else points to say the most about a schema.
                names: stored.sort((a, b) => weight(b) - weight(a) || b.fields.length - a.fields.length).slice(0, 12)
                    .map(e => e.label),
                about: [...new Set(about)].join(" · ") } };
    });
    const total = nodes.length, gap = 28, margin = 40;
    // As many columns as keep the cards largest in this panel.
    let columns = 1, best = 0;
    for (let n = 1; n <= Math.min(total, 4); n++) {
        const scale = Math.min(1.2, size.width / (2 * margin + n * (384 + gap) - gap), size.height / (2 * margin + Math.ceil(total / n) * (188 + gap) - gap));
        if (scale > best + .01) { best = scale; columns = n; }
    }
    nodes.forEach((n, i) => { n.x = margin + i % columns * (n.w + gap); n.y = margin + Math.floor(i / columns) * (n.h + gap); });
    return { ...finish(nodes, [], [], "No schema or database client references found."),
        width: Math.max(0, ...nodes.map(n => n.x + n.w + margin)), height: Math.max(0, ...nodes.map(n => n.y + n.h + margin)),
        data: { areas: [], databases: true, inferred: false, embedded: false, counts: counted(total, "database") },
        navigation: { at: { data: "overview" }, trail, pages: 1, total } };
}
