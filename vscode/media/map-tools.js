// Local, on-demand overlays. The snapshot stays in the extension host.
// Layers colour the map: Live Impact and the warning badges. Lists explain a
// change in a sidebar: Last AI Changes, Git and Cleanup. Follow moves the map.
window.createMapTools = function (send, scope, elements, reveal, compare, marks, { icon, fileIcon } = {}) {
    const toolbar = document.getElementById("map-actions");
    const panel = document.getElementById("map-tools");
    const followButton = document.getElementById("follow");
    const canvas = document.getElementById("canvas");
    const titles = { impact: "Last AI Changes", git: "Git", cleanup: "Cleanup" };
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
    /** Rows per request. A list that grew by scrolling reloads all of its rows. */
    const page = 40;
    const stored = key => { try { return localStorage.getItem(key); } catch { return null; } };
    const keep = (key, value) => { try { localStorage.setItem(key, value); } catch { /* session only */ } };
    const liveKey = "owlr.map.liveImpact", badgesKey = "owlr.map.hideWarningBadges";
    const buttons = new Map();
    const counts = document.getElementById("counts");
    let originalCounts;
    // The open list: its report, the rows it shows and the request that may still extend it.
    let state, lens = "", selected = "", asked = "", request = 0, report, shown = 0, more = false, listTimer;
    let body, rowsBox, end, observer;
    let sections = new Map(), folded = new Set(["components"]);
    // Live Impact and Follow read the latest work of every agent.
    let live = stored(liveKey) === "true", follow = false, liveRequest = 0, latest, last, pending = false, liveTimer;
    let badges = stored(badgesKey) !== "true", mode = false;
    canvas?.classList.toggle("hide-findings", !badges);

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
    /** Grey rows in the shape of the content that is on its way. */
    function skeleton(parent, rows, cls = "") {
        const box = add(parent, "div", "", "tool-skeleton " + cls);
        box.setAttribute("aria-hidden", "true");
        for (let i = 0; i < rows; i++) {
            const row = add(box, "div", "", "sk-row");
            add(row, "span", "", "sk-icon");
            add(row, "span", "", "sk-line").style.setProperty("--w", [72, 54, 86, 63, 47, 78, 58, 69][i % 8] + "%");
        }
        return box;
    }

    // Footer: layers on the left, lists on the right of the divider.
    const layers = add(toolbar, "div", "", "tool-layers");
    layers.setAttribute("role", "group");
    layers.setAttribute("aria-label", "Map layers");
    const liveButton = button(layers, "", () => setLive(!live), "layer layer-live");
    add(liveButton, "span", "", "live-dot").setAttribute("aria-hidden", "true");
    add(liveButton, "span", "Live Impact");
    liveButton.dataset.control = "live";
    const warnings = button(layers, "", () => {
        badges = !badges;
        keep(badgesKey, String(!badges));
        canvas?.classList.toggle("hide-findings", !badges);
        paint();
    }, "layer layer-warnings");
    icon?.(warnings, "warning");
    add(warnings, "span", "Warnings");
    const warningCount = add(warnings, "span", "", "layer-count");
    warnings.dataset.control = "warnings";
    warnings.hidden = true;
    add(toolbar, "span", "", "tool-divider").setAttribute("aria-hidden", "true");
    const lists = add(toolbar, "div", "", "tool-lists");
    lists.setAttribute("role", "group");
    lists.setAttribute("aria-label", "Lists");
    for (const [id, label] of Object.entries(titles)) {
        const item = button(lists, label, () => open(id));
        item.setAttribute("aria-controls", "map-tools");
        item.dataset.control = "list-" + id;
        buttons.set(id, item);
    }
    // Reading Git takes a moment. Start while the pointer is on its way.
    for (const event of ["pointerenter", "focus"]) buttons.get("git").addEventListener(event, () => {
        if (lens !== "git" && state && !state.workspace) send({ type: "warm", lens: "git", ...scope(), selected: "local" });
    });
    if (followButton) {
        icon?.(followButton, "follow");
        followButton.addEventListener("click", () => {
            follow = !follow;
            paint();
            sync();
            if (follow) loadLive();
        });
    }

    function paint() {
        panel.hidden = !lens;
        for (const [id, b] of buttons) {
            b.setAttribute("aria-pressed", String(lens === id));
            b.setAttribute("aria-expanded", String(lens === id));
            b.title = lens === id ? "Close " + titles[id] : "Show " + titles[id];
        }
        // An open list colours the map with what it lists. Live Impact waits until it closes.
        const paused = live && !!lens && !!report;
        liveButton.setAttribute("aria-pressed", String(live));
        if (paused) liveButton.setAttribute("data-paused", "true");
        else liveButton.removeAttribute("data-paused");
        liveButton.title = !live ? "Turn on Live Impact: colour the map with the latest work of every agent"
            : paused ? "Live Impact resumes when you close " + titles[lens] : "Turn off Live Impact";
        warnings.setAttribute("aria-pressed", String(badges));
        warnings.title = (badges ? "Hide" : "Show") + " warning badges · " + warningCount.textContent + " cards with warnings";
        if (followButton) {
            followButton.setAttribute("aria-pressed", String(follow));
            const label = follow ? "Stop following agents" : "Follow agents: move the map to each new change";
            followButton.title = state?.group ? "Follow is unavailable while comparing changes" : label;
            followButton.setAttribute("aria-label", follow ? "Stop following agents" : "Follow agents");
        }
    }
    /** Live tracking can expand the architecture overview. Opening a list only paints the current page. */
    function sync() {
        const next = live || follow;
        if (next !== mode) send({ type: "impactMode", enabled: next });
        mode = next;
    }
    function setLive(on) {
        live = on;
        keep(liveKey, String(on));
        if (!on) latest = undefined;
        sync();
        show();
        paint();
        loadLive();
    }

    function clear() {
        marks?.clear();
        for (const element of document.querySelectorAll("[data-masked]")) element.removeAttribute("data-masked");
        if (originalCounts !== undefined) counts.textContent = originalCounts;
        originalCounts = undefined;
    }
    /** Paints the open list's report, or Live Impact. Returns how many cards the list marked. */
    function show() {
        clear();
        if (lens && report) {
            const visible = marks?.show(report.marks ?? [], lens) ?? 0;
            if (report.hidden?.length) {
                const hidden = new Set(report.hidden);
                for (const id of hidden) elements.get(id)?.setAttribute("data-masked", "true");
                for (const edge of document.querySelectorAll("[data-from]")) {
                    if (hidden.has(edge.dataset.from) || hidden.has(edge.dataset.to)) edge.setAttribute("data-masked", "true");
                }
                originalCounts = counts.textContent;
                counts.textContent = (elements.size - hidden.size) + " visible · " + hidden.size + " hidden";
            }
            return visible;
        }
        if (live && latest) marks?.show(latest.marks ?? [], "impact");
        return 0;
    }

    function load() {
        if (!lens || toolbar.hidden || !state) return;
        clearTimeout(listTimer);
        panel.setAttribute("aria-busy", "true");
        more = false;
        asked = selected;
        send({ type: "lens", lens, ...scope(), request: ++request, selected, offset: 0, limit: Math.max(page, shown) });
    }
    function loadMore() {
        if (!lens || more || !report || shown >= report.total) return;
        more = true;
        if (end) { end.replaceChildren(); skeleton(end, 3); }
        send({ type: "lens", lens, ...scope(), request: ++request, selected, offset: shown, limit: page });
    }
    function loadLive() {
        if (!(live || follow) || toolbar.hidden || !state) return;
        clearTimeout(liveTimer);
        // The open list already reads the latest work of every agent.
        if (lens === "impact" && selected === "") return;
        send({ type: "lens", lens: "impact", stream: "live", ...scope(), request: ++liveRequest, selected: "", offset: 0, limit: 0 });
    }
    /** Follow moves the map to a change that arrived after it was turned on. */
    function track(data) {
        latest = data;
        const now = data?.latest;
        const key = now && JSON.stringify([now.root || state.root, now.file, now.time]);
        if (pending && key && last !== key && follow && !state.group && now.op !== "removed") {
            if (now.root) send({ type: "root", root: now.root, file: now.file, revision: scope().revision });
            else reveal(now.file, false, data.latestTarget);
        }
        pending = false;
        last = key;
    }

    function open(next) {
        // Closing from inside the list returns to its button in the footer.
        const button = panel.contains(document.activeElement) ? buttons.get(lens) : undefined;
        lens = lens === next ? "" : next;
        selected = "";
        shown = 0;
        report = undefined;
        more = false;
        folded = new Set(["components"]);
        panel.replaceChildren();
        panel.removeAttribute("aria-busy");
        body = rowsBox = end = undefined;
        observer?.disconnect();
        if (lens) {
            heading();
            skeleton(panel, 2, "tool-top");
            body = add(panel, "div", "", "tool-body");
            skeleton(body, 8);
            load();
        } else button?.focus();
        show();
        paint();
        loadLive();
    }
    function choose(id) {
        selected = id;
        shown = 0;
        report = undefined;
        rowsBox = end = undefined;
        observer?.disconnect();
        if (body) { body.replaceChildren(); skeleton(body, 6); }
        load();
        loadLive();
    }

    function dot(parent, agent) {
        const item = add(parent, "span", "", "agent-dot");
        item.title = agent;
        item.style.setProperty("--agent", marks?.colour(agent) ?? "currentColor");
        return item;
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
    /** The agents double as the legend of their colours. Returns the chosen one.
     * Switching agent keeps showing the latest prompt or the latest chat. */
    function picks(parent, data) {
        const { agents } = data;
        if (!agents?.length) return "";
        const prompts = selected.startsWith("prompt:");
        const named = selected.startsWith("agent:") ? selected.slice(6) : prompts ? selected.slice(7) :
            (data.options.find(o => o.id === selected) ?? data.chats?.find(c => c.id === selected))?.agent;
        const current = agents.includes(named) ? named : "";
        const id = agent => prompts ? "prompt:" + agent : agent && "agent:" + agent;
        if (agents.length > 1) segments(parent, "Agents", ["", ...agents].map(agent =>
            ({ id: id(agent), text: agent || "All", title: agent ? "" : "All agents", agent, control: "agent-" + agent })), id(current));
        return current;
    }

    function heading() {
        const head = add(panel, "div", "", "tool-head");
        add(head, "h2", titles[lens]).id = "map-tools-title";
        panel.setAttribute("aria-labelledby", "map-tools-title");
        if (lens === "git") iconButton(head, "refresh", "Refresh Git", () => load(), "refresh", "tool-refresh");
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
        // Like VS Code for a file Git does not know yet: what an agent created is untracked.
        const [word, letter] = lens === "impact" && row.kind === "added" ? ["New file", "U"] : kinds[row.kind] ?? [row.kind, ""];
        const counted = row.lines && [row.lines[0] && "+" + row.lines[0], row.lines[1] && "−" + row.lines[1]].filter(Boolean).join(" ");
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
        main.title = [row.rootName ? row.rootName + " · " + row.file : row.file,
            [word, row.time && new Date(row.time).toLocaleString(), counted && counted + " lines"].filter(Boolean).join(" · "), note, action].filter(Boolean).join("\n");
        const lines = row.lines ?? (row.plus !== undefined ? [row.plus, row.minus] : undefined);
        main.setAttribute("aria-label", [row.rootName, row.file, word, row.time && clock(row.time), note,
            lines && lines[0] + " lines added, " + lines[1] + " removed", ...agents, action].filter(Boolean).join(", "));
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
    /** Adds rows to their sections. A later batch continues the sections it shares with the first. */
    function files(parent, data) {
        const groups = new Map(), totals = new Map();
        const of = kind => kinds[kind]?.[2] ?? kind;
        for (const row of data.rows ?? []) {
            if (!groups.has(of(row.kind))) groups.set(of(row.kind), []);
            groups.get(of(row.kind)).push(row);
        }
        for (const [kind, n] of data.counts ?? []) totals.set(of(kind), (totals.get(of(kind)) ?? 0) + n);
        const several = data.agents?.length > 1;
        for (const [label, rows] of groups) {
            let entry = sections.get(label);
            if (!entry) {
                const content = section(parent, label, label, totals.get(label) ?? (data.total > rows.length ? undefined : rows.length));
                // A reason that holds for all of them is said once.
                const common = rows.length > 1 && rows[0].note && rows.every(r => r.note === rows[0].note) ? rows[0].note : undefined;
                if (common ?? hints[label]) add(content, "p", common ?? hints[label], "tool-hint");
                entry = { content, common };
                sections.set(label, entry);
            }
            for (const row of rows) line(entry.content, row, row.note === entry.common ? undefined : row.note, several ? row.agents ?? [] : []);
        }
        shown += data.rows?.length ?? 0;
        sentinel(data);
    }
    /** The end of a partial list. Scrolling to it, or pressing it, loads the next rows. */
    function sentinel(data) {
        observer?.disconnect();
        if (!end) return;
        end.replaceChildren();
        end.hidden = shown >= data.total;
        if (end.hidden) return;
        const left = data.total - shown;
        const next = button(end, "Show " + Math.min(page, left) + " more · " + left.toLocaleString() + " left", loadMore, "tool-more-button");
        next.dataset.control = "more";
        if (typeof IntersectionObserver === "function") {
            observer = new IntersectionObserver(entries => { if (entries.some(e => e.isIntersecting)) loadMore(); }, { root: body, rootMargin: "120px" });
            observer.observe(end);
        }
    }
    function gitHead(top, data) {
        segments(top, "Comparison", (data.options ?? []).map(({ id, label }) => {
            const [text, title] = label.split(" · ");
            return { id, text, title, control: "mode-" + id };
        }), data.selected);
        const { git } = data;
        if (!git) return;
        const branch = add(top, "div", "", "tool-branch");
        icon?.(branch, "branch");
        add(branch, "span", git.branch).title = git.branch;
        add(branch, "code", git.commit);
        if (!data.total) return;
        const stat = add(top, "div", "", "tool-stat");
        add(stat, "span", data.total.toLocaleString() + (data.total === 1 ? " file" : " files") + (git.binaries ? " · " + git.binaries + " binary" : ""));
        delta(stat, git.plus, git.minus);
    }
    function impactHead(top, data) {
        const agent = picks(top, data);
        const chats = (data.chats ?? []).filter(c => !agent || c.agent === agent);
        const current = data.options?.find(o => o.id === data.selected);
        const chat = chats.find(c => c.id === current?.chat);
        if (data.options?.length || chats.length) {
            const task = add(top, "div", "", "tool-task");
            if (data.agents?.length === 1) dot(task, data.agents[0]);
            const title = o => o?.title || state.groups.find(g => g.id === o?.id)?.title.replace(/^\(last\) /, "");
            // The latest chat keeps the reads that came before its first change.
            const prompted = selected.startsWith("prompt:"), chatted = !selected || selected.startsWith("agent:");
            const each = !agent && data.agents?.length > 1, who = data.agents?.length === 1 && data.agents[0];
            const latestOf = (kind, detail) => [who, "Latest " + kind + (each ? " of each agent" : ""), detail].filter(Boolean).join(" · ");
            const choices = [
                { id: agent && "agent:" + agent, label: latestOf("chat", chatted && chats.find(c => c.id === data.chat)?.name) },
                { id: "prompt:" + agent, label: current?.id.startsWith("session:") && prompted ? latestOf("activity")
                    : latestOf("prompt", prompted && title(current)) }
            ];
            const prompts = data.options.filter(o => !agent || o.agent === agent);
            for (const c of chats) {
                const turns = prompts.filter(o => o.chat === c.id && !o.id.startsWith("session:"));
                choices.push({ id: c.id, label: "Entire chat · " + c.label, group: c.label });
                for (const o of turns) choices.push({ id: o.id, label: [title(o), o.label].filter(Boolean).join(" · "), group: c.label });
            }
            for (const o of prompts) if (!chats.some(c => c.id === o.chat))
                choices.push({ ...o, label: [title(o), o.label].filter(Boolean).join(" · ") });
            pick(task, "Chat or prompt", choices);
        }
        const comparable = state.group !== data.selected && state.groups.some(g => g.id === data.selected);
        if (chat || state.group || comparable) {
            const controls = add(top, "div", "", "ins-buttons");
            if (chat) button(controls, "Entire chat", () => choose(chat.id));
            if (state.group) button(controls, "Current", () => compare(""));
            if (comparable) button(controls, "Before / after", () => { selected = data.selected; compare(selected); });
        }
        for (const { agent, note } of data.waiting ?? []) {
            const row = add(top, "div", "", "tool-waiting");
            dot(row, agent);
            add(row, "span", note);
        }
    }
    function pick(parent, label, choices) {
        const list = add(parent, "select", "");
        list.dataset.control = "select";
        list.setAttribute("aria-label", label);
        if (!choices.some(o => o.id === selected)) selected = choices[0].id;
        let parentGroup;
        for (const item of choices) {
            if (item.group && parentGroup?.label !== item.group) {
                parentGroup = add(list, "optgroup", "");
                parentGroup.label = item.group;
            }
            const option = add(item.group ? parentGroup : list, "option", item.label);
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
    function render(data) {
        const focused = panel.contains(document.activeElement) && document.activeElement.dataset.control;
        const scroll = body?.scrollTop ?? 0;
        observer?.disconnect();
        body = rowsBox = end = undefined;
        panel.replaceChildren();
        panel.removeAttribute("aria-busy");
        heading();
        report = data;
        shown = 0;
        more = false;
        sections = new Map();
        const visible = show();
        paint();
        if (!data) { nothing(panel, "No information yet", "Scan this repository or refresh the map."); return; }
        const top = add(panel, "div", "", "tool-top");
        if (lens === "git") gitHead(top, data);
        else if (lens === "impact") impactHead(top, data);
        else if (data.options?.length) pick(top, "Candidates", data.options);
        // Git already shows these figures above. A screen reader hears them as one sentence.
        add(top, "div", data.summary, lens === "git" && data.git || lens === "impact" && !data.total ? "sr-only" : "tool-summary").setAttribute("role", "status");
        if (data.commit) add(top, "div", "Matched local commit · " + data.commit.slice(0, 8), "tool-info");
        if (data.breakdown) add(top, "div", data.breakdown, "tool-info");
        if (lens !== "cleanup" && data.total) {
            if (!visible) add(top, "div", "Nothing in this view was touched.", "tool-info");
            else if (data.outside) add(top, "div", data.outside + (data.outside === 1 ? " file has" : " files have") + " no card in this view.", "tool-info");
        }
        body = add(panel, "div", "", "tool-body");
        const list = body;
        if (data.totals?.length > 1) {
            const content = section(body, "components", "By component", data.totals.length);
            for (const { name, count, plus, minus } of data.totals) {
                const row = add(content, "div", "", "tool-total");
                add(row, "span", name).title = name;
                add(row, "span", count + (count === 1 ? " file" : " files"), "tool-meta");
                delta(row, plus, minus);
            }
        }
        rowsBox = add(body, "div", "", "tool-rows");
        end = add(body, "div", "", "tool-more");
        files(rowsBox, data);
        if (data.components?.length) {
            const content = section(body, "excluded", "Not analyzed", data.components.length);
            for (const component of data.components) add(content, "p", component, "tool-hint");
        }
        if (lens === "git" && data.git && !data.total) nothing(body, ...clean[data.selected] ?? clean.local);
        if (lens === "impact" && !data.total && !data.waiting?.length) nothing(body, "No activity here yet", "Files appear as agents read and change them.");
        if (visible && lens === "impact" && (data.marks ?? []).some(([, op]) => op === "potential")) {
            const key = add(panel, "div", "", "tool-key");
            add(key, "span", "Touched");
            add(key, "span", "May be affected", "maybe");
        }
        list.addEventListener("scroll", () => {
            if (list.scrollTop + list.clientHeight >= list.scrollHeight - 120) loadMore();
        });
        // Moving through the rows with the keyboard reaches the end of the list too.
        list.addEventListener("focusin", event => {
            if (!event.target?.dataset?.control?.startsWith("file-") || shown >= (report?.total ?? 0)) return;
            const rows = [...list.querySelectorAll(".tool-file")];
            if (rows.indexOf(event.target) >= rows.length - 4) loadMore();
        });
        list.scrollTop = scroll;
        if (focused) [...panel.querySelectorAll("[data-control]")].find(el => el.dataset.control === focused)?.focus({ preventScroll: true });
    }
    function append(data) {
        more = false;
        if (!rowsBox || !data) return;
        report = { ...report, total: data.total };
        files(rowsBox, data);
    }
    // Escape closes the open list from the list itself or from its footer button.
    for (const area of [panel, lists]) area.addEventListener("keydown", event => {
        if (event.key === "Escape" && lens && !event.defaultPrevented) { event.preventDefault(); open(lens); }
    });
    window.addEventListener("focus", () => { if (lens === "git") load(); });
    paint();
    return {
        refresh(next) {
            originalCounts = undefined;
            toolbar.hidden = !!(next.setup || !next.searchable);
            if (followButton) followButton.hidden = toolbar.hidden;
            // Git and Cleanup read one repository. Live Impact also covers the workspace.
            for (const [id, b] of buttons) b.hidden = id !== "impact" && !!next.workspace;
            const findings = (next.scene?.nodes ?? []).filter(n => n.findings?.length).length;
            warnings.hidden = !findings;
            warningCount.textContent = findings.toLocaleString();
            const moved = state?.root !== next.root;
            if (moved) { latest = undefined; last = undefined; }
            state = next;
            if (toolbar.hidden || (moved && lens && lens !== "impact")) open("");
            else if (moved && lens) { shown = 0; report = undefined; }
            sync();
            // The scene was drawn again. Keep the colours until the new report arrives.
            if (lens !== "cleanup") show();
            paint();
            load();
            loadLive();
        },
        receive(data) {
            if (!state || data.root !== state.root) return;
            if (data.type === "impactChanged") {
                if (lens === "git") {
                    clearTimeout(listTimer);
                    listTimer = setTimeout(load, 1200);
                } else if (lens === "impact") {
                    if (selected === "" && !data.reconciled) pending = true;
                    clearTimeout(listTimer);
                    listTimer = setTimeout(load, 80);
                }
                if (live || follow) {
                    if (!data.reconciled) pending = true;
                    clearTimeout(liveTimer);
                    liveTimer = setTimeout(loadLive, 80);
                }
                return;
            }
            if (data.revision !== scope().revision) return;
            if (data.stream === "live") {
                if (data.request !== liveRequest) return;
                track(data.report);
                if (!(lens && report)) show();
                return;
            }
            if (data.lens !== lens || data.request !== request) return;
            // Rows continue the list only once, where it ends.
            if (data.offset) return data.offset === shown ? append(data.report) : undefined;
            // Without its own choice, the list doubles as the live reading.
            if (lens === "impact" && asked === "") track(data.report);
            render(data.report);
        }
    };
};
