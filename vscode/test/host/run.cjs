// Opens a separate VS Code with this extension and the CLI from target/debug,
// and runs live.cjs inside it. Agents are simulated: nothing leaves the temporary folder.
const { spawn, execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const extension = path.resolve(__dirname, "../..");
const exe = process.platform === "win32" ? "owlr.exe" : "owlr";
const cli = path.resolve(extension, "../target/debug", exe);

function editor() {
    if (process.env.VSCODE_EXECUTABLE) return process.env.VSCODE_EXECUTABLE;
    if (process.platform === "darwin") {
        // The `code` command is a script inside the application.
        const contents = path.resolve(fs.realpathSync(execFileSync("which", ["code"], { encoding: "utf8" }).trim()), "../../../..");
        const [name] = fs.readdirSync(path.join(contents, "MacOS"));
        return path.join(contents, "MacOS", name);
    }
    throw Error("Set VSCODE_EXECUTABLE to the VS Code program.");
}

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "owlr-")));
const at = (...parts) => path.join(dir, ...parts);
const demo = process.argv.includes("--demo-map");
const map = demo || process.argv.includes("--map");
for (const folder of ["cargo/bin", "user/User", "workspace", "home"]) fs.mkdirSync(at(folder), { recursive: true });
fs.copyFileSync(cli, at("cargo/bin", exe));
if (map && !demo) {
    // Discovery fixture only. The test stops at the provider picker.
    fs.mkdirSync(at("home/.gemini/bin"), { recursive: true });
    fs.copyFileSync(cli, at("home/.gemini/bin", process.platform === "win32" ? "agy.exe" : "agy"));
}
fs.writeFileSync(at("user/User/settings.json"), JSON.stringify({
    // The live fixtures stream LF, including new files with no disk EOL to inherit.
    ...(!map && { "files.eol": "\n" }),
    "owlr.defaultFollow": "auto", "owlr.structureSnapshots": false, "workbench.startupEditor": "none",
    "telemetry.telemetryLevel": "off", "update.mode": "none", "extensions.autoCheckUpdates": false
}));
const env = { ...process.env, HOME: at("home"), USERPROFILE: at("home"), CARGO_HOME: at("cargo"),
    CODEX_HOME: at("home/.codex"), CLAUDE_CONFIG_DIR: at("home/.claude"), OWLR_TEST_LOG: at("result.log") };
for (const name of Object.keys(env)) if (/^(ELECTRON_|VSCODE_|CLAUDE_CODE|OWLR_PORT)/.test(name)) delete env[name];
const workspace = map ? require("./map-fixture.cjs").create(at) : at("workspace");
const tests = demo ? [] : ["--extensionTestsPath=" + path.join(__dirname, map ? "map.cjs" : "live.cjs"), "--disable-workspace-trust"];
if (demo) console.log("Open Owlr AI: Show Project Map in the temporary VS Code window. Closing the window removes the demo.");
const child = spawn(editor(), [workspace, "--extensionDevelopmentPath=" + extension, ...tests,
    "--user-data-dir=" + at("user"), "--extensions-dir=" + at("extensions"),
    "--skip-welcome", "--skip-release-notes", "--use-inmemory-secretstorage"], { env, stdio: "ignore" });
const deadline = demo ? undefined : setTimeout(() => child.kill(), 180_000);
child.on("exit", code => {
    clearTimeout(deadline);
    const log = fs.existsSync(at("result.log")) ? fs.readFileSync(at("result.log"), "utf8") : "VS Code did not run the tests.\n";
    if (!demo) process.stdout.write(log);
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    process.exitCode = code === 0 && (demo || /^done$/m.test(log)) ? 0 : 1;
});
