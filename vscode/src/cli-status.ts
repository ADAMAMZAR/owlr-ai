import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { bundledCli, bundledInstaller, installedCli, resolveCli } from "./cli";
import { validProvider } from "./follow";

const exec = promisify(execFile);
const options = { windowsHide: true, timeout: 5000, maxBuffer: 4096 };

// The extension and CLI have independent versions. Compare actual binaries
// so checking for an update works offline, including with a custom CARGO_HOME.
async function version(file: string) {
    const result = await exec(file, ["--version"], options).catch(() => undefined);
    return result && /^owlr (\d+\.\d+\.\d+(?:-[\w.-]+)?)(?:\+[\w.-]+)?$/.exec(result.stdout.trim())?.[1];
}

function compareVersions(a: string, b: string) {
    const [left, ...preA] = a.split("-");
    const [right, ...preB] = b.split("-");
    const core = left.localeCompare(right, "en", { numeric: true });
    if (core) return core;
    if (!preA.length || !preB.length) return preB.length - preA.length;
    return preA.join("-").localeCompare(preB.join("-"), "en", { numeric: true });
}

export type CliStatus = {
    label: string;
    detail: string;
    action?: "Install CLI Globally" | "Update CLI" | "Reinstall CLI";
    canReinstall?: boolean;
};

export async function inspectCli(extensionPath: string, readVersion = version): Promise<CliStatus> {
    const current = resolveCli(extensionPath);
    const bundled = bundledCli(extensionPath);
    const installer = bundledInstaller(extensionPath);
    const global = current === installedCli();
    const [active, available] = await Promise.all([
        readVersion(current), bundled && current !== bundled ? readVersion(bundled) : undefined
    ]);
    if (current === bundled) {
        return {
            label: active ? "Bundled v" + active : "Unavailable",
            detail: active ? "Global CLI not installed." : "Could not run the bundled CLI.",
            action: active && installer ? "Install CLI Globally" : undefined
        };
    }
    const label = (global ? "Global" : "PATH") + (active ? " v" + active : " unavailable");
    if (!bundled) return { label, detail: active ? "No bundled CLI to compare." : "Install owlr with Cargo, then check again." };
    if (!available) return { label, detail: "Could not verify the bundled CLI." };
    if (!active) return { label, detail: "Could not run the global CLI.", action: installer ? "Reinstall CLI" : undefined };
    const order = compareVersions(active, available);
    if (order < 0) return { label, detail: "Update available · v" + available, action: installer ? "Update CLI" : undefined };
    return { label, detail: order === 0 ? "Up to date" : "Newer than bundled v" + available,
        canReinstall: order === 0 && !!installer };
}

export async function discoverAgents(extensionPath: string) {
    // Older global installations can still run the listener without supporting discovery.
    const file = bundledCli(extensionPath) ?? resolveCli(extensionPath);
    try {
        const { stdout } = await exec(file, ["agents", "--json"], options);
        const agents: unknown = JSON.parse(stdout).agents;
        if (!Array.isArray(agents) || !agents.every(validProvider)) return;
        // The two Gemini apps share a follow target but have different hook files.
        return new Set<string>(agents);
    } catch { return undefined; }
}
