// A bounded details panel. File names and provider data are always text.
window.createMapInspector = function (send, scope, reveal, focus, elements, navigate, highlight) {
    const panel = document.getElementById("inspector");
    const content = document.getElementById("inspector-body");
    const dismiss = document.getElementById("dismiss");
    let selection, restoringFocus = false;
    function close(restore = false) {
        const card = elements.get(selection?.id);
        card?.classList.remove("selected-card");
        panel.hidden = true;
        selection = undefined;
        highlight?.();
        if (restore && card) {
            // Focus fires synchronously. Returning to the opener is not a request to reveal it.
            restoringFocus = true;
            try { card.focus({ preventScroll: true }); }
            finally { restoringFocus = false; }
        }
    }
    function request(offset = 0, filter = "") {
        if (!selection) return;
        selection.filter = filter;
        selection.offset = offset;
        send({ type: "inspect", ...scope(), id: selection.id, peer: selection.peer, offset, filter });
    }
    function select(node, action, peer, keyboard = false, previous) {
        close();
        selection = { id: node.id, node, action, peer, keyboard };
        elements.get(node.id)?.classList.add("selected-card");
        highlight?.();
        request(previous?.offset, previous?.filter);
    }
    function add(parent, tag, name, label) {
        const item = document.createElement(tag);
        item.className = name;
        item.textContent = label;
        parent.appendChild(item);
        return item;
    }
    function button(parent, label, action, name = "") {
        const b = add(parent, "button", name, label);
        b.addEventListener("click", action);
        return b;
    }
    /** The badges on the map can be hidden from the footer. The warnings stay readable here. */
    function warnings(items) {
        add(content, "h3", "", "Warnings · " + items.length);
        const list = add(content, "div", "ins-warnings", "");
        const names = new Map([["orphan-page", "Page without incoming links"], ["layer-violation", "Direct database access"]]);
        let next = 0;
        function more() {
            for (const item of items.slice(next, next + 5)) {
                const row = add(list, "div", "ins-ref", "");
                const split = item.indexOf(": ");
                const kind = split < 0 ? item : item.slice(0, split);
                add(row, "strong", "uncertain", names.get(kind) ?? kind);
                if (split >= 0) add(row, "div", "", item.slice(split + 2));
                next++;
            }
            if (next === items.length) show.remove();
        }
        const show = button(content, "Show more warnings", more, "ins-link");
        more();
    }
    function render(message, roots) {
        const { data, id, revision, peer, filter } = message;
        if (!selection || revision !== scope().revision || id !== selection.id || peer !== selection.peer ||
            filter !== selection.filter || data.offset !== selection.offset) return;
        if (data.offset && data.offset >= data.total) return request(0, filter);
        const { node, action, keyboard } = selection;
        const lookup = root => roots.find(r => r.id === root)?.name;
        content.replaceChildren();
        add(content, "h2", "", data.title);
        if (data.subtitle) add(content, "div", "ins-path", data.subtitle);
        const actions = add(content, "div", "ins-buttons", "");
        if (!peer && action) button(actions, node.target || node.root ? "Explore" : "Open file", action, "primary");
        if (data.api !== undefined) button(actions, "Open API", () => navigate({ catalog: "api", pkg: data.api }));
        if (data.pages !== undefined) button(actions, "Open Pages", () => navigate({ catalog: "pages", pkg: data.pages }));
        if (!peer && !node.root && (data.incoming || data.outgoing)) button(actions, "Focus", () => focus(node.id));
        if (!peer && node.file) button(actions, "Show in Structure", () =>
            send({ type: "navigate", ...scope(), at: { tree: "" }, file: node.file }));
        if (typeof data.personalNote === "string") {
            button(actions, data.personalNote ? "Edit note" : "Add note", () => send({ type: "note", ...scope(), id: node.id }));
            if (data.personalNote) add(content, "div", "ins-note", "Personal · " + data.personalNote);
        }
        if (!peer && node.findings?.length) warnings(node.findings);
        for (const note of data.notes) add(content, "div", "ins-note", note);
        if (data.resources?.length) {
            add(content, "h3", "", "Infrastructure connections");
            for (const resource of data.resources) button(content, resource.label, () => navigate(resource.at), "ins-link");
        }
        if (data.trace) {
            add(content, "h3", "", "Static path to data");
            add(content, "div", "ins-note", "File references only. Execution is not verified.");
            for (const step of data.trace.steps) {
                button(content, step.file, () => reveal(step.file), "ins-link");
                add(content, "div", step.candidate ? "uncertain" : "ins-note",
                    "↓ " + (step.candidate ? "Candidate · " : "") + step.via + (step.line ? " · L" + step.line : ""));
            }
            button(content, "Schema · " + data.trace.label, () => navigate({ data: data.trace.model }), "ins-link");
        }
        if (data.incoming || data.outgoing || data.internal || data.candidates || data.total) {
            add(content, "h3", "", peer ? "Evidence" : "Dependencies");
            const filters = add(content, "div", "ins-buttons", "");
            const chip = (value, label) => {
                const b = button(filters, label, () => request(0, filter === value ? "" : value));
                b.setAttribute("aria-pressed", String(filter === value));
            };
            if (!node.root && !peer?.root) {
                if (data.incoming) chip("in", data.incoming + " incoming");
                if (data.outgoing) chip("out", data.outgoing + " outgoing");
                if (data.internal) chip("inside", data.internal + " internal");
                if (data.candidates) chip("candidate", data.candidates + " unverified");
                if (data.filters.length > 1) for (const kind of data.filters) chip(kind, kind);
            }
            if (data.incoming) add(content, "div", "ins-note", "Incoming links show direct potential impact.");
            for (const ref of data.references) {
                const row = add(content, "div", "ins-ref", "");
                const status = ref.status === "same" ? "" : " · " + ref.status;
                const text = (ref.request ?? ref.kind) + " · " + ref.sources.join(", ") + (ref.line ? " · L" + ref.line : "") + status;
                add(row, "div", ref.candidate ? "uncertain" : "", (ref.candidate ? "Candidate · " : "") + text);
                const link = (path, root, arrow) => {
                    const prefix = root ? (lookup(root) ?? "Repository") + " / " : "";
                    button(row, arrow + prefix + path, () => reveal(path, root), "ins-link");
                };
                link(ref.from, ref.fromRoot, "");
                link(ref.to, ref.toRoot, "→ ");
            }
            if (data.total > 10) {
                const pager = add(content, "div", "ins-buttons", "");
                if (data.offset) button(pager, "Previous", () => request(data.offset - 10, filter));
                add(pager, "span", "", data.offset + 1 + "–" + (data.offset + data.references.length) + " of " + data.total);
                if (data.offset + 10 < data.total) button(pager, "Next", () => request(data.offset + 10, filter));
            }
        }
        if (data.symbolCount) {
            add(content, "h3", "", "Declarations · " + data.symbolCount);
            for (const symbol of data.symbols) {
                button(content, symbol.kind + " " + symbol.name + " · L" + symbol.line, () =>
                    send({ type: "open", ...scope(), file: node.file, line: symbol.line }), "ins-link");
            }
            if (data.symbols.length < data.symbolCount) add(content, "div", "ins-note", "Showing the first 20 declarations.");
        }
        if (data.files.length) add(content, "h3", "", "Locations");
        for (const file of data.files) {
            button(content, file.description + " · " + file.path, () => reveal(file.path), "ins-link");
        }
        const rect = elements.get(id)?.getBoundingClientRect();
        panel.classList.toggle("on-left", !!rect && rect.right > window.innerWidth - 350 && rect.left > 350);
        panel.hidden = false;
        content.scrollTop = 0;
        if (keyboard) dismiss.focus();
        selection.keyboard = false;
    }
    dismiss.addEventListener("click", () => close(true));
    window.addEventListener("keydown", event => {
        if (event.key === "Escape" && !panel.hidden && !event.defaultPrevented) {
            event.preventDefault();
            close(true);
        }
    });
    return { select, render, close, current: () => selection, get restoringFocus() { return restoringFocus; } };
};
