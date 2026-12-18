import * as path from "node:path";
import { isInside } from "./workspace";

export type DesktopRead = { file: string; lines: [number, number] | null };
type Action = { type: string; path?: string; command?: string };
export type DesktopTool = {
    type: string; status: string; cwd?: string; exitCode?: number | null;
    command?: string; commandActions?: Action[]; aggregatedOutput?: string | null;
    tool?: string; arguments?: { path?: string; file_path?: string }; result?: { isError?: boolean } | null;
};

const limit = 32;
const literal = (word: string) => !!word && !/[\x00-\x1f$*?<>|~\x60]/.test(word) && !word.startsWith("-");
type Add = (file: string, lines?: DesktopRead["lines"]) => void;

// Codex classifies some PowerShell scripts as one "unknown" action. Split
// literal arguments only. Never run the script or expand shell expressions.
function commands(text: string) {
    const parts: string[][] = [];
    let words: string[] = [], word = "", quote = "";
    const take = () => { if (word) words.push(word); word = ""; };
    for (let i = 0; i <= text.length; i++) {
        const c = text[i] ?? "\n";
        if (quote) {
            if (c === quote) {
                if (text[i + 1] === quote) { word += c; i++; }
                else quote = "";
            } else if (c === "\x60" && quote === '"' && text[i + 1] === '"') { word += '"'; i++; }
            else word += c;
        } else if (c === "'" || c === '"') quote = c;
        else if (c === "#" && !word) { while (i < text.length && text[i] !== "\n") i++; i--; }
        else if (c === ";" || c === "\n" || c === "|" || c === "&") {
            take();
            if (words.length) parts.push(words);
            words = [];
            if (c === "|" && text[i + 1] === "|") break;
        } else if (/[\s,]/.test(c)) take();
        else word += c;
    }
    return parts;
}

function readArgs(args: string[], next: string[], add: Add) {
    let count = 0, skip = 0, first = 0;
    const files: string[] = [];
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (/^-(?:Path|LiteralPath|Raw)$/i.test(a)) continue;
        if (/^-(?:Encoding|ErrorAction)$/i.test(a)) { i++; continue; }
        if (/^-(?:Head|TotalCount|First|n)$/i.test(a)) { count = Number(args[++i]); continue; }
        if (a.startsWith("-") && a !== "--") return;
        if (literal(a)) files.push(a);
    }
    if (/^(?:Select|Select-Object)$/i.test(next[0])) {
        for (let i = 1; i < next.length; i++) {
            if (/^-Skip$/i.test(next[i])) skip = Number(next[++i]);
            else if (/^-First$/i.test(next[i])) first = Number(next[++i]);
        }
        if (first) count = Math.min(count || Infinity, skip + first);
    }
    for (const file of files) add(file, count > skip && skip >= 0 ? [skip + 1, count] : null);
}

// A search over a directory is evidence only for paths in its matches.
// Never turn an enumeration (rg --files) or a pattern into a file read.
function search(args: string[], output: string, cwd: string, add: Add) {
    if (args.some(a => /^(?:--(?:files|files-without-match|help|version|json|count|count-matches|stats)|-[cL])$/.test(a))) return;
    const namesOnly = args.includes("-l") || args.includes("--files-with-matches");
    let pattern = false, options = true;
    const paths: string[] = [];
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (options && a === "--") { options = false; continue; }
        if (options && a.startsWith("-")) {
            if (/^(?:-e|--regexp)$/.test(a)) { i++; pattern = true; }
            else if (/^(?:-e.|--regexp=)/.test(a)) pattern = true;
            else if (/^(-[gABCmMtTj]|--(?:glob|iglob|type|type-not|max-count|max-depth|max-columns|context|before-context|after-context|color|encoding|threads|sort|sortr))$/.test(a)) i++;
            else if (!/^(?:-[inSHhFsuwvxolrRI]+|-[ABCmM]\d+|--[a-z-]+=.+|--(?:hidden|no-ignore|no-heading|heading|line-number|smart-case|fixed-strings|ignore-case|no-messages|files-with-matches))$/.test(a)) return;
        } else if (!pattern) pattern = true;
        else if (literal(a)) paths.push(path.resolve(cwd, a));
    }
    if (!pattern || !output.trim()) return;
    const bases = paths.length ? paths.slice(0, limit) : [cwd];
    let matched = false;
    for (const line of output.split(/\r?\n/, 2000)) {
        const match = namesOnly ? /^([^:\r\n]{1,512}|[a-z]:[\\/][^\r\n]{1,510})$/i.exec(line)
            : /^((?:[a-z]:)?[^:\r\n]{1,512}):(?:(\d+):)?/i.exec(line);
        if (!match) continue;
        if (!namesOnly && !match[2] && !/[\\/.]/.test(match[1])) continue;
        const file = path.resolve(cwd, match[1]);
        if (bases.some(base => isInside(base, file))) {
            add(file, match[2] ? [+match[2], +match[2]] : null);
            matched = true;
        }
    }
    // With just one file rg omits its name, even with -n.
    if (!matched && !namesOnly && paths.length === 1) {
        const first = /^(\d+):/m.exec(output);
        add(paths[0], first ? [+first[1], +first[1]] : null);
    }
}

function scriptReads(script: string, output: string, cwd: string, add: Add, nested = false) {
    if (script.length > 65536) return;
    const parts = commands(script);
    const helpers = new Set<string>();
    for (let i = 0; i < parts.length; i++) {
        let args = parts[i];
        if (args[0] === "rtk") args = args.slice(args[1] === "proxy" ? 2 : 1);
        if (!args.length) continue;
        const name = path.basename(args[0]).toLowerCase().replace(/\.exe$/, "");
        args = args.slice(1);
        const here: Add = (file, lines) => { if (literal(file)) add(path.resolve(cwd, file), lines); };
        if (name === "cd" || name === "set-location") {
            const dir = args.at(-1);
            if (!dir || !literal(dir)) return;
            cwd = path.resolve(cwd, dir);
        } else if (name === "function" && /^Read-[\w-]+(?:\(|$)/i.test(args[0])) {
            // A common PowerShell idiom defines and calls a local line reader.
            const end = parts.findIndex((p, j) => j >= i && p.includes("}"));
            if (end < 0) return;
            if (parts.slice(i, end + 1).some(p => p.some(a => /^Get-Content$/i.test(a)))) helpers.add(args[0].split("(")[0].toLowerCase());
            i = end;
        } else if (helpers.has(name) && args.length === 3 && /^\d+$/.test(args[1]) && /^\d+$/.test(args[2])) {
            here(args[0], [+args[1], +args[2]]);
        } else if (/^(?:get-content|gc|cat|type|head|bat)$/.test(name) || name === "read" && parts[i][0] === "rtk") {
            readArgs(args, parts[i + 1] ?? [], here);
        } else if (name === "sed" && args[0] === "-n") {
            const range = /^(\d+)(?:,(\d+))?p$/.exec(args[1]);
            if (range) for (const file of args.slice(2)) here(file, [+range[1], +(range[2] ?? range[1])]);
        } else if (name === "rg" || name === "grep") {
            search(args, output, cwd, here);
        } else if (!nested && name === "owlr" && args[0] === "run" && args.length > 1) {
            scriptReads(args.at(-1)!, output, cwd, add, true);
        } else if (!nested && /^(?:pwsh|powershell|sh|bash)$/.test(name) && /^-(?:command|l?c)$/i.test(args.at(-2) ?? "")) {
            scriptReads(args.at(-1)!, output, cwd, add, true);
        }
    }
}

/** Only completed tool results carry evidence. A native Owlr preview already
 * arrives over the listener and is intentionally not inferred a second time. */
export function desktopReads(item: DesktopTool, threadCwd?: string): DesktopRead[] {
    const cwd = item.cwd || threadCwd;
    if (item.status !== "completed" || !cwd || !path.isAbsolute(cwd)) return [];
    const reads = new Map<string, DesktopRead>();
    const add: Add = (name, lines = null) => {
        if (typeof name !== "string" || !literal(name) || reads.size >= limit) return;
        const file = path.resolve(cwd, name);
        const key = process.platform === "win32" ? file.toLowerCase() : file;
        if (reads.has(key)) return;
        if (lines && (!lines.every(Number.isSafeInteger) || lines[0] < 1 || lines[1] < lines[0])) lines = null;
        reads.set(key, { file, lines });
    };
    if (item.type === "commandExecution" && item.exitCode === 0) {
        const output = item.aggregatedOutput?.slice(0, 128 * 1024) ?? "";
        const actions = item.commandActions?.length ? item.commandActions : [{ type: "unknown", command: item.command }];
        for (const action of actions) {
            if (action.command) scriptReads(action.command, output, cwd, add);
            if (action.type === "read" && action.path) add(action.path);
        }
    } else if (item.type === "mcpToolCall" && item.result && !item.result.isError &&
        /^(?:read_file|read_text_file)$/.test(item.tool ?? "")) {
        const file = item.arguments?.path ?? item.arguments?.file_path;
        if (file) add(file);
    }
    return [...reads.values()];
}
