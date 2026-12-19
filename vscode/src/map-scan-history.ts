import type { Memento } from "vscode";
import type { Root } from "./map-workspace";

export interface AIReview {
    kind: "initial" | "full" | "changes";
    agent: string;
    model: string;
    effort?: string;
    durationMs?: number;
    totalTokens?: number;
}

interface Stamp { at: number; roots: string[] }
type Review = Stamp & AIReview;
interface State { latest: (Stamp & { local: boolean })[]; reviews: Review[] }
const key = "owlr.mapScans.v1";

function validStamp(item: Stamp) {
    return Number.isSafeInteger(item?.at) && item.at > 0 && item.at <= 8.64e15
        && Array.isArray(item.roots) && item.roots.length > 0 && item.roots.every(id => typeof id === "string");
}

function scope(ids: string[], roots: Root[]) {
    const names = roots.filter(root => ids.includes(root.id)).map(root => root.name);
    return names.length === ids.length ? names.join(" + ") : ids.length + " repositories";
}

function metric(value?: number) {
    return value !== undefined && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function describe({ at, roots: ids, agent, model, effort, kind, durationMs, totalTokens }: Review, roots: Root[]) {
    return { at, agent, model, effort, kind, scope: scope(ids, roots),
        durationMs: metric(durationMs), totalTokens: metric(totalTokens) };
}

/** Explicit scans only. A joint scan has one history entry, even in the workspace view. */
export class ScanHistory {
    private state: State;
    constructor(private readonly storage: Pick<Memento, "get" | "update">,
        private readonly changed: () => void = () => {}, private readonly warn: () => void = () => {}) {
        const saved = storage.get<State>(key);
        this.state = {
            latest: Array.isArray(saved?.latest) ? saved.latest.filter(s => validStamp(s) && typeof s.local === "boolean") : [],
            reviews: Array.isArray(saved?.reviews) ? saved.reviews.filter(s => validStamp(s)
                && ["initial", "full", "changes"].includes(s.kind) && typeof s.agent === "string"
                && typeof s.model === "string" && (s.effort === undefined || typeof s.effort === "string")) : []
        };
    }

    record(roots: string[], review?: AIReview) {
        const stamp = { at: Date.now(), roots };
        return this.save({
            latest: [{ ...stamp, local: !review }, ...this.otherRoots(roots)],
            reviews: review ? [{ ...stamp, ...review }, ...this.state.reviews] : this.state.reviews
        });
    }

    reset(roots: string[]) {
        // A reset clears the current map's timestamp but keeps past AI reviews.
        return this.save({ latest: this.otherRoots(roots), reviews: this.state.reviews });
    }

    private otherRoots(roots: string[]) {
        return this.state.latest.map(s => ({ ...s, roots: s.roots.filter(id => !roots.includes(id)) }))
            .filter(s => s.roots.length);
    }

    private async save(state: State) {
        this.state = state;
        this.changed();
        try { await this.storage.update(key, state); }
        catch { this.warn(); }
    }

    summary(roots: Root[], setup = false) {
        const ids = new Set(roots.map(r => r.id));
        const matches = (s: Stamp) => s.roots.some(id => ids.has(id));
        const current = setup ? undefined : this.state.latest.find(matches);
        const active = new Set(this.state.latest.flatMap(s => s.roots).filter(id => ids.has(id)));
        let ai: Review | undefined, count = 0;
        for (const review of this.state.reviews) {
            if (!matches(review)) continue;
            count++;
            if (current && !ai && review.roots.some(id => active.has(id))) ai = review;
        }
        return {
            last: current && { at: current.at, local: current.local, scope: scope(current.roots, roots) },
            ai: ai && describe(ai, roots),
            count
        };
    }

    entries(roots: Root[]) {
        const ids = new Set(roots.map(r => r.id));
        return this.state.reviews.filter(s => s.roots.some(id => ids.has(id))).map(s => describe(s, roots));
    }
}
