// The architecture board: components in their containers, with what surrounds
// them. The extension places the cards and routes the lines. From far away a
// card shows its name and what it is made of. Closer, it lists what is inside.
window.createStackMap = function ({ el, text, icon, nodeIcon, shorten, scope, navigate, open }) {
    const legend = document.getElementById("stack-legend");
    const cards = new Map(), members = new Map();
    let level, peers = new Map();
    const header = 64, rowHeight = 24, near = .85;

    function sized(parent, x, y, value, cls, size) {
        const node = text(parent, x, y, value, cls);
        node.style.fontSize = size + "px";
        return node;
    }
    /** Right angles with soft corners. */
    function route(points) {
        let d = "M" + points[0];
        for (let i = 1; i < points.length - 1; i++) {
            const [[ax, ay], [x, y], [bx, by]] = points.slice(i - 1, i + 2);
            const r = Math.min(8, (Math.abs(ax - x) + Math.abs(ay - y)) / 2, (Math.abs(bx - x) + Math.abs(by - y)) / 2);
            d += " L" + [x + Math.sign(ax - x) * r, y + Math.sign(ay - y) * r] + " Q" + [x, y] + " " + [x + Math.sign(bx - x) * r, y + Math.sign(by - y) * r];
        }
        return d + " L" + points.at(-1);
    }
    /** The largest size at which a name fits, up to a limit. */
    function fitted(parent, x, y, value, cls, width, limit, least) {
        const size = Math.max(least, Math.min(limit, width / (value.length * .61)));
        return sized(parent, x, y, shorten(value, width * 12.6 / size), cls, size);
    }

    function chip(g, node, full) {
        const { x, y, w, h, badge } = node;
        if (!full) {
            nodeIcon(g, { ...node, x: x - 2 }, y + h / 2, 28);
            const ports = badge ? shorten(badge, w * .34) : "";
            if (ports) sized(g, x + w - 10, y + h / 2 + 6, ports, "detail end", 16);
            fitted(g, x + 44, y + h / 2 + 7, node.label, "label", w - 58 - ports.length * 9.8, 23, 16);
            return;
        }
        nodeIcon(g, node, y + h / 2, 18);
        const ports = badge ? shorten(badge, w * .42) : "";
        if (ports) text(g, x + w - 10, y + 17, ports, "detail end");
        sized(g, x + 40, y + 17, shorten(node.label, w - 58 - ports.length * 7), "label", 13);
        text(g, x + 40, y + 33, shorten(node.detail || node.role || "", (w - 52) * 1.12), "detail");
    }

    function rows(g, node) {
        const { x, w } = node, context = scope();
        let section;
        node.rows.forEach((row, i) => {
            const y = node.y + header + i * rowHeight;
            const kind = row.file ? "build" : "inside";
            if (kind !== section) el("line", { class: "divider", x1: x, x2: x + w, y1: y - 1, y2: y - 1 }, g);
            section = kind;
            const item = el("g", { class: "data-row status-" + row.status }, g);
            el("rect", { class: "data-row-bg", x: x + 5, y: y + 1, width: w - 10, height: rowHeight - 2, rx: 4 }, item);
            const full = [row.text, row.value, row.note].filter(Boolean).join(" · ");
            el("title", {}, item).textContent = full;
            const value = shorten(row.value ?? "", w * .58);
            text(item, x + 14, y + 16, shorten(row.text, w - 40 - value.length * 7.3), "data-field" + (kind === "build" ? " quiet" : ""));
            text(item, x + w - 14, y + 16, value, (row.file ? "data-link" : "data-type") + " end");
            if (!row.target && !row.file) return;
            item.classList.add("clickable");
            item.setAttribute("role", "button");
            item.setAttribute("tabindex", "0");
            item.setAttribute("aria-label", (row.target ? "Explore " : "Open ") + full);
            const activate = event => {
                event.stopPropagation();
                if (event.type === "keydown") {
                    if (event.repeat || (event.key !== "Enter" && event.key !== " ")) return;
                    event.preventDefault();
                }
                if (row.target) navigate(row.target, undefined, context, { focusFirst: event.type === "keydown" });
                else open(row.file, row.line, context);
            };
            item.addEventListener("click", activate);
            item.addEventListener("keydown", activate);
            item.addEventListener("dblclick", event => event.stopPropagation());
        });
    }

    function card(g, node, full) {
        const { x, y, w, h } = node;
        const kind = [...new Set([node.technology, node.role].filter(v => v && v !== node.label))].join(" · ");
        if (full) {
            nodeIcon(g, { ...node, x: x + 2 }, y + 32, 28);
            sized(g, x + 52, y + 27, shorten(node.label, (w - 92) * .82), "label", 15.5);
            const room = (w - 64) * 1.1, parts = (node.detail ?? "").split(" · ");
            // Drop the smaller counts before cutting a word.
            while (parts.length > 1 && [kind, ...parts].join(" · ").length * 7.6 > room) parts.shift();
            text(g, x + 52, y + 46, shorten([kind, ...parts].filter(Boolean).join(" · "), room), "detail");
            if (node.target || node.root) icon(g, "next", x + w - 25, y + 14, 14).classList.add("chevron");
            if (node.rows?.length) rows(g, node);
            return;
        }
        const tall = h > 110, mid = y + h / 2, size = tall ? 54 : 42;
        nodeIcon(g, { ...node, x: x + 5 }, mid, size);
        const left = x + size + 34, room = x + w - left - 14;
        fitted(g, left, mid + (kind ? -3 : 9), node.label, "label", room, 34, 18);
        if (kind) fitted(g, left, mid + 27, kind, "detail stack", room, 22, 15);
    }

    function paint(entry) {
        const { g, node } = entry, inside = entry.body?.contains(document.activeElement);
        entry.body?.remove();
        entry.body = el("g", {}, g);
        (node.chip ? chip : card)(entry.body, node, level === 1);
        if (inside) g.focus({ preventScroll: true });
    }

    return {
        route,
        /** A container lights up with the component that it runs. */
        owner: id => members.get(id) ?? id,
        start(scene, viewport) {
            cards.clear();
            members.clear();
            level = undefined;
            peers = new Map();
            viewport.classList.toggle("stack", !!scene.stack);
            viewport.classList.remove("tracing", "stack-far");
            if (legend) {
                legend.hidden = !scene.stack?.kinds.length;
                for (const item of legend.children) item.hidden = !scene.stack?.kinds.includes(item.dataset.kind);
            }
            if (!scene.stack) return;
            const frames = new Map(scene.groups.filter(g => g.member).map(g => [g.id, g.member]));
            for (const node of scene.nodes) if (node.chip) members.set(node.id, frames.get(node.chip));
            for (const { from, to } of scene.edges) for (const [a, b] of [[from, to], [to, from]]) peers.set(a, (peers.get(a) ?? new Set([a])).add(b));
        },
        add(g, node) { cards.set(node.id, { g, node }); },
        band(parent, { x, y, w, h, label }) {
            const g = el("g", { class: "lane" }, parent);
            el("rect", { x, y, width: w, height: h, rx: 14 }, g);
            text(g, x + 16, y + 25, label.toUpperCase(), "band-label");
        },
        /** Keeps what a card is connected to and steps back the rest. */
        trace(id) {
            const viewport = document.getElementById("viewport"), lit = peers.get(members.get(id) ?? id);
            viewport.classList.toggle("tracing", !!lit);
            for (const [key, { g }] of cards) g.classList.toggle("traced", !!lit?.has(members.get(key) ?? key));
        },
        update({ k }) {
            const next = k >= near ? 1 : 0;
            if (next === level || !cards.size) return;
            level = next;
            document.getElementById("viewport").classList.toggle("stack-far", !level);
            for (const entry of cards.values()) paint(entry);
        }
    };
};
