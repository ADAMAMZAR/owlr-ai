# Setup

How to install the CLI, connect your agents and check the bridge. The
[quick start](../README.md#quick-start) is the short version.

## Install the extension and set up agents

You need Claude Code, Codex, Gemini CLI or Antigravity Desktop with Gemini.

1. Install **Owlr AI** from the
   [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=JJordan0C.owlr),
   or from [Open VSX](https://open-vsx.org/extension/JJordan0C/owlr) for
   Cursor, Windsurf and VSCodium:

   ```powershell
   code --install-extension JJordan0C.owlr
   ```

2. Set up your agents.
   - On **macOS**, **Linux** and **Windows x64**, open a trusted
     project in VS Code or Cursor. Run `owlr --version` in a new integrated
     terminal to check the bundled CLI. Choose **Install & Set Up Agents** to
     install a stable copy for agent hooks and run `owlr init`. Choose
     **Install CLI Globally** for the CLI alone. Both commands are available
     later in the Command Palette as **Owlr AI: Set Up Agents** and
     **Owlr AI: Install CLI Globally**. Dismissing the prompt leaves the
     bundled CLI available in the editor.
   - On **macOS and Linux**, the CLI installs in `~/.cargo/bin` or
     `$CARGO_HOME/bin` without Rust or administrator rights. If that directory
     is missing from PATH, you can add it to your shell profile when prompted.
     Owlr uses `.zprofile` on macOS and `.bashrc` or `.zshrc` on Linux.
     The Windows installer updates your user PATH.
   - The native packages cover Apple Silicon and Intel Macs, Linux x64,
     ARM64 and ARMv7 hard-float, Alpine x64 and ARM64, and Windows x64.
     With the **universal VSIX**, use stable Rust to install the CLI.

     ```bash
     cargo install --locked --git https://github.com/JJordan0C/owlr-ai
     owlr init
     ```

<p align="center">
  <img src="init.gif" width="720"
       alt="owlr init finds Claude Code and Codex, then installs the global hooks and the ide-use skill for both">
</p>

Select your agents in the setup prompt. For standalone Gemini CLI, use
**Owlr AI → Agents → Gemini CLI → Set up hooks** in VS Code.
For Codex, review the hooks in
`/hooks` or **Settings > Hooks**. Open your project folder in VS Code,
click **Owlr AI (Off)** in the status bar and choose **Auto**. Start a new agent
session in that folder and ask for an edit. Run `owlr status` there to check
the bridge connection and both watch settings.

If you previously used the local `owlr-local.owlr` build, keep only
`JJordan0C.owlr` enabled and run **Developer: Reload Window**. With a native package,
run **Owlr AI: Install CLI Globally** to update the CLI if `owlr status` omits the watch settings.

## Install the CLI on Windows

Run `OWLR-Setup-<version>-windows-x64.exe` once for your Windows account.
The installer places `owlr.exe` in `%USERPROFILE%\.cargo\bin` (or
`%CARGO_HOME%\bin`) and adds that directory to your user PATH. Open a new
terminal in any folder and run `owlr --version`. The installer includes the CLI
and works without Rust. Pass `/quiet` for unattended installation.

To build the installer from source on Windows, run
`./installer/build-windows.ps1`. The resulting executable is in `target/`.

To prepare a clean recording, run `pwsh -File ./installer/remove-windows.ps1`
from this directory to preview the installed CLI, packaged skills and global
OWLR hook entries. Close VS Code and OWLR terminals, then add `-Apply` to
remove the listed items. The script saves the original settings next to each
edited JSON file and keeps unrelated hooks, customized skills and the shared
Cargo bin directory.

## Agent preferences

Use the CLI to pause or resume either watch for your user account, across
all workspaces. Both are enabled by default.

```powershell
owlr watch terminal off
owlr watch vscode off
owlr status
owlr watch terminal on
owlr watch vscode on
```

With terminal watch off, `owlr run` executes each command in a fresh local
shell in the caller's directory. It streams output directly and returns the
exit code. Shell variables and directory changes last for that command.
With VS Code watch off, the extension pauses previews, replay and automatic
change recording in open windows. Existing groups remain available. Turning
the watch back on resumes the workspace's selected Follow mode. The terminal
and selection bridge remain available independently. `owlr status` shows
the two user settings and the current workspace's bridge connection.
For Gemini CLI, it reports whether the user settings file exists and how many
Owlr hooks are active, without creating or changing the file. The CLI respects
`GEMINI_CLI_HOME`.

Run `owlr init` in a terminal. It looks for Claude Code, Codex and Antigravity
Desktop, and reports Antigravity IDE separately. For a missing agent, enter its executable or bin folder,
or press Enter to skip it. Use ↑/↓ to move, Space to toggle an agent or
**All detected agents**, and Enter to confirm. Esc cancels the selection.
For unattended setup use `owlr init --all` to select all detected agents.
Open a new session in each selected agent. For Claude Code and Codex, setup
installs the `ide-use` skill and merges OWLR's edit and session hooks into
`~/.claude/settings.json` and `~/.codex/hooks.json`. The CLI respects
`CLAUDE_CONFIG_DIR` and `CODEX_HOME`. In Codex, review the new hooks using
`/hooks` or **Settings > Hooks**. To configure only one agent, run
`owlr setup --agent claude-code` or `owlr setup --agent codex`.
Run `owlr status` in a project to check the VS Code connection, user hook
configuration and installed skill for both agents. For configured global Codex
hooks, **Hook trust** reports whether Codex has approved the Owlr hooks for
the current folder. If it shows **Approval required** or **Disabled**, open
`/hooks` or **Settings > Hooks** in Codex and review the Owlr commands.
**Unable to verify** means Codex did not return a conclusive result. Check
the same menu manually.

**Update available** means
`owlr init` can upgrade a recognized older copy of the skill. **Locally modified**
means the contents differ from known releases. Setup preserves these files for
manual review. Run `owlr init` to migrate packaged copies of `owlr-ai` or
`owlr-workspace` to `ide-use`. Setup keeps linked folders and folders with
extra files.
Use `owlr --help` for the command guide or `owlr <command> --help` for syntax.
The installed skill asks which editor you use, whether to prefer its integrated
terminal or Windows Terminal, and whether to select the shell automatically.
Agents using the skill share your answers in `~/.owlr/preferences.json`.
Ask the agent to change a default at any time. A one-off terminal request
applies to that command. VS Code supports file previews and the integrated
terminal. Antigravity Desktop lists changed files in a local MCP App. Windows Terminal works independently of the editor.

## Antigravity Desktop

Select **Antigravity Desktop** in `owlr init`, or run
`owlr setup --agent antigravity`. Setup configures the MCP server and Gemini
file hooks under `~/.gemini/config`. Existing workspace arguments and hooks
are preserved on repeated runs. Antigravity IDE is optional when using VS Code.
Run `owlr status` to check the applications, editor connections, MCP server and hooks.

For manual setup, add this entry to the existing `mcpServers` object in
`mcp_config.json`, using the absolute path to the executable:

```json
"owlr-ai": {
  "command": "C:\\Users\\you\\.cargo\\bin\\owlr.exe",
  "args": ["antigravity"]
}
```

Open **Last AI Changes** in the Antigravity Desktop sidebar. Use **Project**
to follow one of the ten most recent local projects. The panel initially
selects the most recent, using the project's last conversation time or its
configuration file's modification time when it has no conversation history.
An existing workspace argument still works as a fallback. Leave the panel
visible while the agent works. If the panel is missing, open **Plugins →
Installed → MCP Servers** and check the status of `owlr-ai`. An
“Access is denied” message at this step means the app could not start the
configured executable. Check its path and the matching Windows security event.

Select Antigravity Desktop in the agent skill, or set
`OWLR_EDITOR=antigravity` for a single CLI invocation.
Use the editor icons in a group header to open all its files in Antigravity IDE
or VS Code. Expand the group to open individual files using the same icons on
each row. Reads and pending edits stay out of the list.
The panel also detects changes to UTF-8 files up to 256 KiB announced by `owlr preview`.

If setting up the hooks manually, add the `owlr-ai` entry from
[`antigravity-hooks.json`](antigravity-hooks.json) to
`~/.gemini/config/hooks.json`. Make sure Antigravity can find `owlr` on PATH.
Select Gemini's project in **Last AI Changes**. Successful `edit_file` and
`write_file` changes are grouped by conversation. A successful `read_file`
opens an editor preview and highlights the requested lines when provided.
To follow reads and typing, open the
project in an IDE with the Owlr AI extension and select **Auto**
or **Gemini** in the follow menu. A request from Antigravity Desktop prefers
Antigravity IDE. Codex and Claude Code prefer VS Code. When only one IDE has
the project open it receives the replay. Automatic replay never launches an IDE.
Edits made through Gemini shell commands do not emit these hooks.
