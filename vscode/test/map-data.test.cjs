const { test } = require("node:test");
const assert = require("node:assert/strict");
const { dataScene, searchDocuments } = require("../out/map-documents");

const size = { width: 1280, height: 720 };
const mongo = { data: "db:MongoDB" };
const base = () => ({ tables: {}, enums: {}, relations: [], files: {}, modules: {}, dataLinks: [] });
const table = (file, names, more = {}) => ({ source: "prisma", store: "MongoDB", file, line: 1, primary: ["id"],
    columns: ["id", ...names].map((name, i) => ({ name, type: "String", line: i + 2 })), ...more });
const link = (from, field, to, cardinality = "N:1", more = {}) => ({ from, fields: field ? [field] : undefined, to, kind: "reference", cardinality,
    evidence: "declared", ...more });

function readable(scene) {
    for (const [i, a] of scene.nodes.entries()) for (const b of scene.nodes.slice(i + 1)) {
        assert.ok(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y, a.id + " overlaps " + b.id);
    }
    for (const { data: { points }, from, to } of scene.edges) for (let i = 1; i < points.length; i++) {
        const [a, b] = [points[i - 1], points[i]];
        assert.ok(a[0] === b[0] || a[1] === b[1], "right angles only");
        const x = [Math.min(a[0], b[0]), Math.max(a[0], b[0])], y = [Math.min(a[1], b[1]), Math.max(a[1], b[1])];
        for (const n of scene.nodes) {
            assert.ok(x[0] >= n.x + n.w || x[1] <= n.x || y[0] >= n.y + n.h || y[1] <= n.y, from + " → " + to + " runs behind " + n.id);
        }
    }
}

/** A repeatable tangle with hubs, cycles and references to itself. */
function tangle(count) {
    const model = base();
    let seed = 7;
    const random = n => (seed = seed * 16807 % 2147483647) % n;
    for (let i = 0; i < count; i++) {
        const fields = Array.from({ length: random(22) }, (_, k) => "f" + k);
        model.tables["T" + i] = table("schema.prisma", fields);
        for (const f of fields.slice(0, random(5))) model.dataLinks.push(link("T" + i, f, "T" + (random(3) ? random(count) : 0)));
    }
    return model;
}

test("arrows never run behind a card, whatever the references look like", () => {
    for (const count of [1, 4, 10, 60, 140]) readable(dataScene(tangle(count), undefined, mongo, size));
    const model = tangle(30);
    for (const key of Object.keys(model.tables)) readable(dataScene(model, undefined, { data: "t:" + key }, size));
});

test("the board does not move when the editor is resized", () => {
    const model = tangle(40);
    assert.deepEqual(dataScene(model, undefined, mongo, size), dataScene(structuredClone(model), undefined, mongo, { width: 420, height: 900 }));
});

test("Prisma collections keep their store, cardinality, join table and the types stored inside", () => {
    const model = base();
    model.tables = {
        User: table("s.prisma", ["email", "address"], { storedAs: "users", unique: [["email"]] }),
        Profile: table("s.prisma", ["userId"]), Team: table("s.prisma", []),
        Member: table("s.prisma", ["userId", "teamId"], { join: true }),
        Address: table("s.prisma", ["city"], { embedded: true, primary: [] })
    };
    model.dataLinks = [link("Profile", "userId", "User", "1:1"), link("Member", "userId", "User"), link("Member", "teamId", "Team"),
        link("User", "address", "Address", "1:1", { kind: "embedded" }), link("Address", "city", "Team", "N:1", { evidence: "name" })];
    const scene = dataScene(model, undefined, mongo, size), node = id => scene.nodes.find(n => n.id === "t:" + id);
    assert.deepEqual(scene.nodes.map(n => n.id).sort(), ["t:Member", "t:Profile", "t:Team", "t:User"]);
    assert.deepEqual([node("User").label, node("User").data.kind, node("User").data.subtitle], ["users", "Collection", "User"]);
    assert.equal(scene.data.areas[0].store, "MongoDB");
    assert.deepEqual(node("User").rows.slice(0, 2).map(r => r.data.key), ["primary", "unique"]);
    assert.equal(node("Member").data.join, "Connects users ↔ Team");
    const edge = (from, to) => scene.edges.find(e => e.from === "t:" + from && e.to === "t:" + to).data;
    assert.deepEqual(edge("Profile", "User").ends, ["1", "1"]);
    assert.deepEqual(edge("Member", "User").ends, ["N", "1"]);
    // A reference inside a stored object belongs to the entity that stores it.
    assert.equal(edge("User", "Team").evidence, "name");
    const at = node("User").rows.findIndex(r => r.text === "address");
    assert.ok(node("User").rows[at].data.link.embedded);
    assert.deepEqual([node("User").rows[at + 1].text, node("User").rows[at + 1].data.depth], ["city", 1]);

    const details = dataScene(model, undefined, { data: "t:User" }, size);
    assert.deepEqual(details.nodes.map(n => n.id).sort(), ["t:Address", "t:Member", "t:Profile", "t:User"]);
    const narrow = dataScene(model, undefined, { data: "t:User" }, { width: 480, height: 600 });
    assert.deepEqual([narrow.nodes.length, narrow.edges.length], [1, 0]);
    assert.ok(narrow.nodes[0].rows.some(r => r.target?.data === "t:Address"));
    assert.equal(searchDocuments(model, size, "users", 0).matchedSymbols[0], "users");
    assert.deepEqual(searchDocuments(model, size, "teamId", 0).targets, [{ data: "t:Member", page: 0 }]);
});

test("copies of a collection stay on the card of the original", () => {
    const model = base(), file = "models.py";
    const fields = ["name", "room"].map((name, i) => ({ name, type: "str", line: i + 2, constraints: [] }));
    const doc = (name, more) => ({ name, file, line: 1, embedded: false, fields, indexes: [], accesses: [], ...more });
    model.documentModels = {
        chat: doc("Chat", { collection: "chat" }), insert: doc("ChatInsert", { extends: "chat" }),
        gone: doc("ChatDeleted", { collection: "chat_deleted", extends: "chat", fields: [...fields, { name: "at", type: "str", line: 9, constraints: [] }] }),
        other: doc("Audit", { collection: "audit" })
    };
    const scene = dataScene(model, undefined, mongo, size);
    assert.deepEqual(scene.nodes.map(n => n.label).sort(), ["audit", "chat"]);
    const copies = scene.nodes.find(n => n.label === "chat").rows.filter(r => r.data.kind === "copy");
    assert.deepEqual(copies.map(r => [r.text, r.value, r.note]), [
        ["chat_deleted", "separate collection", "+1 field"], ["ChatInsert", "same collection", undefined]]);
    assert.equal(dataScene(model, undefined, copies[0].target, size).nodes[0].label, "chat_deleted");
});

test("a large schema is split by file, and references to other areas stay local", () => {
    const model = base();
    for (const [file, n] of [["billing.prisma", 5], ["calendar.prisma", 6], ["people.prisma", 4]]) {
        for (let i = 0; i < n; i++) {
            const name = file.split(".")[0] + i;
            model.tables[name] = table("prisma/" + file, ["parent", "owner"]);
            if (i) model.dataLinks.push(link(name, "parent", file.split(".")[0] + 0));
            if (file !== "people.prisma" && i < 2) model.dataLinks.push(link(name, "owner", "people0"));
        }
    }
    const scene = dataScene(model, undefined, mongo, size);
    assert.deepEqual(scene.data.areas.map(a => a.label), ["Calendar", "Billing", "People"]);
    const shortcuts = scene.nodes.filter(n => n.data.refers);
    assert.deepEqual(shortcuts.map(n => n.data.refers), ["t:people0", "t:people0"]);
    const area = id => scene.nodes.find(n => n.id === id).data.area;
    for (const e of scene.edges) assert.equal(area(e.from), area(e.to));
    readable(scene);
});

test("an entity that many reference lists them, and a comparison marks what changed", () => {
    const before = base();
    before.tables.Hub = table("s.prisma", ["name"]);
    for (let i = 0; i < 20; i++) {
        before.tables["Leaf" + i] = table("s.prisma", ["hubId"]);
        before.dataLinks.push(link("Leaf" + i, "hubId", "Hub"));
    }
    const details = dataScene(before, undefined, { data: "t:Hub" }, size);
    assert.equal(details.nodes.length, 2);
    assert.equal(details.nodes.find(n => n.label === "Referenced by").rows.length, 20);

    const after = structuredClone(before);
    after.tables.Hub.columns[1].type = "Int";
    delete after.tables.Leaf3;
    after.dataLinks = after.dataLinks.filter(l => l.from !== "Leaf3");
    const scene = dataScene(after, before, mongo, size), node = id => scene.nodes.find(n => n.id === id);
    assert.deepEqual(node("t:Hub").rows.map(r => [r.status, r.note]), [["same", undefined], ["changed", "was String"]]);
    assert.equal(node("t:Leaf3").status, "removed");
    assert.equal(scene.edges.find(e => e.from === "t:Leaf3").status, "removed");
    assert.equal(scene.data.areas.reduce((n, a) => n + (a.changes ?? 0), 0), 2);
});

test("snapshots from a CLI without data links still draw their foreign keys", () => {
    const model = base();
    model.tables = { users: table("a.sql", [], { store: undefined }), posts: table("a.sql", ["user_id"], { store: undefined }) };
    model.relations = [{ from: "posts.user_id", to: "users.id" }];
    delete model.dataLinks;
    const scene = dataScene(model, undefined, { data: "db:SQL schema" }, size);
    assert.deepEqual(scene.edges.map(e => [e.from, e.to, ...e.data.ends]), [["t:posts", "t:users", "N", "1"]]);
    assert.equal(scene.nodes[0].data.kind, "Table");
});

test("the first screen lists every database with what it holds, and each one has its own board", () => {
    const model = base();
    model.enums = { Role: ["ADMIN"], Kind: ["A"], Unused: ["X"] };
    model.tables = {
        User: table("s.prisma", ["role"]), Post: table("s.prisma", ["userId"]), Meta: table("s.prisma", [], { embedded: true }),
        orders: table("shop.ts", ["kind"], { source: "typeorm", store: "MySQL", storedAs: "shop_orders" })
    };
    model.tables.User.columns[1].type = "Role?";
    model.tables.orders.columns[1].type = "Kind";
    model.dataLinks = [link("Post", "userId", "User")];
    model.stores = [{ store: "MySQL", kind: "service", file: "compose.yml", line: 3 }, { store: "Oracle", kind: "url", file: "settings.py", line: 1 }];
    model.resources = { "a.ts": ["@prisma/client", "Neo4j"] };
    const first = dataScene(model, undefined, {}, size), card = label => first.nodes.find(n => n.label === label);
    assert.deepEqual(first.nodes.map(n => n.label), ["MongoDB", "MySQL", "Neo4j", "Oracle"]);
    assert.equal(first.data.counts, "4 databases");
    assert.deepEqual([card("MongoDB").detail, card("MongoDB").data.names], ["2 collections · 1 reference", ["User", "Post"]]);
    assert.deepEqual([card("MySQL").detail, card("MySQL").data.about], ["1 table", "TypeORM · Container"]);
    assert.deepEqual([card("Oracle").detail, card("Oracle").target], ["No schema found", { data: "store:Oracle" }]);
    readable(first);
    const columns = size => new Set(dataScene(model, undefined, {}, size).nodes.map(n => n.x)).size;
    assert.deepEqual([columns(size), columns({ width: 420, height: 900 })], [2, 1], "the cards stay readable in a narrow panel");

    const board = dataScene(model, undefined, card("MySQL").target, size);
    assert.deepEqual(board.navigation.trail.map(t => t.label), ["Data", "MySQL"]);
    // Enums follow the fields that use them.
    assert.deepEqual(board.nodes.map(n => n.id).sort(), ["e:Kind", "e:Unused", "t:orders"]);
    assert.deepEqual(dataScene(model, undefined, board.nodes[0].target, size).navigation.trail.map(t => t.label), ["Data", "MySQL", "shop_orders"]);
    assert.equal(dataScene(model, undefined, card("Oracle").target, size).nodes[0].role, "Connection URL");
    assert.ok(dataScene(model, undefined, { data: "db:Gone" }, size).data.databases, "an unknown database leads back to the list");

    const after = structuredClone(model);
    after.tables.orders.columns.push({ name: "total", type: "Int" });
    delete after.resources["a.ts"];
    const compared = dataScene(after, model, {}, size);
    assert.deepEqual(compared.nodes.map(n => [n.label, n.status]),
        [["MongoDB", "same"], ["MySQL", "changed"], ["Neo4j", "removed"], ["Oracle", "same"]]);
});

test("Redis keys show their type, expiry and uses, grouped by prefix", () => {
    const model = base();
    const key = (pattern, more) => ({ store: "Redis", pattern, file: "src/auth.ts", line: 3, kinds: ["string"],
        accesses: [{ file: "src/auth.ts", line: 3, operation: "write · set" }, { file: "src/auth.ts", line: 9, operation: "read · get" }], ...more });
    model.keySpaces = [key("session:{id}", { ttl: ["15 min"] }), key("session:{id}:data", { kinds: ["hash"], fields: ["name"] }), key("", { kinds: [] }),
        ...Array.from({ length: 10 }, (_, i) => key("single" + i + ":{id}"))];
    const [redis] = dataScene(model, undefined, {}, size).nodes;
    assert.equal(redis.detail, "12 key patterns");
    assert.ok(!redis.data.names.includes("Keys built at runtime"));
    const board = dataScene(model, undefined, redis.target, size), node = label => board.nodes.find(n => n.label === label);
    assert.deepEqual(board.data.areas.map(a => a.label).sort(), ["Other keys", "session:"]);
    assert.deepEqual([node("session:{id}").data.kind, node("session:{id}").data.subtitle], ["Key", "string"]);
    assert.deepEqual(node("session:{id}").rows.map(r => [r.text, r.value]), [["expires after", "15 min"], ["auth.ts", "set, get"]]);
    assert.deepEqual(node("session:{id}:data").rows.map(r => r.text), ["name", "auth.ts"]);
    assert.equal(dataScene(model, undefined, node("session:{id}").target, size).nodes[0].rows.at(-1).line, 9);
    assert.deepEqual(searchDocuments(model, size, "session:", 0).targets.map(t => t.data), ["key:Redis:session:{id}", "key:Redis:session:{id}:data"]);
    const after = structuredClone(model);
    after.keySpaces[0].ttl = ["1 h"];
    assert.deepEqual(dataScene(after, model, { data: "db:Redis" }, size).nodes.find(n => n.label === "session:{id}").rows[0].note, "was 15 min");
});

test("Cassandra tells the partition key from the clustering key, and renamed columns keep both names", () => {
    const model = base();
    model.tables.views = table("schema.cql", ["day", "at"], { source: "cql", store: "Cassandra", primary: ["id", "day", "at"], partition: ["id", "day"],
        aliases: { at: "viewed_at" } });
    const [views] = dataScene(model, undefined, { data: "t:views" }, size).nodes;
    assert.deepEqual(views.rows.map(r => [r.data.key, r.note]), [["primary", "partition key"], ["primary", "partition key"],
        ["clustering", "clustering key · stored as viewed_at"]]);
    assert.equal(searchDocuments(model, size, "viewed_at", 0).matchedSymbols[0], "views.at");
});
