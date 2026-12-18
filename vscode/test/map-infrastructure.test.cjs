const test = require("node:test");
const assert = require("node:assert/strict");
const { MapExplorer } = require("../out/map-explorer");
const { availableViews, projectDescription, identityLayers } = require("../out/map-profiles");

function model(infrastructure) {
    return { graphVersion: 1, modules: {}, modulePackages: {}, files: {}, responsibilities: {},
        infrastructure, structureFiles: infrastructure.map(r => r.file), dependencies: [],
        routes: [], clientCalls: [], findings: [], pages: [], tables: {}, enums: {}, relations: [] };
}
const build = { name: "Dockerfile", technology: "Docker", kind: "Dockerfile", file: "api/Dockerfile", line: 2, images: ["alpine:3"] };
const compose = { technology: "Compose", name: "server", kind: "Service", file: "compose.yaml", line: 3,
    ports: ["8080:80"], links: [{ target: 0, relation: "build", candidate: false }] };
const deployment = { name: "api", technology: "Kubernetes", kind: "Deployment", file: "apps/deploy.yaml", line: 2,
    namespace: "stage", replicas: 0, images: ["api:1"] };
const service = { ...deployment, kind: "Service", file: "network/svc.yaml", replicas: undefined,
    links: [{ target: 2, relation: "selector", candidate: true }] };

function checkLayout(scene) {
    for (const [i, a] of scene.nodes.entries()) {
        assert.ok(a.x >= 0 && a.y >= 0 && a.w > 0 && a.h > 0 && a.x + a.w <= scene.width && a.y + a.h <= scene.height);
        for (const b of scene.nodes.slice(i + 1)) {
            assert.ok(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y);
        }
    }
    for (const edge of scene.edges) {
        const path = edge.deployment.points;
        assert.ok(path.length >= 2 && path.flat().every(Number.isFinite));
        const source = scene.nodes.find(n => n.id === edge.from);
        const destination = scene.nodes.find(n => n.id === edge.to);
        assert.equal(path[0][1], source.y + 16);
        assert.equal(path.at(-1)[1], destination.y + 24);
    }
}

const overlap = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const inside = (n, g) => n.x >= g.x && n.y >= g.y && n.x + n.w <= g.x + g.w && n.y + n.h <= g.y + g.h;
/** Cards, containers and lines of the overview never cover each other. */
function checkStack(scene) {
    const frames = scene.groups.filter(g => g.member);
    const blocks = [...frames, ...scene.nodes.filter(n => !n.chip && !frames.some(g => g.member === n.id))];
    for (const [i, a] of blocks.entries()) {
        assert.ok(a.x >= 0 && a.y >= 0 && a.x + a.w <= scene.width && a.y + a.h <= scene.height, a.id);
        for (const b of blocks.slice(i + 1)) assert.ok(!overlap(a, b), a.id + " covers " + b.id);
        assert.ok(scene.bands.some(band => inside(a, band)), a.id + " has no lane");
    }
    for (const [i, a] of scene.nodes.entries()) for (const b of scene.nodes.slice(i + 1)) assert.ok(!overlap(a, b));
    for (const n of scene.nodes) for (const g of frames) assert.equal(inside(n, g), n.id === g.member || n.chip === g.id);
    assert.equal(new Set(scene.nodes.map(n => n.id)).size, scene.nodes.length);
    for (const { from, to, points } of scene.edges) {
        assert.ok(points.length >= 2 && points.flat().every(Number.isFinite));
        const block = id => blocks.find(b => b.member === id || b.id === id);
        for (const [[x, y], id] of [[points[0], from], [points.at(-1), to]]) {
            const b = block(id);
            assert.ok(x >= b.x - 1 && x <= b.x + b.w + 1 && y >= b.y - 1 && y <= b.y + b.h + 1, from + " to " + to);
        }
        for (let i = 1; i < points.length; i++) {
            const [[ax, ay], [bx, by]] = [points[i - 1], points[i]];
            assert.ok(ax === bx || ay === by, "right angles");
            const line = { x: Math.min(ax, bx) + .5, y: Math.min(ay, by) + .5, w: Math.abs(ax - bx) - 1, h: Math.abs(ay - by) - 1 };
            for (const b of blocks) assert.ok(!(line.x < b.x + b.w && b.x < line.x + Math.max(0, line.w) && line.y < b.y + b.h
                && b.y < line.y + Math.max(0, line.h)), from + " to " + to + " crosses " + (b.member ?? b.id));
        }
    }
}

test("boards list the declarations with source lines and scoped relationships", () => {
    const explorer = new MapExplorer(model([build, compose, deployment, service]));
    assert.deepEqual(availableViews(explorer), ["architecture", "structure"]);
    const root = explorer.scene({});
    assert.equal(root.empty, undefined);
    for (const infra of ["containers", "kubernetes"]) {
        assert.ok(root.nodes.some(n => n.target?.infra === infra));
        const board = explorer.scene({ infra });
        checkLayout(board);
        assert.equal(board.nodes.length, 2);
        assert.equal(board.groups.length, 1);
        assert.equal(board.edges.length, 1);
        assert.equal(board.edges[0].style, infra === "containers" ? "dep" : "candidate");
        for (const card of board.nodes) {
            assert.equal(card.rows.at(-1).line, card.line);
            assert.equal(card.rows.at(-1).file, card.file);
            assert.ok(explorer.activity(card.file).includes(card.id));
            const info = explorer.infrastructure.inspect(card);
            assert.equal(info.resources.length, 1);
            const next = explorer.scene(info.resources[0].at);
            assert.notEqual(next.navigation.reveal, card.id);
            assert.ok(next.nodes.some(n => n.id === next.navigation.reveal));
        }
        if (infra === "kubernetes") {
            assert.match(board.groups[0].label, /stage/);
            assert.ok(board.nodes.some(n => n.rows.some(r => r.text === "Replicas" && r.value === "0")));
        }
    }
    assert.equal(new MapExplorer(model([build])).scene({}).nodes.filter(n => !n.chip).length, 1);
    assert.ok(!new MapExplorer(model([])).scene({ infra: "kubernetes" }).nodes.length);
});

test("infrastructure comparison ignores line and index changes, retaining removed resources", () => {
    const before = model([build, compose, deployment, service]);
    const explorer = new MapExplorer(model([{ ...compose, line: 5, links: [{ ...compose.links[0], target: 1 }] },
        { ...build, images: ["alpine:4"] }]), before);
    const docker = explorer.scene({ infra: "containers" });
    assert.equal(docker.nodes.find(n => n.label === "server").status, "same");
    assert.equal(docker.nodes.find(n => n.label === "api/Dockerfile").status, "changed");
    assert.equal(docker.edges[0].status, "same");
    const removed = explorer.scene({ infra: "kubernetes" });
    assert.ok(removed.nodes.every(n => n.status === "removed"));
    assert.equal(removed.edges[0].status, "removed");
});

test("bounded boards keep search and off-page references navigable at different sizes", () => {
    const data = Array.from({ length: 83 }, (_, i) => ({ ...deployment, name: "app-" + String(i).padStart(3, "0"),
        namespace: i < 50 ? "a" : "b", file: "project.yaml", line: 2 + i * 6 }));
    data[0].kind = "Service";
    data[0].links = Array.from({ length: 49 }, (_, i) => ({ target: i + 1, relation: "selector", candidate: true }));
    const explorer = new MapExplorer(model(data));
    const hits = explorer.infrastructure.search("kubernetes", "APP-049", 0);
    assert.equal(hits.total, 1);
    for (const size of [{ width: 440, height: 630 }, { width: 1780, height: 920 }]) {
        const scene = explorer.scene(hits.targets[0], size);
        assert.ok(scene.nodes.length <= 20 && scene.navigation.at.page > 0);
        assert.equal(scene.nodes.find(n => n.id === scene.navigation.reveal).label, "app-049");
        checkLayout(scene);
        const first = explorer.scene({ infra: "kubernetes" }, size);
        assert.equal(first.edges.length, 19);
        checkLayout(first);
        const link = explorer.infrastructure.inspect(first.nodes.find(n => n.label === "app-000")).resources[48];
        assert.deepEqual(link.at, hits.targets[0]);
    }
});

test("project style and identity responsibilities never force unrelated tabs", () => {
    const input = { ...model([build]), projectProfile: "web", architecture: "microservices",
        responsibilities: { "verification.py": { kind: "authentication" }, "policy.py": { kind: "authorization" } } };
    assert.equal(projectDescription(input), "Web app · Microservices");
    assert.equal(identityLayers(input), "Authentication · Authorization");
    assert.deepEqual(availableViews(new MapExplorer(input)), ["architecture", "structure"]);
});

function apps() {
    const m = model([
        { ...build, links: undefined, runs: { component: "api", basis: "copy", candidate: false },
            builds: [{ file: ".gitlab-ci.yml", line: 12, name: "build-api" }] },
        { ...compose, name: "worker", line: 9, ports: undefined, links: [{ target: 0, relation: "image", candidate: false }],
            runs: { component: "api", basis: "image", candidate: false } },
        { ...compose, name: "server", links: [{ target: 0, relation: "build", candidate: false }],
            runs: { component: "api", basis: "build", candidate: false } },
        { ...compose, name: "proxy", line: 15, images: ["nginx:1"], product: "NGINX", role: "proxy", links: [{ target: 2, relation: "depends_on", candidate: false }] },
        { ...compose, name: "site", line: 20, links: undefined, runs: { component: "web", basis: "assisted", candidate: true } },
        { ...compose, name: "store", line: 25, ports: ["9042:9042"], links: undefined, product: "Cassandra", role: "database",
            runs: { component: "store", basis: "image", candidate: false } },
        { ...deployment, runs: { component: "api", basis: "image", candidate: false } }
    ]);
    m.files = { "api/main.py": "api", "web/main.ts": "web", "tool/main.ts": "tool", "store/init.sh": "store" };
    m.modules = { api: [], web: ["api (HTTP)"], tool: [], store: [] };
    m.modulePackages = { api: "api", web: "web", tool: "tool", store: "store" };
    m.components = Object.fromEntries([["api", "backend"], ["web", "frontend"], ["tool", "service"], ["store", "infrastructure"]]
        .map(([path, kind]) => [path, { path, kind, name: path }]));
    m.technologies = { api: ["Docker", "FastAPI"], web: ["React"], tool: ["Docker"], store: ["Docker"] };
    return m;
}

test("a component is drawn once inside every container that runs it", () => {
    const explorer = new MapExplorer(apps());
    for (const width of [330, 760, 1100, 1700]) {
        const scene = explorer.scene({}, { width, height: 760 });
        checkStack(scene);
        const group = id => scene.groups.find(g => g.id === "container:" + id);
        assert.ok(!group("tool"));
        assert.equal(group("api").candidate, undefined);
        assert.equal(group("web").candidate, true);
        const chips = id => scene.nodes.filter(n => n.chip === "container:" + id);
        assert.deepEqual(chips("api").map(n => [n.label, n.technology, n.role, n.badge]), [["server", "Docker", "Compose", "8080:80"],
            ["worker", "Docker", "Compose", ""], ["api", "Kubernetes", "Deployment", ""]]);
        assert.match(chips("api")[2].detail, /^Deployment · api:1 · 0 replicas$/);
        for (const chip of scene.nodes.filter(n => n.chip)) assert.equal(explorer.scene(chip.target).navigation.reveal, chip.id);
        const labels = scene.nodes.filter(n => !n.chip).map(n => n.label);
        assert.deepEqual(labels.sort(), ["NGINX", "api", "store", "tool", "web"]);
        // Clients, what is in front of the services, the services, their data.
        const x = label => scene.nodes.find(n => !n.chip && n.label === label).x;
        assert.ok(x("web") < x("NGINX") && x("NGINX") < x("api") && x("api") < x("store"));
        const api = scene.nodes.find(n => n.id === "pkg:api");
        assert.equal(api.technology, "FastAPI");
        assert.deepEqual(api.rows.filter(r => r.file).map(r => [r.text, r.value, r.file, r.line]),
            [["Dockerfile", "api/Dockerfile", "api/Dockerfile", 2], ["Built by", "build-api", ".gitlab-ci.yml", 12]]);
        assert.deepEqual(scene.edges.map(e => [scene.nodes.find(n => n.id === e.from).label, scene.nodes.find(n => n.id === e.to).label, e.style])
            .sort(), [["NGINX", "api", "infra"], ["web", "api", "http"]]);
        assert.deepEqual([...scene.stack.kinds].sort(), ["http", "infra"]);
    }
    const scene = explorer.scene({});
    // A manifest changes the containers it declares, not the code they run.
    const touched = explorer.activity("compose.yaml");
    assert.ok(!touched.includes("pkg:api"));
    assert.deepEqual(scene.nodes.filter(n => touched.includes(n.id) && n.chip === "container:api").map(n => n.label), ["server", "worker"]);
    const proxy = scene.nodes.find(n => n.label === "NGINX");
    const link = explorer.inspect(proxy, scene.nodes.find(n => n.id === "pkg:api"));
    assert.deepEqual(link.resources.map(r => r.label), ["depends on · proxy → server · compose.yaml"]);
    assert.equal(explorer.scene({}, undefined, "http").edges.some(e => e.style === "infra"), false);
});

test("a database is one card for the code that uses it and the container that runs it", () => {
    const m = apps();
    m.resources = { "api/main.py": ["PostgreSQL", "Redis"], "tool/main.ts": ["MongoDB"] };
    m.modules.api = m.modules.tool = ["database"];
    const database = (name, product, line) => ({ ...compose, name, product, role: "database", line, ports: undefined, links: undefined });
    m.infrastructure.push(database("db", "PostgreSQL", 30), database("cache-a", "Redis", 35), database("cache-b", "Redis", 40));
    m.infrastructure[2].links.push({ target: 9, relation: "depends_on", candidate: false });
    const explorer = new MapExplorer(m), scene = explorer.scene({}, { width: 1400, height: 800 });
    checkStack(scene);
    const card = label => scene.nodes.filter(n => !n.chip && n.label === label);
    assert.equal(card("PostgreSQL").length, 1);
    assert.equal(scene.nodes.find(n => n.chip === scene.groups.find(g => g.member === card("PostgreSQL")[0].id).id).label, "db");
    // Compose says which of two equal databases the service waits for.
    assert.equal(card("Redis").length, 2);
    const uses = id => scene.edges.filter(e => e.from === id && e.style === "db").map(e => scene.nodes.find(n => n.id === e.to));
    const redis = uses("pkg:api").find(n => n.label === "Redis");
    assert.ok(scene.nodes.some(n => n.label === "cache-b" && scene.groups.some(g => g.id === n.chip && g.member === redis.id)));
    assert.deepEqual(uses("pkg:tool").map(n => [n.id, n.kind, n.target]), [["db:MongoDB", "database", { data: "db:MongoDB" }]]);
    const files = (from, to) => explorer.inspect(scene.nodes.find(n => n.id === from), to).files.map(f => f.path);
    assert.deepEqual(files("pkg:api", card("PostgreSQL")[0]), ["api/main.py"]);
    assert.deepEqual(files("pkg:tool", card("MongoDB")[0]), ["tool/main.ts"]);
    assert.ok(explorer.inspect(scene.nodes.find(n => n.id === "pkg:api"), redis).resources.some(r => /server → cache-b/.test(r.label)));
});

test("a chart with several images appears around each of them and links cross the boards", () => {
    const m = apps();
    m.infrastructure.push({ ...build, file: "tool/Dockerfile", runs: { component: "tool", basis: "copy", candidate: false } },
        { name: "suite", technology: "Kubernetes", kind: "Chart", file: "chart/Chart.yaml", line: 2, images: ["api", "tool"],
            links: [{ target: 0, relation: "image", candidate: true }, { target: 7, relation: "image", candidate: true }] });
    const explorer = new MapExplorer(m), scene = explorer.scene({}, { width: 1400, height: 800 });
    checkStack(scene);
    const chips = scene.nodes.filter(n => n.label === "suite");
    assert.deepEqual(chips.map(n => n.chip).sort(), ["container:api", "container:tool"]);
    for (const chip of chips) {
        assert.match(chip.detail, /^Helm chart · 2 images/);
        const info = explorer.inspect(chip);
        assert.equal(info.resources.length, 2);
        assert.ok(info.resources.every(r => r.at.infra === "containers"));
    }
    checkLayout(explorer.scene({ infra: "kubernetes" }));
});

test("a single application shows its containers, or one frame around its parts", () => {
    const sole = resources => {
        const m = model(resources);
        Object.assign(m, { root: "shop", files: { "src/main.ts": "src" }, modules: { src: [] }, modulePackages: { src: "" } });
        return new MapExplorer(m);
    };
    const own = { ...build, file: "Dockerfile", runs: { component: "", basis: "copy", candidate: false } };
    const wrapped = sole([own]).scene({}, { width: 900, height: 700 });
    assert.equal(wrapped.stack, undefined);
    const frame = wrapped.groups.find(g => g.id === "container:");
    assert.ok(wrapped.nodes.length > 1 && wrapped.nodes.every(n => inside(n, frame)));
    assert.equal(wrapped.nodes.filter(n => n.chip).length, 1);
    const composed = sole([own, { ...compose, name: "web", runs: { component: "", basis: "build", candidate: false } },
        { ...compose, name: "db", line: 9, links: undefined, product: "PostgreSQL", role: "database" }]);
    const scene = composed.scene({}, { width: 900, height: 700 });
    checkStack(scene);
    assert.deepEqual(scene.nodes.map(n => n.label).sort(), ["PostgreSQL", "db", "shop", "web"]);
    assert.ok(!composed.scene({ pkg: "" }).stack && composed.scene({ pkg: "" }).nodes.length);
});

test("many standalone containers stay bounded and the rest remains reachable", () => {
    const explorer = new MapExplorer(model(Array.from({ length: 130 }, (_, i) => ({ ...deployment, name: "app-" + i, line: 2 + i }))
        .concat({ ...deployment, kind: "ConfigMap", name: "settings", line: 900 })));
    const scene = explorer.scene({}, { width: 1200, height: 800 });
    const portal = scene.nodes.find(n => n.target?.infra === "kubernetes" && !n.target.item);
    assert.equal(portal.detail, (130 - scene.groups.filter(g => g.member).length) + " more containers · 1 ConfigMap");
    assert.ok(scene.nodes.length < 160 && explorer.scene(portal.target).nodes.length);
});

test("a comparison keeps removed containers around their component", () => {
    const before = apps(), after = apps();
    after.infrastructure = after.infrastructure.filter(r => r.name !== "worker")
        .map(r => ({ ...r, links: r.links?.map(l => ({ ...l, target: l.target && l.target - 1 })) }));
    after.infrastructure.push({ ...compose, name: "queue", line: 50, links: undefined, product: "RabbitMQ", role: "broker" });
    const scene = new MapExplorer(after, before).scene({}, { width: 1400, height: 800 });
    checkStack(scene);
    const status = label => scene.nodes.find(n => n.label === label).status;
    assert.deepEqual(["worker", "server", "queue", "RabbitMQ"].map(status), ["removed", "same", "added", "added"]);
    assert.equal(scene.groups.find(g => g.id === "container:api").status, "changed");
});

test("components and containers link to each other with their evidence", () => {
    const explorer = new MapExplorer(apps());
    const scene = explorer.scene({});
    const api = explorer.inspect(scene.nodes.find(n => n.id === "pkg:api"));
    assert.deepEqual(api.resources.map(r => r.label), ["Built from · api/Dockerfile", "Runs in · Compose Service / worker",
        "Runs in · Compose Service / server", "Runs in · Kubernetes Deployment / api"]);
    assert.ok(api.notes.includes("Built by build-api · .gitlab-ci.yml L12"));
    const web = explorer.inspect(scene.nodes.find(n => n.id === "pkg:web"));
    assert.equal(web.resources[0].label, "Possibly runs in · Compose Service / site");
    const site = explorer.inspect(scene.nodes.find(n => n.chip === "container:web"));
    assert.deepEqual(site.resources[0], { label: "Possible component · web", at: { pkg: "web" } });
    assert.ok(site.notes.some(n => /AI-Assisted Scan/.test(n)));
    const board = explorer.scene({ infra: "containers" });
    const row = board.nodes.find(n => n.label === "site").rows.find(r => r.text === "Component");
    assert.deepEqual([row.value, row.note, row.target], ["web", "possible", { pkg: "web" }]);
    assert.equal(explorer.inspect(scene.nodes.find(n => n.id === "pkg:tool")).resources, undefined);
});
