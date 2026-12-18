# Development

Building, testing and packaging owlr from this repository.

## Build from source

Install Git, a current stable Rust toolchain with Cargo, Node.js 22 or later
with npm, and VS Code with the `code` command on your PATH. On Windows,
building the CLI requires the MSVC C++ build tools and the Windows SDK.

```powershell
git clone https://github.com/JJordan0C/owlr-ai.git
cd owlr-ai
cargo install --locked --path .
cd vscode
npm ci
npx --yes @vscode/vsce@4.1.1 package --no-dependencies --out owlr.vsix
code --install-extension ./owlr.vsix
cd ..
owlr init
```

Local VSIX packages and debug CLI builds carry a **Test** badge. To name a
test, set `OWLR_BUILD` before compiling either component, for example
`$env:OWLR_BUILD = "Auto timing"` in PowerShell or `export OWLR_BUILD="Auto timing"`
in a POSIX shell. A standalone Cargo release build defaults to **Source**.
The publish workflow sets `OWLR_BUILD=release` for version tags. Run
`owlr --version --json` to check a CLI's embedded build label.

For an older, verified test CLI without a build label, set `OWLR_TEST_CLI` to
its executable path when packaging a local test extension. Only the exact
file's SHA-256 digest is stored in the VSIX. A different unmarked binary
remains **Unmarked**.

## Tests

Start with the [contribution guide](../CONTRIBUTING.md) to create a branch,
record user-visible changes and open a pull request. Every change to `main`
goes through a PR, including maintainer changes. GitHub runs both test
suites on Linux, Windows and macOS (Apple Silicon and Intel) before merge.

```bash
cargo test --locked && cargo clippy --all-targets --locked
cd vscode && npm ci && npm test            # builds with tsc, then node --test
```

`npm test` does not need VS Code. The AI Blame host tests do: they launch an
isolated VS Code window with a temporary workspace, user settings and home
folder, and remove them afterwards. Set `VSCODE_EXECUTABLE` to the editor
program itself, such as `Code.exe` on Windows or `code` inside the extracted
Linux archive. The `code` launcher script on `PATH` exits before the tests
run. Then run them from `vscode/`:

```bash
VSCODE_EXECUTABLE=/path/to/VSCode-linux-x64/code npm run test:host:attribution
```

The command builds the extension first and exits with a non-zero status if the
suite fails or VS Code cannot be started.

For Project Map, the extension uses the bundled CLI so both sides speak the
same protocol. A development host looks in `target/debug` first. The universal
package and other extension commands check `~/.cargo/bin` (or `$CARGO_HOME/bin`),
then the bundled CLI if present, then `PATH`. Setup uses the installed CLI so
hooks keep working across extension updates.

## Marketplace packages

```powershell
vscode/scripts/package.ps1 -Repo owner/name      # writes vscode/dist/owlr-<version>-win32-x64.vsix and owlr-<version>.vsix
```

On macOS, install the Xcode command line tools and run `npm ci` in `vscode/`.
From the repository root, build either or both packages.

```bash
rustup target add aarch64-apple-darwin x86_64-apple-darwin
bash vscode/scripts/package-unix.sh owner/name darwin-arm64
bash vscode/scripts/package-unix.sh owner/name darwin-x64
```

For Linux packages, run `npm ci` in `vscode/` and put Zig 0.14.1 on PATH.
The build uses Zig to compile SQLite and Rust's bundled linker to produce
static musl binaries. Linux and Alpine share one executable per architecture.
On Linux, install `qemu-user` to smoke-test foreign architectures.

```bash
rustup target add x86_64-unknown-linux-musl aarch64-unknown-linux-musl armv7-unknown-linux-musleabihf
for target in linux-x64 linux-arm64 linux-armhf alpine-x64 alpine-arm64; do
  bash vscode/scripts/package-unix.sh owner/name "$target"
done
```

Each macOS VSIX in `vscode/dist/` contains an ad hoc signed CLI for one
architecture. The script checks the packaged target, execute bit, architecture
and signature. The `win32-x64` package bundles the CLI and Windows installer.
The universal fallback has no binaries. The extension adds the selected CLI
directory to new integrated terminals and asks before installing or replacing
the per-user copy.

Record user-visible changes under **Unreleased** in the
[extension changelog](../vscode/CHANGELOG.md) as you make them. All nine packages
include this file.

To release a new version, open a release PR that updates the extension version
in `vscode/package.json` and its npm lockfile. Check the merged PRs since
the previous release for missing notes. Move the unreleased notes under a heading such as
`## 0.1.20 - 2026-12-09` using the new version and release date. Leave an empty
`## Unreleased` above it for the next cycle. After the PR merges, tag the
merged commit on `main` and push the matching version tag (for example,
`v0.1.20`). The **Publish Owlr AI** GitHub Actions workflow runs the Rust and
extension tests on Linux, Windows x64, Apple Silicon and Intel Macs. Separate release jobs
publish the same packages as `JJordan0C.owlr` on Visual Studio Marketplace
and Open VSX using Trusted Publishing. Each registry trusts `publish.yml`
with its own GitHub environment (`vscode-marketplace` or `open-vsx`).
Running the workflow manually builds and tests the packages without publishing them.
