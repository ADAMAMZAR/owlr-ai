// Git and Live Impact paint what they found on the cards and step back the
// rest. Git colours say what happened to the files in a card. Live Impact
// colours say which agent was there. A card with several of them mixes them.
window.createMapMarks = function ({ svg, viewport, el, elements, frame, owner, groups }) {
    const written = { added: ["+", "var(--added)", "created"], edited: ["~", "var(--changed)", "modified"],
        removed: ["−", "var(--removed)", "deleted"], conflict: ["!", "var(--conflict)", "in conflict"] };
    const passive = { read: "read", intent: "in preparation", potential: "may depend" };
    const known = { "Claude Code": "claude", Codex: "codex", Gemini: "gemini", Antigravity: "antigravity" };
    const touched = new Set(), badges = [], mixes = new Map();
    let marks = new Map(), lens = "", defs;

    /** Every agent keeps its colour, also one that this version does not know. */
    function colour(agent) {
        if (Object.hasOwn(known, agent)) return "var(--agent-" + known[agent] + ")";
        let hash = 0;
        for (const c of agent) hash = (hash * 31 + c.charCodeAt(0)) % 997;
        return "var(--agent-" + (hash % 4 + 1) + ")";
    }

    /** Plateaus with short transitions. A small share stays large enough to see. */
    function mix(list, wash) {
        const total = list.reduce((n, [, count]) => n + count, 0);
        const shares = list.map(([, count]) => Math.max(.24, count / total));
        const sum = shares.reduce((a, b) => a + b, 0);
        const widths = shares.map(share => Math.round(share / sum * 20) * 5);
        const key = JSON.stringify([list.map(([c]) => c), widths, wash]);
        if (!mixes.has(key)) {
            const id = "mix-" + mixes.size;
            mixes.set(key, "url(#" + id + ")");
            defs ??= el("defs", {}, svg);
            const gradient = el("linearGradient", { id }, defs);
            let at = 0;
            list.forEach(([paint], i) => {
                const end = i === list.length - 1 ? 100 : at + widths[i];
                for (const offset of [i ? at + 5 : 0, i === list.length - 1 ? 100 : end - 5]) {
                    const stop = el("stop", { offset: offset + "%" }, gradient);
                    stop.style.stopColor = wash ? "color-mix(in srgb, " + paint + " " + wash + "%, var(--box))" : paint;
                }
                at = end;
            });
        }
        return mixes.get(key);
    }

    function paint(g, op, { parts = [[op, 1]], agents = [] } = {}) {
        touched.add(g);
        g.setAttribute("data-impact", op);
        if (lens === "cleanup") return;
        const writes = parts.filter(([kind]) => written[kind]);
        const list = lens === "impact" && agents.length ? agents.map(agent => [colour(agent), 1])
            : writes.map(([kind, count]) => [written[kind][1], count]);
        if (lens === "impact" && agents.length) g.style.setProperty("--impact", list[0][0]);
        if (list.length < 2) return;
        g.style.setProperty("--paint", mix(list));
        g.style.setProperty("--wash", mix(list, writes.length ? 15 : 6));
    }

    /** What happened inside, in words and as a small count on the border. A file
     * counts its lines. A card counts its files, also those that may depend on a change. */
    function describe(id, g, node, { parts = [], agents = [], lines } = {}) {
        if (!parts.length) return;
        const writes = parts.filter(([kind]) => written[kind]);
        const words = parts.map(([kind, count]) => count + " " + (written[kind]?.[2] ?? passive[kind] ?? kind));
        if (writes.length && lines) words.push(lines[0] + " lines added", lines[1] + " lines removed");
        g.setAttribute("aria-description", words.join(", ") + (agents.length ? " · " + agents.join(", ") : ""));
        const shape = [...g.children].find(child => child.classList.contains("shape"));
        if (!node || node.chip || node.data || node.api || !shape) return;
        const maybe = parts.find(([kind]) => kind === "potential");
        const labels = node.kind === "file"
            ? writes.length && lines ? [["+" + lines[0], "added"], ["−" + lines[1], "removed"]].filter(([label]) => label.slice(1) !== "0") : []
            : writes.length ? [...writes.map(([kind, count]) => [written[kind][0] + count, kind]), ...maybe ? [[maybe[1] + " " + passive.potential, "potential"]] : []]
                : [[parts[0][1] + " " + passive[parts[0][0]], parts[0][0]]];
        if (!labels.length) return;
        const width = labels.reduce((n, [label]) => n + label.length * 7 + 7, 9);
        const at = el("g", { class: "mark-badge", "aria-hidden": "true",
            transform: "translate(" + (node.x + node.w - 12) + " " + (node.y + node.h) + ")" }, g);
        const body = el("g", {}, at);
        el("rect", { x: -width, y: -9, width, height: 18, rx: 9 }, body);
        let x = 8 - width;
        for (const [label, kind] of labels) {
            const item = el("text", { x, y: 4, "data-impact": kind }, body);
            item.textContent = label;
            x += label.length * 7 + 7;
        }
        badges.push(at);
    }

    function clear() {
        for (const g of touched) {
            for (const name of ["data-impact", "data-lit", "aria-description"]) g.removeAttribute(name);
            for (const name of ["--impact", "--paint", "--wash"]) g.style.removeProperty(name);
        }
        for (const badge of badges) badge.remove();
        touched.clear();
        badges.length = 0;
        mixes.clear();
        defs?.replaceChildren();
        marks = new Map();
        viewport.classList.remove("lens");
    }

    /** Three levels: what was touched, what is connected to it and the rest. */
    function dim(scene) {
        const lit = new Map(), sources = new Set();
        const light = (id, level) => { if (level === "mark" || !lit.has(id)) lit.set(id, level); };
        const cards = scene.nodes.filter(n => marks.has(n.id));
        for (const { id } of cards) {
            light(id, "mark");
            if (!["potential", "read"].includes(marks.get(id).op)) sources.add(owner(id));
            light(owner(id), "near");
        }
        for (const { from, to } of scene.edges) {
            if (sources.has(from)) light(to, "near");
            if (sources.has(to)) light(from, "near");
        }
        for (const { id } of scene.nodes) if (owner(id) !== id && lit.has(owner(id))) light(id, lit.get(owner(id)));
        const set = (g, level) => {
            if (!g || !level || g.getAttribute("data-lit") === "mark") return;
            touched.add(g);
            g.setAttribute("data-lit", level);
        };
        for (const [id, level] of lit) { set(elements.get(id), level); set(frame(id), level); }
        for (const { box, g } of groups()) {
            for (const n of scene.nodes) {
                if (lit.has(n.id) && n.x >= box.x && n.y >= box.y && n.x + n.w <= box.x + box.w && n.y + n.h <= box.y + box.h) set(g, lit.get(n.id));
            }
        }
        for (const edge of viewport.querySelectorAll("[data-from]")) {
            const from = edge.getAttribute("data-from"), to = edge.getAttribute("data-to");
            const ends = [from, to].filter(id => sources.has(id) || marks.has(id)).length;
            set(edge, ends === 2 ? "mark" : sources.has(from) || sources.has(to) ? "near" : "");
        }
    }

    return {
        clear,
        colour,
        /** For a row that its board draws later, when the zoom asks for it. */
        apply(id, g) {
            const mark = marks.get(id);
            if (mark) paint(g, mark.op, mark.more);
        },
        /** Returns how many cards of this view are marked. */
        show(entries, scene, tool) {
            clear();
            lens = tool;
            marks = new Map(entries.map(([id, op, more]) => [id, { op, more }]));
            const nodes = new Map((scene?.nodes ?? []).map(n => [n.id, n])), areas = new Map();
            let count = 0;
            for (const [id, { op, more }] of marks) {
                const g = elements.get(id), area = frame(id);
                if (g) paint(g, op, more);
                if (nodes.has(id)) count++;
                if (g && lens !== "cleanup") describe(id, g, nodes.get(id), more);
                if (!area) continue;
                // The frame stands in for its cards while they are too small to see.
                const sum = areas.get(area) ?? { op, parts: new Map(), agents: new Set() };
                if (sum.op === "potential") sum.op = op;
                for (const [kind, n] of more?.parts ?? [[op, 1]]) sum.parts.set(kind, (sum.parts.get(kind) ?? 0) + n);
                for (const agent of more?.agents ?? []) sum.agents.add(agent);
                areas.set(area, sum);
            }
            const order = Object.keys(written);
            for (const [g, { op, parts, agents }] of areas) {
                paint(g, op, { parts: [...parts].sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0])), agents: [...agents].sort() });
            }
            if (count && lens !== "cleanup") {
                dim(scene);
                viewport.classList.add("lens");
            }
            return count;
        }
    };
};
