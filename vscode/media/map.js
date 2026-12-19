// Owlr map webview: draws the scenes computed by the extension (map-layout.ts)
// as SVG. Layout happens in the extension; this script only renders, pans,
// zooms and reports pointer or keyboard activations.
(function () {
    const vscode = acquireVsCodeApi();
    window.createMapScan?.(message => vscode.postMessage(message));
    const NS = "http://www.w3.org/2000/svg";
    const svg = document.getElementById("canvas");
    const fitArea = document.getElementById("fit-area") ?? svg;
    const viewport = document.getElementById("viewport");
    const tabs = document.getElementById("tabs");
    const compare = document.getElementById("compare");
    const rootSelect = document.getElementById("root");
    const info = document.getElementById("info");
    const empty = document.getElementById("empty");
    const summary = document.getElementById("summary");
    const search = document.getElementById("search");
    const matches = document.getElementById("matches");
    const scale = document.getElementById("scale");
    const zoomIn = document.getElementById("zoom-in");
    const zoomOut = document.getElementById("zoom-out");
    const navigation = document.getElementById("navigation");
    const trail = document.getElementById("trail");
    const back = document.getElementById("back");
    const browse = document.getElementById("browse");
    const previous = document.getElementById("previous");
    const next = document.getElementById("next");
    const fileResults = document.getElementById("file-results");
    const relation = document.getElementById("relation");
    const protocol = document.getElementById("api-protocol");
    let inspectable = false, roots = [];
    let state = vscode.getState() || {};
    let revision, searchable;
    const cameras = new Map(), histories = new Map();
    let searchCamera;
    let scene;
    let transform = { x: 0, y: 0, k: 1 };
    let fitted = "";
    const active = new Map(); // node id -> timeout
    const elements = new Map();
    const api = window.createApiMap?.({ el, text, title, icon, shorten, navigate, scope, elements, fit, visibleArea, center: zoomTo,
        focus: id => { focused = id; },
        decorate(id, item) {
            marks?.apply(id, item);
            if (active.has(id)) mark(id, true, active.get(id));
        },
        send: message => vscode.postMessage(message) });
    const dataMap = window.createDataMap?.({ el, text, title, icon, nodeIcon, shorten, scope, navigate, elements, fit, visibleArea, center: zoomTo,
        open: (file, line, context) => vscode.postMessage({ type: "open", ...context, file, line }),
        focus: id => { focused = id; highlight(); }, hover: id => { hovered = id; highlight(); } });
    const stack = window.createStackMap?.({ el, text, icon, nodeIcon, shorten, scope, navigate,
        open: (file, line, context) => vscode.postMessage({ type: "open", ...context, file, line }) });
    const frames = [];
    const marks = window.createMapMarks?.({ svg, viewport, el, elements, groups: () => frames,
        frame: id => api?.frame(id) ?? dataMap?.frame(id), owner: id => scene?.stack ? stack.owner(id) : id });
    const switchRoot = (root, file) => vscode.postMessage({ type: "root", root, file, revision });
    const inspector = window.createMapInspector?.(m => vscode.postMessage(m), scope,
        (file, root) => root ? switchRoot(root, file) : reveal(file),
        focus => navigate({ ...scene.navigation.at, focus }), elements, at => navigate(at), highlight);
    relation?.addEventListener("change", () => vscode.postMessage({ type: "filter", ...scope(), kind: relation.value }));
    protocol?.addEventListener("change", () => {
        if (scene?.api) navigate({ catalog: "api", pkg: scene.navigation?.at.pkg, protocol: protocol.value || undefined });
    });
    const connections = new Map();
    let hovered, focused, pinned;
    let results = [], index = 0;
    let autoFit = true;

    const icons = {
        structure: "M4 3v15h6M4 8h6 M10 5h10v6H10z M10 15h10v6H10z",
        entry: "M13 3h7v18h-7M3 12h12M9 6l6 6-6 6",
        state: "M4 6a2 2 0 1 0 4 0a2 2 0 1 0-4 0M6 8v8M4 18a2 2 0 1 0 4 0a2 2 0 1 0-4 0M6 12h7q5 0 5-4M16 6a2 2 0 1 0 4 0a2 2 0 1 0-4 0",
        security: "M12 2l9 4v5q0 7-9 11-9-4-9-11V6z M8 12l3 3 5-6",
        logic: "M12 2l7 7-7 7-7-7z M12 16v5 M5 9H2v11h4M19 9h3v11h-4",
        jobs: "M3 12a9 9 0 1 0 18 0a9 9 0 1 0-18 0 M12 6v6l4 2",
        support: "M2 7l10-5 10 5-10 5z M2 12l10 5 10-5 M2 17l10 5 10-5",
        tests: "M8 3h8 M10 3v7L4 20q0 1 1 1h14q1 0 1-1l-6-10V3 M8 14h8",
        configuration: "M3 6h6M13 6h8M3 18h10M17 18h4M9 4h4v4H9zM13 16h4v4h-4z",
        architecture: "M9 2h6v5H9z M12 7v5M4 16v-4h16v4M12 12v4M1 16h6v6H1zM9 16h6v6H9zM17 16h6v6h-6z",
        commands: "M3 5l7 7-7 7M12 19h9",
        data: "M3 6a9 4 0 1 0 18 0a9 4 0 1 0-18 0v12a9 4 0 0 0 18 0V6M3 12a9 4 0 0 0 18 0",
        pages: "M5 2h9l5 5v15H5z M14 2v6h5",
        api: "M6 6l-5 6 5 6M18 6l5 6-5 6M15 3L9 21",
        module: "M12 2l9 5v10l-9 5-9-5V7z M3 7l9 5 9-5 M12 12v10",
        folder: "M2 5h7l3 3h10v12H2z",
        package: "M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z",
        file: "M5 2h9l5 5v15H5z M14 2v6h5 M9 12h6 M9 16h4",
        back: "M20 12H4 M11 5l-7 7 7 7",
        previous: "M15 5l-7 7 7 7",
        next: "M9 5l7 7-7 7",
        table: "M3 4h18v16H3z M3 9h18M3 14h18M10 9v11",
        document: "M8 4H7q-2 0-2 2v3.5Q5 12 3 12q2 0 2 2.5V18q0 2 2 2h1M16 4h1q2 0 2 2v3.5q0 2.5 2 2.5-2 0-2 2.5V18q0 2-2 2h-1M8.6 12h.01M12 12h.01M15.4 12h.01",
        key: "M3 15.5a4.5 4.5 0 1 0 9 0a4.5 4.5 0 1 0-9 0M10.8 12.5L20 3.3M16.3 7l3 3M13.2 10.1l2 2",
        enum: "M3 6h2M3 12h2M3 18h2M9 6h12M9 12h12M9 18h12",
        layout: "M2 4h20v16H2zM2 9h20M8 9v11",
        client: "M2 3h20v14H2zM12 17v4M7 21h10",
        server: "M3 3h18v7H3z M3 14h18v7H3z M6 6.5h2 M6 17.5h2 M16 6.5h1 M16 17.5h1",
        infrastructure: "M8 3h8v6H8z M12 9v5M5 17v-3h14v3 M2 17h6v5H2zM16 17h6v5h-6z",
        service: "M12 2l9 5v10l-9 5-9-5V7z M8 12h8 M12 8v8",
        find: "M3 10a7 7 0 1 0 14 0a7 7 0 1 0-14 0M15 15l6 6",
        refresh: "M21 4v6h-6M3 20v-6h6M21 10a9 9 0 0 0-17-2M3 14a9 9 0 0 0 17 2",
        history: "M3 4v6h6M3.3 10a9 9 0 1 1 1.5 7M12 7v5l3 2",
        fit: "M3 9V3h6M15 3h6v6M21 15v6h-6M9 21H3v-6",
        close: "M6 6l12 12M18 6L6 18",
        panel: "M3 4h18v16H3zM9 4v16M16 9l-3 3 3 3",
        // The dot appears while Follow is on.
        follow: ["M5 12a7 7 0 1 0 14 0a7 7 0 1 0-14 0M12 2v5M12 17v5M2 12h5M17 12h5", { d: "M10.6 12a1.4 1.4 0 1 0 2.8 0a1.4 1.4 0 1 0-2.8 0", class: "follow-dot" }],
        warning: "M12 3L2 20h20z M12 10v4.5 M12 17.2v.01",
        down: "M6 9l6 6 6-6",
        assist: "M12 3l1.7 5.3L19 10l-5.3 1.7L12 17l-1.7-5.3L5 10l5.3-1.7z M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z",
        reset: "M3 6h18 M9 6V3h6v3 M5 6l1 15h12l1-15 M10 10v7 M14 10v7",
        branch: "M3.5 5.5a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0-5 0M3.5 18.5a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0-5 0M6 8v8M15.5 7.5a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0-5 0M18 10q0 4-5 4-5 0-7 2",
        open: "M14 4h6v6M20 4l-9 9M18 14v6H4V6h6",
        "zoom-in": "M5 12h14M12 5v14",
        "zoom-out": "M5 12h14"
    };
    const kindIcons = { database: "data", page: "pages", routes: "api" };
    const areaIcons = { ui: "layout", client: "server", models: "table", storage: "data", workflow: "architecture",
        authentication: "key", authorization: "security",
        platform: "client", assets: "folder", utilities: "service", scripts: "api", other: "module" };
    // Databases without a public mark.
    const storeIcons = { Valkey: "key", Memcached: "key" };
    const roleIcons = { frontend: "client", backend: "server", infrastructure: "infrastructure", service: "service",
        proxy: "architecture", broker: "jobs", tool: "configuration", database: "data", image: "infrastructure" };
    const fileTypes = { ts: "TypeScript", tsx: "TypeScript", py: "Python", pyi: "Python", dart: "Dart",
        rs: "Rust", js: "JavaScript", jsx: "JavaScript", cjs: "JavaScript", mjs: "JavaScript", go: "Go",
        java: "Java", kt: "Kotlin", swift: "Swift", cs: "C#", cpp: "C++", c: "C", php: "PHP", rb: "Ruby",
        sql: "SQL", cql: "CQL", sh: "Shell", vue: "Vue", css: "CSS", html: "HTML", json: "JSON", yaml: "YAML", yml: "YAML",
        scala: "Scala", lua: "Lua", svelte: "Svelte", ex: "Elixir", exs: "Elixir", mts: "TypeScript", cts: "TypeScript", hpp: "C++" };
    function fileType(node) {
        const ext = node.kind === "file" && node.file?.split(".").pop()?.toLowerCase();
        return ext && Object.hasOwn(fileTypes, ext) ? fileTypes[ext] : undefined;
    }
    function nodeIcon(g, node, mid, size = 20) {
        const brands = window.owlrTechnologyIcons;
        const tech = node.technology || fileType(node);
        if (brands && Object.hasOwn(brands, tech)) {
            const svg = el("svg", { class: "brand", "aria-hidden": "true", viewBox: "0 0 24 24",
                "data-tech": tech, x: node.x + 11, y: mid - size / 2, width: size, height: size }, g);
            el("path", { d: brands[tech] }, svg);
        } else if (fileType(node)) {
            const mark = el("g", { class: "file-mark", "data-tech": tech, "aria-hidden": "true" }, g);
            el("rect", { x: node.x + 10, y: mid - 10, width: 22, height: 20, rx: 4 }, mark);
            const short = ({ Java: "JV" })[tech];
            text(mark, node.x + 21, mid + 3, short || tech.slice(0, 3), "center");
        } else {
            const role = Object.hasOwn(roleIcons, node.role) && roleIcons[node.role];
            const area = Object.hasOwn(areaIcons, node.area) ? areaIcons[node.area] : Object.hasOwn(icons, node.area) && node.area;
            const store = node.kind === "database" && Object.hasOwn(storeIcons, tech) && storeIcons[tech];
            icon(g, store || area || role || kindIcons[node.kind] || node.kind, node.x + 12, mid - size / 2 + 1, size - 2).setAttribute("data-tech", tech || "");
        }
    }
    /** The mark of a file in a list, as on its card. */
    function fileIcon(parent, file) {
        const mark = el("svg", { class: "file-icon", "aria-hidden": "true", viewBox: "-2 0 26 24", width: 17, height: 16 }, parent);
        nodeIcon(mark, { kind: "file", file, x: -11 }, 12, 24);
    }
    function icon(parent, name, x, y, size = 16) {
        const svg = el("svg", { class: "icon", "aria-hidden": "true", viewBox: "0 0 24 24", x, y, width: size, height: size }, parent);
        for (const path of [].concat(icons[name])) el("path", typeof path === "string" ? { d: path } : path, svg);
        return svg;
    }
    for (const id of ["find", "refresh", "fit", "zoom-in", "zoom-out", "back", "previous", "next"]) icon(document.getElementById(id), id);
    icon(document.getElementById("scan"), "down");
    window.createMapScanHistory?.(m => vscode.postMessage(m), icon);
    // The tools draw their footer and the Follow button at once, with these icons.
    const tools = window.createMapTools?.(m => vscode.postMessage(m), scope, elements, (file, tree, target) =>
        target ? navigate(target) : navigate(tree ? { tree: "" } : {}, file),
        id => vscode.postMessage({ type: "group", ...scope(), id }), marks && { ...marks, show: (entries, lens) => marks.show(entries, scene, lens) },
        { icon: (parent, name) => icon(parent, name), fileIcon });

    function el(name, attributes, parent) {
        const node = document.createElementNS(NS, name);
        for (const [key, value] of Object.entries(attributes || {})) if (value !== undefined) node.setAttribute(key, String(value));
        if (parent) parent.appendChild(node);
        return node;
    }
    function text(parent, x, y, content, cls) {
        const node = el("text", { x, y, class: cls }, parent);
        node.textContent = content;
        return node;
    }
    function title(parent, content) {
        if (!content) return;
        el("title", {}, parent).textContent = content;
    }
    function nodeAccessibleName(node) {
        if (node.root) return "Explore " + node.label + ", " + node.detail;
        if (node.target) return ["Explore " + node.label, node.detail, node.status !== "same" && node.status].filter(Boolean).join(", ");
        if (node.module) return `Browse ${node.label}, ${node.detail}`;
        const parts = [node.label];
        if (node.file && node.file !== node.label) parts.push(node.file);
        if (node.status && node.status !== "same") parts.push(node.status);
        return `Open ${parts.join(", ")}`;
    }

    // Keep both the beginning and the filename suffix visible. The full name
    // remains available in the tooltip, the accessible label and search.
    function shorten(label, available) {
        const chars = Array.from(label);
        const limit = Math.max(6, Math.floor(available / 7.6));
        if (chars.length <= limit) return label;
        const tail = Math.ceil(limit * 0.45);
        return chars.slice(0, limit - tail - 1).join("") + "…" + chars.slice(-tail).join("");
    }
    function anchor(node, row, side) {
        if (row === undefined || !node.rows) return null;
        const y = node.y + 30 + row * 20 + 10;
        return { x: side === "left" ? node.x : node.x + node.w, y };
    }

    /** Whether a cubic Bézier (four points) passes through a node's box. */
    function crosses(points, node) {
        for (let i = 1; i < 24; i++) {
            const t = i / 24, u = 1 - t;
            const x = u * u * u * points[0][0] + 3 * u * u * t * points[1][0] + 3 * u * t * t * points[2][0] + t * t * t * points[3][0];
            const y = u * u * u * points[0][1] + 3 * u * u * t * points[1][1] + 3 * u * t * t * points[2][1] + t * t * t * points[3][1];
            if (x > node.x - 4 && x < node.x + node.w + 4 && y > node.y - 4 && y < node.y + node.h + 4) return true;
        }
        return false;
    }

    // A component in a container is reached at the border of its frame.
    function obstacles() {
        const frames = scene.groups.filter(g => g.member);
        const members = new Set(frames.map(g => g.member));
        return [...frames, ...scene.nodes.filter(n => !n.chip && !members.has(n.id))];
    }

    function edgePath(edge, byId, boxes) {
        const a = byId.get(edge.from);
        const b = byId.get(edge.to);
        if (!a || !b) return null;
        // Boxes stacked on top of each other: leave and enter on the same
        // side, bulging outward, instead of cutting through what lies between.
        const stacked = a.x < b.x + b.w && b.x < a.x + a.w;
        if (stacked && (edge.fromRow !== undefined || edge.toRow !== undefined)) {
            const side = (a.x + a.w / 2 + b.x + b.w / 2) / 2 < scene.width / 2 ? "left" : "right";
            const start = anchor(a, edge.fromRow, side) || { x: side === "left" ? a.x : a.x + a.w, y: a.y + 15 };
            const end = anchor(b, edge.toRow, side) || { x: side === "left" ? b.x : b.x + b.w, y: b.y + 15 };
            const out = (side === "left" ? -1 : 1) * (36 + Math.abs(end.y - start.y) * 0.12);
            const edgeX = side === "left" ? Math.min(start.x, end.x) : Math.max(start.x, end.x);
            return `M${start.x},${start.y} C${edgeX + out},${start.y} ${edgeX + out},${end.y} ${end.x},${end.y}`;
        }
        const rowA = anchor(a, edge.fromRow, b.x + b.w / 2 < a.x + a.w / 2 ? "left" : "right");
        const rowB = anchor(b, edge.toRow, a.x + a.w / 2 < b.x + b.w / 2 ? "left" : "right");
        if (rowA || rowB || edge.style === "call" || scene.api?.selection) {
            // Side to side, for rows (columns, routes).
            const leftToRight = a.x + a.w / 2 <= b.x + b.w / 2;
            const start = rowA || { x: leftToRight ? a.x + a.w : a.x, y: a.y + a.h / 2 };
            const end = rowB || { x: leftToRight ? b.x : b.x + b.w, y: b.y + Math.min(b.h / 2, 20) };
            const bend = Math.max(40, Math.abs(end.x - start.x) / 2);
            const sameSide = (rowA && rowB) && Math.abs(start.x - end.x) < 40;
            const d1 = sameSide ? -bend : (start.x <= end.x ? bend : -bend);
            const d2 = sameSide ? -bend : (start.x <= end.x ? -bend : bend);
            return `M${start.x},${start.y} C${start.x + d1},${start.y} ${end.x + d2},${end.y} ${end.x},${end.y}`;
        }
        // Top to bottom between boxes.
        const down = a.y + a.h <= b.y;
        const up = b.y + b.h <= a.y;
        if (down || up) {
            // Offset converging arrows towards their source so the tips stay distinct.
            const ax = a.x + a.w / 2, bx = b.x + b.w / 2;
            const offset = (center, other, width) => Math.max(-width / 5, Math.min(width / 5, (other - center) / 5));
            const sx = ax + offset(ax, bx, a.w), sy = down ? a.y + a.h : a.y;
            const ex = bx + offset(bx, ax, b.w), ey = down ? b.y : b.y + b.h;
            const bend = Math.max(24, Math.abs(ey - sy) / 2) * (down ? 1 : -1);
            const curve = [[sx, sy], [sx, sy + bend], [ex, ey - bend], [ex, ey]];
            const blockers = boxes.filter(n => n !== a && n !== b && crosses(curve, n));
            if (!blockers.length) return `M${sx},${sy} C${sx},${sy + bend} ${ex},${ey - bend} ${ex},${ey}`;
            // Something sits in the way: leave through the empty gap below the
            // node, run down a vertical lane clear of every node in between,
            // and come back in through the gap above the target.
            const top = Math.min(sy, ey), bottom = Math.max(sy, ey);
            const between = boxes.filter(n => n !== a && n !== b && n.y < bottom && n.y + n.h > top);
            const clear = x => between.every(n => x < n.x - 10 || x > n.x + n.w + 10);
            let lane;
            for (const blocking of [blockers, between]) {
                const options = [Math.min(...blocking.map(n => n.x)) - 16, Math.max(...blocking.map(n => n.x + n.w)) + 16].filter(clear);
                if (options.length) { lane = options.sort((p, q) => Math.abs(p - sx) + Math.abs(p - ex) - Math.abs(q - sx) - Math.abs(q - ex))[0]; break; }
            }
            if (lane === undefined) return `M${sx},${sy} C${sx},${sy + bend} ${ex},${ey - bend} ${ex},${ey}`;
            const dir = down ? 1 : -1;
            return `M${sx},${sy} C${sx},${sy + 18 * dir} ${lane},${sy + 8 * dir} ${lane},${sy + 30 * dir} L${lane},${ey - 30 * dir} C${lane},${ey - 8 * dir} ${ex},${ey - 18 * dir} ${ex},${ey}`;
        }
        const right = a.x + a.w <= b.x;
        const sx = right ? a.x + a.w : a.x, sy = a.y + a.h / 2;
        const ex = right ? b.x : b.x + b.w, ey = b.y + b.h / 2;
        if (scene.navigation && boxes.some(n => n !== a && n !== b &&
            n.x < Math.max(sx, ex) && n.x + n.w > Math.min(sx, ex) && n.y < sy && n.y + n.h > sy)) {
            // Same row, non-adjacent cards. Use the gutter above the row.
            const lane = Math.min(a.y, b.y) - 12;
            const x1 = a.x + a.w / 2, x2 = b.x + b.w / 2;
            return `M${x1},${a.y} V${lane} H${x2} V${b.y}`;
        }
        const bend = Math.max(30, Math.abs(ex - sx) / 2) * (right ? 1 : -1);
        return `M${sx},${sy} C${sx + bend},${sy} ${ex - bend},${ey} ${ex},${ey}`;
    }

    function render(previousSelection) {
        marks?.clear();
        viewport.replaceChildren();
        elements.clear();
        frames.length = 0;
        connections.clear();
        hovered = focused = highlighted = undefined;
        if (!scene) return;
        empty.textContent = scene.empty || "";
        empty.hidden = !scene.empty;
        document.getElementById("zoom").hidden = !scene.nodes.length;
        if (api?.start(scene, viewport) || dataMap?.start(scene, viewport)) {
            for (const [id, entry] of active) mark(id, true, entry);
            return;
        }
        stack?.start(scene, viewport);
        const board = scene.stack && stack;
        const count = (n, label) => n + " " + label + (n === 1 ? "" : "s");
        const nav = scene.navigation;
        const stats = [count(scene.nodes.length, "node") + " visible"];
        const candidates = scene.edges.filter(e => e.style === "candidate").length;
        const secondary = scene.edges.filter(e => e.secondary).length;
        if (nav?.at.tree === undefined && (!nav?.at.module || scene.edges.length)) {
            if (scene.edges.length !== candidates || !candidates) stats.push(count(scene.edges.length - candidates - secondary, "connection"));
            if (candidates) stats.push(count(candidates, "candidate"));
            if (secondary) stats.push(secondary + " more on focus");
        }
        if (board) stats.push("Zoom in for details");
        if (nav?.links > scene.edges.length) stats.push(nav.links + " in full map");
        document.getElementById("counts").textContent = stats.join(" · ");
        const byId = new Map();
        for (const group of scene.groups) byId.set(group.id, group);
        for (const node of scene.nodes) byId.set(node.id, node);
        const boxes = obstacles(), anchors = new Map(byId);
        for (const group of scene.groups) if (group.member) anchors.set(group.member, group);
        const groupLayer = el("g", { "aria-hidden": "true" }, viewport);
        const edgeLayer = el("g", inspectable ? {} : { "aria-hidden": "true" }, viewport);
        const nodeLayer = el("g", {}, viewport);
        for (const band of scene.bands ?? []) {
            if (board) { board.band(groupLayer, band); continue; }
            text(groupLayer, band.x, band.y + 4, band.label.toUpperCase(), "band-label");
        }
        for (const group of scene.groups) {
            const g = el("g", { class: `group status-${group.status}${group.deployment ? " deployment" : ""}${group.candidate ? " candidate" : ""}` }, groupLayer);
            frames.push({ box: group, g });
            el("rect", { x: group.x, y: group.y, width: group.w, height: group.h, rx: 10 }, g);
            if (group.deployment) continue;
            icon(g, "folder", group.x + 13, group.y + 9);
            title(g, group.label);
            text(g, group.x + 36, group.y + 21, shorten(group.label, group.w - 48), "group-label");
        }
        for (const edge of scene.edges) {
            const d = edge.points ? board?.route(edge.points) : edge.deployment ? "M" + edge.deployment.points.join(" L") : edgePath(edge, anchors, boxes);
            if (!d) continue;
            const path = el("path", { d, class: `edge edge-${edge.style} status-${edge.status}`, "marker-end": `url(#arrow-${edge.status})` }, edgeLayer);
            path.setAttribute("data-from", edge.from);
            path.setAttribute("data-to", edge.to);
            if (edge.secondary) path.classList.add("secondary");
            if (inspectable && inspector) {
                const source = byId.get(edge.from), destination = byId.get(edge.to);
                const candidate = edge.style === "infra" ? edge.candidateKind === "route" ? " · possible route" : " · depends on" : edge.deployment ? " · " + (edge.style === "candidate" ? "possible " : "") + edge.deployment.relation :
                    edge.candidateKind === "workflow" ? " · possible workflow reference" :
                    edge.style === "candidate" ? " · possible HTTP match" : "";
                const label = source.label + " → " + destination.label + candidate
                    + (edge.count ? " · " + edge.count : "");
                const hit = el("path", { d, class: "edge-hit clickable", tabindex: "0", role: "button", "aria-label": "Inspect " + label }, edgeLayer);
                hit.setAttribute("data-from", edge.from);
                hit.setAttribute("data-to", edge.to);
                if (edge.secondary) hit.classList.add("secondary");
                title(hit, label);
                hit.addEventListener("click", () => inspector.select(source, undefined, edge.to));
                hit.addEventListener("keydown", event => {
                    if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        inspector.select(source, undefined, edge.to, true);
                    }
                });
            }
            for (const id of [edge.from, edge.to]) {
                if (!connections.has(id)) connections.set(id, []);
                connections.get(id).push(path);
            }
        }
        for (const node of scene.nodes) {
            const actionable = node.root || node.target || node.file || node.module || inspectable;
            const attrs = {
                class: `node node-${node.kind} status-${node.status}${actionable ? " clickable" : ""}${node.chip ? " chip" : ""}`,
                "data-id": node.id
            };
            if (actionable) {
                attrs.tabindex = "0";
                attrs.role = "button";
                attrs["aria-label"] = inspectable ? "Inspect " + [...new Set([node.label, node.technology, node.role].filter(Boolean))].join(", ")
                    + ". Space for details, Enter to explore or open." : nodeAccessibleName(node);
            }
            const g = el("g", attrs, nodeLayer);
            if (node.id.startsWith("infra:")) g.setAttribute("data-infra", node.technology);
            if (scene.api?.selection && node.kind === "routes") g.setAttribute("data-method", scene.api.selection.method);
            elements.set(node.id, g);
            g.addEventListener("pointerenter", () => { hovered = node.id; highlight(); });
            g.addEventListener("pointerleave", () => { hovered = undefined; highlight(); });
            g.addEventListener("focus", () => {
                focused = node.id;
                highlight();
                if (inspector?.restoringFocus) return;
                const box = visibleArea();
                const x = transform.x + node.x * transform.k, y = transform.y + node.y * transform.k;
                if (x + node.w * transform.k < box.left || y + node.h * transform.k < 0 || x > box.right || y > box.height) {
                    center(node, transform.k, box);
                }
            });
            g.addEventListener("blur", () => { focused = undefined; highlight(); });
            if (actionable && fileType(node)) g.setAttribute("aria-label", attrs["aria-label"] + ", " + fileType(node));
            title(g, [node.label, node.technology !== node.label && (node.technology || fileType(node)), node.role, node.detail, node.file, node.outside ? node.outside + " links outside this view" : "",
                ...(node.findings || []), node.status !== "same" ? node.status : "",
                inspectable ? "Click to inspect · Double-click or Enter to open" : ""].filter(Boolean).join("\n"));
            el("rect", { class: "shape", x: node.x, y: node.y, width: node.w, height: node.h, rx: node.kind === "database" ? 16 : 7 }, g);
            const mid = node.y + (node.rows ? 15 : node.h / 2);
            if (!board) nodeIcon(g, node, mid, node.chip ? 15 : 20);
            if (board) board.add(g, node);
            else if (node.chip) {
                const detail = shorten(node.detail, node.w * 0.4);
                text(g, node.x + 33, mid + 4, shorten(node.label, node.w - 50 - detail.length * 6.2), "label");
                text(g, node.x + node.w - 8, mid + 4, detail, "detail end");
            } else if (node.rows) {
                el("line", { class: "divider", x1: node.x, y1: node.y + 29, x2: node.x + node.w, y2: node.y + 29 }, g);
                text(g, node.x + 38, node.y + 19, shorten(node.label, node.w - 52 - (node.detail?.length ?? 0) * 7), "label");
                if (node.detail) text(g, node.x + node.w - 10, node.y + 19, node.detail, "detail end");
                node.rows.forEach((row, index) => {
                    const y = node.y + 30 + index * 20;
                    if (row.status !== "same") el("rect", { class: `row-bg status-${row.status}`, x: node.x + 1, y, width: node.w - 2, height: 20 }, g);
                    const schema = node.id.startsWith("doc:") || node.id.startsWith("infra:");
                    const full = [row.text, row.value, row.note].filter(Boolean).join("  · ");
                    const column = Math.min(184, Math.floor(node.w * 0.36));
                    const label = schema ? shorten(row.text, row.value ? column - 18 : node.w - 20) : row.text;
                    const t = text(g, node.x + 10, y + 14, label, `row status-${row.status}`);
                    if (schema && row.value) {
                        const notes = row.note ? Math.min(node.w * 0.33, row.note.length * 7 + 16) : 0;
                        const value = el("tspan", { class: row.target || row.file ? "schema-link" : "schema-value", x: node.x + column }, t);
                        value.textContent = shorten(row.value, node.w - column - notes - 12);
                        if (row.note) {
                            const note = el("tspan", { class: "note end", "text-anchor": "end", x: node.x + node.w - 10 }, t);
                            note.textContent = shorten(row.note, notes - 8);
                        }
                    }
                    if (schema) title(t, full);
                    if (row.note && !schema) {
                        const note = el("tspan", { class: "note" }, t);
                        note.textContent = "  · " + row.note;
                    }
                    if (row.target || row.file) {
                        const context = scope();
                        t.classList.add("schema-action");
                        t.setAttribute("role", "button");
                        t.setAttribute("tabindex", "0");
                        t.setAttribute("aria-label", (row.target ? "Explore " : "Open ") + full);
                        const activate = event => {
                            if (event.type === "keydown" && !["Enter", " "].includes(event.key)) return;
                            event.preventDefault();
                            event.stopPropagation();
                            if (row.target) navigate(row.target, undefined, context);
                            else vscode.postMessage({ type: "open", ...context, file: row.file, line: row.line });
                        };
                        t.addEventListener("click", activate);
                        t.addEventListener("keydown", activate);
                    }
                });
            } else {
                const available = node.w - (node.target || node.root ? 65 : 48);
                const stack = [...new Set([node.technology, node.role].filter(v => v && v !== node.label))].join(" · ");
                const three = stack && node.detail && node.h >= 64;
                text(g, node.x + 39, mid + (three ? -13 : node.detail ? -3 : 4), shorten(node.label, available), "label");
                if (three) text(g, node.x + 39, mid + 3, shorten(stack, available + 10), "detail stack");
                if (node.detail) text(g, node.x + 39, mid + (three ? 19 : 13),
                    shorten(three ? node.detail : [node.role, node.detail].filter(Boolean).join(" · "), available + 14), "detail");
                if (node.target || node.root) {
                    el("rect", { x: node.x + node.w - 32, y: node.y, width: 32, height: node.h, class: "expand" }, g);
                    icon(g, "next", node.x + node.w - 23, mid - 7, 14).classList.add("chevron");
                }
                if (node.outside) text(g, node.x + node.w - 8, node.y - 5, "↗ " + node.outside, "detail end outside");
            }
            if (node.findings && node.findings.length) {
                const badge = el("g", { class: "finding", "aria-hidden": "true" }, g);
                el("circle", { cx: node.x + node.w, cy: node.y, r: 9 }, badge);
                text(badge, node.x + node.w, node.y + 4, "!", "center");
                title(badge, node.findings.join("\n"));
            }
            if (actionable) {
                const context = scope();
                const target = node.module ? { module: node.module } : { file: node.file, ...(node.line ? { line: node.line } : {}) };
                const open = event => {
                    if (node.root) return switchRoot(node.root);
                    if (node.target) return navigate(node.target, undefined, context, { focusFirst: event?.type === "keydown" });
                    if (!node.file && !node.module) return inspector?.select(node, undefined, undefined, true);
                    pinned = node.id;
                    vscode.postMessage({ type: "open", root: context.root, revision: context.revision, ...target });
                };
                const inspect = inspectable && inspector && !node.id.startsWith("range:");
                if (inspect && previousSelection?.id === node.id) {
                    const peer = previousSelection.peer;
                    if (!peer || scene.edges.some(e => e.from === node.id && e.to === peer)) {
                        inspector.select(node, !peer && (node.target || node.root || node.file || node.module) ? open : undefined,
                            peer, false, previousSelection);
                    }
                }
                g.addEventListener("click", event => {
                    if (!inspect || event.target.closest(".expand")) return open(event);
                    inspector.select(node, node.target || node.root || node.file || node.module ? open : undefined);
                });
                if (inspect) g.addEventListener("dblclick", open);
                g.addEventListener("keydown", event => {
                    if (event.repeat || event.altKey || event.ctrlKey || event.metaKey) return;
                    if (event.key !== "Enter" && event.key !== " " && event.key !== "Spacebar") return;
                    event.preventDefault();
                    if (inspect && event.key !== "Enter") {
                        inspector.select(node, node.target || node.root || node.file || node.module ? open : undefined, undefined, true);
                        return;
                    }
                    open(event);
                });
            }
        }
        for (const [id, entry] of active) mark(id, true, entry);
    }

    /** Blinks a card: yellow while an agent writes there, blue while it reads. */
    function mark(id, on, { agent, action = "edit" } = {}) {
        const node = elements.get(id);
        if (!node) return;
        node.classList.toggle("active", on);
        if (agent) {
            node.dataset.agent = agent;
            node.dataset.action = action;
            node.setAttribute("aria-description", agent + (action === "read" ? " is reading here" : " is changing files here"));
            const colour = action === "read" ? "var(--accent)" : "var(--changed)";
            for (const g of [node, api?.frame(id) ?? dataMap?.frame(id)]) g?.style.setProperty("--agent", colour);
        } else if (!on) node.removeAttribute("aria-description");
        if (scene?.data) dataMap?.activity();
    }

    let highlighted;
    function highlight() {
        const id = hovered ?? focused ?? inspector?.current()?.id ?? results[index]?.node.id;
        if (id === highlighted) return;
        const links = id => connections.get(scene?.stack ? stack.owner(id) : id) || [];
        elements.get(highlighted)?.classList.remove("highlight");
        for (const edge of links(highlighted)) edge.classList.remove("highlight");
        highlighted = id;
        elements.get(id)?.classList.add("highlight");
        for (const edge of links(id)) edge.classList.add("highlight");
        if (scene?.stack) stack.trace(id);
        if (scene?.data) dataMap?.trace(id);
    }

    function scope() {
        return { root: state.root, group: state.group, revision };
    }

    function history() {
        const key = JSON.stringify([state.root, state.group, state.view === "structure"]);
        if (!histories.has(key)) {
            if (histories.size >= 32) histories.delete(histories.keys().next().value);
            histories.set(key, []);
        }
        return histories.get(key);
    }

    let focusAfterNavigation;
    function navigate(at, file, context = scope(), { remember = true, focusFirst = false, focusId, selection } = {}) {
        if (context.revision !== revision || context.root !== state.root || context.group !== state.group) return;
        if (remember) {
            const stack = history();
            const current = inspector?.current();
            stack.push({ at: state.at, view: state.view, focus: focused, selection: current &&
                { id: current.id, peer: current.peer, offset: current.offset, filter: current.filter } });
            if (stack.length > 64) stack.shift();
        }
        focusAfterNavigation = { focusFirst, focusId, selection };
        closeFiles();
        vscode.postMessage({ type: "navigate", ...context, at, file });
    }

    function goBack() {
        const entry = history().pop();
        if (entry && entry.view !== "architecture" && !entry.at?.catalog && !entry.at?.data && entry.at?.tree === undefined) {
            vscode.postMessage({ type: "view", view: entry.view });
            return;
        }
        const parent = entry?.at ?? scene?.navigation?.trail.at(-2)?.at;
        if (parent) navigate(parent, undefined, scope(), { remember: false, focusId: entry?.focus, selection: entry?.selection });
        else if (roots.length > 1 && state.root !== "owlr:workspace") switchRoot("owlr:workspace");
    }

    function renderTrail() {
        const nav = scene.navigation;
        const outside = document.getElementById("outside");
        outside.hidden = !nav?.outside?.length;
        outside.replaceChildren();
        if (!outside.hidden) {
            const label = document.createElement("span");
            label.textContent = "Outside this view";
            outside.appendChild(label);
            for (const { file, count, incoming } of nav.outside) {
                const link = document.createElement("button");
                const name = file.split("/").slice(-2).join("/");
                link.textContent = (incoming ? "← " : "→ ") + name + (count > 1 ? " ×" + count : "");
                link.title = (incoming ? "Incoming from " : "Outgoing to ") + file;
                link.setAttribute("aria-label", link.title);
                link.addEventListener("click", () => reveal(file));
                outside.appendChild(link);
            }
        }
        navigation.hidden = !nav;
        if (!nav) return;
        back.disabled = nav.trail.length <= 1 && !history().length && (roots.length < 2 || state.root === "owlr:workspace");
        trail.replaceChildren();
        const context = scope();
        if (roots.length > 1 && state.root !== "owlr:workspace") {
            const home = document.createElement("button");
            home.textContent = "Workspace";
            home.addEventListener("click", () => switchRoot("owlr:workspace"));
            trail.appendChild(home);
            icon(trail, "next", undefined, undefined, 12);
        }
        for (const [i, crumb] of nav.trail.entries()) {
            const current = i === nav.trail.length - 1;
            const item = document.createElement(current ? "span" : "button");
            item.textContent = item.title = crumb.label;
            if (current) item.setAttribute("aria-current", "page");
            else item.addEventListener("click", () => navigate(crumb.at, undefined, context));
            if (i) icon(trail, "next", undefined, undefined, 12);
            trail.appendChild(item);
        }
        trail.scrollLeft = trail.scrollWidth;
        browse.hidden = !nav.at.module;
        document.getElementById("pager").hidden = nav.pages <= 1;
        const page = nav.at.page ?? 0;
        previous.disabled = !page;
        next.disabled = page + 1 >= nav.pages;
        const position = document.getElementById("page");
        position.textContent = (page + 1) + " / " + nav.pages;
        position.title = nav.total + " items";
    }
    back.addEventListener("click", goBack);
    window.addEventListener("keydown", event => {
        if (scene?.navigation && event.altKey && event.key === "ArrowLeft" && !back.disabled) {
            event.preventDefault();
            goBack();
        }
    });
    browse.addEventListener("click", () => {
        const at = scene.navigation.at;
        vscode.postMessage({ type: "open", ...scope(), module: at.module, dir: at.dir });
    });
    for (const [button, step] of [[previous, -1], [next, 1]]) {
        button.addEventListener("click", () => {
            const at = scene.navigation.at;
            if (!button.disabled) navigate({ ...at, page: (at.page ?? 0) + step }, undefined, scope(), { remember: false });
        });
    }

    // Measure the unobstructed area in SVG coordinates only when moving the camera.
    // Layout, pointer positions and virtualized cards still use the full canvas.
    function visibleArea() {
        const { left, width, height } = fitArea.getBoundingClientRect();
        const x = left - svg.getBoundingClientRect().left;
        return { left: x, right: x + width, width, height };
    }
    function center(node, k, box = visibleArea()) {
        transform = { k, x: box.left + box.width / 2 - (node.x + node.w / 2) * k, y: box.height / 2 - (node.y + node.h / 2) * k };
        applyTransform();
    }
    function zoomTo(node, k, box) {
        autoFit = false;
        center(node, k, box);
    }
    function showResult(move) {
        const result = results[index];
        matches.textContent = result ? (searchable ? "View " : "") + `${index + 1}/${results.length}` : search.value.trim() ? "No results" : "";
        if (result && move) {
            autoFit = false;
            hovered = undefined;
            const { node, row } = result;
            const k = Math.max(1, transform.k);
            // A tall table may fill many screens. Reveal the matching row or the header.
            const box = visibleArea();
            const tall = node.h * k > box.height - 60;
            const y = node.y + (row < 0 ? 15 : scene.data || scene.stack ? 68 + row * 24 : 40 + row * 20);
            if (tall || !searchable || transform.x + node.x * transform.k < box.left ||
                transform.x + (node.x + node.w) * transform.k > box.right || transform.y + node.y * transform.k < 0 ||
                transform.y + (node.y + node.h) * transform.k > box.height) center(tall ? { ...node, y, h: 0 } : node, k, box);
        }
        highlight();
    }
    function find(move) {
        const query = search.value.trim().toLowerCase();
        const previous = results[index]?.node.id;
        const includes = value => value?.toLowerCase().includes(query);
        results = [];
        if (query) {
            for (const node of scene.nodes) {
                if (elements.get(node.id)?.getAttribute("data-masked") || node.data?.refers) continue;
                const header = includes(node.label) || includes(node.module) || includes(node.file) || includes(node.detail)
                    || includes(node.technology) || includes(node.role);
                const row = header ? -1 : node.rows?.findIndex(r => includes(r.text) || includes(r.value) || includes(r.note)) ?? -1;
                if (header || row >= 0) results.push({ node, row });
            }
        }
        index = move ? 0 : Math.max(0, results.findIndex(r => r.node.id === previous));
        showResult(move);
        if (!query && move) {
            if (searchCamera && !searchCamera.autoFit) {
                transform = searchCamera.transform;
                autoFit = false;
                applyTransform();
            } else fit();
            searchCamera = undefined;
        }
    }

    // Keep the large indexes in the extension host. Reject delayed replies
    // after edits, folder switches or a newer keystroke. Scrolling asks for the next window.
    const searchPage = 30;
    const hitIcons = { component: "package", module: "module", service: "infrastructure", database: "data", table: "table",
        endpoint: "api", screen: "pages", command: "commands", repository: "folder" };
    let request = 0, searchTimer, pending = false, enterPending = false;
    let hits = [], found, resultsObserver;
    function placeholder(parent, rows) {
        const box = document.createElement("div");
        box.className = "tool-skeleton results-skeleton";
        box.setAttribute("aria-hidden", "true");
        for (let i = 0; i < rows; i++) {
            const row = document.createElement("div");
            row.className = "sk-row";
            for (const [cls, width] of [["sk-icon"], ["sk-line", [64, 82, 48, 71, 57][i % 5] + "%"]]) {
                const part = document.createElement("span");
                part.className = cls;
                if (width) part.style.setProperty("--w", width);
                row.appendChild(part);
            }
            box.appendChild(row);
        }
        parent.appendChild(box);
        return box;
    }
    function closeFiles() {
        clearTimeout(searchTimer);
        request++;
        pending = enterPending = false;
        hits = [];
        found = undefined;
        resultsObserver?.disconnect();
        fileResults.replaceChildren();
        fileResults.hidden = true;
    }
    function lookup() {
        closeFiles();
        const query = search.value.trim();
        if (!searchable || !query) return;
        pending = true;
        if (!results.length) matches.textContent = "…";
        // The list opens at once, in the shape of the results that are on their way.
        placeholder(fileResults, 4);
        fileResults.hidden = false;
        const message = { type: "search", ...scope(), request, query, offset: 0, limit: searchPage };
        searchTimer = setTimeout(() => vscode.postMessage(message), 100);
    }
    function searchMore() {
        if (pending || !found || found.loaded >= found.total) return;
        pending = true;
        found.end.replaceChildren();
        placeholder(found.end, 3);
        vscode.postMessage({ type: "search", ...scope(), request, query: found.query, offset: found.loaded, limit: searchPage });
    }
    function reveal(file) {
        navigate({}, file);
    }
    function go(hit) {
        if (hit.target) navigate(hit.target);
        else if (hit.root) switchRoot(hit.root, hit.file);
        else reveal(hit.file);
    }
    function displayResults(data) {
        if (data.revision !== revision || data.request !== request || !pending) return;
        // Only the window that continues the list.
        if (data.offset && (!found || data.offset !== found.loaded)) return;
        pending = false;
        const { total, offset, sections = [] } = data;
        const items = data.hits ?? [];
        if (!offset) {
            fileResults.replaceChildren();
            if (!results.length) matches.textContent = total ? total + (total === 1 ? " result" : " results") : "No results";
            if (!total) { fileResults.hidden = true; return; }
            if (enterPending) { go(items[0]); return; }
            found = { query: search.value.trim(), total, loaded: 0, groups: new Map(), sections: new Map(sections.map(s => [s.kind, s])) };
            const bar = document.createElement("div");
            bar.className = "results-bar";
            bar.textContent = total.toLocaleString("en-US") + (total === 1 ? " result" : " results") + " · " +
                sections.map(s => s.label + " " + s.total.toLocaleString("en-US")).join(" · ");
            fileResults.appendChild(bar);
            found.list = document.createElement("div");
            fileResults.appendChild(found.list);
            found.end = document.createElement("div");
            found.end.className = "results-more";
            fileResults.appendChild(found.end);
        }
        for (const item of items) {
            let group = found.groups.get(item.kind);
            if (!group) {
                const info = found.sections.get(item.kind) ?? { label: item.kind, total: 0 };
                group = document.createElement("div");
                group.className = "results-section";
                group.setAttribute("role", "group");
                const head = document.createElement("div");
                head.className = "results-head";
                icon(head, hitIcons[item.kind] ?? "file");
                const label = document.createElement("span");
                label.textContent = info.label;
                const count = document.createElement("span");
                count.className = "tool-count";
                count.textContent = info.total.toLocaleString("en-US");
                head.appendChild(label);
                head.appendChild(count);
                group.setAttribute("aria-label", info.label + ", " + info.total + " results");
                group.appendChild(head);
                found.list.appendChild(group);
                found.groups.set(item.kind, group);
            }
            const button = document.createElement("button");
            button.className = "file-hit";
            button.title = [item.label, item.detail].filter(Boolean).join("\n");
            button.setAttribute("aria-label", "Show on the map " + [item.label, item.detail].filter(Boolean).join(", "));
            if (item.kind === "file") fileIcon(button, item.file);
            else icon(button, hitIcons[item.kind] ?? "file");
            for (const value of [item.label, item.detail ?? ""]) {
                const span = document.createElement("span");
                span.textContent = value;
                button.appendChild(span);
            }
            button.addEventListener("click", () => go(item));
            button.addEventListener("keydown", event => {
                const at = hits.indexOf(button);
                if (event.key === "Escape") { closeFiles(); search.focus(); }
                else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                    event.preventDefault();
                    if (event.key === "ArrowDown" && at >= hits.length - 3) searchMore();
                    (hits[at + (event.key === "ArrowDown" ? 1 : -1)] ?? (event.key === "ArrowUp" ? search : button)).focus();
                }
            });
            hits.push(button);
            group.appendChild(button);
        }
        found.loaded = offset + items.length;
        found.end.replaceChildren();
        resultsObserver?.disconnect();
        if (found.loaded < found.total) {
            const left = found.total - found.loaded;
            const more = document.createElement("button");
            more.className = "results-more-button";
            more.textContent = "Show " + Math.min(searchPage, left) + " more · " + left.toLocaleString("en-US") + " left";
            more.addEventListener("click", () => { searchMore(); search.focus(); });
            found.end.appendChild(more);
            if (typeof IntersectionObserver === "function") {
                resultsObserver = new IntersectionObserver(entries => { if (entries.some(e => e.isIntersecting)) searchMore(); },
                    { root: fileResults, rootMargin: "80px" });
                resultsObserver.observe(found.end);
            }
        }
        fileResults.hidden = false;
    }
    fileResults.addEventListener("scroll", () => {
        if (fileResults.scrollTop + fileResults.clientHeight >= fileResults.scrollHeight - 80) searchMore();
    });
    window.addEventListener("pointerdown", event => {
        if (!event.target.closest("#find")) closeFiles();
    });
    document.getElementById("find").addEventListener("focusout", event => {
        if (event.relatedTarget && !event.relatedTarget.closest("#find")) closeFiles();
    });
    search.addEventListener("input", () => {
        if (!scene) return;
        searchCamera ??= { transform, autoFit };
        find(true);
        lookup();
    });
    search.addEventListener("click", () => { if (fileResults.hidden && !pending) lookup(); });
    search.addEventListener("keydown", event => {
        if (event.isComposing || !scene) return;
        if (event.key === "Escape" && search.value) {
            event.preventDefault();
            search.value = "";
            closeFiles();
            find(true);
        } else if (hits.length && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
            event.preventDefault();
            hits[event.key === "ArrowDown" ? 0 : hits.length - 1].focus();
        } else if (event.key === "Enter" && results.length) {
            event.preventDefault();
            index = (index + (event.shiftKey ? -1 : 1) + results.length) % results.length;
            showResult(true);
        } else if (event.key === "Enter" && (hits.length || pending)) {
            event.preventDefault();
            if (hits.length) hits[0].click();
            else enterPending = true;
        }
    });

    function applyTransform() {
        if (scene?.api) api?.update(transform, svg.getBoundingClientRect());
        else if (scene?.data) dataMap?.update(transform, svg.getBoundingClientRect());
        else if (scene?.stack) stack?.update(transform);
        viewport.setAttribute("transform", `translate(${transform.x},${transform.y}) scale(${transform.k})`);
        scale.textContent = transform.k < 0.01 ? "<1%" : Math.round(transform.k * 100) + "%";
        zoomIn.disabled = transform.k >= 3;
        zoomOut.disabled = transform.k <= 0.05;
    }
    let fittedCanvas;
    function fit() {
        autoFit = true;
        if (!scene?.nodes.length) return;
        const box = visibleArea();
        if (!box.width || !box.height) return;
        fittedCanvas = dimensions();
        const k = Math.min(1.2, box.width / scene.width, Math.max(1, box.height - 52) / scene.height);
        center({ x: 0, y: 0, w: scene.width, h: scene.height }, k, box);
    }
    function zoom(target, event) {
        const box = event ? svg.getBoundingClientRect() : visibleArea();
        const px = event ? event.clientX - box.left : box.left + box.width / 2;
        const py = event ? event.clientY - box.top : box.height / 2;
        const k = Math.min(3, Math.max(Math.min(0.05, transform.k), target));
        autoFit = false;
        transform.x = px - (px - transform.x) * (k / transform.k);
        transform.y = py - (py - transform.y) * (k / transform.k);
        transform.k = k;
        applyTransform();
    }

    let drag;
    svg.addEventListener("pointerdown", event => {
        const clickable = event.target.closest(".clickable");
        if (clickable && !scene?.data && !scene?.stack) return;
        drag = { x: event.clientX - transform.x, y: event.clientY - transform.y };
        // Cards fill these boards. Drag from one, or click it by staying in place.
        if (clickable) { drag.start = [event.clientX, event.clientY]; return; }
        svg.setPointerCapture(event.pointerId);
        svg.classList.add("dragging");
    });
    svg.addEventListener("pointermove", event => {
        if (!drag) return;
        if (drag.start) {
            if (Math.hypot(event.clientX - drag.start[0], event.clientY - drag.start[1]) < 5) return;
            drag.start = undefined;
            svg.setPointerCapture(event.pointerId);
            svg.classList.add("dragging");
        }
        autoFit = false;
        transform.x = event.clientX - drag.x;
        transform.y = event.clientY - drag.y;
        applyTransform();
    });
    function endDrag() { drag = undefined; svg.classList.remove("dragging"); }
    svg.addEventListener("pointerup", endDrag);
    svg.addEventListener("pointercancel", endDrag);
    svg.addEventListener("lostpointercapture", endDrag);
    svg.addEventListener("wheel", event => {
        event.preventDefault();
        zoom(transform.k * Math.exp(-event.deltaY * 0.0015), event);
    }, { passive: false });
    zoomIn.addEventListener("click", () => zoom(transform.k * 1.25));
    zoomOut.addEventListener("click", () => zoom(transform.k / 1.25));
    scale.addEventListener("click", () => zoom(1));
    document.getElementById("fit").addEventListener("click", fit);
    const refreshButton = document.getElementById("refresh");
    refreshButton.addEventListener("click", () => {
        refreshButton.setAttribute("aria-busy", "true");
        vscode.postMessage({ type: "refresh", root: state.root });
    });
    document.getElementById("first-scan")?.addEventListener("click", () => vscode.postMessage({ type: "scan", ...scope() }));
    // One control for every scan: its main part runs a Normal Scan, the arrow offers the assisted ones.
    const scanButton = document.getElementById("scan");
    const scanMenu = document.getElementById("scan-menu");
    const scanModes = [
        { mode: "normal", label: "Normal Scan", detail: "Local analysis with saved decisions. No AI.", icon: "refresh" },
        { mode: "changes", label: "AI-Assisted Scan of changes…", detail: "An agent reviews only what saved decisions do not cover.", icon: "assist" },
        { mode: "full", label: "Full AI-Assisted Scan…", detail: "An agent reviews everything and replaces assisted hints.", icon: "assist" },
        { mode: "reset", label: "Reset Project Map…", detail: "Remove saved scan decisions and return to first setup.", icon: "reset" }
    ];
    function closeScanMenu(restore) {
        if (!scanMenu || scanMenu.hidden) return;
        scanMenu.hidden = true;
        scanButton.setAttribute("aria-expanded", "false");
        if (restore) scanButton.focus();
    }
    function openScanMenu(focusLast = false) {
        scanMenu.replaceChildren();
        for (const item of scanModes) {
            const option = document.createElement("button");
            option.className = "scan-option";
            option.setAttribute("role", "menuitem");
            option.dataset.mode = item.mode;
            icon(option, item.icon);
            const text = document.createElement("span");
            for (const [tag, value] of [["strong", item.label], ["span", item.detail]]) {
                const part = document.createElement(tag);
                part.textContent = value;
                text.appendChild(part);
            }
            option.appendChild(text);
            option.addEventListener("click", () => {
                closeScanMenu(true);
                if (item.mode === "normal") refreshButton.click();
                else vscode.postMessage({ type: "scan", ...scope(), mode: item.mode });
            });
            scanMenu.appendChild(option);
        }
        scanMenu.hidden = false;
        scanButton.setAttribute("aria-expanded", "true");
        const options = scanMenu.children;
        options[focusLast ? options.length - 1 : 0].focus();
    }
    scanButton.addEventListener("click", () => scanMenu.hidden ? openScanMenu() : closeScanMenu(true));
    scanButton.addEventListener("keydown", event => {
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        event.preventDefault();
        openScanMenu(event.key === "ArrowUp");
    });
    scanMenu.addEventListener("keydown", event => {
        const options = [...scanMenu.children], at = options.indexOf(document.activeElement);
        if (event.key === "Escape") { event.preventDefault(); event.stopPropagation?.(); closeScanMenu(true); }
        else if (event.key === "Tab") closeScanMenu(false);
        else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
            event.preventDefault();
            const next = event.key === "Home" ? 0 : event.key === "End" ? options.length - 1
                : (at + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length;
            options[next].focus();
        }
    });
    window.addEventListener("pointerdown", event => {
        if (!event.target.closest(".scan-group")) closeScanMenu(false);
    });
    compare.addEventListener("change", () => vscode.postMessage({ type: "group", root: state.root, id: compare.value }));
    rootSelect.addEventListener("change", () => vscode.postMessage({ type: "root", root: rootSelect.value }));

    function option(parent, value, label, selected) {
        const o = document.createElement("option");
        o.value = value;
        o.textContent = label;
        o.selected = selected;
        parent.appendChild(o);
    }

    window.addEventListener("message", ({ data }) => {
        if (data.type === "state") {
            const previousSelection = inspector?.current();
            inspector?.close();
            roots = data.roots;
            const setup = document.getElementById("setup");
            if (setup) {
                setup.hidden = !data.setup;
                for (const id of ["tabs", "find", "scan-group", "scan", "refresh"]) {
                    const item = document.getElementById(id);
                    if (item) item.hidden = !!data.setup;
                }
            }
            inspectable = !!data.inspectable && !!inspector && data.view === "architecture";
            if (relation) {
                relation.hidden = data.view !== "architecture" || !data.kinds?.length;
                relation.replaceChildren();
                option(relation, "", "All connections", !data.filter);
                for (const kind of data.kinds ?? []) option(relation, kind, kind, data.filter === kind);
            }
            const nav = data.scene.navigation;
            const revealTarget = data.retained ? undefined : nav?.reveal;
            const at = nav?.at;
            if (protocol) {
                const inventory = data.scene.api;
                protocol.hidden = !(inventory?.protocols?.length > 1);
                protocol.replaceChildren();
                if (!protocol.hidden) {
                    option(protocol, "", "All protocols", !inventory.protocol);
                    for (const { id, label, total } of inventory.protocols) {
                        const name = id === "ws" ? "WS · WebSocket" : label;
                        option(protocol, id, name + " (" + total + ")", inventory.protocol === id);
                    }
                }
            }
            const key = JSON.stringify([data.root, data.view, data.group,
                at?.pkg, at?.module, at?.dir, at?.page ?? 0, at?.cluster, at?.focus, at?.data, at?.tree, at?.area, at?.support,
                at?.section, at?.item, at?.protocol, at?.infra]);
            if (fitted && fitted !== key) {
                cameras.delete(fitted);
                cameras.set(fitted, searchCamera ?? { autoFit, transform });
                if (cameras.size > 64) cameras.delete(cameras.keys().next().value);
            }
            closeFiles();
            revision = data.revision;
            searchable = data.searchable;
            const sameBounds = sameSize(scene, data.scene);
            scene = data.scene;
            if (tabs.children.length !== data.views.length || data.views.some((v, i) => tabs.children[i].dataset.view !== v.id)) {
                tabs.replaceChildren();
            }
            for (const [i, view] of data.views.entries()) {
                let button = tabs.children[i];
                if (!button) {
                    button = document.createElement("button");
                    button.dataset.view = view.id;
                    button.textContent = view.label;
                    icon(button, view.id);
                    button.addEventListener("click", () => vscode.postMessage({ type: "view", view: view.id }));
                    tabs.appendChild(button);
                }
                button.className = view.id === data.view ? "tab selected" : "tab";
                button.setAttribute("aria-pressed", String(view.id === data.view));
            }
            compare.replaceChildren();
            compare.hidden = !!data.workspace || !!data.setup;
            option(compare, "", "Current structure", !data.group);
            for (const group of data.groups) option(compare, group.id, `${group.title} — ${group.summary}`, group.id === data.group);
            rootSelect.replaceChildren();
            if (roots.length > 1) option(rootSelect, "owlr:workspace", "Workspace", data.workspace);
            for (const root of data.roots) option(rootSelect, root.id, root.name, root.id === data.root);
            rootSelect.hidden = data.roots.length < 2;
            summary.textContent = data.summary || "";
            summary.title = summary.textContent;
            document.getElementById("comparison").hidden = !data.summary;
            info.textContent = [data.info, ...(data.diagnostics ?? [])].filter(Boolean).join(" · ");
            info.title = info.textContent;
            if (state.root !== data.root) {
                for (const entry of active.values()) clearTimeout(entry.timer);
                active.clear();
            }
            const sameFolder = state.root === data.root && state.group === data.group;
            const sameScene = key === fitted && !revealTarget;
            let restoreFocus = key === fitted && focused;
            // Replacing the SVG removes the focused card. Stay in the tree on
            // keyboard entry and return to the originating card on Back.
            if (sameFolder && nav && focusAfterNavigation) {
                restoreFocus = focusAfterNavigation.focusFirst
                    ? scene.nodes.find(node => node.target || node.module || node.file)?.id
                    : focusAfterNavigation.focusId;
            }
            const restoreSelection = sameFolder && focusAfterNavigation?.selection;
            focusAfterNavigation = undefined;
            if (key !== fitted || revealTarget) {
                pinned = undefined;
                const saved = cameras.get(key);
                autoFit = saved?.autoFit ?? true;
                if (saved) transform = saved.transform;
                fitted = key;
                search.value = "";
                searchCamera = undefined;
            }
            state = { view: data.view, group: data.group, root: data.root, at: at ?? (data.view === "data" ? { data: "overview" } : sameFolder ? state.at : undefined) };
            highlighted = undefined;
            renderTrail();
            render(sameScene ? previousSelection : restoreSelection);
            // A background refresh after toggling a list must not reframe the same scene.
            if (autoFit && (!sameScene || !sameBounds)) fit();
            else applyTransform();
            find(false);
            if (search.value && document.activeElement === search) lookup();
            if (data.anchor && elements.has(data.anchor) && !scene.api) {
                pinned = data.anchor;
                if (!autoFit) center(scene.nodes.find(node => node.id === pinned), transform.k);
            }
            if (data.retained && nav?.reveal) pinned = nav.reveal;
            if (revealTarget) {
                const target = scene.nodes.find(n => n.id === revealTarget);
                if (target) {
                    pinned = target.id;
                    // Keep the surrounding files visible when the page already
                    // fits. A manual zoom needs to be brought to the result.
                    if (!autoFit || transform.k < 0.9) {
                        autoFit = false;
                        center(target, Math.max(1, transform.k));
                    }
                    elements.get(target.id)?.focus({ preventScroll: true });
                }
            } else if (restoreFocus) {
                if (!elements.has(restoreFocus) && scene.api) api?.restore(restoreFocus);
                else elements.get(restoreFocus)?.focus({ preventScroll: true });
            }
            vscode.setState(state);
            tools?.refresh(data);
        } else if (data.type === "refreshed") {
            refreshButton.removeAttribute("aria-busy");
        } else if (data.type === "apiRows") {
            api?.receive(data);
        } else if (data.type === "lens" || data.type === "impactChanged") {
            tools?.receive(data);
        } else if (data.type === "details") {
            inspector?.render(data, roots);
        } else if (data.type === "results") {
            displayResults(data);
        } else if (data.type === "activity") {
            if (data.root !== state.root) return;
            for (const id of data.ids) {
                clearTimeout(active.get(id)?.timer);
                // A write is not covered by a later read of the same card.
                const action = data.action === "read" && active.get(id)?.action !== "edit" ? "read" : "edit";
                mark(id, true, { agent: data.agent, action });
                const timer = setTimeout(() => { active.delete(id); mark(id, false); }, 8000);
                active.set(id, { timer, agent: data.agent, action });
            }
        }
    });
    function dimensions() {
        const box = svg.getBoundingClientRect();
        return { width: Math.round(box.width), height: Math.round(box.height) };
    }
    function sameSize(previous, next) {
        return previous?.width === next.width && previous?.height === next.height;
    }
    let resizeTimer, reportedCanvas = dimensions();
    function resize() {
        // A delayed ResizeObserver callback may belong to a scene we already fitted.
        if (autoFit && !sameSize(fittedCanvas, dimensions())) fit();
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(() => {
            const size = dimensions();
            if (sameSize(reportedCanvas, size)) return;
            reportedCanvas = size;
            const anchor = focused ?? pinned ?? scene?.nodes[0]?.id;
            vscode.postMessage({ type: "size", revision, anchor, ...size });
        }, 100);
    }
    window.addEventListener("resize", resize);
    if (typeof ResizeObserver !== "undefined") new ResizeObserver(resize).observe(svg);
    vscode.postMessage({ type: "ready", state, workspace: true, ...reportedCanvas });
})();
