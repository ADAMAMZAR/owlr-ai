import { randomBytes } from "node:crypto";
import * as path from "node:path";
import * as vscode from "vscode";
import { layout, Location, MapModel, nodesForFile, Scene, View, VIEWS } from "./map-layout";
import { defaultCanvas, MapExplorer } from "./map-explorer";
import { dataScene } from "./map-documents";
import { catalog } from "./map-catalog";
import { apiMap } from "./map-api";
import { availableViews, commandScene, projectDescription } from "./map-profiles";
import { cleanupReport } from "./map-cleanup";
import { CrossLink, WorkspaceOverview, workspaceId } from "./map-workspace";
import { isInside, workspaceFile } from "./workspace";
import type { ScanStatus } from "./map-scan";
import type { ScanHistory } from "./map-scan-history";
import { ScanUI } from "./map-scan-ui";
import type { ImpactLog } from "./map-impact";
import { agentName } from "./map-marks";
import { gitMode, gitReport, readChanges, deletedSource, Changes } from "./map-git";
import { searchMap, searchPage } from "./map-search";

/** Scan modes that the webview may ask for. Anything else opens the chooser. */
export type ScanMode = "normal" | "changes" | "full" | "reset";
const scanModes: readonly ScanMode[] = ["normal", "changes", "full", "reset"];
const bounded = (value: unknown, fallback: number, max: number) =>
    typeof value === "number" && Number.isSafeInteger(value) ? Math.min(max, Math.max(0, value)) : fallback;

const LABELS: Record<View, string> = { architecture: "Architecture", structure: "Structure", data: "Data", pages: "Pages", api: "API", commands: "Commands" };

// Beside is relative to the active editor. Reusing the actual tab group also
// covers inactive tabs, which are missing from visibleTextEditors.
const opening = new Map<string, Promise<void>>();
export function openMapFile(uri: vscode.Uri, selection?: vscode.Range): Promise<void> {
    const key = (u: vscode.Uri) => u.scheme === "file" && process.platform === "win32"
        ? u.fsPath.toLowerCase() : u.toString();
    const id = key(uri);
    const pending = opening.get(id);
    const next = (async () => {
        await pending?.catch(() => undefined);
        // A copy behind the map stays there: the map must remain on screen.
        const map = MapPanel.current?.column;
        const group = vscode.window.tabGroups?.all.find(group => group.viewColumn !== map && group.tabs.some(tab =>
            tab.input instanceof vscode.TabInputText && key(tab.input.uri) === id));
        const existing = group?.viewColumn ?? vscode.window.visibleTextEditors?.find(editor =>
            key(editor.document.uri) === id)?.viewColumn;
        // After the first source jump, Beside would split the source group again.
        const column = existing ?? (selection ? MapPanel.current?.fileColumn() : undefined);
        await vscode.window.showTextDocument(uri, {
            preview: true, viewColumn: column ?? vscode.ViewColumn.Beside, selection
        });
    })().finally(() => { if (opening.get(id) === next) opening.delete(id); });
    opening.set(id, next);
    return next;
}

/** Where the panel gets its snapshots, implemented by the extension. */
export interface MapSource {
    preferences?: Pick<vscode.Memento, "get" | "update">;
    scanHistory?: ScanHistory;
    impacts?: ImpactLog;
    matchedCommit?(id: string): string | undefined;
    status?(root: string): Promise<ScanStatus>;
    scan?(root?: string, mode?: ScanMode): Promise<void>;
    workspace?(models: (MapModel | undefined)[]): Promise<CrossLink[]>;
    present?(root: string, model?: MapModel): void;
    roots(): { id: string; name: string }[];
    /** A manual scan may reuse the current model of this root until Refresh. */
    current(root: string, displayed?: MapModel, passive?: boolean): Promise<MapModel | undefined>;
    /** A stored snapshot, by id. */
    snapshot(root: string, id: string): Promise<MapModel | undefined>;
    /** Change groups that have a structural diff, most recent first. */
    groups(root: string): { id: string; title: string; summary: string; before?: string; after?: string }[];
    /** False if the root was skipped or its snapshot failed. */
    refresh(root: string): Promise<boolean>;
}

export class MapPanel implements vscode.Disposable {
    private static instance?: MapPanel;
    private view: View = "architecture";
    private group = "";
    private root = "";
    private model?: MapModel;
    private refreshRequested = false;
    private explorer?: MapExplorer;
    private overview?: WorkspaceOverview;
    private readonly cache = new Map<string, MapModel>();
    private scene?: Scene;
    private ready = false;
    private pendingFile?: string;
    private filter = "";
    private git?: { root: string; mode: string; time: number; pending: Promise<Changes | undefined> };
    private readonly baseFiles = new Map<string, string>();
    private baseProvider?: vscode.Disposable;
    private size = defaultCanvas;
    private readonly locations = new Map<string, Location>();
    private revision = 0;
    private header?: {
        root: string; group: string; roots: ReturnType<MapSource["roots"]>;
        groups: ReturnType<MapSource["groups"]>; info: string; summary: string;
        setup?: boolean;
    };
    private updating?: Promise<void>;
    private again = false;
    private readonly subscriptions: vscode.Disposable[] = [];

    static show(extension: vscode.Uri, source: MapSource) {
        if (MapPanel.instance) MapPanel.instance.panel.reveal();
        else MapPanel.instance = new MapPanel(extension, source);
        return MapPanel.instance;
    }
    static get current() { return MapPanel.instance; }

    /** The editor group that shows the map, unless another tab covers it. */
    get column() { return this.panel.visible ? this.panel.viewColumn : undefined; }

    /** Where agent files open while the map is on screen: in the group in use,
     * or to the right of the map. Never over it or in the `reserved` group. */
    fileColumn(reserved?: vscode.ViewColumn): vscode.ViewColumn | undefined {
        const map = this.column;
        if (map === undefined) return;
        const { all, activeTabGroup } = vscode.window.tabGroups;
        const free = all.map(group => group.viewColumn).filter(column => column !== map && column !== reserved).sort((a, b) => a - b);
        if (free.includes(activeTabGroup.viewColumn)) return activeTabGroup.viewColumn;
        // One past the last group adds a group on the right. Beside could be the reserved one.
        return free.find(column => column > map) ?? free.at(-1)
            ?? (all.length < vscode.ViewColumn.Nine ? all.length + 1 : vscode.ViewColumn.Beside);
    }

    /** Open tools ask for a new Live Impact report. */
    impactChanged(root: string, reconciled = false) {
        // Live Impact shows the work in every folder of the workspace.
        if (this.root && this.source.impacts && this.source.roots().some(r => r.id === root))
            void this.panel.webview.postMessage({ type: "impactChanged", root: this.root, reconciled });
    }

    private historyRoots() {
        return this.source.roots().filter(r => this.root === workspaceId || r.id === this.root);
    }

    scanActivityChanged() {
        if (this.ready && this.header?.root === this.root && this.source.scanHistory)
            void this.panel.webview.postMessage({ type: "scanActivity", root: this.root,
                activity: this.source.scanHistory.summary(this.historyRoots(), this.header.setup) });
    }

    readonly scanUI = new ScanUI(step => this.panel.webview.postMessage(step), async (message, detail) => {
        // A webview message alone must never authorize removal of saved decisions.
        const reset = "Reset Project Map";
        return await vscode.window.showWarningMessage(message, { modal: true, detail }, reset) === reset;
    });

    scanned(root: string, model: MapModel) {
        this.invalidate(root, true);
        this.cacheModel(root, model);
    }

    invalidate(root: string, defer = false) {
        this.cache.delete(root);
        this.overview = undefined;
        if (this.root === root) this.model = undefined;
        if (!defer && this.ready) return this.update();
    }

    visit(root: string, at: Location = {}, file?: string) {
        const roots = this.source.roots();
        if (root === workspaceId ? roots.length < 2 : !roots.some(r => r.id === root)) return;
        this.selectRoot(root);
        this.view = root !== workspaceId && at.tree !== undefined ? "structure" : "architecture";
        this.remember(at);
        this.pendingFile = file;
        if (this.ready) return this.update();
    }

    private constructor(extension: vscode.Uri, private readonly source: MapSource, private readonly panel = vscode.window.createWebviewPanel(
        "owlr.map", "Owlr Map", vscode.ViewColumn.Active,
        { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [vscode.Uri.joinPath(extension, "media")] })) {
        panel.iconPath = vscode.Uri.joinPath(extension, "media", "map-tab.svg");
        panel.webview.html = html(panel.webview, extension);
        this.subscriptions.push(panel.onDidDispose(() => this.dispose()), panel.webview.onDidReceiveMessage(m => this.receive(m)));
    }

    /** Redraws with the latest snapshots and groups. */
    update(): Promise<void> {
        if (this.updating) { this.again = true; return this.updating; }
        this.updating = this.drainUpdates();
        return this.updating;
    }

    private loading = "";
    private loadingVisible = false;
    private loadingStep(label: string) {
        this.loading = label;
        if (this.loadingVisible && this.scanUI.active)
            void this.panel.webview.postMessage({ type: "mapLoading", label });
    }

    // A user navigation may arrive while a different root is still loading.
    // Its promise must include the render for the newly selected root.
    private async drainUpdates() {
        const timer = setTimeout(() => {
            this.loadingVisible = true;
            this.loadingStep(this.loading);
        }, 150);
        try {
            do {
                this.again = false;
                this.loadingStep(this.root === workspaceId ? "Loading workspace" : "Loading project map");
                await this.render().catch(error => void vscode.window.showWarningMessage("Owlr map: " + String(error)));
            } while (this.again);
        } finally {
            clearTimeout(timer);
            this.loadingStep("");
            this.loadingVisible = false;
            this.updating = undefined;
        }
    }

    /** An agent edited `file` (absolute): light up what contains it. */
    activity(root: string, file: string, agent: string, ranges?: import("./patch").Lines[], action: "read" | "edit" = "edit") {
        if (root !== this.root && this.scene) {
            this.impactChanged(root);
            const ids = this.scene.nodes.filter(n => n.root === root).map(n => n.id);
            if (ids.length) void this.panel.webview.postMessage({ type: "activity", root: this.root, ids, agent: agentName(agent), action });
            return;
        }
        if (this.root === workspaceId && this.overview) {
            const index = this.overview.roots.findIndex(r => r.id === root);
            if (index >= 0) void this.panel.webview.postMessage({ type: "activity", root: workspaceId, ids: ["root:" + index], agent: agentName(agent), action });
            return;
        }
        if (root !== this.root || !this.model) return;
        const relative = path.relative(root, file).split(path.sep).join("/");
        this.impactChanged(root);
        const ids = this.scene?.api && this.explorer ?
            [...apiMap(this.explorer).impact(this.scene, new Map([[relative, { op: "active", ranges }]])).marks.keys()] :
            [...new Set([...nodesForFile(this.model, relative), ...(this.explorer?.activity(relative) ?? []),
            ...this.scene?.nodes.filter(n => n.file === relative).map(n => n.id) ?? []])];
        if (ids.length) void this.panel.webview.postMessage({ type: "activity", root, ids, agent: agentName(agent), action });
    }

    private selectRoot(root: string) {
        this.root = root;
        this.group = "";
        this.model = undefined;
        this.explorer = undefined;
        this.header = undefined;
        this.scene = undefined;
        this.pendingFile = undefined;
        this.filter = "";
        this.refreshRequested = false;
    }

    private get scope() { return JSON.stringify([this.root, this.group, this.view]); }
    private get filterKey() { return "owlr.map.filter." + this.root; }
    private get notesKey() { return "owlr.map.notes." + this.root; }
    private notes() { return new Map(this.source.preferences?.get<[string, string][]>(this.notesKey, [])); }

    private remember(at: Location) {
        this.locations.delete(this.scope);
        this.locations.set(this.scope, at);
        if (this.locations.size > 64) this.locations.delete(this.locations.keys().next().value!);
    }

    private resize(width: unknown, height: unknown) {
        if (typeof width !== "number" || typeof height !== "number" || !Number.isFinite(width)
            || !Number.isFinite(height) || width <= 0 || height <= 0) return false;
        if (width === this.size.width && height === this.size.height) return false;
        this.size = { width, height };
        return true;
    }

    private liveImpact = false;
    private async receive(message: { type: string; [key: string]: unknown }) {
        switch (message.type) {
            case "scanAnswer":
                this.scanUI.answer({ serial: message.serial, index: message.index, value: message.value });
                return;
            case "ready": {
                this.scanUI.connect();
                this.scene = undefined;
                this.resize(message.width, message.height);
                this.ready = true;
                if (this.root && !this.header) return this.update();
                const saved = message.state as { view?: View; group?: string; root?: string; at?: Location } | undefined;
                if (this.source.roots().length > 1 && (saved?.root === workspaceId || (!saved?.root && message.workspace))) {
                    this.selectRoot(workspaceId);
                    return this.update();
                }
                if (saved?.view && VIEWS.includes(saved.view)) this.view = saved.view;
                if (saved?.root && this.source.roots().some(r => r.id === saved.root)) {
                    if (saved.root !== this.root) this.selectRoot(saved.root);
                    if (typeof saved.group === "string") this.group = saved.group;
                    if (saved.at) this.remember(locationOf(saved.at));
                }
                return this.update();
            }
            case "view": {
                if (this.root === workspaceId) return;
                const from = this.view === "architecture" ? this.scene?.navigation?.at : undefined;
                if (VIEWS.includes(message.view as View)) this.view = message.view as View;
                if (this.view === "structure" && from && this.explorer) {
                    const tree = from.dir ?? from.pkg ?? (from.module && this.explorer.graph.owners.get(from.module)) ?? "";
                    const saved = this.locations.get(this.scope)?.tree;
                    if (saved === undefined || (tree && saved !== tree && !saved.startsWith(tree + "/"))) this.remember({ tree });
                }
                return this.header ? this.draw() : this.update();
            }
            case "impactMode":
                this.liveImpact = message.enabled === true;
                if (this.view === "architecture" && this.scene?.navigation?.trail.length === 1)
                    return this.draw(undefined, undefined, true);
                return;
            case "size":
                if (this.resize(message.width, message.height)) {
                    const anchor = message.revision === this.revision && typeof message.anchor === "string" ? message.anchor : undefined;
                    return this.draw(undefined, anchor, true);
                }
                return;
            case "apiRows": {
                if (!this.explorer || this.view !== "api" || !this.scene?.api || message.root !== this.root ||
                    message.group !== this.group || message.revision !== this.revision || !Array.isArray(message.ids)) return;
                const ids = new Set(message.ids.slice(0, 40));
                const board = apiMap(this.explorer);
                const protocol = this.scene.api.protocol;
                const cards = this.scene.nodes.filter(n => n.api && ids.has(n.id)).map(n => [n.id, board.rows(n.id, protocol)]);
                return this.panel.webview.postMessage({ type: "apiRows", revision: this.revision, cards });
            }
            case "lens": {
                const overview = this.root === workspaceId && message.lens === "impact";
                if (!this.scene || !(this.explorer || overview) || message.root !== this.root || message.group !== this.group ||
                    message.revision !== this.revision || !(overview || this.source.roots().some(r => r.id === this.root))) return;
                const selected = typeof message.selected === "string" ? message.selected : "";
                const offset = bounded(message.offset, 0, Number.MAX_SAFE_INTEGER);
                // A list that grew by scrolling reloads every row it shows.
                const limit = bounded(message.limit, 40, 400);
                let report;
                if (message.lens === "git") {
                    const mode = gitMode(selected), root = this.root;
                    if (message.refresh || this.git?.root !== root || this.git.mode !== mode || Date.now() - this.git.time > 5000) {
                        this.git = { mode, root, time: Date.now(), pending: readChanges(root, mode).catch(() => undefined) };
                    }
                    const git = this.git, result = await git.pending;
                    if (git !== this.git || root !== this.root || message.revision !== this.revision ||
                        !this.source.roots().some(r => r.id === root)) return;
                    report = gitReport(result, mode, this.explorer!, this.scene, offset, limit);
                } else if (message.lens === "cleanup") {
                    report = cleanupReport(this.explorer!, this.scene, selected, offset, limit);
                } else if (message.lens === "impact") {
                    const activity = this.source.impacts?.report(this.root, selected, this.explorer, this.scene, offset, this.source.roots(), limit);
                    report = activity && { ...activity, commit: activity.selected && this.source.matchedCommit?.(activity.selected) };
                } else return;
                return this.panel.webview.postMessage({ type: "lens", lens: message.lens, report, revision: this.revision,
                    request: message.request, root: this.root, offset, stream: message.stream === "live" ? "live" : undefined });
            }
            case "warm": {
                // Pointing at Git starts reading the working tree before the click.
                if (message.lens !== "git" || !this.explorer || message.root !== this.root || this.root === workspaceId ||
                    !this.source.roots().some(r => r.id === this.root)) return;
                const mode = gitMode(typeof message.selected === "string" ? message.selected : ""), root = this.root;
                if (this.git?.root !== root || this.git.mode !== mode || Date.now() - this.git.time > 5000)
                    this.git = { mode, root, time: Date.now(), pending: readChanges(root, mode).catch(() => undefined) };
                return;
            }
            case "gitBase": {
                const git = this.git, file = message.file;
                if (!git || git.root !== this.root || message.root !== this.root || this.revision !== message.revision ||
                    git.mode !== message.mode || typeof file !== "string" || !this.source.roots().some(r => r.id === git.root)) return;
                const changes = await git.pending;
                if (!changes || git !== this.git || this.root !== git.root) return;
                const text = await deletedSource(git.root, changes, file).catch(() => undefined);
                if (git !== this.git || message.revision !== this.revision || !this.source.roots().some(r => r.id === git.root)) return;
                if (text === undefined) return vscode.window.showWarningMessage("The local base file is unavailable, binary or too large.");
                if (!this.baseProvider) {
                    this.baseProvider = vscode.workspace.registerTextDocumentContentProvider("owlr-map-base",
                        { provideTextDocumentContent: uri => this.baseFiles.get(uri.toString()) });
                    this.subscriptions.push(this.baseProvider);
                }
                const uri = vscode.Uri.from({ scheme: "owlr-map-base", path: "/" + changes.base + "/" + changes.prefix + file });
                this.baseFiles.set(uri.toString(), text);
                try { await openMapFile(uri); }
                finally { this.baseFiles.delete(uri.toString()); }
                return;
            }
            case "note": {
                if (!this.source.preferences || !this.explorer || message.root !== this.root || message.revision !== this.revision ||
                    !this.source.roots().some(r => r.id === this.root)) return;
                const node = this.scene?.nodes.find(n => n.id === message.id);
                if (!node) return;
                const key = this.notesKey, notes = this.notes();
                const note = await vscode.window.showInputBox({ title: "Personal map note · " + node.label,
                    prompt: "Saved in this VS Code workspace only. Leave empty to remove.",
                    value: notes.get(node.id), validateInput: s => s.length > 500 ? "Maximum 500 characters" : undefined });
                if (note === undefined || key !== this.notesKey || !this.source.roots().some(r => r.id === this.root)) return;
                notes.delete(node.id);
                if (note.trim()) notes.set(node.id, note.trim());
                await this.source.preferences.update(key, [...notes]);
                return this.draw();
            }
            case "inspect": {
                if (!this.scene || message.revision !== this.revision || message.root !== this.root || message.group !== this.group) return;
                const scene = this.scene;
                const endpoint = (id: unknown) => {
                    const group = scene.groups.find(g => g.id === id);
                    return scene.nodes.find(n => n.id === id) ?? (group && {
                        ...group, kind: "package" as const, target: { pkg: group.id.slice(4) }
                    });
                };
                const node = endpoint(message.id), peer = endpoint(message.peer);
                if (!node || (message.peer !== undefined && !peer)) return;
                const offset = typeof message.offset === "number" && Number.isSafeInteger(message.offset) ? Math.max(0, message.offset) : 0;
                const filter = typeof message.filter === "string" ? message.filter : "";
                const data = this.root === workspaceId ? this.overview?.inspect(node, peer, offset)
                    : (this.explorer && this.overview?.inspectLocal(this.explorer, node, peer, offset, scene))
                        ?? this.explorer?.inspect(node, peer, offset, filter);
                if (data && !peer && node.area === "pages" && this.explorer && catalog(this.explorer, "pages").hasScreens(node.target?.pkg)) {
                    data.pages = node.target?.pkg;
                }
                if (data && !peer && this.explorer && this.source.preferences) data.personalNote = this.notes().get(node.id) ?? "";
                if (data) return this.panel.webview.postMessage({ type: "details", revision: this.revision,
                    id: node.id, peer: peer?.id, filter, data });
                return;
            }
            case "filter":
                if (message.revision !== this.revision || typeof message.kind !== "string" || !this.explorer) return;
                this.filter = this.explorer.relations.kinds.has(message.kind) ? message.kind : "";
                void this.source.preferences?.update(this.filterKey, this.filter);
                return this.draw();
            case "search":
            case "navigate": {
                const index = this.root === workspaceId ? this.overview : this.explorer;
                if (!index || message.root !== this.root || message.group !== this.group
                    || message.revision !== this.revision || this.header?.group !== this.group || this.header.root !== this.root) return;
                if (message.type === "search") {
                    if (typeof message.query !== "string" || !message.query.trim()) return;
                    const offset = bounded(message.offset, 0, Number.MAX_SAFE_INTEGER);
                    const limit = Math.max(1, bounded(message.limit, searchPage, 100));
                    const results = this.explorer && this.root !== workspaceId ? searchMap(this.explorer, { query: message.query,
                        view: this.view, size: this.size, protocol: this.scene?.api?.protocol, infra: this.scene?.navigation?.at.infra }, offset, limit)
                        : this.overview!.find(message.query, offset, limit);
                    return this.panel.webview.postMessage({
                        type: "results", revision: this.revision, request: message.request, offset, ...results
                    });
                }
                const file = typeof message.file === "string" ? message.file : undefined;
                const at = locationOf(message.at);
                const tree = this.root !== workspaceId && (at.tree !== undefined || (!!file && this.view === "structure"));
                if (file && !(tree ? this.explorer?.tree.has(file) : Object.hasOwn(this.explorer?.graph.files ?? {}, file))) return;
                this.view = tree ? "structure" : this.root !== workspaceId && !file && at.catalog ? at.catalog
                    : this.root !== workspaceId && at.data && !file ? "data" : "architecture";
                this.remember(at);
                return this.draw(file);
            }
            case "group":
                if (message.root !== this.root) return;
                this.group = String(message.id ?? "");
                return this.update();
            case "root":
                if (message.revision !== undefined && message.revision !== this.revision) return;
                if (typeof message.root !== "string") return;
                if (message.root === workspaceId) return this.visit(workspaceId);
                if (!this.source.roots().some(r => r.id === message.root)) return;
                if (typeof message.file === "string") return this.visit(message.root, {}, message.file);
                this.selectRoot(message.root);
                return this.update();
            case "scanHistory": {
                if (!this.root || message.root !== this.root || !this.source.scanHistory) return;
                return this.panel.webview.postMessage({ type: "scanHistory", root: this.root,
                    entries: this.source.scanHistory.entries(this.historyRoots()) });
            }
            case "scan": {
                if (!this.root || message.root !== this.root || message.revision !== this.revision) return;
                const mode = scanModes.find(m => m === message.mode);
                return this.source.scan?.(this.root === workspaceId ? undefined : this.root, mode);
            }
            case "refresh": {
                if (message.root !== this.root || this.header?.setup) return;
                const root = this.root;
                this.refreshRequested = true;
                try {
                    const refreshed: string[] = [];
                    for (const r of this.historyRoots()) {
                        if (await this.source.refresh(r.id)) refreshed.push(r.id);
                    }
                    await this.update();
                    const loaded = refreshed.filter(id => this.cache.has(id));
                    if (root === this.root && this.scanUI.active && loaded.length)
                        await this.source.scanHistory?.record(loaded);
                } finally {
                    // The scan button stops turning even when nothing changed on screen.
                    void this.panel.webview.postMessage({ type: "refreshed", root });
                }
                return;
            }
            case "open": {
                const root = this.root;
                // Live Impact lists files of the other folders too.
                const other = typeof message.fileRoot === "string" && message.fileRoot !== root
                    && this.source.roots().some(r => r.id === message.fileRoot) ? message.fileRoot as string : undefined;
                const folder = other ?? root;
                if (!root || folder === workspaceId || message.root !== root || (message.revision !== undefined && message.revision !== this.revision)) return;
                let file = message.file;
                if (typeof message.module === "string" && !other) {
                    const dir = typeof message.dir === "string" ? message.dir : undefined;
                    const files = this.explorer?.filesIn(message.module, dir);
                    if (!files?.length) return;
                    file = files.length === 1 ? files[0] : await vscode.window.showQuickPick(files, {
                        title: message.module, placeHolder: "Open a file in this module"
                    });
                }
                if (root !== this.root || typeof file !== "string" || path.isAbsolute(file)) return;
                const target = path.resolve(folder, file);
                if (!isInside(folder, target)) return;
                const owned = await workspaceFile(target, this.source.roots().map(r => r.id));
                if (root !== this.root || !this.source.roots().some(r => r.id === folder)) return;
                if (!owned || owned.root !== folder) {
                    void vscode.window.showWarningMessage(`${file} is unavailable in this folder.`);
                    return;
                }
                const line = other ? undefined : message.line;
                const symbols = this.explorer?.after.symbols?.[file];
                const api = this.scene?.api, selectionInfo = api?.selection;
                const links = selectionInfo ? [...selectionInfo.callers, ...selectionInfo.references, ...selectionInfo.data] : [];
                const selection = typeof line === "number" && Number.isSafeInteger(line) && line > 0
                    && ((Array.isArray(symbols) && symbols.some(symbol => symbol.line === line))
                        || api?.settings.some(s => s.file === file && s.line === line)
                        || links.some(s => s.file === file && s.line === line)
                        || this.scene?.nodes.some(n => (n.file === file && n.line === line)
                            || n.rows?.some(row => row.file === file && row.line === line)))
                    ? new vscode.Range(line - 1, 0, line - 1, 0) : undefined;
                const uri = vscode.Uri.file(owned.file);
                // An image or a PDF has an editor of its own.
                await openMapFile(uri, selection).catch(() => vscode.commands.executeCommand("vscode.open", uri, this.fileColumn() ?? vscode.ViewColumn.Beside))
                    .then(undefined, () => vscode.window.showWarningMessage(`${file} is unavailable.`));
            }
        }
    }

    private async render() {
        const roots = this.source.roots();
        for (const key of this.cache.keys()) if (!roots.some(r => r.id === key)) this.cache.delete(key);
        if (this.overview && (this.overview.roots.length !== roots.length ||
            this.overview.roots.some((r, i) => roots[i]?.id !== r.id || roots[i]?.name !== r.name))) this.overview = undefined;
        if (this.root === workspaceId && roots.length > 1) return this.renderWorkspace(roots);
        if (!roots.some(r => r.id === this.root)) this.selectRoot(roots[0]?.id ?? "");
        const root = this.root;
        const status = root && await this.source.status?.(root);
        if (root !== this.root) return;
        if (status === "required" || status === "unavailable") {
            this.model = this.explorer = this.scene = undefined;
            this.cacheModel(root, undefined);
            this.group = "";
            this.filter = "";
            this.view = "architecture";
            this.header = { root, roots, group: "", groups: [], summary: "", setup: status === "required",
                info: status === "required" ? "The first scan requires an agent and model."
                    : "Check the Owlr CLI version and access to .owlr/project.json. Use Scan to retry." };
            return this.draw();
        }
        const groups = root ? this.source.groups(root) : [];
        if (this.group && !groups.some(g => g.id === this.group)) this.group = "";
        const chosen = groups.find(g => g.id === this.group);
        const group = this.group;
        let after: MapModel | undefined;
        let before: MapModel | undefined;
        let summary = "";
        if (chosen?.before && chosen.after) {
            [before, after] = await Promise.all([this.source.snapshot(root, chosen.before), this.source.snapshot(root, chosen.after)]);
            summary = after && before ? `After “${chosen.title}”: ${chosen.summary}` : "The snapshots of this group are no longer available.";
            if (!after || !before) { before = undefined; after = undefined; }
        }
        if (root !== this.root || group !== this.group) return;
        const displayed = this.refreshRequested ? undefined : this.model ?? this.cache.get(root);
        this.refreshRequested = false;
        const current = root ? await this.source.current(root, displayed) : undefined;
        if (root !== this.root || group !== this.group || (root && !this.source.roots().some(r => r.id === root))) return;
        this.model = current;
        this.cacheModel(root, current);
        after ??= current;
        const sameSnapshots = this.explorer?.after === after && this.explorer?.before === before;
        if (!sameSnapshots) {
            if (!this.explorer) this.filter = this.source.preferences?.get(this.filterKey, "") ?? "";
            this.explorer = after ? new MapExplorer(after, before) : undefined;
            if (!this.explorer?.relations.kinds.has(this.filter)) this.filter = "";
        }
        const info = current ? [
            this.explorer?.summary,
            roots.find(r => r.id === this.root)?.name,
            projectDescription(current),
            current.sources?.length ? "sources: " + current.sources.join(", ") : "",
            current.stale?.length ? `${current.stale.length} file${current.stale.length === 1 ? "" : "s"} with stale or missing CodeGraph data` : ""
        ].filter(Boolean).join(" · ") : "No snapshot yet. Is owlr installed with `map` support?";
        const header = { root, roots, group, groups: groups.map(({ id, title, summary }) => ({ id, title, summary })), summary, info };
        const network = roots.length > 1 && !group && current && this.source.workspace &&
            (!this.overview || this.overview.models[roots.findIndex(r => r.id === root)] !== current);
        if (sameSnapshots && this.scene && !this.pendingFile && !network && JSON.stringify(this.header) === JSON.stringify(header)) return;
        const sameScope = this.header?.root === root && this.header.group === group;
        this.header = header;
        const file = this.pendingFile;
        this.pendingFile = undefined;
        if (file && !Object.hasOwn(after?.files ?? {}, file)) {
            if (this.explorer?.tree.has(file)) this.view = "structure";
            else void vscode.window.showWarningMessage("This file is outside the snapshot. Check project exclusions.");
        }
        await this.draw(file, undefined, sameScope && !file);
        // A directly opened component is usable while peer snapshots load.
        if (network && await this.loadWorkspace(roots, false, root) && this.root === root && !this.group
            && this.view === "architecture") await this.draw(undefined, undefined, true);
    }

    private cacheModel(root: string, model?: MapModel) {
        if (model) this.cache.set(root, model);
        else this.cache.delete(root);
        this.source.present?.(root, model);
    }

    private async renderWorkspace(roots: ReturnType<MapSource["roots"]>) {
        const refresh = this.refreshRequested;
        this.refreshRequested = false;
        const prior = this.overview;
        if (!await this.loadWorkspace(roots, refresh, workspaceId) || !this.overview) return;
        if (prior === this.overview && this.scene && this.header?.root === workspaceId) return;
        const setup = this.overview.pending.length === roots.length;
        this.header = { root: workspaceId, roots, group: "", groups: [], summary: "", setup,
            info: setup ? "The first scan requires an agent and model." : this.overview.fileCount.toLocaleString("en-US") + " mapped files · " +
                (this.overview.warning || (this.overview.links.length ? this.overview.links.length + " possible HTTP matches · select a dashed link for evidence" : "Select a repository to explore")) };
        await this.draw();
    }

    private async loadWorkspace(roots: ReturnType<MapSource["roots"]>, refresh: boolean, owner: string) {
        const models: (MapModel | undefined)[] = new Array(roots.length);
        const required = new Set<string>();
        let completed = 0;
        const advance = () => this.loadingStep("Reading local snapshots · " + ++completed + " / " + roots.length);
        this.loadingStep("Reading local snapshots · 0 / " + roots.length);
        const valid = () => {
            const current = this.source.roots();
            return this.scanUI.active && this.root === owner && current.length === roots.length && current.every((r, i) => r.id === roots[i].id);
        };
        const load = async ({ id }: typeof roots[number], index: number) => {
            if (owner === id) { models[index] = this.model; advance(); return; }
            const status = await this.source.status?.(id);
            if (!valid()) return;
            if (status === "required") required.add(id);
            const model = !status || status === "ready" ? await this.source.current(id,
                refresh ? undefined : this.cache.get(id), owner !== workspaceId) : undefined;
            if (!valid()) return;
            this.cacheModel(id, model);
            models[index] = model;
            advance();
        };
        for (let i = 0; i < roots.length; i += 2) {
            await Promise.all(roots.slice(i, i + 2).map((r, j) => load(r, i + j)));
            if (!valid()) return false;
        }
        const pending = roots.map(r => r.id).filter(id => required.has(id));
        if (!this.overview || this.overview.roots.length !== roots.length || JSON.stringify(this.overview.pending) !== JSON.stringify(pending) || roots.some((r, i) =>
            r.id !== this.overview!.roots[i].id || r.name !== this.overview!.roots[i].name || models[i] !== this.overview!.models[i])) {
            let links: CrossLink[] = [], warning = "";
            this.loadingStep("Matching workspace calls and handlers");
            try { links = await this.source.workspace?.(models) ?? []; }
            catch { warning = "Workspace matching unavailable. Check the installed CLI and endpoint limit."; }
            if (!valid()) return false;
            this.overview = new WorkspaceOverview(roots, models, links, warning, pending);
        }
        return true;
    }

    /** Navigating, searching and resizing reuse the exact snapshot pair on screen. */
    private draw(reveal?: string, anchor?: string, retain = false) {
        if (!this.header || this.group !== this.header.group || this.root !== this.header.root) return;
        const views: readonly View[] = this.explorer ? availableViews(this.explorer) : ["architecture"];
        if (!views.includes(this.view)) this.view = views[0] ?? "architecture";
        // Opening a file beside the map changes the available width. Keep the
        // search target on its new page without sending focus back to the map.
        const previous = this.scene?.navigation?.reveal;
        const retained = retain && previous?.startsWith("file:") && (!anchor || anchor === previous)
            && (this.view === "structure" ? !!this.explorer?.tree.has(previous.slice(5)) : Object.hasOwn(this.explorer?.graph.files ?? {}, previous.slice(5)));
        if (retained) reveal = previous!.slice(5);
        let scene = this.root === workspaceId && !this.header.setup
            ? this.overview?.scene(this.size, this.locations.get(this.scope)?.page) : undefined;
        if (this.explorer) {
            const { after, before } = this.explorer;
            const at = this.locations.get(this.scope) ?? {};
            scene = this.view === "commands" ? commandScene(after, before, at, this.size)
                : this.view === "api" ? apiMap(this.explorer).scene(at, this.size)
                : this.view === "pages" ? catalog(this.explorer, this.view).scene(at, this.size, anchor)
                : this.view === "architecture" && at.area === "pages" && !reveal && !at.focus &&
                    catalog(this.explorer, "pages").hasScreens(at.pkg)
                ? catalog(this.explorer, "pages").scene(at, this.size, anchor, true)
                : this.view === "architecture"
                ? this.explorer.scene(this.locations.get(this.scope) ?? {}, this.size, reveal, anchor, this.filter,
                    this.group ? undefined : this.overview, this.liveImpact)
                : this.view === "structure" ? this.explorer.tree.scene(this.locations.get(this.scope) ?? {}, this.size, reveal, anchor)
                : this.view === "data" ? dataScene(after, before, this.locations.get(this.scope) ?? {}, this.size)
                : layout(this.view, after, before);
            if (scene.navigation) {
                this.remember(scene.navigation.at);
                if (this.view === "architecture" || this.view === "structure")
                    scene.navigation.trail[0].label = this.header.roots.find(r => r.id === this.root)?.name || scene.navigation.trail[0].label;
            }
        }
        this.scene = scene;
        return this.panel.webview.postMessage({
            ...this.header, type: "state", revision: ++this.revision, searchable: !this.header.setup && (!!this.explorer || this.root === workspaceId), anchor,
            activity: this.source.scanHistory?.summary(this.historyRoots(), this.header.setup),
            inspectable: true, workspace: this.root === workspaceId, filter: this.filter, retained,
            kinds: scene?.navigation?.at.infra ? [] : [...(this.explorer?.relations.kinds ?? [])].sort(),
            diagnostics: this.explorer?.after.diagnostics ?? [],
            scene: scene ?? { nodes: [], edges: [], groups: [], width: 0, height: 0,
                empty: this.header.setup ? undefined : "No snapshot available." },
            view: this.view, views: views.map(id => ({ id, label: LABELS[id] }))
        });
    }

    dispose() {
        this.scanUI.dispose();
        if (MapPanel.instance === this) MapPanel.instance = undefined;
        this.subscriptions.forEach(s => s.dispose());
        this.panel.dispose();
    }
}

function locationOf(value: unknown): Location {
    const at = value as Location | undefined;
    return {
        pkg: typeof at?.pkg === "string" ? at.pkg : undefined,
        catalog: at?.catalog === "api" || at?.catalog === "pages" || at?.catalog === "commands" ? at.catalog : undefined,
        protocol: at?.catalog === "api" && typeof at.protocol === "string" ? at.protocol : undefined,
        section: typeof at?.section === "string" ? at.section : undefined,
        item: typeof at?.item === "string" ? at.item : undefined,
        tree: typeof at?.tree === "string" ? at.tree : undefined,
        area: typeof at?.area === "string" ? at.area : undefined,
        support: at?.support === true || undefined,
        data: typeof at?.data === "string" ? at.data : undefined,
        infra: at?.infra === "containers" || at?.infra === "kubernetes" ? at.infra : undefined,
        module: typeof at?.module === "string" ? at.module : undefined,
        dir: typeof at?.dir === "string" ? at.dir : undefined,
        focus: typeof at?.focus === "string" ? at.focus : undefined,
        cluster: Number.isSafeInteger(at?.cluster) ? at?.cluster : undefined,
        page: typeof at?.page === "number" && Number.isSafeInteger(at.page) ? Math.max(0, at.page) : undefined
    };
}

function html(webview: vscode.Webview, extension: vscode.Uri) {
    const nonce = randomBytes(16).toString("base64");
    const media = (file: string) => webview.asWebviewUri(vscode.Uri.joinPath(extension, "media", file));
    const arrow = (status: string) =>
        `<marker id="arrow-${status}" viewBox="0 0 10 10" refX="9" refY="5" markerUnits="userSpaceOnUse" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z"/></marker>`;
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${media("map.css")}">
<link rel="stylesheet" href="${media("map-tools.css")}">
<link rel="stylesheet" href="${media("map-api.css")}">
<link rel="stylesheet" href="${media("map-data.css")}">
<link rel="stylesheet" href="${media("map-scan.css")}">
<link rel="stylesheet" href="${media("map-scan-history.css")}">
<title>Owlr Map</title>
</head>
<body>
<header>
  <nav id="tabs" aria-label="Views"></nav>
  <div class="tools">
    <div id="find">
      <input type="search" id="search" aria-label="Find in map" placeholder="Find in map" aria-controls="file-results" autocomplete="off" title="Search components, modules, services, databases, tables, endpoints, screens and files. Enter cycles through cards in this view. Use arrow keys for the list.">
      <span id="matches" role="status"></span>
      <div id="file-results" hidden></div>
    </div>
    <select id="compare" aria-label="Compare changes" title="Show what a prompt changed"></select>
    <select id="root" aria-label="Workspace folder" title="Workspace folder" hidden></select>
    <div id="scan-group" class="scan-group" role="group" aria-label="Scan">
      <button id="refresh" title="Normal Scan · local analysis, no AI">Scan</button>
      <button id="scan" aria-haspopup="menu" aria-expanded="false" aria-controls="scan-menu" title="More scan options" aria-label="More scan options"></button>
      <div id="scan-menu" role="menu" aria-label="Scan options" hidden></div>
    </div>
  </div>
</header>
<div id="scan-activity" hidden>
  <div id="scan-summary" role="status"></div>
  <button id="scan-history" aria-haspopup="dialog" aria-controls="scan-history-dialog">AI scan history</button>
</div>
<nav id="navigation" aria-label="Map navigation" hidden>
  <button id="back" class="action" title="Back (Alt+Left)" aria-label="Back"></button>
  <div id="trail" role="group" aria-label="Breadcrumb"></div>
  <select id="api-protocol" aria-label="Filter API by protocol" title="Filter API by protocol" hidden></select>
  <button id="api-toggle" aria-controls="api-info" aria-expanded="false" hidden>API info</button>
  <select id="relation" aria-label="Filter connections" hidden></select>
  <button id="browse" title="Open a file in this folder" hidden>Open file…</button>
  <div id="pager" hidden>
    <button id="previous" class="action" title="Previous page" aria-label="Previous page"></button>
    <span id="page" role="status"></span>
    <button id="next" class="action" title="Next page" aria-label="Next page"></button>
  </div>
</nav>
<div id="comparison" hidden>
  <span id="summary"></span>
  <span class="legend"><span class="l-added">Added</span><span class="l-changed">Changed</span><span class="l-removed">Removed</span></span>
</div>
<main>
  <div id="map-loading" role="status" hidden></div>
  <button id="scan-resume" hidden></button>
  <div id="fit-area" aria-hidden="true"></div>
  <svg id="canvas" role="group" aria-label="Project map"><defs>${["same", "added", "removed", "changed", "highlight"].map(arrow).join("")}</defs><g id="viewport"></g></svg>
  <div id="empty" role="status" hidden></div>
  <section id="setup" aria-labelledby="setup-title" hidden>
    <h2 id="setup-title">Set up Project Map</h2>
    <p>One thorough first scan learns your project’s conventions. It can use substantial tokens and incur charges. Choose an agent and model, then review the available context. Future scans run locally without AI.</p>
    <button id="first-scan">Start AI-Assisted Scan…</button>
  </section>
  <nav id="outside" aria-label="Connections outside this view" hidden></nav>
  <div id="stack-legend" hidden><span data-kind="http">Request</span><span data-kind="candidate">Possible request</span><span data-kind="db">Data</span><span data-kind="dep">Code</span><span data-kind="infra">Container dependency</span></div>
  <div id="data-legend" hidden><span data-kind="sure">Reference</span><span data-kind="name">Guessed from a field name</span><span data-kind="inside">Stored inside</span><span data-kind="ends">1 = one · N = many</span></div>
  <aside id="map-tools" aria-label="Map insights" hidden></aside>
  <aside id="api-info" aria-label="API information" hidden></aside>
  <aside id="inspector" hidden aria-label="Map inspector">
    <div class="ins-heading">Inspector<button class="action" id="dismiss" aria-label="Close inspector" title="Close (Escape)">×</button></div>
    <div id="inspector-body"></div>
  </aside>
  <div id="zoom" role="group" aria-label="Map controls" hidden>
    <button class="action" id="follow" aria-pressed="false" aria-label="Follow agents"></button>
    <button class="action" id="zoom-out" title="Zoom out" aria-label="Zoom out"></button>
    <button id="scale" title="Reset zoom to 100%" aria-label="Reset zoom to 100%"></button>
    <button class="action" id="zoom-in" title="Zoom in" aria-label="Zoom in"></button>
    <button class="action" id="fit" title="Fit to window" aria-label="Fit to window"></button>
  </div>
</main>
<footer><div id="map-actions" hidden></div><span id="info"></span><span id="counts"></span></footer>
<dialog id="scan-dialog" aria-labelledby="scan-title"></dialog>
<dialog id="scan-history-dialog" aria-labelledby="scan-history-title">
  <div class="history-heading">
    <h2 id="scan-history-title">AI scan history</h2>
    <button id="scan-history-close" aria-label="Close scan history" title="Close (Escape)"></button>
  </div>
  <div class="history-note">Completed AI scans in this workspace · Local time</div>
  <div id="scan-history-list" tabindex="0"></div>
</dialog>
<script nonce="${nonce}" src="${media("map-scan.js")}"></script>
<script nonce="${nonce}" src="${media("map-scan-history.js")}"></script>
<script nonce="${nonce}" src="${media("map-tools.js")}"></script>
<script nonce="${nonce}" src="${media("map-inspector.js")}"></script>
<script nonce="${nonce}" src="${media("map-brands.js")}"></script>
<script nonce="${nonce}" src="${media("map-api-info.js")}"></script>
<script nonce="${nonce}" src="${media("map-api.js")}"></script>
<script nonce="${nonce}" src="${media("map-data.js")}"></script>
<script nonce="${nonce}" src="${media("map-stack.js")}"></script>
<script nonce="${nonce}" src="${media("map-marks.js")}"></script>
<script nonce="${nonce}" src="${media("map.js")}"></script>
</body>
</html>`;
}
