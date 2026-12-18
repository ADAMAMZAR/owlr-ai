//! Presentation membership only. A responsibility cannot create a dependency.
use super::{
    classify::{Role, ancestors},
    config, inventory,
    model::Model,
    scan::Project,
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    Entry,
    Pages,
    Ui,
    State,
    Client,
    Api,
    Security,
    Authentication,
    Authorization,
    Logic,
    Models,
    Storage,
    Jobs,
    Workflow,
    Platform,
    Assets,
    Tests,
    Configuration,
    Utilities,
    Scripts,
    Other,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Source {
    Manual,
    Scanner,
    Assisted,
    Convention,
    Fallback,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Assignment {
    pub kind: Kind,
    pub source: Source,
}

pub(super) fn load(
    rules: BTreeMap<String, serde_json::Value>,
    source: Source,
    files: &BTreeSet<String>,
    cfg: &mut config::Config,
) {
    for (i, (path, value)) in rules.into_iter().enumerate() {
        let prefix = format!("{path}/");
        if config::safe_path(&path)
            && (files.contains(&path)
                || files
                    .range(prefix.clone()..)
                    .next()
                    .is_some_and(|p| p.starts_with(&prefix)))
            && let Ok(kind) = serde_json::from_value::<Kind>(value)
        {
            cfg.responsibilities
                .insert(path, Assignment { kind, source });
        } else {
            cfg.warnings.push(format!(
                "Invalid or missing {source:?} responsibility at position {i}"
            ));
        }
    }
}

fn category(word: &str) -> Option<Kind> {
    use Kind::*;
    Some(match word {
        "pages" | "page" | "screens" | "screen" | "views" | "view" | "navigation" | "navigator" => {
            Pages
        }
        "components" | "component" | "widgets" | "widget" | "ui" | "layouts" | "layout"
        | "styles" | "theme" => Ui,
        "state" | "store" | "stores" | "bloc" | "blocs" | "cubit" | "providers" | "provider"
        | "redux" | "viewmodel" | "viewmodels" | "hooks" => State,
        "client" | "clients" | "network" | "networking" | "http" | "api_client" | "api_clients"
        | "api_calls" => Client,
        "routes" | "routers" | "router" | "endpoints" | "controllers" | "controller"
        | "handlers" => Api,
        "auth" | "security" | "middleware" | "middlewares" | "guards" => Security,
        "authentication" | "authn" | "signin" | "login" => Authentication,
        "authorization" | "authz" | "permissions" | "rbac" | "acl" => Authorization,
        "service" | "services" | "logic" | "domain" | "usecases" | "use_cases" | "interactors"
        | "methods" => Logic,
        "models" | "model" | "schemas" | "schema" | "entities" | "entity" | "dto" | "dtos"
        | "types" => Models,
        "storage" | "database" | "persistence" | "db" | "repositories" | "repository" | "dao"
        | "migrations" => Storage,
        "workers" | "worker" | "jobs" | "tasks" | "task" | "queues" | "scheduler" | "consumers" => {
            Jobs
        }
        "workflows" | "workflow" => Workflow,
        "assets" | "images" | "fonts" | "static" | "templates" | "translations" | "locales"
        | "i18n" | "l10n" | "public" => Assets,
        "test" | "tests" | "test_unit" | "unit_tests" | "integration_test"
        | "integration_tests" | "fixtures" | "mocks" => Tests,
        "config" | "configuration" | "settings" | "environments" | "deploy" | "deployment" => {
            Configuration
        }
        "utils" | "utilities" | "helpers" | "helper" | "logger" | "logging" | "extensions" => {
            Utilities
        }
        "scripts" | "tools" | "bin" => Scripts,
        _ => return None,
    })
}

fn convention(path: &str, flutter: bool, frontend: bool) -> Option<Kind> {
    let (dir, file) = path.rsplit_once('/').unwrap_or(("", path));
    let dir = dir.to_ascii_lowercase();
    let first = dir.split('/').next()?;
    if flutter
        && matches!(
            first,
            "ios" | "android" | "linux" | "macos" | "windows" | "web"
        )
    {
        return Some(Kind::Platform);
    }
    let name = file.rsplit_once('.').map_or(file, |(s, _)| s);
    let stem = name.to_ascii_lowercase();
    if matches!(
        stem.as_str(),
        "main" | "bootstrap" | "asgi" | "wsgi" | "program"
    ) {
        return Some(Kind::Entry);
    }
    let classify = |s: &str| match s {
        "api" if frontend => Some(Kind::Client),
        "api" => Some(Kind::Api),
        "routes" | "router" if frontend => Some(Kind::Pages),
        "controller" | "controllers" if frontend => Some(Kind::State),
        _ => category(s),
    };
    classify(&stem)
        .or_else(|| {
            stem.rsplit_once(['_', '-', '.'])
                .and_then(|(_, s)| classify(s))
        })
        .or_else(|| {
            let i = name.rfind(|c: char| c.is_ascii_uppercase())?;
            (i > 0).then(|| classify(&stem[i..])).flatten()
        })
        .or_else(|| dir.rsplit('/').find_map(classify))
}

// Only the category leaves the scanner. Ambiguous files keep their normal fallback.
fn dart_declarations(project: &Project, file: &str) -> Option<Kind> {
    if !file.ends_with(".dart") {
        return None;
    }
    let text = project.texts.get(file)?;
    let mut found = None;
    for (_, line) in super::native::lines(text, false) {
        let Some((_, base)) = line
            .strip_prefix("class ")
            .and_then(|s| s.split_once(" extends "))
        else {
            continue;
        };
        let kind = match base.split(['<', ' ', '{']).next()? {
            "StatelessWidget" | "StatefulWidget" | "ConsumerWidget" | "ConsumerStatefulWidget" => {
                Kind::Ui
            }
            "ChangeNotifier" | "StateNotifier" | "Bloc" | "Cubit" => Kind::State,
            _ => continue,
        };
        if found.is_some_and(|prior| prior != kind) {
            return None;
        }
        found = Some(kind);
    }
    found
}

/// Resolve the deepest applicable hint, without crossing package boundaries.
/// Strong local observations outrank agent choices, including after a file changes.
pub(super) fn scan(project: &Project, model: &mut Model) {
    use Kind::*;
    let mut observed = BTreeMap::<&str, Kind>::new();
    for doc in model.document_models.values() {
        for access in &doc.accesses {
            observed.insert(&access.file, Storage);
        }
    }
    for file in model.resources.keys() {
        observed.insert(file, Storage);
    }
    for doc in model.document_models.values() {
        observed.insert(&doc.file, Models);
    }
    for c in model.client_calls.iter().chain(&model.possible_calls) {
        observed.insert(&c.file, Client);
    }
    for p in &model.pages {
        observed.insert(&p.file, Pages);
    }
    for r in &model.routes {
        observed.insert(&r.file, Api);
    }
    for c in model.components.values() {
        for path in &c.entry_points {
            observed.insert(path, Entry);
        }
    }
    for (file, module) in &model.files {
        let pkg = &model.module_packages[module];
        let mut manual = None;
        let mut assisted = None;
        for path in ancestors(file).take_while(|p| p.len() >= pkg.len()) {
            if let Some(&hint) = project.config.responsibilities.get(path) {
                match hint.source {
                    Source::Manual => {
                        manual = Some(hint);
                        break;
                    }
                    _ if assisted.is_none() => assisted = Some(hint),
                    _ => {}
                }
            }
        }
        let role = project.roles[file];
        let fact = match role {
            Role::Workflow => Some(Workflow),
            Role::Test => Some(Tests),
            Role::Infrastructure | Role::Configuration => Some(Configuration),
            _ => observed.get(file.as_str()).copied(),
        };
        let identity = || {
            super::identity::access(project, file).map(|kind| Assignment {
                kind,
                source: Source::Scanner,
            })
        };
        let assignment = manual
            .or_else(|| {
                fact.map(|kind| Assignment {
                    kind,
                    source: Source::Scanner,
                })
            })
            .or_else(identity)
            .or(assisted)
            .or_else(|| {
                project
                    .python
                    .get(file)
                    .filter(|unit| !unit.review.workflows.is_empty())
                    .map(|_| Assignment {
                        kind: Workflow,
                        source: Source::Assisted,
                    })
            })
            .unwrap_or_else(|| {
                let relative = file
                    .strip_prefix(pkg)
                    .unwrap_or(file)
                    .trim_start_matches('/');
                let flutter = model
                    .technologies
                    .get(pkg)
                    .is_some_and(|t| t.contains("Flutter"));
                let frontend = flutter
                    || model
                        .technologies
                        .get(pkg)
                        .is_some_and(|t| t.contains("React") || t.contains("Next.js"))
                    || model
                        .components
                        .get(pkg)
                        .is_some_and(|c| c.kind == config::Kind::Frontend);
                if let Some(kind) = convention(relative, flutter, frontend)
                    .or_else(|| dart_declarations(project, file))
                {
                    Assignment {
                        kind,
                        source: Source::Convention,
                    }
                } else {
                    Assignment {
                        kind: Other,
                        source: Source::Fallback,
                    }
                }
            });
        model.responsibilities.insert(file.clone(), assignment);
    }
    // Paths only. Passive files remain outside the dependency graph.
    model.structure_files = project
        .files
        .iter()
        .filter(|file| !model.files.contains_key(*file))
        .cloned()
        .collect();
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Candidate {
    pub path: String,
    files: usize,
    languages: BTreeSet<&'static str>,
    #[serde(skip_serializing_if = "BTreeSet::is_empty")]
    signals: BTreeSet<&'static str>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    api: BTreeMap<&'static str, usize>,
}

/// Ask about existing directories within components, including source trees
/// below a generic container. Only counts and fixed signal names leave Rust.
pub(super) fn candidates(project: &Project) -> Vec<Candidate> {
    let mut dirs = BTreeMap::<&str, Candidate>::new();
    let api = super::api::setup_signals(project);
    for file in project.module_files() {
        let Some(lang) = inventory::language(file) else {
            continue;
        };
        if project.roles[file] != Role::Source
            || ancestors(file).any(|p| {
                project
                    .config
                    .responsibilities
                    .get(p)
                    .is_some_and(|a| a.source == Source::Manual)
            })
        {
            continue;
        }
        let owner = project.owner(file);
        let unit = project.python.get(file);
        let declaration = dart_declarations(project, file);
        let access = super::identity::access(project, file);
        for path in ancestors(file).skip(1).take(4) {
            if path.len() <= owner.len() {
                break;
            }
            if path.len() > 150
                || !config::safe_path(path)
                || matches!(path.rsplit('/').next(), Some("lib" | "src" | "source"))
            {
                continue;
            }
            let dir = dirs.entry(path).or_insert_with(|| Candidate {
                path: path.to_string(),
                ..Default::default()
            });
            dir.files += 1;
            dir.languages.insert(lang);
            match access {
                Some(Kind::Authentication) => {
                    dir.signals.insert("identity verification");
                }
                Some(Kind::Authorization) => {
                    dir.signals.insert("permission checks");
                }
                Some(Kind::Security) => {
                    dir.signals.insert("mixed access checks");
                }
                _ => {}
            }
            match declaration {
                Some(Kind::Ui) => {
                    dir.signals.insert("widget declarations");
                }
                Some(Kind::State) => {
                    dir.signals.insert("state declarations");
                }
                _ => {}
            }
            if project.requests.contains_key(file) {
                dir.signals.insert("request arguments");
            }
            if let Some(counts) = api.get(file) {
                for (&kind, &count) in counts {
                    *dir.api.entry(kind).or_default() += count;
                }
            }
            if unit.is_some_and(|u| u.imports.values().any(|(m, _)| m == "beanie")) {
                dir.signals.insert("Beanie imports");
            }
        }
    }
    let mut choices = dirs.into_values().collect::<Vec<_>>();
    choices
        .sort_by_key(|d| std::cmp::Reverse((!d.api.is_empty() || !d.signals.is_empty(), d.files)));
    choices
}
