//! Closed, read-only tools. Materialize the precise disclosure boundary before
//! consent. A model can request a numbered result, never pass a path or code.
use super::{Project, config, native};
use crate::map::{classify::Role, registrations::Probe};
use serde::Serialize;
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::Path,
};

mod extract;

// Every lookup stays available. Each follow-up still returns at most eight.
const MAX_TOOLS: usize = 1024;
const MAX_CONTEXT: usize = 2 * 1024 * 1024;
const MAX_ITEM: usize = 1536;

#[derive(Serialize)]
pub(super) struct Tool {
    pub name: &'static str,
    pub scope: String,
    subject: String,
    #[serde(rename = "matchingFiles", skip_serializing_if = "Option::is_none")]
    matching_files: Option<usize>,
    #[serde(skip)]
    pub payload: Value,
    #[serde(skip)]
    pub probe: Option<Probe>,
}

pub(super) fn sensitive(value: &str) -> bool {
    let v = value.to_ascii_lowercase();
    [
        "secret",
        "credential",
        "passwd",
        "password",
        "private_key",
        "privatekey",
        "private-key",
        "api_key",
        "apikey",
        "api-key",
        "access_key",
        "accesskey",
        "access-key",
        "token",
        "bearer",
        "authorization:",
        "ghp_",
        "github_pat_",
        "akia",
        "xoxb-",
        "://",
        "-----begin",
    ]
    .iter()
    .any(|key| v.contains(key))
        || v.split(|c: char| !c.is_ascii_alphanumeric() && !matches!(c, '-' | '_'))
            .any(|word| word.starts_with("sk-") && word.len() > 12)
}

pub(super) fn allowed(file: &str) -> bool {
    config::safe_path(file)
        && !sensitive(file)
        && !file.split('/').any(|part| {
            let p = part.to_ascii_lowercase();
            p.starts_with('.')
                || p.ends_with(".env")
                || p.starts_with("env.")
                || matches!(
                    p.as_str(),
                    "private" | "keys" | "certs" | "vault" | "id_rsa" | "id_ed25519"
                )
                || matches!(
                    p.rsplit('.').next(),
                    Some("pem" | "jks" | "pfx" | "p12" | "key" | "crt" | "kdbx")
                )
        })
}

pub(super) fn symbol(name: &str) -> bool {
    name.len() <= 48 && name.is_ascii() && native::ident(name) && !sensitive(name)
}

// Bucket by purpose so a large API cannot displace every manifest or page.
// Only the small descriptor goes in the inventory. The preview has the data.
#[derive(Default)]
struct Catalog {
    by_kind: BTreeMap<&'static str, Vec<Tool>>,
    represented: BTreeSet<(&'static str, String)>,
}

impl Catalog {
    fn add(
        &mut self,
        p: &Project,
        name: &'static str,
        file: &str,
        data: Value,
        probe: Option<Probe>,
    ) {
        if data.is_null() || !super::eligible(file) {
            return;
        }
        let group = self.by_kind.entry(name).or_default();
        let scope = crate::map::technology::directory(p, file);
        // Share representative samples only. Bindings, route declarations,
        // client candidates and manifests retain their distinct identities.
        if matches!(
            name,
            "traceImports"
                | "inspectCalls"
                | "storageCalls"
                | "navigation"
                | "commands"
                | "workflow"
        ) && let Some(same) = group
            .iter_mut()
            .find(|t| t.scope == scope && t.payload["evidence"] == data)
        {
            same.matching_files = Some(same.matching_files.unwrap_or(1) + 1);
            return;
        }
        if group.len() >= MAX_TOOLS {
            return;
        }
        let scope = scope.to_owned();
        let payload = json!({"tool":name,"file":file,"evidence":data});
        let encoded = payload.to_string();
        if encoded.len() > MAX_ITEM || sensitive(&encoded) {
            return;
        }
        let subject = probe
            .as_ref()
            .map(|p| p.name.as_str())
            .unwrap_or_else(|| file.rsplit('/').next().unwrap());
        let item = Tool {
            name,
            scope: scope.clone(),
            subject: subject.to_owned(),
            matching_files: None,
            payload,
            probe,
        };
        if self.represented.insert((name, scope)) {
            // Keep the first sample per component ahead of repeats and
            // preserve manifest priority and the usage order of bindings.
            let first = self.represented.iter().filter(|(k, _)| *k == name).count() - 1;
            group.insert(first, item);
        } else {
            group.push(item);
        }
    }

    fn finish(self) -> Vec<Tool> {
        let mut budget = MAX_CONTEXT - 2;
        let mut groups: Vec<_> = self.by_kind.into_values().map(Vec::into_iter).collect();
        let mut out = vec![];
        while !groups.is_empty() && out.len() < MAX_TOOLS {
            groups.retain_mut(|group| {
                let Some(tool) = group.next() else {
                    return false;
                };
                let bytes = tool.payload.to_string().len() + 1;
                if bytes <= budget && out.len() < MAX_TOOLS {
                    budget -= bytes;
                    out.push(tool);
                }
                true
            });
        }
        out
    }
}

/// Lookups from the external indexes the user enabled. They show where to
/// look. A scan never adopts their routes or links.
fn indexes(root: &Path, p: &Project, result: &mut Catalog) {
    let mut files = BTreeMap::<String, (usize, BTreeSet<String>, BTreeMap<String, BTreeSet<String>>)>::new();
    let mut stale = BTreeSet::new();
    if p.config.providers.codegraph
        && let Ok(Some(index)) = crate::map::codegraph::load(root, p)
    {
        for route in &index.routes {
            let entry = files.entry(route.file.clone()).or_default();
            entry.0 += 1;
            entry.1.insert(route.method.clone());
        }
        for (from, to, kind) in &index.dependencies {
            let relation = serde_json::to_value(kind).ok().and_then(|v| v.as_str().map(str::to_owned)).unwrap_or_default();
            files.entry(from.clone()).or_default().2.entry(to.clone()).or_default().insert(format!("codegraph {relation}"));
        }
        stale = index.stale;
    }
    let mut evidence = crate::map::evidence::Evidence::default();
    crate::map::exports::load(root, p, &mut crate::map::model::Model::default(), &mut evidence);
    for link in evidence.links() {
        let relation = serde_json::to_value(link.kind).ok().and_then(|v| v.as_str().map(str::to_owned)).unwrap_or_default();
        for source in &link.sources {
            files.entry(link.from.clone()).or_default().2.entry(link.to.clone()).or_default().insert(format!("{source} {relation}"));
        }
    }
    for (file, (routes, methods, links)) in files {
        if !allowed(&file) || !p.files.contains(&file) {
            continue;
        }
        if routes > 0 {
            let styles: BTreeMap<_, _> = p.texts.get(&file).map(|t| crate::map::extractors::detect(p, &file, t)).unwrap_or_default().into_iter().collect();
            result.add(p, "indexedRoutes", &file, json!({"routes":routes,"methods":methods,"stylesRead":styles,"stale":stale.contains(&file)}), None);
        }
        let links: Vec<_> = links
            .into_iter()
            .filter(|(to, _)| allowed(to) && super::eligible(to) && p.files.contains(to))
            .take(8)
            .map(|(to, via)| json!({"to":to,"via":via}))
            .collect();
        if !links.is_empty() {
            result.add(p, "graphLinks", &file, json!({"links":links}), None);
        }
    }
}

pub(super) fn catalog(root: &Path, p: &Project, probes: Vec<Probe>) -> Vec<Tool> {
    let mut result = Catalog::default();
    indexes(root, p, &mut result);
    for probe in probes {
        let file = probe.hint.file.clone();
        if probe.parameters.iter().all(|v| symbol(v))
            && symbol(&probe.name)
            && super::eligible(&probe.caller)
            && allowed(&probe.caller)
        {
            result.add(p, "inspectBinding", &file, json!(&probe), Some(probe));
        }
    }

    // A forest of nested READMEs should never crowd out the root manifests.
    let mut reads = [0; 2];
    let (top, nested) = (
        p.roles.iter().filter(|(f, _)| !f.contains('/')),
        p.roles.iter().filter(|(f, _)| f.contains('/')),
    );
    for (file, role) in top.chain(nested) {
        if !super::eligible(file) {
            continue;
        }
        let base = file.rsplit('/').next().unwrap();
        let docs = *role == Role::Documentation && extract::document_name(base);
        let manifest = !role.support() && crate::map::manifests::NAMES.contains(&base);
        if docs || manifest {
            let count = &mut reads[usize::from(docs)];
            if *count >= 256 || !config::inside(root, file) {
                continue;
            }
            *count += 1;
            let Ok(bytes) = config::bounded(&root.join(file), 128 * 1024) else {
                continue;
            };
            let Ok(body) = std::str::from_utf8(&bytes) else {
                continue;
            };
            if docs {
                result.add(p, "readDocs", file, extract::documentation(body), None);
            } else {
                result.add(
                    p,
                    "dependencies",
                    file,
                    extract::dependencies(base, body),
                    None,
                );
            }
            continue;
        }
        if *role != Role::Source {
            continue;
        }
        let Some(body) = p.texts.get(file) else {
            continue;
        };
        if let Some(unit) = p.python.get(file) {
            let modules = unit
                .imports
                .values()
                .map(|(module, _)| module)
                .filter(|m| {
                    m.len() <= 80
                        && !sensitive(m)
                        && m.trim_start_matches('.').split('.').all(symbol)
                })
                .take(32)
                .collect::<BTreeSet<_>>();
            let local: Vec<_> = modules
                .iter()
                .filter_map(|m| native::python_target(p, file, m))
                .filter(|f| {
                    p.roles.get(f) == Some(&Role::Source) && super::eligible(f) && allowed(f)
                })
                .take(4)
                .collect();
            let drivers: BTreeSet<_> = unit.store_calls.iter().map(|(_, driver)| *driver).collect();
            if !drivers.is_empty() {
                result.add(
                    p,
                    "storage",
                    file,
                    json!({"constructors":drivers,"imports":local}),
                    None,
                );
            }
            if !unit.routers.is_empty()
                || !unit.mounts.is_empty()
                || !unit.endpoints.is_empty()
                || unit.review.unresolved != 0
            {
                result.add(p, "traceRoutes", file, json!({
                    "routers":unit.routers.keys().filter(|n| symbol(n)).take(4).collect::<Vec<_>>(),
                    "includes":unit.mounts.len(),"handlers":unit.endpoints.len(),
                    "dynamic":unit.review.unresolved,"imports":local,
                    "receivers":unit.endpoints.iter().filter(|e| symbol(&e.receiver)).map(|e| &e.receiver).take(8).collect::<BTreeSet<_>>()
                }), None);
            } else if !local.is_empty() {
                result.add(p, "traceImports", file, json!({"imports":local}), None);
            }
        }
        if let Some(requests) = p.requests.get(file) {
            let calls: BTreeSet<_> = requests
                .iter()
                .filter(|(w, _)| w.valid())
                .map(|(w, _)| (&w.callee, &w.method_key, &w.path_key))
                .take(16)
                .collect();
            if !calls.is_empty() {
                result.add(p,"clientCalls",file,json!({"signatures":calls.iter().take(4).collect::<Vec<_>>(),"uses":requests.len()}),None);
            }
        }
        if let Some((kind, shape)) = extract::implementation(file, body) {
            result.add(p, kind, file, shape, None);
        }
        let styles = crate::map::extractors::detect(p, file, body);
        result.add(p, "outline", file, extract::outline(file, body, &styles), None);
    }
    result.finish()
}
