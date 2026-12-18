---
name: ide-use
description: Use when working on local code with the owlr CLI installed to choose or remember the user's editor, file previews, and visible terminal for agent commands. Also handles explicit requests to configure Owlr Project Map.
---

Check whether `owlr` is installed using the shell's command lookup. If it is absent, use the normal tools. When RTK is available, use `rtk proxy owlr` for CLI calls. Otherwise use `owlr` directly.

Only when the user asks about Project Map setup, direct them to **Owlr AI: Scan Project**. The first scan of each repository requires an explicit agent and model choice. The CLI can show the exact proposed input with `owlr map --assist-plan`. Never invoke an agent, fabricate an assisted section or repeat AI setup during ordinary work. Normal scans use the saved configuration locally.

For explicitly requested manual edits after setup, preserve the assisted section in `.owlr/project.json`. Use one version 1 document per requested root. Example of manual keys:

```json
{"version":1,"components":[{"path":"apps/site","name":"Site","kind":"frontend","entryPoints":["apps/site/lib/main.dart"]}],"roles":{"ops":"infrastructure"}}
```

Use existing relative paths with forward slashes. Component kinds are application, frontend, backend, service, domain, library, workflow, infrastructure and configuration. Preserve manual choices. Omit uncertain hints. Never create graph facts, dependencies, commands or snapshots. Leave providers and exclusions unchanged unless requested. If edits are authorized, validate using `owlr map --check-config` in that root. Stop after configuration. Never repeat this step during ordinary work.

On first use, read the optional user file `~/.owlr/preferences.json`. If preferences are missing, ask in the user's language which editor they use and whether they want the integrated terminal when available or a separate terminal. Offer automatic shell choice unless they have a preference. Use choices they have already given. A one-off request applies immediately and changes the saved default only if requested. Save the agreed defaults as UTF-8 JSON in this user file, preserving unrelated keys.

Offer VS Code (`editor: vscode`), Antigravity Desktop (`editor: antigravity`), or ordinary file tools (`editor: none`). Store `terminal` (`integrated-when-available` or `standalone`) and `shell` (`auto`, `pwsh`, `powershell`, or `cmd`) separately. If an existing file cannot be parsed, explain the problem before replacing it.

- For VS Code and Antigravity Desktop, use `owlr read FILE [FIRST LAST]` for reads. Before a patch, run `owlr preview FILE [FIRST LAST]` for each file you will edit and wait for it to finish so the viewer captures the original. For a one-off editor choice, set the command's `OWLR_EDITOR` environment variable to `antigravity` or `vscode`. Otherwise the CLI reads the saved editor preference. Use ordinary file tools when the user chooses no editor.
- In Antigravity Desktop, open **Last AI Changes** from Plugins and choose the workspace in **Project**. Its local MCP server runs `owlr antigravity`. Expand a group to see modified files and open them in either editor. With Owlr AI following the agent, typing appears in the IDE that has the project open. Gemini requests from Antigravity Desktop prefer Antigravity IDE and other requests prefer VS Code. Use the standalone terminal for agent commands on Windows. The selection command and integrated terminal bridge currently apply to VS Code.
- In VS Code, run `owlr selection` for “edit this” before moving the preview.
- In Codex Desktop with VS Code, when composing a substantial patch in JavaScript across calls with `store` and `load`, show the work as you go. Before editing an existing file, preview its original as above. Keep one patch section per file, starting with `*** Add File: path` or `*** Update File: path`. Save each growing section with `store`. At logical boundaries send the section so far to `rtk proxy owlr live` on stdin from the project directory, directly through `tools.exec_command`. For a POSIX shell, construct the command as `"rtk proxy owlr live <<'OWLR_DRAFT'\n" + section + "\nOWLR_DRAFT"` with a delimiter absent from the text. Send the last section before applying. Reuse those same sections in a single normal `tools.apply_patch` call inside the Begin/End Patch markers. The preview never writes files. If these tools are unavailable or the preview fails, continue with ordinary edits. Never delay a save for the animation.
- For the integrated terminal when available in VS Code, use `owlr run --agent AGENT 'COMMAND'`. On Windows this opens Windows Terminal when the workspace has no editor listener. With another IDE, explain which terminal is available and honor the user's choice. For a separate Windows Terminal tab, add `--standalone`. Pass the current agent as `codex` or `claude-code`.
- In a standalone tab, leave shell selection automatic unless the task or the user calls for `--shell pwsh`, `--shell powershell` (5.1), or `--shell cmd`. Selecting a shell explicitly opens a standalone tab. For other operating systems, only offer the connected editor terminal.
- Pass the original command as a single argument. The tab shows full output. The CLI uses RTK to summarize supported output for the agent. Use `--raw` when you need exact text or live streaming. Preserve the command's exit code. If a connection drops after submission, verify the outcome before repeating the command.
