(() => {
    const vscode = acquireVsCodeApi();
    const byId = id => document.getElementById(id);
    const install = document.querySelector('[data-action="install"]');
    const check = document.querySelector('[data-action="check"]');
    const checkLabel = check.textContent;
    const setup = document.querySelector('[data-action="setup"]');
    const hookRows = document.querySelectorAll("[data-hooks]");

    const defaults = byId("default");
    defaults.addEventListener("change", () => {
        defaults.disabled = true;
        vscode.postMessage({ action: "default", key: defaults.value });
    });

    document.addEventListener("click", event => {
        const button = event.target.closest("button");
        if (!button || button.disabled) return;
        const { action, key } = button.dataset;
        if (button.getAttribute("role") === "switch") {
            button.disabled = true;
            vscode.postMessage({ action, enabled: button.getAttribute("aria-checked") !== "true" });
        } else {
            vscode.postMessage({ action, key });
        }
    });

    function renderRows(container, rows, disabledLabel) {
        const previous = new Map(Array.from(container.children, el => [el.dataset.key, el]));
        for (const [index, row] of rows.entries()) {
            let button = previous.get(row.key);
            if (!button) {
                button = document.createElement("button");
                button.dataset.action = "follow";
                button.dataset.key = row.key;
                button.append(document.createElement("span"), document.createElement("small"));
            }
            previous.delete(row.key);
            button.disabled = row.disabled;
            button.setAttribute("aria-pressed", String(row.selected));
            button.classList.toggle("child", row.child);
            button.classList.toggle("active", row.active);
            button.dataset.agent = row.agent || "";
            button.firstChild.textContent = row.label;
            button.lastChild.textContent = row.disabled ? disabledLabel : row.session ? row.detail || "" : "";
            button.title = [row.label, row.disabled ? disabledLabel : row.detail].filter(Boolean).join(" — ");
            if (container.children[index] !== button) container.insertBefore(button, container.children[index] || null);
        }
        for (const stale of previous.values()) stale.remove();
        if (!rows.length) {
            const empty = document.createElement("p");
            empty.textContent = "No recent sessions. Start an agent in this workspace to see it here.";
            container.append(empty);
        }
    }

    function watch(id, enabled, pending) {
        const value = byId(id);
        value.textContent = enabled ? "ON" : "OFF";
        value.setAttribute("aria-checked", String(enabled));
        value.disabled = pending.includes(id);
    }

    window.addEventListener("message", ({ data }) => {
        if (!Array.isArray(data?.rows)) return;
        byId("version").textContent = "v" + data.version;
        if (byId("connection").textContent !== data.connection) byId("connection").textContent = data.connection;
        byId("connection").classList.toggle("connected", data.connected);
        const checking = data.pending.includes("check");
        const updatingHooks = data.pending.includes("hooks");
        const busy = checking || updatingHooks || data.pending.includes("install") || data.pending.includes("setup");
        byId("cli").textContent = data.cli?.label || "Checking…";
        const detail = checking ? "Checking versions…" : data.cli?.detail || "";
        if (byId("cli-detail").textContent !== detail) byId("cli-detail").textContent = detail;
        install.hidden = !data.cli?.action;
        install.textContent = data.cli?.action || "";
        install.disabled = check.disabled = setup.disabled = busy;
        check.textContent = checking ? "Checking…" : checkLabel;
        byId("discovery").hidden = !data.discoveryFailed;
        for (const row of hookRows) {
            const id = row.dataset.hooks;
            const hooks = data.hooks?.[id];
            row.hidden = !hooks;
            if (!hooks) continue;
            const status = row.querySelector(".hook-status");
            if (status.textContent !== hooks.label) status.textContent = hooks.label;
            const detail = row.querySelector(".hook-detail");
            detail.hidden = !hooks.detail;
            detail.textContent = hooks.detail || "";
            const command = row.querySelector(".hook-command");
            command.hidden = !hooks.command;
            command.textContent = hooks.command || "";
            const button = row.querySelector("button");
            button.parentElement.hidden = !hooks.action;
            button.textContent = hooks.action || "";
            button.setAttribute("aria-label", button.textContent + " · " + button.dataset.agentName);
            button.dataset.key = id + ":" + hooks.revision;
            button.disabled = busy || !hooks.action;
        }
        watch("editor", data.editor, data.pending);
        watch("terminal", data.terminal, data.pending);
        byId("paused").hidden = data.editor;
        const modes = data.rows.filter(row => !row.session);
        const disabledLabel = data.checkingAgents ? "Checking…" : data.discoveryFailed ? "Unavailable" : "Not detected";
        if (defaults.length !== modes.length || modes.some((row, i) => defaults.options[i].value !== row.key)) {
            defaults.replaceChildren(...modes.map(row => new Option(row.label, row.key)));
        }
        modes.forEach((row, i) => {
            const option = defaults.options[i];
            option.disabled = row.disabled;
            const label = row.disabled ? row.label + " · " + disabledLabel : row.label;
            if (option.text !== label) option.text = label;
        });
        defaults.value = data.defaultKey;
        defaults.disabled = data.pending.includes("default");
        byId("scope").textContent = data.inherited ? "Using default" : "Project override";
        const inherit = byId("inherit");
        inherit.hidden = data.inherited;
        const selected = defaults.selectedOptions[0];
        inherit.disabled = !selected || selected.disabled;
        inherit.textContent = selected ? "Use default (" + selected.text + ")" : "Use default";
        const sessions = data.rows.filter(row => row.session);
        const active = sessions.filter(row => row.active && !row.child && !row.disabled).length;
        byId("active").textContent = active ? active + " active" : "";
        renderRows(byId("modes"), modes, disabledLabel);
        renderRows(byId("sessions"), sessions, disabledLabel);
    });
    // The header owl looks at the pointer and blinks now and then.
    const owl = byId("owl");
    const still = matchMedia("(prefers-reduced-motion: reduce)");
    const eyes = Array.from(owl.querySelectorAll(".eye"), eye => ({
        eye, pupil: eye.querySelector(".pupil"), cx: +eye.dataset.cx, cy: +eye.dataset.cy, x: 0, y: 0, tx: 0, ty: 0
    }));
    let frame = 0, last = 0;
    const move = () => { if (!frame) frame = requestAnimationFrame(glide); };

    function glide(now) {
        frame = 0;
        // Ease by elapsed time so a throttled view still catches up quickly.
        const ease = still.matches ? 1 : 1 - Math.exp(-Math.min(last ? now - last : 16, 200) / 70);
        let moving = false;
        for (const e of eyes) {
            e.x += (e.tx - e.x) * ease;
            e.y += (e.ty - e.y) * ease;
            if (Math.hypot(e.tx - e.x, e.ty - e.y) > 0.01) moving = true;
            else { e.x = e.tx; e.y = e.ty; }
            e.pupil.setAttribute("transform", `translate(${e.x.toFixed(3)} ${e.y.toFixed(3)})`);
        }
        // Start the next glide from a fresh frame instead of the idle gap.
        last = moving ? now : 0;
        if (moving) move();
    }

    document.addEventListener("pointermove", ({ clientX, clientY }) => {
        const box = owl.getBoundingClientRect();
        const unit = box.width / 16;
        for (const e of eyes) {
            // Each eye aims on its own, so the owl goes cross-eyed up close.
            const dx = clientX - (box.left + e.cx * unit), dy = clientY - (box.top + e.cy * unit);
            const distance = Math.hypot(dx, dy) || 1;
            const reach = Math.min(1, distance / (4 * box.width));
            e.tx = dx / distance * reach;
            e.ty = dy / distance * reach * 0.8;
        }
        move();
    });
    document.documentElement.addEventListener("pointerleave", () => {
        for (const e of eyes) e.tx = e.ty = 0;
        move();
    });

    function blink() {
        if (!still.matches && !document.hidden) {
            for (const e of eyes) e.eye.setAttribute("transform", `translate(0 ${e.cy}) scale(1 0.12) translate(0 ${-e.cy})`);
            setTimeout(() => eyes.forEach(e => e.eye.removeAttribute("transform")), 130);
        }
        setTimeout(blink, 2500 + Math.random() * 4500);
    }
    setTimeout(blink, 1800);

    vscode.postMessage({ action: "ready", width: document.documentElement.clientWidth });
    // Catch installs outside the terminal while the panel stays visible.
    setInterval(() => { if (!document.hidden) vscode.postMessage({ action: "discover" }); }, 3000);
})();
