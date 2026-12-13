const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { installedCli, resolveCli, bundledInstaller } = require("../out/cli");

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
