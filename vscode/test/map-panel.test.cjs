const { test } = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const vm = require("node:vm");
const { readFileSync } = require("node:fs");
const path = require("node:path");

class FakeClassList {
    constructor(el) { this.el = el; }
    _set() { return new Set((this.el.getAttribute("class") || "").split(/\s+/).filter(Boolean)); }
    _write(set) { this.el.setAttribute("class", [...set].join(" ")); }
    add(name) { const s = this._set(); s.add(name); this._write(s); }
    remove(name) { const s = this._set(); s.delete(name); this._write(s); }
    contains(name) { return this._set().has(name); }
    toggle(name, force) {
        const s = this._set();
        const on = force === undefined ? !s.has(name) : !!force;
        if (on) s.add(name); else s.delete(name);
        this._write(s);
    }
}

class FakeElement {
    constructor(tag, id = "") {
        this.tagName = tag;
        this.attributes = new Map();
        this.children = [];
        this.parentNode = null;
        this.listeners = new Map();
        this.textContent = "";
        this.hidden = false;
        this.value = "";
        this.selected = false;
        this.dataset = {};
        this.style = { setProperty(name, value) { this[name] = value; }, removeProperty(name) { delete this[name]; } };
        if (id) this.setAttribute("id", id);
        this.classList = new FakeClassList(this);
    }
    get className() { return this.getAttribute("class") || ""; }
    set className(v) { this.setAttribute("class", v); }
    setAttribute(key, value) {
        const str = String(value);
        this.attributes.set(key, str);
        if (key.startsWith("data-")) this.dataset[key.slice(5)] = str;
    }
    getAttribute(key) { return this.attributes.has(key) ? this.attributes.get(key) : null; }
    removeAttribute(key) { this.attributes.delete(key); }
    contains(child) { return this === child || this.children.some(c => c.contains(child)); }
    querySelectorAll(selector) { return this.findAll(n => n.hasAttribute(selector.slice(1, -1))); }
    hasAttribute(key) { return this.attributes.has(key); }
    appendChild(child) { child.parentNode = this; this.children.push(child); return child; }
    remove() { if (this.parentNode) this.parentNode.children = this.parentNode.children.filter(c => c !== this); }
    replaceChildren(...nodes) {
        for (const c of this.children) c.parentNode = null;
        this.children = [];
        for (const n of nodes) this.appendChild(n);
    }
    addEventListener(type, fn) {
        const list = this.listeners.get(type) || [];
        list.push(fn);
        this.listeners.set(type, list);
    }
    dispatch(type, event = {}) {
        const ev = {
            type,
            target: this,
            defaultPrevented: false,
            preventDefault() { this.defaultPrevented = true; },
            ...event
        };
        for (const fn of this.listeners.get(type) || []) fn(ev);
        return ev;
    }
    closest(selector) {
        if (selector.startsWith(".")) {
            const cls = selector.slice(1);
            for (let cur = this; cur; cur = cur.parentNode) {
                if (cur.classList.contains(cls)) return cur;
            }
        }
        return null;
    }
    getBoundingClientRect() { return { left: 0, top: 0, width: 800, height: 600 }; }
    setPointerCapture() {}
    focus() { this.dispatch("focus"); }
    click() { this.dispatch("click"); }
    querySelector(selector) {
        const match = selector.match(/^\[data-id="(.+)"\]$/);
        if (!match) return null;
        const wanted = match[1];
        const walk = el => {
            if (el.getAttribute("data-id") === wanted) return el;
            for (const c of el.children) {
                const found = walk(c);
                if (found) return found;
            }
            return null;
        };
        return walk(this);
    }
    findAll(pred) {
        const out = [];
        const walk = el => {
            if (pred(el)) out.push(el);
            for (const c of el.children) walk(c);
        };
        walk(this);
        return out;
    }
}

function loadMapWebview() {
    const elements = new Map([
        ["canvas", new FakeElement("svg", "canvas")],
        ["fit-area", new FakeElement("div", "fit-area")],
        ["viewport", new FakeElement("g", "viewport")],
        ["tabs", new FakeElement("nav", "tabs")],
        ["map-actions", new FakeElement("div", "map-actions")],
        ["map-tools", new FakeElement("aside", "map-tools")],
        ["api-info", new FakeElement("aside", "api-info")],
        ["api-protocol", new FakeElement("select", "api-protocol")],
        ["api-toggle", new FakeElement("button", "api-toggle")],
        ["compare", new FakeElement("select", "compare")],
        ["root", new FakeElement("select", "root")],
        ["info", new FakeElement("span", "info")],
        ["counts", new FakeElement("span", "counts")],
        ["find", new FakeElement("div", "find")],
        ["search", new FakeElement("input", "search")],
        ["matches", new FakeElement("span", "matches")],
        ["file-results", new FakeElement("div", "file-results")],
        ["relation", new FakeElement("select", "relation")],
        ["outside", new FakeElement("nav", "outside")],
        ["inspector", new FakeElement("aside", "inspector")],
        ["inspector-body", new FakeElement("div", "inspector-body")],
        ["dismiss", new FakeElement("button", "dismiss")],
        ...["navigation", "trail", "page", "pager"].map(id => [id, new FakeElement("div", id)]),
        ...["back", "previous", "next", "browse"].map(id => [id, new FakeElement("button", id)]),
        ["comparison", new FakeElement("div", "comparison")],
        ["zoom", new FakeElement("div", "zoom")],
        ["scale", new FakeElement("button", "scale")],
        ["zoom-in", new FakeElement("button", "zoom-in")],
        ["zoom-out", new FakeElement("button", "zoom-out")],
        ["stack-legend", new FakeElement("div", "stack-legend")],
        ["empty", new FakeElement("div", "empty")],
        ["summary", new FakeElement("div", "summary")],
        ["fit", new FakeElement("button", "fit")],
        ["refresh", new FakeElement("button", "refresh")],
        ["setup", new FakeElement("section", "setup")],
        ["first-scan", new FakeElement("button", "first-scan")],
        ["scan-dialog", new FakeElement("dialog", "scan-dialog")],
        ["scan-activity", new FakeElement("div", "scan-activity")],
        ["scan-summary", new FakeElement("div", "scan-summary")],
        ["scan-history", new FakeElement("button", "scan-history")],
        ["scan-history-dialog", new FakeElement("dialog", "scan-history-dialog")],
        ["scan-history-close", new FakeElement("button", "scan-history-close")],
        ["scan-history-list", new FakeElement("div", "scan-history-list")],
        ["scan-resume", new FakeElement("button", "scan-resume")],
        ["map-loading", new FakeElement("div", "map-loading")],
        ["scan", new FakeElement("button", "scan")],
        ["scan-group", new FakeElement("div", "scan-group")],
        ["scan-menu", new FakeElement("div", "scan-menu")],
        ["follow", new FakeElement("button", "follow")]
    ]);
    elements.get("scan-menu").hidden = true;
    elements.get("fit-area").getBoundingClientRect = () => elements.get("canvas").getBoundingClientRect();
    elements.get("canvas").appendChild(elements.get("viewport"));
    for (const dialog of [elements.get("scan-dialog"), elements.get("scan-history-dialog")]) {
        dialog.showModal = () => { dialog.open = true; };
        dialog.close = () => { dialog.open = false; };
    }

    const posted = [];
    let savedState = {};
    const windowListeners = new Map();
    const document = {
        getElementById: id => elements.get(id) || null,
        querySelectorAll: selector => elements.get("viewport").querySelectorAll(selector),
        createElementNS: (_ns, tag) => new FakeElement(tag),
        createElement: tag => new FakeElement(tag)
    };
    const window = {
        matchMedia: () => ({ matches: true, addEventListener() {} }),
        addEventListener(type, fn) {
            const list = windowListeners.get(type) || [];
            list.push(fn);
            windowListeners.set(type, list);
        },
        emitMessage(data) {
            for (const fn of windowListeners.get("message") || []) fn({ data });
        },
        resize() {
            for (const fn of windowListeners.get("resize") || []) fn();
        }
    };
    const context = vm.createContext({
        document,
        window,
        CSS: { escape: s => s },
        setInterval, clearInterval,
        setTimeout,
        clearTimeout,
        acquireVsCodeApi: () => ({
            postMessage: msg => posted.push(JSON.parse(JSON.stringify(msg))),
            getState: () => savedState,
            setState: next => { savedState = next; }
        })
    });
    vm.runInContext(readFileSync(path.resolve(__dirname, "../media/map-tools.js"), "utf8"), context, { filename: "map-tools.js" });
    vm.runInContext(readFileSync(path.resolve(__dirname, "../media/map-inspector.js"), "utf8"), context, { filename: "map-inspector.js" });
    vm.runInContext(readFileSync(path.resolve(__dirname, "../media/map-brands.js"), "utf8"), context, { filename: "map-brands.js" });
    for (const name of ["map-api-info", "map-api", "map-data", "map-stack", "map-marks", "map-scan", "map-scan-history"]) {
        vm.runInContext(readFileSync(path.resolve(__dirname, "../media/" + name + ".js"), "utf8"), context);
    }
    const script = readFileSync(path.resolve(__dirname, "../media/map.js"), "utf8");
    vm.runInContext(script, context, { filename: "map.js" });
    return { elements, posted, window };
}

/** The footer: map layers, then the lists that open in the sidebar. */
function footer(elements) {
    const [layers, , lists] = elements.get("map-actions").children;
    const [live, warnings] = layers.children, [changes, git, cleanup] = lists.children;
    return { live, warnings, changes, git, cleanup };
}

test("disabled scan choices cannot submit an agent from the webview or from a forged message", async () => {
    const { elements, window, posted } = loadMapWebview();
    const { ScanUI } = require("../out/map-scan-ui");
    const panel = elements.get("scan-dialog");
    const ui = new ScanUI(async step => { window.emitMessage(step); return true; });
    ui.connect();
    const pick = ui.pick([{ label: "Codex", disabled: true, description: "Unavailable" },
        { label: "Gemini" }], { title: "Scan" });
    const buttons = panel.findAll(n => n.className === "scan-choice");
    assert.equal(buttons[0].disabled, true);
    const count = posted.length;
    buttons[0].click();
    assert.equal(posted.length, count);
    buttons[1].click();
    assert.equal(posted.at(-1).index, 1);
    ui.answer({ serial: posted.at(-1).serial, index: 0 });
    assert.equal(await pick, undefined);
});

test("a pending Gemini scan can be minimized and cancelled without a manual reply", () => {
    const { elements, window, posted } = loadMapWebview();
    const panel = elements.get("scan-dialog");
    window.emitMessage({ type: "scanStep", serial: 8, kind: "running", title: "Waiting for Gemini",
        cancellable: true, history: [], started: Date.now() });
    try {
        assert.equal(panel.findAll(n => n.tagName === "textarea").length, 0);
        panel.findAll(n => n.textContent === "Keep working")[0].click();
        assert.equal(panel.open, false);
        elements.get("scan-resume").click();
        const button = panel.findAll(n => n.textContent === "Cancel scan")[0];
        button.click();
        const count = posted.length;
        button.click();
        assert.equal(posted.length, count);
        assert.deepEqual(posted.at(-1), { type: "scanAnswer", serial: 8, index: 0 });
    } finally { window.emitMessage({ type: "scanStep", kind: "close" }); }
});

test("the scan dialog returns choice indices, renders inert previews and can minimize real progress", () => {
    const { elements, window, posted } = loadMapWebview();
    const panel = elements.get("scan-dialog"), resume = elements.get("scan-resume");
    const step = data => window.emitMessage({ type: "scanStep", serial: 5, title: "Scan", ...data });
    step({ kind: "choice", items: [{ label: "All repositories" }, { label: "<img>" }] });
    assert.ok(panel.open);
    panel.findAll(n => n.className === "scan-choice")[1].click();
    assert.deepEqual(posted.at(-1), { type: "scanAnswer", serial: 5, index: 1 });
    step({ kind: "preview", detail: "<script>unsafe</script>", buttons: ["Back"] });
    assert.equal(panel.findAll(n => n.tagName === "pre")[0].textContent, "<script>unsafe</script>");
    step({ kind: "running", title: "Reading declarations", history: [], started: Date.now() });
    try {
        panel.dispatch("cancel");
        assert.ok(!panel.open && !resume.hidden);
        step({ kind: "running", title: "Checking answers", history: ["Reading declarations"], started: Date.now() });
        assert.match(resume.textContent, /Checking answers/);
        resume.click();
        assert.ok(panel.open && resume.hidden);
    } finally { step({ kind: "done" }); }
    panel.dispatch("cancel");
    assert.ok(!panel.open);
});

test("scan input search preserves evidence indices and a previous choice cannot approve a later step", () => {
    const { elements, window, posted } = loadMapWebview();
    const panel = elements.get("scan-dialog");
    const items = Array.from({ length: 10 }, (_, i) => ({ label: "Read", description: "area/" + i }));
    window.emitMessage({ type: "scanStep", kind: "choice", serial: 1, title: "Review", items });
    const search = panel.findAll(n => n.type === "search")[0];
    search.value = "AREA/7";
    search.dispatch("input");
    const matches = panel.findAll(n => n.className === "scan-choice" && !n.hidden);
    assert.equal(matches.length, 1);
    matches[0].click();
    assert.deepEqual(posted.at(-1), { type: "scanAnswer", serial: 1, index: 7 });
    window.emitMessage({ type: "scanStep", kind: "review", serial: 2, title: "Confirm", buttons: ["Start", "Review"] });
    const before = posted.length;
    matches[0].click();
    assert.equal(posted.length, before);
});

test("the database board shows areas, then names, then fields, and follows references from the keyboard", () => {
    const { elements, posted, window } = loadMapWebview();
    const { dataScene } = require("../out/map-documents");
    const tables = {}, dataLinks = [];
    for (let i = 0; i < 24; i++) {
        const name = "Entity" + i;
        tables[name] = { source: "prisma", store: "MongoDB", file: i < 12 ? "a.prisma" : i < 22 ? "b.prisma" : "c.prisma", line: i + 1, primary: ["id"],
            columns: [{ name: "id", type: "String", line: i + 2 }, { name: "parentId", type: "String", line: i + 3 }, { name: "note", type: "String", line: i + 4 }] };
        if (i) dataLinks.push({ from: name, fields: ["parentId"], to: "Entity" + (i === 12 ? 0 : i < 12 ? 0 : 12), kind: "reference", cardinality: "N:1", evidence: "declared" });
    }
    const model = { tables, dataLinks, enums: {}, relations: [], files: {}, modules: {} };
    const size = { width: 800, height: 600 };
    window.emitMessage({ type: "state", revision: 2, root: "a", roots: [], group: "", view: "data", views: [], groups: [],
        scene: dataScene({ ...model, resources: { "a.ts": ["Valkey"] } }, undefined, {}, size) });
    const [mongo] = elements.get("viewport").findAll(n => n.classList.contains("choice"));
    assert.equal(mongo.getAttribute("data-store"), "MongoDB");
    assert.equal(mongo.findAll(n => n.getAttribute("data-tech") === "MongoDB" && n.classList.contains("brand")).length, 1);
    mongo.findAll(n => n.classList.contains("data-head"))[0].dispatch("keydown", { key: "Enter", stopPropagation() {} });
    assert.deepEqual([posted.at(-1).type, posted.at(-1).at], ["navigate", { data: "db:MongoDB" }]);
    const scene = dataScene(model, undefined, posted.at(-1).at, size);
    window.emitMessage({ type: "state", revision: 3, root: "a", roots: [], group: "", view: "data", views: [], groups: [], scene });
    const canvas = elements.get("viewport"), byClass = name => canvas.findAll(n => n.classList.contains(name));
    const press = n => n.dispatch("keydown", { key: "Enter", stopPropagation() {} });
    assert.ok(canvas.classList.contains("data-overview"));
    assert.equal(byClass("data-head").length, 0);
    assert.equal(byClass("data-summary").length, scene.data.areas.length);

    window.emitMessage({ type: "activity", root: "a", ids: ["t:Entity3"], agent: "Codex", action: "read" });
    const frame = byClass("data-area").filter(n => n.classList.contains("active"));
    assert.deepEqual([frame.length, frame[0].style["--agent"]], [1, "var(--accent)"]);
    // A write blinks in the colour of a change, and a later read does not hide it.
    window.emitMessage({ type: "activity", root: "a", ids: ["t:Entity3"], agent: "Codex", action: "edit" });
    window.emitMessage({ type: "activity", root: "a", ids: ["t:Entity3"], agent: "Codex", action: "read" });
    assert.equal(frame[0].style["--agent"], "var(--changed)");

    press(byClass("data-summary")[0]);
    assert.ok(!canvas.classList.contains("data-overview"));
    elements.get("scale").click();
    const heads = byClass("data-head");
    assert.ok(heads.length && heads.length < 24 + 8, "cards outside the canvas stay empty");
    const row = byClass("data-row").find(n => n.getAttribute("aria-label").includes("References"));
    assert.match(row.getAttribute("aria-label"), /N:1/);
    row.dispatch("pointerenter");
    assert.equal(byClass("data-edge").filter(n => n.classList.contains("traced")).length, 1);
    posted.length = 0;
    press(row);
    assert.ok(!posted.some(m => m.type === "navigate"), "a reference on the board moves the camera");
    const card = byClass("data-card").find(n => n.getAttribute("data-id") === "t:Entity0" && n.findAll(c => c.classList.contains("data-head")).length);
    assert.ok(card);
    press(card.findAll(c => c.classList.contains("data-row")).find(n => n.getAttribute("aria-label").startsWith("Open note")));
    assert.deepEqual([posted.at(-1).type, posted.at(-1).file, posted.at(-1).line], ["open", "a.prisma", 4]);
    press(card.findAll(c => c.classList.contains("data-head"))[0]);
    assert.deepEqual([posted.at(-1).type, posted.at(-1).at], ["navigate", { data: "t:Entity0" }]);
    for (const n of canvas.findAll(n => n.getAttribute("role") === "button")) assert.ok(n.getAttribute("aria-label"));
});

test("API areas expand with the keyboard, load nearby groups and collapse back to the overview", () => {
    const { elements, posted, window } = loadMapWebview();
    const { apiMap } = require("../out/map-api");
    const { MapExplorer } = require("../out/map-explorer");
    const files = {}, routes = [];
    for (let i = 0; i < 12; i++) {
        const file = "routes/group" + i + ".py";
        files[file] = "a";
        for (let j = 0; j < 10; j++) routes.push({ file, path: "/action" + j, method: "GET", source: "fastapi", line: j + 1 });
    }
    const board = apiMap(new MapExplorer({ modules: { a: [] }, files, routes, findings: [], pages: [] }));
    const scene = board.scene({}, { width: 800, height: 600 });
    window.emitMessage({ type: "state", revision: 3, root: "a", roots: [], group: "", view: "api", views: [], groups: [], scene });
    const canvas = elements.get("viewport"), byClass = name => canvas.findAll(n => n.classList.contains(name));
    assert.equal(byClass("overview").length, 12);
    assert.equal(byClass("api-head").length, 0);
    for (const name of ["api-summary", "api-region-head"]) {
        const hit = byClass(name)[0].children.find(n => n.classList.contains("api-hit"));
        assert.equal(hit.getAttribute("rx"), byClass("api-frame")[0].getAttribute("rx"));
    }
    assert.ok(!posted.some(m => m.type === "apiRows"));
    byClass("api-summary")[0].dispatch("keydown", { key: "Enter", stopPropagation() {} });
    assert.equal(byClass("overview").length, 0);
    const request = posted.at(-1);
    assert.equal(request.type, "apiRows");
    assert.ok(request.ids.length && request.ids.length < routes.length);
    assert.equal(byClass("api-head")[0].children[0].getAttribute("rx"), "12");
    byClass("api-region-head")[0].click();
    window.emitMessage({ ...request, cards: request.ids.map(id => [id, board.rows(id)]) });
    assert.equal(byClass("overview").length, 12);
    assert.equal(byClass("api-row").length, 0);
});

test("API protocol selector only appears for mixed boards and follows navigation and Back", () => {
    const { elements, posted, window } = loadMapWebview();
    const { apiMap } = require("../out/map-api");
    const { MapExplorer } = require("../out/map-explorer");
    const file = "app/main.py";
    const get = { file, method: "GET", path: "/feed", source: "fastapi", line: 1 };
    const socket = { ...get, method: "WS", protocol: "ws", line: 4 };
    const load = routes => apiMap(new MapExplorer({ modules: { a: [] }, modulePackages: { a: "app" },
        files: { [file]: "a" }, routes, findings: [], pages: [] }));
    const board = load([get, socket]);
    let revision = 0;
    const render = (at, source = board) => window.emitMessage({ type: "state", revision: ++revision, root: "a",
        roots: [], group: "", view: "api", views: [], groups: [], scene: source.scene(at, { width: 820, height: 600 }) });
    const selector = elements.get("api-protocol"), info = elements.get("api-info");
    const chips = () => info.findAll(n => n.classList.contains("api-verb")).map(n => n.textContent);
    render({}, load([get]));
    assert.equal(selector.hidden, true);
    render({ pkg: "app" });
    assert.equal(selector.hidden, false);
    assert.deepEqual(selector.children.map(o => o.textContent), ["All protocols", "HTTP (1)", "WS · WebSocket (1)"]);
    assert.deepEqual(chips(), ["GET 1", "WS 1"]);
    const tallies = () => elements.get("viewport").findAll(n => n.classList.contains("api-tally")).map(n => n.textContent);
    assert.deepEqual(tallies().sort(), ["HTTP · 1 endpoint", "WS · 1 endpoint"]);
    selector.value = "ws";
    selector.dispatch("change");
    assert.deepEqual(posted.at(-1).at, { catalog: "api", pkg: "app", protocol: "ws" });
    render(posted.at(-1).at);
    assert.equal(selector.children.find(o => o.selected).value, "ws");
    assert.deepEqual(chips(), ["WS 1"]);
    assert.deepEqual(tallies(), ["1 endpoint"]);
    assert.equal(info.findAll(n => /HTTP version|Compression|OpenAPI/.test(n.textContent)).length, 0);
    elements.get("viewport").findAll(n => n.classList.contains("api-row"))[0].click();
    assert.equal(posted.at(-1).at.protocol, "ws");
    render(posted.at(-1).at);
    elements.get("back").click();
    assert.deepEqual(posted.at(-1).at, { catalog: "api", pkg: "app", protocol: "ws" });
    render(posted.at(-1).at);
    selector.value = "";
    selector.dispatch("change");
    assert.deepEqual(posted.at(-1).at, { catalog: "api", pkg: "app" });
    render({}, load([socket]));
    assert.equal(selector.hidden, true);
    assert.deepEqual(chips(), ["WS 1"]);
});

test("API info aggregates source links and keeps missing declarations inside coverage", () => {
    const { elements, posted, window } = loadMapWebview();
    const { apiMap } = require("../out/map-api");
    const { MapExplorer } = require("../out/map-explorer");
    const file = "routes.py";
    const routes = ["DELETE", "GET", "POST"].map((method, i) => ({ file, method, path: "/docs", source: "fastapi-router", line: i + 1 }));
    const apiSettings = [5, 6, 8].map(line => ({ kind: "auth", package: "", file, value: "HTTP Basic", line }));
    const board = apiMap(new MapExplorer({ modules: { a: [] }, files: { [file]: "a" }, routes, apiSettings, findings: [], pages: [] }));
    const scene = board.scene({}, { width: 800, height: 600 });
    window.emitMessage({ type: "state", revision: 3, root: "a", roots: [], group: "", view: "api", views: [], groups: [], scene });
    const panel = elements.get("api-info");
    assert.deepEqual(panel.findAll(n => n.classList.contains("api-verb")).map(n => n.textContent), ["GET 1", "POST 1", "DELETE 1"]);
    assert.deepEqual(panel.findAll(n => n.tagName === "summary").map(n => n.textContent), ["HTTP Basic ×3", "Analysis coverage"]);
    const coverage = panel.findAll(n => n.classList.contains("api-coverage"))[0];
    assert.equal(coverage.hasAttribute("open"), false);
    assert.ok(coverage.findAll(n => n.textContent === "Unresolved mounts").length);
    assert.equal(panel.findAll(n => /unknown/i.test(n.textContent)).length, 0);
    const links = panel.findAll(n => n.classList.contains("api-source-link"));
    assert.equal(links.length, 3);
    links[1].click();
    assert.equal(posted.at(-1).line, 6);
    assert.equal(posted.at(-1).file, file);
});

test("the API canvas loads only visible rows on zoom and rejects stale replies", () => {
    const { elements, posted, window } = loadMapWebview();
    const { apiMap } = require("../out/map-api");
    const { MapExplorer } = require("../out/map-explorer");
    const routes = Array.from({ length: 1000 }, (_, i) =>
        ({ method: "DELETE", path: "/orders/" + i, file: "a.py", handler: "handle", line: i + 1, source: "fastapi" }));
    const board = apiMap(new MapExplorer({ modules: { a: [] }, files: { "a.py": "a" }, routes, findings: [], pages: [] }));
    const scene = board.scene({}, { width: 800, height: 600 });
    window.emitMessage({ type: "state", revision: 3, root: "a", roots: [], group: "", view: "api", views: [], groups: [], scene });
    const canvas = elements.get("viewport"), rows = () => canvas.findAll(n => n.hasAttribute("data-route"));
    assert.ok(!posted.some(m => m.type === "apiRows"));
    canvas.findAll(n => n.classList.contains("api-head"))[0].dispatch("keydown", { key: "Enter", stopPropagation() {} });
    const request = posted.at(-1);
    assert.equal(request.type, "apiRows");
    assert.ok(request.ids.length && request.ids.length <= 40);
    const cards = request.ids.map(id => [id, board.rows(id)]);
    window.emitMessage({ ...request, revision: 2, cards });
    assert.equal(rows().length, 0);
    window.emitMessage({ ...request, cards });
    assert.ok(rows().length < 1000);
    assert.equal(rows()[0].children.find(n => n.classList.contains("api-hit")).getAttribute("rx"), "5");
    assert.match(rows()[0].getAttribute("aria-label"), /DELETE \/orders/);
    rows()[0].dispatch("keydown", { key: " ", stopPropagation() {} });
    assert.equal(posted.at(-1).at.catalog, "api");
    const camera = canvas.getAttribute("transform");
    elements.get("api-toggle").click();
    assert.equal(elements.get("api-info").hidden, true);
    assert.equal(canvas.getAttribute("transform"), camera);
    elements.get("api-toggle").click();
    assert.equal(canvas.getAttribute("transform"), camera);
});

function loadPanel() {
    let createdHtml = "";
    let receive;
    const messages = [], opened = [], choices = [];
    const vscode = {
        TabInputText: class { constructor(uri) { this.uri = uri; } },
        ViewColumn: { Active: 1, Beside: -2 },
        Uri: {
            joinPath: (...parts) => parts.join("/"),
            file: p => p
        },
        window: {
            createWebviewPanel: () => ({
                webview: {
                    html: "",
                    asWebviewUri: uri => String(uri),
                    onDidReceiveMessage: fn => { receive = fn; return { dispose() {} }; },
                    postMessage: async message => { messages.push(message); return true; }
                },
                onDidDispose: () => ({ dispose() {} }),
                reveal() {},
                dispose() {}
            }),
            showTextDocument: async file => { opened.push(file); },
            showQuickPick: async files => { choices.push(files); return files.at(-1); },
            showWarningMessage: message => assert.fail(message)
        }
    };
    const load = Module._load;
    Module._load = function (id, ...args) {
        if (id === "vscode") return vscode;
        return load.call(this, id, ...args);
    };
    const panelPath = require.resolve("../out/map-panel");
    delete require.cache[panelPath];
    let MapPanel;
    try {
        ({ MapPanel } = require("../out/map-panel"));
    } finally {
        Module._load = load;
    }

    const originalCreate = vscode.window.createWebviewPanel;
    vscode.window.createWebviewPanel = (...args) => {
        const panel = originalCreate(...args);
        Object.defineProperty(panel.webview, "html", {
            get: () => createdHtml,
            set: v => { createdHtml = v; }
        });
        return panel;
    };
    return { MapPanel, vscode, openMapFile: require(panelPath).openMapFile,
        html: () => createdHtml, messages, opened, choices, send: message => receive(message) };
}

test("repeated map clicks reuse inactive tabs, respect editor moves and retain the requested line", async () => {
    const { vscode, openMapFile } = loadPanel();
    const groups = [{ viewColumn: 3, tabs: [] }];
    vscode.window.tabGroups = { all: groups };
    const calls = [];
    vscode.window.showTextDocument = async (uri, opts) => {
        calls.push([uri,opts.viewColumn,opts.selection]);
        if (opts.viewColumn === -2) groups[0].tabs.push({ input: new vscode.TabInputText(uri) });
    };
    const line = { line: 42 };
    await Promise.all([openMapFile("one.py"),openMapFile("one.py",line)]);
    groups[0].viewColumn = 2;
    await openMapFile("one.py");
    await openMapFile("other/one.py");
    assert.deepEqual(calls, [["one.py",-2,undefined],["one.py",3,line],["one.py",2,undefined],["other/one.py",-2,undefined]]);
});

test("files never cover a map that is on screen", async t => {
    const { MapPanel, vscode, openMapFile } = loadPanel();
    const create = vscode.window.createWebviewPanel;
    let view;
    vscode.window.createWebviewPanel = (...args) => (view = Object.assign(create(...args), { visible: true, viewColumn: 1 }));
    vscode.ViewColumn = { ...vscode.ViewColumn, Nine: 9 };
    const panel = MapPanel.show("ext", { roots: () => [], groups: () => [], current: async () => undefined });
    t.after(() => panel.dispose());
    assert.equal(view.iconPath, "ext/media/map-tab.svg");
    const column = (count, active, map, reserved) => {
        const all = Array.from({ length: count }, (_, i) => ({ viewColumn: i + 1, tabs: [] }));
        vscode.window.tabGroups = { all, activeTabGroup: all[active - 1] };
        view.viewColumn = map;
        return panel.fileColumn(reserved);
    };
    assert.equal(column(1, 1, 1), 2, "a new group on the right");
    assert.equal(column(2, 1, 1), 2);
    assert.equal(column(2, 2, 1, 2), 3, "the controls stay visible too");
    assert.equal(column(2, 2, 2), 1, "code already open on the left is reused");
    assert.equal(column(3, 2, 2), 3, "the right side comes first");
    assert.equal(column(3, 1, 2), 1, "the group in use is kept");
    assert.equal(column(9, 9, 9, 8), 7);
    // A previous jump has left focus in the source group. Beside would now split it again.
    const source = [];
    vscode.window.showTextDocument = async (uri, opts) => { source.push([uri, opts.viewColumn, opts.selection]); };
    column(2, 2, 1);
    await openMapFile("api/auth.py", { line: 1 });
    await openMapFile("api/routes/items.py", { line: 5 });
    assert.deepEqual(source, [["api/auth.py", 2, { line: 1 }], ["api/routes/items.py", 2, { line: 5 }]]);
    const calls = [], copy = { viewColumn: 1, tabs: [{ input: new vscode.TabInputText("one.py") }] };
    vscode.window.showTextDocument = async (uri, opts) => { calls.push(opts.viewColumn); };
    vscode.window.tabGroups = { all: [copy], activeTabGroup: copy };
    view.viewColumn = 1;
    await openMapFile("one.py");
    view.visible = false;
    assert.equal(panel.fileColumn(), undefined, "a covered map changes nothing");
    await openMapFile("one.py");
    assert.deepEqual(calls, [-2, 1]);
});

test("first scan cannot read historical snapshots, refresh locally or trust a stale scan click", async t => {
    const { MapPanel, messages, send } = loadPanel();
    const calls = [];
    const panel = MapPanel.show("ext", {
        roots: () => [{ id: "a", name: "Portal" }], status: async () => "required",
        current: async () => calls.push("current"), groups: () => { calls.push("history"); return []; },
        refresh: async () => calls.push("refresh"), scan: async root => calls.push(root)
    });
    t.after(() => panel.dispose());
    await send({ type: "ready", state: { root: "a", group: "old" } });
    const state = messages.at(-1);
    assert.ok(state.setup);
    assert.deepEqual(state.scene.nodes, []);
    const { elements, posted, window } = loadMapWebview();
    window.emitMessage(state);
    assert.ok(elements.get("refresh").hidden);
    assert.equal(elements.get("setup").hidden, false);
    await send({ type: "refresh", root: "a" });
    await send({ type: "scan", root: "a", revision: state.revision - 1 });
    assert.deepEqual(calls, []);
    elements.get("first-scan").click();
    await send(posted.at(-1));
    assert.deepEqual(calls, ["a"]);
    window.emitMessage({ ...state, setup: false });
    assert.ok(elements.get("setup").hidden);
    assert.equal(elements.get("refresh").hidden, false);
});

test("Commands requires a declaration even with a CLI hint or a saved Show all views preference, and keeps removed commands in a diff", async t => {
    const { MapPanel, messages, send } = loadPanel();
    const { elements, window, posted } = loadMapWebview();
    const app = { modules: { app: [] }, files: { "app/main.py": "app" }, routes: [], pages: [], tables: {}, enums: {}, findings: [] };
    const hinted = { ...app, profiles: { app: "cli" }, commands: [] };
    const tool = { ...app, commands: [{ name: "check", file: "app/main.py", line: 4 }] };
    const panel = MapPanel.show("ext", {
        roots: () => [{ id: "app", name: "App" }, { id: "tool", name: "Tool" }],
        preferences: { get: (key, fallback) => key === "owlr.map.allViews" ? true : fallback },
        current: async root => root === "tool" ? tool : hinted,
        groups: root => root === "app" ? [{ id: "change", before: "a", after: "b", title: "Removed", summary: "" }] : [],
        snapshot: async (_, id) => id === "a" ? tool : hinted
    });
    t.after(() => panel.dispose());
    const render = async message => {
        await send(message);
        const state = messages.at(-1);
        window.emitMessage(state);
        return state;
    };
    const tab = () => elements.get("tabs").children.find(b => b.textContent === "Commands" && !b.hidden);
    const restored = await render({ type: "ready", state: { root: "app", view: "commands" } });
    assert.equal(restored.view, "architecture");
    assert.deepEqual(restored.views.map(v => v.id), ["architecture", "structure"]);
    assert.equal(tab(), undefined);
    await render({ type: "root", root: "tool" });
    assert.deepEqual(elements.get("tabs").children.map(b => b.textContent), ["Architecture", "Structure", "Commands"]);
    tab().click();
    assert.equal((await render(posted.at(-1))).scene.nodes[0].label, "check");
    assert.equal((await render({ type: "root", root: "app" })).view, "architecture");
    assert.equal(tab(), undefined);
    await render({ type: "group", root: "app", id: "change" });
    tab().click();
    assert.equal((await render(posted.at(-1))).scene.nodes[0].status, "removed");
    assert.equal((await render({ type: "group", root: "app", id: "" })).view, "architecture");
    assert.equal(tab(), undefined);
});

test("equal-sized tab sets replace their labels and click targets when the snapshot changes", async t => {
    const { MapPanel, messages, send } = loadPanel();
    const { elements, window, posted } = loadMapWebview();
    const file = "main.py";
    const base = { modules: { app: [] }, files: { [file]: "app" }, routes: [], pages: [], tables: {}, enums: {},
        relations: [], findings: [], responsibilities: { [file]: { kind: "pages" } } };
    let model = { ...base, pages: [{ file, path: "/" }] };
    const panel = MapPanel.show("ext", {
        roots: () => [{ id: "a", name: "App" }], current: async () => model, groups: () => []
    });
    t.after(() => panel.dispose());
    const render = async message => {
        await send(message);
        window.emitMessage(messages.at(-1));
        return messages.at(-1).view;
    };
    assert.equal(await render({ type: "ready", state: { root: "a", view: "pages" } }), "pages");
    const tabs = () => elements.get("tabs").children;
    assert.equal(tabs().at(-1).textContent, "Pages");
    for (const [label, facts] of [
        ["API", { routes: [{ file, method: "GET", path: "/", handler: "index" }] }],
        ["Data", { resources: { [file]: ["Redis"] } }]
    ]) {
        model = { ...base, ...facts };
        await panel.update();
        window.emitMessage(messages.at(-1));
        assert.equal(panel.view, "architecture");
        assert.deepEqual(tabs().map(b => b.textContent), ["Architecture", "Structure", label]);
        tabs().at(-1).click();
        assert.equal(await render(posted.at(-1)), label.toLowerCase());
        assert.ok(panel.scene.nodes.length);
    }
    // A folder classification alone must not leave a shortcut to a hidden catalog.
    await render({ type: "view", view: "architecture" });
    const inspectPages = async () => {
        const area = panel.scene.nodes.find(n => n.area === "pages");
        await send({ type: "inspect", id: area.id, root: "a", group: "", revision: panel.revision });
        return messages.at(-1).data.pages;
    };
    assert.equal(await inspectPages(), undefined);
    model = { ...base, pages: [{ file, path: "/" }] };
    await panel.update();
    assert.equal(await inspectPages(), "");
});

test("a workspace refresh in progress cannot consume a navigation request for a different root", async t => {
    const { MapPanel, messages, send } = loadPanel();
    const model = { modules: { lib: [] }, files: { "lib/a.dart": "lib" }, findings: [], routes: [], pages: [] };
    let release, loaded;
    const started = new Promise(resolve => { loaded = resolve; });
    const pending = new Promise(resolve => { release = resolve; });
    const panel = MapPanel.show("/ext", {
        roots: () => [{ id: "a", name: "Alpha" }, { id: "b", name: "Beta" }], groups: () => [],
        current: async id => { if (id === "a") { loaded(); await pending; } return model; }
    });
    t.after(() => panel.dispose());
    const first = send({ type: "ready", workspace: true });
    await started;
    const visit = send({ type: "root", root: "b", file: "lib/a.dart" });
    release();
    await visit;
    assert.equal(messages.at(-1).root, "b");
    assert.equal(messages.at(-1).scene.navigation.reveal, "file:lib/a.dart");
    await send({ type: "size", width: 345, height: 444, revision: messages.at(-1).revision, anchor: "file:lib/a.dart" });
    assert.equal(messages.at(-1).scene.navigation.reveal, "file:lib/a.dart");
    assert.equal(messages.at(-1).retained, true);
    const count = messages.length;
    await first;
    await panel.update();
    assert.equal(messages.length, count);
    await send({ type: "ready", state: { root: "b" } });
    assert.equal(messages.length, count + 1, "a reloaded webview still receives its first scene");
});

test("the workspace keeps duplicate paths distinct and stale selections cannot switch roots", async t => {
    const { MapPanel, messages, send } = loadPanel();
    const roots = [{ id: "a", name: "Alpha" }, { id: "b", name: "Beta" }];
    const file = "lib/main.dart";
    const model = { modules: { lib: [] }, files: { [file]: "lib" }, findings: [], routes: [], pages: [] };
    const panel = MapPanel.show("/ext", {
        roots: () => roots, current: async () => model, groups: () => [],
        workspace: async () => [{ from: 0, to: 1, caller: file, handler: file, request: "GET /status" }]
    });
    t.after(() => panel.dispose());
    await send({ type: "ready", workspace: true });
    const { revision, root, group, scene } = messages.at(-1);
    assert.deepEqual(messages.at(-1).views.map(v => v.id), ["architecture"]);
    assert.equal(scene.edges[0].style, "candidate");
    const scope = { revision, root, group };
    await send({ ...scope, type: "inspect", id: "root:0", peer: "root:1" });
    assert.equal(messages.at(-1).data.references[0].toRoot, "b");
    await send({ ...scope, type: "search", query: "main.dart", request: 1 });
    assert.deepEqual(messages.at(-1).hits.map(h => [h.kind, h.root, h.file]), [["file", "a", file], ["file", "b", file]]);
    await send({ ...scope, type: "search", query: "Beta/lib", request: 2 });
    assert.deepEqual(messages.at(-1).hits.map(h => h.root), ["b"]);
    await send({ ...scope, type: "search", query: "alp", request: 3 });
    assert.deepEqual(messages.at(-1).hits.map(h => [h.kind, h.root]), [["repository", "a"]]);
    await send({ type: "root", revision, root: "b", file });
    assert.equal(messages.at(-1).scene.navigation.reveal, "file:" + file);
    await send({ type: "root", revision, root: "a", file });
    await send({ ...scope, type: "inspect", id: "root:1" });
    assert.equal(messages.at(-1).root, "b");
});

test("Last AI Changes ignores stale replies, Follow moves only on request and Cleanup clears its masks on close", async () => {
    const { elements, posted, window } = loadMapWebview();
    const nodes = ["file:src/main.rs", "file:src/other.rs"].map((id, i) => ({ id, kind: "file", file: id.slice(5),
        status: "same", label: id.slice(9), x: i * 260, y: 0, w: 240, h: 66 }));
    const state = { type: "state", revision: 3, root: "a", roots: [], group: "", view: "architecture",
        views: [], groups: [], searchable: true, scene: { width: 540, height: 120, groups: [], nodes,
            edges: [{ from: nodes[0].id, to: nodes[1].id, style: "dep", status: "same" }] } };
    window.emitMessage(state);
    const { changes: impact, cleanup } = footer(elements);
    const lens = name => posted.filter(m => m.type === "lens" && m.lens === name && !m.stream).at(-1);
    const card = elements.get("viewport").querySelector('[data-id="file:src/main.rs"]');
    assert.ok(card.getAttribute("aria-label").includes("Rust"));
    assert.ok(card.findAll(n => n.getAttribute("data-tech") === "Rust" && n.tagName === "svg").length);
    impact.click();
    const first = posted.at(-1);
    const report = { selected: "task", summary: "1 changed", marks: [[nodes[0].id, "edited"]], latest: { file: "src/main.rs", time: 1 } };
    window.emitMessage({ ...first, revision: 1, report });
    assert.equal(card.hasAttribute("data-impact"), false);
    window.emitMessage({ ...first, report });
    assert.equal(card.getAttribute("data-impact"), "edited");
    const update = async (time, root) => {
        window.emitMessage({ type: "impactChanged", root: "a" });
        await new Promise(resolve => setTimeout(resolve, 120));
        window.emitMessage({ ...posted.at(-1), report: { ...report, latest: { file: "src/main.rs", root, time } } });
    };
    await update(2);
    assert.equal(posted.filter(m => m.type === "navigate").length, 0);
    const follow = elements.get("follow");
    assert.equal(follow.getAttribute("aria-pressed"), "false");
    follow.click();
    assert.equal(follow.getAttribute("aria-pressed"), "true");
    await update(3);
    assert.equal(posted.at(-1).file, "src/main.rs");
    assert.equal(posted.at(-1).type, "navigate");
    await update(3, "b");
    assert.deepEqual({ ...posted.at(-1) }, { type: "root", root: "b", file: "src/main.rs", revision: 3 });
    cleanup.click();
    window.emitMessage({ ...lens("cleanup"), report: { summary: "1 candidate", hidden: [nodes[0].id] } });
    assert.equal(card.hasAttribute("data-impact"), false);
    assert.ok(elements.get("viewport").querySelectorAll("[data-masked]").length >= 2);
    cleanup.click();
    assert.equal(elements.get("viewport").querySelectorAll("[data-masked]").length, 0);
});

test("a click or Space inspects, the arrow and Enter explore, stale inspector replies are ignored", () => {
    const { elements, posted, window } = loadMapWebview();
    const node = { id: "m:lib", label: "lib", kind: "module", module: "lib", target: { module: "lib" },
        x: 0, y: 0, w: 200, h: 60, status: "same" };
    window.emitMessage({ type: "state", revision: 3, inspectable: true, root: "a", roots: [], group: "",
        view: "architecture", views: [], groups: [], scene: { width: 250, height: 100, groups: [], edges: [], nodes: [node] } });
    const card = elements.get("viewport").querySelector('[data-id="m:lib"]');
    card.click();
    const inspect = posted.at(-1);
    assert.equal(inspect.type, "inspect");
    const details = require("../out/map-relations").details("<b>untrusted</b>");
    window.emitMessage({ ...inspect, type: "details", revision: 2, data: details });
    assert.ok(elements.get("inspector").hidden);
    window.emitMessage({ ...inspect, type: "details", data: details });
    assert.equal(elements.get("inspector-body").children[0].textContent, "<b>untrusted</b>");
    assert.ok(!elements.get("inspector").hidden);
    elements.get("dismiss").click();
    assert.ok(elements.get("inspector").hidden);
    card.dispatch("keydown", { key: " " });
    assert.equal(posted.at(-1).type, "inspect");
    card.dispatch("click", { target: card.children.find(el => el.classList.contains("expand")) });
    assert.equal(posted.at(-1).type, "navigate");
    card.dispatch("keydown", { key: "Enter" });
    assert.deepEqual(posted.at(-1).at, node.target);
});

test("closing the inspector after panning away restores focus without moving the map", () => {
    const { elements, posted, window } = loadMapWebview();
    const node = { id: "m:lib", label: "lib", kind: "module", module: "lib", status: "same", x: 0, y: 0, w: 200, h: 60 };
    window.emitMessage({ type: "state", revision: 1, inspectable: true, root: "a", roots: [], group: "",
        view: "architecture", views: [], groups: [], scene: { width: 250, height: 100, groups: [], edges: [], nodes: [node] } });
    const viewport = elements.get("viewport"), svg = elements.get("canvas");
    const card = viewport.querySelector('[data-id="m:lib"]');
    let focused = false;
    card.addEventListener("focus", () => { focused = true; });
    card.dispatch("keydown", { key: " " });
    window.emitMessage({ ...posted.at(-1), type: "details", data: require("../out/map-relations").details("lib") });
    assert.equal(elements.get("inspector").hidden, false);
    svg.dispatch("pointerdown", { clientX: 100, clientY: 100, pointerId: 1 });
    svg.dispatch("pointermove", { clientX: -900, clientY: 100 });
    svg.dispatch("pointerup");
    const before = viewport.getAttribute("transform");
    elements.get("dismiss").click();
    assert.equal(focused, true);
    assert.equal(viewport.getAttribute("transform"), before);
    card.dispatch("blur");
    card.focus();
    assert.notEqual(viewport.getAttribute("transform"), before, "keyboard navigation still reveals off-screen cards");
});

test("the footer hides warning badges, the inspector keeps listing warnings, also after a redraw", () => {
    const { elements, posted, window } = loadMapWebview();
    const node = { id: "pkg:web", label: "web", kind: "package", target: { pkg: "web" },
        x: 0, y: 0, w: 200, h: 60, status: "same", findings: ["layer-violation: Direct access via Prisma",
            ...Array.from({ length: 5 }, (_, i) => "orphan-page: No link to <page" + i + ">")] };
    const state = { type: "state", revision: 3, inspectable: true, root: "a", roots: [], group: "", searchable: true,
        view: "architecture", views: [], groups: [], scene: { width: 250, height: 100, groups: [], edges: [], nodes: [node] } };
    const body = elements.get("inspector-body"), canvas = elements.get("canvas");
    const byText = text => body.findAll(n => n.textContent === text)[0];
    const inspect = () => {
        elements.get("viewport").querySelector('[data-id="pkg:web"]').click();
        window.emitMessage({ ...posted.at(-1), type: "details", data: require("../out/map-relations").details("web") });
    };
    window.emitMessage(state);
    const { warnings } = footer(elements);
    assert.deepEqual([warnings.hidden, warnings.getAttribute("aria-pressed"), warnings.children.at(-1).textContent], [false, "true", "1"]);
    inspect();
    assert.ok(byText("Warnings · 6") && byText("Direct database access"));
    assert.equal(body.findAll(n => n.type === "checkbox").length, 0);
    assert.ok(!byText("No link to <page4>"));
    byText("Show more warnings").click();
    assert.ok(byText("No link to <page4>"));
    warnings.click();
    assert.ok(canvas.classList.contains("hide-findings"));
    assert.equal(warnings.getAttribute("aria-pressed"), "false");
    window.emitMessage({ ...state, revision: 4 });
    inspect();
    assert.ok(canvas.classList.contains("hide-findings") && byText("Page without incoming links"));
    window.emitMessage({ ...state, revision: 5, scene: { ...state.scene, nodes: [{ ...node, findings: [] }] } });
    assert.equal(warnings.hidden, true);
    inspect();
    assert.ok(!byText("Warnings · 0"));
    window.emitMessage({ ...state, revision: 6 });
    warnings.click();
    assert.ok(!canvas.classList.contains("hide-findings"));
});

test("selecting a card reveals secondary links and its static path opens the declared schema", () => {
    const { elements, posted, window } = loadMapWebview();
    const nodes = ["pages", "client"].map((id, i) => ({
        id, kind: "module", label: id, area: id, target: { pkg: "app", area: id },
        x: i * 230, y: 0, w: 200, h: 60, status: "same"
    }));
    const edges = [{ from: "pages", to: "client", status: "same", style: "dep", secondary: true }];
    window.emitMessage({ type: "state", revision: 3, inspectable: true, root: "a", roots: [], group: "",
        view: "architecture", views: [], groups: [], scene: { width: 470, height: 100, groups: [], edges, nodes } });
    const viewport = elements.get("viewport");
    const edge = viewport.findAll(el => el.classList.contains("edge"))[0];
    assert.ok(edge.classList.contains("secondary"));
    const card = viewport.querySelector('[data-id="pages"]');
    card.dispatch("pointerenter");
    card.click();
    card.dispatch("pointerleave");
    assert.ok(edge.classList.contains("highlight"));
    const data = require("../out/map-relations").details("Pages");
    data.trace = { steps: [{ file: "lib/items.dart", via: "GET /items", candidate: true }], model: "items", label: "Items" };
    window.emitMessage({ ...posted.at(-1), type: "details", data });
    const inspector = elements.get("inspector-body");
    assert.ok(inspector.children.some(n => n.textContent.includes("Candidate · GET /items")));
    inspector.children.find(n => n.textContent === "Schema · Items").click();
    assert.equal(posted.at(-1).at.data, "items");
    elements.get("dismiss").click();
    card.dispatch("blur");
    assert.ok(!edge.classList.contains("highlight"));
});

test("Structure searches the captured inventory, keeps its own location and never rescans", async t => {
    const { MapPanel, messages, send } = loadPanel();
    const model = {
        graphVersion: 1, modules: { app: [] }, modulePackages: { app: "app" },
        files: { "app/lib/main.dart": "app" }, responsibilities: { "app/lib/main.dart": { kind: "entry", source: "scanner" } },
        support: { documentation: ["app/docs/guide.md"] }, structureFiles: ["app/pubspec.yaml"],
        components: { app: { path: "app", name: "Client", kind: "frontend" } },
        findings: [], routes: [], pages: [], tables: {}, enums: {}
    };
    let scans = 0;
    const panel = MapPanel.show("/ext", {
        roots: () => [{ id: "a", name: "Alpha" }], current: async () => { scans++; return model; },
        snapshot: async () => assert.fail(), groups: () => [], refresh: async () => assert.fail()
    });
    t.after(() => panel.dispose());
    await send({ type: "ready", width: 900, height: 600 });
    const context = () => ({ root: "a", group: "", revision: panel.revision });
    await send({ ...context(), type: "navigate", at: { pkg: "app" } });
    assert.equal(panel.scene.nodes[0].label, "Entry points");
    await send({ type: "view", view: "structure" });
    assert.equal(panel.scene.navigation.at.tree, "app");
    assert.deepEqual(panel.scene.nodes.map(n => n.label), ["docs", "lib", "pubspec.yaml"]);
    await send({ ...context(), type: "search", query: "guide", request: 5 });
    assert.deepEqual(messages.at(-1).hits.map(h => h.file), ["app/docs/guide.md"]);
    await send({ ...context(), type: "navigate", file: "app/docs/guide.md" });
    const rev = panel.revision;
    await send({ ...context(), type: "navigate", file: "../elsewhere" });
    assert.equal(panel.revision, rev);
    await send({ type: "size", width: 430, height: 350 });
    assert.equal(panel.scene.navigation.reveal, "file:app/docs/guide.md");
    await send({ type: "view", view: "architecture" });
    assert.equal(panel.scene.nodes[0].area, "entry");
    await send({ type: "view", view: "structure" });
    assert.deepEqual(panel.scene.navigation.trail.map(c => c.label), ["Alpha", "app", "docs"]);
    assert.equal(scans, 1);
    await panel.visit("a", {}, "app/pubspec.yaml");
    assert.equal(panel.view, "structure");
    assert.equal(panel.scene.navigation.reveal, "file:app/pubspec.yaml");
});

test("drilling, global file search and navigation reuse the folder snapshot and reject stale requests", async t => {
    const { MapPanel, messages, send } = loadPanel();
    const model = {
        modules: { app: [] }, files: { "app/lib/main.dart": "app", "app/lib/widgets/card.dart": "app" },
        findings: [], routes: [], pages: [], tables: {}, enums: {}
    };
    let scans = 0;
    const panel = MapPanel.show("/ext", {
        roots: () => [{ id: "a", name: "Alpha" }, { id: "b", name: "Beta" }],
        current: async () => { scans++; return model; },
        snapshot: async () => assert.fail(), groups: () => [], refresh: async () => {}
    });
    t.after(() => panel.dispose());
    await send({ type: "ready", width: 580, height: 410 });
    const context = () => ({ root: messages.at(-1).root, group: "", revision: messages.at(-1).revision });
    const first = context();
    assert.ok(!JSON.stringify(messages.at(-1)).includes("card.dart"));
    await send({ ...first, type: "navigate", at: messages.at(-1).scene.nodes[0].target });
    const directory = messages.at(-1).scene.nodes[0];
    assert.equal(directory.label, "lib");
    const current = context();
    panel.activity("a", path.resolve("a/app/lib/main.dart"), "Codex");
    assert.ok(messages.at(-1).ids.includes(directory.id));
    const count = messages.length;
    await send({ ...first, type: "navigate", at: {} });
    await send({ ...first, type: "search", query: ".dart", request: 1 });
    await send({ ...current, type: "navigate", file: "../elsewhere" });
    assert.equal(messages.length, count);
    await send({ ...current, type: "search", query: "Card", request: 2 });
    assert.deepEqual(messages.at(-1).hits.map(h => [h.kind, h.file]), [["file", "app/lib/widgets/card.dart"]]);
    await send({ ...current, type: "navigate", file: messages.at(-1).hits[0].file });
    const nav = messages.at(-1).scene.navigation;
    assert.deepEqual(nav.trail.map(c => c.label), ["Alpha", "app", "lib", "widgets"]);
    assert.equal(nav.reveal, "file:app/lib/widgets/card.dart");
    await send({ type: "size", width: 400, height: 380 });
    assert.equal(scans, 1);
    await send({ type: "root", root: "b" });
    assert.equal(messages.at(-1).scene.navigation.trail.length, 1);
    await send({ type: "root", root: "a" });
    assert.deepEqual(messages.at(-1).scene.navigation.at, nav.at);
});

test("map panel HTML exposes the SVG as a group container instead of a single image", () => {
    const { MapPanel, html } = loadPanel();
    const instance = MapPanel.show("/ext", {
        roots: () => [],
        current: async () => undefined,
        snapshot: async () => undefined,
        groups: () => [],
        refresh: async () => {}
    });
    instance.dispose();
    const createdHtml = html();

    assert.match(createdHtml, /<svg id="canvas" role="group" aria-label="Project map">/);
    assert.match(createdHtml, /<div id="fit-area" aria-hidden="true"><\/div>/);
    assert.doesNotMatch(createdHtml, /<svg[^>]*id="canvas"[^>]*role="img"/);
    assert.match(createdHtml, /<nav id="tabs" aria-label="Views"><\/nav>/);
    assert.match(createdHtml, /<button class="action" id="fit"/);
    assert.match(createdHtml, /<button id="refresh"[^>]*>Scan<\/button>/);
    assert.match(createdHtml, /<button id="scan" aria-haspopup="menu"/);
    assert.match(createdHtml, /<div id="zoom"[^>]*>\s*<button class="action" id="follow" aria-pressed="false"/);
});

test("switching folders cannot open files, replay an old comparison or receive activity from another root", async t => {
    const { MapPanel, messages, opened, choices, send } = loadPanel();
    const root = dir => require("node:fs").realpathSync(path.resolve(__dirname, "..", dir));
    const a = root("media"), b = root("src");
    const reads = [], refreshed = [];
    const model = { modules: { app: [] }, files: { "map.js": "app", "map.css": "app" }, findings: [], routes: [], pages: [], tables: {}, enums: {} };
    const panel = MapPanel.show("/ext", {
        roots: () => [{ id: a, name: "a" }, { id: b, name: "b" }],
        current: async () => model,
        snapshot: async (folder, id) => { reads.push([folder, id]); return model; },
        groups: folder => folder === a ? [{ id: "shared", before: "a0", after: "a1", title: "edit", summary: "changed" }] : [],
        refresh: async root => { refreshed.push(root); }
    });
    t.after(() => panel.dispose());
    await send({ type: "ready", state: { root: a, group: "shared" } });
    assert.deepEqual(reads, [[a, "a0"], [a, "a1"]]);
    await send({ type: "open", root: a, module: "app" });
    assert.deepEqual(choices, [["map.css", "map.js"]]);
    await send({ type: "root", root: b });
    assert.equal(messages.at(-1).root, b);
    assert.equal(messages.at(-1).group, "");
    assert.deepEqual(messages.at(-1).groups, []);
    assert.equal(reads.length, 2);
    const updates = messages.length;
    await send({ type: "group", root: a, id: "shared" });
    await send({ type: "refresh", root: a });
    assert.equal(messages.length, updates);
    await send({ type: "refresh", root: b });
    assert.deepEqual(refreshed, [b]);
    await send({ type: "open", root: a, file: "map-panel.ts" });
    await send({ type: "open", root: b, file: "../media/map.js" });
    await send({ type: "open", root: b, file: "map-panel.ts" });
    assert.deepEqual(opened, [path.join(a, "map.js"), path.join(b, "map-panel.ts")]);
    const count = messages.length;
    panel.activity(a, path.join(a, "map.js"), "Codex");
    assert.equal(messages.length, count);
});

test("module activation includes the displayed root even after a redraw", () => {
    const { elements, posted, window } = loadMapWebview();
    const view = root => window.emitMessage({
        type: "state", view: "architecture", views: [], groups: [], root, roots: [],
        scene: { width: 250, height: 100, groups: [], edges: [], nodes: [
            { id: "m:app", kind: "module", label: "app", module: "app", detail: "2 files", x: 0, y: 0, w: 120, h: 48, status: "same" }
        ] }
    });
    view("first");
    const old = elements.get("viewport").querySelector('[data-id="m:app"]');
    assert.equal(old.getAttribute("aria-label"), "Browse app, 2 files");
    view("second");
    old.dispatch("keydown", { key: "Enter" });
    assert.deepEqual(posted.at(-1), { type: "open", root: "first", module: "app" });
    const current = elements.get("viewport").querySelector('[data-id="m:app"]');
    current.dispatch("click");
    assert.deepEqual(posted.at(-1), { type: "open", root: "second", module: "app" });
});

test("file-backed map nodes are keyboard focusable with accessible names while decorative elements stay out of tab order", () => {
    const { elements, window } = loadMapWebview();
    const viewport = elements.get("viewport");

    window.emitMessage({
        type: "state",
        view: "pages",
        views: [{ id: "pages", label: "Pages" }],
        group: "",
        groups: [],
        root: "/workspace",
        roots: [{ id: "/workspace", name: "app" }],
        summary: "",
        info: "app",
        scene: {
            width: 500,
            height: 300,
            groups: [{ id: "unreached", label: "Not linked", x: 10, y: 10, w: 180, h: 120, status: "same" }],
            edges: [{ from: "p:/", to: "p:/items", status: "same", style: "nav" }],
            nodes: [
                { id: "layout:layout", kind: "layout", label: "layout", detail: "navigation on every page", rows: [{ text: "-> /items", status: "same" }], x: 20, y: 20, w: 180, h: 60, status: "same" },
                { id: "p:/", kind: "page", label: "/", detail: "app/page.tsx", file: "app/page.tsx", x: 20, y: 120, w: 140, h: 46, status: "same" },
                { id: "p:/items", kind: "page", label: "/items", detail: "items/page.tsx", file: "app/items/page.tsx", x: 220, y: 120, w: 150, h: 46, status: "added", findings: ["orphan-page: no link reaches this page"] }
            ]
        }
    });

    const focusable = viewport.findAll(el => el.hasAttribute("tabindex"));
    assert.deepEqual(focusable.map(el => el.getAttribute("data-id")), ["p:/", "p:/items"]);

    for (const el of focusable) {
        assert.equal(el.getAttribute("tabindex"), "0");
        assert.equal(el.getAttribute("role"), "button");
        assert.ok(el.getAttribute("aria-label"), "each file-backed node needs an accessible name");
    }
    assert.equal(focusable[0].getAttribute("aria-label"), "Open /, app/page.tsx");
    assert.equal(focusable[1].getAttribute("aria-label"), "Open /items, app/items/page.tsx, added");

    const layoutNode = viewport.querySelector('[data-id="layout:layout"]');
    assert.ok(layoutNode);
    assert.equal(layoutNode.hasAttribute("tabindex"), false);
    assert.equal(layoutNode.hasAttribute("role"), false);

    assert.equal(viewport.children[0].getAttribute("aria-hidden"), "true");
    assert.equal(viewport.children[1].getAttribute("aria-hidden"), "true");
});

test("keyboard Enter and Space open the file once through the same path as click, without trapping focus or breaking pan/zoom", () => {
    const { elements, posted, window } = loadMapWebview();
    const canvas = elements.get("canvas");
    const viewport = elements.get("viewport");

    window.emitMessage({
        type: "state",
        view: "pages",
        views: [{ id: "pages", label: "Pages" }],
        group: "",
        groups: [],
        root: "/workspace",
        roots: [{ id: "/workspace", name: "app" }],
        summary: "",
        info: "app",
        scene: {
            width: 400,
            height: 200,
            groups: [],
            edges: [],
            nodes: [
                { id: "p:/items", kind: "page", label: "/items", detail: "items/page.tsx", file: "app/items/page.tsx", x: 50, y: 50, w: 140, h: 46, status: "same" }
            ]
        }
    });

    posted.length = 0;
    const node = viewport.querySelector('[data-id="p:/items"]');
    assert.ok(node);

    node.dispatch("click");
    const enter = node.dispatch("keydown", { key: "Enter" });
    const space = node.dispatch("keydown", { key: " " });
    const repeat = node.dispatch("keydown", { key: "Enter", repeat: true });
    const modified = node.dispatch("keydown", { key: "Enter", ctrlKey: true });
    const tab = node.dispatch("keydown", { key: "Tab" });

    assert.equal(enter.defaultPrevented, true);
    assert.equal(space.defaultPrevented, true);
    assert.equal(repeat.defaultPrevented, false);
    assert.equal(modified.defaultPrevented, false);
    assert.equal(tab.defaultPrevented, false, "Tab must not be intercepted so focus can leave the map");

    assert.deepEqual(posted, [
        { type: "open", root: "/workspace", file: "app/items/page.tsx" },
        { type: "open", root: "/workspace", file: "app/items/page.tsx" },
        { type: "open", root: "/workspace", file: "app/items/page.tsx" }
    ]);

    const beforeTransform = viewport.getAttribute("transform");
    canvas.dispatch("pointerdown", { target: node, clientX: 100, clientY: 100, pointerId: 1 });
    assert.equal(canvas.classList.contains("dragging"), false);

    canvas.dispatch("pointerdown", { clientX: 10, clientY: 10, pointerId: 1 });
    assert.equal(canvas.classList.contains("dragging"), true);
    canvas.dispatch("pointermove", { clientX: 60, clientY: 40 });
    canvas.dispatch("pointerup");
    assert.equal(canvas.classList.contains("dragging"), false);
    const afterPan = viewport.getAttribute("transform");
    assert.notEqual(afterPan, beforeTransform);

    const wheel = canvas.dispatch("wheel", { clientX: 100, clientY: 100, deltaY: -120 });
    assert.equal(wheel.defaultPrevented, true);
    assert.notEqual(viewport.getAttribute("transform"), afterPan);
});

test("map stylesheet defines a visible keyboard focus indicator for file-backed nodes", () => {
    const css = readFileSync(path.resolve(__dirname, "../media/map.css"), "utf8");
    assert.match(css, /\.node\.clickable:focus-visible\s*\{/);
    assert.match(css, /\.node\.clickable:focus-visible\s*>\s*\.shape\s*\{/);
});

function interactiveMap() {
    const app = loadMapWebview();
    const data = {
        type: "state", view: "data", views: [{ id: "data", label: "Data" }, { id: "api", label: "API" }],
        root: "/app", roots: [{ id: "/app", name: "app" }], group: "", groups: [],
        scene: {
            width: 1200, height: 300, groups: [],
            edges: [{ from: "a", to: "b", status: "same", style: "fk" }],
            nodes: [
                { id: "a", kind: "table", label: "Users", file: "schema.sql", rows: [], status: "same", x: 20, y: 20, w: 150, h: 40 },
                { id: "b", kind: "table", label: "Orders", rows: [{ text: "user_id", status: "same" }], status: "same", x: 950, y: 20, w: 150, h: 60 }
            ]
        }
    };
    app.window.emitMessage(data);
    return { ...app, data, viewport: app.elements.get("viewport") };
}

test("map search cycles in both directions across labels, rows and paths, and clears on view change", () => {
    const { elements, viewport, window, data } = interactiveMap();
    const search = elements.get("search");
    const count = elements.get("matches");
    const fit = viewport.getAttribute("transform");
    search.value = "USER";
    search.dispatch("input");
    assert.equal(count.textContent, "1/2");
    const first = viewport.getAttribute("transform");
    assert.notEqual(first, fit);
    search.dispatch("keydown", { key: "Enter" });
    assert.equal(count.textContent, "2/2");
    assert.notEqual(viewport.getAttribute("transform"), first);
    assert.ok(viewport.querySelector('[data-id="b"]').classList.contains("highlight"));
    search.dispatch("keydown", { key: "Enter", shiftKey: true });
    assert.equal(viewport.getAttribute("transform"), first);
    search.value = "missing";
    search.dispatch("input");
    assert.equal(count.textContent, "No results");
    search.dispatch("keydown", { key: "Escape" });
    assert.equal(viewport.getAttribute("transform"), fit);
    search.value = "schema.sql";
    search.dispatch("input");
    assert.equal(count.textContent, "1/1");
    window.emitMessage({ ...data, view: "api" });
    assert.equal(search.value, "");
    assert.equal(count.textContent, "");
    assert.equal(elements.get("tabs").children[1].getAttribute("aria-pressed"), "true");
});

test("search reveals the matching row in a table taller than the viewport", () => {
    const { elements, viewport, window, data } = interactiveMap();
    const table = data.scene.nodes[1];
    table.rows = Array.from({ length: 100 }, (_, i) => ({ text: "column_" + i, status: "same" }));
    table.h = 2036;
    data.scene.height = 2100;
    window.emitMessage(data);
    const search = elements.get("search");
    search.value = "column_98";
    search.dispatch("input");
    const transform = viewport.getAttribute("transform");
    const y = Number(transform.match(/translate\([^,]+,([^)]+)\)/)[1]);
    assert.equal(y + table.y + 40 + 98 * 20, 300);
});

test("highlight follows pointer and keyboard focus, including across live redraws", () => {
    const { window, data, viewport } = interactiveMap();
    const a = viewport.querySelector('[data-id="a"]');
    const b = viewport.querySelector('[data-id="b"]');
    const edge = viewport.findAll(el => el.classList.contains("edge"))[0];
    a.dispatch("focus");
    assert.ok(edge.classList.contains("highlight"));
    b.dispatch("pointerenter");
    assert.ok(b.classList.contains("highlight"));
    b.dispatch("pointerleave");
    assert.ok(a.classList.contains("highlight"));
    window.emitMessage(data);
    const next = viewport.querySelector('[data-id="a"]');
    assert.ok(next.classList.contains("highlight"));
    next.dispatch("blur");
    assert.equal(viewport.findAll(el => el.classList.contains("highlight")).length, 0);
});

test("map sidebars never resize the SVG observed by the layout engine", () => {
    for (const file of ["map-tools.css", "map-api.css"]) {
        const css = readFileSync(path.resolve(__dirname, "../media", file), "utf8");
        assert.doesNotMatch(css, /:has\([^{}]+#canvas\s*\{/);
    }
});

test("opening, switching and closing lists preserves both automatic and manual framing", async () => {
    const { elements, viewport, window, data, posted } = interactiveMap();
    const { changes, git, cleanup, live } = footer(elements);
    const tools = elements.get("map-tools"), svg = elements.get("canvas");
    const camera = () => viewport.getAttribute("transform");
    const refresh = () => window.emitMessage({ ...data, searchable: true });
    elements.get("fit-area").getBoundingClientRect = () => tools.hidden ? svg.getBoundingClientRect()
        : { left: 340, width: 460, height: 600 };
    refresh();
    for (const manual of [false, true]) {
        if (manual) {
            live.click();
            elements.get("zoom-in").click();
            svg.dispatch("pointerdown", { clientX: 45, clientY: 67, pointerId: 1 });
            svg.dispatch("pointermove", { clientX: 145, clientY: 110 });
            svg.dispatch("pointerup");
        }
        const before = camera();
        posted.length = 0;
        for (const button of [changes, git, cleanup, cleanup, git, git, changes, changes]) {
            button.click();
            assert.equal(camera(), before);
            refresh();
            window.resize(); // A pending observer notification for the already fitted canvas.
            assert.equal(camera(), before);
        }
        assert.equal(tools.hidden, true);
        await new Promise(resolve => setTimeout(resolve, 120));
        assert.ok(!posted.some(m => m.type === "size" || m.type === "impactMode"));
    }
});

test("Fit and search use the space beside or above a list without moving the canvas on close", () => {
    const { elements, viewport, window, data } = interactiveMap();
    window.emitMessage({ ...data, searchable: true });
    const { git } = footer(elements), area = elements.get("fit-area");
    const camera = () => viewport.getAttribute("transform");
    const whole = camera();
    git.click();
    area.getBoundingClientRect = () => ({ left: 340, width: 460, height: 600 });
    const search = elements.get("search");
    search.value = "Users";
    search.dispatch("input");
    assert.equal(camera(), "translate(475,260) scale(1)");
    elements.get("fit").click();
    assert.equal(elements.get("scale").textContent, "38%");
    assert.match(camera(), /^translate\(340,/);
    area.getBoundingClientRect = () => ({ left: 0, width: 800, height: 202 });
    elements.get("fit").click();
    assert.equal(camera(), "translate(100,26) scale(0.5)");
    git.click();
    area.getBoundingClientRect = () => elements.get("canvas").getBoundingClientRect();
    assert.equal(camera(), "translate(100,26) scale(0.5)");
    elements.get("fit").click();
    assert.equal(camera(), whole);
});

test("zoom buttons preserve a manual viewport until fit and fit follows panel resizing", () => {
    const { elements, viewport, window, data } = interactiveMap();
    const scale = elements.get("scale");
    assert.equal(scale.textContent, "67%");
    scale.dispatch("click");
    assert.equal(scale.textContent, "100%");
    elements.get("zoom-in").dispatch("click");
    assert.equal(scale.textContent, "125%");
    elements.get("zoom-out").dispatch("click");
    assert.equal(scale.textContent, "100%");
    const before = viewport.getAttribute("transform");
    elements.get("canvas").getBoundingClientRect = () => ({ left: 0, width: 300, height: 400 });
    window.resize();
    window.emitMessage(data);
    assert.equal(viewport.getAttribute("transform"), before);
    elements.get("fit").dispatch("click");
    assert.equal(scale.textContent, "25%");
    elements.get("canvas").getBoundingClientRect = () => ({ left: 0, width: 600, height: 400 });
    window.resize();
    assert.equal(scale.textContent, "50%");
    window.emitMessage({ ...data, scene: { width: 0, height: 0, nodes: [], groups: [], edges: [], empty: "No tables" } });
    assert.equal(elements.get("zoom").hidden, true);
    assert.equal(elements.get("empty").textContent, "No tables");
});

test("infrastructure SVG uses routed selectors, resource icons and keyboard-accessible source rows", () => {
    const { window, elements, posted } = loadMapWebview();
    const { Infrastructure } = require("../out/map-infrastructure");
    const resource = { technology: "Kubernetes", file: "stack.yaml", name: "items", namespace: "demo" };
    const board = new Infrastructure({ infrastructure: [
        { ...resource, kind: "Deployment", line: 2, images: ["items:1"] },
        { ...resource, kind: "Service", line: 12, links: [{ target: 0, candidate: true, relation: "selector" }] }
    ] });
    const scene = board.scene("kubernetes", {}, { width: 1200, height: 600 });
    window.emitMessage({ type: "state", revision: 1, view: "architecture", root: "a", group: "", groups: [], views: [],
        roots: [], inspectable: true, scene });
    const viewport = elements.get("viewport");
    assert.equal(viewport.findAll(el => el.getAttribute("data-tech") === "Kubernetes").length, 2);
    const hit = viewport.findAll(el => el.classList.contains("edge-hit"))[0];
    assert.match(hit.getAttribute("aria-label"), /possible selector/);
    assert.equal(hit.getAttribute("d"), "M" + scene.edges[0].deployment.points.join(" L"));
    const source = viewport.findAll(el => el.classList.contains("schema-action") && el.getAttribute("aria-label").includes("L12"))[0];
    source.dispatch("keydown", { key: "Enter", stopPropagation() {} });
    assert.deepEqual(posted.at(-1), { type: "open", root: "a", group: "", revision: 1, file: "stack.yaml", line: 12 });
});

test("edges reach the container frame and its header stays keyboard accessible", () => {
    const { window, elements } = loadMapWebview();
    const card = { kind: "package", detail: "1 module", status: "same", w: 200, h: 66 };
    const scene = { width: 300, height: 400, edges: [{ from: "pkg:web", to: "pkg:api", style: "dep", status: "same" }],
        groups: [{ id: "container:api", label: "api", member: "pkg:api", deployment: true, candidate: true, status: "same", x: 12, y: 160, w: 216, h: 108 }],
        nodes: [{ ...card, id: "pkg:web", label: "web", x: 20, y: 20, target: { pkg: "web" } },
            { ...card, id: "pkg:api", label: "api", x: 20, y: 194, target: { pkg: "api" } },
            { id: "infra:server", kind: "file", label: "server", detail: "8080:80", technology: "Docker", role: "Service", status: "same",
                chip: "container:api", x: 18, y: 165, w: 204, h: 24, file: "compose.yaml", target: { infra: "containers", item: "infra:server" } }] };
    window.emitMessage({ type: "state", revision: 1, view: "architecture", root: "a", group: "", groups: [], views: [],
        roots: [], inspectable: true, scene });
    const viewport = elements.get("viewport");
    const edge = viewport.findAll(el => el.classList.contains("edge"))[0];
    assert.match(edge.getAttribute("d"), /^M120,86 .* 120,160$/);
    assert.ok(viewport.findAll(el => el.classList.contains("group"))[0].classList.contains("candidate"));
    const chip = viewport.querySelector('[data-id="infra:server"]');
    assert.ok(chip.classList.contains("chip"));
    assert.equal(chip.getAttribute("tabindex"), "0");
    assert.match(chip.getAttribute("aria-label"), /server, Docker, Service/);
});

test("the architecture board names its cards from afar, lists their contents up close and stays keyboard accessible", () => {
    const { window, elements, posted } = loadMapWebview();
    const { MapExplorer } = require("../out/map-explorer");
    const service = (name, line, more) => ({ technology: "Compose", kind: "Service", name, file: "compose.yaml", line, ...more });
    const explorer = new MapExplorer({ graphVersion: 1, root: "shop", files: { "src/main.ts": "src" }, modules: { src: [] }, modulePackages: { src: "" },
        responsibilities: {}, dependencies: [], routes: [], clientCalls: [], findings: [], pages: [], tables: {}, enums: {}, relations: [],
        structureFiles: ["compose.yaml", "Dockerfile"], infrastructure: [
            { technology: "Docker", kind: "Dockerfile", name: "Dockerfile", file: "Dockerfile", line: 1, runs: { component: "", basis: "copy" } },
            service("web", 3, { ports: ["3000:3000"], runs: { component: "", basis: "build" }, links: [{ target: 2, relation: "depends_on" }] }),
            service("db", 9, { images: ["postgres:17"], product: "PostgreSQL", role: "database" })] });
    const scene = explorer.scene({}, { width: 1200, height: 800 });
    const state = { type: "state", revision: 1, view: "architecture", root: "a", group: "", groups: [], views: [], roots: [], inspectable: true, scene };
    window.emitMessage(state);
    const viewport = elements.get("viewport"), byClass = name => viewport.findAll(n => n.classList.contains(name));
    const zoom = id => { for (let i = 0; i < 12; i++) elements.get(id).dispatch("click"); };
    const names = () => viewport.findAll(n => n.tagName === "text").map(n => n.textContent);
    zoom("zoom-out");
    assert.ok(viewport.classList.contains("stack-far"));
    assert.equal(byClass("data-row").length, 0);
    for (const name of ["shop", "web", "db", "PostgreSQL"]) assert.ok(names().includes(name), name);
    assert.equal(elements.get("stack-legend").hidden, false);

    elements.get("scale").dispatch("click");
    assert.ok(!viewport.classList.contains("stack-far"));
    const row = byClass("data-row").find(n => n.getAttribute("aria-label").includes("Dockerfile"));
    for (const n of byClass("data-row")) assert.equal(n.getAttribute("tabindex"), "0");
    row.dispatch("keydown", { key: "Enter", stopPropagation() {} });
    assert.deepEqual([posted.at(-1).type, posted.at(-1).file, posted.at(-1).line], ["open", "Dockerfile", 1]);

    // A container lights up with the component inside and what it needs.
    const chip = viewport.querySelector('[data-id="' + scene.nodes.find(n => n.label === "web").id + '"]');
    chip.dispatch("pointerenter");
    assert.ok(viewport.classList.contains("tracing"));
    assert.equal(byClass("edge").filter(n => n.classList.contains("highlight")).length, 1);
    chip.dispatch("pointerleave");
    assert.ok(!viewport.classList.contains("tracing"));

    window.emitMessage({ ...state, revision: 2, scene: explorer.scene({ pkg: "" }) });
    assert.ok(!viewport.classList.contains("stack"));
    assert.equal(elements.get("stack-legend").hidden, true);
});

test("the webview uses local technology marks and keyboard actions for schema rows", () => {
    const { window, elements, posted } = loadMapWebview();
    const viewport = elements.get("viewport");
    const at = { data: "models.py#Item" };
    const target = { data: "models.py#Price" };
    const node = { id: "doc:models.py#Item", kind: "table", technology: "MongoDB", file: "models.py", label: "items",
        rows: [{ text: "price Price", status: "same", target }, { text: "read", status: "same", file: "service.py", line: 10 }],
        x: 25, y: 25, w: 360, h: 76, status: "same" };
    window.emitMessage({ type: "state", revision: 1, view: "data", root: "a", group: "", groups: [], views: [], roots: [],
        scene: { width: 410, height: 126, nodes: [node], edges: [], groups: [],
            navigation: { at, pages: 1, total: 1, trail: [{ label: "Item", at }] } } });
    assert.equal(viewport.findAll(el => el.getAttribute("data-tech") === "MongoDB").length, 1);
    const rows = viewport.findAll(el => el.classList.contains("schema-action"));
    assert.equal(rows.length, 2);
    rows[1].dispatch("keydown", { key: "Enter", stopPropagation() {} });
    assert.deepEqual(posted.at(-1), { type: "open", root: "a", group: "", revision: 1, file: "service.py", line: 10 });
    rows[0].dispatch("keydown", { key: " ", stopPropagation() {} });
    assert.deepEqual(posted.at(-1).at, target);
});

test("the webview restores the viewport on Back and shows only current search results", async () => {
    const { window, elements, posted } = loadMapWebview();
    const viewport = elements.get("viewport");
    const target = { module: "app" };
    const root = { label: "sample", at: {} };
    const node = { id: "m:app", kind: "module", label: "app", module: "app", target,
        detail: "30 files", x: 30, y: 30, w: 200, h: 60, status: "same" };
    const state = (revision, at, nodes, reveal) => window.emitMessage({
        type: "state", revision, view: "architecture", root: "a", group: "", searchable: true,
        groups: [], views: [], roots: [],
        scene: { width: 550, height: 400, nodes, groups: [], edges: [],
            navigation: { at, pages: at.module ? 2 : 1, total: nodes.length, reveal,
                trail: at.module ? [root, { label: "app", at: target }] : [root] } }
    });
    state(1, {}, [node]);
    elements.get("zoom-in").click();
    const camera = viewport.getAttribute("transform");
    const card = viewport.querySelector('[data-id="m:app"]');
    assert.equal(card.getAttribute("aria-label"), "Explore app, 30 files");
    card.focus();
    card.dispatch("keydown", { key: "Enter" });
    assert.deepEqual(posted.at(-1), { type: "navigate", root: "a", group: "", revision: 1, at: target });
    const file = { ...node, kind: "file", file: "app/main.dart", id: "file:app/main.dart", label: "main.dart",
        module: undefined, target: undefined };
    state(2, target, [file]);
    assert.ok(viewport.querySelector('[data-id="file:app/main.dart"]').classList.contains("highlight"));
    assert.equal(elements.get("page").textContent, "1 / 2");
    assert.equal(elements.get("browse").hidden, false);
    elements.get("browse").click();
    assert.equal(posted.at(-1).module, "app");
    assert.equal(posted.at(-1).type, "open");
    elements.get("next").click();
    assert.deepEqual(posted.at(-1).at, { module: "app", page: 1 });
    elements.get("back").click();
    assert.deepEqual(posted.at(-1).at, {});
    state(3, {}, [node]);
    assert.equal(viewport.getAttribute("transform"), camera);
    assert.ok(viewport.querySelector('[data-id="m:app"]').classList.contains("highlight"));
    const search = elements.get("search");
    search.value = ".dart";
    search.dispatch("input");
    await new Promise(resolve => setTimeout(resolve, 125));
    const { request } = posted.at(-1);
    assert.equal(posted.at(-1).query, ".dart");
    const hitsShown = () => elements.get("file-results").findAll(n => n.className === "file-hit");
    // The list opens at once with placeholder rows.
    assert.equal(elements.get("file-results").hidden, false);
    assert.equal(elements.get("file-results").findAll(n => n.className.includes("tool-skeleton")).length, 1);
    const result = { type: "results", request, revision: 3, total: 1, offset: 0, sections: [{ kind: "file", label: "Files", total: 1 }],
        hits: [{ kind: "file", label: "main.dart", detail: "app", file: "app/main.dart" }] };
    window.emitMessage({ ...result, revision: 1 });
    assert.equal(hitsShown().length, 0);
    window.emitMessage(result);
    assert.equal(elements.get("matches").textContent, "1 result");
    assert.equal(hitsShown().length, 1);
    search.dispatch("keydown", { key: "Enter" });
    assert.equal(posted.at(-1).file, "app/main.dart");
    assert.equal(posted.at(-1).type, "navigate");
    state(4, target, [file], file.id);
    assert.equal(search.value, "");
    assert.ok(viewport.querySelector('[data-id="file:app/main.dart"]').classList.contains("highlight"));
    elements.get("trail").children[0].click();
    assert.deepEqual(posted.at(-1).at, {});
});

test("the panels group files, say a shared reason once and open them from the map or the editor", async () => {
    const { elements, posted, window } = loadMapWebview();
    window.emitMessage({ type: "state", revision: 3, root: "a", roots: [], group: "", view: "architecture", views: [], groups: [],
        searchable: true, scene: { width: 300, height: 120, nodes: [], groups: [], edges: [] } });
    const tools = elements.get("map-tools"), control = id => tools.findAll(n => n.dataset.control === id)[0];
    const words = (item, name) => item.findAll(n => n.classList.contains(name)).map(n => n.children.map(c => c.textContent).join(" ") || n.textContent);
    const { changes: impact, git, live } = footer(elements);
    git.click();
    const rows = [{ file: "src/app.ts", kind: "edited", tree: true, plus: 3, minus: 0 }, { file: "src/old.ts", kind: "removed", tree: true, base: true, plus: 0, minus: 9 },
        { file: "docs/new.md", kind: "untracked", tree: true, offMap: true }];
    window.emitMessage({ ...posted.at(-1), report: { selected: "local", summary: "main · 3 files", total: 3, marks: [], counts: [["edited", 1], ["removed", 1], ["untracked", 1]],
        options: [{ id: "local", label: "Local · HEAD to working tree" }, { id: "staged", label: "Staged · HEAD to index" }], rows,
        git: { branch: "main", commit: "12345678", plus: 3, minus: 9, binaries: 0 } } });
    assert.deepEqual([control("mode-local").getAttribute("aria-pressed"), control("mode-staged").title], ["true", "HEAD to index"]);
    assert.deepEqual(words(tools, "tool-fold").map(t => t.trim()), ["Changed 2", "Untracked 1"]);
    assert.deepEqual(words(tools, "tool-name"), ["app.ts src", "old.ts src", "new.md docs"]);
    assert.deepEqual(words(tools, "tool-delta"), ["+3 −9", "+3", "−9"]);
    assert.deepEqual(words(tools, "tool-letter"), ["M", "D", "U"]);
    assert.match(control("file-src/app.ts").getAttribute("aria-label"), /^src\/app\.ts, Modified, 3 lines added, 0 removed/);
    control("file-src/app.ts").click();
    assert.deepEqual([posted.at(-1).type, posted.at(-1).file], ["navigate", "src/app.ts"]);
    control("open-src/app.ts").click();
    assert.deepEqual([posted.at(-1).type, posted.at(-1).file], ["open", "src/app.ts"]);
    control("file-src/old.ts").click();
    assert.deepEqual([posted.at(-1).type, posted.at(-1).mode, control("open-src/old.ts")], ["gitBase", "local", undefined]);
    control("file-docs/new.md").click();
    assert.equal(posted.at(-1).type, "open");
    control("fold-Untracked").click();
    assert.equal(control("fold-Untracked").getAttribute("aria-expanded"), "false");
    control("mode-staged").click();
    assert.deepEqual([posted.at(-1).type, posted.at(-1).selected], ["lens", "staged"]);
    window.emitMessage({ ...posted.at(-1), report: { selected: "staged", summary: "main · 0 files", total: 0, marks: [], rows: [], options: [],
        git: { branch: "main", commit: "12345678", plus: 0, minus: 0, binaries: 0 } } });
    assert.equal(tools.findAll(n => n.textContent === "Nothing staged").length, 1);
    impact.click();
    const note = "import → src/app.ts";
    window.emitMessage({ ...posted.at(-1), report: { agents: ["Codex"], options: [{ id: "1", agent: "Codex", label: "app.ts" }], summary: "1 changed", total: 4, marks: [],
        rows: [{ file: "src/app.ts", kind: "edited", time: 5, agents: ["Codex"] }, { file: "src/gone.ts", kind: "removed", time: 4, agents: ["Codex"] },
            { file: "lib/x.ts", kind: "edited", time: 3, agents: ["Codex"], root: "b", rootName: "web" },
            ...["a.ts", "b.ts"].map(file => ({ file, kind: "potential", agents: ["Codex"], note })),] } });
    assert.equal(tools.findAll(n => n.textContent === note).length, 1);
    assert.deepEqual(words(tools, "tool-letter"), ["M", "D", "M", "R", "R"]);
    assert.deepEqual(words(tools, "tool-fold").map(t => t.trim()), ["Changed", "May be affected"]);
    assert.ok(words(tools, "tool-name").includes("x.ts web · lib"));
    control("file-b:lib/x.ts").click();
    assert.deepEqual([posted.at(-1).type, posted.at(-1).root, posted.at(-1).file], ["root", "b", "lib/x.ts"]);
    control("open-b:lib/x.ts").click();
    assert.deepEqual([posted.at(-1).type, posted.at(-1).root, posted.at(-1).fileRoot], ["open", "a", "b"]);
    assert.equal(control("file-src/gone.ts").disabled, true);
    assert.equal(tools.findAll(n => n.classList.contains("agent-dot")).length, 1);
    // The workspace keeps Last AI Changes open and offers only it.
    window.emitMessage({ type: "state", revision: 4, root: "owlr:workspace", workspace: true, roots: [], group: "", view: "architecture", views: [], groups: [],
        searchable: true, scene: { width: 300, height: 120, nodes: [], groups: [], edges: [] } });
    assert.deepEqual([impact.hidden, git.hidden, tools.hidden, posted.at(-1).type, posted.at(-1).root], [false, true, false, "lens", "owlr:workspace"]);
    // The list has no buttons of its own to hide or close it: its footer button and Escape do.
    assert.equal(control("hide") ?? control("close"), undefined);
    tools.dispatch("keydown", { key: "Escape" });
    assert.deepEqual([tools.hidden, impact.getAttribute("aria-pressed")], [true, "false"]);
    impact.click();
    assert.deepEqual([tools.hidden, impact.getAttribute("aria-pressed"), impact.title], [false, "true", "Close Last AI Changes"]);
    impact.click();
    assert.deepEqual([tools.hidden, impact.getAttribute("aria-pressed")], [true, "false"]);
    // Live Impact is a layer: it colours the map and never opens the sidebar.
    live.click();
    assert.deepEqual([tools.hidden, live.getAttribute("aria-pressed")], [true, "true"]);
    assert.deepEqual([posted.at(-1).type, posted.at(-1).lens, posted.at(-1).stream, posted.at(-1).limit], ["lens", "impact", "live", 0]);
    window.emitMessage({ type: "impactChanged", root: "owlr:workspace" });
    await new Promise(resolve => setTimeout(resolve, 120));
    assert.deepEqual([posted.at(-1).lens, posted.at(-1).stream], ["impact", "live"]);
    live.click();
    assert.equal(live.getAttribute("aria-pressed"), "false");
});

test("Last AI Changes starts with the latest chat, offers the latest prompt and keeps the choice", () => {
    const { elements, posted, window } = loadMapWebview();
    const state = { type: "state", revision: 1, root: "a", roots: [], group: "", view: "architecture", views: [],
        groups: [{ id: "t/2", title: "(last) VIA" }], searchable: true,
        scene: { width: 300, height: 130, nodes: [], groups: [], edges: [] } };
    window.emitMessage(state);
    const tools = elements.get("map-tools");
    footer(elements).changes.click();
    assert.equal(posted.at(-1).selected, "");
    const report = { agents: ["Codex"], chat: "chat:Codex/t", chats: [{ id: "chat:Codex/t", agent: "Codex", label: "Codex · t", name: "Notifications" }],
        options: ["session:codex/t", "t/2", "t/1"].map(id => ({ id, agent: "Codex", label: id, chat: "chat:Codex/t" })),
        summary: "1 changed", total: 1, rows: [], marks: [] };
    // The latest chat keeps what the agent read before its first change.
    window.emitMessage({ ...posted.at(-1), report });
    const options = () => tools.findAll(n => n.tagName === "option").map(n => n.textContent);
    assert.deepEqual(options(), ["Codex · Latest chat · Notifications", "Codex · Latest prompt", "Entire chat · Codex · t", "VIA · t/2", "t/1"]);
    assert.ok(!tools.findAll(n => n.textContent === "Entire chat").length);
    const list = () => tools.findAll(n => n.tagName === "select")[0];
    list().value = "prompt:";
    list().dispatch("change");
    assert.equal(posted.at(-1).selected, "prompt:");
    window.emitMessage({ ...posted.at(-1), report: { ...report, chat: undefined, selected: "t/2" } });
    assert.deepEqual(options().slice(0, 2), ["Codex · Latest chat", "Codex · Latest prompt · VIA"]);
    assert.ok(tools.findAll(n => n.tagName === "option" && n.value === "prompt:")[0].selected);
    tools.findAll(n => n.textContent === "Entire chat")[0].click();
    assert.equal(posted.at(-1).selected, "chat:Codex/t");
    window.emitMessage({ ...posted.at(-1), report });
    assert.ok(!tools.findAll(n => n.textContent === "Before / after").length);
    assert.ok(tools.findAll(n => n.tagName === "option" && n.value === "chat:Codex/t")[0].selected);
    // Another map keeps the choice.
    window.emitMessage({ ...state, revision: 2, root: "b" });
    assert.equal(posted.at(-1).selected, "chat:Codex/t");
    list().value = "t/1";
    list().dispatch("change");
    assert.equal(posted.at(-1).selected, "t/1");
});

test("Git and Last AI Changes mix colours, step back the rest and clean up after themselves", () => {
    const { elements, posted, window } = loadMapWebview();
    const card = (id, x) => ({ id, kind: "package", status: "same", label: id, x, y: 0, w: 240, h: 66, target: { pkg: id } });
    const nodes = ["a", "b", "c", "d"].map((id, i) => card(id, i * 260));
    window.emitMessage({ type: "state", revision: 3, root: "a", roots: [], group: "", view: "architecture", views: [], groups: [],
        searchable: true, scene: { width: 1040, height: 120, nodes, groups: [{ id: "g", label: "g", status: "same", x: 770, y: -10, w: 260, h: 90 }],
            edges: [{ from: "a", to: "b", style: "dep", status: "same" }, { from: "c", to: "d", style: "dep", status: "same" }] } });
    const viewport = elements.get("viewport"), canvas = elements.get("canvas"), tools = elements.get("map-tools");
    const at = id => viewport.querySelector('[data-id="' + id + '"]'), lit = id => at(id).getAttribute("data-lit");
    const stops = id => canvas.findAll(n => n.tagName === "linearGradient" && "url(#" + n.getAttribute("id") + ")" === at(id).style["--paint"])[0]
        .children.map(s => s.style.stopColor);
    const { changes: impact, git } = footer(elements);
    git.click();
    window.emitMessage({ ...posted.at(-1), report: { summary: "4 files", total: 4, outside: 1, counts: [["added", 2], ["removed", 1]],
        marks: [["a", "removed", { parts: [["added", 2], ["edited", 1], ["removed", 1]], agents: [] }]] } });
    assert.ok(viewport.classList.contains("lens"));
    assert.deepEqual(["a", "b", "c", "d"].map(lit), ["mark", "near", null, null]);
    assert.deepEqual([...new Set(stops("a"))], ["var(--added)", "var(--changed)", "var(--removed)"]);
    assert.equal(at("a").getAttribute("aria-description"), "2 created, 1 modified, 1 deleted");
    assert.deepEqual(at("a").findAll(n => n.getAttribute("class") === "mark-badge")[0].findAll(n => n.tagName === "text").map(n => n.textContent),
        ["+2", "~1", "−1"]);
    assert.deepEqual(viewport.querySelectorAll("[data-from]").map(e => e.getAttribute("data-lit")), ["near", null]);
    assert.equal(viewport.findAll(n => n.classList.contains("group"))[0].hasAttribute("data-lit"), false);
    assert.ok(tools.findAll(n => n.textContent === "1 file has no card in this view.").length);
    impact.click();
    assert.equal(viewport.classList.contains("lens"), false);
    assert.equal(at("a").style["--paint"], undefined);
    assert.equal(at("a").findAll(n => n.getAttribute("class") === "mark-badge").length, 0);
    const agents = ["Claude Code", "Codex"];
    const report = { agents, shown: agents, options: [{ id: "1", agent: "Codex", label: "one" }, { id: "2", agent: "Claude Code", label: "two" }],
        summary: "2 changed", total: 2, rows: [], marks: [["c", "edited", { parts: [["edited", 2]], agents }],
            ["d", "read", { parts: [["read", 1]], agents: ["Codex"] }]] };
    window.emitMessage({ ...posted.at(-1), report });
    assert.deepEqual([...new Set(stops("c"))], ["var(--agent-claude)", "var(--agent-codex)"]);
    assert.equal(at("d").style["--impact"], "var(--agent-codex)");
    assert.equal(lit("d"), "mark");
    assert.equal(viewport.findAll(n => n.classList.contains("group"))[0].getAttribute("data-lit"), "mark");
    tools.findAll(n => n.dataset.control === "agent-Codex")[0].click();
    assert.equal(posted.at(-1).selected, "agent:Codex");
    window.emitMessage({ ...posted.at(-1), report: { ...report, selected: "1", marks: [] } });
    assert.deepEqual(tools.findAll(n => n.tagName === "option").map(n => [n.value, n.textContent]), [["agent:Codex", "Latest chat"], ["prompt:Codex", "Latest prompt"], ["1", "one"]]);
    assert.equal(viewport.classList.contains("lens"), false);
    assert.ok(tools.findAll(n => n.textContent === "Nothing in this view was touched.").length);
    // An agent that only explores shows up before its first file.
    window.emitMessage({ ...posted.at(-1), report: { agents: ["Codex"], shown: [], options: [], rows: [], marks: [], total: 0,
        summary: "No files touched yet", waiting: [{ agent: "Codex", note: "Codex · Session open" }] } });
    assert.ok(tools.findAll(n => n.textContent.trim() === "Codex · Session open").length);
    assert.equal(tools.findAll(n => n.className === "agent-dot").at(-1).title, "Codex");
});

test("Last AI Changes counts the lines of a file, the dependents of a card and calls an agent's new file U", () => {
    const { elements, posted, window } = loadMapWebview();
    const node = (id, kind, x) => ({ id, kind, status: "same", label: id, x, y: 0, w: 240, h: 66, target: kind === "file" ? { file: id } : { pkg: id } });
    window.emitMessage({ type: "state", revision: 1, root: "a", roots: [], group: "", view: "architecture", views: [], groups: [], searchable: true,
        scene: { width: 800, height: 120, nodes: [node("api", "package", 0), node("api/new.sql", "file", 260), node("api/read.ts", "file", 520)], groups: [], edges: [] } });
    const viewport = elements.get("viewport"), tools = elements.get("map-tools");
    const at = id => viewport.querySelector('[data-id="' + id + '"]');
    const badge = id => at(id).findAll(n => n.getAttribute("class") === "mark-badge")[0]?.findAll(n => n.tagName === "text").map(n => n.textContent);
    footer(elements).changes.click();
    window.emitMessage({ ...posted.at(-1), report: { agents: ["Codex"], options: [], summary: "1 changed", total: 1,
        rows: [{ file: "api/new.sql", kind: "added", time: 5, agents: ["Codex"], lines: [12, 0] }, { file: "api/user.ts", kind: "potential", agents: ["Codex"] }],
        marks: [["api", "added", { parts: [["added", 1], ["edited", 2], ["potential", 2]], agents: ["Codex"] }],
            ["api/new.sql", "added", { parts: [["added", 1]], agents: ["Codex"], lines: [12, 0] }],
            ["api/read.ts", "read", { parts: [["read", 1]], agents: ["Codex"] }]] } });
    assert.deepEqual(badge("api"), ["+1", "~2", "2 may depend"]);
    assert.deepEqual(badge("api/new.sql"), ["+12"]);
    assert.equal(badge("api/read.ts"), undefined);
    assert.match(at("api/new.sql").getAttribute("aria-description"), /12 lines added, 0 lines removed/);
    const letters = tools.findAll(n => n.classList.contains("tool-letter")).map(n => n.textContent);
    assert.deepEqual(letters, ["U", "R"]);
    assert.match(tools.findAll(n => n.dataset.control === "file-api/new.sql")[0].title, /New file · .* · \+12 lines/);
});

test("Find in map groups results in sections and loads the next window at the end of the list", async () => {
    const { elements, posted, window } = loadMapWebview();
    window.emitMessage({ type: "state", revision: 2, root: "a", roots: [], group: "", view: "architecture", views: [], groups: [],
        searchable: true, scene: { width: 300, height: 120, nodes: [], groups: [], edges: [] } });
    const search = elements.get("search"), list = elements.get("file-results");
    search.value = "billing";
    search.dispatch("input");
    await new Promise(resolve => setTimeout(resolve, 125));
    const ask = posted.at(-1);
    assert.deepEqual([ask.type, ask.offset, ask.limit], ["search", 0, 30]);
    const files = Array.from({ length: 29 }, (_, i) => ({ kind: "file", label: "f" + i + ".ts", detail: "src", file: "src/f" + i + ".ts" }));
    const sections = [{ kind: "component", label: "Components", total: 1 }, { kind: "file", label: "Files", total: 40 }];
    window.emitMessage({ type: "results", revision: 2, request: ask.request, offset: 0, total: 41, sections,
        hits: [{ kind: "component", label: "billing", detail: "2 modules", target: { pkg: "billing" } }, ...files] });
    const heads = () => list.findAll(n => n.className === "results-head").map(h => h.children.slice(1).map(c => c.textContent).join(" "));
    assert.deepEqual(heads(), ["Components 1", "Files 40"]);
    assert.equal(elements.get("matches").textContent, "41 results");
    const more = list.findAll(n => n.className === "results-more-button")[0];
    assert.equal(more.textContent, "Show 11 more · 11 left");
    more.click();
    assert.deepEqual([posted.at(-1).offset, posted.at(-1).query, posted.at(-1).request], [30, "billing", ask.request]);
    // A reply for another window is ignored, the right one continues the same section.
    window.emitMessage({ type: "results", revision: 2, request: ask.request, offset: 12, total: 41, sections, hits: files.slice(0, 1) });
    window.emitMessage({ type: "results", revision: 2, request: ask.request, offset: 30, total: 41, sections,
        hits: Array.from({ length: 11 }, (_, i) => ({ kind: "file", label: "g" + i + ".ts", file: "lib/g" + i + ".ts" })) });
    assert.deepEqual(heads(), ["Components 1", "Files 40"]);
    assert.equal(list.findAll(n => n.className === "file-hit").length, 41);
    assert.equal(list.findAll(n => n.className === "results-more-button").length, 0);
    list.findAll(n => n.className === "file-hit")[0].click();
    assert.deepEqual([posted.at(-1).type, posted.at(-1).at], ["navigate", { pkg: "billing" }]);
});

test("a list grows as it scrolls, keeps its sections and reloads every row it shows", () => {
    const { elements, posted, window } = loadMapWebview();
    window.emitMessage({ type: "state", revision: 3, root: "a", roots: [], group: "", view: "architecture", views: [], groups: [],
        searchable: true, scene: { width: 300, height: 120, nodes: [], groups: [], edges: [] } });
    const tools = elements.get("map-tools");
    const { git } = footer(elements);
    git.click();
    // Placeholder rows stand in for the list while Git is read.
    assert.ok(tools.findAll(n => n.className === "sk-row").length >= 8);
    const ask = posted.at(-1);
    assert.deepEqual([ask.lens, ask.offset, ask.limit], ["git", 0, 40]);
    const rows = (from, n, kind = "edited") => Array.from({ length: n }, (_, i) => ({ file: "src/f" + (from + i) + ".ts", kind, tree: true, plus: 1, minus: 0 }));
    const base = { selected: "local", summary: "main", total: 90, marks: [], counts: [["edited", 80], ["untracked", 10]], options: [] };
    window.emitMessage({ ...ask, report: { ...base, rows: rows(0, 40) } });
    assert.equal(tools.findAll(n => n.className === "sk-row").length, 0);
    const more = () => tools.findAll(n => n.dataset.control === "more")[0];
    assert.equal(more().textContent, "Show 40 more · 50 left");
    more().click();
    assert.equal(tools.findAll(n => n.className === "sk-row").length, 3);
    const next = posted.at(-1);
    assert.deepEqual([next.offset, next.limit], [40, 40]);
    window.emitMessage({ ...next, report: { ...base, offset: 40, rows: rows(40, 40) } });
    window.emitMessage({ ...next, report: { ...base, offset: 40, rows: rows(40, 40) } });
    const folds = () => tools.findAll(n => n.classList.contains("tool-fold")).map(n => n.children.slice(1).map(c => c.textContent).join(" "));
    assert.deepEqual(folds(), ["Changed 80"]);
    assert.equal(tools.findAll(n => n.className === "tool-file").length, 80);
    more().click();
    window.emitMessage({ ...posted.at(-1), report: { ...base, offset: 80, rows: rows(80, 10, "untracked") } });
    assert.deepEqual(folds(), ["Changed 80", "Untracked 10"]);
    assert.equal(more(), undefined);
    // A refresh keeps the rows that scrolling loaded.
    window.emitMessage({ type: "impactChanged", root: "a" });
    tools.findAll(n => n.dataset.control === "refresh")[0].click();
    assert.deepEqual([posted.at(-1).offset, posted.at(-1).limit], [0, 90]);
});

test("reconciliation clears and restores Live Impact and Last AI Changes without moving Follow", async () => {
    for (const layer of ["live", "changes"]) {
        const { elements, posted, window } = loadMapWebview();
        const nodes = ["file:a.ts", "file:b.ts"].map((id, i) => ({ id, kind: "file", file: id.slice(5),
            status: "same", label: id.slice(5), x: i * 260, y: 0, w: 240, h: 66 }));
        window.emitMessage({ type: "state", revision: 1, root: "r", roots: [], group: "", view: "architecture", views: [],
            groups: [], searchable: true, scene: { width: 520, height: 120, nodes, groups: [], edges: [] } });
        const cards = () => nodes.map(n => elements.get("viewport").querySelector('[data-id="' + n.id + '"]').getAttribute("data-impact"));
        footer(elements)[layer].click();
        elements.get("follow").click();
        const update = async edited => {
            window.emitMessage({ type: "impactChanged", root: "r", reconciled: true });
            await new Promise(resolve => setTimeout(resolve, 120));
            const request = posted.at(-1);
            assert.equal(request.stream, layer === "live" ? "live" : undefined);
            const marks = edited ? [["file:a.ts", "edited"], ["file:b.ts", "potential"]] : [];
            const rows = edited ? [{ file: "a.ts", kind: "edited", lines: [6, 0], agents: ["Gemini"] }] : [];
            window.emitMessage({ ...request, report: { marks, rows, total: rows.length, summary: rows.length + " changed",
                latest: edited ? { file: "a.ts", time: 1 } : undefined } });
        };
        await update(true);
        assert.deepEqual(cards(), ["edited", "potential"]);
        await update(false);
        assert.deepEqual(cards(), [null, null]);
        await update(true);
        assert.deepEqual(cards(), ["edited", "potential"]);
        assert.equal(posted.some(m => m.type === "navigate"), false);
    }
});

test("Live Impact colours the map as a layer, waits while a list is open and Follow uses it with the list closed", async () => {
    const { elements, posted, window } = loadMapWebview();
    const nodes = ["a", "b"].map((id, i) => ({ id, kind: "package", status: "same", label: id, x: i * 260, y: 0, w: 240, h: 66, target: { pkg: id } }));
    window.emitMessage({ type: "state", revision: 3, root: "r", roots: [], group: "", view: "architecture", views: [], groups: [],
        searchable: true, scene: { width: 520, height: 120, nodes, groups: [], edges: [] } });
    const { live, git } = footer(elements), tools = elements.get("map-tools");
    const at = id => elements.get("viewport").querySelector('[data-id="' + id + '"]');
    live.click();
    assert.deepEqual(posted.slice(-2).map(m => m.type + (m.enabled === undefined ? "" : ":" + m.enabled)), ["impactMode:true", "lens"]);
    const stream = posted.at(-1);
    const report = file => ({ marks: [["a", "edited", { parts: [["edited", 1]], agents: ["Codex"] }]], rows: [], total: 1, latest: { file, time: Date.now() } });
    window.emitMessage({ ...stream, report: report("a/x.ts") });
    assert.equal(at("a").getAttribute("data-impact"), "edited");
    assert.equal(tools.hidden, true);
    // An open list paints its own report. Live Impact resumes when it closes.
    git.click();
    window.emitMessage({ ...posted.filter(m => m.lens === "git").at(-1), report: { selected: "local", summary: "", total: 1, rows: [], options: [],
        marks: [["b", "added", { parts: [["added", 1]], agents: [] }]] } });
    assert.deepEqual([at("a").getAttribute("data-impact"), at("b").getAttribute("data-impact")], [null, "added"]);
    assert.equal(live.getAttribute("data-paused"), "true");
    assert.match(live.title, /resumes when you close Git/);
    git.click();
    assert.deepEqual([at("a").getAttribute("data-impact"), live.getAttribute("data-paused")], ["edited", null]);
    // Follow reads the same stream: the next change moves the map.
    elements.get("follow").click();
    window.emitMessage({ type: "impactChanged", root: "r" });
    await new Promise(resolve => setTimeout(resolve, 120));
    const update = posted.at(-1);
    assert.deepEqual([update.stream, update.selected], ["live", ""]);
    window.emitMessage({ ...update, report: report("b/y.ts") });
    assert.deepEqual([posted.at(-1).type, posted.at(-1).file], ["navigate", "b/y.ts"]);
    // Turning Live Impact off keeps Follow and clears the colours.
    live.click();
    assert.equal(at("a").getAttribute("data-impact"), null);
    assert.equal(posted.filter(m => m.type === "impactMode").at(-1).enabled, true);
    elements.get("follow").click();
    assert.equal(posted.filter(m => m.type === "impactMode").at(-1).enabled, false);
});

test("the map distinguishes local and AI times and opens AI history for the selected repository", () => {
    const { elements, posted, window } = loadMapWebview();
    const state = { type: "state", revision: 3, root: "a", roots: [], group: "", view: "architecture", views: [], groups: [],
        searchable: true, scene: { width: 300, height: 120, nodes: [], groups: [], edges: [] } };
    const ai = { kind: "full", agent: "Gemini", model: "gemini-test", scope: "Portal", at: Date.UTC(2026, 11, 1, 13, 30) };
    const last = { at: ai.at + 60000, local: true, scope: ai.scope };
    const summary = elements.get("scan-summary"), list = elements.get("scan-history-list");
    const dialog = elements.get("scan-history-dialog"), button = elements.get("scan-history");
    const content = el => el.findAll(n => !!n.textContent).map(n => n.textContent).join(" ");
    window.emitMessage({ ...state, activity: { last: { ...last, at: ai.at, local: false }, ai, count: 1 } });
    assert.match(content(summary), /Last scan .*Gemini · gemini-test/);
    assert.equal(summary.findAll(n => n.tagName === "time").length, 1);
    window.emitMessage({ type: "scanActivity", root: "a", activity: { last, ai, count: 1 } });
    assert.match(content(summary), /Local Last AI .*Gemini · gemini-test/);
    assert.deepEqual(summary.findAll(n => n.tagName === "time").map(n => n.dateTime),
        [new Date(last.at).toISOString(), new Date(ai.at).toISOString()]);
    button.click();
    assert.deepEqual(posted.at(-1), { type: "scanHistory", root: "a" });
    assert.equal(dialog.open, true);
    window.emitMessage({ type: "scanHistory", root: "b", entries: [ai] });
    assert.doesNotMatch(content(list), /gemini-test/);
    window.emitMessage({ type: "scanHistory", root: "a", entries: [
        { ...ai, durationMs: 3723000, totalTokens: 12345 },
        { ...ai, durationMs: 740, totalTokens: 0 },
        ai
    ] });
    assert.match(content(list), /Full scan Gemini · gemini-test Portal/);
    assert.ok(content(list.children[0]).includes("Duration 1h 2m 3s Tokens " + (12345).toLocaleString()));
    assert.match(content(list.children[1]), /Duration 740 ms Tokens 0/);
    assert.match(content(list.children[2]), /Duration Unavailable Tokens Unavailable/);
    window.emitMessage({ ...state, revision: 4, root: "b", activity: { count: 0 } });
    assert.equal(dialog.open, false);
    assert.doesNotMatch(content(summary), /gemini-test/);
    button.click();
    window.emitMessage({ type: "scanHistory", root: "b", entries: [] });
    assert.match(content(list), /No AI scans/);
    elements.get("scan-history-close").click();
    assert.equal(dialog.open, false);
});

test("one scan control runs a Normal Scan, offers the assisted scans in a menu and stops turning when done", async t => {
    const { elements, posted, window } = loadMapWebview();
    window.emitMessage({ type: "state", revision: 3, root: "a", roots: [], group: "", view: "architecture", views: [], groups: [],
        searchable: true, scene: { width: 300, height: 120, nodes: [], groups: [], edges: [] } });
    const refresh = elements.get("refresh"), more = elements.get("scan"), menu = elements.get("scan-menu");
    refresh.click();
    assert.deepEqual(posted.at(-1), { type: "refresh", root: "a" });
    assert.equal(refresh.getAttribute("aria-busy"), "true");
    window.emitMessage({ type: "refreshed", root: "a" });
    assert.equal(refresh.getAttribute("aria-busy"), null);
    more.click();
    assert.deepEqual([menu.hidden, more.getAttribute("aria-expanded")], [false, "true"]);
    const options = menu.children.map(o => o.children.at(-1).children[0].textContent);
    assert.deepEqual(options, ["Normal Scan", "AI-Assisted Scan of changes…", "Full AI-Assisted Scan…", "Reset Project Map…"]);
    menu.children[2].click();
    assert.deepEqual(posted.at(-1), { type: "scan", root: "a", group: "", revision: 3, mode: "full" });
    assert.equal(menu.hidden, true);
    more.click();
    menu.children[3].click();
    assert.deepEqual(posted.at(-1), { type: "scan", root: "a", group: "", revision: 3, mode: "reset" });
    assert.equal(menu.hidden, true);
    more.click();
    menu.children[0].click();
    assert.equal(posted.at(-1).type, "refresh");
    more.dispatch("keydown", { key: "ArrowDown" });
    assert.equal(menu.hidden, false);
    menu.dispatch("keydown", { key: "Escape" });
    assert.equal(menu.hidden, true);

    const { MapPanel, messages, send } = loadPanel();
    const calls = [];
    const { ScanHistory } = require("../out/map-scan-history");
    const scanHistory = new ScanHistory({ get() {}, async update() {} }, () => panel.scanActivityChanged());
    const panel = MapPanel.show("ext", { roots: () => [{ id: "a", name: "A" }], status: async () => "ready", scanHistory,
        current: async () => ({ modules: { app: [] }, files: { "app/a.ts": "app" }, findings: [], routes: [], pages: [] }),
        groups: () => [], refresh: async () => { calls.push("refresh"); return true; }, scan: async (root, mode) => calls.push([root, mode]) });
    t.after(() => panel.dispose());
    await send({ type: "ready" });
    const { revision } = messages.at(-1);
    await send({ type: "scan", root: "a", revision, mode: "changes" });
    await send({ type: "scan", root: "a", revision: revision - 1, mode: "reset" });
    await send({ type: "scan", root: "b", revision, mode: "reset" });
    await send({ type: "scan", root: "a", revision, mode: "reset" });
    await send({ type: "scan", root: "a", revision, mode: "--anything" });
    await send({ type: "refresh", root: "a" });
    assert.deepEqual(calls, [["a", "changes"], ["a", "reset"], ["a", undefined], "refresh"]);
    assert.equal(messages.at(-1).type, "refreshed");
    const activity = messages.find(m => m.type === "scanActivity").activity;
    assert.equal(activity.last.local, true);
    assert.equal(activity.count, 0);
    await send({ type: "scanHistory", root: "b" });
    assert.equal(messages.at(-1).type, "refreshed");
    await send({ type: "scanHistory", root: "a" });
    assert.deepEqual(messages.at(-1), { type: "scanHistory", root: "a", entries: [] });
    panel.source.refresh = async () => false;
    await send({ type: "refresh", root: "a" });
    assert.equal(messages.filter(m => m.type === "scanActivity").length, 1);
});
