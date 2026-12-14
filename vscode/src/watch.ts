import { existsSync, watch, watchFile, unwatchFile, FSWatcher } from "node:fs";
import { execFile } from "node:child_process";
import { homedir } from "node:os";
import * as path from "node:path";

/** Observe the same per-user markers that `owlr watch` updates. */
export function watchVsCodeSetting(onChange: (enabled: boolean) => void, home = homedir()) {
    return watchSetting("vscode", onChange, home);
}

export function watchSetting(target: "terminal" | "vscode", onChange: (enabled: boolean) => void, home = homedir()) {
    const dir = path.join(home, ".owlr");
    const name = target + "-watch.off";
    const marker = path.join(dir, name);
    let previous: boolean | undefined;
    function refresh() {
        const enabled = !existsSync(marker);
        if (previous !== enabled) {
            previous = enabled;
            onChange(enabled);
        }
    }
    let watcher: FSWatcher | undefined;
    // macOS starts watching a moment after this call returns, and a switch in
    // between would go unnoticed until the next one.
    const recheck = setTimeout(refresh, 1000).unref();
    function poll() {
        watcher?.close();
        watcher = undefined;
        watchFile(marker, { persistent: false, interval: 250 }, refresh);
        refresh();
    }
    try {
        watcher = watch(dir, { persistent: false }, (_, file) => {
            if (!file || file === name) refresh();
        });
        watcher.once("error", poll);
    } catch {
        // A new installation may not have a settings directory yet.
        poll();
    }
    refresh();
    function set(cli: string, enabled: boolean) {
        return new Promise<void>((resolve, reject) => {
            execFile(cli, ["watch", target, enabled ? "on" : "off"], { windowsHide: true, timeout: 5000 },
                (error, _stdout, stderr) => {
                    refresh();
                    if (error) reject(new Error(stderr.trim() || error.message));
                    else if (previous !== enabled) reject(new Error("The watch setting did not change."));
                    else resolve();
                });
        });
    }
    return { set, dispose() {
        clearTimeout(recheck);
        if (watcher) watcher.close();
        else unwatchFile(marker, refresh);
    } };
}
