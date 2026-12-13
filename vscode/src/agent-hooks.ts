import { execFile } from "node:child_process";
import { homedir } from "node:os";
import * as path from "node:path";
import { promisify } from "node:util";
import { installedCli } from "./cli";

export const hookNames = {
    codex: "Codex", "claude-code": "Claude Code", gemini: "Gemini CLI", antigravity: "Gemini (Antigravity)"
};
export type Provider = keyof typeof hookNames;
export const providers = Object.keys(hookNames) as Provider[];
export type HookStatus = {
    label: string; detail?: string; command?: string; action?: string; revision?: string; needsUpdate?: boolean;
};
type Agent = Exclude<Provider, "codex">;

export const settingsFiles = [
    path.join(process.env.CLAUDE_CONFIG_DIR || path.join(homedir(), ".claude"), "settings.json"),
    path.join(process.env.GEMINI_CLI_HOME || homedir(), ".gemini", "settings.json"),
    path.join(homedir(), ".gemini", "config", "hooks.json")
];

const events = {
    "claude-code": "SessionStart, SessionEnd, SubagentStart, SubagentStop and PostToolUse (Edit and Write)",
    gemini: "BeforeTool and AfterTool for file edits and AfterTool for reads",
    antigravity: "PreToolUse and PostToolUse for file edits and PostToolUse for reads"
};

const exec = promisify(execFile);

// The installed CLI builds the command from its own stable path and merges
// only its hooks under the setup lock, after checking the displayed revision.
async function request(agent: Agent, revision?: string) {
    const args = ["hooks", "--agent", agent, "--json"];
    if (revision) args.push("--enable", revision);
    const { stdout } = await exec(installedCli(), args, {
        cwd: homedir(), windowsHide: true, timeout: 8000, maxBuffer: 16384
    });
    return JSON.parse(stdout);
}

export async function inspectAgentHooks(agent: Agent, read = request): Promise<HookStatus> {
    try {
        const { active, total, action, command, revision } = await read(agent);
        if (total !== (agent === "claude-code" ? 5 : 2) || !Number.isInteger(active) || active < 0 || active > total
            || typeof command !== "string" || !command || typeof revision !== "string" || !/^[a-f0-9]{64}$/.test(revision)) {
            throw Error("Invalid hook status");
        }
        const count = active + "/" + total;
        if (action === null && active === total) return { label: "Enabled · " + count };
        if (action === "review") return { label: "Review required", detail: "Check for shared or customized hooks in " + hookNames[agent] + "." };
        if (action === "global" && agent !== "antigravity") {
            return { label: "Disabled globally", revision, action: "Enable " + hookNames[agent] + " hooks",
                detail: "Turning on hook support for this account also allows other configured hooks to run." };
        }
        if (action !== "setup" && action !== "enable") throw Error("Unknown hook action");
        return {
            label: (action === "setup" ? "Not configured · " : "Disabled · ") + count,
            action: action === "setup" ? "Set up hooks" : "Enable all",
            detail: "Run this command for " + events[agent] + " across your projects.",
            revision, command
        };
    } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
            return { label: "CLI required", detail: "Install the global Owlr CLI to manage hooks." };
        }
        if ((error as { code?: number })?.code === 2) {
            return { label: "CLI update required", detail: "Update the global Owlr CLI to manage hooks.", needsUpdate: true };
        }
        return { label: "Unable to verify", detail: "Check the user hook settings in " + hookNames[agent] + "." };
    }
}

export async function enableAgentHooks(agent: Agent, revision: string) {
    try { await request(agent, revision); }
    catch { throw Error("Could not update " + hookNames[agent] + " hooks. Review the refreshed settings and try again."); }
}
