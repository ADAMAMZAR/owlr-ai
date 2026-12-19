//! `owlr map`: a structural view of a project (modules, database, pages,
//! routes) built deterministically from the code, reusing a graph tool's
//! index when one is present, and the structural difference between two
//! snapshots.

mod api;
mod api_access;
mod api_setup;
mod router;
mod assistance;
mod identity;
mod infrastructure;
mod documents;
mod http;
mod technology;
mod catalog;
mod manifests;
mod extractors;
mod typescript;
mod map_agent;
mod classify;
mod codegraph;
mod config;
mod cql;
mod data_links;
mod diff;
mod evidence;
mod exports;
mod frameworks;
#[cfg(test)]
mod fixtures;
mod flutter;
mod inventory;
mod js;
mod keys;
mod mermaid;
mod native;
pub mod model;
mod mongoose;
mod orm;
mod pages;
mod prisma;
mod python;
mod registrations;
mod responsibilities;
mod profiles;
mod reachability;
mod stores;
mod routes;
mod scan;
mod session;
mod sql;
mod sqlalchemy;
mod typeorm;
mod workspace;
mod service_calls;

use model::{Finding, Model};
use scan::Project;
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::Path,
};

const DATABASE: &str = "database";
const FORMATS: &[&str] = &["json", "mermaid", "inventory"];

const USAGE: &str = "Usage: owlr map [ROOT] [--format json|mermaid|inventory] [--view all|architecture|data|pages] [--out FILE]
       owlr map [ROOT] --assist-plan [--incremental | --peer ROOT ...]
       owlr map ROOT --workspace-plan --peer ROOT [--peer ROOT ...]
       owlr map ROOT --workspace-assist --peer ROOT ... --agent AGENT --model MODEL --plan-id ID
       owlr map [ROOT] --assist --agent codex|claude-code|gemini|antigravity-cli --model MODEL [--effort LEVEL] --plan-id ID [--incremental] [--workspace-context JSON]
       owlr map [ROOT] --scan-status
       owlr map ROOT --reset-plan [--peer ROOT ...]
       owlr map ROOT --reset-map --plan-id ID [--peer ROOT ...]
       owlr map [ROOT] --check-config
       owlr map diff OLD.json NEW.json [--format text|json]

map prints a JSON snapshot or Mermaid diagrams of ROOT (the current folder by default).
Use --format inventory to list folders and files without reading source contents.
diff compares two snapshots written in the default JSON format.";

/// Import graph between project files.
#[derive(Default)]
pub struct Imports {
    /// File → project files it imports.
    pub forward: BTreeMap<String, BTreeSet<String>>,
    /// File → project files that import it.
    pub reverse: BTreeMap<String, BTreeSet<String>>,
    /// File → external packages it imports.
    pub external: BTreeMap<String, BTreeSet<String>>,
}

impl Imports {
    fn build(project: &Project) -> Self {
        let mut imports = Self::default();
        for (file, text) in project.code_files() {
            for specifier in scan::import_specifiers(text) {
                if let Some(target) = project.resolve(file, specifier) {
                    imports.forward.entry(file.clone()).or_default().insert(target.clone());
                    imports.reverse.entry(target).or_default().insert(file.clone());
                } else if let Some(package) = scan::package_name(specifier) {
                    imports.external.entry(file.clone()).or_default().insert(package);
                }
            }
        }
        imports
    }

    pub fn importers(&self, file: &str) -> impl Iterator<Item = &String> {
        self.reverse.get(file).into_iter().flatten()
    }
}

pub fn build(root: &Path) -> Result<Model, String> {
    let project = Project::load(root).map_err(|e| format!("{}: {e}", root.display()))?;
    Ok(analyze(root, &project))
}

fn analyze(root: &Path, project: &Project) -> Model {
    let mut model = Model {
        version: model::VERSION,
        graph_version: 1,
        root: inventory::root_name(root),
        components: project.config.components.clone(),
        diagnostics: project.config.warnings.clone(),
        ..Model::default()
    };

    for (file, role) in &project.roles {
        if role.support() {
            model.support.entry(*role).or_default().push(file.clone());
        } else if *role != classify::Role::Source {
            model.roles.insert(file.clone(), *role);
        }
    }
    registrations::diagnostics(project, &mut model);
    for warning in &model.diagnostics {
        eprintln!("owlr map: {warning}");
    }
    database(project, &mut model);
    let imports = Imports::build(project);
    let mut evidence = evidence::Evidence::default();
    native::scan(project, &mut model, &mut evidence);
    for (file, unit) in &project.python {
        for (line, target, _) in &unit.review.workflows {
            evidence.record(
                file,
                target,
                evidence::Relation::Workflow,
                "registration",
                Some(*line),
                true,
            );
        }
    }

    // Routes come from owlr's scanners only. CodeGraph, Graphify and
    // codebase-memory are lookups for the AI-Assisted Scan, never facts.
    let mut routes = Vec::new();
    for (file, text) in project.code_files() {
        model.client_calls.extend(routes::client_calls(file, text));
        let found = routes::scan(project, file, text);
        if !found.is_empty() {
            model.sources.insert("route-scan".to_string());
        }
        routes.extend(found);
    }
    let found = typescript::routes(project);
    for route in &found {
        model.sources.insert(if route.source == "scan" { "route-scan".to_owned() } else { route.source.clone() });
    }
    routes.extend(found);
    for (file, text) in &project.texts {
        let found = extractors::routes(project, file, text);
        for route in &found {
            model.sources.insert(route.source.clone());
        }
        routes.extend(found);
    }
    let site = pages::pages(project);
    if !site.pages.is_empty() {
        model.sources.insert("next".to_string());
    }
    model.navigation = pages::navigation(project, &imports, &site);
    model.pages = site.pages;
    frameworks::scan(project, &mut model, &mut routes);
    stores::scan(project, &mut model);
    assistance::scan_clients(project, &mut model);
    http::scan(project, &mut model);
    documents::scan(project, &mut model);
    data_links::scan(project, &mut model);
    // Merge per declaration, never per file. Prefer an actual handler, then
    // the fresh index (inserted first) over the native fallback for a tie.
    routes.sort_by(|a, b| a.identity().cmp(&b.identity())
        .then_with(|| a.handler.is_empty().cmp(&b.handler.is_empty())));
    routes.dedup_by(|a, b| a.identity() == b.identity());
    model.routes = routes;
    routes::resolve_calls(&mut model.client_calls, &model.routes);
    http::resolve(&mut model);

    modules(project, &imports, &mut model);
    technology::scan(project, &mut model);
    infrastructure::scan(project, &mut model);
    service_calls::scan(project, &mut model);
    responsibilities::scan(project, &mut model);
    profiles::scan(project, &mut model);
    evidence.finish(&imports, &mut model);
    api::scan(project, &mut model);
    model.cleanup = Some(reachability::analyze(project, &model));
    findings(project, &imports, &mut model);
    model.anomalies = assistance::anomalies(root, project);
    model
}

fn database(project: &Project, model: &mut Model) {
    let schema = prisma::parse(
        project.texts.iter().filter(|(f, _)| f.ends_with(".prisma")).map(|(f, t)| (f.as_str(), t.as_str())),
    );
    let mut replay = sql::Replay::default();
    for (file, text) in project.texts.iter().filter(|(f, _)| f.ends_with(".sql")) {
        replay.apply(file, text);
    }
    if !replay.tables.is_empty() || !replay.renames.is_empty() {
        model.sources.insert("sql".to_string());
    }
    model.renames = std::mem::take(&mut replay.renames);
    if !schema.tables.is_empty() {
        model.sources.insert("prisma".to_string());
        model.tables = schema.tables;
        model.enums = schema.enums;
        model.relations = schema.relations;
        model.data_links = schema.links;
    }
    let scripts = js::Scripts::new(project);
    let evidence = stores::collect(project, &scripts);
    let store = |file: &str| stores::dialect(&evidence, file, None);
    let context = orm::Context { scripts: &scripts, store: &store };
    typeorm::scan(&context, model);
    mongoose::scan(&context, model);
    sqlalchemy::scan(project, model, &store);
    cql::scan(project, model);
    // The schema is the source of truth; migrations only add evidence.
    orm::migrations(project, model, replay, |file| stores::dialect(&evidence, file, project.texts.get(file).map(String::as_str)));
    model.stores = evidence;
    keys::scan(project, &scripts, model);
}

fn modules(project: &Project, imports: &Imports, model: &mut Model) {
    let mut modules: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    for file in project.module_files() {
        let module = project.module_of(file);
        model.files.insert(file.clone(), module.clone());
        model.module_packages.entry(module.clone()).or_insert_with(||
            project.owner(file).to_owned());
        modules.entry(module).or_default();
    }
    let mut prisma = model.tables.values().filter(|t| t.source == "prisma").map(|t| t.store.clone());
    let prisma = prisma.next().flatten().filter(|first| prisma.all(|store| store.as_ref() == Some(first)));
    for (file, module) in &model.files {
        let dependencies = modules.get_mut(module).unwrap();
        if model.resources.contains_key(file) {
            dependencies.insert(DATABASE.to_string());
        }
        for package in imports.external.get(file).into_iter().flatten() {
            let store = stores::npm(package).map(str::to_string);
            if store.is_none() && !catalog::database_client(package) {
                continue;
            }
            // A mapper stands for the database it talks to, when that is known.
            let store = store.or_else(|| match package.as_str() {
                "@prisma/client" => prisma.clone(),
                _ => stores::dialect(&model.stores, file, None),
            });
            model.resources.entry(file.clone()).or_default().insert(store.unwrap_or_else(|| package.clone()));
            dependencies.insert(DATABASE.to_string());
        }
    }
    for access in model.document_models.values().flat_map(|doc| &doc.accesses) {
        if let Some(dependencies) = model.files.get(&access.file).and_then(|module| modules.get_mut(module)) {
            dependencies.insert(DATABASE.to_string());
        }
    }
    let route_files: BTreeMap<String, &str> = model.routes.iter().filter(|r| r.http_target())
        .map(|r| (r.key(), r.file.as_str())).collect();
    for call in &model.client_calls {
        let Some(file) = call.route.as_ref().and_then(|key| route_files.get(key)) else { continue };
        let server = project.owner(file);
        let client = project.module_of(&call.file);
        if project.owner(&call.file) != server {
            modules.entry(client).or_default().insert(format!("{server} (HTTP)"));
        }
    }
    model.modules = modules;
}

fn findings(project: &Project, imports: &Imports, model: &mut Model) {
    // A package that serves pages and opens a database connection itself
    // bypasses its API.
    let page_packages: BTreeSet<String> =
        model.pages.iter().filter_map(|p| project.package_of(&p.file)).map(|p| p.dir.clone()).collect();
    for (file, packages) in &imports.external {
        let Some(client) = packages.iter().find(|p| catalog::database_client(p)) else { continue };
        let in_page_package = project.package_of(file).is_some_and(|p| page_packages.contains(&p.dir));
        let has_api = !model.routes.is_empty();
        if in_page_package && has_api {
            model.findings.push(Finding {
                kind: "layer-violation".to_string(),
                severity: "high".to_string(),
                subject: file.clone(),
                detail: format!("{} reaches the database through {client}, bypassing the API", project.module_of(file)),
            });
        }
    }
    let reached: BTreeSet<_> = model.navigation.iter().map(|n| (&n.package, &n.to)).collect();
    for page in &model.pages {
        if !page.file.ends_with(".dart") && page.path != "/" && !reached.contains(&(&page.package, &page.path)) {
            model.findings.push(Finding {
                kind: "orphan-page".to_string(),
                severity: "low".to_string(),
                subject: page.subject().to_owned(),
                detail: format!("No link or navigation reaches {}", page.file),
            });
        }
    }
    model.findings.sort();
}

pub fn run(args: &[&str]) -> Result<(), String> {
    if let [root, "--session", "--out", file] = args {
        return session::run(Path::new(root), file);
    }
    if args == ["--workspace-links"] { return workspace::run(); }
    if let ["diff", rest @ ..] = args {
        return run_diff(rest);
    }
    let mut root = None;
    let mut format = "json";
    let mut view = "all";
    let mut out = None;
    let mut check = false;
    let mut setup = assistance::Options::default();
    let mut rest = args.iter();
    while let Some(arg) = rest.next() {
        match *arg {
            "--format" => format = rest.next().copied().ok_or(USAGE)?,
            "--view" => view = rest.next().copied().ok_or(USAGE)?,
            "--out" => out = Some(rest.next().copied().ok_or(USAGE)?),
            "--check-config" => check = true,
            "--scan-status" | "--assist-plan" | "--assist" | "--assist-efforts" | "--assist-models"
            | "--workspace-plan" | "--workspace-assist" | "--reset-plan" | "--reset-map" => {
                if setup.action.replace(arg).is_some() { return Err(USAGE.to_string()); }
            }
            "--model" if setup.model.is_none() => setup.model = Some(rest.next().copied().ok_or(USAGE)?),
            "--effort" if setup.effort.is_none() => setup.effort = Some(rest.next().copied().ok_or(USAGE)?),
            "--agent" if setup.agent.is_none() => setup.agent = Some(rest.next().copied().ok_or(USAGE)?),
            "--plan-id" if setup.plan_id.is_none() => setup.plan_id = Some(rest.next().copied().ok_or(USAGE)?),
            "--peer" => setup.peers.push(rest.next().copied().ok_or(USAGE)?),
            "--incremental" if !setup.incremental => setup.incremental = true,
            "--workspace-context" if setup.context.is_none() => setup.context = Some(rest.next().copied().ok_or(USAGE)?),
            "--help" | "-h" => {
                println!("{USAGE}");
                return Ok(());
            }
            value if !value.starts_with('-') && root.is_none() => root = Some(value),
            _ => return Err(USAGE.to_string()),
        }
    }
    // A typo is reported before the setup check, the inventory or a scan.
    if !FORMATS.contains(&format) {
        return Err(format!("unknown format {format}: expected {}", FORMATS.join(", ")));
    }
    mermaid::check_view(view)?;
    let root = Path::new(root.unwrap_or("."));
    if setup != assistance::Options::default() {
        if check || out.is_some() || format != "json" || view != "all" { return Err(USAGE.to_string()); }
        return assistance::run(root, setup);
    }
    if check {
        if !root.join(".owlr/project.json").is_file() {
            return Err("Missing .owlr/project.json".to_string());
        }
        let mut inventory = inventory::Inventory::discover(root).map_err(|e| e.to_string())?;
        let config = config::Config::load(root, &mut inventory, &mut BTreeMap::new());
        if !config.warnings.is_empty() { return Err(config.warnings.join("\n")); }
        println!("Valid project configuration ({} components)", config.components.len());
        return Ok(());
    }
    if format == "inventory" {
        let tree = inventory::Inventory::discover(root).map_err(|e| format!("{}: {e}", root.display()))?;
        return write(out, &(tree.json(root)? + "\n"));
    }
    assistance::require(root)?;
    let model = build(root)?;
    let text = match format {
        "json" => serde_json::to_string_pretty(&model).map_err(|e| e.to_string())? + "\n",
        "mermaid" => mermaid::render(&model, view)?,
        _ => return Err(USAGE.to_string()),
    };
    write(out, &text)
}

fn run_diff(args: &[&str]) -> Result<(), String> {
    let (old, new, format) = match args {
        [old, new] => (old, new, "text"),
        [old, new, "--format", format] => (old, new, *format),
        _ => return Err(USAGE.to_string()),
    };
    let read = |file: &str| -> Result<Model, String> {
        let text = fs::read_to_string(file).map_err(|e| format!("{file}: {e}"))?;
        serde_json::from_str(&text).map_err(|e| format!("{file}: {e}"))
    };
    let difference = diff::compare(&read(old)?, &read(new)?);
    let text = match format {
        "json" => serde_json::to_string_pretty(&difference).map_err(|e| e.to_string())? + "\n",
        "text" => diff::text(&difference),
        _ => return Err(USAGE.to_string()),
    };
    write(None, &text)
}

fn write(out: Option<&str>, text: &str) -> Result<(), String> {
    match out {
        Some(file) => fs::write(file, text).map_err(|e| format!("{file}: {e}")),
        None => {
            print!("{text}");
            Ok(())
        }
    }
}
