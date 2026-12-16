import { createHash } from "node:crypto";
import type { Agent } from "./groups";
import type { LineEdit } from "./patch";

export type Attribution = { agent: Agent; title: string; time: number };
type Line = [number, Attribution];
export type Entry = { digest: string; lines: Line[] };
type Position = { line: number; character: number };
type Change = { range: { start: Position; end: Position }; rangeOffset: number; rangeLength: number; text: string };

const MAX_FILES = 64;
const MAX_LINES = 2000;
export function digest(text: string) {
    return createHash("sha256").update(text.replace(/\r\n/g, "\n")).digest("hex");
}

/** VS Code reports one batch against the old document. Walk from the end so
 * earlier coordinates stay valid. Treat touched lines as unverified unless
 * an insertion/deletion of whole lines leaves the boundary intact. */
export function moveLines(lines: Line[], changes: readonly Change[]): Line[] {
    let result = lines;
    let nextOffset = Infinity;
    for (const { range: { start, end }, rangeOffset, rangeLength, text } of
        [...changes].sort((a, b) => b.rangeOffset - a.rangeOffset)) {
        if (rangeOffset + rangeLength > nextOffset || rangeOffset === nextOffset) return [];
        nextOffset = rangeOffset;
        const shift = (text.match(/\n/g)?.length ?? 0) - (end.line - start.line);
        const cleanBoundary = end.character === 0 && start.character === 0 && (text === "" || text.endsWith("\n"));
        result = result.flatMap(([line, by]): Line[] =>
            line < start.line ? [[line, by]] :
            line > end.line || line === end.line && cleanBoundary ? [[line + shift, by]] : []);
    }
    return result;
}

/** Advance the old, verified markers across the exact agent patch. Edits
 * are sorted in coordinates of the final file. Touched lines lose the old marker. */
export function applyVerifiedEdits(lines: Line[], edits: readonly LineEdit[]): Line[] {
    return lines.flatMap(([line, by]): Line[] => {
        let shift = 0;
        for (const edit of edits) {
            const oldStart = edit.start - shift;
            if (line < oldStart) break;
            if (line < oldStart + edit.removed.length) return [];
            shift += edit.inserted.length - edit.removed.length;
        }
        return [[line + shift, by]];
    });
}

export class AttributionStore {
    private readonly files: Map<string, Entry>;
    constructor(saved: [string, Entry][] = []) {
        this.files = new Map(saved.slice(-MAX_FILES));
    }
    saved() { return Array.from(this.files); }
    lines(file: string, hash: string): Line[] | undefined {
        const entry = this.files.get(file);
        return entry?.digest === hash ? entry.lines : undefined;
    }
    entry(file: string) { return this.files.get(file); }
    has(file: string) { return this.files.has(file); }
    clear(file: string) { return this.files.delete(file); }
    private put(file: string, hash: string, lines: Line[]) {
        this.files.delete(file);
        if (lines.length) this.files.set(file, { digest: hash, lines: lines.slice(-MAX_LINES) });
        while (this.files.size > MAX_FILES) this.files.delete(this.files.keys().next().value!);
    }
    change(file: string, before: string, after: string, changes: readonly Change[], lineCount: number) {
        this.put(file, after, moveLines(this.lines(file, before) ?? [], changes).filter(([n]) => n >= 0 && n < lineCount));
    }
    record(file: string, hash: string, ranges: [number, number][], lineCount: number, author: Attribution, verified?: { previous: Entry; edits: readonly LineEdit[] }) {
        if (!ranges.length && !verified) return;
        const lines = new Map(verified ? applyVerifiedEdits(verified.previous.lines, verified.edits)
            .filter(([line]) => line >= 0 && line < lineCount) : this.lines(file, hash));
        let budget = MAX_LINES;
        for (const [start, end] of ranges) {
            for (let n = Math.max(0, start); n <= end && n < lineCount && budget > 0; n++, budget--) {
                lines.delete(n);
                lines.set(n, author);
            }
        }
        this.put(file, hash, Array.from(lines));
    }
}
