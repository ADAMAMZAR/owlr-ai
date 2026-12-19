import { spawn } from "node:child_process";

export type AskEditor = (prompt: string, signal: AbortSignal) => Promise<string | undefined>;

/** Rust owns the review. Answer each request before it prepares the next one.
 * Stream the frames so a large workspace never buffers all prompts at once. */
export function runEditorScan(exe: string, args: string[], timeout: number, ask: AskEditor,
    progress: (chunk: string) => void): Promise<unknown> {
    return new Promise((resolve, reject) => {
        const child = spawn(exe, args, { windowsHide: true, timeout });
        const controller = new AbortController();
        let line = "", reason = "", waiting = false, cancelled = false;
        let result: unknown;
        const invalid = "Invalid editor scan response. Update the Owlr extension and CLI together.";
        const fail = (error: Error) => {
            reject(error);
            controller.abort();
            child.kill();
        };
        child.on("error", () => fail(Error("Could not start the Owlr CLI.")));
        child.stdin.on("error", () => fail(Error("Could not return the answer to Owlr.")));
        child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
            progress(chunk);
            reason = (reason + chunk).slice(-4096);
        });
        child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
            line += chunk;
            // A joint prompt is at most 256 KiB before JSON escaping.
            if (line.length > (2 << 20) || waiting || cancelled || result !== undefined) return fail(Error(invalid));
            if (!line.includes("\n")) return;
            let frame;
            try { frame = JSON.parse(line); }
            catch { return fail(Error(invalid)); }
            line = "";
            if (frame?.initialized === true) {
                result = frame;
                child.stdin.end();
                return;
            }
            if (typeof frame?.prompt !== "string" || !frame.prompt) return fail(Error(invalid));
            waiting = true;
            void ask(frame.prompt, controller.signal).then(answer => {
                if (controller.signal.aborted) return;
                waiting = false;
                if (answer === undefined) {
                    cancelled = true;
                    child.stdin.end();
                    return;
                }
                if (answer.includes("\n") || Buffer.byteLength(answer) > 65536) return fail(Error(invalid));
                child.stdin.write(answer + "\n");
            }).catch(fail);
        });
        child.on("close", code => {
            controller.abort();
            if (cancelled) return resolve(undefined);
            if (code !== 0) return reject(Error(reason.replace(/^owlr-scan .*$/gm, "").trim().slice(-360)
                || "Owlr CLI unavailable or timed out."));
            if (line || waiting || result === undefined) return reject(Error(invalid));
            resolve(result);
        });
    });
}
