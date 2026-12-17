//! The structure model: what `owlr map` knows about a project, independent of
//! the extractor or graph tool each fact came from. Every collection is kept
//! sorted so that two snapshots of the same tree serialize identically.

use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

pub const VERSION: u32 = 1;

/// A fact Rust found that no saved verdict covers, or a verdict that no
/// longer matches the project. `kind` is one of new-component,
/// new-technology, new-route-style, new-container, new-client or
/// stale-verdict. `detail` is a catalog id, a style or a service name.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub struct Anomaly {
    pub kind: String,
    pub subject: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub detail: String,
}

#[derive(Debug, Default, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Model {
    pub version: u32,
    /// Name of the project folder, never its absolute path.
    pub root: String,
    /// Extractors and graph tools that contributed, e.g. `codegraph`, `prisma`.
    pub sources: BTreeSet<String>,
    /// Files the graph tool indexed before their last change. Facts about
    /// them come from owlr's own scanners instead.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub stale: Vec<String>,
    /// Module → modules (or `database`, `<package> (HTTP)`) it depends on.
    pub modules: BTreeMap<String, BTreeSet<String>>,
    /// Explicit package ownership avoids guessing a package from a display label.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub module_packages: BTreeMap<String, String>,
    pub pages: Vec<Page>,
    pub navigation: Vec<Navigation>,
    pub routes: Vec<Route>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub api_handlers: BTreeMap<String, Vec<super::api::Handler>>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub api_domains: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub api_settings: Vec<super::api::Setting>,
    pub client_calls: Vec<ClientCall>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub contracts: Vec<super::service_calls::Contract>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace_role: Option<super::service_calls::Purpose>,
    /// Literal calls through selected wrappers. Never resolve these as verified edges.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub possible_calls: Vec<ClientCall>,
    /// Application declarations, never a claim about a deployed database.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub document_models: BTreeMap<String, super::documents::Document>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub technologies: BTreeMap<String, BTreeSet<String>>,
    pub tables: BTreeMap<String, Table>,
    pub enums: BTreeMap<String, Vec<String>>,
    pub relations: Vec<Relation>,
    /// How tables and documents relate, with cardinality and evidence.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub data_links: Vec<super::data_links::Link>,
    /// Key patterns of Redis and Valkey.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub key_spaces: Vec<super::keys::KeySpace>,
    /// Column renames recorded by migrations, oldest first.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub renames: Vec<Rename>,
    pub findings: Vec<Finding>,
    /// Code file → module, so that an edit can be placed on the map.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub files: BTreeMap<String, String>,
    /// Omitted role means application source. Support paths remain searchable.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub roles: BTreeMap<String, super::classify::Role>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub support: BTreeMap<super::classify::Role, Vec<String>>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub components: BTreeMap<String, super::config::Component>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub profiles: BTreeMap<String, super::profiles::Profile>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_profile: Option<super::profiles::Profile>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub architecture: Option<super::profiles::Architecture>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub infrastructure: Vec<super::infrastructure::Resource>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cleanup: Option<super::reachability::Report>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub commands: Vec<super::profiles::Command>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub stores: Vec<super::stores::Evidence>,
    /// Advisory grouping of mapped files, independent of edge identity.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub responsibilities: BTreeMap<String, super::responsibilities::Assignment>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub structure_files: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub diagnostics: Vec<String>,
    /// What the saved AI-Assisted Scan does not cover yet. An incremental
    /// scan reviews only these. Additive to v1.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub anomalies: Vec<Anomaly>,
    /// Additive to v1. Missing on snapshots from older CLIs.
    #[serde(default)]
    pub graph_version: u32,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub dependencies: Vec<super::evidence::Dependency>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub symbols: BTreeMap<String, Vec<super::evidence::Symbol>>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub resources: BTreeMap<String, BTreeSet<String>>,
}

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub struct Page {
    pub path: String,
    pub file: String,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub registration: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub declaration: Option<String>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub package: String,
}

impl Page {
    pub fn subject(&self) -> &str {
        if self.package.is_empty() { &self.path } else { &self.file }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub struct Navigation {
    /// A page path, or `layout` for links rendered by a layout.
    pub from: String,
    pub to: String,
    /// The file containing the link.
    pub via: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub package: String,
}

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub struct Route {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line: Option<usize>,
    /// Omitted for HTTP, including snapshots from older CLIs. Non-HTTP
    /// declarations keep a short operation label in method for older views.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub protocol: Option<String>,
    pub method: String,
    pub path: String,
    pub handler: String,
    pub file: String,
    pub source: String,
    #[serde(default, skip_serializing_if = "super::api_access::Access::empty")]
    pub access: super::api_access::Access,
    #[serde(default, rename = "mountHint", skip_serializing_if = "std::ops::Not::not")]
    pub mount_hint: bool,
}

impl Route {
    // Older CodeGraph snapshots stored the protocol marker in the verb slot.
    // An arbitrary verb from an HTTP decorator is still an HTTP verb.
    pub fn indexed_protocol(method: &str) -> Option<&'static str> {
        match method {
            "WS" | "WEBSOCKET" => Some("ws"),
            "GRPC" => Some("grpc"),
            _ => None,
        }
    }

    pub fn protocol(&self) -> &str {
        match self.protocol.as_deref() {
            Some(protocol) => protocol,
            None if self.source == "codegraph" => {
                Self::indexed_protocol(&self.method).unwrap_or("http")
            }
            None => "http",
        }
    }

    pub fn http_target(&self) -> bool {
        self.protocol() == "http" && self.source != "fastapi-router"
    }

    /// A request key can name endpoints in several services. File paths are
    /// repository-relative and survive changes to the handler or its location in the file.
    pub fn identity(&self) -> (&str, &str, &str, &str) {
        let protocol = self.protocol();
        let method = match (protocol, self.method.as_str()) {
            ("ws", "WEBSOCKET") => "WS",
            ("grpc", "GRPC") => "gRPC",
            (_, method) => method,
        };
        (method, &self.path, &self.file, protocol)
    }

    pub fn key(&self) -> String {
        format!("{} {}", self.method, self.path)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub struct ClientCall {
    pub file: String,
    pub line: usize,
    pub method: String,
    /// The requested path, with interpolated segments written `*`.
    pub path: String,
    /// The matching route as `METHOD /path`, when one exists.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub route: Option<String>,
}

#[derive(Debug, Default, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Table {
    pub columns: Vec<Column>,
    pub source: String,
    /// The schema file or migration that defines the table.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub file: String,
    #[serde(default, skip_serializing_if = "is_zero")]
    pub line: usize,
    /// The database the schema declares, e.g. `MongoDB`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub store: Option<String>,
    /// The table or collection name in the database, when it differs.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stored_as: Option<String>,
    /// A composite type stored inside other documents, not a collection.
    #[serde(default, skip_serializing_if = "is_false")]
    pub embedded: bool,
    /// Only connects other tables (many to many).
    #[serde(default, skip_serializing_if = "is_false")]
    pub join: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub primary: Vec<String>,
    /// The part of a Cassandra key that decides where a row is stored.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub partition: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub unique: Vec<Vec<String>>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub indexes: Vec<Vec<String>>,
    /// Columns whose name in the database differs from the property.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub aliases: BTreeMap<String, String>,
}

impl Table {
    /// Whether a value of these columns identifies at most one row.
    pub fn is_unique(&self, columns: &[String]) -> bool {
        let covered = |key: &Vec<String>| !key.is_empty() && key.iter().all(|c| columns.contains(c));
        covered(&self.primary) || self.unique.iter().any(covered)
    }
}

#[derive(Debug, Default, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Column {
    pub name: String,
    #[serde(rename = "type")]
    pub ty: String,
    #[serde(default, skip_serializing_if = "is_false")]
    pub optional: bool,
    #[serde(default, skip_serializing_if = "is_zero")]
    pub line: usize,
    /// Holds a MongoDB ObjectId.
    #[serde(default, skip_serializing_if = "is_false")]
    pub object_id: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Relation {
    /// `Table.column`
    pub from: String,
    /// `Table.column`
    pub to: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub on_delete: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub struct Rename {
    pub table: String,
    pub from: String,
    pub to: String,
    pub evidence: String,
}

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub struct Finding {
    pub kind: String,
    pub severity: String,
    pub subject: String,
    pub detail: String,
}

fn is_false(value: &bool) -> bool {
    !*value
}

fn is_zero(value: &usize) -> bool {
    *value == 0
}
