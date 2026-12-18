// The inspector stays at editor scale even when the canvas is zoomed out.
window.createApiInfo = function (send, scope, navigate) {
    const panel = document.getElementById("api-info");
    const toggle = document.getElementById("api-toggle");
    const wide = window.matchMedia("(min-width: 930px)");
    let preference, last;
    function show(open) {
        panel.hidden = !open;
        toggle.setAttribute("aria-expanded", String(open));
    }
    function close() {
        show(preference = false);
        toggle.focus();
    }
    toggle.addEventListener("click", () => show(preference = panel.hidden));
    panel.addEventListener("keydown", event => {
        if (event.key === "Escape") { event.stopPropagation(); close(); }
    });
    wide.addEventListener("change", () => {
        preference = undefined;
        if (!toggle.hidden) show(wide.matches);
    });
    function add(parent, tag, content, cls) {
        const node = document.createElement(tag);
        if (cls) node.className = cls;
        if (content) node.textContent = content;
        parent.appendChild(node);
        return node;
    }
    function button(parent, label, action, cls = "api-link") {
        const b = add(parent, "button", label, cls);
        b.addEventListener("click", action);
        return b;
    }
    function fact(parent, name, value) {
        if (!value) return;
        const line = add(parent, "div", "", "api-fact");
        add(line, "span", name);
        add(line, "span", value);
    }
    function verb(parent, method, count) {
        add(parent, "span", method + (count ? " " + count : ""), "api-verb").dataset.method = method;
    }
    function source(parent, item, label) {
        const where = item.file + (item.line ? ":" + item.line : "");
        const open = () => send({ type: "open", ...scope(), file: item.file, line: item.line });
        const link = button(parent, label, item.target ? () => navigate(item.target) : open, "api-source-link");
        add(link, "small", (item.target ? "Data · " : "") + where);
        link.title = item.target ? "Show in Data" : "Open " + where;
    }
    function endpoint(body, s) {
        const title = add(body, "div", "", "api-endpoint");
        verb(title, s.method);
        add(title, "strong", s.path);
        source(body, s, s.handler + " · " + s.source);
        if (s.removed) add(body, "p", "Removed in this comparison. Links open the current workspace.");
        const actions = add(body, "div", "", "api-chips");
        button(actions, "Architecture", () => navigate({}, s.file));
        button(actions, "Structure", () => navigate({ tree: "" }, s.file));
        if (s.source === "Suggested mount") add(body, "p", "This path uses a setup hint for imports or router registration. Excluded from HTTP matching.");
        if (s.source === "FastAPI wrapper") add(body, "p", "The local scan followed a reviewed registration function to a FastAPI declaration.");
        if (s.source === "Mount unknown") add(body, "p", "Local route. The application prefix could not be resolved.");
        if (s.parameters.length || s.response || s.security.length || s.guardHints.length || s.dependencies.length) {
            add(body, "h4", "Declaration");
        }
        fact(body, "Parameters", s.parameters.join(", "));
        fact(body, "Response", s.response);
        fact(body, "Declared guard", s.security.join(", "));
        fact(body, "Guard hint", s.guardHints.join(", "));
        if (s.dependencies.length) fact(body, "Dependencies", s.dependencies.join(", "));
        for (const [label, links] of [["HTTP callers", s.callers], ["Handler references", s.references],
            ["Data", s.data], ["File dependencies", s.imports]]) {
            if (!links.length) continue;
            add(body, "h4", label + " · " + links.length);
            if (links === s.imports) add(body, "p", "File scope. The handler may use only some of these.");
            for (const link of links) source(body, link, link.label + " · " + link.kind);
        }
        if (s.truncated) add(body, "p", "Showing up to 80 entries per section.");
    }
    function declarations(body, items) {
        const byValue = new Map();
        for (const item of items) {
            const label = (item.removed ? "Removed · " : "") + item.value;
            if (!byValue.has(label)) byValue.set(label, []);
            byValue.get(label).push(item);
        }
        for (const [label, group] of byValue) {
            if (group.length === 1) { source(body, group[0], label); continue; }
            const details = add(body, "details", "", "api-disclosure");
            add(details, "summary", label + " ×" + group.length);
            for (const item of group) source(details, item, "");
        }
    }
    function overview(body, api) {
        add(body, "h4", "API inventory");
        add(body, "strong", api.total + (api.total === 1 ? " endpoint" : " endpoints") + " · " +
            api.services + (api.services === 1 ? " service" : " services"));
        const chips = add(body, "div", "", "api-chips");
        for (const [method, count] of api.methods) if (count > 0) verb(chips, method, count);
        for (const p of api.protocols ?? []) {
            if (p.id !== "http" && (!api.protocol || api.protocol === p.id)) verb(chips, p.label, p.total);
        }
        fact(body, "Frameworks", api.frameworks.join(", "));
        fact(body, "URL versions", api.versions.join(", "));
        if (api.security) fact(body, "Declared guards", api.security + " of " + api.total);
        if (api.settings.length) {
            add(body, "h4", "Configuration");
            add(body, "p", "Declarations in source. Runtime settings can differ.");
        }
        const missing = [];
        if (api.methods.length && !api.versions.length) missing.push("URL versions");
        for (const [kind, name] of [["protocol", "HTTP version"], ["compression", "Compression"], ["auth", "Auth scheme"],
            ["cors", "CORS"], ["rateLimit", "Rate limiting"], ["openapi", "OpenAPI"]]) {
            const items = api.settings.filter(s => s.kind === kind);
            if (!items.length) {
                if (api.methods.length) missing.push(name);
                continue;
            }
            add(body, "div", name, "api-setting");
            declarations(body, items);
        }
        const truncated = api.settings.length < api.settingsTotal;
        if (truncated) add(body, "p", "First " + api.settings.length + " of " + api.settingsTotal + " declarations.");
        if (api.guardHints || api.mountHints || api.areas?.some(a => a.hinted)) {
            add(body, "h4", "Setup hints");
            if (api.guardHints) fact(body, "Possible guards", api.guardHints + " of " + api.total);
            if (api.mountHints) fact(body, "Suggested mounts", api.mountHints + " of " + api.total);
            const areas = api.areas?.filter(a => a.hinted);
            if (areas?.length) fact(body, "Grouped areas", areas.map(a => a.label).join(", "));
            add(body, "p", "Local scans recheck these suggestions. They do not confirm access or HTTP links.");
        }
        const uncovered = api.total - api.security - api.guardHints;
        const coverage = add(body, "details", "", "api-disclosure api-coverage");
        add(coverage, "summary", "Analysis coverage");
        if (api.unmounted) fact(coverage, "Unresolved mounts", String(api.unmounted));
        if (uncovered) fact(coverage, "Guard undetermined", String(uncovered));
        add(coverage, "p", "A guard may also run in middleware or a gateway. A scheme definition alone cannot establish which endpoints use it.");
        if (missing.length && !truncated) add(coverage, "p", "No recognized declaration for " + missing.join(", ") + ".");
        if (api.frameworks.includes("FastAPI") && (api.unmounted || uncovered)) {
            add(coverage, "p", "AI-Assisted Scan can suggest import roots or custom guards when the project exposes matching candidates.");
        }
    }
    return api => {
        toggle.hidden = !api;
        show(!!api && (preference ?? wide.matches));
        if (!api) { last = undefined; panel.replaceChildren(); return; }
        const key = JSON.stringify([scope().root, api.protocol, api.selection?.file, api.selection?.line, api.selection?.method, api.selection?.path]);
        const top = last === key ? panel.lastElementChild?.scrollTop : 0;
        last = key;
        panel.replaceChildren();
        const head = add(panel, "div", api.selection ? "Endpoint" : "API info", "ins-heading");
        button(head, "×", close, "action").setAttribute("aria-label", "Close API info");
        const body = add(panel, "div", "", "api-info-body");
        if (api.selection) endpoint(body, api.selection);
        overview(body, api);
        body.scrollTop = top || 0;
    };
};
