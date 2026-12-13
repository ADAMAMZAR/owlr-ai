const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { installedCli, resolveCli, bundledInstaller } = require("../out/cli");
const { inspectCli, discoverAgents } = require("../out/cli-status");
const fs = require("node:fs/promises");
const os = require("node:os");

function host(platform, files, env = {}) {
    const home = platform === "win32" ? "C:\\Users\\me" : "/home/me";
    return { platform, env, home, exists: file => files.includes(file) };
}

const ext = path.join("ext", "owlr-1.0.0");
const winInstalled = path.join("C:\\Users\\me", ".cargo", "bin", "owlr.exe");
const winBundled = path.join(ext, "bin", "owlr.exe");

test("the installed CLI wins over the bundled copy, so hooks and the editor agree", () => {
    assert.equal(resolveCli(ext, host("win32", [winInstalled, winBundled])), winInstalled);
});

test("before setup the extension runs the CLI it ships with", () => {
    assert.equal(resolveCli(ext, host("win32", [winBundled])), winBundled);
});

test("without an installed or bundled CLI, PATH decides", () => {
    assert.equal(resolveCli(ext, host("linux", [])), "owlr");
    assert.equal(resolveCli(ext, host("win32", [])), "owlr.exe");
});

test("CARGO_HOME moves the installed CLI", () => {
    const cargo = path.join("D:\\tools", "cargo");
    assert.equal(installedCli(host("win32", [], { CARGO_HOME: cargo })), path.join(cargo, "bin", "owlr.exe"));
});

test("Windows offers its own installer only in the platform package", () => {
    const installer = path.join(ext, "bin", "owlr-setup.exe");
    assert.deepEqual(bundledInstaller(ext, host("win32", [installer])), { kind: "windows", file: installer });
    assert.equal(bundledInstaller(ext, host("win32", [])), undefined);
    assert.equal(bundledInstaller(ext, host("linux", [installer])), undefined);
});

for (const platform of ["darwin", "linux"]) test(platform + " runs the bundle and can install it over an older copy", () => {
    const file = path.join(ext, "bin", "owlr");
    const cargo = path.resolve("custom cargo");
    const installed = path.join(cargo, "bin", "owlr");
    const fresh = host(platform, [file]);
    const upgrade = host(platform, [installed, file], { CARGO_HOME: cargo });
    assert.equal(resolveCli(ext, fresh), file);
    assert.equal(resolveCli(ext, upgrade), installed);
    for (const system of [fresh, upgrade]) {
        assert.deepEqual(bundledInstaller(ext, system), { kind: "unix", file });
    }
    assert.equal(bundledInstaller(ext, host(platform, [])), undefined);
    assert.equal(installedCli(host(platform, [], { CARGO_HOME: "." })), installedCli(fresh));
});

test("the panel compares CLI versions and offers install, update or repair only when needed", async t => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "owlr-versions-"));
    const original = process.env.CARGO_HOME;
    process.env.CARGO_HOME = path.join(root, "cargo");
    t.after(async () => {
        if (original === undefined) delete process.env.CARGO_HOME;
        else process.env.CARGO_HOME = original;
        await fs.rm(root, { recursive: true, force: true });
    });
    const installed = installedCli();
    const bundle = path.join(root, "bin", path.basename(installed));
    const check = current => inspectCli(root, async file => file === bundle ? "0.1.10" : current);
    assert.equal((await check("0.1.2")).action, undefined);
    await fs.mkdir(path.dirname(bundle));
    await fs.writeFile(bundle, "");
    if (process.platform === "win32") await fs.writeFile(path.join(root, "bin", "owlr-setup.exe"), "");
    assert.equal((await check()).action, "Install CLI Globally");
    await fs.mkdir(path.dirname(installed), { recursive: true });
    await fs.writeFile(installed, "");
    assert.equal((await check()).action, "Reinstall CLI");
    assert.equal((await check("0.1.9")).action, "Update CLI");
    assert.equal((await check("0.1.10-beta.1")).action, "Update CLI");
    assert.equal((await check("0.1.10")).detail, "Up to date");
    assert.equal((await check("0.1.10")).canReinstall, true);
    assert.equal((await check("0.2.0")).canReinstall, false);
    assert.equal((await check("0.2.0")).action, undefined);
});

test("CLI discovery keeps Desktop separate from Gemini CLI and distinguishes empty results from errors",
    { skip: process.platform === "win32" }, async t => {
        const root = await fs.mkdtemp(path.join(os.tmpdir(), "owlr-agents-"));
        t.after(() => fs.rm(root, { recursive: true, force: true }));
        await fs.mkdir(path.join(root, "bin"));
        const scan = async output => {
            await fs.writeFile(path.join(root, "bin", "owlr"),
                "#!/bin/sh\n[ \"$*\" = 'agents --json' ] || exit 1\necho '" + output + "'\n", { mode: 0o755 });
            return discoverAgents(root);
        };
        assert.deepEqual(await scan('{"agents":["antigravity","claude-code"]}'), new Set(["antigravity", "claude-code"]));
        assert.deepEqual(await scan('{"agents":["gemini"]}'), new Set(["gemini"]));
        assert.deepEqual(await scan('{"agents":[]}'), new Set());
        assert.equal(await scan('{"agents":[42]}'), undefined);
        assert.equal(await scan("unknown command"), undefined);
    });
