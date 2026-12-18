//! Only paths already found in this inventory may be used as hints.
//! Nothing from the config is passed to a shell, network client or path join.
use super::{
    classify::{Role, ancestors},
    inventory::Inventory,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::{self, Read},
    path::Path,
};

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Component {
    pub path: String,
    pub name: String,
    pub kind: Kind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub profile: Option<super::profiles::Profile>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub entry_points: Vec<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    Application,
    Frontend,
    Backend,
    Service,
    Library,
    Domain,
    Workflow,
    Infrastructure,
    Configuration,
}

#[derive(Deserialize)]
#[serde(default, deny_unknown_fields, rename_all = "camelCase")]
pub struct Providers {
    pub codegraph: bool,
    pub graphify: bool,
    pub codebase_memory: bool,
}

impl Default for Providers {
    fn default() -> Self {
        Self {
            codegraph: true,
            graphify: false,
            codebase_memory: false,
        }
    }
}

#[derive(Default)]
pub struct Config {
    pub workspace_role: Option<super::service_calls::Purpose>,
    pub profile: Option<super::profiles::Profile>,
    pub architecture: Option<super::profiles::Architecture>,
    pub(super) responsibilities: BTreeMap<String, super::responsibilities::Assignment>,
    pub components: BTreeMap<String, Component>,
    pub http_clients: Vec<super::assistance::Client>,
    pub http_wrappers: Vec<super::http::Wrapper>,
    pub api: super::api_setup::Hints,
    pub(super) registrations: BTreeSet<super::registrations::Hint>,
    pub containers: BTreeSet<super::infrastructure::Hint>,
    pub providers: Providers,
    /// Directory → confirmed technology ids. A reviewed directory without an
    /// entry has none. Only the assisted scan (or a manual entry) decides.
    pub technologies: BTreeMap<String, BTreeSet<String>>,
    /// Directory → confirmed route declaration styles.
    pub route_styles: BTreeMap<String, BTreeSet<String>>,
    /// Fingerprints of every candidate the assisted scan decided on. None
    /// before the first version 2 review.
    pub reviewed: Option<BTreeSet<String>>,
    pub warnings: Vec<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Document {
    version: u32,
    #[serde(rename = "workspaceRole")]
    workspace_role: Option<super::service_calls::Purpose>,
    profile: Option<super::profiles::Profile>,
    architecture: Option<super::profiles::Architecture>,
    #[serde(default)]
    assisted: Option<super::assistance::Hints>,
    #[serde(default)]
    components: Vec<serde_json::Value>,
    #[serde(default)]
    roles: BTreeMap<String, Role>,
    #[serde(default)]
    responsibilities: BTreeMap<String, serde_json::Value>,
    #[serde(default)]
    include: Vec<String>,
    #[serde(default)]
    exclude: Vec<String>,
    #[serde(default)]
    providers: Providers,
}

pub fn safe_path(path: &str) -> bool {
    !path.is_empty()
        && path.len() <= 4096
        && !path.contains(['\\', ':', '\0'])
        && path.split('/').all(|part| !matches!(part, "" | "." | ".."))
        && !path.chars().any(char::is_control)
}

/// A symlink or junction might have replaced a previously discovered path.
pub fn inside(root: &Path, file: &str) -> bool {
    if !safe_path(file) {
        return false;
    }
    let Ok(root) = root.canonicalize() else {
        return false;
    };
    let path = root.join(file);
    path.canonicalize().is_ok_and(|actual| actual == path)
}

pub fn local_file(root: &Path, dir: &str, file: &str) -> io::Result<Option<std::path::PathBuf>> {
    let dir = root.join(dir);
    let path = dir.join(file);
    for (name, want_dir) in [(&dir, true), (&path, false)] {
        let metadata = match fs::symlink_metadata(name) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
            result => result?,
        };
        if (want_dir && !metadata.is_dir()) || (!want_dir && !metadata.is_file()) {
            return Err(io::Error::other("expected an ordinary local path"));
        }
    }
    if !path.canonicalize()?.starts_with(root.canonicalize()?) {
        return Err(io::Error::other("path outside root"));
    }
    Ok(Some(path))
}

pub fn bounded(path: &Path, limit: u64) -> io::Result<Vec<u8>> {
    let mut bytes = vec![];
    fs::File::open(path)?
        .take(limit + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() as u64 > limit {
        return Err(io::Error::other("input exceeds limit"));
    }
    Ok(bytes)
}

impl Config {
    pub fn load(
        root: &Path,
        inventory: &mut Inventory,
        roles: &mut BTreeMap<String, Role>,
    ) -> Self {
        let mut result = Self::default();
        let path = match local_file(root, ".owlr", "project.json") {
            Ok(None) => return result,
            Ok(Some(path)) => path,
            Err(_) => {
                result
                    .warnings
                    .push("Cannot read .owlr/project.json safely".into());
                return result;
            }
        };
        let document = bounded(&path, 256 * 1024)
            .ok()
            .and_then(|bytes| serde_json::from_slice::<Document>(&bytes).ok());
        let Some(doc) = document.filter(|d| d.version == 1) else {
            result.warnings.push(
                "Invalid .owlr/project.json. Expected a version 1 document (max 256 KiB)".into(),
            );
            return result;
        };
        Self::apply(doc, inventory, roles)
    }

    // A proposed configuration can change ownership and import resolution.
    // Reuse the normal loader's validation without writing a provisional file.
    pub(super) fn preview(bytes: &[u8], roles: &BTreeMap<String, Role>) -> Option<Self> {
        let mut inventory = Inventory {
            files: roles.keys().cloned().collect(),
            directories: roles
                .keys()
                .flat_map(|file| ancestors(file).skip(1).map(str::to_owned))
                .collect(),
        };
        let doc = serde_json::from_slice::<Document>(bytes).ok()?;
        Some(Self::apply(doc, &mut inventory, &mut roles.clone()))
    }

    fn apply(doc: Document, inventory: &mut Inventory, roles: &mut BTreeMap<String, Role>) -> Self {
        let mut result = Self::default();
        let exists = |path: &str| {
            safe_path(path)
                && (inventory.files.contains(path) || inventory.directories.contains(path))
        };
        let paths = |values: Vec<String>, key: &str, warnings: &mut Vec<String>| {
            values
                .into_iter()
                .enumerate()
                .filter_map(|(i, value)| {
                    if exists(&value) {
                        Some(value)
                    } else {
                        warnings.push(format!("{key}[{i}] has an unsafe or missing path"));
                        None
                    }
                })
                .collect::<BTreeSet<_>>()
        };
        let include = paths(doc.include, "include", &mut result.warnings);
        let exclude = paths(doc.exclude, "exclude", &mut result.warnings);
        for (i, path) in doc.roles.keys().enumerate() {
            if !exists(path) {
                result
                    .warnings
                    .push(format!("roles entry {i} has an unsafe or missing path"));
            }
        }
        let keep = |file: &str| {
            (include.is_empty() || ancestors(file).any(|p| include.contains(p)))
                && !ancestors(file).any(|p| exclude.contains(p))
        };
        inventory.files.retain(|file| keep(file));
        roles.retain(|file, role| {
            if !inventory.files.contains(file) {
                return false;
            }
            if let Some(hint) = ancestors(file).find_map(|p| doc.roles.get(p)) {
                *role = *hint;
            }
            true
        });
        use super::responsibilities::{self, Source};
        let mut components = doc.components;
        result.profile = doc.profile;
        result.workspace_role = doc.workspace_role;
        result.architecture = doc.architecture;
        if let Some(hints) = doc.assisted {
            if !matches!(hints.version, 1 | 2) {
                result
                    .warnings
                    .push("Unsupported assisted hint version".into());
            } else {
                let catalog_ids = |dir: &str, ids: BTreeSet<String>, known: &dyn Fn(&str) -> bool, warnings: &mut Vec<String>| {
                    let valid = (dir.is_empty() || (safe_path(dir) && inventory.directories.contains(dir)))
                        && ids.iter().all(|id| known(id));
                    if !valid {
                        warnings.push("Missing or invalid assisted technology".into());
                    }
                    valid.then_some(ids)
                };
                for (dir, ids) in hints.technologies {
                    if let Some(ids) = catalog_ids(&dir, ids, &|id| super::catalog::by_id(id).is_some_and(|t| t.shown()), &mut result.warnings) {
                        result.technologies.insert(dir, ids);
                    }
                }
                for (dir, styles) in hints.route_styles {
                    let known = |s: &str| super::catalog::style_owner(s).is_some();
                    if let Some(styles) = catalog_ids(&dir, styles, &known, &mut result.warnings) {
                        result.route_styles.insert(dir, styles);
                    }
                }
                if hints.version == 2 {
                    result.reviewed = Some(hints.reviewed);
                }
                result.profile = result.profile.or(hints.profile);
                result.workspace_role = result.workspace_role.or(hints.workspace_role);
                result.architecture = result.architecture.or(hints.architecture);
                result.api = hints.api.checked(&inventory.files, &mut result.warnings);
                result.registrations = super::registrations::checked(
                    hints.registrations,
                    &inventory.files,
                    &mut result.warnings,
                );
                // The component is checked once the modules are known.
                for hint in hints.containers {
                    if safe_path(&hint.file)
                        && inventory.files.contains(&hint.file)
                        && hint.component.is_some() != hint.role.is_some()
                        && hint.component.as_deref().is_none_or(|c| c.is_empty() || safe_path(c))
                    {
                        result.containers.insert(hint);
                    } else {
                        result
                            .warnings
                            .push("Missing or invalid assisted container".into());
                    }
                }
                let manual: BTreeSet<_> = components
                    .iter()
                    .filter_map(|v| v.get("path")?.as_str().map(str::to_owned))
                    .collect();
                for component in hints.components {
                    if !manual.contains(&component.path) {
                        components.push(
                            serde_json::to_value(component).expect("component is serializable"),
                        );
                    }
                }
                responsibilities::load(
                    hints.responsibilities,
                    Source::Assisted,
                    &inventory.files,
                    &mut result,
                );
                for wrapper in hints.http_wrappers {
                    if wrapper.valid()
                        && safe_path(&wrapper.file)
                        && inventory.files.contains(&wrapper.file)
                    {
                        result.http_wrappers.push(wrapper);
                    } else {
                        result
                            .warnings
                            .push("Missing or invalid assisted HTTP wrapper".into());
                    }
                }
                for client in hints.http_clients {
                    if safe_path(&client.file)
                        && inventory.files.contains(&client.file)
                        && super::native::ident(&client.receiver)
                    {
                        result.http_clients.push(client);
                    } else {
                        result
                            .warnings
                            .push("Missing or invalid assisted HTTP client".into());
                    }
                }
            }
        }
        responsibilities::load(
            doc.responsibilities,
            Source::Manual,
            &inventory.files,
            &mut result,
        );
        for (i, raw) in components.into_iter().enumerate() {
            let Ok(mut c) = serde_json::from_value::<Component>(raw) else {
                result.warnings.push(format!("Invalid components[{i}]"));
                continue;
            };
            let prefix = format!("{}/", c.path);
            if !safe_path(&c.path)
                || !inventory.directories.contains(&c.path)
                || c.name.trim().is_empty()
                || c.name.len() > 100
                || c.name.chars().any(char::is_control)
                || result.components.contains_key(&c.path)
                || !inventory
                    .files
                    .range(prefix.clone()..)
                    .next()
                    .is_some_and(|p| p.starts_with(&prefix))
            {
                result
                    .warnings
                    .push(format!("Invalid, duplicate or empty components[{i}]"));
                continue;
            }
            c.entry_points.retain(|p| {
                let found = safe_path(p) && p.starts_with(&prefix) && inventory.files.contains(p);
                if !found {
                    result
                        .warnings
                        .push(format!("Invalid entry point in components[{i}]"));
                }
                found
            });
            c.entry_points.sort();
            c.entry_points.dedup();
            result.components.insert(c.path.clone(), c);
        }
        result.providers = doc.providers;
        result
    }
}

pub(super) fn valid_document(bytes: &[u8]) -> bool {
    bytes.len() <= 256 * 1024
        && serde_json::from_slice::<Document>(bytes).is_ok_and(|d| d.version == 1)
}
