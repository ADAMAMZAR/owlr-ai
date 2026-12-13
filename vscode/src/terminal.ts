import { existsSync } from "node:fs";
import * as path from "node:path";
import { stripVTControlCharacters } from "node:util";
import * as vscode from "vscode";
import { stripZshMarker, unixShell } from "./unix";
import type { Reply, Slot } from "./terminal-pool";

export type TerminalAgent = "codex" | "claude-code" | "generic";
const shellPath = unixShell();
const shellName = shellPath?.endsWith("/bash") ? "bash" : shellPath?.endsWith("/zsh") ? "zsh" : "PowerShell";
const tabs = {
    codex: { name: "Codex " + shellName, color: new vscode.ThemeColor("owlr.codexTerminal") },
    "claude-code": { name: "Claude Code " + shellName, color: new vscode.ThemeColor("owlr.claudeTerminal") },
    generic: { name: "Agent " + shellName, color: undefined }
};

function powerShell() {
    if (process.platform !== "win32") return "pwsh";
    const candidates = [
        path.join(process.env.ProgramFiles || "C:\\Program Files", "PowerShell/7/pwsh.exe"),
        path.join(process.env.LOCALAPPDATA || "", "Microsoft/WindowsApps/pwsh.exe")
    ];
    return candidates.find(p => path.isAbsolute(p) && existsSync(p)) || "powershell.exe";
}

function waitForShell(terminal: vscode.Terminal): Promise<vscode.TerminalShellIntegration> {
    if (terminal.shellIntegration) return Promise.resolve(terminal.shellIntegration);
    return new Promise((resolve, reject) => {
        const ready = vscode.window.onDidChangeTerminalShellIntegration(event => {
            if (event.terminal === terminal) { cleanup(); resolve(event.shellIntegration); }
        });
        const closed = vscode.window.onDidCloseTerminal(t => {
            if (t === terminal) { cleanup(); reject(new Error("Agent terminal was closed")); }
        });
        const timeout = setTimeout(() => {
            cleanup();
            reject(new Error("Shell integration did not start. Check terminal.integrated.shellIntegration.enabled."));
        }, 15000);
        function cleanup() { clearTimeout(timeout); ready.dispose(); closed.dispose(); }
    });
}

/** Each agent has its own numbered terminal tabs. */
export class AgentTerminal implements Slot, vscode.Disposable {
    private terminal?: vscode.Terminal;
    private running?: vscode.TerminalShellExecution;
    private claimed = false;
    private disposed = false;
    private initialized?: vscode.Terminal;
    private readonly subscriptions = [
        vscode.window.onDidStartTerminalShellExecution(e => {
            if (e.terminal === this.terminal) this.running = e.execution;
        }),
        vscode.window.onDidEndTerminalShellExecution(e => {
            if (e.execution !== this.running) return;
            this.running = undefined;
            // A command the user typed in the tab may have held back a queued one.
            if (!this.claimed) this.wake();
        }),
        vscode.window.onDidCloseTerminal(t => {
            if (t !== this.terminal) return;
            this.terminal = undefined; this.running = undefined; this.initialized = undefined;
            if (!this.claimed) this.wake();
        })
    ];

    constructor(private readonly cwd: string, private readonly owner: TerminalAgent,
        private readonly index = 0, private readonly wake: () => void = () => undefined) {}

    get idle() { return !this.claimed && !this.running && !this.disposed; }

    async run(command: string, reply: (message: Reply) => Promise<void>) {
        const tab = { ...tabs[this.owner] };
        if (this.index) tab.name += " " + (this.index + 1);
        if (this.claimed || this.running) { await reply({ error: tab.name + " is busy" }); return; }
        this.claimed = true;
        try {
            if (this.disposed || !vscode.workspace.isTrusted) throw new Error("Trusted workspace required");
            if (process.platform === "linux" && !shellPath) {
                throw new Error("Owlr AI needs Bash or zsh for VS Code terminal commands. On Alpine, install the bash package.");
            }
            // The tab is a real TTY, so git and gh would open an interactive pager
            // that waits for a key no agent can press. Both treat "cat" as no pager.
            this.terminal ??= vscode.window.createTerminal({
                ...tab, cwd: this.cwd, shellPath: shellPath ?? powerShell(), isTransient: true,
                env: {
                    GIT_PAGER: "cat", GH_PAGER: "cat",
                    ...(shellName === "zsh" && {
                        OWLR_USER_ZDOTDIR: process.env.ZDOTDIR ?? "",
                        ZDOTDIR: path.join(__dirname, "../shell")
                    })
                },
                location: vscode.TerminalLocation.Panel, iconPath: new vscode.ThemeIcon(shellName === "PowerShell" ? "terminal-powershell" : "terminal")
            });
            const terminal = this.terminal;
            terminal.show(true);
            await reply({ started: true });
            const shell = await waitForShell(terminal);
            if (this.running || this.disposed || terminal !== this.terminal) throw new Error("Terminal unavailable or busy");

            if (shellName === "PowerShell" && this.initialized !== terminal) {
                const script = path.join(__dirname, "../shell/agent-prompt.ps1").replace(/'/g, "''");
                if (await this.execute(terminal, shell, ". '" + script + "'", reply) !== 0) {
                    throw new Error("Could not initialize PowerShell exit reporting");
                }
                this.initialized = terminal;
            }
            const exit = await this.execute(terminal, shell, command, reply);
            await reply({ exit });
        } catch (error) {
            await reply({ error: error instanceof Error ? error.message : String(error) });
        } finally {
            this.claimed = false;
        }
    }

    private async execute(terminal: vscode.Terminal, shell: vscode.TerminalShellIntegration,
        command: string, reply: (message: Reply) => Promise<void>): Promise<number> {
        const listeners: vscode.Disposable[] = [];
        let finished = false;
        try {
            const execution = shell.executeCommand(command);
            const ended = new Promise<number | undefined>(resolve => {
                listeners.push(vscode.window.onDidEndTerminalShellExecution(e => {
                    if (e.execution === execution) resolve(e.exitCode);
                }));
            });
            const closed = new Promise<number>((resolve, reject) => listeners.push(vscode.window.onDidCloseTerminal(t => {
                if (t !== terminal) return;
                if (t.exitStatus?.reason === vscode.TerminalExitReason.Process && t.exitStatus.code !== undefined) resolve(t.exitStatus.code);
                else reject(new Error("Terminal closed during execution"));
            })));
            const output = (async () => {
                for await (const chunk of execution.read()) {
                    if (finished) break;
                    const text = stripVTControlCharacters(shellName === "zsh" ? stripZshMarker(chunk) : chunk);
                    if (text) await reply({ output: text });
                }
            })();
            // An explicit exit may close the PTY without ending the
            // execution's read iterator. The process status then completes the job.
            const exit = await Promise.race([Promise.all([ended, output]).then(([code]) => code), closed]);
            if (exit !== undefined) return exit;
            if (terminal.exitStatus?.code !== undefined) return terminal.exitStatus.code;
            throw new Error(shellName + " did not report an exit status");
        } finally { finished = true; listeners.forEach(l => l.dispose()); }
    }

    dispose() {
        this.disposed = true;
        this.terminal?.dispose();
        this.subscriptions.forEach(l => l.dispose());
    }
}
