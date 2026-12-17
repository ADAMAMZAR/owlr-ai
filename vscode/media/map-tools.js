// Local, on-demand overlays. The snapshot stays in the extension host.
window.createMapTools = function (send, scope, elements, reveal, compare, marks, { icon, fileIcon } = {}) {
    const toolbar = document.getElementById("map-actions");
    const panel = document.getElementById("map-tools");
    const titles = { impact: "Live Impact", git: "Git", cleanup: "Cleanup" };
    // The word for a screen reader, the letter that VS Code uses for Git and the section.
    const kinds = {
        edited: ["Modified", "M", "Changed"], added: ["Created", "A", "Changed"], removed: ["Deleted", "D", "Changed"],
        renamed: ["Renamed", "R", "Changed"], conflict: ["Conflict", "!", "Conflicts"], untracked: ["Untracked", "U", "Untracked"],
        intent: ["Preparing", "", "Preparing"], read: ["Read", "", "Read"], potential: ["Related", "R", "May be affected"],
        unreferenced: ["No references", "", "No references"], unreachable: ["Not reachable", "", "Not reachable"]
    };
    const hints = { Untracked: "New files are not counted in the line totals." };
    const clean = { local: ["No local changes", "The working tree matches the last commit."],
        staged: ["Nothing staged", "Stage a file to compare it with the last commit."], commit: ["No files changed", "The last commit has no changes in this folder."] };
    const buttons = new Map();
    const counts = document.getElementById("counts");
    let originalCounts, shown;
    let state, lens = "", selected = "", offset = 0, request = 0, follow = false, last, pending, timer;
    let folded = new Set(["components"]);
    // A tool keeps working while its list is hidden. A hidden list stays hidden next time.
    const memory = "owlr.map.hiddenLists";
    const hiddenLists = new Set((() => { try { return JSON.parse(localStorage.getItem(memory) || "[]"); } catch { return []; } })());
    let open = false;
    function add(parent, tag, text, cls = "") {
        const item = document.createElement(tag);
        item.className = cls;
        item.textContent = text;
        parent.appendChild(item);
        return item;
    }
    function button(parent, label, action, cls) {
        const item = add(parent, "button", label, cls);
        item.addEventListener("click", action);
        return item;
    }
    function iconButton(parent, name, label, action, control, cls = "") {
        const item = button(parent, "", action, "action " + cls);
        item.title = label;
        item.setAttribute("aria-label", label);
        item.dataset.control = control;
        icon?.(item, name);
        return item;
    }
    function clear() {
        marks?.clear();
        shown = undefined;
        for (const element of document.querySelectorAll("[data-masked]")) element.removeAttribute("data-masked");
        if (originalCounts !== undefined) counts.textContent = originalCounts;
        originalCounts = undefined;
    }
    function dot(parent, agent) {
        const item = add(parent, "span", "", "agent-dot");
        item.title = agent;
        item.style.setProperty("--agent", marks?.colour(agent) ?? "currentColor");
        return item;
    }
    function choose(id) {
        selected = id;
        offset = 0;
        pending = false;
        load();
    }
    /** One choice out of a few, all in sight. */
    function segments(parent, label, items, current) {
        const list = add(parent, "div", "", "tool-choices");
        list.setAttribute("role", "group");
        list.setAttribute("aria-label", label);
        for (const { id, text, title, agent, control } of items) {
            const item = button(list, "", () => choose(id));
            if (agent) {
                item.style.setProperty("--agent", marks?.colour(agent) ?? "currentColor");
                dot(item, agent);
            }
            add(item, "span", text);
            if (title) item.title = title;
            item.setAttribute("aria-pressed", String(id === current));
            item.dataset.control = control;
        }
    }
    /** The agents double as the legend of their colours. Returns the chosen one. */
    function picks(parent, report) {
        const { agents } = report;
        if (!agents?.length) return "";
        const named = selected.startsWith("agent:") ? selected.slice(6) : report.options.find(o => o.id === selected)?.agent;
        const current = agents.includes(named) ? named : "";
        if (agents.length > 1) segments(parent, "Agents", ["", ...agents].map(agent =>
            ({ id: agent && "agent:" + agent, text: agent || "All", title: agent ? "" : "All agents", agent, control: "agent-" + agent })), current && "agent:" + current);
        return current;
    }
    function load(refresh = false) {
        if (!lens || toolbar.hidden) return;
        panel.setAttribute("aria-busy", "true");
        send({ type: "lens", lens, ...scope(), request: ++request, selected, offset, refresh });
    }
    function paint() {
        panel.hidden = !lens || !open;
        for (const [id, b] of buttons) {
            b.setAttribute("aria-pressed", String(lens === id));
            b.title = lens !== id ? "Turn on " + titles[id] : open ? "Turn off " + titles[id] : titles[id] + " is on. Show its list";
        }
    }
    /** Shows or hides the list of the tool that is on. */
    function list(visible) {
        open = visible;
        if (visible) hiddenLists.delete(lens); else hiddenLists.add(lens);
        try { localStorage.setItem(memory, JSON.stringify([...hiddenLists])); } catch { /* not kept */ }
        paint();
        if (!visible) buttons.get(lens)?.focus();
    }
    /** A footer button turns its tool on, shows its hidden list or turns it off. */
    function press(id) {
        if (lens === id && !open) list(true);
        else toggle(id);
    }
    function toggle(next) {
        const wasImpact = lens === "impact";
        lens = lens === next ? "" : next;
        if (wasImpact !== (lens === "impact")) send({ type: "impactMode", enabled: lens === "impact" });
        selected = "";
        offset = 0;
        pending = follow = false;
        last = undefined;
        folded = new Set(["components"]);
        clear();
        open = !!lens && !hiddenLists.has(lens);
        paint();
        panel.replaceChildren();
        if (lens) {
            heading();
            add(panel, "div", "Loading…", "tool-empty");
            load(true);
        }
    }
    for (const [id, label] of Object.entries(titles)) buttons.set(id, button(toolbar, label, () => press(id)));

    function heading() {
        const head = add(panel, "div", "", "tool-head");
        add(head, "h2", titles[lens]);
        if (lens === "impact") {
            const track = button(head, "Follow", () => {
                follow = !follow;
                track.setAttribute("aria-pressed", String(follow));
            }, "tool-follow");
            icon?.(track, "follow");
            track.title = "Move the map to each new change";
            track.dataset.control = "follow";
            track.setAttribute("aria-pressed", String(follow));
            track.disabled = !!state.group;
        }
        if (lens === "git") iconButton(head, "refresh", "Refresh Git", () => { offset = 0; load(true); }, "refresh", "tool-refresh");
        iconButton(head, "panel", "Hide the list. " + titles[lens] + " stays on", () => list(false), "hide");
        iconButton(head, "close", "Turn off " + titles[lens], () => { const b = buttons.get(lens); toggle(""); b?.focus(); }, "close");
    }
    /** A heading that folds what is under it. */
    function section(parent, key, label, count) {
        const part = add(parent, "section", "", "tool-section");
        const head = button(part, "", () => {
            if (!folded.delete(key)) folded.add(key);
            content.hidden = folded.has(key);
            head.setAttribute("aria-expanded", String(!content.hidden));
        }, "tool-fold");
        icon?.(head, "next");
        add(head, "span", label);
        if (count !== undefined) add(head, "span", count.toLocaleString(), "tool-count");
        head.dataset.control = "fold-" + key;
        head.setAttribute("aria-expanded", String(!folded.has(key)));
        const content = add(part, "div", "");
        content.hidden = folded.has(key);
        return content;
    }
    function delta(parent, plus, minus) {
        const item = add(parent, "span", "", "tool-delta");
        if (plus) add(item, "span", "+" + plus.toLocaleString("en-US")).dataset.impact = "added";
        if (minus) add(item, "span", "−" + minus.toLocaleString("en-US")).dataset.impact = "removed";
    }
    function clock(time) {
        const at = new Date(time), today = at.toDateString() === new Date().toDateString();
        return today ? at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : at.toLocaleDateString([], { month: "short", day: "numeric" });
    }
    function line(parent, row, note, agents) {
        const [word, letter] = kinds[row.kind] ?? [row.kind, ""];
        const gone = row.kind === "removed";
        const item = add(parent, "div", "", "tool-row");
        item.dataset.impact = row.kind;
        // A deleted file opens at the base of a Git comparison. A new one may not be on the map yet.
        const disabled = row.unavailable || (lens === "impact" && gone && !state.group);
        const openFile = () => send({ type: "open", ...scope(), file: row.file, fileRoot: row.root });
        const id = (row.root ? row.root + ":" : "") + row.file;
        const main = button(item, "", () => {
            if (row.base) return send({ type: "gitBase", ...scope(), mode: selected || "local", file: row.file });
            if (row.offMap) return openFile();
            // In another folder of the workspace: show it on that folder's map.
            if (row.root) return send({ type: "root", root: row.root, file: row.file, revision: scope().revision });
            if (lens === "cleanup" && selected === "hide") selected = "highlight";
            reveal(row.file, row.tree, row.target);
        }, "tool-file");
        main.disabled = disabled;
        main.dataset.control = "file-" + id;
        const action = disabled ? "" : row.base ? "Open the version before the deletion" : row.offMap ? "Open file"
            : row.root ? "Show on the map of " + row.rootName : "Show on the map";
        main.title = [row.rootName ? row.rootName + " · " + row.file : row.file, word + (row.time ? " · " + new Date(row.time).toLocaleString() : ""), note, action].filter(Boolean).join("\n");
        main.setAttribute("aria-label", [row.rootName, row.file, word, row.time && clock(row.time), note,
            row.plus !== undefined && row.plus + " lines added, " + row.minus + " removed", ...agents, action].filter(Boolean).join(", "));
        fileIcon?.(main, row.file);
        const at = row.file.lastIndexOf("/");
        const text = add(main, "span", "", "tool-text"), name = add(text, "span", "", "tool-name");
        add(name, "span", row.file.slice(at + 1));
        const where = [row.rootName, at > 0 && row.file.slice(0, at)].filter(Boolean).join(" · ");
        if (where) add(name, "span", where, "tool-dir");
        if (note) add(text, "span", note, "tool-note");
        const meta = add(main, "span", "", "tool-meta");
        for (const agent of agents) dot(meta, agent);
        if (row.plus !== undefined) delta(meta, row.plus, row.minus);
        else if (row.time) add(meta, "span", clock(row.time));
        if (letter) add(main, "span", letter, "tool-letter");
        if (!gone && !row.offMap) iconButton(item, "open", "Open " + row.file, openFile, "open-" + id, "tool-open");
    }
    function files(parent, report) {
        const groups = new Map(), totals = new Map();
        const of = kind => kinds[kind]?.[2] ?? kind;
        for (const row of report.rows ?? []) {
            if (!groups.has(of(row.kind))) groups.set(of(row.kind), []);
            groups.get(of(row.kind)).push(row);
        }
        for (const [kind, n] of report.counts ?? []) totals.set(of(kind), (totals.get(of(kind)) ?? 0) + n);
        for (const [label, rows] of groups) {
            const content = section(parent, label, label, totals.get(label) ?? (report.total > rows.length ? undefined : rows.length));
            // A reason that holds for all of them is said once.
            const common = rows.length > 1 && rows[0].note && rows.every(r => r.note === rows[0].note) ? rows[0].note : undefined;
            if (common ?? hints[label]) add(content, "p", common ?? hints[label], "tool-hint");
            for (const row of rows) line(content, row, common ? undefined : row.note, report.agents?.length > 1 ? row.agents ?? [] : []);
        }
        if (report.total > 40 || offset) {
            const pager = add(parent, "div", "", "tool-pager");
            const go = step => () => { offset = Math.max(0, offset + step); parent.scrollTop = 0; load(); };
            iconButton(pager, "previous", "Previous files", go(-40), "previous").disabled = !offset;
            add(pager, "span", (offset + 1) + "–" + Math.min(offset + 40, report.total) + " of " + report.total.toLocaleString());
            iconButton(pager, "next", "Next files", go(40), "next").disabled = offset + 40 >= report.total;
        }
    }
    function gitHead(top, report) {
        segments(top, "Comparison", (report.options ?? []).map(({ id, label }) => {
            const [text, title] = label.split(" · ");
            return { id, text, title, control: "mode-" + id };
        }), report.selected);
        const { git } = report;
        if (!git) return;
        const branch = add(top, "div", "", "tool-branch");
        icon?.(branch, "branch");
        add(branch, "span", git.branch).title = git.branch;
        add(branch, "code", git.commit);
        if (!report.total) return;
        const stat = add(top, "div", "", "tool-stat");
        add(stat, "span", report.total.toLocaleString() + (report.total === 1 ? " file" : " files") + (git.binaries ? " · " + git.binaries + " binary" : ""));
        delta(stat, git.plus, git.minus);
    }
    function impactHead(top, report) {
        const agent = picks(top, report);
        if (report.options?.length) {
            const task = add(top, "div", "", "tool-task");
            if (report.agents?.length === 1) dot(task, report.agents[0]);
            pick(task, "Task", [{ id: agent && "agent:" + agent,
                label: (report.agents?.length === 1 ? report.agents[0] + " · " : "") + (!agent && report.agents?.length > 1 ? "Latest task of each agent" : "Latest task") },
            ...report.options.filter(o => !agent || o.agent === agent).map(o => {
                const title = state.groups.find(g => g.id === o.id)?.title;
                return title ? { ...o, label: title + " · " + o.label } : o;
            })]);
        }
        const comparable = state.group !== report.selected && state.groups.some(g => g.id === report.selected);
        if (state.group || comparable) {
            const controls = add(top, "div", "", "ins-buttons");
            if (state.group) button(controls, "Current", () => compare(""));
            if (comparable) button(controls, "Before / after", () => { selected = report.selected; compare(selected); });
        }
        for (const { agent, note } of report.waiting ?? []) {
            const row = add(top, "div", "", "tool-waiting");
            dot(row, agent);
            add(row, "span", note);
        }
        const now = report.latest;
        const key = now && JSON.stringify([report.selected, now.root || state.root, now.file, now.time]);
        if (pending && key && last !== key && follow && !state.group && now.op !== "removed") {
            if (now.root) send({ type: "root", root: now.root, file: now.file, revision: scope().revision });
            else reveal(now.file, false, report.latestTarget);
        }
        pending = false;
        last = key;
    }
    function pick(parent, label, choices) {
        const list = add(parent, "select", "");
        list.dataset.control = "select";
        list.setAttribute("aria-label", label);
        if (!choices.some(o => o.id === selected)) selected = choices[0].id;
        for (const item of choices) {
            const option = add(list, "option", item.label);
            option.value = item.id;
            option.selected = item.id === selected;
        }
        list.addEventListener("change", () => choose(list.value));
    }
    function nothing(parent, title, text) {
        const box = add(parent, "div", "", "tool-empty");
        add(box, "strong", title);
        add(box, "span", text);
    }
    function render(report) {
        const focused = panel.contains(document.activeElement) && document.activeElement.dataset.control;
        const scroll = panel.querySelector(".tool-body")?.scrollTop ?? 0;
        panel.replaceChildren();
        panel.removeAttribute("aria-busy");
        heading();
        if (!report) { nothing(panel, "No information yet", "Scan this repository or refresh the map."); return; }
        clear();
        shown = report.marks ?? [];
        const visible = marks?.show(shown, lens) ?? 0;
        if (report.hidden?.length) {
            const hidden = new Set(report.hidden);
            for (const id of hidden) elements.get(id)?.setAttribute("data-masked", "true");
            for (const edge of document.querySelectorAll("[data-from]")) {
                if (hidden.has(edge.dataset.from) || hidden.has(edge.dataset.to)) edge.setAttribute("data-masked", "true");
            }
            originalCounts = counts.textContent;
            counts.textContent = (elements.size - hidden.size) + " visible · " + hidden.size + " hidden";
        }
        const top = add(panel, "div", "", "tool-top");
        if (lens === "git") gitHead(top, report);
        else if (lens === "impact") impactHead(top, report);
        else if (report.options?.length) pick(top, "Candidates", report.options);
        // Git already shows these figures above. A screen reader hears them as one sentence.
        add(top, "div", report.summary, lens === "git" && report.git || lens === "impact" && !report.total ? "sr-only" : "tool-summary").setAttribute("role", "status");
        if (report.commit) add(top, "div", "Matched local commit · " + report.commit.slice(0, 8), "tool-info");
        if (report.breakdown) add(top, "div", report.breakdown, "tool-info");
        if (lens !== "cleanup" && report.total) {
            if (!visible) add(top, "div", "Nothing in this view was touched.", "tool-info");
            else if (report.outside) add(top, "div", report.outside + (report.outside === 1 ? " file has" : " files have") + " no card in this view.", "tool-info");
        }
        const body = add(panel, "div", "", "tool-body");
        if (report.totals?.length > 1) {
            const content = section(body, "components", "By component", report.totals.length);
            for (const { name, count, plus, minus } of report.totals) {
                const row = add(content, "div", "", "tool-total");
                add(row, "span", name).title = name;
                add(row, "span", count + (count === 1 ? " file" : " files"), "tool-meta");
                delta(row, plus, minus);
            }
        }
        files(body, report);
        if (report.components?.length) {
            const content = section(body, "components", "Not analyzed", report.components.length);
            for (const component of report.components) add(content, "p", component, "tool-hint");
        }
        if (lens === "git" && report.git && !report.total) nothing(body, ...clean[report.selected] ?? clean.local);
        if (lens === "impact" && !report.total && !report.waiting?.length) nothing(body, "No activity here yet", "Files appear as agents read and change them.");
        if (visible && lens === "impact" && shown.some(([, op]) => op === "potential")) {
            const key = add(panel, "div", "", "tool-key");
            add(key, "span", "Touched");
            add(key, "span", "May be affected", "maybe");
        }
        body.scrollTop = scroll;
        if (focused) [...panel.querySelectorAll("[data-control]")].find(el => el.dataset.control === focused)?.focus({ preventScroll: true });
    }
    panel.addEventListener("keydown", event => {
        if (event.key === "Escape") { event.preventDefault(); list(false); }
    });
    window.addEventListener("focus", () => { if (lens === "git") load(); });
    return {
        refresh(next) {
            originalCounts = undefined;
            toolbar.hidden = !!(next.setup || !next.searchable);
            // Git and Cleanup read one repository. Live Impact also covers the workspace.
            for (const [id, b] of buttons) b.hidden = id !== "impact" && !!next.workspace;
            const moved = state?.root !== next.root;
            if (toolbar.hidden || (moved && (lens !== "impact" || !state))) toggle("");
            else if (moved) { clear(); selected = ""; offset = 0; last = undefined; }
            state = next;
            // The scene was drawn again. Keep the colours until the new report arrives.
            if (lens && lens !== "cleanup" && shown) marks?.show(shown, lens);
            load();
        },
        receive(data) {
            if (!lens || data.root !== state.root) return;
            if (data.type === "impactChanged" && lens === "git") {
                clearTimeout(timer);
                timer = setTimeout(() => load(true), 1200);
            } else if (data.type === "impactChanged" && lens === "impact") {
                pending = true;
                clearTimeout(timer);
                timer = setTimeout(load, 80);
            } else if (data.lens === lens && data.request === request && data.revision === scope().revision) render(data.report);
        }
    };
};
