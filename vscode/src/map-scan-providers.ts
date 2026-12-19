import * as vscode from "vscode";
import { constants } from "node:fs";
import { access, realpath, stat } from "node:fs/promises";
import * as path from "node:path";

export const providerNames = { codex: "Codex", "claude-code": "Claude Code", gemini: "Gemini" };
export type Provider = keyof typeof providerNames;
export type Cli = Provider | "antigravity-cli";
export type Route =
    | { kind: "cli"; agent: Cli; binary?: string }
    | { kind: "model"; agent: `${Provider}-ide`; models: vscode.LanguageModelChat[] }
    | { kind: "desktop"; agent: "gemini-ide" };
export interface Capabilities {
    version: number;
    agents: string[];
    agentSources?: Partial<Record<Cli, string>>;
    editorAgents?: string[];
    antigravityDesktop?: boolean;
}

const providers: Provider[] = ["codex", "claude-code", "gemini"];

function inside(folder: string, file: string) {
    const relative = path.relative(folder, file);
    return !path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + path.sep);
}

/** Use only the active editor's installed extension, never a project setting,
 * a guessed extensions directory or a path received from the webview. */
async function bundled(provider: "codex" | "claude-code", roots: string[]) {
    const extension = vscode.extensions?.getExtension(provider === "codex" ? "openai.chatgpt" : "anthropic.claude-code");
    if (extension?.extensionUri.scheme !== "file") return;
    const platform = process.platform === "win32" ? "windows" : process.platform === "darwin" ? "macos" : "linux";
    const arch = process.arch === "arm64" ? "aarch64" : "x86_64";
    const suffix = process.platform === "win32" ? ".exe" : "";
    const file = provider === "codex" ? "bin/" + platform + "-" + arch + "/codex" : "resources/native-binary/claude";
    try {
        const base = await realpath(extension.extensionUri.fsPath);
        const candidate = path.join(base, file + suffix);
        const binary = await realpath(candidate);
        if (binary.includes(path.delimiter) || !inside(base, binary) || path.relative(binary, candidate)
            || !(await stat(binary)).isFile()) return;
        const workspaces = await Promise.all(roots.map(root => realpath(root)));
        if (workspaces.some(root => inside(root, binary))) return;
        await access(binary, constants.X_OK);
        return binary;
    } catch { return; }
}

function matches(provider: Provider, chat: vscode.LanguageModelChat) {
    const vendor = chat.vendor.toLowerCase();
    const names = [chat.family, chat.id];
    if (provider === "gemini") return /^(google|google-antigravity|antigravity|gemini)$/.test(vendor)
        && names.some(name => /^gemini(?:[-. ]|$)/i.test(name));
    if (provider === "claude-code") return /^(anthropic|anthropic\.claude-code)$/.test(vendor)
        && names.some(name => /^claude(?:[-. ]|$)/i.test(name));
    return /^(openai|openai\.chatgpt|codex)$/.test(vendor)
        && names.some(name => /^(?:gpt-[\d.]+-)?codex(?:[-. ]|$)/i.test(name));
}

async function chatModels() {
    try { return await vscode.lm?.selectChatModels() ?? []; }
    catch { return []; }
}

export async function scanProviders(plan: Capabilities, roots: string[]) {
    let models: ReturnType<typeof chatModels> | undefined;
    return Promise.all(providers.map(async provider => {
        const label = providerNames[provider];
        const option = (route: Route | undefined, description: string) =>
            ({ label, provider, route, description, disabled: !route });
        const cli = provider === "gemini" && plan.agents.includes("antigravity-cli") ? "antigravity-cli" : provider;
        if (plan.agents.includes(cli)) {
            const source = plan.agentSources?.[cli] === "desktop" ? "Desktop · bundled CLI"
                : cli === "antigravity-cli" && plan.agentSources?.[cli] === "extension" ? "Antigravity · Google extension backend"
                : cli === "antigravity-cli" ? "Antigravity CLI" : label + " CLI";
            return option({ kind: "cli", agent: cli }, source);
        }
        if (provider !== "gemini") {
            const binary = await bundled(provider, roots);
            if (binary) return option({ kind: "cli", agent: provider, binary }, "IDE extension · bundled CLI");
        }
        const agent = `${provider}-ide` as const;
        if (plan.version !== 1 && Array.isArray(plan.editorAgents) && plan.editorAgents.includes(agent)) {
            const compatible = (await (models ??= chatModels())).filter(model => matches(provider, model));
            if (compatible.length) return option({ kind: "model", agent, models: compatible }, "IDE · direct model access");
            if (provider === "gemini" && plan.antigravityDesktop === true)
                return option({ kind: "desktop", agent: "gemini-ide" }, "Antigravity Desktop · press Enter for each request");
        } else if (provider === "gemini") {
            return option(undefined, "Unavailable · update Owlr AI and its Owlr binary for editor support");
        }
        return option(undefined, provider === "gemini"
            ? "Unavailable · open the Google Antigravity extension to finish setup or use a Google CLI"
            : "Unavailable · no compatible CLI, Desktop agent or IDE extension detected");
    }));
}
