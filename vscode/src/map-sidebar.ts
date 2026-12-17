import * as vscode from "vscode";
import * as path from "node:path";
import { Anomaly, Location, MapModel, modulePackages } from "./map-layout";
import { MapPanel, MapSource, openMapFile } from "./map-panel";
import { language } from "./map-relations";
import { componentNames } from "./map-topology";
import { infrastructureBoards } from "./map-infrastructure";
import { workspaceId } from "./map-workspace";
import { workspaceFile } from "./workspace";

interface Entry {
    label: string;
    icon: string;
    count?: number;
    children?: () => Entry[] | Promise<Entry[]>;
    select?: () => unknown;
}

const anomalyLabels: Record<string, string> = {
    "new-component": "New folder",
    "new-technology": "New technology",
    "new-route-style": "New route style",
    "new-container": "New container",
    "new-client": "New HTTP client",
    "stale-verdict": "Saved decision no longer matches"
};

/** One line per anomaly, e.g. "New technology · nestjs · apps/api". */
export function describeAnomaly(anomaly: Anomaly) {
    return [anomalyLabels[anomaly.kind] ?? anomaly.kind, anomaly.detail, anomaly.subject || "Project root"]
        .filter(Boolean).join(" · ");
}

/** VS Code owns visibility, position, expansion and keyboard navigation. */
export function registerMapNavigation(context: vscode.ExtensionContext, source: MapSource) {
    const changed = new vscode.EventEmitter<Entry | undefined>();
    const models = new Map<string, MapModel>();
    const panel = () => MapPanel.show(context.extensionUri, source);
    const visit = (root: string, at: Location = {}) => () => panel().visit(root, at);
    source.present = (root, model) => {
        if (models.get(root) === model) return;
        if (model) models.set(root, model);
        else models.delete(root);
        changed.fire(undefined);
    };

    function choose(root: string, files: readonly string[], label: string, support = false) {
        return async () => {
            const file = await vscode.window.showQuickPick(files, { title: label, placeHolder: "Find a file by path" });
            if (!file || !source.roots().some(r => r.id === root)) return;
            if (!support) return panel().visit(root, {}, file);
            const target = await workspaceFile(path.resolve(root, file), source.roots().map(r => r.id));
            if (target?.root === root && vscode.workspace.isTrusted) {
                await openMapFile(vscode.Uri.file(target.file));
            }
        };
    }

    async function contents(root: string): Promise<Entry[]> {
        const status = await source.status?.(root);
        if (status === "required") return [{ label: "Run first AI-Assisted Scan…", icon: "sparkle", select: () => source.scan?.(root) }];
        if (status === "unavailable") return [{ label: "Check Owlr CLI and retry…", icon: "warning", select: () => source.scan?.(root) }];
        const model = await source.current(root, models.get(root));
        if (!model || !source.roots().some(r => r.id === root)) return [{ label: "No snapshot available", icon: "info" }];
        models.set(root, model);
        const graph = modulePackages(Object.keys(model.modules).sort(), model);
        const files = Object.keys(model.files ?? {}).sort();
        const names = componentNames(model);
        const packages: Entry[] = graph.names.map(pkg => {
            const modules = graph.packages.get(pkg)!;
            return {
                label: names.get(pkg) ?? (pkg || "Root modules"), icon: "package", count: modules.length,
                select: visit(root, { pkg }),
                children: () => modules.map(module => ({
                    label: pkg && module.startsWith(pkg + "/") ? module.slice(pkg.length + 1) : module,
                    icon: "symbol-module", select: visit(root, { module })
                }))
            };
        });
        const support = Object.entries(model.support ?? {});
        const entries: Entry[] = [
            { label: "Find in project", icon: "search", count: files.length, select: choose(root, files, "Mapped files") },
            ...packages,
            ...infrastructureBoards(model.infrastructure).map(({ label, count, infra }) => ({
                label, count, icon: "server-environment", select: visit(root, { infra })
            })),
            { label: "Languages", icon: "symbol-key", children: () => {
                const byLanguage = new Map<string, string[]>();
                for (const file of files) {
                    const lang = language(file);
                    if (!byLanguage.has(lang)) byLanguage.set(lang, []);
                    byLanguage.get(lang)!.push(file);
                }
                return [...byLanguage].sort(([a],[b]) => a.localeCompare(b))
                    .map(([label, paths]) => ({ label, count: paths.length, icon: "file-code", select: choose(root, paths, label) }));
            } }
        ];
        if (support.length) entries.push({ label: "Supporting files", icon: "archive",
            count: support.reduce((n, [, paths]) => n + paths.length, 0),
            children: () => support.map(([label, paths]) => ({ label, icon: "files", count: paths.length, select: choose(root, paths, label, true) }))
        });
        for (const label of model.diagnostics ?? []) entries.push({ label, icon: "warning" });
        const anomalies = model.anomalies ?? [];
        if (anomalies.length) entries.push({ label: "Not covered by the AI-Assisted Scan", icon: "sparkle", count: anomalies.length,
            children: () => [
                { label: "Review these changes with AI…", icon: "sparkle", select: () => source.scan?.(root) },
                ...anomalies.map(anomaly => ({ label: describeAnomaly(anomaly), icon: anomaly.kind === "stale-verdict" ? "warning" : "diff-added",
                    select: model.files?.[anomaly.subject] ? () => panel().visit(root, {}, anomaly.subject) : undefined }))
            ]
        });
        return entries;
    }

    const tree = vscode.window.createTreeView<Entry>("owlr.project", {
        treeDataProvider: {
            onDidChangeTreeData: changed.event,
            getChildren(item) {
                if (item) return item.children?.() ?? [];
                const roots = source.roots();
                const entries: Entry[] = roots.length > 1 ? [{ label: "Workspace overview", icon: "layers", select: visit(workspaceId) }] : [];
                return [...entries, ...roots.map(root => ({
                    label: root.name, icon: "root-folder", children: () => contents(root.id), select: visit(root.id)
                }))];
            },
            getTreeItem(item) {
                const node = new vscode.TreeItem(item.label, item.children
                    ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
                node.iconPath = new vscode.ThemeIcon(item.icon);
                if (item.count !== undefined) node.description = item.count.toLocaleString();
                if (item.select) node.command = { command: "owlr.mapVisit", title: "Show in map", arguments: [item] };
                return node;
            }
        }
    });
    context.subscriptions.push(changed, tree,
        vscode.commands.registerCommand("owlr.mapVisit", (item: Entry) => { if (vscode.workspace.isTrusted) return item?.select?.(); }),
        vscode.commands.registerCommand("owlr.revealInMap", async (uri?: vscode.Uri) => {
            const file = uri ?? vscode.window.activeTextEditor?.document.uri;
            if (!vscode.workspace.isTrusted || file?.scheme !== "file") return;
            const owned = await workspaceFile(file.fsPath, source.roots().map(r => r.id));
            if (!owned) return;
            return panel().visit(owned.root, {}, path.relative(owned.root, owned.file).split(path.sep).join("/"));
        }),
        vscode.workspace.onDidChangeWorkspaceFolders(() => {
            const roots = new Set(source.roots().map(r => r.id));
            for (const root of models.keys()) if (!roots.has(root)) models.delete(root);
            changed.fire(undefined);
        }));
    return (root: string) => {
        models.delete(root);
        changed.fire(undefined);
    };
}
