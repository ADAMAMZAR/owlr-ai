//! Local deployment declarations, never an assertion about a live cluster.
//! Only allowlisted fields leave the parser. Build paths are resolved against
//! the existing inventory and never used to open a file.
//!
//! A container and the component that it runs are two facts about one thing.
//! `runs` joins them when a build, an image name or a mount proves it.
use super::{model::Model, scan::Project};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

mod helm;
mod images;
mod owners;
mod paths;
mod pipeline;
mod products;
mod shell;
mod yaml;
pub use products::Role;
use yaml::Node;

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Resource {
    pub file: String,
    line: usize,
    technology: String,
    kind: String,
    name: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    namespace: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    images: Vec<String>,
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    ports: BTreeSet<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    replicas: Option<u32>,
    /// The software of a well-known image, such as a database or a runtime.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    product: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    role: Option<Role>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    links: Vec<Link>,
    /// The component inside this container, or built by this Dockerfile.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    runs: Option<Runs>,
    /// Pipeline jobs that build this Dockerfile.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    builds: Vec<Job>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Runs {
    /// The same path that groups modules into components.
    component: String,
    basis: Basis,
    candidate: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Basis {
    /// The Dockerfile copies the component.
    Copy,
    /// The Dockerfile is in the component and shows nothing else.
    Location,
    /// The service declares the build.
    Build,
    /// The service names an image that a build in the project produces.
    Image,
    Mount,
    Assisted,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
struct Job {
    file: String,
    line: usize,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    name: String,
}

/// An assisted choice, used only where the project has no evidence.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Hint {
    pub file: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub component: Option<String>,
    /// For a container that runs no component of the project.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub role: Option<Role>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
struct Link {
    target: usize,
    relation: String,
    candidate: bool,
}

impl Resource {
    fn new(file: &str, line: usize, technology: &str, kind: &str, name: &str) -> Self {
        Self {
            file: file.into(),
            line,
            technology: technology.into(),
            kind: kind.into(),
            name: name.into(),
            ..Self::default()
        }
    }

    fn image(&mut self, value: &str) {
        // Keep the fixed part of a name such as `${BRANCH}-api:${TAG}`.
        if value.contains('$') {
            if let Some(name) = variable(value) {
                let leaf = images::leaf(&name);
                if self.images.len() < 8 && leaf.len() <= 112 {
                    self.images.push(leaf.into());
                }
            }
            return;
        }
        let leaf = value
            .split_once("@sha256:")
            .map_or(value, |(image, _)| image);
        if !leaf.contains(['@', '$', '{', '}'])
            && !leaf.contains("://")
            && let Some(last) = leaf.rsplit('/').next()
            && last.len() <= 112
            && last
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"._-:".contains(&c))
            && !last.is_empty()
            && self.images.len() < 8
            && !self.images.iter().any(|i| i == last)
        {
            self.images.push(last.into());
        }
    }

    fn port(&mut self, port: &str) {
        let number = port.split('/').next().unwrap_or("");
        if self.ports.len() < 16
            && !number.is_empty()
            && number.len() <= 24
            && number
                .split(['-', ':'])
                .all(|n| n.parse::<u16>().is_ok_and(|v| v > 0))
        {
            self.ports.insert(number.into());
        }
    }
}

fn variable(value: &str) -> Option<String> {
    images::reference(&shell::text(value, &shell::Vars::default()))
}

fn literal(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 128
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
}

pub(super) fn dockerfile(name: &str) -> bool {
    matches!(name, "Dockerfile" | "Containerfile")
        || name.starts_with("Dockerfile.")
        || name.starts_with("Containerfile.")
        || name.ends_with(".Dockerfile")
}

pub(super) fn compose(name: &str) -> bool {
    (name.starts_with("compose.") || name.starts_with("docker-compose."))
        && (name.ends_with(".yaml") || name.ends_with(".yml"))
}

#[derive(Default)]
struct Pending {
    /// Context and Dockerfile.
    build: Option<(String, String)>,
    images: Vec<String>,
    copies: Vec<String>,
    mounts: BTreeSet<String>,
    depends: BTreeSet<String>,
    labels: BTreeMap<String, String>,
    selector: BTreeMap<String, String>,
    backends: BTreeSet<String>,
}

#[derive(Default)]
pub(super) struct Inventory {
    entries: Vec<(Resource, Pending)>,
    pipeline: Vec<pipeline::Build>,
    charts: helm::Charts,
}

fn build_path(file: &str, service: &Node) -> Option<(String, String)> {
    let build = service.at("build")?;
    let context = if !build.text.is_empty() {
        &build.text
    } else {
        build.get("context")
    };
    if context.is_empty() && (build.fields.is_empty() || build.at("context").is_some()) {
        return None;
    }
    let docker = build
        .at("dockerfile")
        .map_or("Dockerfile", |v| v.text.as_str());
    if build.at("dockerfile_inline").is_some() || !dockerfile(docker.rsplit('/').next()?) {
        return None;
    }
    let context = paths::join(paths::parent(file), context)?;
    let docker = paths::join(&context, docker)?;
    Some((context, docker))
}

/// Host folders of bind mounts. A named volume has no leading dot.
fn mounts(file: &str, service: &Node) -> BTreeSet<String> {
    let sources = service.items("volumes").iter().filter_map(|volume| {
        if volume.get("type") == "bind" {
            return Some(volume.get("source"));
        }
        volume.text.split(':').next().filter(|s| s.starts_with('.'))
    });
    sources
        .take(32)
        .filter_map(|path| paths::join(paths::parent(file), path))
        .filter(|path| !path.is_empty())
        .collect()
}

fn workload(kind: &str) -> bool {
    matches!(
        kind,
        "Deployment" | "StatefulSet" | "DaemonSet" | "Pod" | "ReplicaSet" | "Job" | "CronJob"
    )
}

fn labels(doc: &Node, path: &str) -> BTreeMap<String, String> {
    let Some(node) = doc.at(path) else {
        return BTreeMap::new();
    };
    if node.fields.len() > 32
        || node
            .fields
            .iter()
            .any(|(key, v)| key.contains(['{', '$']) || !literal(&v.text))
    {
        return BTreeMap::new();
    }
    node.fields
        .iter()
        .map(|(key, v)| (key.clone(), v.text.clone()))
        .collect()
}

impl Inventory {
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    pub fn docker(&mut self, file: &str, body: &str) {
        let mut item = Resource::new(
            file,
            1,
            "Docker",
            "Dockerfile",
            file.rsplit('/').next().unwrap(),
        );
        let mut stages = 0;
        let mut aliases = BTreeSet::new();
        for (i, line) in body.lines().enumerate() {
            let mut parts = line.split_whitespace();
            let Some(word) = parts.next() else { continue };
            if word.eq_ignore_ascii_case("FROM") {
                let Some(image) = parts.find(|s| !s.starts_with("--")) else {
                    continue;
                };
                if stages == 0 {
                    item.line = i + 1;
                }
                stages += 1;
                item.ports.clear();
                if !aliases.contains(&image.to_ascii_lowercase()) {
                    item.image(image);
                }
                if let (Some(keyword), Some(name)) = (parts.next(), parts.next())
                    && keyword.eq_ignore_ascii_case("AS")
                    && literal(name)
                {
                    aliases.insert(name.to_ascii_lowercase());
                }
            } else if stages != 0 && word.eq_ignore_ascii_case("EXPOSE") {
                for part in parts.take_while(|s| !s.starts_with('#')) {
                    item.port(part);
                }
            }
        }
        if stages > 0 {
            let refs = Pending {
                copies: owners::copies(body),
                ..Pending::default()
            };
            self.entries.push((item, refs));
        }
    }

    /// Reads pipelines only for a project that has an image to build.
    pub fn pipeline(&mut self, root: &std::path::Path) {
        let manifests = self.entries.iter().filter(|(r, _)| workload(&r.kind));
        let declared = manifests.map(|(r, _)| r.file.as_str()).collect();
        let charts = self.charts.resources(&declared);
        self.entries.extend(charts);
        if self.entries.iter().any(|(r, _)| r.technology == "Docker") {
            self.pipeline = pipeline::load(root);
        }
    }

    pub fn yaml(&mut self, file: &str, body: &str) {
        let name = file.rsplit('/').next().unwrap();
        let compose = compose(name);
        let manifest = body.contains("apiVersion") && body.contains("kind");
        let values = helm::values(name);
        if !compose && !manifest && !values && name != "Chart.yaml" {
            return;
        }
        let docs = if values { yaml::values(body) } else { yaml::documents(body, yaml::TEXT) };
        if self.charts.read(file, body, &docs) {
            return;
        }
        for doc in &docs {
            if compose && let Some(services) = doc.at("services") {
                for (name, service) in &services.fields {
                    if !literal(name) || service.fields.is_empty() {
                        continue;
                    }
                    let mut item = Resource::new(file, service.line, "Compose", "Service", name);
                    item.image(service.get("image"));
                    item.replicas = service.get("deploy.replicas").parse().ok();
                    for entry in service.items("ports") {
                        if !entry.text.is_empty() {
                            let parts: Vec<_> = entry.text.rsplit(':').take(2).collect();
                            item.port(&parts.into_iter().rev().collect::<Vec<_>>().join(":"));
                        } else {
                            let target = entry.get("target");
                            if let Some(port) = entry.at("published") {
                                item.port(&format!("{}:{target}", port.text));
                            } else {
                                item.port(target);
                            }
                        }
                    }
                    let mut refs = Pending {
                        build: build_path(file, service),
                        images: variable(service.get("image")).into_iter().collect(),
                        mounts: mounts(file, service),
                        ..Pending::default()
                    };
                    if let Some(depends) = service.at("depends_on") {
                        refs.depends.extend(
                            depends
                                .fields
                                .keys()
                                .chain(depends.list.iter().map(|n| &n.text))
                                .filter(|s| literal(s))
                                .take(64)
                                .cloned(),
                        );
                    }
                    self.entries.push((item, refs));
                }
            } else if doc.get("kind") == "List" {
                for obj in doc.items("items") {
                    self.kubernetes(file, obj);
                }
            } else {
                self.kubernetes(file, doc);
            }
        }
    }

    fn kubernetes(&mut self, file: &str, doc: &Node) {
        let kind = doc.get("kind");
        let name = doc.get("metadata.name");
        if doc.get("apiVersion").is_empty()
            || !literal(name)
            || !(workload(kind)
                || matches!(
                    kind,
                    "Service"
                        | "Ingress"
                        | "Namespace"
                        | "PersistentVolumeClaim"
                        | "ConfigMap"
                        | "NetworkPolicy"
                        | "HorizontalPodAutoscaler"
                ))
        {
            return;
        }
        let ns = doc.get("metadata.namespace");
        if !ns.is_empty() && !literal(ns) {
            return;
        }
        let mut item = Resource::new(file, doc.at("kind").unwrap().line, "Kubernetes", kind, name);
        item.namespace = ns.into();
        let mut refs = Pending::default();
        if workload(kind) {
            let template = match kind {
                "Pod" => Some(doc),
                "CronJob" => doc.at("spec.jobTemplate.spec.template"),
                _ => doc.at("spec.template"),
            };
            item.replicas = doc.get("spec.replicas").parse().ok();
            if let Some(pod) = template {
                refs.labels = labels(pod, "metadata.labels");
                for container in pod.items("spec.containers") {
                    item.image(container.get("image"));
                    if refs.images.len() < 8 {
                        refs.images.extend(variable(container.get("image")));
                    }
                    for port in container.items("ports") {
                        item.port(port.get("containerPort"));
                    }
                }
            }
        } else if kind == "Service" {
            refs.selector = labels(doc, "spec.selector");
            for port in doc.items("spec.ports") {
                let from = port.get("port");
                let to = port.get("targetPort");
                if from != to && to.parse::<u16>().is_ok() {
                    item.port(&format!("{from}:{to}"));
                } else {
                    item.port(from);
                }
            }
        } else if kind == "Ingress" {
            for backend in doc
                .items("spec.rules")
                .iter()
                .flat_map(|r| r.items("http.paths"))
                .filter_map(|path| path.at("backend"))
                .chain(doc.at("spec.defaultBackend"))
            {
                let service = backend.get("service.name");
                if literal(service) {
                    refs.backends.insert(service.to_owned());
                }
            }
        }
        self.entries.push((item, refs));
    }
}

// Unset namespaces are compared only within one directory. A selector is
// always a candidate, even if a single local template currently matches.
fn scope(item: &Resource) -> (&str, &str) {
    if item.namespace.is_empty() {
        ("", item.file.rsplit_once('/').map_or("", |p| p.0))
    } else {
        (&item.namespace, "")
    }
}

/// What each Dockerfile builds and which images it produces.
struct Images<'a> {
    files: BTreeMap<&'a str, usize>,
    runs: BTreeMap<usize, Runs>,
    jobs: BTreeMap<usize, Vec<Job>>,
    names: BTreeMap<&'a str, BTreeSet<usize>>,
}

impl<'a> Images<'a> {
    fn new(inventory: &'a Inventory, owners: &owners::Owners) -> Self {
        let entries = &inventory.entries;
        let files: BTreeMap<_, _> = entries
            .iter()
            .enumerate()
            .filter(|(_, (item, _))| item.technology == "Docker")
            .map(|(i, (item, _))| (item.file.as_str(), i))
            .collect();
        let mut contexts = BTreeMap::<usize, BTreeSet<&str>>::new();
        let mut jobs = BTreeMap::<usize, Vec<Job>>::new();
        let mut names = BTreeMap::<&str, BTreeSet<usize>>::new();
        for build in &inventory.pipeline {
            let Some(&docker) = files.get(build.dockerfile.as_str()) else {
                continue;
            };
            contexts.entry(docker).or_default().insert(&build.context);
            for name in &build.images {
                names.entry(name).or_default().insert(docker);
            }
            let found = jobs.entry(docker).or_default();
            let job = Job {
                file: build.file.clone(),
                line: build.line,
                name: build.job.clone(),
            };
            if found.len() < 8 && !found.contains(&job) {
                found.push(job);
            }
        }
        for (_, refs) in entries {
            if let Some((context, file)) = &refs.build
                && let Some(&docker) = files.get(file.as_str())
            {
                contexts.entry(docker).or_default().insert(context);
                for name in &refs.images {
                    names.entry(name).or_default().insert(docker);
                }
            }
        }
        let none = BTreeSet::new();
        let runs = files
            .iter()
            .filter_map(|(file, i)| {
                let contexts = contexts.get(i).unwrap_or(&none);
                let runs = owners.dockerfile(file, &entries[*i].1.copies, contexts)?;
                Some((*i, runs))
            })
            .collect();
        Self {
            files,
            runs,
            jobs,
            names,
        }
    }

    /// The Dockerfiles that can produce one of these images, and whether a
    /// variable part had to be matched instead of being equal on both sides.
    fn find(&self, images: &[String]) -> (BTreeSet<usize>, bool) {
        let mut found = BTreeSet::new();
        let mut candidate = false;
        for image in images {
            if let Some(same) = self.names.get(image.as_str()) {
                found.extend(same);
                // Without a fixed registry or project the name is too weak.
                candidate |= image.starts_with('*');
                continue;
            }
            for (_, same) in self.names.iter().filter(|(name, _)| images::same(name, image)) {
                found.extend(same);
                candidate = true;
            }
        }
        (found, candidate)
    }

    /// What a service runs, and the Dockerfiles behind it. A workload can run
    /// several images. An image that more files could build has no link.
    fn runs(&self, refs: &Pending, owners: &owners::Owners) -> (Option<Runs>, Vec<(usize, bool)>) {
        let (files, basis, candidate) = match &refs.build {
            Some((_, file)) => {
                let file = self.files.get(file.as_str()).copied();
                (file.into_iter().collect(), Basis::Build, false)
            }
            None => {
                let (files, candidate) = self.find(&refs.images);
                (files, Basis::Image, candidate)
            }
        };
        let docker = if files.len() <= 1 {
            files.iter().map(|i| (*i, candidate)).collect()
        } else {
            let single = |image: &String| {
                let (files, candidate) = self.find(std::slice::from_ref(image));
                (files.len() == 1).then(|| (*files.first().unwrap(), candidate))
            };
            refs.images.iter().filter_map(single).collect::<BTreeMap<_, _>>().into_iter().collect()
        };
        let runs = common(&files, &self.runs).map(|r| Runs {
            basis,
            candidate: r.candidate || candidate,
            ..r
        });
        (runs.or_else(|| owners.mount(&refs.mounts)), docker)
    }
}

/// The single component that all these Dockerfiles build.
fn common(files: &BTreeSet<usize>, runs: &BTreeMap<usize, Runs>) -> Option<Runs> {
    let mut found = files.iter().map(|i| runs.get(i));
    let mut first = found.next()??.clone();
    for next in found {
        let next = next?;
        if next.component != first.component {
            return None;
        }
        first.candidate |= next.candidate;
    }
    Some(first)
}

/// A container without evidence about what it runs. This, with the fixed part
/// of its images, is all that an assisted review receives.
#[derive(Serialize)]
pub struct Unresolved {
    pub file: String,
    pub name: String,
    pub images: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub product: Option<&'static str>,
}

pub(super) fn unresolved(p: &Project, components: BTreeSet<&str>) -> Vec<Unresolved> {
    let owners = owners::Owners::new(p, components);
    let images = Images::new(&p.infrastructure, &owners);
    let mut seen = BTreeSet::new();
    let entries = p.infrastructure.entries.iter();
    entries
        .filter(|(item, refs)| {
            item.container()
                && images.runs(refs, &owners).0.is_none()
                && seen.insert((&item.file, &item.name))
        })
        .map(|(item, _)| Unresolved {
            file: item.file.clone(),
            name: item.name.clone(),
            images: item.images.clone(),
            product: item.product().map(|(name, _)| name),
        })
        .collect()
}

/// The containers that run each component, by name. A directory that is
/// deployed on its own is an application, whatever its manifest says.
pub(super) fn deployed(p: &Project, components: BTreeSet<&str>) -> BTreeMap<String, BTreeSet<String>> {
    let owners = owners::Owners::new(p, components);
    let images = Images::new(&p.infrastructure, &owners);
    let mut found = BTreeMap::<String, BTreeSet<String>>::new();
    for (item, refs) in &p.infrastructure.entries {
        if item.container() && let Some(runs) = images.runs(refs, &owners).0 {
            found.entry(runs.component).or_default().insert(item.name.clone());
        }
    }
    found
}

/// Folders without a manifest that build an image from their own sources.
/// A service or a pipeline has to build it: a Dockerfile alone may be a tool.
pub(super) fn applications(p: &Project) -> BTreeSet<String> {
    let inventory = &p.infrastructure;
    let mut contexts = BTreeMap::<&str, BTreeSet<&str>>::new();
    for build in &inventory.pipeline {
        contexts.entry(&build.dockerfile).or_default().insert(&build.context);
    }
    for (context, file) in inventory.entries.iter().filter_map(|(_, refs)| refs.build.as_ref()) {
        contexts.entry(file).or_default().insert(context);
    }
    let dockerfiles = inventory.entries.iter().filter(|(item, _)| item.technology == "Docker");
    dockerfiles
        .filter_map(|(item, refs)| {
            let dir = paths::parent(&item.file);
            let contexts = contexts.get(item.file.as_str())?;
            let prefix = format!("{dir}/");
            let inner = |path: &String| path.starts_with(&prefix);
            let own = !dir.is_empty()
                && p.owner(&item.file).is_empty()
                && !p.packages.keys().chain(p.config.components.keys()).any(inner);
            (own && owners::own_sources(p, dir, &refs.copies, contexts)).then(|| dir.to_owned())
        })
        .collect()
}

impl Resource {
    fn container(&self) -> bool {
        self.technology == "Compose" || workload(&self.kind) || self.kind == "Chart"
    }

    /// The last image is the one that a Dockerfile ends with.
    fn product(&self) -> Option<(&'static str, Option<Role>)> {
        if self.technology == "Docker" {
            return products::find(self.images.last()?);
        }
        self.images.iter().find_map(|image| products::find(image))
    }
}

pub(super) fn scan(p: &Project, model: &mut Model) {
    let entries = &p.infrastructure.entries;
    if entries.is_empty() {
        return;
    }
    let components: BTreeSet<_> = model.module_packages.values().cloned().collect();
    let owners = owners::Owners::new(p, components.iter().map(String::as_str).collect());
    let images = Images::new(&p.infrastructure, &owners);
    let hints: BTreeMap<_, _> = p
        .config
        .containers
        .iter()
        .map(|hint| ((hint.file.as_str(), hint.name.as_str()), hint))
        .collect();
    let mut addresses = BTreeMap::<_, Option<usize>>::new();
    let mut workloads = BTreeMap::<_, Vec<usize>>::new();
    for (i, (item, refs)) in entries.iter().enumerate() {
        let key = match item.technology.as_str() {
            "Docker" => None,
            "Compose" => Some(("compose", item.file.as_str(), item.name.as_str())),
            _ if item.kind == "Service" => Some(("service", scope(item).1, item.name.as_str())),
            _ => None,
        };
        if let Some(k) = key {
            addresses
                .entry((k, item.namespace.as_str()))
                .and_modify(|v| *v = None)
                .or_insert(Some(i));
        }
        for label in &refs.labels {
            workloads.entry((scope(item), label)).or_default().push(i);
        }
    }
    for (index, (source, refs)) in entries.iter().enumerate() {
        let mut item = source.clone();
        let mut add = |target: usize, relation: &str, candidate: bool| {
            if target != index && item.links.len() < 64 {
                item.links.push(Link {
                    target,
                    relation: relation.into(),
                    candidate,
                });
            }
        };
        let (mut runs, docker) = images.runs(refs, &owners);
        let hint = hints.get(&(source.file.as_str(), source.name.as_str()));
        // A service built here is what its Dockerfile starts from.
        let built = match docker[..] {
            [(i, _)] => entries[i].0.product(),
            _ => None,
        };
        let product = source.product().or(built);
        item.product = product.map(|(name, _)| name.into());
        item.role = product.and_then(|(_, role)| role);
        if item.role.is_none() && source.container() {
            item.role = hint.and_then(|h| h.role);
        }
        for (i, candidate) in docker {
            let relation = if refs.build.is_some() { "build" } else { "image" };
            add(i, relation, candidate);
        }
        if source.technology == "Docker" {
            runs = images.runs.get(&index).cloned();
        } else if runs.is_none() && source.container() {
            runs = hint.and_then(|h| owners.get(h.component.as_deref()?)).map(|c| Runs {
                component: c.into(),
                basis: Basis::Assisted,
                candidate: true,
            });
        }
        for dep in &refs.depends {
            if let Some(Some(i)) = addresses.get(&(("compose", &source.file, dep), "")) {
                add(*i, "depends_on", false);
            }
        }
        for name in &refs.backends {
            if let Some(Some(i)) =
                addresses.get(&(("service", scope(source).1, name), &source.namespace))
            {
                add(*i, "backend", true);
            }
        }
        // Start from the least frequent label instead of walking every pod
        // template for every Service. A missing label gives an empty set.
        if let Some(candidates) = refs
            .selector
            .iter()
            .map(|pair| {
                workloads
                    .get(&(scope(source), pair))
                    .map_or(&[][..], Vec::as_slice)
            })
            .min_by_key(|ids| ids.len())
        {
            for &i in candidates
                .iter()
                .filter(|&&i| {
                    refs.selector
                        .iter()
                        .all(|(k, v)| entries[i].1.labels.get(k) == Some(v))
                })
                .take(64)
            {
                add(i, "selector", true);
            }
        }
        item.runs = runs;
        item.builds = images.jobs.get(&index).cloned().unwrap_or_default();
        model.infrastructure.push(item);
    }
    model.sources.insert("infrastructure".into());
}

#[cfg(test)]
mod tests;
