// One vocabulary for tables, collections and the types stored inside them, so
// that the data view does not care which library declared the schema.

import type { MapModel, Status } from "./map-layout";

export type Evidence = "declared" | "validator" | "name";
export interface DataLink {
    from: string; fields?: string[]; to: string; references?: string[];
    kind: "reference" | "embedded"; cardinality: string; optional?: boolean; evidence: Evidence;
}
export interface KeySpace {
    store: string; pattern: string; file: string; line: number;
    kinds?: string[]; ttl?: string[]; fields?: string[];
    accesses: { file: string; line: number; operation: string }[];
}
export interface Field {
    name: string; type: string; line?: number; file?: string;
    key?: "primary" | "unique" | "clustering"; notes: string[]; status: Status;
}
export interface Entity {
    /** The scene node: `t:` for tables, `doc:` for documents and `key:` for key patterns. */
    id: string;
    /** The name links use. */
    key: string;
    label: string;
    /** The model class or schema name, when it differs from the stored name. */
    model?: string;
    kind: "Table" | "Collection" | "Document" | "Embedded" | "Key";
    store: string;
    file?: string; line?: number;
    fields: Field[];
    indexes: { text: string; status: Status }[];
    accesses: { file: string; line: number; operation: string }[];
    join: boolean;
    extends?: string;
    status: Status;
}
/** A reference as the board shows it: between stored entities, with a field path. */
export interface Reference {
    from: string; to: string; path: string;
    cardinality: string; evidence: Evidence; optional: boolean; status: Status;
}

export const unknownStore = "SQL schema";
/** Stands for the keys whose text is not in the source. */
export const unknownKeys = "Keys built at runtime";
export const keyId = (key: KeySpace) => "key:" + key.store + ":" + key.pattern;

function entities(model: MapModel): Map<string, Entity> {
    const found = new Map<string, Entity>();
    for (const [key, table] of Object.entries(model.tables ?? {})) {
        const primary = table.primary ?? [], unique = (table.unique ?? []).filter(k => k.length === 1).map(k => k[0]);
        const store = table.store ?? unknownStore, partition = table.partition ?? [];
        found.set(key, {
            id: "t:" + key, key, label: table.storedAs ?? key, model: table.storedAs && table.storedAs !== key ? key : undefined,
            kind: table.embedded ? "Embedded" : store === "MongoDB" ? "Collection" : "Table", store,
            file: table.file || undefined, line: table.line, join: !!table.join, status: "same", accesses: [],
            fields: table.columns.map(c => ({
                name: c.name, type: c.type + (c.optional ? "?" : ""), line: c.line, file: table.file || undefined,
                key: partition.length && primary.includes(c.name) && !partition.includes(c.name) ? "clustering"
                    : primary.includes(c.name) ? "primary" : unique.includes(c.name) ? "unique" : undefined,
                notes: [partition.length && primary.includes(c.name) && (partition.includes(c.name) ? "partition key" : "clustering key"),
                    table.aliases && Object.hasOwn(table.aliases, c.name) && "stored as " + table.aliases[c.name]].filter(Boolean) as string[], status: "same"
            })),
            indexes: [...(table.unique ?? []).filter(k => k.length > 1).map(k => k.join(", ") + " · unique"),
                ...(table.indexes ?? []).map(k => k.join(", "))].map(text => ({ text, status: "same" }))
        });
    }
    for (const [key, doc] of Object.entries(model.documentModels ?? {})) {
        const unique = new Set(doc.indexes.filter(i => i.endsWith(" · unique") && !i.includes(",")).map(i => i.split(" ")[0]));
        found.set(key, {
            id: "doc:" + key, key, label: doc.collection ?? doc.name, model: doc.collection && doc.collection !== doc.name ? doc.name : undefined,
            kind: doc.embedded ? "Embedded" : doc.collection ? "Collection" : "Document", store: "MongoDB",
            file: doc.file, line: doc.line, join: false, status: "same", accesses: doc.accesses, extends: doc.extends,
            fields: doc.fields.map(f => ({
                name: f.name, type: f.type, line: f.line, file: f.file ?? doc.file, status: "same",
                key: !doc.embedded && (f.name === "id" || f.alias === "_id") ? "primary" : unique.has(f.alias ?? f.name) ? "unique" : undefined,
                notes: [f.alias && "stored as " + f.alias, ...f.constraints].filter(Boolean) as string[]
            })),
            indexes: doc.indexes.map(text => ({ text, status: "same" }))
        });
    }
    for (const key of model.keySpaces ?? []) {
        const field = (name: string, type: string): Field => ({ name, type, notes: [], status: "same" });
        found.set(keyId(key), {
            id: keyId(key), key: keyId(key), label: key.pattern || unknownKeys, model: key.kinds?.join(" · "), kind: "Key", store: key.store,
            file: key.file, line: key.line, join: false, status: "same", accesses: key.accesses, indexes: [],
            fields: [...(key.ttl?.length ? [field("expires after", key.ttl.join(" · "))] : []), ...(key.fields ?? []).map(name => field(name, "field"))]
        });
    }
    return found;
}

/** Snapshots of older CLIs have relations but no cardinality. */
function links(model: MapModel): DataLink[] {
    if (model.dataLinks?.length) return model.dataLinks;
    const found: DataLink[] = [];
    for (const { from, to } of model.relations ?? []) {
        const a = from.lastIndexOf("."), b = to.lastIndexOf(".");
        found.push({ from: from.slice(0, a), fields: [from.slice(a + 1)], to: to.slice(0, b), references: [to.slice(b + 1)],
            kind: "reference", cardinality: "N:1", evidence: "declared" });
    }
    for (const [from, doc] of Object.entries(model.documentModels ?? {})) for (const f of doc.fields) {
        if (!f.target || f.relation === "backlink") continue;
        const many = /\b(?:list|set|sequence)\b/i.test(f.type), embedded = f.relation === "embedded";
        found.push({ from, fields: [f.name], to: f.target, kind: embedded ? "embedded" : "reference", evidence: "declared",
            cardinality: embedded ? many ? "1:N" : "1:1" : many ? "N:N" : "N:1" });
    }
    return found;
}

type Rename = NonNullable<MapModel["renames"]>[number];
const signature = (f: Field) => JSON.stringify([f.type, f.key, f.notes]);

/** Removed fields keep a row. A renamed column is one change, not two. */
function merge(now: Entity, then: Entity | undefined, renames: Rename[]): Entity {
    if (!then) return now;
    const old = new Map(then.fields.map(f => [f.name, f]));
    const fields = now.fields.map(f => {
        const rename = renames.find(r => r.table === now.key && r.to === f.name);
        const before = old.get(f.name) ?? (rename && old.get(rename.from));
        old.delete(before?.name ?? "");
        if (!before) return { ...f, status: "added" as const };
        if (rename) return { ...f, status: "changed" as const, notes: ["renamed from " + rename.from, ...f.notes] };
        if (signature(before) === signature(f)) return f;
        return { ...f, status: "changed" as const, notes: before.type === f.type ? f.notes : ["was " + before.type, ...f.notes] };
    });
    for (const f of old.values()) fields.push({ ...f, status: "removed" });
    const had = new Set(then.indexes.map(i => i.text)), has = new Set(now.indexes.map(i => i.text));
    const indexes = [...now.indexes.map(i => had.has(i.text) ? i : { ...i, status: "added" as const }),
        ...then.indexes.filter(i => !has.has(i.text)).map(i => ({ ...i, status: "removed" as const }))];
    const changed = now.label !== then.label || now.kind !== then.kind || [...fields, ...indexes].some(f => f.status !== "same");
    return { ...now, fields, indexes, status: changed ? "changed" : "same" };
}

export class DataModel {
    readonly entities = new Map<string, Entity>();
    /** Links of both snapshots, each with its status. */
    readonly links: (DataLink & { status: Status })[] = [];
    readonly enums = new Map<string, { values: { text: string; status: Status }[]; status: Status }>();
    private readonly outgoing = new Map<string, (DataLink & { status: Status })[]>();
    private readonly roots = new Map<string, string>();

    constructor(after: MapModel, before?: MapModel) {
        const now = entities(after), then = before ? entities(before) : undefined;
        const renames = (after.renames ?? []).filter(r => !before?.renames?.some(o =>
            o.table === r.table && o.from === r.from && o.to === r.to && o.evidence === r.evidence));
        for (const [key, entity] of now) {
            const old = then?.get(key);
            this.entities.set(key, then && !old ? { ...entity, status: "added" } : merge(entity, old, renames));
        }
        for (const [key, entity] of then ?? []) if (!now.has(key)) this.entities.set(key, { ...entity, status: "removed" });

        const id = (l: DataLink) => JSON.stringify([l.from, l.fields, l.to, l.kind]);
        const current = new Map(links(after).map(l => [id(l), l]));
        const previous = new Map((before ? links(before) : []).map(l => [id(l), l]));
        for (const [key, link] of new Map([...previous, ...current])) {
            if (!this.entities.has(link.from) || !this.entities.has(link.to)) continue;
            const old = previous.get(key);
            const status: Status = !before ? "same" : !current.has(key) ? "removed" : !old ? "added" :
                old.cardinality === link.cardinality ? "same" : "changed";
            const entry = { ...link, status };
            this.links.push(entry);
            if (!this.outgoing.has(link.from)) this.outgoing.set(link.from, []);
            this.outgoing.get(link.from)!.push(entry);
        }
        for (const name of new Set([...Object.keys(before?.enums ?? {}), ...Object.keys(after.enums ?? {})])) {
            const has = Object.hasOwn(after.enums ?? {}, name) ? after.enums[name] : undefined;
            const had = before && Object.hasOwn(before.enums ?? {}, name) ? before.enums[name] : undefined;
            const values = [...new Set([...has ?? [], ...had ?? []])].map(text => ({ text,
                status: (!before || !has || !had ? "same" : !had.includes(text) ? "added" : !has.includes(text) ? "removed" : "same") as Status }));
            this.enums.set(name, { values, status: !before ? "same" : !had ? "added" : !has ? "removed" :
                values.every(v => v.status === "same") ? "same" : "changed" });
        }
    }

    /**
     * The entity whose card shows this one. A class that writes to its parent's
     * collection, or an archive with the same fields, does not need its own.
     */
    root(key: string): string {
        const known = this.roots.get(key);
        if (known !== undefined) return known;
        this.roots.set(key, key);
        const entity = this.entities.get(key), parent = entity?.extends ? this.entities.get(entity.extends) : undefined;
        if (entity && parent && parent.kind !== "Embedded") {
            const own = this.ownFields(entity, parent);
            if (entity.kind === "Document" || entity.label === parent.label || own <= 3) this.roots.set(key, this.root(parent.key));
        }
        return this.roots.get(key)!;
    }

    private ownFields(entity: Entity, parent: Entity) {
        const inherited = new Set(parent.fields.map(f => f.name));
        return entity.fields.filter(f => !inherited.has(f.name)).length;
    }

    /** Copies of an entity: name, and how many fields each one adds. */
    copies(key: string) {
        return [...this.entities.values()].filter(e => e.key !== key && this.root(e.key) === key)
            .map(entity => ({ entity, extra: this.ownFields(entity, this.entities.get(key)!) }))
            .sort((a, b) => a.entity.label.localeCompare(b.entity.label) || a.entity.key.localeCompare(b.entity.key));
    }

    /** Entities with a card on the board. */
    stored() {
        return [...this.entities.values()].filter(e => e.kind !== "Embedded" && this.root(e.key) === e.key);
    }

    linkOf(key: string, field: string, kind?: DataLink["kind"]) {
        return this.outgoing.get(key)?.find(l => l.fields?.includes(field) && (!kind || l.kind === kind));
    }

    /** References of an entity, including those of the objects stored inside it. */
    references(key: string): Reference[] {
        const found = new Map<string, Reference>();
        const visit = (from: string, prefix: string, many: boolean, stack: string[]) => {
            for (const link of this.outgoing.get(from) ?? []) {
                const path = prefix + (link.fields?.join(", ") ?? "");
                if (link.kind === "embedded") {
                    if (stack.length < 4 && !stack.includes(link.to)) {
                        visit(link.to, path + ".", many || link.cardinality.endsWith("N"), [...stack, link.to]);
                    }
                    continue;
                }
                const to = this.root(link.to);
                found.set(path + "\0" + to, { from: key, to, path, evidence: link.evidence, optional: !!link.optional, status: link.status,
                    cardinality: many ? "N:N" : link.cardinality });
            }
        };
        visit(key, "", false, [key]);
        return [...found.values()];
    }
}
