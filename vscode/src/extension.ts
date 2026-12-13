import * as vscode from "vscode";
import { spawn } from "node:child_process";
import { realpath, readFile } from "node:fs/promises";
import * as path from "node:path";
import { createInterface } from "node:readline";
import { resolveEdits, FileChange, toolChanges } from "./patch";
import { isInside, workspaceFile } from "./workspace";
import { codexEditKey, Replay } from "./replay";
import { CodexReplays, isCodexSource } from "./codex-replays";
import { Playback } from "./playback";
import { followDesktop } from "./desktop";
import { CodexConnection } from "./codex-client";
import { CodexOrigins } from "./codex-origin";
import { activeSelection } from "./selection";
import { Agent, Groups } from "./groups";
import { gitSnapshot, Snapshot } from "./group-git";
import { AgentTerminal, TerminalAgent } from "./terminal";
import { TerminalPool } from "./terminal-pool";
import { ago, defaultFollow, FollowTarget, MAIN, names, Origin, projectFollow, STICKY_MS, providerName, sameTarget, Tracker, validProvider } from "./follow";
import type { OwlStatus } from "./startup";
import { registerSendTo } from "./send-to";
import { owlrRunner, pruneSnapshots, StructureTracker } from "./structure";
import { MapPanel, MapSource } from "./map-panel";
import { MapModel } from "./map-layout";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { resolveCli } from "./cli";
import { registerCli } from "./cli-setup";
import { Controls } from "./controls";
import { watchVsCodeSetting } from "./watch";

/** An edit received this long ago is shown as a result: the agent has moved on. */
const STALE_EDIT_MS = 10_000;
/** A file preview this old no longer shows what the agent is doing. */
const STALE_PREVIEW_MS = 3_000;
/** The shortest animation, however far behind the playback is. */
const MIN_EDIT_MS = 500;

let extensionPath = "";

function owlrExecutable() {
    return resolveCli(extensionPath);
}

/** The file an event touches, for activity labels. Reads at most the start of a patch. */
function eventFile(event: ReturnType<typeof JSON.parse>): string | undefined {
    if (typeof event.path === "string") return event.path;
    const input = event.input;
    if (typeof input?.file_path === "string") {
        return typeof event.cwd === "string" ? path.resolve(event.cwd, input.file_path) : input.file_path;
    }
    if (typeof input?.command === "string" && event.tool === "apply_patch") {
        const file = /^\*\*\* (?:Update|Add) File: (.+)$/m.exec(input.command.slice(0, 4096))?.[1]?.trim();
        if (file && typeof event.cwd === "string") return path.resolve(event.cwd, file);
    }
    return undefined;
}

function previewMark(accent: string) {
    return vscode.window.createTextEditorDecorationType({
        isWholeLine: true,
        backgroundColor: new vscode.ThemeColor("editor.rangeHighlightBackground"),
        borderColor: new vscode.ThemeColor(accent),
        borderStyle: "solid", borderWidth: "0 0 0 3px",
        overviewRulerColor: new vscode.ThemeColor(accent),
        overviewRulerLane: vscode.OverviewRulerLane.Center
    });
}

export function activate(context: vscode.ExtensionContext, status: OwlStatus) {
    extensionPath = context.extensionPath;
    registerSendTo(context);
    void vscode.commands.executeCommand("setContext", "owlr.active", true);
    const log = vscode.window.createOutputChannel("Owlr AI", { log: true });
    const editorColumn = (): vscode.ViewColumn | undefined => controls.editorColumn;
    const playback = new Playback(log, editorColumn);
    const groups = new Groups(context.workspaceState, editorColumn);
    const mark = vscode.window.createTextEditorDecorationType({
        isWholeLine: true,
        backgroundColor: new vscode.ThemeColor("diffEditor.insertedLineBackground"),
        borderColor: new vscode.ThemeColor("editorGutter.modifiedBackground"),
        borderStyle: "solid", borderWidth: "0 0 0 3px",
        overviewRulerColor: new vscode.ThemeColor("editorOverviewRuler.modifiedForeground"),
        overviewRulerLane: vscode.OverviewRulerLane.Center
    });
    const running = new Map<string, () => void>();
    const folderMonitors = new Map<string, () => void>();
    /** Whether this window replays `candidate` through the listener of `root`. */
    async function ownedBy(root: string, candidate: string) {
        return (await workspaceFile(candidate, folderMonitors.keys()))?.root === root;
    }
    async function workspaceDocument(candidate: string) {
        const target = await workspaceFile(candidate, folderMonitors.keys());
        if (!target || !folderMonitors.has(target.root)) return;
        const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(target.file));
        if (folderMonitors.has(target.root)) return { doc, root: target.root };
    }
    let watchEnabled = true;
    let watchGeneration = 0;
    // Structure snapshots per workspace root. `owlr map` runs here, in the
    // extension: its output never enters an agent's context.
    const structures = new Map<string, { tracker: StructureTracker; dir: string }>();
    function structureEdit(root: string, group: string, file: string, agent: Agent) {
        structures.get(root)?.tracker.edit(group, groups.structureBefore(group));
        MapPanel.current?.activity(root, file, agent);
    }
    const snapshotCache = new Map<string, MapModel>();
    function snapshotDir(root: string) {
        const storage = context.storageUri?.fsPath;
        return storage && path.join(storage, "structure", createHash("sha256").update(root).digest("hex").slice(0, 16));
    }
    async function readSnapshot(dir: string, id: string) {
        const cached = snapshotCache.get(id);
        if (cached) return cached;
        const model = JSON.parse(await readFile(path.join(dir, id + ".json"), "utf8")) as MapModel;
        if (snapshotCache.size > 32) snapshotCache.clear();
        snapshotCache.set(id, model);
        return model;
    }
    const mapSource: MapSource = {
        roots() {
            const roots = [...structures.keys()];
            const folders = (vscode.workspace.workspaceFolders ?? []).filter(f => f.uri.scheme === "file").map(f => f.uri.fsPath);
            return (roots.length ? roots : folders).map(id => ({ id, name: path.basename(id) }));
        },
        async current(root) {
            const entry = structures.get(root);
            if (entry) {
                const id = entry.tracker.latestId ?? await entry.tracker.start();
                return id ? readSnapshot(entry.dir, id).catch(() => undefined) : undefined;
            }
            // Snapshots are off for this folder: map it once, without storing anything.
            return new Promise(resolve => execFile(owlrExecutable(), ["map", root], { windowsHide: true, timeout: 60_000, maxBuffer: 64 << 20 },
                (error, stdout) => resolve(error ? undefined : JSON.parse(stdout) as MapModel)));
        },
        async snapshot(root, id) {
            for (const candidate of new Set([root, ...folderMonitors.keys()])) {
                const dir = snapshotDir(candidate);
                if (!dir) continue;
                const model = await readSnapshot(dir, id).catch(() => undefined);
                if (model) return model;
            }
        },
        groups: () => groups.withStructure(),
        async refresh(root) { await structures.get(root)?.tracker.flush(); }
    };
    const ready = new Set<string>();
    const starting = new Set(vscode.workspace.workspaceFolders?.filter(f => f.uri.scheme === "file").map(f => f.uri.toString()));
    const readMark = previewMark("editorInfo.foreground");
    const intentMark = previewMark("editorWarning.foreground");
    let previewEditor: vscode.TextEditor | undefined;
    let previewDocument: vscode.TextDocument | undefined;
    function clearPreview() {
        previewEditor?.setDecorations(readMark, []);
        previewEditor?.setDecorations(intentMark, []);
        previewEditor = undefined;
        previewDocument = undefined;
    }
    function readDefault() {
        return defaultFollow(vscode.workspace.getConfiguration("owlr").get<string>("defaultFollow", "off"));
    }
    let globalTarget = readDefault();
    let localTarget = projectFollow(context.workspaceState.get<FollowTarget | "all">("followTarget"),
        context.workspaceState.get<boolean>("follow"));
    const tracker = new Tracker(localTarget ?? globalTarget, context.workspaceState.get("followActivity"));
    let lastOn: FollowTarget = tracker.target === "off" ? "auto" : tracker.target;
    let generation = 0;
    let lastTyped = 0;
    let disposed = false;
    let queue = Promise.resolve();
    const recentClaude = new WeakMap<vscode.TextDocument, { version: number; ranges: string; at: number }>();
    const codexReplays = new CodexReplays<{ uri: string; line: number; snapshot?: Snapshot }>();
    // The status changes on events and when activity ages out. One timer, armed
    // only while something can still expire: an idle editor runs no code.
    let statusTimer: NodeJS.Timeout | undefined;
    const controls = new Controls(context, followChoices, setFollow, status,
        enabled => editorWatch.set(owlrExecutable(), enabled));
    registerCli(context, () => controls.checkCli());
    function updateStatus() {
        const now = Date.now();
        const target = tracker.target;
        controls.update({ connected: ready.size, folders: vscode.workspace.workspaceFolders?.length ?? 0,
            starting: starting.size > 0, editor: watchEnabled, current: target, name: tracker.describe(target),
            defaultTarget: globalTarget, inherited: localTarget === undefined });
        clearTimeout(statusTimer);
        const next = disposed ? undefined : tracker.nextChange(now);
        statusTimer = next === undefined ? undefined : setTimeout(updateStatus, next);
    }
    // Activity survives a window reload, written at most every few seconds.
    let saveTimer: NodeJS.Timeout | undefined;
    function saveActivity() {
        saveTimer ??= setTimeout(() => {
            saveTimer = undefined;
            void context.workspaceState.update("followActivity", tracker.saved());
        }, 5000);
    }
    function observe(origin: Origin, details: Parameters<Tracker["observe"]>[1]) {
        if (tracker.observe(origin, details)) saveActivity();
    }
    // Edits queued or playing. The playback shortens each animation by the
    // edits waiting behind it, so the editor keeps pace with the agent instead
    // of typing on long after the agent has finished.
    let pendingEdits = 0;
    function enqueue(origin: Origin, stopped: () => boolean, edit: boolean,
        run: (canReveal: () => boolean, receivedAt: number) => Promise<void>) {
        const accepted = tracker.accept(origin);
        updateStatus();
        if (!accepted) return;
        const received = generation, receivedAt = Date.now();
        const canReveal = () => received === generation && !disposed && !stopped() && Date.now() - lastTyped > 1200;
        if (edit) pendingEdits++;
        queue = queue.then(() => canReveal() ? run(canReveal, receivedAt) : undefined).catch(e => log.warn(String(e)))
            .finally(() => { if (edit) pendingEdits--; });
    }
    function maxEditMs() {
        return 1000 * Math.max(1, Math.min(120, vscode.workspace.getConfiguration("owlr").get<number>("maxSecondsPerEdit", 6)));
    }

    async function receiveHook(root: string, event: ReturnType<typeof JSON.parse>, origin: Origin, canReveal: () => boolean, receivedAt: number) {
        if (event.version === 1 && event.kind === "preview" && typeof event.path === "string"
            && path.isAbsolute(event.path) && (event.reason === "read" || event.reason === "beforeEdit")) {
            // While the playback catches up, previews of files the agent read long ago only slow it down.
            if (Date.now() - receivedAt > STALE_PREVIEW_MS) return;
            const span = event.lines;
            if (span !== null && !(Array.isArray(span) && span.length === 2 && span.every(Number.isSafeInteger)
                && span[0] >= 1 && span[1] >= span[0])) return;
            const target = await workspaceDocument(event.path);
            if (!target || target.doc.isDirty || !canReveal()) return;
            const { doc } = target;
            clearPreview();
            const editor = event.reason === "beforeEdit" ? await playback.preview(doc)
                : await vscode.window.showTextDocument(doc, { viewColumn: editorColumn(), preview: true, preserveFocus: true });
            if (!canReveal()) {
                if (event.reason === "beforeEdit") await playback.closePreview(doc);
                return;
            }
            editor.setDecorations(mark, []);
            recentClaude.delete(doc);
            previewEditor = editor;
            if (event.reason === "beforeEdit") previewDocument = doc;
            const end = span ? Math.min(span[1], doc.lineCount) : 0;
            if (span && span[0] <= end) {
                const range = new vscode.Range(doc.lineAt(span[0] - 1).range.start, doc.lineAt(end - 1).range.end);
                editor.setDecorations(event.reason === "read" ? readMark : intentMark, [range]);
                editor.revealRange(range, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
            }
            log.info("Preview", event.reason, vscode.workspace.asRelativePath(doc.uri), span && span[0] <= end ? `${span[0]}-${end}` : "");
            return;
        }
        if (!origin.agent || !origin.session) return;
        const source = providerName(origin.agent);
        if (event.kind === "snapshotEdit"
            && typeof event.path === "string" && path.isAbsolute(event.path)
            && typeof event.before === "string" && typeof event.text === "string") {
            await reveal(canReveal, receivedAt, root, [{
                path: event.path, hunks: [], added: false,
                expectedText: event.text.replace(/^\uFEFF/, ""), before: event.before.replace(/^\uFEFF/, "")
            }], source, origin, origin.agent + "/" + origin.session);
            return;
        }
        if (event.version !== 1 || event.phase !== "finished" || event.error || event.output?.success === false
            || typeof event.cwd !== "string") return;
        const cwd = await realpath(event.cwd);
        // The session may have started in another project. Each listener that
        // receives the event replays only the files its own folder owns.
        const changes: FileChange[] = [];
        for (const change of toolChanges(event.tool, event.input, event.output)) {
            if (await ownedBy(root, path.resolve(cwd, change.path))) changes.push(change);
        }
        if (!changes.length) return;
        let session = origin.agent + "/" + origin.session;
        if (origin.agent === "codex") session = event.agent_id || event.session_id;
        if (origin.agent === "claude-code") session = event.session_id;
        await reveal(canReveal, receivedAt, cwd, changes, source, origin,
            session + "/" + (event.turn_id || event.tool_use_id), event.tool_use_id);
    }

    type Choice = vscode.QuickPickItem & { target?: FollowTarget };
    function followChoices(): Choice[] {
        const now = Date.now();
        const current = tracker.target;
        const mark = (target: FollowTarget, item: Choice): Choice =>
            ({ ...item, target, description: [sameTarget(current, target) ? "Current" : "", item.description].filter(Boolean).join(" · ") });
        const choices: Choice[] = [
            mark("auto", { label: "$(sparkle) Auto", description: `one active agent at a time, switches after ${STICKY_MS / 1000}s of quiet` }),
            mark({ agent: "claude-code" }, { label: "$(account) Claude Code", description: "every session" }),
            mark({ agent: "gemini" }, { label: "$(account) Gemini", description: "Gemini and Antigravity Desktop sessions" }),
            mark({ agent: "codex" }, { label: "$(account) Codex", description: "every session" })
        ];
        const recent = tracker.sessions();
        const providers = new Set(recent.map(session => session.agent));
        if (typeof globalTarget === "object") providers.add(globalTarget.agent);
        if (typeof current === "object") providers.add(current.agent);
        for (const agent of providers) {
            if (Object.hasOwn(names, agent)) continue;
            choices.push(mark({ agent }, { label: "$(account) " + agent, description: "every session" }));
        }
        choices.push(mark("off", { label: "$(eye-closed) Off" }));
        const where = (file?: string) => file ? vscode.workspace.asRelativePath(file) : undefined;
        const icon = (active: boolean, ended?: boolean) => active ? "$(circle-filled)" : ended ? "$(pass)" : "$(circle-outline)";
        const sessions = recent.slice(0, 12);
        if (sessions.length) choices.push({ label: "Sessions", kind: vscode.QuickPickItemKind.Separator });
        let listed = typeof current !== "object" || !current.session;
        for (const session of sessions) {
            const active = session.threads.filter(t => tracker.isActive(t, now));
            const subagents = session.threads.filter(t => t.subagent !== MAIN);
            const latest = session.threads.reduce((a, b) => b.seen > a.seen ? b : a);
            const target: FollowTarget = { agent: session.agent, session: session.session };
            listed ||= sameTarget(current, target);
            choices.push(mark(target, {
                label: `${icon(active.length > 0, session.threads.every(t => t.ended))} ${tracker.sessionName(session.agent, session.session)}`,
                description: [subagents.length ? `${subagents.length} subagent${subagents.length > 1 ? "s" : ""}` : "",
                    active.length ? `${active.length} active` : "", where(latest.file), ago(now - session.seen) + " ago"].filter(Boolean).join(" · "),
                detail: subagents.length ? "Whole session, subagents included" : undefined
            }));
            if (!subagents.length) continue;
            const main = tracker.entry(session.agent, session.session);
            const threads = main ? session.threads : [{ agent: session.agent, session: session.session, subagent: MAIN, seen: 0 }, ...session.threads];
            for (const thread of threads) {
                const target: FollowTarget = { agent: session.agent, session: session.session, subagent: thread.subagent };
                listed ||= sameTarget(current, target);
                choices.push(mark(target, {
                    label: `\u2003$(arrow-small-right) ${icon(tracker.isActive(thread, now), thread.ended)} ${tracker.threadName(thread)}`,
                    description: [thread.subagent === MAIN ? "" : thread.agent === "codex"
                        ? (thread.kind === "default" ? "" : thread.kind) : thread.title, where(thread.file), thread.seen ? ago(now - thread.seen) + " ago" : ""]
                        .filter(Boolean).join(" · ")
                }));
            }
        }
        if (!listed) choices.push({ label: "Saved", kind: vscode.QuickPickItemKind.Separator },
            mark(current, { label: "$(history) " + tracker.describe(current), description: "no recent activity" }));
        return choices;
    }

    async function reveal(canReveal: () => boolean, receivedAt: number, cwd: string, changes: FileChange[], source: Agent, origin: Origin, group: string, itemId?: string, title?: string) {
        for (const [index, change] of changes.entries()) {
            if (!canReveal()) return;
            const candidate = path.resolve(cwd, change.path);
            const target = await workspaceDocument(candidate);
            if (!target || target.doc.isDirty || !canReveal()) continue;
            const { doc, root } = target;
            const file = doc.uri.fsPath;
            // An open editor may still contain the pre-patch buffer when the hook fires.
            const disk = (await readFile(file, "utf8")).replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
            let synced = false;
            for (let attempt = 0; attempt < 16; attempt++) {
                if (doc.getText().replace(/\r\n/g, "\n") === disk) { synced = true; break; }
                if (doc.isDirty || !canReveal()) break;
                await new Promise(resolve => setTimeout(resolve, 50));
            }
            if (!synced || doc.isDirty || !canReveal()) continue;
            if (change.expectedText !== undefined && change.expectedText !== disk) continue;
            if (change.before !== undefined && change.before.replace(/\r\n/g, "\n") === disk) continue;
            const version = doc.version;
            const valid = () => canReveal() && folderMonitors.has(root) && !doc.isDirty && doc.version === version;
            const { ranges: lines, edits, complete } = resolveEdits(change, disk);
            if (change.structured && (!complete || !lines.length)) continue;
            if (source === "Codex Desktop" && !lines.length) continue;
            const report = isCodexSource(source) ? {
                source, group, id: itemId, effect: codexEditKey(disk, edits, change.added, complete)
            } : undefined;
            const previous = report && codexReplays.match(doc, report);
            if (previous) {
                if (source === "Codex Desktop") groups.record(group, title, source, previous);
                log.info("Matched existing replay", path.relative(root, file), source);
                continue;
            }
            const signature = JSON.stringify(lines);
            const lastClaude = recentClaude.get(doc);
            if (source === "Claude Code" && lastClaude?.version === doc.version && lastClaude.ranges === signature
                && Date.now() - lastClaude.at < 15000) continue;
            const entry = { uri: doc.uri.toString(), line: lines[0]?.[0] ?? 0 };
            const snapshot = await gitSnapshot(file, disk);
            if (!valid()) continue;
            groups.record(group, title, source, { ...entry, snapshot });
            structureEdit(root, group, file, source);
            clearPreview();
            // Far behind the agent, show the result at once instead of animating it.
            const startedAt = Date.now();
            const animate = startedAt - receivedAt < STALE_EDIT_MS;
            const replay = animate ? Replay.create(disk, edits, change.added, complete, change.before ?? playback.snapshot(doc)) : undefined;
            const deadline = () => {
                const behind = Math.max(0, pendingEdits - 1) + changes.length - index - 1;
                return startedAt + Math.max(MIN_EDIT_MS, maxEditMs() / (1 + behind));
            };
            if (replay && !(await playback.play(doc, replay, source === "Codex Desktop" ? "Codex" : source, valid, tracker.cursorLabel(origin), deadline)) || !valid()) {
                await playback.closePreview(doc);
                continue;
            }
            // Pinned, not a preview: the next file must not replace a file the agent wrote.
            const editor = await vscode.window.showTextDocument(doc, { viewColumn: editorColumn(), preview: false, preserveFocus: true });
            await playback.closePreview(doc);
            if (!valid()) continue;
            const ranges = lines.map(([first, last]) => new vscode.Range(doc.lineAt(first).range.start, doc.lineAt(last).range.end));
            editor.setDecorations(mark, ranges);
            if (ranges.length) editor.revealRange(ranges[0], vscode.TextEditorRevealType.InCenterIfOutsideViewport);
            if (report) codexReplays.record(doc, report, { ...entry, snapshot });
            else if (source === "Claude Code") recentClaude.set(doc, { version: doc.version, ranges: signature, at: Date.now() });
            log.info("Opened", path.relative(root, file), lines.map(([a, b]) => `${a + 1}-${b + 1}`).join(", "), source);
        }
    }

    async function start(folder: vscode.WorkspaceFolder) {
        if (folder.uri.scheme !== "file" || !vscode.workspace.isTrusted) return;
        const key = folder.uri.toString();
        const root = await realpath(folder.uri.fsPath);
        if (disposed || running.has(key) || !vscode.workspace.workspaceFolders?.some(f => f.uri.toString() === key)) return;
        const exe = owlrExecutable();
        const ide = vscode.env.uriScheme.toLowerCase().includes("antigravity") ? "antigravity-ide" : "vscode";
        const child = spawn(exe, ["listen"], { cwd: root, env: { ...process.env, OWLR_LISTENER_IDE: ide }, windowsHide: true, stdio: "pipe" });
        const reader = createInterface({ input: child.stdout, crlfDelay: Infinity });
        const terminals = new Map<TerminalAgent, TerminalPool>();
        let stopped = false;
        const client = new CodexConnection();
        const origins = new CodexOrigins(client);
        // Fill labels for threads saved by older builds without changing their activity or end time.
        void (async () => {
            for (const saved of tracker.saved()) {
                if (disposed || stopped) return;
                if (saved.agent !== "codex" || saved.subagent === MAIN) continue;
                const origin = await origins.child(saved.subagent, saved.session);
                const entry = tracker.entry("codex", saved.session, saved.subagent);
                if (!disposed && !stopped && entry && origin?.title && entry.title !== origin.title) {
                    entry.title = origin.title;
                    saveActivity();
                    updateStatus();
                }
            }
        })().catch(error => log.warn(String(error)));
        const startDesktop = () => followDesktop(folder, root, client, () => !disposed && !stopped && watchEnabled && tracker.target !== "off", async (thread, file, group, title) => {
            if (!ready.has(key)) return false;
            const selected = await new Promise<boolean>(resolve => execFile(exe, ["_desktop-edit", ide, file, group, title ?? ""],
                { cwd: root, windowsHide: true }, (error, stdout) => resolve(error ? ide === "vscode" : stdout.trim() === "selected")));
            if (!selected || stopped || disposed || !watchEnabled) return false;
            const origin = origins.fromThread(thread);
            observe(origin, { kind: origin.kind, title: origin.title, file });
            const accepted = tracker.accept(origin);
            if (!accepted) updateStatus();
            return accepted;
        }, (change, thread, group, itemId, title) => {
            const origin = origins.fromThread(thread);
            enqueue(origin, () => stopped, true, (valid, receivedAt) => reveal(valid, receivedAt, root, [change], "Codex Desktop", origin, group, itemId, title));
        }, message => log.warn(message), () => tracker.sessions().filter(s => s.agent === "codex").flatMap(s =>
            s.threads.filter(t => t.subagent !== MAIN && (!t.ended || Date.now() - t.seen <= 30_000))
                .flatMap(t => {
                    // Its edits, not its working directory, tie a child to this folder.
                    const child = origins.childThread(t.subagent);
                    return child ? [child] : [];
                })));
        let desktop: vscode.Disposable | undefined;
        function stopMonitor() {
            desktop?.dispose();
            desktop = undefined;
            structures.get(root)?.tracker.dispose();
            structures.delete(root);
        }
        function updateMonitor() {
            if (!watchEnabled) stopMonitor();
            else if (!desktop && !stopped) {
                desktop = startDesktop();
                startStructure(root, exe);
            }
        }
        folderMonitors.set(root, updateMonitor);
        updateMonitor();
        running.set(key, () => {
            stopped = true;
            folderMonitors.delete(root);
            stopMonitor();
            client.dispose();
            reader.close();
            child.stdin.end();
        });
        let frames = Promise.resolve();
        reader.on("line", (frame: string) => {
            if (frame.startsWith("TERM ") && !stopped) {
                const { request, command, agent } = JSON.parse(frame.slice(5));
                const owner: TerminalAgent = agent === "codex" || agent === "claude-code" ? agent : "generic";
                let terminal = terminals.get(owner);
                if (!terminal) {
                    terminal = new TerminalPool((index, wake) => new AgentTerminal(root, owner, index, wake),
                        () => vscode.workspace.getConfiguration("owlr").get<number>("agentTerminals", 3));
                    terminals.set(owner, terminal);
                }
                void terminal.run(command, message => new Promise<void>((resolve, reject) => {
                    child.stdin.write(JSON.stringify({ terminal: request, ...message }) + "\n",
                        error => error ? reject(error) : resolve());
                })).catch(error => log.warn(String(error)));
                return;
            }
            if (frame === '{"ready":true}') { starting.delete(key); ready.add(key); updateStatus(); return; }
            // Selection queries must also work while playback is paused or queued.
            if (frame.startsWith('{"kind":"selectionRequest","request":')) {
                const { request } = JSON.parse(frame);
                void activeSelection(folder, root).catch(() => ({ error: "The selected file is unavailable." }))
                    .then(result => { if (!stopped && child.stdin.writable) child.stdin.write(JSON.stringify({ request, result }) + "\n"); });
                return;
            }
            if (!watchEnabled) return;
            const received = generation;
            const watchAtReceipt = watchGeneration;
            frames = frames.then(async () => {
                if (stopped || disposed || watchAtReceipt !== watchGeneration) return;
                const event = JSON.parse(frame);
                if (event?.version !== 1) return;
                const text = (value: unknown) => typeof value === "string" && value ? value : undefined;
                const agent = validProvider(event.agent) ? event.agent : undefined;
                const origin = agent === "codex" ? await origins.frame(event)
                    : { agent, session: text(event.session_id), subagent: text(event.agent_id), kind: undefined, title: undefined };
                if (stopped || disposed || watchAtReceipt !== watchGeneration) return;
                const details = { kind: text(event.agent_type) ?? origin.kind, title: text(event.agent_title) ?? origin.title, file: eventFile(event) };
                if (event.kind === "lifecycle") {
                    if (!agent || !origin.session) return;
                    if (event.phase === "sessionEnd") { tracker.endSession(agent, origin.session); saveActivity(); }
                    else observe(origin, { ...details, title: details.title ?? text(event.session_title),
                        ended: event.phase === "subagentStop" });
                    updateStatus();
                    return;
                }
                observe(origin, details);
                if (received === generation) {
                    if (agent === "codex" && origin.subagent) event.agent_id = origin.subagent;
                    const preview = event.tool === "Read" && event.phase === "finished" && !event.error
                        && event.output?.success !== false && typeof event.cwd === "string"
                        && typeof event.input?.file_path === "string" && !!details.file && await ownedBy(root, details.file);
                    const activity = preview ? { version: 1, kind: "preview", reason: "read", path: details.file, lines: null } : event;
                    enqueue(origin, () => stopped, activity.kind !== "preview",
                        (valid, receivedAt) => receiveHook(root, activity, origin, valid, receivedAt));
                }
            }).catch(error => log.warn(String(error)));
        });
        child.on("error", e => log.error(e.message));
        child.stdin.on("error", e => log.warn(e.message));
        child.stderr.on("data", data => log.warn(String(data).trim()));
        child.on("close", () => {
            stopped = true;
            folderMonitors.delete(root);
            stopMonitor();
            client.dispose();
            terminals.forEach(t => t.dispose());
            running.delete(key);
            starting.delete(key);
            ready.delete(key);
            if (!disposed) updateStatus();
        });
    }
    function startStructure(root: string, exe: string) {
        const dir = snapshotDir(root);
        if (!dir || structures.has(root) || !vscode.workspace.getConfiguration("owlr").get("structureSnapshots", true)) return;
        const tracker = new StructureTracker(owlrRunner(exe, root, dir), (group, change) => {
            groups.setStructure(group, change);
            const keep = groups.snapshots();
            if (tracker.latestId) keep.add(tracker.latestId);
            void pruneSnapshots(dir, keep);
        }, message => log.warn(message));
        tracker.onSnapshot = () => void MapPanel.current?.update();
        structures.set(root, { tracker, dir });
        void tracker.start();
    }
    function startFolder(folder: vscode.WorkspaceFolder) {
        void start(folder).catch(e => {
            log.error(String(e));
            if (starting.delete(folder.uri.toString()) && !disposed) updateStatus();
        });
    }
    function cancelPlayback() {
        generation++;
        playback.cancel();
        const previous = previewDocument;
        clearPreview();
        if (previous) queue = queue.then(() => playback.closePreview(previous)).catch(e => log.warn(String(e)));
        vscode.window.visibleTextEditors.forEach(editor => editor.setDecorations(mark, []));
    }
    function applyFollow() {
        const target = localTarget ?? globalTarget;
        if (!sameTarget(target, tracker.target)) {
            tracker.setTarget(target);
            if (target !== "off") lastOn = target;
            cancelPlayback();
            if (target !== "off") vscode.workspace.workspaceFolders?.forEach(startFolder);
        }
        updateStatus();
    }
    async function setFollow(target: FollowTarget | undefined) {
        localTarget = target;
        applyFollow();
        const writes = [context.workspaceState.update("followTarget", target)];
        if (target === undefined) writes.push(context.workspaceState.update("follow", undefined));
        await Promise.all(writes);
    }
    context.subscriptions.push(vscode.workspace.onDidSaveTextDocument(doc => {
        if (doc.uri.scheme !== "file") return;
        for (const [root, { tracker }] of structures) if (isInside(root, doc.uri.fsPath)) tracker.userSave();
    }), { dispose: () => structures.forEach(({ tracker }) => tracker.dispose()) },
    vscode.commands.registerCommand("owlr.showMap", () => MapPanel.show(context.extensionUri, mapSource)),
    groups.onDidChangeTreeData(() => void MapPanel.current?.update()),
    { dispose: () => MapPanel.current?.dispose() });
    context.subscriptions.push(mark, readMark, intentMark, playback, groups, log,
        vscode.commands.registerCommand("owlr.chooseFollow", async () => {
            const item = await vscode.window.showQuickPick(followChoices(),
                { title: "Follow an agent, session or subagent", matchOnDescription: true, matchOnDetail: true });
            if (item?.target) await setFollow(item.target);
        }),
        vscode.commands.registerCommand("owlr.toggleFollow", () => setFollow(tracker.target === "off" ? lastOn : "off")),
        vscode.workspace.onDidChangeConfiguration(event => {
            if (!event.affectsConfiguration("owlr.defaultFollow")) return;
            globalTarget = readDefault();
            applyFollow();
        }),
        vscode.workspace.onDidChangeTextDocument(e => {
            if (e.contentChanges.length && e.document.isDirty && e.document === vscode.window.activeTextEditor?.document) lastTyped = Date.now();
        }),
        vscode.workspace.onDidChangeWorkspaceFolders(e => {
            e.removed.forEach(folder => {
                starting.delete(folder.uri.toString());
                running.get(folder.uri.toString())?.();
            });
            e.added.forEach(startFolder);
            updateStatus();
        }),
        { dispose() {
            disposed = true;
            clearTimeout(statusTimer);
            if (saveTimer) { clearTimeout(saveTimer); void context.workspaceState.update("followActivity", tracker.saved()); }
            for (const stop of running.values()) stop();
        } }
    );
    const editorWatch = watchVsCodeSetting(enabled => {
        if (enabled === watchEnabled) return;
        watchEnabled = enabled;
        watchGeneration++;
        if (!enabled) cancelPlayback();
        for (const update of folderMonitors.values()) update();
        updateStatus();
    });
    context.subscriptions.push(editorWatch);
    updateStatus();
    vscode.workspace.workspaceFolders?.forEach(startFolder);
}
