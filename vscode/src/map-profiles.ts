import type { Location, MapModel, Scene, SceneNode, View } from "./map-layout";
import { defaultCanvas, grid, gridSize, tile } from "./map-grid";
import type { MapExplorer } from "./map-explorer";
import { hasPages } from "./map-catalog";

const available = new WeakMap<MapExplorer, readonly View[]>();
const descriptions = new Map(Object.entries({
    web: "Web app", mobile: "Mobile app", desktop: "Desktop app", cli: "CLI", service: "Service",
    library: "Library", worker: "Worker", mixed: "Mixed project", infrastructure: "Infrastructure",
    monolith: "Monolith", modularMonolith: "Modular monolith", microservices: "Microservices", distributed: "Distributed"
}));
export function projectDescription(model: MapModel) {
    return [model.projectProfile, model.architecture].map(key => descriptions.get(key ?? "")).filter(Boolean).join(" · ");
}

export function identityLayers(model: MapModel) {
    const kinds = new Set(Object.values(model.responsibilities ?? {}).map(v => v.kind));
    return [kinds.has("authentication") && "Authentication", kinds.has("authorization") && "Authorization"]
        .filter(Boolean).join(" · ");
}
export function availableViews(explorer: MapExplorer): readonly View[] {
    const cached = available.get(explorer);
    if (cached) return cached;
    const models = explorer.before ? [explorer.after, explorer.before] : [explorer.after];
    const views: View[] = [];
    if (explorer.graph.modules.length || models.some(m => m.infrastructure?.length)) views.push("architecture");
    if (explorer.hasInventory) views.push("structure");
    if (models.some(m => m.stores?.length || Object.values(m.resources ?? {}).some(names => names.length)
        || [m.tables, m.documentModels, m.enums].some(entries => Object.keys(entries ?? {}).length))) views.push("data");
    if (models.some(hasPages)) views.push("pages");
    // Outgoing calls are shown in Architecture. The API catalog starts at a declared route.
    if (models.some(m => m.routes?.length)) views.push("api");
    if (models.some(m => m.commands?.length)) views.push("commands");
    available.set(explorer, views);
    return views;
}

export function commandScene(after: MapModel, before?: MapModel, at: Location = {}, size = defaultCanvas): Scene {
    const commands = (m?: MapModel) => new Map(m?.commands?.map(c => [JSON.stringify([c.name, c.file]), c]));
    const now = commands(after), old = commands(before);
    const all = [...new Map([...old, ...now])];
    const { capacity } = gridSize(size);
    const pages = Math.max(1, Math.ceil(all.length / capacity)), page = Math.min(at.page ?? 0, pages - 1);
    const items: SceneNode[] = all.slice(page * capacity, (page + 1) * capacity).map(([id, c]) => ({
        ...tile(id, "file", c.name, !before ? "same" : !now.has(id) ? "removed" : old.has(id) ? "same" : "added"),
        role: c.registration ? "CLI command · wrapper" : "CLI command", file: c.file, line: c.line, detail: c.file + " · L" + c.line
    }));
    const scene = grid(items, [], size, { at: { catalog: "commands", page }, pages, total: all.length,
        trail: [{ label: "Commands", at: { catalog: "commands" } }] });
    if (!items.length) scene.empty = "No static subcommands found in supported CLI declarations.";
    return scene;
}
