//! Conservative file reachability. Missing references are only meaningful with
//! a local resolver and a known starting point for the same component.
use super::{
    classify::Role, model::Model, profiles::Profile, responsibilities::Kind, scan::Project,
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet, VecDeque};

#[derive(Default, Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Report {
    analyzed: usize,
    roots: usize,
    excluded: BTreeMap<String, usize>,
    candidates: BTreeMap<String, Reason>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
enum Reason {
    Unreferenced,
    Unreachable,
}

fn resolvable(file: &str) -> bool {
    super::scan::is_code(file) || file.ends_with(".py") || file.ends_with(".dart")
}

fn dynamic(text: &str) -> bool {
    [
        "importlib.",
        "__import__(",
        "getattr(",
        "pkg_resources.",
        "entry_points(",
        "import(",
        "require.context(",
        "import.meta.glob",
        "dart:mirrors",
        "reflectClass(",
        "loadLibrary(",
    ]
    .iter()
    .any(|token| text.contains(token))
        || text
            .split("require(")
            .skip(1)
            .any(|s| !s.trim_start().starts_with(['\'', '"']))
}

pub(super) fn analyze(project: &Project, model: &Model) -> Report {
    let owner = |file: &str| {
        model
            .files
            .get(file)
            .and_then(|module| model.module_packages.get(module))
            .map(String::as_str)
    };
    let mut report = Report::default();
    let mut edges = BTreeMap::<&str, Vec<&str>>::new();
    let mut incoming = BTreeSet::new();
    let mut uncertain = BTreeSet::new();
    uncertain.extend(model.stale.iter().map(String::as_str));
    let mut roots = BTreeSet::new();
    let mut protected = BTreeSet::new();
    let mut dynamic_owners = BTreeSet::new();
    for dep in &model.dependencies {
        if dep.candidate {
            uncertain.insert(dep.to.as_str());
            continue;
        }
        incoming.insert(dep.to.as_str());
        edges.entry(&dep.from).or_default().push(&dep.to);
    }
    for component in model.components.values() {
        for file in &component.entry_points {
            if project.roles.get(file) == Some(&Role::Source)
                && project.texts.contains_key(file)
                && resolvable(file)
            {
                roots.insert(file.as_str());
            }
        }
    }
    for r in &model.routes {
        protected.insert(r.file.as_str());
        if r.source != "fastapi-router" {
            roots.insert(r.file.as_str());
        }
    }
    for p in &model.pages {
        roots.insert(p.file.as_str());
        if let Some(file) = &p.declaration {
            protected.insert(file.as_str());
        }
    }
    for (file, module) in &model.files {
        let pkg = &model.module_packages[module];
        let f = file.as_str();
        let name = f.rsplit('/').next().unwrap_or(f);
        let role = project.roles.get(file);
        let Some(text) = project.texts.get(file).filter(|_| resolvable(f)) else {
            continue;
        };
        if role != Some(&Role::Source)
            || name.ends_with(".d.ts")
            || name.ends_with(".g.dart")
            || name.ends_with(".freezed.dart")
            || name == "__init__.py"
            || f.split('/').any(|p| {
                matches!(
                    p,
                    "plugin"
                        | "plugins"
                        | "migrations"
                        | "generated"
                        | "workers"
                        | "jobs"
                        | "tests"
                )
            })
            || model.responsibilities.get(file).is_some_and(|a| {
                matches!(
                    a.kind,
                    Kind::Pages
                        | Kind::Api
                        | Kind::Jobs
                        | Kind::Tests
                        | Kind::Workflow
                        | Kind::Scripts
                        | Kind::Configuration
                )
            })
            || matches!(
                model.profiles.get(pkg),
                Some(Profile::Library | Profile::Worker)
            )
            || text.contains("register_plugin")
            || text.contains("@app.task")
            || text.contains("@shared_task")
            || text.contains("@click.command")
            || text.contains("@Command(")
        {
            protected.insert(f);
        }
        if role != Some(&Role::Source) {
            continue;
        }
        if dynamic(text) {
            dynamic_owners.insert(pkg.as_str());
        }
        let python = file.ends_with(".py");
        if name == "__main__.py"
            || super::native::lines(text, python).any(|(_, line)| {
                if name == "main.dart" {
                    return line.starts_with("void main(")
                        || line.starts_with("Future<void> main(");
                }
                if python {
                    return line.starts_with("if __name__ == \"__main__\"")
                        || line.starts_with("if __name__ == '__main__'");
                }
                super::scan::is_code(file)
                    && (line.starts_with("createRoot(")
                        || line.starts_with("createApp(")
                        || line.contains("await NestFactory.create(")
                        || line.starts_with("app.listen("))
            })
        {
            roots.insert(f);
        }
    }
    report.roots = roots.len();
    let covered: BTreeSet<_> = roots.iter().filter_map(|file| owner(file)).collect();
    // Protect dependencies of excluded and uncertain files too. Only verified
    // directed edges participate in traversal, never inferred HTTP matches.
    let mut visited = roots.clone();
    visited.extend(protected.iter().chain(&uncertain).copied());
    let mut eligible = vec![];
    for (file, module) in &model.files {
        let pkg = model.module_packages[module].as_str();
        let f = file.as_str();
        let exclusion = if protected.contains(f) {
            "Protected entry, framework or support file"
        } else if !resolvable(f) || !project.texts.contains_key(f) {
            "Unsupported or unavailable source"
        } else if dynamic_owners.contains(pkg) {
            "Dynamic loading or reflection"
        } else if !covered.contains(pkg) {
            "No verified entry point"
        } else if uncertain.contains(f) {
            "Unverified or stale references"
        } else {
            eligible.push(f);
            continue;
        };
        *report.excluded.entry(exclusion.into()).or_default() += 1;
        visited.insert(f);
    }
    let mut queue: VecDeque<_> = visited.iter().copied().collect();
    while let Some(file) = queue.pop_front() {
        for &next in edges.get(file).into_iter().flatten() {
            if visited.insert(next) {
                queue.push_back(next);
            }
        }
    }
    report.analyzed = eligible.len();
    for file in eligible {
        if !visited.contains(file) {
            let why = if incoming.contains(file) {
                Reason::Unreachable
            } else {
                Reason::Unreferenced
            };
            report.candidates.insert(file.to_owned(), why);
        }
    }
    report
}
