import { ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import * as path from "node:path";

/** One serialized writer per tracked folder. Only the extension supplies
 * absolute paths, and the CLI rechecks every hint against the last scan. */
export class MapSession {
    private child?: ChildProcessWithoutNullStreams;
    private idle?: NodeJS.Timeout;
    private discarded = false;
    private legacy = false;
    private finish?: (success: boolean, error?: Error) => void;

    constructor(private exe: string, private root: string, private output: string, private timeout: number,
        private warn?: (message: string) => void) {}

    private start() {
        const child = spawn(this.exe, ["map", this.root, "--session", "--out", this.output],
            { windowsHide: true, stdio: "pipe" });
        this.child = child;
        const lines = createInterface({ input: child.stdout });
        let acknowledged = false;
        lines.on("line", line => {
            if (this.child !== child || (line !== "scanned" && line !== "updated")) return;
            acknowledged = true;
            this.finish?.(true);
        });
        child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
            if (!acknowledged && /usage: owlr map|unknown .*session/i.test(chunk)) this.legacy = true;
            else if (chunk.trim()) this.warn?.(chunk.trim());
        });
        child.stdin.on("error", () => { /* An older CLI can close stdin before reading the first request. */ });
        child.on("error", error => {
            if (this.child === child) this.finish?.(false, error);
        });
        child.on("close", () => {
            lines.close();
            if (this.child !== child) return;
            this.child = undefined;
            // A previous CLI has no session protocol. Retry via its regular
            // snapshot command, then use that path directly for this folder.
            if (!acknowledged) this.legacy = true;
            this.finish?.(false);
        });
        return child;
    }

    async snapshot(files?: readonly string[]): Promise<boolean> {
        if (this.discarded) throw Error("Map session disposed");
        if (this.legacy) return false;
        if (this.finish) throw Error("Concurrent map session request");
        clearTimeout(this.idle);
        const child = this.child ?? this.start();
        const relative = files?.map(file => path.relative(this.root, file).split(path.sep).join("/"));
        const request = JSON.stringify(relative?.length ? relative : null);
        return new Promise<boolean>((resolve, reject) => {
            const timer = setTimeout(() => {
                this.stop();
                this.finish?.(false, Error("Map snapshot timed out"));
            }, this.timeout);
            this.finish = (ok, error) => {
                clearTimeout(timer);
                this.finish = undefined;
                if (ok) this.idle = setTimeout(() => this.stop(), 60_000);
                if (error) reject(error);
                else resolve(ok);
            };
            child.stdin.write((Buffer.byteLength(request) < 1 << 20 ? request : "null") + "\n");
        });
    }

    private stop() {
        clearTimeout(this.idle);
        const child = this.child;
        this.child = undefined;
        child?.stdin.end();
        child?.kill();
    }

    dispose() {
        this.discarded = true;
        this.stop();
        this.finish?.(false, Error("Map session disposed"));
    }
}
