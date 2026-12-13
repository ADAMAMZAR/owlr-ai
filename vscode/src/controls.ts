import * as vscode from "vscode";
import { randomBytes } from "node:crypto";
import { unwatchFile, watchFile } from "node:fs";
import * as path from "node:path";
import { CodexConnection } from "./codex-client";
import { codexHome, enableHooks, inspectHooks } from "./codex-hooks";
import { enableAgentHooks, hookNames, HookStatus, inspectAgentHooks, Provider, providers, settingsFiles } from "./agent-hooks";
import { bundledCli, installedCli, resolveCli } from "./cli";
import { CliStatus, discoverAgents, inspectCli } from "./cli-status";
import { FollowTarget, names, sameTarget } from "./follow";
import { watchSetting } from "./watch";
import type { OwlStatus } from "./startup";

type Choice = vscode.QuickPickItem & { target?: FollowTarget };
type State = {
    connected: number; folders: number; editor: boolean; current: FollowTarget; name: string;
    starting: boolean; defaultTarget: FollowTarget; inherited: boolean;
};

const showControls = "owlr.showControls";
export const toggleControls = "owlr.toggleControls";
const cliActions = ["install", "setup", "check", "hooks"];
const actions = new Map([
    ["setup", "owlr.setup"], ["install", "owlr.installCli"], ["map", "owlr.showMap"],
    ["settings", "workbench.action.openSettings"]
]);

// The same owl as media/owl.svg, inline so controls.js can move the pupils
// towards the pointer and blink. Each eye is a group the script scales for a blink.
const owlEye = (cx: number, iris: string) => `<g class="eye" data-cx="${cx}" data-cy="7.05">
<circle cx="${cx}" cy="7.05" r="2.35" fill="${iris}"/>
<g class="pupil"><circle cx="${cx}" cy="7.2" r="1.1" fill="#161821"/><circle cx="${cx + 0.45}" cy="6.75" r="0.38" fill="#fff"/></g></g>`;
const owlMarkup = `<svg id="owl" viewBox="0 0 16 16" width="34" height="34" aria-hidden="true">
<path fill="#8b91a6" d="M1.3 0.9 L5.1 3.5 Q6.9 3.7 8 5 Q9.1 3.7 10.9 3.5 L14.7 0.9 L14.1 5.8 Q15.3 8.6 14.6 11.4 Q13.4 15.4 8 15.6 Q2.6 15.4 1.4 11.4 Q0.7 8.6 1.9 5.8 Z"/>
<g fill="#2a2d3a"><path d="M2.3 10.2 Q2.4 13 4.4 14.8 Q3.4 12.6 3.4 10 Z"/><path d="M13.7 10.2 Q13.6 13 11.6 14.8 Q12.6 12.6 12.6 10 Z"/></g>
${owlEye(5, "#ff9957")}${owlEye(11, "#62adff")}
<path fill="#ffbf77" d="M7.1 9.5 L8 11.4 L8.9 9.5 Z"/></svg>`;

// Stable keys keep a click on a session from selecting a different row after a refresh.
export function targetKey(target: FollowTarget) {
    return Buffer.from(JSON.stringify(target)).toString("base64url");
}

// Custom agents register through their own hooks and have no known executable.
function available(target: FollowTarget, agents?: ReadonlySet<string>) {
    return typeof target === "string" || !Object.hasOwn(names, target.agent) || !!agents?.has(target.agent)
        || (target.agent === "gemini" && !!agents?.has("antigravity"));
}

export function controlRows(choices: Choice[], current: FollowTarget, agents?: ReadonlySet<string>) {
    return choices.flatMap(({ target, label, description }) => {
        if (!target) return [];
        const session = typeof target === "object" && !!target.session;
        return [{
            key: targetKey(target), selected: sameTarget(target, current), disabled: !available(target, agents),
            label: label.replace(/^(?:\s*\$\([\w-]+\) )+/, ""),
            detail: description?.replace(/^Current(?: · |$)/, ""),
            session, child: session && !!target.subagent, active: /^(?:\s*\$\(arrow-small-right\) )?\$\(circle-filled\)/.test(label),
            agent: typeof target === "object" ? target.agent : undefined
        }];
    });
}

// The panel's preferred width in CSS pixels when it opens a new split.
export const panelWidth = 360;

// The webview reports its width in the new, evenly split group, so the two
// groups together span about twice that. Editor layout sizes are proportions.
export async function narrowPanel(width: unknown) {
    if (typeof width !== "number" || !(width > panelWidth + 40)) return;
    await vscode.commands.executeCommand("vscode.setEditorLayout",
        { orientation: 0, groups: [{ size: 2 * width - panelWidth }, { size: panelWidth }] });
}

function connection(state: State) {
    if (state.starting) return "Connecting…";
    if (!state.folders) return "No folder open";
    if (!state.connected) return "Listener unavailable";
    return state.folders === 1 ? "Connected" : `${state.connected}/${state.folders} folders connected`;
}

export class Controls {
    private view?: vscode.WebviewPanel;
    private sourceGroup?: vscode.TabGroup;
    private state?: State;
    private cli?: CliStatus;
    private checkId = 0;
    private agents?: ReadonlySet<string>;
    private readonly codex = new CodexConnection();
    private readonly hooks = new Map<Provider, HookStatus>();
    private hookCheck = 0;
    private scanning?: Promise<void>;
    private discoveryFailed = false;
    private terminal = true;
    private readonly version: string;
    private readonly terminalWatch: ReturnType<typeof watchSetting>;
    private readonly pending = new Set<string>();

    constructor(private context: vscode.ExtensionContext, private choices: () => Choice[],
        private select: (target: FollowTarget | undefined) => Promise<void>, private status: OwlStatus,
        private setEditorWatch: (enabled: boolean) => Promise<void>) {
        this.version = context.extension.packageJSON.version;
        this.terminalWatch = watchSetting("terminal", enabled => { this.terminal = enabled; this.render(); });
        context.subscriptions.push(this.codex, this.terminalWatch, { dispose: () => this.view?.dispose() },
            vscode.commands.registerCommand(showControls, () => this.show()),
            vscode.commands.registerCommand(toggleControls, () => this.toggle()));
        void this.checkCli();
    }

    async checkCli() {
        const id = ++this.checkId;
        const cli = await inspectCli(this.context.extensionPath);
        if (id !== this.checkId) return;
        this.cli = cli;
        this.render();
    }

    private roots() {
        return (vscode.workspace.workspaceFolders ?? []).filter(f => f.uri.scheme === "file").map(f => f.uri.fsPath);
    }

    private async checkHooks() {
        if (!this.view?.visible) return;
        const id = ++this.hookCheck;
        await Promise.all(providers.filter(agent => this.agents?.has(agent)).map(async agent => {
            const hooks = agent === "codex" ? await inspectHooks(this.codex, this.roots()) : await inspectAgentHooks(agent);
            if (id !== this.hookCheck) return;
            this.hooks.set(agent, hooks);
            this.send();
        }));
    }

    private scanAgents(refreshHooks = false) {
        if (!this.view?.visible) return;
        this.scanning ??= discoverAgents(this.context.extensionPath).then(agents => {
            const changed = providers.some(agent => !!this.agents?.has(agent) !== !!agents?.has(agent));
            this.agents = agents;
            for (const agent of providers) if (!agents?.has(agent)) this.hooks.delete(agent);
            this.discoveryFailed = !agents;
            this.send();
            if (changed || refreshHooks) return this.checkHooks();
        }).finally(() => { this.scanning = undefined; });
        return this.scanning;
    }

    private refreshPanel() {
        if (this.view?.visible) return Promise.all([this.checkCli(), this.scanAgents(true)]);
    }

    private choice(key: unknown) {
        return this.choices().find(row => row.target && targetKey(row.target) === key && available(row.target, this.agents))?.target;
    }

    private followKey(key: unknown) {
        const target = this.choice(key);
        if (target) return this.select(target);
    }

    private async handleAction(action: unknown, key: unknown, enabled: unknown) {
        if (typeof action !== "string" || this.pending.has(action)) return;
        if (cliActions.includes(action) && cliActions.some(a => this.pending.has(a))) return;
        if (action !== "follow" && action !== "inherit") this.pending.add(action);
        try {
            if (action === "follow") return await this.followKey(key);
            if (action === "inherit" && this.state && available(this.state.defaultTarget, this.agents)) return await this.select(undefined);
            if (action === "check") {
                this.send();
                return await this.refreshPanel();
            }
            if (action === "hooks") {
                if (!this.view?.visible || !vscode.workspace.isTrusted || typeof key !== "string") return;
                const agent = providers.find(id => this.agents?.has(id) && key === id + ":" + this.hooks.get(id)?.revision);
                const status = agent && this.hooks.get(agent);
                if (!agent || !status?.action || !status.revision) return;
                this.send();
                try {
                    if (agent === "codex") await enableHooks(this.codex, this.roots(), status.revision);
                    else await enableAgentHooks(agent, status.revision);
                }
                finally { await this.checkHooks(); }
                return;
            }
            if (action === "default") {
                this.send();
                const target = this.choice(key);
                if (!target || (typeof target === "object" && (target.session || target.subagent))) return;
                const value = typeof target === "string" ? target : "agent:" + target.agent;
                return await vscode.workspace.getConfiguration("owlr").update("defaultFollow", value, vscode.ConfigurationTarget.Global);
            }
            if (action === "editor" || action === "terminal") {
                if (typeof enabled !== "boolean") return;
                this.send();
                if (action === "editor") return await this.setEditorWatch(enabled);
                return await this.terminalWatch.set(resolveCli(this.context.extensionPath), enabled);
            }
            const command = actions.get(action);
            if (!command || (action === "install" && !this.cliStatus()?.action)) return;
            if (action === "settings") return await vscode.commands.executeCommand(command, "@ext:JJordan0C.owlr");
            this.send();
            return await vscode.commands.executeCommand(command);
        } catch (error) {
            void vscode.window.showErrorMessage(`Owlr AI: ${error instanceof Error ? error.message : String(error)}`);
        } finally {
            this.pending.delete(action);
            this.send();
        }
    }

    update(state: State) {
        this.state = state;
        this.render();
    }

    private render() {
        const s = this.state;
        if (!s) return;
        if (!s.starting && this.cli) this.status.ready(s.name);
        this.send();
    }

    private cliStatus() {
        // Development builds can share the previous version number until the release PR.
        if (this.cli?.canReinstall && [...this.hooks.values()].some(h => h.needsUpdate)) {
            return { ...this.cli, detail: "Hook controls require the bundled CLI.", action: "Reinstall CLI" };
        }
        return this.cli;
    }

    private send() {
        const s = this.state;
        if (!this.view?.visible || !s) return;
        void this.view.webview.postMessage({
            version: this.version, cli: this.cliStatus(), connection: connection(s), connected: !!s.connected,
            editor: s.editor, terminal: this.terminal, discoveryFailed: this.discoveryFailed,
            checkingAgents: !this.agents && !this.discoveryFailed,
            hooks: Object.fromEntries(providers.filter(id => this.agents?.has(id))
                .map(id => [id, this.hooks.get(id) ?? { label: "Checking…" }])),
            defaultKey: targetKey(s.defaultTarget), inherited: s.inherited, pending: [...this.pending],
            rows: controlRows(this.choices(), s.current, this.agents)
        });
    }

    // The status item opens the panel and a second click closes it. A panel
    // hidden behind another tab is brought forward instead of closed.
    private toggle() {
        if (this.view?.visible) this.view.dispose();
        else this.show();
    }

    // preserveFocus alone still opens the document in the focused webview's group.
    // Resolve the group at each reveal because VS Code renumbers columns on moves.
    get editorColumn(): vscode.ViewColumn | undefined {
        if (!this.view) return;
        const { activeTabGroup, all } = vscode.window.tabGroups;
        const panel = this.view.viewColumn ?? (this.view.active ? activeTabGroup.viewColumn : undefined);
        if (activeTabGroup.viewColumn !== panel) return activeTabGroup.viewColumn;
        const others = all.filter(group => group.viewColumn !== panel);
        return (others.find(group => group === this.sourceGroup) ?? others[0])?.viewColumn
            ?? vscode.ViewColumn.Beside;
    }

    private show() {
        if (this.view) {
            this.view.reveal(this.view.viewColumn);
            this.send();
            return;
        }
        const media = vscode.Uri.joinPath(this.context.extensionUri, "media");
        const groups = () => vscode.window.tabGroups?.all.length ?? 0;
        const before = groups();
        this.sourceGroup = vscode.window.tabGroups?.activeTabGroup;
        const view = vscode.window.createWebviewPanel("owlr.controls", "Owlr AI",
            { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
            { enableScripts: true, localResourceRoots: [media] });
        this.view = view;
        // Opening beside a single editor splits the window in half. Narrow
        // only that split, once, and leave any layout the user arranged alone.
        // The group count reaches the extension later, so check it on "ready".
        let narrow = before === 1;
        view.iconPath = vscode.Uri.joinPath(media, "owl.svg");
        const web = view.webview;
        const asset = (file: string) => web.asWebviewUri(vscode.Uri.joinPath(media, file));
        const nonce = randomBytes(16).toString("hex");
        const receive = web.onDidReceiveMessage(message => {
            if (message?.action === "ready") {
                if (narrow) {
                    narrow = false;
                    if (groups() === 2 && view.viewColumn === vscode.ViewColumn.Two) void narrowPanel(message.width);
                }
                this.send();
                return this.refreshPanel();
            }
            if (message?.action === "discover") return this.scanAgents();
            return this.handleAction(message?.action, message?.key, message?.enabled);
        });
        const visibility = view.onDidChangeViewState(() => {
            if (view.visible) void this.refreshPanel();
        });
        const focus = vscode.window.onDidChangeWindowState(state => {
            if (state.focused) void this.refreshPanel();
        });
        const terminal = vscode.window.onDidEndTerminalShellExecution(() => { void this.scanAgents(); });
        // A global install may also be replaced atomically by another window or Cargo.
        const installed = installedCli();
        const refreshHooks = () => { if (!this.pending.has("hooks")) void this.checkHooks(); };
        const changed = () => { if (view.visible) { void this.checkCli(); refreshHooks(); } };
        watchFile(installed, { interval: 1000, persistent: false }, changed);
        const configs = ["config.toml", "hooks.json"].map(file => path.join(codexHome, file)).concat(settingsFiles);
        for (const file of configs) watchFile(file, { interval: 1000, persistent: false }, refreshHooks);
        const folders = vscode.workspace.onDidChangeWorkspaceFolders(refreshHooks);
        view.onDidDispose(() => {
            this.hookCheck++;
            this.hooks.clear();
            folders.dispose();
            for (const file of configs) unwatchFile(file, refreshHooks);
            unwatchFile(installed, changed);
            receive.dispose();
            visibility.dispose();
            focus.dispose();
            terminal.dispose();
            if (this.view === view) {
                this.view = undefined;
                this.sourceGroup = undefined;
            }
        });
        web.html = `<!doctype html><html lang="en"><head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${web.cspSource}; style-src ${web.cspSource}; script-src 'nonce-${nonce}'">
<link rel="stylesheet" href="${asset("controls.css")}"></head><body>
<main>
<header>${owlMarkup}
<h1>Owlr AI</h1><span id="version"></span></header>
<div id="connection" role="status"></div>
<dl><dt>CLI</dt><dd id="cli">Checking…</dd></dl>
<div id="cli-detail" role="status"></div>
<div class="cli-actions">
<button data-action="install" hidden>Install CLI Globally</button>
<button data-action="check">${bundledCli(this.context.extensionPath) ? "Check for Updates" : "Check CLI"}</button>
</div>
<section><h2>All projects</h2>
<div class="setting"><label for="default">Default follow</label><select id="default" disabled></select></div>
<div class="setting"><span id="editor-label">Editor watch</span><button role="switch" aria-checked="false" aria-labelledby="editor-label" id="editor" data-action="editor" disabled></button></div>
<div class="setting"><span id="terminal-label">Terminal watch</span><button role="switch" aria-checked="false" aria-labelledby="terminal-label" id="terminal" data-action="terminal" disabled></button></div>
${providers.map(id => `<div data-hooks="${id}" hidden>
<div class="setting">${hookNames[id]} hooks<span class="hook-status" role="status"></span></div>
<p class="hook-detail" hidden></p>
<code class="hook-command" hidden></code>
<div class="cli-actions" hidden><button data-action="hooks" data-agent-name="${hookNames[id]}"></button></div>
</div>`).join("")}
</section>
<section><h2>This project <span id="scope"></span></h2>
<p id="discovery" hidden>Agent detection unavailable. Check that the CLI supports <code>owlr agents --json</code>.</p>
<button id="inherit" data-action="inherit" hidden>Use default</button>
<p id="paused" hidden>Editor watch is off. Your follow choice is saved.</p>
<div id="modes"></div></section>
<section><h2>Sessions <span id="active"></span></h2><div id="sessions"></div></section>
<nav aria-label="Owlr tools">
<button data-action="setup"><svg viewBox="0 0 24 24"><path d="M12 14H5a3 3 0 0 0-3 3v3M16 17h6m-3-3v6"/><circle cx="9" cy="7" r="4"/></svg>Set Up Agents</button>
<button data-action="map"><svg viewBox="0 0 24 24"><path d="m3 6 6-3 6 3 6-3v15l-6 3-6-3-6 3zM9 3v15m6-12v15"/></svg>Project Map</button>
<button data-action="settings"><svg viewBox="0 0 24 24"><path d="M3 7h3m5 0h10M3 17h10m5 0h3"/><circle cx="8.5" cy="7" r="2.5"/><circle cx="15.5" cy="17" r="2.5"/></svg>Settings</button>
</nav></main>
<script nonce="${nonce}" src="${asset("controls.js")}"></script></body></html>`;
    }
}
