import * as nodePath from "node:path";

interface Hunk {
    start?: number;
    anchor: string;
    lines: string[];
    eof: boolean;
}

export interface FileChange {
    path: string;
    added: boolean;
    hunks: Hunk[];
    expectedText?: string;
    before?: string;
    structured?: boolean;
}

export type Lines = [number, number]; // zero-based, inclusive

export function normalizeFileText(text: string) {
    return text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
}

// A completed Codex Desktop add carries the whole file in diff, not hunks.
// Do not infer its contents from the file watcher or the current filesystem.
export function desktopAddition(path: string, diff: unknown): FileChange | undefined {
    if (typeof diff !== "string") return;
    return { path, added: true, hunks: [], expectedText: normalizeFileText(diff) };
}

function snapshotChange(event: { version?: unknown; kind?: unknown; path?: unknown; before?: unknown; text?: unknown; added?: unknown }): FileChange | undefined {
    if (event.version !== 1 || event.kind !== "snapshotEdit"
        || typeof event.path !== "string" || !nodePath.isAbsolute(event.path)
        || typeof event.before !== "string" || typeof event.text !== "string") return;
    return { path: event.path, added: event.added === true, hunks: [], before: normalizeFileText(event.before),
        expectedText: normalizeFileText(event.text) };
}

/** Dispatch the same snapshot receipt used by the extension listener. */
export async function dispatchSnapshot(event: Parameters<typeof snapshotChange>[0], reveal: (change: FileChange) => void | Promise<void>) {
    const change = snapshotChange(event);
    if (!change) return false;
    await reveal(change);
    return true;
}

/** Count LF separators before a UTF-16 offset without splitting the document. */
export function countNewlines(text: string, end = text.length) {
    let count = 0;
    for (let at = text.indexOf("\n"); at >= 0 && at < end; at = text.indexOf("\n", at + 1)) count++;
    return count;
}

// Codex Desktop publishes unified diffs with coordinates in the *new* file.
export function desktopUpdate(path: string, diff: string): FileChange {
    const hunks: Hunk[] = [];
    let hunk: Hunk | undefined;
    for (const line of diff.replace(/\r\n/g, "\n").split("\n")) {
        const header = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
        if (header) {
            const start = Number(header[1]) - (header[2] === "0" ? 0 : 1);
            hunk = { anchor: "", start, eof: false, lines: [] };
            hunks.push(hunk);
        } else if (hunk && /^[ +\-]/.test(line)) {
            hunk.lines.push(line);
        }
    }
    return { path, added: false, hunks };
}

/** Decode the tool format independently of the provider that sent it. */
export function toolChanges(tool: string, input: { file_path?: unknown; command?: unknown; content?: unknown } | null,
    output: { before?: unknown; text?: unknown; type?: string; structuredPatch?: unknown } | null): FileChange[] {
    if (tool === "apply_patch" && typeof input?.command === "string") return parsePatch(input.command);
    if ((tool === "Edit" || tool === "Write") && typeof input?.file_path === "string"
        && typeof output?.before === "string" && typeof output.text === "string") {
        return [{ path: input.file_path, added: false, hunks: [],
            before: output.before.replace(/^\uFEFF/, ""), expectedText: output.text.replace(/^\uFEFF/, "") }];
    }
    return claudeChange(tool, input, output).map(change => ({ ...change, structured: true }));
}

// Claude Code Edit and Write completions carry structured diff hunks.
export function claudeChange(tool: string, input: { file_path?: unknown; content?: unknown } | null,
    output: { type?: string; structuredPatch?: unknown } | null): FileChange[] {
    if ((tool !== "Edit" && tool !== "Write") || typeof input?.file_path !== "string" || !output) return [];
    if (tool === "Write" && output.type === "create" && typeof input.content === "string") {
        return [{ path: input.file_path, added: true, hunks: [], expectedText: input.content.replace(/\r\n/g, "\n") }];
    }
    if (!Array.isArray(output.structuredPatch) || !output.structuredPatch.length) return [];
    const hunks: Hunk[] = [];
    for (const hunk of output.structuredPatch) {
        if (!hunk || !Number.isSafeInteger(hunk.newStart) || hunk.newStart < 1 || !Array.isArray(hunk.lines) ||
            !hunk.lines.every((line: unknown) => typeof line === "string" && (/^[ +\-]/.test(line) || line === "\\ No newline at end of file"))) return [];
        hunks.push({ start: hunk.newStart - 1, anchor: "", eof: false,
            lines: hunk.lines.filter((line: string) => !line.startsWith("\\")).map((line: string) => line.replace(/\r$/, "")) });
    }
    return [{ path: input.file_path, added: false, hunks }];
}

export function parsePatch(patch: string): FileChange[] {
    const lines = patch.replace(/\r\n/g, "\n").trimEnd().split("\n");
    if (lines.shift() !== "*** Begin Patch" || lines.pop() !== "*** End Patch") return [];
    const changes: FileChange[] = [];
    let file: FileChange | undefined;
    let hunk: Hunk | undefined;
    for (const line of lines) {
        const header = /^\*\*\* (Add|Update|Delete) File: (.+)$/.exec(line);
        if (header) {
            file = undefined;
            hunk = undefined;
            if (header[1] !== "Delete") {
                file = header[1] === "Add"
                    ? { path: header[2], added: true, hunks: [], expectedText: "" }
                    : { path: header[2], added: false, hunks: [] };
                changes.push(file);
            }
        } else if (file?.added) {
            // Codex Add File writes each '+' payload followed by LF. An
            // incomplete or unrecognized section is not a creation receipt.
            if (!line.startsWith("+")) file.expectedText = undefined;
            else if (file.expectedText !== undefined) file.expectedText += line.slice(1) + "\n";
        } else if (file) {
            if (line.startsWith("*** Move to: ")) {
                file.path = line.slice("*** Move to: ".length);
            } else if (line === "@@" || line.startsWith("@@ ")) {
                hunk = { anchor: line.slice(3), lines: [], eof: false };
                file.hunks.push(hunk);
            } else if (line === "*** End of File" && hunk) {
                hunk.eof = true;
            } else if (/^[ +\-]/.test(line) || line === "") {
                if (!hunk) {
                    hunk = { anchor: "", lines: [], eof: false };
                    file.hunks.push(hunk);
                }
                hunk.lines.push(line || " ");
            }
        }
    }
    return changes.filter(change => !change.added || change.expectedText !== undefined);
}

export interface LineEdit { start: number; removed: string[]; inserted: string[] }

/** The lines of a text, without the empty one after a final newline. */
export function textLines(text: string) {
    const lines = text.replace(/^﻿/, "").replace(/\r\n/g, "\n").split("\n");
    if (lines.at(-1) === "") lines.pop();
    return lines;
}

/** Myers rounds that a comparison may take. Beyond, the changed middle is one edit. */
export const maxDiffRounds = 1500;

/** The shortest line edits from `before` to `after`, with post-edit offsets, for a
 * change reported as two full texts. Files that differ almost everywhere become a
 * single replacement of their changed middle. */
export function diffLines(before: string[], after: string[], equal = (a: string, b: string) => a === b): LineEdit[] {
    let start = 0, endA = before.length, endB = after.length;
    while (start < endA && start < endB && equal(before[start], after[start])) start++;
    while (endA > start && endB > start && equal(before[endA - 1], after[endB - 1])) { endA--; endB--; }
    const a = before.slice(start, endA), b = after.slice(start, endB), n = a.length, m = b.length, max = n + m;
    if (!max) return [];
    if (!n || !m) return [{ start, removed: a, inserted: b }];
    const v = new Int32Array(2 * max + 2);
    const trace: Int32Array[] = [];
    let rounds = -1;
    for (let d = 0; d <= max && rounds < 0; d++) {
        if (d > maxDiffRounds) return [{ start, removed: a, inserted: b }];
        trace.push(v.slice(max - d, max + d + 1));
        for (let k = -d; k <= d; k += 2) {
            let x = k === -d || (k !== d && v[max + k - 1] < v[max + k + 1]) ? v[max + k + 1] : v[max + k - 1] + 1;
            let y = x - k;
            while (x < n && y < m && equal(a[x], b[y])) { x++; y++; }
            v[max + k] = x;
            if (x >= n && y >= m) { rounds = d; break; }
        }
    }
    // Walk back through the rounds: each one removed or inserted a single line.
    const steps: ("=" | "-" | "+")[] = [];
    let x = n, y = m;
    for (let d = rounds; d > 0; d--) {
        const row = trace[d], at = (k: number) => row[k + d];
        const k = x - y;
        const back = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1;
        const px = at(back), py = px - back;
        while (x > px && y > py) { steps.push("="); x--; y--; }
        if (x === px) { steps.push("+"); y--; } else { steps.push("-"); x--; }
    }
    while (x > 0 && y > 0) { steps.push("="); x--; y--; }
    const edits: LineEdit[] = [];
    let i = 0, j = 0, run: LineEdit | undefined;
    for (const step of steps.reverse()) {
        if (step === "=") { run = undefined; i++; j++; continue; }
        if (!run) edits.push(run = { start: start + j, removed: [], inserted: [] });
        if (step === "-") run.removed.push(a[i++]);
        else run.inserted.push(b[j++]);
    }
    return edits;
}

export function resolveEdits(file: FileChange, text: string) {
    const lines = textLines(text);
    const last = Math.max(0, lines.length - 1);
    const edits: LineEdit[] = [];
    let complete = true;
    // Full-file receipts have no hunks. Live Impact needs the inserted lines
    // to match API handlers, but a later write can invalidate that range.
    if (file.added && !file.hunks.length && file.expectedText !== undefined) {
        complete = normalizeFileText(file.expectedText) === normalizeFileText(text);
        if (complete && lines.length) edits.push({ start: 0, removed: [], inserted: lines });
    }
    let cursor = 0;
    for (const hunk of file.hunks) {
        const after = hunk.lines.filter(line => !line.startsWith("-")).map(line => line.slice(1));
        let start = cursor;
        if (hunk.anchor) {
            const anchor = lines.indexOf(hunk.anchor, cursor);
            if (anchor >= 0) start = anchor + 1;
        }
        const end = lines.length - after.length;
        let match = -1;
        const first = hunk.start ?? (hunk.eof ? end : start);
        for (let i = first; i >= start && i <= end && (hunk.start === undefined || i === first); i++) {
            if (!after.every((line, j) => line === lines[i + j])) continue;
            if (match >= 0) { match = -1; break; }
            match = i;
        }
        if (match < 0) { complete = false; continue; }
        let pos = match;
        let run: LineEdit | undefined;
        for (const line of hunk.lines) {
            if (line.startsWith(" ")) {
                run = undefined;
                pos++;
            } else {
                if (!run) {
                    run = { start: pos, removed: [], inserted: [] };
                    edits.push(run);
                }
                if (line.startsWith("+")) { run.inserted.push(line.slice(1)); pos++; }
                else run.removed.push(line.slice(1));
            }
        }
        cursor = pos;
    }
    const ranges: Lines[] = file.added ? [[0, last]] : edits.map(e =>
        [Math.min(e.start, last), Math.min(e.start + Math.max(0, e.inserted.length - 1), last)]);
    return { edits, ranges, complete };
}
