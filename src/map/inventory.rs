//! File discovery is independent of parsers and external indexes. Ids are
//! scoped to the caller's repository, just like paths in a map snapshot.
use serde::Serialize;
use std::{collections::BTreeSet, fs, io, path::Path};

const SKIP_DIRS: &[&str] = &[
    "node_modules",
    "target",
    "dist",
    "build",
    "out",
    "coverage",
    "vendor",
    "__pycache__",
    "venv",
];

#[derive(Default)]
pub(super) struct Inventory {
    pub directories: BTreeSet<String>,
    pub files: BTreeSet<String>,
}

impl Inventory {
    pub fn discover(root: &Path) -> io::Result<Self> {
        let mut inventory = Self::default();
        let mut pending = vec![String::new()];
        while let Some(dir) = pending.pop() {
            for entry in fs::read_dir(root.join(&dir))? {
                let entry = entry?;
                let Ok(name) = entry.file_name().into_string() else {
                    continue;
                };
                if name.starts_with('.') {
                    continue;
                }
                let path = if dir.is_empty() {
                    name.clone()
                } else {
                    format!("{dir}/{name}")
                };
                let kind = entry.file_type()?;
                // Directory junctions can escape the workspace or create cycles.
                #[cfg(windows)]
                if kind.is_dir() {
                    use std::os::windows::fs::MetadataExt;
                    const REPARSE_POINT: u32 = 0x400;
                    if entry.metadata()?.file_attributes() & REPARSE_POINT != 0 {
                        continue;
                    }
                }
                if kind.is_dir() && !SKIP_DIRS.contains(&name.as_str()) {
                    inventory.directories.insert(path.clone());
                    pending.push(path);
                } else if kind.is_file() {
                    inventory.files.insert(path);
                }
            }
        }
        Ok(inventory)
    }

    /// Only the explicit inventory export needs file sizes and the full tree.
    /// The normal snapshot keeps the compact file-to-module projection.
    pub fn json(&self, root: &Path) -> Result<String, String> {
        let roles = super::classify::classify(&self.files);
        let mut nodes = Vec::with_capacity(1 + self.directories.len() + self.files.len());
        nodes.push(Node {
            id: "repository:.".into(),
            kind: "repository",
            path: ".",
            parent: None,
            language: None,
            bytes: None,
            role: None,
        });
        for path in &self.directories {
            nodes.push(Node::child("directory", path));
        }
        for path in &self.files {
            let mut file = Node::child("file", path);
            file.language = language(path);
            file.role = Some(roles[path]);
            file.bytes = fs::symlink_metadata(root.join(path))
                .ok()
                .filter(|m| m.is_file())
                .map(|m| m.len());
            nodes.push(file);
        }
        let graph = Graph {
            version: 1,
            root: root_name(root),
            nodes,
        };
        serde_json::to_string_pretty(&graph).map_err(|e| e.to_string())
    }
}

pub(super) fn root_name(root: &Path) -> String {
    root.canonicalize()
        .ok()
        .and_then(|path| {
            path.file_name()
                .map(|name| name.to_string_lossy().into_owned())
        })
        .unwrap_or_default()
}

#[derive(Serialize)]
struct Graph<'a> {
    version: u32,
    root: String,
    nodes: Vec<Node<'a>>,
}

#[derive(Serialize)]
struct Node<'a> {
    id: String,
    kind: &'static str,
    path: &'a str,
    /// A single containment edge, from the parent to this node.
    #[serde(skip_serializing_if = "Option::is_none")]
    parent: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    language: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    bytes: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    role: Option<super::classify::Role>,
}

impl<'a> Node<'a> {
    fn child(kind: &'static str, path: &'a str) -> Self {
        let parent = match path.rsplit_once('/') {
            Some((dir, _)) => format!("directory:{dir}"),
            None => "repository:.".into(),
        };
        Self {
            id: format!("{kind}:{path}"),
            kind,
            path,
            parent: Some(parent),
            language: None,
            bytes: None,
            role: None,
        }
    }
}

// An extension is a language hint, never a claim that the file was parsed.
pub(super) fn language(path: &str) -> Option<&'static str> {
    let (_, ext) = path.rsplit_once('.')?;
    Some(match ext.to_ascii_lowercase().as_str() {
        "ts" | "tsx" | "mts" | "cts" => "typescript",
        "js" | "jsx" | "mjs" | "cjs" => "javascript",
        "py" | "pyi" => "python",
        "rs" => "rust",
        "dart" => "dart",
        "java" => "java",
        "go" => "go",
        "cs" => "csharp",
        "c" => "c",
        "cpp" | "cc" | "cxx" | "hpp" => "cpp",
        "rb" => "ruby",
        "php" => "php",
        "kt" | "kts" => "kotlin",
        "swift" => "swift",
        "sql" => "sql",
        "prisma" => "prisma",
        "bpmn" => "bpmn",
        "dmn" => "dmn",
        "xml" => "xml",
        "json" => "json",
        "toml" => "toml",
        "yaml" | "yml" => "yaml",
        _ => return None,
    })
}
