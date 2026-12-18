import * as vscode from "vscode";
import { execFile } from "node:child_process";
import { CodexClient } from "./codex-client";
import type { Root } from "./map-workspace";
import type { ScanUI } from "./map-scan-ui";

export type ScanStatus = "ready" | "required" | "unavailable";
type Agent = "codex" | "claude-code";
interface Plan {
    version: 1 | 2 | 3;
    guide?: string;
    maxRounds?: number;
    repositories?: number;
    contracts?: number;
    context?: Array<{ tool: string; file: string; evidence: unknown; root?: number }>;
    id: string;
    agents: Agent[];
    prompt: string;
    directories: number;
    clients: number;
    wrappers?: number;
    responsibilities?: number;
    apiChoices?: number;
    registrations?: number;
    containers?: number;
    technologies?: number;
    /** Requests of one review. Rust pages a large project instead of cutting it. */
    pages?: number;
    incremental?: boolean;
    effort?: boolean;
}

const agentName = { codex: "Codex", "claude-code": "Claude Code" };
const validModel = (id: string) => /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/.test(id);
const unavailable = "Check access to .owlr/project.json and update the Owlr CLI to a version with AI-Assisted Scan.";

type Report = (stage: string, current: number, total: number) => void;

// Rust sends all pages in one JSON string, plus up to 2 MiB of evidence per root.
// Allow for JSON escaping and the joint request, instructions and envelope.
const pagesPerRoot = 32;
const planBytesPerRoot = 2 * pagesPerRoot * (48 << 10) + (2 << 20);

export function runScanCommand(exe: string, root: string, args: string[], report?: Report): Promise<unknown> {
    return new Promise((resolve, reject) => {
        const count = Math.min(64, 1 + args.filter(arg => arg === "--peer").length);
        const preview = args[0] === "--assist-plan" || args[0] === "--workspace-plan";
        const maxBuffer = preview ? (1 << 20) + planBytesPerRoot * count : (512 << 10) + (256 << 10) * count;
        const timeout = args[0] === "--scan-status" ? 10000 : 240000 * count + (args[0].endsWith("assist") ? 4 * 3600000 : 0);
        const child = execFile(exe, ["map", root, ...args], { windowsHide: true, timeout, maxBuffer }, (error, stdout, stderr) => {
            const reason = stderr.replace(/^owlr-scan .*$/gm, "").trim().slice(-360);
            if (preview && error?.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER")
                return reject(new Error("Scan preview exceeds the size limit. Select fewer folders or exclude generated files."));
            if (error) return reject(new Error(reason || "Owlr CLI unavailable or timed out."));
            try { resolve(JSON.parse(stdout)); }
            catch { reject(new Error(unavailable)); }
        });
        let tail = "";
        if (report) child.stderr?.on("data", chunk => {
            const lines = (tail + chunk).split(/\r?\n/);
            tail = lines.pop()!.slice(-100);
            for (const line of lines) {
                const event = /^owlr-scan (inventory|contracts|agent|review|validate|save) (\d{1,2}) (\d{1,2})$/.exec(line);
                if (event) report(event[1], Number(event[2]), Number(event[3]));
            }
        });
    });
}

async function codexModels() {
    const client = await CodexClient.open();
    try {
        const { data } = await client.request<{ data: { id: string; model?: string; hidden?: boolean;
            supportedReasoningEfforts?: { reasoningEffort: string }[] }[] }>(
            "model/list", { limit: 100 });
        const models = new Map<string, string[]>();
        for (const m of data) {
            const id = m.model || m.id;
            if (id && !m.hidden && validModel(id)) models.set(id, m.supportedReasoningEfforts?.map(e => e.reasoningEffort) ?? []);
        }
        return models;
    } finally { client.close(); }
}

async function chooseModel(agent: Agent, ui: ScanUI) {
    const models = agent === "codex" ? await codexModels().catch(() => new Map<string, string[]>()) :
        new Map(["haiku", "sonnet", "opus", "claude-sonnet-4-6", "claude-opus-4-6", "claude-opus-4-7", "claude-opus-4-8"]
            .map(id => [id, [] as string[]]));
    const names = [...models.keys()];
    if (names.length) {
        const item = await ui.pick([
            ...names.map(id => ({ label: id, id })), { label: "Enter another model ID…", id: "" }
        ], { title: agentName[agent] + " · Choose a model", placeHolder: "Use a model available to your account" });
        if (!item) return;
        if (item.id) return { id: item.id, efforts: models.get(item.id) ?? [] };
    }
    const id = await ui.input({
        title: agentName[agent] + " · Enter a model ID",
        prompt: "Use an exact model ID supported by your installed CLI.",
        validateInput: value => validModel(value) ? undefined : "Enter a valid model ID."
    });
    if (id) return { id, efforts: models.get(id) ?? [] };
}

function checkPlan(plan: Plan, roots: number) {
    // Joint scans combine the first page of every repository in a single request.
    const maxPages = 1 + (pagesPerRoot - 1) * roots;
    if ((roots > 1 ? plan?.version !== 3 || plan.repositories !== roots ||
            !Number.isSafeInteger(plan.contracts) || plan.contracts! < 0 : plan?.version !== 1 && plan?.version !== 2)
        || !/^[a-f0-9]{64}$/.test(plan.id) || typeof plan.prompt !== "string" || !plan.prompt
        || (plan.version !== 1 && (!Number.isSafeInteger(plan.maxRounds) || plan.maxRounds! < 3 || plan.maxRounds! % 3 !== 0
            || plan.maxRounds! > 3 * maxPages || (plan.pages !== undefined && plan.maxRounds !== 3 * plan.pages)
            || typeof plan.guide !== "string" || !plan.guide
            || !Array.isArray(plan.context) || plan.context.length > roots * 8192 || !plan.context.every(item =>
                typeof item?.tool === "string" && typeof item.file === "string" && item.evidence != null
                && (roots === 1 ? item.root === undefined : Number.isInteger(item.root) && item.root! >= 0 && item.root! < roots))))
        || !Array.isArray(plan.agents) || ![plan.directories, plan.clients, plan.wrappers ?? 0,
            plan.responsibilities ?? 0, plan.apiChoices ?? 0, plan.registrations ?? 0, plan.containers ?? 0,
            plan.technologies ?? 0, plan.pages ?? 1]
            .every(count => Number.isSafeInteger(count) && count >= 0)) {
        throw Error(unavailable);
    }
}

function reviewItems(plan: Plan, roots: Root[]) {
    // Rust numbers evidence independently for each repository in a shared request.
    const next = roots.map(() => 0);
    return [
        { label: "Initial request", text: plan.prompt },
        { label: "Follow-up instructions", text: plan.guide! },
        ...plan.context!.map(entry => ({ label: (entry.root === undefined ? "" : roots[entry.root].name + " · ") +
            next[entry.root ?? 0]++ + " · " + entry.tool, description: entry.file, text: JSON.stringify(entry, null, 2) }))
    ];
}

/** Background paths can only ask for status. Only a user gesture calls choose(). */
export class ProjectScan {
    private readonly states = new Map<string, Promise<ScanStatus>>();
    private choosing = false;

    private readonly saving = new Set<string>();
    private readonly changes = new Map<string, () => void>();
    isSaving(root: string) { return this.saving.has(root); }
    deferChange(root: string, refresh: () => void) {
        if (!this.isSaving(root)) return false;
        this.changes.set(root, refresh);
        return true;
    }

    constructor(private readonly roots: () => Root[], private readonly run: (root: string, args: string[], report?: Report) => Promise<unknown>,
        private readonly complete: (root: string, assisted: boolean) => Promise<void>,
        private readonly open: () => ScanUI,
        private readonly display: (selected: Root[]) => Promise<void>) {}

    private owns(root: string) {
        return vscode.workspace.isTrusted && this.roots().some(r => r.id === root);
    }

    invalidate(root: string) { this.states.delete(root); }

    async status(root: string): Promise<ScanStatus> {
        if (!this.owns(root)) return "unavailable";
        let pending = this.states.get(root);
        if (!pending) {
            pending = this.run(root, ["--scan-status"]).then((result): ScanStatus => {
                const state = result as { version?: number; initialized?: boolean };
                if (state?.version !== 1 || typeof state.initialized !== "boolean") return "unavailable";
                return state.initialized ? "ready" : "required";
            }, () => "unavailable");
            this.states.set(root, pending);
        }
        const state = await pending;
        if (!this.owns(root)) return "unavailable";
        // A burst of create/change events can overtake a pending read.
        return this.states.get(root) === pending ? state : this.status(root);
    }

    /** `mode` comes from the map's scan menu. Without it, or when it does not apply, the dialog asks. */
    async choose(id?: string, mode?: "normal" | "changes" | "full") {
        if (!vscode.workspace.isTrusted || this.choosing) return;
        const ui = this.open();
        this.choosing = true;
        let ended = false;
        try {
            const roots = this.roots();
            if (!roots.length || (id && !this.owns(id))) return;
            const selected = roots.length === 1 ? roots : (await ui.pick([
                { label: "All repositories", description: roots.length + " folders · one joint analysis of callers and services", selected: roots },
                ...roots.map(root => ({ label: root.name, description: root.id === id ? "Current repository" : undefined, selected: [root] }))
            ], { title: "Scan Project · Choose scope", placeHolder: "Scan the workspace together or just one repository" }))?.selected;
            if (!selected?.length) return;
            const valid = () => ui.active && selected.every(r => this.owns(r.id));
            if (!valid()) return;
            const batch = selected.length > 1, root = selected[0];
            const title = batch ? selected.length + " repositories" : root.name;
            ui.progress("Checking scan status", title);
            const pending: string[] = [];
            for (const r of selected) {
                this.invalidate(r.id);
                const status = await this.status(r.id);
                if (!valid()) return;
                if (status === "unavailable") throw Error(r.name + " · " + unavailable);
                if (status === "required") pending.push(r.name);
            }
            const finish = async (assisted: boolean) => {
                for (const r of selected) this.saving.add(r.id);
                for (let i = 0; i < selected.length; i += 2) {
                    if (!valid()) return;
                    const pair = selected.slice(i, i + 2);
                    ui.progress("Building snapshots · " + pair.map(r => r.name).join(" + "), title, "Local scan");
                    const results = await Promise.allSettled(pair.map(async r => {
                        await this.complete(r.id, assisted);
                        this.changes.delete(r.id);
                    }));
                    const failure = results.find(r => r.status === "rejected");
                    if (failure) throw failure.reason;
                }
                if (!valid()) return;
                ui.progress(batch ? "Matching workspace calls and handlers" : "Drawing architecture", title);
                await this.display(selected);
                ended = true;
                ui.end("done", "Scan complete", title + " · " + (assisted ? "Hints updated. Future scans run locally." : "Local analysis only."));
            };
            let incremental = false;
            // A first scan always needs the assisted setup. A batch has no incremental scan.
            const preset = pending.length || (batch && mode === "changes") ? undefined : mode;
            if (preset === "normal") return await finish(false);
            if (preset) incremental = preset === "changes";
            else if (!pending.length) {
                const kind = await ui.pick([
                    { label: "Normal Scan", description: "Local analysis with saved decisions", ai: false, incremental: false },
                    ...(batch ? [] : [{ label: "AI-Assisted Scan of changes…",
                        description: "Review only what the saved decisions do not cover", ai: true, incremental: true }]),
                    { label: "Full AI-Assisted Scan…", description: "Review everything and replace assisted hints", ai: true, incremental: false }
                ], { title: "Scan Project · " + title });
                if (!kind || !valid()) return;
                if (!kind.ai) return await finish(false);
                incremental = kind.incremental;
            }
            const scope = incremental ? ["--incremental"] : [];
            const peers = selected.slice(1).flatMap(r => ["--peer", r.id]);
            const report: Report = (stage, current, total) => {
                const end = Math.min(total, current + Number(stage === "inventory" || stage === "validate"));
                const name = selected.slice(current - 1, end).map(r => r.name).join(" + ");
                if (stage === "agent" || stage === "review") {
                    ui.progress((stage === "agent" ? "Waiting for agent" : "Checking answers") + " · round " + current,
                        "Up to " + total + " rounds for " + title + (batch ? " · Joint workspace analysis" : ""), "AI-assisted scan");
                } else if (stage === "contracts") ui.progress("Matching calls and handlers", title);
                else ui.progress((stage === "validate" ? "Rechecking evidence" : stage === "save" ? "Saving hints" : "Reading declarations")
                    + " · " + name, (end === current ? current : current + "–" + end) + " / " + total + (total === 1 ? " repository" : " repositories"));
            };
            ui.progress("Preparing local evidence", title);
            const plan = await this.run(root.id, [batch ? "--workspace-plan" : "--assist-plan", ...peers, ...scope], report) as Plan;
            if (!valid()) return;
            checkPlan(plan, selected.length);
            const agents = plan.agents.filter(agent => agent === "codex" || agent === "claude-code");
            if (!agents.length) throw Error("AI-Assisted Scan requires a supported Codex or Claude Code CLI. Install it and sign in first.");
            const choice = await ui.pick(agents.map(agent => ({ label: agentName[agent], agent })), {
                title: (pending.length ? "First scan · " : "") + "AI-Assisted Scan · " + title,
                placeHolder: "Choose an agent. You will review the request before it runs."
            });
            if (!choice || !valid()) return;
            ui.progress("Loading available models", choice.label);
            const picked = await chooseModel(choice.agent, ui);
            if (!picked || !validModel(picked.id) || !valid()) return;
            const model = picked.id;
            let levels = plan.effort ? picked.efforts : [];
            if (plan.effort && choice.agent === "claude-code" && model.startsWith("claude-")) {
                ui.progress("Checking reasoning options", model);
                const info = await this.run(root.id, ["--assist-efforts", "--agent", choice.agent, "--model", model])
                    .catch(() => undefined) as { efforts?: string[] } | undefined;
                if (Array.isArray(info?.efforts)) levels = info.efforts;
            }
            const supported = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"].filter(l => levels.includes(l));
            let effort = "";
            if (supported.length) {
                const level = await ui.pick([{ label: "Model default", id: "" },
                    ...supported.map(id => ({ label: id, id }))], {
                    title: model + " · Reasoning effort", placeHolder: "Higher effort may take longer and cost more."
                });
                if (!level || !valid()) return;
                effort = level.id;
            }
            const { directories, responsibilities = 0, clients, wrappers = 0, apiChoices, registrations, containers,
                technologies = 0, maxRounds = 3, pages = 1 } = plan;
            const start = "Start AI-Assisted Scan", review = "Review input";
            for (;;) {
                const action = await ui.message(
                    "Scan " + title + " with " + choice.label + " (" + model + (effort ? " · " + effort : "") + ")?",
                    [
                        ...(batch ? [
                            selected.map(r => r.name).join(" · "),
                            ...(pending.length ? ["First setup required for " + pending.join(", ") + "."] : []),
                            "One joint request with indexed repositories and " + plan.contracts + " possible HTTP contracts. All configurations are validated before saving."
                        ] : []),
                        ...(plan.version !== 1 ? [
                            "Up to " + maxRounds + " requests in total" + (pages > 1 ? " (" + pages + " parts, so nothing is left out)" : "")
                            + " can use a substantial number of tokens and incur charges. The selected provider may receive filtered README and architecture excerpts, dependency names, code structure and counts of unresolved cases. Review input to inspect the available context.",
                        ] : []),
                        directories + " directories · " + technologies + " technologies and route styles to verify · " + responsibilities + " areas · "
                            + clients + " clients · " + wrappers + " HTTP wrappers.",
                        ...(apiChoices ? [apiChoices + " API choices for source roots, possible access checks and functional areas. Review includes relative paths and local function names."] : []),
                        ...(registrations ? [registrations + " registration " + (registrations === 1 ? "helper" : "helpers") +
                            " to review. Owlr shares the kind, file, name and use count of each helper. Future scans recheck the code locally."] : []),
                        ...(containers ? [containers + (containers === 1 ? " container" : " containers") +
                            " without a build that shows the application inside. Owlr shares the file, service name and image name of each one."] : []),
                        "The agent may send relative paths, technologies, language and file counts, local classification signals, function and receiver names, call signatures and counts to its provider. Your account may be charged.",
                        incremental ? "Owlr adds the answers to the assisted hints in .owlr/project.json and keeps every other decision and your manual settings."
                            : "A thorough first scan can take time and use more tokens. Owlr replaces assisted hints in .owlr/project.json and keeps your manual settings.",
                        "Normal and automatic scans apply the saved decisions locally, so new files under a confirmed framework appear without AI. When a scan finds something those decisions do not cover, the Project view lists it and you can review only those changes."
                    ].join("\n\n"), start, review);
                if (!valid()) return;
                if (action === start) break;
                if (action !== review) return;
                let preview = { label: "Exact input to the agent", text: plan.prompt };
                if (plan.version !== 1) {
                    const item = await ui.pick(reviewItems(plan, selected), {
                        title: "Review possible agent input · " + title,
                        placeHolder: "Follow-ups include selected evidence, related choices and local scan counts." });
                    if (!item || !valid()) return;
                    preview = item;
                }
                const back = await ui.message(preview.label, preview.text, "Back to confirmation");
                if (!back || !valid()) return;
            }
            for (const r of selected) this.saving.add(r.id);
            ui.progress("Rechecking the approved inventory", title);
            const result = await this.run(root.id, [batch ? "--workspace-assist" : "--assist", ...peers, ...scope,
                "--agent", choice.agent, "--model", model, ...(effort ? ["--effort", effort] : []), "--plan-id", plan.id], report
            ) as { version?: number; initialized?: boolean; repositories?: number };
            if (result?.version !== 1 || result.initialized !== true || (batch && result.repositories !== selected.length))
                throw Error("AI setup did not complete.");
            for (const r of selected) this.invalidate(r.id);
            if (valid()) await finish(true);
        } catch (error) {
            ended = true;
            ui.end("error", "Scan stopped", error instanceof Error ? error.message : "Scan unavailable.");
        } finally {
            if (!ended) ui.end("close");
            this.saving.clear();
            this.choosing = false;
            // A failed or interrupted multi-folder save can still change
            // one configuration. Catch it up without rerunning the agent.
            for (const [root, refresh] of this.changes) if (this.owns(root)) refresh();
            this.changes.clear();
        }
    }
}
