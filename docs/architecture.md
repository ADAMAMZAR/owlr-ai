# How owlr works

A Rust CLI collects agent events and a VS Code extension presents them.

## What's in the repository

- **`owlr`**: a small Rust binary (`src/`) that agent hooks invoke and that the
  editor runs as a listener. It also hosts standalone terminal sessions.
- **Owlr AI**: a VS Code extension (`vscode/`) that replays the edits
  and groups them per prompt.

## How the two halves talk

```
agent hook ──▶ owlr hook ──▶ TCP (127.0.0.1) ──▶ owlr listen ──▶ stdout ──▶ extension
```

1. The extension spawns `owlr listen` once per workspace folder. The listener
   binds an ephemeral loopback port and writes `{port, key}` to
   `~/.owlr/listeners/<sha256 of the folder>.json`.
2. A user hook installed by `owlr init` runs
   `owlr hook --agent <name> --editor`. It reads the tool event from stdin,
   normalises it, walks up from `cwd` to find the registry entry of an ancestor
   folder, and connects. Claude Code sends no turn id, so for edits and reads
   the hook takes the `promptId` of the last row of the session transcript
   instead.
3. Both sides prove they hold the key with an HMAC-SHA256 challenge/response
   (`listener.rs`), so another local process cannot inject events.
4. The listener writes each accepted frame as one JSON line on its stdout; the
   extension reads those lines.

The channel is bidirectional. `owlr selection` sends
`{"kind":"selectionRequest"}`, the listener asks the editor over its stdin/stdout
pipe, and the reply (active file + selected ranges) comes back on the socket.

For example, with two cursors selecting `cart` on line 3 and `total` on line 8 of `src/checkout.ts`, `owlr selection` prints:

```json
{
  "path": "/workspace/src/checkout.ts",
  "ranges": [
    { "start": { "line": 3, "column": 7 }, "end": { "line": 3, "column": 11 }, "text": "cart" },
    { "start": { "line": 8, "column": 10 }, "end": { "line": 8, "column": 15 }, "text": "total" }
  ]
}
```

Lines and columns are one-based, columns count UTF-16 code units, and the `end` position is exclusive (for example, `a🦉` spans columns 1 to 4 because `🦉` is a UTF-16 surrogate pair). Callers can read `range.text` directly; if you use JavaScript's `slice` on a single line, subtract 1 from both `start.column` and `end.column`.

If every selection in the active editor is empty, select some text and retry. If the active document has unsaved changes, save the file first and retry.

## Multi-root workspaces and other agents

Start the agent in any local folder of the trusted VS Code workspace. A single
session can preview and edit files in the other folders in that window. Owlr
checks the resolved path of each file, including the destination of a move.

For an agent with custom hooks, send one JSON event on stdin to
`owlr hook --agent example-ai --editor` per invocation. Use a stable identifier
of up to 64 lowercase ASCII letters, digits, dots, underscores or hyphens,
starting with a letter or digit. The agent appears in **Choose Agent to Follow**
after its first session event. For example, after a successful edit, send

```json
{
  "hook_event_name": "PostToolUse",
  "session_id": "session-1",
  "tool_use_id": "edit-1",
  "cwd": "/work/frontend",
  "tool_name": "Edit",
  "tool_input": { "file_path": "../backend/example.txt" },
  "tool_response": { "before": "old\n", "text": "new\n" }
}
```

Replace `cwd` with the agent's absolute working directory. Send the full file
contents before and after the edit. Owlr also accepts `Read` with `file_path`,
`Edit` and `Write` with structured patches, and `apply_patch` with the patch in
`tool_input.command`. For CLI previews, set `OWLR_AGENT` and `OWLR_SESSION_ID`
in the agent process before calling `owlr read` or `owlr preview`.

## Reveal pipeline

`receiveHook` → tool format parsing → `reveal()`, which waits for the open
document to match what is on disk, resolves the changed line ranges, records the
group, plays the typing animation, then highlights the final ranges. Everything
is skipped while *follow* is off, while the user typed in the last 1.2 s, or when
the document is dirty — the extension never writes to a file.

## Inside the extension (`vscode/src/`)

| File | Role |
| --- | --- |
| `extension.ts` | Activation, listener process, event routing, decorations, the `reveal` pipeline. |
| `follow.ts` | What to follow: bounded activity per session and subagent, the Auto lock and the status count. Pure, unit-tested. |
| `patch.ts` | Turns Claude `structuredPatch`, Codex `*** Begin Patch` and Codex Desktop unified diffs into `FileChange` → `LineEdit[]`, resolved against the file on disk. |
| `replay.ts` | Reconstructs the *pre-edit* text from the final text plus the edits, then yields it back character by character; deleted whole lines are selected, then removed at once. Pure, fully unit-tested. |
| `playback.ts` | Drives the replay in a read-only virtual document (`owlr-playback:` scheme), with a caret tagged with the agent name and the speed/pause/skip status-bar buttons. |
| `groups.ts` | The **Last AI Changes** tree view: every edit is recorded under `session/turn`, so one prompt becomes one group of files. Also the quick-pick browser, the agent filter and *Collect Open Tabs*. |
| `map-layout.ts` | Positions the map views from one snapshot, or the union of two with each element marked added, changed, removed or same. Pure and deterministic, unit-tested. |
| `map-explorer.ts` | Indexes mapped paths for search and builds the visible page of the architecture view. |
| `map-panel.ts` | The **Owlr Map** webview panel: view, prompt and folder selection, live activity. `media/map.js` draws the scene as SVG. |
| `map-recorder.ts` | Records what every agent reads and changes for **Live Impact**, independently of Follow. Merges the hook and Codex Desktop reports of one edit. |
| `structure.ts` | Structure snapshots around agent edits (`owlr map`, debounced, one at a time) and the per-group structural diff shown under **Structure**. Pure scheduling logic, unit-tested with a fake runner. |
| `group-git.ts` | Records a per-file snapshot (repo, path, HEAD, sha256) and later looks for the commit whose contents match the whole group — that is where the `(a1b2c3d4)` badge on a group comes from. |
| `desktop.ts` | Codex **Desktop** has no hooks process, so changes are discovered by watching the filesystem and querying the Codex app server for the completed turn, which also supplies the prompt used as the group title. |
| `codex-client.ts` | Minimal JSON-lines client for `codex app-server --stdio`. |
| `playback-clock.ts` | Decides how much to type on each frame, from the text still to show in this edit and the queue, and how long the finish of a completed turn may take. Pure, unit-tested. |
| `codex-turns.ts`, `claude-turns.ts` | Tell whether the turn that made an edit has ended, from the Codex app server or the rows appended to the Claude Code transcript. Checked only while **Auto** plays. |
| `live.ts` | Shows an edit while Claude Code generates it: which old lines the incoming text replaces, how the pieces become steady typing and how several edits of one response build on each other. Pure, unit-tested. |
| `selection.ts` | Validates and serialises the active editor selection. |
