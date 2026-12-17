//! Opt-in snapshots only. No process, daemon or index writes. Without current
//! file hashes an export cannot independently establish a dependency.
use super::{
    config,
    evidence::{Evidence, Relation},
    model::Model,
    scan::Project,
};
use serde::Deserialize;
use std::{collections::BTreeMap, path::Path};

const MAX_EXPORT: u64 = 64 << 20;
const MAX_ROWS: usize = 200_000;

#[derive(Deserialize)]
struct Graph {
    #[serde(default)]
    directed: bool,
    nodes: Vec<Node>,
    #[serde(alias = "links")]
    edges: Vec<Edge>,
}

#[derive(Deserialize)]
struct Node {
    id: String,
    source_file: Option<String>,
}

#[derive(Deserialize)]
struct Edge {
    source: String,
    target: String,
    #[serde(rename = "_src")]
    original_from: Option<String>,
    #[serde(rename = "_tgt")]
    original_to: Option<String>,
    relation: Option<String>,
    confidence: Option<String>,
}

fn kind(label: &str) -> Option<Relation> {
    match label {
        "imports" | "IMPORTS" => Some(Relation::Import),
        "calls" | "CALLS" => Some(Relation::Call),
        _ => None,
    }
}

fn local(project: &Project, path: &str) -> Option<String> {
    let path = path.replace('\\', "/");
    (config::safe_path(&path) && project.files.contains(&path)).then_some(path)
}

fn graphify(bytes: &[u8], project: &Project, facts: &mut Evidence) -> Option<usize> {
    let graph: Graph = serde_json::from_slice(bytes).ok()?;
    if graph.nodes.len() > MAX_ROWS || graph.edges.len() > MAX_ROWS {
        return None;
    }
    let mut nodes = BTreeMap::new();
    for node in graph.nodes {
        let path = node
            .source_file
            .as_deref()
            .and_then(|path| local(project, path));
        if nodes.insert(node.id, path).is_some() {
            return None;
        }
    }
    let mut used = 0;
    for edge in graph.edges {
        if edge.confidence.as_deref() != Some("EXTRACTED") {
            continue;
        }
        let Some(kind) = edge.relation.as_deref().and_then(kind) else {
            continue;
        };
        let (source, target) = match (edge.original_from, edge.original_to) {
            (Some(a), Some(b))
                if (a == edge.source && b == edge.target)
                    || (a == edge.target && b == edge.source) =>
            {
                (a, b)
            }
            (None, None) if graph.directed => (edge.source, edge.target),
            _ => continue,
        };
        if let (Some(Some(from)), Some(Some(to))) = (nodes.get(&source), nodes.get(&target))
            && from != to
        {
            facts.record(from, to, kind, "graphify", None, true);
            used += 1;
        }
    }
    Some(used)
}

// A bounded projection of query_graph --format json. Aliases prevent a column
// reordering or a different query from silently reversing an edge.
fn memory(bytes: &[u8], project: &Project, facts: &mut Evidence) -> Option<usize> {
    #[derive(Deserialize)]
    struct ResultSet {
        columns: Option<Vec<String>>,
        rows: Vec<serde_json::Value>,
    }
    let query: ResultSet = serde_json::from_slice(bytes).ok()?;
    if query.rows.len() > MAX_ROWS {
        return None;
    }
    let mut columns = BTreeMap::new();
    for (i, alias) in query.columns.iter().flatten().enumerate() {
        if columns.insert(alias.as_str(), i).is_some() {
            return None;
        }
    }
    let mut used = 0;
    for row in query.rows {
        let get = |name| {
            if let Some(fields) = row.as_object() {
                return fields.get(name)?.as_str();
            }
            row.get(*columns.get(name)?)?.as_str()
        };
        let (Some(from), Some(to), Some(kind)) = (
            get("src").and_then(|p| local(project, p)),
            get("dst").and_then(|p| local(project, p)),
            get("kind").and_then(kind),
        ) else {
            continue;
        };
        if from == to {
            continue;
        }
        facts.record(&from, &to, kind, "codebase-memory", None, true);
        used += 1;
    }
    Some(used)
}

pub fn load(root: &Path, project: &Project, model: &mut Model, facts: &mut Evidence) {
    let providers = &project.config.providers;
    for (enabled, name, dir, file) in [
        (providers.graphify, "graphify", "graphify-out", "graph.json"),
        (
            providers.codebase_memory,
            "codebase-memory",
            ".owlr",
            "codebase-memory.json",
        ),
    ] {
        if !enabled {
            continue;
        }
        let count = config::local_file(root, dir, file)
            .ok()
            .flatten()
            .and_then(|path| config::bounded(&path, MAX_EXPORT).ok())
            .and_then(|bytes| {
                if name == "graphify" {
                    graphify(&bytes, project, facts)
                } else {
                    memory(&bytes, project, facts)
                }
            });
        match count {
            None => model.diagnostics.push(format!(
                "{name}: missing, unsafe, oversized or incompatible export"
            )),
            Some(0) => model
                .diagnostics
                .push(format!("{name}: no usable local edges")),
            Some(_) => {
                model.sources.insert(name.into());
                model.diagnostics.push(format!(
                    "{name}: export freshness unknown. Unconfirmed links are candidates only."
                ));
            }
        }
    }
}
