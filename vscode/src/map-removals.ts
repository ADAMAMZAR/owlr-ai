import { lstat } from "node:fs/promises";
import * as path from "node:path";
import type { ImpactLog } from "./map-impact";
import { isInside } from "./workspace";

/** Deletions this close together are compared at once. */
const settleMs = 400;

type Remove = (root: string, task: string, file: string, agent: string, session: string, time: number) => void;
type Worker = NonNullable<ReturnType<ImpactLog["worker"]>>;
/** Tracked files under the given paths, relative to the root and with `/`. */
type Tracked = (root: string, paths: string[]) => Promise<string[]>;

/** Agents delete files with shell commands that no hook describes. A file that
 * disappears while exactly one session is at work, and that this session knew
 * or Git tracks, is a deletion of that session. With several sessions at work,
 * or none, nobody is credited. */
export class Removals {
    private readonly pending = new Map<string, { root: string; worker: Worker; paths: Set<string>; time: number }>();
    private timer: ReturnType<typeof setTimeout> | undefined;

    constructor(private readonly impacts: ImpactLog, private readonly tracked: Tracked, private readonly remove: Remove,
        private readonly exists = (file: string) => lstat(file).then(() => true, () => false)) {}

    /** A path of `root` was deleted. A folder stands for the files it contained. */
    deleted(root: string, absolute: string, time = Date.now()) {
        if (!path.isAbsolute(absolute) || !isInside(root, absolute)) return;
        // Git replaces its own lock and index files all the time.
        const relative = path.relative(root, absolute);
        if (!relative || relative.split(path.sep).includes(".git")) return;
        // The session or prompt can change before Git and the filesystem settle.
        const worker = this.impacts.worker(root, time);
        if (!worker) return;
        const key = JSON.stringify([root, worker.agent, worker.session, worker.id, worker.time]);
        const entry = this.pending.get(key) ?? { root, worker, paths: new Set<string>(), time };
        entry.paths.add(absolute);
        this.pending.set(key, entry);
        this.timer ??= setTimeout(() => void this.flush(), settleMs);
    }

    async flush() {
        clearTimeout(this.timer);
        this.timer = undefined;
        const batches = [...this.pending.values()];
        this.pending.clear();
        for (const { root, worker, paths, time } of batches) {
            const relative = [...paths].map(p => path.relative(root, p).split(path.sep).join("/"));
            const under = (file: string) => relative.some(r => file === r || file.startsWith(r + "/"));
            const files = new Set([...worker.known].filter(under));
            for (const file of await this.tracked(root, relative).catch(() => [])) if (under(file)) files.add(file);
            for (const file of files) {
                const absolute = path.join(root, file);
                // A save that replaces a file deletes it for a moment.
                if (!await this.exists(absolute) && !this.impacts.reversing(root, absolute))
                    this.remove(root, worker.id, absolute, worker.agent, worker.session, time);
            }
        }
    }

    dispose() {
        clearTimeout(this.timer);
        this.timer = undefined;
        this.pending.clear();
    }
}
