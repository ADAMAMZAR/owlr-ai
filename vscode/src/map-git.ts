import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import type { MapExplorer } from "./map-explorer";
import type { Scene } from "./map-layout";
import { Marks } from "./map-marks";

const exec = promisify(execFile);
async function readGit(root: string, ...args: string[]) {
    const { stdout } = await exec("git", ["--no-optional-locks", "--literal-pathspecs", "-c", "core.fsmonitor=false",
        "-C", root, ...args], { windowsHide: true, timeout: 8000, maxBuffer: 8 << 20, encoding: "utf8",
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_NO_LAZY_FETCH: "1" } });
    return stdout;
}

/** Files that the index tracks under `paths`, also after they were deleted from disk. */
export async function trackedFiles(root: string, paths: string[], read: typeof readGit = readGit) {
    if (!paths.length) return [];
    const files: string[] = [];
    // Keep each command line short on Windows.
    for (let i = 0; i < paths.length; i += 200) {
        const out = await read(root, "ls-files", "-z", "--", ...paths.slice(i, i + 200));
        files.push(...out.split("\0").filter(Boolean));
    }
    return files;
}

type State = "added" | "edited" | "removed" | "renamed" | "untracked" | "conflict";
type Change = { file: string; kind: State; from?: string; plus: number; minus: number; binary?: boolean };
type Read = typeof readGit;
export type Changes = Awaited<ReturnType<typeof readChanges>>;
const modes = [{ id: "local", label: "Local · HEAD to working tree" }, { id: "staged", label: "Staged · HEAD to index" },
    { id: "commit", label: "Last commit · first parent to HEAD" }];
export function gitMode(id: string) { return modes.some(m => m.id === id) ? id : "local"; }

function paths(names: string, numstat: string) {
    const files = new Map<string, Change>();
    const records = names.split("\0");
    for (let i = 0; i < records.length && records[i];) {
        const letter = records[i++][0];
        const from = letter === "R" || letter === "C" ? records[i++] : undefined;
        const file = records[i++];
        if (!file) continue;
        const kind = letter === "A" || letter === "C" ? "added" : letter === "D" ? "removed" :
            letter === "U" ? "conflict" : from ? "renamed" : "edited";
        files.set(file, { file, kind, from, plus: 0, minus: 0 });
    }
    const stats = numstat.split("\0");
    for (let i = 0; i < stats.length && stats[i];) {
        const entry = stats[i++];
        const tab = entry.indexOf("\t"), next = entry.indexOf("\t", tab + 1);
        const plus = entry.slice(0, tab), minus = entry.slice(tab + 1, next);
        // Under -z, a rename has an empty name followed by two NUL-delimited paths.
        let file = entry.slice(next + 1);
        if (!file) { i++; file = stats[i++]; }
        const item = files.get(file);
        if (!item) continue;
        if (plus === "-" || minus === "-") item.binary = true;
        else if (/^\d+$/.test(plus) && /^\d+$/.test(minus)) {
            item.plus = Number(plus);
            item.minus = Number(minus);
        }
    }
    return files;
}

const oid = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
export async function readChanges(root: string, mode: string, run: Read = readGit) {
    // Independent reads run together: the list opens after the slowest one, not after all of them.
    const [where, state] = await Promise.all([run(root, "rev-parse", "--show-prefix"), run(root, "status", "--porcelain=v2", "--branch", "-z",
        "--no-ahead-behind", mode === "local" ? "--untracked-files=all" : "--untracked-files=no", "--", ".")]);
    const prefix = where.replace(/\r?\n$/, "");
    const status = state.split("\0");
    const header = (name: string) => status.find(s => s.startsWith("# branch." + name + " "))?.slice(10 + name.length) ?? "";
    const head = header("oid");
    const branch = header("head") === "(detached)" ? "Detached " + head.slice(0, 8) : header("head");
    if (head !== "(initial)" && !oid.test(head)) throw Error("No usable HEAD");
    if (mode === "commit" && head === "(initial)") return { branch, head, prefix, base: "", changes: [] as Change[] };
    const format = head === "(initial)" ? (await run(root, "rev-parse", "--show-object-format")).trim() :
        head.length === 64 ? "sha256" : "sha1";
    const empty = () => createHash(format === "sha256" ? "sha256" : "sha1").update("tree 0\0").digest("hex");
    let base = head === "(initial)" ? empty() : head;
    if (mode === "commit") {
        const [tip, parent] = (await run(root, "rev-list", "--parents", "-n1", head)).trim().split(/\s+/);
        if (tip !== head || (parent && !oid.test(parent))) throw Error("Invalid parent");
        if (!parent && (await run(root, "rev-parse", "--is-shallow-repository")).trim() === "true") throw Error("Unavailable parent");
        base = parent || empty();
    }
    // A single comparison against the same base accounts for both index and worktree changes.
    const diff = (style: string) => run(root, "diff", "--no-ext-diff", "--no-textconv", "--relative", "--find-renames",
        style, "-z", ...(mode === "staged" ? ["--cached"] : []), base, ...(mode === "commit" ? [head] : []), "--", ".");
    const files = paths(...await Promise.all([diff("--name-status"), diff("--numstat")]));
    if (mode !== "commit") for (let i = 0; i < status.length; i++) {
        const record = status[i];
        if (record.startsWith("2 ")) { i++; continue; }
        const conflict = record.startsWith("u ");
        if (!conflict && !record.startsWith("? ")) continue;
        const name = conflict ? record.split(" ").slice(10).join(" ") : record.slice(2);
        if (!name.startsWith(prefix)) continue;
        const file = name.slice(prefix.length);
        if (!file || files.has(file) && !conflict) continue;
        files.set(file, { file, kind: conflict ? "conflict" : "untracked", plus: 0, minus: 0 });
    }
    return { branch, head, prefix, base, changes: [...files.values()] };
}

export async function deletedSource(root: string, report: Changes, file: string, run: Read = readGit) {
    if (!oid.test(report.base) || !report.changes.some(c => c.kind === "removed" && c.file === file && !c.binary)) return;
    const text = await run(root, "cat-file", "blob", report.base + ":" + report.prefix + file);
    if (!text.includes("\0")) return text;
}

export function gitReport(report: Changes | undefined, mode: string, explorer: MapExplorer, scene: Scene, offset: number, limit = 40) {
    const marks = new Marks(explorer, scene), events = new Map<string, { op: string }>();
    const totals = new Map<string, { plus: number; minus: number; count: number }>();
    const files = report?.changes ?? [];
    const counts = new Map<string, number>();
    const delta = (p: number, m: number) => "+" + p.toLocaleString("en-US") + " −" + m.toLocaleString("en-US");
    let plus = 0, minus = 0, binaries = 0;
    for (const change of files) {
        const { file, kind } = change;
        const module = explorer.graph.files[file] ?? (change.from ? explorer.graph.files[change.from] : undefined);
        let pkg = explorer.graph.owners.get(module);
        if (pkg === undefined) {
            for (let i = file.lastIndexOf("/"); i > 0; i = file.lastIndexOf("/", i - 1)) {
                if (explorer.graph.packages.has(file.slice(0, i))) { pkg = file.slice(0, i); break; }
            }
        }
        const key = pkg === undefined ? "Other paths" : explorer.relations.names.get(pkg) || pkg || "Root modules";
        const total = totals.get(key) ?? { plus: 0, minus: 0, count: 0 };
        total.plus += change.plus;
        total.minus += change.minus;
        total.count++;
        totals.set(key, total);
        plus += change.plus;
        minus += change.minus;
        if (change.binary) binaries++;
        counts.set(kind, (counts.get(kind) ?? 0) + 1);
        const op = kind === "renamed" ? "edited" : kind === "untracked" ? "added" : kind;
        if (scene.api) events.set(file, { op });
        // Git does not count the lines of untracked or binary files.
        else marks.file(file, op, undefined, pkg, change.binary || kind === "untracked" || kind === "conflict"
            ? undefined : [change.plus, change.minus]);
    }
    if (events.size) marks.endpoints(events);
    // What needs attention first, then Git's own order by path.
    const rank = (c: Change) => c.kind === "conflict" ? 0 : c.kind === "untracked" ? 2 : 1;
    const rows = [...files].sort((a, b) => rank(a) - rank(b)).slice(offset, offset + limit).map(c => ({
        file: c.file, kind: c.kind, tree: true, base: c.kind === "removed" && !c.binary,
        unavailable: c.kind === "removed" && !!c.binary, offMap: c.kind !== "removed" && !explorer.tree.has(c.file),
        ...(c.binary || rank(c) !== 1 ? {} : { plus: c.plus, minus: c.minus }),
        note: [c.from && "From " + c.from, c.binary && "Binary"].filter(Boolean).join(" · ") || undefined
    }));
    const summary = report ? report.branch + " · " + (report.head === "(initial)" ? "No commits yet" : report.head.slice(0, 8)) +
        " · " + delta(plus, minus) + " · " + files.length + " files" + (binaries ? " · " + binaries + " binary" : "") :
        "Git data unavailable. Check this folder, local history and Git access.";
    return { summary, options: modes, selected: mode, marks: marks.list(), total: files.length, rows, offset,
        counts: [...counts], outside: marks.outside, totals: [...totals].map(([name, v]) => ({ name, ...v })),
        git: report && { branch: report.branch, commit: report.head === "(initial)" ? "No commits yet" : report.head.slice(0, 8), plus, minus, binaries } };
}
