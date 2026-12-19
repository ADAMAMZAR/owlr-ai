// The map receives a summary with each view. Fetch the full list only on demand.
window.createMapScanHistory = function (send, icon) {
    const bar = document.getElementById("scan-activity");
    const summary = document.getElementById("scan-summary");
    const button = document.getElementById("scan-history");
    const dialog = document.getElementById("scan-history-dialog");
    const close = document.getElementById("scan-history-close");
    const list = document.getElementById("scan-history-list");
    const format = new Intl.DateTimeFormat(undefined, {
        year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit"
    });
    const kinds = { initial: "First scan", full: "Full scan", changes: "Changes only" };
    const numbers = new Intl.NumberFormat();
    let root, workspace, lastSummary;

    function add(parent, tag, text, className) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text) node.textContent = text;
        return parent.appendChild(node);
    }

    function time(parent, entry) {
        const node = add(parent, "time", format.format(entry.at));
        node.dateTime = new Date(entry.at).toISOString();
        node.title = entry.scope + " · Local time";
    }

    icon(button, "history");
    icon(close, "close");
    const count = add(button, "span", "", "history-count");

    function render(activity) {
        // Navigation and resizing also send state. Keep the live region quiet then.
        const signature = JSON.stringify([root, workspace, activity]);
        if (signature === lastSummary) return;
        lastSummary = signature;
        bar.hidden = !activity;
        if (!activity) return;
        const { last, ai } = activity;
        count.textContent = String(activity.count);
        summary.replaceChildren();
        if (!last) {
            add(summary, "span", "No scan recorded for this map");
            return;
        }
        const latest = add(summary, "div", "", "scan-stamp");
        add(latest, "span", "Last scan");
        time(latest, last);
        if (last.local) add(latest, "span", "Local", "scan-local");
        if (workspace) add(latest, "span", last.scope, "scan-scope").title = last.scope;
        if (!ai) return;
        const model = add(summary, "div", "", "scan-stamp");
        if (last.local) {
            add(model, "span", "Last AI");
            time(model, ai);
        }
        const label = ai.agent + " · " + ai.model;
        add(model, "span", label, "scan-model").title = label + " · " + ai.scope;
        if (workspace && last.local && last.scope !== ai.scope)
            add(model, "span", ai.scope, "scan-scope").title = ai.scope;
    }

    function duration(ms) {
        if (ms === undefined) return "Unavailable";
        if (ms < 1000) return ms + " ms";
        const seconds = Math.round(ms / 1000);
        const hours = Math.floor(seconds / 3600);
        const minutes = Math.floor(seconds / 60) % 60;
        const parts = [];
        if (hours) parts.push(hours + "h");
        if (hours || minutes) parts.push(minutes + "m");
        parts.push(seconds % 60 + "s");
        return parts.join(" ");
    }

    function show(entries) {
        list.replaceChildren();
        if (!entries.length) add(list, "p", "No AI scans recorded yet.");
        for (const entry of entries) {
            const row = add(list, "article");
            const top = add(row, "div", "", "history-heading");
            time(top, entry);
            add(top, "span", kinds[entry.kind]);
            add(row, "strong", entry.agent + " · " + entry.model);
            add(row, "div", entry.scope + (entry.effort ? " · Reasoning effort " + entry.effort : ""));
            const stats = add(row, "div", "", "history-stats");
            const elapsed = add(stats, "span", "Duration");
            add(elapsed, "b", duration(entry.durationMs));
            const tokens = add(stats, "span", "Tokens");
            add(tokens, "b", entry.totalTokens === undefined ? "Unavailable" : numbers.format(entry.totalTokens));
        }
        list.scrollTop = 0;
    }

    button.addEventListener("click", () => {
        if (!root || dialog.open) return;
        list.replaceChildren();
        add(list, "p", "Loading scans…");
        dialog.showModal();
        send({ type: "scanHistory", root });
    });
    close.addEventListener("click", () => dialog.close());
    dialog.addEventListener("close", () => list.replaceChildren());
    window.addEventListener("message", ({ data }) => {
        if (data.type === "state") {
            if (root !== data.root && dialog.open) dialog.close();
            root = data.root;
            workspace = data.workspace;
            render(data.activity);
        } else if (data.type === "scanActivity" && data.root === root) {
            render(data.activity);
            if (dialog.open) send({ type: "scanHistory", root });
        } else if (data.type === "scanHistory" && data.root === root && dialog.open) show(data.entries);
    });
};
