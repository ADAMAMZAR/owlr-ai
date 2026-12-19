// Databases to choose from, then the board of one: cards for tables, collections
// and keys, framed by area. How much a card shows depends on the zoom. The extension has already routed the arrows.
window.createDataMap = function ({ el, text, title, icon, nodeIcon, shorten, scope, navigate, center, fit, visibleArea, open, elements, focus, hover }) {
    const counts = document.getElementById("counts"), legend = document.getElementById("data-legend");
    const cards = new Map(), areas = [];
    let between, edges = [], byCard = new Map(), camera, board = true, traced;
    const header = 56, rowHeight = 24;

    function action(node, label, fn) {
        node.classList.add("clickable");
        node.setAttribute("role", "button");
        node.setAttribute("tabindex", "0");
        node.setAttribute("aria-label", label);
        node.addEventListener("click", event => { event.stopPropagation(); fn(event); });
        node.addEventListener("keydown", event => {
            if (event.repeat || (event.key !== "Enter" && event.key !== " ")) return;
            event.preventDefault();
            event.stopPropagation();
            fn(event);
        });
    }

    function sized(parent, x, y, value, cls, size) {
        text(parent, x, y, value, cls).style.fontSize = size + "px";
    }

    /** Right angles with soft corners. */
    function route(points) {
        let d = "M" + points[0];
        for (let i = 1; i < points.length - 1; i++) {
            const [[ax, ay], [x, y], [bx, by]] = points.slice(i - 1, i + 2);
            const r = Math.min(8, (Math.abs(ax - x) + Math.abs(ay - y)) / 2, (Math.abs(bx - x) + Math.abs(by - y)) / 2);
            const from = [x + Math.sign(ax - x) * r, y + Math.sign(ay - y) * r], to = [x + Math.sign(bx - x) * r, y + Math.sign(by - y) * r];
            d += " L" + from + " Q" + [x, y] + " " + to;
        }
        return d + " L" + points.at(-1);
    }

    function drawEdge(edge, layer, seen) {
        const { points, ends, evidence, embedded, label, cards: others } = edge.data;
        if (points.length < 2) return;
        const g = el("g", { class: "data-edge status-" + edge.status + (evidence === "name" ? " inferred" : "") + (embedded ? " embedded" : ""),
            "data-from": edge.from, "data-to": edge.to }, layer);
        title(g, label);
        const d = route(points);
        el("path", { d, class: "data-hit" }, g);
        const line = el("path", { d, class: "data-line", "marker-end": "url(#arrow-" + edge.status + ")" }, g);
        // Arrows that arrive together need their "1" once.
        const tip = (at, before, value, offset) => {
            const key = JSON.stringify([at, value]);
            if (seen.has(key)) return;
            seen.add(key);
            const right = before[0] > at[0];
            text(g, at[0] + (right ? offset : -offset), at[1] - 6, value, "data-end" + (right ? "" : " end"));
        };
        tip(points[0], points[1], ends[0], 6);
        tip(points.at(-1), points.at(-2), ends[1], 11);
        const entry = { g, line, edge, ids: new Set([edge.from, edge.to, ...others]) };
        g.addEventListener("pointerenter", () => show([entry]));
        g.addEventListener("pointerleave", () => trace(traced));
        edges.push(entry);
        for (const id of entry.ids) byCard.set(id, [...byCard.get(id) ?? [], entry]);
    }

    /** Light up some arrows with the cards at their ends and step back the rest. */
    function show(list, id) {
        const svg = document.getElementById("viewport");
        const on = list?.length ? new Set(list) : undefined;
        svg.classList.toggle("tracing", !!on);
        const lit = new Set(list?.flatMap(e => [...e.ids]) ?? []);
        if (id) lit.add(id);
        for (const entry of edges) {
            const marked = !!on?.has(entry);
            entry.g.classList.toggle("traced", marked);
            entry.line.setAttribute("marker-end",
                "url(#arrow-" + (marked && entry.edge.status === "same" ? "highlight" : entry.edge.status) + ")");
        }
        for (const [key, card] of cards) card.root.classList.toggle("traced", !!on && lit.has(key));
    }
    function trace(id) {
        traced = id;
        show(id === undefined ? undefined : byCard.get(id), id);
    }

    function reveal(id, event) {
        const card = cards.get(id);
        if (!card) return false;
        const { node } = card, k = Math.max(.85, Math.min(1.2, camera.k));
        const bounds = visibleArea();
        const tall = node.h * k > bounds.height - 60;
        center(tall ? { ...node, h: Math.min(node.h, bounds.height / k - 60) } : node, k, bounds);
        if (event?.type === "keydown") card.head?.focus({ preventScroll: true });
        trace(id);
        return true;
    }
    function details(node, event, context) {
        if (node.target) navigate(node.target, undefined, context, { focusFirst: event.type === "keydown" });
        else if (node.file) open(node.file, node.line, context);
    }

    /** Breaks a stored name at its own separators, so that it can be larger. */
    function lines(name, limit) {
        const words = name.match(/[A-Z]+(?![a-z])|[A-Z]?[a-z0-9]+[_.\-]*|[^A-Za-z0-9]+|[A-Z]/g) ?? [name];
        const found = [""];
        for (const word of words) {
            if (found.at(-1) && found.at(-1).length + word.length > limit) found.push("");
            found[found.length - 1] += word;
        }
        return found;
    }
    function compact(g, node) {
        const { w, h, data } = node, available = w - 44, room = h - 44;
        let best = { size: 0 };
        for (const limit of [8, 11, 14, 18, 24, 34]) {
            const parts = lines(node.label, limit).slice(0, 4), longest = Math.max(...parts.map(p => p.length));
            const size = Math.min(44, available / (longest * .61), room / (parts.length * 1.15));
            if (size > best.size + .5) best = { size, parts };
        }
        const { size, parts } = best, total = parts.length * size * 1.15, note = data.join ? "Join table" : data.summary;
        const top = Math.max(0, (h - total - (note ? 30 : 0)) / 2);
        parts.forEach((part, i) => sized(g, 22, top + size * (.9 + i * 1.15), part, "data-name", size));
        if (note && h > 80) text(g, 23, top + total + 22, shorten(note, (w - 40) * .56), "data-count");
    }

    function drawRow(g, node, row, i, context) {
        const { w } = node, data = row.data ?? {}, y = header + i * rowHeight;
        const item = el("g", { class: "data-row status-" + row.status + (data.kind ? " row-" + data.kind : ""), transform: "translate(0 " + y + ")" }, g);
        if (data.kind === "section") {
            text(item, 16, 16, row.text, "data-section");
            return;
        }
        el("rect", { x: 5, y: 0, width: w - 10, height: rowHeight, rx: 4, class: "data-row-bg" }, item);
        const wide = w > 500, link = data.link, indent = (data.depth ?? 0) * 15;
        const left = (board || wide ? 38 : 34) + indent;
        if (data.key) text(item, 15, 16, { primary: "PK", unique: "UQ", clustering: "CK" }[data.key], "data-key");
        if (data.depth) el("path", { d: "M" + (left - 11) + " 4 V12 H" + (left - 4), class: "data-branch" }, item);
        const renamed = row.status !== "same" && row.note && !wide;
        const shown = link ? (link.embedded ? "{ } " : "→ ") + link.label : renamed ? row.note : row.value ?? "";
        const note = wide ? row.note : undefined;
        const full = [row.text + (row.value ? ": " + row.value : ""), row.note,
            link && (link.embedded ? "Stored inside as " : "References ") + link.label + " · " + link.cardinality +
                (link.evidence === "name" ? " · inferred from the field name" : link.evidence === "validator" ? " · checked by a validator" : ""),
            data.hint].filter(Boolean);
        title(item, full.join("\n"));
        const column = wide ? 205 : undefined;
        const space = w - left - 16;
        const nameSpace = wide ? column - left - 10 : Math.max(space * .4, Math.min(space, space - shown.length * 7.3 - 10));
        text(item, left, 16, shorten(row.text, nameSpace), "data-field");
        if (shown) {
            const cls = link ? "data-link" : "data-type", used = Math.min(nameSpace, row.text.length * 7.3);
            if (wide) text(item, column, 16, shorten(shown, w - column - 16 - Math.min(note?.length ?? 0, 22) * 7.4), cls);
            else text(item, w - 14, 16, shorten(shown, Math.max(50, space - used - 10)), cls + " end");
        }
        if (note) text(item, w - 14, 16, shorten(note, 165), "data-note end");
        const go = link && board && !link.embedded && cards.has(link.card) ? event => reveal(link.card, event)
            : row.target ? event => navigate(row.target, undefined, context, { focusFirst: event.type === "keydown" })
            : row.file ? () => open(row.file, row.line, context) : undefined;
        if (go) action(item, (row.target || link ? "Explore " : "Open ") + full.slice(0, 3).join(", "), go);
        if (link && !link.embedded) {
            const own = () => edges.filter(e => e.edge.from === node.id && e.edge.fromRow === i);
            item.addEventListener("pointerenter", () => show(own(), node.id));
            item.addEventListener("pointerleave", () => trace(traced));
        }
    }

    /** Wraps a list of names. The last line says when there are more. */
    function list(parent, x, y, names, width, rows, cls) {
        const limit = Math.floor(width / 7.3), lines = [""];
        let used = 0;
        for (const name of names) {
            const next = (lines.at(-1) ? lines.at(-1) + ", " : "") + shorten(name, width * .9);
            if (next.length <= limit - 3) lines[lines.length - 1] = next;
            else if (lines.length < rows) lines.push(shorten(name, width * .9));
            else break;
            used++;
        }
        lines.forEach((line, i) => text(parent, x, y + i * 18, line + (i < lines.length - 1 ? "," : used < names.length ? " …" : ""), cls));
    }
    /** A database of the first screen. */
    function choice(card) {
        const { g, node, context } = card, { w, h, data } = node;
        card.level = 1;
        const head = card.head = el("g", { class: "data-head" }, g);
        const name = [node.label, data.subtitle, data.summary, node.status !== "same" && node.status].filter(Boolean).join(" · ");
        el("rect", { width: w, height: h, rx: 12, class: "data-head-bg" }, head);
        title(head, [name, data.names?.join(", "), data.used && "Used in " + data.used, data.about].filter(Boolean).join("\n"));
        if (node.target || node.file) action(head, (node.target ? "Explore " : "Open ") + name, event => details(node, event, context));
        head.addEventListener("focus", () => focus(node.id));
        head.addEventListener("blur", () => focus(undefined));
        el("rect", { x: 18, y: 18, width: 52, height: 52, rx: 12, class: "data-logo" }, head);
        nodeIcon(head, { ...node, x: 18 - 11 + 10, y: 18 }, 44, 32);
        sized(head, 84, 42, shorten(node.label, (w - 130) * .72), "data-title", 20);
        text(head, 84, 63, shorten(data.subtitle, w - 130), "data-kind");
        if (node.target) icon(head, "next", w - 34, 36, 16).classList.add("chevron");
        el("line", { x1: 18, x2: w - 18, y1: 86, y2: 86, class: "divider" }, head);
        text(head, 20, 110, shorten(data.summary, w - 40), data.names?.length ? "data-total" : "data-kind");
        if (data.used) text(head, w - 20, 110, data.used, "data-note end");
        if (data.names?.length) list(head, 20, 131, data.names, w - 40, 2, "data-type");
        text(head, 20, h - 14, shorten(data.about ?? "", (w - 40) * 1.14), "data-note");
    }

    function paint(card, level) {
        const { g, node, context } = card, { w, h, data } = node;
        if (card.level === level) return;
        const keep = g.contains(document.activeElement);
        g.replaceChildren();
        if (data.kind === "Database") {
            choice(card);
            if (keep) card.head.focus({ preventScroll: true });
            return;
        }
        card.level = level;
        const head = card.head = el("g", { class: "data-head" }, g);
        const name = [node.label, data.subtitle, data.join, data.summary].filter(Boolean).join(" · ");
        const small = data.refers !== undefined;
        el("rect", { width: w, height: level && !small ? header : h, rx: 10, class: "data-head-bg" }, head);
        title(head, name + (small ? "\nIn another area. Click to go there" : "") + (node.file ? "\n" + node.file : ""));
        if (small) action(head, "Go to " + node.label + " in another area", event => reveal(data.refers, event));
        else if (!level) action(head, "Zoom to " + name, event => reveal(node.id, event));
        else if (!data.open && (node.target || node.file)) action(head, "Explore " + name, event => details(node, event, context));
        else if (node.file) action(head, "Open " + name, () => open(node.file, node.line, context));
        head.addEventListener("focus", () => focus(node.id));
        head.addEventListener("blur", () => focus(undefined));
        if (keep) head.focus({ preventScroll: true });
        if (small) {
            sized(head, 14, level ? 30 : 32, shorten(node.label, level ? w - 40 : (w - 40) * .62), "data-title", level ? 15 : 23);
            text(head, w - 12, 30, "↗", "data-link end");
            return;
        }
        if (!level) return compact(head, node);
        icon(head, node.kind === "enum" ? "enum" : data.join ? "architecture" : data.kind === "Table" || !data.kind ? "table"
            : data.kind === "Key" ? "key" : "document", 14, 18, 20);
        const px = data.kind === "Key" ? 13 : 15;
        sized(head, 45, 24, shorten(node.label, (w - 84) * 12.6 / px), "data-title", px);
        const summary = data.summary;
        text(head, 45, 43, shorten((data.join && "Join table") || data.subtitle || data.summary, w - 66 - (data.subtitle ? summary.length * 7 : 0)), "detail");
        if (data.subtitle) text(head, w - 14, 43, summary, "detail end");
        if (!data.open && node.target) icon(head, "next", w - 27, 13, 13).classList.add("chevron");
        if (node.rows?.length) el("line", { x1: 0, x2: w, y1: header - 1, y2: header - 1, class: "divider" }, g);
        node.rows?.forEach((row, i) => drawRow(g, node, row, i, context));
    }

    const describe = area => [area.detail, area.changes && area.changes + " changed"].filter(Boolean).join(" · ");
    function frame(area, layer) {
        const { x, y, w, h, label, store } = area, detail = describe(area);
        const g = el("g", { class: "data-area" + (area.changes ? " changed" : ""), "data-store": store, transform: "translate(" + x + " " + y + ")" }, layer);
        el("rect", { width: w, height: h, rx: 18, class: "data-frame" }, g);
        const top = el("g", { class: "data-area-head" }, g);
        if (store) nodeIcon(top, { technology: store, kind: "database", x: 14, y: 0 }, 32);
        text(top, store ? 46 : 24, 38, shorten(label, w * .42), "data-area-title");
        text(top, w - 24, 37, shorten(detail, w * .3), "data-area-detail end");
        const summary = el("g", { class: "data-summary" }, g);
        el("rect", { width: w, height: h, rx: 18, class: "data-head-bg" }, summary);
        title(summary, label + " · " + detail + "\n" + area.names.join(", "));
        action(summary, "Zoom to " + label + ", " + detail, event => {
            const bounds = visibleArea();
            center({ x, y, w, h }, Math.min(1, Math.max(.34, Math.min((bounds.width - 30) / w, (bounds.height - 70) / h))), bounds);
            if (event.type === "keydown") [...cards.values()].find(c => c.node.data.area === areas.indexOf(entry) && c.head)
                ?.head.focus({ preventScroll: true });
        });
        const entry = { area, g, summary, body: el("g", {}, summary) };
        for (const [on, off] of [["pointerenter", "pointerleave"], ["focus", "blur"]]) {
            summary.addEventListener(on, () => connect(entry));
            summary.addEventListener(off, () => connect());
        }
        return entry;
    }
    /** Which areas an area references, and which ones reference it. Shown on demand: all at once would be noise. */
    function connect(entry) {
        between.replaceChildren();
        for (const a of areas) a.g.classList.remove("linked");
        between.parentNode?.classList.toggle("connecting", !!entry);
        if (!entry) return;
        const index = areas.indexOf(entry), found = new Map();
        for (const { edge } of edges) {
            const [shortcut] = edge.data.cards;
            if (!shortcut) continue;
            const from = cards.get(edge.from).node.data.area, to = cards.get(shortcut).node.data.area;
            if (from !== index && to !== index) continue;
            const key = from + ":" + to;
            found.set(key, { from, to, count: (found.get(key)?.count ?? 0) + 1 });
        }
        entry.g.classList.add("linked");
        const centre = ({ x, y, w, h }) => [x + w / 2, y + h / 2];
        const border = ({ x, y, w, h }, [tx, ty]) => {
            const cx = x + w / 2, cy = y + h / 2, dx = tx - cx, dy = ty - cy;
            const t = Math.min(w / 2 / Math.max(1e-6, Math.abs(dx)), h / 2 / Math.max(1e-6, Math.abs(dy)));
            return [cx + dx * t, cy + dy * t];
        };
        const unit = 1 / camera.k;
        for (const { from, to, count } of found.values()) {
            const a = areas[from], b = areas[to];
            a.g.classList.add("linked");
            b.g.classList.add("linked");
            // Opposite directions between the same two areas stay apart.
            const shift = found.has(to + ":" + from) ? 9 * unit : 0;
            let p = border(a.area, centre(b.area)), q = border(b.area, centre(a.area));
            const length = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1, nx = -(q[1] - p[1]) / length, ny = (q[0] - p[0]) / length;
            // Neighbours almost touch. Start inside, so that the arrow is visible.
            const extra = Math.max(0, 44 * unit - length) / 2;
            p = [p[0] + nx * shift - ny * extra, p[1] + ny * shift + nx * extra];
            q = [q[0] + nx * shift + ny * extra, q[1] + ny * shift - nx * extra];
            const tip = (side, back) => [q[0] - ny * back + nx * side, q[1] + nx * back + ny * side];
            el("path", { d: "M" + p + " L" + tip(0, 8 * unit), class: "data-between" }, between);
            el("path", { d: "M" + q + " L" + tip(5 * unit, 10 * unit) + " L" + tip(-5 * unit, 10 * unit) + " Z", class: "data-tip" }, between);
            sized(between, (p[0] + q[0]) / 2 + nx * 12 * unit, (p[1] + q[1]) / 2 + ny * 12 * unit + 4 * unit, String(count), "data-between-count center", 12 * unit);
        }
    }
    /** Far away only the areas and the names in them stay readable. */
    function outline(entry, k) {
        const { w, h, label, names } = entry.area, detail = describe(entry.area);
        const step = Math.round(Math.log2(k) * 4);
        if (entry.step === step) return;
        entry.step = step;
        entry.body.replaceChildren();
        const unit = 1 / 2 ** (step / 4), inset = Math.min(18 * unit, w * .07);
        const size = Math.min(19 * unit, (w - 2 * inset) / (label.length * .62), h * .3);
        const add = (y, value, cls, px) => sized(entry.body, inset, y, value, cls, px);
        let y = inset * .6 + size;
        add(y, label, "data-name", size);
        const small = Math.min(11.5 * unit, (w - 2 * inset) / (detail.length * .62), size);
        if (y + small * 1.6 > h - inset * .4) return;
        add(y += small * 1.6, detail, "data-count", small);
        y += small * .7;
        const line = small * 1.45, wide = Math.max(1, Math.floor((w - 2 * inset) / (small * .62)));
        const rest = [...names];
        while (rest.length && y + line < h - inset * .5) {
            let part = "";
            while (rest.length && (part + rest[0]).length <= wide) part += rest.shift() + (rest.length ? ", " : "");
            if (!part) part = rest.shift().slice(0, wide - 1) + "…";
            if (rest.length && y + 2 * line >= h - inset * .5) part = part.slice(0, wide - 2).replace(/,\s*$/, "") + " …";
            add(y += line, part, "data-names", small);
        }
    }

    return {
        trace,
        frame: id => areas[cards.get(id)?.node.data.area]?.g,
        activity() {
            const busy = new Set([...cards.values()].filter(c => c.root.classList.contains("active")).map(c => c.node.data.area));
            areas.forEach(({ g }, i) => g.classList.toggle("active", busy.has(i)));
        },
        start(scene, viewport) {
            cards.clear();
            areas.length = 0;
            edges = [];
            byCard = new Map();
            traced = undefined;
            viewport.classList.remove("tracing");
            if (legend) legend.hidden = true;
            if (!scene.data || !scene.nodes.length) return false;
            board = scene.data.areas.length > 0;
            counts.textContent = scene.data.counts;
            const back = el("g", {}, viewport), lines = el("g", { class: "data-edges" }, viewport), front = el("g", { class: "data-cards" }, viewport);
            between = el("g", { class: "data-overlay", "aria-hidden": "true" }, viewport);
            for (const area of scene.data.areas) areas.push(frame(area, back));
            const context = scope(), seen = new Set();
            // Uncertain references go below the declared ones they may share a lane with.
            for (const edge of [...scene.edges].sort((a, b) => (b.data.evidence === "name") - (a.data.evidence === "name"))) drawEdge(edge, lines, seen);
            for (const node of scene.nodes) {
                const root = el("g", { class: "node data-card node-" + node.kind + " status-" + node.status + (node.data.refers ? " shortcut" : "") +
                    (node.data.join ? " join" : "") + (node.data.kind === "Database" ? " choice" : ""), "data-id": node.id, "data-store": node.data.store, transform: "translate(" + node.x + " " + node.y + ")" }, front);
                el("rect", { class: "shape", width: node.w, height: node.h, rx: 10 }, root);
                root.addEventListener("pointerenter", () => hover(node.id));
                root.addEventListener("pointerleave", () => hover(undefined));
                elements.set(node.id, root);
                cards.set(node.id, { root, g: el("g", {}, root), node, context });
            }
            if (legend) {
                const has = kind => scene.edges.some(e => kind === "name" ? e.data.evidence === "name" : kind === "inside" ? e.data.embedded :
                    e.data.evidence !== "name" && !e.data.embedded);
                for (const item of legend.children) {
                    item.hidden = item.dataset.kind === "ends" ? !scene.edges.length : !has(item.dataset.kind);
                }
                legend.hidden = !scene.edges.length;
            }
            return true;
        },
        update(next, box) {
            if (!cards.size) return;
            camera = next;
            const k = next.k, overview = areas.length > 1 && k < .3;
            const viewport = document.getElementById("viewport");
            if (viewport.classList.contains("data-overview") !== overview) {
                const inside = overview && [...cards.values()].find(c => c.g.contains(document.activeElement));
                viewport.classList.toggle("data-overview", overview);
                connect();
                if (inside) areas[inside.node.data.area]?.summary.focus({ preventScroll: true });
            }
            if (overview) for (const area of areas) outline(area, k);
            const level = !board || k >= .56 ? 1 : 0;
            viewport.classList.toggle("data-compact", !level);
            for (const card of cards.values()) {
                const { node, g } = card, x = next.x + node.x * k, y = next.y + node.y * k;
                const visible = x <= box.width + 120 && y <= box.height + 120 && x + node.w * k >= -120 && y + node.h * k >= -120;
                if (!overview && (visible || g.contains(document.activeElement))) paint(card, level);
                else if (card.level !== undefined) { card.level = card.head = undefined; g.replaceChildren(); }
            }
        }
    };
};
