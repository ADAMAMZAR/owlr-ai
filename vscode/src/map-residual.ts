import { createHash } from "node:crypto";
import { RecentCache } from "./cache";
import { diffLines, maxDiffRounds, textLines, type LineEdit, type Lines } from "./patch";

/** Missing is different from an existing, empty file. */
export const absent = "-";
export function fingerprint(text: string) {
    const lines = textLines(text);
    while (lines.at(-1) === "") lines.pop();
    return createHash("sha256").update(lines.join("\n")).digest("base64url").slice(0, 22);
}
export function digest(line: string) {
    return createHash("sha256").update(line).digest("base64url").slice(0, 16);
}

type Version = { now?: string; lines?: number; digests?: LineEdit[]; ranges?: Lines[]; plus?: number; minus?: number };
export type Observation = Version & { now: string; hidden?: boolean; write?: "added" | "edited" };
type Receipt = Version & { base?: string; observed?: Observation; context?: string };

// One hunk can change length while the editor is closed. A single fingerprint
// of the untouched prefix and suffix lets us verify both boundaries on reopen.
function surrounding(lines: string[], start: number, tail: number) {
    if (tail < 0 || start + tail > lines.length) return;
    return digest(lines.slice(0, start).join("") + lines.slice(lines.length - tail).join(""));
}

// Each edit starts in post-edit coordinates. Reverse from the end so offsets
// remain valid, or apply from the start to recover the agent's result on Redo.
function apply(lines: string[], edits: LineEdit[], reverse: boolean) {
    const result = lines.slice();
    for (const edit of reverse ? [...edits].reverse() : edits) {
        const [from, to] = reverse ? [edit.inserted, edit.removed] : [edit.removed, edit.inserted];
        if (edit.start > result.length || !from.every((line, i) => line === result[edit.start + i])) return;
        result.splice(edit.start, from.length, ...to);
    }
    return result;
}

/** Match unchanged lines across a transition. A deleted line has no new index. */
function alignment(before: string[], edits: LineEdit[]) {
    const positions: (number | undefined)[] = before.map((_, i) => i);
    for (const edit of edits) positions.splice(edit.start, edit.removed.length, ...edit.inserted.map(() => undefined));
    return positions;
}

/** Intersect the actual diff with the agent's diff. Count only additions that
 * survived from its postimage and original lines that it removed and are still
 * gone. Keep manual insertions out of both the totals and the API ranges. */
function remaining(before: string[], after: string[], edits: LineEdit[], current: string[]): Partial<Observation> {
    const net = diffLines(before, current), later = diffLines(after, current);
    const size = (changes: LineEdit[]) => changes.reduce((n, e) => n + e.removed.length + e.inserted.length, 0);
    if (size(net) > maxDiffRounds || size(later) > maxDiffRounds) return {};
    const original = alignment(before, edits), fromAgent = alignment(after, later);
    const retained = new Set(original.filter(i => i !== undefined));
    const ranges: Lines[] = [];
    let plus = 0, minus = 0, delta = 0;
    for (const { start, inserted, removed: old } of net) {
        for (let i = 0; i < old.length; i++) if (!retained.has(start - delta + i)) minus++;
        for (let i = start; i < start + inserted.length; i++) {
            const post = fromAgent[i];
            if (post === undefined || original[post] !== undefined) continue;
            plus++;
            const last = ranges.at(-1);
            if (last && last[1] + 1 === i) last[1] = i;
            else ranges.push([i, i]);
        }
        delta += inserted.length - old.length;
    }
    // Only a pure partial reversal can be composed into the next agent edit.
    const digests = plus + minus === size(net) ? net : undefined;
    return { plus, minus, ranges: ranges.slice(-64), digests };
}

/** Full line indexes are bounded, volatile and shared by prompt and chat.
 * The persisted receipt keeps only changed-line digests and its current view. */
export class ImpactVersions {
    private readonly cache = new RecentCache<string[]>(256, 200_000);

    remember(now: string | undefined, lines: string[] | undefined) {
        if (!now || !lines || lines.length > 10_000) return;
        if (!this.cache.get(now)) this.cache.set(now, lines.map(digest), lines.length);
        return this.cache.get(now);
    }

    /** A single observation can cover several agents and both scopes. */
    observe(text: string | undefined) {
        const now = text === undefined ? absent : fingerprint(text);
        const lines = text === undefined ? [] : textLines(text);
        const current = this.remember(now, lines);
        const project = (f: Receipt, reverted: boolean): Observation | undefined => {
            if (now === f.now) return;
            if (reverted || now === f.base || now === absent || f.now === absent)
                return { now, hidden: true };
            if (f.observed?.now === now) return f.observed;
            const unknown = { now, lines: lines.length };
            if (!current || !f.digests || !f.base || !f.now) return { ...unknown, hidden: f.observed?.hidden };
            let before = f.base === absent ? [] : this.cache.get(f.base);
            let after = this.cache.get(f.now);
            if (!before && !after && f.context && f.digests.length === 1 && f.lines !== undefined) {
                const { start, inserted } = f.digests[0];
                const tail = f.lines - start - inserted.length;
                if (f.context === surrounding(current, start, tail))
                    after = [...current.slice(0, start), ...inserted, ...current.slice(current.length - tail)];
            }
            if (!before && after) before = apply(after, f.digests, true);
            if (!before && f.observed?.digests) {
                const seen = this.cache.get(f.observed.now);
                if (seen) before = apply(seen, f.observed.digests, true);
            }
            if (!after && before) after = apply(before, f.digests, false);
            if (!before || !after) return { ...unknown, hidden: f.observed?.hidden };
            const result = remaining(before, after, f.digests, current);
            // A manual replacement after Undo can remove the same old line.
            // Without a surviving agent insertion that alone is not a Redo.
            if (f.observed?.hidden && !result.plus && !result.digests) return { now, hidden: true };
            if (result.plus === 0 && result.minus === 0 && f.base !== absent) return { now, hidden: true };
            return { ...unknown, ...result };
        };
        return { now, project };
    }

    context(now: string | undefined, edits: LineEdit[] | undefined) {
        if (!now || edits?.length !== 1) return;
        const lines = this.cache.get(now);
        const { start, inserted } = edits[0];
        if (lines) return surrounding(lines, start, lines.length - start - inserted.length);
    }
}
