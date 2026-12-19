import * as vscode from "vscode";
import { GeminiDesktop } from "./map-gemini-file";
import type { ScanUI } from "./map-scan-ui";
import type { AskEditor } from "./map-scan-editor";

function answer(text: string): string | undefined {
    if (Buffer.byteLength(text) > 65536) return;
    const raw = text.trim().replace(/^```(?:json)?\s*\n([\s\S]*)\n```$/i, "$1");
    try {
        const value = JSON.parse(raw);
        // Preserve the exact numbers and keys for Rust's schema validation.
        if (value && typeof value === "object" && !Array.isArray(value)) return raw.replace(/[\r\n]/g, " ");
    } catch { /* Never extract JSON from arbitrary chat text. */ }
}

async function request(chat: vscode.LanguageModelChat, prompt: string, signal: AbortSignal) {
    const token = new vscode.CancellationTokenSource();
    const cancel = () => token.cancel();
    signal.addEventListener("abort", cancel);
    const timer = setTimeout(cancel, 120000);
    try {
        const result = await chat.sendRequest([vscode.LanguageModelChatMessage.User(prompt)], {}, token.token);
        let text = "";
        for await (const chunk of result.text) {
            text += chunk;
            if (text.length > 65536) break;
        }
        if (!token.token.isCancellationRequested) return text;
    } catch {
        throw Error("The editor model did not complete the request. Check model access and sign-in.");
    } finally {
        clearTimeout(timer);
        signal.removeEventListener("abort", cancel);
        token.dispose();
    }
}

async function sendToDesktop(instructions: string) {
    const link = vscode.Uri.parse("antigravity://open?prompt=" + encodeURIComponent(instructions));
    if (!await vscode.env.openExternal(link).then(opened => opened, () => false))
        throw Error("Could not open Antigravity Desktop.");
}

export function editorAgent(ui: ScanUI, agent: vscode.LanguageModelChat | GeminiDesktop, maxRounds: number,
    valid: () => boolean, provider: string, channel: string): AskEditor {
    let round = 0;
    const detail = agent instanceof GeminiDesktop
        ? "Select this repository and Gemini in Antigravity Desktop. Press Enter to send each prepared message. Check for file approvals."
        : undefined;
    return async (prompt, processSignal) => {
        if (processSignal.aborted || !valid()) return;
        if (++round > maxRounds) throw Error("The scan exceeded its reviewed request count.");
        return ui.editorRequest(round, provider, channel, detail, async stop => {
            const signal = AbortSignal.any([processSignal, stop]);
            const active = () => !signal.aborted && valid();
            if (!active()) return;
            try {
                let reply: string | undefined;
                if (agent instanceof GeminiDesktop) {
                    reply = await agent.exchange(round, prompt, () => sendToDesktop(agent.instructions(round)), active);
                } else reply = await request(agent, prompt, signal);
                if (!active()) return;
                const json = reply && answer(reply);
                if (!json) throw Error(provider + " must return a JSON object of at most 64 KiB.");
                return json;
            } catch (error) {
                if (active()) throw error;
            }
        });
    };
}
