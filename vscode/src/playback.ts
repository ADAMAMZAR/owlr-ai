import * as vscode from "vscode";
import { Replay } from "./replay";
import type { Provider } from "./follow";

const scheme = "owlr-playback";
export type PlaybackAgent = "Codex" | "Claude Code" | "Gemini" | Provider;

// VS Code has no overlay API for editors. It copies `textDecoration` into the
// ::before/::after rule unescaped, so the declarations after "none" take the
// caret and its name tag out of the text flow: the line never shifts.
function css(...declarations: string[]) { return ["none", ...declarations].join("; "); }

// A thin caret with the agent's name in a tag above it, or below it on the
// first visible line, where a tag above would be clipped.
function agentCursor(name: string, color: string, below: boolean) {
    return vscode.window.createTextEditorDecorationType({
        before: {
            contentText: name, color: "#ffffff", backgroundColor: color,
            textDecoration: css(
                "position: absolute", "z-index: 10", "pointer-events: none", "white-space: nowrap",
                below ? "top: 100%" : "top: 0", below ? "transform: none" : "transform: translateY(-100%)",
                below ? "border-radius: 0 4px 4px 4px" : "border-radius: 4px 4px 4px 0",
                "margin-left: -1px", "padding: 1px 6px",
                "font-family: var(--vscode-font-family)", "font-size: 11px", "font-weight: 600", "line-height: 15px",
                "box-shadow: 0 1px 3px rgba(0, 0, 0, 0.35)"
            )
        },
        after: {
            contentText: "", backgroundColor: color,
            textDecoration: css("position: absolute", "z-index: 10", "pointer-events: none",
                "top: 0", "height: 100%", "width: 2px", "margin-left: -1px")
        },
        rangeBehavior: vscode.DecorationRangeBehavior.ClosedClosed
    });
}

const agentColors: Record<PlaybackAgent, string> = { Codex: "#1f6feb", "Claude Code": "#c15f3c", Gemini: "#5377cc" };

interface Session {
    editor: vscode.TextEditor;
    replay: Replay;
    cursor: { above: vscode.TextEditorDecorationType; below: vscode.TextEditorDecorationType };
    paused: boolean;
    /** Time left, and total, to show a selection of whole lines before it is deleted. */
    hold?: { left: number; total: number };
    finish: (showResult: boolean) => void;
}

export class Playback implements vscode.TextDocumentContentProvider, vscode.Disposable {
    private readonly changes = new vscode.EventEmitter<vscode.Uri>();
    readonly onDidChange = this.changes.event;
    private readonly frames = new Map<string, string>();
    // Looks like an editor selection even though the playback editor never takes focus.
    private readonly selectionMark = vscode.window.createTextEditorDecorationType({
        isWholeLine: true, backgroundColor: new vscode.ThemeColor("editor.selectionBackground")
    });
    private readonly speedButton = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 12);
    private readonly pauseButton = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 11);
    private readonly skipButton = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 10);
    private session?: Session;
    private readonly subscriptions: vscode.Disposable[];

    constructor(private readonly log: vscode.LogOutputChannel, private readonly editorColumn: () => vscode.ViewColumn | undefined) {
        this.speedButton.command = "owlr.setSpeed";
        this.speedButton.tooltip = "Typing speed";
        this.pauseButton.command = "owlr.pausePlayback";
        this.skipButton.command = "owlr.skipPlayback";
        this.skipButton.text = "$(debug-step-over) Skip to Result";
        this.subscriptions = [
            vscode.workspace.registerTextDocumentContentProvider(scheme, this),
            vscode.commands.registerCommand("owlr.setSpeed", () => this.chooseSpeed()),
            vscode.commands.registerCommand("owlr.pausePlayback", () => {
                if (!this.session) return;
                this.session.paused = !this.session.paused;
                this.controls();
                this.log.info(this.session.paused ? "Playback paused" : "Playback resumed");
            }),
            vscode.commands.registerCommand("owlr.skipPlayback", () => {
                if (this.session) this.log.info("Playback skipped to result");
                this.session?.finish(true);
            }),
            vscode.workspace.onDidChangeConfiguration(e => {
                if (e.affectsConfiguration("owlr.charactersPerSecond")) this.controls();
            }),
            vscode.workspace.onDidChangeTextDocument(e => {
                if (this.session?.editor.document === e.document) this.paintCursor();
            }),
            vscode.workspace.onDidCloseTextDocument(doc => {
                if (doc.uri.scheme !== scheme) return;
                this.frames.delete(doc.uri.toString());
                if (this.session?.editor.document === doc) this.cancel();
            }),
            vscode.window.onDidChangeVisibleTextEditors(editors => {
                if (this.session && !editors.includes(this.session.editor)) this.cancel();
            })
        ];
    }

    private uri(doc: vscode.TextDocument) { return doc.uri.with({ scheme }); }
    provideTextDocumentContent(uri: vscode.Uri) { return this.frames.get(uri.toString()) ?? ""; }
    snapshot(doc: vscode.TextDocument) { return this.frames.get(this.uri(doc).toString()); }

    private setFrame(uri: vscode.Uri, text: string) {
        this.frames.set(uri.toString(), text);
        this.changes.fire(uri);
    }
    private async open(doc: vscode.TextDocument, text: string) {
        const uri = this.uri(doc);
        this.setFrame(uri, text);
        let virtual = await vscode.workspace.openTextDocument(uri);
        if (virtual.languageId !== doc.languageId) virtual = await vscode.languages.setTextDocumentLanguage(virtual, doc.languageId);
        // Changing language can close and reopen the same virtual URI.
        this.setFrame(uri, text);
        return vscode.window.showTextDocument(virtual, { viewColumn: this.editorColumn(), preview: true, preserveFocus: true });
    }
    preview(doc: vscode.TextDocument) { return this.open(doc, doc.getText().replace(/\r\n/g, "\n")); }

    private get speed() {
        return Math.max(1, Math.min(500, vscode.workspace.getConfiguration("owlr").get<number>("charactersPerSecond", 30)));
    }
    private async chooseSpeed() {
        const value = await vscode.window.showInputBox({
            title: "Typing speed", prompt: "Characters per second (1–500)", value: String(this.speed),
            validateInput: s => /^\d+$/.test(s) && +s >= 1 && +s <= 500 ? undefined : "Enter a whole number from 1 to 500"
        });
        if (value !== undefined) {
            const config = vscode.workspace.getConfiguration("owlr");
            const target = config.inspect("charactersPerSecond")?.workspaceValue !== undefined
                ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global;
            await config.update("charactersPerSecond", Number(value), target);
        }
    }
    private controls() {
        if (!this.session) {
            this.speedButton.hide(); this.skipButton.hide(); this.pauseButton.hide(); return;
        }
        this.speedButton.text = `$(dashboard) ${this.speed} chars/s`;
        this.pauseButton.text = this.session.paused ? "$(play) Resume" : "$(debug-pause) Pause";
        this.speedButton.show(); this.pauseButton.show(); this.skipButton.show();
    }
    private paintCursor() {
        if (!this.session) return;
        const { editor, replay, cursor, hold } = this.session;
        const text = replay.text;
        // The model uses LF offsets even in a Windows editor using CRLF.
        const at = (offset: number) => {
            const left = text.slice(0, offset);
            const line = left.split("\n").length - 1;
            return editor.document.validatePosition(new vscode.Position(line, left.length - left.lastIndexOf("\n") - 1));
        };
        let caret = replay.cursor;
        const selected: vscode.Range[] = [];
        if (replay.selection) {
            const { start, end } = replay.selection;
            // Extend the selection upwards a line at a time, like Shift+Up from the
            // end of the block, then leave it on screen until it is deleted.
            const stops = [start];
            for (let i = text.indexOf("\n", start); i >= 0 && i + 1 < end; i = text.indexOf("\n", i + 1)) stops.push(i + 1);
            const grown = hold ? Math.min(1, (hold.total - hold.left) / (hold.total * 0.6)) : 1;
            caret = stops[stops.length - Math.max(1, Math.ceil(grown * stops.length))];
            // At the end of a file without a final newline the block starts with
            // the line break after the last kept line, which stays unselected.
            const first = at(caret).line + (caret > 0 && text[caret - 1] !== "\n" ? 1 : 0);
            const last = at(end - 1).line;
            if (first <= last) selected.push(new vscode.Range(first, 0, last, 0));
        }
        const pos = at(caret);
        const range = new vscode.Range(pos, pos);
        // A tag above the first visible line would be clipped by the editor.
        const below = pos.line === 0 || pos.line === editor.visibleRanges[0]?.start.line;
        editor.selection = new vscode.Selection(pos, pos);
        editor.setDecorations(this.selectionMark, selected);
        editor.setDecorations(below ? cursor.above : cursor.below, []);
        editor.setDecorations(below ? cursor.below : cursor.above, [range]);
        editor.revealRange(range, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
    }

    /**
     * Plays the replay, speeding up beyond the configured speed when needed to
     * end by `deadline()` (a timestamp, read on every frame so that it can move
     * closer while the agent keeps working). Past the deadline it jumps to the result.
     */
    async play(doc: vscode.TextDocument, replay: Replay, agent: PlaybackAgent, valid: () => boolean,
        label: string = agent, deadline: () => number = () => Infinity) {
        const editor = await this.open(doc, replay.text);
        if (!valid()) return false;
        this.log.info("Playback started", agent, vscode.workspace.asRelativePath(doc.uri), this.speed, "chars/s");
        return new Promise<boolean>(resolve => {
            const color = Object.hasOwn(agentColors, agent) ? agentColors[agent] : "#598a70";
            const cursor = { above: agentCursor(label, color, false), below: agentCursor(label, color, true) };
            let last = Date.now(), credit = 0;
            const timer = setInterval(() => {
                if (!valid()) { this.cancel(); return; }
                const session = this.session;
                const now = Date.now(), elapsed = Math.min(now - last, 150);
                last = now;
                if (!session || session.paused) return;
                const left = deadline() - now;
                if (left <= 0) { this.log.info("Playback caught up with the agent"); session.finish(true); return; }
                // Selection holds count as time the remaining text must fit around.
                const speed = Math.max(this.speed, replay.remaining * 1000 / left);
                if (session.hold) {
                    session.hold.left -= elapsed;
                    if (session.hold.left > 0) { this.paintCursor(); return; }
                    // The selection has been shown: delete it now, without a burst of typing after.
                    session.hold = undefined;
                    credit = 1;
                } else credit += elapsed * speed / 1000;
                const count = Math.floor(credit);
                if (!count) return;
                credit -= count;
                const previous = replay.text;
                replay.step(count);
                if (replay.selection) {
                    const total = Math.min(1000, Math.max(300, 15000 / this.speed), left / 4);
                    session.hold = { left: total, total };
                }
                if (previous === replay.text) this.paintCursor();
                else this.setFrame(editor.document.uri, replay.text);
                if (replay.done) session.finish(true);
            }, 40);
            this.session = { editor, replay, cursor, paused: false, finish: showResult => {
                clearInterval(timer);
                this.session = undefined;
                cursor.above.dispose();
                cursor.below.dispose();
                editor.setDecorations(this.selectionMark, []);
                this.controls();
                resolve(showResult);
            } };
            this.controls();
            this.paintCursor();
        });
    }

    async closePreview(doc: vscode.TextDocument) {
        const key = this.uri(doc).toString();
        const tabs = vscode.window.tabGroups.all.flatMap(group => group.tabs.filter(tab =>
            tab.input instanceof vscode.TabInputText && tab.input.uri.toString() === key));
        if (tabs.length) await vscode.window.tabGroups.close(tabs, true);
        this.frames.delete(key);
    }
    cancel() { this.session?.finish(false); }
    dispose() {
        this.cancel();
        for (const resource of [...this.subscriptions, this.changes, this.selectionMark, this.speedButton, this.pauseButton, this.skipButton]) resource.dispose();
        this.frames.clear();
    }
}
