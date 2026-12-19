# Follow agents in the editor

Follow decides which agent's reads and edits open in the editor. Replay, live
writing and the change groups are described here.

## Controls and Follow modes

In a trusted local folder, click **Owlr AI** in the status bar or run **Owlr AI:
Show Controls** to open the controls beside your code.
**Owlr AI: Choose Agent to Follow** still opens the searchable list.

- **Live** lets you choose who to **Follow** in this project, set **Typing speed**
  and open the project map. Select a session to follow it directly. The list
  keeps the three most recent sessions, active sessions and your selection
  visible. **Show all sessions** reveals the rest.
- **Agents** lists each detected app and its hook status. Choose **Set up
  agents** to start setup. Apps Owlr could not find are listed separately.
- **Settings** contains your preferences, a shortcut to Owlr's VS Code settings
  and **Versions & updates**.

To review one agent's work while following another, select the filter icon in
**Last AI Changes** and tick one or more agents. The view and **Owlr AI: Browse
Change Groups** then list only their groups. While a filter is active its icon is
filled and the selected agents appear next to the view title. The workspace
remembers the selection. Choose **All agents** to see the full history again,
including groups with no agent recorded.

Select the **TEST** badge or open **Settings → Versions & updates** to check
**Extension** and **CLI in use** for build badges and
short identifiers. **Bundled CLI** appears when the package includes a
different copy. Installing a VSIX leaves an existing global CLI in place.
If you replace that CLI while connected, check **Live listener** and reload
the window to start the new copy.

If you dismissed the first installation prompt, select **Install CLI Globally**
in **Settings**. **Check for Updates** compares your global CLI with the copy
in the installed extension, entirely offline. When that copy is newer,
select **Update CLI** and confirm the replacement. The universal VSIX has
no bundled CLI and offers **Check CLI** to verify a separate installation.

The panel disables built-in agents the CLI cannot find. It checks again
when you return to the editor, when a terminal command finishes and every
three seconds while visible. Installing an agent enables its option without
reloading VS Code. **Gemini** follows both Gemini CLI and Antigravity
Desktop. Each has its own entry under **Agents**.

When Codex is detected, **Agents → Codex** shows how many of
Owlr’s five hooks are enabled and trusted. Choose **Enable all** to turn
previously approved hooks back on. If a hook needs approval, review the
command and events before choosing **Trust & enable all**. **Set up Codex**
installs missing hooks and the `ide-use` skill.

If hook support is off for your entire Codex account, **Enable hooks for this account**
turns it on separately. This can also allow other trusted hooks to run.

For **Claude Code**, **Gemini CLI** and **Antigravity Desktop**, the panel
counts the events covered by Owlr in your user settings. Claude Code uses
six events and the plugin for live writing, Gemini CLI and Antigravity Desktop
three events each. One of them reports the end of a response. If you set up
hooks with an earlier version, update the CLI and add what is missing. Review the
command, then select **Set up hooks** to add missing hooks or **Enable all**
to restore disabled Owlr hooks. These buttons leave other skills, plugins and MCP
servers unchanged. For the Antigravity Desktop panel, run `owlr setup --agent antigravity`.

If Claude Code or Gemini CLI has disabled hooks globally, the panel offers
a separate switch that can also reactivate other tools’ hooks. Shared or
customized definitions may require manual review. Project settings and
managed policies can override user settings. Start a new agent session
after setup to pick up the changes.

Under **Settings**, set **Default agent** to **Auto**, a provider or
**Off** (the initial default). **Show live edits** and **Show terminal commands**
are independent, user-wide switches backed by `owlr watch`. Turning editor watch
off pauses previews without changing which agent you follow.

Your last choice under **Live → Follow** takes precedence, even if it matches
the current default. Select **Use default** from that menu to follow global changes again.
Sessions and subagents are specific to a workspace.

- **Auto** follows one active agent at a time and switches to another only
  after the followed one has been quiet for 10 s or has finished.
- An individual provider (including custom agents with recent sessions), or **Off**.
- A **session**, subagents included, labelled with its title, the last file
  it touched and when.
- When a session has subagents, its **main thread** or **one subagent** alone,
  labelled with the subagent type and its task (for example
  `Explore · Find the parser`).

The owl turns its head while Owlr checks the CLI and connects to the workspace.
The status bar then shows the selection, for example **Owlr AI (Auto)** or
**Owlr AI (Codex)**. Recent sessions are kept for a day across window reloads.
An unattributed preview appears only in **Auto** while no agent holds it.

## AI Blame markers

AI Blame marks the lines an agent wrote in the gutter. Owlr records a marker for
each verified edit it opens in the editor, so lines written while you follow an
agent can be traced back to it later. Each built-in agent has its own marker
colour.

For example, suppose Claude Code and Codex both worked on `src/app.ts`, and you
want to see only Codex's lines:

1. Run **Owlr AI: Toggle AI Blame**. The status bar shows *Owlr AI Blame enabled*
   and markers appear next to the lines both agents wrote.
2. Hover over a marker to see the agent, the title of its change group and the date
   and time of the edit, for example *Codex · Add retry to fetchUser* followed by
   the time in your system's format.
3. Run **Owlr AI: Filter AI Blame Agents**, untick **Claude Code** and keep
   **Codex** ticked. Only Codex's markers remain.
4. To see every agent again, run **Owlr AI: Filter AI Blame Agents** and tick
   all agents. Run **Owlr AI: Toggle AI Blame** again to hide the markers.

Owlr remembers both the toggle and the agent selection for each workspace.

The marker filter only changes which markers you see. It does not change who you
follow, how edits replay or which groups **Last AI Changes** lists. That view has
its own agent filter, described in [Controls and Follow modes](#controls-and-follow-modes),
so you can follow one agent while you hide another agent's markers.

Markers describe edits Owlr observed, so some lines have none:

- When you change a marked line yourself, that line loses its marker. Lines you add
  are not marked. Inserting or deleting whole lines above a marker moves it with
  its line.
- An edit an agent made before Owlr was connected, or while its edits were not
  opening in the editor, was never observed and has no marker.
- If a file changed while Owlr was not watching, for example in another editor or
  after a checkout, Owlr cannot match its markers to the content and drops them for
  that file.
- Owlr keeps markers for the 64 most recently changed files in a workspace.

## Live writing with Claude Code

`owlr init` and **Set up hooks** install the `ide-live-use` Claude Code plugin in
`~/.claude/skills/ide-live-use/`. Setup renames an unmodified `owlr-live` copy
and leaves a customized copy in place without installing a second plugin.
New sessions load the plugin automatically. While the
model writes the arguments of an Edit or Write call, the plugin passes them to
the local Owlr CLI, and the editor types them about a quarter of a second
later. The frame is read-only: your file changes only when Claude Code applies
the edit, which then opens with the new lines highlighted. A refused, failed
or interrupted edit closes without leaving anything behind.

Turning **Follow** off closes the preview. If you follow the agent again before
it finishes, the preview catches up and continues. One you close yourself stays
closed until the edit is applied.

If you set up Claude Code with an earlier version of Owlr, a notification offers
to turn this on. It appears once, while you follow an agent in Auto. **Turn On**
updates the CLI if needed and adds the plugin and any missing Owlr hooks. Later,
use **Set up hooks** under **Agents**.

This needs **Typing speed** on **Auto** and a Claude Code version whose plugins
can read a response as it streams (tested with 2.1.345). Other Claude Code
versions and Manual speed use the replay after each edit.

The source is in `plugins/claude-code/`. Setup updates its own copy and leaves
one you have changed alone. Delete the folder to remove it.

## Live previews with Codex

With **Auto** selected, Codex Desktop can send read-only drafts before
applying a patch. Update the CLI and extension, run `owlr setup --agent codex`
and use the **ide-use** skill in a new local chat. The skill asks Codex to
send each growing patch section to `owlr live` on standard input while composing
larger edits. Each preview is a snapshot of one file. This requires a client
that can retain patch text across tool calls. The agent chooses when to send
blocks. A normal patch without previews still uses Auto replay.

An app-server client that already receives `item/fileChange/patchUpdated`
can forward these JSON lines to `owlr live --events` in the thread's working
directory. Forward `item/completed` and `turn/completed` too, so that a patch
that fails, is declined or is interrupted closes its preview right away. Keep one
`owlr live --events` process open for the whole turn and write every line to it:
a separate process per line does not know which previews are open. This
experimental event depends on the server running the turn.
Owlr does not change server flags or attach to private Desktop connections.
Keep the regular Codex hooks enabled for confirmation. Owlr skips replay
only for matching drafts displayed in the editor. Unconfirmed drafts expire.

## Typing speed

**Typing speed** controls the replay independently of the agent you follow.
Choose it in the Owlr panel, click the speed in the status bar during a replay,
or run **Owlr AI: Set Typing Speed**.

- **Auto** is the default. Its speed follows the amount of text still to
  show, queued files included: it starts large edits quickly and settles into
  natural typing, with short pauses at line breaks. An edit takes from about
  one to four seconds, usually less than the agent needs to write the next.
  At high speeds it reveals complete lines.
  When Codex reports that its response has ended, Auto immediately switches
  to the saved files. For other agents it finishes typing in under a second
  for one file and two at most in all. Any remaining files open at their final contents.
  The same happens when a session or subagent ends. For Claude Code, Auto
  reads the session transcript while a replay is running to notice an
  interruption, or the end of a session that started in another project. If you
  cancel Gemini CLI while a tool is running, a replay in progress can still
  play to its end.
- **Manual** lets you enter 1–500 characters per second. An existing numeric
  `owlr.charactersPerSecond` setting keeps its manual speed.

The default time limit per edit is 16 seconds in Auto and 6 seconds in Manual.
Set `owlr.maxSecondsPerEdit` to override it. Pausing stops the playback clock.
In Auto, a confirmed end still shows the result during a pause.
Edits that have waited at least 10 seconds open at the result.

## Subagents and sessions

Claude Code subagents run under their parent's session id. Their tool hooks
carry `agent_id` and `agent_type`, which `owlr hook` forwards with the task
description that Claude Code records in
`<session>/subagents/agent-<id>.meta.json`. A subagent's `owlr read` or
`owlr preview` finds its subagent by looking for the still unanswered call in
the transcripts written in the last two minutes, reading only their last
512 KiB.

Codex identifies each spawned agent by its thread ID. The extension combines
the hook's session and agent IDs with the same IDs from Desktop thread metadata
and shell previews (`CODEX_SESSION_ID` and `CODEX_THREAD_ID`). Desktop file
changes are attributed to the thread that recorded the edit. For tool hooks
without an agent ID, Owlr matches a known turn or verifies the transcript path
against the App Server. An unresolved event is visible when following the
whole session, the provider or all agents.

The user hooks cover new folders automatically. In projects with legacy
project-level Codex hooks, registering the same command at both scopes can
deliver an event twice. Keep one registration for each OWLR event.

## Send a selection to an agent

Select code, right-click and open **Send to**. Choose a destination from the
submenu, or run **Owlr AI: Send to…** from the Command Palette. For a single
saved selection, the Codex and Claude Code extensions and Antigravity IDE can
add context directly to the chat in the editor.

For desktop apps, Owlr copies the file path, line and column ranges and
selected text to the clipboard. A brief notification confirms the copy.
Switch to your chat and paste when you're ready.

CLIs also use manual paste. For IDE commands, Owlr falls back to copying for
unsaved edits, multiple selections or an unavailable command. If several
integrated terminals run the chosen CLI, pick one to focus. Owlr never
submits a prompt.

## Collect Open Tabs

You can group and set aside open editor tabs at any time—even without an active agent session:

1. Run **Owlr AI: Collect Open Tabs**.
2. Select `src/cart.ts` and `src/checkout.ts` in the picker and confirm the selection.
3. Enter `Checkout review` and confirm. Only the selected, saved, unpinned workspace file tabs close. Unselected, dirty and pinned tabs stay open.
4. Reopen `src/checkout.ts` from **Last AI Changes** or **Owlr AI: Browse Change Groups**.
