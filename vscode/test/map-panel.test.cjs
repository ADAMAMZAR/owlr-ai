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
    hasAttribute(key) { return this.attributes.has(key); }
    appendChild(child) { child.parentNode = this; this.children.push(child); return child; }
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
        ["viewport", new FakeElement("g", "viewport")],
        ["tabs", new FakeElement("nav", "tabs")],
        ["compare", new FakeElement("select", "compare")],
        ["root", new FakeElement("select", "root")],
        ["info", new FakeElement("footer", "info")],
        ["empty", new FakeElement("div", "empty")],
        ["summary", new FakeElement("div", "summary")],
        ["fit", new FakeElement("button", "fit")],
        ["refresh", new FakeElement("button", "refresh")]
    ]);
    elements.get("canvas").appendChild(elements.get("viewport"));

    const posted = [];
    let savedState = {};
    const windowListeners = new Map();
    const document = {
        getElementById: id => elements.get(id) || null,
        createElementNS: (_ns, tag) => new FakeElement(tag),
        createElement: tag => new FakeElement(tag)
    };
    const window = {
        addEventListener(type, fn) {
            const list = windowListeners.get(type) || [];
            list.push(fn);
            windowListeners.set(type, list);
        },
        emitMessage(data) {
            for (const fn of windowListeners.get("message") || []) fn({ data });
        }
    };
    const context = vm.createContext({
        document,
        window,
        CSS: { escape: s => s },
        setTimeout,
        clearTimeout,
        acquireVsCodeApi: () => ({
            postMessage: msg => posted.push(JSON.parse(JSON.stringify(msg))),
            getState: () => savedState,
            setState: next => { savedState = next; }
        })
    });
    const script = readFileSync(path.resolve(__dirname, "../media/map.js"), "utf8");
    vm.runInContext(script, context, { filename: "map.js" });
    return { elements, posted, window };
}

test("map panel HTML exposes the SVG as a group container instead of a single image", () => {
    let createdHtml = "";
    const vscode = {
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
                    onDidReceiveMessage: () => ({ dispose() {} }),
                    postMessage: async () => true
                },
                onDidDispose: () => ({ dispose() {} }),
                reveal() {},
                dispose() {}
            }),
            showWarningMessage: () => {}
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
    const instance = MapPanel.show("/ext", {
        roots: () => [],
        current: async () => undefined,
        snapshot: async () => undefined,
        groups: () => [],
        refresh: async () => {}
    });
    instance.dispose();

    assert.match(createdHtml, /<svg id="canvas" role="group" aria-label="Project map">/);
    assert.doesNotMatch(createdHtml, /<svg[^>]*id="canvas"[^>]*role="img"/);
    assert.match(createdHtml, /<nav id="tabs" aria-label="Views"><\/nav>/);
    assert.match(createdHtml, /<button class="action" id="fit"/);
    assert.match(createdHtml, /<button class="action" id="refresh"/);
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
        { type: "open", file: "app/items/page.tsx" },
        { type: "open", file: "app/items/page.tsx" },
        { type: "open", file: "app/items/page.tsx" }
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
