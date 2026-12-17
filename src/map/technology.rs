//! Technology proposals for each directory, from manifests, imports and
//! sentinel files, all looked up in the catalog. The assisted scan confirms,
//! rejects or completes them. A confirmed list is what the map shows.
use super::{
    catalog::{self, Category},
    model::Model,
    scan::Project,
};
use std::collections::{BTreeMap, BTreeSet};

/// Directory → technology id → how Rust found it.
pub(super) type Proposals = BTreeMap<String, BTreeMap<&'static str, BTreeSet<&'static str>>>;


/// Technologies a manifest or a YAML file proposes, with the kind of evidence.
pub(super) fn manifest(name: &str, body: &str) -> Vec<(&'static str, &'static str)> {
    let mut result = vec![];
    let mut add = |id: &'static str, evidence: &'static str| {
        if !result.contains(&(id, evidence)) {
            result.push((id, evidence));
        }
    };
    if let Some(ecosystem) = super::manifests::ecosystem(name) {
        for dependency in super::manifests::dependencies(name, body) {
            for tech in catalog::packages(ecosystem, &dependency.name).filter(|t| t.shown()) {
                add(tech.id, if dependency.dev { "devDependency" } else { "dependency" });
                if let Some(runtime) = tech.runtime {
                    add(runtime, "implied");
                }
            }
        }
        if name == "package.json"
            && let Ok(doc) = serde_json::from_str::<serde_json::Value>(body)
            && (doc["engines"].get("node").is_some()
                || doc["scripts"]["start"].as_str().is_some_and(|s| s.starts_with("node ")))
        {
            add("node", "runtime");
        }
        if name == "go.mod" {
            add("go", "file");
        }
    } else if body.lines().any(|l| l.starts_with("apiVersion: ")) && body.lines().any(|l| l.starts_with("kind: ")) {
        add("kubernetes", "file");
    }
    result
}

pub(super) fn directory<'a>(project: &'a Project, file: &'a str) -> &'a str {
    project
        .package_of(file)
        .map(|p| p.dir.as_str())
        .filter(|p| !p.is_empty())
        .or_else(|| project.application(file))
        .unwrap_or_else(|| file.split_once('/').map_or("", |(dir, _)| dir))
}

/// What Rust proposes, by setup directory (`setup`) or by owner.
pub(super) fn signals(project: &Project, setup: bool) -> Proposals {
    let mut proposals = Proposals::new();
    let owner = |file: &str| {
        if setup {
            directory(project, file).to_owned()
        } else {
            project.owner(file).to_owned()
        }
    };
    for (file, found) in &project.manifests {
        let entry = proposals.entry(owner(file)).or_default();
        for (id, evidence) in found {
            entry.entry(id).or_default().insert(evidence);
        }
    }
    for file in &project.files {
        let name = file.rsplit('/').next().unwrap();
        let found: Vec<&'static str> = if name == "Dockerfile" || name.starts_with("Dockerfile.") {
            vec!["docker"]
        } else if let Some(unit) = project.python.get(file) {
            unit.imports
                .values()
                .filter_map(|(module, _)| catalog::python_import(module.split('.').next()?))
                .filter(|t| t.category == Category::Framework)
                .map(|t| t.id)
                .collect()
        } else if name.ends_with(".dart")
            && project.texts.get(file).is_some_and(|t| {
                t.contains("package:flutter/")
                    && super::native::lines(t, false).any(|(_, l)| {
                        l.strip_prefix("import ")
                            .and_then(super::native::quoted)
                            .is_some_and(|s| s.starts_with("package:flutter/"))
                    })
            })
        {
            vec!["flutter"]
        } else {
            vec![]
        };
        for id in found {
            let evidence = if id == "docker" { "file" } else { "import" };
            proposals.entry(owner(file)).or_default().entry(id).or_default().insert(evidence);
        }
    }
    proposals
}

/// A proposal Rust can show before any review: not only declared for tests.
pub(super) fn plausible(evidence: &BTreeSet<&str>) -> bool {
    evidence.iter().any(|e| *e != "devDependency")
}

/// Labels the map shows. A reviewed directory shows the verdict, even an
/// empty one. Elsewhere the plausible proposals remain until a review.
/// Labels by owner. A directory with a saved verdict shows the verdict, any
/// other directory its plausible proposals until a review decides.
pub(super) fn labels(project: &Project, proposals: &Proposals) -> BTreeMap<String, BTreeSet<String>> {
    let verdicts = &project.config.technologies;
    let owner = |dir: &str| {
        let probe = if dir.is_empty() { "_".to_owned() } else { format!("{dir}/_") };
        project.owner(&probe).to_owned()
    };
    let label = |id: &str| catalog::by_id(id).map(|t| t.label.to_owned());
    let mut result = BTreeMap::<String, BTreeSet<String>>::new();
    for (dir, found) in proposals {
        if verdicts.contains_key(dir) {
            continue;
        }
        let names = found.iter().filter(|(_, evidence)| plausible(evidence)).filter_map(|(id, _)| label(id));
        result.entry(owner(dir)).or_default().extend(names);
    }
    for (dir, ids) in verdicts {
        result.entry(owner(dir)).or_default().extend(ids.iter().filter_map(|id| label(id)));
    }
    result.retain(|_, names| !names.is_empty());
    result
}

pub(super) fn scan(project: &Project, model: &mut Model) {
    model.technologies = labels(project, &signals(project, true));
}

#[cfg(test)]
mod tests {
    use super::manifest;

    #[test]
    fn frameworks_are_named_and_imply_their_runtime() {
        let nest = manifest("package.json", r#"{"dependencies":{"@nestjs/core":"10","@prisma/client":"5"}}"#);
        assert_eq!(nest, [("nestjs", "dependency"), ("node", "implied")]);
        let next = manifest("package.json", r#"{"devDependencies":{"next":"15"},"scripts":{"next":"next dev"}}"#);
        assert_eq!(next, [("next", "devDependency")]);
        assert_eq!(manifest("go.mod", "module x\nrequire github.com/gin-gonic/gin v1\n"), [("gin", "dependency"), ("go", "implied"), ("go", "file")]);
        assert_eq!(manifest("pom.xml", "<artifactId>spring-boot-starter-web</artifactId>"), [("spring", "dependency")]);
        assert_eq!(manifest("Cargo.toml", "[dependencies]\naxum = \"0.7\"\n"), [("axum", "dependency")]);
        assert_eq!(manifest("pubspec.yaml", "dependencies:\n  flutter:\n    sdk: flutter\n"), [("flutter", "dependency")]);
        assert_eq!(manifest("requirements.txt", "Flask==3\n"), [("flask", "dependency")]);
        assert_eq!(manifest("deploy.yaml", "apiVersion: v1\nkind: Service\n"), [("kubernetes", "file")]);
    }
}
