//! Classify paths before opening sources. A role is a presentation hint,
//! never a dependency. Keep support files addressable outside the graph.
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Role {
    Source,
    Infrastructure,
    Workflow,
    Test,
    Configuration,
    Documentation,
    Generated,
    ThirdParty,
    Artifact,
    Other,
}

impl Role {
    pub fn support(self) -> bool {
        matches!(
            self,
            Self::Documentation | Self::Generated | Self::ThirdParty | Self::Artifact
        )
    }
}

fn parent(path: &str) -> &str {
    path.rsplit_once('/').map_or("", |(dir, _)| dir)
}

pub fn ancestors(path: &str) -> impl Iterator<Item = &str> {
    std::iter::successors(Some(path), |p| p.rsplit_once('/').map(|(dir, _)| dir))
}

pub fn classify(files: &BTreeSet<String>) -> BTreeMap<String, Role> {
    // Embedded language distributions have package metadata AND runtime
    // extensions in the same folder. A lockfile alone is not enough.
    let mut metadata = BTreeSet::new();
    let mut binaries = BTreeSet::new();
    for file in files {
        if file.ends_with(".dist-info/METADATA") || file.ends_with(".dist-info/RECORD") {
            metadata.insert(parent(parent(file)));
        }
        if file.ends_with(".pyd") || file.ends_with(".so") {
            binaries.insert(parent(file));
        }
    }
    let bundles: BTreeSet<_> = metadata
        .intersection(&binaries)
        .copied()
        .filter(|s| !s.is_empty())
        .collect();
    files
        .iter()
        .map(|file| {
            let dir = parent(file);
            let role = if ancestors(dir).any(|p| bundles.contains(p)) {
                Role::ThirdParty
            } else {
                classify_path(file, dir)
            };
            (file.clone(), role)
        })
        .collect()
}

fn classify_path(file: &str, dir: &str) -> Role {
    let name = file.rsplit('/').next().unwrap_or(file);
    let ext = name.rsplit_once('.').map_or("", |(_, e)| e);
    let has = |names: &[&str]| dir.split('/').any(|p| names.contains(&p));
    if has(&[
        "third_party",
        "third-party",
        "site-packages",
        "dist-packages",
    ]) || dir.split('/').any(|p| p.ends_with(".dist-info"))
    {
        Role::ThirdParty
    } else if has(&["generated", "__generated__", "graphify-out"])
        || [
            ".g.dart",
            ".freezed.dart",
            ".pb.go",
            ".min.js",
            ".generated.ts",
            ".map",
            ".gen.ts",
        ]
        .iter()
        .any(|suffix| name.ends_with(suffix))
    {
        Role::Generated
    } else if matches!(
        ext,
        "log"
            | "pyd"
            | "pyc"
            | "class"
            | "dll"
            | "exe"
            | "dylib"
            | "so"
            | "o"
            | "jar"
            | "wasm"
            | "zip"
    ) {
        Role::Artifact
    } else if matches!(ext, "md" | "mdx" | "rst" | "adoc") || name == "README" {
        Role::Documentation
    } else if matches!(ext, "bpmn" | "dmn") {
        Role::Workflow
    } else if has(&["tests", "test", "__tests__", "spec"])
        || name.starts_with("test_")
        || name.ends_with("_test.dart")
        || name.contains(".test.")
        || name.contains(".spec.")
    {
        Role::Test
    } else if matches!(ext, "tf" | "tfvars")
        || super::infrastructure::dockerfile(name)
        || super::infrastructure::compose(name)
        || has(&["k8s", "kubernetes", "helm", "terraform", "infra"])
    {
        Role::Infrastructure
    } else if matches!(
        ext,
        "json" | "toml" | "ini" | "yaml" | "yml" | "conf" | "properties"
    ) {
        Role::Configuration
    } else if super::inventory::language(file).is_some() {
        Role::Source
    } else {
        Role::Other
    }
}
