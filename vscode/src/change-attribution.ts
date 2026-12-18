import { digest } from "./attribution";
import { FileChange, LineEdit, Lines, normalizeFileText, resolveEdits } from "./patch";
import { codexEditKey } from "./replay";

const MAX_SNAPSHOT_CELLS = 4_000_000;
function fileLines(text: string) {
    const lines = text.split("\n");
    if (lines.at(-1) === "") lines.pop();
    return lines;
}

/** Match a verified before/after pair only when unchanged lines have a unique
 * optimal alignment. For example, neither of two identical adjacent lines can
 * be credited if a snapshot only tells us that one of them was inserted. */
export function snapshotLineEdits(before: string, after: string): LineEdit[] | undefined {
    const old = fileLines(before), next = fileLines(after);
    const width = next.length + 1;
    if ((old.length + 1) * width > MAX_SNAPSHOT_CELLS) return;
    const suffix = new Uint16Array((old.length + 1) * width);
    for (let i = old.length - 1; i >= 0; i--) {
        for (let j = next.length - 1; j >= 0; j--) {
            suffix[i * width + j] = old[i] === next[j] ? 1 + suffix[(i + 1) * width + j + 1]
                : Math.max(suffix[(i + 1) * width + j], suffix[i * width + j + 1]);
        }
    }
    const length = suffix[0];
    const matches: [number, number][] = Array(length);
    const prefix = new Uint16Array(width);
    for (let i = 0; i < old.length; i++) {
        let diagonal = 0;
        for (let j = 0; j < next.length; j++) {
            const above = prefix[j + 1];
            if (old[i] === next[j]) {
                // A pair belongs to a longest alignment exactly when the best
                // prefix + this pair + the best suffix reaches the total.
                if (diagonal + 1 + suffix[(i + 1) * width + j + 1] === length) {
                    if (matches[diagonal]) return;
                    matches[diagonal] = [i, j];
                }
                prefix[j + 1] = diagonal + 1;
            } else {
                prefix[j + 1] = Math.max(above, prefix[j]);
            }
            diagonal = above;
        }
    }
    const edits: LineEdit[] = [];
    let from = 0, to = 0;
    for (const [i, j] of [...matches, [old.length, next.length]]) {
        if (from !== i || to !== j) edits.push({ start: to, removed: old.slice(from, i), inserted: next.slice(to, j) });
        from = i + 1;
        to = j + 1;
    }
    return edits;
}

export type AttributionPatch = { before: string; edits: readonly LineEdit[]; reconstructed: boolean };

function attributionForChange(change: FileChange, disk: string, resolved: {
    ranges: Lines[]; edits: LineEdit[]; complete: boolean;
}) {
    const expected = change.expectedText === undefined ? undefined : normalizeFileText(change.expectedText);
    if (!resolved.complete || (expected !== undefined && expected !== disk)) return;
    if (change.added) {
        // A matching hunk alone cannot prove that all lines were created by
        // this event. Empty files do not have any written lines to attribute.
        if (!disk || expected === undefined) return;
        return { written: resolved.ranges };
    }
    const old = change.before !== undefined && expected !== undefined && !change.hunks.length
        ? normalizeFileText(change.before) : undefined;
    const edits = old === undefined ? resolved.edits : snapshotLineEdits(old, disk);
    if (!edits) return;
    const written: Lines[] = edits.filter(edit => edit.inserted.length)
        .map(edit => [edit.start, edit.start + edit.inserted.length - 1]);
    const before = old === undefined ? codexEditKey(disk, edits, false, true) : digest(old);
    return { written, before: before ? { before, edits, reconstructed: old === undefined } : undefined };
}

/** Resolve a provider's receipt against the synced editor/disk text. The
 * extension runs attribute only after its queue confirms this document
 * version is still current. */
export function resolveReveal(change: FileChange, disk: string, source: string) {
    if (change.expectedText !== undefined && normalizeFileText(change.expectedText) !== disk) return;
    if (change.before !== undefined && normalizeFileText(change.before) === disk) return;
    const resolved = resolveEdits(change, disk);
    if (change.structured && (!resolved.complete || !resolved.ranges.length)) return;
    if (source === "Codex Desktop" && !resolved.ranges.length) return;
    return { ...resolved, attribute(record: (written: Lines[], patch?: AttributionPatch) => void) {
        const attribution = attributionForChange(change, disk, resolved);
        if (attribution) record(attribution.written, attribution.before);
    } };
}
