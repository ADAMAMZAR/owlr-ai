// All content, including code excerpts, is plain text. Choices refer to the current host step.
window.createMapScan = function (send) {
    const panel = document.getElementById("scan-dialog");
    if (!panel) return;
    const resume = document.getElementById("scan-resume");
    const loading = document.getElementById("map-loading");
    let timer, answer, prior, minimized = false;
    resume.addEventListener("click", () => {
        minimized = false;
        resume.hidden = true;
        panel.showModal();
    });
    const add = (parent, tag, text = "", className = "") => {
        const node = document.createElement(tag);
        node.textContent = text;
        node.className = className;
        parent.appendChild(node);
        return node;
    };
    function close() {
        clearInterval(timer);
        minimized = false;
        resume.hidden = true;
        if (panel.open) panel.close();
        panel.replaceChildren();
        prior?.focus();
        prior = undefined;
    }
    panel.addEventListener("keydown", event => event.stopPropagation());
    panel.addEventListener("cancel", event => {
        event.preventDefault();
        answer?.({});
    });
    window.addEventListener("message", ({ data: step }) => {
        if (step?.type === "mapLoading") {
            loading.hidden = !step.label;
            loading.textContent = step.label;
            return;
        }
        if (step?.type !== "scanStep") return;
        clearInterval(timer);
        const { serial, kind } = step;
        if (kind === "close") return close();
        if (!panel.open && !minimized) prior = document.activeElement;
        panel.replaceChildren();
        panel.dataset.kind = kind;
        const ended = kind === "error" || kind === "done";
        const running = kind === "running";
        let sent = false;
        const hide = () => {
            minimized = true;
            resume.hidden = false;
            panel.close();
            resume.focus();
        };
        const reply = running ? hide : ended ? close : payload => {
            if (sent) return;
            sent = true;
            send({ type: "scanAnswer", serial, ...payload });
        };
        answer = reply;
        function button(parent, label, onClick, cls = "") {
            const b = add(parent, "button", label, cls);
            b.type = "button";
            b.addEventListener("click", onClick);
            return b;
        }
        const top = add(panel, "div", "", "scan-top");
        add(top, "span", "Owlr  /  Project Map");
        add(top, "span", step.phase || ({ choice: "Setup", input: "Model", review: "Confirmation",
            preview: "Input preview", done: "Complete", error: "Attention" })[kind]);
        const title = add(panel, "h2", step.title);
        title.id = "scan-title";
        title.tabIndex = -1;
        title.setAttribute("aria-live", "polite");
        const body = add(panel, "div", "", "scan-body");
        if (step.detail) add(body, kind === "preview" ? "pre" : "p", step.detail);
        const actions = add(panel, "div", "", "scan-actions");
        let focus;
        if (running) {
            for (const previous of step.history) add(body, "div", "✓  " + previous, "scan-previous");
            const progress = add(body, "div", "", "scan-progress");
            add(progress, "span", step.title);
            const elapsed = add(progress, "time");
            const tick = () => {
                const seconds = Math.max(0, Math.floor((Date.now() - step.started) / 1000));
                elapsed.textContent = Math.floor(seconds / 60) + "m " + String(seconds % 60).padStart(2, "0") + "s";
                resume.textContent = step.title + " · " + elapsed.textContent;
            };
            tick();
            timer = setInterval(tick, 1000);
            if (step.cancellable) button(actions, "Cancel scan", () => {
                if (sent) return;
                sent = true;
                send({ type: "scanAnswer", serial, index: 0 });
            });
            button(actions, "Keep working", hide);
        } else if (ended) {
            focus = button(actions, step.buttons?.[0] ?? (kind === "done" ? "View map" : "Close"), close, "scan-primary");
        } else {
            button(actions, "Cancel", () => reply({}));
            if (kind === "choice") {
                const search = step.items.length > 8 ? add(body, "input") : undefined;
                const list = add(body, "div", "", "scan-choices");
                const choices = step.items.map((item, index) => {
                    const b = button(list, "", () => { if (!item.disabled) reply({ index }); }, "scan-choice");
                    b.disabled = !!item.disabled;
                    add(b, "span", item.label);
                    if (item.description) add(b, "small", item.description);
                    return { b, text: (item.label + " " + (item.description || "")).toLowerCase() };
                });
                focus = search ?? choices.find(({ b }) => !b.disabled)?.b;
                if (search) {
                    search.type = "search";
                    search.placeholder = "Filter choices";
                    search.setAttribute("aria-label", search.placeholder);
                    const empty = add(body, "p", "No matches");
                    empty.hidden = true;
                    search.addEventListener("input", () => {
                        const term = search.value.trim().toLowerCase();
                        for (const { b, text } of choices) b.hidden = !text.includes(term);
                        empty.hidden = choices.some(({ b }) => !b.hidden);
                    });
                }
            } else if (kind === "input") {
                focus = add(body, "input");
                focus.maxLength = 128;
                focus.setAttribute("aria-label", "Model ID");
                focus.placeholder = "Model ID";
                const submit = () => reply({ value: focus.value.trim() });
                focus.addEventListener("keydown", e => { if (e.key === "Enter") submit(); });
                button(actions, "Continue", submit, "scan-primary");
            } else {
                for (const [index, label] of [...step.buttons.entries()].reverse()) {
                    const b = button(actions, label, () => reply({ index }), index === 0 ? "scan-primary" : "");
                    focus ??= b;
                }
            }
        }
        if (minimized && running) return;
        if (minimized && ended) {
            clearInterval(timer);
            resume.textContent = step.title + " · View details";
            return;
        }
        minimized = false;
        resume.hidden = true;
        if (!panel.open) panel.showModal();
        (focus ?? title).focus({ preventScroll: true });
        body.scrollTop = 0;
    });
};
