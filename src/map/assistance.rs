//! Rust proposes and the agent decides. Rust collects every candidate with its
//! evidence, pages them so nothing is cut, and checks only that an answer
//! uses known indexes and vocabulary. The agent's verdicts on components,
//! technologies and route styles are saved, and normal scans apply them
//! without an agent. A refresh reports what no verdict covers yet, and an
//! incremental review asks only about that.
use super::{
    config::{self, Component, Kind},
    frameworks, inventory, map_agent,
    model::Model,
    native,
    scan::Project,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::Write,
    path::Path,
};

mod context;
mod review;
mod peers;
mod joint;
mod reset;

fn progress(stage: &str, current: usize, total: usize) {
    eprintln!("owlr-scan {stage} {current} {total}");
}

const SKILL: &str = include_str!("../../skills/project-map/SKILL.md");
const CHANGED: &str = "Project input changed. Review the AI-Assisted Scan again.";
const INVALID: &str = "Invalid agent answer. Expected only choices from the reviewed candidates.";
const LIMIT: usize = 48 * 1024;

#[derive(Default, PartialEq)]
pub(super) struct Options<'a> {
    pub action: Option<&'a str>,
    pub agent: Option<&'a str>,
    pub model: Option<&'a str>,
    pub effort: Option<&'a str>,
    pub plan_id: Option<&'a str>,
    pub peers: Vec<&'a str>,
    pub context: Option<&'a str>,
    /// Review only what changed since the saved review.
    pub incremental: bool,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(deny_unknown_fields)]
pub(super) struct Client {
    pub file: String,
    pub receiver: String,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Hints {
    pub version: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace_role: Option<super::service_calls::Purpose>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub profile: Option<super::profiles::Profile>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub architecture: Option<super::profiles::Architecture>,
    pub components: Vec<Component>,
    pub http_clients: Vec<Client>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub http_wrappers: Vec<super::http::Wrapper>,
    #[serde(default, skip_serializing_if = "super::api_setup::Hints::empty")]
    pub api: super::api_setup::Hints,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub registrations: Vec<super::registrations::Hint>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub containers: Vec<super::infrastructure::Hint>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub responsibilities: BTreeMap<String, Value>,
    /// Directory → technology ids the agent confirmed or added.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub technologies: BTreeMap<String, BTreeSet<String>>,
    /// Directory → route declaration styles the agent confirmed.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub route_styles: BTreeMap<String, BTreeSet<String>>,
    /// Fingerprints of the candidates the agent decided on, accepted or not.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub reviewed: BTreeSet<String>,
}

#[derive(Deserialize)]
struct Envelope {
    #[serde(rename = "version")]
    _version: u32,
    assisted: Hints,
}

fn original(root: &Path) -> Result<Option<Vec<u8>>, String> {
    if !root.is_dir() {
        return Err("Expected a project directory".into());
    }
    config::local_file(root, ".owlr", "project.json")
        .and_then(|path| path.map(|p| config::bounded(&p, 256 * 1024)).transpose())
        .map_err(|_| "Cannot read .owlr/project.json safely (max 256 KiB)".into())
}

fn configured(root: &Path) -> Result<Option<Vec<u8>>, String> {
    // Top-level manual configuration errors remain normal scan diagnostics.
    Ok(original(root)?.filter(|bytes| {
        serde_json::from_slice::<Envelope>(bytes).is_ok_and(|e| matches!(e.assisted.version, 1 | 2))
    }))
}

fn initialized(root: &Path) -> Result<bool, String> {
    Ok(configured(root)?.is_some())
}

pub(super) fn require(root: &Path) -> Result<Vec<u8>, String> {
    configured(root)?.ok_or_else(|| "First scan requires AI-Assisted Scan. Review 'owlr map [ROOT] --assist-plan', then use 'owlr map [ROOT] --assist --agent AGENT --model MODEL --plan-id ID'.".into())
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Directory {
    path: String,
    languages: BTreeMap<&'static str, usize>,
    entry_points: Vec<String>,
    /// Catalog id → how Rust found it. A proposal for the agent to verify.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    technologies: BTreeMap<&'static str, BTreeSet<&'static str>>,
    /// Route declaration style → declarations Rust would read with it.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    route_styles: BTreeMap<&'static str, usize>,
    #[serde(skip_serializing_if = "BTreeSet::is_empty")]
    subdirectories: BTreeSet<String>,
    /// Services, workloads and charts whose image is built from here.
    #[serde(skip_serializing_if = "BTreeSet::is_empty")]
    containers: BTreeSet<String>,
}

/// The closed sets a verdict chooses from.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Vocabulary {
    technologies: Vec<&'static str>,
    route_styles: Vec<&'static str>,
}

impl Default for Vocabulary {
    fn default() -> Self {
        Self {
            technologies: super::catalog::stack().map(|t| t.id).collect(),
            route_styles: super::catalog::styles().collect(),
        }
    }
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Candidates {
    vocabulary: Vocabulary,
    /// `[page, pages]` when the review needs more than one request.
    #[serde(skip_serializing_if = "Option::is_none")]
    page: Option<[usize; 2]>,
    /// Every directory of the review, for context on later pages.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    overview: Vec<String>,
    signals: super::identity::Signals,
    #[serde(skip_serializing_if = "Option::is_none")]
    root: Option<Directory>,
    responsibilities: Vec<super::responsibilities::Candidate>,
    components: Vec<Directory>,
    http_clients: Vec<Client>,
    http_wrappers: Vec<(super::http::Wrapper, usize)>,
    #[serde(skip_serializing_if = "super::api_setup::Candidates::empty")]
    api: super::api_setup::Candidates,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    registrations: Vec<super::registrations::Candidate>,
    /// Services whose builds do not tell which component they run.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    containers: Vec<super::infrastructure::Unresolved>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    tools: Vec<context::Tool>,
}

fn eligible(path: &str) -> bool {
    path.len() <= 150 && config::safe_path(path)
}

fn candidates(root_path: &Path, project: &Project, document: &Value, tools: bool) -> Candidates {
    let manual: BTreeSet<_> = document["components"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|v| v["path"].as_str())
        .collect();
    let mut groups = BTreeMap::<&str, Directory>::new();
    let mut root = Directory::default();
    for file in project.module_files() {
        if project.owner(file).is_empty() && let Some(language) = inventory::language(file) {
            *root.languages.entry(language).or_default() += 1;
            if root.entry_points.len() < 5 && eligible(file) && matches!(file.rsplit('/').next(),
                Some("main.rs" | "main.dart" | "main.py" | "__main__.py" | "main.go" | "index.ts" | "index.js" | "main.tsx")) {
                root.entry_points.push(file.clone());
            }
        }
        let dir = super::technology::directory(project, file);
        if dir.is_empty() {
            continue;
        }
        let Some(language) = inventory::language(file) else {
            continue;
        };
        let name = dir.rsplit('/').next().unwrap();
        if manual.contains(dir) || !eligible(dir) || name.trim().is_empty() || name.len() > 100 {
            continue;
        }
        let group = groups.entry(dir).or_insert_with(|| Directory {
            path: dir.into(),
            ..Default::default()
        });
        *group.languages.entry(language).or_default() += 1;
        if group.subdirectories.len() < 10
            && let Some(sub) = file[dir.len() + 1..].split_once('/').map(|(sub, _)| sub)
            && sub.len() < 64
            && eligible(sub)
        {
            group.subdirectories.insert(sub.into());
        }
        if group.entry_points.len() < 3
            && eligible(file)
            && matches!(
                file.rsplit('/').next(),
                Some(
                    "main.dart"
                        | "main.py"
                        | "app.py"
                        | "main.rs"
                        | "main.go"
                        | "main.ts"
                        | "main.tsx"
                        | "index.ts"
                        | "index.js"
                        | "server.ts"
                        | "server.js"
                        | "Program.cs"
                )
            )
        {
            group.entry_points.push(file.clone());
        }
    }
    let technologies = super::technology::signals(project, true);
    let labels = technologies
        .iter()
        .map(|(dir, found)| {
            let names = found.keys().filter_map(|id| super::catalog::by_id(id)).map(|t| t.label.to_owned());
            (dir.clone(), names.collect())
        })
        .collect();
    let signals = super::identity::Signals::collect(project, &labels);
    for (owner, signals) in technologies {
        if owner.is_empty() {
            root.technologies = signals;
            continue;
        }
        if let Some(group) = groups.get_mut(owner.as_str()) {
            group.technologies = signals;
        }
    }
    for (owner, styles) in super::extractors::styles(project) {
        if owner.is_empty() {
            root.route_styles = styles;
        } else if let Some(group) = groups.get_mut(owner.as_str()) {
            group.route_styles = styles;
        }
    }
    // A technology proposes its styles even before Rust finds a declaration.
    for dir in std::iter::once(&mut root).chain(groups.values_mut()) {
        let owned: Vec<_> = dir.technologies.keys().filter_map(|id| super::catalog::by_id(id)).flat_map(|t| t.styles).collect();
        for style in owned {
            dir.route_styles.entry(style).or_default();
        }
    }
    let mut components: Vec<_> = groups.into_values().collect();
    components.sort_by_key(|d| std::cmp::Reverse(d.languages.values().sum::<usize>()));
    let owners = components.iter().map(|d| d.path.as_str());
    let owners = owners.chain(project.config.components.keys().map(String::as_str));
    let owners: BTreeSet<_> = owners.collect();
    let mut deployed = super::infrastructure::deployed(project, owners.clone());
    let mut containers = super::infrastructure::unresolved(project, owners);
    for dir in &mut components {
        let names = deployed.remove(&dir.path).unwrap_or_default();
        dir.containers = names.into_iter().filter(|n| !context::sensitive(n)).take(6).collect();
    }
    containers.retain(|c| eligible(&c.file) && !context::sensitive(&c.name));
    containers.iter_mut().for_each(|c| c.images.retain(|i| !context::sensitive(i)));
    if components.is_empty() {
        containers.clear();
    }
    let mut clients = BTreeSet::new();
    for (file, text) in &project.texts {
        if !eligible(file) || file.ends_with(".sql") || file.ends_with(".prisma") {
            continue;
        }
        for (n, line) in native::lines(text, file.ends_with(".py")) {
            if let Some((receiver, _)) = frameworks::literal_request(file, n, line)
                && receiver.len() <= 64
                && native::ident(receiver)
                && !matches!(receiver, "app" | "router" | "http" | "requests" | "httpx")
            {
                clients.insert(Client {
                    file: file.clone(),
                    receiver: receiver.into(),
                });
            }
        }
    }
    let (registrations, probes) = super::registrations::candidates(project);
    let tools = if tools { context::catalog(root_path, project, probes) } else { vec![] };
    Candidates {
        vocabulary: Vocabulary::default(),
        page: None,
        overview: vec![],
        root: document.get("profile").is_none().then_some(root),
        signals,
        responsibilities: super::responsibilities::candidates(project),
        components,
        http_clients: clients.into_iter().collect(),
        http_wrappers: super::http::candidates(project),
        api: super::api_setup::candidates(project),
        registrations,
        containers,
        tools,
    }
}

// A receiver hint only permits re-examining the named file. No hint enters
// verified calls, findings, verified dependencies or the impact graph.
pub(super) fn scan_clients(project: &Project, model: &mut Model) {
    if project.config.http_clients.is_empty() {
        return;
    }
    let verified = model.client_calls.iter().collect::<BTreeSet<_>>();
    let mut clients = BTreeMap::<&str, BTreeSet<&str>>::new();
    for client in &project.config.http_clients {
        clients
            .entry(&client.file)
            .or_default()
            .insert(&client.receiver);
    }
    for (file, names) in clients {
        let Some(text) = project.texts.get(file) else {
            continue;
        };
        for (n, line) in native::lines(text, file.ends_with(".py")) {
            if let Some((receiver, call)) = frameworks::literal_request(file, n, line)
                && names.contains(receiver)
                && !verified.contains(&call)
            {
                model.possible_calls.push(call);
            }
        }
    }
}

struct Plan {
    project: Project,
    original: Option<Vec<u8>>,
    document: Value,
    /// The page under review and its prompt.
    choices: Candidates,
    prompt: String,
    /// Later pages, each reviewed with its own requests. Nothing is dropped.
    rest: Vec<(Candidates, String)>,
    /// Only what changed since the saved review, merged into it on save.
    incremental: bool,
    id: String,
}

/// Requests one review may take, as a guard against a runaway inventory.
const MAX_PAGES: usize = 32;

#[cfg(test)]
thread_local! {
    static PAGE_BUDGET: std::cell::Cell<usize> = const { std::cell::Cell::new(LIMIT) };
}

fn page_budget() -> usize {
    #[cfg(test)]
    return PAGE_BUDGET.with(std::cell::Cell::get);
    #[cfg(not(test))]
    LIMIT
}

fn shift<T>(from: &mut Vec<T>, to: &mut Vec<T>) -> bool {
    from.pop().map(|item| to.insert(0, item)).is_some()
}

impl Candidates {
    fn is_empty(&self) -> bool {
        self.root.is_none()
            && self.components.is_empty()
            && self.responsibilities.is_empty()
            && self.http_clients.is_empty()
            && self.http_wrappers.is_empty()
            && self.api.empty()
            && self.registrations.is_empty()
            && self.containers.is_empty()
    }

    /// Moves the least important item to the front of `later`.
    fn defer(&mut self, later: &mut Self) -> bool {
        let other = self.responsibilities.len().max(self.components.len());
        if self.tools.len() > other.max(self.registrations.len()) {
            return shift(&mut self.tools, &mut later.tools);
        }
        if self.api.defer(other.max(self.registrations.len()), &mut later.api) {
            return true;
        }
        if self.registrations.len() > other {
            return shift(&mut self.registrations, &mut later.registrations);
        }
        if self.containers.len() > self.components.len() {
            return shift(&mut self.containers, &mut later.containers);
        }
        if self.responsibilities.len() > self.components.len() {
            return shift(&mut self.responsibilities, &mut later.responsibilities);
        }
        shift(&mut self.components, &mut later.components)
            || shift(&mut self.http_clients, &mut later.http_clients)
            || shift(&mut self.http_wrappers, &mut later.http_wrappers)
            || shift(&mut self.containers, &mut later.containers)
            || shift(&mut self.responsibilities, &mut later.responsibilities)
            || shift(&mut self.registrations, &mut later.registrations)
            || shift(&mut self.tools, &mut later.tools)
    }

    /// Stable identities of everything a review decides on, with its path.
    fn keys(&self) -> Vec<(&'static str, String, String)> {
        let mut keys = vec![];
        let mut directory = |dir: &Directory| {
            keys.push(("component", dir.path.clone(), String::new()));
            for id in dir.technologies.keys() {
                keys.push(("technology", dir.path.clone(), (*id).to_owned()));
            }
            for style in dir.route_styles.keys() {
                keys.push(("route-style", dir.path.clone(), (*style).to_owned()));
            }
        };
        if let Some(root) = &self.root {
            directory(root);
        }
        self.components.iter().for_each(&mut directory);
        for area in &self.responsibilities {
            keys.push(("area", area.path.clone(), String::new()));
        }
        for client in &self.http_clients {
            keys.push(("client", client.file.clone(), client.receiver.clone()));
        }
        for (wrapper, _) in &self.http_wrappers {
            keys.push(("wrapper", wrapper.file.clone(), serde_json::to_string(wrapper).unwrap()));
        }
        for (kind, subject) in self.api.keys() {
            let path = subject.split('#').next().unwrap_or("").to_owned();
            keys.push((kind, path, subject));
        }
        for candidate in &self.registrations {
            keys.push(("registration", candidate.hint.file.clone(), serde_json::to_string(&candidate.hint).unwrap()));
        }
        for container in &self.containers {
            keys.push(("container", container.file.clone(), container.name.clone()));
        }
        keys
    }

    /// Drops what an earlier review decided on, for an incremental review.
    fn retain_new(&mut self, reviewed: &BTreeSet<String>) {
        let new = |kind: &str, path: &str, detail: &str| !reviewed.contains(&fingerprint(kind, path, detail));
        let changed = |dir: &Directory| {
            new("component", &dir.path, "")
                || dir.technologies.keys().any(|id| new("technology", &dir.path, id))
                || dir.route_styles.keys().any(|s| new("route-style", &dir.path, s))
        };
        if self.root.as_ref().is_some_and(|root| !changed(root)) {
            self.root = None;
        }
        self.components.retain(|dir| changed(dir));
        self.responsibilities.retain(|a| new("area", &a.path, ""));
        self.http_clients.retain(|c| new("client", &c.file, &c.receiver));
        self.http_wrappers.retain(|(w, _)| new("wrapper", &w.file, &serde_json::to_string(w).unwrap()));
        self.registrations.retain(|c| new("registration", &c.hint.file, &serde_json::to_string(&c.hint).unwrap()));
        self.containers.retain(|c| new("container", &c.file, &c.name));
        self.api.retain(|kind, subject| new(kind, subject.split('#').next().unwrap_or(""), subject));
        let kept: BTreeSet<_> = self.components.iter().map(|d| d.path.clone()).collect();
        self.tools.retain(|t| kept.contains(&t.scope) || self.root.is_some() && t.scope.is_empty());
    }
}

pub(super) fn fingerprint(kind: &str, path: &str, detail: &str) -> String {
    let digest = Sha256::new()
        .chain_update(kind)
        .chain_update([0])
        .chain_update(path)
        .chain_update([0])
        .chain_update(detail)
        .finalize();
    format!("{digest:x}")[..16].to_owned()
}

fn page_prompt(choices: &Candidates) -> String {
    format!("{}\n\n{}\n", SKILL.trim(), serde_json::to_string(choices).unwrap())
}

impl Plan {
    fn prepare(root: &Path, incremental: bool) -> Result<Self, String> {
        Self::prepare_bounded(root, page_budget(), incremental)
    }

    fn prepare_bounded(root: &Path, budget: usize, incremental: bool) -> Result<Self, String> {
        let original = original(root)?;
        let document =
            match original.as_deref() {
                None => json!({"version":1}),
                Some(bytes) if config::valid_document(bytes) => {
                    serde_json::from_slice(bytes).map_err(|e| e.to_string())?
                }
                Some(_) => return Err(
                    "Fix .owlr/project.json before running AI-Assisted Scan. Use --check-config."
                        .into(),
                ),
            };
        let project = Project::load_filtered(root, context::allowed).map_err(|e| e.to_string())?;
        let mut all = candidates(root, &project, &document, true);
        if incremental {
            if !initialized(root)? {
                return Err("Run a full AI-Assisted Scan first.".into());
            }
            let reviewed = project.config.reviewed.clone().unwrap_or_else(|| legacy_reviewed(&all));
            all.retain_new(&reviewed);
            if all.is_empty() {
                return Err("Nothing changed since the last AI-Assisted Scan.".into());
            }
        }
        let overview: Vec<String> = all.components.iter().map(|d| d.path.clone()).collect();
        let mut pages = vec![];
        let mut pending = Some(all);
        while let Some(mut page) = pending.take() {
            let mut later = Candidates { signals: page.signals.clone(), ..Default::default() };
            if !pages.is_empty() {
                page.overview = overview.clone();
            }
            page.page = Some([99, 99]);
            while page_prompt(&page).len() > budget {
                if !page.defer(&mut later) {
                    return Err("Project Map skill exceeds prompt limit".into());
                }
            }
            if page.is_empty() && !later.is_empty() {
                return Err("A single review item exceeds the prompt limit".into());
            }
            pages.push(page);
            if !later.is_empty() {
                if pages.len() == MAX_PAGES {
                    return Err(format!(
                        "The review needs more than {MAX_PAGES} requests. Exclude generated or vendored folders in .owlr/project.json and try again."
                    ));
                }
                pending = Some(later);
            }
        }
        let total = pages.len();
        let mut prompts = vec![];
        for (i, page) in pages.iter_mut().enumerate() {
            page.page = (total > 1).then_some([i + 1, total]);
            prompts.push(page_prompt(page));
        }
        let mut digest = Sha256::new()
            .chain_update(original.as_deref().unwrap_or_default())
            .chain_update([u8::from(incremental)])
            .chain_update(review::GUIDE.as_bytes());
        for (page, prompt) in pages.iter().zip(&prompts) {
            digest.update(prompt.as_bytes());
            for tool in &page.tools {
                digest.update(serde_json::to_vec(&tool.payload).unwrap());
            }
        }
        // A change to a literal or binding can invalidate a proposed mapping
        // without changing the deliberately lossy context sent to the agent.
        for (file, body) in &project.texts {
            digest.update((file.len() as u64).to_le_bytes());
            digest.update(file.as_bytes());
            digest.update((body.len() as u64).to_le_bytes());
            digest.update(body.as_bytes());
        }
        let digest = digest.finalize();
        let mut rest: Vec<_> = pages.into_iter().zip(prompts).collect();
        let (choices, prompt) = rest.remove(0);
        Ok(Self {
            project,
            original,
            document,
            choices,
            prompt,
            rest,
            incremental,
            id: format!("{digest:x}"),
        })
    }

    /// Pages in this review.
    fn pages(&self) -> usize {
        1 + self.rest.len()
    }

    fn validate(&self, bytes: &[u8]) -> Result<Hints, String> {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields, rename_all = "camelCase")]
        struct Choice {
            id: usize,
            kind: Kind,
            profile: Option<super::profiles::Profile>,
            entry_point: Option<usize>,
        }
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields, rename_all = "camelCase")]
        struct Responsibility {
            id: usize,
            kind: super::responsibilities::Kind,
        }
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Container {
            id: usize,
            component: Option<usize>,
            role: Option<super::infrastructure::Role>,
        }
        /// A verdict on the technologies and route styles of a directory.
        /// A missing list accepts what Rust proposed.
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields, rename_all = "camelCase")]
        struct Stack {
            id: Option<usize>,
            technologies: Option<Vec<String>>,
            route_styles: Option<Vec<String>>,
        }
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields, rename_all = "camelCase")]
        struct Answers {
            #[serde(default)]
            stacks: Vec<Stack>,
            profile: Option<super::profiles::Profile>,
            architecture: Option<super::profiles::Architecture>,
            #[serde(default)]
            responsibilities: Vec<Responsibility>,
            components: Vec<Choice>,
            http_clients: Vec<usize>,
            #[serde(default)]
            http_wrappers: Vec<usize>,
            #[serde(default)]
            api: super::api_setup::Answers,
            #[serde(default)]
            registrations: Vec<usize>,
            #[serde(default)]
            containers: Vec<Container>,
        }
        let answer: Answers = serde_json::from_slice(bytes).map_err(|_| INVALID)?;
        if answer.profile.is_some() && self.choices.root.is_none() {
            return Err(INVALID.into());
        }
        let mut components = BTreeMap::new();
        for choice in answer.components {
            let dir = self.choices.components.get(choice.id).ok_or(INVALID)?;
            let entry_points = match choice.entry_point {
                Some(i) => vec![dir.entry_points.get(i).ok_or(INVALID)?.clone()],
                None => vec![],
            };
            let component = Component {
                path: dir.path.clone(),
                name: dir.path.rsplit('/').next().unwrap().into(),
                kind: choice.kind,
                profile: choice.profile,
                entry_points,
            };
            if components.insert(choice.id, component).is_some() {
                return Err(INVALID.into());
            }
        }
        let mut clients = BTreeSet::new();
        for id in answer.http_clients {
            if !clients.insert(self.choices.http_clients.get(id).ok_or(INVALID)?.clone()) {
                return Err(INVALID.into());
            }
        }
        let mut wrappers = BTreeSet::new();
        for id in answer.http_wrappers {
            if !wrappers.insert(self.choices.http_wrappers.get(id).ok_or(INVALID)?.0.clone()) {
                return Err(INVALID.into());
            }
        }
        let mut containers = BTreeMap::new();
        for choice in answer.containers {
            let item = self.choices.containers.get(choice.id).ok_or(INVALID)?;
            let dir = |id: usize| Some(self.choices.components.get(id)?.path.clone());
            let hint = super::infrastructure::Hint {
                file: item.file.clone(),
                name: item.name.clone(),
                component: choice.component.map(|id| dir(id).ok_or(INVALID)).transpose()?,
                role: choice.role,
            };
            // One container runs a component of the project, or it does not.
            if hint.component.is_some() == hint.role.is_some() {
                return Err(INVALID.into());
            }
            if containers.insert(choice.id, hint).is_some() {
                return Err(INVALID.into());
            }
        }
        let mut responsibilities = BTreeMap::new();
        for choice in answer.responsibilities {
            let path = &self
                .choices
                .responsibilities
                .get(choice.id)
                .ok_or(INVALID)?
                .path;
            if responsibilities
                .insert(path.clone(), json!(choice.kind))
                .is_some()
            {
                return Err(INVALID.into());
            }
        }
        if let Some(manual) = self.document["responsibilities"].as_object() {
            responsibilities.retain(|path, _| !manual.contains_key(path));
        }
        let mut stacks = BTreeMap::new();
        for stack in answer.stacks {
            let known = match stack.id {
                None => self.choices.root.is_some(),
                Some(id) => id < self.choices.components.len(),
            };
            if !known || stacks.insert(stack.id, stack).is_some() {
                return Err(INVALID.into());
            }
        }
        let mut technologies = BTreeMap::new();
        let mut route_styles = BTreeMap::new();
        let directories = self.choices.root.iter().map(|d| (None, d))
            .chain(self.choices.components.iter().enumerate().map(|(i, d)| (Some(i), d)));
        for (key, dir) in directories {
            let stack = stacks.remove(&key);
            let ids: BTreeSet<String> = match stack.as_ref().and_then(|s| s.technologies.as_ref()) {
                Some(list) => list.iter().map(|id| super::catalog::by_id(id).filter(|t| t.shown()).map(|t| t.id.to_owned()).ok_or(INVALID)).collect::<Result<_, _>>()?,
                None => dir.technologies.iter().filter(|(_, e)| super::technology::plausible(e)).map(|(id, _)| (*id).to_owned()).collect(),
            };
            let styles: BTreeSet<String> = match stack.as_ref().and_then(|s| s.route_styles.as_ref()) {
                Some(list) => list.iter().map(|s| super::catalog::style_owner(s).map(|_| s.clone()).ok_or(INVALID)).collect::<Result<_, _>>()?,
                None => dir.route_styles.keys().map(|s| (*s).to_owned()).collect(),
            };
            // An empty verdict on a proposal is a decision and is kept.
            if !ids.is_empty() || !dir.technologies.is_empty() {
                technologies.insert(dir.path.clone(), ids);
            }
            if !styles.is_empty() || !dir.route_styles.is_empty() {
                route_styles.insert(dir.path.clone(), styles);
            }
        }
        let reviewed = self.choices.keys().iter().map(|(kind, path, detail)| fingerprint(kind, path, detail)).collect();
        let profile = self.choices.root.as_ref().map(|_| {
            use super::profiles::Profile;
            let evidence = self.choices.signals.profile();
            let inferred = super::profiles::combined(components.values().filter_map(|c| {
                c.profile.or(match c.kind {
                    Kind::Backend | Kind::Service => Some(Profile::Service),
                    Kind::Library => Some(Profile::Library),
                    _ => None,
                })
            }));
            answer.profile.filter(|p| *p != Profile::Other).unwrap_or_else(||
                super::profiles::combined([evidence, inferred]))
        });
        Ok(Hints {
            workspace_role: self.document.get("assisted").and_then(|v|v.get("workspaceRole"))
                .and_then(|v|serde_json::from_value(v.clone()).ok()),
            api: self.choices.api.validate(answer.api).ok_or(INVALID)?,
            registrations: super::registrations::select(
                &self.choices.registrations,
                answer.registrations,
            )
            .ok_or(INVALID)?,
            profile,
            architecture: answer.architecture.filter(|_| self.document.get("architecture").is_none()),
            responsibilities,
            technologies,
            route_styles,
            reviewed,
            version: 2,
            components: components.into_values().collect(),
            http_clients: clients.into_iter().collect(),
            http_wrappers: wrappers.into_iter().collect(),
            containers: containers.into_values().collect(),
        })
    }

    fn encode(&self, hints: &Hints) -> Result<Vec<u8>, String> {
        // Keep manual settings indented. Compact the generated section only.
        let mut document = self.document.clone();
        document.as_object_mut().ok_or(INVALID)?.remove("assisted");
        let manual = serde_json::to_string_pretty(&document).map_err(|e| e.to_string())?;
        let prefix = manual.strip_suffix("\n}").ok_or(INVALID)?;
        let generated = serde_json::to_string(&hints).map_err(|e| e.to_string())?;
        let bytes = format!("{prefix},\n  \"assisted\": {generated}\n}}\n").into_bytes();
        if !config::valid_document(&bytes) {
            return Err("Result exceeds project configuration limits".into());
        }
        Ok(bytes)
    }

    fn save(self, root: &Path, hints: Hints) -> Result<(), String> {
        let bytes = self.encode(&hints)?;
        save_config(root, self.original.as_deref(), &bytes)
    }
}

fn save_config(root: &Path, previous: Option<&[u8]>, bytes: &[u8]) -> Result<(), String> {
    if previous == Some(bytes) {
        return Ok(());
    }
    let dir = root.join(".owlr");
    if previous.is_none() {
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    }
    let path = dir.join("project.json");
    if original(root)?.as_deref() != previous {
        return Err(CHANGED.into());
    }
    let mut file = tempfile::NamedTempFile::new_in(&dir).map_err(|e| e.to_string())?;
    file.write_all(bytes)
        .and_then(|_| file.as_file().sync_all())
        .map_err(|e| e.to_string())?;
    if original(root)?.as_deref() != previous {
        return Err(CHANGED.into());
    }
    if previous.is_some() {
        file.persist(path)
    } else {
        file.persist_noclobber(path)
    }
    .map_err(|_| "Could not save .owlr/project.json. Review local changes.")?;
    Ok(())
}

/// What the saved review does not cover. Rust computes it on every scan, without
/// an agent and without lookups. Areas, wrappers, registrations and API
/// choices change with ordinary edits, so they reach an incremental review
/// without being reported.
pub(super) fn anomalies(root: &Path, project: &Project) -> Vec<super::model::Anomaly> {
    let Ok(Some(bytes)) = original(root) else {
        return vec![];
    };
    let Ok(document) = serde_json::from_slice::<Value>(&bytes) else {
        return vec![];
    };
    if document.get("assisted").is_none() {
        return vec![];
    }
    let all = candidates(root, project, &document, false);
    let reviewed = project.config.reviewed.clone().unwrap_or_else(|| legacy_reviewed(&all));
    let known = |kind: &str, path: &str, detail: &str| reviewed.contains(&fingerprint(kind, path, detail));
    let mut found = BTreeSet::new();
    let mut add = |kind: &str, subject: &str, detail: &str| {
        if subject.is_empty() || context::allowed(subject) {
            found.insert(super::model::Anomaly { kind: kind.into(), subject: subject.into(), detail: detail.into() });
        }
    };
    for dir in all.root.iter().chain(&all.components) {
        if !dir.path.is_empty() && !known("component", &dir.path, "") {
            add("new-component", &dir.path, "");
        }
        for (id, evidence) in &dir.technologies {
            if super::technology::plausible(evidence) && !known("technology", &dir.path, id) {
                add("new-technology", &dir.path, id);
            }
        }
        for (style, n) in &dir.route_styles {
            if *n > 0 && !known("route-style", &dir.path, style) {
                add("new-route-style", &dir.path, style);
            }
        }
    }
    for container in &all.containers {
        if !known("container", &container.file, &container.name) {
            add("new-container", &container.file, &container.name);
        }
    }
    for client in &all.http_clients {
        if !known("client", &client.file, &client.receiver) {
            add("new-client", &client.file, &client.receiver);
        }
    }
    // Configuration drops a verdict on a missing directory, so read the file.
    let saved = &document["assisted"];
    let dirs = ["technologies", "routeStyles"].into_iter().filter_map(|key| saved[key].as_object()).flat_map(|o| o.keys());
    for dir in dirs {
        let prefix = format!("{dir}/");
        if !dir.is_empty() && !project.files.iter().any(|f| f.starts_with(&prefix)) {
            add("stale-verdict", dir, "");
        }
    }
    for hint in &project.config.registrations {
        if hint.file.ends_with(".py") && !super::registrations::applied(project, hint) {
            add("stale-verdict", &hint.file, &hint.name);
        }
    }
    found.into_iter().collect()
}

/// What a version 1 setup already decided: everything but technologies and
/// route styles, which it never showed.
fn legacy_reviewed(all: &Candidates) -> BTreeSet<String> {
    all.keys()
        .into_iter()
        .filter(|(kind, _, _)| !matches!(*kind, "technology" | "route-style"))
        .map(|(kind, path, detail)| fingerprint(kind, &path, &detail))
        .collect()
}

impl Hints {
    /// Adds a later page or an incremental review. Within the reviewed scope
    /// the newer verdict replaces the older one, including a removal.
    fn absorb(&mut self, newer: Hints, scope: &Candidates) {
        let dirs: BTreeSet<_> = scope.root.iter().chain(&scope.components).map(|d| &d.path).collect();
        let areas: BTreeSet<_> = scope.responsibilities.iter().map(|a| &a.path).collect();
        // A page may review just one of several independent choices in the same file.
        let clients: BTreeSet<_> = scope.http_clients.iter().collect();
        let wrappers: BTreeSet<_> = scope.http_wrappers.iter().map(|(w, _)| w).collect();
        let registrations: BTreeSet<_> = scope.registrations.iter().map(|r| &r.hint).collect();
        let containers: BTreeSet<_> = scope.containers.iter().map(|c| (&c.file, &c.name)).collect();
        self.version = 2;
        self.profile = newer.profile.or(self.profile.take());
        self.architecture = newer.architecture.or(self.architecture.take());
        self.workspace_role = newer.workspace_role.or(self.workspace_role.take());
        self.components.retain(|c| !dirs.contains(&c.path));
        self.components.extend(newer.components);
        self.components.sort_by(|a, b| a.path.cmp(&b.path));
        self.technologies.retain(|dir, _| !dirs.contains(dir));
        self.technologies.extend(newer.technologies);
        self.route_styles.retain(|dir, _| !dirs.contains(dir));
        self.route_styles.extend(newer.route_styles);
        self.responsibilities.retain(|path, _| !areas.contains(path));
        self.responsibilities.extend(newer.responsibilities);
        self.http_clients.retain(|c| !clients.contains(c));
        self.http_clients.extend(newer.http_clients);
        self.http_clients.sort();
        self.http_clients.dedup();
        self.http_wrappers.retain(|w| !wrappers.contains(w));
        self.http_wrappers.extend(newer.http_wrappers);
        self.registrations.retain(|r| !registrations.contains(r));
        self.registrations.extend(newer.registrations);
        self.registrations.sort();
        self.registrations.dedup();
        self.containers.retain(|c| !containers.contains(&(&c.file, &c.name)));
        self.containers.extend(newer.containers);
        self.api.absorb(newer.api);
        self.reviewed.extend(newer.reviewed);
    }
}

#[cfg(test)]
fn assist(
    root: &Path,
    expected: Option<&str>,
    ask: impl FnMut(&str) -> Result<Vec<u8>, String>,
) -> Result<(), String> {
    assist_scoped(root, expected, None, false, ask)
}

/// Reviews every page in turn. A version 1 or earlier review is the base of
/// an incremental one, so its decisions remain unless a page revises them.
fn assist_scoped(
    root: &Path,
    expected: Option<&str>,
    context: Option<&str>,
    incremental: bool,
    mut ask: impl FnMut(&str) -> Result<Vec<u8>, String>,
) -> Result<(), String> {
    let mut plan = peers::prepare(root, context, incremental)?;
    if expected.is_some_and(|id| id != plan.id) || original(root)? != plan.original {
        return Err(CHANGED.into());
    }
    let pages = plan.pages();
    let mut merged: Option<Hints> = None;
    if incremental {
        let saved = plan.document.get("assisted").cloned().ok_or(INVALID)?;
        merged = Some(serde_json::from_value(saved).map_err(|_| INVALID)?);
    }
    let mut rest = std::mem::take(&mut plan.rest).into_iter();
    for page in 1..=pages {
        let hints = review::run(root, &mut plan, page, pages, &mut ask)?;
        match &mut merged {
            Some(base) => base.absorb(hints, &plan.choices),
            None => merged = Some(hints),
        }
        if let Some((choices, prompt)) = rest.next() {
            plan.choices = choices;
            plan.prompt = prompt;
        }
    }
    let hints = merged.ok_or(INVALID)?;
    progress("validate",1,1);
    // Drop the decoded project before validating freshness on large roots.
    let id = std::mem::take(&mut plan.id);
    drop(plan);
    let plan = peers::prepare(root, context, incremental)?;
    if plan.id != id {
        return Err(CHANGED.into());
    }
    progress("save",1,1);
    plan.save(root, hints)
}

pub(super) fn run(root: &Path, options: Options<'_>) -> Result<(), String> {
    if matches!(options.action, Some("--reset-plan" | "--reset-map")) {
        return reset::run(root, options);
    }
    if matches!(options.action,Some("--workspace-plan"|"--workspace-assist")) {
        return joint::run(root, options);
    }
    if (options.effort.is_some() || options.context.is_some()) && options.action != Some("--assist")
        || options.incremental && !matches!(options.action, Some("--assist" | "--assist-plan"))
        || !options.peers.is_empty() && (options.incremental
            || !matches!(options.action, Some("--assist-plan" | "--assist-models" | "--assist-efforts"))) {
        return Err(super::USAGE.into());
    }
    // Background checks call this often. Anomalies come with each snapshot.
    let status =
        || -> Result<Value, String> { Ok(json!({"version":1, "initialized":initialized(root)?})) };
    let agent_roots = || std::iter::once(root).chain(options.peers.iter().map(Path::new)).collect::<Vec<_>>();
    let result = match (
        options.action,
        options.agent,
        options.model,
        options.plan_id,
    ) {
        (Some("--scan-status"), None, None, None) => status()?,
        (Some("--assist-plan"), None, None, None) => peers::preview(root, &options.peers, options.incremental)?,
        (Some("--assist-models"), Some("antigravity-cli"), None, None) => {
            json!({"models":map_agent::agy_models(&agent_roots())})
        }
        (Some("--assist-efforts"), Some("claude-code"), Some(model), None) => {
            json!({"efforts":map_agent::claude_efforts(&agent_roots(), model)})
        }
        (Some("--assist"), Some(agent), Some(model), expected) => {
            if expected.is_none() {
                return Err(format!("{} Review --assist-plan and pass its --plan-id ID to consent.", review::NOTICE));
            }
            eprintln!("owlr map: {}", review::NOTICE);
            let mut agent_session = None;
            assist_scoped(root, expected, options.context, options.incremental, |prompt| {
                let session = match &mut agent_session {
                    Some(session) => session,
                    None => agent_session.insert(map_agent::session(&[root], agent, model, options.effort)?),
                };
                session.ask(prompt)
            })?;
            let mut result = status()?;
            if let Some(session) = agent_session {
                session.add_usage(&mut result);
            }
            result
        }
        _ => return Err(super::USAGE.into()),
    };
    println!("{result}");
    Ok(())
}

#[cfg(test)]
mod registration_tests;

#[cfg(test)]
mod review_tests;

#[cfg(test)]
mod tests {
    use super::*;
    const EMPTY: &[u8] = br#"{"components":[],"httpClients":[]}"#;

    fn page_of(prompt: &str) -> Value {
        serde_json::from_str(prompt.trim_end().rsplit('\n').next().unwrap()).unwrap()
    }

    #[test]
    fn every_page_is_reviewed_and_verdicts_decide_what_a_refresh_reads() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let service = "from fastapi import FastAPI\napp = FastAPI()\n@app.get('/items')\ndef items(): pass\n";
        // A small page keeps the project small. The production budget is LIMIT.
        PAGE_BUDGET.with(|b| b.set(SKILL.len() + 12 * 1024));
        for i in 0..60 {
            let folder = root.join(format!("s{i:03}"));
            fs::create_dir(&folder).unwrap();
            fs::write(folder.join("main.py"), service).unwrap();
        }
        let plan = Plan::prepare(root, false).unwrap();
        assert!(plan.pages() > 1, "a large project is paged, not cut");
        let id = plan.id.clone();
        drop(plan);
        let mut seen = BTreeSet::new();
        let mut pages = BTreeSet::new();
        assist(root, Some(&id), |prompt| {
            assert!(prompt.len() <= LIMIT);
            let page = page_of(prompt);
            pages.insert(page["page"].to_string());
            let mut stacks = vec![];
            for (i, c) in page["components"].as_array().unwrap().iter().enumerate() {
                let path = c["path"].as_str().unwrap().to_owned();
                assert_eq!(c["technologies"]["fastapi"], json!(["import"]), "{path}");
                assert_eq!(c["routeStyles"]["fastapi"], 1, "{path}");
                // Rejecting a proposal is a decision. Omitting one accepts it.
                if path == "s000" {
                    stacks.push(json!({"id":i,"technologies":[],"routeStyles":[]}));
                }
                assert!(seen.insert(path));
            }
            Ok(json!({"components":[],"httpClients":[],"stacks":stacks}).to_string().into_bytes())
        })
        .unwrap();
        assert_eq!(seen.len(), 60);
        assert!(pages.len() > 1 && !pages.contains("null"));
        let saved: Value = serde_json::from_slice(&original(root).unwrap().unwrap()).unwrap();
        let assisted = &saved["assisted"];
        assert_eq!(assisted["version"], 2);
        assert_eq!(assisted["technologies"]["s000"], json!([]));
        assert_eq!(assisted["technologies"]["s001"], json!(["fastapi"]));
        assert_eq!(assisted["routeStyles"]["s059"], json!(["fastapi"]));
        assert!(assisted["reviewed"].as_array().unwrap().len() >= 180);
        let map = super::super::build(root).unwrap();
        assert_eq!(map.anomalies, []);
        assert!(map.routes.iter().all(|r| !r.file.starts_with("s000/")));
        assert_eq!(map.routes.len(), 59);
        // Technologies are shown by component. These folders are not components.
        assert!(map.technologies[""].contains("FastAPI"));

        // A refresh reads new routes under a confirmed style without a review.
        fs::write(root.join("s001/main.py"), service.replace("/items", "/more")).unwrap();
        assert!(super::super::build(root).unwrap().routes.iter().any(|r| r.path == "/more"));
        assert_eq!(Plan::prepare(root, true).err().as_deref(), Some("Nothing changed since the last AI-Assisted Scan."));

        // An incremental review asks only about what is new, then merges.
        fs::create_dir(root.join("fresh")).unwrap();
        fs::write(root.join("fresh/main.py"), service).unwrap();
        let kinds = |map: &Model| map.anomalies.iter().map(|a| format!("{} {} {}", a.kind, a.subject, a.detail)).collect::<Vec<_>>();
        let map = super::super::build(root).unwrap();
        assert_eq!(kinds(&map), ["new-component fresh ", "new-route-style fresh fastapi", "new-technology fresh fastapi"]);
        // Until a review decides, a new directory keeps the styles read before reviews.
        assert!(map.routes.iter().any(|r| r.file == "fresh/main.py"));
        let plan = Plan::prepare(root, true).unwrap();
        assert_eq!(plan.pages(), 1);
        let paths: Vec<_> = plan.choices.components.iter().map(|c| c.path.as_str()).collect();
        assert_eq!(paths, ["fresh"]);
        assert!(plan.choices.root.is_none());
        drop(plan);
        assist_scoped(root, None, None, true, |prompt| {
            assert_eq!(page_of(prompt)["components"].as_array().unwrap().len(), 1);
            Ok(br#"{"components":[],"httpClients":[],"stacks":[{"id":0,"routeStyles":[]}]}"#.to_vec())
        })
        .unwrap();
        let saved: Value = serde_json::from_slice(&original(root).unwrap().unwrap()).unwrap();
        assert_eq!(saved["assisted"]["technologies"]["s000"], json!([]));
        assert_eq!(saved["assisted"]["technologies"]["fresh"], json!(["fastapi"]));
        assert_eq!(saved["assisted"]["routeStyles"]["fresh"], json!([]));
        let map = super::super::build(root).unwrap();
        assert!(map.routes.iter().all(|r| !r.file.starts_with("fresh/")));
        assert_eq!(map.anomalies, []);
        assert!(Plan::prepare(root, true).is_err());
        fs::remove_dir_all(root.join("s002")).unwrap();
        assert_eq!(kinds(&super::super::build(root).unwrap()), ["stale-verdict s002 "]);
    }

    #[test]
    fn a_version_1_review_reports_unverified_technologies_until_reviewed_again() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::create_dir_all(root.join("api")).unwrap();
        fs::create_dir_all(root.join(".owlr")).unwrap();
        fs::write(root.join("api/main.py"), "from fastapi import FastAPI\napp = FastAPI()\n@app.get('/x')\ndef x(): pass\n").unwrap();
        fs::write(root.join(".owlr/project.json"), r#"{"version":1,"assisted":{"version":1,"components":[],"httpClients":[]}}"#).unwrap();
        let map = super::super::build(root).unwrap();
        let found: Vec<_> = map.anomalies.iter().map(|a| (a.kind.as_str(), a.subject.as_str(), a.detail.as_str())).collect();
        assert_eq!(found, [("new-route-style", "api", "fastapi"), ("new-technology", "api", "fastapi")]);
        // A version 1 review keeps reading what it read before.
        assert_eq!(map.routes.len(), 1);
        assert!(map.technologies[""].contains("FastAPI"));
        let plan = Plan::prepare(root, true).unwrap();
        assert_eq!(plan.choices.components.len(), 1);
        assert!(plan.choices.http_clients.is_empty() && plan.choices.root.is_none());
        drop(plan);
        assist_scoped(root, None, None, true, |_| Ok(EMPTY.to_vec())).unwrap();
        let map = super::super::build(root).unwrap();
        assert_eq!(map.anomalies, []);
        assert_eq!(map.routes.len(), 1);
        let saved: Value = serde_json::from_slice(&original(root).unwrap().unwrap()).unwrap();
        assert_eq!(saved["assisted"]["version"], 2);
    }

    #[test]
    fn unknown_stack_verdicts_are_rejected() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::create_dir(root.join("api")).unwrap();
        fs::write(root.join("api/main.py"), "from fastapi import FastAPI\napp = FastAPI()\n").unwrap();
        for answer in [
            r#"{"components":[],"httpClients":[],"stacks":[{"id":0,"technologies":["cobol"]}]}"#,
            r#"{"components":[],"httpClients":[],"stacks":[{"id":0,"routeStyles":["magic"]}]}"#,
            r#"{"components":[],"httpClients":[],"stacks":[{"id":9}]}"#,
            r#"{"components":[],"httpClients":[],"stacks":[{"id":0},{"id":0}]}"#,
        ] {
            assert!(assist(root, None, |_| Ok(answer.as_bytes().to_vec())).is_err(), "{answer}");
        }
        assist(root, None, |_| {
            Ok(br#"{"components":[],"httpClients":[],"stacks":[{"id":0,"technologies":["flask","fastapi"]}]}"#.to_vec())
        })
        .unwrap();
        let map = super::super::build(root).unwrap();
        assert_eq!(map.technologies[""], BTreeSet::from(["FastAPI".to_owned(), "Flask".to_owned()]));
    }

    #[test]
    fn api_setup_hints_are_reviewed_scoped_and_rechecked_without_an_agent() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::create_dir_all(root.join("shop/custom/views")).unwrap();
        fs::write(root.join("shop/pyproject.toml"), "").unwrap();
        fs::write(
            root.join("shop/policy.py"),
            "from fastapi import Depends\ndef require_staff(): pass\ndef unrelated_check(): pass\ndef unused(user=Depends(unrelated_check)): pass\n",
        ).unwrap();
        fs::write(root.join("shop/main.py"), "from fastapi import FastAPI\nfrom views import items\napp = FastAPI()\napp.include_router(items.router, prefix='/not-in-prompt')\n").unwrap();
        let router = "from fastapi import APIRouter, Depends\nfrom policy import require_staff\nrouter = APIRouter()\n@router.get('/stock')\ndef listing(user=Depends(require_staff)): pass\n";
        fs::write(root.join("shop/custom/views/items.py"), router).unwrap();
        let decorated = router.replace("user=Depends(require_staff)", "").replace(
            "'/stock'",
            "'/stock', dependencies=[Depends(require_staff)]",
        );
        fs::write(root.join("shop/custom/views/orders.py"), decorated).unwrap();
        let plan = Plan::prepare(root, false).unwrap();
        assert!(!plan.prompt.contains("not-in-prompt") && !plan.prompt.contains("/stock"));
        assert!(!plan.prompt.contains("unrelated_check"));
        let api = serde_json::to_value(&plan.choices.api).unwrap();
        assert_eq!(api["roots"][0][0], "shop/custom");
        assert_eq!(api["guards"][0][0]["name"], "require_staff");
        assert_eq!(api["guards"][0][1], 2);
        let domains = api["domains"].as_array().unwrap();
        let area = |path: &str| domains.iter().position(|v| v["path"] == path).unwrap();
        let group = area("shop/custom/views");
        let anchor = area("shop/custom/views/items.py");
        let reply = |api: Value| {
            json!({"components":[],"httpClients":[],"api":api})
                .to_string()
                .into_bytes()
        };
        for invalid in [
            json!({"guards":[0,0]}),
            json!({"roots":[99]}),
            json!({"domains":[{"id":group,"group":"made up"}]}),
            json!({"routes":["/invented"]}),
        ] {
            assert!(plan.validate(&reply(invalid)).is_err());
        }
        assist(root, Some(&plan.id), |_| {
            Ok(reply(json!({
                "roots": [0], "guards": [0],
                "domains": [{"id": group, "group": anchor}]
            })))
        })
        .unwrap();
        let saved = original(root).unwrap();
        fs::write(root.join("shop/custom/views/new.py"), router).unwrap();
        let local = super::super::build(root).unwrap();
        let item = local
            .routes
            .iter()
            .find(|r| r.file.ends_with("items.py"))
            .unwrap();
        assert_eq!(item.path, "/not-in-prompt/stock");
        assert!(item.mount_hint && item.source == "fastapi-router");
        assert!(item.access.declared.is_empty() && item.access.hints.contains("require_staff"));
        assert_eq!(
            local.api_domains["shop/custom/views/new.py"],
            "shop/custom/views/items.py"
        );
        fs::write(root.join("shop/custom/views/items.py"), "def moved(): pass\n").unwrap();
        fs::write(root.join("shop/policy.py"), "def replaced(): pass\n").unwrap();
        fs::write(
            root.join("shop/main.py"),
            "from fastapi import FastAPI\napp = FastAPI()\n",
        )
        .unwrap();
        let changed = super::super::build(root).unwrap();
        assert!(changed.api_domains.is_empty());
        assert_eq!(changed.routes.len(), 2);
        assert!(
            changed
                .routes
                .iter()
                .all(|r| !r.mount_hint && r.access.empty() && r.path == "/stock")
        );
        assert_eq!(saved, original(root).unwrap());
    }

    #[test]
    fn unresolved_containers_are_offered_by_index_without_private_values() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        for app in ["api", "web"] {
            fs::create_dir_all(root.join(app)).unwrap();
            fs::write(root.join(app).join("package.json"), "{}").unwrap();
            fs::write(root.join(app).join("main.ts"), "export const a = 1;\n").unwrap();
        }
        fs::write(root.join("api/Dockerfile"), "FROM node:22\nCOPY . .\n").unwrap();
        fs::write(root.join("compose.yaml"), "services:\n  known: {build: api}\n  shop: {image: 'host.example.test/acme/${STAGE}-shop:${TAG}', environment: {TOKEN: private-value}}\n  password-store: {image: acme/x}\n").unwrap();
        fs::write(root.join(".gitlab-ci.yml"), "job: {script: [docker login -p private-value]}\n").unwrap();
        let plan = Plan::prepare(root, false).unwrap();
        let choices = serde_json::to_value(&plan.choices.containers).unwrap();
        assert_eq!(choices, json!([{"file":"compose.yaml","name":"shop","images":["*-shop"]}]));
        assert!(!plan.prompt.contains("private-value") && !plan.prompt.contains("example.test"));
        let api = plan.choices.components.iter().find(|d| d.path == "api").unwrap();
        assert_eq!(api.containers, BTreeSet::from(["known".to_owned()]));
        let web = plan.choices.components.iter().position(|d| d.path == "web").unwrap();
        let reply = |containers: Value| {
            json!({"components":[],"httpClients":[],"containers":containers})
                .to_string()
                .into_bytes()
        };
        for invalid in [
            json!([{"id":1,"component":web}]),
            json!([{"id":0,"component":9}]),
            json!([{"id":0,"component":web},{"id":0,"component":web}]),
            json!([{"id":0,"component":"web"}]),
            json!([{"id":0}]),
            json!([{"id":0,"role":"unknown"}]),
            json!([{"id":0,"component":web,"role":"tool"}]),
        ] {
            assert!(plan.validate(&reply(invalid)).is_err());
        }
        assist(root, Some(&plan.id), |prompt| {
            Ok(if prompt.contains("\"containers\"") {
                reply(json!([{"id":0,"component":web}]))
            } else {
                b"{}".to_vec()
            })
        })
        .unwrap();
        let saved: Value = serde_json::from_slice(&original(root).unwrap().unwrap()).unwrap();
        assert_eq!(
            saved["assisted"]["containers"],
            json!([{"file":"compose.yaml","name":"shop","component":"web"}])
        );
        let map = serde_json::to_value(super::super::build(root).unwrap()).unwrap();
        let shop = map["infrastructure"].as_array().unwrap().iter().find(|r| r["name"] == "shop");
        assert_eq!(
            shop.unwrap()["runs"],
            json!({"component":"web","basis":"assisted","candidate":true})
        );
    }

    #[test]
    fn a_followup_shows_containers_again_and_its_answer_replaces_the_first() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::create_dir(root.join("web")).unwrap();
        fs::write(root.join("web/package.json"), "{}").unwrap();
        fs::write(root.join("web/main.ts"), "export const a = 1;\n").unwrap();
        fs::write(root.join("README.md"), "The server of the ledger is a vendor database.\n").unwrap();
        fs::write(root.join("compose.yaml"), "services: {ledger: {image: acme/ledger}}\n").unwrap();
        let plan = Plan::prepare(root, false).unwrap();
        let web = plan.choices.components.iter().position(|d| d.path == "web").unwrap();
        let docs = plan.choices.tools.iter().position(|t| t.name == "readDocs").unwrap();
        let mut turns = 0;
        assist(root, Some(&plan.id), |prompt| {
            turns += 1;
            Ok(if turns == 1 {
                json!({"components":[],"httpClients":[],"containers":[{"id":0,"component":web}],"inspect":[docs]})
            } else {
                let context: Value = serde_json::from_str(prompt.lines().last().unwrap()).unwrap();
                assert_eq!(context["choices"]["containers"]["0"]["name"], "ledger");
                assert_eq!(context["choices"]["componentPaths"][web.to_string()], "web");
                assert_eq!(context["draft"]["containers"]["0"]["component"], web);
                json!({"containers":[{"id":0,"role":"database"}]})
            }
            .to_string()
            .into_bytes())
        })
        .unwrap();
        assert_eq!(turns, 2);
        let saved: Value = serde_json::from_slice(&original(root).unwrap().unwrap()).unwrap();
        assert_eq!(
            saved["assisted"]["containers"],
            json!([{"file":"compose.yaml","name":"ledger","role":"database"}])
        );
        let map = serde_json::to_value(super::super::build(root).unwrap()).unwrap();
        assert_eq!(map["infrastructure"][0]["role"], "database");
    }

    #[test]
    fn setup_learns_api_areas_once_and_local_scans_rediscover_new_handlers() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        for folder in ["api/policies", "api/http"] {
            fs::create_dir_all(root.join(folder)).unwrap();
        }
        fs::write(root.join("api/pyproject.toml"), "").unwrap();
        fs::write(root.join("api/policies/session.py"), "def private_guard():\n    pass\n").unwrap();
        let handler = "from fastapi import FastAPI, Security\nfrom policies.session import private_guard\napp = FastAPI()\n@app.get('/private-url')\ndef lookup(actor=Security(private_guard)):\n    pass\n";
        fs::write(root.join("api/http/one.py"), handler).unwrap();
        let plan = Plan::prepare(root, false).unwrap();
        assert!(plan.prompt.len() <= LIMIT);
        assert!(!plan.prompt.contains("private-url") && !plan.prompt.contains("private_guard"));
        let choices = serde_json::to_value(&plan.choices.responsibilities).unwrap();
        let id = choices.as_array().unwrap().iter().position(|v| v["path"] == "api/policies").unwrap();
        assert_eq!(choices[id]["api"]["securityProviders"], 1);
        assist(root, Some(&plan.id), |_| {
            Ok(json!({"components":[],"httpClients":[],"responsibilities":[{"id":id,"kind":"security"}]}).to_string().into_bytes())
        }).unwrap();
        let saved = original(root).unwrap();
        fs::write(root.join("api/policies/new.py"), "def new_provider():\n    pass\n").unwrap();
        let new = handler.replace("private-url", "next").replace("private_guard", "new_provider")
            .replace("policies.session", "policies.new").replace("Security", "Depends");
        fs::write(root.join("api/http/two.py"), new).unwrap();
        let snapshot = serde_json::to_value(super::super::build(root).unwrap()).unwrap();
        assert_eq!(snapshot["responsibilities"]["api/policies/new.py"]["source"], "assisted");
        let h = &snapshot["apiHandlers"]["api/http/two.py"][0];
        assert_eq!(h["references"][0]["file"], "api/policies/new.py");
        assert!(h["security"].is_null());
        assert_eq!(saved, original(root).unwrap());
    }

    #[test]
    fn directory_choices_are_validated_once_then_reused_on_local_scans() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::create_dir_all(root.join("app/lib/dispatch")).unwrap();
        fs::write(root.join("app/pubspec.yaml"), "name: example\n").unwrap();
        fs::write(
            root.join("app/lib/dispatch/one.dart"),
            "class PrivateName {}",
        )
        .unwrap();
        let plan = Plan::prepare(root, false).unwrap();
        assert!(!plan.prompt.contains("PrivateName"));
        let id = plan
            .choices
            .responsibilities
            .iter()
            .position(|c| c.path == "app/lib/dispatch")
            .unwrap();
        let answer = |items: Value| {
            json!({"components":[],"httpClients":[],"responsibilities":items})
                .to_string()
                .into_bytes()
        };
        let choice = json!({"id":id, "kind":"jobs"});
        for invalid in [
            json!([{"id":999,"kind":"logic"}]),
            json!([{"id":id,"kind":"custom"}]),
            json!([choice, choice]),
            json!([{"id":id,"kind":"jobs","path":"outside"}]),
        ] {
            assert!(plan.validate(&answer(invalid)).is_err());
        }
        assist(root, Some(&plan.id), |_| Ok(answer(json!([choice])))).unwrap();
        let original = original(root).unwrap().unwrap();
        let mut doc: Value = serde_json::from_slice(&original).unwrap();
        assert_eq!(
            doc["assisted"]["responsibilities"]["app/lib/dispatch"],
            "jobs"
        );
        fs::write(root.join("app/lib/dispatch/two.dart"), "class Second {}").unwrap();
        let scan = || serde_json::to_value(super::super::build(root).unwrap()).unwrap();
        let local = scan();
        assert_eq!(
            local["responsibilities"]["app/lib/dispatch/two.dart"],
            json!({"kind":"jobs","source":"assisted"})
        );
        assert_eq!(fs::read(root.join(".owlr/project.json")).unwrap(), original);
        doc["responsibilities"] = json!({"app/lib":"logic","../escape":"ui","app/missing":"jobs"});
        fs::write(root.join(".owlr/project.json"), doc.to_string()).unwrap();
        let manual = scan();
        assert_eq!(
            manual["responsibilities"]["app/lib/dispatch/two.dart"],
            json!({"kind":"logic","source":"manual"})
        );
        assert_eq!(manual["dependencies"], local["dependencies"]);
        assert!(manual["diagnostics"].as_array().unwrap().len() >= 2);
    }

    #[test]
    fn setup_selects_observed_signatures_without_disclosing_urls_or_accepting_custom_values() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::write(
            root.join("request.dart"),
            "dispatch(destination: '/private', action: Verb.GET);",
        )
        .unwrap();
        for ids in [json!([1]), json!([0, 0]), json!(["dispatch"])] {
            assert!(
                assist(root, None, |_| Ok(
                    json!({"components":[],"httpClients":[],"httpWrappers":ids})
                        .to_string()
                        .into_bytes()
                ))
                .is_err()
            );
        }
        assist(root, None, |prompt| {
            assert!(
                prompt.contains("destination")
                    && prompt.contains("dispatch")
                    && !prompt.contains("/private")
            );
            Ok(br#"{"components":[],"httpClients":[],"httpWrappers":[0]}"#.to_vec())
        })
        .unwrap();
        let model = super::super::build(root).unwrap();
        assert_eq!(model.possible_calls[0].path, "/private");
        fs::write(
            root.join("request.dart"),
            "dispatch(destination: dynamicUrl, action: Verb.GET);",
        )
        .unwrap();
        assert!(super::super::build(root).unwrap().possible_calls.is_empty());
    }

    #[test]
    fn setup_is_bounded_preserves_manual_inputs_and_never_promotes_a_client_to_a_fact() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        for path in ["web", "server", ".owlr"] {
            fs::create_dir(root.join(path)).unwrap();
        }
        fs::write(
            root.join("web/main.dart"),
            "apiClient.get('/private-route');\n// private comment",
        )
        .unwrap();
        fs::write(root.join("server/main.py"), "from fastapi import FastAPI\napp = FastAPI()\n@app.get('/private-route')\ndef demo(): pass\n").unwrap();
        fs::write(root.join(".owlr/project.json"), r#"{"version":1,"components":[{"path":"server","kind":"backend","name":"API"}],"providers":{"graphify":false}}"#).unwrap();
        assert!(require(root).is_err());
        let id = Plan::prepare(root, false).unwrap().id;
        assist(root, Some(&id), |prompt| {
            assert!(prompt.contains("web/main.dart") && prompt.contains("apiClient"));
            assert!(!prompt.contains("private") && !prompt.contains("server/main.py"));
            assert!(prompt.len() <= LIMIT);
            Ok(
                br#"{"components":[{"id":0,"kind":"frontend","profile":"mobile","entryPoint":0}],"httpClients":[0]}"#
                    .to_vec(),
            )
        })
        .unwrap();
        require(root).unwrap();
        let map = super::super::build(root).unwrap();
        assert_eq!(map.components["server"].name, "API");
        assert_eq!(map.components["web"].entry_points, ["web/main.dart"]);
        assert_eq!(json!(map.profiles["web"]), "mobile");
        let actual = original(root).unwrap().unwrap();
        let decoded: Value = serde_json::from_slice(&actual).unwrap();
        let pretty = serde_json::to_vec_pretty(&decoded).unwrap();
        assert!(actual.len() < pretty.len());
        eprintln!("synthetic config: pretty {} compact {} snapshot {}", pretty.len(), actual.len(), serde_json::to_vec(&map).unwrap().len());
        assert!(map.client_calls.is_empty());
        assert_eq!(map.possible_calls[0].path, "/private-route");
        assert!(
            map.dependencies
                .iter()
                .any(|d| d.candidate && d.from == "web/main.dart" && d.to == "server/main.py")
        );
        assert!(map.dependencies.iter().all(|d| d.candidate));
        fs::write(root.join("web/main.dart"), "apiClient.get(url);").unwrap();
        assert!(super::super::build(root).unwrap().possible_calls.is_empty());
        let old = original(root).unwrap().unwrap();
        assert!(assist(root, None, |_| Err("offline".into())).is_err());
        assert_eq!(original(root).unwrap().unwrap(), old);
        assist(root, None, |_| Ok(EMPTY.to_vec())).unwrap();
        let doc: Value = serde_json::from_slice(&original(root).unwrap().unwrap()).unwrap();
        assert_eq!(doc["providers"]["graphify"], false);
        assert_eq!(doc["components"][0]["name"], "API");
        assert_eq!(doc["assisted"]["components"], json!([]));
    }

    #[test]
    fn preview_limits_candidates_and_respects_exclusions() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::create_dir(root.join(".owlr")).unwrap();
        fs::write(
            root.join(".owlr/project.json"),
            r#"{"version":1,"exclude":["a00"]}"#,
        )
        .unwrap();
        for i in 0..80 {
            let folder = root.join(format!("a{i:02}"));
            fs::create_dir(&folder).unwrap();
            fs::write(folder.join("main.dart"), "api.get('/unshared');").unwrap();
        }
        fs::write(
            root.join("a01/main.py"),
            "from fastapi import FastAPI\napp = FastAPI()\n",
        )
        .unwrap();
        let plan = Plan::prepare(root, false).unwrap();
        assert!(
            plan.choices
                .components
                .iter()
                .any(|c| c.path == "a01" && c.technologies.contains_key("fastapi"))
        );
        // Nothing is cut: every directory and client reaches some page.
        let pages: Vec<_> = std::iter::once(&plan.choices).chain(plan.rest.iter().map(|(c, _)| c)).collect();
        assert_eq!(pages.iter().map(|c| c.components.len()).sum::<usize>(), 79);
        assert_eq!(pages.iter().map(|c| c.http_clients.len()).sum::<usize>(), 79);
        for prompt in std::iter::once(&plan.prompt).chain(plan.rest.iter().map(|(_, p)| p)) {
            assert!(!prompt.contains("a00") && !prompt.contains("unshared"));
            assert!(prompt.len() <= LIMIT);
        }
        assert_eq!(plan.id, Plan::prepare(root, false).unwrap().id);
    }

    #[test]
    fn stale_or_invalid_answers_do_not_initialize_or_overwrite_anything() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::create_dir(root.join("ui")).unwrap();
        fs::write(root.join("ui/main.dart"), "").unwrap();
        assert!(assist(root, Some("stale"), |_| panic!("unexpected agent")).is_err());
        for answer in [
            "malformed",
            "{}",
            r#"{"components":[],"httpClients":[],"run":"anything"}"#,
            r#"{"components":[{"id":0,"kind":"frontend","path":"../other"}],"httpClients":[]}"#,
            r#"{"components":[{"id":0,"kind":"invalid"}],"httpClients":[]}"#,
            r#"{"components":[{"id":0,"kind":"service","entryPoint":2}],"httpClients":[]}"#,
            r#"{"components":[{"id":0,"kind":"service"},{"id":0,"kind":"domain"}],"httpClients":[]}"#,
            r#"{"components":[],"httpClients":[0]}"#,
        ] {
            assert!(assist(root, None, |_| Ok(answer.as_bytes().into())).is_err());
        }
        assert!(!root.join(".owlr").exists());
        assert!(
            assist(root, None, |_| {
                fs::remove_file(root.join("ui/main.dart")).unwrap();
                Ok(EMPTY.to_vec())
            })
            .is_err()
        );
        assert!(!initialized(root).unwrap());
        assist(root, None, |_| Ok(EMPTY.to_vec())).unwrap();
        assert!(initialized(root).unwrap());
        let file = root.join(".owlr/project.json");
        assert!(
            assist(root, None, |_| {
                fs::write(&file, r#"{"version":1}"#).unwrap();
                Ok(EMPTY.to_vec())
            })
            .is_err()
        );
        assert_eq!(fs::read_to_string(&file).unwrap(), r#"{"version":1}"#);
        fs::write(&file, "broken").unwrap();
        assert!(assist(root, None, |_| panic!("unexpected agent")).is_err());
        assert_eq!(fs::read_to_string(&file).unwrap(), "broken");
    }
}
