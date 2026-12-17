//! Project profiles affect presentation only. Commands always need a local declaration.
use super::{classify::Role, config::Kind, model::Model, native, scan::Project};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Profile {
    Web,
    Mobile,
    Desktop,
    Cli,
    Service,
    Library,
    Worker,
    Infrastructure,
    Mixed,
    Other,
}

// Architecture describes how applications are organized, independently of
// their UI or runtime. Multiple packages alone do not prove microservices.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Architecture {
    Monolith,
    ModularMonolith,
    Microservices,
    Distributed,
}

pub(super) fn combined(values: impl IntoIterator<Item = Profile>) -> Profile {
    let distinct: BTreeSet<_> = values
        .into_iter()
        .filter(|v| *v != Profile::Other)
        .collect();
    match distinct.len() {
        0 => Profile::Other,
        1 => *distinct.first().unwrap(),
        _ => Profile::Mixed,
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Command {
    name: String,
    file: String,
    line: usize,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    registration: bool,
}

fn commands(file: &str, body: &str, model: &mut Model) {
    let prefix = if file.ends_with(".py") && body.contains("argparse") {
        ".add_parser("
    } else if file.ends_with(".rs") && body.contains("clap") {
        ".subcommand(Command::new("
    } else if super::scan::is_code(file) && body.contains("commander") {
        ".command("
    } else {
        return;
    };
    for (line, code) in native::lines(body, file.ends_with(".py")) {
        let Some((_, tail)) = code.split_once(prefix) else {
            continue;
        };
        let Some(literal) = native::quoted(tail) else {
            continue;
        };
        if !tail.trim_start()[literal.len() + 2..]
            .trim_start()
            .starts_with([',', ')'])
        {
            continue;
        }
        let name = literal.split_whitespace().next().unwrap_or("");
        if !name.is_empty()
            && name.len() < 80
            && name
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"-_:".contains(&c))
        {
            model.commands.push(Command {
                name: name.into(),
                file: file.into(),
                line,
                registration: false,
            });
        }
    }
}

pub(super) fn cli_entry(file: &str, text: &str) -> bool {
    file.ends_with(".py") && text.contains("argparse.ArgumentParser(")
        || file.ends_with(".rs")
            && text.contains("fn main(")
            && (text.contains("clap::") || text.contains("env::args("))
        || super::scan::is_code(file) && text.contains("commander") && text.contains(".command(")
}

pub(super) fn worker_entry(file: &str, text: &str) -> bool {
    file.ends_with(".py") && text.contains("import Celery") && text.contains("Celery(")
}

pub(super) fn scan(project: &Project, model: &mut Model) {
    use Profile::*;
    let mut cli = BTreeSet::new();
    let mut worker = BTreeSet::new();
    for (file, text) in &project.texts {
        if project.roles.get(file) != Some(&Role::Source) {
            continue;
        }
        let count = model.commands.len();
        commands(file, text, model);
        if let Some(unit) = project.python.get(file) {
            for (line, name) in &unit.review.commands {
                model.commands.push(Command {
                    file: file.clone(),
                    line: *line,
                    name: name.clone(),
                    registration: true,
                });
            }
        }
        if count != model.commands.len() || cli_entry(file, text) {
            cli.insert(project.owner(file));
        }
        if worker_entry(file, text) {
            worker.insert(project.owner(file));
        }
    }
    let services: BTreeSet<_> = model
        .routes
        .iter()
        .map(|r| project.owner(&r.file))
        .collect();
    for owner in model.module_packages.values().collect::<BTreeSet<_>>() {
        let file = |name: &str| {
            project.files.contains(&if owner.is_empty() {
                name.to_owned()
            } else {
                format!("{owner}/{name}")
            })
        };
        let tech = |name: &str| {
            model
                .technologies
                .get(owner)
                .is_some_and(|ts| ts.contains(name))
        };
        let component = project.config.components.get(owner);
        let hint = if owner.is_empty() && !model.module_packages.values().any(|p| !p.is_empty()) {
            project.config.profile
        } else {
            component.and_then(|c| c.profile)
        };
        let serves_http = model.technologies.get(owner).is_some_and(|ts| {
            ts.iter().filter_map(|t| super::catalog::by_label(t)).any(|t| t.serves == super::catalog::Serves::Http)
        });
        // A reviewed profile is a decision. Rust's rules only propose one.
        let profile = if let Some(profile) = hint.filter(|_| project.config.reviewed.is_some()) {
            profile
        } else if services.contains(owner.as_str()) || serves_http {
            Service
        } else if cli.contains(owner.as_str()) {
            Cli
        } else if worker.contains(owner.as_str()) {
            Worker
        } else if file("src-tauri/tauri.conf.json") || file("tauri.conf.json") {
            Desktop
        } else if tech("Next.js")
            || tech("React") && (file("index.html") || file("public/index.html"))
        {
            Web
        } else if tech("Flutter")
            && (file("android/app/src/main/AndroidManifest.xml") || file("ios/Runner/Info.plist"))
        {
            Mobile
        } else if let Some(profile) = hint {
            profile
        } else if file("Cargo.toml") && file("src/lib.rs") && !file("src/main.rs") {
            Library
        } else {
            match component.map(|c| &c.kind) {
                Some(Kind::Library) => Library,
                Some(Kind::Backend | Kind::Service) => Service,
                _ => Other,
            }
        };
        model.profiles.insert(owner.clone(), profile);
    }
    let mut local = combined(model.profiles.values().copied());
    if local == Other
        && !model.infrastructure.is_empty()
        && !project.roles.values().any(|r| *r == Role::Source)
    {
        local = Infrastructure;
    }
    model.project_profile = Some(
        project
            .config
            .profile
            .filter(|v| *v != Other)
            .unwrap_or(local),
    );
    model.architecture = project.config.architecture;
}
