// Route blocks share the regular map's camera, history and activity markers.
window.createApiMap = function ({ el, text, title, icon, shorten, send, scope, navigate, center, fit, visibleArea, elements, active, focus, decorate }) {
    const cards = new Map(), pending = new Set(), cache = new Map();
    const regions = [];
    const counts = document.getElementById("counts");
    const info = window.createApiInfo?.(send, scope, navigate);
    let transform, canvas, restore;
    function reset(card) {
        for (const row of card.rows ?? []) elements.delete(row.id);
        card.level = card.rows = undefined;
        card.g.replaceChildren();
    }
    function action(node, label, fn) {
        node.classList.add("clickable");
        node.setAttribute("role", "button");
        node.setAttribute("tabindex", "0");
        node.setAttribute("aria-label", label);
        node.addEventListener("click", fn);
        node.addEventListener("keydown", event => {
            if (event.key !== "Enter" && event.key !== " ") return;
            event.preventDefault();
            event.stopPropagation();
            fn(event);
        });
    }
    function method(parent, verb, x, y) {
        const g = el("g", { "data-method": verb }, parent);
        el("rect", { x, y, width: 66, height: 23, rx: 5, class: "api-pill" }, g);
        text(g, x + 33, y + 15.5, shorten(verb, 62), "api-method center");
    }
    function region(area, viewport) {
        const { x, y, w, h, total, label, service, source, hinted } = area;
        const group = el("g", { class: "api-region" }, viewport);
        const frame = el("g", { transform: "translate(" + x + " " + y + ")" }, group);
        el("rect", { width: w, height: h, rx: 22, class: "api-frame" }, frame);
        const summary = el("g", { class: "api-summary" }, frame);
        const count = total + (total === 1 ? " endpoint" : " endpoints");
        const origin = service + " · " + source + (hinted ? " · Setup hint" : "");
        const name = label + " · " + count + " · " + origin;
        const header = el("g", { class: "api-region-head" }, frame);
        const contents = el("g", { class: "api-contents" }, group);
        action(summary, "Explore " + name, event => {
            const bounds = visibleArea();
            const k = Math.max(.85, Math.min(1.25, (bounds.width - 30) / w, (bounds.height - 65) / h));
            center({ x, y, w: Math.min(w, bounds.width / k - 34), h: Math.min(h, bounds.height / k - 64) }, k, bounds);
            if (event.type === "keydown") header.focus({ preventScroll: true });
        });
        action(header, "Show all API areas", event => {
            fit();
            if (event.type === "keydown") summary.focus({ preventScroll: true });
        });
        title(header, name + " · Show all API areas");
        el("rect", { width: w, height: 60, rx: 22, class: "api-hit" }, header);
        icon(header, "back", 20, 20, 20);
        text(header, 51, 36, shorten(label, w / 2 - 60), "api-title");
        text(header, w - 24, 35, shorten(origin + " · " + count, w / 2 - 22), "api-tally end");
        title(summary, name + " · " + area.methods.map(([v, n]) => v + " " + n).join(" · "));
        el("rect", { width: w, height: h, rx: 22, class: "api-hit" }, summary);
        const body = el("g", {}, summary);
        return { area, group, contents, summary, header, body, count, origin };
    }
    function preview(r, k) {
        const { area: { w, h, hinted, label, examples, methods, total }, body, count, origin } = r;
        // Adapt the amount of information to the actual on-screen footprint.
        // Panning does not touch the DOM, and zoom only redraws at breakpoints.
        const level = Math.min(w * k / 210, h * k / 124);
        const mode = level < .55 ? 0 : level < 1 ? 1 : 2;
        if (r.mode === mode) return;
        r.mode = mode;
        body.replaceChildren();
        const scale = Math.min(w / [210, 324, 500][mode], h / [140, 180, 234][mode], 3.2);
        body.setAttribute("transform", "scale(" + scale + ")");
        const width = w / scale, height = h / scale;
        const inset = [16, 22, 30][mode];
        if (mode === 2) {
            icon(body, hinted ? "module" : "api", 30, 25, 30);
            text(body, 76, 49, shorten(origin, (width - 164) / 2), "api-origin");
            icon(body, "next", width - 58, 25, 30);
        }
        const mid = height / 2 - (mode === 2 ? 0 : 14);
        const size = [31, 35, 42][mode];
        const max = Math.max(6, Math.floor((width - 2 * inset) / (size * .62)));
        const name = shorten(label, max * 7.6 + .5);
        const t = text(body, 0, 0, name, "api-area-title");
        const factor = Math.min(size, (width - 2 * inset) / (.63 * Array.from(name).length)) / 42;
        t.setAttribute("transform", "translate(" + inset + " " + mid + ") scale(" + factor + ")");
        text(body, inset, mid + 37, count, "api-area-count");
        if (mode === 2 && examples.length && width > 575) {
            text(body, width - inset, mid + 37, shorten(examples.join(" · "), (width - 300) / 2), "api-examples end");
        }
        let left = inset;
        const available = width - 2 * inset;
        const chips = mode === 2 && methods.reduce((sum, [v, n]) => sum + (v + " " + n).length * 12 + 31, 0) <= available + 7;
        for (const [verb, n] of methods) {
            const item = el("g", { "data-method": verb }, body);
            const label = verb + " " + n;
            if (chips) {
                const length = label.length * 12 + 24;
                el("rect", { x: left, y: height - 58, width: length, height: 34, rx: 7, class: "api-pill" }, item);
                text(item, left + length / 2, height - 34, label, "api-method center");
                left += length + 7;
            } else {
                const length = n * available / total;
                el("rect", { x: left, y: height - 24, width: Math.max(1, length - 3), height: 8, rx: 3, class: "api-bar" }, item);
                left += length;
            }
        }
    }
    function compact(g, node, count) {
        const mid = node.h / 2;
        text(g, 23, mid - 12, shorten(node.label === "/" ? node.detail + " · /" : node.label, 150), "api-prefix");
        text(g, 24, mid + 24, shorten(count + (node.api.part ? "  ·  " + node.api.part : ""), 240), "api-count");
        let x = 24;
        for (const [verb, n] of node.api.methods) {
            const w = n * (node.w - 48) / node.api.total;
            el("rect", { x, y: mid + 39, width: Math.max(1, w - 3), height: 8, rx: 3, class: "api-bar", "data-method": verb }, g);
            x += w;
        }
    }
    function paint(card, level, rows) {
        const { g, node, context } = card;
        const { w, h, api } = node;
        if (card.level === level && card.rows === rows) return;
        const keepHeader = g.children[0] && document.activeElement === g.children[0];
        reset(card);
        card.level = level;
        card.rows = rows;
        const head = el("g", { class: "api-head" }, g);
        const zoom = event => {
            const bounds = visibleArea();
            center(node, Math.max(.85, Math.min(1.45, (bounds.width - 30) / w, (bounds.height - 65) / h)), bounds);
            if (event.type === "keydown") card.g.children[0]?.focus({ preventScroll: true });
        };
        const protocol = api.protocolLabel ? api.protocolLabel + " · " : "";
        const count = protocol + api.total + (api.total === 1 ? " endpoint" : " endpoints");
        action(head, "Zoom to " + node.label + ", " + node.file + ", " + count, zoom);
        if (keepHeader) head.focus({ preventScroll: true });
        el("rect", { width: w, height: level === 0 ? h : 72, rx: 12, class: "api-hit" }, head);
        title(head, protocol + node.file + " · " + node.role + " · Zoom to group");
        if (level === 0) return compact(head, node, count);
        icon(head, "api", 16, 13, 21);
        text(head, 46, 30, shorten(node.label, 226), "api-title");
        text(head, w - 18, 29, shorten(api.part ? protocol + api.part : count, 176), "api-tally end");
        text(head, 18, 55, shorten(node.detail, 268), "detail");
        text(head, w - 18, 55, shorten(node.role, 130), "api-source end");
        if (!rows) {
            text(g, 18, 101, "Loading routes…", "detail");
            return;
        }
        rows.forEach((row, i) => {
            const y = 73 + i * 44;
            const item = el("g", { class: "api-row status-" + row.status, "data-route": row.id,
                transform: "translate(0 " + y + ")" }, g);
            elements.set(row.id, item);
            item.addEventListener("focus", () => focus(row.id));
            item.addEventListener("blur", () => focus(undefined));
            decorate(row.id, item);
            const label = row.method + " " + row.path + " · " + row.handler + " · " + row.detail;
            action(item, label, event => navigate(row.target, undefined, context, { focusFirst: event.type === "keydown" }));
            title(item, label);
            el("rect", { x: 7, y: 1, width: w - 14, height: 42, rx: 5, class: "api-hit" }, item);
            el("line", { x1: 16, x2: w - 16, y1: 0, y2: 0, class: "divider" }, item);
            method(item, row.method, 17, 10.5);
            const relative = node.label !== "/" && row.path.startsWith(node.label + "/")
                ? row.path.slice(node.label.length + (row.path.startsWith("/") ? 0 : 1)) : row.path;
            text(item, 96, 18, shorten(relative, level > 1 ? 310 : 330), "api-path");
            text(item, 96, 34, shorten(row.handler || node.detail, 320), "detail");
            icon(item, "next", w - 31, 14);
            if (level > 1 && row.detail) {
                const right = w - 38;
                const available = right - 110 - Math.min(315, (row.handler || node.detail).length * 7);
                if (available > 55) text(item, right, 34, shorten(row.detail, available), "api-meta end");
            }
        });
    }
    function update(camera, box) {
        if (!cards.size) return;
        transform = camera;
        canvas = box;
        const k = camera.k;
        const level = k < .53 ? 0 : k < 1.05 ? 1 : 2;
        const overview = regions.length && k < .56;
        for (const r of regions) {
            if (overview) preview(r, k);
            if (r.overview === overview) continue;
            r.overview = overview;
            r.group.classList.toggle("overview", overview);
            if (overview && (r.contents.contains(document.activeElement) || document.activeElement === r.header)) {
                r.summary.focus({ preventScroll: true });
            } else if (!overview && document.activeElement === r.summary) r.header.focus({ preventScroll: true });
        }
        const ids = [];
        for (const [id, card] of cards) {
            const { node, g } = card;
            const x = camera.x + node.x * k, y = camera.y + node.y * k;
            const visible = x <= box.width + 90 && y <= box.height + 90 && x + node.w * k >= -90 && y + node.h * k >= -90;
            if (overview || (!visible && !g.contains(document.activeElement))) {
                if (card.level !== undefined) reset(card);
                continue;
            }
            const rows = level ? node.api.rows || cache.get(id) || card.rows : undefined;
            paint(card, level, rows);
            if (level && !rows && !pending.has(id) && ids.length < 40) {
                pending.add(id);
                ids.push(id);
            }
        }
        if (ids.length) send({ type: "apiRows", ...scope(), ids });
    }
    return {
        restore(id) { restore = { id, previous: document.activeElement }; },
        frame: id => regions[cards.get(id)?.node.api.area]?.group,
        start(scene, viewport) {
            restore = undefined;
            info?.(scene.api);
            pending.clear();
            cards.clear();
            regions.length = 0;
            cache.clear();
            if (!scene.api || !scene.nodes[0]?.api) return false;
            for (const area of scene.api.areas ?? []) regions.push(region(area, viewport));
            counts.textContent = scene.api.total + (scene.api.total === 1 ? " endpoint · " : " endpoints · ") +
                (regions.length ? regions.length + " areas · " : "") +
                scene.api.blocks + (scene.api.blocks === 1 ? " group" : " groups");
            for (const band of scene.bands) {
                const heading = el("g", {}, viewport);
                title(heading, band.label);
                text(heading, band.x, band.y, shorten(band.label, 320), "api-service");
            }
            const context = scope();
            for (const node of scene.nodes) {
                const g = el("g", { class: "node api-card status-" + node.status, "data-id": node.id,
                    transform: "translate(" + node.x + " " + node.y + ")" }, regions[node.api.area]?.contents ?? viewport);
                el("rect", { class: "shape", width: node.w, height: node.h, rx: 12 }, g);
                elements.set(node.id, g);
                cards.set(node.id, { g: el("g", {}, g), node, context });
            }
            return true;
        },
        update,
        receive(data) {
            if (data.revision !== scope().revision || !cards.size) return;
            for (const [id, rows] of data.cards) {
                if (!pending.delete(id)) continue;
                cache.set(id, rows);
            }
            while (cache.size > 128) cache.delete(cache.keys().next().value);
            update(transform, canvas);
            if (restore && restore.previous === document.activeElement && elements.has(restore.id)) {
                elements.get(restore.id).focus({ preventScroll: true });
                restore = undefined;
            }
        }
    };
};
